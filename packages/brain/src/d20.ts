import { isActionRecord, joinCombat, replay, resumeRule, startCombat } from "@astarion/engine";
import type { CanonEvent, Combat, Command, Projection } from "@astarion/engine";
import {
  builtinPreset, builtinPresets, characterSheetSchema, combatDistance, conditionIdSchema, consumableIdSchema, createMonster, d20Ruleset,
  DIFFICULTIES, difficultyIdSchema, improvisationReferences, improvisationSchema, improvisationTierSchema, initiativeProposalSchema, JOB_SKILLS, monsterRankIdSchema, monsterSheetSchema, presetIdSchema, priceImprovisation, skillIdSchema, statIdSchema,
  WEAPONS, zoneIdSchema,
} from "@astarion/engine/rulesets/d20";
import type {
  CharacterSheet, Combatant, D20Outcome, D20Proposal, Improvisation, MonsterSheet, Preset, SkillId, StatId,
} from "@astarion/engine/rulesets/d20";
import type { CampaignPackage } from "@astarion/package-schema";
import { z } from "zod";
import type { ToolCall } from "./model.js";
import { completedEnding } from "./spine.js";

const id = z.string().regex(/^[a-z][a-z0-9_-]*$/);
const coinItemId = "coins";
const tool = <T extends z.ZodObject>(schema: T, description: string) => ({ schema, description });
export const monsterMeleeRangeError =
  "Un ataque cuerpo a cuerpo no puede ampliar su alcance. Usá combat_move para acercarte o proponé un ataque genuinamente a distancia con ranged: true.";
/** The model writes an improvisation flat: providers follow plain enums more reliably than nested tagged unions. */
const improvisedActionSchema = z.strictObject({
  id: presetIdSchema.describe("ID nuevo en snake_case."),
  name: z.string().trim().min(1).max(60).describe("Nombre breve de la maniobra (máximo 60 caracteres); por ejemplo, cegar con ceniza."),
  target: z.enum(["self", "ally", "enemy", "any"]),
  range: zoneIdSchema.optional(),
  roll: z.enum(["attack", "check", "none"])
    .describe("attack: ataque contra la defensa del objetivo; check: prueba de atributo; none: sin tirada."),
  stat: statIdSchema.optional().describe("Obligatorio para check. En attack, omití para usar el atributo del arma."),
  difficulty: difficultyIdSchema.optional().describe("Obligatorio para check: elegí la dificultad de la prueba."),
  damage: improvisationTierSchema.optional(),
  healing: improvisationTierSchema.optional(),
  healSelf: z.boolean().optional().describe("La curación es para el actor en lugar del objetivo."),
  condition: conditionIdSchema.optional(),
  itemId: consumableIdSchema.optional().describe("Consumible que la maniobra gasta, descarta o destruye."),
});
export const sceneImprovisationSchema = improvisedActionSchema.omit({ itemId: true }).extend({
  skill: skillIdSchema.optional(),
  consumedItemIds: improvisationSchema.shape.consumedItemIds.describe(
    "IDs de todos los consumibles que la maniobra gasta, descarta o destruye. Omití los que solo muestra, sostiene o usa sin gastarlos.",
  ),
  onFailure: z.strictObject({
    cost: z.string().trim().min(1).max(240)
      .describe("Qué sale mal si falla, concreto y en la ficción, sin comillas ni diálogo; por ejemplo, resbala en las rocas y cae al agua."),
    harm: improvisationTierSchema.optional().describe("Si el fallo lastima al actor; el motor fija el daño."),
    condition: conditionIdSchema.optional().describe("Condición que el fallo deja en el actor."),
  }).optional().describe("Solo con roll:\"check\": el costo de fallar la prueba; el motor lo aplica al actor solo si falla."),
  finding: z.string().trim().min(1).max(240).optional().describe(
    "Para una prueba de Percibir, Investigar o Saber: el dato concreto y nuevo que el personaje obtiene si la supera, sin comillas ni diálogo.",
  ),
})
  .describe("Maniobra literal del jugador sin acción canónica equivalente. Los efectos se omiten si solo hay un resultado narrativo.");

export function improvisationCheckError({ roll, stat, difficulty }: Pick<z.infer<typeof improvisedActionSchema>, "roll" | "stat" | "difficulty">) {
  if (roll === "check" && (!stat || !difficulty)) return "Una prueba necesita stat y difficulty";
}

export function toImprovisation(
  { roll, stat, skill, difficulty, damage, healing, healSelf, condition, itemId, consumedItemIds, onFailure, finding: _, ...preset }:
    z.infer<typeof sceneImprovisationSchema> & Pick<Improvisation, "itemId">,
  declaration?: string,
  allowNarrative = false,
): Improvisation {
  const checkError = improvisationCheckError({ roll, stat, difficulty });
  if (checkError) throw new Error(checkError);
  const effects = [
    ...(damage ? [{ kind: "damage" as const, tier: damage }] : []),
    ...(healing ? [{ kind: "healing" as const, to: healSelf ? "self" as const : "target" as const, tier: healing }] : []),
    ...(condition ? [{ kind: "condition" as const, condition }] : []),
  ];
  if (!effects.length && !allowNarrative) throw new Error("Elegí al menos un efecto: damage, healing o condition");
  const spent = consumedItemIds ?? (itemId ? [itemId] : []);
  const genericPotion = !spent.length && ![preset.id, preset.name].some((text) =>
    improvisationReferences(text, { genericPotion: false }).items.length);
  const { items, skills } = improvisationReferences(declaration ?? "", { genericPotion });
  return improvisationSchema.parse({
    ...preset,
    ...(spent.length && { consumedItemIds: spent }),
    ...(items.length && { requiredItems: items }),
    ...(skills.length && { requiredSkills: skills }),
    ...(roll === "attack" && { roll: { kind: "attack", stat: stat ?? "weapon" } }),
    ...(roll === "check" && { roll: { kind: "check", stat, difficulty, ...(skill && { skill }) } }),
    effects,
    ...((onFailure?.harm || onFailure?.condition) && {
      onFailure: { ...(onFailure.harm && { harm: onFailure.harm }), ...(onFailure.condition && { condition: onFailure.condition }) },
    }),
  });
}

export const combatTools = {
  act: tool(z.strictObject({
    actorId: id, abilityId: presetIdSchema, targetId: id.optional(),
    stat: statIdSchema.optional().describe("Solo para atacar: omití para que el motor elija el mejor atributo del arma."),
  }), "Ejecutá una de las abilities del actor solo cuando coincida con la maniobra y el objetivo declarados. "
    + "No sustituyas una maniobra por otra habilidad; para eso no se usa act. El motor valida alcance, costo y objetivo."),
  improvise: tool(z.strictObject({
    actorId: id, targetId: id.optional(), ...improvisedActionSchema.shape,
    ranged: z.literal(true).optional().describe("Solo para ataques de monstruo con un medio a distancia real, como un proyectil o magia a distancia; no para golpes de arma o contacto."),
  }),
    "Resolvé la maniobra declarada cuando ninguna ability coincide. Conservá su medio y objetivo, y elegí los efectos "
    + "disponibles más fieles. Indicá itemId solo si gasta un consumible. Para daño o condiciones, elegí una tirada (attack o check). El motor fija dados y costos."),
  register_ability: tool(improvisedActionSchema,
    "Registrá una acción improvisada que se va a repetir como habilidad de la campaña; después usala con act y su id."),
  request_check: tool(z.strictObject({
    playerId: id, stat: statIdSchema.optional(), skill: skillIdSchema.nullable().optional(),
    dc: z.int().min(1).max(40), reason: z.string().trim().min(1).max(80),
    helpedBy: id.optional().describe("ID de un aliado distinto que declaró una ayuda plausible para esta prueba. Omitilo sin Ayuda."),
  }), "Resolvé una prueba d20 con un atributo (FUE, AGI, PER, VIT, INT), habilidad opcional y CD (8/12/16/20/24). "
    + "Para un esfuerzo conjunto hacé una sola prueba con helpedBy para aplicar Ventaja; varios aliados no acumulan Ventaja. "
    + "En combate, ayudar gasta la acción del aliado para la ronda."),
  start_combat: tool(z.strictObject({ participants: z.array(id).min(2) }),
    "Tirá iniciativa e iniciá el primer turno. Incluí los IDs de los héroes y de sus adversarios canónicos en el lugar."),
  attack: tool(z.strictObject({
    attackerId: id, targetId: id,
    stat: statIdSchema.optional().describe("Omití para que el motor elija el mejor atributo del arma equipada. "
      + `Atributos por arma: ${Object.values(WEAPONS).map(({ id, stats }) => `${id}: ${stats.join("/")}`).join("; ")}.`),
  }),
    "El actor del turno ataca con su arma equipada o su ataque de monstruo. El motor tira ataque y daño. Los monstruos solo atacan a héroes en pie; los jefes reparten sus ataques entre ellos cuando hay más de uno al alcance."),
  combat_move: tool(z.strictObject({
    actorId: id, action: z.enum(["step", "stand_up"]), targetZone: zoneIdSchema.optional(), targetId: id.optional(),
  }), "Usá el movimiento del turno: un paso a otra zona o levantarse de derribado. Para trabarte cuerpo a cuerpo con un adversario, usá step, targetZone cuerpo_a_cuerpo y su targetId. Si el objetivo está lejos, no podés atacarlo cuerpo a cuerpo hasta tu próximo turno. Si vos estás lejos, primero da un paso a cerca. Para romper el contacto sin irte lejos, usá step a cerca sin targetId, aun si ya figurás en cerca."),
  dodge: tool(z.strictObject({ actorId: id }),
    "Gastá una acción para esquivar o defenderte sin moverte. Los ataques contra el actor tienen desventaja hasta su próximo turno."),
  use_skill: tool(z.strictObject({ actorId: id, skillId: id, targetId: id.optional() }),
    "Usá una habilidad de profesión conocida por el héroe del turno; el motor descuenta el maná."),
  use_item: tool(z.strictObject({ actorId: id, itemId: consumableIdSchema, targetId: id.optional() }),
    "Usá una poción del inventario del héroe. Sin objetivo, la usa sobre sí mismo."),
  medicina_revive: tool(z.strictObject({ healerId: id, targetId: id }),
    "Intentá levantar a un aliado caído con una prueba de medicina."),
  rest: tool(z.strictObject({ playerId: id, restKind: z.enum(["corto", "largo"]) }),
    "Registrá tu descanso fuera del combate. Corto: una vez por escena; podés ayudar a un aliado caído que siga con vida. Largo: solo en un lugar seguro."),
  next_turn: tool(z.strictObject({}), "Terminá el turno y empezá el siguiente en orden de iniciativa."),
};
export type CombatToolName = keyof typeof combatTools;

const defaultStat: Record<SkillId, StatId> = {
  atletismo: "FUE", sigilo: "AGI", acrobacia: "AGI", investigar: "INT", supervivencia: "PER",
  percibir: "PER", persuadir: "INT", enganar: "INT", intimidar: "FUE", saber_arcano: "INT",
  saber_de_mazmorras: "INT", medicina: "INT",
};

const monsterTemplate = z.strictObject({
  id, name: z.string().min(1), rank: monsterRankIdSchema, isBoss: z.boolean().optional(),
  traits: z.array(z.string().min(1)).max(2).optional(), telegraphedSpecial: z.string().min(1).nullable().optional(),
  zone: zoneIdSchema.optional(),
});

function authoredMonsters(campaign: CampaignPackage): Map<string, MonsterSheet> {
  const monsters = new Map<string, MonsterSheet>();
  for (const { statBlocks } of campaign.encounters) {
    for (const block of statBlocks) {
      const sheet = monsterSheetSchema.safeParse(block);
      if (sheet.success) {
        monsters.set(sheet.data.id, sheet.data);
        continue;
      }
      const template = monsterTemplate.safeParse(block);
      if (template.success) monsters.set(template.data.id, createMonster(template.data.rank, template.data));
    }
  }
  return monsters;
}

export function encounterEntities(campaign: CampaignPackage, log: readonly CanonEvent[], sessionId: string) {
  const entities = authoredMonsters(campaign);
  for (const [id, monster] of projectCombat(log, sessionId).monsters) entities.set(id, monster);
  return [...entities.values()].map(({ id, name, hp }) => ({ id, name, alive: hp > 0 }));
}

function sheets(state: Projection) {
  const result = new Map<string, CharacterSheet>();
  for (const [id, { sheet }] of state.party) {
    const parsed = characterSheetSchema.safeParse(sheet);
    if (parsed.success && parsed.data.id === id) result.set(id, parsed.data);
  }
  return result;
}

export function isSoloDefeated(state: Projection, sessionId: string): boolean {
  if (state.party.size !== 1 || state.sessions.get(sessionId)?.initiative.length) return false;
  return [...sheets(state).values()].some(({ hp }) => hp === 0);
}

type RuleEvent = Extract<CanonEvent, { type: "rule_resolved" }>;
export type RollRequestedEvent = Extract<CanonEvent, { type: "roll_requested" }>;
/** Proposals whose dice a player may roll by hand; turn, initiative and world dice stay with the engine. */
const playerRolled: ReadonlySet<D20Proposal["kind"]> = new Set([
  "act", "improvise", "attack", "use_skill", "use_item", "medicina_revive", "check",
]);

class AwaitingRoll {
  constructor(readonly event: RollRequestedEvent) {}
}

export type RollOptions = {
  /** Characters who roll their own dice: the engine stops at their first roll and records a roll request. */
  manual?: readonly string[];
  declaration?: string;
};
function outcomeOf(event: RuleEvent): D20Outcome {
  return event.payload.outcome as D20Outcome;
}

/** Tools the model no longer sees: `act` routes built-in abilities to them, keeping their legality checks. */
export const builtinActionTools: ReadonlySet<string> = new Set(["attack", "use_skill", "use_item", "medicina_revive"]);

/** Turns an `act` with a built-in ability into the tool that resolves it; other calls pass through. */
export function routeAct(call: ToolCall): ToolCall {
  const parsed = call.name === "act" ? combatTools.act.schema.safeParse(call.args) : undefined;
  if (!parsed?.success) return call;
  const { actorId, abilityId, targetId, stat } = parsed.data;
  const target = targetId ? { targetId } : {};
  if (abilityId === "atacar") return { ...call, name: "attack", args: { attackerId: actorId, ...target, ...(stat && { stat }) } };
  if (abilityId === "reanimar") return { ...call, name: "medicina_revive", args: { healerId: actorId, ...target } };
  if (consumableIdSchema.safeParse(abilityId).success) {
    return { ...call, name: "use_item", args: { actorId, itemId: abilityId, ...target } };
  }
  if (Object.hasOwn(JOB_SKILLS, abilityId)) return { ...call, name: "use_skill", args: { actorId, skillId: abilityId, ...target } };
  return call;
}

function registeredPresets(log: readonly CanonEvent[]) {
  const presets = new Map<string, Preset>();
  for (const event of log) {
    if (event.type !== "rule_resolved") continue;
    const outcome = outcomeOf(event);
    if (outcome.kind !== "preset_registered") continue;
    const legacy = event.payload.revision === undefined
      ? improvisationSchema.safeParse(event.payload.args.improvisation).data : undefined;
    presets.set(outcome.preset.id, legacy ? priceImprovisation(legacy, undefined, 5) : outcome.preset);
  }
  return presets;
}

export function lookupD20Ability(id: string, log: readonly CanonEvent[]) {
  const preset = builtinPreset(id) ?? registeredPresets(log).get(id);
  if (!preset) return undefined;
  const skill = preset.kind === "skill" && Object.hasOwn(JOB_SKILLS, id) ? JOB_SKILLS[id] : undefined;
  const roll = preset.roll?.kind === "check"
    ? { ...preset.roll, dc: DIFFICULTIES[preset.roll.difficulty] }
    : preset.roll;
  const allyHeal = preset.effects.find((effect) => effect.stat === "hp" && effect.op === "add" && effect.to === "target");
  return {
    ...preset,
    ...(roll && { roll }),
    ...(allyHeal && { downedTargetEffect: { when: allyHeal.when, to: "target", stat: "hp", op: "set", value: 1 } }),
    ...(skill && { job: skill.job, tier: skill.tier }),
  };
}

export function consumesCombatAction(kind: string): boolean {
  return ["attack_resolved", "skill_used", "item_used", "medicina_revive_resolved", "check_resolved", "dodged", "acted"]
    .includes(kind);
}

function updatedCombatants(outcome: D20Outcome): Combatant[] {
  const character = (sheet: CharacterSheet): Combatant => ({ actorKind: "character", sheet });
  switch (outcome.kind) {
    case "attack_resolved": return outcome.special ? [
      outcome.target, { actorKind: "monster", sheet: outcome.special.attacker },
    ] : [outcome.target];
    case "condition_updated": return [outcome.target];
    case "moved": case "turn_started": return [outcome.actor];
    case "skill_used": return [...(outcome.target ? [outcome.target] : []), character(outcome.actor)];
    case "item_used": return [character(outcome.target), character(outcome.actor)];
    case "medicina_revive_resolved": return [character(outcome.target)];
    case "rested": return [character(outcome.character)];
    case "acted": return outcome.target.sheet.id === outcome.actor.sheet.id ? [outcome.actor] : [outcome.target, outcome.actor];
    default: return [];
  }
}

function projectCombat(log: readonly CanonEvent[], sessionId: string) {
  let order: string[] = [];
  let turns: Combat | null = null;
  const monsters = new Map<string, MonsterSheet>();
  let currentActor: string | null = null;
  let deathSave: Extract<D20Outcome, { kind: "turn_started" }>["deathSave"] = null;
  let actionCount = 0;
  let moved = false;
  const attackedThisTurn = new Set<string>();
  const actedThisRound = new Set<string>();
  const spentHeroActions = new Map<string, "action" | "help">();
  const deferredStuns = new Set<string>();
  const completedMonsterTurns = new Set<string>();
  const dodging = new Set<string>();
  let engagements: [string, string][] = [];
  let deferredEngagementTarget: string | null = null;
  for (const event of log) {
    if (event.sessionId !== sessionId) continue;
    if (event.type === "initiative_set") {
      order = event.payload.order;
      continue;
    }
    if (event.type === "combat_started" || event.type === "combatant_joined") {
      turns = event.type === "combat_started" ? startCombat(event.payload) : joinCombat(turns!, event.payload);
      order = turns.order.map(({ id }) => id);
      continue;
    }
    if (event.type === "combat_ended" || event.type === "combat_fled") {
      turns = null;
      order = [];
      continue;
    }
    if (event.type === "npc_utterance" && event.payload.ceasefire) {
      monsters.delete(event.payload.npcId);
      continue;
    }
    if (event.type !== "rule_resolved") continue;
    const outcome = outcomeOf(event);
    if (outcome.kind === "initiative_rolled") {
      monsters.clear();
      const { combatants } = initiativeProposalSchema.parse({ kind: "roll_initiative", ...event.payload.args });
      for (const { monster } of combatants) if (monster) monsters.set(monster.id, monster);
      currentActor = null;
      deathSave = null;
      attackedThisTurn.clear();
      actedThisRound.clear();
      spentHeroActions.clear();
      deferredStuns.clear();
      completedMonsterTurns.clear();
      dodging.clear();
      engagements = [];
      deferredEngagementTarget = null;
    } else if (order.length) {
      for (const actor of updatedCombatants(outcome)) {
        if (actor.actorKind === "monster") monsters.set(actor.sheet.id, actor.sheet);
      }
      if (outcome.kind === "turn_started") {
        const next = outcome.actor.sheet.id;
        if (currentActor && monsters.has(currentActor)) completedMonsterTurns.add(currentActor);
        dodging.delete(next);
        if (currentActor && order.indexOf(next) <= order.indexOf(currentActor)) {
          actedThisRound.clear();
          spentHeroActions.clear();
        } else if (currentActor) actedThisRound.add(currentActor);
        currentActor = next;
        deathSave = outcome.deathSave;
        moved = false;
        deferredEngagementTarget = null;
        attackedThisTurn.clear();
        const spentHelping = spentHeroActions.get(next) === "help";
        const deferredStun = deferredStuns.delete(next);
        if (outcome.losesAction && (spentHelping || deferredStun)) deferredStuns.add(next);
        const losesAction = outcome.losesAction || deferredStun;
        if (losesAction && outcome.actor.actorKind === "character" && !spentHelping) spentHeroActions.set(next, "action");
        actionCount = losesAction || spentHelping ? 1 : 0;
      } else if (outcome.kind === "moved") {
        moved = true;
        if (outcome.action === "step") {
          const id = outcome.actor.sheet.id;
          engagements = engagements.filter((pair) => !pair.includes(id));
          if (outcome.engageTargetId) {
            engagements.push([id, outcome.engageTargetId]);
            if (outcome.deferredEngagement) deferredEngagementTarget = outcome.engageTargetId;
          }
        }
      } else if (consumesCombatAction(outcome.kind)) {
        if (outcome.kind === "attack_resolved" || (outcome.kind === "acted" && outcome.attack)) {
          attackedThisTurn.add(outcome.target.sheet.id);
        }
        if (outcome.kind === "dodged") dodging.add(outcome.actorId);
        if (currentActor && !monsters.has(currentActor)) spentHeroActions.set(currentActor, "action");
        if (outcome.kind === "check_resolved" && outcome.helpedBy) spentHeroActions.set(outcome.helpedBy, "help");
        actionCount++;
      }
    }
  }
  return { order, monsters, currentActor: order.length ? currentActor : null, deathSave: order.length ? deathSave : null,
    actionCount, moved, attackedThisTurn, actedThisRound, spentHeroActions, deferredStuns, completedMonsterTurns, dodging, engagements, deferredEngagementTarget };
}

export function engagedWith(engagements: readonly [string, string][], a: string, b: string) {
  return engagements.some((pair) => pair.includes(a) && pair.includes(b));
}

export function engagedForAttack(
  combat: Pick<ReturnType<typeof projectCombat>, "engagements" | "deferredEngagementTarget">, actorId: string, targetId: string,
) {
  return combat.deferredEngagementTarget !== targetId && engagedWith(combat.engagements, actorId, targetId);
}

export function isStandingHero(sheet: CharacterSheet): boolean {
  return sheet.hp > 0 && !sheet.caido && !sheet.deathSaves.dead;
}

function combatView(combat: ReturnType<typeof projectCombat>) {
  const { order, monsters, currentActor, actionCount, moved } = combat;
  const maxActions = currentActor ? monsters.get(currentActor)?.actionsPerRound ?? 1 : 0;
  return {
    active: order.length > 0, initiative: order, currentActor, deathSave: combat.deathSave,
    actionsRemaining: Math.max(0, maxActions - actionCount), movementUsed: moved,
    actionSpentHelping: currentActor !== null && combat.spentHeroActions.get(currentActor) === "help",
    attackedThisTurn: [...combat.attackedThisTurn],
    engagements: order.length ? combat.engagements : [],
    deferredEngagementTarget: order.length ? combat.deferredEngagementTarget : null,
    dodging: order.length ? [...combat.dodging] : [],
    monsters: [...monsters.values()].map(({
      id, name, hp, maxHp, rank, isBoss, zone, conditions, telegraphedSpecial,
    }) => ({
      id, name, hp, maxHp, rank, isBoss, zone, conditions, telegraphedSpecial, defeated: hp === 0,
      specialReady: Boolean(telegraphedSpecial && combat.completedMonsterTurns.has(id)),
    })),
  };
}

export function d20Canon(state: Projection, log: readonly CanonEvent[], sessionId: string, campaign?: CampaignPackage) {
  const registered = [...registeredPresets(log).values()];
  const party = [...sheets(state)].map(([id, sheet]) => {
    const player = state.party.get(id)!;
    return {
      ...sheet,
      abilities: [...builtinPresets({ actorKind: "character", sheet }), ...registered]
        .filter(({ cost }) => !cost?.some(({ stat, amount }) => {
          const item = stat === "mp" ? undefined : consumableIdSchema.parse(stat.slice("item:".length));
          return item !== undefined && sheet.inventory.consumables[item] < amount;
        }))
        .map(({ id, name, range }) => ({
          id, name, range: range === "weapon" ? WEAPONS[sheet.weapon].maxRange : range,
        })),
      xp: sheet.xp + player.xp,
      inventory: { ...sheet.inventory, coins: sheet.inventory.coins + (player.inventory.get(coinItemId) ?? 0) },
    };
  });
  const combat = combatView(projectCombat(log, sessionId));
  if (state.sceneWorld) {
    const session = state.sessions.get(sessionId);
    const current = session?.combat;
    const local = state.sceneWorld.actions.get(sessionId);
    combat.active = Boolean(current);
    combat.initiative = current?.order.filter(({ active }) => active).map(({ id }) => id) ?? [];
    combat.currentActor = current?.actor ?? null;
    combat.engagements = current && local ? [...local.engagements] : [];
    combat.monsters = combat.monsters.flatMap((monster) => {
      const sheet = local?.monsters.get(monster.id);
      if (!sheet || (current && !current.order.some((entry) => entry.id === monster.id))) return [];
      return [{ ...monster, hp: sheet.hp, defeated: sheet.hp === 0, zone: local?.positions.get(monster.id) ?? monster.zone }];
    });
    for (const hero of party) hero.zone = local?.positions.get(hero.id) ?? hero.zone;
  }
  return {
    party, combat,
    encounterMonsters: campaign
      ? [...authoredMonsters(campaign).values()]
        .filter(({ id }) => !state.world.npcs.has(id) || state.world.npcs.get(id)?.alive)
        .map(({ id, name, rank, isBoss }) => ({ id, name, rank, isBoss }))
      : [],
  };
}

export function describeVictoryOutcomes(canon: readonly CanonEvent[], sessionId: string, sceneId: string): string[] {
  // The action records that seal the deciding turn follow the scene change.
  let end = canon.length;
  while (end && isActionRecord(canon[end - 1])) end--;
  const log = canon.slice(0, end);
  const scene = log.at(-1);
  if (scene?.type !== "scene_set" || scene.sessionId !== sessionId || scene.payload.sceneId !== sceneId) return [];
  const trigger = log.at(-2);
  if (!trigger || trigger.sessionId !== sessionId) return [];
  let rewardStart = log.length - 2;
  let factionStart = rewardStart;
  if (trigger.type === "combat_ended" && trigger.payload.reason === "party_won") {
    // Combat persists the decisive rule result's consequences and rewards before combat_ended.
    while (rewardStart > 1) {
      const event = log[rewardStart - 1];
      if (event.sessionId !== sessionId || !["npc_killed", "sheet_set", "xp_granted", "inventory_set"].includes(event.type)) break;
      rewardStart--;
    }
    factionStart = rewardStart;
    for (let index = rewardStart - 1; index > 0; index--) {
      const event = log[index];
      if (event.sessionId !== sessionId) continue;
      if (event.type === "combat_ended") break;
      if (event.type === "combat_started") {
        factionStart = index;
        if (!event.payload.resume) break;
      } else if (event.type === "initiative_set" && event.payload.order.length) {
        factionStart = index;
        break;
      }
    }
  } else if (trigger.type !== "npc_killed") {
    return [];
  }

  const beforeRewards = replay(log.slice(0, rewardStart));
  const beforeFactions = factionStart === rewardStart ? beforeRewards : replay(log.slice(0, factionStart));
  const after = replay(log);
  const lines: string[] = [];
  for (const [id, { name }] of sheets(after)) {
    const previous = beforeRewards.party.get(id);
    const current = after.party.get(id)!;
    const xp = current.xp - (previous?.xp ?? 0);
    const coins = (current.inventory.get(coinItemId) ?? 0) - (previous?.inventory.get(coinItemId) ?? 0);
    const rewards = [xp > 0 ? `${xp} XP` : "", coins > 0 ? `${coins} ${coins === 1 ? "moneda" : "monedas"}` : ""].filter(Boolean);
    if (rewards.length) lines.push(`${name} recibe ${rewards.join(" y ")}.`);
  }
  const attitudes = { friendly: "amistosa", neutral: "neutral", hostile: "hostil" };
  for (const [id, { name, attitude }] of after.world.factions) {
    if (beforeFactions.world.factions.get(id)?.attitude !== attitude) {
      lines.push(`La facción ${name} se vuelve ${attitudes[attitude]} hacia el grupo.`);
    }
  }
  return lines;
}

export function prepareCombatRoster(
  input: unknown, state: Projection, campaign: CampaignPackage, sessionId: string, party = sheets(state),
) {
  const { participants } = combatTools.start_combat.schema.parse(input);
  if (state.sessions.get(sessionId)?.initiative.length) throw new Error("Ya hay un combate activo");
  if (!state.world.partyLocationId) throw new Error("El grupo no está en una ubicación");
  const authored = authoredMonsters(campaign);
  const roster = new Map<string, Combatant>();
  for (const id of participants) {
    const sheet = party.get(id);
    if (sheet) {
      if (sheet.deathSaves.dead) throw new Error(`No puede participar: ${id}`);
      roster.set(id, { actorKind: "character", sheet });
      continue;
    }
    const npc = state.world.npcs.get(id);
    if (npc && (!npc.alive || npc.locationId !== state.world.partyLocationId)) {
      throw new Error(`Ese PNJ no está vivo en la ubicación actual: ${id}`);
    }
    const monster = authored.get(id) ?? (npc && createMonster("E", {
      id, name: npc.name, zone: "cuerpo_a_cuerpo",
    }));
    if (!monster) throw new Error(`No hay adversario canónico con ID ${id}`);
    roster.set(id, { actorKind: "monster", sheet: monster });
  }
  const actors = [...roster.values()];
  if (actors.length !== participants.length || !actors.some((actor) => actor.actorKind === "monster")
    || !actors.some((actor) => actor.actorKind === "character" && actor.sheet.hp > 0)) {
    throw new Error("El combate requiere participantes distintos, al menos un héroe en pie y un adversario");
  }
  return roster;
}

/**
 * Resolves one combat tool, or with `{ resume }` the action a now-answered roll was waiting on.
 * When a manual roller's dice are needed, the returned event is the roll request and nothing else changes.
 */
export function resolveD20Tool(
  name: CombatToolName | { resume: string }, input: unknown, log: readonly CanonEvent[], state: Projection,
  campaign: CampaignPackage, sessionId: string, record: (command: Command) => CanonEvent, opening = false,
  { manual = [], declaration }: RollOptions = {},
) {
  const party = sheets(state);
  const combat = projectCombat(log, sessionId);
  const active = combat.order.length > 0;
  const character = (id: string) => {
    const sheet = party.get(id);
    if (!sheet) throw new Error(`No hay ficha d20 para ${id}`);
    return sheet;
  };
  const combatant = (id: string): Combatant => {
    if (!combat.order.includes(id)) throw new Error(`No participa en este combate: ${id}`);
    const monster = combat.monsters.get(id);
    if (monster) return { actorKind: "monster", sheet: monster };
    return { actorKind: "character", sheet: character(id) };
  };
  const ready = (id: string, use: "action" | "move") => {
    if (opening ? !active || combat.currentActor !== null : id !== combat.currentActor) {
      throw new Error(`No es el turno de ${id}`);
    }
    const actor = combatant(id);
    if (actor.sheet.hp <= 0 || (actor.actorKind === "character" && actor.sheet.caido)) {
      throw new Error(`No puede actuar: ${id}`);
    }
    if (opening) return actor;
    if (use === "move" && combat.moved) throw new Error("Ya usó el movimiento del turno");
    const limit = actor.actorKind === "monster" ? actor.sheet.actionsPerRound : 1;
    if (use === "action" && combat.actionCount >= limit) throw new Error("No le quedan acciones en este turno");
    return actor;
  };
  const engaged = (a: string, b: string) => engagedWith(combat.engagements, a, b);
  const actOn = (actorId: string, targetId: string | undefined, attacks: boolean) => {
    const actor: Combatant = active ? ready(actorId, "action") : { actorKind: "character", sheet: character(actorId) };
    const target: Combatant | null = !targetId ? null
      : active ? combatant(targetId) : { actorKind: "character", sheet: character(targetId) };
    return {
      actor, target,
      ...(active && target && {
        ...(engagedForAttack(combat, actorId, target.sheet.id) && { engaged: true }),
        ...(attacks && combat.dodging.has(target.sheet.id) && { disadvantage: true }),
      }),
    };
  };
  const settle = (command: Command) => {
    const event = record(command);
    if (event.type === "roll_requested") throw new AwaitingRoll(event);
    if (event.type !== "rule_resolved") throw new Error("Se esperaba un resultado de reglas");
    return event;
  };
  const resolve = (proposal: D20Proposal) => {
    const { kind, ...args } = proposal;
    return settle({
      type: "resolve_rule", action: kind, args, ...(manual.length && playerRolled.has(kind) && { manual: [...manual] }),
    });
  };
  const persist = (event: RuleEvent) => {
    const updated = new Map(updatedCombatants(outcomeOf(event)).map((actor) => [actor.sheet.id, actor]));
    const killed: string[] = [];
    for (const [id, actor] of updated) {
      if (actor.actorKind === "character") {
        if (JSON.stringify(party.get(id)) !== JSON.stringify(actor.sheet)) {
          record({ type: "set_sheet", playerId: id, sheet: actor.sheet });
          party.set(id, actor.sheet);
        }
      } else {
        combat.monsters.set(id, actor.sheet);
        if (!actor.sheet.hp && state.world.npcs.get(id)?.alive) {
          record({ type: "kill_npc", npcId: id });
          killed.push(id);
        }
      }
    }
    return killed;
  };
  /**
   * Advances the engine's turn order, taking out combatants who died since their last turn.
   * A turn the engine started whose start_turn was never resolved is resumed instead of skipped.
   */
  const takeTurn = (): Combatant | null => {
    const alive = (actor: Combatant) => actor.actorKind === "monster" ? actor.sheet.hp > 0 : !actor.sheet.deathSaves.dead;
    if (!combat.order.some((id) => alive(combatant(id)))) return null;
    const turns = state.sessions.get(sessionId)?.combat;
    const started = turns?.order.find(({ id, active }) => active && id === turns.actor)?.id;
    let pending = started && started !== combat.currentActor ? started : null;
    for (;;) {
      let id = pending;
      pending = null;
      if (!id) {
        const turn = record({ type: "next_turn" });
        if (turn.type !== "turn_started") throw new Error("Se esperaba un turno");
        id = turn.payload.actor;
      }
      const actor = combatant(id);
      if (alive(actor)) return actor;
      record({ type: "leave_combat", id, reason: "dead" });
    }
  };
  /** A fight saved before the turn machine has only its initiative order: start its engine turns at the current actor and round. */
  const adoptLegacyCombat = () => {
    let rolled: Extract<D20Outcome, { kind: "initiative_rolled" }> | undefined;
    let round = 0;
    let previous = -1;
    for (const entry of log) {
      if (entry.sessionId !== sessionId || entry.type !== "rule_resolved") continue;
      const outcome = outcomeOf(entry);
      if (outcome.kind === "initiative_rolled") {
        rolled = outcome;
        round = 0;
        previous = -1;
      } else if (outcome.kind === "turn_started") {
        const index = combat.order.indexOf(outcome.actor.sheet.id);
        if (!round || index <= previous) round++;
        previous = index;
      }
    }
    const totals = new Map(rolled?.entries.map(({ id, total }) => [id, total]));
    record({
      type: "start_combat",
      order: combat.order.map((id) => {
        const initiative = totals.get(id);
        if (initiative === undefined) throw new Error(`No hay tirada de iniciativa para ${id}`);
        return { id, initiative };
      }),
      ...(combat.currentActor && { resume: { actor: combat.currentActor, round } }),
    });
  };
  const finish = () => {
    if (!combat.order.length) return null;
    const outcome = [...combat.monsters.values()].every(({ hp }) => hp === 0) ? "party_won"
      : combat.order.every((id) => (party.get(id)?.hp ?? 0) === 0) ? "party_defeated" : null;
    if (outcome === "party_won") {
      const xp = [...combat.monsters.values()].reduce((sum, monster) => sum + monster.xp, 0);
      for (const id of combat.order) {
        if (!party.has(id)) continue;
        if (xp > 0) record({ type: "grant_xp", playerId: id, amount: xp });
        const coins = state.party.get(id)?.inventory.get(coinItemId) ?? 0;
        record({ type: "set_inventory", playerId: id, itemId: coinItemId, quantity: coins + combat.monsters.size });
      }
    }
    if (outcome) record({ type: "end_combat", reason: outcome });
    if (outcome === "party_won") {
      const ending = completedEnding(campaign, state, sessionId, [...combat.monsters.keys()]);
      if (ending) record({ type: "set_scene", sceneId: ending.id });
    }
    return outcome;
  };

  if (active && !state.sessions.get(sessionId)?.combat) adoptLegacyCombat();

  let event: RuleEvent;
  try {
    if (typeof name !== "string") event = settle(resumeRule(state, name.resume));
    else switch (name) {
      case "request_check": {
        const { playerId, stat, skill, dc, reason, helpedBy } = combatTools.request_check.schema.parse(input);
        if (active && !opening) ready(playerId, "action");
        const sheet = character(playerId);
        if (sheet.caido || sheet.deathSaves.dead) throw new Error(`No puede hacer una prueba: ${playerId}`);
        if (!stat && !skill) throw new Error("Indicá un atributo o una habilidad");
        if (helpedBy) {
          const helper = party.get(helpedBy);
          if (helpedBy === playerId || !helper || !isStandingHero(helper) || (active && !combat.order.includes(helpedBy))) {
            throw new Error(`No puede ayudar en esta prueba: ${helpedBy}`);
          }
          if (active && (combat.spentHeroActions.has(helpedBy) || combat.deferredStuns.has(helpedBy)
            || helper.conditions.some(({ kind }) => kind === "aturdido"))) {
            throw new Error(`No le queda una acción para ayudar: ${helpedBy}`);
          }
        }
        event = resolve({
          kind: "check", character: sheet, stat: stat ?? defaultStat[skill!], skill: skill ?? null, difficulty: dc, reason,
          ...(helpedBy && { helpedBy }),
        });
        break;
      }
      case "start_combat": {
        const roster = prepareCombatRoster(input, state, campaign, sessionId, party);
        const actors = [...roster.values()];
        event = resolve({
          kind: "roll_initiative",
          combatants: actors.map((actor) => actor.actorKind === "monster"
            ? { id: actor.sheet.id, isPlayer: false, agi: actor.sheet.agi, monster: actor.sheet }
            : { id: actor.sheet.id, isPlayer: true, agi: actor.sheet.stats.AGI }),
        });
        const initiative = outcomeOf(event);
        if (initiative.kind !== "initiative_rolled") throw new Error("Se esperaba la iniciativa");
        record({ type: "start_combat", order: initiative.entries.map(({ id, total }) => ({ id, initiative: total })) });
        if (opening) return { event, killed: [], ended: null };
        record({ type: "next_turn" });
        const start = resolve({ kind: "start_turn", actor: roster.get(initiative.order[0])! });
        combat.order = initiative.order;
        for (const actor of actors) if (actor.actorKind === "monster") combat.monsters.set(actor.sheet.id, actor.sheet);
        return { event, firstTurn: outcomeOf(start), killed: persist(start), ended: finish() };
      }
      case "next_turn": {
        combatTools.next_turn.schema.parse(input);
        if (!active) throw new Error("No hay combate activo");
        const next = takeTurn();
        if (!next) throw new Error("No hay otro turno disponible");
        event = resolve({ kind: "start_turn", actor: next });
        break;
      }
      case "attack": {
        const { attackerId, targetId, stat } = combatTools.attack.schema.parse(input);
        const attacker = ready(attackerId, "action");
        const target = combatant(targetId);
        const weaponStat = stat && attacker.actorKind === "character" && WEAPONS[attacker.sheet.weapon].stats.includes(stat) ? stat : undefined;
        if (attackerId === targetId || attacker.actorKind === target.actorKind) throw new Error("Elegí a un adversario");
        if (attacker.actorKind === "monster" && target.actorKind === "character") {
          if (!isStandingHero(target.sheet)) throw new Error("Los monstruos solo atacan a héroes en pie");
          if (attacker.sheet.isBoss && combat.attackedThisTurn.has(targetId)) {
            const anotherInRange = combat.order.some((id) => {
              if (id === targetId || combat.attackedThisTurn.has(id)) return false;
              const sheet = party.get(id);
              return sheet && isStandingHero(sheet)
                && combatDistance(attacker.sheet.zone, sheet.zone, engagedForAttack(combat, attackerId, id)) === 0;
            });
            if (anotherInRange) {
              throw new Error(`El jefe ya atacó a ${targetId} en este turno; elegí a otro héroe en pie en su zona`);
            }
          }
        }
        const special = attacker.actorKind === "monster" && attacker.sheet.isBoss
          && attacker.sheet.telegraphedSpecial && combat.completedMonsterTurns.has(attackerId);
        event = resolve({
          kind: "attack", attacker, target, ...(weaponStat && { stat: weaponStat }), ...(special && { special: true }),
          ...(engagedForAttack(combat, attackerId, targetId) && { engaged: true }),
          ...(combat.dodging.has(targetId) && { disadvantage: true }),
        });
        break;
      }
      case "combat_move": {
        const { actorId, action, targetZone, targetId } = combatTools.combat_move.schema.parse(input);
        const actor = ready(actorId, "move");
        const fearSource = actor.sheet.conditions.find(({ kind }) => kind === "asustado")?.sourceId;
        const fearSourceZone = fearSource && combat.order.includes(fearSource) ? combatant(fearSource).sheet.zone : null;
        if (targetId && (action !== "step" || targetZone !== "cuerpo_a_cuerpo")) {
          throw new Error("Indicá un adversario solo al entrar en cuerpo a cuerpo");
        }
        let engageTargetId = targetId;
        if (action === "step" && targetZone === "cuerpo_a_cuerpo" && !engageTargetId) {
          const enemies = combat.order.map(combatant).filter((target) =>
            target.actorKind !== actor.actorKind && target.sheet.hp > 0);
          if (enemies.length === 1) {
            const [enemy] = enemies;
            if (combatDistance(actor.sheet.zone, enemy.sheet.zone, engaged(actorId, enemy.sheet.id)) > 0) {
              engageTargetId = enemy.sheet.id;
            }
          }
        }
        const target = engageTargetId ? combatant(engageTargetId) : null;
        if (target) {
          if (actor.actorKind === target.actorKind || target.sheet.hp <= 0) throw new Error("Elegí a un adversario en pie");
          if (target.sheet.id === fearSource) throw new Error("No podés acercarte a la fuente del miedo");
          if (actor.sheet.zone === "cuerpo_a_cuerpo"
            && combatDistance(actor.sheet.zone, target.sheet.zone, engaged(actorId, target.sheet.id)) === 0) {
            throw new Error("Ya estás cuerpo a cuerpo con ese adversario");
          }
        }
        const disengaging = targetZone === "cerca" && combat.engagements.some((pair) => pair.includes(actorId));
        if (action === "step" && targetZone === actor.sheet.zone && !engageTargetId && !disengaging) {
          throw new Error("Elegí una zona distinta para moverte");
        }
        event = resolve({
          kind: "move", actor, action, targetZone: targetZone ?? null, fearSourceZone,
          ...(target && { engageTargetId: target.sheet.id, engageTargetZone: target.sheet.zone }),
        });
        break;
      }
      case "dodge": {
        const { actorId } = combatTools.dodge.schema.parse(input);
        event = resolve({ kind: "dodge", actor: ready(actorId, "action") });
        break;
      }
      case "act": {
        const { actorId, abilityId, targetId, stat } = combatTools.act.schema.parse(input);
        const preset = registeredPresets(log).get(abilityId);
        if (!preset) throw new Error(`No hay una habilidad con ID ${abilityId}`);
        event = resolve({ kind: "act", ...actOn(actorId, targetId, preset.roll?.kind === "attack"), preset, ...(stat && { stat }) });
        break;
      }
      case "improvise": {
        const { actorId, targetId, ranged, ...improvised } = combatTools.improvise.schema.parse(input);
        const improvisation = toImprovisation(improvised, declaration);
        const attack = improvisation.roll?.kind === "attack";
        const actors = actOn(actorId, targetId, attack);
        if (actors.actor.actorKind === "monster" && attack && !ranged && improvisation.range && improvisation.range !== "cuerpo_a_cuerpo") {
          throw new Error(monsterMeleeRangeError);
        }
        event = resolve({ kind: "improvise", ...actors, improvisation });
        break;
      }
      case "register_ability": {
        const ability = combatTools.register_ability.schema.parse(input);
        const { consumedItemIds: _, ...registered } = toImprovisation(ability, declaration);
        const improvisation = { ...registered, ...(ability.itemId && { itemId: ability.itemId }) };
        if (registeredPresets(log).has(improvisation.id)) throw new Error(`Ya hay una habilidad con ID ${improvisation.id}`);
        event = resolve({ kind: "register_preset", improvisation });
        break;
      }
      case "use_skill": {
        const { actorId, skillId, targetId } = combatTools.use_skill.schema.parse(input);
        if (active) ready(actorId, "action");
        const actor = character(actorId);
        const target = targetId ? (active ? combatant(targetId) : { actorKind: "character" as const, sheet: character(targetId) }) : null;
        event = resolve({
          kind: "use_skill", actor, skillId, target,
          ...(active && target && {
            targetHasNotActed: targetId !== actorId && !combat.actedThisRound.has(target.sheet.id),
            targetEngagedWithAlly: target.actorKind === "monster" && combat.order.some((id) => {
              const ally = party.get(id);
              return id !== actorId && ally && ally.hp > 0
                && combatDistance(ally.zone, target.sheet.zone, engaged(id, target.sheet.id)) === 0;
            }),
            ...(engagedForAttack(combat, actorId, target.sheet.id) && { engaged: true }),
            ...(combat.dodging.has(target.sheet.id) && { disadvantage: true }),
          }),
        });
        break;
      }
      case "use_item": {
        const { actorId, itemId, targetId } = combatTools.use_item.schema.parse(input);
        if (active) {
          ready(actorId, "action");
          if (targetId) combatant(targetId);
        }
        event = resolve({ kind: "use_item", actor: character(actorId), itemId, target: targetId ? character(targetId) : null });
        break;
      }
      case "medicina_revive": {
        const { healerId, targetId } = combatTools.medicina_revive.schema.parse(input);
        if (active) {
          ready(healerId, "action");
          combatant(targetId);
        }
        event = resolve({ kind: "medicina_revive", healer: character(healerId), target: character(targetId) });
        break;
      }
      case "rest": {
        const { playerId, restKind } = combatTools.rest.schema.parse(input);
        if (active) throw new Error("No podés descansar durante un combate activo");
        if (restKind === "corto") {
          for (let i = log.length - 1; i >= 0; i--) {
            const entry = log[i];
            if (entry.sessionId !== sessionId) continue;
            if (entry.type === "scene_set") break;
            if (entry.type !== "rule_resolved" || entry.payload.action !== "rest") continue;
            const outcome = outcomeOf(entry);
            if (outcome.kind === "rested" && outcome.character.id === playerId && outcome.restKind === "corto") {
              throw new Error("Ya usaste un descanso corto en esta escena");
            }
          }
        }
        event = resolve({ kind: "rest", character: character(playerId), restKind });
        break;
      }
    }
  } catch (error) {
    if (error instanceof AwaitingRoll) return { event: error.event, killed: [], ended: null };
    throw error;
  }
  return { event, killed: persist(event), ended: finish() };
}

export function usesD20(ruleset?: { id: string; version: string }) {
  return ruleset?.id === d20Ruleset.id && ruleset.version === d20Ruleset.version;
}
