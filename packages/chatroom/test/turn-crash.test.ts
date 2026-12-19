import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { d20Ruleset } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import type { DmModel, Reply } from "@astarion/brain/model";
import { MultiplayerGame } from "../src/multiplayer.js";
import type { SceneOutcome } from "@astarion/brain/scene-outcome";

function kit(): CampaignPackageV2 {
  return {
    schemaVersion: 2, id: "crash_kit", title: "El dique",
    ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
    language: "es", toneNotes: ["Rioplatense voseo"], contentToAvoid: [],
    kit: {
      regions: [{ id: "south", name: "Sur" }],
      topologies: [{
        id: "dique", entrySceneId: "yard",
        scenes: [
          {
            id: "yard", name: "Patio del dique", regionId: "south", x: 0, y: 0,
            sensoryFrame: "El agua golpea la reja oxidada.", question: "¿Cómo cruzan el dique?", npcIds: ["guard", "herbalist"],
            features: [{ id: "lantern", name: "Farol del patio", initialState: "unlit", states: ["unlit", "lit"],
              transitions: [{ id: "light", from: "unlit", to: "lit", action: "Encender el farol" }] }],
          },
          {
            id: "inside", name: "Sala de cadenas", regionId: "south", x: 0, y: -1,
            sensoryFrame: "Cadenas húmedas cuelgan sobre el canal negro.", question: "¿Qué hacen ahora?", npcIds: ["guard"], features: [],
          },
          {
            id: "end", name: "Salida del dique", regionId: "south", x: 0, y: -2, terminal: true,
            sensoryFrame: "El paso hacia el valle queda despejado.", question: "¿Qué hacen ahora?", npcIds: [], features: [],
          },
        ],
        routes: [
          { id: "fight", from: "yard", to: "inside", method: "combat", npcId: "guard", requires: [] },
          { id: "bargain", from: "yard", to: "inside", method: "social", npcId: "guard", offerId: "proof", requires: [] },
          { id: "search", from: "yard", to: "inside", method: "investigation", clueId: "latch", requires: [] },
          { id: "finish", from: "inside", to: "end", method: "travel", requires: [] },
        ],
      }],
      npcs: [
        { id: "guard", name: "Sereno", archetype: "Centinela", want: "Cuidar el dique", fear: "La crecida",
          boundary: "No abro la brecha sin garantía.", voice: "Seco y cortante.",
          offers: [{ id: "proof", terms: "Probar que el dique aguanta", cost: "Esperar la ronda" }] },
        { id: "herbalist", name: "Ilse", archetype: "Herbolaria", want: "Juntar musgo", fear: "El fuego",
          boundary: "No hablo de la reina.", voice: "Serena y susurrada.", offers: [] },
      ],
      clues: [{ id: "latch", fact: "Un pestillo oculto abre la reja",
        discoveries: [{ topologyId: "dique", sceneId: "yard", npcId: "herbalist", method: "ask",
          answer: "Bajo el musgo hay un pestillo, tocalo despacio." }] }],
      objectives: [{ id: "cross", topologyId: "dique", goal: "Cruzar el dique", routeIds: ["fight", "bargain", "search"] }],
      complications: [], twists: [], bosses: [],
      palettes: [
        { id: "lluvia", regionId: "south", details: ["Llovizna fina sobre la reja", "Charcos con reflejos de farol"] },
        { id: "niebla", regionId: "south", details: ["Niebla blanca sobre el canal", "Olor a hierro mojado"] },
      ],
    },
  };
}

type Failures = { planner: number; narrator: number };

/** A deterministic brain and narrator; `failures` makes the next calls of either throw like a provider outage. */
function model(failures: Failures): DmModel {
  return {
    async generate(_system, messages, tools): Promise<Reply> {
      const payload = JSON.parse((messages[0] as { text: string }).text) as Record<string, unknown>;
      if (tools.some(({ name }) => name === "submit_turn_plan")) {
        if (failures.planner > 0 && failures.planner--) throw new Error("brain offline");
        const intents = (payload.inputs as { seat: string; text: string }[]).map(({ seat, text }, i) => text.includes("Ilse")
          ? { id: `i${i}`, kind: "talk", actor: seat, span: text, npcId: "herbalist", dialogueKind: "answer", clueId: "latch" }
          : { id: `i${i}`, kind: "interact", actor: seat, span: text, featureId: "lantern", transitionId: "light" });
        return { text: "", calls: [{ id: "plan", name: "submit_turn_plan", args: { intents } }] };
      }
      if (failures.narrator > 0 && failures.narrator--) throw new Error("narrator offline");
      const outcome = payload as Omit<SceneOutcome, "beats"> & { beats: (SceneOutcome["beats"][number] | { replyId: string })[] };
      const motif = outcome.motifs[0];
      return { text: JSON.stringify({
        ambience: motif ? { motifId: motif.id, text: `${motif.text}, lenta.` } : null,
        segments: outcome.beats.map((beat) => "replyId" in beat ? { kind: "reply", replyId: beat.replyId, lead: "Alguien toma la palabra" } : ({
          kind: "narration", text: beat.confirmedResult ?? beat.requiredText
            ?? (beat.featureResult || beat.unansweredBy || beat.occupiedActors ? beat.fact : "La escena responde."),
        })),
        callback: null, invitation: null,
      }) };
    },
  };
}

const settings = { size: 2, timeoutMs: 30_000, manualRolls: false, runtime: 2 as const, seed: 3 };

async function settled(game: MultiplayerGame) {
  for (let i = 0; i < 300; i++) {
    const { phase, turn } = game.state(0, 0, 0, null);
    if (phase === "retryable" || (phase === "waiting" && turn === 2)) return phase;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("The turn did not settle");
}

function canon(path: string) {
  const log = new SqliteCanonLog(path, d20Ruleset, { readOnly: true });
  try { return log.read(); }
  finally { log.close(); }
}

/** Restarts the table from `path` and plays the turn out, retrying once if a provider outage left it retryable. */
async function restart(path: string, failures: Failures, token: string) {
  const game = new MultiplayerGame(model(failures), "crash", path, () => {});
  game.resume();
  if (await settled(game) === "retryable") {
    game.retry(token, 1);
    assert.equal(await settled(game), "waiting");
  }
  const narration = game.state(0, 0, 0, null).narration.filter(({ kind }) => kind === "dm");
  await game.close();
  return narration;
}

/**
 * Plays one runtime-2 turn while copying the database after every commit, then restarts a table from each copy as a
 * crash at that boundary would, including after the outcome is published and before the turn is committed.
 */
async function crashAtEveryBoundary(t: TestContext, failures: Failures) {
  const dir = mkdtempSync(join(tmpdir(), "astarion-crash-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const game = new MultiplayerGame(model(failures), "crash", path, () => {}, { ...settings, kitCampaign: kit() });
  const ana = game.join("Ana", "guerrero", "femenino");
  const bea = game.join("Bea", "sanador", "femenino");
  game.submit(ana.token, 1, "Le pregunto a Ilse por la reja");

  const boundaries: string[] = [];
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    exec.call(this, sql);
    if (sql === "COMMIT") {
      const copy = join(dir, `boundary-${boundaries.length}.sqlite`);
      exec.call(this, `VACUUM INTO '${copy}'`);
      boundaries.push(copy);
    }
  };
  try {
    game.submit(bea.token, 1, "Enciendo el farol");
    if (await settled(game) === "retryable") {
      game.retry(bea.token, 1);
      assert.equal(await settled(game), "waiting");
    }
  } finally {
    DatabaseSync.prototype.exec = exec;
  }
  await game.close();
  const finalCanon = canon(path);
  const expected = await restart(path, failures, bea.token);
  assert.equal(expected.filter(({ turn }) => turn === 1).length, 2, "the uncrashed turn has its opening and one outcome");
  assert.equal(expected.filter(({ text }) => text.startsWith("Hasta acá:")).length, 1, "the restart recaps once");
  assert.ok(boundaries.length >= 4, `only ${boundaries.length} commit boundaries`);

  for (const [index, boundary] of boundaries.entries()) {
    const copy = join(dir, `resumed-${index}.sqlite`);
    copyFileSync(boundary, copy);
    await restart(copy, failures, bea.token);
    const narration = await restart(copy, failures, bea.token);
    const label = `crash after commit ${index + 1} of ${boundaries.length}`;
    assert.deepEqual(canon(copy), finalCanon, `${label}: canon`);
    assert.deepEqual(narration.map(({ turn, seq, text }) => ({ turn, seq, text })),
      expected.map(({ turn, seq, text }) => ({ turn, seq, text })), `${label}: one narration and one recap per canon head`);
  }
}

test("a runtime-2 turn resumed after a crash at any commit boundary narrates and recaps each beat once", async (t) => {
  await crashAtEveryBoundary(t, { planner: 0, narrator: 0 });
});

test("a crash at any boundary while the narrator is down keeps its fallback narration single", async (t) => {
  await crashAtEveryBoundary(t, { planner: 0, narrator: Infinity });
});

test("a crash at any boundary of a retried turn after a brain outage narrates the outcome once", async (t) => {
  await crashAtEveryBoundary(t, { planner: 1, narrator: 0 });
});
