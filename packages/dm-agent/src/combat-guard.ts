import { moveProposalSchema, ZONE_ORDER } from "@astarion/engine/rulesets/d20";
import type { AttackOutcome, ConditionId, D20Outcome } from "@astarion/engine/rulesets/d20";

export type CombatNarrationContext = {
  addressedId?: string;
  partyMoved?: boolean;
  records: readonly { outcome: D20Outcome; args: object }[];
};

const zoneLabel = /\bcuerpo_a_cuerpo\b|\b(?:a|hacia|en|desde|hasta)\s+["'«“`]?\s*(?:cerca|lejos)\b(?!\s+de\b)|\b(?:zona|rango|distancia)\s+(?:de\s+)?["'«“`]?(?:cerca|lejos)\b|["'«“`](?:cerca|lejos)["'»”`]/u;
const forcedMovement = /\b(?:empuj\w*|desplaz\w*|arrastr\w*|derrib\w*|lanz\w+ por los aires)\b/u;
const movementDenied = /\b(?:bloque\w*|impid\w*|imped\w*|oblig\w*|forz\w*)\b.{0,90}\b(?:retir\w*|retroced\w*|alej\w*|ganar (?:mas )?distancia|mantener (?:tu|su) posicion)\b/u;
const motion = /\b(?:retroced\w*|repleg\w*|apart\w*|alej\w*|acerc\w*|avanz\w*|se mov\w*|te mov\w*|se mueve\w*|se retir\w*|te retir\w*|cierra la distancia|acorta la distancia)\b/u;
const away = /\b(?:retroced\w*|repleg\w*|apart\w*|alej\w*|retir\w*)\b/u;
const closer = /\b(?:acerc\w*|avanz\w*|cierra la distancia|acorta la distancia)\b/u;
const impact = /\b(?:impact\w*|aciert\w*|acertas|alcanza\w*|asesta\w*|hiere\w*|herid\w*|sangr\w*|grun\w* de dolor|(?:caus|inflig|sufr|recib)\w* (?:\d+ (?:puntos? de )?)?dano)\b/u;
const missed = /\b(?:fall[aoe]\w*|err[ao]\w*|no (?:\w+ ){0,3}(?:impact\w*|alcanz\w*|acert\w*|atacar)|(?:golpe|ataque|proyectil) no llega|(?:se|lo|la) desvi\w*|sin (?:impactar|hacer dano))\b/u;
const death = /\b(?:salvacion contra la muerte|tirada de salvacion|fallos? (?:mas|acumulados)|muere\w*|murio|muerte|fallec\w*|sin (?:senales de )?vida|vida se (?:desvanec\w*|extingu\w*)|se estabiliz\w*)\b/u;
const downed = /\b(?:cae inconsciente|queda inconsciente|pierde el conocimiento|no (?:puede|podra) (?:actuar|moverse|levantarse)|incapaz de (?:moverse|actuar|luchar)|fuera de combate|yac[ea]\w*|tendid[oa] en el suelo)\b/u;
const casting = /\b(?:canaliz\w*|(?:lanz|conjur)\w* (?:\w+ ){0,3}(?:magia|conjuro|hechizo)|magia .* se disipa)\b/u;
const healing = /\b(?:san[ao]\w*|cur[ao]\w*|recuper\w*|restaur\w*) (?:\d+ (?:puntos? )?(?:de )?)?(?:vida|salud|hp|pv)\b/u;
const dodge = /\b(?:esquiv\w*|se pone en guardia|te pones en guardia|se prepara para defenderse)\b/u;
const conditions: readonly [ConditionId, RegExp][] = [
  ["derribado", /\b(?:derrib\w*|tumb\w*|(?:cae|caes|caen|queda|quedas|quedan) (?:de rodillas|al suelo|en el suelo|boca (?:arriba|abajo)))\b/u],
  ["aturdido", /\b(?:aturd\w*|aturdimiento|aturull\w*|desestabiliz\w*|tambale\w*|maread\w*|desorient\w*|pierde el equilibrio)\b/u],
  ["envenenado", /\b(?:envenen\w*|intoxic\w*)\b/u],
  ["asustado", /\b(?:asust\w*|aterroriz\w*|atemoriz\w*|paraliz\w* de miedo)\b/u],
];

const normalize = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

export function filterCombatProse(draft: string, { addressedId, partyMoved, records }: CombatNarrationContext) {
  const outcomes = records.map(({ outcome }) => outcome);
  const attacks = outcomes.flatMap((outcome): AttackOutcome[] => outcome.kind === "attack_resolved" ? [outcome]
    : outcome.kind === "skill_used" && outcome.attack ? [outcome.attack] : []);
  const effects = outcomes.flatMap((outcome) => outcome.kind === "skill_used" && outcome.appliedCondition && outcome.target
    ? [{ id: outcome.target.sheet.id, effect: outcome.appliedCondition }] : []);
  const heals = outcomes.flatMap((outcome) => {
    if (outcome.kind === "skill_used" && outcome.healed > 0 && outcome.target) {
      return [{ id: outcome.target.sheet.id, amount: outcome.healed }];
    }
    if (outcome.kind === "item_used" && outcome.itemId === "pocion_vida" && outcome.amount > 0) {
      return [{ id: outcome.target.id, amount: outcome.amount }];
    }
    return [];
  });
  const moves = records.flatMap(({ outcome, args }) => {
    if (outcome.kind !== "moved" || outcome.action !== "step") return [];
    const prior = moveProposalSchema.safeParse({ ...args, kind: "move" }).data;
    if (!prior) return [];
    return [{
      id: outcome.actor.sheet.id, toward: outcome.engageTargetId,
      delta: ZONE_ORDER[outcome.actor.sheet.zone] - ZONE_ORDER[prior.actor.sheet.zone],
    }];
  });
  const dodges = outcomes.flatMap((outcome) => outcome.kind === "dodged" ? [outcome.actorId] : []);
  const casters = outcomes.flatMap((outcome) => outcome.kind === "skill_used" ? [outcome.actor.id] : []);
  const combatants = new Set([
    ...attacks.flatMap(({ attackerId, targetId }) => [attackerId, targetId]),
    ...effects.map(({ id }) => id), ...heals.map(({ id }) => id), ...moves.flatMap(({ id, toward }) => toward ? [id, toward] : [id]), ...dodges,
    ...(addressedId ? [addressedId] : []),
  ]);
  const keep = (segment: string) => {
    const line = normalize(segment);
    if (zoneLabel.test(line) || death.test(line) || movementDenied.test(line)) return false;
    const refs = [...line.matchAll(/\[\[([a-z][a-z0-9_-]*)\]\]/gu)].map((match) => match[1]);
    const targetRefs = [...line.matchAll(/(?:\ba|\bcontra|\bsobre)\s+(?:(?:el|la)\s+)?\[\[([a-z][a-z0-9_-]*)\]\]/gu)]
      .map((match) => match[1]);
    const matchesTarget = (id: string) => targetRefs.length ? targetRefs.every((ref) => ref === id) : !refs.some((ref) => combatants.has(ref)) || refs.includes(id);
    const matchingAttacks = attacks.filter(({ attackerId, targetId }) =>
      targetRefs.every((ref) => ref === targetId)
      && refs.filter((ref) => combatants.has(ref)).every((ref) => ref === targetId || ref === attackerId));
    const landed = matchingAttacks.filter(({ hit }) => hit);
    if (casting.test(line) && !casters.some((id) => refs.includes(id) || (!refs.length && id === addressedId))) return false;
    const miss = missed.test(line);
    const hasImpact = impact.test(line);
    if (miss && !matchingAttacks.some(({ hit }) => !hit)) return false;
    if (!miss && hasImpact && !landed.length) return false;
    if (downed.test(line) && !landed.some(({ targetDowned, targetId }) => targetDowned && matchesTarget(targetId))) return false;
    const healed = healing.test(line);
    if (healed && !heals.some(({ id }) => matchesTarget(id))) return false;
    if (/\bcritic[oa]\b/u.test(line) && !landed.some(({ critical }) => critical)) return false;
    if (dodge.test(line) && !dodges.some((id) => refs.includes(id) || (!refs.length && id === addressedId))) return false;
    if (motion.test(line) && !(partyMoved && /\bavanz\w*\b/u.test(line) && !away.test(line) && !hasImpact)) {
      if (/\b(?:haciendol[oa]|logrando que|oblig\w*|forz\w*)\b/u.test(line) || hasImpact || forcedMovement.test(line)) return false;
      if (!moves.some(({ id, toward, delta }) =>
        (refs.includes(id) || (!refs.some((ref) => combatants.has(ref) && ref !== toward) && id === addressedId))
        && (!targetRefs.length || targetRefs.every((ref) => ref === toward))
        && (!away.test(line) || delta >= 0) && (!closer.test(line) || delta < 0 || Boolean(toward)))) return false;
    }
    for (const [effect, pattern] of conditions) {
      if (!pattern.test(line)) continue;
      if (/\bdesestabiliz\w*\b/u.test(line) || !effects.some((applied) => applied.effect === effect && matchesTarget(applied.id))) return false;
    }
    if (forcedMovement.test(line) && !conditions[0][1].test(line)) return false;
    for (const quantity of line.matchAll(/(?:(\d+)\s+(?:puntos? )?(?:de )?)?(dano|vida|salud|hp|pv)\b/gu)) {
      const [, number, kind] = quantity;
      if (!number) {
        if (/^(?:hp|pv)$/u.test(kind) || /\bpuntos? de (?:dano|vida|salud)\b/u.test(line)) return false;
        continue;
      }
      const amount = Number(number);
      if (healed && kind !== "dano") {
        if (!heals.some((entry) => entry.amount === amount && matchesTarget(entry.id))) return false;
        continue;
      }
      if (!landed.some(({ target, damage }) => (kind === "dano" ? damage : target.sheet.hp) === amount)) return false;
    }
    return true;
  };
  const sentences = draft.trim().split(/(?<=[.!?…])\s+|\n+/u);
  const safe = sentences.filter(keep);
  return { text: safe.length === sentences.length ? draft : safe.join(" ").trim(), removed: sentences.length - safe.length };
}
