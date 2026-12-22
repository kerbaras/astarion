import { nextTurn } from "@astarion/engine";
import type { CanonEvent, FleeOutcome, Projection, StakesCheckOutcome } from "@astarion/engine";
import { CONSUMABLES, DEATH_SAVE_DC, initiativeProposalSchema, JOB_SKILLS, SKILL_EFFECTS, SKILL_LABELS } from "@astarion/engine/rulesets/d20";
import type { AttackOutcome, CheckOutcome, D20Outcome, D20RollResult, DiceRollResult } from "@astarion/engine/rulesets/d20";
import type { d20Canon } from "./d20.js";
import { systemTable } from "./system-table.js";

type Table = {
  party: ({ id: string; name: string } & ({ deathSaves: { dead: boolean } } | { dead: boolean }))[];
  combat: Pick<ReturnType<typeof d20Canon>["combat"], "active" | "initiative" | "currentActor"> & {
    monsters: { id: string; name: string; defeated: boolean }[];
  };
};
type DisplayDice = Pick<DiceRollResult, "count" | "sides" | "faces" | "total"> & {
  mode?: D20RollResult["mode"];
  natural?: 1 | 20;
};
type RollLine = { text: string; dice?: DisplayDice[] };

/** What a system roll without its own name is called at the table. */
const ROLL_NAMES: Record<string, string> = {
  check: "Prueba", saving_throw: "Salvación", attack: "Ataque", cast_spell: "Conjuro", death_save: "Salvación contra la muerte",
};

function line(text: string, ...dice: DisplayDice[]): RollLine {
  return dice.length ? { text, dice } : { text };
}

function d20Faces({ rolls, kept, mode, natural1, natural20 }: D20RollResult): DisplayDice {
  return { count: rolls.length, sides: 20, faces: rolls, total: kept, mode,
    ...(natural20 ? { natural: 20 } : natural1 ? { natural: 1 } : {}) };
}

export function tableTurnOrder({ combat, party }: Table, state: Projection, sessionId: string,
  monsterLabel: (name: string) => string = (name) => name) {
  if (!combat.active) return null;
  const actors = new Map([
    ...party.map((hero) => [hero.id, { id: hero.id, name: hero.name, alive: !("dead" in hero ? hero.dead : hero.deathSaves.dead) }] as const),
    ...combat.monsters.map(({ id, name, defeated }) => [id, { id, name: monsterLabel(name), alive: !defeated }] as const),
  ]);
  const turns = state.sessions.get(sessionId)?.combat ?? {
    actor: combat.currentActor,
    round: 1,
    order: combat.initiative.map((id) => ({ id, initiative: 0, active: true })),
  };
  const entries = turns.order.map((entry) => ({ ...entry, active: entry.active && actors.get(entry.id)?.alive === true }));
  const seat = ({ id }: { id: string }) => ({ id, name: actors.get(id)?.name ?? id });
  const order = entries.filter(({ active }) => active).map(seat);
  const current = turns.order.find(({ id, active }) => id === turns.actor && active);
  const next = order.length ? seat({ id: nextTurn({ ...turns, order: entries }).actor }) : null;
  const active = current ? seat(current) : null;
  const text = `Turno: ${active?.name ?? "—"} · Sigue: ${next?.name ?? "—"} · Iniciativa: ${order.map(({ name }) => name).join(" → ") || "—"}`;
  return { current: active, next, order, text };
}

function bonusTerm(bonus: number) {
  return bonus > 0 ? ` + ${bonus}` : bonus < 0 ? ` − ${-bonus}` : "";
}

function d20Total(roll: D20RollResult, total: number) {
  const die = roll.mode === "normal" ? `1d20: ${roll.kept}`
    : `2d20: ${roll.rolls.join(", ")} (${roll.mode}; queda ${roll.kept})`;
  const natural = roll.natural20 ? " (20 natural)" : roll.natural1 ? " (1 natural)" : "";
  return `${die}${bonusTerm(total - roll.kept)} = ${total}${natural}`;
}

function diceTotal({ count, sides, faces, total }: DiceRollResult) {
  return `${count}d${sides}: ${faces && faces.length > 1 ? `[${faces.join(", ")}] = ` : ""}${total}`;
}

function restored(name: string, rolled: number, actual: number, current: number, max: number, unit: "PV" | "PM") {
  return actual === 0 && current === max
    ? `+${rolled} ${unit}, sin efecto: ${name} ya tiene ${current}/${max} ${unit}`
    : `+${actual} ${unit} → ${current}/${max} ${unit}`;
}

function healing(label: string, roll: DiceRollResult, bonus: number, result: string) {
  return `${label}: ${diceTotal(roll)}${bonusTerm(bonus)} → ${result}`;
}

function attackRoll(outcome: Pick<AttackOutcome, "roll" | "total" | "targetDef" | "hit" | "critical">, label: string) {
  return line(`${label}: ${d20Total(outcome.roll, outcome.total)} vs DEF ${outcome.targetDef} → ${outcome.hit
    ? outcome.critical ? "impacto crítico" : "impacto" : "fallo"}`, d20Faces(outcome.roll));
}

function attackResult(outcome: AttackOutcome, label: string) {
  const toHit = attackRoll(outcome, label);
  const { damageRolls, bonusDamageRolls, damageBonus, damage } = outcome;
  if (!damageRolls) return { ...toHit, text: `${toHit.text} · 0 de daño` };
  const rolls = bonusDamageRolls ? [damageRolls, bonusDamageRolls] : [damageRolls];
  return line(`${toHit.text} · Daño: ${rolls.map(diceTotal).join(" + ")}${bonusTerm(damageBonus)} → ${damage} PV`,
    d20Faces(outcome.roll), ...rolls);
}

function checkResult(check: Omit<CheckOutcome, "kind">, label: string) {
  return line(`${label}: ${d20Total(check.roll, check.total)} vs CD ${check.dc} → ${check.success ? "éxito" : "fallo"}`,
    d20Faces(check.roll));
}

function singleD20(face: number): DisplayDice {
  return { count: 1, sides: 20, faces: [face], total: face };
}

function outcomeLines(outcome: D20Outcome, name: (id: string) => string, attackNumber?: number): RollLine[] {
  switch (outcome.kind) {
    case "initiative_rolled":
      return outcome.entries.map(({ id, roll, agi, total }) =>
        line(`Iniciativa · ${name(id)}: 1d20: ${roll}${bonusTerm(agi)} = ${total}`, singleD20(roll)));
    case "attack_resolved":
      return [attackResult(outcome,
        `${name(outcome.attackerId)} · ${outcome.special?.name ?? "Ataque"} contra ${outcome.target.sheet.name}`)];
    case "check_resolved":
      return [checkResult(outcome, `${name(outcome.actorId)} · Prueba de ${outcome.skill ? SKILL_LABELS[outcome.skill] : outcome.stat}`)];
    case "medicina_revive_resolved": {
      const result = checkResult(outcome.check, `${name(outcome.check.actorId)} · Medicina sobre ${outcome.target.name}`);
      return outcome.revived
        ? [{ ...result, text: `${result.text} · ${outcome.target.name} se reincorpora con ${outcome.target.hp} PV` }]
        : [result];
    }
    case "skill_used": {
      const { actor, target, attack, healRolls, healed } = outcome;
      const skill = JOB_SKILLS[outcome.skillId].name;
      const effect = SKILL_EFFECTS[outcome.skillId];
      if (attack) return [attackResult(attack, `${actor.name} · ${skill} contra ${attack.target.sheet.name}`)];
      if (healRolls && target && (effect?.type === "heal_ally" || effect?.type === "heal_self")) {
        const { name, hp, maxHp } = target.sheet;
        const bonus = actor.stats[effect.stat];
        return [line(healing(`${actor.name} · ${skill} sobre ${name}`, healRolls, bonus,
          restored(name, Math.max(1, healRolls.total + bonus), healed, hp, maxHp, "PV")), healRolls)];
      }
      return [];
    }
    case "item_used": {
      const { name: item, resource, bonus } = CONSUMABLES[outcome.itemId];
      const { name, hp, maxHp, mp, maxMp } = outcome.target;
      const life = resource === "hp";
      return [line(healing(`${outcome.actor.name} · ${item} sobre ${name}`, outcome.rolls, bonus,
        restored(name, outcome.rolls.total + bonus, outcome.amount, life ? hp : mp, life ? maxHp : maxMp, life ? "PV" : "PM")), outcome.rolls)];
    }
    case "acted": {
      const { actor, target, preset, attack, check, effects } = outcome;
      const targetLabel = outcome.improvised && actor.sheet.id === target.sheet.id ? "" : ` sobre ${target.sheet.name}`;
      const label = `${actor.sheet.name} · ${attack?.special?.name ?? preset.name}${attackNumber === undefined ? "" : ` ${attackNumber}`}${targetLabel}`;
      const lines = attack ? [attackRoll(attack, label)] : check ? [checkResult(check, label)] : [];
      for (const effect of effects) {
        if (effect.before === null || effect.after === null || effect.amount === null) continue;
        const recipient = effect.targetId === target.sheet.id ? target.sheet : actor.sheet;
        const unit = effect.stat === "hp" ? "PV" : "PM";
        const change = effect.after - effect.before;
        const rolls = effect.rolls.map(diceTotal).join(" + ");
        if (!rolls && !attack && !check) continue;
        const rolled = rolls ? `${rolls}${bonusTerm(effect.amount - effect.rolls.reduce((sum, roll) => sum + roll.total, 0))} → ` : "";
        const max = effect.stat === "hp" ? recipient.maxHp : "maxMp" in recipient ? recipient.maxMp : effect.after;
        const amount = effect.stat === "hp" ? Math.max(1, effect.amount) : effect.amount;
        const result = change > 0 || effect.op === "add" && change === 0
          ? restored(recipient.name, amount, change, effect.after, max, unit)
          : effect.op === "sub" ? `pierde ${-change} ${unit}` : `queda en ${effect.after}/${max} ${unit}`;
        const standalone = !attack && !check;
        lines.push(line(`${standalone ? `${actor.sheet.name} · ${preset.name} sobre ` : ""}${recipient.name}: ${rolled}${result}`, ...effect.rolls));
      }
      return lines;
    }
    case "turn_started": {
      const { actor, deathSave, poisonRoll, poisonDamage } = outcome;
      const lines = poisonRoll ? [line(`${actor.sheet.name} · Veneno: ${diceTotal(poisonRoll)} → ${poisonDamage} PV de daño`, poisonRoll)] : [];
      if (deathSave) {
        const { roll, success, successes, failures, stabilized, dead } = deathSave;
        lines.push(line(`${actor.sheet.name} · Salvación contra la muerte: 1d20: ${roll} vs CD ${DEATH_SAVE_DC} → ${success ? "éxito" : "fallo"}`
          + ` (${successes}/3 éxitos, ${failures}/3 fallos)${dead ? " · muere" : stabilized ? " · se estabiliza" : ""}`, singleD20(roll)));
      }
      return lines;
    }
    default: return [];
  }
}

/** An authored stakes check as the table sees it: dice, modifiers, CD, result, help and Inspiración spent or earned. */
function stakesCheckLine(check: StakesCheckOutcome, name: (id: string) => string, inspired: boolean) {
  const helpers = check.participants.filter((id) => id !== check.actorId).map(name);
  const joined = helpers.length > 1 ? `${helpers.slice(0, -1).join(", ")} y ${helpers.at(-1)}` : helpers[0];
  const notes = [
    joined && `ayuda de ${joined}`,
    inspired && "Ventaja por Inspiración",
    check.inspirationGranted && "gana Inspiración",
  ].filter(Boolean);
  const result = checkResult(check, `${name(check.actorId)} · Prueba de ${check.skill ? SKILL_LABELS[check.skill] : check.stat}`);
  return { ...result, text: [result.text, ...notes].join(" · ") };
}

function fleeLines({ check, retaliation, actorId, carryId }: FleeOutcome, name: (id: string) => string) {
  const lines = [];
  if (check) {
    const help = check.helpedBy ? ` · ayuda de ${name(check.helpedBy)}` : "";
    const result = checkResult(check, `${name(actorId)} · Huir${carryId ? ` con ${name(carryId)}` : ""}`);
    lines.push({ ...result, text: result.text + help });
  }
  if (retaliation) lines.push(attackResult(retaliation, `${name(retaliation.attackerId)} · Contraataque contra ${name(actorId)}`));
  return lines;
}

export function tableRollResults(events: readonly CanonEvent[], after: number, sessionId: string, { party, combat }: Table,
  npcNameForText?: (id: string, name: string) => string): (RollLine & { seq: number })[] {
  const names = new Map([...party, ...combat.monsters].map(({ id, name }) => [id, name]));
  const attacks = new Map<string, number>();
  const header = events[0];
  const system = header?.type === "run_started" && systemTable(header.payload.ruleset);
  return events.flatMap((event) => {
    if (event.sessionId !== sessionId) return [];
    if (event.type === "turn_started") attacks.clear();
    if (event.type === "boss_tactic_used" && event.payload.effect.kind === "frighten" && event.seq > after) {
      const name = names.get(event.payload.effect.targetId);
      return name ? [{ seq: event.seq, text: `${name} · Asustado por el rugido (sin tirada de salvación).` }] : [];
    }
    if (event.type !== "rule_resolved" && event.type !== "combat_fled") return [];
    if (event.type === "rule_resolved" && system) {
      if (event.seq <= after) return [];
      const { action, args } = event.payload;
      const actor = typeof args.actorId === "string" ? names.get(args.actorId) ?? args.actorId : "";
      const custom = system.describeRoll?.(action, event.payload.outcome);
      if (custom) {
        const { label, faces, kept, result } = custom;
        return [{ seq: event.seq, ...line(`${actor} · ${label}: ${kept} → ${result}`,
          ...(system.die ? [{ count: faces.length, sides: system.die, faces, total: kept }] : [])) }];
      }
      const outcome = event.payload.outcome as { roll?: { faces: number[]; face: number; total: number }; success?: boolean; hit?: boolean; total?: number; amount?: number };
      if (!outcome.roll) return [];
      const { face, total } = outcome.roll;
      const faces = outcome.roll.faces ?? [face];
      const result = action === "attack" ? (outcome.hit ? `impacto, ${outcome.total ?? outcome.amount ?? "—"} daño` : "fallo")
        : outcome.success === undefined ? "" : outcome.success ? "éxito" : "fallo";
      return [{ seq: event.seq, ...line(`${actor} · ${system.rollName?.(action, args) ?? ROLL_NAMES[action] ?? "Tirada"}: ${total}${result && ` → ${result}`}`,
        ...(system.die ? [{ count: faces.length, sides: system.die, faces, total: face }] : [])) }];
    }
    const outcome = event.payload.outcome as D20Outcome | StakesCheckOutcome | FleeOutcome;
    if (outcome.kind === "initiative_rolled") {
      for (const { id, monster } of initiativeProposalSchema.parse({ kind: "roll_initiative", ...event.payload.args }).combatants) {
        if (monster) names.set(id, npcNameForText?.(id, monster.name) ?? monster.name);
      }
    }
    let attackNumber: number | undefined;
    if (outcome.kind === "acted" && outcome.attack && outcome.actor.actorKind === "monster") {
      const id = outcome.actor.sheet.id;
      attackNumber = (attacks.get(id) ?? 0) + 1;
      attacks.set(id, attackNumber);
    }
    if (event.seq <= after) return [];
    const nameOf = (id: string) => names.get(id) ?? id;
    const lines = outcome.kind === "stakes_check_resolved"
      ? [stakesCheckLine(outcome, nameOf, Boolean(event.payload.inspiration))]
      : outcome.kind === "flee_resolved" ? fleeLines(outcome, nameOf) : outcomeLines(outcome, nameOf, attackNumber);
    return lines.map((result) => ({ seq: event.seq, ...result }));
  });
}
