import { conditionHolds, defeatedNpcInScene, hasFeatureReach, locationExits, presentHeroes, routeBlocker, stakesCheckBlocker } from "@astarion/engine";
import { characterSheetSchema, DIFFICULTIES, rangoForLevel, statIdSchema } from "@astarion/engine/rulesets/d20";
import type { DifficultyId, SkillId, StatId } from "@astarion/engine/rulesets/d20";
import type { SceneCondition, StakesCheckDefinition } from "@astarion/package-schema";
import { z } from "zod";
import type { BrainContextRequest, ContextTool } from "./context-system.js";
import type { GatedCue } from "./gm-storyteller-context.js";
import { observeTool, withModelRole } from "./observability.js";
import { hiddenFeature } from "./table-knowledge.js";
import type { TurnPlanIntent } from "./turn-plan.js";

const argsSchema = z.strictObject({
  actor: z.string().min(1).describe("ID del héroe que investiga."),
  target: z.string().trim().min(1).max(240).describe("Qué investiga el héroe en la escena."),
  method: z.string().trim().min(1).max(200).optional().describe("Cómo lo intenta, según lo que declaró."),
});
const { $schema: _dialect, ...parameters } = z.toJSONSchema(argsSchema, { target: "draft-7", io: "input" });
const note = "Esto solo propone intents. Enviá el elegido en submit_turn_plan con id y el span literal del jugador; el motor valida, tira y registra. Un improvise de investigación lleva improvisation.finding con el dato concreto que revela si supera la prueba. No pases secretos al narrador: narrá solo hallazgos públicos confirmados por el motor.";

const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const stopwords = new Set(["con", "que", "del", "las", "los", "una", "por", "the", "for", "buscar", "revisar",
  "investigar", "inspeccionar", "inspect", "search", "look"]);
const tokens = (text: string) => text.split(" ").filter((word) => word.length >= 3 && !stopwords.has(word));

function targetMatcher(target: string) {
  const query = normalize(target);
  const words = tokens(query);
  return (...fields: (string | undefined)[]) => {
    let score = 0;
    for (const field of fields) {
      if (!field || !query) continue;
      const value = normalize(field);
      if (value === query) return 3;
      if (!value) continue;
      if (query.length >= 3 && ` ${value} `.includes(` ${query} `)
        || value.length >= 3 && ` ${query} `.includes(` ${value} `)) score = Math.max(score, 2);
      else if (tokens(value).some((word) => words.includes(word))) score = Math.max(score, 1);
    }
    return score;
  };
}

const successEdges = (check: StakesCheckDefinition) => [...check.success, ...check.natural20];
const nonSearchSkills = new Set<SkillId>(["atletismo", "acrobacia", "sigilo", "persuadir", "enganar", "intimidar"]);

function cueRoll(requiredCheck = ""): [StatId, SkillId | undefined, DifficultyId] {
  const text = normalize(requiredCheck);
  const stat = statIdSchema.safeParse(text.match(/\b(?:per|int|fue|agi|vit)\b/u)?.[0].toUpperCase());
  const chosen = stat.success ? stat.data : "PER";
  const dc = Number(text.match(/\b(?:cd|dc)\s*(\d+)\b/u)?.[1] ?? text.match(/\b(\d+)\b/u)?.[1] ?? 12);
  const difficulty = dc <= 10 ? "facil" : dc <= 13 ? "media" : dc <= 16 ? "dificil" : "muy_dificil";
  return [chosen, chosen === "INT" ? "investigar" : chosen === "PER" ? "percibir" : undefined, difficulty];
}

type IntentProposal = Omit<TurnPlanIntent, "id" | "span">;
type Match = {
  kind: "check" | "feature" | "body" | "gatedCue" | "route";
  id: string;
  name?: string;
  checkId?: string;
  needsRoll: boolean;
  stat?: StatId;
  skill?: SkillId;
  dc?: number;
  bonus?: number;
  alreadyResolved?: true;
  blocked?: string;
  inReach?: boolean;
  hiddenFromNarrator?: true;
  gatedCueId?: string;
  secret?: string;
  intent?: IntentProposal;
};

export function investigateInContext(request: BrainContextRequest, args: unknown, gatedCues: readonly GatedCue[] = []) {
  const parsed = argsSchema.safeParse(args);
  if (!parsed.success) return { error: z.prettifyError(parsed.error) };
  const { actor, target } = parsed.data;
  const { state, sessionId, planContext } = request;
  const world = state.sceneWorld;
  const session = state.sessions.get(sessionId);
  const scene = session?.sceneId ? world?.scenes.get(session.sceneId) : undefined;
  const hero = characterSheetSchema.safeParse(state.party.get(actor)?.sheet);
  if (!world || !scene || !hero.success || hero.data.id !== actor || !presentHeroes(state, sessionId).includes(actor)
    || hero.data.hp <= 0 || hero.data.caido || hero.data.deathSaves.dead || session?.escapePositions?.has(actor)
    || hero.data.conditions.some(({ kind }) => kind === "aturdido")) {
    return { error: "El actor debe ser un héroe consciente presente en la escena activa." };
  }
  const bonus = (stat: StatId, skill?: SkillId) => hero.data.stats[stat]
    + (skill && hero.data.trainedSkills.includes(skill) ? rangoForLevel(hero.data.level) : 0);
  const bonuses = { INT: bonus("INT", "investigar"), PER: bonus("PER", "percibir") };
  const improvise = (stat: StatId, skill: SkillId | undefined, difficulty: DifficultyId) => ({
    needsRoll: true, stat, skill, dc: DIFFICULTIES[difficulty], bonus: bonus(stat, skill),
    intent: { kind: "improvise", actor, improvisation: {
      id: "investigar", name: "Investigar", target: "self", roll: "check", stat, skill, difficulty,
    } } satisfies IntentProposal,
  });
  const match = targetMatcher(target);
  const ranked: { score: number; result: Match }[] = [];
  const add = (score: number, result: Match) => ranked.push({ score, result });
  const checks = (scene.definition.checks ?? []).filter((check) => {
    const { stat, skill, observation } = check;
    if (stat === "FUE" || (skill && nonSearchSkills.has(skill))) return false;
    if (observation || stat === "INT" || stat === "PER" || skill === "investigar" || skill === "percibir"
      || skill?.startsWith("saber_")) return true;
    return successEdges(check).some((edge) => {
      if (edge.type === "clue") return edge.method !== "ask";
      if (edge.type !== "feature") return false;
      const feature = scene.features.get(edge.featureId);
      return feature && hiddenFeature(feature) && feature.transitions?.some(({ id, from, to }) =>
        id === edge.transitionId && from === feature.state && !hiddenFeature({ state: to }));
    });
  });
  const sceneChecks = new Map(planContext.scene?.id === scene.definition.id ? planContext.scene.checks.map((check) => [check.id, check]) : []);
  const checkResult = ({ id, stat, skill, dc }: StakesCheckDefinition) => {
    const check = sceneChecks.get(id);
    const blocked = check
      ? check.unavailableFor.find(({ heroId }) => heroId === actor)?.reason
        ?? (check.outOfReachFor?.includes(actor) ? "Feature is out of range" : undefined)
      : stakesCheckBlocker(state, { sessionId, actor }, actor, id);
    const alreadyResolved = blocked === "Cannot retry a check that already succeeded" || /^Clue .* is already known to all participants$/u.test(blocked ?? "");
    return { checkId: id, needsRoll: !blocked, stat, skill, dc, bonus: bonus(stat, skill),
      ...(alreadyResolved ? { alreadyResolved: true as const } : blocked ? { blocked }
        : { intent: { kind: "check", actor, checkId: id } satisfies IntentProposal }) };
  };
  const hiddenClue = (id: string) => !world.clues.get(id)?.discoveries.some(({ sessionId: owner }) => owner === sessionId);
  const featureScores = new Map([...scene.features].map(([id, feature]) => {
    const directScore = match(id, feature.name, feature.approach);
    const transitionScore = match(...(feature.transitions ?? []).flatMap(({ id, action }) => [id, action]));
    return [id, directScore || transitionScore / 4] as const;
  }));
  const checksByFeature = new Map<string, Match[]>();
  for (const check of checks) {
    let score = match(check.id, check.reason);
    let hidden = false;
    const features = new Set<string>();
    const edges = successEdges(check);
    for (const ref of [check.target, ...edges]) {
      if (ref.type === "feature") {
        features.add(ref.featureId);
      } else if (ref.type === "clue") {
        score = Math.max(score, match(ref.clueId));
        hidden ||= hiddenClue(ref.clueId);
      }
    }
    for (const edge of edges) {
      if (edge.type === "clue" && edge.method !== "ask" && scene.features.has(edge.sourceId)) features.add(edge.sourceId);
    }
    for (const id of features) {
      const feature = scene.features.get(id);
      score = Math.max(score, featureScores.get(id) ?? match(id));
      hidden ||= Boolean(feature && hiddenFeature(feature));
    }
    if (!score) continue;
    const result: Match = { kind: "check", id: check.id, ...checkResult(check), ...(hidden && { hiddenFromNarrator: true }) };
    add(score, result);
    for (const id of features) {
      const related = checksByFeature.get(id);
      if (related) related.push(result);
      else checksByFeature.set(id, [result]);
    }
  }
  for (const feature of scene.features.values()) {
    const score = featureScores.get(feature.id) ?? 0;
    if (!score) continue;
    const inReach = !feature.zone || hasFeatureReach(state, sessionId, actor, feature.id, feature.zone);
    const related = checksByFeature.get(feature.id) ?? [];
    for (const result of related) result.inReach ??= inReach;
    if (hiddenFeature(feature)) {
      if (!related.length) add(score, { kind: "feature", id: feature.id, name: feature.name, inReach,
        hiddenFromNarrator: true, ...improvise("PER", "percibir", "media") });
    } else if (!related.some(({ alreadyResolved }) => !alreadyResolved)) {
      add(score, { kind: "feature", id: feature.id, name: feature.name, inReach, needsRoll: false,
        intent: { kind: "observe", actor, featureId: feature.id } });
    }
  }
  for (const id of world.npcs.keys()) {
    const body = defeatedNpcInScene(world, sessionId, scene.definition.id, id);
    if (!body) continue;
    const score = match(id, body.name) || (tokens(normalize(target)).some((word) =>
      ["body", "corpse", "cuerpo", "cadaver", "difunto"].includes(word)) ? 1 : 0);
    if (score) add(score, { kind: "body", id, name: body.name, needsRoll: false,
      ...(session?.combat ? { blocked: "Solo podés revisar el cuerpo fuera de combate." }
        : { intent: { kind: "search_body", actor, npcId: id, bodyAction: "search" } }) });
  }
  for (const cue of gatedCues) {
    const score = match(cue.id, cue.trigger);
    if (score) add(score, { kind: "gatedCue", id: cue.id, gatedCueId: cue.id, secret: cue.secret,
      hiddenFromNarrator: true, ...improvise(...cueRoll(cue.requiredCheck)) });
  }
  const addRoute = (score: number, id: string, requires: readonly SceneCondition[]) => {
    if (!score) return;
    const unmet = requires.filter((condition) => condition.type === "clue_discovered"
      ? hiddenClue(condition.clueId) : !conditionHolds(state, condition));
    const linked = checks.filter((check) => successEdges(check).some((edge) => unmet.some((condition) => {
      if (condition.type === "clue_discovered") return edge.type === "clue" && edge.clueId === condition.clueId;
      if (condition.type !== "feature_state" || condition.sceneId !== scene.definition.id || edge.type !== "feature"
        || edge.featureId !== condition.featureId) return false;
      return scene.features.get(edge.featureId)?.transitions?.some(({ id, to }) => id === edge.transitionId && to === condition.state);
    })));
    for (const check of linked) add(score, { kind: "route", id, hiddenFromNarrator: true, ...checkResult(check) });
    if (linked.length) return;
    if (!requires.length) {
      add(score, { kind: "route", id, hiddenFromNarrator: true, ...improvise("PER", "percibir", "media") });
    } else {
      add(score, { kind: "route", id, hiddenFromNarrator: true, needsRoll: false,
        ...(unmet.length ? {
          blocked: "Ninguna prueba de investigación de la escena satisface los requisitos pendientes de este paso.",
          intent: { kind: "observe", actor, observationResult: "La búsqueda no revela por dónde seguir." },
        } : { alreadyResolved: true }) });
    }
  };
  const locationId = world.atlas.sceneLocation.get(scene.definition.id);
  for (const { connection, toLocationId } of locationId ? locationExits(state, locationId) : []) {
    if (!connection.hidden && connection.kind !== "hidden_passage") continue;
    const destination = world.atlas.locations.get(toLocationId)?.definition;
    addRoute(match(connection.id, connection.crossing, toLocationId, destination?.name), connection.id, connection.requires ?? []);
  }
  for (const route of world.topology.routes) {
    if (route.from !== scene.definition.id || route.method !== "investigation" || !routeBlocker(world, sessionId, route)) continue;
    addRoute(match(route.id, route.crossing, route.to, world.scenes.get(route.to)?.definition.name), route.id,
      [{ type: "clue_discovered", clueId: route.clueId }]);
  }
  const best = Math.max(0, ...ranked.map(({ score }) => score));
  const matches = ranked.filter(({ score }) => score === best).map(({ result }) => result);
  return { matches, bonuses, ...(!matches.length && { fallback: improvise("INT", "investigar", "media") }), note };
}

export function investigateTool(request: BrainContextRequest, gatedCues?: readonly GatedCue[]): ContextTool {
  return {
    tool: { name: "investigate", description: "Busca qué acción o Prueba corresponde a una investigación declarada en la escena. Solo para el Game Master.", parameters },
    execute: (args) => withModelRole("rulekeeper", () => observeTool(
      { id: `rulekeeper-investigate-${request.turn}`, name: "rulekeeper.investigate", args },
      () => investigateInContext(request, args, gatedCues),
    )),
  };
}
