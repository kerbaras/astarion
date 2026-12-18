import type { CanonEvent, Projection, SceneEditCommand } from "@astarion/engine";
import type { DmModel, Message, Tool } from "./model.js";
import type { RulesSearch } from "./rules-index.js";
import { buildNarrationContext, compactScene, safeSummary } from "./narration-context.js";
import type { NarrationContext, NarrationTranscript, SceneCompaction } from "./narration-context.js";
import type { SceneOutcome } from "./scene-outcome.js";
import { tableKnowledge } from "./table-knowledge.js";
import { gmNotesLookupTool } from "./world-lore.js";
import type { OwedReply, PlanContext, TurnPlan } from "./turn-plan.js";

export { buildNarrationContext, compactScene, safeSummary, tableKnowledge };
export type { NarrationContext, NarrationTranscript, SceneCompaction };
export { createGmStorytellerContextSystem } from "./gm-storyteller-context.js";
export { createGameMasterContextSystem } from "./game-master.js";
export { createLongQdrantGameMasterContextSystem } from "./gm-long-qdrant.js";
export { withCartographer } from "./cartographer.js";
export type { CartographerAlert, EntitySighting, MapLeg, MapRoute, RoutePlan } from "./cartographer.js";
export { withRulekeeper } from "./rulekeeper.js";
export type { RuleEntry, RuleEntryKind, RulekeeperRuling } from "./rulekeeper.js";
export type {
  CueSheet,
  FrustrationLevel,
  GatedCue,
  GmBrief,
  NarratorBrief,
  StorytellerState,
} from "./gm-storyteller-context.js";

export type TableKnowledge = ReturnType<typeof tableKnowledge>;

export type ContextNarrationEntry = {
  cursor: number;
  seq?: number;
  compactionSeq?: number;
  turn?: number;
  kind?: "dm" | "table";
  clarification?: true;
  text: string;
  recipients?: readonly string[];
};

export type ContextPlayerEntry = {
  afterNarration: number;
  afterRoll: number;
  playerId: string;
  text: string;
};

export type ContextRollEntry = {
  seq: number;
  text: string;
};

export type ContextTranscript = {
  enteredAt: number;
  narration: readonly ContextNarrationEntry[];
  players: readonly ContextPlayerEntry[];
  rolls: readonly ContextRollEntry[];
  names: ReadonlyMap<string, string>;
  publishedSummary?: string;
};

export type ContextTool = {
  tool: Tool;
  execute: (args: unknown) => Promise<object> | object;
};

export type ContextBundle = {
  messages?: readonly Message[];
  systemAddendum?: string;
  tools?: readonly ContextTool[];
  maxToolRounds?: number;
  /** Offers the Brain `narratorCue` in submit_turn_plan; the arm reads it back through `onPlan`. */
  narratorCue?: boolean;
};

export type BrainContextRequest = {
  sessionId: string;
  turn: number;
  state: Projection;
  events: readonly CanonEvent[];
  inputs: readonly TurnPlan["inputs"][number][];
  planContext: PlanContext;
  transcript?: ContextTranscript;
  knowledge: TableKnowledge;
  /** Player asks the reply ledger still holds from earlier beats. */
  owedReplies?: readonly OwedReply[];
};

export type NarratorContextRequest = {
  sessionId: string;
  turn: number;
  state: Projection;
  events: readonly CanonEvent[];
  outcome: SceneOutcome;
  transcript?: ContextTranscript;
  knowledge: TableKnowledge;
  isPublicText: (text: string) => boolean;
};

/** Public material the narrator may use to chime in between slow cycles (System 1). Never gated cues. */
export type ChimeInCues = {
  freeCues: string[];
  storytellerDirection?: { storyBeat: string; callbacks: string[]; avoidRepeating: string[]; pacingNote: string };
};

export type ChimeInCueRequest = {
  sessionId: string;
  state: Projection;
  knowledge: TableKnowledge;
  isPublicText: (text: string) => boolean;
};

export type NarratorContextResult = ContextBundle & {
  narrationContext?: NarrationContext;
};

export type ContextSyncSnapshot = {
  state: Projection;
  events: readonly CanonEvent[];
  transcript: ContextTranscript;
  knowledge: TableKnowledge;
};

export type ContextSyncRequest = {
  sessionId: string;
  model: DmModel;
  state: Projection;
  events: readonly CanonEvent[];
  transcript: ContextTranscript;
  knowledge: TableKnowledge;
  readLatest?: () => ContextSyncSnapshot;
  saveState?: (state: unknown) => void;
  audit?: (event: Record<string, unknown>) => void;
  /** Hands scene edits to the host, which commits them through the engine once no turn is in flight. */
  proposeSceneEdits?: (commands: readonly SceneEditCommand[]) => void;
};

export interface DmContextSystem {
  readonly id: string;
  buildBrainContext(request: BrainContextRequest): Promise<ContextBundle> | ContextBundle;
  buildNarratorContext(request: NarratorContextRequest): Promise<NarratorContextResult> | NarratorContextResult;
  /** The last cycle's public cues for a narrator chime-in, or undefined when this arm has none. */
  chimeInCues?(request: ChimeInCueRequest): ChimeInCues | undefined;
  /** The Brain's plan for a beat, held or advanced, before the engine commits it. */
  onPlan?(plan: TurnPlan): void;
  onTurnEnd?(request: ContextSyncRequest): Promise<void> | void;
  exportState?(): unknown;
  close?(): Promise<void> | void;
}

export type DmContextSystemInit = {
  sessionId: string;
  model: DmModel;
  savedState?: unknown;
  /** How the Rulekeeper searches a system's rules text; keywords only when absent. */
  rulesSearch?: RulesSearch;
};

export type DmContextSystemFactory = (init: DmContextSystemInit) => DmContextSystem;
export type DmContextSystemOption = DmContextSystem | DmContextSystemFactory;

export const REDACTED_CANON_PLACEHOLDER = "[omitido]";

export function resolveContextSystem(
  option: DmContextSystemOption | undefined,
  init: DmContextSystemInit,
): DmContextSystem {
  if (!option) return createDefaultContextSystem(init);
  return typeof option === "function" ? option(init) : option;
}

/** Recursively scrubs any string failing `isPublicText` so hidden canon never leaks through context tools or payloads. */
export function sanitizePublicValue<T>(value: T, isPublicText: (text: string) => boolean): T {
  if (typeof value === "string") {
    return (isPublicText(value) ? value : REDACTED_CANON_PLACEHOLDER) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePublicValue(item, isPublicText)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizePublicValue(entry, isPublicText);
    }
    return out as T;
  }
  return value;
}

/** Filters extra narrator context messages and system addendum through the public-visibility boundary. */
export function sanitizeNarratorBundle(
  bundle: NarratorContextResult,
  isPublicText: (text: string) => boolean,
  isPublicTranscriptText: (text: string) => boolean,
): NarratorContextResult {
  const narrationContext = bundle.narrationContext && {
    previousScenesSummary: typeof bundle.narrationContext.previousScenesSummary === "string"
      ? (isPublicTranscriptText(bundle.narrationContext.previousScenesSummary)
        ? bundle.narrationContext.previousScenesSummary
        : [])
      : bundle.narrationContext.previousScenesSummary.filter(({ speaker, text }) =>
        isPublicTranscriptText(speaker) && isPublicTranscriptText(text)),
    currentSceneMessages: bundle.narrationContext.currentSceneMessages.filter(({ speaker, text }) =>
      isPublicTranscriptText(speaker) && isPublicTranscriptText(text)),
    currentSceneRolls: bundle.narrationContext.currentSceneRolls.filter((text) => isPublicTranscriptText(text)),
  };
  const messages = bundle.messages?.filter((message) => {
    if (message.role === "user") return isPublicText(message.text);
    if (message.role === "assistant") return !message.reply.text || isPublicText(message.reply.text);
    return true;
  });
  const systemAddendum = bundle.systemAddendum && isPublicText(bundle.systemAddendum)
    ? bundle.systemAddendum
    : undefined;
  const tools = bundle.tools?.map(({ tool, execute }) => ({
    tool,
    async execute(args: unknown) {
      const result = await execute(args);
      return sanitizePublicValue(result, isPublicText);
    },
  }));
  return {
    ...(narrationContext && { narrationContext }),
    ...(messages?.length && { messages }),
    ...(systemAddendum && { systemAddendum }),
    ...(tools?.length && { tools }),
    ...(bundle.maxToolRounds !== undefined && { maxToolRounds: bundle.maxToolRounds }),
  };
}

function parseSceneCompaction(raw: unknown): SceneCompaction | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = raw as Partial<SceneCompaction>;
  if (typeof candidate.attemptedThrough !== "number") return undefined;
  if (candidate.summary !== undefined) {
    if (!candidate.summary || typeof candidate.summary !== "object"
      || typeof candidate.summary.through !== "number"
      || typeof candidate.summary.text !== "string") {
      return undefined;
    }
  }
  return {
    attemptedThrough: candidate.attemptedThrough,
    ...(candidate.summary && { summary: { through: candidate.summary.through, text: candidate.summary.text } }),
  };
}

/**
 * Default context system matching Astarion's existing behavior:
 * - Brain receives no extra memory messages beyond the engine's PlanContext.
 * - Narrator receives the public NarrationContext (current scene messages/rolls + compacted or excerpted previous scenes).
 * - Scene compaction runs asynchronously in the background when a scene exits.
 */
export function createDefaultContextSystem(init: DmContextSystemInit): DmContextSystem {
  let sceneCompaction = parseSceneCompaction(init.savedState);
  let compactThrough = 0;
  let compactionWork: Promise<void> | undefined;

  return {
    id: "default",

    buildBrainContext({ state, sessionId }): ContextBundle {
      const lookup = state ? gmNotesLookupTool(state, sessionId) : undefined;
      return lookup ? { tools: [lookup], maxToolRounds: 2 } : {};
    },

    buildNarratorContext({ sessionId, state, transcript, knowledge }): NarratorContextResult {
      if (!transcript) return {};
      const visits = state.sceneWorld?.visits.get(sessionId);
      const summary = sceneCompaction?.summary;
      const publishedSummary = transcript.publishedSummary
        ?? (summary && summary.through === visits?.at(-2)?.exited?.seq ? summary.text : undefined);
      const narrationContext = buildNarrationContext({
        enteredAt: transcript.enteredAt,
        narration: transcript.narration,
        players: transcript.players,
        rolls: transcript.rolls,
        names: transcript.names,
        ...(publishedSummary !== undefined && { publishedSummary }),
      }, knowledge.isPublicTranscriptText);
      return { narrationContext };
    },

    onTurnEnd(request: ContextSyncRequest): Promise<void> | void {
      const visits = request.state.sceneWorld?.visits.get(request.sessionId) ?? [];
      const lastExit = visits.at(-1)?.exited ?? visits.at(-2)?.exited;
      compactThrough = Math.max(compactThrough, lastExit?.seq ?? 0);
      if (compactThrough <= (sceneCompaction?.attemptedThrough ?? 0)) return;
      if (compactionWork) return;
      const work = Promise.resolve().then(async () => {
        for (;;) {
          const snapshot = request.readLatest?.() ?? {
            state: request.state,
            events: request.events,
            transcript: request.transcript,
            knowledge: request.knowledge,
          };
          const currentVisits = snapshot.state.sceneWorld?.visits.get(request.sessionId) ?? [];
          const through = currentVisits.find(({ exited }) => exited && exited.seq <= compactThrough
            && exited.seq > (sceneCompaction?.attemptedThrough ?? 0))?.exited?.seq;
          if (through === undefined) break;
          const previous = sceneCompaction?.summary;
          const enteredAt = previous?.through ?? currentVisits[0].entered.seq;
          const visible = buildNarrationContext({
            enteredAt,
            narration: snapshot.transcript.narration.map((entry) => ({
              ...entry,
              seq: entry.compactionSeq ?? entry.seq,
            })),
            players: snapshot.transcript.players,
            rolls: snapshot.transcript.rolls.filter(({ seq }) => seq >= enteredAt),
            names: snapshot.transcript.names,
          }, snapshot.knowledge.isPublicTranscriptText, through);
          const text = await compactScene(
            request.model,
            previous?.text,
            visible,
            snapshot.knowledge.isPublicTranscriptText,
          );
          const latestKnowledge = (request.readLatest?.() ?? snapshot).knowledge;
          const safe = safeSummary(text, latestKnowledge.isPublicTranscriptText);
          sceneCompaction = {
            attemptedThrough: through,
            summary: safe ? { through, text: safe } : previous,
          };
          request.saveState?.(sceneCompaction);
        }
      }).catch(() => {
        request.audit?.({ event: "scene_compaction_error", gameId: request.sessionId });
      }).finally(() => {
        compactionWork = undefined;
      });
      compactionWork = work;
      return work;
    },

    exportState(): SceneCompaction | undefined {
      return sceneCompaction;
    },

    async close(): Promise<void> {
      await compactionWork;
    },
  };
}
