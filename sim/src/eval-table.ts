import { setTimeout as wait } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { MultiplayerGame } from "@astarion/chatroom/multiplayer";
import type { DmContextSystemOption } from "@astarion/brain/context";
import type { DmModel } from "@astarion/brain";
import type { CanonEvent } from "@astarion/engine";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { EvalStop } from "@astarion/brain/request-budget";
import type { EvalBudget, StopKind } from "@astarion/brain/request-budget";
import { startEvalHost } from "./eval-host.js";
import { players } from "./session.js";
import { verifyCanon, verifyReplay } from "./verification.js";

export const personaStyles = {
  cautious: "Pensás antes de actuar, protegés al grupo e investigás el peligro.",
  social: "Buscás dialogar y negociar antes de pelear; te interesan los motivos del otro.",
  beginner: "Es tu primera partida; usá lenguaje corriente y preguntá cuando no sepas qué podés hacer.",
  aggressive: "Preferís actuar directo y tomar la iniciativa; no atacás sin motivo.",
  chaotic: "Te divierten el humor y las ideas raras; respetás el turno y las decisiones ajenas.",
};
export type Persona = keyof typeof personaStyles;
export type Issue = { kind: StopKind; turn: number; phase: "play" | "review"; message: string };
export type Line = { ref: string; turn: number; seq: number; kind: "player" | "dm" | "table" | "roll"; speaker: string; text: string;
  audience?: string[] };
type Timing = { turn: number; tableWaitMs: number; processingMs: number; firstRecapMs: number | null; fullTurnMs: number };
type TableState = ReturnType<MultiplayerGame["state"]>;
export type LedgerRow = { id: string; seat: string; span: string; turn: number; recordedTurn: number; status: "held" | "answered_by" };

export function readReplyLedger(path: string, seats: readonly { playerId: string; name: string }[]): LedgerRow[] {
  const db = new DatabaseSync(path, { readOnly: true });
  const names = new Map(seats.map(({ playerId, name }) => [playerId, name]));
  try {
    const rows: LedgerRow[] = [];
    for (const { turn, replies } of db.prepare(`
      SELECT turn, json_extract(journal, '$.replyLedger') AS replies FROM turn_journal
      WHERE stage = 'narrated' AND json_type(journal, '$.replyLedger') = 'array' ORDER BY turn
    `).iterate()) {
      for (const { id, seat, span, turn: sourceTurn, status } of JSON.parse(String(replies)) as LedgerRow[]) {
        const name = names.get(seat);
        if (name && (status === "held" || status === "answered_by")) {
          rows.push({ id, seat: name, span, turn: sourceTurn, recordedTurn: Number(turn), status });
        }
      }
    }
    return rows;
  } finally {
    db.close();
  }
}
const maxConsecutiveHolds = 3;

function visibleState(state: TableState, id: string, scene: ReturnType<MultiplayerGame["playerState"]>["panels"]["scene"]) {
  return {
    scene,
    ownSheet: state.party.find((hero) => hero.id === id),
    companions: state.party.filter((hero) => hero.id !== id).map(({ name, caido, zone }) => ({ name, caido, zone })),
    combat: state.combat.active ? {
      turnOrder: state.turnOrder, actionsRemaining: state.combat.actionsRemaining,
      enemies: state.combat.monsters.map(({ name, zone }) => ({ name, zone })),
    } : null,
    rolls: state.rollResults,
  };
}

export function evalIssue(error: unknown, turn: number, phase: Issue["phase"]): Issue {
  return {
    kind: error instanceof EvalStop ? error.kind : "exception", turn, phase,
    message: error instanceof Error ? error.message : "Unexpected error",
  };
}

export async function playTable(
  models: { dm: DmModel; player: DmModel }, budget: EvalBudget, options: {
    path: string; seed: number; turns: number; personas: Persona[]; timeoutMs: number; runtime?: 1 | 2; now?: () => number;
    kitCampaign?: CampaignPackageV2; topologyId?: string; http?: boolean;
    scripted?: readonly (readonly string[])[];
    contextSystem?: DmContextSystemOption;
    captureReplyLedger?: boolean;
    /** Beats after which the hosted server restarts from SQLite, splitting the play into sessions. */
    sessionBreaks?: readonly number[];
    /** Called as each turn opens, before the players act. */
    onTurn?: (turn: number) => void;
  },
) {
  const now = options.now ?? (() => performance.now());
  const transcript: Line[] = [];
  const timings: Timing[] = [];
  const issues: Issue[] = [];
  const firstRecaps = new Map<number, number>();
  let turn = 0;
  let narrationFallbacks = 0;
  let outcome: "turn_limit" | "finished" | "interrupted" = "turn_limit";
  const seats: { name: string; persona: Persona; playerId: string; token: string }[] = [];
  let sessionId = "eval";
  let canonPath = options.path;
  const runtime = options.runtime ?? 2;
  let game: Awaited<ReturnType<typeof startEvalHost>> | MultiplayerGame | undefined;
  let restart: (() => Promise<void>) | undefined;
  let sessions = 1;
  const add = (line: Omit<Line, "ref">) => transcript.push({ ...line, ref: `L${transcript.length + 1}` });
  let state: TableState | undefined;
  let previousRollCursor = 0;
  let narrationCursor = 0;
  let rollCursor = 0;
  let heldTurn: number | undefined;
  const capture = async (view: TableState) => {
    const audiences = options.http && seats.length === options.personas.length && view.narration.length
      ? await Promise.all(seats.map(async ({ token, name }) => ({
        name, cursors: new Set((await game!.playerState(narrationCursor, rollCursor, 0, token)).narration.map(({ cursor }) => cursor)),
      }))) : null;
    let nextRoll = 0;
    const appendRolls = (through: number) => {
      while (nextRoll < view.rollResults.length && view.rollResults[nextRoll].seq <= through) {
        const { seq, text } = view.rollResults[nextRoll++];
        add({ kind: "roll", text, seq, turn, speaker: "Dados" });
      }
    };
    for (const { kind, text, turn: entryTurn, seq = 0, cursor } of view.narration) {
      appendRolls(seq);
      const audience = audiences?.filter(({ cursors }) => cursors.has(cursor)).map(({ name }) => name);
      if (!audience || audience.length) add({ kind, text, seq, turn: entryTurn, speaker: kind === "dm" ? "DM" : "Mesa",
        ...(audience && audience.length < seats.length && { audience }) });
    }
    appendRolls(Infinity);
    narrationCursor = view.cursor;
    rollCursor = view.rollCursor;
    return view;
  };
  try {
    if (options.sessionBreaks?.length && !options.http) throw new Error("Session breaks require the hosted HTTP table");
    const audit: ConstructorParameters<typeof MultiplayerGame>[3] = (entry) => {
      if (entry.event === "turn_error" && entry.recovered !== true) {
        issues.push({ kind: "exception", turn, phase: "play", message: "Hosted game reported a turn error" });
      } else if (entry.event === "narration_fallback") {
        narrationFallbacks++;
      } else if (entry.event === "turn_held" && typeof entry.turn === "number") {
        heldTurn = entry.turn;
      } else if (entry.event === "narration" && entry.kind === "dm" && typeof entry.text === "string"
        && typeof entry.turn === "number" && !/^¿Qué hacés,/u.test(entry.text) && !firstRecaps.has(entry.turn)) {
        firstRecaps.set(entry.turn, now());
      }
    };
    const settings = { seed: options.seed, runtime, size: options.personas.length, timeoutMs: options.timeoutMs, manualRolls: false,
      kitCampaign: options.kitCampaign, topologyId: options.topologyId };
    if (options.http) {
      const host = await startEvalHost(models.dm, audit, { ...settings, path: options.path, contextSystem: options.contextSystem });
      game = host;
      restart = host.restart;
      sessionId = host.id;
      canonPath = host.path;
    } else {
      game = new MultiplayerGame(models.dm, sessionId, canonPath, audit, settings, { contextSystem: options.contextSystem });
    }
    const tableGame = game;
    const poll = (after: number, afterRoll: number, afterAction: number) => tableGame.state(after, afterRoll, afterAction, null);
    for (const [i, persona] of options.personas.entries()) {
      const { name, job, gender } = players[i];
      seats.push({ name, persona, ...await game.join(name, job, gender) });
    }
    await capture(await poll(narrationCursor, rollCursor, 0));
    let roundStart: number | undefined;
    let firstSubmission: number | undefined;
    let tableWaitMs = 0;
    let processingMs = 0;
    let consecutiveHolds = 0;
    while (timings.length < options.turns) {
      const before = await poll(narrationCursor, previousRollCursor, state?.actionCursor ?? 0);
      previousRollCursor = before.rollCursor;
      turn = before.turn;
      options.onTurn?.(turn);
      if (before.phase !== "waiting" || !before.eligible.length) {
        throw new EvalStop("dead_end", "The table has no eligible player or is not accepting actions");
      }
      const start = now();
      roundStart ??= start;
      heldTurn = undefined;
      if (!consecutiveHolds) budget.signal = AbortSignal.timeout(options.timeoutMs);
      const actions = await Promise.allSettled(before.eligible.map(async (id) => {
        const seat = seats.find(({ playerId }) => playerId === id);
        if (!seat) throw new EvalStop("dead_end", "Eligible actor has no player seat");
        const scripted = !consecutiveHolds && options.scripted?.[timings.length]?.[seats.indexOf(seat)];
        if (scripted) return { seat, action: scripted };
        const playerView = await tableGame.playerState(0, options.http ? 0 : before.rollCursor, before.actionCursor, seat.token);
        const { panels, narration, rollResults } = playerView;
        const visible = options.http ? {
          scene: panels.scene, ownSheet: panels.character, companions: playerView.party.filter((hero) => hero.id !== id),
          combat: playerView.combat, turnOrder: playerView.turnOrder, rolls: rollResults.slice(-8),
        } : visibleState(before, id, panels.scene);
        const opening = narration[0]?.text;
        const recent = transcript.filter(({ kind, seq, text }) => kind === "player"
          || (kind === "roll" && (!options.http || rollResults.some((roll) => roll.seq === seq && roll.text === text)))
          || narration.some((line) => line.kind === kind && line.seq === seq && line.text === text)).slice(-12);
        const reply = await models.player.generate(
          `Sos ${seat.name}, una persona jugando rol. ${personaStyles[seat.persona]}
Contestá en español rioplatense con una sola intención o pregunta, en una o dos frases, sin inventar resultados.
Elegí qué hacer según lo que viste y tu personaje. No conocés la historia preparada. Podés negociar, dudar, pasar o preguntar.`,
          [{ role: "user", text: JSON.stringify({
            opening, recent: recent.map(({ speaker, text }) => ({ speaker, text })), visible,
          }) }], [],
        );
        const action = reply.text?.trim();
        if (!action) throw new EvalStop("dead_end", `No action from ${seat.name}`);
        return { seat, action: action.slice(0, 1000) };
      }));
      budget.check();
      const submitted = now();
      if (!consecutiveHolds) firstRecaps.delete(turn);
      firstSubmission ??= submitted;
      tableWaitMs += submitted - start;
      for (const action of actions) {
        if (action.status === "rejected") throw action.reason;
      }
      // The collection deadline stays armed while players think about a follow-up.
      const current = consecutiveHolds ? await poll(narrationCursor, rollCursor, before.actionCursor) : before;
      if (current.turn === turn && current.phase === "waiting") {
        for (const result of actions) {
          if (result.status !== "fulfilled") continue;
          const { seat, action } = result.value;
          add({ kind: "player", speaker: seat.name, turn, seq: before.rollCursor, text: action });
          await game.submit(seat.token, turn, action);
        }
      }
      state = await capture(await poll(narrationCursor, rollCursor, before.actionCursor));
      while (state.phase === "resolving" || state.settling) {
        await wait(options.http ? 100 : 10);
        state = await capture(await poll(narrationCursor, rollCursor, before.actionCursor));
        budget.check();
      }
      const end = now();
      processingMs += end - submitted;
      const recap = firstRecaps.get(turn);
      budget.check();
      if (issues.some((issue) => issue.turn === turn)) {
        outcome = "interrupted";
        break;
      }
      if (state.phase !== "finished" && recap === undefined) {
        if (state.phase === "waiting" && state.turn === turn && heldTurn === turn) {
          if (++consecutiveHolds < maxConsecutiveHolds) continue;
          throw new EvalStop("dead_end", `Planner held the turn ${consecutiveHolds} times without a DM recap`);
        }
        throw new EvalStop("dead_end", "Turn returned without a new DM recap");
      }
      timings.push({
        turn, tableWaitMs, processingMs,
        firstRecapMs: recap === undefined ? null : Math.max(0, recap - firstSubmission), fullTurnMs: end - roundStart,
      });
      firstRecaps.delete(turn);
      roundStart = firstSubmission = undefined;
      tableWaitMs = processingMs = consecutiveHolds = 0;
      if (state.phase === "finished") {
        outcome = "finished";
        break;
      }
      if (restart && options.sessionBreaks?.includes(timings.length) && timings.length < options.turns) {
        await restart();
        sessions++;
        state = await capture(await poll(narrationCursor, rollCursor, state.actionCursor));
      }
    }
  } catch (error) {
    issues.push(evalIssue(error, turn, "play"));
    outcome = "interrupted";
  } finally {
    try {
      if (game) {
        try {
          await capture(await game.state(narrationCursor, rollCursor, state?.actionCursor ?? 0, null));
        } finally {
          await game.close();
        }
      }
    } catch (error) {
      issues.push(evalIssue(error, turn, "play"));
      outcome = "interrupted";
    } finally {
      budget.signal = undefined;
    }
  }
  let events: CanonEvent[] = [];
  let ledger: LedgerRow[] = [];
  let canon: { events: number; contradictions: string[] } | null = null;
  if (game) {
    try {
      const reader = new SqliteCanonLog(canonPath);
      try {
        events = reader.read();
      } finally {
        reader.close();
      }
      verifyReplay(canonPath);
      if (options.captureReplyLedger) ledger = readReplyLedger(canonPath, seats);
      const narrations = transcript.filter(({ kind }) => kind === "dm")
        .map(({ text: narration, seq: lastSeq }) => ({ narration, lastSeq }));
      canon = { events: events.length, contradictions: verifyCanon(events, narrations, sessionId, narrationFallbacks).contradictions };
    } catch (error) {
      issues.push(evalIssue(error, turn, "play"));
      outcome = "interrupted";
    }
  }
  return {
    transcript, timings, issues, outcome, events, canon, runtime, ledger, sessions, narrationFallbacks,
    seats: seats.map(({ name, persona }) => ({ name, persona })),
  };
}

export type TableResult = Awaited<ReturnType<typeof playTable>>;
