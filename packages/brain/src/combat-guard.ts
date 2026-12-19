import { JOB_SKILLS, moveProposalSchema, ZONE_ORDER } from "@astarion/engine/rulesets/d20";
import type { ActOutcome, AttackOutcome, ConditionId, D20Outcome } from "@astarion/engine/rulesets/d20";

export type CombatNarrationContext = {
  strictRecap?: boolean;
  addressedId?: string;
  partyTravelers?: readonly string[];
  combatants?: readonly { id: string; name: string; role?: string; downed?: boolean; dead?: boolean; stabilized?: boolean }[];
  records: readonly { outcome: D20Outcome | { kind: "party_moved"; locationId: string }; args: object }[];
};

type RecordedAttack = Pick<AttackOutcome, "attackerId" | "targetId" | "hit" | "damage" | "targetDowned" | "critical" | "target">;

function actedAttack({ actor, target, attack, effects, targetDowned }: ActOutcome): RecordedAttack {
  const damage = effects.reduce((total, { stat, op, targetId, amount }) =>
    stat === "hp" && op === "sub" && targetId === target.sheet.id ? total + (amount ?? 0) : total, 0);
  return {
    attackerId: actor.sheet.id, targetId: target.sheet.id, target,
    hit: attack?.hit ?? false, critical: attack?.critical ?? false, damage, targetDowned,
  };
}

export function healthRecoveryTarget(outcome: CombatNarrationContext["records"][number]["outcome"]): string | undefined {
  if (outcome.kind === "skill_used" && outcome.healed > 0) return outcome.target?.sheet.id;
  if (outcome.kind === "acted") {
    return outcome.effects.find(({ stat, after, before }) => stat === "hp" && (after ?? 0) > (before ?? 0))?.targetId;
  }
  if (outcome.kind === "item_used" && outcome.itemId === "pocion_vida" && outcome.amount > 0) return outcome.target.id;
}

const zoneLabel = /\bcuerpo_a_cuerpo\b|\b(?:a|hacia|en|desde|hasta)\s+["'«“`]?\s*(?:cerca|lejos)\b(?!\s+de\b)|\b(?:zona|rango|distancia)\s+(?:de\s+)?["'«“`]?(?:cerca|lejos)\b|["'«“`](?:cerca|lejos)["'»”`]/u;
const forcedMovement = /\b(?:empuj\w*|desplaz\w*|arrastr\w*|derrib\w*|lanz\w+ por los aires)\b/u;
const movementDenied = /\b(?:bloque\w*|impid\w*|imped\w*|oblig\w*|forz\w*)\b.{0,90}\b(?:retir\w*|retroced\w*|alej\w*|ganar (?:mas )?distancia|mantener (?:tu|su) posicion)\b|\b(?:te (?:presiona|tiene) demasiado cerca|te mantiene acorralad\w*)\b.{0,90}\b(?:retir\w*|retroced\w*|alej\w*)\b/u;
const attemptedMovement = /\b(?:sin (?:poder|lograr)|imposibilidad de|intent(?:a|as|an|o|aste|aron)|no (?:p(?:oder|odes|uede|udo|udiste|odias)|logr\w*|consigu\w*|hay forma de))\s+(?:alejar\w*|retroced\w*|mover\w*|retirar\w*)\b/gu;
const generalCombatPressure = /\bla presion del combate (?:le|te) impide\s+(?:alejar\w*|retroced\w*|mover\w*|retirar\w*)\b/gu;
const backstep = /\b(?:(?:da|das|dan|dio|diste|dieron)\s+(?:\w+\s+)?)?pasos? (?:hacia )?atras\b/u;
const travelDestination = /\b(a|al|hasta|hacia)\s+(?:(?:el|la|los|las)\s+)?\[\[([a-z][a-z0-9_-]*)\]\]/gu;
const destinationComplement = `\\s+(?:\\w+mente\\s+)*${travelDestination.source}`;
const arrival = new RegExp(`(?<!no )\\blleg\\w*\\b(?=${destinationComplement})`, "u");
const travelDestinations = new RegExp(`^${destinationComplement}(?:\\s+(?:y|e)${destinationComplement})*`, "u");
const travelerRef = /\[\[([a-z][a-z0-9_-]*)\]\]/gu;
const travelerList = `${travelerRef.source}(?:\\s*(?:,|\\by\\b|\\be\\b)\\s*(?:(?:el|la)\\s+)?${travelerRef.source})`;
const coordinatedTravelers = new RegExp(`^(?:(?:el|la)\\s+)?${travelerList}+$`, "u");
const leadingTravelers = new RegExp(`^${travelerList}*`, "u");
const motionClauseBoundary = /[,;]|\b(?:y|pero|asi que|mientras(?!\s+tanto\b))\b/gu;
const travelLeadIn = /^(?:(?:por fin|al fin|a continuacion|por ultimo|de pronto|sin embargo|aun asi|mientras tanto|entonces|despues|luego|ya|\w+mente)\s+)+/u;
const travelPlan = /(?:^|\s)(?:va(?:n|s)? a|planea(?:n|s)?|quiere(?:n|s)?)\s*$/u;
const completedTravel = /^(?:avanz|lleg)(?:a|as|an|aste|aron|o)$/u;
const travelSubjectText = (lead: string) => lead.trim().replace(travelLeadIn, "").replace(travelPlan, "").trim();

function coordinatedTravelSubject(lead: string): string | undefined {
  const starts = [0, ...[...lead.matchAll(motionClauseBoundary)].map(({ index, 0: separator }) => index + separator.length)];
  return starts.map((start) => travelSubjectText(lead.slice(start))).find((subject) => coordinatedTravelers.test(subject));
}

const motion = /\b(?:retroced\w*|repleg\w*|apart\w*|alej\w*|acerc\w*|avanz\w*|trastabill\w*|se mov\w*|te mov\w*|se mueve\w*|se retir\w*|te retir\w*|cierra la distancia|acorta la distancia)\b/u;
const away = (text: string) => /\b(?:retroced\w*|repleg\w*|apart\w*|alej\w*|retir\w*)\b/u.test(text) || backstep.test(text);
const closer = /\b(?:acerc\w*|avanz\w*|cierra la distancia|acorta la distancia)\b/u;
const impact = /\b(?:impact\w*|conect\w*|(?:hund|clav)\w* (?:su|tu) (?!mirada|vista)\p{L}+|aciert\w*|acertas|alcanza\w*|asesta\w*|hiere\w*|herid\w*|sangr\w*|grun\w* de dolor|(?:caus|inflig|sufr|recib)\w* (?:\d+ (?:puntos? de )?)?dano)\b/u;
const missed = /\b(?:fall[aoe]\w*|err(?:a|an|as|o|aron|ando|aste)|no (?:\w+ ){0,3}(?:impact\w*|conect\w*|alcanz\w*|acert\w*|atacar)|(?:golpe|ataque|proyectil) no llega|(?:se|lo|la) desvi\w*|(?:antes de|sin) (?:lograr )?(?:impactar\w*|hacer dano)|(?:apenas|solo|solamente) (?:cort|rasg|taj)\w* el aire)\b/u;
const deathSave = /\b(?:salvacion contra la muerte|tirada de salvacion|fallos? (?:mas|acumulados))\b/u;
const dead = /\b(?:muere\w*|murio|muerte|fallec\w*|sin (?:senales de )?vida|vida se (?:desvanec\w*|extingu\w*))\b/u;
const stableState = /\b(?:estabilizad[oa]s?|(?:est(?:a|as|an)|sig\w*|segu\w*|qued\w*|permanec\w*) estables?)\b/u;
const stabilized = new RegExp(`\\bestabiliz\\w*\\b|${stableState.source}`, "u");
const recovery = /\b(?:dej\w* de (?:desangr|sangr)\w*|(?:detien|deten|fren|ces)\w* (?:el sangrado|la hemorragia)|cierr\w* (?:l[ao]s?|sus?) heridas?|heridas? (?:se )?cierr\w*|fuera de peligro|a salvo)\b/gu;
const restraintVerb = /(?:atrap|inmoviliz|enred|sujet|aprision|retien|reten)\w*/u.source;
const restraint = new RegExp(
  /\b(?:cort|bloque)\w* (?:el|su|tu) paso\b|\brode\w* con\b[^,;.]*\b(?:raices?|enredaderas?|lianas?|zarzas?|cuerdas?)\b[^,;.]*\bque (?:\w+ )?(?:apriet|cierr|atrap|impid|imped)\w*/u.source
    + "|\\b(?:me|te|la|lo|las|los|nos) " + restraintVerb + "\\b"
    + "|\\b" + restraintVerb + "\\s+a\\s+(?:(?:el|la) )?(?:\\[\\[|\\p{L})"
    + "|\\b(?:queda|esta)\\w* " + restraintVerb + "\\b", "u");
const obstruction = /\b(?:impid|imped)\w* (?:a (?:(?:el|la) )?\[\[[a-z][a-z0-9_-]*\]\] )?(?:\w+ ){0,3}/u.source;
const actionBlocked = new RegExp(obstruction + "actuar\\b", "gu");
const stepBlocked = new RegExp(obstruction + "(?:avanzar|pasar|moverse|moverte)\\b", "gu");
const newlyDowned = /\b(?:cae inconsciente|queda inconsciente|pierde el conocimiento|se desploma)\b/u;
const downed = /\b(?:no (?:puede|podra) (?:actuar|moverse|levantarse)|incapaz de (?:moverse|actuar|luchar)|fuera de combate|yac[ea]\w*|tendid[oa] en el suelo)\b/u;
const lingeringWounds = /\b(?:sus heridas son graves|la gravedad de sus heridas|la sangre (?:se mezcla|tine))\b/gu;
const newRecovery = /\breciente recuperacion\b/u;
const casting = /\b(?:canaliz\w*|(?:lanz|conjur)\w* (?:\w+ ){0,3}(?:magia|conjuro|hechizo)|magia .* se disipa)\b/u;
const healing = /\b(?:san[ao]\w*|cur[ao]\w*|recuper\w*|restaur\w*) (?:\d+ (?:puntos? )?(?:de )?)?(?:vida|salud|hp|pv)\b/u;
const restAction = /^(?:(\[\[[a-z][a-z0-9_-]*\]\])\s+)?(?:descans(a|as)|(?:hac(e|es)|tom(a|as)) un descanso)(?:\s+(corto|largo))?\b/u;
const restRecovery = /^(?:(\d+) (?:puntos? )?de |(?:parte de )?(?:su |tu |la )?)?(vida|salud|energia magica)$/u;
const dodge = /\b(?:esquiv\w*|se pone en guardia|te pones en guardia|se prepara para defenderse)\b/u;
const conditions: readonly [ConditionId, RegExp][] = [
  ["derribado", /\b(?:derrib\w*|tumb\w*|(?:cae|caes|caen|queda|quedas|quedan) (?:de rodillas|al suelo|en el suelo|boca (?:arriba|abajo)))\b/u],
  ["aturdido", /\b(?:aturd\w*|aturdimiento|aturull\w*|desestabiliz\w*|tambale\w*|maread\w*|desorient\w*|pierde el equilibrio)\b/u],
  ["envenenado", /\b(?:envenen\w*|intoxic\w*)\b/u],
  ["asustado", /\b(?:asust\w*|aterroriz\w*|atemoriz\w*|paraliz\w* de miedo)\b/u],
];

const consequence = /^(?:(?:y|e)\s+)?(?:\p{L}+mente\s+)?(?!(?:cuando|mando|comando|bando|blando|contrabando)\b)(\p{L}+?)(?:ando|iendo|yendo)((?:me|te|se|nos)?(?:l[aeo]s?)?)\b/u;
const causative = /^(?:dej|hac|provoc|caus|logr|oblig|forz|pon|volv|convirt|impid)$/u;
const defenseBreak = /\b(?:abr\w* (?:una? )?(?:brecha|hueco|grieta) en|(?:romp|quebr|resquebraj|fractur|derrumb|debilit)\w*) (?:l[ao]s?|[st]us?) (?:defensas?|guardia)\b|\b(?:defensas?|guardia) (?:se )?(?:romp|quiebr|resquebraj|fractur|derrumb|debilit|ced)\w*\b/u;
const conjured = /(?<!\bsangre )\bque (?:se )?(?:brot|surg|emerg|aparec|materializ|alz|levant|form|despleg|interpon)\w*|\bde la nada\b/u;
const clauseSeparator = /(\s*[,;]\s*|\s+(?:y|e)\s+)/u;
const normalize = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const damageAmount = /\b(\d+)\s+(?:puntos? (?:de )?|de )?dano\b/gu;
const healthLost = /\b(?:arranc|quit|rest|perd|pierde)\w*\s+(\d+)\s+(?:puntos? )?(?:de )?(?:vida|salud)\b/gu;
const criticalHit = /\bgolpe critic[oa]\b/u;
const combatAction = /\b(?:atac\w*|golpe\w*|embist\w*|arremet\w*|dispar\w*|dan[oa]\w*|reincorpor\w*|reanim\w*|recuper\w* (?:vida|energia)|(?:super\w*|fall\w*) la prueba)\b/u;
const standingUp = /\b(?:(?:me|te|nos) levant\w*\b|se levant\w*\b(?!\s+(?:(?:el|la|un|una)\s+)?(?:polvo|humo|niebla|neblina|bruma|viento)\b)|(?:me|te|se|nos) incorpor\w*\b)/u;
const damageClauseBoundary = /[,;]|\b(?:y|e|pero|mientras|por su parte)\b/u;
const leadingConnector = /^(?:mientras tanto|aun as[ií]|sin embargo|por (?:su parte|otro lado)|no obstante),\s*/iu;
const implicitSubject = /^(?:ante [^,]+,\s*)?(?:se (?:mantiene|concentra|queda|prepara|pone)|mantiene|adopta)\b/u;
const sentenceEnd = /[.!?…][»”"'’)\]]*$/u;
const sentenceBoundary = /(?<=[.!?…])\s+|(?<!:\s*)\n+/u;
const quotedSentenceAndTail = /^(.+[.!?…][»”"'’)\]]+)\s+(\S.*)$/su;

export function filterCombatProse(draft: string, { strictRecap, addressedId, partyTravelers = [], combatants: state = [], records }: CombatNarrationContext) {
  const outcomes = records.map(({ outcome }) => outcome);
  const rests = outcomes.flatMap((outcome, index) => outcome.kind === "rested" ? [{ outcome, index }] : []);
  const arrivals = outcomes.flatMap((outcome, index) =>
    outcome.kind === "party_moved" ? [{ locationId: outcome.locationId, index }] : []);
  const attacks = outcomes.flatMap((outcome, index): { attack: RecordedAttack; index: number }[] =>
    outcome.kind === "attack_resolved" ? [{ attack: outcome, index }]
      : outcome.kind === "skill_used" && outcome.attack ? [{ attack: outcome.attack, index }]
        : outcome.kind === "acted" && outcome.attack ? [{ attack: actedAttack(outcome), index }] : []);
  const effects = outcomes.flatMap((outcome) => outcome.kind === "skill_used" && outcome.appliedCondition && outcome.target
    ? [{ id: outcome.target.sheet.id, effect: outcome.appliedCondition }]
    : outcome.kind === "acted" ? outcome.effects.flatMap(({ stat, op, targetId, value }) => stat === "condition" && op !== "sub"
      ? [{ id: targetId, effect: value as ConditionId }] : []) : []);
  const heals = outcomes.flatMap((outcome) => healthRecoveryTarget(outcome) ?? []);
  const stabilizations = new Set(outcomes.flatMap((outcome) =>
    outcome.kind === "turn_started" && outcome.deathSave?.stabilized ? [outcome.actor.sheet.id] : []));
  const recoveries = new Set([...heals, ...stabilizations, ...outcomes.flatMap((outcome) => {
    if (outcome.kind === "medicina_revive_resolved" && outcome.revived) return [outcome.target.id];
    if (outcome.kind === "acted") return outcome.effects.flatMap(({ stat, before, after, targetId }) =>
      stat === "hp" && (after ?? 0) > (before ?? 0) ? [targetId] : []);
    return [];
  })]);
  const moves = records.flatMap(({ outcome, args }, index) => {
    if (outcome.kind !== "moved" || outcome.action !== "step") return [];
    const prior = moveProposalSchema.safeParse({ ...args, kind: "move" }).data;
    if (!prior) return [];
    return [{
      id: outcome.actor.sheet.id, toward: outcome.engageTargetId, index,
      deferred: outcome.deferredEngagement,
      delta: ZONE_ORDER[outcome.actor.sheet.zone] - ZONE_ORDER[prior.actor.sheet.zone],
    }];
  });
  const dodges = outcomes.flatMap((outcome) => outcome.kind === "dodged" ? [outcome.actorId] : []);
  const casters = outcomes.flatMap((outcome) => outcome.kind === "skill_used" ? [outcome.actor.id]
    : outcome.kind === "acted" && (outcome.preset.kind === "skill" || outcome.improvised) ? [outcome.actor.sheet.id] : []);
  const combatants = new Set([
    ...state.map(({ id }) => id),
    ...attacks.flatMap(({ attack: { attackerId, targetId } }) => [attackerId, targetId]),
    ...effects.map(({ id }) => id), ...heals, ...moves.flatMap(({ id, toward }) => toward ? [id, toward] : [id]), ...dodges,
    ...(addressedId ? [addressedId] : []),
  ]);
  const covered = new Set<number>();
  const canonical = (segment: string) => normalize(segment).replace(/\[\[([^\]\n]+)\]\]/gu, (reference, name: string) => {
    if (combatants.has(name)) return reference;
    const aliases = state.filter((actor) => normalize(actor.name) === name);
    return aliases.length === 1 ? `[[${aliases[0].id}]]` : reference;
  });
  const checkableClaims = [zoneLabel, deathSave, movementDenied, restraint, actionBlocked, stepBlocked, impact, missed, dead, stabilized, recovery, newlyDowned, downed, healing, dodge, motion, backstep, forcedMovement,
    casting, damageAmount, healthLost, ...conditions.map(([, pattern]) => pattern)];
  const outcomeClaims = [combatAction, standingUp, arrival, criticalHit, restAction, ...checkableClaims];
  const combatantNames = state.flatMap(({ name, role }) => [normalize(name), ...(role ? [normalize(role)] : [])]);
  const namePattern = (name: string) => new RegExp("(?<!\\p{L})" + name.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&") + "(?!\\p{L})", "gu");
  const mentions = (text: string) => [
    ...[...text.matchAll(travelerRef)].flatMap(({ 1: id, index }) => combatants.has(id) ? [{ id, index }] : []),
    ...combatantNames.flatMap((name) => {
      const matches = state.filter((actor) => normalize(actor.name) === name || (actor.role && normalize(actor.role) === name));
      return [...text.matchAll(namePattern(name))].map(({ index }) => ({ id: matches.length === 1 ? matches[0].id : undefined, index }));
    }),
  ];
  const namesCombatant = (clause: string) => [...clause.matchAll(/\[\[([a-z][a-z0-9_-]*)\]\]/gu)].some(([, id]) => combatants.has(id))
    || combatantNames.some((name) => new RegExp(`(?<!\\p{L})${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?!\\p{L})`, "u").test(clause));
  const recordedSkills = outcomes.flatMap((outcome) => outcome.kind === "skill_used"
    ? [`[[${outcome.skillId}]]`, ...(outcome.skillId in JOB_SKILLS ? [normalize(JOB_SKILLS[outcome.skillId].name)] : [])] : []);
  const maneuverNames = strictRecap ? [
    ...recordedSkills,
    ...outcomes.flatMap((outcome) => outcome.kind === "acted" ? [normalize(outcome.preset.name)]
      : outcome.kind === "attack_resolved" && outcome.special ? [normalize(outcome.special.name)] : []),
  ] : [];
  // A consequence clause acting on a combatant must make a claim the checks in keep() can verify against canon.
  const unrecordedEffect = (clause: string, head: boolean, clash: boolean) => {
    if (defenseBreak.test(clause)) return true;
    if (clash && conjured.test(clause) && !recordedSkills.some((skill) => clause.includes(skill))) return true;
    const gerund = head ? null : consequence.exec(clause);
    if (!gerund || !(causative.test(gerund[1]) || /l[aeo]s?$/u.test(gerund[2]) || namesCombatant(clause))) return false;
    return !checkableClaims.some((claim) => clause.search(claim) >= 0);
  };
  const prune = (segment: string) => {
    const [body, terminal] = /^(.*?)([.!?…]*)$/su.exec(segment)!.slice(1);
    const [head, ...rest] = body.split(clauseSeparator);
    const clauses = [{ separator: "", text: head }];
    for (let index = 0; index < rest.length; index += 2) {
      const [separator, text] = [rest[index], rest[index + 1]];
      if (/[,;]/u.test(separator) || consequence.test(canonical(text))) clauses.push({ separator, text });
      else clauses[clauses.length - 1].text += separator + text;
    }
    const sentence = canonical(body);
    const clash = outcomes.some(({ kind }) => kind !== "party_moved") && !arrival.test(sentence)
      && (namesCombatant(sentence) || checkableClaims.some((claim) => sentence.search(claim) >= 0));
    if (unrecordedEffect(canonical(clauses[0].text), true, clash)) return undefined;
    let kept = clauses[0].text;
    let dropped = 0;
    let carried: string | undefined;
    for (const { separator, text } of clauses.slice(1)) {
      if (unrecordedEffect(canonical(text), false, clash)) {
        dropped++;
        carried ??= separator;
        continue;
      }
      kept += (carried && /[,;]/u.test(carried) ? carried : separator) + text;
      carried = undefined;
    }
    return { text: kept + terminal, dropped };
  };
  const keep = (segment: string) => {
    const line = canonical(segment);
    const rest = restAction.exec(line);
    if (rest) {
      const [, subject, restsVerb, makesVerb, takesVerb, kind] = rest;
      const id = subject?.slice(2, -2) ?? ((restsVerb ?? makesVerb ?? takesVerb)?.endsWith("s") ? addressedId : undefined);
      const tail = line.slice(rest[0].length).replace(/[.!?…]+$/u, "");
      const recovery = /^ y recuperas? (.+)$/u.exec(tail);
      if (tail && !recovery) return false;
      const claims = new Map<string, number | undefined>();
      for (const phrase of recovery?.[1].split(" y ") ?? []) {
        const claim = restRecovery.exec(phrase);
        if (!claim) return false;
        const resource = claim[2] === "energia magica" ? "mp" : "hp";
        if (claims.has(resource)) return false;
        claims.set(resource, claim[1] === undefined ? undefined : Number(claim[1]));
      }
      const matches = (resource: string, recovered: number) => recovered > 0
        ? claims.has(resource) && (claims.get(resource) === undefined || claims.get(resource) === recovered)
        : !claims.has(resource);
      const matched = rests.find(({ outcome, index }) => !covered.has(index) && outcome.character.id === id
        && (!kind || outcome.restKind === kind) && matches("hp", outcome.hpRecovered) && matches("mp", outcome.mpRecovered));
      if (!matched) return false;
      covered.add(matched.index);
      return true;
    }
    const movementClaim = line.replace(generalCombatPressure, "").replace(attemptedMovement, "").replace(stepBlocked, "")
      .replace(/\bzona (?:mas )?alejad[ao]\b/gu, "");
    if (zoneLabel.test(line) || deathSave.test(line) || movementDenied.test(line.replace(generalCombatPressure, ""))) return false;
    const refs = [...line.matchAll(/\[\[([a-z][a-z0-9_-]*)\]\]/gu)].map((match) => match[1]);
    const stateFor = (claim: RegExp) => {
      const match = claim.exec(line);
      if (!match) return undefined;
      const before = line.slice(0, match.index);
      const subject = [...before.matchAll(/\[\[([a-z][a-z0-9_-]*)\]\]/gu)]
        .filter(([, id]) => combatants.has(id)).at(-1)?.[1];
      return state.find(({ id }) => id === (subject ?? addressedId));
    };
    if (dead.test(line) && !stateFor(dead)?.dead) return false;
    const effectTarget = (claim: RegExpMatchArray, text = line) => {
      const start = claim.index!;
      const before = text.slice(0, start);
      if (/\bte\b/u.test(claim[0]) || /\bte\s*$/u.test(before)) return addressedId;
      const after = text.slice(start + claim[0].length);
      const complement = /^\s+(?:a|de)\s+(?:(?:el|la)\s+)?/u.exec(after)?.[0];
      const target = mentions(claim[0])[0]
        ?? (complement ? mentions(after).find(({ index }) => index === complement.length) : undefined)
        ?? mentions(before).sort((a, b) => b.index - a.index)[0];
      return target ? target.id : addressedId;
    };
    if ([...line.matchAll(recovery)].some((claim) => !recoveries.has(effectTarget(claim) ?? ""))) return false;
    for (const claim of line.matchAll(new RegExp(stabilized.source, "gu"))) {
      const id = effectTarget(claim);
      const alreadyStable = stableState.test(claim[0]) && state.some((actor) => actor.id === id && actor.stabilized);
      if (!alreadyStable && !stabilizations.has(id ?? "")) return false;
    }
    const impediment = line.replace(generalCombatPressure, "");
    const supportedImpediment = (claim: RegExpMatchArray, condition: ConditionId) => {
      const target = effectTarget(claim, impediment);
      const cause = impediment.slice(0, claim.index);
      const existingIncapacity = /(?:\b(?:la|su|tu) caida\b|\bestar (?:caid[oa]|inconsciente)\b)[^.!?;,]*$/u.test(cause)
        && state.some(({ id, downed }) => id === target && downed);
      return existingIncapacity || effects.some(({ id, effect }) => id === target && effect === condition);
    };
    if ([...impediment.matchAll(stepBlocked)].some((claim) => !supportedImpediment(claim, "derribado"))) return false;
    if ([...impediment.matchAll(actionBlocked)].some((claim) => !supportedImpediment(claim, "aturdido"))) return false;
    if (restraint.test(impediment)) return false;
    const attackClause = line.split(/[,;]\s*(?:mientras|por su parte|y\s+\[\[)/u, 1)[0];
    const attackTargets = [...attackClause.matchAll(/(?:\ba|\bcontra|\bsobre)\s+(?:(?:el|la)\s+)?\[\[([a-z][a-z0-9_-]*)\]\]/gu)];
    const targetRefs = attackTargets.map((match) => match[1]);
    const attackerRefs = [...attackClause.matchAll(/\[\[([a-z][a-z0-9_-]*)\]\]\s+(?:(?:te|le|lo|la)\s+)?(?:atac|golpe|impact|aciert|asest|hiere|caus|inflig|arranc|quit|rest|dispar|descarg|arremet|lanz|conjur|fall)\w*\b/gu)]
      .filter((match) => combatants.has(match[1]) && !attackTargets.some((target) => target.index + target[0].length > match.index && target.index <= match.index))
      .map((match) => match[1]);
    const hitsAddressed = addressedId && /\bte (?:atac|golpe|impact|asest|hiere|caus|inflig|arranc|quit|rest)\w*\b/u.test(attackClause);
    const matchesTarget = (id: string) => targetRefs.length ? targetRefs.every((ref) => ref === id) : !refs.some((ref) => combatants.has(ref)) || refs.includes(id);
    const attackRefs = refs.filter((ref) => combatants.has(ref) && attackClause.includes(`[[${ref}]]`));
    const matchingAttacks = attacks.filter(({ attack: { attackerId, targetId } }) =>
      targetRefs.every((ref) => ref === targetId)
      && attackerRefs.every((ref) => ref === attackerId)
      && (!hitsAddressed || targetId === addressedId)
      && attackRefs.every((ref) => ref === attackerId || ref === targetId));
    const landed = matchingAttacks.filter(({ attack }) => attack.hit);
    if (casting.test(line) && !casters.some((id) => refs.includes(id) || (!refs.length && id === addressedId))) return false;
    const evadedAttack = /\besquiv(?:a|o|ando) (?:el acero|el golpe|el ataque|el proyectil)\b/u.test(line);
    const miss = missed.test(line) || evadedAttack;
    const action = line.replace(recovery, "").replace(/\b(?:por|que intente|que pueda) alcanz\w*\b|\balcanz\w* (?:una? |la )?(?:posicion|distancia|refugio)\b/gu, "");
    const describesDowned = downed.test(line) && stateFor(downed)?.downed;
    const staticInjury = stateFor(/\b(?:sus heridas son graves|la gravedad de sus heridas)\b/u)?.downed;
    const hasImpact = impact.test(describesDowned || staticInjury ? action.replace(lingeringWounds, "") : action);
    if (miss && !matchingAttacks.some(({ attack }) => !attack.hit)) return false;
    if (!miss && hasImpact && !landed.length) return false;
    if ((newlyDowned.test(line) || (downed.test(line) && !describesDowned))
      && !landed.some(({ attack: { targetDowned, targetId } }) => targetDowned && matchesTarget(targetId))) return false;
    if (healing.test(line) || (newRecovery.test(line) && !heals.some(matchesTarget))) return false;
    if (criticalHit.test(line) && !landed.some(({ attack }) => attack.critical)) return false;
    const dodgeMatch = evadedAttack ? null : dodge.exec(line);
    const dodgeLead = dodgeMatch ? line.slice(0, dodgeMatch.index + dodgeMatch[0].length) : "";
    const dodgeSubjects = [...dodgeLead.matchAll(/(?:^|[,;]|\b(?:y|pero|mientras|asi que)\b)\s*(?:(?:el|la)\s+)?\[\[([a-z][a-z0-9_-]*)\]\]|\b(?:te (?:preparas|pones|mantenes|concentras)|esquivas)\b/gu)];
    const dodgeSubject = dodgeSubjects.at(-1)?.[1] ?? addressedId;
    const matchingDodges = dodges.filter((id) => id === dodgeSubject);
    if (dodgeMatch && !matchingDodges.length) return false;
    let matchingMoves: typeof moves = [];
    let coveredArrival: number | undefined;
    const combatMotion = motion.exec(movementClaim) ?? backstep.exec(movementClaim);
    const arrivalMotion = arrival.exec(movementClaim);
    const motionMatch = arrivalMotion && (!combatMotion || arrivalMotion.index < combatMotion.index) ? arrivalMotion : combatMotion;
    if (motionMatch) {
      if (/\b(?:haciendol[oa]|logrando que|oblig\w*|forz\w*)\b/u.test(line) || forcedMovement.test(line)) return false;
      const motionLead = movementClaim.slice(0, motionMatch.index);
      const travelVerb = /^(?:avanz|lleg)/u.test(motionMatch[0]);
      const clauseLead = motionLead.split(motionClauseBoundary).at(-1)!.trim();
      const plan = travelVerb ? travelPlan.exec(clauseLead) : null;
      const travelLead = travelVerb ? clauseLead.replace(travelLeadIn, "") : clauseLead;
      const subject = (travelVerb ? travelSubjectText(clauseLead) : clauseLead)
        .replace(/^(?:el|la|los|las)\s+/u, "");
      const named = state.filter(({ name, role }) => subject === normalize(name) || subject === role);
      const secondPerson = /^(?:te\b|retrocedes\b|avanza(?:s|ste)\b|llega(?:s|ste)\b|trastabillas\b|das\b|diste\b)/u.test(motionMatch[0])
        || (plan && /\b(?:vas|planeas|quieres)\b/u.test(plan[0]));
      const namedSubject = /^\[\[([a-z][a-z0-9_-]*)\]\]$/u.exec(subject)?.[1] ?? (named.length === 1 ? named[0].id : undefined);
      const motionSubject = travelVerb
        ? namedSubject ?? (secondPerson && /^(?:vos|tu)?$/u.test(subject) ? addressedId : undefined)
        : secondPerson ? addressedId : namedSubject;
      const afterMotion = movementClaim.slice(motionMatch.index + motionMatch[0].length);
      const destinations = travelVerb
        ? [...(travelDestinations.exec(afterMotion)?.[0] ?? "").matchAll(travelDestination)]
        : [];
      const coordinated = travelVerb ? coordinatedTravelSubject(motionLead) : undefined;
      const implicitArrival = (motionMatch[0] === "llegar" && travelLead === "al")
        || (motionMatch[0] === "llegando" && !travelLead);
      const partySubject = coordinated
        ? [...coordinated.matchAll(travelerRef)].every(([, id]) => partyTravelers.includes(id))
        : motionSubject ? partyTravelers.includes(motionSubject) : /^(?:grupo|heroes|ustedes)$/u.test(subject) || implicitArrival;
      const partyTravel = travelVerb && arrivals.length > 0
        && !away(movementClaim) && !hasImpact && !motion.test(afterMotion) && !arrival.test(afterMotion)
        && partyTravelers.length > 0 && partySubject;
      if (partyTravel) {
        if (implicitArrival) {
          const continuation = afterMotion.split(/,\s*/u, 2)[1]?.replace(travelLeadIn, "").replace(/^(?:el|la)\s+/u, "") ?? "";
          const namedArrivals = leadingTravelers.exec(continuation)?.[0];
          if (namedArrivals ? [...namedArrivals.matchAll(travelerRef)].some(([, id]) => !partyTravelers.includes(id))
            : state.some(({ id, name }) => !partyTravelers.includes(id) && continuation.startsWith(`${normalize(name)} `))) return false;
        }
        for (const [, direction, destination] of destinations) {
          const recorded = arrivals.find(({ locationId }) => locationId === destination);
          if (!recorded) return false;
          if (!plan && direction !== "hacia" && (implicitArrival || completedTravel.test(motionMatch[0]))) coveredArrival = recorded.index;
        }
      } else {
        matchingMoves = moves.filter(({ id, toward, delta }) =>
          !coordinated && motionSubject === id
          && destinations.every(([, , destination]) => destination === toward)
          && [...line.matchAll(/\bacerc\w*\s+a\s+(?:(?:el|la)\s+)?\[\[([a-z][a-z0-9_-]*)\]\]/gu)]
            .every(([, target]) => target === toward)
          && (!away(movementClaim) || delta > 0) && (!closer.test(movementClaim) || delta < 0 || Boolean(toward)));
        if (!matchingMoves.length) return false;
      }
    }
    for (const [effect, pattern] of conditions) {
      if (!pattern.test(line)) continue;
      if (/\bdesestabiliz\w*\b/u.test(line) || !effects.some((applied) => applied.effect === effect && matchesTarget(applied.id))) return false;
    }
    if (forcedMovement.test(line) && !conditions[0][1].test(line)) return false;
    const hpLoss = [...line.matchAll(healthLost)];
    for (const quantity of line.matchAll(/(?:(\d+)\s+(?:puntos? )?(?:de )?)?(dano|vida|salud|hp|pv)\b/gu)) {
      const [, number, kind] = quantity;
      if (!number) {
        if (/^(?:hp|pv)$/u.test(kind) || /\bpuntos? de (?:dano|vida|salud)\b/u.test(line)) return false;
        continue;
      }
      const amount = Number(number);
      const loss = hpLoss.some((match) => match.index + match[0].length === quantity.index + quantity[0].length);
      if (!landed.some(({ attack: { target, damage } }) => (kind === "dano" || loss ? damage : target.sheet.hp) === amount)) return false;
    }
    const conditionClaimed = (condition: unknown) => conditions.some(([id, pattern]) => id === condition && pattern.test(line));
    const attackCovered = (index: number) => {
      const outcome = outcomes[index];
      if (outcome.kind === "acted") {
        return line.includes(normalize(outcome.preset.name)) && outcome.effects.every(({ stat, op, targetId, value }) =>
          stat === "hp" ? op === "sub" && targetId === outcome.target.sheet.id : stat === "condition" && op !== "sub" && conditionClaimed(value));
      }
      return outcome.kind !== "skill_used" || (line.includes(normalize(JOB_SKILLS[outcome.skillId].name))
        && !outcome.clearedConditions && !outcome.healed
        && (!outcome.appliedCondition || conditionClaimed(outcome.appliedCondition)));
    };
    const damageClaims = [...line.matchAll(damageAmount), ...hpLoss].sort((a, b) => a.index - b.index);
    const claimedHits = new Set<number>();
    let clauseStart = 0;
    for (const [i, { index, 0: claim, 1: amount }] of damageClaims.entries()) {
      const claimEnd = index + claim.length;
      const next = damageClaims[i + 1];
      const boundary = next && damageClauseBoundary.exec(line.slice(claimEnd, next.index));
      const clauseEnd = next ? claimEnd + (boundary?.index ?? 0) : line.length;
      const critical = criticalHit.test(line.slice(clauseStart, clauseEnd));
      clauseStart = clauseEnd;
      const matchingHits = landed.filter(({ attack }) =>
        attack.damage === Number(amount) && (!critical || attack.critical));
      const first = matchingHits[0]?.attack;
      if (miss || !first || matchingHits.some(({ attack }) =>
        attack.attackerId !== first.attackerId || attack.targetId !== first.targetId)) return false;
      const hit = matchingHits.find(({ attack, index }) =>
        (!attack.targetDowned || downed.test(line)) && (!attack.critical || critical)
        && attackCovered(index) && !covered.has(index) && !claimedHits.has(index));
      if (!hit) return false;
      claimedHits.add(hit.index);
    }
    for (const index of claimedHits) covered.add(index);
    if (miss) {
      const misses = matchingAttacks.filter(({ attack }) => !attack.hit);
      if (misses.length === 1 && attackCovered(misses[0].index)) covered.add(misses[0].index);
    }
    if (matchingMoves.length === 1) {
      const { index, toward, deferred } = matchingMoves[0];
      if (!deferred && (away(movementClaim) || closer.test(movementClaim)) && (!toward || refs.includes(toward))) covered.add(index);
    }
    if (dodgeMatch && matchingDodges.length === 1) {
      const index = outcomes.findIndex((outcome) => outcome.kind === "dodged" && outcome.actorId === matchingDodges[0]);
      covered.add(index);
    }
    if (coveredArrival !== undefined) covered.add(coveredArrival);
    return true;
  };
  const sentences = draft.trim().split(sentenceBoundary).flatMap((sentence) => {
    const quoted = !sentenceEnd.test(sentence.trimEnd()) && quotedSentenceAndTail.exec(sentence);
    return quoted ? quoted.slice(1) : [sentence];
  });
  const safe: string[] = [];
  let lastCovered = -1;
  let gap: boolean = false;
  let clipped = 0;
  for (const sentence of sentences) {
    const segment: string = gap ? sentence.replace(leadingConnector, "") : sentence;
    if (gap && implicitSubject.test(normalize(segment))) continue;
    const pruned = sentenceEnd.test(segment.trimEnd()) ? prune(segment) : undefined;
    const previousCoverage = strictRecap ? new Set(covered) : undefined;
    gap = !pruned || !sentenceEnd.test(pruned.text.trimEnd()) || !keep(pruned.text);
    if (!gap && pruned && previousCoverage) {
      const line = canonical(pruned.text);
      const added = [...covered].filter((index) => !previousCoverage.has(index));
      const claimsOutcome = namesCombatant(line) || maneuverNames.some((name) => line.includes(name))
        || outcomeClaims.some((claim) => line.search(claim) >= 0);
      if (added.length ? added.length !== 1 || added[0] <= lastCovered : claimsOutcome) {
        for (const index of added) covered.delete(index);
        gap = true;
      } else if (added.length) lastCovered = added[0];
    }
    if (!pruned || gap) continue;
    safe.push(pruned.text);
    clipped += pruned.dropped;
  }
  const removed = sentences.length - safe.length + clipped;
  return { text: removed ? safe.join(" ").trim() : draft, removed, covered };
}
