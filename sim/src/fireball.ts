import { createHash } from "node:crypto";
import { replay } from "@astarion/engine";
import type { CanonEvent, Command } from "@astarion/engine";
import {
  calcLevel1Hp, calcLevel1Mp, calcLevelUpHpGain, calcLevelUpMpGain, createMonster, d20Ruleset, JOB_SKILLS, JOBS,
} from "@astarion/engine/rulesets/d20";
import type { CharacterSheet, JobId, MonsterRankId, SkillId, StatBlock, WeaponId, ZoneId } from "@astarion/engine/rulesets/d20";
import { SqliteCanonLog } from "@astarion/engine/sqlite";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import type { DmModel, Message, Tool } from "@astarion/dm-agent";
import { advanceCombat } from "@astarion/dm-agent/combat-driver";
import { planTurn } from "@astarion/dm-agent/turn-plan";
import type { TurnPlanIntent } from "@astarion/dm-agent/turn-plan";
import { executeTurnPlan } from "@astarion/dm-agent/turn-plan-executor";

/** One FIREBALL triple (lara-martin/FIREBALL, CC BY 4.0), keeping only the fields the conversion reads. */
export type FireballActor = {
  name: string; hp: string; class: string | null; race: string | null; attacks?: string | null; controller_id: string;
};
export type FireballTriple = {
  speaker_id: string;
  before_utterances: string[];
  combat_state_before: FireballActor[];
  current_actor: FireballActor | null;
  commands_norm: string[];
  automation_results: string[];
  targets_after: FireballActor[] | null;
};

type Action =
  | { kind: "attack"; weapon: WeaponId; label: string }
  | { kind: "skill"; job: JobId; skill: string; label: string; heal: boolean };

export type Combatant = { name: string; race: string | null; hp: number; maxHp: number };
/** A FIREBALL turn the converter can express as one Astarion intent, before translation. */
export type Candidate = {
  id: string;
  ref: { file: string; line: number };
  command: string;
  result: string;
  utterance: string;
  action: Action;
  actor: Combatant & { job: JobId; level: number; weapon: WeaponId };
  target: Combatant & { ally: boolean };
  allies: (Combatant & { job: JobId; level: number; weapon: WeaponId })[];
  foes: Combatant[];
};

export type Translation = {
  usable: boolean;
  text: string;
  names: { source: string; target: string; kind: string }[];
};

const WEAPON_PATTERNS: [RegExp, WeaponId][] = [
  [/\b(?:long|short|cross|hand ?cross)?bow\b|\blongbow|\bshortbow|\bcrossbow/u, "arco"],
  [/\bgreat ?(?:sword|axe|club)|\bmaul\b|\bglaive\b|\bhalberd\b|\bpike\b|\bclaymore\b|\bzweihander\b/u, "mandoble"],
  [/\bdaggers?\b|\bdirk\b|\bknife\b|\bkunai\b/u, "daga"],
  [/\bquarterstaff\b|\bstaff\b/u, "baston"],
  [/\bmace\b|\bwarhammer\b|\bhammer\b|\bmorningstar\b|\bflail\b|\bclub\b/u, "maza"],
  [/\b(?:long|short|broad)?sword\b|\brapier\b|\bscimitar\b|\bkatana\b|\b(?:battle|hand)?axe\b|\bsickle\b|\bwhip\b/u, "espada"],
];

/** Single-target spells with a close Astarion job skill; area and buff spells have no faithful mapping and are skipped. */
const SPELLS: Record<string, { job: JobId; skill: string; heal?: true }> = {
  "fire bolt": { job: "mago", skill: "proyectil_arcano" },
  "eldritch blast": { job: "mago", skill: "proyectil_arcano" },
  "magic missile": { job: "mago", skill: "proyectil_arcano" },
  "chromatic orb": { job: "mago", skill: "proyectil_arcano" },
  "acid splash": { job: "mago", skill: "proyectil_arcano" },
  "produce flame": { job: "mago", skill: "proyectil_arcano" },
  "chill touch": { job: "mago", skill: "proyectil_arcano" },
  "witch bolt": { job: "mago", skill: "descarga_conmocionante" },
  "shocking grasp": { job: "mago", skill: "descarga_conmocionante" },
  "ray of frost": { job: "mago", skill: "lanza_de_escarcha" },
  "frostbite": { job: "mago", skill: "lanza_de_escarcha" },
  "vicious mockery": { job: "mago", skill: "terror_arcano" },
  "dissonant whispers": { job: "mago", skill: "terror_arcano" },
  "mind sliver": { job: "mago", skill: "terror_arcano" },
  "tasha's mind whip": { job: "mago", skill: "terror_arcano" },
  "poison spray": { job: "mago", skill: "nube_toxica" },
  "ray of sickness": { job: "mago", skill: "nube_toxica" },
  "disintegrate": { job: "mago", skill: "desintegrar" },
  "sacred flame": { job: "sanador", skill: "llama_sagrada" },
  "toll the dead": { job: "sanador", skill: "llama_sagrada" },
  "guiding bolt": { job: "sanador", skill: "llama_sagrada" },
  "inflict wounds": { job: "sanador", skill: "castigo_radiante" },
  "cure wounds": { job: "sanador", skill: "curar", heal: true },
  "healing word": { job: "sanador", skill: "curar", heal: true },
};

const CLASS_JOBS: [RegExp, JobId][] = [
  [/^(?:fighter|barbarian|paladin|blood ?hunter|knight|swordsaint)$/u, "guerrero"],
  [/^(?:rogue|ranger|monk|hunter)$/u, "asesino"],
  [/^(?:wizard|sorcerer|warlock|artificer|witch)$/u, "mago"],
  [/^(?:cleric|druid|bard)$/u, "sanador"],
];

const STATS: Record<JobId, StatBlock> = {
  guerrero: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
  asesino: { AGI: 3, PER: 2, VIT: 1, FUE: 0, INT: -1 },
  mago: { INT: 3, AGI: 2, PER: 1, VIT: 0, FUE: -1 },
  sanador: { INT: 3, PER: 2, VIT: 1, AGI: 0, FUE: -1 },
};
const TRAINED: Record<JobId, SkillId[]> = {
  guerrero: ["atletismo", "intimidar", "supervivencia"],
  asesino: ["sigilo", "acrobacia", "percibir"],
  mago: ["saber_arcano", "investigar", "percibir"],
  sanador: ["medicina", "persuadir", "percibir"],
};
const DEFAULT_WEAPON: Record<JobId, WeaponId> = { guerrero: "espada", asesino: "daga", mago: "baston", sanador: "maza" };
const MELEE = new Set<WeaponId>(["espada", "mandoble", "maza", "baston"]);

export function parseHp(hp: string): { hp: number; maxHp: number } | undefined {
  const match = /<(-?\d+)\/(\d+) HP/u.exec(hp);
  if (!match) return undefined;
  const [current, max] = [Number(match[1]), Number(match[2])];
  return max > 0 ? { hp: Math.max(0, current), maxHp: max } : undefined;
}

export function weaponFor(name: string): WeaponId | undefined {
  const lower = name.toLowerCase();
  return WEAPON_PATTERNS.find(([pattern]) => pattern.test(lower))?.[1];
}

/** The job and level of a D&D class string such as "Fighter 5/Rogue 3": the highest-level class decides, levels halve. */
export function classJob(classes: string): { job: JobId; level: number } | undefined {
  const entries = [...classes.matchAll(/([A-Za-z][A-Za-z ]*?)\s+(\d+)/gu)]
    .map(([, name, level]) => ({ name: name.trim().toLowerCase(), level: Number(level) }))
    .sort((a, b) => b.level - a.level);
  const total = entries.reduce((sum, { level }) => sum + level, 0);
  const job = entries.map(({ name }) => CLASS_JOBS.find(([pattern]) => pattern.test(name))?.[1]).find(Boolean);
  return job && total > 0 ? { job, level: Math.min(10, Math.max(1, Math.ceil(total / 2))) } : undefined;
}

function resolvedAction(result: string, job: JobId): Action | undefined {
  const attack = /^.+? attacks with an? (.+?)!/u.exec(result);
  if (attack) {
    const weapon = weaponFor(attack[1]);
    return weapon && { kind: "attack", weapon, label: attack[1] };
  }
  const cast = /^.+? casts (.+?)!/u.exec(result);
  const spell = cast && SPELLS[cast[1].toLowerCase()];
  if (!cast || !spell || (spell.job !== job && !spell.heal && job !== "sanador")) return undefined;
  const caster = spell.job === "mago" && job === "sanador" ? undefined : spell;
  return caster && { kind: "skill", job: caster.job, skill: caster.skill, label: cast[1], heal: caster.heal === true };
}

const isCommand = (line: string) => /^\s*[!./,]|```|https?:|^\s*\(|^\s*\/\//u.test(line);

/** Why a triple is not convertible, or the candidate it becomes. */
export function selectTriple(triple: FireballTriple, ref: Candidate["ref"]): Candidate | string {
  if (triple.commands_norm.length !== 1) return "multiple_commands";
  const command = triple.commands_norm[0].trim();
  if (!/^!(?:i(?:nit)? )?(?:a|attack|cast)\s/u.test(command)) return "unsupported_command";
  if ((command.match(/-t\s/gu) ?? []).length > 1) return "multiple_targets";
  const current = triple.current_actor;
  if (!current?.class || current.controller_id !== triple.speaker_id) return "not_players_turn";
  const self = triple.combat_state_before.find(({ name }) => name === current.name);
  const result = triple.automation_results[0] ?? "";
  if (!self || !result.startsWith(`${current.name} `)) return "actor_mismatch";
  const actorClass = classJob(current.class);
  if (!actorClass) return "unknown_class";
  const action = resolvedAction(result, actorClass.job);
  if (!action) return "unmapped_action";
  const targets = triple.targets_after ?? [];
  if (targets.length !== 1) return "target_count";
  const targetState = triple.combat_state_before.find(({ name }) => name === targets[0].name);
  const ally = action.kind === "skill" && action.heal;
  if (!targetState || (ally ? !targetState.class : targetState.class !== null || !targetState.race)) return "target_side";
  const utterance = (triple.before_utterances.at(-1) ?? "").replace(/\s+/gu, " ").trim();
  const words = utterance.match(/\p{L}+/gu) ?? [];
  if (isCommand(utterance) || words.length < 4 || utterance.length > 280) return "no_declaration";
  const job = action.kind === "skill" ? action.job : actorClass.job;
  const level = Math.max(actorClass.level, action.kind === "skill" ? skillLevel(job, action.skill) : 1);
  const hero = (actor: FireballActor) => {
    const hp = parseHp(actor.hp);
    const fromClass = actor.class ? classJob(actor.class) : undefined;
    if (!hp || hp.hp <= 0 || !fromClass) return [];
    const weapon = (actor.attacks ?? "").split(",").map(weaponFor).find(Boolean) ?? DEFAULT_WEAPON[fromClass.job];
    return [{ name: actor.name, race: actor.race, ...hp, ...fromClass, weapon }];
  };
  const actorHp = parseHp(self.hp);
  const targetHp = parseHp(targetState.hp);
  if (!actorHp || actorHp.hp <= 0 || !targetHp || (!ally && targetHp.hp <= 0)) return "down";
  const weapon = action.kind === "attack" ? action.weapon : DEFAULT_WEAPON[job];
  const allies = triple.combat_state_before.filter((actor) => actor.class && actor.name !== current.name).flatMap(hero);
  const foes = triple.combat_state_before.filter((actor) => actor.class === null && actor.race)
    .flatMap((actor) => {
      const hp = parseHp(actor.hp);
      return hp && hp.hp > 0 ? [{ name: actor.name, race: actor.race, ...hp }] : [];
    });
  if (!foes.length) return "no_foes";
  if (allies.length > 5 || foes.length > 8) return "crowded";
  if (ally && !allies.some(({ name }) => name === targetState.name) && targetState.name !== current.name) return "target_side";
  const id = createHash("sha256").update(JSON.stringify([ref.file, ref.line, command, utterance])).digest("hex").slice(0, 16);
  return {
    id, ref, command, result: result.split("\n")[0], utterance, action,
    actor: { name: current.name, race: self.race, ...actorHp, job, level, weapon },
    target: { name: targetState.name, race: targetState.race, ...targetHp, ally },
    allies, foes,
  };
}

function skillLevel(job: JobId, skill: string) {
  if (JOBS[job].signatureSkill === skill) return 1;
  const tier = ([3, 6, 9] as const).find((level) => JOBS[job].tierSkills[level].includes(skill));
  if (!tier) throw new Error(`${skill} is not a ${job} skill`);
  return tier;
}

/** Ids are slugs of the names; a clash or a leading digit gets a suffix or prefix. */
function slugger() {
  const used = new Set<string>();
  return (name: string, prefix: string) => {
    const base = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/gu, "_")
      .replace(/^_+|_+$/gu, "").slice(0, 40).replace(/_+$/u, "") || prefix;
    let id = /^[a-z]/u.test(base) ? base : `${prefix}_${base}`;
    for (let n = 2; used.has(id); n++) id = `${/^[a-z]/u.test(base) ? base : `${prefix}_${base}`}_${n}`;
    used.add(id);
    return id;
  };
}

function sheet(id: string, name: string, job: JobId, level: number, weapon: WeaponId, ratio: number,
  extraSkill: string | undefined, zone: ZoneId): CharacterSheet {
  const stats = STATS[job];
  const maxHp = calcLevel1Hp(stats.VIT) + (level - 1) * calcLevelUpHpGain(stats.VIT);
  const maxMp = calcLevel1Mp(stats.INT) + (level - 1) * calcLevelUpMpGain(stats.INT);
  const tiers = ([3, 6, 9] as const).filter((tier) => tier <= level)
    .map((tier) => JOBS[job].tierSkills[tier].find((skill) => skill === extraSkill) ?? JOBS[job].tierSkills[tier][0]);
  const armor = JOBS[job].startingArmor;
  return {
    id, name, job, weapon, armor, stats: { ...stats }, trainedSkills: [...TRAINED[job]],
    jobSkills: [JOBS[job].signatureSkill, ...tiers], level, xp: 0,
    hp: Math.max(1, Math.round(maxHp * ratio)), maxHp, mp: maxMp, maxMp,
    inventory: { weapons: [weapon], armors: armor === "ninguna" ? [] : [armor], coins: 0, consumables: { pocion_vida: 1, pocion_mana: 0 } },
    conditions: [], caido: false, zone,
    deathSaves: { successes: 0, failures: 0, dead: false, stabilized: false },
  };
}

function rankFor(maxHp: number): MonsterRankId {
  return maxHp <= 15 ? "E" : maxHp <= 40 ? "D" : maxHp <= 90 ? "C" : maxHp <= 150 ? "B" : maxHp <= 300 ? "A" : "S";
}

function arena(npcs: { id: string; name: string; race: string }[]): CampaignPackageV2 {
  const [leader] = npcs;
  return {
    schemaVersion: 2, id: "fireball_arena", title: "Escaramuza", ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
    language: "es", toneNotes: ["Rioplatense voseo"], contentToAvoid: [],
    kit: {
      regions: [{ id: "frontier", name: "Frontera" }],
      topologies: [{
        id: "skirmish", entrySceneId: "field",
        scenes: [
          { id: "field", name: "Claro de la escaramuza", regionId: "frontier", x: 0, y: 0,
            sensoryFrame: "Acero y gritos en un claro pisoteado.", question: "¿Qué hacen?",
            npcIds: npcs.map(({ id }) => id), features: [] },
          { id: "beyond", name: "Sendero", regionId: "frontier", x: 0, y: -1, terminal: true,
            sensoryFrame: "El sendero sigue entre los árboles.", question: "¿Qué hacen ahora?", npcIds: [], features: [] },
        ],
        routes: [
          { id: "fight", from: "field", to: "beyond", method: "combat", npcId: leader.id, requires: [] },
          { id: "truce", from: "field", to: "beyond", method: "social", npcId: leader.id, offerId: "yield", requires: [] },
          { id: "trail", from: "field", to: "beyond", method: "investigation", clueId: "trail", requires: [] },
        ],
      }],
      npcs: npcs.map(({ id, name, race }) => ({
        id, name, archetype: race, want: "Ganar la pelea", fear: "Caer en combate", boundary: "No se rinde", voice: "Hostil",
        offers: id === leader.id ? [{ id: "yield", terms: "Dejarlos pasar", cost: "Que bajen las armas" }] : [],
      })),
      clues: [{ id: "trail", fact: "Un sendero rodea el claro",
        discoveries: [{ topologyId: "skirmish", sceneId: "field", npcId: leader.id, method: "ask" }] }],
      objectives: [{ id: "survive", topologyId: "skirmish", goal: "Salir del claro", routeIds: ["fight", "truce", "trail"] }],
      complications: [], twists: [], bosses: [], palettes: [],
    },
  };
}

export type BrainExample = {
  source: "fireball";
  id: string;
  license: "CC BY 4.0";
  origin: { dataset: "lara-martin/FIREBALL"; file: string; line: number; command: string; result: string; utterance: string };
  system: string;
  tools: readonly Tool[];
  messages: readonly Message[];
  plan: { intents: TurnPlanIntent[]; declarations?: { actor: string; span: string; kind: "attack" }[] };
  engine: { results: { intentId: string; kind: string; status: "applied"; summary?: string }[] };
};

/**
 * Rebuilds the FIREBALL turn as an Astarion fight (the actor's turn first), asks the real Brain pipeline to plan it with
 * the FIREBALL action as the only draft, and keeps it only if the validator accepts that draft on the first try and the
 * engine applies it. Returns the training example or the reason it was dropped.
 */
export async function validateCandidate(candidate: Candidate, translation: Translation): Promise<BrainExample | string> {
  if (!translation.usable) return "translation_unusable";
  const text = translation.text.replace(/\s+/gu, " ").trim();
  if (!text || text.length > 300) return "translation_empty";
  const rename = new Map(translation.names.map((entry) => [entry.source, entry]));
  const slug = slugger();
  const heroId = slug(candidate.actor.name, "pj");
  const heroes = [
    { ...candidate.actor, id: heroId },
    ...candidate.allies.map((ally) => ({ ...ally, id: slug(ally.name, "pj") })),
  ];
  const foes = candidate.foes.map((foe) => {
    const name = rename.get(foe.name)?.target.trim() || foe.name;
    return { ...foe, name, race: rename.get(foe.name)?.kind.trim() || foe.race, id: slug(name, "enemigo") };
  });
  const targetId = candidate.target.ally
    ? heroes.find(({ name }) => name === candidate.target.name)?.id
    : foes[candidate.foes.findIndex(({ name }) => name === candidate.target.name)]?.id;
  if (!targetId) return "target_missing";

  const store = new SqliteCanonLog(":memory:", d20Ruleset);
  try {
    const ctx = { sessionId: "fireball", actor: "dm" };
    const setup = { ...ctx, actor: "setup" };
    store.initialize(arena(foes.map(({ id, name, race }) => ({ id, name, race: race ?? name }))), 7, setup);
    store.record({ type: "enter_scene", sceneId: "field", cause: { sourceId: "setup" } }, setup);
    const skill = candidate.action.kind === "skill" ? candidate.action.skill : undefined;
    for (const hero of heroes) {
      const zone: ZoneId = MELEE.has(hero.weapon) ? "cuerpo_a_cuerpo" : "cerca";
      store.record({ type: "set_sheet", playerId: hero.id, sheet: sheet(hero.id, hero.name, hero.job, hero.level, hero.weapon,
        hero.hp / hero.maxHp, hero.id === heroId ? skill : undefined, zone) }, setup);
    }
    const monsters = foes.map(({ id, name, hp, maxHp }) => {
      const monster = createMonster(rankFor(maxHp), { id, name, zone: "cuerpo_a_cuerpo" });
      return { ...monster, hp: Math.max(1, Math.round(monster.maxHp * hp / maxHp)) };
    });
    const record = (command: Command) => store.record(command, ctx);
    const rolled = record({ type: "resolve_rule", action: "roll_initiative", args: { combatants: [
      ...heroes.map(({ id, job }) => ({ id, isPlayer: true, agi: STATS[job].AGI })),
      ...monsters.map((monster) => ({ id: monster.id, isPlayer: false, agi: monster.agi, monster })),
    ] } });
    if (rolled.type !== "rule_resolved") return "initiative";
    const order = [heroId, ...heroes.filter(({ id }) => id !== heroId).map(({ id }) => id), ...monsters.map(({ id }) => id)];
    record({ type: "start_combat", order: order.map((id, index) => ({ id, initiative: order.length - index })) });
    const read = () => replay(store.read(), d20Ruleset);
    advanceCombat(read, ctx.sessionId, record);
    if (read().sessions.get(ctx.sessionId)?.combat?.actor !== heroId) return "turn_order";

    const intent = {
      kind: candidate.action.kind, actor: heroId, span: text, targetId,
      ...(skill && { abilityId: skill }),
    } as Omit<TurnPlanIntent, "id">;
    // The validator wants a hero who could have sneak-attacked to declare a plain attack as such.
    const declarations = intent.kind === "attack" && candidate.actor.job === "asesino"
      ? [{ actor: heroId, span: text, kind: "attack" as const }] : undefined;
    const draft = { intents: [{ id: "i1", ...intent }], ...(declarations && { declarations }) };
    let captured: Pick<BrainExample, "system" | "tools" | "messages"> | undefined;
    let calls = 0;
    const scripted: DmModel = {
      async generate(system, messages, tools) {
        calls++;
        captured ??= { system, tools, messages: structuredClone(messages) as Message[] };
        return { calls: [{ id: "plan", name: "submit_turn_plan", args: draft }] };
      },
    };
    const events: CanonEvent[] = store.read();
    const inputs = [{ id: "msg-1", seat: heroId, text }];
    let plan;
    try {
      plan = await planTurn(scripted, { runId: "fireball", turn: 1, sessionId: ctx.sessionId, state: read(), events, inputs });
    } catch (error) {
      return `validator_rejected: ${error instanceof Error ? rejectionKind(error.message) : "unknown"}`;
    }
    if (calls !== 1 || !captured) return "validator_retry";
    const planned = plan.intents;
    if (planned.length !== 1 || planned[0].kind !== intent.kind || planned[0].targetId !== targetId
      || planned[0].abilityId !== intent.abilityId || plan.dispositions?.length || plan.clarification) {
      return "validator_rewrote";
    }
    const execution = executeTurnPlan(plan, store, ctx, { manualRolls: false });
    const [result] = execution.results;
    if (result?.status !== "applied") return `engine_${result?.status ?? "none"}`;
    return {
      source: "fireball", id: `fireball-${candidate.id}`, license: "CC BY 4.0",
      origin: { dataset: "lara-martin/FIREBALL", ...candidate.ref, command: candidate.command, result: candidate.result,
        utterance: candidate.utterance },
      ...captured,
      plan: draft as BrainExample["plan"],
      engine: { results: [{ intentId: result.intentId, kind: result.kind, status: result.status, summary: result.summary }] },
    };
  } finally {
    store.close();
  }
}

/** The validator's rejection with the quoted player text and ids removed, so reasons can be tallied. */
function rejectionKind(message: string) {
  return message.replace(/^No se pudo obtener un TurnPlan válido: /u, "").replace(/«[^»]*»/gu, "«…»")
    .replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/gu, "<id>").slice(0, 120);
}

export const translationFormat = {
  name: "fireball_translation",
  schema: {
    type: "object", additionalProperties: false, required: ["usable", "text", "names"],
    properties: {
      usable: { type: "boolean" },
      text: { type: "string" },
      names: {
        type: "array",
        items: { type: "object", additionalProperties: false, required: ["source", "target", "kind"],
          properties: { source: { type: "string" }, target: { type: "string" }, kind: { type: "string" } } },
      },
    },
  },
};

export const translationSystem = [
  "Traducís mensajes de jugadores de rol (Discord, D&D en inglés) al español rioplatense con voseo, como los diría un jugador",
  "porteño en la mesa. Recibís el mensaje, quién lo escribió, la acción que su personaje ejecutó justo después (action, y",
  "skill: la habilidad del juego en castellano a la que se traduce, si es un conjuro) y las criaturas del combate.",
  "usable=true solo si el mensaje, entero, es la declaración o la narración en personaje de ESA acción (puede incluir lo que",
  "el personaje dice al hacerla). usable=false si es charla fuera de personaje, reglas, dudas sobre comandos, si narra otra",
  "cosa, o si habla de otro personaje actuando.",
  "text: la traducción fiel y natural, sin asteriscos ni formato de Discord, en la misma persona gramatical. No agregues",
  "acciones ni detalles que el original no tenga. Si nombra al objetivo, usá su nombre traducido. Si nombra el conjuro, usá",
  "el nombre de skill.",
  "names: para cada criatura del combate, su nombre en castellano (source = nombre recibido) y kind, su tipo de criatura",
  "en castellano («Lobo», «Dragón de cristal adulto»). Los nombres propios quedan;",
  "los códigos como «GO1» se vuelven el tipo de criatura traducido, numerado si hay varios («Goblin 1»). Con usable=false,",
  "devolvé text vacío.",
].join(" ");

export function translationPrompt(candidate: Candidate): string {
  return JSON.stringify({
    message: candidate.utterance,
    author: candidate.actor.name,
    action: candidate.result,
    ...(candidate.action.kind === "skill" && { skill: JOB_SKILLS[candidate.action.skill].name }),
    target: candidate.target.name,
    creatures: candidate.foes.map(({ name, race }) => ({ name, kind: race })),
  });
}
