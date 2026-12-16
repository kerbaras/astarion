import type { FleeOutcome } from "@astarion/engine";
import { CONSUMABLES, JOB_SKILLS, moveProposalSchema } from "@astarion/engine/rulesets/d20";
import type { ActOutcome, AttackOutcome, ConditionId, DeathSaveOutcome, D20Outcome } from "@astarion/engine/rulesets/d20";

const conditions: Record<ConditionId, string> = {
  derribado: "cae al suelo",
  aturdido: "queda bajo un efecto de aturdimiento",
  envenenado: "sufre el efecto del veneno",
  asustado: "queda bajo un efecto de miedo",
};

function damage(points: number) {
  return `${points} ${points === 1 ? "punto" : "puntos"} de daño`;
}

function attackResult(outcome: AttackOutcome, voseo: boolean) {
  const { target, damage: points, hit, targetDowned, critical } = outcome;
  if (!hit) return voseo ? "fallás" : "falla";
  const result = `le ${voseo ? "causás" : "causa"} ${damage(points)}${critical ? " con un golpe crítico" : ""}`;
  if (targetDowned) return `${result}. ${target.sheet.name} ${target.actorKind === "monster" ? "queda fuera de combate" : "ya no puede actuar"}`;
  return result;
}

function describeEffects({ actor, target, effects, attack }: ActOutcome) {
  return effects.map((effect) => {
    const name = effect.targetId === target.sheet.id ? target.sheet.name : actor.sheet.name;
    const change = (effect.after ?? 0) - (effect.before ?? 0);
    if (effect.stat === "condition") {
      return effect.op === "sub" ? `Se disipan los efectos que afectaban a ${name}.` : `${name} ${conditions[effect.value as ConditionId]}.`;
    }
    const resource = effect.stat === "hp" ? "vida" : "energía mágica";
    if (effect.stat === "hp" && effect.op === "sub") {
      const applied = effect.before === null || effect.after === null ? effect.amount ?? 0 : -change;
      return `${name} recibe ${damage(applied)}${attack?.critical ? " con un golpe crítico" : ""}.`;
    }
    if (change > 0) return `${name} recupera ${change} de ${resource}.`;
    if (change < 0) return `${name} pierde ${-change} de ${resource}.`;
    return "";
  }).filter(Boolean).join(" ");
}

export function describeDeathSave(hero: string, save: DeathSaveOutcome) {
  const { roll, success, successes, failures, stabilized, dead, deathWarning } = save;
  const result = `${hero} ${success ? "supera" : "falla"} la tirada de salvación contra la muerte (sacó ${roll}).`;
  const count = `Lleva ${successes} ${successes === 1 ? "éxito" : "éxitos"} y ${failures} ${failures === 1 ? "fallo" : "fallos"}.`;
  const status = dead ? ` ${hero} muere.` : stabilized ? ` ${hero} se estabiliza, pero sigue sin poder actuar.`
    : deathWarning ? " Ojo: un fallo más sería mortal." : "";
  return `${result} ${count}${status}`;
}

export function describeFlee(outcome: FleeOutcome, nameOf: (id: string) => string, destination?: string) {
  const hero = nameOf(outcome.actorId);
  const ally = outcome.carryId ? nameOf(outcome.carryId) : undefined;
  if (outcome.escaped) {
    return `${hero} logra escapar ${destination ? `hacia ${destination}` : "por la salida declarada"}${ally ? ` llevando a ${ally}` : ""}.`;
  }
  const retaliation = outcome.retaliation;
  const reply = retaliation
    ? ` ${nameOf(retaliation.attackerId)} contraataca y ${attackResult(retaliation, false)}.` : "";
  return `${hero} no logra escapar${ally ? ` con ${ally}` : ""}.${reply}`;
}

export function describeCombatOutcome(
  outcome: D20Outcome, args: object, nameOf: (id: string) => string, addressedId?: string,
): string | undefined {
  const verb = (id: string, voseo: string, thirdPerson: string) =>
    id === addressedId ? voseo : `${nameOf(id)} ${thirdPerson}`;
  switch (outcome.kind) {
    case "moved": {
      const { id, zone } = outcome.actor.sheet;
      if (outcome.action === "stand_up") return `${verb(id, "Te levantás", "se levanta")}.`;
      if (outcome.deferredEngagement) {
        if (outcome.actor.actorKind === "monster" && outcome.engageTargetId) {
          return `${nameOf(id)} se acerca a ${nameOf(outcome.engageTargetId)}, pero aún no queda a su alcance.`;
        }
        return `${verb(id, "Te acercás, pero todavía no llegás a trabarte", "se acerca, pero todavía no llega a trabarse")} en combate.`;
      }
      if (outcome.engageTargetId) {
        const approach = outcome.actor.actorKind === "monster" ? "se traba en combate con" : "se acerca a";
        return `${verb(id, "Te acercás a", approach)} ${nameOf(outcome.engageTargetId)}.`;
      }
      if (zone === "cuerpo_a_cuerpo") return `${verb(id, "Entrás", "entra")} en combate cuerpo a cuerpo.`;
      const { actor } = moveProposalSchema.parse({ kind: "move", ...args });
      return `${zone === "lejos" || actor.sheet.zone !== "lejos"
        ? verb(id, "Te alejás", "se aleja") : verb(id, "Te acercás", "se acerca")}.`;
    }
    case "attack_resolved": {
      const { attackerId, special, target } = outcome;
      const attack = special
        ? verb(attackerId, `Usás «${special.name}» contra`, `usa «${special.name}» contra`)
        : verb(attackerId, "Atacás a", "ataca a");
      return `${attack} ${target.sheet.name} y ${attackResult(outcome, attackerId === addressedId)}.`;
    }
    case "dodged":
      return `${verb(outcome.actorId, "Te preparás", "se prepara")} para esquivar.`;
    case "skill_used": {
      const { actor, target, attack, appliedCondition, healed, clearedConditions } = outcome;
      const skill = JOB_SKILLS[outcome.skillId].name;
      const action = verb(actor.id, `Usás «${skill}»`, `usa «${skill}»`);
      const targetName = target?.sheet.name;
      if (attack) {
        const condition = appliedCondition ? ` ${attack.target.sheet.name} ${conditions[appliedCondition]}.` : "";
        return `${action} contra ${attack.target.sheet.name} y ${attackResult(attack, actor.id === addressedId)}.${condition}`;
      }
      const healing = healed > 0 ? ` ${targetName} recupera ${healed} de vida.` : "";
      const cleared = clearedConditions ? ` Se disipan los efectos que afectaban a ${targetName}.` : "";
      return `${action}${targetName ? ` sobre ${targetName}` : ""}.${healing}${cleared}`;
    }
    case "item_used": {
      const { actor, target, itemId, amount } = outcome;
      const item = CONSUMABLES[itemId].name.toLowerCase();
      const resource = itemId === "pocion_vida" ? "vida" : "energía mágica";
      return `${verb(actor.id, "Usás", "usa")} una ${item}. ${target.name} recupera ${amount} de ${resource}.`;
    }
    case "rested": {
      const { character, restKind, hpRecovered, mpRecovered } = outcome;
      const recovery = [
        hpRecovered > 0 && `${hpRecovered} de vida`,
        mpRecovered > 0 && `${mpRecovered} de energía mágica`,
      ].filter(Boolean).join(" y ");
      const rest = `${verb(character.id, "Hacés", "hace")} un descanso ${restKind}`;
      return recovery
        ? `${rest} y ${character.id === addressedId ? "recuperás" : "recupera"} ${recovery}.`
        : `${rest}.`;
    }
    case "medicina_revive_resolved":
      return outcome.revived
        ? `${verb(outcome.check.actorId, "Ayudás", "ayuda")} a ${outcome.target.name} a reincorporarse.`
        : `${verb(outcome.check.actorId, "No conseguís", "no consigue")} reanimar a ${outcome.target.name}.`;
    case "acted": {
      const { actor, target, preset, attack, success, targetDowned } = outcome;
      const actorId = actor.sheet.id;
      const action = verb(actorId, `Usás «${preset.name}»`, `usa «${preset.name}»`);
      const on = target.sheet.id === actorId ? "" : ` ${attack ? "contra" : "sobre"} ${target.sheet.name}`;
      if (attack && !attack.hit) return `${action}${on} y ${actorId === addressedId ? "fallás" : "falla"}.`;
      if (success === false) return `${action}${on}, pero ${actorId === addressedId ? "no lo conseguís" : "no lo consigue"}.`;
      const downed = targetDowned
        ? ` ${target.sheet.name} ${target.actorKind === "monster" ? "queda fuera de combate" : "ya no puede actuar"}.` : "";
      return [`${action}${on}.`, describeEffects(outcome), downed.trim()].filter(Boolean).join(" ");
    }
    case "check_resolved":
      return outcome.success
        ? `${verb(outcome.actorId, "Superás", "supera")} la prueba.`
        : `${verb(outcome.actorId, "No superás", "no supera")} la prueba.`;
    case "turn_started": {
      const { actor, deathSave, poisonDamage, losesAction } = outcome;
      const { name } = actor.sheet;
      const lostAction = actor.actorKind === "monster" && actor.sheet.actionsPerRound > 1
        ? `una de sus ${actor.sheet.actionsPerRound} acciones`
        : "su acción";
      return [
        poisonDamage > 0 ? `${name} sufre ${damage(poisonDamage)} por el veneno.` : "",
        losesAction ? `${name} pierde ${lostAction} por el aturdimiento.` : "",
        deathSave ? describeDeathSave(name, deathSave) : "",
      ].filter(Boolean).join(" ") || undefined;
    }
  }
}
