import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { formatRoll, inspirationBalance, openAction, openRoll, projectScene, replay, SCENE_RUNTIME_VERSION, shownAssets } from "@astarion/engine";
import type { CanonEvent, Command, Projection, RollAnswer, SceneEditCommand, ShownAsset, SystemSheet } from "@astarion/engine";
import { STARTING_COINS, d20Ruleset } from "@astarion/engine/rulesets/d20";
import { advanceSystemCombat, publicRollTerms, systemTable } from "@astarion/brain/system-table";
import type { D20Outcome, D20Proposal, Gender, JobId } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { advanceCombat } from "@astarion/brain/combat-driver";
import type { CombatRecorder } from "@astarion/brain/combat-driver";
import { resolveContextSystem } from "@astarion/brain/context";
import type { ContextTranscript, DmContextSystem, DmContextSystemOption, SceneCompaction } from "@astarion/brain/context";
import { rulesTextFor } from "@astarion/brain/rules-index";
import type { RulesSearch, RulesShelf } from "@astarion/brain/rules-index";
import type { ManualShelves } from "@astarion/brain/manuals";
import { describeVictoryOutcomes, resolveD20Tool } from "@astarion/brain/d20";
import { explorationContext, explorationText } from "@astarion/brain/exploration";
import { d20Canon, DmAgent } from "@astarion/brain";
import type { DmModel, DmTurn } from "@astarion/brain";
import { narrateChimeIn } from "@astarion/narrator/chime-in";
import { heldItems, storyItems } from "@astarion/brain/loot";
import { splitSpokenSegments } from "@astarion/narrator/spoken-segments";
import type { SpokenSegment } from "@astarion/narrator/spoken-segments";
import { castNarration } from "@astarion/voices/narration-audio";
import type { NarrationAudio, VoiceCastingOptions } from "@astarion/voices/narration-audio";
import { playerScene, playerSheet } from "@astarion/brain/player-panels";
import { answerQuery, answerSystemQuery, QUERY_HELP } from "@astarion/brain/query-answers";
import { parseRollAnswer, rollInstructions, tableRolls } from "@astarion/brain/roll-input";
import { findBeat } from "@astarion/brain/spine";
import { tableRollResults, tableTurnOrder } from "@astarion/brain/table-display";
import type { QueryAnswer, Submission, SubmissionReceipt, TableMessage } from "./table-protocol.js";
import { loadDemoCampaign, loadDemoKitCampaign, restoreDemoCampaign, restoreKitCampaign } from "@astarion/brain/text-session";
import { departureStayVetoes, heldDepartures, holdUnresolvedInputs, messageReply, owedReplies, pendingClarification, planTurn, spotlightSeats, TurnPlanRejectedError } from "@astarion/brain/turn-plan";
import type { IntentResult, MessageReply, OwedReply, TurnPlan } from "@astarion/brain/turn-plan";
import { adventureEnding, publicCombatLabel, sessionRecap, turnReplyLedger } from "@astarion/brain/scene-outcome";
import { mentionsTableTerm, tableKnowledge } from "@astarion/brain/table-knowledge";
import { TablePacer, tablePacing } from "./table-pacing.js";
import type { NarrationListening, SeatActivity } from "./table-pacing.js";
import type { SeatRevocations } from "./seat-revocations.js";
import { commitTurnPlan } from "@astarion/brain/rulekeeper";
import { completedConditionalDepartures, heldTripTime, narrateTurnOutcome, pendingRollFor } from "@astarion/brain/turn-plan-executor";
import type { DeparturePlan, HeldDeclaration, PlanExecutionResult } from "@astarion/brain/turn-plan-executor";
import { rewardText, terminalRewardCommands } from "@astarion/brain/terminal-reward";
import type { TerminalReward } from "@astarion/brain/terminal-reward";

type Starter = Pick<Extract<D20Proposal, { kind: "create_character" }>, "stats" | "trainedSkills" | "startingWeapon">;
export const starters: Record<JobId, Starter> = {
  guerrero: { stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 }, trainedSkills: ["atletismo", "intimidar", "supervivencia"], startingWeapon: "mandoble" },
  asesino: { stats: { AGI: 3, PER: 2, VIT: 1, FUE: 0, INT: -1 }, trainedSkills: ["sigilo", "acrobacia", "percibir"], startingWeapon: "daga" },
  mago: { stats: { INT: 3, AGI: 2, PER: 1, VIT: 0, FUE: -1 }, trainedSkills: ["saber_arcano", "investigar", "percibir"], startingWeapon: "baston" },
  sanador: { stats: { INT: 3, PER: 2, VIT: 1, AGI: 0, FUE: -1 }, trainedSkills: ["medicina", "persuadir", "percibir"], startingWeapon: "maza" },
};

function formatCharacterName(name: string): string {
  return name === name.toLowerCase()
    ? name.replace(/(^|[\s'-])(\p{Ll})/gu, (_match, sep: string, letter: string) => sep + letter.toUpperCase())
    : name;
}

const nameKey = (name: string) => name.normalize("NFC").toLowerCase().normalize("NFC");
const recoveryDigest = (code: string) => createHash("sha256").update(code).digest("hex");
const recoveryLifetime = 5 * 60_000;
const presenceLifetime = 5_000;
const lateCombatMove = "That turn's deadline has passed.";

export type GameErrorCode = "invalid_password" | "invalid_seat" | "seat_taken" | "already_seated" | "sign_in" | "sign_in_table"
  | "unknown_kit" | "room_limit" | "game_limit" | "table_closed" | "table_started";

export class GameError extends Error {
  constructor(readonly status: number, message: string, readonly code?: GameErrorCode) { super(message); }
}

export type Audit = (event: Record<string, unknown>) => void;
/** `motifs` records delivered palette, callback and recap ids so restarts do not repeat imagery; it stays server-side. */
type Entry = {
  cursor: number; turn: number; seq?: number; kind: "dm" | "table"; playerId?: string; text: string; motifs?: string[];
  recipients?: readonly string[]; compactionSeq?: number; speech?: readonly SpokenSegment[]; clarification?: true;
};
/** A voiced entry names its clips and how many characters each speaks, so a seat can pace its captions to the voice. */
type PublicEntry = Omit<Entry, "motifs" | "recipients" | "compactionSeq" | "speech" | "clarification"> & { audioSegments?: number; audioChars?: number[] };
const voiced = ({ kind, speech, recipients }: Entry) => kind === "dm" && Boolean(speech?.length) && !recipients;
type ActionEntry = { playerId: string; text: string; afterNarration: number; afterRoll: number };
type InboxMessage = { id: string; playerId: string; text: string; sceneId?: string; turn?: number; carriedOver?: boolean };
type TableView = {
  party: TableActor[];
  combat: Omit<ReturnType<typeof d20Canon>["combat"], "monsters"> & {
    monsters: (ReturnType<typeof d20Canon>["combat"]["monsters"][number]
      | (SystemSheet & { defeated: boolean; zone: "cuerpo_a_cuerpo" }))[];
  };
};
type Recovery = { digest: string; expires: number; revision?: number };
type HostedCommandReceipt = { playerId: string; id: string; turn: number; digest: string };
type AsideCommandReceipt = Pick<HostedCommandReceipt, "turn" | "digest">;
/** `size` caps the party; an `openSeats` table waits for a seated player to start it instead of starting when full. */
type Settings = {
  size: number; timeoutMs: number; manualRolls: boolean; runtime?: 1 | 2; topologyId?: string; seatInvites?: boolean; openSeats?: boolean;
  room?: Room;
};
/** A table a signed-in account opened: its owner, the story kit and models it plays with, and its optional password's scrypt hash. */
export type Room = {
  ownerId: string;
  createdAt: number;
  kit: { id: string; title: string };
  models: { director: string; narrator: string };
  password?: { salt: string; hash: string };
};
type PauseCause = "host" | "narration";
export type TablePause = {
  cause: PauseCause;
  retryable: boolean;
  narrationOnly: boolean;
  seatSafe: true;
  actionsSaved: true;
};
type Checkpoint = {
  settings: Settings;
  tokenKey: string;
  turn: number;
  phase: "lobby" | "waiting" | "resolving" | "retryable" | "finished";
  entries: Entry[];
  actions?: ActionEntry[];
  sceneCompaction?: SceneCompaction;
  contextState?: unknown;
  pending: [string, string][];
  inbox?: InboxMessage[];
  nextMessageId?: number;
  resolutionStartSeq?: number;
  deadline: number | null;
  pausedAt?: number;
  pauseKind?: PauseCause;
  idleCombatTurns: number;
  retryFromCanon?: boolean;
  passed?: string[];
  receipts?: [string, Submission][];
  asideCommandReceipts?: [string, AsideCommandReceipt][];
  recovery?: [string, Recovery][];
  revisions?: [string, number][];
  /** The account each seat of a signed-in table belongs to, as [accountId, playerId]. */
  members?: [string, string][];
  heldDeclarations?: HeldDeclaration[];
};
type CanonRecord = SqliteCanonLog["record"];
type NewSeat = { playerId: string; name: string; job: JobId; gender?: Gender; seats: number };
type TableActor = ReturnType<typeof d20Canon>["party"][number]
  | (SystemSheet & { systemLabel: string; caido: boolean; zone: "cuerpo_a_cuerpo" });
type OutstandingAction = { actionId: string; playerId: string; text: string };
type Journal = {
  turn: number;
  stage: "collected" | "planned" | "committed" | "narrated";
  inputs: [string, string][];
  inboxInputs?: InboxMessage[];
  timedOut?: boolean;
  readyAt?: number;
  held?: true;
  /** Times a message arriving while the Brain planned reopened this beat. */
  replans?: number;
  holdReasons?: Pick<TurnPlan, "decision" | "consumedInputIds">[];
  eligible: string[];
  /** The hero whose combat turn this journal collects. */
  combatActor?: string;
  deadline: number | null;
  startSeq: number;
  recoveringLegacyCommit?: true;
  pendingRollIds: string[];
  /** Seats that explicitly passed this turn, kept while a manual roll suspends it. */
  passed?: string[];
  steps: {
    id: string; expectedSeq: number; input: DmTurn; complete: boolean;
    actions?: { actionId: string; playerId: string }[];
  }[];
  entries: Entry[];
  recapCursor?: number;
  /** Saved with the outcome narration, so a turn resumed after a crash never narrates the same beat again. */
  outcomeNarrated?: true;
  replyLedger?: MessageReply[];
  clarificationReadings?: string[];
  plan?: TurnPlan;
  plannerFallback?: true;
  planResults?: IntentResult[];
  narrationPending?: PlanExecutionResult;
  /** Why each rejected narrator draft of `narrationPending` failed, across retries; a retry hands them back to the narrator. */
  narrationRejections?: string[];
  suspendedRollId?: string;
};

class NarrationUnavailableError extends Error {}

/** Keeps a durable copy of a game's SQLite file; `close()` settles once its last write is copied. */
export type GameMirror = { close(): Promise<void> };

const checkpointTable = "hosted_game (id INTEGER PRIMARY KEY CHECK (id = 1), checkpoint TEXT NOT NULL) STRICT";
const turnTables = `
  CREATE TABLE IF NOT EXISTS turn_journal (
    turn INTEGER PRIMARY KEY CHECK (turn > 0),
    stage TEXT NOT NULL CHECK (stage IN ('collected', 'planned', 'committed', 'narrated')),
    journal TEXT NOT NULL CHECK (json_valid(journal))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS hosted_command_receipts (
    player_id TEXT NOT NULL,
    command_id TEXT NOT NULL,
    turn INTEGER NOT NULL REFERENCES turn_journal(turn),
    input_digest TEXT NOT NULL,
    PRIMARY KEY (player_id, command_id)
  ) STRICT;
`;

/** Creates an empty hosted game file's tables, ready to receive a saved game's rows. */
export function createHostedGameTables(db: DatabaseSync) {
  db.exec(`CREATE TABLE ${checkpointTable}; ${turnTables}`);
  new SqliteCanonLog(db).close();
}

export class MultiplayerGame {
  readonly #store: SqliteCanonLog;
  readonly #db: DatabaseSync;
  readonly #settings: Settings;
  readonly #tokenKey: string;
  readonly #entries: Entry[];
  readonly #actions: ActionEntry[];
  readonly #pending: Map<string, string>;
  #inbox: InboxMessage[];
  #heldDeclarations: HeldDeclaration[];
  #nextMessageId: number;
  readonly #passed: Set<string>;
  readonly #receipts: Map<string, Submission>;
  readonly #asideCommandReceipts: Map<string, AsideCommandReceipt>;
  readonly #recovery: Map<string, Recovery>;
  readonly #revisions: Map<string, number>;
  readonly #members: Map<string, string>;
  readonly #seen = new Map<string, number>();
  readonly #model: DmModel;
  readonly #context: { sessionId: string; actor: string };
  readonly #runtimeVersion: 1 | 2;
  readonly #dm?: DmAgent;
  #turn = 1;
  #phase: Checkpoint["phase"] = "lobby";
  readonly #legacyResolutionStartSeq?: number;
  #timer?: ReturnType<typeof setTimeout>;
  #deadline: number | null = null;
  #pausedAt?: number;
  #pauseKind?: PauseCause;
  #work?: Promise<void>;
  #contextSyncWork?: Promise<void>;
  #sceneEdits: SceneEditCommand[] = [];
  #chimeInWork?: Promise<void>;
  /** Player messages already heard by a chime-in, so each burst gets at most one. */
  #chimedThrough = 0;
  readonly #pacer = new TablePacer();
  #savedContextState?: unknown;
  readonly #contextSystem: DmContextSystem;
  #closing = false;
  #closeWork?: Promise<void>;
  #released = false;
  #mirror?: GameMirror;
  #idleCombatTurns = 0;
  #retryFromCanon = false;
  #narrationHeard = false;
  #journal?: Journal;
  /** Abandons the plan in flight so a message that arrived while the Brain planned joins this beat. */
  #replan?: () => void;
  /** The rules text this table searches and cites: its owner's manuals with the public text, only the public text without an owner. */
  #rulesShelf: RulesShelf = (ruleset) => {
    const owner = this.#settings.room?.ownerId;
    return owner && this.host.manuals ? this.host.manuals.shelf(owner)(ruleset) : rulesTextFor(ruleset);
  };

  constructor(
    model: DmModel, readonly id: string, private readonly path: string, readonly audit: Audit,
    create?: Settings & { seed: number; kitCampaign?: CampaignPackageV2 },
    private readonly host: { pauseReason?: () => string | undefined; checkpointsDir?: string; strictNarration?: boolean;
      seatRevocations?: SeatRevocations; terminalReward?: TerminalReward; contextSystem?: DmContextSystemOption;
      canShowAssets?: boolean; narratorVoiceId?: string; narrationAudio?: NarrationAudio; rulesSearch?: RulesSearch;
      /** Manuals accounts brought; a table opened by an account searches its owner's and no one else's. */
      manuals?: ManualShelves;
      mirror?: (db: DatabaseSync, created: boolean) => GameMirror } = {},
  ) {
    const context = { sessionId: this.id, actor: "dm" };
    this.#model = model;
    this.#context = context;
    let db: DatabaseSync | undefined;
    let store: SqliteCanonLog | undefined;
    try {
      this.#db = db = new DatabaseSync(path);
      if (create) {
        this.#db.exec(`CREATE TABLE ${checkpointTable}`);
      }
      this.#db.exec(`PRAGMA busy_timeout = 5000; ${turnTables}`);
      const row = this.#db.prepare("SELECT checkpoint FROM hosted_game WHERE id = 1").get();
      const saved = row && JSON.parse(String(row.checkpoint)) as Checkpoint;
      const settings: Settings | undefined = saved?.settings ?? (create && {
        size: create.size,
        timeoutMs: create.timeoutMs,
        manualRolls: create.manualRolls,
        ...(create.runtime !== undefined && { runtime: create.runtime }),
        ...(create.topologyId !== undefined && { topologyId: create.topologyId }),
        ...(create.seatInvites && { seatInvites: true }),
        ...(create.openSeats && { openSeats: true }),
        ...(create.room && { room: create.room }),
      });
      if (!settings) throw new Error("Missing hosted game checkpoint");
      this.#settings = settings;
      this.#tokenKey = saved?.tokenKey ?? randomBytes(32).toString("hex");
      this.#turn = saved?.turn ?? 1;
      this.#phase = saved?.phase ?? "lobby";
      this.#store = store = new SqliteCanonLog(this.#db, undefined, { readOnly: this.finished });
      this.#entries = saved?.entries ?? [];
      this.#pending = new Map(saved?.pending);
      this.#inbox = saved?.inbox ?? [];
      this.#nextMessageId = saved?.nextMessageId ?? 1;
      this.#heldDeclarations = saved?.heldDeclarations ?? [];
      this.#legacyResolutionStartSeq = saved?.resolutionStartSeq;
      const savedJournal = this.#readJournal(this.#turn);
      if (savedJournal && savedJournal.stage !== "narrated" && !savedJournal.held) this.#journal = savedJournal;
      this.#passed = new Set(saved?.passed);
      this.#receipts = new Map(saved?.receipts);
      this.#asideCommandReceipts = new Map(saved?.asideCommandReceipts);
      this.#recovery = new Map(saved?.recovery);
      this.#revisions = new Map(saved?.revisions);
      this.#members = new Map(saved?.members);
      this.#actions = saved?.actions ?? [];
      this.#savedContextState = saved?.contextState ?? saved?.sceneCompaction;
      this.#contextSystem = resolveContextSystem(host.contextSystem, {
        sessionId: this.id,
        model: this.#model,
        savedState: this.#savedContextState,
        rulesSearch: host.rulesSearch,
        rulesShelf: this.#rulesShelf,
      });
      if (saved?.actions === undefined && this.#pending.size) {
        const afterRoll = this.#phase === "resolving" || this.#phase === "retryable"
          ? this.#legacyResolutionStartSeq ?? this.#journal?.startSeq ?? this.#entries.at(-1)?.seq ?? 0
          : this.#store.read().at(-1)?.seq ?? 0;
        for (const [playerId, text] of this.#pending) {
          this.#actions.push({ playerId, text, afterNarration: this.#entries.length, afterRoll });
        }
      }
      this.#deadline = saved?.deadline ?? null;
      this.#pausedAt = saved?.pausedAt;
      this.#pauseKind = this.#pausedAt !== undefined
        ? (saved?.pauseKind ?? (this.#phase === "retryable" && this.#journal?.narrationPending ? "narration" : "host"))
        : undefined;
      this.#idleCombatTurns = saved?.idleCombatTurns ?? 0;
      this.#retryFromCanon = saved?.retryFromCanon ?? false;
      const requestedRuntime = create
        ? (create.runtime ?? 1)
        : ((this.#store.read()[0]?.type === "run_started"
          && ((this.#store.read()[0] as Extract<CanonEvent, { type: "run_started" }>).payload.runtimeVersion ?? 1) >= SCENE_RUNTIME_VERSION)
          ? 2 : 1);
      this.#runtimeVersion = requestedRuntime;
      if (requestedRuntime === 2) {
        const kit = create ? (create.kitCampaign ?? loadDemoKitCampaign()) : restoreKitCampaign(this.#store.read());
        if (create) {
          const setup = { ...context, actor: "setup" };
          this.#store.initialize(kit, create.seed, setup, create.topologyId ? { topologyId: create.topologyId } : undefined);
          const initial = replay(this.#store.read());
          const entrySceneId = initial.sceneWorld?.topology.entrySceneId;
          if (entrySceneId) {
            this.#store.record({ type: "enter_scene", sceneId: entrySceneId, cause: { sourceId: "setup" } }, setup);
          }
          this.#save();
        }
      } else {
        const campaign = create ? loadDemoCampaign() : restoreDemoCampaign(this.#store.read());
        this.#dm = new DmAgent(model, this.#store, campaign, context, d20Ruleset);
        if (create) {
          const setup = { ...context, actor: "setup" };
          this.#store.initialize(campaign, create.seed, setup);
          this.#store.record({ type: "move_party", locationId: "crossroads" }, setup);
          this.#save();
        }
      }
      this.#mirror = host.mirror?.(this.#db, Boolean(create));
      if (this.finished) this.#closeFinishedGame();
    } catch (error) {
      db?.close();
      store?.close();
      throw error;
    }
  }

  resume({ recap = true } = {}) {
    if (this.#pausedAt !== undefined || this.host.pauseReason?.()) return;
    if (recap && this.#phase === "waiting" && !this.#journal && !this.#inbox.length && this.#runtimeVersion === 2 && this.#turn > 1) this.#recap();
    if (this.#phase === "waiting" && !this.#journal && this.#runtimeVersion === 2) {
      this.#commitSceneEdits();
      this.#scheduleContextSync(replay(this.#store.read()));
    }
    if (this.#phase === "resolving") {
      if (this.#journal?.stage === "committed") {
        this.#closeTurn();
        return;
      }
      if (this.#retryFromCanon) {
        this.#resolve("retryFromCanon");
        return;
      }
      // Older checkpoints can only prove there were no new writes if their last narration is at the canon head.
      const startSeq = this.#legacyResolutionStartSeq ?? this.#entries.at(-1)?.seq;
      if (!this.#journal && startSeq !== this.#store.read().at(-1)?.seq) {
        this.#collect(this.#eligible(this.#view())).recoveringLegacyCommit = true;
      }
      const interrupted = this.#journal
        ? this.#journal.recoveringLegacyCommit || this.#journal.steps.some(({ complete }) => complete)
          || Boolean(this.#db.prepare("SELECT 1 FROM command_receipts WHERE session_id = ? AND turn = ? LIMIT 1")
            .get(this.id, this.#turn))
        : false;
      this.#resolve(interrupted ? "interrupted" : "play");
    } else if (this.#phase === "waiting" && this.#readyConditionalDeparture(undefined, undefined, true)) {
      this.#resolve();
    } else if (this.#phase === "waiting" && (this.#journal || this.#deadline !== null)) {
      const eligible = this.#journal?.eligible ?? this.#eligible(this.#view());
      if (this.#deadline !== null && this.#journal?.readyAt !== undefined) {
        this.#arm(this.#deadline, this.#journal.readyAt);
      } else if ((this.#journal || !this.#inbox.length) && eligible.every((id) => this.#ready(id))) {
        this.#resolve("play", this.#runtimeVersion === 2 && this.#deadline !== null && this.#deadline <= Date.now());
      }
      else if (this.#deadline !== null) {
        const rearm = !this.#journal && this.#deadline <= Date.now() && this.#view().combat.active;
        this.#arm(rearm ? undefined : this.#deadline);
        if (rearm) this.#save();
      }
    } else if (this.#phase === "lobby") {
      this.#openLobby(this.#view().party.length);
    }
  }

  /** Persists the checkpoint, committing any `canon` writes in the same transaction. */
  #save(receipt?: HostedCommandReceipt, canon?: (record: CanonRecord) => void) {
    const write = () => {
      const contextState = this.#contextSystem.exportState ? this.#contextSystem.exportState() : this.#savedContextState;
      const checkpoint: Checkpoint = {
        settings: this.#settings, tokenKey: this.#tokenKey, phase: this.#phase, turn: this.#turn,
        entries: this.#entries, actions: this.#actions, pending: [...this.#pending],
        ...(contextState !== undefined && (this.#contextSystem.id === "default"
          ? { sceneCompaction: contextState as SceneCompaction }
          : { contextState })),
        ...(this.#runtimeVersion === 2 && { inbox: this.#inbox, nextMessageId: this.#nextMessageId }),
        deadline: this.#deadline, idleCombatTurns: this.#idleCombatTurns,
        ...(this.#pausedAt !== undefined && { pausedAt: this.#pausedAt, ...(this.#pauseKind && { pauseKind: this.#pauseKind }) }),
        ...(this.#retryFromCanon && { retryFromCanon: true }),
        passed: [...this.#passed], receipts: [...this.#receipts],
        ...(this.#asideCommandReceipts.size && { asideCommandReceipts: [...this.#asideCommandReceipts] }),
        recovery: [...this.#recovery], revisions: [...this.#revisions],
        ...(this.#members.size && { members: [...this.#members] }),
      };
      if (this.#journal) {
        this.#db.prepare(`
          INSERT INTO turn_journal (turn, stage, journal) VALUES (?, ?, ?)
          ON CONFLICT (turn) DO UPDATE SET stage = excluded.stage, journal = excluded.journal
        `).run(this.#journal.turn, this.#journal.stage, JSON.stringify(this.#journal));
      }
      if (receipt) {
        this.#db.prepare("INSERT INTO hosted_command_receipts VALUES (?, ?, ?, ?)")
          .run(receipt.playerId, receipt.id, receipt.turn, receipt.digest);
      }
      if (this.#heldDeclarations.length) checkpoint.heldDeclarations = this.#heldDeclarations;
      this.#db.prepare("INSERT OR REPLACE INTO hosted_game (id, checkpoint) VALUES (1, ?)").run(JSON.stringify(checkpoint));
    };
    if (canon) {
      this.#store.transaction((record) => {
        canon(record);
        write();
      });
      return;
    }
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      write();
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Records `action_accepted` unless the player's open action, waiting on their roll, continues with this input. */
  #acceptAction(record: CanonRecord, state: Projection, playerId: string, text: string) {
    const actionId = `turn-${this.#turn}-${playerId}`;
    if (openAction(state, playerId) || state.actions.has(actionId)) return;
    record({
      type: "accept_action", actionId, turn: this.#turn, playerId, input: createHash("sha256").update(text).digest("hex"),
    }, { ...this.#context, actor: playerId });
  }

  /** Accepted actions without a terminal record, minus those already waiting on a roll requested this turn. */
  #outstanding(journal: Journal): OutstandingAction[] {
    const state = replay(this.#store.read());
    return journal.inputs.flatMap(([playerId, text]) => {
      const action = openAction(state, playerId);
      const roll = openRoll(state, playerId);
      return action && (!roll || roll[1].seq <= journal.startSeq) ? [{ actionId: action.actionId, playerId, text }] : [];
    });
  }

  #settle(actions: readonly { actionId: string; playerId: string }[], command: (actionId: string, playerId: string) => Command) {
    if (actions.length) {
      this.#save(undefined, (record) => {
        for (const { actionId, playerId } of actions) record(command(actionId, playerId), this.#context);
      });
    }
  }

  #collect(eligible: string[]) {
    if (this.#journal) return this.#journal;
    const { combat, pendingRolls } = this.#view();
    const previousAttempt = this.#runtimeVersion === 2 ? this.#readJournal(this.#turn) : undefined;
    return this.#journal = {
      turn: this.#turn, stage: "collected",
      inputs: [...this.#pending].filter(([playerId]) => !this.#inbox.some((message) => message.playerId === playerId)),
      eligible, deadline: this.#deadline,
      ...(previousAttempt?.holdReasons && { holdReasons: previousAttempt.holdReasons }),
      ...(previousAttempt?.replyLedger && { replyLedger: previousAttempt.replyLedger }),
      ...(previousAttempt?.replans && { replans: previousAttempt.replans }),
      ...(combat.active && combat.currentActor && { combatActor: combat.currentActor }),
      startSeq: this.#store.read().at(-1)?.seq ?? 0,
      pendingRollIds: pendingRolls.map(({ rollId }) => rollId), steps: [], entries: [],
    };
  }

  /** Whether `turn` was this seat's combat turn and it ran out with nothing from them. */
  #missedCombatTurn(playerId: string, turn: number) {
    const journal = this.#journalFor(turn);
    return journal?.timedOut === true && journal.combatActor === playerId
      && !journal.inputs.some(([id]) => id === playerId);
  }

  #journalFor(turn: number): Journal | undefined {
    if (turn === this.#journal?.turn) return this.#journal;
    if (turn >= this.#turn || this.#released) return undefined;
    return this.#readJournal(turn);
  }

  #readJournal(turn: number): Journal | undefined {
    const row = this.#db.prepare("SELECT journal FROM turn_journal WHERE turn = ?").get(turn);
    return row ? JSON.parse(String(row.journal)) as Journal : undefined;
  }

  #owedReplies(): OwedReply[] {
    const rows = this.#db.prepare(`
      SELECT json_extract(journal, '$.replyLedger') AS ledger, json_extract(journal, '$.plan.intents') AS intents
      FROM turn_journal
      WHERE turn < ? AND stage = 'narrated' AND json_type(journal, '$.replyLedger') = 'array'
      ORDER BY turn
    `).iterate(this.#turn);
    return owedReplies([...rows].map(({ ledger, intents }) => ({
      replyLedger: JSON.parse(String(ledger)) as MessageReply[],
      intents: JSON.parse(String(intents ?? "[]")) as TurnPlan["intents"],
    })));
  }

  #seatRevision(playerId: string) {
    return Math.max(this.#revisions.get(playerId) ?? 0, this.host.seatRevocations?.revision(this.id, playerId) ?? 0);
  }

  #playerToken(playerId: string) {
    const revision = this.#seatRevision(playerId);
    return createHmac("sha256", this.#tokenKey).update(revision ? `${playerId}:${revision}` : playerId).digest("hex");
  }

  #seat(token: string | undefined, party: TableActor[]) {
    const seat = token && /^[a-f0-9]{64}$/.test(token) && party.find(({ id }) =>
      timingSafeEqual(Buffer.from(token, "hex"), Buffer.from(this.#playerToken(id), "hex")));
    if (!seat) throw new GameError(401, "Supply your player token as a Bearer credential.", "invalid_seat");
    this.#seen.set(seat.id, Date.now());
    return seat;
  }

  #view(events = this.#store.read(), state = replay(events)) {
    const base = d20Canon(state, events, this.id, this.#dm?.campaign);
    const table = systemTable(state.run.ruleset);
    const actors = table?.sheets(state) ?? [];
    const party: TableActor[] = table ? actors.filter(({ id }) => state.party.has(id))
      .map((actor) => ({ ...actor, systemLabel: table.label, caido: actor.hp === 0, zone: "cuerpo_a_cuerpo" })) : base.party;
    const combat = table ? { ...base.combat, monsters: actors.filter(({ kind }) => kind === "monster")
      .map((actor) => ({ ...actor, defeated: actor.hp === 0, zone: "cuerpo_a_cuerpo" as const })) } : base.combat;
    const scene = this.#runtimeVersion === 2 ? projectScene(state, this.id) : undefined;
    const knowledge = scene && tableKnowledge(state, this.id);
    const sceneId = state.sessions.get(this.id)?.sceneId
      ?? (this.#runtimeVersion === 2 ? (state.sceneWorld?.topology.entrySceneId ?? "") : this.#dm!.campaign.spine.entryBeatId);
    return {
      ...base,
      party,
      combat,
      ...(knowledge && { combat: { ...combat, monsters: combat.monsters.map((monster) =>
        ({ ...monster, name: knowledge.npcLabel(monster.id) ?? monster.name })) } }),
      locationId: this.#runtimeVersion === 2 ? sceneId : state.world.partyLocationId,
      locations: [...state.world.locations.values()],
      npcs: this.#runtimeVersion === 2
        ? [...(scene?.npcs.values() ?? [])].map((npc) => ({
            id: npc.id, name: knowledge?.npcLabel(npc.id) ?? npc.archetype,
            locationId: sceneId, attitude: npc.disposition, alive: true, appeared: true,
          }))
        : [...state.world.npcs.values()].map(({ secrets: _secrets, goals: _goals, ...npc }) => npc),
      factions: [...state.world.factions.values()].map(({ id, name, attitude }) => ({ id, name, attitude })),
      travel: state.run.travel,
      sceneId,
      pendingRolls: [...state.rolls].filter(([, { status }]) => status === "pending").map(([rollId, { request }]) => {
        const terms = publicRollTerms(state, request.terms);
        return {
          rollId, playerId: request.roller, label: knowledge?.publicRollLabel(request.label) ?? request.label,
          roll: formatRoll({ ...request, terms }), instructions: rollInstructions(request),
          dice: { count: request.count, sides: request.sides, keep: request.keep, terms },
        };
      }),
    };
  }

  join(name: string, job: JobId, gender?: Gender, accountId?: string) {
    if (this.#phase !== "lobby") throw new GameError(409, "La mesa ya no tiene asientos libres.");
    if (accountId === undefined) return this.#join(name, job, gender);
    if (this.#members.has(accountId)) throw new GameError(409, "Ya tenés un personaje en esta mesa.", "already_seated");
    let seat!: NewSeat;
    try {
      // The character and the account's membership commit together, so a crash cannot leave a seat no account holds.
      this.#save(undefined, (record) => {
        seat = this.#recordCharacter(record, name, job, gender);
        this.#members.set(accountId, seat.playerId);
      });
    } catch (error) {
      this.#members.delete(accountId);
      throw error;
    }
    return this.#seated(seat);
  }

  get room() {
    return this.#settings.room;
  }

  /** The seat an account holds at this table, from any device it signs in on. */
  accountSeat(accountId: string) {
    const playerId = this.#members.get(accountId);
    const player = playerId && this.#view(this.#events()).party.find(({ id }) => id === playerId);
    return player ? { playerId: player.id, name: player.name, token: this.#playerToken(player.id) } : null;
  }

  /** How full the table is, for the lists of tables an account opened or sits at. */
  seats() {
    return { taken: this.#view(this.#events()).party.length, size: this.#settings.size };
  }

  seatInvites() {
    return this.#settings.seatInvites ? Array.from({ length: this.#settings.size }, (_, i) => {
      const playerId = `hero_${i + 1}`;
      const code = createHmac("sha256", this.#tokenKey).update(`invite:${playerId}`).digest("base64url");
      return { playerId, code };
    }) : [];
  }

  invitedSeat(code: string, character?: { name: string; job: JobId; gender?: Gender }) {
    const invite = this.seatInvites().find((seat) => Buffer.byteLength(code) === seat.code.length
      && timingSafeEqual(Buffer.from(code), Buffer.from(seat.code)));
    if (!invite) throw new GameError(401, "El enlace de asiento no es válido.");
    const { playerId } = invite;
    const events = this.#events();
    const existing = this.#view(events).party.find(({ id }) => id === playerId);
    if (existing) {
      if (character || events.some((event) => event.type === "sheet_set" && event.actor === "shared-seat" && event.payload.playerId === playerId)) {
        throw new GameError(409, "Otra persona ya ocupó este asiento. Entrá con el enlace de la mesa.", "seat_taken");
      }
      return { playerId, name: existing.name, token: this.#playerToken(playerId) };
    }
    if (this.#phase !== "lobby") throw new GameError(409, "La mesa ya no acepta personajes nuevos.");
    if (!character) return null;
    const { name, job, gender } = character;
    return { ...this.#join(name, job, gender, playerId), name: formatCharacterName(name.normalize("NFC")) };
  }

  #join(name: string, job: JobId, gender?: Gender, seatId?: string) {
    return this.#seated(this.#store.transaction((record) => this.#recordCharacter(record, name, job, gender, seatId)));
  }

  /** Records a new character in the caller's transaction; `#seated` seats it once committed. */
  #recordCharacter(record: CanonRecord, name: string, job: JobId, gender?: Gender, seatId?: string): NewSeat {
    const displayName = formatCharacterName(name.normalize("NFC"));
    const { party } = this.#view();
    if (party.some((hero) => nameKey(hero.name) === nameKey(displayName))) {
      throw new GameError(409, "That character name is taken.");
    }
    const playerId = seatId ?? Array.from({ length: this.#settings.size }, (_, i) => `hero_${i + 1}`)
      .find((id) => !party.some((hero) => hero.id === id));
    if (!playerId) throw new GameError(409, "La mesa ya no tiene asientos libres.");
    const setup = { sessionId: this.id, actor: !seatId && this.#settings.seatInvites ? "shared-seat" : "setup" };
    const table = systemTable(replay(this.#store.read()).run.ruleset);
    if (table) {
      record({ type: "resolve_rule", action: table.starterAction ?? "create_character",
        args: table.starter(playerId, displayName, job) }, setup);
      record({ type: "set_sheet", playerId, sheet: { id: playerId, name: displayName, job } }, setup);
      return { playerId, name: displayName, job, seats: party.length + 1 };
    }
    const event = record({
      type: "resolve_rule", action: "create_character",
      args: {
        id: playerId, name: displayName, job, ...(gender && { gender }),
        ...starters[job], consumables: { pocion_vida: 1, pocion_mana: 0 }, coins: STARTING_COINS,
      },
    }, setup);
    if (event.type !== "rule_resolved") throw new Error("Expected d20 rule result");
    const outcome = event.payload.outcome as D20Outcome;
    if (outcome.kind !== "character_created") throw new Error("Expected d20 character");
    record({ type: "set_sheet", playerId, sheet: outcome.character }, setup);
    return { playerId, name: displayName, job, ...(gender && { gender }), seats: party.length + 1 };
  }

  #seated({ seats, ...hero }: NewSeat) {
    this.audit({ event: "join", gameId: this.id, ...hero });
    this.#seen.set(hero.playerId, Date.now());
    this.#openLobby(seats);
    return { playerId: hero.playerId, token: this.#playerToken(hero.playerId) };
  }

  #openLobby(seats: number) {
    if (!this.#settings.openSeats && seats === this.#settings.size) this.#begin();
  }

  /** Any seated player starts the table with whoever has joined; nobody waits for empty seats. */
  start(token: string | undefined) {
    const player = this.#seat(token, this.#view().party);
    if (this.#phase !== "lobby") throw new GameError(409, "La partida ya empezó.");
    if (!this.#settings.openSeats) throw new GameError(409, "Esta mesa empieza sola cuando se ocupan todos los asientos.");
    this.audit({ event: "start", gameId: this.id, playerId: player.id });
    this.#begin();
    return { phase: this.#phase };
  }

  #begin() {
    this.#phase = "waiting";
    if (this.#runtimeVersion === 2) {
      const state = replay(this.#store.read());
      const scene = projectScene(state, this.id);
      const opening = scene
        ? tableKnowledge(state, this.id).authoredText(`${scene.name}. ${scene.sensoryFrame ?? ""} ¿Qué hacen ahora?`)
        : "La aventura comienza. ¿Qué hacen?";
      this.#say("dm", opening, undefined, undefined, [], undefined, undefined, splitSpokenSegments([{ text: opening }]));
    } else {
      const opening = this.#dm!.formatNarration(
        "el grupo se reúne en [[crossroads]]. hacia el sur, entre los árboles, se esconde un calabozo. ¿qué hacen?",
      );
      this.#say("dm", opening, undefined, undefined, [], undefined, undefined, splitSpokenSegments([{ text: opening }]));
    }
    this.#save();
    this.#backupRound(0);
  }

  lobby() {
    return { phase: this.#phase };
  }

  #combatCues(events: readonly CanonEvent[]) {
    return events.flatMap((event) => event.sessionId === this.id && event.type === "boss_tactic_used" ? [event.payload.cue] : []);
  }

  #publicRollResults(events: readonly CanonEvent[], afterRoll: number, view: TableView,
    knowledge?: ReturnType<typeof tableKnowledge>) {
    const rolls = tableRollResults(events, afterRoll, this.id, view, knowledge?.npcNameForText);
    if (!rolls.length) return rolls;
    const cues = this.#combatCues(events);
    return rolls.map((line) => ({ ...line, text: publicCombatLabel(knowledge?.visibleText(line.text) ?? line.text, cues) }));
  }

  #pollState(cursor: number, afterRoll: number, afterAction: number, state: ReturnType<typeof replay>,
    view: TableView, events: ReturnType<SqliteCanonLog["read"]>, playerId?: string) {
    const now = Date.now();
    const knowledge = state.sceneWorld && afterRoll < (events.at(-1)?.seq ?? 0) ? tableKnowledge(state, this.id) : undefined;
    const combatRecaps = new Set<number>();
    let fighting = false;
    const entries = this.#entries.slice(cursor);
    const recaps = new Set(entries.filter(({ motifs }) => motifs?.some((id) => id.startsWith("recap:"))).map(({ seq }) => seq));
    if (recaps.size) for (const event of events) {
      if (event.sessionId === this.id) {
        if (event.type === "combat_started") fighting = true;
        if (event.type === "combat_ended" || event.type === "combat_fled" || event.type === "scene_traveled") fighting = false;
      }
      if (fighting && recaps.has(event.seq)) combatRecaps.add(event.seq);
    }
    const pause: TablePause | undefined = this.#pausedAt === undefined ? undefined : {
      cause: this.#pauseKind ?? "host",
      retryable: this.#phase === "retryable",
      narrationOnly: Boolean(this.#journal?.narrationPending),
      seatSafe: true,
      actionsSaved: true,
    };
    return {
      gameId: this.id, size: this.#settings.size, phase: this.#phase, turn: this.#turn,
      deadline: this.#pausedAt === undefined ? this.#deadline : null, paused: this.#pausedAt !== undefined,
      ...(pause && { pause }),
      eligible: this.#phase === "waiting" && this.#pausedAt === undefined ? this.#journal?.eligible ?? this.#eligible(view) : [],
      submitted: [...this.#pending.keys()],
      readiness: view.party.map(({ id }) => ({
        playerId: id,
        present: !this.finished && now - (this.#seen.get(id) ?? -Infinity) <= presenceLifetime,
        ready: this.#ready(id),
      })),
      cursor: this.#entries.length, narration: entries.flatMap<PublicEntry>(({ motifs, recipients, compactionSeq, speech: _speech, clarification: _clarification, ...entry }) =>
        playerId && recipients && !recipients.includes(playerId)
        || entry.seq !== undefined && combatRecaps.has(entry.seq) && motifs?.some((id) => id.startsWith("recap:"))
        || entry.kind === "table" && entry.text.startsWith("No se pudo completar el turno.")
          && (this.#pausedAt !== undefined || entry.turn < this.#turn) ? [] : [entry]),
      actionCursor: this.#actions.length, actions: this.#actions.slice(afterAction),
      turnOrder: this.#phase === "finished" ? null : tableTurnOrder(view, state, this.id, (name) =>
        publicCombatLabel(name, this.#combatCues(events))),
      rollCursor: events.at(-1)?.seq ?? 0,
      rollResults: this.#publicRollResults(events, afterRoll, view, knowledge),
      ending: this.#phase === "finished" ? this.#closingRecap(state, view, events) : null,
    };
  }

  /** How a finished game ended and what the party achieved, for the seats' closing screen. */
  #closingRecap(state: Projection, view: TableView, events: readonly CanonEvent[]): {
    outcome: "completed" | "defeated" | "stalled" | "closed"; recap: string[];
  } {
    if (view.party.length && !view.party.some(({ hp }) => hp > 0)) return { outcome: "defeated", recap: [] };
    if (this.#runtimeVersion === 2 && projectScene(state, this.id)?.terminal) {
      const world = state.sceneWorld!;
      const scenes = [...new Set(world.visits.get(this.id)?.map(({ sceneId }) => sceneId))]
        .map((id) => world.scenes.get(id)?.definition.name ?? id);
      const journey = scenes.length > 1 && `Recorrieron ${scenes.slice(0, -1).join(", ")} y ${scenes.at(-1)}.`;
      const reward = events.flatMap((event) => event.sessionId === this.id && event.type === "quest_set"
        && event.payload.questId.startsWith("terminal_reward_") ? [rewardText(event)] : []).at(-1);
      const { visibleText } = tableKnowledge(state, this.id, undefined, this.#entries);
      const recap = [journey, ...adventureEnding(state, this.id, { carry: false, events }) ?? [], reward];
      return { outcome: "completed", recap: recap.flatMap((line) => line ? [visibleText(line)] : []) };
    }
    const beatId = state.sessions.get(this.id)?.sceneId;
    if (this.#runtimeVersion !== 2 && beatId && findBeat(this.#dm!.campaign, beatId)?.terminal) return { outcome: "completed", recap: [] };
    return { outcome: view.party.length && this.#idleCombatTurns >= view.party.length ? "stalled" : "closed", recap: [] };
  }

  state(cursor: number, afterRoll: number, afterAction: number, _host: null) {
    const events = this.#events();
    const state = replay(events);
    const view = this.#view(events, state);
    const scene = this.#runtimeVersion === 2 ? projectScene(state, this.id) : undefined;
    return {
      ...this.#pollState(cursor, afterRoll, afterAction, state, view, events), ...view,
      ...(this.#runtimeVersion === 2 && { runtime: 2 as const, settling: this.#journal?.readyAt !== undefined }),
      exploration: this.#phase === "lobby" || this.#phase === "finished" ? null
        : this.#runtimeVersion === 2
          ? (scene ? `${scene.name}: ${tableKnowledge(state, this.id).authoredText(scene.sensoryFrame ?? "")}` : null)
          : explorationText(explorationContext(this.#dm!.campaign, state, this.id, true)),
    };
  }

  playerState(cursor: number, afterRoll: number, afterAction: number, token: string | undefined, voiced = false) {
    const events = this.#events();
    const state = replay(events);
    const view = this.#view(events, state);
    const player = this.#seat(token, view.party);
    const panels = "systemLabel" in player ? {
        sheet: { name: player.name, job: player.job, inspiration: player.inspiration, hp: player.hp, maxHp: player.maxHp,
          mp: 0, maxMp: 0, level: player.level, xp: 0, stats: player.attributes.map(({ label, value }) => `${label} ${value}`),
          skills: [], inventory: player.actions },
        character: player,
    } : (() => {
      const { abilities: _abilities, ...character } = player;
      return {
        sheet: playerSheet(player, inspirationBalance(state, player.id), heldItems(state, player.id)),
        character, items: storyItems(state, player.id),
      };
    })();
    const { active, currentActor, monsters, initiative } = view.combat;
    const poll = this.#pollState(cursor, afterRoll, afterAction, state, view, events, player.id);
    const scene = poll.phase === "lobby" ? null : playerScene(state, this.id, player.id, this.#dm?.campaign);
    const freeFlow = this.#freeFlow(view, player.id);
    const canAct = freeFlow || (poll.eligible.includes(player.id) && !this.#ready(player.id)
      && (poll.deadline === null || poll.deadline > Date.now()));
    const handouts: ShownAsset[] | undefined = state.sceneWorld ? shownAssets(state, this.id) : undefined;
    return {
      ...poll,
      ...(voiced && { narration: poll.narration.map((entry) => {
        const spoken = this.#entries[entry.cursor - 1];
        return spoken.speech?.length && !spoken.recipients
          ? { ...entry, audioSegments: spoken.speech.length, audioChars: spoken.speech.map(({ text }) => text.length) }
          : entry;
      }) }),
      party: view.party.map(({ id, name }) => ({ id, name })),
      combat: { currentActor, monsters: active
        ? monsters.filter(({ id }) => initiative.includes(id)).map(({ id, name }) => ({ id, name })) : [] },
      manualRolls: this.#settings.manualRolls,
      freeFlow,
      canAct,
      canAside: this.#canAside(view, player.id),
      composing: this.#pacer.composing(Date.now(), player.id),
      pendingRolls: view.pendingRolls.filter(({ playerId }) => playerId === player.id),
      ...(handouts && { handouts }),
      panels: {
        scene,
        ...panels,
      },
    };
  }

  #voiceCasting(state: ReturnType<typeof replay>): VoiceCastingOptions {
    const npcVoices = new Map<string, string>();
    if (state.sceneWorld) {
      for (const [id, npc] of state.sceneWorld.npcs) {
        if (npc.voiceId) npcVoices.set(id, npc.voiceId);
      }
    } else if (this.#dm?.campaign) {
      for (const npc of this.#dm.campaign.npcs) {
        if (npc.voiceId) npcVoices.set(npc.id, npc.voiceId);
      }
    }
    return {
      narratorVoiceId: this.host.narratorVoiceId ?? state.sceneWorld?.narratorVoiceId ?? this.#dm?.campaign.audio.narratorVoiceId,
      ...(npcVoices.size && { npcVoices }),
    };
  }

  narrationAudio(token: string | undefined, cursor: number, index: number) {
    const events = this.#events();
    const state = replay(events);
    this.#seat(token, this.#view(events, state).party);
    const entry = this.#entries[cursor - 1];
    if (!entry?.speech || entry.recipients) return;
    const part = entry.speech[index];
    if (!part) return;
    const voice = castNarration(this.#entries, this.#voiceCasting(state))(part.npcId);
    if (!voice) return;
    this.#narrationHeard = true;
    return { voice, text: part.text, delivery: part.delivery };
  }

  /** Starts synthesizing accepted narration's first clip before it is published, once someone at the table listens. */
  #prepareNarrationAudio(speech: readonly SpokenSegment[], state: ReturnType<typeof replay>) {
    const [first] = speech;
    if (!this.host.narrationAudio || !this.#narrationHeard || !first) return;
    const entries = [...this.#entries, ...this.#journal?.entries ?? [], { speech }];
    const voice = castNarration(entries, this.#voiceCasting(state))(first.npcId);
    if (voice) {
      void this.host.narrationAudio(voice, first.text, { delivery: first.delivery });
    }
  }

  #events() {
    if (!this.#released) return this.#store.read();
    const reader = new SqliteCanonLog(this.path, undefined, { readOnly: true });
    try { return reader.read(); }
    finally { reader.close(); }
  }

  get finished() {
    return this.#phase === "finished";
  }

  /** A seat started or stopped typing or holding push-to-talk; an open burst waits for it, up to the hard cap. */
  activity(token: string | undefined, activity: SeatActivity) {
    const view = this.#view(this.#events());
    const player = this.#seat(token, view.party);
    const now = Date.now();
    this.#pacer.activity(player.id, activity, now);
    this.#repace(now, view);
  }

  /** A seat's voiced narration started, caught up or was switched off; an open burst waits until it is heard. */
  listening(token: string | undefined, listening: NarrationListening) {
    const view = this.#view(this.#events());
    const player = this.#seat(token, view.party);
    const now = Date.now();
    this.#pacer.listening(player.id, listening, now);
    this.#repace(now, view);
  }

  #repace(now: number, view?: TableView) {
    if (this.#runtimeVersion !== 2 || this.#pausedAt !== undefined || this.#closing || this.#phase !== "waiting"
      || this.#deadline === null || this.#journal?.suspendedRollId || !this.#pacer.open) return;
    view ??= this.#view();
    if (view.combat.active) return;
    const readyAt = this.#burstCloseAt(this.#eligible(view), now);
    if (this.#journal) this.#journal.readyAt = readyAt;
    this.#arm(this.#deadline, readyAt);
  }

  submit(token: string | undefined, turn: number, text: string, commandId?: string) {
    const events = this.#events();
    const view = this.#view(events);
    const player = this.#seat(token, view.party);
    const digest = createHash("sha256").update(text).digest("hex");
    if (commandId) {
      const prior = this.#commandReceipt(player.id, commandId);
      if (prior) {
        if (prior.turn !== turn || prior.input_digest !== digest) throw new GameError(409, "Command ID collision.");
        return;
      }
    }
    const receipt = commandId ? { playerId: player.id, id: commandId, turn, digest } : undefined;
    this.#requireUnpaused();
    const afterRoll = events.at(-1)?.seq ?? 0;
    const action = !/^\/tirar(?:\s|$)/i.test(text);
    if (action && this.#missedCombatTurn(player.id, turn)) throw new GameError(409, lateCombatMove);
    if (action && this.#canAside(view, player.id)) {
      this.#recordAside(player.id, text, afterRoll, undefined, receipt);
    } else if (action && turn === this.#turn && this.#freeFlow(view, player.id)) {
      this.#bufferAction(view, player.id, text, afterRoll, undefined, receipt);
    } else {
      this.#accept(view, player.id, turn, text, afterRoll, undefined, receipt);
    }
  }

  #commandReceipt(playerId: string, commandId: string) {
    const aside = this.#asideCommandReceipts.get(`${playerId}:${commandId}`);
    if (aside) return { turn: aside.turn, input_digest: aside.digest };
    const read = (db: DatabaseSync) => db.prepare(
      "SELECT turn, input_digest FROM hosted_command_receipts WHERE player_id = ? AND command_id = ?",
    ).get(playerId, commandId);
    if (!this.#released) return read(this.#db);
    const db = new DatabaseSync(this.path, { readOnly: true });
    try { return read(db); }
    finally { db.close(); }
  }

  message(token: string | undefined, input: TableMessage): SubmissionReceipt | QueryAnswer {
    const events = this.#events();
    const state = replay(events);
    const view = this.#view(events, state);
    const player = this.#seat(token, view.party);
    if (input.kind === "query") {
      const otherNames = view.party.filter(({ id }) => id !== player.id).map(({ name }) => name);
      const table = systemTable(state.run.ruleset);
      const encounter = view.combat.active ? view.combat.monsters.filter(({ id }) => view.combat.initiative.includes(id)) : [];
      return { kind: "query", turn: this.#turn, answer: "systemLabel" in player
        ? answerSystemQuery(player, input.text, [...otherNames, ...view.npcs.map(({ name }) => name),
          ...encounter.map(({ name }) => name)], table?.rules ?? [], (action) => table?.rollLabel?.(action))
          || "Podés preguntar por tus puntos de vida, defensa, atributos, recursos o acciones."
        : answerQuery(player, input.text, otherNames) || QUERY_HELP };
    }
    const { kind, turn, inputId } = input;
    if (turn > this.#turn) throw new GameError(409, "That turn has not started.");
    const key = `${player.id}:${inputId}`;
    const previous = this.#receipts.get(key);
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(input)) throw new GameError(409, "That input ID is already in use.");
    } else {
      this.#requireUnpaused();
      let text: string | undefined;
      if (kind === "roll") {
        const pending = openRoll(state, player.id);
        if (!pending || pending[0] !== input.rollId) throw new GameError(409, "That roll is not pending for your seat.");
        const { request } = pending[1];
        const parsed = input.answer ? parseRollAnswer(request, input.answer) : undefined;
        if (parsed && "problem" in parsed) {
          const fix = parsed.fix ? `${parsed.fix[0].toUpperCase()}${parsed.fix.slice(1)}, ${tableRolls}` : rollInstructions(request);
          throw new GameError(400, `Esa tirada no vale para roll(${formatRoll(request)}): ${parsed.problem} ${fix}`);
        }
        text = input.answer ? `/tirar ${input.answer}` : "/tirar";
      } else {
        if (openRoll(state, player.id)) throw new GameError(409, "Respondé la tirada pendiente primero.");
        if (kind === "action") {
          if (/^\/tirar(?:\s|$)/i.test(input.text)) throw new GameError(400, "Use a roll message for a pending roll.");
          text = input.text;
        }
      }
      if (kind === "action" && this.#missedCombatTurn(player.id, turn)) throw new GameError(409, lateCombatMove);
      const afterRoll = events.at(-1)?.seq ?? 0;
      if (kind === "action" && this.#freeFlow(view, player.id)) {
        this.#bufferAction(view, player.id, input.text, afterRoll, { key, input });
      } else if (kind === "action" && this.#canAside(view, player.id)) {
        this.#recordAside(player.id, input.text, afterRoll, { key, input });
      } else {
        this.#accept(view, player.id, turn, text, afterRoll, { key, input });
      }
    }
    return { accepted: true, kind, turn, inputId };
  }

  #ready(playerId: string) {
    return this.#pending.has(playerId) || this.#passed.has(playerId);
  }

  #freeFlow(view: TableView & { pendingRolls: { playerId: string }[] }, playerId: string) {
    return this.#pausedAt === undefined && this.#runtimeVersion === 2 && !view.combat.active
      && this.#eligible(view).includes(playerId)
      && !view.pendingRolls.some((roll) => roll.playerId === playerId)
      && (this.#phase === "waiting" || this.#phase === "resolving");
  }

  #canAside(view: TableView & { pendingRolls: { playerId: string }[] }, playerId: string) {
    return this.#pausedAt === undefined && this.#runtimeVersion === 2 && view.combat.active && playerId !== view.combat.currentActor
      && !view.pendingRolls.some((roll) => roll.playerId === playerId)
      && (this.#phase === "waiting" || this.#phase === "resolving") && !this.#missedCombatTurn(playerId, this.#turn);
  }

  #recordAside(playerId: string, text: string, afterRoll: number,
    receipt?: { key: string; input: Submission }, commandReceipt?: HostedCommandReceipt) {
    const commandKey = commandReceipt && `${playerId}:${commandReceipt.id}`;
    this.#actions.push({ playerId, text, afterNarration: this.#entries.length, afterRoll });
    if (receipt) this.#receipts.set(receipt.key, receipt.input);
    if (commandKey && commandReceipt) {
      this.#asideCommandReceipts.set(commandKey, { turn: commandReceipt.turn, digest: commandReceipt.digest });
    }
    try {
      this.#save();
    } catch (error) {
      this.#actions.pop();
      if (receipt) this.#receipts.delete(receipt.key);
      if (commandKey) this.#asideCommandReceipts.delete(commandKey);
      throw error;
    }
    this.audit({ event: "table_aside", gameId: this.id, turn: this.#turn, playerId, text });
  }

  #bufferAction(view: TableView & { sceneId: string }, playerId: string, text: string, afterRoll: number,
    receipt?: { key: string; input: Submission }, commandReceipt?: HostedCommandReceipt) {
    const previousJournal = this.#journal;
    const priorDeadline = this.#deadline;
    const priorPending = this.#pending.get(playerId);
    const journal = this.#collect(this.#eligible(view));
    const { deadline, readyAt } = journal;
    const collecting = this.#phase === "waiting" && !journal.suspendedRollId;
    if (!journal.suspendedRollId) this.#pending.set(playerId, text);
    const now = Date.now();
    this.#pacer.message(playerId, now);
    const collectingDeadline = collecting ? (this.#deadline ??= now + this.#settings.timeoutMs) : null;
    if (collectingDeadline !== null) {
      journal.deadline = collectingDeadline;
      journal.readyAt = this.#burstCloseAt(journal.eligible, now);
    }
    const priorInbox = this.#inbox;
    const priorLedger = journal.replyLedger;
    const planning = new Set(journal.inboxInputs?.map(({ id }) => id));
    this.#inbox = priorInbox.filter((message) => message.playerId !== playerId || planning.has(message.id)
      || (!message.carriedOver && (message.turn ?? this.#turn) === this.#turn));
    const kept = new Set(this.#inbox.map(({ id }) => id));
    this.#recordUnplannedReplies(journal, priorInbox.filter(({ id }) => !kept.has(id)));
    this.#inbox.push({ id: `m${this.#nextMessageId++}`, playerId, text, sceneId: view.sceneId, turn: this.#turn });
    this.#actions.push({ playerId, text, afterNarration: this.#entries.length, afterRoll });
    if (receipt) this.#receipts.set(receipt.key, receipt.input);
    try {
      this.#save(commandReceipt);
    } catch (error) {
      if (receipt) this.#receipts.delete(receipt.key);
      this.#actions.pop();
      this.#inbox = priorInbox;
      journal.replyLedger = priorLedger;
      this.#nextMessageId--;
      if (priorPending === undefined) this.#pending.delete(playerId);
      else this.#pending.set(playerId, priorPending);
      this.#deadline = priorDeadline;
      journal.deadline = deadline;
      journal.readyAt = readyAt;
      this.#journal = previousJournal;
      throw error;
    }
    this.audit({ event: "action", gameId: this.id, turn: this.#turn, playerId, text });
    this.#replan?.();
    if (collectingDeadline !== null) {
      if (collectingDeadline <= Date.now()) this.#resolve("play", true);
      else this.#arm(collectingDeadline, journal.readyAt);
    }
  }

  #accept(view: TableView, playerId: string, turn: number, text: string | undefined, afterRoll: number,
    receipt?: { key: string; input: Submission }, commandReceipt?: HostedCommandReceipt) {
    let accepted: ((record: CanonRecord) => void) | undefined;
    if (turn !== this.#turn || this.#phase !== "waiting") {
      throw new GameError(409, "That turn is not accepting actions. Poll state for the current turn.");
    }
    const eligible = this.#journal?.eligible ?? this.#eligible(view);
    if (!eligible.includes(playerId)) throw new GameError(409, "It is not your character's turn.");
    if (this.#ready(playerId)) throw new GameError(409, "Your action is already recorded.");
    if (this.#deadline !== null && this.#deadline <= Date.now()) {
      this.#resolve("play", true);
      throw new GameError(409, "That turn's deadline has passed.");
    }
    const previousJournal = this.#journal;
    const journal = this.#collect(eligible);
    const { inputs, deadline, readyAt } = journal;
    if (text === undefined) this.#passed.add(playerId);
    else {
      accepted = (record) => this.#acceptAction(record, replay(this.#store.read()), playerId, text);
      this.#pending.set(playerId, text);
      this.#actions.push({ playerId, text, afterNarration: this.#entries.length, afterRoll });
      journal.inputs = [...inputs, [playerId, text]];
    }
    if (receipt) this.#receipts.set(receipt.key, receipt.input);
    const oldDeadline = this.#deadline;
    this.#deadline ??= Date.now() + this.#settings.timeoutMs;
    journal.deadline = this.#deadline;
    const allReady = eligible.every((id) => this.#ready(id));
    if (allReady && !view.combat.active && !journal.suspendedRollId && this.#inbox.length) {
      const now = Date.now();
      journal.readyAt = this.#burstCloseAt(eligible, now) ?? now + tablePacing.allSpokenQuietMs;
    }
    try {
      this.#save(commandReceipt, accepted);
    } catch (error) {
      this.#deadline = oldDeadline;
      this.#journal = previousJournal;
      journal.inputs = inputs;
      journal.deadline = deadline;
      journal.readyAt = readyAt;
      if (receipt) this.#receipts.delete(receipt.key);
      this.#passed.delete(playerId);
      if (this.#pending.delete(playerId)) this.#actions.pop();
      throw error;
    }
    this.audit({ event: text === undefined ? "ready" : "action", gameId: this.id, turn, playerId, text });
    if (allReady && journal.readyAt === undefined) this.#resolve();
    else this.#arm(this.#deadline, journal.readyAt);
  }

  /** The seat a token belongs to, so a returning device sits back down without choosing a character again. */
  me(token: string | undefined) {
    const player = this.#seat(token, this.#view(this.#events()).party);
    return { playerId: player.id, name: player.name, token: this.#playerToken(player.id) };
  }

  recoveryLink(token: string | undefined) {
    const player = this.#seat(token, this.#view(this.#events()).party);
    if (this.finished) throw new GameError(409, "The table has already closed.");
    const code = randomBytes(32).toString("base64url");
    const expires = Date.now() + recoveryLifetime;
    this.#recovery.set(player.id, { digest: recoveryDigest(code), expires, revision: this.#seatRevision(player.id) });
    this.#save();
    return { code, expires };
  }

  recover(code: string) {
    const hash = recoveryDigest(code);
    const now = Date.now();
    const record = [...this.#recovery].find(([, { digest, expires }]) => expires > now &&
      timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(digest, "hex")));
    if (this.finished || !record) throw new GameError(401, "El enlace de recuperación no es válido o venció.");
    const [playerId, recovery] = record;
    const player = this.#view().party.find(({ id }) => id === playerId);
    const revision = this.#seatRevision(playerId);
    if (!player || (recovery.revision ?? this.#revisions.get(playerId) ?? 0) !== revision) {
      throw new GameError(401, "El enlace de recuperación no es válido o venció.");
    }
    if (this.host.seatRevocations) {
      this.host.seatRevocations.rotate(this.id, playerId, revision + 1);
      this.#recovery.delete(playerId);
    } else {
      this.#recovery.delete(playerId);
      this.#revisions.set(playerId, revision + 1);
      try { this.#save(); }
      catch (error) {
        this.#recovery.set(playerId, recovery);
        this.#revisions.set(playerId, revision);
        throw error;
      }
    }
    this.#seen.set(playerId, now);
    return { playerId, name: player.name, token: this.#playerToken(playerId) };
  }

  /** Ends the table for good, in the lobby or mid-game; its canon and receipts stay for replay. */
  closeTable(expected?: "lobby") {
    if (this.#phase === "finished") throw new GameError(409, "La mesa ya está cerrada.", "table_closed");
    if (expected === "lobby" && this.#phase !== "lobby") {
      throw new GameError(409, "La partida ya empezó. Si querés cortarla para todos, usá Terminar.", "table_started");
    }
    if (this.#phase === "resolving") {
      throw new GameError(409, "El DM está narrando. Terminá la partida cuando cierre el turno.");
    }
    const started = this.#phase !== "lobby";
    this.#clearTimer();
    this.#pausedAt = undefined;
    this.#pauseKind = undefined;
    this.#phase = "finished";
    this.#say("table", started ? "El anfitrión terminó la partida." : "El anfitrión cerró la mesa.");
    this.#save();
    this.#closeFinishedGame();
    return { phase: this.#phase };
  }

  setPaused(paused: boolean) {
    return this.#setPaused(paused, "host", true);
  }

  #setPaused(paused: boolean, cause: PauseCause, autoResume: boolean) {
    const pausedAt = this.#pausedAt;
    const pauseKind = this.#pauseKind;
    if (paused === (pausedAt !== undefined)) {
      if (paused && cause !== pauseKind) {
        this.#pauseKind = cause;
        try { this.#save(); }
        catch (error) {
          this.#pauseKind = pauseKind;
          throw error;
        }
      }
      return { paused, turn: this.#turn };
    }
    if (this.#phase !== "waiting" && this.#phase !== "retryable") {
      throw new GameError(409, "Only a waiting or retryable table can be paused.");
    }
    const now = Date.now();
    const deadline = this.#deadline;
    const journalDeadline = this.#journal?.deadline;
    const readyAt = this.#journal?.readyAt;
    this.#pausedAt = paused ? now : undefined;
    this.#pauseKind = paused ? cause : undefined;
    if (pausedAt !== undefined) {
      const shift = now - pausedAt;
      if (deadline !== null) this.#deadline = deadline + shift;
      if (this.#journal) {
        if (journalDeadline != null) this.#journal.deadline = journalDeadline + shift;
        if (readyAt !== undefined) this.#journal.readyAt = readyAt + shift;
      }
    }
    try { this.#save(); }
    catch (error) {
      this.#pausedAt = pausedAt;
      this.#pauseKind = pauseKind;
      this.#deadline = deadline;
      if (this.#journal) {
        this.#journal.deadline = journalDeadline ?? null;
        this.#journal.readyAt = readyAt;
      }
      throw error;
    }
    if (paused) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    } else if (autoResume) this.resume({ recap: false });
    this.audit({ event: paused ? "game_paused" : "game_resumed", gameId: this.id, turn: this.#turn, ...(paused && cause !== "host" && { cause }) });
    return { paused, turn: this.#turn };
  }

  #requireUnpaused() {
    if (this.#pausedAt !== undefined) throw new GameError(409, "La mesa está en pausa.");
  }

  /** Checks a seated player may speak to the table and names the party, so transcription spells them right. */
  speakerNames(token: string | undefined) {
    const { party } = this.#view(this.#events());
    this.#seat(token, party);
    this.#requireUnpaused();
    return party.map(({ name }) => name);
  }

  retry(token: string | undefined, turn: number) {
    this.#seat(token, this.#view(this.#events()).party);
    this.#requireUnpaused();
    if (turn !== this.#turn || this.#phase !== "retryable") {
      throw new GameError(409, "That turn is not waiting to be retried. Poll state for the current turn.");
    }
    this.#resolve(this.#retryFromCanon ? "retryFromCanon" : "play");
  }

  /** Canon-safe host retry: unpauses a retryable turn without rerunning committed mechanics or bypassing strict narration. */
  hostRetry(turn: number) {
    const pauseReason = this.host.pauseReason?.();
    if (pauseReason) throw new GameError(409, pauseReason);
    if (turn !== this.#turn || this.#phase !== "retryable") {
      throw new GameError(409, "That turn is not waiting to be retried. Poll state for the current turn.");
    }
    const narrationOnly = Boolean(this.#journal?.narrationPending);
    const retryFromCanon = this.#retryFromCanon || narrationOnly;
    if (this.#pausedAt !== undefined) this.#setPaused(false, "host", false);
    this.audit({ event: "host_retry", gameId: this.id, turn: this.#turn, narrationOnly, retryFromCanon });
    this.#resolve(retryFromCanon ? "retryFromCanon" : "play");
    return { accepted: true, turn, narrationOnly, retryFromCanon };
  }

  close() {
    return this.#closeWork ??= this.#close();
  }

  #closeFinishedGame() {
    void this.close().catch((error: unknown) => {
      this.audit({ event: "game_close_failed", gameId: this.id, error: String(error) });
    });
  }

  async #close() {
    this.#closing = true;
    this.#clearTimer();
    try {
      await this.#work;
      await this.#chimeInWork;
      await this.#contextSyncWork;
    } finally {
      try { await this.#contextSystem.close?.(); }
      finally {
        try { await this.#mirror?.close(); }
        finally { this.#release(); }
      }
    }
  }

  #release() {
    if (this.#released) return;
    this.#released = true;
    try { this.#db.close(); }
    finally { this.#store.close(); }
  }

  #eligible({ combat, party }: TableView) {
    return combat.active && combat.currentActor
      ? [combat.currentActor]
      : party.filter(({ hp }) => hp > 0).map(({ id }) => id);
  }

  #say(kind: Entry["kind"] | "clarification", text: string, playerId?: string, seq = this.#store.read().at(-1)?.seq ?? 0, motifs: string[] = [],
    recipients?: readonly string[], compactionSeq?: number, speech?: readonly SpokenSegment[]) {
    const delivered: Omit<Entry, "cursor"> = {
      turn: this.#turn, seq, kind: kind === "clarification" ? "table" : kind, playerId, text,
      ...(kind === "clarification" && { clarification: true }), ...(motifs.length && { motifs }), ...(recipients && { recipients }),
      ...(compactionSeq !== undefined && { compactionSeq }), ...(speech?.length && !recipients && { speech }) };
    if (this.#journal && this.#phase === "resolving") {
      const entries = this.#journal.entries;
      entries.push({ cursor: this.#entries.length + entries.length + 1, ...delivered });
      return;
    }
    const entry = { cursor: this.#entries.length + 1, ...delivered };
    this.#entries.push(entry);
    this.#auditNarration(entry);
    if (voiced(entry)) {
      const now = Date.now();
      this.#pacer.narrated(now);
      this.#repace(now);
    }
  }

  #auditNarration({ recipients, compactionSeq, speech: _speech, clarification: _clarification, ...entry }: Entry) {
    if (!recipients) this.audit({ event: "narration", gameId: this.id, ...entry });
  }

  #arm(deadline = Date.now() + this.#settings.timeoutMs, readyAt?: number) {
    if (this.host.pauseReason?.()) return;
    if (this.#timer && readyAt === undefined) return;
    clearTimeout(this.#timer);
    this.#deadline = deadline;
    if (this.#closing || this.#pausedAt !== undefined) return;
    const closeAt = Math.min(deadline, readyAt ?? deadline);
    this.#timer = setTimeout(() => this.#resolve("play", closeAt === deadline), Math.max(0, closeAt - Date.now()));
    this.#timer.unref();
  }

  #burstCloseAt(eligible: readonly string[], now: number) {
    return this.#pacer.closeAt(eligible, now, eligible.filter((id) => this.#ready(id)));
  }

  #clearTimer() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#deadline = null;
  }

  #resolve(mode: "play" | "interrupted" | "retryFromCanon" = "play", timedOut = false) {
    if (this.#pausedAt !== undefined) return;
    if (this.host.pauseReason?.()) { this.#clearTimer(); return; }
    const view = this.#view();
    const journal = this.#collect(this.#eligible(view));
    journal.readyAt = undefined;
    if (this.#runtimeVersion === 2 && !view.combat.active && !journal.suspendedRollId && !journal.plan) {
      journal.inboxInputs ??= [...this.#inbox];
      this.#pacer.close();
    }
    if (timedOut) journal.timedOut = true;
    this.#clearTimer();
    if (timedOut) {
      if (!view.combat.active) {
        const absent = view.party.filter(({ id }) => journal.eligible.includes(id) && !this.#ready(id));
        if (absent.length) {
          this.#say("table", `Se agotó el tiempo de exploración. Sin respuesta: ${absent.map(({ name }) => name).join(", ")}.`);
        }
      }
    }
    const startSeq = this.#store.read().at(-1)?.seq;
    const startCursor = this.#entries.length;
    this.#phase = "resolving";
    journal.stage = "planned";
    // Checkpoints from before action records still hold unaccepted inputs; nothing of this attempt has committed yet.
    this.#save(undefined, this.#runtimeVersion === 1 && mode === "play" ? (record) => {
      for (const [playerId, text] of journal.inputs) this.#acceptAction(record, replay(this.#store.read()), playerId, text);
    } : undefined);
    const tracer = this.#model.observability;
    const traceInput = () => ({
      turn: journal.turn,
      inputs: [...journal.inputs.map(([playerId, text]) => ({ playerId, text })),
        ...(journal.inboxInputs ?? []).map(({ playerId, text }) => ({ playerId, text }))],
    });
    const run = this.#runtimeVersion === 2
      ? (tracer ? tracer.turn(this.id, traceInput(), () => this.#playRuntime2(journal)) : this.#playRuntime2(journal))
      : mode === "play"
        ? this.#play(journal)
        : this.#resolveActions(journal).then(() => this.#advanceCombat(mode === "retryFromCanon")).then(() => "done" as const);
    this.#work = run.then((outcome) => {
      if (outcome === "held") {
        this.#phase = "waiting";
        journal.held = true;
        this.#arm(journal.deadline ?? undefined, this.#burstCloseAt(journal.eligible, Date.now()));
        this.#save();
        this.#journal = undefined;
        this.audit({ event: "turn_held", gameId: this.id, turn: journal.turn, ...journal.holdReasons?.at(-1) });
        this.#chimeIn();
        return;
      }
      if (outcome === "reopened") {
        this.#phase = "waiting";
        journal.stage = "collected";
        journal.inboxInputs = undefined;
        journal.replans = (journal.replans ?? 0) + 1;
        journal.readyAt = this.#burstCloseAt(journal.eligible, Date.now());
        this.#arm(journal.deadline ?? undefined, journal.readyAt);
        this.#save();
        this.audit({ event: "turn_reopened", gameId: this.id, turn: journal.turn });
        return;
      }
      if (outcome === "awaiting_roll") {
        journal.passed = [...new Set([...journal.passed ?? [], ...this.#passed])];
        this.#pending.clear();
        this.#passed.clear();
        journal.inputs = [];
        this.#phase = "waiting";
        this.#arm();
        this.#publishRecaps(journal);
        return;
      }
      if (this.#runtimeVersion === 2) {
        const afterState = replay(this.#store.read());
        const results = journal.planResults ?? [];
        const cancelled = new Set(results.filter(({ rollCancelled }) => rollCancelled).map(({ actor }) => actor));
        const applied = new Set(results.filter(({ status }) => status === "applied").map(({ actor }) => actor));
        const toSettle = [...afterState.party.keys()].flatMap((playerId) => {
          const open = openAction(afterState, playerId);
          return open && !openRoll(afterState, playerId) ? [{ actionId: open.actionId, playerId }] : [];
        });
        this.#settle(toSettle, (actionId, playerId) => {
          if (journal.plannerFallback) return { type: "reject_action", actionId, reason: "turn_advanced" };
          if (cancelled.has(playerId) && !applied.has(playerId)) return { type: "reject_action", actionId, reason: "roll_cancelled" };
          return { type: "resolve_action", actionId };
        });
      }
      journal.stage = "committed";
      journal.pendingRollIds = this.#view().pendingRolls.map(({ rollId }) => rollId);
      this.#save();
      this.audit({ event: "turn_stage", gameId: this.id, turn: this.#turn, stage: journal.stage });
      this.#closeTurn();
    }, (error: unknown) => {
      this.#auditTurnError(error);
      // After recorded results, retry resumes from canon: only accepted actions without a terminal record run again.
      this.#retryFromCanon = mode !== "play" || this.#store.read().at(-1)?.seq !== startSeq
        || this.#entries.length !== startCursor || journal.entries.length > 0;
      const selfPaused = error instanceof NarrationUnavailableError;
      if (!selfPaused) this.#say("table", this.#retryFromCanon
        ? "No se pudo completar el turno. Podés reintentar desde el último estado registrado, sin repetir acciones."
        : "No se pudo completar el turno. Las acciones recibidas siguen guardadas para reintentar.");
      this.#phase = "retryable";
      if (selfPaused) this.#setPaused(true, "narration", false);
      this.#publishRecaps(journal);
    });
  }

  /** System 1: after a burst the Brain let ride, the narrator may add a short public aside from the last cue sheet. */
  #chimeIn() {
    if (!this.#contextSystem.chimeInCues || this.#chimeInWork || this.#closing || this.host.pauseReason?.()) return;
    const heard = [...this.#entries].reverse().find(({ kind, recipients }) => kind === "dm" && !recipients);
    const fresh = this.#actions.slice(this.#chimedThrough).filter(({ afterNarration }) => afterNarration >= (heard?.cursor ?? 0));
    if (!fresh.length) return;
    const events = this.#store.read();
    const state = replay(events);
    const view = this.#view(events, state);
    if (view.combat.active) return;
    const knowledge = tableKnowledge(state, this.id, undefined, this.#entries);
    const forbidden = [...knowledge.withheldNames, ...knowledge.hiddenTerms, ...knowledge.withheldSceneNames, ...knowledge.privateNpcTerms];
    const isPublicText = (text: string) => knowledge.isPublicTranscriptText(text)
      && !forbidden.some((term) => mentionsTableTerm(text, term));
    const cues = this.#contextSystem.chimeInCues({ sessionId: this.id, state, knowledge, isPublicText });
    if (!cues) return;
    const names = new Map(view.party.map(({ id, name }) => [id, name]));
    this.#chimedThrough = this.#actions.length;
    const turn = this.#turn;
    const cursor = this.#entries.length;
    const heardThrough = this.#actions.length;
    this.#chimeInWork = narrateChimeIn(this.#model, {
      cues, isPublicText, lastNarration: heard?.text,
      talk: fresh.slice(-12).map(({ playerId, text }) => ({ speaker: names.get(playerId) ?? playerId, text })),
    }).then((result) => {
      const current = "text" in result && this.#turn === turn && this.#entries.length === cursor
        && this.#actions.length === heardThrough && this.#phase === "waiting"
        && this.#pausedAt === undefined && !this.#closing && !this.#view().combat.active;
      if (!current) {
        this.audit({ event: "chime_in", gameId: this.id, turn, dropped: "dropped" in result ? result.dropped : "stale" });
        return;
      }
      this.#say("dm", result.text, undefined, undefined, [], undefined, undefined, splitSpokenSegments([{ text: result.text }]));
      this.#save();
    }).catch((error: unknown) => {
      this.audit({ event: "chime_in", gameId: this.id, turn, dropped: "error", error: String(error) });
    }).finally(() => {
      this.#chimeInWork = undefined;
    });
  }

  #auditTurnError(error: unknown, recovered = false) {
    this.audit({
      event: "turn_error",
      gameId: this.id,
      turn: this.#turn,
      error: error instanceof Error ? error.message : String(error),
      ...(error instanceof TurnPlanRejectedError && { rejections: error.rejections }),
      ...(recovered && { recovered }),
    });
  }

  #closeTurn() {
    const journal = this.#journal!;
    const events = this.#store.read();
    const state = replay(events);
    const view = this.#view(events, state);
    const ending = this.#ending(view, true);
    if (this.#runtimeVersion === 2 && this.#inbox.length) {
      const beatEvents = events.filter(({ seq, sessionId }) => seq > journal.startSeq && sessionId === this.id);
      const sceneChanged = beatEvents.some(({ type }) => type === "scene_traveled" || type === "scene_entered");
      const combatBoundary = beatEvents.some(({ type }) => type === "combat_started" || type === "combat_ended");
      const eligible = new Set(view.party.filter(({ hp }) => hp > 0).map(({ id }) => id));
      const seen = new Set(journal.inboxInputs?.map(({ id }) => id));
      const chosen = journal.plan?.consumedInputIds;
      const priorInbox = this.#inbox;
      const late = priorInbox.filter(({ id }) => !seen.has(id));
      const newerSeats = new Set<string>();
      this.#inbox = [...this.#inbox].reverse().flatMap((message) => {
        if (!eligible.has(message.playerId)
          || ((sceneChanged || message.sceneId !== undefined) && message.sceneId !== view.sceneId)
          || (combatBoundary && (message.turn ?? journal.turn) <= journal.turn)) return [];
        const superseded = newerSeats.has(message.playerId);
        newerSeats.add(message.playerId);
        if (!seen.has(message.id)) return [message];
        if (superseded || message.carriedOver || chosen === undefined || chosen.includes(message.id)) return [];
        return [{ ...message, carriedOver: true }];
      }).reverse();
      const kept = new Set(this.#inbox.map(({ id }) => id));
      const disposed = new Set(journal.replyLedger?.map(({ messageId }) => messageId));
      this.#recordUnplannedReplies(journal, priorInbox.filter(({ id }) => !kept.has(id) && !disposed.has(id)));
      const dropped = view.party.filter(({ id }) => late.some((message) => message.playerId === id && !kept.has(message.id)))
        .map(({ name }) => name).join(", ");
      if (!ending && dropped) {
        this.#say("table", `Mensajes llegados después del cierre que ya no aplican tras el cambio de situación; repítanlos si siguen en pie: ${dropped}.`);
      }
    }
    if (ending) {
      if (!(this.#runtimeVersion === 2 && ending.kind === "dm" && journal.outcomeNarrated)) {
        this.#say(ending.kind, ending.text, undefined, undefined, [], undefined, undefined,
          ending.kind === "dm" ? splitSpokenSegments([{ text: ending.text }]) : undefined);
      }
      this.#phase = "finished";
    } else {
      this.#turn++;
      const hero = view.party.find(({ id }) => id === view.combat.currentActor);
      if (hero) {
        const continuing = journal.combatActor === hero.id && !events.some(({ type, seq, sessionId }) =>
          type === "turn_started" && seq > journal.startSeq && sessionId === this.id);
        const actionLeft = (state.sceneWorld?.actions.get(this.id)?.actions.get(hero.id)?.used ?? 0) === 0;
        const pending = this.#heldDeclarations.filter(({ intent }) => intent.actor === hero.id)
          .map(({ intent }) => `«${intent.span}»`).join("; ");
        if (!view.pendingRolls.some(({ playerId }) => playerId === hero.id)) {
          const prompt = pending
            ? `${hero.name}, quedó pendiente: ${pending}. Escribí «Confirmo» para intentarlo, o decí qué hacés en cambio.`
            : continuing
              ? `${hero.name}, seguís en el mismo turno de iniciativa.${actionLeft ? " Todavía te queda la acción." : ""}`
              : `¿Qué hacés, ${hero.name}?`;
          this.#say("dm", prompt, hero.id, undefined, [], undefined, undefined, splitSpokenSegments([{ text: prompt }]));
        }
        this.#arm();
      }
      this.#phase = "waiting";
    }
    this.#pending.clear();
    this.#passed.clear();
    if (this.#phase === "waiting" && !view.combat.active && this.#inbox.length) {
      for (const { playerId, text } of this.#inbox) this.#pending.set(playerId, text);
      this.#arm(undefined, this.#burstCloseAt(this.#eligible(view), Date.now()));
    } else this.#pacer.close();
    this.#retryFromCanon = false;
    journal.stage = "narrated";
    this.#publishRecaps(journal);
    this.#journal = undefined;
    this.#backupRound(journal.turn);
    if (this.#runtimeVersion === 2) {
      this.#commitSceneEdits();
      this.#scheduleContextSync(state);
    }
    if (this.finished) this.#closeFinishedGame();
    if (!this.#closing && this.#phase === "waiting"
      && this.#readyConditionalDeparture(events, state, true, { seq: journal.startSeq, turn: journal.turn })) this.#departWhenHeard();
  }

  /** A departure the last beat made ready waits, like a burst, until the table has heard that beat. */
  #departWhenHeard() {
    const view = this.#view();
    if (this.#runtimeVersion !== 2 || view.combat.active) {
      this.#resolve();
      return;
    }
    const now = Date.now();
    this.#pacer.hold(now);
    this.#arm(this.#deadline ?? undefined, this.#burstCloseAt(this.#eligible(view), now));
  }

  #backupRound(turn: number) {
    if (!this.host.checkpointsDir) return;
    let temp: string | undefined;
    try {
      const dir = join(this.host.checkpointsDir, this.id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      temp = mkdtempSync(join(dir, ".round-"));
      const file = join(temp, "canon.sqlite");
      this.#db.prepare("VACUUM INTO ?").run(file);
      chmodSync(file, 0o600);
      renameSync(file, join(dir, `round-${turn}.sqlite`));
      this.audit({ event: "round_checkpoint", gameId: this.id, turn });
    } catch (error) {
      this.audit({ event: "checkpoint_error", gameId: this.id, turn, error: String(error) });
    } finally {
      if (temp) rmSync(temp, { recursive: true, force: true });
    }
  }

  #publishRecaps(journal: Journal) {
    const entries = journal.entries.splice(0);
    this.#entries.push(...entries);
    if (entries.some(voiced)) this.#pacer.narrated(Date.now());
    journal.recapCursor = this.#entries.length;
    this.#save();
    for (const entry of entries) this.#auditNarration(entry);
  }

  #ending({ party, sceneId, locationId, locations, npcs }:
    Pick<ReturnType<MultiplayerGame["state"]>, "party" | "sceneId" | "locationId" | "locations" | "npcs">,
    narrateOutcomes = false): Pick<Entry, "kind" | "text"> | undefined {
    if (!party.some(({ hp }) => hp > 0)) return { kind: "table", text: "El grupo quedó fuera de combate." };
    if (this.#runtimeVersion === 2) {
      const events = this.#store.read();
      const state = replay(events);
      const scene = projectScene(state, this.id);
      if (scene?.terminal) {
        const closing = scene.sensoryFrame || "El grupo llegó al final de la aventura.";
        return { kind: "dm", text: [closing, ...adventureEnding(state, this.id, { events, verdict: false }) ?? []].join("\n\n") };
      }
      if (this.#idleCombatTurns >= party.length) return { kind: "table", text: "La partida terminó por inactividad en combate." };
      return undefined;
    }
    const beat = findBeat(this.#dm!.campaign, sceneId);
    if (beat?.terminal) {
      const relocatedThreat = beat.entryConditions.some((condition) => {
        if (typeof condition === "string") return false;
        const npc = npcs.find(({ id }) => id === condition.npcId);
        const authored = this.#dm!.campaign.npcs.find(({ id }) => id === condition.npcId);
        return npc?.appeared && !npc.alive && npc.locationId === locationId && authored?.locationId !== locationId;
      });
      const location = relocatedThreat && locations.find(({ id }) => id === locationId);
      const closing = location ? `El grupo vence en ${location.name}.`
        : beat.closingNarration ?? "El grupo llegó al final de la aventura.";
      const outcomes = narrateOutcomes ? describeVictoryOutcomes(this.#store.read(), this.id, sceneId) : [];
      return {
        kind: location || beat.closingNarration || outcomes.length ? "dm" : "table",
        text: [closing, outcomes.join(" ")].filter(Boolean).join("\n\n"),
      };
    }
    if (this.#idleCombatTurns >= party.length) return { kind: "table", text: "La partida terminó por inactividad en combate." };
  }

  async #narrate(turn: DmTurn, id: string, actions: readonly OutstandingAction[] = []) {
    const journal = this.#journal!;
    let step = journal.steps.find((step) => step.id === id);
    if (step?.complete) return;
    if (!step) {
      step = {
        id, expectedSeq: this.#store.read().at(-1)?.seq ?? 0, input: turn, complete: false,
        ...(actions.length && { actions: actions.map(({ actionId, playerId }) => ({ actionId, playerId })) }),
      };
      journal.steps.push(step);
      this.#save();
    }
    turn = step.input;
    const playerId = "playerId" in turn ? turn.playerId : undefined;
    let recapAnchor: number | undefined;
    const narration = await this.#dm!.turn({ ...turn, deferClosingNarration: true }, (call, result) => this.audit({
      event: "tool", gameId: this.id, turn: this.#turn, playerId, name: call.name,
      ok: result.ok, ...(result.ok && { seq: result.event?.seq }),
    }), (removed) => this.audit({ event: "narration_repair", gameId: this.id, turn: this.#turn, playerId, removed }),
    (seq) => { recapAnchor = seq; }, {
      turn: this.#turn, id, expectedSeq: step.expectedSeq, actions: step.actions,
      resumes: journal.steps.filter((other) => other !== step && !other.complete
        && other.actions?.some(({ actionId }) => step.actions?.some((action) => action.actionId === actionId)))
        .map((other) => other.id),
      settled: [...replay(this.#store.read()).actions.values()]
        .filter((action) => action.turn === this.#turn && action.status !== "accepted").map((action) => action.playerId),
    });
    if (narration) this.#say("dm", narration, playerId, recapAnchor, [], undefined, undefined, splitSpokenSegments([{ text: narration }]));
    step.complete = true;
    // Actions the step served without an effect of their own, such as talk or shared travel, end with the step.
    const state = replay(this.#store.read());
    this.#settle((step.actions ?? []).filter(({ actionId, playerId }) =>
      openAction(state, playerId)?.actionId === actionId && !openRoll(state, playerId)), (actionId) => ({ type: "resolve_action", actionId }));
    journal.pendingRollIds = this.#view().pendingRolls.map(({ rollId }) => rollId);
    this.#publishRecaps(journal);
  }

  #delivered() {
    return [...this.#entries, ...this.#journal?.entries ?? []].flatMap(({ motifs }) => motifs ?? []);
  }

  #contextTranscript(
    events: readonly CanonEvent[],
    state: Projection,
    table: TableView,
    knowledge = tableKnowledge(state, this.id),
  ): ContextTranscript {
    const visits = state.sceneWorld?.visits.get(this.id);
    const enteredAt = visits?.at(-1)?.entered.seq ?? 0;
    return {
      enteredAt,
      narration: this.#entries,
      players: this.#actions,
      rolls: this.#publicRollResults(events, 0, table, knowledge),
      names: new Map(table.party.map(({ id, name }) => [id, name])),
    };
  }

  #scheduleContextSync(state: Projection) {
    if (!this.#contextSystem.onTurnEnd) return;
    const readLatest = () => {
      const latestEvents = this.#store.read();
      const latestState = replay(latestEvents);
      const latestKnowledge = tableKnowledge(latestState, this.id);
      const latestTable = this.#view(latestEvents, latestState);
      return {
        state: latestState,
        events: latestEvents,
        transcript: this.#contextTranscript(latestEvents, latestState, latestTable, latestKnowledge),
        knowledge: latestKnowledge,
      };
    };
    const saveState = (nextState: unknown) => {
      this.#savedContextState = nextState;
      const path = this.#contextSystem.id === "default" ? "$.sceneCompaction" : "$.contextState";
      this.#db.prepare(`UPDATE hosted_game SET checkpoint = json_set(checkpoint, '${path}', json(?)) WHERE id = 1`)
        .run(JSON.stringify(nextState));
    };
    const events = this.#store.read();
    const knowledge = tableKnowledge(state, this.id);
    const table = this.#view(events, state);
    const onSyncError = (error: unknown) => {
      this.audit({
        event: "context_sync_failed",
        gameId: this.id,
        contextSystemId: this.#contextSystem.id,
        reason: error instanceof Error ? error.message : String(error),
      });
    };
    let work: Promise<void> | void;
    try {
      work = this.#contextSystem.onTurnEnd({
        sessionId: this.id,
        model: this.#model,
        state,
        events,
        transcript: this.#contextTranscript(events, state, table, knowledge),
        knowledge,
        readLatest,
        saveState,
        audit: (event) => this.audit(event),
        proposeSceneEdits: (commands) => {
          this.#sceneEdits.push(...commands);
          this.#commitSceneEdits();
        },
      });
    } catch (error) {
      onSyncError(error);
      return;
    }
    if (work instanceof Promise) {
      const tracked = work.catch(onSyncError).finally(() => {
        if (this.#contextSyncWork === tracked) this.#contextSyncWork = undefined;
      });
      this.#contextSyncWork = tracked;
    }
  }

  /** Commits the Storyteller's scene edits between turns, so a turn never sees the scene map change under it. */
  #commitSceneEdits() {
    if (this.#released || this.#pausedAt !== undefined || this.#phase !== "waiting" || this.#journal) return;
    for (const command of this.#sceneEdits.splice(0)) {
      const edit = { gameId: this.id, type: command.type, sceneId: command.type === "create_location" ? command.scene.sceneId : command.sceneId };
      try {
        this.#store.record(command, { sessionId: this.id, actor: "storyteller" });
        this.audit({ event: "scene_edit_committed", ...edit });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        this.audit({ event: "scene_edit_rejected", ...edit, reason: error.message });
      }
    }
  }

  #queuedSeats(journal: Journal) {
    const seen = new Set(journal.inboxInputs?.map(({ id }) => id));
    return [...new Set(this.#inbox.filter(({ id }) => !seen.has(id)).map(({ playerId }) => playerId))];
  }

  async #narrateOutcome(execution: PlanExecutionResult) {
    const journal = this.#journal!;
    if (journal.outcomeNarrated) return;
    if (!journal.narrationPending) {
      journal.narrationPending = execution;
      this.#save();
    }
    const events = this.#store.read();
    const state = replay(events);
    const table = this.#view(events, state);
    const visits = state.sceneWorld?.visits.get(this.id);
    const narrate = () => narrateTurnOutcome(this.#model, {
      state, events, sessionId: this.id, execution, delivered: this.#delivered(),
      plannerFallback: journal.plannerFallback,
      onRepetition: (repetition) => this.audit({ event: "repetition_guarded", gameId: this.id, turn: this.#turn, ...repetition }),
      transcript: this.#contextTranscript(events, state, table),
      contextSystem: this.#contextSystem,
      queuedSeats: this.#queuedSeats(journal),
      onAcceptedSpeech: (speech) => this.#prepareNarrationAudio(speech, state),
      priorRejections: journal.narrationRejections,
    });
    // On a live host, a round whose drafts were all rejected goes back to the Narrator once with the reasons; a second rejected round narrates the recap.
    let rejectedRounds = journal.narrationRejections?.length ? 1 : 0;
    let narration: Awaited<ReturnType<typeof narrateTurnOutcome>>;
    for (;;) {
      narration = await narrate();
      for (const review of narration.proseReviews ?? []) {
        this.audit({ event: "prose_gate", gameId: this.id, turn: this.#turn, ...review });
      }
      if (narration.proseGateOverride) {
        this.audit({ event: "prose_gate_overridden", gameId: this.id, turn: this.#turn, reasons: narration.proseReviews?.at(-1)?.hard });
      }
      if (!narration.fallback) break;
      this.audit({ event: "narration_fallback", gameId: this.id, turn: this.#turn, attempts: narration.fallbackReasons });
      const rejections = narration.fallbackReasons?.flatMap(({ stage, reasons }) =>
        stage === "validator" && reasons?.length ? [reasons.join("; ")] : []) ?? [];
      if (rejections.length) {
        journal.narrationRejections = [...journal.narrationRejections ?? [], ...rejections];
        this.#save();
      }
      if (!this.host.strictNarration) break;
      const rejected = Boolean(narration.fallbackReasons?.length) && narration.fallbackReasons!.every(({ stage }) => stage !== "provider");
      if (!rejected) throw new NarrationUnavailableError("El narrador no entregó un relato válido; la mesa queda en pausa.");
      if (++rejectedRounds > 1) {
        this.audit({ event: "narration_recap_published", gameId: this.id, turn: this.#turn });
        break;
      }
    }
    const exit = visits?.at(-1)?.exited ?? visits?.at(-2)?.exited;
    const compactionSeq = exit && exit.seq > journal.startSeq ? exit.seq - 1 : undefined;
    if (narration.text) {
      this.#say("dm", narration.text, undefined, undefined, narration.motifIds, undefined, compactionSeq,
        narration.speech ?? splitSpokenSegments([{ text: narration.text }]));
    }
    if (narration.clarification) {
      this.#say("clarification", narration.clarification);
      journal.clarificationReadings = narration.clarificationReadings;
    }
    for (const { seat, text } of narration.privateQueries ?? []) this.#say("table", text, undefined, undefined, [], [seat]);
    for (const { seat, text } of narration.combatGuidance ?? []) this.#say("table", text, undefined, undefined, [], [seat]);
    for (const { text, recipients } of narration.privatePayoffs ?? []) this.#say("dm", text, undefined, undefined, [], recipients);
    journal.replyLedger = [...journal.replyLedger ?? [], ...turnReplyLedger(execution, events, narration.answeredReplyIds)];
    journal.outcomeNarrated = true;
    journal.narrationPending = undefined;
    journal.narrationRejections = undefined;
  }

  #recordUnplannedReplies(journal: Journal, messages: readonly InboxMessage[]) {
    if (!messages.length) return;
    journal.replyLedger = [...journal.replyLedger ?? [], ...messages.map(({ id, playerId: seat, text, turn }) =>
      messageReply(turn ?? journal.turn, 0, { id, seat, text }, text, "held"))];
  }

  /** Recaps visible canon once per canon head when a runtime-2 table resumes between turns. */
  #recap() {
    const events = this.#store.read();
    const state = replay(events);
    if (state.sessions.get(this.id)?.combat) return;
    const marker = `recap:${events.at(-1)?.seq ?? 0}`;
    if (this.#delivered().includes(marker)) return;
    const recap = sessionRecap(events, state, this.id, this.#entries);
    if (!recap) return;
    this.#say("dm", recap, undefined, undefined, [marker], undefined, undefined, splitSpokenSegments([{ text: recap }]));
    this.#save();
  }

  async #playRuntime2(journal: Journal): Promise<"done" | "awaiting_roll" | "held" | "reopened"> {
    if (journal.narrationPending) {
      await this.#narrateOutcome(journal.narrationPending);
      this.#publishRecaps(journal);
      return "done";
    }
    const events = this.#store.read();
    const state = replay(events);
    const view = this.#view(events, state);
    if (this.#ending(view)) return "done";

    if (journal.suspendedRollId && journal.plan) {
      const pending = state.rolls.get(journal.suspendedRollId);
      const reply = pending ? journal.inputs.find(([playerId]) => playerId === pending.request.roller)?.[1] : undefined;
      if (!pending || pending.status === "consumed") {
        journal.suspendedRollId = undefined;
      } else {
        const expired = pending.status === "pending" && reply === undefined;
        if (expired) this.#say("table", "Se agotó el tiempo para responder la tirada pendiente.", pending.request.roller);
        let parsedAnswer: ReturnType<typeof parseRollAnswer> | undefined;
        if (pending.status === "pending" && reply !== undefined) {
          const rawAnswer = reply.replace(/^\/tirar\s*/i, "").trim();
          parsedAnswer = rawAnswer ? parseRollAnswer(pending.request, rawAnswer) : undefined;
          if (parsedAnswer && "problem" in parsedAnswer) {
            throw new Error(`Tirada inválida: ${parsedAnswer.problem}`);
          }
        }
        const execution = this.#executePlan(journal, journal.plan, {
          rollId: journal.suspendedRollId,
          ...((expired || pending.status === "cancelled") && { cancel: true }),
          ...(parsedAnswer !== undefined && !("problem" in parsedAnswer) && { answer: parsedAnswer.answer }),
        });
        journal.pendingRollIds = this.#view().pendingRolls.map(({ rollId }) => rollId);
        if (execution.pendingRoll) {
          return this.#awaitRoll(journal, execution.pendingRoll);
        }
        journal.suspendedRollId = undefined;
        await this.#narrateOutcome({ ...execution, directorSeqs: this.#completeExplorationTurn(journal, execution) });
        this.#publishRecaps(journal);
        return "done";
      }
    }

    if (view.combat.active && view.combat.currentActor && !journal.inboxInputs?.length) {
      // The seat this turn was opened for; after a restart mid-handoff the engine may already be on the next actor.
      const id = journal.eligible.length === 1 ? journal.eligible[0] : view.combat.currentActor;
      const text = journal.inputs.find(([playerId]) => playerId === id)?.[1];
      const passed = this.#passed.has(id);
      this.#idleCombatTurns = text || passed ? 0 : this.#idleCombatTurns + 1;
      if (!text) {
        this.#say("table", passed ? "El jugador pasó su turno." : "Se agotó el tiempo de este turno.", id);
        if (this.#idleCombatTurns >= view.party.length) return "done";
        const open = openRoll(state, id);
        if (open) this.#store.record({ type: "cancel_roll", rollId: open[0] }, this.#context);
        const table = systemTable(state.run.ruleset);
        const record: CombatRecorder = (command, key) => this.#store.record(command, this.#context, undefined, {
          id: JSON.stringify(["turn", this.#turn, "combat", key]),
          expectedSeq: this.#store.read().at(-1)?.seq ?? 0,
          step: { turn: this.#turn, id: "combat" },
        });
        const read = () => replay(this.#store.read());
        if (view.combat.currentActor === id) record({ type: "next_turn" }, `pass-${read().seq}`);
        if (this.#heldDeclarations.length) {
          journal.plan ??= { runId: this.id, turn: this.#turn, sequence: read().seq, inputs: [], intents: [] };
          const execution = this.#executePlan(journal, journal.plan);
          if (execution.pendingRoll) {
            return this.#awaitRoll(journal, execution.pendingRoll);
          }
          await this.#narrateOutcome(execution);
          return "done";
        }
        const combatSeqs = (table ? advanceSystemCombat(read, this.id, record) : advanceCombat(read, this.id, record)).map(({ seq }) => seq);
        if (combatSeqs.length) {
          await this.#narrateOutcome({
            plan: { runId: this.id, turn: this.#turn, sequence: read().seq, inputs: [], intents: [] },
            results: [], committedSeqs: combatSeqs, combatSeqs,
          });
        }
        return "done";
      }
    } else {
      this.#idleCombatTurns = 0;
    }

    const inputs = [
      ...journal.inputs.map(([seat, text]) => ({ seat, text })),
      ...(journal.inboxInputs ?? []).map(({ id, playerId: seat, text, carriedOver }) => ({
        id, seat, text, ...(carriedOver && { carriedOver }),
      })),
    ];
    const standing = this.#readyConditionalDeparture(events, state, !inputs.length);
    const mustAdvance = Boolean(journal.timedOut || view.combat.active || standing);
    if (!inputs.length && !standing) return "done";

    let plan = journal.plan;
    if (!plan) {
      const previous = this.#previousTurn();
      const departure = this.#departureContext(state, previous);
      const emptyPlan = { runId: this.id, turn: this.#turn, sequence: state.seq, inputs, intents: [], ...departure };
      const confirmation = this.#heldConfirmation(journal, inputs);
      const replans = journal.replans ?? 0;
      try {
        const planned = !inputs.length || confirmation
          ? { ...emptyPlan, ...(confirmation && { messageReplies: inputs.map((input, i) =>
            messageReply(this.#turn, i, input, input.text, "intent")) }) }
          : await this.#reopenable(journal, view, planTurn(this.#model, {
          runId: this.id,
          turn: this.#turn,
          sessionId: this.id,
          state,
          events,
          inputs,
          mustAdvance,
          canShowAssets: this.host.canShowAssets,
          owedReplies: this.#owedReplies(),
          onCritique: (critique) => {
            if ((journal.replans ?? 0) === replans) this.audit({ event: "plan_critique", gameId: this.id, turn: this.#turn, ...critique });
          },
          ...departure,
          clarification: previous?.outcomeNarrated && previous.plan
            ? pendingClarification(previous.plan, previous.clarificationReadings) : undefined,
          contextSystem: this.#contextSystem,
          transcript: this.#contextTranscript(events, state, view),
        }));
        if (!planned) return "reopened";
        plan = planned;
      } catch (error) {
        if (!(error instanceof TurnPlanRejectedError)) throw error;
        this.#auditTurnError(error, true);
        journal.plannerFallback = true;
        plan = { ...emptyPlan, dispositions: holdUnresolvedInputs(inputs), messageReplies: inputs.map((input, i) =>
          messageReply(this.#turn, i, input, input.text, "held")) };
      }
      this.#contextSystem.onPlan?.(plan);
    }
    if (journal.inboxInputs?.length) {
      const { consumedInputIds, decision } = plan;
      const emptySelection = consumedInputIds?.length === 0;
      if (!mustAdvance && !journal.inputs.length && (decision === "wait" || emptySelection)) {
        (journal.holdReasons ??= []).push({ decision, consumedInputIds });
        return "held";
      }
      if (emptySelection && mustAdvance) {
        plan.inputs = [];
        plan.intents = [];
        plan.dispositions = [];
        plan.messageReplies = [];
        plan.clarification = undefined;
      } else if (consumedInputIds !== undefined) {
        const consumed = new Set(consumedInputIds);
        plan.inputs = plan.inputs.filter(({ id }) => id === undefined || consumed.has(id));
      }
    }
    if (!journal.plan) {
      journal.plan = plan;
      journal.stage = "planned";
      this.#save(undefined, journal.inboxInputs?.length ? (record) => {
        for (const { seat, text } of plan.inputs) this.#acceptAction(record, replay(this.#store.read()), seat, text);
      } : undefined);
      this.audit({
        event: "turn_plan",
        gameId: this.id,
        turn: this.#turn,
        intents: plan.intents.map(({ id, kind, actor }) => ({ id, kind, actor })),
      });
    }

    const execution = this.#executePlan(journal, plan);
    journal.pendingRollIds = this.#view().pendingRolls.map(({ rollId }) => rollId);

    if (execution.pendingRoll) {
      return this.#awaitRoll(journal, execution.pendingRoll);
    }

    await this.#narrateOutcome({ ...execution, directorSeqs: this.#completeExplorationTurn(journal, execution) });
    this.#publishRecaps(journal);
    return "done";
  }

  #awaitRoll(journal: Journal, { rollId, playerId, prompt }: NonNullable<PlanExecutionResult["pendingRoll"]>) {
    journal.suspendedRollId = rollId;
    journal.eligible = [playerId];
    this.#say("dm", prompt, playerId, undefined, [], undefined, undefined, splitSpokenSegments([{ text: prompt }]));
    return "awaiting_roll" as const;
  }

  #previousTurn(skipEmptyExploration = false): Journal | undefined {
    const lookup = this.#db.prepare("SELECT journal FROM turn_journal WHERE turn = ?");
    for (let turn = this.#turn - 1; turn > 0; turn--) {
      const row = lookup.get(turn);
      if (!row) return undefined;
      const previous = JSON.parse(String(row.journal)) as Journal;
      if (previous.plannerFallback) continue;
      if (skipEmptyExploration && !previous.plan && !previous.combatActor) continue;
      if (!(previous.inboxInputs?.length && previous.plan?.consumedInputIds?.length === 0 && !previous.plan.inputs.length)) {
        return previous;
      }
    }
    return undefined;
  }

  #departureContext(state: Projection, previous = this.#previousTurn()) {
    const journal = previous && !previous.plan && !previous.combatActor ? this.#previousTurn(true) : previous;
    const plan = journal?.plan;
    const results = journal?.planResults ?? [];
    return {
      heldDepartures: plan ? heldDepartures(plan, results, state, this.id) : [],
      stayVetoes: plan ? departureStayVetoes(plan, results, state, this.id) : [],
    };
  }

  #pendingDeparturePlans(events: readonly CanonEvent[], state: Projection): DeparturePlan[] {
    if (this.#runtimeVersion !== 2 || state.sessions.get(this.id)?.combat) return [];
    const entered = state.sceneWorld?.visits.get(this.id)?.at(-1)?.entered.seq ?? 0;
    const boundary = events.filter((event) => event.sessionId === this.id
      && (event.type === "combat_started" || event.type === "combat_ended")).at(-1)?.seq ?? 0;
    const journals = this.#db.prepare("SELECT journal FROM turn_journal WHERE turn < ? ORDER BY turn DESC");
    const plans: DeparturePlan[] = [];
    for (const row of journals.iterate(this.#turn)) {
      const previous = JSON.parse(String(row.journal)) as Journal;
      if (previous.startSeq < Math.max(entered, boundary)) break;
      const plan = previous.plan;
      if (!plan || previous.plannerFallback) continue;
      if (plan.intents.some(({ kind }) => kind === "stay")
        || previous.planResults?.some(({ kind, status }) => kind === "travel" && status === "applied")) break;
      if (!plan.clarification && previous.planResults) plans.push({ plan, results: previous.planResults });
    }
    return plans.reverse();
  }

  #readyConditionalDeparture(events = this.#store.read(), state = replay(events), automatic = false, since?: { seq: number; turn: number },
    plans = this.#pendingDeparturePlans(events, state)) {
    let departures = completedConditionalDepartures(state, events, this.id, plans, since);
    if (automatic && departures.length) {
      const { heldDepartures, stayVetoes } = this.#departureContext(state);
      departures = departures.filter(({ routeId }) => !heldDepartures.some((held) => held.routeId === routeId && held.vetoIds?.length)
        && !stayVetoes.some(({ agreedRouteIds }) => !routeId || !agreedRouteIds.includes(routeId)));
    }
    if (departures.length) return { departures, inputs: plans.flatMap(({ plan }) => plan.inputs) };
  }

  /**
   * Commits the plan's effects together with their results, so a turn resumed after a crash reuses those results
   * instead of judging the same intents again against the canon they already changed.
   */
  #executePlan(journal: Journal, plan: TurnPlan, resumedRoll?: { rollId: string; answer?: RollAnswer; cancel?: true }): PlanExecutionResult {
    let execution!: PlanExecutionResult;
    const priorHeld = this.#heldDeclarations;
    try {
      this.#save(undefined, (record) => {
        if (resumedRoll?.cancel) {
          const { rollId } = resumedRoll;
          const roll = replay(this.#store.read()).rolls.get(rollId);
          if (roll?.status === "pending") record({ type: "cancel_roll", rollId }, this.#context);
        }
        const events = this.#store.read();
        const state = replay(events);
        const pendingDepartures = this.#pendingDeparturePlans(events, state);
        const standing = this.#readyConditionalDeparture(events, state, false, undefined, pendingDepartures);
        let carriedTripTime;
        if (standing && !plan.intents.some(({ kind }) => kind === "stay")) {
          const carry = standing.departures.filter(({ actor }) => !plan.inputs.some(({ seat }) => seat === actor));
          if (carry.length) {
            const inputs = carry.flatMap(({ actor, span }) => standing.inputs.some(({ seat, text }) => seat === actor && text.includes(span))
              ? [{ seat: actor, text: span, carriedOver: true }] : []);
            carriedTripTime = heldTripTime(state, this.id, pendingDepartures, carry);
            plan = { ...plan, inputs: [...plan.inputs, ...inputs], intents: [...plan.intents, ...carry] };
          }
        }
        execution = commitTurnPlan(plan, { read: () => this.#store.read(), record,
          committedCommand: (sessionId, id) => this.#store.committedCommand(sessionId, id),
        }, this.#context, {
          manualRolls: this.#settings.manualRolls,
          stepId: "plan",
          existingResults: structuredClone(journal.planResults ?? []),
          heldDeclarations: this.#heldDeclarations,
          waitForHeldConfirmation: true,
          confirmHeld: this.#heldConfirmation(journal, plan.inputs),
          pendingDepartures,
          rulesShelf: this.#rulesShelf,
          ...(carriedTripTime && { carriedTripTime }),
          ...(resumedRoll && { resumedRoll }),
        });
        if (this.host.terminalReward) {
          const events = this.#store.read();
          const commands = terminalRewardCommands(this.host.terminalReward, replay(events), this.id, events, journal.startSeq);
          for (const command of commands) execution.committedSeqs.push(record(command, this.#context).seq);
        }
        journal.planResults = execution.results;
        if (execution.heldDeclarations) this.#heldDeclarations = execution.heldDeclarations;
      });
    } catch (error) {
      this.#heldDeclarations = priorHeld;
      throw error;
    }
    if (execution.pendingRoll) return execution;
    // A restart after the roll request committed finds its intent already awaiting that roll.
    const waiting = execution.results.find(({ status, rollId }) => status === "awaiting_roll" && rollId);
    if (!waiting) return execution;
    const events = this.#store.read();
    const state = replay(events);
    const request = state.rolls.get(waiting.rollId!)?.status === "pending"
      && events.find((event): event is Extract<CanonEvent, { type: "roll_requested" }> =>
        event.type === "roll_requested" && event.payload.rollId === waiting.rollId);
    if (!request) return execution;
    return { ...execution, pendingRoll: pendingRollFor(state, this.id, request, waiting.intentId) };
  }

  /**
   * Outside combat nothing is committed while the Brain plans, so a message arriving meanwhile reopens the burst
   * (resolving to `undefined`) instead of missing the beat, at most `tablePacing.maxReplans` times per beat.
   */
  #reopenable(journal: Journal, view: TableView, planning: Promise<TurnPlan>): Promise<TurnPlan | undefined> {
    if (view.combat.active || !journal.inboxInputs?.length || journal.inputs.length || journal.suspendedRollId
      || (journal.replans ?? 0) >= tablePacing.maxReplans) return planning;
    const until = Date.now() + tablePacing.replanWindowMs;
    return new Promise<TurnPlan | undefined>((resolve, reject) => {
      this.#replan = () => { if (Date.now() < until) resolve(undefined); };
      planning.then(resolve, reject);
    }).finally(() => { this.#replan = undefined; });
  }

  #heldConfirmation(journal: Journal, inputs: TurnPlan["inputs"]) {
    const actor = journal.combatActor;
    return actor && inputs.length === 1 && inputs[0].seat === actor && /^confirmo[.!]?$/iu.test(inputs[0].text.trim())
      && this.#heldDeclarations.some(({ intent }) => intent.actor === actor) ? actor : undefined;
  }

  /** Closes a resolved exploration turn with the Director, which commits authored pressure once the scene stalls. */
  #completeExplorationTurn(journal: Journal, execution: PlanExecutionResult): number[] {
    const state = replay(this.#store.read());
    const session = state.sessions.get(this.id);
    const sceneId = session?.sceneId;
    const scene = sceneId ? state.sceneWorld?.scenes.get(sceneId) : undefined;
    if (!sceneId || !scene || scene.definition.terminal || session.combat) return [];
    if (this.#store.read().some((event) => event.seq > journal.startSeq && event.sessionId === this.id
      && event.type === "combat_ended")) return [];
    // An arrival turn is not a stalled turn in the destination: its count starts with the next turn there.
    if ((state.sceneWorld?.visits.get(this.id)?.at(-1)?.entered.seq ?? 0) > journal.startSeq) return [];
    const seatIds = spotlightSeats(state, this.id);
    if (!seatIds.length) return [];
    const rollForfeited = execution.results.some(({ rollCancelled }) => rollCancelled);
    const actedIds = [...new Set(execution.results
      .filter(({ kind, status }) => kind !== "query" && kind !== "scene_question"
        && (rollForfeited ? status === "applied" : status !== "not_chosen")).map(({ actor }) => actor))]
      .filter((id) => seatIds.includes(id));
    if (rollForfeited && !actedIds.length) return [];
    const passedIds = seatIds.filter((id) => (this.#passed.has(id) || journal.passed?.includes(id)) && !actedIds.includes(id));
    const event = this.#store.record(
      { type: "complete_exploration_turn", sceneId, turn: this.#turn, seatIds, actedIds, passedIds },
      this.#context, undefined, { id: JSON.stringify(["turn", this.#turn, "director"]), step: { turn: this.#turn, id: "director" } },
    );
    return [event.seq];
  }

  async #play(journal: Journal): Promise<"done" | "awaiting_roll"> {
    const { combat, party } = this.#view();
    if (combat.active && combat.currentActor) {
      const id = combat.currentActor;
      const text = journal.inputs.find(([playerId]) => playerId === id)?.[1];
      const passed = this.#passed.has(id);
      this.#idleCombatTurns = text || passed ? 0 : this.#idleCombatTurns + 1;
      if (text) await this.#resolveActions(journal);
      else {
        this.#say("table", passed ? "El jugador pasó su turno." : "Se agotó el tiempo de este turno.", id);
        if (this.#idleCombatTurns >= party.length) return "done";
        const open = openRoll(replay(this.#store.read()), id);
        this.#store.transaction((record) => {
          let index = 0;
          let expectedSeq = journal.startSeq;
          const apply: Parameters<typeof resolveD20Tool>[6] = (command) => {
            const event = record(command, this.#dm!.context, undefined, {
              id: JSON.stringify(["turn", this.#turn, "timeout", index++]), expectedSeq,
              step: { turn: this.#turn, id: "timeout" },
            });
            expectedSeq = event.seq;
            return event;
          };
          if (open) {
            apply({ type: "cancel_roll", rollId: open[0] });
            const action = openAction(replay(this.#store.read()), id);
            if (action) apply({ type: "reject_action", actionId: action.actionId, reason: "roll_cancelled" });
          }
          const events = this.#store.read();
          resolveD20Tool("next_turn", {}, events, replay(events), this.#dm!.campaign, this.id, apply);
        });
      }
    } else {
      this.#idleCombatTurns = 0;
      await this.#resolveActions(journal);
    }
    await this.#advanceCombat();
    return "done";
  }

  /** Runs the turn's outstanding accepted actions in submission order; terminal ones are never run again. */
  async #resolveActions(journal: Journal) {
    const work = this.#outstanding(journal);
    if (!work.length) return;
    const view = this.#view();
    if (this.#ending(view)) {
      this.#settle(work, (actionId) => ({ type: "reject_action", actionId, reason: "adventure_ended" }));
      return;
    }
    // A regenerated draft need not match the failed one, so it runs as a new step from the current canon head;
    // while it repeats the commands the failed step committed, in order, each returns that effect instead of applying again.
    const id = `players:${this.#store.read().at(-1)?.seq ?? 0}`;
    const { combat } = view;
    // Until the opening round finishes there is no current actor: its declarations still belong to that shared round.
    if (!combat.active || !combat.currentActor) {
      await this.#narrate({ actions: work.map(({ playerId, text }) => ({ playerId, text })) }, id, work);
      return;
    }
    const current = work.filter(({ playerId }) => playerId === combat.currentActor);
    this.#settle(work.filter((action) => !current.includes(action)),
      (actionId) => ({ type: "reject_action", actionId, reason: "turn_advanced" }));
    for (const { playerId, text } of current) {
      await this.#narrate({ playerId, text, mode: "combate", autoAdvanceCombat: true, manualRolls: this.#settings.manualRolls }, id, current);
    }
  }

  async #advanceCombat(retryOpening = false) {
    if (this.#runtimeVersion === 2) return;
    if (retryOpening) {
      const events = this.#store.read();
      const state = replay(events);
      const view = this.#view(events, state);
      if (!this.#ending(view) && view.combat.active && view.combat.currentActor === null) {
        const expectedSeq = events.at(-1)?.seq ?? 0;
        this.#store.transaction((record) => {
          let index = 0;
          let previousSeq = expectedSeq;
          resolveD20Tool("next_turn", {}, events, state, this.#dm!.campaign, this.id, (command) => {
            const event = record(command, this.#dm!.context, undefined, {
              id: JSON.stringify(["turn", this.#turn, "retry-opening", index++]),
              expectedSeq: previousSeq,
              step: { turn: this.#turn, id: "retry-opening" },
            });
            previousSeq = event.seq;
            return event;
          });
        });
      }
    }
    for (let step = 0; ; step++) {
      const view = this.#view();
      if (this.#ending(view)) return;
      const { combat: next, party: heroes } = view;
      const id = next.currentActor;
      const monster = next.monsters.find((entry) => entry.id === id);
      const hero = heroes.find((entry) => entry.id === id);
      if (!id || (!monster && !(hero && "caido" in hero && hero.caido) && (next.actionsRemaining > 0 || next.actionSpentHelping))) break;
      if (step >= next.initiative.length) throw new Error("No player can act");
      await this.#narrate({
        playerId: id, mode: "combate", autoAdvanceCombat: true,
        text: monster
          ? "Dirigí solo el turno del monstruo actual con las herramientas. Si no hay objetivo a alcance, acercate a un héroe en pie usando su targetId."
          : "Este héroe no puede actuar. Narrá solo el resultado confirmado y pasá el turno.",
      }, `combat:${this.#store.read().at(-1)?.seq ?? 0}`);
    }
  }
}
