import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { adventurePackageJsonSchema, parseAdventurePackage } from "../src/index.js";
import type { CampaignPackageV2, StakesCheckDefinition } from "../src/index.js";

function kit(): CampaignPackageV2 {
  return {
    schemaVersion: 2, id: "sluice_kit", title: "The Sluice",
    ruleset: { id: "d20", version: "1" }, language: "en", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "south", name: "South" }],
      topologies: [{
        id: "sluice", entrySceneId: "yard",
        scenes: [
          { id: "yard", name: "Yard", regionId: "south", x: 0, y: 0, question: "How do we get in?",
            npcIds: ["guard"], features: [{ id: "door", name: "Door", initialState: "shut", states: ["shut", "open"] }] },
          { id: "inside", name: "Inside", regionId: "south", x: 0, y: -1, question: "What changed?",
            terminal: true, npcIds: [], features: [] },
        ],
        routes: [
          { id: "fight", from: "yard", to: "inside", method: "combat", npcId: "guard", requires: [] },
          { id: "talk", from: "yard", to: "inside", method: "social", npcId: "guard", offerId: "proof", requires: [] },
          { id: "search", from: "yard", to: "inside", method: "investigation", clueId: "latch", requires: [] },
        ],
      }],
      npcs: [{ id: "guard", name: "Guard", archetype: "Sentry", want: "Keep the sluice safe",
        fear: "Flooding", boundary: "No open breach", voice: "Blunt", offers: [
          { id: "proof", terms: "Prove the sluice is safe", cost: "Wait for inspection" },
        ] }],
      clues: [{ id: "latch", fact: "The hidden latch opens the door",
        discoveries: [{ topologyId: "sluice", sceneId: "yard", featureId: "door", method: "inspect" }] }],
      objectives: [{ id: "entry", topologyId: "sluice", goal: "Get inside", routeIds: ["fight", "talk", "search"] }],
      complications: [{ id: "alarm", topologyId: "sluice", sceneId: "yard", cue: "A bell rings" }],
      twists: [{ id: "truth", topologyId: "sluice", clueId: "latch", description: "The latch was left open" }],
      bosses: [{ id: "captain", npcId: "guard", motive: "Protect the sluice",
        tactics: [{ cue: "She braces the sluice lever", tactic: "Opens the floodgate" }] }],
      palettes: [{ id: "riverstone", regionId: "south", details: ["Cold river stone"] }],
    },
  };
}

test("a job's combat proof route cannot require defeating its payer", () => {
  const input = kit();
  const topology = input.kit.topologies[0];
  topology.scenes[1].npcIds.push("guard");
  topology.routes[0].crossing = "The party returns with proof of victory.";
  topology.jobRewards = [{ id: "sluice", routeIds: ["fight"], npcId: "guard", amount: 25, proof: "the guard's banner" }];
  assert.throws(() => parseAdventurePackage(input), /Job reward sluice cannot use route fight to defeat its payer guard/u);
});

function kitWithCheck() {
  const input = kit();
  input.ruleset = { id: "astarion-d20", version: "0.3.0" };
  const scene = input.kit.topologies[0].scenes[0];
  scene.features[0].transitions = [{ id: "push", from: "shut", to: "open", action: "Push it" }];
  scene.clocks = [{ id: "bell", name: "Bell", segments: 2, signal: "Ringing", onFillComplicationId: "alarm" }];
  const tick = { type: "clock", clockId: "bell", amount: 1 } as const;
  const check: StakesCheckDefinition = {
    id: "push_door", target: { type: "feature", featureId: "door" },
    stat: "FUE", skill: "atletismo", dc: 12, reason: "Force the door",
    success: [{ type: "feature", featureId: "door", transitionId: "push" }], failure: [tick],
    natural20: [{ type: "clue", clueId: "latch", method: "inspect", sourceId: "door" }], natural1: [tick],
  };
  scene.checks = [check];
  return { input, scene, check };
}

test("recall IDs start with a letter and fit the internal preset ID", () => {
  const input = kit();
  const recall = { id: "rune_2", subject: "Recall the rune", stat: "INT", skill: "saber_arcano",
    difficulty: "media", finding: "The rune seals the sluice." } as const;
  input.kit.topologies[0].scenes[0].recalls = [recall];
  assert.doesNotThrow(() => parseAdventurePackage(input));
  for (const id of ["2nd_rune", "_rune", "second-rune", "r".repeat(42)]) {
    input.kit.topologies[0].scenes[0].recalls = [{ ...recall, id }];
    assert.throws(() => parseAdventurePackage(input), /"recalls"/u);
  }
});

test("rejects unsupported d20 stat and skill names in authored checks", () => {
  const { input, check } = kitWithCheck();
  assert.doesNotThrow(() => parseAdventurePackage(input));
  for (const invalid of [{ stat: "STR" }, { skill: "athletics" }]) {
    const original = { ...check };
    Object.assign(check, invalid);
    assert.throws(() => parseAdventurePackage(input));
    Object.assign(check, original);
  }
});

test("an observation check cannot perform a physical transition, even on a natural 20", () => {
  const { input, scene, check } = kitWithCheck();
  check.observation = true;
  const [push] = check.success;
  assert.throws(() => parseAdventurePackage(input), /is observational and cannot perform transition push/);
  check.success = [check.natural20[0]];
  check.natural20 = [push];
  assert.throws(() => parseAdventurePackage(input), /is observational and cannot perform transition push/);
  scene.features[0].transitions![0].observation = true;
  assert.doesNotThrow(() => parseAdventurePackage(input));
});

test("rejects the summed clock advances of an outcome, including critical add-ons", () => {
  const { input, scene, check } = kitWithCheck();
  const tick = { type: "clock", clockId: "bell", amount: 1 } as const;
  check.success.push(tick);
  check.natural20.push(tick);
  assert.doesNotThrow(() => parseAdventurePackage(input));
  check.failure.push(tick, tick);
  assert.throws(() => parseAdventurePackage(input), /outcome failure advances clock bell by 3, exceeding its 2 segments/);
  check.failure.pop();
  assert.throws(() => parseAdventurePackage(input), /outcome natural1 advances clock bell by 3, exceeding its 2 segments/);
  scene.clocks![0].segments = 3;
  assert.doesNotThrow(() => parseAdventurePackage(input));
});

test("parses a v2 kit with three independent ways to meet its objective", () => {
  assert.equal(parseAdventurePackage(kit()).schemaVersion, 2);
  assert.match(JSON.stringify(adventurePackageJsonSchema), /"const":2/);
});

test("boss stats accept authored overrides and an empty block", () => {
  for (const stats of [{}, {
    rank: "D", hp: 80, def: 14, attackBonus: -1, damageDice: { count: 1, sides: 10 },
    damageBonus: 0, attackRange: "cerca", actionsPerRound: 2, xp: 0, agi: -2,
    traits: ["Watchful", "Swift"], telegraphedSpecial: null,
  }]) {
    const input = kit();
    const boss = Object.assign(input.kit.bosses[0], { stats });
    const parsed = parseAdventurePackage(input);
    assert.equal(parsed.schemaVersion, 2);
    assert.deepEqual(parsed.kit.bosses[0], boss);
  }
});

test("boss stats reject invalid overrides", () => {
  for (const stats of [
    { rank: "F" }, { hp: 0 }, { def: -1 }, { attackBonus: 1.5 }, { damageDice: { count: 0, sides: 6 } },
    { damageDice: { count: 1, sides: 1 } }, { damageBonus: 0.5 }, { attackRange: "anywhere" },
    { actionsPerRound: 0 }, { xp: -1 }, { agi: 0.5 }, { traits: ["One", "Two", "Three"] },
    { telegraphedSpecial: "" }, { unknown: true },
  ]) {
    const input = kit();
    Object.assign(input.kit.bosses[0], { stats });
    assert.throws(() => parseAdventurePackage(input), /"stats"/);
  }
});

test("rejects unreachable scenes and reachable scenes without an ending", () => {
  const input = kit();
  const layout = input.kit.topologies[0];
  layout.scenes.push({ ...layout.scenes[0], id: "loft", npcIds: [], features: [] });
  assert.throws(() => parseAdventurePackage(input), /Unreachable scene loft in topology sluice/);
  layout.routes.push({ id: "stairs", from: "yard", to: "loft", method: "combat", npcId: "guard", requires: [] });
  assert.throws(() => parseAdventurePackage(input), /Scene loft has no path to an ending in topology sluice/);
});

test("rejects missing or combat-gated alternative paths", () => {
  const input = kit();
  const objective = input.kit.objectives[0];
  objective.routeIds.pop();
  assert.throws(() => parseAdventurePackage(input), /Objective entry needs a playable investigation or stealth path/);
  objective.routeIds.push("search");
  input.kit.topologies[0].routes[1].requires = ["fight"];
  assert.throws(() => parseAdventurePackage(input), /Objective entry needs a playable social path/);
});

test("an objective may opt into one playable approach without a combat route", () => {
  const input = kit();
  const objective = input.kit.objectives[0];
  objective.routePolicy = "any";
  objective.routeIds = ["search"];
  input.kit.topologies[0].routes = input.kit.topologies[0].routes.filter(({ method }) => method !== "combat");
  assert.doesNotThrow(() => parseAdventurePackage(input));
  objective.routeIds = [];
  assert.throws(() => parseAdventurePackage(input), /Objective entry needs a playable path/);
});

test("does not combine prerequisites from mutually exclusive walks", () => {
  const input = kit();
  const layout = input.kit.topologies[0];
  layout.scenes.push(...["left", "right", "hall", "vault"].map((id) => ({
    ...layout.scenes[0], id, features: [],
  })));
  const walk = (id: string, from: string, to: string, requires: string[] = []) =>
    ({ id, from, to, method: "travel" as const, requires });
  layout.routes.push(walk("left", "yard", "left"), walk("right", "yard", "right"),
    walk("left_hall", "left", "hall"), walk("right_hall", "right", "hall"),
    walk("vault", "hall", "vault", ["left", "right"]), walk("escape", "hall", "inside"));
  assert.throws(() => parseAdventurePackage(input), /Unreachable scene vault in topology sluice/);
});

test("rejects a stranded arrival even when another arrival at the same scene can end", () => {
  const input = kit();
  const layout = input.kit.topologies[0];
  layout.scenes.push({ ...layout.scenes[0], id: "hall", npcIds: [], features: [] });
  layout.routes.push(
    { id: "key", from: "yard", to: "hall", method: "travel", requires: [] },
    { id: "shortcut", from: "yard", to: "hall", method: "travel", requires: [] },
    { id: "gate", from: "hall", to: "inside", method: "travel", requires: ["key"] },
  );
  assert.throws(() => parseAdventurePackage(input), /Scene hall has no path to an ending in topology sluice/);
  layout.routes.push({ id: "backtrack", from: "hall", to: "yard", method: "travel", requires: [] });
  assert.doesNotThrow(() => parseAdventurePackage(input));
});

test("rejects references outside their pool or scene", () => {
  const input = kit();
  input.kit.bosses[0].npcId = "absent";
  input.kit.clues[0].discoveries[0] = {
    topologyId: "sluice", sceneId: "yard", method: "inspect", featureId: "window",
  };
  input.kit.palettes[0].regionId = "north";
  assert.throws(() => parseAdventurePackage(input), (error: Error) => [
    /Boss captain references unknown NPC absent/,
    /Clue latch references unknown Feature window in scene yard/,
    /Palette riverstone references unknown region north/,
  ].every((pattern) => pattern.test(error.message)));
});

function kitWithPropRelease() {
  const input = kit();
  const { topologies, clues } = input.kit;
  const other = structuredClone(topologies[0]);
  other.id = "other";
  topologies.push(other);
  input.kit.objectives.push({ ...input.kit.objectives[0], id: "other_entry", topologyId: other.id });
  clues.push({
    id: "other_latch", fact: "There is a second latch",
    discoveries: [{ topologyId: other.id, sceneId: "yard", featureId: "door", method: "inspect" }],
  });
  const route = other.routes.find((entry) => entry.method === "investigation")!;
  route.clueId = "other_latch";
  const release = { topologyId: other.id, sceneId: "inside" };
  clues[0].prop = { name: "The latch", holderNpcId: "guard", releases: [release] };
  return input;
}

test("rejects a prop release in a topology without a discovery of the clue", () => {
  const input = kitWithPropRelease();
  assert.throws(() => parseAdventurePackage(input), /Clue latch has no discovery in prop release topology other/);
});

test("rejects a prop release when its holder is absent from the topology", () => {
  const input = kitWithPropRelease();
  const { topologies, clues } = input.kit;
  clues[0].discoveries.push({ topologyId: "other", sceneId: "yard", featureId: "door", method: "inspect" });
  assert.doesNotThrow(() => parseAdventurePackage(input), "the holder can start in a different scene in the same topology");
  input.kit.npcs.push({ ...input.kit.npcs[0], id: "courier" });
  topologies[0].scenes[0].npcIds.push("courier");
  clues[0].prop!.holderNpcId = "courier";
  assert.throws(() => parseAdventurePackage(input), /Clue latch prop holder NPC courier is not present in topology other/);
});

test("rejects NPC reveal gates unreachable from the Feature's initial state", () => {
  const input = kit();
  const feature = input.kit.topologies[0].scenes[0].features[0];
  feature.states.push("unlatched");
  feature.transitions = [
    { id: "open", from: "unlatched", to: "open", action: "Push it open" },
    { id: "close", from: "open", to: "shut", action: "Close the door" },
  ];
  const gate = { featureId: feature.id, state: "open", refusal: "Not until it's open." };
  input.kit.clues[0].discoveries.push({
    topologyId: "sluice", sceneId: "yard", method: "ask", npcId: "guard", gate,
  });
  assert.throws(() => parseAdventurePackage(input), /Clue latch references unreachable reveal gate state open for Feature door/);
  feature.transitions.push({ id: "unlatch", from: "shut", to: "unlatched", action: "Lift the latch" });
  assert.doesNotThrow(() => parseAdventurePackage(input));
  gate.state = feature.initialState;
  delete feature.transitions;
  assert.doesNotThrow(() => parseAdventurePackage(input));
});

test("rejects a fail-forward edge whose prerequisite cannot be earned before it", () => {
  const input = kit();
  const layout = input.kit.topologies[0];
  const fallback = {
    id: "fallback", from: "yard", to: "inside", method: "fail_forward" as const, requires: ["fight"],
  };
  layout.routes.push(fallback);
  assert.throws(() => parseAdventurePackage(input), /Fail-forward route fallback has no playable path in topology sluice/);
  fallback.requires = [];
  assert.doesNotThrow(() => parseAdventurePackage(input));
});

test("rejects an objective whose required clue does not exist or cannot be discovered in its topology", () => {
  const input = kit();
  input.kit.objectives[0].requires = [{ type: "clue", clueId: "missing_clue" }];
  assert.throws(() => parseAdventurePackage(input), /Objective entry references unknown required clue missing_clue/);
  input.kit.objectives[0].requires = [{ type: "clue", clueId: "latch", sourceId: "unknown_source" }];
  assert.throws(() => parseAdventurePackage(input), /Objective entry requires clue latch with no reachable discovery/);
  input.kit.objectives[0].requires = [{ type: "clue", clueId: "latch", sourceId: "door" }];
  assert.doesNotThrow(() => parseAdventurePackage(input));
});

test("rejects clue handoff credit without a matching prop source, recipient and topology", () => {
  const input = kit();
  const { clues, npcs, objectives, topologies } = input.kit;
  npcs.push({ ...npcs[0], id: "queen", name: "Queen" });
  topologies[0].scenes[0].npcIds.push("queen");
  clues[0].prop = { name: "The latch", holderNpcId: "guard", releases: [{ topologyId: "sluice", sceneId: "yard" }] };
  const req = { type: "clue" as const, clueId: "latch", sourceId: "guard", handoffToNpcId: "queen" };
  objectives[0].requires = [req];
  assert.doesNotThrow(() => parseAdventurePackage(input));
  req.sourceId = "queen";
  assert.throws(() => parseAdventurePackage(input), /Objective entry requires an invalid handoff of clue latch/);
  req.sourceId = "guard";
  req.handoffToNpcId = "unknown";
  assert.throws(() => parseAdventurePackage(input), /Objective entry references unknown handoff recipient unknown/);
  req.handoffToNpcId = "queen";
  delete clues[0].prop;
  assert.throws(() => parseAdventurePackage(input), /Objective entry requires an invalid handoff of clue latch/);
});

test("rejects a clue handoff recipient found only in another topology", () => {
  const input = kitWithPropRelease();
  const { clues, npcs, objectives, topologies } = input.kit;
  npcs.push({ ...npcs[0], id: "warden", name: "Warden" });
  topologies[1].scenes[0].npcIds.push("warden");
  clues[0].prop!.releases = [{ topologyId: "sluice", sceneId: "yard" }];
  objectives[0].requires = [{ type: "clue", clueId: "latch", sourceId: "guard", handoffToNpcId: "warden" }];
  assert.throws(() => parseAdventurePackage(input), /Objective entry requires an invalid handoff of clue latch/);
  topologies[0].scenes[0].npcIds.push("warden");
  assert.doesNotThrow(() => parseAdventurePackage(input));
});

test("lints the legacy campaign via the CLI", () => {
  const path = fileURLToPath(new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url));
  const cli = fileURLToPath(new URL("../src/lint-cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, path], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /canon_demo.*schema v1/);
});

test("lints the converted canon-demo v2 kit via the CLI and preserves its invariants", () => {
  const path = fileURLToPath(new URL("../../../../campaigns/canon-demo/kit.json", import.meta.url));
  const cli = fileURLToPath(new URL("../src/lint-cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, path], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /canon_demo.*schema v2/);

  const parsed = parseAdventurePackage(JSON.parse(readFileSync(path, "utf8")));
  assert.equal(parsed.schemaVersion, 2);
  assert.equal(parsed.id, "canon_demo");
  assert.equal(parsed.language, "es");
  assert.ok(parsed.kit.topologies.length >= 2, "expected multiple topologies for route/alliance variance");
  assert.ok(parsed.kit.npcs.length >= 4, "expected at least four recurring NPCs");
  assert.ok(parsed.kit.npcs.some(({ id }) => id === "queen"), "expected Reina Druida NPC");
  for (const region of parsed.kit.regions) {
    const palettes = parsed.kit.palettes.filter(({ regionId }) => regionId === region.id);
    assert.ok(palettes.length >= 2, `expected multiple palettes for region ${region.id}`);
  }
  for (const topology of parsed.kit.topologies) {
    const crossroads = topology.scenes.find(({ id }) => id === "crossroads");
    const boveda = topology.scenes.find(({ id }) => id === "boveda_de_raices");
    const terminal = topology.scenes.find((scene) => scene.terminal);
    assert.ok(crossroads && crossroads.x === 0 && crossroads.y === 0, `${topology.id}: crossroads stays at (0, 0)`);
    assert.ok(boveda && boveda.y <= -8, `${topology.id}: southern dungeon stays south`);
    assert.ok(terminal && terminal.y < boveda.y, `${topology.id}: terminal gate stays south of Bóveda`);
    const clocks = topology.scenes.flatMap((scene) => scene.clocks ?? []);
    assert.ok(clocks.length >= 2, `${topology.id}: expected at least two clocks`);
    const tile = boveda.features.find(({ id }) => id === "baldosa_umbral");
    assert.ok(tile && (tile.transitions?.length ?? 0) >= 2, `${topology.id}: expected Bóveda tile Feature puzzle`);
    const noncombatEndings = topology.routes.filter(({ to, method }) => to === terminal.id && method !== "combat");
    assert.ok(noncombatEndings.length >= 2, `${topology.id}: expected noncombat endings without killing the Queen`);
    for (const scene of topology.scenes.filter((entry) => !entry.terminal)) {
      const moves = scene.pressureMoves ?? [];
      assert.ok(moves.length >= 2, `${topology.id}/${scene.id}: expected authored pressureMoves`);
      for (const clock of scene.clocks ?? []) {
        const ticks = moves.filter((move) => move.kind === "advance_clock" && move.clockId === clock.id).length;
        assert.ok(ticks >= clock.segments,
          `${topology.id}/${scene.id}/${clock.id}: expected at least ${clock.segments} advance_clock pressureMoves, got ${ticks}`);
      }
    }
  }
});

test("NPC loot accepts coins and named kit items, and rejects ambiguous entries", () => {
  const input = kit();
  const loot = [{ kind: "coins", amount: 5 }, { kind: "item", id: "sluice_key", name: "Sluice key", quantity: 1 }] as const;
  Object.assign(input.kit.npcs[0], { loot });
  const parsed = parseAdventurePackage(input);
  assert.deepEqual(parsed.schemaVersion === 2 && parsed.kit.npcs[0].loot, loot);
  for (const [entries, issue] of [
    [[], /"loot"/],
    [[{ kind: "coins", amount: 0 }], /"loot"/],
    [[{ kind: "item", id: "coins", name: "Coins", quantity: 2 }], /Use a coins entry/],
    [[{ kind: "coins", amount: 1 }, { kind: "coins", amount: 2 }], /lists coins more than once/],
    [[loot[1], loot[1]], /Duplicate loot item in NPC guard: sluice_key/],
  ] as const) {
    const broken = kit();
    Object.assign(broken.kit.npcs[0], { loot: entries });
    assert.throws(() => parseAdventurePackage(broken), issue);
  }
  const renamed = kit();
  renamed.kit.npcs.push({ ...renamed.kit.npcs[0], id: "porter", loot: [{ ...loot[1], name: "Gate key" }] });
  Object.assign(renamed.kit.npcs[0], { loot });
  assert.throws(() => parseAdventurePackage(renamed), /Loot item sluice_key in NPC porter is named Gate key, elsewhere Sluice key/);
});

test("NPC wares carry a positive whole price in po and unique ids named like any loot item", () => {
  const wares = [{ id: "ration", name: "Ration", price: 1 }, { id: "rope", name: "Rope", price: 2 }];
  const input = kit();
  Object.assign(input.kit.npcs[0], { wares });
  const parsed = parseAdventurePackage(input);
  assert.deepEqual(parsed.schemaVersion === 2 && parsed.kit.npcs[0].wares, wares);
  for (const [entries, issue] of [
    [[], /"wares"/],
    [[{ id: "ration", name: "Ration", price: 0 }], /"wares"/],
    [[{ id: "ration", name: "Ration", price: 1.5 }], /"wares"/],
    [[{ id: "coins", name: "Coins", price: 1 }], /A ware cannot be coins/],
    [[wares[0], wares[0]], /Duplicate ware in NPC guard: ration/],
  ] as const) {
    const broken = kit();
    Object.assign(broken.kit.npcs[0], { wares: entries });
    assert.throws(() => parseAdventurePackage(broken), issue);
  }
  const renamed = kit();
  renamed.kit.npcs.push({ ...renamed.kit.npcs[0], id: "porter", loot: [{ kind: "item", id: "ration", name: "Hardtack", quantity: 1 }] });
  Object.assign(renamed.kit.npcs[0], { wares });
  assert.throws(() => parseAdventurePackage(renamed), /ration in NPC porter is named Hardtack, elsewhere Ration/);
});

test("rejects an NPC answer settled by an unknown Feature transition", () => {
  const input = kit();
  const feature = input.kit.topologies[0].scenes[0].features[0];
  const to = feature.states.find((state) => state !== feature.initialState)!;
  feature.transitions = [{ id: "open", from: feature.initialState, to, action: "Push it open" }];
  const settledBy = { featureId: feature.id, transitionId: "slam" };
  input.kit.clues[0].discoveries.push({ topologyId: "sluice", sceneId: "yard", method: "ask", npcId: "guard", settledBy });
  assert.throws(() => parseAdventurePackage(input), /unknown settling transition slam for Feature door/);
  settledBy.transitionId = "open";
  assert.doesNotThrow(() => parseAdventurePackage(input));
});
