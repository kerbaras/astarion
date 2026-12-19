import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { replay } from "@astarion/engine";
import type { CanonEvent, Projection } from "@astarion/engine";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { DmModel, Message, Tool } from "@astarion/dm-agent";
import { createDefaultContextSystem } from "@astarion/dm-agent/context";
import type { ContextTranscript } from "@astarion/dm-agent/context";
import { buildSceneOutcome, renderSceneOutcome } from "@astarion/dm-agent/scene-outcome";
import { departureStayVetoes, heldDepartures, owedReplies, pendingClarification, planTurn, TurnPlanRejectedError }
  from "@astarion/dm-agent/turn-plan";
import type { IntentResult, MessageReply, TurnPlan } from "@astarion/dm-agent/turn-plan";
import { executeTurnPlan, type PlanExecutionResult } from "@astarion/dm-agent/turn-plan-executor";

/** Version tag on every exported Brain sample, so sources produced by different pipelines merge into one dataset. */
export const BRAIN_SAMPLE_SCHEMA = "astarion.brain-sample.v1";

type Journal = {
  turn: number; stage: string; startSeq: number; timedOut?: boolean; combatActor?: string; outcomeNarrated?: true;
  inboxInputs?: { id: string; playerId: string; text: string; carriedOver?: true }[];
  plan?: TurnPlan; planResults?: IntentResult[]; replyLedger?: MessageReply[]; clarificationReadings?: string[];
};
type Checkpoint = {
  entries: (ContextTranscript["narration"][number] & { turn: number })[];
  actions: ContextTranscript["players"][number][];
};

/** One Brain decision point of a saved game: the beat's inputs and the plan the live Brain committed. */
export type SavedTurn = { game: string; turn: number; inputs: TurnPlan["inputs"]; livePlan: TurnPlan };
/** The exact request `planTurn` sends the Brain model at a saved beat. */
export type BrainPrompt = { id: string; label: string; game: string; turn: number; system: string; messages: Message[]; tools: Tool[] };
export type DraftCheck = {
  accepted: boolean;
  /** Validator feedback the runtime would send back, one entry per rejected attempt. */
  feedback: string[];
  plan?: TurnPlan;
  results?: Pick<IntentResult, "intentId" | "kind" | "actor" | "status" | "summary" | "rejection">[];
  /** Scene changes, entity moves and table actions the engine refused. */
  rejections?: Pick<PlanExecutionResult, "sceneChangeRejections" | "entityMoveRejections" | "tableRejections">;
  pendingRoll?: boolean;
  outcome?: string;
  error?: string;
};

type TurnContext = {
  store: SqliteCanonLog; state: Projection; events: CanonEvent[]; sessionId: string; turn: number;
  params: Omit<Parameters<typeof planTurn>[1], "contextSystem">;
};

function readSave(save: string) {
  const db = new DatabaseSync(save, { readOnly: true });
  try {
    const checkpoint = JSON.parse(String(db.prepare("SELECT checkpoint FROM hosted_game").get()?.checkpoint)) as Checkpoint;
    const journals = db.prepare("SELECT journal FROM turn_journal ORDER BY turn").all()
      .map(({ journal }) => JSON.parse(String(journal)) as Journal);
    const first = db.prepare("SELECT event_json FROM canon_events WHERE seq = 1").get();
    const game = (JSON.parse(String(first?.event_json)) as CanonEvent).sessionId;
    return { checkpoint, journals, game };
  } finally {
    db.close();
  }
}

/**
 * The inputs the live Brain was asked to plan: combat declarations (the plan's unkeyed inputs; journal inputs are later
 * reused for roll answers), then the whole inbox (the saved plan keeps only the messages it consumed).
 */
const inputsOf = (journal: Journal): TurnPlan["inputs"] => [
  ...(journal.plan?.inputs ?? []).filter(({ id }) => id === undefined),
  ...(journal.inboxInputs ?? []).map(({ id, playerId, text, carriedOver }) => ({ id, seat: playerId, text, ...(carriedOver && { carriedOver }) })),
];

/** Beats where the live Brain planned player messages; held-confirmation and empty beats never reach the model. */
export function savedTurns(save: string): SavedTurn[] {
  const { journals, game } = readSave(save);
  return journals.flatMap((journal) => journal.plan && inputsOf(journal).length && journal.plan.intents.length + (journal.plan.dispositions?.length ?? 0) > 0
    ? [{ game, turn: journal.turn, inputs: inputsOf(journal), livePlan: journal.plan }] : []);
}

/** Rebuilds the beat on a scratch copy of the save, truncated to the canon the live Brain saw. */
export async function atSavedTurn<T>(save: string, turn: number, use: (context: TurnContext) => Promise<T>,
  inputs?: TurnPlan["inputs"]): Promise<T> {
  const { checkpoint, journals, game } = readSave(save);
  const journal = journals.find((entry) => entry.turn === turn);
  if (!journal || !inputsOf(journal).length) throw new Error(`Turn ${turn} has no planned inputs in ${save}`);
  const dir = mkdtempSync(join(tmpdir(), "astarion-brain-"));
  const path = join(dir, "game.sqlite");
  copyFileSync(save, path);
  const db = new DatabaseSync(path);
  for (const table of ["hosted_command_receipts", "turn_journal", "command_receipts"]) db.exec(`DELETE FROM ${table}`);
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()) db.exec(`DROP TRIGGER "${String(name)}"`);
  db.prepare("DELETE FROM canon_events WHERE seq > ?").run(journal.startSeq);
  db.close();
  const store = new SqliteCanonLog(path);
  try {
    const events = store.read();
    const state = replay(events);
    // The table entries the players had heard when they spoke this beat, including ones said earlier in the same turn
    // (the lobby opening, a combat handoff). A repeated declaration is matched to its first utterance within this turn,
    // before any entry recorded after the beat's canon (its outcome), so later beats' utterances never match.
    const prior = checkpoint.entries.filter((entry) => entry.turn < turn).length;
    const before = checkpoint.entries.filter((entry) => entry.turn < turn
      || (entry.turn === turn && entry.seq !== undefined && entry.seq <= journal.startSeq)).length;
    const spokenAfter = ({ seat, text }: TurnPlan["inputs"][number]) => Math.min(...checkpoint.actions
      .filter((action) => action.playerId === seat && action.text === text
        && action.afterNarration >= prior && action.afterNarration <= before)
      .map(({ afterNarration }) => afterNarration));
    const heard = Math.max(prior, ...inputsOf(journal).map(spokenAfter).filter(Number.isFinite));
    const narration = checkpoint.entries.slice(0, heard);
    const names = new Map(events.flatMap((event) => event.type === "sheet_set"
      ? [[event.payload.playerId, String(event.payload.sheet.name)] as const] : []));
    const transcript: ContextTranscript = {
      enteredAt: state.sceneWorld?.visits.get(game)?.at(-1)?.entered.seq ?? 0,
      narration, players: checkpoint.actions.filter(({ afterNarration }) => afterNarration <= narration.length), rolls: [], names,
    };
    const earlier = journals.filter((entry) => entry.turn < turn);
    const previous = earlier.at(-1);
    const departureSource = previous && !previous.plan && !previous.combatActor ? earlier.at(-2) : previous;
    const departurePlan = departureSource?.plan;
    const departureResults = departureSource?.planResults ?? [];
    const params = {
      runId: game, turn, sessionId: game, state, events, inputs: inputs ?? inputsOf(journal), transcript,
      mustAdvance: Boolean(journal.timedOut || state.sessions.get(game)?.combat),
      owedReplies: owedReplies(earlier.filter(({ stage, replyLedger }) => stage === "narrated" && replyLedger)
        .map(({ replyLedger, plan }) => ({ replyLedger: replyLedger!, intents: plan?.intents }))),
      heldDepartures: departurePlan ? heldDepartures(departurePlan, departureResults, state, game) : [],
      stayVetoes: departurePlan ? departureStayVetoes(departurePlan, departureResults, state, game) : [],
      ...(previous?.outcomeNarrated && previous.plan && {
        clarification: pendingClarification(previous.plan, previous.clarificationReadings),
      }),
    };
    return await use({ store, state, events, sessionId: game, turn, params });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function planAt(model: DmModel, context: TurnContext) {
  return planTurn(model, { ...context.params, contextSystem: createDefaultContextSystem({ sessionId: context.sessionId, model }) });
}

class Captured extends Error {
  constructor(readonly request: Pick<BrainPrompt, "system" | "messages" | "tools">) { super("captured"); }
}

/**
 * Records the Brain request for a saved beat without calling any model.
 * Synthetic scenarios pass their own player inputs: the canon and table history stay the recorded ones.
 */
export async function brainPrompt(save: string, label: string, turn: number,
  synthetic?: { id: string; inputs: TurnPlan["inputs"] }): Promise<BrainPrompt> {
  return atSavedTurn(save, turn, async (context) => {
    const capture: DmModel = {
      async generate(system, messages, tools) {
        throw new Captured({ system, messages: structuredClone([...messages]), tools: [...tools] });
      },
    };
    try {
      await planAt(capture, context);
    } catch (error) {
      if (error instanceof Captured) {
        return { id: synthetic?.id ?? `${label}:t${turn}`, label, game: context.sessionId, turn, ...error.request };
      }
      throw error;
    }
    throw new Error(`Turn ${turn} planned without a Brain request`);
  }, synthetic?.inputs);
}

function execute(plan: TurnPlan, context: TurnContext): Omit<DraftCheck, "accepted" | "feedback"> {
  const execution = executeTurnPlan(plan, context.store, { sessionId: context.sessionId, actor: "dm" });
  const results = execution.results.map(({ intentId, kind, actor, status, summary, rejection }) =>
    ({ intentId, kind, actor, status, ...(summary && { summary }), ...(rejection && { rejection }) }));
  const { sceneChangeRejections, entityMoveRejections, tableRejections } = execution;
  const refused = { ...(sceneChangeRejections && { sceneChangeRejections }), ...(entityMoveRejections && { entityMoveRejections }),
    ...(tableRejections && { tableRejections }) };
  const checked = { plan, results, ...(Object.keys(refused).length > 0 && { rejections: refused }) };
  if (execution.pendingRoll) return { ...checked, pendingRoll: true };
  const events = context.store.read();
  const outcome = buildSceneOutcome({ events, state: replay(events), sessionId: context.sessionId, execution, delivered: [] });
  return { ...checked, outcome: renderSceneOutcome(outcome) };
}

/**
 * Runs one Brain draft through the runtime's own planner validation and the engine, as if the model had submitted it.
 * The draft is accepted only when the first attempt passes; the feedback lists what the runtime would have asked to fix.
 */
export async function checkDraft(save: string, turn: number, draft: unknown, inputs?: TurnPlan["inputs"]): Promise<DraftCheck> {
  return atSavedTurn(save, turn, async (context) => {
    const feedback: string[] = [];
    let attempts = 0;
    const scripted: DmModel = {
      async generate(_system, messages, tools) {
        if (!tools.some(({ name }) => name === "submit_turn_plan")) return { text: "" };
        if (attempts++ > 0) {
          const last = messages.at(-1);
          feedback.push(last?.role === "user" ? last.text : JSON.stringify(last));
        }
        return { calls: [{ id: `draft_${attempts}`, name: "submit_turn_plan", args: draft }] };
      },
    };
    try {
      const plan = await planAt(scripted, context);
      return { accepted: attempts === 1, feedback, ...execute(plan, context) };
    } catch (error) {
      if (!(error instanceof TurnPlanRejectedError)) throw error;
      return { accepted: false, feedback, error: error.message };
    }
  }, inputs);
}

/** Executes the plan the live Brain committed at a saved beat, so recorded plans carry the same engine evidence as new drafts. */
export async function replayLivePlan(save: string, turn: number): Promise<DraftCheck> {
  const live = savedTurns(save).find((beat) => beat.turn === turn);
  if (!live) throw new Error(`Turn ${turn} has no live plan in ${save}`);
  return atSavedTurn(save, turn, async (context) => ({ accepted: true, feedback: [], ...execute(live.livePlan, context) }));
}

/** Re-plans a saved beat with a live model on the same rebuilt request, then executes it. */
export async function replanTurn(save: string, turn: number, model: DmModel): Promise<DraftCheck> {
  return atSavedTurn(save, turn, async (context) => {
    try {
      return { accepted: true, feedback: [], ...execute(await planAt(model, context), context) };
    } catch (error) {
      if (!(error instanceof TurnPlanRejectedError)) throw error;
      return { accepted: false, feedback: [], error: error.message };
    }
  });
}
