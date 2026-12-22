import { agentEffectSchema, commit, propose } from "@astarion/engine";
import type { CanonEvent, Command, EventContext, Projection, Ruleset } from "@astarion/engine";
import { DIFFICULTIES, difficultyIdSchema, rangoForLevel, skillIdSchema, statIdSchema } from "@astarion/engine/rulesets/d20";
import { systemTable } from "./system-table.js";
import type { CharacterSheet, SkillId, StatId } from "@astarion/engine/rulesets/d20";
import { z } from "zod";
import type {
  BrainContextRequest, ContextBundle, ContextTool, DmContextSystem, DmContextSystemFactory,
} from "./context-system.js";
import type { CanonStore } from "./index.js";
import type { DmModel, Tool } from "./model.js";
import { observeTool, withModelRole } from "./observability.js";
import { currentScene, RULES_SOURCE, ruleEntries, sceneRuleEntries, searchRules } from "./rules-manual.js";
import type { RuleEntry } from "./rules-manual.js";
import { keywordSearch, rulesTextFor } from "./rules-index.js";
import type { RulesShelf } from "./rules-index.js";
import type { RulesSearch } from "./rules-index.js";
import { executeTurnPlan } from "./turn-plan-executor.js";
import type { PlanExecutionResult } from "./turn-plan-executor.js";
import { projectCharacterSheets, turnPlanIntentSchema } from "./turn-plan.js";
import type { IntentResult, TurnPlan } from "./turn-plan.js";

export type { RuleEntry, RuleEntryKind } from "./rules-manual.js";


const rulingSchema = z.strictObject({
  roll: z.enum(["none", "impossible", "authored_check", "recall", "check", "attack"])
    .describe("none: sin tirada; impossible: la acción no puede lograrse; authored_check: una prueba de sceneChecks; recall: un recuerdo de recalls; check: Prueba improvisada; attack: ataque contra DEF."),
  checkId: z.string().optional().describe("Para authored_check: id de sceneChecks."),
  recallId: z.string().optional().describe("Para recall: id de recalls."),
  stat: statIdSchema.optional().describe("Para check: el atributo que se prueba."),
  skill: skillIdSchema.optional().describe("Para check: la habilidad entrenable que aplica, si alguna."),
  difficulty: difficultyIdSchema.optional().describe("Para check: la banda de dificultad."),
  edge: z.enum(["ventaja", "desventaja"]).optional().describe("Solo si una regla citada la otorga."),
  reason: z.string().trim().min(1).max(400).describe("Por qué esa tirada (o ninguna), en una o dos frases."),
  citations: z.array(z.string()).max(6).describe("ids de las entradas del manual que fundamentan el fallo."),
});
export type RulekeeperRuling = z.infer<typeof rulingSchema>;

const jsonSchema = (schema: z.ZodType) => {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(schema, { target: "draft-7", io: "input" });
  return parameters;
};

const RULING_TOOL: Tool = {
  name: "submit_ruling",
  description: "Entregá el fallo del Rulekeeper sobre qué tirada exige la acción.",
  parameters: jsonSchema(rulingSchema),
};

export const RULEKEEPER_SYSTEM = `Sos el Rulekeeper de una mesa de rol con un d20 propio. Decidís qué tirada exige una acción declarada usando solo el manual y la escena que recibís; no narrás ni inventás reglas.
- Si una prueba de sceneChecks cubre la acción, usá roll:"authored_check" con su checkId. Si el héroe intenta recordar algo de recalls, usá roll:"recall" con su recallId.
- Pedí tirada solo si hay riesgo real y el resultado es incierto. Si es trivial o pura conversación, usá roll:"none"; si es imposible, roll:"impossible". En ambos casos explicá por qué.
- Para una Prueba improvisada (roll:"check") elegí stat, skill si una habilidad entrenable aplica, y difficulty según la tabla del manual.
- En combate, golpear a un enemigo es roll:"attack".
- Marcá edge (ventaja o desventaja) solo cuando una regla citada lo otorga: Ayuda, condiciones, armadura pesada en Sigilo.
- Citá en citations los id de las entradas que usaste.
Respondé solo llamando submit_ruling.`;

type SettledRuling =
  | { ok: true; ruling: Record<string, unknown>; intent: Record<string, unknown> | null }
  | { ok: false; error: string };

/** Checks a ruling against canon: authored checks keep their authored stat and DC, and every roll names what it tests. */
export function settleRuling(
  ruling: RulekeeperRuling, state: Projection, sessionId: string, actor: CharacterSheet | undefined, citable: ReadonlySet<string>,
): SettledRuling {
  const scene = currentScene(state, sessionId);
  const citations = ruling.citations.filter((id) => citable.has(id));
  const base = { roll: ruling.roll, reason: ruling.reason, citations, ...(ruling.edge && { edge: ruling.edge }) };
  const tested = (stat: StatId, skill: SkillId | undefined, dc: number) => {
    const trained = Boolean(skill && actor?.trainedSkills.includes(skill));
    return {
      stat, ...(skill && { skill }), dc, trained,
      ...(actor && { bonus: actor.stats[stat] + (trained ? rangoForLevel(actor.level) : 0) }),
    };
  };
  switch (ruling.roll) {
    case "authored_check": {
      const check = scene?.checks?.find(({ id }) => id === ruling.checkId);
      if (!check) return { ok: false, error: `La escena no tiene la prueba ${ruling.checkId ?? "(sin checkId)"}.` };
      return { ok: true, ruling: { ...base, checkId: check.id, ...tested(check.stat, check.skill, check.dc) },
        intent: { kind: "check", checkId: check.id } };
    }
    case "recall": {
      const recall = scene?.recalls?.find(({ id }) => id === ruling.recallId);
      if (!recall) return { ok: false, error: `La escena no tiene el recuerdo ${ruling.recallId ?? "(sin recallId)"}.` };
      return { ok: true, ruling: { ...base, recallId: recall.id, difficulty: recall.difficulty,
        ...tested(recall.stat, recall.skill, DIFFICULTIES[recall.difficulty]) },
      intent: { kind: "improvise", recallId: recall.id } };
    }
    case "check": {
      if (!ruling.stat || !ruling.difficulty) return { ok: false, error: "Una Prueba improvisada necesita stat y difficulty." };
      return { ok: true, ruling: { ...base, difficulty: ruling.difficulty, ...tested(ruling.stat, ruling.skill, DIFFICULTIES[ruling.difficulty]) },
        intent: { kind: "improvise", improvisation: { roll: "check", stat: ruling.stat, difficulty: ruling.difficulty,
          ...(ruling.skill && { skill: ruling.skill }) } } };
    }
    case "attack":
      return { ok: true, ruling: base, intent: { kind: "attack" } };
    case "none":
    case "impossible":
      return { ok: true, ruling: base, intent: null };
  }
}

const lookupArgs = z.strictObject({
  query: z.string().trim().min(1).max(200).describe("Regla, hechizo, objeto o criatura. Usá el nombre exacto o ID para ver sus datos completos."),
  kinds: z.array(z.enum(["rule", "spell", "item", "creature", "check"])).optional().describe("Filtrá por tipo de entrada."),
});
const searchArgs = z.strictObject({
  query: z.string().trim().min(1).max(300).describe("La duda de reglas, en inglés como el texto: \"attack a prone target from 5 feet\", \"Grappled\"."),
});
const sectionLimit = 3;
const sectionLength = 5_000;
const rulingArgs = z.strictObject({
  actor: z.string().min(1).describe("ID del héroe que actúa."),
  action: z.string().trim().min(1).max(400).describe("La acción declarada, en palabras del jugador."),
});
const previewArgs = z.strictObject({
  intents: z.array(turnPlanIntentSchema).min(1).max(8)
    .describe("Intents borrador con el mismo formato de submit_turn_plan."),
});

/** The Rulekeeper as a consultant: cited rule answers and rulings, no dry runs. */
export const RULEKEEPER_LOOKUP_ADDENDUM = `Rulekeeper: es tu experto en reglas y la única vía de tus propuestas al motor. Cada intent de submit_turn_plan llega al motor a través de él; el motor valida, tira los dados y escribe el canon.
- rules_lookup cita el manual (docs/v2/rules.md), hechizos, objetos y criaturas del kit, y las pruebas autorizadas de la escena. Ante una pregunta de reglas, consultalo y, si la respuesta no es sobre la propia ficha, agregá al intent query un ruleAnswer: text en castellano rioplatense, sustentado solo por lo citado, y citations con los id de entradas rule, spell o item del manual. Las criaturas del kit y las pruebas de la escena son solo para vos: no las cites ante los jugadores. Sin cita no hay respuesta.`;

export const RULEKEEPER_APPLY_ADDENDUM = `- apply valida un efecto temporal sin escribir canon. Si devuelve proposal, copiala a tableActions.applyEffects para confirmarlo; no lo des por hecho hasta el commit.`;

export const RULEKEEPER_CONSULT_ADDENDUM = `${RULEKEEPER_LOOKUP_ADDENDUM}
- rules_ruling decide qué Prueba o ataque exige una acción dudosa y devuelve el intent que la expresa; no fijes vos stat ni dificultad.
${RULEKEEPER_APPLY_ADDENDUM}`;

export const RULEKEEPER_ADDENDUM = `${RULEKEEPER_CONSULT_ADDENDUM}
- rules_preview valida intents borrador contra el motor sin escribir canon ni revelar resultados: legal, needs_roll, rejected con el motivo, rolls_at_commit si el motor tirará al confirmarla (por ejemplo, la iniciativa al abrir un combate), o after_roll si depende de una tirada todavía pendiente.`;

/** The rules-text line of the Rulekeeper brief, for tables with a rules text to search. */
export function rulesTextAddendum(state: Projection, shelf: RulesShelf = rulesTextFor) {
  const text = shelf(state.run.ruleset);
  return text ? `\n- rules_search busca en el texto de reglas del ${text.source} (en inglés), una sección por resultado, por significado y por palabra exacta (Prone, Grappled, Opportunity Attack). Ante un caso borde que rules_lookup no cubre, consultalo; respondé solo con lo que dice la sección y poné su id en citations. El texto aclara la regla; tiradas, daño y estados los decide el motor.` : "";
}

export type RulingRequest = Pick<BrainContextRequest, "sessionId" | "state">;

/** Asks the Rulekeeper model which roll a declared action needs, then settles its answer against canon. */
export async function requestRuling(
  model: Pick<DmModel, "generate">, { state, sessionId }: RulingRequest, entries: readonly RuleEntry[], actorId: string, action: string,
): Promise<{ error: string } | { actor: CharacterSheet; ruling: Record<string, unknown>; intent: Record<string, unknown> | null }> {
  const actor = projectCharacterSheets(state).get(actorId);
  if (!actor) return { error: `Héroe desconocido: ${actorId}` };
  const scene = currentScene(state, sessionId);
  const offered = [
    ...entries.filter(({ source }) => source === `${RULES_SOURCE}#core-roll`),
    ...searchRules(entries.filter(({ kind }) => kind !== "check"), action, { limit: 8 }),
  ].filter((entry, i, all) => all.findIndex(({ id }) => id === entry.id) === i);
  const brief = {
    action,
    actor: {
      id: actor.id, name: actor.name, job: actor.job, level: actor.level, stats: actor.stats, armor: actor.armor,
      trainedSkills: actor.trainedSkills, jobSkills: actor.jobSkills, conditions: actor.conditions.map(({ kind }) => kind),
    },
    inCombat: Boolean(state.sessions.get(sessionId)?.combat),
    sceneChecks: (scene?.checks ?? []).map(({ id, stat, skill, dc, reason }) => ({ id, stat, skill, dc, reason })),
    recalls: (scene?.recalls ?? []).map(({ id, subject, stat, skill, difficulty }) => ({ id, subject, stat, skill, difficulty })),
    manual: offered.map(({ id, text }) => ({ id, text })),
  };
  const reply = await withModelRole("rulekeeper", () =>
    model.generate(RULEKEEPER_SYSTEM, [{ role: "user", text: JSON.stringify(brief) }], [RULING_TOOL]));
  const call = reply.calls?.find(({ name }) => name === RULING_TOOL.name);
  if (!call) return { error: "El Rulekeeper no entregó un fallo." };
  const ruling = rulingSchema.safeParse(call.args);
  if (!ruling.success) return { error: z.prettifyError(ruling.error) };
  const settled = settleRuling(ruling.data, state, sessionId, actor,
    new Set([...offered.map(({ id }) => id), ...sceneRuleEntries(state, sessionId).map(({ id }) => id)]));
  return settled.ok ? { actor, ruling: settled.ruling, intent: settled.intent } : { error: settled.error };
}

function rulesSearchTool(text: ReturnType<RulesShelf>, search: RulesSearch,
  traced: (name: string, args: unknown, run: () => Promise<object> | object) => Promise<object> | object,
  invalid: (error: z.ZodError) => object): ContextTool[] {
  if (!text) return [];
  return [{
    tool: { name: "rules_search", description: `Busca en el texto de reglas del ${text.source} por significado y por palabra exacta; devuelve secciones citables.`, parameters: jsonSchema(searchArgs) },
    execute: (args) => traced("search", args, async () => {
      const parsed = searchArgs.safeParse(args);
      if (!parsed.success) return invalid(parsed.error);
      const { sections, mode } = await search(text, parsed.data.query, sectionLimit);
      return { mode, sections: sections.map(({ id, title, source, text }) =>
        ({ id, title, source, text: text.length > sectionLength ? `${text.slice(0, sectionLength)}…` : text })) };
    }),
  }];
}

/** The Rulekeeper's Brain tools for one planning request; `shelf` is the rules text this table may search. */
export function rulekeeperTools(model: Pick<DmModel, "generate">, request: BrainContextRequest, search: RulesSearch = keywordSearch,
  shelf: RulesShelf = rulesTextFor): ContextTool[] {
  const { state, sessionId } = request;
  let entries: readonly RuleEntry[] | undefined;
  const entriesForTurn = () => entries ??= ruleEntries(state, sessionId);
  const traced = (name: string, args: unknown, run: () => Promise<object> | object) =>
    withModelRole("rulekeeper", () => observeTool({ id: `rulekeeper-${name}-${request.turn}`, name: `rulekeeper.${name}`, args }, run));
  const invalid = (error: z.ZodError) => ({ error: z.prettifyError(error) });
  const tools: ContextTool[] = [
    {
      tool: { name: "apply", description: "Propone un efecto temporal sobre un objetivo del canon, por minutos de juego.", parameters: jsonSchema(agentEffectSchema) },
      execute: (args) => traced("apply", args, () => {
        const parsed = agentEffectSchema.safeParse(args);
        if (!parsed.success) return invalid(parsed.error);
        try {
          propose(request.events, { type: "apply_effect", ...parsed.data }, { sessionId, actor: "dm" });
          return { proposal: parsed.data };
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          return { error: error.message };
        }
      }),
    },
    {
      tool: { name: "rules_lookup", description: "Busca en el manual de reglas, hechizos, objetos, criaturas y pruebas de la escena.", parameters: jsonSchema(lookupArgs) },
      execute: (args) => traced("lookup", args, () => {
        const parsed = lookupArgs.safeParse(args);
        if (!parsed.success) return invalid(parsed.error);
        return { matches: searchRules(entriesForTurn(), parsed.data.query, { kinds: parsed.data.kinds, limit: 6 }) };
      }),
    },
    ...rulesSearchTool(shelf(state.run.ruleset), search, traced, invalid),
    {
      tool: { name: "rules_ruling", description: "Pide al Rulekeeper qué tirada exige una acción y el intent que la expresa.", parameters: jsonSchema(rulingArgs) },
      execute: (args) => traced("ruling", args, async () => {
        const parsed = rulingArgs.safeParse(args);
        if (!parsed.success) return invalid(parsed.error);
        const ruled = await requestRuling(model, request, entriesForTurn(), parsed.data.actor, parsed.data.action);
        return "error" in ruled ? ruled : { ruling: ruled.ruling, intent: ruled.intent };
      }),
    },
    {
      tool: { name: "rules_preview", description: "Valida intents borrador contra el motor sin escribir canon ni tirar dados.", parameters: jsonSchema(previewArgs) },
      execute: (args) => traced("preview", args, () => {
        const parsed = previewArgs.safeParse(args);
        if (!parsed.success) return invalid(parsed.error);
        return previewIntents(parsed.data.intents, request);
      }),
    },
  ];
  return systemTable(state.run.ruleset) ? tools.filter(({ tool }) => tool.name !== "rules_ruling") : tools;
}

/** A copy of the log that takes proposals through the engine without touching the real store. */
function scratchStore(events: readonly CanonEvent[]): CanonStore {
  const log = [...events];
  return {
    read: () => log,
    record(command: Command, context: EventContext, ruleset?: Ruleset) {
      const [event, ...followUps] = commit(log, command, context, ruleset);
      log.push(event, ...followUps);
      return event;
    },
  };
}

type PreviewVerdict =
  | { intentId: string; verdict: "legal" | "not_chosen" | "after_roll" | "rolls_at_commit" }
  | { intentId: string; verdict: "needs_roll"; roll?: { playerId: string; label: string; roll: string } }
  | { intentId: string; verdict: "rejected"; code: string; reason: string; alternatives: string[] };

function verdict(result: IntentResult, pendingRoll: PlanExecutionResult["pendingRoll"]): PreviewVerdict {
  const { intentId } = result;
  switch (result.status) {
    case "rejected":
      return { intentId, verdict: "rejected", code: result.rejection?.code ?? "rejected",
        reason: result.rejection?.message ?? "El motor rechazó la propuesta.", alternatives: result.rejection?.alternatives ?? [] };
    case "awaiting_roll":
      return { intentId, verdict: "needs_roll",
        ...(pendingRoll?.intentId === intentId && { roll: { playerId: pendingRoll.playerId, label: pendingRoll.label, roll: pendingRoll.roll } }) };
    case "applied":
      return { intentId, verdict: "legal" };
    case "not_chosen":
      return { intentId, verdict: "not_chosen" };
  }
}

/**
 * The intent whose commit draws the first die: the one that records it, or else the one that ended the hero's
 * turn and so handed initiative to enemies that roll after the plan.
 */
function drawingIntent(results: readonly IntentResult[], firstDraw: number) {
  const own = results.findIndex(({ eventSeqs }) => eventSeqs.some((seq) => seq >= firstDraw));
  if (own >= 0) return own;
  const handOff = results.map(({ status, spentAction, kind }) => status === "applied" && (spentAction || kind === "pass_turn"))
    .lastIndexOf(true);
  return handOff >= 0 ? handOff : results.length - 1;
}

/**
 * Runs draft intents through the engine on a scratch copy of canon; the real log is untouched. Player rolls
 * stop at the request, and an intent whose commit would draw dice (opening combat rolls initiative, ending a turn
 * hands it to enemies that attack) is reported as `rolls_at_commit` with everything after it withheld, so the Brain learns legality and
 * what must be rolled, never an outcome. An intent the plan never reached behind a pending player roll is checked
 * on its own unless it depends on, or is a fallback for, another.
 */
export function previewIntents(intents: TurnPlan["intents"], request: Pick<BrainContextRequest, "sessionId" | "turn" | "state" | "events">) {
  const run = (draft: TurnPlan["intents"]): PreviewVerdict[] => {
    const plan: TurnPlan = { runId: request.sessionId, turn: request.turn, sequence: request.state.seq, inputs: [], intents: draft };
    const store = scratchStore(request.events);
    const execution = executeTurnPlan(plan, store, { sessionId: request.sessionId, actor: "dm" },
      { manualRolls: true, stepId: "rulekeeper-preview" });
    const firstDraw = store.read().slice(request.events.length).find(({ rng }) => rng.length > 0)?.seq;
    const rolling = firstDraw === undefined ? -1 : drawingIntent(execution.results, firstDraw);
    return execution.results.map((result, i) => rolling >= 0 && i >= rolling
      ? { intentId: result.intentId, verdict: i === rolling ? "rolls_at_commit" : "after_roll" }
      : verdict(result, execution.pendingRoll));
  };
  try {
    const results = run(intents);
    const reached = new Set(results.map(({ intentId }) => intentId));
    const rolled = results.some(({ verdict }) => verdict === "rolls_at_commit");
    for (const intent of intents.filter(({ id }) => !reached.has(id))) {
      results.push(...rolled || intent.dependsOn?.length || intent.fallbackFor
        ? [{ intentId: intent.id, verdict: "after_roll" } as const] : run([intent]));
    }
    return { committed: false, results };
  } catch (error) {
    return { committed: false, error: error instanceof Error ? error.message : "El motor no pudo evaluar la propuesta." };
  }
}

/** The single gate between the Brain's plan and canon: the engine adjudicates and records each intent, traced as `rulekeeper.commit`. */
export function commitTurnPlan(...args: Parameters<typeof executeTurnPlan>): PlanExecutionResult {
  const [plan] = args;
  return withModelRole("rulekeeper", () => observeTool(
    { id: `rulekeeper-commit-${plan.runId}-${plan.turn}`, name: "rulekeeper.commit", args: { turn: plan.turn, intents: plan.intents } },
    () => executeTurnPlan(...args),
  ));
}

/** Adds the Rulekeeper's tools to any context system's Brain bundle; narrator context and state stay the base system's. */
export function withRulekeeper(createBase: DmContextSystemFactory): DmContextSystemFactory {
  return (init) => {
    const base = createBase(init);
    const system: DmContextSystem = {
      id: `${base.id}+rulekeeper`,
      async buildBrainContext(request): Promise<ContextBundle> {
        const bundle = await base.buildBrainContext(request);
        return {
          ...bundle,
          systemAddendum: [bundle.systemAddendum, RULEKEEPER_ADDENDUM + rulesTextAddendum(request.state, init.rulesShelf)].filter(Boolean).join("\n\n"),
          tools: [...bundle.tools ?? [], ...rulekeeperTools(init.model, request, init.rulesSearch, init.rulesShelf)],
          maxToolRounds: Math.max(bundle.maxToolRounds ?? 0, 3),
        };
      },
      buildNarratorContext: (request) => base.buildNarratorContext(request),
      ...(base.onTurnEnd && { onTurnEnd: (request) => base.onTurnEnd!(request) }),
      ...(base.exportState && { exportState: () => base.exportState!() }),
      ...(base.close && { close: () => base.close!() }),
    };
    return system;
  };
}
