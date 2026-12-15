import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { replay } from "@astarion/engine";
import type { CanonEvent, Projection } from "@astarion/engine";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";

export function fingerprint(state: Projection): string {
  return createHash("sha256")
    .update(JSON.stringify(state, (_key, value: unknown) => value instanceof Map ? [...value] : value))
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

export function verifyCanon(log: readonly CanonEvent[], narrations: readonly string[], sessionId: string) {
  const contradictions: string[] = [];
  const incomplete: string[] = [];
  const fallbacks = narrations.filter((text) => text.startsWith("No tengo una narración válida")).length;
  if (fallbacks) contradictions.push(`${fallbacks} fallbacks del guard de narración`);

  const locationEvent = log.find((event) => event.type === "location_instantiated" && event.payload.id === "southern_dungeon");
  const death = log.find((event) => event.type === "npc_killed" && event.payload.npcId === "queen");
  if (!locationEvent || locationEvent.type !== "location_instantiated") {
    contradictions.push("Falta la ubicación southern_dungeon");
  } else {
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

  const checks = log.filter((event) => event.type === "rule_resolved" && event.payload.action === "check").length;
  const combatActions = log.filter((event) => event.type === "rule_resolved"
    && ["attack", "use_skill"].includes(event.payload.action)).length;
  const combats = log.filter((event) => event.type === "initiative_set" && !event.payload.order.length).length;
  const state = replay(log);
  if (!checks) incomplete.push("No hubo pruebas d20");
  if (!combatActions || !combats) incomplete.push("No se completó un combate d20");
  if (!state.world.locations.get("southern_dungeon")?.visited) incomplete.push("No se visitó el calabozo");
  if (death && state.sessions.get(sessionId)?.sceneId !== "gate") incomplete.push("No se avanzó al hito gate");
  return { checks, combatActions, combats, contradictions, incomplete, fallbacks };
}
