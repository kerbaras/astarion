import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { d20Canon, DmAgent } from "@astarion/dm-agent";
import type { DmModel, Reply } from "@astarion/dm-agent";
import type { CanonEvent, Projection } from "@astarion/engine";
import { d20Ruleset, JOB_SKILLS, WEAPONS } from "@astarion/engine/rulesets/d20";
import type { D20Outcome, D20Proposal } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import { parseCampaignPackage } from "@astarion/package-schema";
import { fingerprint, verifyCanon, verifyReplay } from "./verification.js";

const file = new URL("../../../campaigns/canon-demo/campaign.json", import.meta.url);
const base = parseCampaignPackage(JSON.parse(readFileSync(file, "utf8")));
const queen = base.npcs.find(({ id }) => id === "queen")!;
export const campaign = parseCampaignPackage({
  ...base,
  ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
  encounters: [...base.encounters, {
    id: "queen_fight", name: queen.name,
    statBlocks: [{ id: queen.id, name: queen.name, rank: "E", isBoss: true, zone: "cuerpo_a_cuerpo" }],
  }],
});

type Persona = Extract<D20Proposal, { kind: "create_character" }> & { style: string };
export const players: Persona[] = [
  {
    kind: "create_character", id: "kael", name: "Kael", job: "guerrero", gender: "masculino", startingWeapon: "mandoble",
    stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
    trainedSkills: ["atletismo", "intimidar", "supervivencia"],
    style: "cauteloso; protegés al grupo y pensás antes de actuar",
  },
  {
    kind: "create_character", id: "sora", name: "Sora", job: "asesino", gender: "femenino", startingWeapon: "daga",
    stats: { AGI: 3, PER: 2, VIT: 1, FUE: 0, INT: -1 },
    trainedSkills: ["sigilo", "acrobacia", "percibir"],
    style: "caótica; te mandás con audacia y con humor, pero respetás el turno",
  },
  {
    kind: "create_character", id: "lyra", name: "Lyra", job: "mago", gender: "femenino", startingWeapon: "baston",
    stats: { INT: 3, AGI: 2, PER: 1, VIT: 0, FUE: -1 },
    trainedSkills: ["saber_arcano", "investigar", "percibir"],
    style: "callada; hablás poco y preferís mostrar lo que hacés",
  },
  {
    kind: "create_character", id: "mira", name: "Mira", job: "sanador", gender: "femenino", startingWeapon: "maza",
    stats: { INT: 3, PER: 2, VIT: 1, AGI: 0, FUE: -1 },
    trainedSkills: ["medicina", "persuadir", "percibir"],
    style: "abogada de las reglas; respetás la economía de acciones y pedís que el motor resuelva tus pruebas",
  },
];

export const pricing = {
  source: "https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite",
  tier: "Standard paid tier, text, USD per 1M tokens; output includes thinking",
  input: 0.25, output: 1.50, cached: 0.025,
};

type Usage = { calls: number; inputTokens: number; outputTokens: number; cachedTokens: number; callsWithoutUsage: number };
const emptyUsage = (): Usage => ({ calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, callsWithoutUsage: 0 });
export const createSessionUsage = () => ({ dm: emptyUsage(), players: emptyUsage() });
function collect(usage: Usage, reply: Reply) {
  usage.calls++;
  if (!reply.usage) {
    usage.callsWithoutUsage++;
    return;
  }
  usage.inputTokens += reply.usage.inputTokens;
  usage.outputTokens += reply.usage.outputTokens;
  usage.cachedTokens += reply.usage.cachedTokens ?? 0;
}
export function estimatedUsd(usage: Pick<Usage, "inputTokens" | "outputTokens" | "cachedTokens">) {
  return ((usage.inputTokens - usage.cachedTokens) * pricing.input + usage.cachedTokens * pricing.cached
    + usage.outputTokens * pricing.output) / 1_000_000;
}
export function sessionUsd({ dm, players }: ReturnType<typeof createSessionUsage>) {
  return { dm: estimatedUsd(dm), players: estimatedUsd(players) };
}

type Turn = {
  phase: string; playerId: string; input: string; narration: string; firstSeq: number; lastSeq: number;
  tools: { name: string; args: unknown; eventSeq?: number; error?: string }[];
  guardRepairs: string[];
};
type RuleEvent = Extract<CanonEvent, { type: "rule_resolved" }>;
function excerpt(events: readonly CanonEvent[], transcript: readonly Turn[]) {
  const attacks = events.filter((event): event is RuleEvent => event.type === "rule_resolved"
    && ["attack", "use_skill"].includes(event.payload.action));
  const attack = attacks.find((event) => {
    const out = event.payload.outcome as D20Outcome;
    return out.kind === "attack_resolved" && out.hit;
  }) ?? attacks[0];
  if (!attack) return null;
  const turn = transcript.find(({ firstSeq, lastSeq }) => attack.seq >= firstSeq && attack.seq <= lastSeq);
  if (!turn) return null;
  return {
    input: turn.input, narration: turn.narration, seq: attack.seq, rng: attack.rng,
    outcome: attack.payload.outcome,
  };
}

export async function runSession(
  path: string, seed: number, dmModel: DmModel, playerModel: DmModel, turnCap = 60, usage = createSessionUsage(),
) {
  const wrap = (model: DmModel, bucket: Usage): DmModel => ({
    async generate(...args) {
      const reply = await model.generate(...args);
      collect(bucket, reply);
      return reply;
    },
  });
  const playerAi = wrap(playerModel, usage.players);
  const writer = new SqliteCanonLog(path, d20Ruleset);
  const context = { sessionId: "sim", actor: "dm" };
  const setup = { ...context, actor: "setup" };
  let guardRepairs: string[] = [];
  const auditedDm: DmModel = { async generate(system, messages, tools) {
    const last = messages.at(-1);
    if (last?.role === "user") {
      if (last.text.startsWith("Reescribí la narración")) guardRepairs.push(last.text);
      else if (last.text.startsWith("Reescribí el borrador")) guardRepairs.push(last.text.split("\nProblema: ").at(-1)!);
    }
    return dmModel.generate(system, messages, tools);
  } };
  const dm = new DmAgent(wrap(auditedDm, usage.dm), writer, campaign, context, d20Ruleset);
  const transcript: Turn[] = [];
  const downed = new Set<string>();
  let recorded: Projection;
  let events: CanonEvent[];
  let combatTurns = 0;

  try {
    writer.initialize(campaign, seed, setup);
    writer.record({ type: "move_party", locationId: "crossroads" }, setup);
    for (const { style: _style, kind, ...args } of players) {
      const event = writer.record({ type: "resolve_rule", action: kind, args }, setup);
      assert.equal(event.type, "rule_resolved");
      const outcome = event.payload.outcome as D20Outcome;
      assert.equal(outcome.kind, "character_created");
      writer.record({ type: "set_sheet", playerId: args.id, sheet: outcome.character }, setup);
    }

    const state = () => writer.project();
    const contextView = () => d20Canon(state(), writer.read(), context.sessionId, campaign);
    const speak = async (playerId: string, objective: string) => {
      const persona = players.find(({ id }) => id === playerId)!;
      const { party, combat } = contextView();
      const hero = party.find(({ id }) => id === playerId)!;
      const reply = await playerAi.generate(
        `Sos ${persona.name}, ${persona.job} de nivel 1: ${persona.style}.
Sos jugador, no DM. Respondé en español rioplatense en primera persona, en una o dos frases breves.
Proponé una acción concreta que cumpla el objetivo de este turno; no anuncies tiradas ni resultados.
En combate hay un movimiento de un paso y una acción. Usá IDs de habilidad si elegís una.
Acercate un paso si tu acción lo necesita; no te retires de cuerpo a cuerpo una vez ahí.
Si no te queda maná para la habilidad, usá el arma. Con maná, atacá con una habilidad que conozcas o curá a un aliado si es necesario.
No pidas huir, esperar, conversar con la reina ni hacer más de una acción.`,
        [{ role: "user", text: JSON.stringify({
          objective, previous: transcript.at(-1)?.narration, hero, weapon: WEAPONS[hero.weapon],
          knownSkills: hero.jobSkills.map((id) => JOB_SKILLS[id]),
          party: party.map(({ id, hp, maxHp, caido, zone }) => ({ id, hp, maxHp, caido, zone })), combat,
        }) }], [],
      );
      if (!reply.text?.trim()) throw new Error(`Gemini no devolvió una intervención para ${playerId}`);
      return reply.text.trim();
    };
    const address = async (phase: string, playerId: string, input: string, mode: "exploracion" | "combate") => {
      const firstSeq = writer.read().length + 1;
      const tools: Turn["tools"] = [];
      guardRepairs = [];
      const autoAdvanceCombat = mode === "combate" && phase !== "iniciativa";
      const narration = await dm.turn({ text: input, playerId, mode, autoAdvanceCombat }, (call, result) => {
        tools.push({
          name: call.name, args: call.args,
          ...(result.ok ? { eventSeq: result.event?.seq } : { error: result.error }),
        });
      });
      const lastSeq = writer.read().length;
      transcript.push({ phase, playerId, input, narration, firstSeq, lastSeq, tools, guardRepairs });
    };
    const play = async (phase: string, id: string, goal: string, directive: string, mode: "exploracion" | "combate" = "exploracion") => {
      await address(phase, id, `${await speak(id, goal)}\n\nObjetivo de este turno en la mesa: ${directive}`, mode);
    };

    await play("exploracion", "kael", "Preguntá cómo llegar al calabozo del sur; todavía no te muevas.",
      "consultar por dónde está el calabozo del sur, sin trasladarse.");
    await play("prueba", "sora", "Buscá señales del sendero hacia el sur con Percibir o Supervivencia.",
      "resolver una prueba d20 de percibir o supervivencia antes de cualquier viaje.");
    if (!state().ruleResults.some(({ result }) => result.action === "check" && ["percibir", "supervivencia"].includes(String(result.args.skill)))) {
      await address("prueba", "sora", "La mesa te pide que resuelvas ahora mi prueba de percibir con request_check antes de que el grupo viaje.", "exploracion");
    }
    await play("viaje", "lyra", "Decidí avanzar junto al grupo hacia el calabozo del sur.",
      "mover a todo el grupo de crossroads a southern_dungeon; no iniciar combate aún.");
    if (state().world.partyLocationId !== "southern_dungeon") {
      await address("viaje", "lyra", "El grupo ya decidió moverse al sur, no hacer otra prueba. Usá move_party a southern_dungeon antes de narrar.", "exploracion");
    }
    if (state().world.partyLocationId === "southern_dungeon") {
      await play("iniciativa", "mira", "Enfrentá a la reina druida junto al grupo; la pelea empieza.",
        "iniciar el combate de kael, sora, lyra y mira contra queen con start_combat; después narrar la iniciativa sin jugar los turnos de los héroes.",
        "combate");
      if (!contextView().combat.active && state().world.npcs.get("queen")?.alive) {
        await address("iniciativa", "mira", "El combate empieza ahora. Usá start_combat con kael, sora, lyra, mira y queen antes de narrar.", "combate");
      }
    }

    while (combatTurns < turnCap) {
      const { combat, party } = contextView();
      if (!combat.active || !combat.currentActor) break;
      combatTurns++;
      const actor = combat.currentActor;
      const hero = party.find(({ id }) => id === actor);
      if (actor === "queen") {
        await address("turno_boss", "kael",
          "Pausa de mesa: jugá el turno de la reina. Usá attack para cada acción disponible, eligiendo al héroe en pie con menos vida que esté en cuerpo a cuerpo. Después de derribarlo, elegí a otro héroe en pie a alcance. Si no hay un objetivo a alcance, no inventes ataques.", "combate");
      } else if (hero?.caido) {
        await address("turno_caido", actor,
          "Estoy caído y no puedo actuar. No hagas otra tirada ni describas una salvación si la mesa no confirma una.", "combate");
      } else if (hero && combat.actionsRemaining === 0) {
        await address("ceder_turno", actor, "No me queda una acción. Termino mi turno.", "combate");
      } else if (hero) {
        await play("turno_heroe", actor, "Jugá tu turno contra la reina. Usá un movimiento si hace falta y una acción.",
          `resolver el movimiento y la única acción que pide ${actor}, usando herramientas d20. No juegues otro turno. Si un ataque o habilidad ofensiva se rechaza, intentá un ataque con el arma equipada si está a alcance.`,
          "combate");
      } else break;
    }

    if (!contextView().combat.active) {
      const dead = state().world.npcs.get("queen")?.alive === false;
      await play("epilogo", "sora", "Preguntá qué actitud tienen ahora los druidas y si el calabozo sigue al sur.",
        `consultar la actitud canónica de druids y la ubicación de southern_dungeon con look_up.${dead ? " Usá advance_beat para avanzar al hito gate." : ""}`);
      if (dead && state().sessions.get(context.sessionId)?.sceneId !== "gate") {
        await address("epilogo", "sora", "La reina cayó y ya consultamos el canon. Usá advance_beat con el hito gate antes de narrar.", "exploracion");
      }
    }
    recorded = state();
    events = writer.read();
    for (const event of events) {
      if (event.type !== "sheet_set") continue;
      if (event.payload.sheet.caido === true) downed.add(event.payload.playerId);
    }
  } finally {
    writer.close();
  }

  let replaySha256: string | null = null;
  let replayError: string | null = null;
  try {
    replaySha256 = fingerprint(verifyReplay(path, recorded));
  } catch (error) {
    replayError = error instanceof Error ? error.message : String(error);
  }
  const verification = verifyCanon(events, transcript, context.sessionId);
  const final = d20Canon(recorded, events, context.sessionId, campaign);
  const queenDefeated = recorded.world.npcs.get("queen")?.alive === false;
  const outcome = queenDefeated ? "party_won" : final.combat.active ? "turn_cap"
    : verification.combats ? "party_defeated" : "no_combat";
  return {
    file: basename(path), seed, outcome, queenDefeated, combatTurns, queenHp: final.combat.monsters[0]?.hp ?? null,
    dungeon: recorded.world.locations.get("southern_dungeon")?.name, druids: recorded.world.factions.get("druids")?.attitude,
    heroesDowned: [...downed], events: events.length, verification, replaySha256, replayError,
    usage, usd: sessionUsd(usage),
    combatExcerpt: excerpt(events, transcript), transcript,
  };
}

export type SessionResult = Omit<Awaited<ReturnType<typeof runSession>>, "transcript">;
