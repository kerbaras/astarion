import assert from "node:assert/strict";
import { test } from "node:test";
import { TablePacer, tablePacing } from "../src/table-pacing.js";

const seats = ["ana", "bea"];

test("a burst waits for the default quiet until the table's rhythm is known", () => {
  const pacer = new TablePacer();
  assert.equal(pacer.closeAt(seats, 0), undefined);
  pacer.message("ana", 1_000);
  assert.equal(pacer.closeAt(seats, 1_000), 1_000 + tablePacing.defaultQuietMs);
});

test("the quiet adapts to the table's usual pause and stays inside its bounds", () => {
  const pacer = new TablePacer();
  for (const at of [0, 1_000, 2_000, 3_000, 4_000]) pacer.message("ana", at);
  assert.equal(pacer.quietMs(), tablePacing.minQuietMs);
  const slow = new TablePacer();
  for (const at of [0, 3_000, 6_000, 9_000]) slow.message("ana", at);
  assert.equal(slow.quietMs(), 4_500);
  const silent = new TablePacer();
  for (const at of [0, 20_000, 40_000, 60_000]) silent.message("ana", at);
  assert.equal(silent.quietMs(), tablePacing.maxQuietMs);
  const scenes = new TablePacer();
  for (const at of [0, 3_000, 6_000, 106_000]) scenes.message("ana", at);
  assert.equal(scenes.quietMs(), tablePacing.defaultQuietMs, "a long silence is not a pause inside the conversation");
});

test("the burst closes almost at once when every active seat has spoken and nobody is composing", () => {
  const pacer = new TablePacer();
  pacer.message("ana", 0);
  pacer.message("bea", 600);
  assert.equal(pacer.closeAt(seats, 600), 600 + tablePacing.allSpokenQuietMs);
  pacer.activity("ana", "typing", 700);
  assert.equal(pacer.closeAt(seats, 700), 700 + tablePacing.typingTtlMs, "a follow-up being typed still holds it");
});

test("typing and push-to-talk hold the burst until they stop, never past the hard cap", () => {
  const pacer = new TablePacer();
  pacer.message("ana", 0);
  pacer.activity("bea", "talking", 1_000);
  assert.equal(pacer.closeAt(seats, 1_000), tablePacing.hardCapMs);
  assert.deepEqual(pacer.composing(1_000, "ana"), [{ playerId: "bea", kind: "talking" }]);
  pacer.activity("bea", "idle", 3_000);
  assert.equal(pacer.closeAt(seats, 3_000), tablePacing.defaultQuietMs);
  pacer.activity("bea", "typing", 3_500);
  assert.equal(pacer.closeAt(seats, 3_500), 3_500 + tablePacing.typingTtlMs);
  assert.deepEqual(pacer.composing(3_500 + tablePacing.typingTtlMs), [], "a stale typing heartbeat expires");
  for (let at = 5_000; at < 30_000; at += 2_000) pacer.activity("bea", "typing", at);
  assert.equal(pacer.closeAt(seats, 29_000), tablePacing.hardCapMs);
});

test("sending a message ends that seat's composing, and the slow cycle closing the burst starts a new one", () => {
  const pacer = new TablePacer();
  pacer.activity("ana", "typing", 0);
  pacer.message("ana", 500);
  assert.deepEqual(pacer.composing(600), []);
  pacer.close();
  assert.equal(pacer.open, false);
  assert.equal(pacer.closeAt(seats, 700), undefined);
  pacer.message("bea", 10_000);
  assert.equal(pacer.closeAt(seats, 10_000), 10_000 + tablePacing.defaultQuietMs, "the new burst has not heard Ana yet");
});

test("seats whose earlier messages are still waiting count as having spoken in this moment", () => {
  const pacer = new TablePacer();
  pacer.message("bea", 5_000);
  assert.equal(pacer.closeAt(seats, 5_000), 5_000 + tablePacing.defaultQuietMs);
  assert.equal(pacer.closeAt(seats, 5_000, ["ana"]), 5_000 + tablePacing.allSpokenQuietMs);
});

test("a seat still hearing the narration holds the burst, then gets a moment to answer", () => {
  const pacer = new TablePacer();
  pacer.listening("bea", "heard", 0);
  pacer.message("ana", 1_000);
  assert.equal(pacer.closeAt(seats, 1_000), 1_000 + tablePacing.defaultQuietMs, "a caught-up listener holds nothing");
  pacer.listening("bea", "playing", 1_500);
  assert.equal(pacer.closeAt(seats, 1_500), 1_500 + tablePacing.listeningTtlMs + tablePacing.heardQuietMs);
  pacer.listening("bea", "heard", 6_000);
  assert.equal(pacer.closeAt(seats, 6_000), 6_000 + tablePacing.heardQuietMs);
  pacer.listening("bea", "playing", 7_000);
  assert.deepEqual(pacer.composing(7_000), [], "listening is not shown as composing");
  pacer.listening("bea", "off", 7_500);
  assert.equal(pacer.closeAt(seats, 7_500), 7_500 + tablePacing.heardQuietMs, "switching the voice off counts as done listening");
});

test("a narration restarts the quiet of messages waiting on it and holds for every seat listening", () => {
  const pacer = new TablePacer();
  pacer.listening("bea", "heard", 0);
  pacer.listening("cai", "off", 0);
  pacer.message("ana", 1_000);
  pacer.narrated(9_000);
  assert.equal(pacer.closeAt(["ana", "bea", "cai"], 9_000), 9_000 + tablePacing.listeningTtlMs + tablePacing.heardQuietMs);
  const reader = new TablePacer();
  reader.message("ana", 1_000);
  reader.narrated(9_000);
  assert.equal(reader.closeAt(seats, 9_000), 9_000 + tablePacing.defaultQuietMs, "a table reading the text still gets the quiet");
});

test("a seat that stopped answering narrations is not waited on, while one that cannot act still is", () => {
  const pacer = new TablePacer();
  pacer.listening("bea", "heard", 0);
  pacer.message("ana", 1_000);
  pacer.narrated(9_000);
  assert.equal(pacer.closeAt(["ana", "cai"], 9_000), 9_000 + tablePacing.listeningTtlMs + tablePacing.heardQuietMs,
    "a downed seat's player still hears the story");
  pacer.close();
  pacer.message("ana", 30_000);
  pacer.narrated(40_000);
  assert.equal(pacer.closeAt(seats, 40_000), 40_000 + tablePacing.defaultQuietMs, "bea never reported the last narration");
});

test("seats that all spoke before hearing the narration still get a moment to answer it", () => {
  const pacer = new TablePacer();
  pacer.message("ana", 1_000);
  pacer.message("bea", 1_500);
  pacer.listening("bea", "playing", 2_000);
  pacer.listening("bea", "heard", 5_000);
  assert.equal(pacer.closeAt(seats, 5_000), 5_000 + tablePacing.heardQuietMs);
});

test("listening never holds past its cap, and composing keeps its own cap after it", () => {
  const pacer = new TablePacer();
  pacer.message("ana", 0);
  for (let at = 0; at < 100_000; at += 3_000) pacer.listening("bea", "playing", at);
  assert.equal(pacer.closeAt(seats, 99_000), tablePacing.maxListeningMs + tablePacing.heardQuietMs);
  pacer.listening("bea", "heard", 99_000);
  for (let at = 99_000; at < 200_000; at += 2_000) pacer.activity("bea", "typing", at);
  assert.equal(pacer.closeAt(seats, 199_000), tablePacing.maxListeningMs + tablePacing.hardCapMs);
});

test("a held story beat opens a burst nobody has spoken in", () => {
  const pacer = new TablePacer();
  pacer.hold(1_000);
  assert.equal(pacer.closeAt(seats, 1_000), 1_000 + tablePacing.defaultQuietMs);
  pacer.message("ana", 2_000);
  assert.equal(pacer.closeAt(seats, 2_000), 2_000 + tablePacing.defaultQuietMs);
});
