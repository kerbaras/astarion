import type { MultiplayerGame } from "@astarion/chatroom/multiplayer";
import type { Submission } from "@astarion/chatroom/table-protocol";

export const gamePage = `<!doctype html>
<html lang="es">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Astarion · Mesa</title>
<style>
  :root { color-scheme: dark; font: 16px/1.55 ui-monospace, monospace; }
  body { margin: 0; background: #13161c; color: #edf0f5; }
  main { max-width: 48rem; margin: 2rem auto; padding: 0 1rem; }
  h1 { margin-bottom: 0; }
  form, #log { background: #202631; border: 1px solid #4d5563; border-radius: .5rem; padding: 1rem; }
  label { display: block; margin-top: .5rem; }
  input, select, button { font: inherit; padding: .45rem .7rem; margin: .25rem 0; max-width: 100%; }
  input { width: 26rem; box-sizing: border-box; }
  #turn-order { margin: 0 0 .75rem; padding: .5rem .75rem; border-left: .2rem solid #d7dea1; background: #202631; color: #d7dea1; overflow-wrap: anywhere; }
  main:has(#game:not([hidden])) { max-width: 76rem; }
  .table-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 22rem); gap: 1rem; align-items: start; }
  #panels { display: grid; gap: .75rem; }
  #panels[hidden] { display: none; }
  .panel { background: #202631; border: 1px solid #4d5563; border-radius: .5rem; padding: .7rem 1rem; overflow-wrap: anywhere; }
  .panel h2 { margin: 0; color: #d7dea1; font-size: .85rem; }
  .panel h3 { margin: .25rem 0; font-size: 1.1rem; }
  .panel p { margin: .35rem 0; font-size: .9rem; white-space: pre-line; }
  #sheet-vitals { color: #a9e1ce; }
  @media (max-width: 48rem) { .table-layout { grid-template-columns: minmax(0, 1fr); } }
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
  #recovery-link { overflow-wrap: anywhere; }
</style>
<script src="/app.js" defer></script>
<main>
  <h1>Astarion</h1>
  <p>Mesa abierta · aventura por texto</p>
  <p id="error" role="alert"></p>
  <form id="unlock" hidden>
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
    <div class="table-layout">
    <div>
    <div id="log" role="log" aria-label="Narración, acciones y tiradas de la mesa" tabindex="0"></div>
    <div id="turn-progress" hidden>
      <strong id="readiness" role="status"></strong>
      <span id="countdown" role="timer"></span>
    </div>
    <p id="status" role="status"></p>
    <button id="start" type="button" hidden>Empezar la partida</button>
    <button id="retry" type="button" hidden>Reintentar turno</button>
    <form id="action">
      <label for="text">Tu acción</label>
      <input id="text" required maxlength="1000" autocomplete="off" disabled>
      <button disabled>Enviar</button>
      <button id="ready" type="button" disabled>Pasar</button>
    </form>
    <button id="recovery" type="button">Recuperar en otra pestaña</button>
    <a id="recovery-link" hidden rel="noreferrer">Abrir enlace de un solo uso (5 minutos)</a>
    </div>
    <aside id="panels" aria-label="Escena y ficha" hidden>
      <section class="panel" id="scene-panel" aria-labelledby="scene-heading" hidden>
        <h2 id="scene-heading">Escena</h2>
        <h3 id="scene-name"></h3>
        <p id="scene-frame" hidden></p>
        <p id="scene-clues"></p>
      </section>
      <section class="panel" aria-labelledby="sheet-heading">
        <h2 id="sheet-heading">Tu ficha</h2>
        <h3 id="sheet-name"></h3>
        <p id="sheet-vitals"></p>
        <p id="sheet-stats"></p>
        <p id="sheet-skills"></p>
        <p id="sheet-inventory"></p>
      </section>
    </aside>
    </div>
  </section>
</main>
</html>`;

function webClient() {
  type State = ReturnType<MultiplayerGame["playerState"]> & { pauseReason?: string };
  type Seat = ReturnType<MultiplayerGame["join"]> & { name: string };
  const link = location.pathname.replace(/\/$/, "").split("/").at(-1)!;
  // A short link carries the game's 16 random bytes in base64url instead of `game_` and hex.
  const api = "/games/" + (link.startsWith("game_") ? link : "game_" + Array.from(atob(link.replace(/-/g, "+").replace(/_/g, "/")),
    (char) => char.charCodeAt(0).toString(16).padStart(2, "0")).join(""));
  let recoveryCode = new URLSearchParams(location.hash?.slice(1)).get("recovery");
  if (recoveryCode) history.replaceState(null, "", location.pathname);
  const unlock = document.querySelector<HTMLFormElement>("#unlock")!;
  const join = document.querySelector<HTMLFormElement>("#join")!;
  const action = document.querySelector<HTMLFormElement>("#action")!;
  const retry = document.querySelector<HTMLButtonElement>("#retry")!;
  const start = document.querySelector<HTMLButtonElement>("#start")!;
  const game = document.querySelector<HTMLElement>("#game")!;
  const log = document.querySelector<HTMLElement>("#log")!;
  const turnOrder = document.querySelector<HTMLElement>("#turn-order")!;
  const panels = document.querySelector<HTMLElement>("#panels")!;
  const scenePanel = document.querySelector<HTMLElement>("#scene-panel")!;
  const progress = document.querySelector<HTMLElement>("#turn-progress")!;
  const readiness = document.querySelector<HTMLElement>("#readiness")!;
  const countdown = document.querySelector<HTMLElement>("#countdown")!;
  const ready = document.querySelector<HTMLButtonElement>("#ready")!;
  const recovery = document.querySelector<HTMLButtonElement>("#recovery")!;
  const recoveryLink = document.querySelector<HTMLAnchorElement>("#recovery-link")!;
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
  let canKeepSending = false;
  let canPass = false;
  let retryTurn: number | undefined;
  let pendingRollId: string | undefined;
  let lastInput: Submission | undefined;
  let sending = false;

  class RequestError extends Error {
    constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
  }

  function showError(cause: unknown) {
    error.textContent = cause instanceof Error ? cause.message : "No se pudo conectar con la mesa.";
  }

  async function request<T>(path: string, body?: object, token?: string): Promise<T> {
    const headers: Record<string, string> = { "ngrok-skip-browser-warning": "1" };
    if (password) headers["X-Astarion-Password"] = password;
    if (body) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(api + path, {
      method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
      redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json();
    if (!response.ok) throw new RequestError(response.status, data.error ?? "No se pudo conectar con la mesa.", data.code);
    return data as T;
  }

  function append(text: string, kind: string) {
    const line = document.createElement("p");
    line.className = kind;
    line.textContent = text;
    log.append(line);
    log.scrollTop = log.scrollHeight;
  }

  function updatePanels(data?: State["panels"]) {
    const { scene, sheet } = data ?? {};
    panels.hidden = !sheet;
    scenePanel.hidden = !scene;
    const setText = (id: string, text: string) => {
      const element = document.querySelector<HTMLElement>("#" + id)!;
      element.hidden = !text;
      if (element.textContent !== text) element.textContent = text;
    };
    setText("scene-name", scene?.name ?? "");
    setText("scene-frame", scene?.frame ?? "");
    setText("scene-clues", scene ? "Pistas: " + (scene.clues.join("; ") || "ninguna descubierta acá.") : "");
    setText("sheet-name", sheet ? sheet.name + " · " + sheet.job : "");
    setText("sheet-vitals", sheet ? `${sheet.hp}/${sheet.maxHp} PV · ${sheet.mp}/${sheet.maxMp} PM · Inspiración ${sheet.inspiration ?? 0}\nNivel ${sheet.level} · ${sheet.xp} XP` : "");
    setText("sheet-stats", sheet?.stats.join(" · ") ?? "");
    setText("sheet-skills", sheet ? "Habilidades: " + (sheet.skills.join(", ") || "ninguna") : "");
    setText("sheet-inventory", sheet ? "Inventario: " + (sheet.inventory.join(", ") || "vacío") : "");
  }

  function updateProgress(state: State) {
    progress.hidden = state.phase !== "waiting";
    if (progress.hidden) return;
    const ready = state.readiness.filter((seat) => seat.ready);
    const waiting = state.readiness.filter((seat) => state.eligible.includes(seat.playerId) && !seat.ready);
    const names = (seats: State["readiness"]) => seats.map(({ playerId, present }) =>
      (state.party.find(({ id }) => id === playerId)?.name ?? playerId) + (present ? "" : " (sin conexión)")).join(", ");
    const summary = [state.submitted.length + "/" + (ready.length + waiting.length) + " con acción",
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
    const disabled = turn === undefined || sending;
    action.querySelector("button")!.disabled = disabled;
    textInput.disabled = disabled;
    ready.disabled = disabled || !canPass;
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

  async function poll(player: Seat) {
    const playerId = player.playerId;
    try {
      const state = await request<State>("?after=" + cursor + "&afterRoll=" + rollCursor + "&afterAction=" + actionCursor,
        undefined, player.token);
      appendTranscript(state, playerId);
      cursor = state.cursor;
      rollCursor = state.rollCursor;
      actionCursor = state.actionCursor;
      const orderText = state.turnOrder?.text ?? "";
      turnOrder.hidden = !orderText;
      if (turnOrder.textContent !== orderText) turnOrder.textContent = orderText;
      updatePanels(state.panels);
      updateProgress(state);
      const roll = state.pendingRolls.find((item) => item.playerId === playerId);
      const confirmed = state.readiness.find((item) => item.playerId === playerId)?.ready;
      const awaitingInput = !state.pauseReason && !state.paused && state.eligible.includes(playerId) && !confirmed;
      canKeepSending = !state.pauseReason && !state.paused && (state.freeFlow || state.canAside);
      canPass = awaitingInput && !roll && !state.canAside;
      turn = canKeepSending || awaitingInput ? state.turn : undefined;
      pendingRollId = state.pauseReason || state.paused ? undefined : roll?.rollId;
      retryTurn = !state.pauseReason && !state.paused && state.phase === "retryable" ? state.turn : undefined;
      updateAction();
      const actor = [...state.party, ...state.combat.monsters].find(({ id }) => id === state.combat.currentActor);
      if (state.phase === "finished") {
        recovery.disabled = true;
        recoveryLink.hidden = true;
        status.textContent = "La partida terminó.";
        return;
      }
      const pauseStatus = state.paused
        ? state.pause?.cause === "narration"
          ? "Pausa del narrador: tu asiento sigue conectado y tus acciones están a salvo. El anfitrión puede reintentar la narración sin repetir acciones."
          : "Mesa en pausa: tu asiento sigue conectado y tus acciones están a salvo."
        : undefined;
      start.hidden = state.phase !== "lobby";
      status.textContent = state.pauseReason ?? pauseStatus ?? (state.phase === "lobby"
        ? "Sala abierta · En la mesa: " + state.party.map(({ name }) => name).join(", ") + ". Cuando estén todos, empiecen la partida."
        : state.phase === "resolving" ? (canKeepSending ? "El DM está resolviendo; podés seguir enviando mensajes." : "El DM está resolviendo las acciones…")
          : state.phase === "retryable" ? "Turno " + state.turn + " · Podés reintentar sin volver a enviar tu acción."
            : turn !== undefined ? "Turno " + turn + " · " + (roll
              ? "Tirada pendiente: " + roll.roll + ". " + roll.instructions
              : canKeepSending ? "Escribí tu mensaje." : "Escribí tu acción.")
              : "Turno " + state.turn + " · " + (state.submitted.includes(playerId) ? "Acción recibida."
                : confirmed ? "Confirmado: pasaste." : "Esperando a " + (actor?.name ?? "la mesa") + "…"));
    } catch (cause) {
      turn = undefined;
      retryTurn = undefined;
      updateAction();
      progress.hidden = true;
      if (cause instanceof RequestError && cause.status === 401) {
        updatePanels();
        if (cause.code === "invalid_password") {
          password = "";
          game.hidden = true;
          unlock.hidden = false;
          showError(cause);
          return;
        }
        if (cause.code === "invalid_seat") {
          seat = undefined;
          status.textContent = "Esta pestaña ya no tiene acceso al asiento. Usá un enlace de recuperación o recargá la página.";
          recovery.disabled = true;
          recoveryLink.hidden = true;
          return;
        }
      }
      status.textContent = "Se perdió la conexión. Reintentando…";
    }
    window.setTimeout(() => void poll(player), 1000);
  }

  function showGame(player: Seat) {
    unlock.hidden = true;
    join.hidden = true;
    game.hidden = false;
    seatLabel.textContent = "Jugás como " + player.name + ".";
    void poll(player);
  }

  function remember(player: Seat) {
    seat = player;
    showGame(player);
  }

  // The host remembers this browser's seat and typed password in cookies, so a reload sits straight back down.
  async function enter() {
    error.textContent = "";
    try {
      if (recoveryCode) {
        const player = await request<Seat>("/recover", { code: recoveryCode });
        recoveryCode = null;
        remember(player);
      } else {
        let stored: string | undefined;
        try { stored = (JSON.parse(sessionStorage.getItem(api) ?? "null") as Seat | null)?.token; } catch { /* Storage is optional. */ }
        // A seat the page kept in tab storage before the host remembered devices by cookie is handed over once.
        const mine = await request<Seat>("/me", undefined, stored).catch((cause) => {
          if (cause instanceof RequestError && cause.code === "invalid_seat") return undefined;
          throw cause;
        });
        try { sessionStorage.removeItem(api); } catch { /* Storage is optional. */ }
        if (mine) remember(mine);
        else if ((await request<Pick<State, "phase">>("/lobby")).phase !== "lobby") {
          throw new Error("La partida ya empezó. Usá un enlace para recuperar tu asiento.");
        } else {
          unlock.hidden = true;
          join.hidden = false;
          nameInput.focus();
        }
      }
      unlock.hidden = true;
      passwordInput.value = "";
    } catch (cause) {
      if (cause instanceof RequestError && cause.code === "invalid_password") {
        unlock.hidden = false;
        if (password) showError(cause);
        password = "";
        return;
      }
      showError(cause);
    }
  }

  unlock.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = unlock.querySelector("button")!;
    button.disabled = true;
    password = passwordInput.value;
    try { await enter(); } finally { button.disabled = false; }
  });

  start.addEventListener("click", async () => {
    if (!seat) return;
    start.disabled = true;
    try {
      await request("/start", {}, seat.token);
      start.hidden = true;
    } catch (cause) {
      showError(cause);
    } finally {
      start.disabled = false;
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
      remember({ playerId, token, name });
    } catch (cause) {
      showError(cause);
    } finally {
      button.disabled = false;
    }
  });

  async function sendInput(candidate: Submission) {
    if (!seat || sending) return;
    if (lastInput && JSON.stringify({ ...lastInput, inputId: candidate.inputId }) === JSON.stringify(candidate)) {
      candidate = lastInput;
    }
    lastInput = candidate;
    sending = true;
    updateAction();
    error.textContent = "";
    try {
      await request("/messages", candidate, seat.token);
      lastInput = undefined;
      if (candidate.kind !== "ready") textInput.value = "";
      if (turn === candidate.turn) {
        if (!canKeepSending) turn = undefined;
        canPass = false;
        status.textContent = candidate.kind === "ready" ? "Confirmado: pasaste." : "Acción recibida.";
      }
    } catch (cause) {
      showError(cause);
    } finally {
      sending = false;
      updateAction();
    }
  }

  function nextInputId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  action.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = textInput.value.trim();
    if (!text || turn === undefined) return;
    const inputId = nextInputId();
    const answer = /^\/tirar(?:\s+([\s\S]+))?$/i.exec(text);
    await sendInput(pendingRollId && answer
      ? { kind: "roll", turn, inputId, rollId: pendingRollId, ...(answer[1] && { answer: answer[1] }) }
      : { kind: "action", turn, inputId, text });
  });

  ready.addEventListener("click", async () => {
    if (turn !== undefined && canPass) await sendInput({ kind: "ready", turn, inputId: nextInputId() });
  });

  void enter();

  recovery.addEventListener("click", async () => {
    if (!seat) return;
    try {
      const { code } = await request<{ code: string }>("/recovery", {}, seat.token);
      recoveryLink.href = location.pathname + "#recovery=" + code;
      recoveryLink.target = "_blank";
      recoveryLink.hidden = false;
    } catch (cause) {
      showError(cause);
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
