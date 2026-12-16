// Exports a hosted game (the SQLite file `MultiplayerGame` writes, e.g. from
// `pnpm sim:eval --live`) into a table recording the player app can replay.
//
//   pnpm --filter @astarion/table export-recording -- --db game.sqlite --out public/recordings/x.json
//
// Canon is replayed with the engine, read-only; narration and player text come
// from the hosted checkpoint. Pacing is derived from text length because the
// log stores order, not wall-clock time.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { replay } from "@astarion/engine";
import type { Projection } from "@astarion/engine";
import { SKILL_LABELS } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import type { Handout, Sheet, TableEvent } from "../src/protocol/table.ts";
import type { Recording } from "../src/sources/recording.ts";
import { tableSheet } from "../src/protocol/engine-sheet.ts";

type Canon = { seq: number; type: string; actor: string; payload: Record<string, unknown> };
type Checkpoint = {
  entries: { turn: number; seq: number; kind: string; text: string; recipients?: readonly string[] }[];
  actions: { playerId: string; text: string }[];
};
type Trigger = { when: { location?: string; mentions?: string }; handout: Handout };
type CheckOutcome = {
  kind: "check_resolved"; actorId: string; stat: string; skill: string | null; dc: number;
  roll: { mode: "normal" | "ventaja" | "desventaja"; kept: number }; total: number; success: boolean;
};

const { values } = parseArgs({ options: {
  db: { type: "string" }, out: { type: "string" }, title: { type: "string", default: "La Puerta del Musgo" },
  handouts: { type: "string", default: resolve(import.meta.dirname, "../recordings/handouts.json") },
  "live-from-turn": { type: "string", default: "1" }, model: { type: "string" },
} });
if (!values.db || !values.out) throw new Error("Usage: export-recording --db <game.sqlite> --out <recording.json>");

const db = new DatabaseSync(values.db, { readOnly: true });
const canon = (db.prepare("SELECT event_json FROM canon_events ORDER BY seq").all() as { event_json: string }[])
  .map(({ event_json }) => JSON.parse(event_json) as Canon);
const checkpoint = JSON.parse((db.prepare("SELECT checkpoint FROM hosted_game").get() as { checkpoint: string }).checkpoint) as Checkpoint;
const triggers = JSON.parse(readFileSync(values.handouts, "utf8")) as Trigger[];

const pace = { narration: (text: string) => 1800 + text.length * 32, action: (text: string) => 1400 + text.length * 22 };
const events: Recording["events"] = [];
let at = 0;
const push = (event: TableEvent, gap = 0) => events.push({ at: (at += gap), event });

const sheets = new Map<string, string>();
let location: string | null = null;
let turn = 0;
const setTurn = (next: number) => {
  if (next <= turn) return;
  turn = next;
  push({ kind: "turn", turn, phase: "collecting" }, 600);
};
const fired = new Set<string>();

function fireHandouts(text?: string) {
  for (const { when, handout } of triggers) {
    if (fired.has(handout.id) || (when.location && when.location !== location)) continue;
    if (when.mentions && !text?.includes(when.mentions)) continue;
    fired.add(handout.id);
    push({ kind: "handout", handout }, 1500);
  }
}

function project(state: Projection) {
  for (const { sheet } of state.party.values()) {
    const next: Sheet = tableSheet(sheet as CharacterSheet);
    const json = JSON.stringify(next);
    if (sheets.get(next.id) !== json) {
      sheets.set(next.id, json);
      push({ kind: "sheet", sheet: next });
    }
  }
  const place = state.world.locations.get(state.world.partyLocationId ?? "");
  if (place && place.name !== location) {
    location = place.name;
    push({ kind: "scene", name: place.name, frame: place.description }, 800);
    fireHandouts();
  }
}

// `action_accepted` records the hash of the text that opened the action; roll replies never match one.
const texts = new Map(checkpoint.actions.map(({ text }) => [createHash("sha256").update(text).digest("hex"), text]));
const narrations = checkpoint.entries.filter(({ kind, recipients }) => kind === "dm" && !recipients);

const final = replay(canon);
push({ kind: "seats", seats: [...final.party.values()].map(({ sheet }) => {
  const { id, name, job } = tableSheet(sheet as CharacterSheet);
  return { id, name, job };
}) });

for (let i = 0; i < canon.length; i++) {
  const event = canon[i];
  let state: Projection | null = null;
  try {
    state = replay(canon.slice(0, i + 1));
  } catch {
    // Setup prefixes before every procedural location exists do not replay.
  }
  if (state) {
    project(state);
  }
  if (event.type === "action_accepted") {
    const { turn: actionTurn, playerId, actionId, input } = event.payload as { turn: number; playerId: string; actionId: string; input: string };
    setTurn(actionTurn);
    const text = texts.get(input);
    if (text) push({ kind: "action", id: actionId, turn, playerId, text }, pace.action(text));
  }
  if (event.type === "rule_resolved") {
    const outcome = (event.payload as { outcome?: CheckOutcome }).outcome;
    if (outcome?.kind === "check_resolved") {
      const check = outcome.skill ? `${SKILL_LABELS[outcome.skill as keyof typeof SKILL_LABELS]} · ${outcome.stat}` : outcome.stat;
      const { mode, kept } = outcome.roll;
      const label = mode === "normal" ? check : `${check} · con ${mode}`;
      push({
        kind: "roll", id: `roll-${event.seq}`, turn, playerId: outcome.actorId, label, sides: 20,
        rolls: [kept], modifier: outcome.total - kept, total: outcome.total,
        dc: outcome.dc, success: outcome.success,
      }, 1600);
    }
  }
  while (narrations[0] && narrations[0].seq <= event.seq && (i + 1 === canon.length || canon[i + 1].seq > narrations[0].seq)) {
    const { turn: narrationTurn, text } = narrations.shift()!;
    setTurn(narrationTurn);
    push({ kind: "narration", id: `dm-${events.length}`, turn, text }, pace.narration(text));
    fireHandouts(text);
  }
}

const liveFromTurn = Number(values["live-from-turn"]);
// History ends at that turn's opening narration; the players' first moves play live.
const opening = events.findIndex(({ event }) => event.kind === "turn" && event.turn >= liveFromTurn);
const liveFrom = opening === -1 ? -1 : events.findIndex(({ event }, index) => index > opening && (event.kind === "action" || event.kind === "roll"));
const recording: Recording = {
  title: values.title,
  source: { kind: "hosted-game-sqlite", file: basename(values.db), ...(values.model ? { model: values.model } : {}) },
  liveFrom: liveFrom === -1 ? events.length : liveFrom,
  events,
};
writeFileSync(values.out, JSON.stringify(recording, null, 1) + "\n");
console.log(`${values.out}: ${events.length} events, ${narrations.length} unplaced narrations, live from #${recording.liveFrom}`);
