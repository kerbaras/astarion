import type { MultiplayerGame } from "./multiplayer.js";

export const gamePage = `<!doctype html>
<html lang="es">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Astarion · Mesa de dos</title>
<style>
  :root { color-scheme: dark; font: 16px/1.55 ui-monospace, monospace; }
  body { margin: 0; background: #13161c; color: #edf0f5; }
  main { max-width: 48rem; margin: 2rem auto; padding: 0 1rem; }
  h1 { margin-bottom: 0; }
  form, #log { background: #202631; border: 1px solid #4d5563; border-radius: .5rem; padding: 1rem; }
  label { display: block; margin-top: .5rem; }
  input, select, button { font: inherit; padding: .45rem .7rem; margin: .25rem 0; max-width: 100%; }
  input { width: 26rem; box-sizing: border-box; }
  #turn-order, #exploration { margin: 0 0 .75rem; padding: .5rem .75rem; border-left: .2rem solid #d7dea1; background: #202631; color: #d7dea1; overflow-wrap: anywhere; }
  #log { height: min(45vh, 26rem); overflow: auto; overflow-wrap: anywhere; }
  #log p { white-space: pre-wrap; }
  .dm { color: #b7deff; }
  .table { color: #d7dea1; }
  .roll { color: #f2c998; }
  .player { color: #a9e1ce; }
  #turn-progress { margin: .75rem 0 0; padding: .6rem .85rem; border: 1px solid #4d5563; border-left: .2rem solid #a9e1ce; border-radius: .5rem; background: #202631; overflow-wrap: anywhere; }
  #readiness { display: block; }
  #countdown { color: #f2c998; font-variant-numeric: tabular-nums; }
  #error { color: #ffb8b8; }
</style>
<script src="/app.js" defer></script>
<main>
  <h1>Astarion</h1>
  <p>Mesa de dos · aventura por texto</p>
  <p id="error" role="alert"></p>
  <form id="unlock">
    <label for="password">Contraseña de la mesa</label>
    <input id="password" type="password" required autocomplete="off" maxlength="128">
    <button>Desbloquear</button>
  </form>
  <form id="join" hidden>
    <label for="name">Nombre del personaje</label>
    <input id="name" required maxlength="32" autocomplete="off">
    <label for="job">Clase</label>
    <select id="job">
      <option value="guerrero">Guerrero</option><option value="asesino">Asesino</option>
      <option value="mago">Mago</option><option value="sanador">Sanador</option>
    </select>
    <button>Unirse</button>
  </form>
  <section id="game" hidden>
    <p id="seat"></p>
    <p id="turn-order" role="status" hidden></p>
    <p id="exploration" role="status" hidden></p>
    <div id="log" role="log" aria-label="Narración, acciones y tiradas de la mesa" tabindex="0"></div>
    <div id="turn-progress" hidden>
      <strong id="readiness" role="status"></strong>
      <span id="countdown" role="timer"></span>
    </div>
    <p id="status" role="status"></p>
    <button id="retry" type="button" hidden>Reintentar turno</button>
    <form id="action">
      <label for="text">Tu acción</label>
      <input id="text" required maxlength="1000" autocomplete="off" disabled>
      <button disabled>Enviar</button>
    </form>
  </section>
</main>
</html>`;

function webClient() {
  type State = ReturnType<MultiplayerGame["state"]>;
  type Seat = ReturnType<MultiplayerGame["join"]> & { name: string };
  const api = "/games/" + location.pathname.split("/").at(-1);
  const unlock = document.querySelector<HTMLFormElement>("#unlock")!;
  const join = document.querySelector<HTMLFormElement>("#join")!;
  const action = document.querySelector<HTMLFormElement>("#action")!;
  const retry = document.querySelector<HTMLButtonElement>("#retry")!;
  const game = document.querySelector<HTMLElement>("#game")!;
  const log = document.querySelector<HTMLElement>("#log")!;
  const turnOrder = document.querySelector<HTMLElement>("#turn-order")!;
  const exploration = document.querySelector<HTMLElement>("#exploration")!;
  const progress = document.querySelector<HTMLElement>("#turn-progress")!;
  const readiness = document.querySelector<HTMLElement>("#readiness")!;
  const countdown = document.querySelector<HTMLElement>("#countdown")!;
  const status = document.querySelector<HTMLElement>("#status")!;
  const error = document.querySelector<HTMLElement>("#error")!;
  const seatLabel = document.querySelector<HTMLElement>("#seat")!;
  const passwordInput = document.querySelector<HTMLInputElement>("#password")!;
  const nameInput = document.querySelector<HTMLInputElement>("#name")!;
  const jobInput = document.querySelector<HTMLSelectElement>("#job")!;
  const textInput = document.querySelector<HTMLInputElement>("#text")!;
  let password = "";
  let seat: Seat | undefined;
  let cursor = 0;
  let rollCursor = 0;
  let actionCursor = 0;
  let turn: number | undefined;
  let retryTurn: number | undefined;
  let sentTurn: number | undefined;
  let sending = false;

  function showError(cause: unknown) {
    error.textContent = cause instanceof Error ? cause.message : "No se pudo conectar con la mesa.";
  }

  async function request<T>(path: string, body?: object, token?: string): Promise<T> {
    const headers: Record<string, string> = { "X-Astarion-Password": password, "ngrok-skip-browser-warning": "1" };
    if (body) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(api + path, {
      method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
      redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "No se pudo conectar con la mesa.");
    return data as T;
  }

  function append(text: string, kind: string) {
    const line = document.createElement("p");
    line.className = kind;
    line.textContent = text;
    log.append(line);
    log.scrollTop = log.scrollHeight;
  }

  function updateProgress(state: State) {
    progress.hidden = state.phase !== "waiting";
    if (progress.hidden) return;
    const ready = state.party.filter(({ id }) => state.submitted.includes(id));
    const waiting = state.party.filter(({ id }) => state.eligible.includes(id) && !state.submitted.includes(id));
    const names = (players: State["party"]) => players.map(({ name }) => name).join(", ");
    const summary = [ready.length + "/" + (ready.length + waiting.length) + " con acción",
      ...(ready.length ? ["Listo: " + names(ready)] : []),
      ...(waiting.length ? ["Falta: " + names(waiting)] : []),
    ].join(" · ");
    if (readiness.textContent !== summary) readiness.textContent = summary;
    if (state.deadline == null) {
      countdown.textContent = "El tiempo empieza con la primera acción.";
    } else {
      const seconds = Math.max(0, Math.ceil((state.deadline - Date.now()) / 1000));
      const time = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
      countdown.textContent = "Cierra en " + time;
    }
  }

  function updateAction() {
    const disabled = turn === undefined || turn === sentTurn || sending;
    action.querySelector("button")!.disabled = disabled;
    textInput.disabled = disabled;
    retry.hidden = retryTurn === undefined;
    retry.disabled = sending;
  }

  function appendTranscript({ actions, narration, rollResults, party }: State, playerId: string) {
    let nextRoll = 0;
    let nextEntry = 0;
    function appendRolls(through: number) {
      while (nextRoll < rollResults.length && rollResults[nextRoll].seq <= through) {
        append("Dados › " + rollResults[nextRoll++].text, "roll");
      }
    }
    function appendNarration(through: number) {
      while (nextEntry < narration.length && narration[nextEntry].cursor <= through) {
        const entry = narration[nextEntry++];
        appendRolls(entry.seq ?? 0);
        append((entry.kind === "dm" ? "DM › " : "Mesa › ") + entry.text, entry.kind);
      }
    }
    for (const { playerId: sender, text, afterNarration, afterRoll } of actions) {
      appendNarration(afterNarration);
      appendRolls(afterRoll);
      const name = sender === playerId ? "Vos" : party.find(({ id }) => id === sender)?.name;
      if (name) append(name + " › " + text, "player");
    }
    appendNarration(Infinity);
    appendRolls(Infinity);
  }

  async function poll(playerId: string) {
    try {
      const state = await request<State>("?after=" + cursor + "&afterRoll=" + rollCursor + "&afterAction=" + actionCursor);
      appendTranscript(state, playerId);
      cursor = state.cursor;
      rollCursor = state.rollCursor;
      actionCursor = state.actionCursor;
      const orderText = state.turnOrder?.text ?? "";
      turnOrder.hidden = !orderText;
      if (turnOrder.textContent !== orderText) turnOrder.textContent = orderText;
      const explorationText = state.exploration ?? "";
      exploration.hidden = !explorationText;
      if (exploration.textContent !== explorationText) exploration.textContent = explorationText;
      updateProgress(state);
      turn = state.eligible.includes(playerId) && !state.submitted.includes(playerId) ? state.turn : undefined;
      retryTurn = state.phase === "retryable" ? state.turn : undefined;
      updateAction();
      const roll = state.pendingRolls.find((item) => item.playerId === playerId);
      const actor = [...state.party, ...state.combat.monsters].find(({ id }) => id === state.combat.currentActor);
      if (state.phase === "finished") {
        status.textContent = "La partida terminó.";
        return;
      }
      status.textContent = state.phase === "lobby" ? "Esperando jugadores (" + state.party.length + "/" + state.size + ")…"
        : state.phase === "resolving" ? "El DM está resolviendo las acciones…"
          : state.phase === "retryable" ? "Turno " + state.turn + " · Podés reintentar sin volver a enviar tu acción."
            : turn !== undefined && turn !== sentTurn ? "Turno " + turn + " · " + (roll
              ? "Tirada pendiente: " + roll.roll + ". " + roll.instructions
              : "Escribí tu acción.")
              : "Turno " + state.turn + " · " + (state.submitted.includes(playerId)
                ? "Acción recibida."
                : "Esperando a " + (actor?.name ?? "la mesa") + "…");
    } catch {
      turn = undefined;
      retryTurn = undefined;
      updateAction();
      progress.hidden = true;
      status.textContent = "Se perdió la conexión. Reintentando…";
    }
    window.setTimeout(() => void poll(playerId), 1000);
  }

  function showGame(player: Seat) {
    unlock.hidden = true;
    join.hidden = true;
    game.hidden = false;
    seatLabel.textContent = "Jugás como " + player.name + ".";
    void poll(player.playerId);
  }

  unlock.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = unlock.querySelector("button")!;
    button.disabled = true;
    error.textContent = "";
    password = passwordInput.value;
    try {
      const state = await request<State>("?after=0");
      passwordInput.value = "";
      try {
        const saved = sessionStorage.getItem(api);
        if (saved) seat = JSON.parse(saved) as Seat;
      } catch { /* Session storage may be unavailable. */ }
      if (seat && state.party.some(({ id }) => id === seat?.playerId)) showGame(seat);
      else if (state.phase !== "lobby") {
        unlock.hidden = true;
        showError(new Error("Esta mesa ya está completa."));
      } else {
        unlock.hidden = true;
        join.hidden = false;
        nameInput.focus();
      }
    } catch (cause) {
      password = "";
      showError(cause);
    } finally {
      button.disabled = false;
    }
  });

  join.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = join.querySelector("button")!;
    button.disabled = true;
    error.textContent = "";
    try {
      const name = nameInput.value.trim();
      const { playerId, token } = await request<Omit<Seat, "name">>("/join", { name, job: jobInput.value });
      seat = { playerId, token, name };
      try { sessionStorage.setItem(api, JSON.stringify(seat)); } catch { /* Session storage may be unavailable. */ }
      showGame(seat);
    } catch (cause) {
      showError(cause);
    } finally {
      button.disabled = false;
    }
  });

  action.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = textInput.value.trim();
    const current = turn;
    if (!seat || !text || current === undefined || current === sentTurn || sending) return;
    sending = true;
    updateAction();
    error.textContent = "";
    try {
      await request("/actions", { text, turn: current }, seat.token);
      sentTurn = current;
      textInput.value = "";
      if (turn === current) status.textContent = "Acción recibida.";
    } catch (cause) {
      showError(cause);
    } finally {
      sending = false;
      updateAction();
    }
  });

  retry.addEventListener("click", async () => {
    if (!seat || retryTurn === undefined || sending) return;
    sending = true;
    updateAction();
    error.textContent = "";
    try {
      await request("/retry", { turn: retryTurn }, seat.token);
      retryTurn = undefined;
      status.textContent = "El DM está resolviendo las acciones…";
    } catch (cause) {
      showError(cause);
    } finally {
      sending = false;
      updateAction();
    }
  });
}

export const gameScript = `(${webClient.toString()})();`;
