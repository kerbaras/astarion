import assert from "node:assert/strict";
import { test } from "node:test";
import type { D20Outcome } from "@astarion/engine/rulesets/d20";
import { describeCombatOutcome } from "../src/combat-narration.js";

test("combat narration reports the HP that actually changed, not the rolled amount", () => {
  const acted = (effect: object) => ({
    kind: "acted", preset: { name: "Golpe" }, success: true, targetDowned: false, attack: { hit: true, critical: false },
    actor: { actorKind: "character", sheet: { id: "kael", name: "Kael" } },
    target: { actorKind: "character", sheet: { id: "mireya", name: "Mireya" } },
    effects: [{ targetId: "mireya", value: null, rolls: [], ...effect }],
  }) as unknown as D20Outcome;
  const nameOf = (id: string) => id;
  assert.equal(describeCombatOutcome(acted({ stat: "hp", op: "sub", amount: 4, before: 1, after: 0 }), {}, nameOf),
    "kael usa «Golpe» contra Mireya. Mireya recibe 1 punto de daño.");
  assert.equal(describeCombatOutcome(acted({ stat: "hp", op: "add", amount: 11, before: 5, after: 10 }), {}, nameOf),
    "kael usa «Golpe» contra Mireya. Mireya recupera 5 de vida.");
});
