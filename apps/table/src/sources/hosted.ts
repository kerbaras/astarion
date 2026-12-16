import type { MultiplayerGame } from "@astarion/dm-agent/multiplayer";
import { tableSheet } from "../protocol/engine-sheet";
import type { HostedIntent, PlayerIntent, Receipt, TableEvent } from "../protocol/table";
import type { SourceListener, TableSource } from "./source";

export type HostedState = ReturnType<MultiplayerGame["playerState"]>;
type Message = Parameters<MultiplayerGame["message"]>[1];
type Reply = ReturnType<MultiplayerGame["message"]>;
export type HostedSeat = ReturnType<MultiplayerGame["recover"]>;
type Join = Parameters<MultiplayerGame["join"]>;
type Cursor = { cursor: number; rollCursor: number; actionCursor: number };

export function hostedGameId(path: string) {
  return /^\/play\/(game_[a-f0-9]{32})$/.exec(path)?.[1];
}

export class HostedError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

export class HostedApi {
  readonly path: string;

  constructor(gameId: string, private readonly password: string, private readonly fetcher: typeof fetch = (...args) => globalThis.fetch(...args)) {
    this.path = `/games/${gameId}`;
  }

  private async request<T>(path: string, body?: object, token?: string, signal?: AbortSignal): Promise<T> {
    const response = await this.fetcher(this.path + path, {
      method: body ? "POST" : "GET",
      headers: {
        "X-Astarion-Password": this.password,
        "ngrok-skip-browser-warning": "1",
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]),
    });
    const data = await response.json();
    if (!response.ok) throw new HostedError(response.status, data.error ?? "No se pudo conectar con la mesa.", data.code);
    return data as T;
  }

  lobby() { return this.request<Pick<HostedState, "phase">>("/lobby"); }
  async join(name: Join[0], job: Join[1]): Promise<HostedSeat> {
    const seat = await this.request<Omit<HostedSeat, "name">>("/join", { name, job });
    return { ...seat, name };
  }
  recover(code: string) { return this.request<HostedSeat>("/recover", { code }); }
  recovery(token: string) { return this.request<{ code: string }>("/recovery", {}, token); }
  retry(token: string, turn: number) { return this.request("/retry", { turn }, token); }
  message(token: string, message: Message, signal?: AbortSignal): Promise<Reply> {
    return this.request<Reply>("/messages", message, token, signal);
  }
  state(token: string, { cursor, rollCursor, actionCursor }: Cursor, signal?: AbortSignal) {
    return this.request<HostedState>(`?after=${cursor}&afterRoll=${rollCursor}&afterAction=${actionCursor}`, undefined, token, signal);
  }
}

const ZERO = { cursor: 0, rollCursor: 0, actionCursor: 0 };

export function hostedEvents(state: HostedState, from: Cursor, playerId: string): TableEvent[] {
  const { actions, narration, rollResults, panels, turn, phase, deadline, turnOrder } = state;
  const events: TableEvent[] = [];
  let nextRoll = 0;
  let nextEntry = 0;
  const appendRolls = (through: number) => {
    while (nextRoll < rollResults.length && rollResults[nextRoll].seq <= through) {
      const { seq, text } = rollResults[nextRoll];
      events.push({ kind: "table_note", id: `roll-${seq}-${nextRoll++}`, text });
    }
  };
  const appendNarration = (through: number) => {
    while (nextEntry < narration.length && narration[nextEntry].cursor <= through) {
      const entry = narration[nextEntry++];
      appendRolls(entry.seq ?? 0);
      events.push(entry.kind === "dm"
        ? { kind: "narration", id: `dm-${entry.cursor}`, turn: entry.turn, text: entry.text }
        : { kind: "table_note", id: `table-${entry.cursor}`, text: entry.text });
    }
  };
  actions.forEach((action, index) => {
    appendNarration(action.afterNarration);
    appendRolls(action.afterRoll);
    // The public action feed has no turn number or input ID.
    events.push({ kind: "action", id: `action-${from.actionCursor + index}`, turn: 0, playerId: action.playerId, text: action.text });
  });
  appendNarration(Infinity);
  appendRolls(Infinity);

  const ready = state.readiness.some((seat) => seat.playerId === playerId && seat.ready);
  events.push(
    { kind: "seats", seats: state.party.map((seat) => ({ ...seat, job: seat.id === playerId ? panels.sheet.job : "" })) },
    { kind: "sheet", sheet: { ...tableSheet(panels.character), inspiration: panels.sheet.inspiration } },
    ...(panels.scene ? [{ kind: "scene" as const, ...panels.scene }] : []),
    {
      kind: "turn", turn, deadline, phase: phase === "resolving" ? "resolving" : turnOrder ? "combat" : "collecting",
      hosted: {
        phase, ready,
        canAct: phase === "waiting" && !ready && state.eligible.includes(playerId),
        combat: turnOrder ? { actorId: turnOrder.current?.id ?? null, actorName: turnOrder.current?.name ?? null } : null,
        manualRolls: state.manualRolls,
        roll: state.pendingRolls.find((roll) => roll.playerId === playerId) ?? null,
      },
    },
  );
  return events;
}

function envelope(intent: PlayerIntent | HostedIntent): Message | null {
  const { turn, inputId } = intent;
  switch (intent.kind) {
    case "action": return { kind: "action", turn, inputId, text: intent.text };
    case "ready": return { kind: "ready", turn, inputId };
    case "query": return { kind: "query", turn, text: intent.text };
    case "roll_answer": return { kind: "roll", turn, inputId, rollId: intent.rollId, ...(intent.answer && { answer: intent.answer }) };
    case "roll": return null;
  }
}

export class HostedSource implements TableSource {
  readonly label = "Mesa en vivo";
  #active?: AbortController;
  #timer?: ReturnType<typeof setTimeout>;
  #pending?: Exclude<Message, { kind: "query" }>;

  constructor(private readonly api: HostedApi, private readonly seat: HostedSeat) {}

  async connect(listener: SourceListener) {
    this.disconnect();
    const active = new AbortController();
    this.#active = active;
    let cursor = ZERO;
    let connected = false;
    let scene = "";
    let sheet = "";
    let seats = "";
    listener.status("connecting");
    const poll = async () => {
      try {
        const state = await this.api.state(this.seat.token, cursor, active.signal);
        if (active.signal.aborted) return;
        for (const event of hostedEvents(state, cursor, this.seat.playerId)) {
          if (event.kind === "scene" || event.kind === "sheet" || event.kind === "seats") {
            const encoded = JSON.stringify(event);
            if (event.kind === "scene") { if (scene === encoded) continue; scene = encoded; }
            if (event.kind === "sheet") { if (sheet === encoded) continue; sheet = encoded; }
            if (event.kind === "seats") { if (seats === encoded) continue; seats = encoded; }
          }
          listener.event(event);
        }
        cursor = { cursor: state.cursor, rollCursor: state.rollCursor, actionCursor: state.actionCursor };
        connected = true;
        if (state.phase === "finished") {
          listener.status("ended", "La partida terminó.");
          return;
        }
        listener.status("live");
      } catch (error) {
        if (active.signal.aborted) return;
        if (error instanceof HostedError && [401, 403, 404].includes(error.status)) {
          listener.status("error", error.message);
          return;
        }
        listener.status(connected ? "reconnecting" : "connecting");
      }
      if (!active.signal.aborted) this.#timer = setTimeout(poll, 1_250);
    };
    await poll();
  }

  disconnect() {
    clearTimeout(this.#timer);
    this.#active?.abort();
  }

  async send(intent: PlayerIntent) {
    const receipt = await this.submit(intent);
    if (receipt.kind === "rejected") throw new Error(receipt.error);
  }

  async retry(turn: number) { await this.api.retry(this.seat.token, turn); }

  async submit(intent: PlayerIntent | HostedIntent): Promise<Receipt> {
    const message = envelope(intent);
    if (!message) return { kind: "accepted" }; // Free dice stay on the device.
    let candidate = message;
    if (candidate.kind !== "query") {
      if (this.#pending && JSON.stringify({ ...candidate, inputId: this.#pending.inputId }) === JSON.stringify(this.#pending)) {
        candidate = this.#pending;
      }
      this.#pending = candidate;
    }
    try {
      const reply = await this.api.message(this.seat.token, candidate, this.#active?.signal);
      if (candidate.kind === "query" && reply.kind === "query") return { kind: "query", answer: reply.answer };
      if (candidate.kind !== "query" && reply.kind !== "query" && reply.accepted === true &&
          reply.kind === candidate.kind && reply.turn === candidate.turn && reply.inputId === candidate.inputId) {
        if (this.#pending === candidate) this.#pending = undefined;
        return { kind: "accepted" };
      }
      throw new Error("Unexpected receipt");
    } catch (error) {
      if (error instanceof HostedError && error.status < 500) {
        if (this.#pending === candidate) this.#pending = undefined;
        return { kind: "rejected", error: error.message };
      }
      return { kind: "rejected", error: "No llegó la confirmación. Revisá la conexión o reintentá el mismo envío." };
    }
  }
}
