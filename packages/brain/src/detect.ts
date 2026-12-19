import { locationExits, presentHeroes, stakesCheckBlocker } from "@astarion/engine";
import { z } from "zod";
import { partyLocationId } from "./cartographer.js";
import type { BrainContextRequest, ContextTool } from "./context-system.js";
import { committedFindings } from "./findings.js";
import { hiddenFeature } from "./table-knowledge.js";
import { spotlightSeats } from "./turn-plan.js";

const detectArgs = z.strictObject({
  heroId: z.string().trim().min(1).optional(),
  focus: z.string().trim().min(1).max(120).optional(),
});
const { $schema: _dialect, ...parameters } = z.toJSONSchema(detectArgs, { target: "draft-7", io: "input" });

const focusStopwords = new Set([
  "al", "con", "de", "del", "desde", "el", "ella", "en", "es", "esa", "ese", "esta", "este", "esto", "la", "las", "le", "lo",
  "los", "no", "para", "por", "que", "se", "si", "sin", "su", "un", "una", "uno", "ya",
  "an", "and", "are", "as", "at", "by", "for", "from", "in", "into", "is", "it", "of", "on", "or", "that", "the", "them",
  "this", "to", "was", "were", "with",
]);
const words = (text: string) =>
  (text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => word.length >= 2 && !focusStopwords.has(word));
const socialSkills = new Set(["persuadir", "enganar", "intimidar"]);

export function detectTool({ state, sessionId, inputs, events }: Pick<BrainContextRequest, "state" | "sessionId" | "inputs" | "events">) {
  return {
    tool: {
      name: "detect",
      description: "Busca pruebas y cosas ocultas en la escena para el GM. heroId opcional; focus es qué busca. No revela ni tira dados.",
      parameters,
    },
    execute(args: unknown) {
      const parsed = detectArgs.safeParse(args);
      if (!parsed.success) return { error: z.prettifyError(parsed.error) };
      const { focus } = parsed.data;
      const world = state.sceneWorld;
      const session = state.sessions.get(sessionId);
      const present = presentHeroes(state, sessionId);
      const acting = session?.combat?.actor;
      const heroId = parsed.data.heroId ?? (acting && present.includes(acting) ? acting : undefined)
        ?? inputs.find(({ seat }) => present.includes(seat))?.seat ?? spotlightSeats(state, sessionId)[0] ?? present[0];
      if (!heroId) return { error: "No hay un héroe que pueda buscar." };
      if (!state.party.has(heroId)) return { error: `Héroe desconocido: ${heroId}` };
      const sceneId = session?.sceneId;
      const scene = sceneId ? world?.scenes.get(sceneId) : undefined;
      const locationId = partyLocationId(state, sessionId);
      const focusWords = new Set(words(focus ?? ""));
      const score = (...terms: string[]) => [...new Set(terms.flatMap(words))].filter((word) => focusWords.has(word)).length;
      const rank = <T,>(matches: { value: T; score: number }[]) => matches.sort((a, b) => b.score - a.score);
      const discoveredClues = new Set([...world?.clues ?? []].filter(([, clue]) =>
        clue.discoveries.some((entry) => entry.sessionId === sessionId && entry.recipients.includes(heroId))).map(([id]) => id));
      const findings = committedFindings(state, events, sessionId, state.seq).filter((finding) => finding.sceneId === sceneId);
      const checks = rank((scene?.definition.checks ?? []).flatMap((check) => {
        if (check.target.type === "npc" || (check.skill && socialSkills.has(check.skill))) return [];
        const targets = [...check.success, ...check.failure, ...check.natural20, ...check.natural1].flatMap((effect) => {
          if (effect.type === "clue") {
            const clue = world?.clues.get(effect.clueId)?.definition;
            if (effect.method !== "inspect" || !clue?.discoveries.some((discovery) =>
              discovery.method === "inspect" && discovery.featureId === effect.sourceId
              && discovery.topologyId === world?.topology.id && discovery.sceneId === sceneId)) return [];
            return [{ found: discoveredClues.has(clue.id), terms: [clue.id, clue.fact, effect.sourceId] }];
          }
          if (effect.type !== "feature") return [];
          const feature = scene?.features.get(effect.featureId);
          const transition = feature?.transitions?.find(({ id }) => id === effect.transitionId);
          if (!feature || !transition) return [];
          const terms = [feature.id, feature.name, transition.action];
          if (hiddenFeature({ state: transition.from }) && !hiddenFeature({ state: transition.to })) {
            return [{ found: !hiddenFeature(feature), terms }];
          }
          if (!transition.finding || !(check.observation || transition.observation)) return [];
          return [{
            found: findings.some(({ featureId, transitionId }) => featureId === feature.id && transitionId === transition.id),
            terms: [...terms, transition.finding],
          }];
        });
        if (!targets.length) return [];
        const blocker = present.includes(heroId)
          ? stakesCheckBlocker(state, { sessionId, actor: heroId }, heroId, check.id)
          : "El héroe no está en la escena.";
        return [{
          value: { checkId: check.id, eligible: blocker === undefined, ...(blocker && { blocker }),
            alreadyDiscovered: targets.every(({ found }) => found) },
          score: score(check.id, check.reason, ...targets.flatMap(({ terms }) => terms)),
        }];
      }));
      const hiddenPassages = locationId ? rank(locationExits(state, locationId).flatMap(({ connection, toLocationId, open }) =>
        connection.hidden || connection.kind === "hidden_passage" ? [{
          value: { id: connection.id, to: toLocationId, kind: connection.kind, requirementsMet: open },
          score: score(connection.id, toLocationId, connection.crossing ?? ""),
        }] : [])).map(({ value }) => value) : [];
      const hiddenEntities = locationId ? rank([...world?.atlas.entities.values() ?? []].flatMap((entity) => {
        const { definition } = entity;
        if (entity.locationId !== locationId || !definition.hidden) return [];
        const { id, name } = definition;
        const role = "role" in definition && typeof definition.role === "string" ? definition.role : undefined;
        return [{ value: { id, name, ...(role && { role }) }, score: score(id, name, role ?? "", definition.description ?? "") }];
      })).map(({ value }) => value) : [];
      const next = checks.find(({ value, score }) => value.eligible && !value.alreadyDiscovered && (!focus || score > 0));
      const eligibleChecks = checks.map(({ value }) => value);
      const nextStep = next
        ? `Proponé kind:"check" con actor:"${heroId}" y checkId:"${next.value.checkId}" en submit_turn_plan. No anticipes el resultado.`
        : !eligibleChecks.length && !hiddenPassages.length && !hiddenEntities.length
          ? "No hay nada oculto definido acá."
          : "No hay una prueba de detección disponible para esta búsqueda. No reveles nada.";
      return { locationId: locationId ?? null, sceneId: sceneId ?? null, heroId, eligibleChecks, hiddenPassages, hiddenEntities, nextStep };
    },
  } satisfies ContextTool;
}
