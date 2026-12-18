import assert from "node:assert/strict";
import { test } from "node:test";
import { locationGraph, parseAdventurePackage } from "../src/index.js";
import { lintAdventureKit } from "../src/kit-lint.js";
import type { CampaignPackageV2 } from "../src/index.js";

type Topology = CampaignPackageV2["kit"]["topologies"][number];

function kit(): CampaignPackageV2 {
  return {
    schemaVersion: 2, id: "hamlet_kit", title: "The Hamlet",
    ruleset: { id: "d20", version: "1" }, language: "en", toneNotes: [], contentToAvoid: [],
    kit: {
      regions: [{ id: "vale", name: "Vale" }],
      topologies: [{
        id: "vale", entrySceneId: "square",
        locations: [
          { id: "town", name: "Town", regionId: "vale", x: 0, y: 0, initialSceneId: "square",
            description: "Low roofs around a muddy square.", mood: "wary",
            images: [{ id: "town_map", audience: "players", src: "town.png" }, { id: "town_secret", audience: "gm", src: "cellar.png" }],
            gmNotes: "The mayor owes the gnomes money." },
          { id: "temple", name: "Temple", regionId: "vale", x: 3, y: 1, initialSceneId: "nave" },
        ],
        connections: [{ id: "temple_road", between: ["town", "temple"], kind: "road", travelHours: 2 }],
        sceneTriggers: [{
          id: "town_celebrates",
          when: [{ type: "feature_state", sceneId: "nave", featureId: "altar", state: "cleansed" }],
          setScene: { locationId: "town", sceneId: "celebration" },
        }],
        scenes: [
          { id: "square", locationId: "town", name: "Square", regionId: "vale", x: 0, y: 0, question: "Who needs help?",
            npcIds: ["warden"], features: [{ id: "gate", name: "Gate", initialState: "shut", states: ["shut"] }] },
          { id: "celebration", locationId: "town", name: "Feast", regionId: "vale", x: 0, y: 0,
            question: "Who gets the credit?", terminal: true, npcIds: [], features: [] },
          { id: "nave", locationId: "temple", name: "Nave", regionId: "vale", x: 3, y: 1, question: "Can the altar be saved?",
            npcIds: [], features: [{ id: "altar", name: "Altar", initialState: "defiled", states: ["defiled", "cleansed"] }] },
        ],
        routes: [
          { id: "fight", from: "square", to: "nave", method: "combat", npcId: "warden", requires: [] },
          { id: "talk", from: "square", to: "nave", method: "social", npcId: "warden", offerId: "escort", requires: [] },
          { id: "search", from: "square", to: "nave", method: "investigation", clueId: "key", requires: [] },
          { id: "to_town", from: "nave", to: "square", method: "travel", requires: [] },
        ],
      }],
      npcs: [{ id: "warden", name: "Warden", archetype: "Guard", want: "Keep the road shut", fear: "Raiders",
        boundary: "No strangers at night", voice: "Gruff", offers: [{ id: "escort", terms: "Escort us", cost: "Pay the toll" }] }],
      clues: [{ id: "key", fact: "The gate key hangs inside",
        discoveries: [{ topologyId: "vale", sceneId: "square", featureId: "gate", method: "inspect" }] }],
      objectives: [{ id: "save", topologyId: "vale", goal: "Save the temple", routeIds: ["fight", "talk", "search"] }],
      complications: [], twists: [], bosses: [], palettes: [],
    },
  };
}

const vale = (input: CampaignPackageV2): Topology => input.kit.topologies[0]!;

test("assets can be attached to scenes and locations without exposing arbitrary URLs or aliasing IDs", () => {
  const input = kit();
  const asset = { id: "map", kind: "map" as const, title: "Town sketch", src: "/handouts/town.svg" };
  vale(input).locations![0]!.assets = [asset];
  assert.deepEqual(parseAdventurePackage(input), input);
  vale(input).scenes[0].assets = [asset];
  assert.throws(() => parseAdventurePackage(input), /Duplicate asset in topology vale: map/);
  vale(input).scenes[0].assets = [{ ...asset, id: "other", src: "/handouts/../private.png" }];
  assert.throws(() => parseAdventurePackage(input), /assets/);
});

test("an authored location graph parses, and a trigger is a path to the win scene", () => {
  const parsed = parseAdventurePackage(kit());
  assert.equal(parsed.schemaVersion, 2);
  const graph = locationGraph(vale(kit()));
  assert.equal(graph.authored, true);
  assert.deepEqual(graph.locations.map(({ id }) => id), ["town", "temple"]);
  assert.equal(graph.sceneLocation.get("celebration"), "town");
});

test("the linter rejects broken location, connection and trigger references", () => {
  const broken = kit();
  const topology = vale(broken);
  topology.scenes[2]!.locationId = "nowhere";
  topology.connections![0]!.between = ["town", "castle"];
  topology.sceneTriggers![0]!.setScene.sceneId = "nave";
  topology.sceneTriggers![0]!.when = [{ type: "feature_state", sceneId: "nave", featureId: "altar", state: "gilded" }];
  const issues = lintAdventureKit(broken.kit).join("\n");
  assert.match(issues, /scene nave references unknown location nowhere/);
  assert.match(issues, /castle/);
  assert.match(issues, /town_celebrates/);
  assert.match(issues, /unknown Feature state nave\/altar\/gilded/);
});

test("a scene cannot hide a location id when the topology declares no locations", () => {
  const legacy = kit();
  const topology = vale(legacy);
  delete topology.locations;
  delete topology.connections;
  delete topology.sceneTriggers;
  assert.match(lintAdventureKit(legacy.kit).join("\n"), /names location town but the topology has no locations/);
});

test("a legacy kit migrates on load to one location per scene joined by its routes", () => {
  const legacy = kit();
  const topology = vale(legacy);
  delete topology.locations;
  delete topology.connections;
  delete topology.sceneTriggers;
  topology.scenes = topology.scenes.filter(({ id }) => id !== "celebration");
  topology.routes = topology.routes.filter(({ id }) => id !== "to_town");
  for (const scene of topology.scenes) delete scene.locationId;
  topology.scenes[1]!.terminal = true;
  assert.deepEqual(lintAdventureKit(legacy.kit), []);
  const graph = locationGraph(topology);
  assert.equal(graph.authored, false);
  assert.deepEqual(graph.locations.map(({ id, initialSceneId }) => [id, initialSceneId]), [["square", "square"], ["nave", "nave"]]);
  assert.deepEqual(graph.connections.map(({ between, oneWay }) => [between, oneWay ?? false]), [[["square", "nave"], true]]);
  assert.deepEqual(graph.sceneTriggers, []);
});
