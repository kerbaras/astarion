import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { replay } from "@astarion/engine";
import type { CanonEvent, Projection } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";

export function fingerprint(state: Projection): string {
  return createHash("sha256")
    .update(JSON.stringify(state, (key, value: unknown) => {
      if (!(value instanceof Map)) return value;
      // Logs without player rolls keep the fingerprints recorded before rolls existed.
      return key === "rolls" && value.size === 0 ? undefined : [...value];
    }))
    .digest("hex");
}

export function verifyReplay(path: string, recorded?: Projection): Projection {
  const reader = new SqliteCanonLog(path, d20Ruleset);
  try {
    const projected = reader.project();
    assert.deepEqual(projected.run.ruleset, { id: d20Ruleset.id, version: d20Ruleset.version });
    assert.deepEqual(replay(reader.read(), d20Ruleset), projected);
    if (recorded) assert.deepEqual(projected, recorded);
    return projected;
  } finally {
    reader.close();
  }
}

type Narration = { narration: string; lastSeq: number };

export function verifyCanon(log: readonly CanonEvent[], narrations: readonly Narration[], sessionId: string, auditedFallbacks = 0) {
  const contradictions: string[] = [];
  const incomplete: string[] = [];
  const state = replay(log);
  const fallbacks = state.sceneWorld ? auditedFallbacks
    : narrations.filter(({ narration }) => narration.startsWith("No tengo una narración válida")).length;
  if (fallbacks) contradictions.push(`${fallbacks} fallbacks del guard de narración`);

  const combatActions = log.filter((event) => event.type === "rule_resolved"
    && ["attack", "use_skill"].includes(event.payload.action)).length;
  const combats = log.filter((event) => event.type === "combat_ended"
    || (event.type === "initiative_set" && !event.payload.order.length)).length;
  if (state.sceneWorld) {
    const checks = log.filter((event) => event.type === "rule_resolved" && event.payload.action === "stakes_check").length;
    return { checks, combatActions, combats, contradictions, incomplete, fallbacks };
  }

  const locationEvent = log.find((event) => event.type === "location_instantiated" && event.payload.id === "southern_dungeon");
  const death = log.find((event) => event.type === "npc_killed" && event.payload.npcId === "queen");
  const dungeonNames = ["southern_dungeon", "calabozo del sur", "mazmorra del sur"];
  if (!locationEvent || locationEvent.type !== "location_instantiated") {
    contradictions.push("Falta la ubicación southern_dungeon");
  } else {
    dungeonNames.push(locationEvent.payload.name.toLowerCase());
    for (let i = locationEvent.seq; i <= log.length; i++) {
      const state = replay(log.slice(0, i));
      const dungeon = state.world.locations.get("southern_dungeon");
      if (dungeon?.x !== 0 || dungeon.y !== -8 || dungeon.name !== locationEvent.payload.name) {
        contradictions.push(`El calabozo cambió en el evento ${i}`);
        break;
      }
    }
  }
  if (death) {
    for (let i = death.seq; i <= log.length; i++) {
      const state = replay(log.slice(0, i));
      if (state.world.npcs.get("queen")?.alive !== false || state.world.factions.get("druids")?.attitude !== "hostile") {
        contradictions.push(`No se conservó la muerte de la reina y la hostilidad en el evento ${i}`);
        break;
      }
    }
  }
  for (const { narration, lastSeq } of narrations) {
    for (const sentence of narration.toLowerCase().split(/[.!?\n;]+/u)) {
      if (/\b(?:al|hacia el) norte\b/u.test(sentence) && dungeonNames.some((name) => sentence.includes(name))) {
        contradictions.push(`La narración ubica el calabozo al norte (evento ${lastSeq})`);
      }
      if (death && lastSeq >= death.seq && /\b(?:druidas|druids)\b/u.test(sentence)
        && /(?<!\b(?:no\s+(?:son|est[aá]n)|dejaron\s+de\s+ser)\s+)\b(?:amigables?|amistos[oa]s?|aliad[oa]s?|neutral(?:es)?|pac[ií]fic[oa]s?)\b/u.test(sentence)) {
        contradictions.push(`La narración contradice la hostilidad de los druidas (evento ${lastSeq})`);
      }
    }
  }

  const explorationEnd = log.findIndex((event) =>
    (event.type === "rule_resolved" && event.payload.action === "roll_initiative")
    || (event.type === "party_moved" && event.payload.locationId === "southern_dungeon"));
  const checks = log.slice(0, explorationEnd === -1 ? log.length : explorationEnd)
    .filter((event) => event.type === "rule_resolved" && event.payload.action === "check").length;
  if (!checks) incomplete.push("No hubo pruebas d20 antes del viaje al calabozo o del combate");
  if (!combatActions || !combats) incomplete.push("No se completó un combate d20");
  if (!state.world.locations.get("southern_dungeon")?.visited) incomplete.push("No se visitó el calabozo");
  if (death && state.sessions.get(sessionId)?.sceneId !== "gate") incomplete.push("No se avanzó al hito gate");
  return { checks, combatActions, combats, contradictions, incomplete, fallbacks };
}
