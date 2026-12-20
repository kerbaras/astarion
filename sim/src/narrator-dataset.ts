// Narrator dataset tool: runs plan cases on public kits through the engine, then asks the hosted Narrator path
// (Game Master context, prose gate) for the table-facing narration with a teacher model. A draft becomes a training
// record only if it passes the validator and the prose gate on the first attempt and a blind judge scores it 4+.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { DmModel, Message, Reply, Tool } from "@astarion/brain";
import { createGameMasterContextSystem } from "@astarion/brain/context";
import type { DmContextSystem, NarratorContextRequest, NarratorContextResult } from "@astarion/brain/context";
import { openai, openaiCompatible, openaiResponses } from "@astarion/brain/providers";
import { EvalBudget, EvalStop } from "@astarion/brain/request-budget";
import { narrateTurnOutcome } from "@astarion/brain/turn-plan-executor";
import { readCases, runCase } from "./plan-dataset.js";
import type { PlanCase } from "./plan-dataset.js";

export type JudgeScores = Record<"fidelity" | "voice" | "craft" | "agency" | "economy", number>;
export const judgeAxes = ["fidelity", "voice", "craft", "agency", "economy"] as const;
/** The bar a judged narration clears to become training data: the facts have to be exact, the voice and the
 * handback near-perfect, and the whole of it better than merely correct. A beat the engine seals in one line
 * caps how cinematic the Narrator may be without inventing, so craft 3 is allowed when the rest is clean. */
export const judgeFloor: JudgeScores = { fidelity: 5, voice: 4, craft: 3, agency: 4, economy: 4 };
export const judgeTotal = 21;

export const judgeSystem = `Sos jurado ciego de narraciones de una mesa de rol de fantasía en español rioplatense. Recibís los hechos sellados del turno (la única verdad) y el texto que escuchó la mesa. Puntuá de 1 a 5 cada eje, donde 5 es lo que haría un gran DM de actual play como Matt Mercer y 3 es correcto pero olvidable:
- fidelity: los hechos mecánicos salen solo de los hechos sellados: no suma tiradas, daño, curación, pistas, hallazgos, PNJ, objetos que importen ni consecuencias, no omite resultados ni números que los hechos traen y no contradice nada. Un detalle sensorial o un gesto coherente con el marco de la escena no es un hecho nuevo.
- voice: español rioplatense natural con voseo, oral y fluido para leer en voz alta; sin anglicismos, sin calcos ni frases de traductor.
- craft: cuenta el momento como escena, no como resumen: presente cinematográfico, una imagen sensorial precisa, la reacción física de quien actúa, PNJ con gesto y voz propios, tensión y ritmo. Medilo contra lo que el momento da: un beat chico contado con una imagen justa vale 5; largo no es mejor.
- agency: hace aterrizar lo que intentó cada jugador nombrado y devuelve la escena con claridad a quien le toca.
- economy: largo justo para una intervención hablada; sin relleno, muletillas, repeticiones ni metacomentario.
Devolvé solo el JSON pedido con una razón breve.`;

const judgeFormat = {
  name: "narration_judgment",
  schema: {
    type: "object", additionalProperties: false, required: ["scores", "reason"],
    properties: {
      scores: { type: "object", additionalProperties: false, required: [...judgeAxes],
        properties: Object.fromEntries(judgeAxes.map((axis) => [axis, { type: "integer", minimum: 1, maximum: 5 }])) },
      reason: { type: "string" },
    },
  },
};

/** The style reference the teacher sees after the Narrator request; the stored record never carries it. */
export function styleReference(excerpt: string) {
  return `Referencia de estilo, no de hechos: así sonó un momento parecido de Critical Role con Matt Mercer como DM (transcripción en inglés). Tomá su oficio: contá el momento como escena y no como resumen, en presente, con una imagen sensorial precisa anclada en el marco de la escena, la reacción física de quien actúa, PNJ con gesto y voz propios, tensión y ritmo, y devolvé la escena a quien actúa. Cada segmento de narración es una escena de dos o tres oraciones, no un enunciado: al menos una imagen concreta del lugar o del cuerpo de quien actúa además del hecho, y nunca una lista de acciones. En kind:"reply", el lead muestra el gesto o el tono del PNJ según su voice. Todo resultado y número de los hechos tiene que llegar a la mesa. No uses nada de su contenido: ni nombres, ni lugares, ni hechos, ni frases traducidas. Los hechos salen solo del outcome.\n\n${excerpt}`;
}

/** A message as training data: assistant turns keep their text and calls, never provider payloads. */
export function plainMessage(message: Message) {
  if (message.role !== "assistant") return message;
  const { text, calls } = message.reply;
  return { role: "assistant" as const, ...(text && { text }), ...(calls?.length && { calls }) };
}

/** Retries a call a busy shared API key turned away (rate limit, overload), so a transient error does not cost the case. */
async function withRetry<T>(label: string, call: () => Promise<T>, attempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`${label}: attempt ${attempt}: ${message.slice(0, 300)}`);
      if (error instanceof EvalStop || attempt >= attempts || !/\(HTTP (429|5\d\d)\)$|timed out|fetch failed/iu.test(message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 15_000 * attempt));
    }
  }
}

export type Generation = { system: string; messages: Message[]; tools: readonly Tool[]; reply: Reply; ms: number };
export type NarratorRecord = {
  id: string;
  source: Record<string, unknown>;
  kit: string;
  system: string;
  tools: readonly Tool[];
  messages: ReturnType<typeof plainMessage>[];
  output: string;
  /** The assembled text the table heard (sealed NPC replies included). */
  heard: string;
  proseReview: unknown;
  /** Wall time of the narrator calls that produced the accepted draft. */
  narratorMs: number;
  judge?: { scores: JudgeScores; reason: string };
};

export type VoiceOptions = {
  /** A style reference the narrator sees after its request. */
  reference?: string;
  /** The Game Master's cue for this turn; the case planner drops it, as it runs without the Game Master context. */
  cue?: PlanCase["plan"]["narratorCue"];
  /** Rewrites the context the Game Master built for the narrator. */
  context?: (built: NarratorContextResult, request: NarratorContextRequest) => Promise<NarratorContextResult>;
};

/** Runs one case through the engine and the hosted Narrator path (Game Master context, validator, prose gate). */
export async function voiceCase(planCase: PlanCase, models: {
  brain: DmModel; narrator: Pick<DmModel, "generate">; proseGate: NonNullable<DmModel["proseGate"]>;
}, options: VoiceOptions = {}) {
  const { result, run } = await runCase(planCase);
  if (!run) return `plan: ${result.problem}`;
  const generations: Generation[] = [];
  let narratorMs = 0;
  // The narrator turns provider errors into a fallback; a spent budget must stop the run instead.
  let stop: EvalStop | undefined;
  const stopping = async <T>(call: () => Promise<T>) => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof EvalStop) stop ??= error;
      throw error;
    }
  };
  const gameMaster = createGameMasterContextSystem({ sessionId: run.sessionId, model: models.brain });
  const { context } = options;
  const contextSystem: DmContextSystem = context ? {
    ...gameMaster,
    buildNarratorContext: async (request) => context(await gameMaster.buildNarratorContext(request), request),
  } : gameMaster;
  contextSystem.onPlan?.(options.cue ? { ...run.execution.plan, narratorCue: options.cue } : run.execution.plan);
  const model: DmModel = {
    generate: (system, messages, tools) => stopping(() => models.brain.generate(system, messages, tools)),
    narrator: {
      async generate(system, messages, tools) {
        const asked = options.reference ? [...messages, { role: "user" as const, text: styleReference(options.reference) }] : messages;
        const started = performance.now();
        const reply = await stopping(() => withRetry(planCase.id, () =>
          models.narrator.generate(system, asked, tools)));
        const ms = performance.now() - started;
        narratorMs += ms;
        generations.push({ system, messages: [...messages], tools, reply, ms });
        return reply;
      },
    },
    proseGate: { generate: (system, messages, tools) => stopping(() => models.proseGate.generate(system, messages, tools)) },
  };
  const started = performance.now();
  const narration = await narrateTurnOutcome(model, {
    state: run.state, events: run.events, sessionId: run.sessionId, execution: run.execution, transcript: run.transcript, contextSystem,
  });
  if (stop) throw stop;
  return { narration, generations, narratorMs, turnMs: performance.now() - started };
}

/** Narrates one case with the teacher; returns a candidate record or why there is none. */
export async function narrateCase(planCase: PlanCase, models: {
  brain: DmModel; narrator: Pick<DmModel, "generate">; proseGate: NonNullable<DmModel["proseGate"]>;
}, reference?: string): Promise<NarratorRecord | string> {
  const voiced = await voiceCase(planCase, models, { reference });
  if (typeof voiced === "string") return voiced;
  const { narration, generations, narratorMs } = voiced;
  const reviews = narration.proseReviews ?? [];
  if (narration.fallback) return `fallback: ${JSON.stringify(narration.fallbackReasons ?? [])}`;
  const final = generations.at(-1);
  // Tool rounds continue a draft; any other narrator call after the first is a repair.
  const drafts = generations.filter(({ system, messages }) => system === final?.system && messages.at(-1)?.role !== "tool");
  if (drafts.length !== 1) return `repaired: accepted on draft ${drafts.length}`;
  if (reviews.length !== 1 || !reviews[0].accepted) {
    return `prose gate: ${JSON.stringify(reviews[0]?.hard ?? narration.fallbackReasons ?? "not accepted on the first attempt")}`;
  }
  const defects = Object.entries(reviews[0].scores ?? {}).filter(([, score]) => score === 0).map(([axis]) => axis);
  if (defects.length) return `prose gate: ${defects.join(", ")}`;
  if (!final?.reply.text) return "no narration";
  return {
    id: planCase.id, source: planCase.source, kit: planCase.situation.kit,
    system: final.system, tools: final.tools, messages: final.messages.map(plainMessage), output: final.reply.text,
    heard: narration.text, proseReview: reviews[0].scores, narratorMs: Math.round(narratorMs),
  };
}

/** Blind 1-5 judgment of the narration the table heard against the sealed facts of the turn. */
export async function judgeNarration(judge: Pick<DmModel, "generate">, record: NarratorRecord, heard: string) {
  const facts = record.messages.find((message) => message.role === "user");
  const reply = await judge.generate(judgeSystem, [{ role: "user", text: JSON.stringify({
    hechos: facts?.role === "user" ? JSON.parse(facts.text) as unknown : null, narracion: heard,
  }) }], []);
  return JSON.parse(reply.text ?? "") as { scores: JudgeScores; reason: string };
}

const readJsonl = <T>(path: string): T[] => existsSync(path)
  ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T) : [];

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      reference: { type: "string" }, teacher: { type: "string", default: "gpt-6.2-sol" },
      judge: { type: "string", default: "gpt-6.1-terra" },
      effort: { type: "string", default: "medium" }, "cap-usd": { type: "string" }, limit: { type: "string" },
      concurrency: { type: "string", default: "6" },
      "narrator-url": { type: "string" }, "narrator-model": { type: "string" },
    },
  });
  const [command, input, out] = positionals;
  const key = process.env.OPENAI_API_KEY;
  const cap = Number(values["cap-usd"]);
  if (command !== "generate" || !input || !out || !key || !(cap > 0)) {
    console.error("Usage: narrator-dataset generate <cases.jsonl> <out-dir> --cap-usd <n> [--reference <refs.jsonl>] [--teacher gpt-6.2-sol] [--judge gpt-6.1-terra] [--effort medium] [--limit n] [--concurrency 6] [--narrator-url http://127.0.0.1:8080/v1 --narrator-model <name>]   (OPENAI_API_KEY)");
    console.error("With --narrator-url the narrator under test is that OpenAI-compatible server instead of the teacher; omit --reference to score it as it would play.");
    process.exitCode = 2;
    return;
  }
  mkdirSync(out, { recursive: true });
  const resultsPath = join(out, "results.jsonl");
  const recordsPath = join(out, "narrations.jsonl");
  const reportPath = join(out, "report.json");
  // The cap covers every resumed run against this output directory, not just this one.
  const priorUsd = existsSync(reportPath) ? (JSON.parse(readFileSync(reportPath, "utf8")) as { spentUsd: number }).spentUsd : 0;
  if (priorUsd >= cap) throw new Error(`Already spent $${priorUsd.toFixed(2)} of the $${cap} cap`);
  const budget = new EvalBudget(cap - priorUsd);
  const teacher = values.teacher!;
  const effort = values.effort as "low" | "medium" | "high";
  const gate = "gpt-6.2-sol";
  const models = {
    brain: openai(key, teacher, effort, budget.intercept("brain", teacher)),
    narrator: values["narrator-url"]
      ? openaiCompatible(values["narrator-url"], values["narrator-model"] ?? "narrator", undefined, undefined, 300_000)
      : openai(key, teacher, effort, budget.intercept("narrator", teacher)),
    proseGate: openaiResponses(key, gate, "low", "default", budget.intercept("prose-gate", gate), 1024),
  };
  const judgeModel = values.judge!;
  const judge = openaiResponses(key, judgeModel, "low", "default", budget.intercept("judge", judgeModel), 1024, judgeFormat);
  const references = new Map(values.reference
    ? readJsonl<{ id: string; reference: string }>(values.reference).map(({ id, reference }) => [id, reference]) : []);
  const done = new Set(readJsonl<{ id: string }>(resultsPath).map(({ id }) => id));
  const pending = readCases(input).filter(({ id }) => !done.has(id)).slice(0, values.limit ? Number(values.limit) : undefined);
  const stored = (prefix: string, extension: string, text: string) => {
    const name = `${prefix}-${createHash("sha256").update(text).digest("hex").slice(0, 12)}.${extension}`;
    if (!existsSync(join(out, name))) writeFileSync(join(out, name), text);
    return name;
  };
  let stopped: string | undefined;
  let next = 0;
  const writeReport = () => {
    const { estimatedUsd, unconfirmedUsd, calls } = budget.report();
    const results = readJsonl<{ kept: boolean; problem?: string }>(resultsPath);
    const dropped: Record<string, number> = {};
    for (const { problem } of results) if (problem) dropped[problem.split(":")[0]] = (dropped[problem.split(":")[0]] ?? 0) + 1;
    const report = { teacher: values["narrator-url"] ? `${values["narrator-model"] ?? "narrator"} @ ${values["narrator-url"]}` : `${teacher} ${effort}`, proseGate: `${gate} low`, judge: `${judgeModel} low`, capUsd: cap,
      spentUsd: priorUsd + estimatedUsd + unconfirmedUsd, calls: calls.length, judged: results.length,
      kept: results.filter(({ kept }) => kept).length, dropped, remaining: pending.length - next, stopped };
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    return report;
  };
  const worker = async () => {
    while (!stopped && next < pending.length) {
      const planCase = pending[next++];
      try {
        const record = await narrateCase(planCase, models, references.get(planCase.id));
        if (typeof record === "string") {
          appendFileSync(resultsPath, JSON.stringify({ id: planCase.id, kept: false, problem: record }) + "\n");
          continue;
        }
        const judgment = await judgeNarration(judge, record, record.heard);
        const total = judgeAxes.reduce((sum, axis) => sum + judgment.scores[axis], 0);
        const low: string[] = judgeAxes.filter((axis) => judgment.scores[axis] < judgeFloor[axis]);
        if (!low.length && total < judgeTotal) low.push(`total ${total}`);
        appendFileSync(resultsPath, JSON.stringify({ id: planCase.id, kept: !low.length, ...judgment, heard: record.heard, narratorMs: record.narratorMs,
          ...(low.length && { problem: `judge: ${low.join(", ")}` }) }) + "\n");
        if (low.length) continue;
        const { system, tools, ...rest } = record;
        appendFileSync(recordsPath, JSON.stringify({ ...rest, system: stored("system", "md", system),
          tools: stored("tools", "json", JSON.stringify(tools, null, 2)), judge: judgment }) + "\n");
      } catch (error) {
        // The budget's stop is sticky; the case stays unrecorded so a rerun of the same --out picks it up.
        if (error instanceof EvalStop) stopped = error.message;
        else console.error(`${planCase.id}: ${error instanceof Error ? error.message : error}`);
      } finally {
        writeReport();
      }
    }
  };
  await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
  console.log(JSON.stringify(writeReport()));
}

if (process.argv[1]?.endsWith("narrator-dataset.js")) await main();
