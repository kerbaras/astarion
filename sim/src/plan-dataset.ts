// Brain-plan dataset tool: rebuilds a situation on a public kit, runs a hand-written plan through the real
// planner validator (planTurn) and engine (executeTurnPlan), and exports accepted plans as training records.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { replay, rulesetFor } from "@astarion/engine";
import type { CanonEvent, Command } from "@astarion/engine";
import type { D20Outcome } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { DmModel, Message, Tool } from "@astarion/brain";
import { advanceCombat, openEncounter } from "@astarion/brain/combat-driver";
import { createDefaultContextSystem } from "@astarion/brain/context";
import type { ContextNarrationEntry, ContextPlayerEntry, ContextTranscript } from "@astarion/brain/context";
import { starters } from "@astarion/chatroom/multiplayer";
import { buildSceneOutcome, renderSceneOutcome, replyAnswerRef, turnReplyLedger } from "@astarion/brain/scene-outcome";
import { owedReplies, planTurn } from "@astarion/brain/turn-plan";
import type { MessageReply, TurnPlan } from "@astarion/brain/turn-plan";
import { executeTurnPlan } from "@astarion/brain/turn-plan-executor";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const PLAN_TOOL = "submit_turn_plan";
type Job = keyof typeof starters;

export type PlanInput = { id: string; seat: string; text: string };
export type Beat = {
  inputs: PlanInput[];
  plan: Record<string, unknown>;
  mustAdvance?: boolean;
  /** What the table heard after this beat; only used for history beats, so later beats see it in tableMemory. */
  narration?: string;
};
export type Situation = {
  /** A directory under campaigns/ or a kit JSON path relative to the repository root. */
  kit: string;
  topologyId?: string;
  sceneId?: string;
  seed?: number;
  party: { id: string; name: string; job: Job; coins?: number }[];
  /** Kit NPCs present in the scene that start a fight before the first beat. */
  combat?: string[];
};
export type PlanCase = Beat & {
  id: string;
  source: Record<string, unknown>;
  situation: Situation;
  history?: Beat[];
};
type Call = { system: string; messages: Message[]; tools: readonly Tool[] };
export type CaseResult = {
  id: string;
  accepted: boolean;
  beat: number;
  problem?: string;
  intents?: { id: string; kind: string; status: string; summary?: string; rejection?: string }[];
  outcome?: string;
  call?: Call;
};

function kitPath(kit: string) {
  if (isAbsolute(kit) || kit.endsWith(".json")) return resolve(repoRoot, kit);
  return join(repoRoot, "campaigns", kit, "kit.json");
}

type Topology = { entrySceneId: string; routes: readonly { id: string; from: string; to: string }[] };

function routeTo(topology: Topology, sceneId: string) {
  const paths = new Map([[topology.entrySceneId, [] as Topology["routes"][number][]]]);
  for (const [from, path] of paths) {
    if (from === sceneId) return path;
    for (const route of topology.routes) {
      if (route.from === from && !paths.has(route.to)) paths.set(route.to, [...path, route]);
    }
  }
  throw new Error(`Scene ${sceneId} is not reachable from ${topology.entrySceneId}`);
}

function setup(situation: Situation, sessionId: string) {
  const kit = parseAdventurePackage(JSON.parse(readFileSync(kitPath(situation.kit), "utf8")));
  if (kit.schemaVersion !== 2) throw new Error(`${situation.kit} is not a runtime 2 kit`);
  if (kit.id === "icespire" || situation.kit.includes("icespire")) throw new Error("Private kits are not allowed");
  const ruleset = rulesetFor(kit.ruleset);
  if (!ruleset || ruleset.system) throw new Error(`Only the Astarion d20 ruleset is supported, not ${kit.ruleset.id}`);
  const store = new SqliteCanonLog(":memory:", ruleset);
  const ctx = { sessionId, actor: "dm" };
  const setupCtx = { sessionId, actor: "setup" };
  const topology = kit.kit.topologies.find(({ id }) => id === (situation.topologyId ?? kit.kit.topologies[0].id));
  if (!topology) throw new Error(`Unknown topology ${situation.topologyId}`);
  store.initialize(kit, situation.seed ?? 7, setupCtx, { topologyId: topology.id });
  store.record({ type: "enter_scene", sceneId: topology.entrySceneId, cause: { sourceId: "setup" } }, setupCtx);
  for (const route of routeTo(topology, situation.sceneId ?? topology.entrySceneId)) {
    store.record({ type: "enter_scene", sceneId: route.to, routeId: route.id, cause: { sourceId: "setup" } }, setupCtx);
  }
  for (const { id, name, job, coins } of situation.party) {
    const event = store.record({ type: "resolve_rule", action: "create_character",
      args: { id, name, job, ...starters[job], consumables: { pocion_vida: 1, pocion_mana: 0 }, coins: coins ?? 0 } }, setupCtx);
    if (event.type !== "rule_resolved") throw new Error("Expected a d20 rule result");
    const outcome = event.payload.outcome as D20Outcome;
    if (outcome.kind !== "character_created") throw new Error("Expected a d20 character");
    store.record({ type: "set_sheet", playerId: id, sheet: outcome.character }, setupCtx);
  }
  if (situation.combat?.length) {
    const record = (command: Command) => store.record(command, ctx);
    const read = () => replay(store.read());
    openEncounter(read, sessionId, situation.combat, record);
    advanceCombat(read, sessionId, record);
  }
  return { store, ctx };
}

const SESSION_ID = "dataset";

/** What the table holds once a case's final beat ran, for tools that narrate it. */
export type CaseRun = {
  sessionId: string;
  events: CanonEvent[];
  state: ReturnType<typeof replay>;
  execution: ReturnType<typeof executeTurnPlan>;
  transcript: ContextTranscript;
};

/** Runs every beat of a case; a beat is accepted only if the validator takes its plan on the first call. */
export async function validateCase(planCase: PlanCase): Promise<CaseResult> {
  return (await runCase(planCase)).result;
}

/** Like validateCase, and for an accepted case also the table as its final beat left it. */
export async function runCase(planCase: PlanCase): Promise<{ result: CaseResult; run?: CaseRun }> {
  const { store, ctx } = setup(planCase.situation, SESSION_ID);
  try {
    return await runBeats(planCase, store, ctx);
  } finally {
    store.close();
  }
}

async function runBeats(planCase: PlanCase, store: SqliteCanonLog, ctx: { sessionId: string; actor: string }):
  Promise<{ result: CaseResult; run?: CaseRun }> {
  const sessionId = SESSION_ID;
  const names = new Map(planCase.situation.party.map(({ id, name }) => [id, name]));
  const narration: ContextNarrationEntry[] = [];
  const players: ContextPlayerEntry[] = [];
  const beats = [...(planCase.history ?? []), planCase];
  const ledgers: { replyLedger: MessageReply[]; intents: TurnPlan["intents"] }[] = [];
  for (const [index, beat] of beats.entries()) {
    const events: CanonEvent[] = store.read();
    const head = events.at(-1)?.seq ?? 0;
    const state = replay(events);
    const visits = state.sceneWorld?.visits.get(sessionId);
    const transcript: ContextTranscript = { enteredAt: visits?.at(-1)?.entered.seq ?? 0, narration, players, rolls: [], names };
    const calls: Call[] = [];
    const model: DmModel = {
      async generate(system, messages, tools) {
        calls.push({ system, messages: [...messages], tools });
        return { calls: [{ id: "plan", name: PLAN_TOOL, args: beat.plan }] };
      },
    };
    const fail = (problem: string) => ({ result: { id: planCase.id, accepted: false, beat: index, problem, ...(calls[0] && { call: calls[0] }) } });
    let plan: TurnPlan;
    try {
      plan = await planTurn(model, {
        runId: sessionId, turn: index + 1, sessionId, state, events, inputs: beat.inputs,
        mustAdvance: beat.mustAdvance ?? Boolean(state.sessions.get(sessionId)?.combat),
        contextSystem: createDefaultContextSystem({ sessionId, model }), transcript, owedReplies: owedReplies(ledgers),
      });
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    if (calls.length > 1) {
      const feedback = calls[1].messages.slice(calls[0].messages.length)
        .flatMap((message) => message.role === "user" ? [message.text] : []);
      return fail(feedback.join("\n") || "The planner asked for another attempt");
    }
    let outcome: string;
    let intents: CaseResult["intents"];
    let execution: CaseRun["execution"];
    try {
      execution = executeTurnPlan(plan, store, ctx);
      intents = execution.results.map(({ intentId, kind, status, summary, rejection }) => ({
        id: intentId, kind, status, ...(summary && { summary }), ...(rejection && { rejection: rejection.message }),
      }));
      const after = store.read();
      const scene = buildSceneOutcome({ events: after, state: replay(after), sessionId, execution, delivered: [] });
      outcome = renderSceneOutcome(scene);
      // Without a narrator, an owed reply counts as paid once its answer reaches the rendered outcome.
      const refs = new Set(scene.beats.map(({ ref }) => ref));
      const answered = (plan.replyAnswers ?? []).flatMap(({ id }) => refs.has(replyAnswerRef(id)) ? [id] : []);
      // The planner drops an answer that only retells what the table heard, so check the answers the case wrote.
      const unheard = ((beat.plan.replyAnswers ?? []) as { id: string }[]).find(({ id }) => !answered.includes(id));
      if (unheard) {
        return fail(`Owed reply ${unheard.id} never reaches the table: its answer retells what was heard or names something the table has not heard yet`);
      }
      ledgers.push({ replyLedger: turnReplyLedger(execution, after, answered), intents: plan.intents });
    } catch (error) {
      return fail(`Engine: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const { seat, text } of beat.inputs) {
      players.push({ afterNarration: narration.length, afterRoll: head, playerId: seat, text });
    }
    if (index < beats.length - 1) {
      if (beat.narration) {
        narration.push({ cursor: narration.length + 1, seq: store.read().at(-1)?.seq ?? head, turn: index + 1, kind: "dm", text: beat.narration });
      }
      continue;
    }
    const finalEvents = store.read();
    const finalState = replay(finalEvents);
    // Like the hosted table, the Narrator files dialogue against the scene the turn ended in.
    const enteredAt = finalState.sceneWorld?.visits.get(sessionId)?.at(-1)?.entered.seq ?? transcript.enteredAt;
    return {
      result: { id: planCase.id, accepted: true, beat: index, intents, outcome, call: calls[0] },
      run: { sessionId, events: finalEvents, state: finalState, execution, transcript: { ...transcript, enteredAt } },
    };
  }
  throw new Error("unreachable");
}

/** The Brain's view of a case: the exact user message the planner model would receive for the final beat. */
export async function caseContext(planCase: PlanCase) {
  const probe = { ...planCase, plan: { intents: [], decision: "wait" } };
  const result = await validateCase(probe).catch((error: unknown) => ({ problem: String(error) }) as CaseResult);
  if (!("call" in result) || !result.call) {
    const message = (result as CaseResult).problem ?? "";
    throw new Error(`Could not build the context: ${message}`);
  }
  const first = result.call.messages[0];
  return first.role === "user" ? JSON.parse(first.text) as unknown : undefined;
}

export function readCases(path: string): PlanCase[] {
  if (statSync(path).isDirectory()) {
    return readdirSync(path).filter((name) => /\.jsonl?$/.test(name)).sort()
      .flatMap((name) => readCases(join(path, name)));
  }
  const text = readFileSync(path, "utf8").trim();
  if (!text) return [];
  return text.startsWith("[") ? JSON.parse(text) as PlanCase[]
    : text.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as PlanCase);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "context") {
    for (const planCase of readCases(args[0])) {
      console.log(JSON.stringify({ id: planCase.id, context: await caseContext(planCase) }, null, 2));
    }
    return;
  }
  if (command === "validate" || command === "export") {
    const [input, output] = args;
    const results = [];
    for (const planCase of readCases(input)) {
      const result = await validateCase(planCase);
      results.push({ planCase, result });
      const label = result.accepted ? "accepted" : `REJECTED beat ${result.beat}`;
      console.log(`${label}\t${planCase.id}${result.problem ? `\t${result.problem.replaceAll("\n", " ")}` : ""}`);
      if (result.accepted && command === "validate" && process.env.SHOW_OUTCOME) {
        console.log(JSON.stringify(result.intents), "\n", result.outcome);
      }
    }
    const accepted = results.filter(({ result }) => result.accepted);
    console.log(`${accepted.length}/${results.length} accepted`);
    if (command === "export" && output) {
      mkdirSync(output, { recursive: true });
      const stored = (prefix: string, extension: string, text: string) => {
        const name = `${prefix}-${createHash("sha256").update(text).digest("hex").slice(0, 12)}.${extension}`;
        writeFileSync(join(output, name), text);
        return name;
      };
      writeFileSync(join(output, "plans.jsonl"), accepted.map(({ planCase, result }) => JSON.stringify({
        id: planCase.id,
        source: planCase.source,
        kit: planCase.situation.kit,
        system: stored("system", "md", result.call!.system),
        tools: stored("tools", "json", JSON.stringify(result.call!.tools, null, 2)),
        messages: result.call!.messages,
        plan: { name: PLAN_TOOL, arguments: planCase.plan },
        engine: { intents: result.intents, outcome: result.outcome },
      })).join("\n") + (accepted.length ? "\n" : ""));
    }
    if (accepted.length !== results.length) process.exitCode = 1;
    return;
  }
  console.error("Usage: plan-dataset context <cases> | validate <cases> | export <cases> <out-dir> (cases: a .json/.jsonl file or a directory of them)");
  process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
