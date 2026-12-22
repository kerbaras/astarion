import type { z } from "zod";
import type { Dice } from "../../dice.js";
import type { JsonValue, Ruleset, SystemContext, SystemSheet } from "../../ruleset.js";
import { ACTION_ATTRIBUTES, actions, ATTRIBUTES, EFFECTS, HARM_LEVELS, HARM_SLOTS } from "./schemas.js";
import type { ActionRating, Attribute, Clock, Effect, Scoundrel } from "./schemas.js";

export { ACTION_ATTRIBUTES, ATTRIBUTES, CLOCK_SIZES, clockSchema, EFFECTS, HARM_LEVELS, POSITIONS, scoundrelSchema } from "./schemas.js";
export type { ActionRating, Attribute, Clock, Effect, HarmLevel, Scoundrel } from "./schemas.js";

export type BladesState = { scoundrels: Record<string, Scoundrel>; clocks: Record<string, Clock> };
export type PoolRoll = { dice: number; faces: number[]; highest: number; result: "critical" | "success" | "partial" | "failure" };
type Proposal = { action: string; args: Record<string, JsonValue> };
type Updates = { scoundrels?: Scoundrel[]; clocks?: Clock[] };

const HEALING_SEGMENTS = 4;
const MAX_TRAUMA = 4;
const MAX_XP = 6;
const EFFECT_TICKS: Record<Effect, number> = { zero: 0, limited: 1, standard: 2, great: 3, extreme: 5 };
const RESULT_TICKS: Record<PoolRoll["result"], number> = { failure: 1, partial: 2, success: 3, critical: 5 };

const get = <T>(record: Record<string, T>, id: string): T | undefined => Object.hasOwn(record, id) ? record[id] : undefined;

const ACTION_LABELS: Record<ActionRating, string> = {
  hunt: "Rastrear", study: "Estudiar", survey: "Inspeccionar", tinker: "Manipular",
  finesse: "Maniobrar", prowl: "Merodear", skirmish: "Pelear", wreck: "Destrozar",
  attune: "Sintonizar", command: "Mandar", consort: "Socializar", sway: "Convencer",
};
const ATTRIBUTE_LABELS: Record<Attribute, string> = { insight: "Perspicacia", prowess: "Destreza", resolve: "Determinación" };
const PLAYBOOK_LABELS: Record<string, string> = {
  Cutter: "Matón", Hound: "Sabueso", Leech: "Sanguijuela", Lurk: "Acechador", Slide: "Embaucador", Spider: "Araña", Whisper: "Susurro",
};
const ROLL_LABELS: Record<string, string> = { resistance_roll: "Resistencia", indulge_vice: "Vicio", recover: "Recuperación" };
const POOL_LABELS: Record<string, string> = { vice: "Vicio", recovery: "Recuperación" };

/** Names a pool rolled under an engine label: an action id, "<attribute> resistance", "vice" or "recovery". */
function rollLabel(label: string): string | undefined {
  const attribute = /^(\w+) resistance$/u.exec(label)?.[1];
  const resisted = attribute && get(ATTRIBUTE_LABELS, attribute);
  return resisted ? `Resistencia con ${resisted}` : get<string>(ACTION_LABELS, label) ?? get(POOL_LABELS, label);
}

export function bladesState(value: JsonValue): BladesState {
  return value === null ? { scoundrels: {}, clocks: {} } : value as BladesState;
}

/** Rolls a Blades dice pool: the highest die decides, and a pool of zero rolls 2d6 and keeps the lowest. */
export function rollPool(dice: Dice, roller: string, label: string, size: number): PoolRoll {
  const zero = size <= 0;
  const count = zero ? 2 : size;
  const { faces } = dice.roll({ roller, label, count, sides: 6, ...(count > 1 && { keep: zero ? "lowest" : "highest" }), terms: [] });
  if (!faces) throw new Error(`Report each die of the ${label} roll`);
  const highest = zero ? Math.min(...faces) : Math.max(...faces);
  const result = highest === 6 ? (!zero && faces.filter((face) => face === 6).length > 1 ? "critical" : "success")
    : highest >= 4 ? "partial" : "failure";
  return { dice: Math.max(0, size), faces, highest, result };
}

export function attributeRating(scoundrel: Scoundrel, attribute: Attribute): number {
  return Object.entries(scoundrel.actions)
    .filter(([action, rating]) => ACTION_ATTRIBUTES[action as ActionRating] === attribute && rating > 0).length;
}

function scoundrel(state: BladesState, id: string): Scoundrel {
  const found = get(state.scoundrels, id);
  if (!found) throw new Error(`Unknown scoundrel: ${id}`);
  return found;
}

function active(state: BladesState, id: string): Scoundrel {
  const found = scoundrel(state, id);
  if (found.dead || found.retired) throw new Error(`${id} is out of the game`);
  return found;
}

function clock(state: BladesState, id: string): Clock {
  const found = get(state.clocks, id);
  if (!found) throw new Error(`Unknown clock: ${id}`);
  return found;
}

function tick(state: BladesState, id: string | undefined, ticks: number): Clock[] {
  if (id === undefined) return [];
  const current = clock(state, id);
  return [{ ...current, filled: Math.max(0, Math.min(current.segments, current.filled + ticks)) }];
}

/** Marks stress; marking the last box marks trauma and clears stress, and the fourth trauma retires the scoundrel. */
function stress(target: Scoundrel, amount: number): { scoundrel: Scoundrel; trauma: boolean } {
  const next = target.stress + amount;
  if (next < target.stressMax) return { scoundrel: { ...target, stress: Math.max(0, next) }, trauma: false };
  const trauma = target.trauma + 1;
  return { scoundrel: { ...target, stress: 0, trauma, retired: trauma >= MAX_TRAUMA }, trauma: true };
}

/** Marks harm at its level, moving up a level while that row is full; harm past severe is fatal. */
function harm(target: Scoundrel, level: number, description: string): { scoundrel: Scoundrel; level: number } {
  for (let row = level; row <= HARM_LEVELS.length; row++) {
    const name = HARM_LEVELS[row - 1];
    if (target.harm[name].length < HARM_SLOTS[name]) {
      return { scoundrel: { ...target, harm: { ...target.harm, [name]: [...target.harm[name], description] } }, level: row };
    }
  }
  return { scoundrel: { ...target, dead: true }, level: HARM_LEVELS.length + 1 };
}

function reducedHarm(target: Scoundrel, input: { level: number; description: string } | undefined) {
  if (!input || input.level === 1) return { scoundrel: target, harm: null };
  const { scoundrel, level } = harm(target, input.level - 1, input.description);
  return { scoundrel, harm: level };
}

/** A filled healing clock moves every harm down one level; lesser harm heals. */
const healed = ({ moderate, severe }: Scoundrel["harm"]): Scoundrel["harm"] => ({ lesser: moderate, moderate: severe, severe: [] });

function actionRoll(input: z.infer<typeof actions.action_roll>, state: BladesState, dice: Dice) {
  let actor = active(state, input.actorId);
  const helper = input.assistId === undefined ? undefined : active(state, input.assistId);
  const pushes = input.push ?? [];
  const hurt = (row: keyof Scoundrel["harm"]) => input.harmApplies && actor.harm[row].length > 0;
  if (hurt("severe") && !helper && !pushes.includes("help")) throw new Error(`${actor.id} needs help to act with severe harm`);
  const scoundrels: Scoundrel[] = [];
  let trauma = false;
  if (pushes.length) ({ scoundrel: actor, trauma } = stress(actor, 2 * pushes.length));
  if (helper) scoundrels.push(stress(helper, 1).scoundrel);
  const pool = (actor.actions[input.action] ?? 0) + Number(Boolean(helper)) + Number(pushes.includes("dice"))
    + Number(Boolean(input.devilsBargain)) - Number(hurt("moderate"));
  const roll = rollPool(dice, actor.id, input.action, pool);
  const level = EFFECTS.indexOf(input.effect) + Number(pushes.includes("effect")) - Number(hurt("lesser"))
    + Number(roll.result === "critical");
  const effect = EFFECTS[Math.max(0, Math.min(EFFECTS.length - 1, level))];
  const attribute = ACTION_ATTRIBUTES[input.action];
  if (input.position === "desperate") actor = { ...actor, xp: { ...actor.xp, [attribute]: Math.min(MAX_XP, actor.xp[attribute] + 1) } };
  const ticks = roll.result === "failure" ? 0 : EFFECT_TICKS[effect];
  return { kind: "action_roll", action: input.action, position: input.position, effect, roll, trauma, ticks,
    scoundrels: [actor, ...scoundrels], clocks: tick(state, input.clockId, ticks) };
}

function resolve({ action, args }: Proposal, dice: Dice, revision = 0, context?: SystemContext): JsonValue {
  if (!context) throw new Error("Blades rules require a canon system context");
  if (revision !== 0) throw new Error(`Unsupported Blades action revision: ${revision}`);
  const state = bladesState(context.state);
  switch (action) {
    case "create_scoundrel": {
      const { scoundrel: sheet } = actions.create_scoundrel.parse(args);
      if (get(state.scoundrels, sheet.id)) throw new Error(`Duplicate scoundrel: ${sheet.id}`);
      const xp = Object.fromEntries(ATTRIBUTES.map((attribute) => [attribute, 0])) as Scoundrel["xp"];
      return { kind: action, scoundrels: [{ ...sheet, xp, armorUsed: 0, healing: 0, dead: false, retired: false }] };
    }
    case "create_clock": {
      const { clock: created } = actions.create_clock.parse(args);
      if (get(state.clocks, created.id)) throw new Error(`Duplicate clock: ${created.id}`);
      return { kind: action, clocks: [created] };
    }
    case "action_roll": return actionRoll(actions.action_roll.parse(args), state, dice);
    case "resistance_roll": {
      const input = actions.resistance_roll.parse(args);
      const actor = active(state, input.actorId);
      const roll = rollPool(dice, actor.id, `${input.attribute} resistance`, attributeRating(actor, input.attribute));
      const cost = roll.result === "critical" ? -1 : 6 - roll.highest;
      const resisted = reducedHarm(actor, input.harm);
      const { scoundrel: updated, trauma } = stress(resisted.scoundrel, cost);
      return { kind: action, roll, stress: cost, trauma, harm: resisted.harm, scoundrels: [updated] };
    }
    case "use_armor": {
      const input = actions.use_armor.parse(args);
      const actor = active(state, input.actorId);
      if (actor.armorUsed >= actor.armor) throw new Error(`${actor.id} has no armor left`);
      const resisted = reducedHarm({ ...actor, armorUsed: actor.armorUsed + 1 }, input.harm);
      return { kind: action, harm: resisted.harm, scoundrels: [resisted.scoundrel] };
    }
    case "fortune_roll": {
      const { dice: size, label, rollerId, clockId } = actions.fortune_roll.parse(args);
      const roll = rollPool(dice, rollerId, label, size);
      const ticks = RESULT_TICKS[roll.result];
      return { kind: action, label, roll, ticks: clockId === undefined ? 0 : ticks, clocks: tick(state, clockId, ticks) };
    }
    case "stress": {
      const { actorId, amount } = actions.stress.parse(args);
      const { scoundrel: updated, trauma } = stress(active(state, actorId), amount);
      return { kind: action, trauma, scoundrels: [updated] };
    }
    case "harm": {
      const { actorId, level, description } = actions.harm.parse(args);
      const { scoundrel: updated, level: marked } = harm(active(state, actorId), level, description);
      return { kind: action, level: marked, scoundrels: [updated] };
    }
    case "tick_clock": {
      const { clockId, ticks } = actions.tick_clock.parse(args);
      return { kind: action, clocks: tick(state, clockId, ticks) };
    }
    case "indulge_vice": {
      const { actorId } = actions.indulge_vice.parse(args);
      const actor = active(state, actorId);
      const roll = rollPool(dice, actor.id, "vice", Math.min(...ATTRIBUTES.map((attribute) => attributeRating(actor, attribute))));
      const overindulged = roll.highest > actor.stress;
      return { kind: action, roll, cleared: Math.min(roll.highest, actor.stress), overindulged,
        scoundrels: [{ ...actor, stress: Math.max(0, actor.stress - roll.highest) }] };
    }
    case "recover": {
      const input = actions.recover.parse(args);
      const actor = active(state, input.actorId);
      const healer = input.healerId === undefined ? undefined : active(state, input.healerId);
      const roll = rollPool(dice, healer?.id ?? "gm", "recovery", healer ? healer.actions.tinker ?? 0 : input.dice!);
      let healing = actor.healing + RESULT_TICKS[roll.result];
      let harmLevels = actor.harm;
      while (healing >= HEALING_SEGMENTS) {
        harmLevels = healed(harmLevels);
        healing -= HEALING_SEGMENTS;
      }
      return { kind: action, roll, ticks: RESULT_TICKS[roll.result], scoundrels: [{ ...actor, healing, harm: harmLevels }] };
    }
    case "end_score": {
      actions.end_score.parse(args);
      return { kind: action, scoundrels: Object.values(state.scoundrels).map((entry) => ({ ...entry, armorUsed: 0 })) };
    }
    default: throw new Error(`Unknown Blades action: ${action}`);
  }
}

const starters = {
  guerrero: { playbook: "Cutter", actions: { skirmish: 2, command: 1 } },
  asesino: { playbook: "Lurk", actions: { prowl: 2, finesse: 1 } },
  mago: { playbook: "Whisper", actions: { attune: 2, study: 1 } },
  sanador: { playbook: "Leech", actions: { tinker: 2, wreck: 1 } },
} satisfies Record<string, { playbook: string; actions: Partial<Record<ActionRating, number>> }>;

const harmLabels = { lesser: "Daño leve", moderate: "Daño moderado", severe: "Daño grave" };
const actionRatings = Object.keys(ACTION_ATTRIBUTES) as ActionRating[];

function hostedSheet(scoundrel: Scoundrel): SystemSheet {
  const inactive = scoundrel.dead || scoundrel.retired;
  return {
    id: scoundrel.id, name: scoundrel.name, kind: "character", job: scoundrel.playbook ? get(PLAYBOOK_LABELS, scoundrel.playbook) ?? scoundrel.playbook : "Canalla", level: 0,
    hp: inactive ? 0 : 1, maxHp: 1, defense: 0, defenseLabel: "", inspiration: 0, dead: scoundrel.dead,
    showVitals: false,
    attributes: actionRatings.map((id) => ({
      id, label: ACTION_LABELS[id], value: scoundrel.actions[id] ?? 0, detail: ATTRIBUTE_LABELS[ACTION_ATTRIBUTES[id]],
    })),
    facts: HARM_LEVELS.map((level) => ({ label: harmLabels[level], value: scoundrel.harm[level].join(", ") || "—" })),
    resources: [
      { label: "Estrés", remaining: scoundrel.stress, max: scoundrel.stressMax },
      { label: "Trauma", remaining: scoundrel.trauma, max: MAX_TRAUMA },
      { label: "Armadura", remaining: scoundrel.armor - scoundrel.armorUsed, max: scoundrel.armor },
    ],
    conditions: scoundrel.retired ? ["Retirado"] : scoundrel.dead ? ["Muerto"] : [],
    actions: actionRatings,
  };
}

export const bladesRuleset = {
  id: "blades-in-the-dark",
  version: "1.0.0",
  resolve,
  system: {
    defaultChecks: { natural20Passes: false, inspirationCap: 0 },
    table: {
      label: "Blades in the Dark",
      instructions: "Para una acción arriesgada usá kind:check o kind:skill con action_roll. Elegí la acción, posición y efecto según la ficción. Usá harm para registrar una herida que la ficción ya establece y que no se resiste. No abras iniciativa: incluso los enfrentamientos se resuelven con reservas de d6.",
      die: 6,
      actions: { action_roll: actions.action_roll, resistance_roll: actions.resistance_roll,
        use_armor: actions.use_armor, harm: actions.harm, indulge_vice: actions.indulge_vice, recover: actions.recover },
      sheets: (state) => Object.values(bladesState(state.systemState ?? null).scoundrels).map(hostedSheet),
      starterAction: "create_scoundrel",
      starter(id, name, role) {
        const template = get<Record<string, JsonValue>>(starters, role) ?? starters.guerrero;
        return { scoundrel: { id, name, ...template } };
      },
      prepare(_state, _actorId, _action, { targetId: _targetId, ...args }) {
        return args;
      },
      rollLabel,
      describeRoll(action, outcome) {
        const { roll, action: rated, label } = outcome as { roll?: PoolRoll; action?: string; label?: string };
        if (!roll) return;
        const results = { critical: "crítico", success: "éxito", partial: "éxito con complicación", failure: "fallo" };
        const name = (rated && rollLabel(rated)) ?? label ?? get(ROLL_LABELS, action) ?? "Tirada";
        return { label: name, faces: roll.faces, kept: roll.highest, result: results[roll.result] };
      },
      actionSucceeded(action, outcome) {
        if (action !== "action_roll") return;
        const roll = (outcome as { roll?: PoolRoll }).roll;
        return roll && roll.result !== "failure";
      },
      describeOutcome(action, outcome, actorName) {
        if (action !== "action_roll") return;
        switch ((outcome as { roll?: PoolRoll }).roll?.result) {
          case "critical": return `${actorName} consigue lo que intentaba con un efecto mayor`;
          case "success": return `${actorName} consigue lo que intentaba`;
          case "partial": return `${actorName} consigue lo que intentaba, pero hay una complicación`;
          case "failure": return `${actorName} no consigue lo que intentaba`;
        }
      },
    },
    reduce(event, context) {
      if (event.type !== "rule_resolved") return context.state;
      const { scoundrels, clocks } = bladesState(context.state);
      const updates = event.payload.outcome as Updates;
      return {
        scoundrels: { ...scoundrels, ...Object.fromEntries((updates.scoundrels ?? []).map((entry) => [entry.id, entry])) },
        clocks: { ...clocks, ...Object.fromEntries((updates.clocks ?? []).map((entry) => [entry.id, entry])) },
      };
    },
  },
} satisfies Ruleset;
