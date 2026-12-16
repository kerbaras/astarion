import { combatTools } from "./d20.js";
import type { ActionIntent, ToolCall } from "./model.js";

const retreatPhrase = /^(?:retrocedo|me (?:alejo|retiro|aparto|pongo a distancia|(?:echo|voy|corro) para atras)|tomo distancia|doy un paso (?:hacia |para )?atras|(?:quiero|intento) (?:retroceder|alejarme|retirarme|dar un paso (?:hacia |para )?atras))(?: un poco)?(?: de (.+))?$/u;

function normalize(text: string) {
  return text.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export function explicitRetreat(text: string, adversaries: readonly { name: string }[]) {
  const retreat = retreatPhrase.exec(normalize(text).replace(/^¡|[.!]+$/gu, ""));
  if (!retreat) return false;
  const from = retreat[1]?.replace(/^(?:el |la )/u, "");
  return !from || adversaries.some(({ name }) => {
    const adversary = normalize(name).replace(/^(?:el |la )/u, "");
    return adversary === from || adversary.startsWith(`${from} `);
  });
}

export function proposedManeuver(call: ToolCall): {
  actorId: string; abilityId: string; targetId?: string; improvisation?: ActionIntent["maneuver"];
} | undefined {
  switch (call.name) {
    case "act":
      return combatTools.act.schema.safeParse(call.args).data;
    case "improvise": {
      const args = combatTools.improvise.schema.safeParse(call.args).data;
      if (!args) return;
      const { actorId, id, name, targetId, roll, condition, damage, healing, healSelf } = args;
      return { actorId, abilityId: id, targetId: targetId ?? actorId,
        improvisation: { id, name, roll, condition, damage, healing, healSelf } };
    }
    case "attack": {
      const args = combatTools.attack.schema.safeParse(call.args).data;
      return args && { actorId: args.attackerId, abilityId: "atacar", targetId: args.targetId };
    }
    case "use_skill": {
      const args = combatTools.use_skill.schema.safeParse(call.args).data;
      return args && { actorId: args.actorId, abilityId: args.skillId, targetId: args.targetId ?? args.actorId };
    }
    case "use_item": {
      const args = combatTools.use_item.schema.safeParse(call.args).data;
      return args && { actorId: args.actorId, abilityId: args.itemId, targetId: args.targetId ?? args.actorId };
    }
    case "medicina_revive": {
      const args = combatTools.medicina_revive.schema.safeParse(call.args).data;
      return args && { actorId: args.healerId, abilityId: "reanimar", targetId: args.targetId };
    }
  }
}
