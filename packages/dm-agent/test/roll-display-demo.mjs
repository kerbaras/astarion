import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createGameServer } from "../dist/src/serve.js";
import { model, seed } from "./roll-display-model.mjs";

function play() {
  const mock = fileURLToPath(new URL("./roll-display-cli-mock.mjs", import.meta.url));
  const result = spawnSync("pnpm", ["dm", "play", "--log", ":memory:", "--provider", "gemini", "--seed", String(seed), "--dados", "auto"], {
    cwd: new URL("../../../", import.meta.url),
    env: { ...process.env, GEMINI_API_KEY: "offline-demo", NODE_OPTIONS: `--import="${mock}"` },
    input: [
      "Examino las raíces.", "Voy al sur.", "Desafío a la reina.", "Me acerco y ataco a la reina.",
      "Cedo el turno.", "Que ataque la reina.", "Tomo una poción de vida.", "/salir", "",
    ].join("\n"),
    encoding: "utf8", timeout: 20000,
  });
  if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
  console.log(`$ pnpm dm play --log :memory: --provider gemini --seed ${seed} --dados auto`);
  console.log(result.stdout.split("\n").filter((line) => /^(La aventura|Ana>|DM>|\[combate\]|\[tirada\])/.test(line)).join("\n"));
}

async function hosted() {
  const dataDir = mkdtempSync(join(tmpdir(), "astarion-roll-display-"));
  const hostToken = "offline-demo";
  const { server, close } = createGameServer(model, { seed, timeoutMs: 10000, hostToken, dataDir, audit() {} });
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = async (path, body, token) => {
      const result = await fetch(base + path, {
        method: body ? "POST" : "GET", body: body && JSON.stringify(body),
        headers: { ...(body && { "content-type": "application/json" }), ...(token && { authorization: `Bearer ${token}` }) },
      });
      if (!result.ok) throw new Error(`${path}: HTTP ${result.status}`);
      return result.json();
    };
    const { gameId } = await request("/games", { size: 3 }, hostToken);
    const table = `/games/${gameId}`;
    const seats = new Map();
    console.log(`Hosted HTTP table · 127.0.0.1 · seed ${seed}`);
    for (const [name, job] of [["Tomás", "guerrero"], ["Lena", "mago"], ["Mira", "sanador"]]) {
      const { playerId, token } = await request(table + "/join", { name, job });
      seats.set(playerId, { name, token });
    }
    async function act(turn, id, text) {
      const { name, token } = seats.get(id);
      await request(table + "/actions", { turn, text }, token);
      console.log(`${name}> ${text}`);
    }
    let cursor = 1, rollCursor = 0;
    async function read(turn) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const state = await request(`${table}?after=${cursor}&afterRoll=${rollCursor}`, undefined, hostToken);
        if (state.turn === turn && state.phase === "waiting") {
          console.log(`GET /games/<id> → HTTP 200 · turno ${turn}`);
          for (const { text } of state.narration) console.log(`DM> ${text}`);
          console.log(`combat.currentActor: ${state.combat.currentActor}`);
          console.log(`combat.initiative: ${state.combat.initiative.join(" → ")}`);
          if (state.turnOrder) console.log(state.turnOrder.text);
          for (const { text } of state.rollResults ?? []) console.log(`[tirada] ${text}`);
          cursor = state.cursor;
          rollCursor = state.rollCursor ?? 0;
          return state;
        }
        await delay(25);
      }
      throw new Error(`Table did not reach turn ${turn}`);
    }
    await act(1, "hero_1", "Viajo al sur y cargo contra la reina.");
    await act(1, "hero_2", "Tomo una poción de vida.");
    await act(1, "hero_3", "Sigo a Tomás.");
    let state = await read(2);
    for (let step = 0; step < 8; step++) {
      const { currentActor } = state.combat;
      const supported = state.party.find(({ id }) => id === "hero_1");
      const wounded = supported.hp < supported.maxHp;
      const heal = currentActor === "hero_3" && wounded;
      const text = heal ? "Uso curar en Tomás." : currentActor === "hero_2" ? "Examino las raíces." : "Espero.";
      await act(state.turn, currentActor, text);
      state = await read(state.turn + 1);
      if (heal && state.party.find(({ id }) => id === "hero_1").hp > supported.hp) return;
    }
    throw new Error("The scripted healer did not restore HP");
  } finally {
    await close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

if (process.argv[2] === "cli") play();
else if (process.argv[2] === "hosted") await hosted();
else throw new Error("Select cli or hosted");
