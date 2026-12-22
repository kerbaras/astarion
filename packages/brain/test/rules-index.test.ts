import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { tableKnowledge } from "../src/context-system.js";
import type { BrainContextRequest } from "../src/context-system.js";
import { loadExternalKit } from "../src/kit.js";
import { RULEKEEPER_LOOKUP_ADDENDUM, rulekeeperTools, rulesTextAddendum } from "../src/rulekeeper.js";
import { createRulesSearch, keywordRulesSearch, parseRulesText, rulesTerms, rulesTextFor } from "../src/rules-index.js";
import type { RulesText } from "../src/rules-index.js";
import { citesPublicRules, loadRulesManual } from "../src/rules-manual.js";
import { manualSections, shelfWith } from "../src/manuals.js";
import type { PrivateManual } from "../src/manuals.js";
import { systemTable } from "../src/system-table.js";
import { executeTurnPlan } from "../src/turn-plan-executor.js";

const dnd5e = { id: "dnd5e", version: "1.0.0" };
const srd = () => rulesTextFor(dnd5e)!;

test("a rules text splits into one citable entry per heading down to ####, keeping deeper ones inside", () => {
  const sections = parseRulesText([
    "Attribution before any chapter is not a section.",
    "# Combat", "", "## Cover", "", "Half cover gives +2 to AC.",
    "## Actions in Combat", "", "Lead text.", "### Dash", "", "Extra movement.", "#### Note", "Still Dash.", "##### Aside", "Deeper.",
    "# Conditions", "## Prone", "- Crawl only.",
  ].join("\n"), "SRD 5.1");
  assert.deepEqual(sections.map(({ id, title, source }) => [id, title, source]), [
    ["srd.combat.cover", "Cover", "SRD 5.1 › Combat › Cover"],
    ["srd.combat.actions-in-combat", "Actions in Combat", "SRD 5.1 › Combat › Actions in Combat"],
    ["srd.combat.actions-in-combat.dash", "Actions in Combat › Dash", "SRD 5.1 › Combat › Actions in Combat › Dash"],
    ["srd.combat.actions-in-combat.dash.note", "Actions in Combat › Dash › Note", "SRD 5.1 › Combat › Actions in Combat › Dash › Note"],
    ["srd.conditions.prone", "Prone", "SRD 5.1 › Conditions › Prone"],
  ]);
  assert.equal(sections[3].text, "Still Dash.\n##### Aside\nDeeper.");
  assert.throws(() => parseRulesText("# A\n## B\nx\n## B\ny", "SRD"), /Duplicate rules section srd\.a\.b/u);
});

test("5e ships the SRD 5.1 rules text with conditions and weapon properties; other systems ship none", () => {
  const { sections, source } = srd();
  assert.equal(source, "SRD 5.1");
  assert.ok(sections.length > 100);
  for (const id of ["srd.conditions.prone", "srd.combat.cover", "srd.combat.actions-in-combat.ready", "srd.weapon-properties.finesse",
    "srd.combat.making-an-attack.melee-attacks.grappling"]) {
    assert.ok(sections.some((section) => section.id === id), id);
  }
  assert.equal(rulesTextFor(d20Ruleset), undefined);
  assert.equal(rulesTextFor({ id: "blades-in-the-dark", version: "1.0.0" }), undefined);
});

test("keyword search finds exact rules terms and their inflections", () => {
  assert.deepEqual(rulesTerms("Prone, grappled GRAPPLING"), ["pron", "grappl", "grappl"]);
  assert.equal(keywordRulesSearch(srd(), "Prone", 3)[0].id, "srd.conditions.prone");
  assert.equal(keywordRulesSearch(srd(), "grappling", 3)[0].id, "srd.conditions.grappled");
  assert.ok(keywordRulesSearch(srd(), "falling damage", 3).some(({ id }) => id === "srd.adventuring.the-environment.falling"));
  assert.deepEqual(keywordRulesSearch(srd(), "the of and", 3), []);
});

const tiny: RulesText = { system: "dnd5e", source: "SRD 5.1", sections: parseRulesText("# C\n## Prone\nCrawl.\n## Cover\nHalf cover.", "SRD 5.1") };

function fakeQdrant(t: test.TestContext, options: { points?: number; fail?: boolean } = {}) {
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const path = new URL(url).pathname;
    const body = request.body ? JSON.parse(String(request.body)) : undefined;
    calls.push({ method: request.method!, path, body });
    if (options.fail) return new Response(null, { status: 503 });
    if (request.method === "GET") {
      return options.points === undefined ? new Response(null, { status: 404 }) : Response.json({ result: { points_count: options.points } });
    }
    if (path.endsWith("/points/query")) return Response.json({ result: { points: [{ payload: { id: "srd.c.cover" } }] } });
    return Response.json({ result: true });
  });
  return calls;
}

test("hybrid search builds a named collection once with dense and sparse vectors, then fuses both", async (t) => {
  const calls = fakeQdrant(t);
  const embedded: string[][] = [];
  const search = createRulesSearch({ url: undefined, embed: async (texts) => (embedded.push(texts), texts.map(() => [1])) });
  assert.deepEqual(await search(tiny, "behind a wall", 2), { mode: "hybrid", sections: [tiny.sections[1]] });
  await search(tiny, "Prone", 2);
  const [create, upsert] = calls.filter(({ method }) => method === "PUT");
  assert.match(create.path, /^\/collections\/astarion_rules_dnd5e_[0-9a-f]{16}$/u);
  assert.deepEqual(create.body, { vectors: { dense: { size: 1536, distance: "Cosine" } }, sparse_vectors: { keywords: { modifier: "idf" } } });
  assert.deepEqual((upsert.body!.points as { payload: unknown }[]).map(({ payload }) => payload), [{ id: "srd.c.prone" }, { id: "srd.c.cover" }]);
  assert.equal(calls.filter(({ method }) => method === "PUT").length, 2);
  assert.deepEqual(embedded[0], ["SRD 5.1 › C › Prone\nCrawl.", "SRD 5.1 › C › Cover\nHalf cover."]);
  const query = calls.filter(({ path }) => path.endsWith("/points/query")).at(-1)!.body!;
  assert.deepEqual(query.query, { fusion: "rrf" });
  assert.deepEqual((query.prefetch as { using: string }[]).map(({ using }) => using), ["dense", "keywords"]);
});

test("hybrid search reuses a complete collection and falls back to keywords while Qdrant is down", async (t) => {
  const calls = fakeQdrant(t, { points: 2 });
  const search = createRulesSearch({ url: undefined, embed: async (texts) => texts.map(() => [1]) });
  await search(tiny, "cover", 1);
  assert.equal(calls.filter(({ method }) => method === "PUT").length, 0);
  t.mock.restoreAll();
  fakeQdrant(t, { fail: true });
  t.mock.method(console, "warn", () => {});
  const down = createRulesSearch({ url: undefined, embed: async (texts) => texts.map(() => [1]) });
  assert.deepEqual(await down(tiny, "prone", 1), { mode: "keyword", sections: [tiny.sections[0]] });
  assert.throws(() => createRulesSearch({ url: "http://qdrant.example:6333", embed: async () => [] }), /loopback/u);
});

function table5e(t: test.TestContext, edit?: (kit: ReturnType<typeof loadExternalKit>) => void) {
  const kit = loadExternalKit(fileURLToPath(new URL("../../../../campaigns/lantern-watch/kit.json", import.meta.url)), "test kit");
  edit?.(kit);
  const store = new SqliteCanonLog(":memory:");
  t.after(() => store.close());
  const sessionId = "table";
  const ctx = { sessionId, actor: "dm" };
  store.initialize({ ...kit, ruleset: dnd5e }, 42, ctx, { topologyId: "mill" });
  store.record({ type: "enter_scene", sceneId: "yard", cause: { sourceId: "setup" } }, ctx);
  store.record({ type: "resolve_rule", action: "create_character", args: systemTable(dnd5e)!.starter("hero_1", "Ada", "guerrero") }, ctx);
  store.record({ type: "set_sheet", playerId: "hero_1", sheet: { id: "hero_1", name: "Ada", job: "guerrero" } }, ctx);
  const state = store.project();
  const request: BrainContextRequest = { state, sessionId, knowledge: tableKnowledge(state, sessionId), events: store.read(), turn: 1,
    inputs: [], planContext: {} as BrainContextRequest["planContext"] };
  return { store, ctx, request };
}

test("on 5e the Rulekeeper searches the SRD text and a ruleAnswer citing its section reaches the table", async (t) => {
  const { store, ctx, request } = table5e(t);
  const model = { async generate(): Promise<never> { throw new Error("Unexpected model call"); } };
  const tools = rulekeeperTools(model, request);
  const search = tools.find(({ tool }) => tool.name === "rules_search")!;
  const { mode, sections } = await search.execute({ query: "Prone" }) as { mode: string; sections: { id: string; source: string }[] };
  assert.equal(mode, "keyword");
  assert.deepEqual(sections[0], { id: "srd.conditions.prone", title: "Prone", source: "SRD 5.1 › Conditions › Prone",
    text: srd().sections.find(({ id }) => id === "srd.conditions.prone")!.text });
  const poisons = await search.execute({ query: "Wyvern Poison" }) as { sections: { id: string; text: string }[] };
  assert.match(poisons.sections.find(({ id }) => id === "srd.equipment.poisons.sample-poisons")!.text, /24 \(7d6\) poison damage/u);
  assert.match(String((await search.execute({ query: "" }) as { error: string }).error), /query/u);
  assert.match(rulesTextAddendum(request.state), /rules_search/u);
  assert.match(RULEKEEPER_LOOKUP_ADDENDUM, /Sin cita no hay respuesta/u);

  const ruleAnswer = { text: "Si estás a 5 pies o menos de una criatura derribada, la atacás con ventaja.", citations: ["srd.conditions.prone"] };
  const result = executeTurnPlan({ runId: "table", turn: 1, sequence: store.project().seq, inputs: [], intents: [{
    id: "ask", kind: "query", actor: "hero_1", span: "¿Tengo ventaja contra el orco derribado?", question: "¿Tengo ventaja contra el orco derribado?", ruleAnswer,
  }] }, store, ctx);
  assert.deepEqual(result.results.map(({ status, queryAnswer }) => [status, queryAnswer]), [["applied", ruleAnswer.text]]);
  const uncited = executeTurnPlan({ runId: "table", turn: 1, sequence: store.project().seq, inputs: [], intents: [{
    id: "ask-again", kind: "query", actor: "hero_1", span: "¿Y si me derriban?", question: "¿Y si me derriban?",
    ruleAnswer: { text: "Te morís.", citations: ["srd.made-up"] },
  }] }, store, ctx);
  assert.deepEqual(uncited.results.map(({ status, queryAnswer, unansweredQuery }) => [status, queryAnswer, unansweredQuery]),
    [["applied", undefined, true]]);
});

test("on 5e an ambush opens the fight with its first turn started, and a foe with no stat block only turns hostile", (t) => {
  const { store, ctx } = table5e(t);
  const ambush = (turn: number, npcId: string) => executeTurnPlan({ runId: "table", turn, sequence: store.project().seq, inputs: [], intents: [],
    subscriptions: [{ id: `${npcId}_ambush`, when: { on: "beat", every: 1 }, then: [{ do: "ambush", npcId }], reason: "Lurks" }] }, store, ctx);
  const caretaker = ambush(1, "caretaker");
  assert.equal(store.project().sessions.get("table")?.combat, undefined, "the table has no stat block for the caretaker");
  assert.equal(store.project().sceneWorld!.npcs.get("caretaker")?.disposition, "hostile");
  assert.equal(caretaker.combatSeqs?.length, 1, "only the ambush is told");
  ambush(2, "giant_rat");
  const combat = store.project().sessions.get("table")?.combat;
  assert.ok(combat?.order.some(({ id }) => id === "giant_rat"));
  assert.ok(combat?.actor, "the first turn is under way");
});

test("on 5e an ambusher above what a level 1 hero can face stays out of the fight and only turns hostile", (t) => {
  const { store, ctx } = table5e(t, ({ kit }) => {
    kit.npcs.push({ ...kit.npcs[0], id: "oso", name: "Oso pardo", monsterId: "brown-bear" });
    kit.topologies.find(({ id }) => id === "mill")!.scenes.find(({ id }) => id === "yard")!.npcIds.push("oso");
  });
  executeTurnPlan({ runId: "table", turn: 1, sequence: store.project().seq, inputs: [], intents: [],
    subscriptions: [{ id: "oso_ataca", when: { on: "beat", every: 1 }, then: [{ do: "ambush", npcId: "oso" }], reason: "Defiende su cueva" }] }, store, ctx);
  assert.equal(store.project().sessions.get("table")?.combat, undefined, "a Brown Bear (CR 1, tier 2) is beyond tier 1");
  assert.equal(store.project().sceneWorld!.npcs.get("oso")?.disposition, "hostile");
});

test("on 5e the Game Master spawns monsters from the bestiary up to its place's danger tier, and they fight with that stat block", (t) => {
  const { store, ctx } = table5e(t);
  const spawn = (id: string, monsterId?: string) => ({ type: "spawn" as const, kind: "monster" as const, sceneId: "yard", reason: "Sale del molino",
    npc: { id, name: "Bestia", archetype: "Alimaña", want: "Comer", fear: "El fuego", boundary: "Huye herida", voice: "Chilla" },
    ...(monsterId && { monsterId }) });
  assert.throws(() => store.record(spawn("oso", "brown-bear"), ctx), /brown-bear is not in the bestiary up to danger tier 1/u);
  assert.throws(() => store.record(spawn("bestia"), ctx), /A monster needs a monsterId from the bestiary/u);
  assert.throws(() => store.record({ ...spawn("brown-bear"), kind: "npc" }, ctx), /brown-bear is a bestiary creature, so it spawns as a monster/u,
    "a person with a bestiary id would otherwise fight with that creature's stat block");
  store.record(spawn("rata_gigante", "giant-rat"), ctx);
  assert.equal(store.project().sceneWorld!.npcs.get("rata_gigante")?.disposition, "hostile");
  executeTurnPlan({ runId: "table", turn: 1, sequence: store.project().seq, inputs: [], intents: [],
    subscriptions: [{ id: "rata_ataca", when: { on: "beat", every: 1 }, then: [{ do: "ambush", npcId: "rata_gigante" }], reason: "Hambre" }] }, store, ctx);
  assert.ok(store.project().sessions.get("table")?.combat?.order.some(({ id }) => id === "rata_gigante"));
  const rat = systemTable(dnd5e)!.sheets(store.project()).find(({ id }) => id === "rata_gigante");
  assert.equal(rat?.hp, 7, "the Giant Rat's own stat block");
});

test("citations are public rules of the run's own system", () => {
  assert.equal(citesPublicRules(["srd.conditions.prone", "5e-check"], dnd5e), true);
  const creature = systemTable(dnd5e)!.rules!.find(({ kind }) => kind === "creature")!;
  assert.equal(citesPublicRules([creature.id], dnd5e), false);
  const manual = loadRulesManual()[0].id;
  assert.equal(citesPublicRules([manual], dnd5e), false);
  assert.equal(citesPublicRules([manual], d20Ruleset), true);
  assert.equal(citesPublicRules(["srd.conditions.prone"], d20Ruleset), false);
});

test("d20 games keep the manual lookup and get no rules_search", () => {
  const tools = rulekeeperTools({ async generate(): Promise<never> { throw new Error("Unexpected model call"); } },
    { state: { run: { ruleset: { id: d20Ruleset.id, version: d20Ruleset.version } } } } as BrainContextRequest);
  assert.deepEqual(tools.map(({ tool }) => tool.name), ["apply", "rules_lookup", "rules_ruling", "rules_preview"]);
});

const homebrew = "# Glimmerstone Rules\n## Glimmerstone\nA glimmerstone sheds bright light in a 20-foot radius and hums whenever a lie is spoken within 30 feet.";
const anaManual: PrivateManual = { id: "glimmer", system: "dnd5e", title: "Ana's Homebrew", importedAt: "2026-12-22T00:00:00.000Z",
  sections: manualSections("glimmer", "Ana's Homebrew", homebrew, "markdown") };
const glimmerstone = "manual.glimmer.glimmerstone-rules.glimmerstone";

test("a manual splits by heading like the SRD, or by page and paragraph when it has none", () => {
  assert.deepEqual(manualSections("m", "Book", "# A\n## B\nx\n## B\ny\n## B\nz", "markdown").map(({ id }) => id),
    ["manual.m.a.b", "manual.m.a.b-2", "manual.m.a.b-3"]);
  assert.throws(() => parseRulesText("# A\n## B\nx\n## B\ny", "SRD 5.1"), /Duplicate rules section srd\.a\.b/u);
  assert.deepEqual(manualSections("m", "Book", "First page.\r\n\r\nSame page.\f# Not a heading in plain text.", "plain").map(({ id, title, source, text }) => [id, title, source, text]), [
    ["manual.m.p1-1", "p. 1", "Book › p. 1", "First page.\n\nSame page."],
    ["manual.m.p2-1", "p. 2", "Book › p. 2", "# Not a heading in plain text."],
  ]);
  assert.deepEqual(manualSections("m", "Book", `${"a".repeat(1_500)}\n\n${"b".repeat(1_500)}`, "plain").map(({ id, title }) => [id, title]),
    [["manual.m.1", "§1"], ["manual.m.2", "§2"]]);
  assert.deepEqual(manualSections("m", "Book", " \n\f\n", "plain"), []);
  assert.deepEqual(manualSections("m", "Book", "No headings here.\n\nJust **Markdown** prose.", "markdown").map(({ id }) => id), ["manual.m.1"]);
  assert.deepEqual(manualSections("m", "Book", "#   Magic\n##  Wands\nA wand.", "markdown").map(({ id }) => id), ["manual.m.magic.wands"]);
  // A long section is cited in parts, so its later rules are not cut off by rules_search's per-section limit.
  const long = manualSections("m", "Book", `# Magic\n## Wands\n${"word ".repeat(900)}\n\nThe last rule.`, "markdown");
  assert.deepEqual(long.map(({ id, title }) => [id, title]), [["manual.m.magic.wands", "Wands"], ["manual.m.magic.wands~2", "Wands (2)"],
    ["manual.m.magic.wands~3", "Wands (3)"]]);
  assert.ok(long.every(({ text }) => text.length <= 2_000));
  assert.match(long.at(-1)!.text, /The last rule\.$/u);
  assert.equal(manualSections("m", "Book", "# A\nx\n".repeat(50_000), "markdown").at(-1)!.id, "manual.m.a-50000");
});

test("an owner's manual is searched and cited only at that owner's tables on keyword search", async (t) => {
  const { store, ctx, request } = table5e(t);
  const model = { async generate(): Promise<never> { throw new Error("Unexpected model call"); } };
  const ana = shelfWith("user_ana", [anaManual]);
  const leo = shelfWith("user_leo", []);
  const searchAt = async (shelf: typeof ana) => (await rulekeeperTools(model, request, undefined, shelf)
    .find(({ tool }) => tool.name === "rules_search")!.execute({ query: "glimmerstone lie" }) as { sections: { id: string }[] }).sections;
  assert.equal((await searchAt(ana))[0].id, glimmerstone);
  assert.ok(!(await searchAt(leo)).some(({ id }) => id.startsWith("manual.")));
  assert.equal(ana(dnd5e)!.owner, "user_ana");
  assert.equal(leo(dnd5e), srd());
  assert.equal(ana(d20Ruleset), undefined);
  assert.match(rulesTextAddendum(request.state, ana), /SRD 5\.1 \+ Ana's Homebrew/u);

  const ruleAnswer = { text: "La piedra zumba cuando alguien miente cerca.", citations: [glimmerstone] };
  const ask = (id: string, shelf: typeof ana) => executeTurnPlan({ runId: "table", turn: 1, sequence: store.project().seq, inputs: [],
    intents: [{ id, kind: "query", actor: "hero_1", span: "¿Qué hace la piedra?", question: "¿Qué hace la piedra?", ruleAnswer }] },
  store, ctx, { rulesShelf: shelf }).results[0].queryAnswer;
  assert.equal(ask("ask-leo", leo), undefined);
  assert.equal(ask("ask-public", rulesTextFor), undefined);
  assert.equal(ask("ask-ana", ana), ruleAnswer.text);
});

test("on Qdrant each owner's manuals get a collection named after the owner, so no other table's query reaches them", async (t) => {
  const calls = fakeQdrant(t);
  const search = createRulesSearch({ url: undefined, embed: async (texts) => texts.map(() => [1]) });
  const owned = (owner: string): RulesText => ({ ...tiny, owner, source: "SRD 5.1 + Ana's Homebrew", sections: [...tiny.sections, ...anaManual.sections] });
  // The same manual imported by two accounts still lands in two collections.
  for (const text of [tiny, owned("user_ana"), owned("user_leo")]) await search(text, "glimmerstone", 1);
  const created = calls.filter(({ method, path }) => method === "PUT" && !path.includes("/points")).map(({ path }) => path);
  assert.equal(new Set(created).size, 3);
  assert.match(created[0], /^\/collections\/astarion_rules_dnd5e_[0-9a-f]{16}$/u);
  for (const path of created.slice(1)) assert.match(path, /^\/collections\/astarion_rules_dnd5e_owner_[0-9a-f]{16}_[0-9a-f]{16}$/u);
  const stored = (collection: string) => calls.filter(({ path }) => path === `${collection}/points`)
    .flatMap(({ body }) => (body!.points as { payload: { id: string } }[]).map(({ payload }) => payload.id));
  assert.deepEqual(stored(created[0]), ["srd.c.prone", "srd.c.cover"]);
  assert.ok(stored(created[1]).includes(glimmerstone));
  const queried = calls.filter(({ path }) => path.endsWith("/points/query")).map(({ path }) => path.replace("/points/query", ""));
  assert.deepEqual(queried, created);
});
