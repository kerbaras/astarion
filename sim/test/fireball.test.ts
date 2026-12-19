import assert from "node:assert/strict";
import { test } from "node:test";
import { classJob, parseHp, selectTriple, translationPrompt, validateCandidate, weaponFor } from "../src/fireball.js";
import type { Candidate, FireballActor, FireballTriple } from "../src/fireball.js";

const hero = (name: string, cls: string, attacks: string, hp = "<30/40 HP; Injured>"): FireballActor =>
  ({ name, hp, class: cls, race: "Human", attacks, controller_id: name === "Vex" ? "p1" : "p2" });
const wolf: FireballActor = { name: "WO1", hp: "<11/11 HP; Healthy>", class: null, race: "Wolf", attacks: "Bite", controller_id: "dm" };

function triple(overrides: Partial<FireballTriple> = {}): FireballTriple {
  const vex = hero("Vex", "Fighter 6", "Longsword, Longbow");
  return {
    speaker_id: "p1",
    before_utterances: ["*Vex charges the wolf and swings his longsword*"],
    combat_state_before: [vex, hero("Pike", "Cleric 4", "Mace"), wolf],
    current_actor: vex,
    commands_norm: ["!a longsword -t WO1"],
    automation_results: ["Vex attacks with a Longsword!\nVex attacked WO1 and hit."],
    targets_after: [wolf],
    ...overrides,
  };
}
const ref = { file: "sample.jsonl", line: 0 };
const select = (overrides?: Partial<FireballTriple>) => selectTriple(triple(overrides), ref);
const names = [{ source: "WO1", target: "Lobo", kind: "Lobo" }];

test("FIREBALL actor states map to Astarion hit points, weapons and jobs", () => {
  assert.deepEqual(parseHp("<-3/34 HP; Dying> (+5 temp)"), { hp: 0, maxHp: 34 });
  assert.equal(parseHp("<None>"), undefined);
  assert.equal(weaponFor("Greatsword"), "mandoble");
  assert.equal(weaponFor("Crossbow, light"), "arco");
  assert.equal(weaponFor("Rapier"), "espada");
  assert.equal(weaponFor("Unarmed Strike"), undefined);
  assert.deepEqual(classJob("Rogue 3/Wizard 9"), { job: "mago", level: 6 });
  assert.equal(classJob("Commoner 1"), undefined);
});

test("a player's single-target attack or mapped spell becomes a candidate; everything else is skipped with a reason", () => {
  const candidate = select() as Candidate;
  assert.deepEqual(candidate.action, { kind: "attack", weapon: "espada", label: "Longsword" });
  assert.deepEqual([candidate.actor.job, candidate.actor.level, candidate.target.name], ["guerrero", 3, "WO1"]);

  const pike = hero("Pike", "Cleric 4", "Mace");
  const heal = select({ speaker_id: "p2", current_actor: pike, commands_norm: ["!cast cure wounds -t vex"],
    automation_results: ["Pike casts Cure Wounds!"], targets_after: [hero("Vex", "Fighter 6", "")],
    before_utterances: ["*Pike kneels by Vex and presses a glowing hand to his wound*"] }) as Candidate;
  assert.deepEqual(heal.action, { kind: "skill", job: "sanador", skill: "curar", label: "Cure Wounds", heal: true });
  assert.equal(JSON.parse(translationPrompt(heal)).skill, "Curar");
  assert.equal(JSON.parse(translationPrompt(candidate)).skill, undefined);

  assert.equal(select({ automation_results: ["Vex casts Fireball!"], commands_norm: ["!cast fireball -t WO1"] }), "unmapped_action");
  assert.equal(select({ targets_after: [hero("Pike", "Cleric 4", "")] }), "target_side");
  assert.equal(select({ before_utterances: ["!a longsword -t WO1"] }), "no_declaration");
  assert.equal(select({ speaker_id: "p2" }), "not_players_turn");
  assert.equal(select({ commands_norm: ["!a longsword -t WO1 -t WO2"] }), "multiple_targets");
});

test("a translated declaration becomes a validator-accepted Brain plan with the turn's real prompt", async () => {
  const candidate = select() as Candidate;
  const text = "Vex carga contra el lobo y le tira un tajo con la espada larga.";
  const example = await validateCandidate(candidate, { usable: true, text, names });
  assert.ok(typeof example === "object", String(example));
  assert.equal(example.source, "fireball");
  assert.deepEqual(example.plan.intents, [{ id: "i1", kind: "attack", actor: "vex", span: text, targetId: "lobo" }]);
  assert.equal(example.plan.declarations, undefined);
  assert.deepEqual(example.engine.results.map(({ intentId, status }) => [intentId, status]), [["i1", "applied"]]);
  assert.match(example.engine.results[0].summary ?? "", /impacto|falló/u);
  const prompt = example.messages.map((message) => message.role === "user" ? message.text : "").join("\n");
  assert.match(prompt, /"currentActor":"vex"/u);
  assert.match(prompt, /Lobo/u);
  assert.match(prompt, new RegExp(text, "u"));
  assert.ok(example.tools.some(({ name }) => name === "submit_turn_plan"));
});

test("a rogue's plain attack carries the declaration the validator requires of sneak-attack heroes", async () => {
  const vex = hero("Vex", "Rogue 5", "Shortbow");
  const candidate = select({ current_actor: vex, combat_state_before: [vex, wolf],
    automation_results: ["Vex attacks with a Shortbow!"] }) as Candidate;
  const text = "Le disparo una flecha al lobo.";
  const example = await validateCandidate(candidate, { usable: true, text, names });
  assert.ok(typeof example === "object", String(example));
  assert.deepEqual(example.plan.declarations, [{ actor: "vex", span: text, kind: "attack" }]);
});

test("unusable translations and plans the engine will not apply are dropped", async () => {
  const candidate = select() as Candidate;
  assert.equal(await validateCandidate(candidate, { usable: false, text: "", names }), "translation_unusable");
  const unknownSkill = { ...candidate, action: { kind: "skill" as const, job: "sanador" as const, skill: "curar", label: "Cure Wounds", heal: false } };
  assert.equal(await validateCandidate(unknownSkill, { usable: true, text: "Le tiro un conjuro al lobo.", names }), "engine_rejected");
});
