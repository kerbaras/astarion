import type { ZoneId } from "@astarion/engine/rulesets/d20";
import { combatTools } from "./d20.js";
import type { ActionIntent, ToolCall } from "./model.js";

const retreatPhrase = /^(?:retrocedo|me (?:alejo|retiro|aparto|pongo a distancia|(?:echo|voy|corro) para atras)|tomo distancia|doy un paso (?:hacia |para )?atras|(?:quiero|intento) (?:retroceder|alejarme|retirarme|dar un paso (?:hacia |para )?atras))(?: un poco)?(?: de (.+))?$/u;

function normalize(text: string) {
  return text.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export function explicitFlight(text: string, destinations: Iterable<{ name: string }>) {
  const questionStart = text.search(/[¿?]/u);
  if (questionStart !== -1
    && (text[questionStart] !== "¿" || !/(?:[.!;]|\s+(?:y|pero))\s*$/iu.test(text.slice(0, questionStart)))) return false;
  const [clause, ...rest] = normalize(text).replace(/^¡\s*/u, "").split(/[,.!;]|\s+(?:y|pero|o)(?:\s+|(?=¿))/u);
  const kind = rest.some((part) => part.trim()) ? "compound" : "bare";
  if (/^(?:(?:quiero|intento|voy a)\s+)?(?:huir|huyo|huimos|escapar(?:me|nos)?|me escapo|nos escapamos)\b/u.test(clause)) return kind;
  const direction = /^(?:vamonos|me voy|nos vamos|corro|corremos|me mando a correr|salgo corriendo|salimos corriendo)(?: todos)? (?:a|hacia|para) (.+)$/u.exec(clause)?.[1];
  if (!direction || /\b(?:para|sin salir)\b/u.test(direction)) return false;
  for (const { name } of destinations) {
    const place = normalize(name);
    if (direction === place || direction.startsWith(`${place} `)) return kind;
  }
  return false;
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

const movement = "retrocedo|me (?:alejo|aparto|retiro|separo|acerco|muevo)|doy un paso|tomo distancia";
const zone = String.raw`(cerca|lejos|cuerpo[ _]a[ _]cuerpo)(?=$|,|\s+(?:de|y|pero|para)\s)`;
const movementPurpose = new RegExp(String.raw`^(?:${movement})\b.*?\b(?=para\s)`, "u");
const stay = new RegExp(String.raw`^(?:para que (?:yo )?quede|(?:(?:quiero|prefiero|intento|voy a|para)\s+)?(?:me (?:quedo|mantengo)|quedar(?:me)?|mantenerme|termin(?:o|ar)))\s+(?:en\s+)?${zone}`, "u");
const moveTo = new RegExp(String.raw`^(?:${movement})\s+(?:a|hacia)\s+${zone}`, "u");
const clauseBoundary = /[.!;]|,\s*(?=mejor\b)|,?\s+(?:y|pero)\s+(?=(?:me|retrocedo|doy|tomo|mejor|quiero|prefiero|intento|voy|termino)\b)/u;

export function requestedCombatZone(text: string): ZoneId | null {
  const declaration = normalize(text).replace(/«[^»]*»|“[^”]*”|"[^"]*"|'[^']*'|‘[^’]*’|¿[^?]*\?/gu, ".");
  let requested: ZoneId | null = null;
  for (const part of declaration.split(clauseBoundary)) {
    const clause = part.trim().replace(/^¡?\s*(?:mejor\s+)?/u, "");
    const match = stay.exec(clause.replace(movementPurpose, "")) ?? moveTo.exec(clause);
    if (match) requested = match[1] === "cerca" || match[1] === "lejos" ? match[1] : "cuerpo_a_cuerpo";
  }
  return requested;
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
