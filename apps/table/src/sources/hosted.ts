import type { MultiplayerGame } from "@astarion/chatroom/multiplayer";
import { tableSheet, tableSystemSheet } from "../protocol/engine-sheet";
import type { HostedIntent, PlayerIntent, Receipt, TableEvent } from "../protocol/table";
import { LISTENING_HEARTBEAT_MS } from "./source";
import type { NarrationListening, SeatActivity, SourceListener, TableSource } from "./source";

type PlayerState = ReturnType<MultiplayerGame["playerState"]>;
type Optional = "canAct" | "canAside" | "freeFlow" | "paused" | "composing";
export type HostedState = Omit<PlayerState, Optional> & Partial<Pick<PlayerState, Optional>> & { pauseReason?: string; speech?: boolean; version?: string };
type Message = Parameters<MultiplayerGame["message"]>[1];
type Reply = ReturnType<MultiplayerGame["message"]>;
export type HostedSeat = ReturnType<MultiplayerGame["recover"]>;
type Join = Parameters<MultiplayerGame["join"]>;
type Cursor = { cursor: number; rollCursor: number; actionCursor: number };

/** The game a table link names: the short `/p/<code>` link carries the same 128 random bits as `/play/game_<hex>`. */
export function hostedGameId(path: string) {
  const legacy = /^\/play\/(game_[a-f0-9]{32})\/?$/.exec(path)?.[1];
  if (legacy) return legacy;
  const code = /^\/p\/([A-Za-z0-9_-]{22})\/?$/.exec(path)?.[1];
  if (!code) return undefined;
  const bytes = Array.from(atob(code.replaceAll("-", "+").replaceAll("_", "/") + "=="), (char) => char.charCodeAt(0));
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
  // Only the canonical encoding names a game, so each table has exactly one short link.
  return hostedLinkCode(hex) === code ? `game_${hex}` : undefined;
}

function hostedLinkCode(hex: string) {
  const bytes = String.fromCharCode(...(hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16)));
  return btoa(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export class HostedError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

const REJECTIONS = new Map([
  ["That roll is not pending for your seat.", "Esa tirada ya no está pendiente para tu personaje."],
  ["That turn is not accepting actions. Poll state for the current turn.", "El turno cambió. Esperá a que se actualice la mesa."],
  ["It is not your character's turn.", "Todavía no es el turno de tu personaje."],
  ["Your action is already recorded.", "La mesa ya recibió tu acción."],
  ["That turn's deadline has passed.", "Se terminó el tiempo de ese turno."],
  ["That input ID is already in use.", "Ese envío ya fue usado. Probá de nuevo."],
  ["That turn is not waiting to be retried. Poll state for the current turn.", "El turno ya no está en pausa."],
  ["La mesa está en pausa.", "La mesa está en pausa; tu asiento sigue conectado y tus acciones están a salvo."],
  ["Game not found.", "No encontramos la partida."],
]);

function rejection(cause: HostedError): Extract<Receipt, { kind: "rejected" }> {
  const reason = cause.message;
  if (reason === "Use a roll message for a pending roll." || reason === "Respondé la tirada pendiente primero.") {
    return { kind: "rejected", error: "Hay una tirada pendiente: respondela primero.", pendingRoll: true };
  }
  if (reason.startsWith("Esa tirada no vale para roll(")) {
    return { kind: "rejected", error: "El resultado no es válido para esta tirada. Revisá los números e intentá de nuevo." };
  }
  const error = cause.code === "invalid_password" ? "La contraseña de la mesa no es válida."
    : cause.code === "invalid_seat" ? "Tu asiento no es válido. Volvé a entrar con tu enlace."
      : REJECTIONS.get(reason) ?? "La mesa no aceptó el envío. Revisá el turno e intentá de nuevo.";
  return { kind: "rejected", error };
}

export class HostedApi {
  readonly path: string;

  /**
   * An empty password sends none: open tables need none, and a device that typed one is remembered by its cookie.
   * At a table an account opened, `account` gives the signed-in session's token, which the host takes instead of a seat token.
   */
  constructor(gameId: string, readonly password = "", private readonly fetcher: typeof fetch = (...args) => globalThis.fetch(...args),
    readonly account?: () => Promise<string | null>) {
    this.path = `/games/${gameId}`;
  }

  private async fetch(path: string, body?: object | Blob, seatToken?: string, signal?: AbortSignal, timeout = 10_000) {
    const audio = body instanceof Blob;
    const token = this.account ? await this.account() : seatToken;
    return this.fetcher(this.path + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(this.password && { "X-Astarion-Password": this.password }),
        "ngrok-skip-browser-warning": "1",
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body && { "Content-Type": audio ? body.type : "application/json" }),
      },
      body: audio ? body : body && JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]),
    });
  }

  private async request<T>(path: string, body?: object | Blob, token?: string, signal?: AbortSignal, timeout?: number): Promise<T> {
    const response = await this.fetch(path, body, token, signal, timeout);
    const data = await response.json();
    if (!response.ok) throw new HostedError(response.status, data.error ?? "No se pudo conectar con la mesa.", data.code);
    return data as T;
  }

  lobby() { return this.request<Pick<HostedState, "phase">>("/lobby"); }
  /** The seat this device already holds, from its cookie or from a token an older Mesa kept in storage. */
  me(token?: string) { return this.request<HostedSeat>("/me", undefined, token); }
  start(token: string) { return this.request<{ phase: HostedState["phase"] }>("/start", {}, token); }
  async join(name: Join[0], job: Join[1]): Promise<HostedSeat> {
    const seat = await this.request<Omit<HostedSeat, "name">>("/join", { name, job });
    return { ...seat, name };
  }
  invitedSeat(code: string, character?: { name: Join[0]; job: Join[1] }) {
    return this.request<HostedSeat | null>("/seat", { code, character });
  }
  recover(code: string) { return this.request<HostedSeat>("/recover", { code }); }
  recovery(token: string) { return this.request<{ code: string }>("/recovery", {}, token); }
  retry(token: string, turn: number) { return this.request("/retry", { turn }, token); }
  message(token: string, message: Message, signal?: AbortSignal): Promise<Reply> {
    return this.request<Reply>("/messages", message, token, signal);
  }
  activity(token: string, activity: SeatActivity, signal?: AbortSignal) {
    return this.request<{ accepted: true }>("/activity", { activity }, token, signal, 5_000);
  }
  listening(token: string, listening: NarrationListening, signal?: AbortSignal) {
    return this.request<{ accepted: true }>("/activity", { listening }, token, signal, 5_000);
  }
  async transcribe(token: string, audio: Blob, signal?: AbortSignal) {
    return (await this.request<{ text: string }>("/transcribe", audio, token, signal, 40_000)).text;
  }
  /** With `since`, the host holds the poll until the table changes from that version, so the timeout outlasts its hold. */
  state(token: string, { cursor, rollCursor, actionCursor }: Cursor, signal?: AbortSignal, since?: string) {
    return this.request<HostedState>(`?after=${cursor}&afterRoll=${rollCursor}&afterAction=${actionCursor}${
      since ? `&since=${encodeURIComponent(since)}` : ""}`, undefined, token, signal, since ? 40_000 : undefined);
  }
  async narrationAudio(token: string, cursor: number, segment: number, signal: AbortSignal) {
    const response = await this.fetch(`/narration-audio?cursor=${cursor}&segment=${segment}`, undefined, token, signal, 15_000);
    if (response.ok && response.headers.get("content-type") === "audio/mpeg") {
      return { audio: await response.arrayBuffer(), delivery: response.headers.get("x-narration-delivery") ?? undefined };
    }
    await response.body?.cancel();
    return null;
  }
}

const ZERO = { cursor: 0, rollCursor: 0, actionCursor: 0 };
/** Polls start at most this often; a host that holds unchanged polls answers only when the table moves. */
const POLL_INTERVAL_MS = 1_250;
/** Typing is re-announced this often while the draft keeps changing; the host forgets it a few seconds later. */
const TYPING_HEARTBEAT_MS = 2_000;

function rollRequestNote(text: string, actor?: string) {
  const prompt = /^([\s\S]+?): roll\((.+)\)\. Respondé \/tirar con .+, o \/tirar solo para que tire la mesa\.$/u.exec(text);
  if (!prompt) return;
  const [, lead, formula] = prompt;
  const address = `${actor}, tirá `;
  const start = actor ? lead.lastIndexOf(address) : -1;
  const label = start < 0 ? lead : lead.slice(start + address.length);
  return {
    narration: start > 0 ? lead.slice(0, start).trimEnd() : "",
    text: `${actor ? `${actor} tira ` : ""}${label} · ${formula}`,
  };
}

export function hostedEvents(state: HostedState, from: Cursor, playerId: string, snapshot = from.rollCursor === 0): TableEvent[] {
  const { actions, narration, rollResults, panels, turn, phase, deadline, turnOrder } = state;
  const events: TableEvent[] = [];
  let nextRoll = 0;
  let nextEntry = 0;
  let rollIndex = 0;
  const appendRolls = (through: number) => {
    while (nextRoll < rollResults.length && rollResults[nextRoll].seq <= through) {
      const { seq, text, dice } = rollResults[nextRoll];
      if (rollResults[nextRoll - 1]?.seq !== seq) rollIndex = 0;
      const id = `roll-${seq}-${rollIndex++}`;
      nextRoll++;
      events.push(dice?.length
        ? { kind: "roll_result", id, text, dice, ...(snapshot && { snapshot: true as const }) }
        : { kind: "table_note", id, text });
    }
  };
  const appendNarration = (through: number) => {
    while (nextEntry < narration.length && narration[nextEntry].cursor <= through) {
      const entry = narration[nextEntry++];
      appendRolls(entry.seq ?? 0);
      const actor = state.party.find(({ id }) => id === entry.playerId)?.name ?? entry.playerId;
      const note = entry.kind === "dm" ? rollRequestNote(entry.text, actor) : undefined;
      if (note) {
        const id = `dm-${entry.cursor}`;
        if (note.narration) events.push({ kind: "narration", id, turn: entry.turn, text: note.narration });
        events.push({ kind: "table_note", id: note.narration ? `${id}-roll` : id, turn: entry.turn, text: note.text });
        continue;
      }
      events.push(entry.kind === "dm"
        ? { kind: "narration", id: `dm-${entry.cursor}`, turn: entry.turn, text: entry.text,
          ...(entry.audioSegments && { audio: { cursor: entry.cursor, segments: entry.audioSegments,
            ...(entry.audioChars && { chars: entry.audioChars }) } }) }
        : { kind: "table_note", id: `table-${entry.cursor}`, turn: entry.turn, text: entry.text });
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
  for (const { seq: _seq, presented, caption, ...asset } of state.handouts ?? []) {
    events.push({ kind: "handout", handout: { ...asset, caption: caption ?? "" }, present: presented && !snapshot });
  }

  const ready = state.readiness.some((seat) => seat.playerId === playerId && seat.ready);
  events.push(
    { kind: "seats", seats: state.party.map((seat) => ({ ...seat, job: seat.id === playerId ? panels.sheet.job : "" })) },
    { kind: "sheet", sheet: {
      ...("systemLabel" in panels.character ? tableSystemSheet(panels.character) : tableSheet({ ...panels.character, items: "items" in panels ? panels.items : [] })),
      inspiration: panels.sheet.inspiration,
    } },
    ...(panels.scene ? [{ kind: "scene" as const, ...panels.scene,
      ...(from.cursor === 0 && { snapshot: true as const }) }] : []),
    {
      kind: "turn", turn, deadline, phase: phase === "resolving" ? "resolving" : turnOrder ? "combat" : "collecting",
      hosted: {
        phase, ready, paused: state.paused,
        pauseReason: state.pauseReason,
        pause: state.pause,
        canAct: state.canAct ?? (phase === "waiting" && !ready && state.eligible.includes(playerId)),
        canAside: state.canAside,
        speech: state.speech,
        freeFlow: state.freeFlow,
        composing: (state.composing ?? []).flatMap(({ playerId: id, kind }) => {
          const name = state.party.find((seat) => seat.id === id)?.name;
          return name ? [{ name, kind }] : [];
        }),
        combat: turnOrder ? {
          actorId: turnOrder.current?.id ?? null,
          actorName: turnOrder.current?.name ?? null,
          initiative: turnOrder.order.length ? turnOrder.order.map(({ name }) => name).join(" → ") : undefined,
        } : null,
        manualRolls: state.manualRolls,
        roll: state.pendingRolls.find((roll) => roll.playerId === playerId) ?? null,
      },
    },
    ...(state.ending ? [{ kind: "ending" as const, ending: state.ending }] : []),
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
  #activity: { kind: SeatActivity; at: number } = { kind: "idle", at: 0 };
  #listening: { state: NarrationListening; at: number } = { state: "off", at: 0 };

  constructor(private readonly api: HostedApi, private readonly seat: HostedSeat, private readonly onInvalidSeat?: () => void) {}

  narrationAudio(cursor: number, segment: number, signal: AbortSignal) {
    return this.api.narrationAudio(this.seat.token, cursor, segment, signal);
  }

  async connect(listener: SourceListener) {
    this.disconnect();
    const active = new AbortController();
    this.#active = active;
    let cursor = ZERO;
    let version: string | undefined;
    let connected = false;
    let scene = "";
    let sheet = "";
    let seats = "";
    listener.status("connecting");
    const poll = async () => {
      const started = Date.now();
      let wait = POLL_INTERVAL_MS;
      try {
        const state = await this.api.state(this.seat.token, cursor, active.signal, version);
        if (active.signal.aborted) return;
        for (const event of hostedEvents(state, cursor, this.seat.playerId, !connected)) {
          if (event.kind === "scene" || event.kind === "sheet" || event.kind === "seats") {
            const encoded = JSON.stringify(event);
            if (event.kind === "scene") { if (scene === encoded) continue; scene = encoded; }
            if (event.kind === "sheet") { if (sheet === encoded) continue; sheet = encoded; }
            if (event.kind === "seats") { if (seats === encoded) continue; seats = encoded; }
          }
          listener.event(event);
        }
        cursor = { cursor: state.cursor, rollCursor: state.rollCursor, actionCursor: state.actionCursor };
        version = state.version;
        connected = true;
        if (state.phase === "finished") {
          listener.status("ended", "La partida terminó.");
          return;
        }
        listener.status("live");
        wait = Math.max(0, POLL_INTERVAL_MS - (Date.now() - started));
      } catch (error) {
        if (active.signal.aborted) return;
        if (error instanceof HostedError && [401, 403, 404].includes(error.status)) {
          if (error.code === "invalid_seat") this.onInvalidSeat?.();
          listener.status("error", error.message);
          return;
        }
        listener.status(connected ? "reconnecting" : "connecting");
      }
      if (!active.signal.aborted) this.#timer = setTimeout(poll, wait);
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

  async start() {
    try { await this.api.start(this.seat.token); }
    catch (cause) {
      throw new Error(cause instanceof HostedError ? cause.message : "No se pudo empezar la partida.");
    }
  }

  async retry(turn: number) {
    try { await this.api.retry(this.seat.token, turn); }
    catch (cause) {
      throw new Error(cause instanceof HostedError ? rejection(cause).error : "No se pudo retomar el turno.");
    }
  }

  activity(kind: SeatActivity) {
    const now = Date.now();
    if (kind === this.#activity.kind && (kind !== "typing" || now - this.#activity.at < TYPING_HEARTBEAT_MS)) return;
    this.#activity = { kind, at: now };
    // Presence is a courtesy to the table: a lost update only means the burst closes on its usual timing.
    this.api.activity(this.seat.token, kind, this.#active?.signal).catch(() => {});
  }

  listening(state: NarrationListening) {
    const now = Date.now();
    if (state === this.#listening.state && (state !== "playing" || now - this.#listening.at < LISTENING_HEARTBEAT_MS)) return;
    this.#listening = { state, at: now };
    this.api.listening(this.seat.token, state, this.#active?.signal).catch(() => {});
  }

  async transcribe(audio: Blob) {
    try {
      return await this.api.transcribe(this.seat.token, audio, this.#active?.signal);
    } catch (cause) {
      if (!(cause instanceof HostedError)) throw new Error("No llegó tu voz a la mesa. Revisá la conexión y probá de nuevo.");
      if (cause.code === "invalid_seat") this.onInvalidSeat?.();
      throw new Error(cause.code ? rejection(cause).error
        : [400, 409, 413, 502].includes(cause.status) ? cause.message
          : "No pudimos pasar tu voz a texto. Probá de nuevo o escribilo.");
    }
  }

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
        return rejection(error);
      }
      return { kind: "rejected", error: "No llegó la confirmación. Revisá la conexión o reintentá el mismo envío." };
    }
  }
}
