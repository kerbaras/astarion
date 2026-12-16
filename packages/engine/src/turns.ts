import { z } from "zod";
import { idSchema } from "@astarion/package-schema";

export const turnEntrySchema = z.strictObject({ id: idSchema, initiative: z.int().min(-100).max(1000) });
export const startCombatSchema = z.strictObject({
  order: z.array(turnEntrySchema).min(1).max(32),
  /** Picks up a fight already under way at this actor's turn, for logs from before turn events. */
  resume: z.strictObject({ actor: idSchema, round: z.int().positive() }).optional(),
});
export const nextTurnSchema = z.strictObject({});
export const turnStartedSchema = z.strictObject({ actor: idSchema, round: z.int().positive() });
export const joinCombatSchema = turnEntrySchema;
export const leaveCombatSchema = z.strictObject({ id: idSchema, reason: z.enum(["fled", "dead", "removed"]) });
export const endCombatSchema = z.strictObject({
  reason: z.enum(["party_won", "party_defeated", "fled", "ended", "truce", "partial_retreat"]),
  survivors: z.array(idSchema).min(1).optional(),
  fallen: z.array(idSchema).optional(),
});

export type TurnEntry = z.infer<typeof turnEntrySchema> & { active: boolean; truce?: true };
/** Turn order, round and current actor of one session's combat, folded from its turn events. */
export type Combat = { order: TurnEntry[]; round: number; actor: string | null };

export function startCombat({ order, resume }: z.infer<typeof startCombatSchema>): Combat {
  if (new Set(order.map(({ id }) => id)).size !== order.length) throw new Error("Duplicate initiative participant");
  for (let i = 1; i < order.length; i++) {
    if (order[i].initiative > order[i - 1].initiative) throw new Error("Combat order must go from highest initiative down");
  }
  if (resume && !order.some(({ id }) => id === resume.actor)) throw new Error(`${resume.actor} is not in the combat order`);
  return { order: order.map((entry) => ({ ...entry, active: true })), round: resume?.round ?? 1, actor: resume?.actor ?? null };
}

/** The next active combatant after the current one; passing the end of the order starts a new round. */
export function nextTurn(combat: Combat): z.infer<typeof turnStartedSchema> {
  const { order, actor, round } = combat;
  const current = actor === null ? -1 : order.findIndex(({ id }) => id === actor);
  for (let offset = 1; offset <= order.length; offset++) {
    const index = current + offset;
    const entry = order[index % order.length];
    if (entry.active) return { actor: entry.id, round: actor !== null && index >= order.length ? round + 1 : round };
  }
  throw new Error("No combatant can take a turn");
}

/** Joins a combatant after everyone with the same or higher initiative, so they act this round only if their slot is still ahead. */
export function joinCombat(combat: Combat, entry: z.infer<typeof joinCombatSchema>): Combat {
  const existing = combat.order.find(({ id }) => id === entry.id);
  if (existing?.active) throw new Error(`Already in combat: ${entry.id}`);
  if (existing?.id === combat.actor) throw new Error(`Cannot rejoin during their own turn: ${entry.id}`);
  const order = combat.order.filter(({ id }) => id !== entry.id);
  const at = order.findIndex(({ initiative }) => initiative < entry.initiative);
  order.splice(at === -1 ? order.length : at, 0, { ...entry, active: true });
  return { ...combat, order };
}

/** Takes a combatant out of the order; their slot stays so the turn after theirs is still found. */
export function leaveCombat(combat: Combat, { id }: z.infer<typeof leaveCombatSchema>): Combat {
  if (!combat.order.some((entry) => entry.id === id && entry.active)) throw new Error(`Not in combat: ${id}`);
  return { ...combat, order: combat.order.map((entry) => entry.id === id ? { ...entry, active: false } : entry) };
}
