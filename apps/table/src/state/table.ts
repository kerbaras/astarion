import type { Handout, HostedTurn, RollRequest, Seat, Sheet, TableEnding, TableEvent } from "../protocol/table";

export type SceneEntry = { kind: "scene"; id: string; name: string; turn: number };

export type FeedEntry = Extract<TableEvent, { kind: "narration" | "action" | "roll" | "roll_result" | "handout" | "table_note" }> | SceneEntry;

export type TableState = {
  seats: Seat[];
  scene: Omit<Extract<TableEvent, { kind: "scene" }>, "kind" | "snapshot"> | null;
  turn: number;
  phase: Extract<TableEvent, { kind: "turn" }>["phase"];
  deadline: number | null;
  hosted?: HostedTurn;
  feed: FeedEntry[];
  sheets: Record<string, Sheet>;
  handouts: Handout[];
  presentedHandout?: Handout;
  requests: RollRequest[];
  ending?: TableEnding;
};

export const emptyTable: TableState = {
  seats: [],
  scene: null,
  turn: 0,
  phase: "collecting",
  deadline: null,
  feed: [],
  sheets: {},
  handouts: [],
  requests: [],
};

export const feedId = (entry: FeedEntry) => (entry.kind === "handout" ? entry.handout.id : entry.id);

export function applyTableEvent(state: TableState, event: TableEvent): TableState {
  switch (event.kind) {
    case "seats":
      return { ...state, seats: event.seats };
    case "scene": {
      const { kind: _, snapshot, ...scene } = event;
      if (snapshot || state.scene?.name === event.name) return { ...state, scene };
      const entry: SceneEntry = { kind: "scene", id: `scene-${state.feed.length}`, name: event.name, turn: state.turn };
      return { ...appendFeed(state, entry), scene };
    }
    case "turn":
      return { ...state, turn: event.turn, phase: event.phase, deadline: event.deadline ?? null, ...(event.hosted && { hosted: event.hosted }) };
    case "sheet":
      return { ...state, sheets: { ...state.sheets, [event.sheet.id]: event.sheet } };
    case "ending":
      return { ...state, ending: event.ending };
    case "roll_request":
      return state.requests.some(({ id }) => id === event.request.id)
        ? state
        : { ...state, requests: [...state.requests, event.request] };
    case "roll": {
      const next = appendFeed(state, event);
      return { ...next, requests: next.requests.filter(({ id }) => id !== event.id) };
    }
    case "handout": {
      const next = appendFeed(state, event);
      return next === state ? state : {
        ...next, handouts: [...next.handouts, event.handout],
        ...(event.present && { presentedHandout: event.handout }),
      };
    }
    case "narration":
    case "action":
    case "roll_result":
    case "table_note":
      return appendFeed(state, event);
  }
}

function appendFeed(state: TableState, entry: FeedEntry): TableState {
  const id = feedId(entry);
  return state.feed.some((existing) => feedId(existing) === id) ? state : { ...state, feed: [...state.feed, entry] };
}
