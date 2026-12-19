import { projectScene } from "@astarion/engine";
import type { Projection } from "@astarion/engine";
import type { ContextTranscript, TableKnowledge } from "./context-system.js";
import { mentionsTableTerm } from "./table-knowledge.js";
import type { OwedReply, TurnPlanIntent } from "./turn-plan.js";

/** The plan move that settles an open item. */
export type OpenItemSettle =
  | { kind: "replyAnswers" }
  | { kind: "handoff"; clueId: string; fromId: string; targetId?: string }
  | { kind: "interact"; featureId: string; transitionId?: string };

/**
 * One thing the table is still owed: who owes it to whom, what it is, whether it is due now and the plan move that settles it.
 * `due` asks to settle it in this plan, `waiting` names in `waitingOn` what must happen first, and `open` is settled once it really can be.
 */
export type OpenItem = {
  id: string;
  kind: string;
  owedBy: string;
  owedTo: string[];
  what: string;
  status: "due" | "waiting" | "open";
  waitingOn?: string;
  span?: string;
  heard?: string[];
  settleWith: OpenItemSettle;
};

export type OpenItemSource = {
  state: Projection;
  sessionId: string;
  owedReplies: readonly OwedReply[];
  knowledge: TableKnowledge;
  transcript?: ContextTranscript;
};

/** A kind of open item: where the runtime finds its items, and when a plan that reaches the table leaves a due one untouched. */
type OpenItemKind = {
  items: (source: OpenItemSource) => OpenItem[];
  ignoredBy?: (item: OpenItem, intents: readonly TurnPlanIntent[]) => boolean;
};


/** Where the party stands now: the NPCs with it and the canon seq at which it last arrived. */
function whereabouts(state: Projection, sessionId: string) {
  return {
    present: new Set(projectScene(state, sessionId)?.npcs.keys()),
    arrivedSeq: state.sceneWorld?.visits.get(sessionId)?.at(-1)?.entered.seq ?? 0,
  };
}

function replyItem({ transcript }: OpenItemSource, reply: OwedReply, kind: string,
  status: OpenItem["status"], waitingOn?: string): OpenItem {
  const sources = transcript?.players.filter(({ playerId, text }) => playerId === reply.seat && text.includes(reply.span)) ?? [];
  return {
    id: reply.id, kind, owedBy: reply.npcId ?? "dm", owedTo: [reply.seat], what: sources.length === 1 ? sources[0].text : reply.span,
    status, ...(waitingOn && { waitingOn }),
    span: reply.span, ...(reply.heard?.length && { heard: reply.heard }), settleWith: { kind: "replyAnswers" },
  };
}

/** The gate a clue an NPC deferred waits on, with whether it is open now. */
function clueGate(state: Projection, npcId: string, clueId: string) {
  const world = state.sceneWorld;
  const discovery = world?.clues.get(clueId)?.definition.discoveries.find((entry) =>
    entry.method === "ask" && entry.npcId === npcId && entry.gate);
  if (discovery?.method !== "ask" || !discovery.gate) return undefined;
  const feature = world?.scenes.get(discovery.sceneId)?.features.get(discovery.gate.featureId);
  return { open: feature?.state === discovery.gate.state, label: `${feature?.name ?? discovery.gate.featureId}: ${discovery.gate.state}` };
}

/** Words that make an NPC line a commitment for later rather than a remark; widen it when a new phrasing slips through. */
const promiseCue = /\bprome(?:to|temos|tí|timos)\b|\bal volver\b|\bcuando vuelv|\ben cuanto vuelv|\ba la vuelta\b/iu;
/** A clause that negates the commitment («no te lo presto ni al volver») is a refusal; «ahora no; te lo presto al volver» still promises. */
const refusalCue = /\b(?:no|nunca|jamás)\b/iu;
const clauses = (line: string, refusal: boolean) =>
  line.split(/[.;!?¡¿]/u).filter((clause) => refusalCue.test(clause) === refusal && (refusal || promiseCue.test(clause))).join(". ");
/** The clauses of a line that commit to later; a prop or feature counts as promised when one of them names it. */
const promised = (line: string) => clauses(line, false);
/** The clauses that refuse; a prop the player asked about is promised by pronoun («te la presto al volver») unless one of these names it. */
const refused = (line: string) => clauses(line, true);

/**
 * What an NPC committed to about a prop it held or a feature it can still change; the promise stays open until its prop reaches whoever
 * it was promised to. The plan declares promises (`promise` on the NPC's talk); the line's wording is only read for a game where no plan
 * has declared one yet.
 */
function promiseItems({ state, sessionId, knowledge }: OpenItemSource): OpenItem[] {
  const world = state.sceneWorld;
  if (!world) return [];
  const { present, arrivedSeq } = whereabouts(state, sessionId);
  const party = new Set(state.party.keys());
  const items = new Map<string, OpenItem & { seq: number }>();
  const declared = [...world.npcs.values()].some(({ promises = [] }) => promises.some((entry) => entry.sessionId === sessionId));
  const keep = (npcId: string, owedTo: string[], what: string, seq: number, sceneId: string, names: (name: string) => boolean,
    only?: { clueId?: string; featureId?: string }) => {
    const npc = world.npcs.get(npcId)!;
    const status = !present.has(npcId) ? "waiting" : arrivedSeq > seq ? "due" : "open";
    const base = { kind: "promise", owedBy: npcId, owedTo, what, status, seq,
      ...(status === "waiting" && { waitingOn: `volver a estar con ${npc.name}` }) } as const;
    for (const [clueId, { definition: { prop }, handoffs = [] }] of world.clues) {
      const moves = handoffs.filter((entry) => entry.sessionId === sessionId);
      const heldThen = moves.filter((move) => move.seq < seq).at(-1)?.toId ?? prop?.holderNpcId;
      if (!prop || (only ? only.clueId !== clueId : !names(prop.name)) || heldThen !== npcId
        || moves.some((move) => move.seq > seq && owedTo.includes(move.toId))) continue;
      const holder = moves.at(-1)?.toId ?? npcId;
      const holderAway = holder !== npcId && !party.has(holder) && !present.has(holder);
      items.set(`promise:${npcId}:${clueId}`, { ...base, id: `promise:${npcId}:${clueId}`,
        ...holderAway && { status: "waiting", waitingOn: `volver a estar con ${world.npcs.get(holder)?.name ?? holder}` },
        settleWith: { kind: "handoff", clueId, fromId: holder, ...(owedTo.length === 1 && { targetId: owedTo[0] }) } });
    }
    for (const feature of world.scenes.get(sceneId)?.features.values() ?? []) {
      const next = feature.transitions?.filter(({ from }) => from === feature.state) ?? [];
      if ((only ? only.featureId !== feature.id : !names(feature.name)) || !next.length || (feature.changedBy?.seq ?? 0) > seq) continue;
      items.set(`promise:${npcId}:${feature.id}`, { ...base, id: `promise:${npcId}:${feature.id}`,
        settleWith: { kind: "interact", featureId: feature.id, ...(next.length === 1 && { transitionId: next[0].id }) } });
    }
  };
  for (const [npcId, npc] of world.npcs) {
    for (const { sessionId: id, seq, sceneId, what, owedTo, clueId, featureId } of npc.promises ?? []) {
      if (id === sessionId) keep(npcId, owedTo, what, seq, sceneId, () => false, { clueId, featureId });
    }
    if (declared) continue;
    for (const { sessionId: id, gist, recipients, seq, response, disclosures, propIds = [], sceneId, cause } of npc.utterances) {
      const line = knowledge.visibleText(gist);
      if (id !== sessionId || disclosures.length || (response && response.kind !== "known")
        || !promised(line) || !knowledge.isPublicTranscriptText(line) || (!response && knowledge.routeText(line) !== line)) continue;
      const owedTo = party.has(cause.sourceId) ? [cause.sourceId] : recipients.filter((recipient) => party.has(recipient));
      if (!owedTo.length) continue;
      const propNamed = (name: string) => mentionsTableTerm(promised(line), name);
      const askedProp = new Set(propIds.flatMap((clueId) => world.clues.get(clueId)?.definition.prop?.name ?? []));
      keep(npcId, owedTo, line, seq, sceneId, (name) => propNamed(name)
        || (askedProp.has(name) && !mentionsTableTerm(refused(line), name)));
    }
  }
  return [...items.values()].sort((a, b) => a.seq - b.seq).map(({ seq: _seq, ...item }) => item);
}

/**
 * Every kind of item the runtime tracks for the table. A new blind spot becomes a new kind here: the Brain reads every item through the
 * same fields, so it needs no retraining to follow one.
 */
export const openItemKinds: Readonly<Record<string, OpenItemKind>> = {
  owed_answer: {
    items: (source) => source.owedReplies.filter(({ clueId }) => !clueId).map((reply) => replyItem(source, reply, "owed_answer", "open")),
  },
  gated_question: {
    // The runtime pays a due one with its clue when the plan does not, so a plan cannot ignore it.
    items: (source) => source.owedReplies.flatMap((reply) => {
      const gate = reply.npcId && reply.clueId ? clueGate(source.state, reply.npcId, reply.clueId) : undefined;
      if (!gate) return reply.clueId ? [replyItem(source, reply, "owed_answer", "open")] : [];
      return [gate.open ? replyItem(source, reply, "gated_question", "due") : replyItem(source, reply, "gated_question", "waiting", gate.label)];
    }),
  },
  promise: {
    items: promiseItems,
    ignoredBy: ({ owedBy, settleWith }, intents) => !intents.some((intent) =>
      (intent.kind === "talk" && intent.npcId === owedBy)
      || (settleWith.kind === "handoff" && intent.kind === "handoff" && intent.clueId === settleWith.clueId)
      || (settleWith.kind === "interact" && intent.featureId === settleWith.featureId)),
  },
};

/** What the table is still owed this beat, oldest asks first. */
export function openItems(source: OpenItemSource): OpenItem[] {
  return Object.values(openItemKinds).flatMap(({ items }) => items(source));
}

/** The first due item a plan that reaches the table leaves untouched. */
export function ignoredOpenItem(items: readonly OpenItem[], intents: readonly TurnPlanIntent[]): OpenItem | undefined {
  return items.find((item) => item.status === "due" && openItemKinds[item.kind]?.ignoredBy?.(item, intents));
}

/** How to settle an item, in the plan's own terms. */
export function settleText({ settleWith, id, span }: OpenItem): string {
  switch (settleWith.kind) {
    case "replyAnswers": return `replyAnswers con id ${id} y span «${span}»`;
    case "handoff": return `kind:"handoff" con clueId ${settleWith.clueId} y fromId ${settleWith.fromId}${settleWith.targetId ? ` a ${settleWith.targetId}` : ""}`;
    case "interact": return `kind:"interact" con featureId ${settleWith.featureId}${settleWith.transitionId ? ` y transitionId ${settleWith.transitionId}` : ""}`;
  }
}
