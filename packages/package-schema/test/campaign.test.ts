import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { campaignPackageJsonSchema, parseCampaignPackage } from "../src/index.js";

const campaign: unknown = JSON.parse(readFileSync(
  new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url), "utf8",
));

test("versioned campaign parses and has an exportable JSON Schema", () => {
  assert.equal(parseCampaignPackage(campaign).schemaVersion, 1);
  assert.deepEqual(campaignPackageJsonSchema.properties?.schemaVersion, { type: "number", const: 1 });
  assert.throws(() => parseCampaignPackage({ ...parseCampaignPackage(campaign), schemaVersion: 2 }));
});

test("linter catches unreachable or stranded beats and accepts fail-forward exits", () => {
  const input = parseCampaignPackage(campaign);
  const [entry, terminal] = input.spine.acts[0].chapters[0].beats;
  entry.exits = [];
  assert.doesNotThrow(() => parseCampaignPackage(input));
  entry.failForward = [entry.id];
  assert.throws(() => parseCampaignPackage(input), /no path to a terminal beat: crossroads/);
  assert.throws(() => parseCampaignPackage(input), new RegExp(`Unreachable beat: ${terminal.id}`));
});

test("linter rejects bad slot tables and consequence references", () => {
  const input = parseCampaignPackage(campaign);
  input.tables[0].entries[0].value = "not a location";
  input.consequences[0].npcId = "not_the_queen";
  input.spine.acts[0].chapters[0].beats[1].entryConditions = [{ type: "npc_killed", npcId: "not_the_queen" }];
  assert.throws(() => parseCampaignPackage(input), /needs a table of location templates/);
  assert.throws(() => parseCampaignPackage(input), /Unknown NPC or faction in consequence/);
  assert.throws(() => parseCampaignPackage(input), /Unknown NPC in entry condition for beat gate/);
});

test("linter validates typed exploration objectives without requiring them", () => {
  const input = parseCampaignPackage(campaign);
  const [entry] = input.spine.acts[0].chapters[0].beats;
  entry.goals = ["Talk to the villagers"];
  assert.doesNotThrow(() => parseCampaignPackage(input));
  entry.goals.push({ type: "visit_location", locationId: "unknown_location", description: "the dungeon" },
    { type: "defeat_npc", npcId: "unknown_npc" });
  assert.throws(() => parseCampaignPackage(input), /Unknown location in goal for beat crossroads: unknown_location/);
  assert.throws(() => parseCampaignPackage(input), /Unknown NPC in goal for beat crossroads: unknown_npc/);
});
