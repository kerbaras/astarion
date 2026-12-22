import { escortedNpcs, isCheckSuccessTransition, sceneLocation, objectiveOutcome, openEnding, presentHeroes, projectScene, replay, routeBlocker, sceneResolutionRoute, stakesCheckBlocker } from "@astarion/engine";
import type { CanonEvent, FleeOutcome, Projection, StakesCheckOutcome } from "@astarion/engine";
import { CONSUMABLES, initiativeProposalSchema, JOB_SKILLS, SKILL_EFFECTS, SKILL_LABELS, WEAPONS } from "@astarion/engine/rulesets/d20";
import type { ActOutcome, D20Outcome } from "@astarion/engine/rulesets/d20";
import { parseAdventurePackage } from "@astarion/package-schema";
import { DEFEATED } from "./combat-driver.js";
import { describeFlee } from "./combat-narration.js";
import { checkFinding, committedFindings, publicFinding, recallFinding, transitionFinding } from "./findings.js";
import { crossingHandoff, crossingHandoffEvidence } from "./handoff-evidence.js";
import { combatPlaceholder } from "@astarion/narrator/prose-gate";
import { lootLabel } from "./loot.js";
import { systemTable } from "./system-table.js";
import { agentEffectTargetIsPublic, hiddenFeature, mentionsTableTerm, tableKnowledge, tableTermPattern, withArticle, withoutArticle } from "./table-knowledge.js";
import type { HeardLine } from "./table-knowledge.js";
import type { PlanExecutionResult } from "./turn-plan-executor.js";
import { attackCallout, openWayAround, projectCharacterSheets, projectPartyCharacters, refusedSeats, routeNeed, stationaryPosition, travelDestination } from "./turn-plan.js";
import type { IntentRejection, IntentResult, MessageReply, TurnPlanIntent } from "./turn-plan.js";
import { rewardText } from "./terminal-reward.js";
import {
  combatDescriptors, contentWords, contracted, dialogueMark, escapeRegex, listed, maxNarrationLine, mentionsPhrase, numbersIn,
  plainReply, playerCalloutLead, replyIdentity, sentence,
} from "@astarion/narrator/scene-outcome";
import type {
  CombatEquipment, CommittedAttack, Narration, OutcomeBeat, PrivatePayoff, RepetitionAudit, SceneOutcome,
} from "@astarion/narrator/scene-outcome";

export {
  assembleNarration, checkNarration, combatNarrationInput, combatNarrationOutcome, composeNarrationOutcome, maxDialogueLead,
  narrationSchema, proseGateEvidence, renderedOutcomeKeys, renderSceneOutcome, renderSceneOutcomeSpeech,
} from "@astarion/narrator/scene-outcome";
export type { Narration, OutcomeBeat, PrivatePayoff, RepetitionAudit, SceneOutcome } from "@astarion/narrator/scene-outcome";

const OFFERED_MOTIFS = 3;
const OFFERED_CALLBACKS = 3;
const dialogueQuotes = /[«»“”"]/gu;
const speechVerb = "(?:grit|pregunt|susurr|contest|exclam|murmur)(?:o|a|an|amos)|respond(?:o|e|en|emos)|digo|decimos|dic(?:e|en)";
const speechAttribution = (speaker: string) => {
  const name = [...(speaker.split(/\s+/u)[0] ?? speaker).normalize("NFD")]
    .map((char) => /\p{M}/u.test(char) ? "" : `${escapeRegex(char)}\\p{M}*`).join("");
  return new RegExp(`^(?:${name}(?:\\s+[\\p{L}\\p{M}]+){0,2},?\\s+)?(?:(?:le|les|te)\\s+)?(?:${speechVerb})(?:\\s+(?:a|al)\\s+[^:«“"]{1,40}?)?\\s*:\\s*(?=\\S)`, "iu");
};
const withoutAttribution = (span: string, speaker: string) => {
  const text = span.normalize("NFD");
  const lead = speechAttribution(speaker).exec(text);
  return (lead ? text.slice(lead[0].length) : text).normalize("NFC");
};
const QUOTED_SPEECH = /(?<=^|[\s:;,(—-])['‘"“«]([^'’"”»]+?)['’"”»](?=$|[\s.,;:!?)—-])/gu;
const FRAMED_SPEECH = /^(?:(?:[^'‘"“«¿]|¿[^?'‘"“«]*\?)*(?:[:—]|,(?=\s*['‘"“«][^'’"”»]+['’"”»][.!?]*\s*$))\s*)?(?=['‘"“«])/u;
const STRAY_CLOSING_QUOTE = /(?<=\S)['’"”»](?=$|[\s.,;:!?])/gu;
/** The words a hero says aloud: only the quoted part of "Le grito: '¡Vamos!'" or "Grito, '¡Vamos!'", without its quote marks; a quoted word inside an open question stays put. */
const spokenWords = (span: string) => {
  const framing = FRAMED_SPEECH.exec(span);
  if (!framing) return span.trim();
  const speech = span.slice(framing[0].length);
  const quoted = [...speech.matchAll(QUOTED_SPEECH)].map(([, words]) => words.trim()).filter(Boolean);
  return quoted.length ? quoted.join(" ") : speech.slice(1).replace(STRAY_CLOSING_QUOTE, "").trim();
};
const LEADING_ARTICLE = /^(?:el|la|los|las|un|una|unos|unas)\s+/iu;
const FORBIDDEN_OBSERVATION_TEXT = [
  /\bdesde donde est[aá]s\b/iu,
  /\bla informaci[oó]n disponible\b|\bya sabe lo que buscaba\b|\bcontra (?:CD|defensa)\b|\bmaniobra realizada\b|\b\d+\s*XP\b|\busa Atacar\b|\bqueda fuera de combate\b|\bel combate termina[^.!?]*\bvictoria\b|\b\d+\s+de\s+\d+\s+segmentos\b|\bgana(?:n)? Inspiraci[oó]n\b/iu,
  /(?:^|\n)\s*(?:[-*•]\s|\d+[.)]\s)/u,
  /\bno te puedo confirmar\b/iu,
  /\bya est[aá] acordado\b/iu,
  /\bla (?:escena|atenci[oó]n) se vuelve hacia\b/iu,
];

export function defaultTargetlessObservation(actorName: string): string {
  return `${actorName} mira alrededor y no distingue nada nuevo a simple vista.`;
}

export function safeTargetlessObservation(
  text: string | undefined,
  state: Projection,
  sessionId: string,
  knowledge = tableKnowledge(state, sessionId),
): string | undefined {
  if (!text) return undefined;
  const cleaned = text.replace(/\s+/gu, " ").trim();
  if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) return undefined;
  if (dialogueMark.test(cleaned)) return undefined;
  if (FORBIDDEN_OBSERVATION_TEXT.some((pattern) => pattern.test(cleaned))) return undefined;
  if (!knowledge.isPublicTranscriptText(cleaned) || knowledge.routeText(cleaned) !== cleaned) return undefined;
  const scene = projectScene(state, sessionId);
  if (scene) {
    for (const feature of scene.features.values()) {
      if (hiddenFeature(feature)) continue;
      const name = feature.name.trim();
      if (!name) continue;
      if (mentionsTableTerm(cleaned, name)) return undefined;
      const stripped = name.replace(LEADING_ARTICLE, "").trim();
      if (stripped && mentionsTableTerm(cleaned, stripped)) return undefined;
      const head = stripped.split(/\s+/u)[0];
      if (head && head.length >= 3 && mentionsTableTerm(cleaned, head)) return undefined;
    }
    const world = state.sceneWorld;
    if (world) {
      const openDestIds = new Set(
        scene.reachableExits.filter((route) => !routeBlocker(world, sessionId, route)).map(({ to }) => to),
      );
      for (const route of scene.reachableExits) {
        if (openDestIds.has(route.to) || !routeBlocker(world, sessionId, route)) continue;
        const dest = world.scenes.get(route.to)?.definition.name.trim();
        if (dest && mentionsTableTerm(cleaned, dest)) return undefined;
      }
    }
  }
  return cleaned;
}
const eventBeat = (fact: string, extra: Partial<OutcomeBeat> = {}) => ({
  kind: "event" as const, fact: sentence(fact), numbers: numbersIn(fact), ...extra,
});

const lowerFirst = (text: string) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

/** The scene feature an action works on, by whichever field its kind names it. */
function intentFeatureId(intent: TurnPlanIntent) {
  return intent.kind === "stunt" ? intent.stuntSource?.kind === "feature" ? intent.stuntSource.id : undefined
    : intent.kind === "improvise" ? intent.targetId : intent.featureId;
}

/** What a hero who already used their action does not get to do, as the table hears it: "no llega a darle una mano a Tomasa". */
function unreachedAction(intent: TurnPlanIntent, nameOf: (id: string) => string, publicText: (text: string) => string | undefined,
  scene?: ReturnType<typeof projectScene>) {
  if (intent.kind === "improvise") {
    const maneuver = intent.improvisation?.name && publicText(intent.improvisation.name.replace(/[.!?]+$/u, ""));
    return maneuver ? `no llega a ${lowerFirst(maneuver)}` : undefined;
  }
  const transitionId = intent.kind === "stunt" ? intent.stuntSource?.transitionId : intent.kind === "interact" ? intent.transitionId : undefined;
  if (transitionId) {
    const feature = scene?.features.get(intentFeatureId(intent) ?? "");
    const action = feature && !hiddenFeature(feature) && feature.transitions?.find(({ id }) => id === transitionId)?.action;
    const said = action && publicText(action.replace(/[.!?]+$/u, ""));
    return said ? `no llega a ${lowerFirst(said)}` : undefined;
  }
  if (intent.kind === "skill") {
    const skill = intent.abilityId && JOB_SKILLS[intent.abilityId]?.name;
    return skill ? `no llega a usar ${skill}` : undefined;
  }
  if (intent.kind !== "support") return undefined;
  switch (intent.supportAction) {
    case "assist": return intent.helpedPlayerId ? `no llega a darle una mano a ${nameOf(intent.helpedPlayerId)}` : "no llega a dar una mano";
    case "watch": return "no llega a quedarse de vigía";
    case "listen": return "no llega a ponerse a escuchar";
    case "guard": return "no llega a montar guardia";
    default: return undefined;
  }
}

function names(state: Projection, sessionId: string) {
  const sheets = new Map(projectPartyCharacters(state).map((sheet) => [sheet.id, sheet]));
  const monsters = state.sceneWorld?.actions.get(sessionId)?.monsters;
  let knowledge: ReturnType<typeof tableKnowledge> | undefined;
  return (id: string) => {
    const hero = sheets.get(id);
    if (hero) return hero.name;
    const npc = state.sceneWorld?.npcs.get(id);
    const name = monsters?.get(id)?.name ?? npc?.name ?? id;
    return npc ? (knowledge ??= tableKnowledge(state, sessionId)).npcNameForText(id, name) : name;
  };
}

const MECHANICAL_NUMBERS = new Set(["faces", "rolls", "kept", "total", "dc", "targetDef", "damage", "amount", "mpSpent"]);
function engineNumbers(value: unknown, out: number[] = []): number[] {
  if (Array.isArray(value)) for (const item of value) engineNumbers(item, out);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (MECHANICAL_NUMBERS.has(key) && typeof item === "number") out.push(item);
      else if (key === "faces" || key === "rolls" || key === "roll" || key === "damageRolls") engineNumbers(item, out);
    }
  }
  return out;
}

function featurePayoff(state: Projection, sceneId: string, featureId: string, transitionId: string, actor: string,
  knowledge: ReturnType<typeof tableKnowledge>) {
  const feature = state.sceneWorld?.scenes.get(sceneId)?.definition.features.find(({ id }) => id === featureId);
  const transition = feature?.transitions?.find(({ id }) => id === transitionId);
  if (!feature || !transition) return undefined;
  const action = transition.action;
  const result = sentence(`${actor} consigue ${action.charAt(0).toLowerCase()}${action.slice(1)}`);
  const finding = publicFinding(transitionFinding(state, sceneId, featureId, transitionId), knowledge);
  return eventBeat(result, { featureResult: { actor, feature: feature.name, action }, ...(finding && { finding }) });
}

function cluePayoff(state: Projection, event: CanonEvent, clueId: string, privatePayoffs?: PrivatePayoff[], atCost = false) {
  const clue = state.sceneWorld?.clues.get(clueId);
  if (!clue) return undefined;
  const discoveries = clue.discoveries.filter(({ seq, sessionId }) => seq <= event.seq && sessionId === event.sessionId);
  const recipients = [...new Set(discoveries.filter(({ seq }) => seq === event.seq).flatMap((entry) => entry.recipients))];
  if (!recipients.length) return undefined;
  const known = new Set(discoveries.flatMap((entry) => entry.recipients));
  const { fact } = clue.definition;
  if ([...state.party.keys()].every((id) => known.has(id))) {
    return eventBeat(`Descubren: ${fact}`, { requiredText: fact });
  }
  privatePayoffs?.push({ text: sentence(`Descubrís: ${fact}`), recipients, fact });
  if (atCost) return undefined;
  const finders = listed(recipients.map(names(state, event.sessionId)));
  return eventBeat(`${finders} ${recipients.length > 1 ? "se guardan" : "se guarda"} una pista`);
}

function complicationBeats(state: Projection, event: CanonEvent, sceneId: string) {
  return (state.sceneWorld?.scenes.get(sceneId)?.consequences ?? [])
    .filter(({ triggeredBy }) => triggeredBy.seq === event.seq && triggeredBy.sessionId === event.sessionId)
    .map(({ cue }) => {
      const text = tableKnowledge(state, event.sessionId).authoredText(cue);
      return eventBeat(text, { requiredText: text, complicationCue: true });
    });
}

function clockBeat(state: Projection, sceneId: string, clockId: string, authoredText: (text: string) => string) {
  const clock = state.sceneWorld?.scenes.get(sceneId)?.clocks.get(clockId);
  if (!clock) return undefined;
  const signal = authoredText(clock.signal);
  return eventBeat(signal, { requiredText: signal });
}

/** Renders one committed canon event as a fact the table may hear, or nothing when it is not material. */
function describe(event: CanonEvent, state: Projection, sessionId: string, mode: "live" | "recall",
  privatePayoffs?: PrivatePayoff[], events?: readonly CanonEvent[]): Omit<OutcomeBeat, "ref"> | undefined {
  const world = state.sceneWorld;
  const nameOf = names(state, sessionId);
  let knowledge: ReturnType<typeof tableKnowledge> | undefined;
  const authoredText = (text: string) => (knowledge ??= tableKnowledge(state, sessionId)).authoredText(text);
  const party = [...state.party.keys()];
  const heardByAll = (recipients: readonly string[]) => party.every((id) => recipients.includes(id));
  const sceneDef = (id: string) => world?.scenes.get(id)?.definition;
  const arrivalFrame = (target: NonNullable<ReturnType<typeof sceneDef>>) => {
    const location = world && sceneLocation(world, target.id)?.definition;
    const setting = target.description ?? (world?.atlas.authored ? location?.description : undefined);
    const mood = target.mood ?? (world?.atlas.authored ? location?.mood : undefined);
    return { ...(target.sensoryFrame && { frame: target.sensoryFrame }), ...(setting && { setting }), ...(mood && { mood }) };
  };
  const clueFact = (id: string) => world?.clues.get(id)?.definition.fact;
  const beat = eventBeat;
  switch (event.type) {
    case "quest_set": {
      const text = rewardText(event);
      return text ? beat(text, { confirmedResult: text }) : undefined;
    }
    case "npc_utterance": {
      const npc = world?.npcs.get(event.payload.npcId);
      if (!npc) return undefined;
      const label = nameOf(npc.id);
      const { gist, disclosures, recipients, response, narrativeHandoff } = event.payload;
      if (!heardByAll(recipients)) return beat(`${label} habla en privado con ${recipients.map(nameOf).join(" y ")}`);
      if (mode === "recall" && (response?.kind === "escort" || response?.kind === "part" || response?.kind === "farewell" || response?.kind === "offer"
        || response?.kind === "known" || response?.kind === "identity"
        || response?.kind === "deal" || response?.kind === "acknowledge"
        || (knowledge ??= tableKnowledge(state, sessionId)).publicNpcText(gist) !== gist
        || (response?.kind === "refusal" && response.reason === "unknown"))) return undefined;
      const facts = disclosures.flatMap((id) => clueFact(id) ?? []);
      if (response?.kind === "answer") {
        const clue = world?.clues.get(response.clueId);
        const handoffs = clue?.handoffs?.filter((entry) => entry.sessionId === sessionId);
        if (clue && handoffs?.some(({ fromId }) => fromId === npc.id) && handoffs.at(-1)?.toId !== npc.id) {
          const quote = authoredText(clue.definition.fact);
          const fact = `${label}: «${quote}»`;
          return {
            kind: "utterance", fact, numbers: numbersIn(fact), quote, confirmedResult: fact,
            npcId: npc.id, npc: { name: label, archetype: npc.archetype, voice: npc.voice },
            ...(facts.length && { disclosures: facts }),
          };
        }
      }
      if (response?.kind === "deal" || response?.kind === "acknowledge") {
        const offer = npc.offers.find(({ id }) => id === response.offerId);
        const joined = npc.relocations?.some(({ seq, sessionId: id, location }) =>
          seq === event.seq && id === sessionId && location.kind === "party");
        const quote = authoredText(response.kind === "deal"
          ? offer?.seal ?? "Trato hecho."
          : "Seguimos como quedamos.") + (joined ? " Voy con ustedes." : "");
        const fact = `${label}: «${quote}»`;
        return {
          kind: "utterance", fact, numbers: numbersIn(fact), quote,
          ...(response.kind === "deal" && { settled: true as const }),
          npcId: npc.id, npc: { name: label, archetype: npc.archetype, voice: npc.voice },
        };
      }
      const speaker = response?.kind === "offer" ? `${label} propone un trato` : label;
      const cost = response?.kind === "offer" ? npc.offers.find(({ id }) => id === response.offerId)?.cost : undefined;
      const price = cost && authoredText(cost);
      const quote = authoredText((knowledge ??= tableKnowledge(state, sessionId)).publicNpcText(gist.trim()));
      return {
        kind: "utterance", fact: `${narrativeHandoff ? `${authoredText(narrativeHandoff.lead)} y dice` : speaker}: «${quote}»${price ? ` A cambio de: ${price}` : ""}`,
        ...(narrativeHandoff && { handoffLead: authoredText(narrativeHandoff.lead) }),
        numbers: numbersIn(`${quote} ${price ?? ""}`),
        npcId: npc.id, npc: { name: label, archetype: npc.archetype, voice: npc.voice }, quote,
        ...(price && { price }),
        ...(facts.length && { disclosures: facts }),
      };
    }
    case "clue_revealed": {
      return cluePayoff(state, event, event.payload.clueId, privatePayoffs);
    }
    case "clue_handed_off": {
      const { clueId, fromId, toId, open, recovered } = event.payload;
      const prop = world?.clues.get(clueId)?.definition.prop;
      if (!prop) return undefined;
      const giver = nameOf(fromId);
      if (recovered) {
        if (mode === "recall") return beat(`Recuerdan cuando ${nameOf(toId)} recuperó ${prop.name} del cuerpo de ${giver}`);
        const confirmedResult = sentence(`${nameOf(toId)} recupera ${prop.name} del cuerpo de ${giver}`);
        return beat(confirmedResult, { confirmedResult });
      }
      if (mode === "recall") return beat(`Recuerdan cuando ${giver} le entregó ${prop.name} a ${nameOf(toId)}`);
      const confirmedResult = sentence(open
        ? `${giver} abre ${prop.name} y se lo entrega a ${nameOf(toId)}`
        : `${giver} le entrega ${prop.name} a ${nameOf(toId)}`);
      return beat(confirmedResult, { confirmedResult });
    }
    case "body_looted": {
      const { npcId, playerId, loot } = event.payload;
      if (mode === "recall") return beat(`Recuerdan cuando ${nameOf(playerId)} saqueó el cuerpo de ${nameOf(npcId)}`);
      const confirmedResult = sentence(`${nameOf(playerId)} toma del cuerpo de ${nameOf(npcId)}: ${listed(loot.map(lootLabel))}`);
      return beat(confirmedResult, { confirmedResult });
    }
    case "npc_robbed": {
      const { npcId, playerId, loot, itemId } = event.payload;
      if (mode === "recall") {
        return beat(`Recuerdan cuando ${nameOf(playerId)} le quitó a ${nameOf(npcId)} ${itemId ? listed(loot.map(lootLabel)) : "lo que llevaba"}`);
      }
      const confirmedResult = sentence(contracted(itemId
        ? `${nameOf(playerId)} le quita a ${nameOf(npcId)}: ${listed(loot.map(lootLabel))}`
        : `${nameOf(playerId)} le quita a ${nameOf(npcId)} lo que lleva encima: ${listed(loot.map(lootLabel))}`));
      return beat(confirmedResult, { confirmedResult });
    }
    case "ware_bought": {
      const { npcId, playerId, wareId, quantity, price } = event.payload;
      const name = world?.npcs.get(npcId)?.wares?.find(({ id }) => id === wareId)?.name ?? wareId;
      if (mode === "recall") return beat(`Recuerdan cuando ${nameOf(playerId)} le compró ${name} a ${nameOf(npcId)}`);
      const confirmedResult = sentence(`${nameOf(playerId)} le compra ${quantity > 1 ? `${name} × ${quantity}` : name} a ${nameOf(npcId)} y paga ${price * quantity} po`);
      return beat(confirmedResult, { confirmedResult });
    }
    case "feature_transitioned": {
      const { sceneId, featureId, transitionId, actorId, cause } = event.payload;
      return featurePayoff(state, sceneId, featureId, transitionId, nameOf(actorId ?? cause.sourceId),
        knowledge ??= tableKnowledge(state, sessionId));
    }
    case "roll_cancelled": {
      const request = state.rolls.get(event.payload.rollId)?.request;
      if (mode === "recall" || !request) return undefined;
      const label = (knowledge ??= tableKnowledge(state, sessionId)).publicRollLabel(request.label);
      const fact = `La tirada de ${nameOf(request.roller)} (${label}) quedó sin respuesta; el intento no se resolvió.`;
      return beat(fact, { confirmedResult: fact });
    }
    case "scene_traveled":
    case "scene_entered": {
      if (event.payload.cause.sourceId === "setup") return undefined;
      const route = world?.topology.routes.find(({ id }) => id === event.payload.routeId);
      const arrivedAt = world?.visits.get(sessionId)?.find(({ entered }) => entered.seq === event.seq)?.sceneId;
      const target = sceneDef(event.type === "scene_traveled" ? arrivedAt ?? route?.to ?? "" : event.payload.sceneId);
      if (!target) return undefined;
      const escorts = mode === "live" && world ? escortedNpcs(world, sessionId, event.seq).map(({ name }) => name) : [];
      const together = escorts.length ? contracted(`junto a ${listed(escorts)}`) : undefined;
      const travelers = event.type === "scene_traveled" ? event.payload.actorIds : undefined;
      const travelerSet = travelers ? new Set(travelers) : undefined;
      const unmoved = travelerSet ? [...state.party.keys()].filter((id) => !travelerSet.has(id)) : [];
      const then = mode === "live" ? stateAt(state, events, event.seq) : undefined;
      const carry = then && partyCarry(then, sessionId, travelers);
      const movers = travelers && unmoved.length ? travelers.map(nameOf) : undefined;
      const reached = carry
        ? carry.arrival(target.name, together)
        : movers?.length
          ? `${listed(movers)} ${movers.length > 1 ? "llegan" : "llega"} a ${target.name}${together ? ` ${together}` : ""}`
          : `El grupo llega a ${target.name}${together ? ` ${together}` : ""}`;
      const traveled = then && event.type === "scene_traveled";
      const behind = traveled ? leftBehind(then, sessionId, event.payload.sceneId, "queda", "quedan") : undefined;
      const found = traveled && route
        ? leftBehind(stateAt(state, events, event.seq - 1), sessionId, target.id, "sigue", "siguen")
        : undefined;
      const arrival = [reached, behind, found].filter(Boolean).map((part) => sentence(part!)).join(" ");
      const requiredText = unmoved.length
        ? arrival
        : carry
          ? `${carry.clause}${together ? ` ${together}` : ""}`
          : together;
      const notMoved = mode === "live" && unmoved.length ? unmoved.map(nameOf) : undefined;
      const extra = { ...(requiredText && { requiredText }), ...(notMoved && { notMoved }) };
      if (target.terminal && mode === "live") {
        const rewardSettled = events?.some((entry) => entry.sessionId === sessionId && entry.type === "quest_set"
          && entry.seq > event.seq && rewardText(entry));
        const confirmedResult = [sentence(arrival), target.sensoryFrame && authoredText(target.sensoryFrame),
          ...(rewardSettled ? [] : adventureEnding(state, sessionId, { carry: false, verdict: false }) ?? [])]
          .filter(Boolean).join(" ");
        return beat(confirmedResult, { ...extra, confirmedResult });
      }
      const visits = state.sceneWorld?.visits.get(sessionId) ?? [];
      const revisited = visits.some((visit) => visit.sceneId === target.id && visit.entered.seq < event.seq);
      return beat(arrival, { ...extra, ...(!revisited && arrivalFrame(target)) });
    }
    case "local_moved":
      if (event.payload.action === "step" && event.payload.targetId)
        return beat(`${nameOf(event.payload.actorId)} se acerca a ${nameOf(event.payload.targetId)}`);
      return beat(`${nameOf(event.payload.actorId)} ${event.payload.action === "stand_up" ? "se pone de pie" : "se mueve por el lugar"}`);
    case "clock_advanced": {
      const { sceneId, clockId } = event.payload;
      if (mode === "live") return clockBeat(stateAt(state, events, event.seq), sceneId, clockId, authoredText);
      const clock = sceneDef(sceneId)?.clocks?.find(({ id }) => id === clockId);
      return clock && beat(authoredText(`${clock.name} avanza: ${clock.signal}`));
    }
    case "npc_disposition_changed": {
      const npc = world?.npcs.get(event.payload.npcId);
      return npc && beat(event.payload.disposition === DEFEATED ? `${nameOf(npc.id)} ya no se levanta` : `${nameOf(npc.id)} cambia de actitud`);
    }
    case "combat_ended":
      if (event.payload.reason === "party_won") return beat("Ya nadie se les enfrenta");
      if (event.payload.reason === "party_defeated") {
        const fact = "El combate termina: el grupo cae.";
        return beat(fact, { confirmedResult: fact });
      }
      if (event.payload.reason === "truce") return beat("El trato sellado pone fin al combate");
      if (event.payload.reason === "partial_retreat") {
        const survivors = (event.payload.survivors ?? []).map(nameOf);
        const fallen = (event.payload.fallen ?? []).map(nameOf);
        const safe = `${listed(survivors)} ${survivors.length === 1 ? "escapó" : "escaparon"}`;
        const left = fallen.length ? `; ${listed(fallen)} ${fallen.length === 1 ? "cayó" : "cayeron"} en la escena` : "";
        const fact = `${safe}${left}`;
        return beat(`El combate termina tras la retirada: ${fact}`, { requiredText: fact });
      }
      return undefined;
    case "boss_tactic_used": {
      if (mode === "recall") return undefined;
      const { actorId, sceneId, cue, tactic, effect } = event.payload;
      if (effect.kind === "frighten") {
        const target = nameOf(effect.targetId);
        const frightened = {
          target, cue: authoredText(cue), cause: authoredText(tactic),
          effect: "El miedo le dificulta lo que intenta y no puede acercarse a quien lo asustó.",
        };
        return beat(`${sentence(frightened.cue)} ${sentence(frightened.cause)} ${target} se asusta. ${frightened.effect}`, { frightened });
      }
      const sheets = projectCharacterSheets(state);
      const consequence = {
        entangle: (targetId: string) => {
          const target = nameOf(targetId);
          const gender = sheets.get(targetId)?.gender;
          if (gender === "femenino") return `${target} queda en el suelo, enredada en las raíces`;
          if (gender === "neutro") return `${target} queda en el suelo entre las raíces`;
          return `${target} queda en el suelo, enredado en las raíces`;
        },
        push: (targetId: string) => `${nameOf(targetId)} queda lejos, fuera del cuerpo a cuerpo`,
      };
      const result = effect.kind === "advance_clock"
        ? `Avanza ${sceneDef(sceneId)?.clocks?.find(({ id }) => id === effect.clockId)?.name ?? effect.clockId}`
        : consequence[effect.kind](effect.targetId);
      return beat(`${nameOf(actorId)}: ${sentence(authoredText(cue))} ${sentence(authoredText(tactic))} ${result}`, { requiredText: result });
    }
    case "check_help_declared":
      return beat(`${nameOf(event.actor)} ayuda a ${nameOf(event.payload.playerId)}`);
    case "combat_fled": {
      const outcome = event.payload.outcome as FleeOutcome;
      const fact = describeFlee(outcome, nameOf, sceneDef(outcome.position.destinationId)?.name);
      return beat(fact, { requiredText: fact });
    }
    case "exploration_turn_completed": {
      const { sceneId } = event.payload;
      const cue = world?.scenes.get(sceneId)?.pressureCues.find(({ triggeredBy }) => triggeredBy.seq === event.seq)?.cue;
      return cue ? beat(sentence(authoredText(cue))) : undefined;
    }
    case "rule_resolved": {
      const outcome = event.payload.outcome as Record<string, unknown>;
      const { action, args } = event.payload;
      const table = systemTable(state.run.ruleset);
      if (table && typeof args.actorId === "string") {
        const actor = nameOf(args.actorId);
        const target = typeof args.targetId === "string" ? nameOf(args.targetId) : undefined;
        const description = table.describeOutcome?.(action, event.payload.outcome, actor);
        if (description) return beat(description);
        let result: string | undefined;
        if (action === "check" && typeof outcome.success === "boolean") {
          result = args.skill === "perception"
            ? outcome.success ? `${actor} distingue con claridad lo que tiene delante` : `${actor} no logra distinguir nada más`
            : outcome.success ? `${actor} consigue lo que intentaba` : `${actor} no consigue lo que intentaba`;
        } else if (action === "saving_throw" && typeof outcome.success === "boolean") {
          result = outcome.success ? `${actor} logra resistir el efecto` : `${actor} no logra resistir el efecto`;
        } else if (action === "attack" && target && typeof outcome.hit === "boolean") {
          result = outcome.hit ? `${actor} alcanza a ${target} con su ataque` : `El ataque de ${actor} no alcanza a ${target}`;
        } else if (action === "cast_spell") {
          result = target && typeof outcome.hit === "boolean"
            ? outcome.hit ? `La magia de ${actor} alcanza a ${target}` : `La magia de ${actor} no alcanza a ${target}`
            : `${actor} lanza su conjuro`;
        }
        if (result) return beat(result, { confirmedResult: sentence(result) });
      }
      let fact: string | undefined;
      if (outcome.kind === "flee_resolved") {
        const flee = event.payload.outcome as FleeOutcome;
        fact = describeFlee(flee, nameOf, sceneDef(flee.position.destinationId)?.name);
        return beat(fact, { ...(flee.escaped && { requiredText: fact }) });
      } else if (outcome.kind === "stakes_check_resolved") {
        fact = stakesCheckBeats(event, state, sessionId).map(({ fact }) => fact).join(" ");
      } else if (outcome.kind === "initiative_rolled") {
        const entries = outcome.entries as { id: string; total: number }[];
        fact = `Comienza el combate. Iniciativa: ${entries.map(({ id, total }) => `${nameOf(id)} ${total}`).join(", ")}`;
      } else if (outcome.kind === "acted") {
        const { action, args } = event.payload;
        const targetId = action === "improvise" && typeof args.targetId === "string" ? args.targetId : undefined;
        const targetNpc = targetId ? world?.npcs.get(targetId) : undefined;
        const acted = outcome as unknown as ActedOutcome;
        const failureCost = action === "improvise" && acted.check?.success === false && typeof args.failureCost === "string"
          ? publicFinding(args.failureCost, knowledge ??= tableKnowledge(state, sessionId))?.replace(/[\s.]+$/u, "") : undefined;
        if (action === "improvise" && targetId && acted.check?.success === false && !acted.effects.length && !failureCost
          && /\bdistraer\b/iu.test(acted.preset.name)) {
          const failedDistraction = { actor: nameOf(acted.actor.sheet.id), attempt: acted.preset.name, target: nameOf(targetId) };
          return beat(`${failedDistraction.actor} intenta distraer a ${failedDistraction.target}, pero no logra desviar su atención`,
            { failedDistraction });
        }
        const finding = publicFinding(recallFinding(state, event) ?? checkFinding(event.payload), knowledge ??= tableKnowledge(state, sessionId));
        fact = acted.attack && (world?.npcs.has(acted.actor.sheet.id) || world?.npcs.has(acted.target.sheet.id))
          ? describeCombatStrike(acted, nameOf)
          : describeAct(outcome, nameOf, Boolean(event.payload.inspiration), targetId,
            targetNpc && withArticle(targetNpc.archetype.toLowerCase(), targetNpc.gender), failureCost, Boolean(finding));
        if (mode === "live" && action === "improvise" && !acted.attack && !acted.check && !acted.effects.length
          && !Object.keys((outcome as ActOutcome).itemsSpent ?? {}).length) {
          const visit = targetId && world?.visits.get(sessionId)?.filter(({ entered }) => entered.seq <= event.seq).at(-1);
          if (!targetId || (visit && sceneDef(visit.sceneId)?.features.some(({ id }) => id === targetId))) {
            const { name } = acted.preset;
            const result = sentence(`${nameOf(acted.actor.sheet.id)} logra ${name.charAt(0).toLowerCase()}${name.slice(1)}`);
            return beat(result, { confirmedResult: result });
          }
        }
        if (action === "improvise" && typeof args.reachFeatureId === "string" && typeof args.targetId === "string"
          && (outcome as unknown as ActedOutcome).check?.success) {
          const feature = sceneDef(state.sessions.get(sessionId)?.sceneId ?? "")?.features.find(({ id }) => id === args.reachFeatureId);
          if (feature) {
            const reach = `${nameOf(args.targetId)} ya puede alcanzar ${feature.name} con esa ayuda`;
            return beat(`${sentence(fact)} ${sentence(reach)}`, { requiredText: reach });
          }
        }
        if (finding) return beat(fact, {
          finding, numbers: [...new Set([...numbersIn(fact), ...engineNumbers(outcome)])],
        });
        if (failureCost) return beat(fact, {
          requiredText: failureCost, numbers: [...new Set([...numbersIn(fact), ...engineNumbers(outcome)])],
        });
      } else if (outcome.kind === "attack_resolved") {
        const target = nameOf(String(outcome.targetId));
        fact = `${nameOf(String(outcome.attackerId))} ${outcome.hit ? "impacta a" : "falla contra"} ${target}${outcome.hit ? ` y le causa ${Number(outcome.damage)} de daño` : ""}${outcome.targetDowned ? `; ${target} cae` : ""}`;
      } else if (outcome.kind === "dodged") {
        fact = `${nameOf(String(outcome.actorId ?? event.actor))} adopta postura defensiva para esquivar`;
      }
      if (!fact) return undefined;
      return { kind: "event", fact: sentence(fact), numbers: [...new Set([...numbersIn(fact), ...engineNumbers(outcome)])] };
    }
    case "kit_table_rolled":
    case "table_result_revealed": {
      const rollSeq = event.type === "kit_table_rolled" ? event.seq : event.payload.rollSeq;
      const roll = world?.tables.rolls.get(rollSeq);
      if (!roll || roll.revealedSeq !== event.seq || roll.sessionId !== sessionId) return undefined;
      const entry = world!.tables.tables.get(roll.tableId)!.entries[roll.entryIndex];
      const invented = entry.kind === "invention" && event.type === "table_result_revealed"
        ? [...world!.tables.effects.values()].find((effect) => "rollSeq" in effect && effect.rollSeq === rollSeq)?.effect.text : undefined;
      const told = entry.kind === "cue" ? entry.cue : entry.kind === "move_entity" ? entry.cue
        : entry.kind === "effect" && event.type === "table_result_revealed" ? entry.effect.text : invented;
      return told ? beat(told, { confirmedResult: told }) : undefined;
    }
    case "effect_applied":
    case "effect_ended": {
      const effect = event.type === "effect_applied" ? world?.tables.effects.get(`effect-${event.seq}`)
        : world?.tables.effects.get(event.payload.effectId);
      if (!effect) return undefined;
      const fact = event.type === "effect_applied" ? effect.effect.text : sentence(`${effect.effect.name} se termina`);
      if ("source" in effect) {
        if (mode === "recall") return undefined;
        const applied = stateAt(state, events, effect.appliedSeq);
        const atEvent = stateAt(state, events, event.seq);
        if (!agentEffectTargetIsPublic(applied, sessionId, effect) || !agentEffectTargetIsPublic(atEvent, sessionId, effect)
          || !tableKnowledge(atEvent, sessionId).isPublicTranscriptText(fact)) return undefined;
      } else {
        const roll = world?.tables.rolls.get(effect.rollSeq);
        if (!roll || roll.revealedSeq === undefined || roll.sessionId !== sessionId) return undefined;
      }
      return beat(fact, { confirmedResult: fact });
    }
    case "location_scene_changed": {
      const target = sceneDef(event.payload.toSceneId);
      const here = world?.visits.get(sessionId)?.some(({ sceneId, entered }) => sceneId === target?.id && entered.seq === event.seq);
      if (!target || !here) return undefined;
      return beat(`${target.name} cambia ante el grupo`, arrivalFrame(target));
    }
    case "npc_ambushed": {
      const npc = world?.npcs.get(event.payload.npcId);
      if (!npc) return undefined;
      const fact = sentence(`${npc.name} sale de su escondite y ataca`);
      return beat(fact, { confirmedResult: fact });
    }
    default:
      return undefined;
  }
}

/** An authored check called aloud, then every consequence the engine committed with it, one fact per change. */
function stakesCheckBeats(event: Extract<CanonEvent, { type: "rule_resolved" }>, state: Projection, sessionId: string,
  privatePayoffs?: PrivatePayoff[], events?: readonly CanonEvent[]): Omit<OutcomeBeat, "ref">[] {
  const outcome = event.payload.outcome as unknown as StakesCheckOutcome;
  const world = state.sceneWorld;
  const nameOf = names(state, sessionId);
  const actor = nameOf(outcome.actorId);
  const knowledge = tableKnowledge(state, sessionId);
  const { sceneId } = event.payload.args as { sceneId: string };
  const atCheck = outcome.effects.some(({ type }) => type === "clock") ? stateAt(state, events, event.seq) : state;
  const clueAtCost = !outcome.success && outcome.effects.some(({ type }) => type === "clue");
  const check = world?.scenes.get(sceneId)?.definition.checks?.find(({ id }) => id === outcome.checkId);
  const readingSmearedInk = clueAtCost && check?.observation && /\bletras corridas\b/iu.test(check.reason);
  const costs: string[] = [];
  const signalled = new Set<string>();
  const effects = outcome.effects.flatMap((edge) => {
    switch (edge.type) {
      case "feature": {
        const payoff = featurePayoff(state, sceneId, edge.featureId, edge.transitionId, actor, knowledge);
        return payoff ? [payoff] : [];
      }
      case "clue": {
        const payoff = cluePayoff(state, event, edge.clueId, privatePayoffs, clueAtCost);
        return payoff ? [payoff] : [];
      }
      case "clock": {
        if (signalled.has(edge.clockId)) return [];
        signalled.add(edge.clockId);
        const payoff = clockBeat(atCheck, sceneId, edge.clockId, knowledge.authoredText);
        if (payoff && clueAtCost) costs.push(
          readingSmearedInk && /\blluvia\b/iu.test(payoff.fact)
            ? "La lluvia le corre la tinta al aviso: alcanza a leer solo una parte; el resto del texto queda ilegible."
            : payoff.fact,
        );
        return payoff && !clueAtCost ? [payoff] : [];
      }
      case "npc": {
        const npc = world?.npcs.get(edge.npcId);
        return npc ? [eventBeat(`${nameOf(npc.id)} queda ${edge.disposition === DEFEATED ? "fuera de combate" : `en actitud ${edge.disposition}`}`)] : [];
      }
    }
  });
  const reason = knowledge.publicRollLabel(outcome.reason);
  const target = outcome.target.type === "feature" ? world?.scenes.get(sceneId)?.features.get(outcome.target.featureId)?.name : undefined;
  const roll = clueAtCost ? `${actor} consigue una pista, pero no sin contratiempos`
    : `${actor} ${outcome.success ? "consigue" : "no consigue"} ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`;
  return [
    eventBeat(roll, clueAtCost ? { clueAtCost: { actor, target, cost: costs } } : {}),
    ...effects,
    ...complicationBeats(state, event, sceneId),
  ];
}

function stateAt(state: Projection, events: readonly CanonEvent[] | undefined, seq: number | undefined) {
  if (!events || seq === undefined || !events.some((event) => event.seq > seq)) return state;
  return replay(events.filter((event) => event.seq <= seq));
}

/** Who a retreat left behind in a scene, as one clause: "Ivo queda inconsciente en la Cámara del Portal". */
function leftBehind(state: Projection, sessionId: string, sceneId: string, verb: string, plural: string) {
  const nameOf = names(state, sessionId);
  const left = [...state.sessions.get(sessionId)?.leftBehind ?? []].filter(([, at]) => at === sceneId).map(([id]) => id);
  const scene = state.sceneWorld?.scenes.get(sceneId)?.definition.name;
  if (!left.length || !scene) return undefined;
  const downed = left.every((id) => {
    const sheet = state.party.get(id)?.sheet as { hp?: number; caido?: boolean } | undefined;
    return (typeof sheet?.hp === "number" && sheet.hp <= 0) || Boolean(sheet?.caido);
  });
  const condition = downed ? ` ${left.length > 1 ? "inconscientes" : "inconsciente"}` : "";
  return `${listed(left.map(nameOf))} ${left.length > 1 ? plural : verb}${condition} en ${scene}`;
}

function partyCarry(state: Projection, sessionId: string, travelers?: readonly string[]) {
  const nameOf = names(state, sessionId);
  const standing: string[] = [];
  const downed: string[] = [];
  for (const [id, entry] of state.party) {
    if (travelers && !travelers.includes(id)) continue;
    const sheet = entry.sheet as { hp?: number; caido?: boolean } | undefined;
    const isDown = (typeof sheet?.hp === "number" && sheet.hp <= 0) || Boolean(sheet?.caido);
    (isDown ? downed : standing).push(nameOf(id));
  }
  if (!standing.length || !downed.length) return undefined;
  const carrier = listed(standing);
  const carried = listed(downed);
  const clause = `cargando a ${carried}, ${downed.length > 1 ? "inconscientes" : "inconsciente"}`;
  return {
    clause,
    arrival: (targetName: string, together?: string) =>
      `${carrier} ${standing.length > 1 ? "llegan" : "llega"} a ${targetName} ${clause}${together ? ` ${together}` : ""}`,
    crossing: `${carrier} ${standing.length > 1 ? "cruzan" : "cruza"} ${clause}`,
  };
}

/** How the party reached the terminal scene and whether that settles the run's objective, from committed canon only. */
export function adventureEnding(state: Projection, sessionId: string, { carry: includeCarry = true, events, verdict: withVerdict = true }: {
  /** Say how the party carried its wounded across, for the closing the table hears. */
  carry?: boolean;
  events?: readonly CanonEvent[];
  /** The objective's verdict belongs to the recap card, never to the narration. */
  verdict?: boolean;
} = {}): string[] | undefined {
  const outcome = objectiveOutcome(state, sessionId);
  const world = state.sceneWorld;
  if (!outcome || !world) return undefined;
  const { route } = outcome;
  const npc = "npcId" in route ? world.npcs.get(route.npcId)?.name ?? route.npcId : "";
  const how = route.method === "social" ? `Sellaron el trato con ${npc}`
    : route.method === "combat" ? `Vencieron a ${npc}`
      : route.method === "investigation" ? `Usaron lo que descubrieron: ${world.clues.get(route.clueId)?.definition.fact ?? route.clueId}`
        : route.method === "stealth" ? `Pasaron por ${world.scenes.get(route.from)?.features.get(route.featureId)?.name ?? route.featureId}`
          : undefined;
  const visitSeq = world.visits.get(sessionId)?.at(-1)?.entered.seq;
  const visitEvent = visitSeq !== undefined ? events?.find(({ seq }) => seq === visitSeq) : undefined;
  const travelers = visitEvent?.type === "scene_traveled" ? visitEvent.payload.actorIds : undefined;
  const carry = includeCarry ? partyCarry(stateAt(state, events, visitSeq), sessionId, travelers)?.crossing : undefined;
  const verdict = withVerdict && outcome.objective && `${outcome.achieved ? "Objetivo cumplido" : "Objetivo sin cumplir"}: ${outcome.objective.goal}`;
  return [how, carry, verdict].flatMap((line) => line ? [sentence(line)] : []);
}

type ActedOutcome = {
  improvised?: boolean;
  preset: { name: string };
  actor: { sheet: { id: string } };
  target: { sheet: { id: string } };
  attack: { total: number; targetDef: number; hit: boolean; critical: boolean; special?: { name: string } } | null;
  check?: { total: number; dc: number; success: boolean } | null;
  effects: { targetId: string; stat: string; op: string; value: unknown; amount: number | null; before: number | null; after: number | null }[];
  targetDowned: boolean;
};

function committedCombatFacts(events: readonly CanonEvent[], execution: PlanExecutionResult, state: Projection, sessionId: string,
  nameOf: (id: string) => string, visible: (text: string) => string) {
  const committed = new Set([...execution.committedSeqs, ...execution.combatSeqs ?? [], ...execution.directorSeqs ?? []]);
  const attacks: CommittedAttack[] = [];
  const equipment: CombatEquipment[] = [];
  for (const event of events) {
    const { seq } = event;
    if (event.sessionId !== sessionId || !committed.has(seq)
      || (event.type !== "rule_resolved" && event.type !== "combat_fled")) continue;
    const outcome = event.payload.outcome as D20Outcome | FleeOutcome;
    if (outcome.kind === "acted") {
      const { actor, target, attack, effects, preset, itemsSpent } = outcome as ActOutcome;
      const attacker = nameOf(actor.sheet.id);
      const defender = nameOf(target.sheet.id);
      if (attack) {
        const damage = effects.reduce((sum, effect) => effect.stat === "hp" && effect.op === "sub"
          && effect.targetId === target.sheet.id && effect.before !== null && effect.after !== null
          ? sum + effect.before - effect.after : sum, 0);
        attacks.push({ seq, attacker, target: defender, hit: attack.hit, damage });
      }
      const weapon = actor.actorKind === "character" && preset.roll?.kind === "attack" && preset.roll.stat === "weapon"
        ? WEAPONS[actor.sheet.weapon]?.name : undefined;
      const weaponUse = weapon && actor.actorKind === "character"
        ? WEAPONS[actor.sheet.weapon].maxRange === "lejos" ? "ranged" : "melee" : undefined;
      const items = Object.entries(itemsSpent ?? {}).filter(([, amount]) => amount > 0)
        .map(([id]) => CONSUMABLES[id as keyof typeof CONSUMABLES]?.name).filter(Boolean);
      if (attack || items.length || preset.kind === "skill") equipment.push({
        seq, actor: attacker, target: defender, technique: visible(attack?.special?.name ?? preset.name),
        ...(weapon && { weapon, weaponUse }), ...(items.length && { items }),
      });
      continue;
    }
    if (outcome.kind === "item_used") {
      equipment.push({ seq, actor: nameOf(outcome.actor.id), target: nameOf(outcome.target.id),
        items: [CONSUMABLES[outcome.itemId].name] });
    } else if (outcome.kind === "skill_used") {
      const weapon = SKILL_EFFECTS[outcome.skillId]?.type === "weapon_attack" ? WEAPONS[outcome.actor.weapon]?.name : undefined;
      equipment.push({ seq, actor: nameOf(outcome.actor.id), ...(outcome.target && { target: nameOf(outcome.target.sheet.id) }),
        technique: JOB_SKILLS[outcome.skillId]?.name, ...(weapon && { weapon }) });
    } else if (outcome.kind === "attack_resolved") {
      const attacker = stateAt(state, events, seq - 1).party.get(outcome.attackerId)?.sheet as { weapon?: keyof typeof WEAPONS } | undefined;
      const weapon = attacker?.weapon && WEAPONS[attacker.weapon]?.name;
      if (weapon || outcome.special) equipment.push({ seq, actor: nameOf(outcome.attackerId), target: nameOf(outcome.targetId),
        ...(weapon && { weapon }), ...(outcome.special && { technique: visible(outcome.special.name) }) });
    }
    const attack = outcome.kind === "attack_resolved" ? outcome
      : outcome.kind === "skill_used" ? outcome.attack : outcome.kind === "flee_resolved" ? outcome.retaliation : undefined;
    if (attack) attacks.push({ seq, attacker: nameOf(attack.attackerId), target: nameOf(attack.targetId),
      hit: attack.hit, damage: attack.damage });
  }
  return { attacks, equipment };
}

const RESOURCE = { hp: "PV", mp: "PM" } as Record<string, string>;

function describeCombatStrike({ actor, target, attack, targetDowned, effects }: ActedOutcome, nameOf: (id: string) => string): string {
  const attacker = nameOf(actor.sheet.id);
  const defender = nameOf(target.sheet.id);
  const blow = attack?.special ? `«${attack.special.name}» de ${attacker}` : `el ataque de ${attacker}`;
  const knockedDown = effects.some(({ targetId, stat, op, value }) =>
    targetId === target.sheet.id && stat === "condition" && op === "set" && value === "derribado");
  return `${defender} ${attack?.hit ? "recibe" : "evita"} ${blow}${targetDowned ? " y cae" : knockedDown ? " y queda en el suelo" : ""}`;
}

/** Who acted, the roll, and what changed. */
function describeAct(raw: Record<string, unknown>, nameOf: (id: string) => string, inspired: boolean, targetId?: string,
  targetDescription?: string, failureCost?: string, found = false): string {
  const outcome = raw as unknown as ActedOutcome;
  const actor = nameOf(outcome.actor.sheet.id);
  const target = targetDescription ?? nameOf(targetId ?? outcome.target.sheet.id);
  const used = outcome.improvised
    ? `${actor} intenta ${outcome.preset.name.charAt(0).toLowerCase()}${outcome.preset.name.slice(1)}${target === actor ? "" : ` con ${target}`}`
    : `${actor} usa ${outcome.preset.name}${target === actor ? "" : ` contra ${target}`}${inspired ? " con Ventaja por Inspiración" : ""}`;
  const changes = outcome.effects.flatMap(({ targetId, stat, op, value, amount, before, after }) => {
    const who = nameOf(targetId);
    const applied = before === null || after === null ? amount : Math.abs(after - before);
    if (stat === "hp" && op === "sub" && applied !== null) {
      return [`${applied} de daño a ${who}${after === 0 && (targetId !== outcome.target.sheet.id || targetId === outcome.actor.sheet.id) ? ", que cae" : ""}`];
    }
    if (RESOURCE[stat] && op === "add" && applied !== null) return [`${who} recupera ${applied} ${RESOURCE[stat]}`];
    if (stat === "condition" && op === "set") return [`${who} queda ${String(value)}`];
    return [];
  });
  const roll = outcome.attack
    ? ` y ${outcome.attack.hit ? "impacta" : "falla"}`
    : outcome.check ? (outcome.improvised ? outcome.check.success ? found ? "" : " y lo consigue" : failureCost ? `, pero falla: ${failureCost}` : ", pero no lo consigue"
      : `: ${outcome.check.success ? "éxito" : "fallo"} (${outcome.check.total} contra CD ${outcome.check.dc})`)
      : outcome.improvised ? " y lo consigue" : "";
  return `${used}${roll}${changes.length ? `${failureCost ? ";" : ":"} ${changes.join(", ")}` : ""}${outcome.targetDowned && outcome.target.sheet.id !== outcome.actor.sheet.id ? `; ${target} cae` : ""}`;
}

export function isPartyDefeated(state: Projection) {
  const sheets = projectCharacterSheets(state);
  return sheets.size > 0 && [...sheets.values()].every(({ hp }) => hp <= 0);
}

function openDestinations(state: Projection, sessionId: string, scene: NonNullable<ReturnType<typeof projectScene>>) {
  return new Set(scene.reachableExits.filter((route) => !routeNeed(state, sessionId, route)).map(({ to }) => to));
}

const openQuestion = "¿Qué hacen ahora?";
const asksForHelp = (text: string) =>
  /\b(?:qu[eé] (?:m[aá]s )?(?:puedo|podemos) hacer|qu[eé] opciones (?:hay|tenemos|tengo)|no s[eé] qu[eé] hacer|no sabemos qu[eé] hacer|estamos trabados)\b/iu.test(text);

function combatHelp(state: Projection, sessionId: string, asker: string): string | undefined {
  const combat = state.sessions.get(sessionId)?.combat;
  if (!combat) return undefined;
  const actor = combat.actor;
  if (actor && actor !== asker) return "Todavía no es tu turno en el combate.";
  const hero = actor ? projectCharacterSheets(state).get(actor) : undefined;
  if (!actor || !hero || hero.hp <= 0 || hero.caido || hero.deathSaves.dead) {
    return "Esperen a que la iniciativa vuelva a alguien del grupo que pueda actuar.";
  }
  const fight = state.sceneWorld?.actions.get(sessionId);
  const canDodge = (fight?.actions.get(actor)?.used ?? 0) === 0 && !fight?.deferredStuns.has(actor);
  return canDodge
    ? `${hero.name}, podés usar tu acción para Esquivar o elegir Pasar turno.`
    : `${hero.name}, podés elegir Pasar turno para ceder la iniciativa.`;
}

const STEER_AFTER_IDLE_TURNS = 2;

/** Exploration turns where someone acted without canon progress, counted since arrival like the engine Director's stall counter. */
function idleTurns(events: readonly CanonEvent[], state: Projection, sessionId: string, sceneVisit: number) {
  const scene = projectScene(state, sessionId);
  const world = scene && state.sceneWorld?.scenes.get(scene.id);
  if (!world) return 0;
  const progress = Math.max(world.progressSeq, world.sessionProgress.get(sessionId) ?? 0);
  const turns = events.flatMap((event) => event.sessionId === sessionId && event.type === "exploration_turn_completed"
    && event.seq > Math.max(sceneVisit, progress) ? [event.payload] : []);
  // The first turn completed after progress is the turn that made it.
  return turns.slice(progress > sceneVisit ? 1 : 0).filter(({ actedIds }) => actedIds.length > 0).length;
}

/** What a stuck, frustrated table should notice again: the open exit of a resolved scene, an unsolved feature, a present NPC, an exit. */
function steerLead(state: Projection, sessionId: string, knowledge: ReturnType<typeof tableKnowledge>) {
  const scene = projectScene(state, sessionId);
  if (!scene || scene.terminal || state.sessions.get(sessionId)?.combat) return;
  const destinations = openDestinations(state, sessionId, scene);
  const exit = (to: string) => knowledge.sceneName(to) ?? "el camino";
  const resolution = sceneResolutionRoute(state, sessionId);
  const ending = openEnding(state, sessionId);
  const leads = [
    ...(resolution ? [exit(resolution.to)] : []),
    ...(ending && !ending.here ? [exit(ending.route.from)] : []),
    ...[...scene.features.values()].filter((feature) => !hiddenFeature(feature)
      && (!feature.passageTo || !destinations.has(feature.passageTo))
      && feature.transitions?.some(({ from }) => from === feature.state)).map(({ name }) => name),
    ...[...scene.npcs.values()].filter(({ disposition }) => disposition !== DEFEATED).flatMap(({ id }) => knowledge.npcLabel(id) ?? []),
    ...[...destinations].map(exit),
  ];
  const lead = leads.find((text) => !knowledge.hiddenTerms.some((term) => mentionsTableTerm(text, term)));
  return lead && knowledge.visibleText(lead);
}

function invitationFor(state: Projection, sessionId: string): SceneOutcome["invitation"] {
  const scene = projectScene(state, sessionId);
  if (!scene || scene.terminal || state.sessions.get(sessionId)?.combat) return null;
  return { question: openQuestion, choices: [] };
}

function pinnedKit(state: Projection) {
  const campaign = state.run.campaignPackage === undefined ? undefined : parseAdventurePackage(state.run.campaignPackage);
  return campaign?.schemaVersion === 2 ? campaign.kit : undefined;
}

function palettes(state: Projection, regionId: string | undefined) {
  const kit = pinnedKit(state);
  if (!kit) return { local: [], all: new Map<string, string>() };
  const all = new Map<string, string>(kit.palettes.flatMap(({ id, details }) => details.map((text, i) => [`${id}#${i}`, text] as const)));
  const local = kit.palettes.filter((palette) => palette.regionId === regionId);
  const depth = Math.max(0, ...local.map(({ details }) => details.length));
  const rotation = Array.from({ length: depth }, (_, i) => local.flatMap(({ id, details }) =>
    details[i] === undefined ? [] : [{ id: `${id}#${i}`, text: details[i] }])).flat();
  return { local: rotation, all };
}

/** Fresh palette details first, round-robin across the region's palettes; then the least recently delivered. */
function offerMotifs(state: Projection, regionId: string | undefined, delivered: readonly string[]) {
  const { local, all } = palettes(state, regionId);
  const lastDelivery = (id: string) => delivered.lastIndexOf(id);
  const fresh = local.filter(({ id }) => lastDelivery(id) < 0);
  const stale = local.filter(({ id }) => lastDelivery(id) >= 0).sort((a, b) => lastDelivery(a.id) - lastDelivery(b.id));
  const recentImagery = delivered.filter((id) => all.has(id)).slice(-OFFERED_MOTIFS).map((id) => all.get(id)!);
  return { motifs: [...fresh, ...stale].slice(0, OFFERED_MOTIFS), recentImagery };
}

/** Earlier public canon the table already heard, most relevant to the current scene first. */
function callbackCandidates(events: readonly CanonEvent[], state: Projection, sessionId: string, exclude: ReadonlySet<string>) {
  const scene = projectScene(state, sessionId);
  const present = new Set(scene?.npcs.keys());
  return events.flatMap((event) => {
    const ref = `callback:e${event.seq}`;
    if (event.sessionId !== sessionId || exclude.has(ref) || exclude.has(`e${event.seq}`)) return [];
    const told = describe(event, state, sessionId, "recall");
    if (!told || (event.type === "rule_resolved" && !told.fact.includes("Descubren"))) return [];
    const payload = event.payload as { sceneId?: string; npcId?: string };
    const relevance = Number(payload.npcId !== undefined && present.has(payload.npcId)) + Number(payload.sceneId === scene?.id);
    const fact = event.type === "npc_utterance" && !present.has(event.payload.npcId)
      ? told.fact.replace(/«([^»]+)»/gu, "$1") : told.fact;
    return [{ ref, fact, ...(told.settled && { settled: told.settled }), seq: event.seq, relevance }];
  }).sort((a, b) => b.relevance - a.relevance || b.seq - a.seq);
}

function withoutTruce(state: Projection, events: readonly CanonEvent[], sessionId: string, sceneId: string, npcId: string, seq: number) {
  const visits = state.sceneWorld?.visits.get(sessionId);
  const npc = state.sceneWorld?.npcs.get(npcId);
  if (!visits || !npc) return false;
  let retreated = false;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.seq >= seq || event.sessionId !== sessionId) continue;
    if (event.type === "combat_fled") retreated = true;
    if (event.type === "combat_ended") retreated = event.payload.reason === "partial_retreat" || event.payload.reason === "fled";
    if (event.type !== "combat_started") continue;
    if (event.payload.order.some(({ id }) => id === npcId)
      && visits.filter(({ entered }) => entered.seq <= event.seq).at(-1)?.sceneId === sceneId) {
      return retreated && !npc.utterances.some(({ seq: spoke, response, sessionId: id }) =>
        id === sessionId && spoke > event.seq && spoke < seq && response?.kind === "deal");
    }
    retreated = false;
  }
  return false;
}

function distrustBeat(state: Projection, sessionId: string, npcId: string, returning: boolean) {
  const npc = state.sceneWorld?.npcs.get(npcId);
  if (!npc) return undefined;
  const label = names(state, sessionId)(npcId);
  const fact = returning
    ? `${label} los ve volver y se mantiene en guardia: se fueron sin tregua.`
    : `${label} les responde con recelo: después de la pelea siguen sin tregua.`;
  return eventBeat(fact, { requiredText: fact });
}

function crossingBeats(text: string): Omit<OutcomeBeat, "ref">[] {
  const quotes = text.matchAll(/(?:«([^»]+)»|“([^”]+)”|"([^"]+)")([.!?,;:]*)/gu);
  const beats: Omit<OutcomeBeat, "ref">[] = [];
  const action = (fact: string) => {
    if (fact) beats.push({ kind: "crossing", fact, confirmedResult: fact, numbers: numbersIn(fact) });
  };
  let from = 0;
  for (const { index, 0: fact, 1: angled, 2: curly, 3: straight, 4: trailingPunctuation } of quotes) {
    action(text.slice(from, index).trim());
    const quote = angled ?? curly ?? straight;
    beats.push({ kind: "utterance", fact, quote, crossingQuote: { trailingPunctuation }, numbers: numbersIn(quote) });
    from = index + fact.length;
  }
  if (!beats.length && !dialogueMark.test(text)) return [eventBeat(text, { confirmedResult: sentence(text) })];
  action(text.slice(from).trim());
  return beats;
}

/** What settled, since an NPC's clue answer, about a feature that clue is read from: that answer no longer holds as spoken. */
function settledSince(state: Projection, events: readonly CanonEvent[],
  utterance: Extract<CanonEvent, { type: "npc_utterance" }>, until: number): string | undefined {
  const { response, sceneId, npcId } = utterance.payload;
  const world = state.sceneWorld;
  const clue = response?.kind === "answer" ? world?.clues.get(response.clueId)?.definition : undefined;
  const settledBy = clue?.discoveries.flatMap((discovery) => discovery.method === "ask" && discovery.npcId === npcId
    && discovery.sceneId === sceneId && discovery.topologyId === world?.topology.id && discovery.settledBy ? [discovery.settledBy] : [])[0];
  if (!settledBy) return undefined;
  const settled = events.some((event) => event.type === "feature_transitioned"
    && event.seq > utterance.seq && event.seq <= until && event.sessionId === utterance.sessionId
    && event.payload.sceneId === sceneId && event.payload.featureId === settledBy.featureId
    && event.payload.transitionId === settledBy.transitionId);
  const action = settled && world?.scenes.get(sceneId)?.definition.features.find(({ id }) => id === settledBy.featureId)
    ?.transitions?.find(({ id }) => id === settledBy.transitionId)?.action;
  return action ? action.charAt(0).toLowerCase() + action.slice(1) : undefined;
}

/** The beats one committed event owes the table: an authored check is called aloud, then each consequence gets its own beat. */
function tell(
  event: CanonEvent, state: Projection, sessionId: string, privatePayoffs: PrivatePayoff[] | undefined, events: readonly CanonEvent[],
  truceEnded = false, committedActions?: OutcomeBeat["committedActions"],
): OutcomeBeat[] {
  let beats: Omit<OutcomeBeat, "ref">[];
  if (event.type === "rule_resolved" && (event.payload.outcome as { kind?: string }).kind === "stakes_check_resolved") {
    beats = stakesCheckBeats(event, state, sessionId, privatePayoffs, events);
  } else {
    const beat = describe(event, state, sessionId, "live", privatePayoffs, events);
    beats = beat ? [beat] : [];
    if (beat && event.type === "scene_traveled") {
      if (committedActions?.length) beat.committedActions = committedActions;
      const route = state.sceneWorld?.topology.routes.find(({ id }) => id === event.payload.routeId);
      let crossing = route?.crossing;
      const handoff = crossingHandoff(crossing);
      if (route && crossing && handoff) {
        const evidence = crossingHandoffEvidence(stateAt(state, events, event.seq - 1), events, sessionId, route.from, handoff);
        if (evidence.dialogue || evidence.transfer) {
          crossing = evidence.dialogue
            ? crossing.slice(handoff.prefix.length).replace(/^[.!?\s]+/u, "")
            : crossing.slice(handoff.lead.length).replace(/^:\s*/u, "");
        }
      }
      if (crossing) {
        const text = tableKnowledge(state, sessionId).authoredText(crossing);
        beats.unshift(...crossingBeats(text));
      }
      const scene = projectScene(stateAt(state, events, event.seq), sessionId);
      if (scene) for (const { id, disposition } of scene.npcs.values()) {
        if (disposition === DEFEATED || !withoutTruce(state, events, sessionId, scene.id, id, event.seq)) continue;
        const reaction = distrustBeat(state, sessionId, id, true);
        if (reaction) beats.push(reaction);
      }
    }
    if (event.type === "combat_started") {
      const visit = state.sceneWorld?.visits.get(sessionId)?.filter(({ entered }) => entered.seq < event.seq).at(-1);
      for (const { id } of event.payload.order) {
        const npc = state.sceneWorld?.npcs.get(id);
        if (!npc || !visit) continue;
        const wasNegotiating = npc.utterances.some(({ seq, recipients, sceneId, response, sessionId: speakerSession }) =>
          speakerSession === sessionId && sceneId === visit.sceneId && seq < event.seq && seq >= visit.entered.seq
          && (response?.kind === "offer" || response?.kind === "deal")
          && [...state.party.keys()].every((hero) => recipients.includes(hero)));
        const label = names(state, sessionId)(id);
        const fact = wasNegotiating
          ? `${label} corta la negociación y se pone en guardia ante el ataque del grupo.`
          : `${label} se pone en guardia ante el ataque del grupo.`;
        beats.push(eventBeat(fact, wasNegotiating ? { requiredText: fact } : { combatOpening: true }));
      }
    }
    if (event.type === "rule_resolved" && event.payload.action === "roll_initiative") {
      const initiative = initiativeProposalSchema.safeParse({ kind: "roll_initiative", ...event.payload.args });
      for (const { id, monster } of initiative.data?.combatants ?? []) {
        if (!monster?.isBoss || !monster.telegraphedSpecial) continue;
        const special = tableKnowledge(state, sessionId).authoredText(monster.telegraphedSpecial);
        const fact = `${names(state, sessionId)(id)} se prepara para usar ${special} en la próxima ronda`;
        beats.push(eventBeat(fact, { requiredText: fact }));
      }
    }
    if (beat?.kind === "utterance" && event.type === "npc_utterance" && event.payload.response?.kind === "known"
      && withoutTruce(state, events, sessionId, event.payload.sceneId, event.payload.npcId, event.seq)) {
      const reaction = distrustBeat(state, sessionId, event.payload.npcId, false);
      if (reaction) beats.unshift(reaction);
      if (beat.npc) beat.npc.voice += " Responde con recelo: no promete cooperación.";
    }
    if (event.type === "clock_advanced" || event.type === "exploration_turn_completed" || event.type === "boss_tactic_used") {
      beats.push(...complicationBeats(state, event, event.payload.sceneId));
    }
    if (event.type === "npc_utterance" && event.payload.response?.kind === "deal") {
      const { npcId, response, ceasefire } = event.payload;
      const npc = state.sceneWorld?.npcs.get(npcId);
      const action = npc?.offers.find(({ id }) => id === response.offerId)?.sealAction;
      if (action && [...state.party.keys()].every((id) => event.payload.recipients.includes(id))) {
        beats.unshift(eventBeat(action, { requiredText: action }));
      }
      if (ceasefire) {
        const fact = `${names(state, sessionId)(npcId)} baja la guardia en plena pelea para aceptar la tregua.`;
        beats.unshift(eventBeat(fact, { requiredText: fact }));
      }
      if (ceasefire && !truceEnded) {
        const fact = `${names(state, sessionId)(npcId)} deja de pelear al sellar el trato`;
        beats.push(eventBeat(fact, { requiredText: fact }));
      }
    }
  }
  return beats.map((beat, index) => ({ ...beat, ref: index ? `e${event.seq}.${index}` : `e${event.seq}` }));
}

const REFUSALS: Record<IntentRejection["code"], string> = {
  action_budget_exhausted: "no llega a hacer las dos cosas a la vez",
  movement_budget_exhausted: "el movimiento de este turno ya está hecho",
  insufficient_mp: "no queda energía mágica para eso",
  missing_item: "en el morral no queda lo que hace falta",
  out_of_range: "el objetivo queda fuera de alcance",
  invalid_target: "no hay un objetivo identificado para eso en esta escena",
  invalid_source: "no hay con qué hacerlo",
  invalid_actor: "no puede hacerlo en este momento",
  invalid_timing: "todavía no es su momento",
  combat_restriction: "el momento no da para eso",
  route_unavailable: "por ahí no hay paso",
  already_resolved: "eso ya se intentó y nada cambió desde entonces; hace falta otro enfoque",
  dependency_not_met: "no llega a hacerlo en ese momento",
  gate_closed: "ese camino sigue cerrado",
  roll_pending: "primero se resuelve la tirada que ya está en el aire",
  rule_rejected: "la escena no lo permite",
  party_split: "el grupo todavía no decidió si sale junto",
  party_stayed: "el grupo se queda acá",
};

const ROUTE_NEED = /^Ese camino todavía no se abre: falta /u;

/** One refusal as the table hears it: the obstacle in the fiction, never the engine's or the planner's wording. */
function refusalLine(kind: IntentResult["kind"], { code, message, obstacle }: IntentRejection) {
  if (obstacle) return obstacle;
  if (kind === "travel" && (code === "already_resolved" || code === "party_split" || ROUTE_NEED.test(message))) {
    return message.replace(/\.$/u, "");
  }
  return code === "rule_rejected" && /inspiraci[oó]n/i.test(message) ? "no queda Inspiración para gastar" : REFUSALS[code];
}

const questionText = (span: string) => span.match(/¿[^¿?]+\?/u)?.[0] ?? span;
const questionKey = (span: string) => questionText(span).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function unansweredQuestion(beat: OutcomeBeat): OutcomeBeat {
  if (beat.kind !== "utterance" || !beat.npc) return beat;
  const { ref, npc } = beat;
  return { ref, ...eventBeat(`${npc.name} admite que no lo sabe`, { unansweredBy: npc.name }) };
}

function matchSceneFeature(
  scene: {
    features: ReadonlyMap<string, { id: string; name: string; state: string; approach?: string; transitions?: readonly { id: string; from: string; to: string; action: string }[] }>;
  } | undefined,
  asked: ReadonlySet<string>,
) {
  if (!scene) return undefined;
  return [...scene.features.values()].filter((feature) => !hiddenFeature(feature))
    .map((feature) => {
      const nameWords = contentWords(feature.name);
      const idWords = contentWords(feature.id.replace(/_/g, " "));
      const heads = new Set([nameWords[0], idWords[0]].filter((word): word is string => Boolean(word)));
      if (![...heads].some((head) => asked.has(head))) return { feature, score: 0 };
      const tokens = [...new Set([...nameWords, ...idWords])].filter((token) => asked.has(token));
      const score = tokens.reduce((sum, token) => sum + (heads.has(token) ? 2 : 1), 0);
      return { feature, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)[0];
}

function sceneQuestionAnswer(state: Projection, sessionId: string, question: string,
  knowledge: ReturnType<typeof tableKnowledge>, targetId?: string): string | undefined {
  const current = projectScene(state, sessionId);
  if (!current) return undefined;
  const currentId = current.id;
  const npc = (targetId ? current.npcs.get(targetId) : undefined) ?? [...current.npcs.values()].find(({ id }) =>
    knowledge.mentionsName(id, question) || mentionsTableTerm(question, withoutArticle(knowledge.npcLabel(id) ?? id)));
  if (npc && /\b(?:qui[eé]n|nombre|llama|llam[aá]s|sal[ií][oó]|conozco|conocemos)\b/iu.test(question)) {
    const label = knowledge.npcLabel(npc.id);
    return knowledge.knowsName(npc.id) ? `Ya conocen a ${label}` : `${label} todavía no les dijo su nombre`;
  }
  const asked = new Set(contentWords(question));
  if (!asked.size) return undefined;
  const scenes = state.sceneWorld?.scenes;
  const currentScene = scenes?.get(currentId);
  const matched = matchSceneFeature(currentScene, asked)?.feature;
  if (!currentScene || !matched) return undefined;
  const stateLabel = matched.state.replace(/_/g, " ");
  return matched.transitions?.some(({ from }) => from === matched.state)
    ? `${matched.name} está ${stateLabel}`
    : `${matched.name} ya está ${stateLabel}; no falta nada más para usarla`;
}

const RETRY_BLOCKER = "Cannot retry the same unchanged check";

function featureCheckGuidance(state: Projection, sessionId: string, check: { id: string; reason: string }, approach?: string) {
  const blockers = presentHeroes(state, sessionId).map((actor) => stakesCheckBlocker(state, { sessionId, actor }, actor, check.id));
  if (blockers.includes(undefined) || blockers.every((blocker) => blocker?.startsWith(RETRY_BLOCKER))) return check.reason;
  if (blockers.includes("Feature is out of range")) return `${check.reason} (primero hay que ${approach ?? "acercarse"})`;
}

/** What lets the table try a missed check again: a hero who has not tried it yet, or a new Ayuda. */
function retryNeed(state: Projection, sessionId: string, actor: string, check: { id: string; help?: string }) {
  const heroes = presentHeroes(state, sessionId);
  const fresh = heroes.some((hero) => !stakesCheckBlocker(state, { sessionId, actor: hero }, hero, check.id));
  const helped = stakesCheckBlocker(state, { sessionId, actor }, actor, check.id, { helpSeq: state.seq });
  const help = heroes.length > 1 && !helped?.startsWith(RETRY_BLOCKER)
    ? `una nueva Ayuda${check.help ? ` («${check.help}»)` : ""}` : undefined;
  const ways = [...fresh ? ["otro héroe"] : [], ...help ? [help] : []];
  return ways.length ? `, y como ya falló una vez, hace falta ${ways.join(" o ")}` : ", y ya no cede repitiendo el mismo intento";
}

/** A scene the party can already reach by another open way, when the route across this feature is still closed. */
function openWayPast(state: Projection, sessionId: string, feature: { id: string; passageTo?: string }) {
  const exits = projectScene(state, sessionId)?.reachableExits ?? [];
  const to = exits.flatMap((exit) => exit.method === "stealth" && exit.featureId === feature.id
    ? openWayAround(state, sessionId, exit) ?? [] : [])[0]?.to
    ?? exits.find((exit) => exit.to === feature.passageTo && !routeNeed(state, sessionId, exit))?.to;
  return to && (state.sceneWorld?.scenes.get(to)?.definition.name ?? to);
}

function featureObstacle(state: Projection, sessionId: string, intent: TurnPlanIntent, code: IntentRejection["code"],
  knowledge: ReturnType<typeof tableKnowledge>) {
  if (!["invalid_timing", "dependency_not_met", "gate_closed"].includes(code)) return;
  const source = intent.kind === "stunt" && intent.stuntSource?.kind === "feature" ? intent.stuntSource : undefined;
  const featureId = intent.kind === "interact" ? intent.featureId : source?.id;
  const scene = projectScene(state, sessionId);
  const feature = featureId && scene?.features.get(featureId);
  if (!scene || !feature) return;
  const hidden = hiddenFeature(feature);
  const edges = feature.transitions ?? [];
  const requested = edges.find(({ id }) => id === (source?.transitionId ?? intent.transitionId));
  if (!requested || (hidden && feature.state === requested.from)) return;
  if (feature.state === requested.to) return { text: `esa maniobra en ${feature.name} ya quedó hecha` };
  const checks = state.sceneWorld?.scenes.get(scene.id)?.definition.checks ?? [];
  const reachable = new Set([requested.from]);
  for (let size = 0; size !== reachable.size;) {
    size = reachable.size;
    for (const edge of edges) if (reachable.has(edge.to)) reachable.add(edge.from);
  }
  const options = feature.state === requested.from ? [requested] : edges.filter(({ from, to }) =>
    from === feature.state && reachable.has(to));
  const next = options.flatMap((edge) => {
    const check = checks.find((entry) => isCheckSuccessTransition(entry, feature.id, edge.id));
    const guidance = check ? featureCheckGuidance(state, sessionId, check, feature.approach) : edge.action;
    const action = guidance && hidden ? knowledge.publicRollLabel(guidance) : guidance;
    return action ? [action.charAt(0).toLowerCase() + action.slice(1)] : [];
  });
  if (!next.length) return;
  const need = listed(next);
  const retry = options.flatMap((edge) => checks.filter((entry) => isCheckSuccessTransition(entry, feature.id, edge.id)))
    .map((check) => ({ check, blocker: stakesCheckBlocker(state, { sessionId, actor: intent.actor }, intent.actor, check.id) }))
    .find(({ blocker }) => blocker?.startsWith(RETRY_BLOCKER));
  const onward = openWayPast(state, sessionId, feature);
  const after = `${retry ? retryNeed(state, sessionId, intent.actor, hidden ? { id: retry.check.id } : retry.check) : ""}${onward ? `; igual, el paso a ${onward} ya está abierto` : ""}`;
  if (hidden) {
    return { need, text: `${knowledge.isPublicFactText(feature.name) ? feature.name : "lo que busca"} sigue sin aparecer: antes hay que ${need}${after}` };
  }
  const ready = feature.state === requested.from && code !== "gate_closed";
  return { need, ready, text: ready
    ? `ahora sí queda al alcance: ${need}`
    : `${feature.name} todavía no cede: antes hay que ${need}${after}` };
}

/** Dialogue kinds whose unknown answer the table hears only as the NPC's own line, never as the planned reason. */
export const unspokenUnknownReasons: ReadonlySet<string> = new Set(["refusal_gated", "agenda", "fear"]);

export function buildSceneOutcome(params: {
  events: readonly CanonEvent[];
  state: Projection;
  sessionId: string;
  execution: PlanExecutionResult;
  delivered: readonly string[];
  privatePayoffs?: PrivatePayoff[];
  combatGuidance?: NonNullable<Narration["combatGuidance"]>;
  transcript?: { narration: readonly HeardLine[] };
  onRepetition?: (event: RepetitionAudit) => void;
  /** Seats whose message already waits for the next beat: inviting them by name would ask for what they already said. */
  queuedSeats?: readonly string[];
}): SceneOutcome {
  const { events, state, sessionId, execution, delivered, privatePayoffs, combatGuidance, onRepetition } = params;
  const knowledge = tableKnowledge(state, sessionId, undefined, params.transcript?.narration);
  const planState = stateAt(state, events, execution.plan.sequence);
  const before = tableKnowledge(planState, sessionId);
  const bySeq = new Map(events.map((event) => [event.seq, event]));
  const truceEnded = execution.combatSeqs?.some((seq) => {
    const event = bySeq.get(seq);
    return event?.type === "combat_ended" && event.payload.reason === "truce";
  });
  const priorBoundary = [...events].reverse().find((event) => event.sessionId === sessionId && event.seq <= execution.plan.sequence
    && ["exploration_turn_completed", "combat_started", "combat_ended", "scene_traveled", "scene_entered"].includes(event.type));
  const victory = (priorBoundary?.type === "combat_ended" && priorBoundary.payload.reason === "party_won")
    || [...execution.combatSeqs ?? [], ...execution.committedSeqs].some((seq) => {
    const event = bySeq.get(seq);
    return event?.type === "combat_ended" && event.payload.reason === "party_won";
  });
  const intents = new Map([...execution.plan.intents, ...execution.results.flatMap(({ heldIntent }) => heldIntent ?? [])]
    .map((intent) => [intent.id, intent]));
  const scene = projectScene(state, sessionId);
  let sceneVisit = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.sessionId === sessionId && (event.type === "scene_entered" || event.type === "scene_traveled")) {
      sceneVisit = event.seq;
      break;
    }
  }
  const sameScene = sceneVisit <= execution.plan.sequence;
  const firstCrossing = !sameScene && execution.plan.intents.some(({ kind, checkId }) => kind === "scene_question" && checkId)
    ? events.find((event) => event.seq > execution.plan.sequence && event.sessionId === sessionId
      && (event.type === "scene_entered" || event.type === "scene_traveled"))
    : undefined;
  const checkState = firstCrossing ? stateAt(state, events, firstCrossing.seq - 1) : state;
  const checkScene = firstCrossing ? projectScene(checkState, sessionId) : scene;
  const checkKnowledge = firstCrossing ? tableKnowledge(checkState, sessionId) : knowledge;
  const destinations = scene && openDestinations(state, sessionId, scene);
  const mootFeatures = new Set([...scene?.features.values() ?? []]
    .filter(({ passageTo }) => passageTo && destinations?.has(passageTo)).map(({ id }) => id));
  const mootChecks = new Set((state.sceneWorld?.scenes.get(scene?.id ?? "")?.definition.checks ?? [])
    .filter(({ target }) => target.type === "feature" && mootFeatures.has(target.featureId)).map(({ reason }) => reason));
  const deliveredKeys = new Set(delivered);
  const defeated = isPartyDefeated(state);
  const ending = defeated || scene?.terminal;
  const blocked = new Set<string>();
  const answers = new Map<string, Set<string>>();
  const answeredQuestions = new Set<string>();
  const ungroundedQuestions = new Map<string, OutcomeBeat>();
  const substantiveNpcs = new Set<string>();
  const acknowledgments = new Set<string>();
  const recoveredCallout = (result: IntentResult) => {
    const intent = intents.get(result.intentId);
    return result.rejection?.code === "action_budget_exhausted" && !result.eventSeqs.length
      && intent?.kind === "talk" && execution.plan.inputs.some(({ seat, text }) =>
        seat === result.actor && attackCallout(intent.span, text))
      && execution.results.some(({ actor, kind, status, spentAction }) => actor === result.actor
        && status === "applied" && spentAction && ["attack", "skill", "improvise"].includes(kind));
  };
  const recoveredPosition = (result: IntentResult) => {
    const intent = intents.get(result.intentId);
    return result.rejection?.code === "action_budget_exhausted" && !result.eventSeqs.length
      && intent && stationaryPosition(intent);
  };
  let openWayTold = false;
  const spentBeforeRefusal = new Set<string>();
  const spending = new Map<string, string>();
  for (const result of execution.results) {
    if (result.rejection?.code === "action_budget_exhausted" && !recoveredCallout(result) && !recoveredPosition(result)) {
      const prior = spending.get(result.actor);
      if (prior) spentBeforeRefusal.add(prior);
    }
    if (result.status !== "applied") continue;
    if (result.spentAction) spending.set(result.actor, result.intentId);
    for (const seq of result.repeatOf === undefined ? result.eventSeqs : [result.repeatOf]) {
      const event = bySeq.get(seq);
      if (event?.type === "scene_traveled" && state.sceneWorld) {
        for (const { id } of escortedNpcs(state.sceneWorld, sessionId, seq)) substantiveNpcs.add(id);
        const route = state.sceneWorld.topology.routes.find(({ id }) => id === event.payload.routeId);
        if (route?.method === "social") substantiveNpcs.add(route.npcId);
      }
      if (event?.type === "body_looted" || event?.type === "npc_robbed" || event?.type === "ware_bought") {
        substantiveNpcs.add(event.payload.npcId);
        continue;
      }
      if (event?.type === "clue_handed_off") {
        substantiveNpcs.add(event.payload.fromId);
        substantiveNpcs.add(event.payload.toId);
        continue;
      }
      if (event?.type !== "npc_utterance") continue;
      const { npcId, response } = event.payload;
      if (response?.kind === "deal") substantiveNpcs.add(npcId);
      if (response?.kind !== "answer" && response?.kind !== "known" && response?.kind !== "identity"
        && response?.kind !== "agenda" && response?.kind !== "fear") continue;
      const questions = answers.get(npcId) ?? new Set<string>();
      const span = intents.get(result.intentId)?.span;
      if (span) {
        const key = questionKey(span);
        questions.add(key);
        answeredQuestions.add(key);
      }
      answers.set(npcId, questions);
    }
  }
  const nameOf = names(state, sessionId);
  /** What a hero spent the action on, as the reason a later action of theirs does not happen: "ayuda a Lucia". */
  const busyWith = (spent?: TurnPlanIntent) => {
    const helped = spent?.kind === "help" || (spent?.kind === "support" && spent.supportAction === "assist") ? spent.helpedPlayerId : undefined;
    if (helped) return `ayuda a ${nameOf(helped)}`;
    const said = checkReason(spent);
    return said && `se ocupa de ${said}`;
  };
  const sceneAtPlan = projectScene(planState, sessionId);
  const plannedCheck = (intent?: TurnPlanIntent) => intent?.kind === "check" && sceneAtPlan
    ? planState.sceneWorld?.scenes.get(sceneAtPlan.id)?.definition.checks?.find(({ id }) => id === intent.checkId) : undefined;
  /** A planned check as the table hears it, from the scene's own wording: "revisar el umbral de piedra". */
  const checkReason = (intent?: TurnPlanIntent) => {
    const reason = plannedCheck(intent)?.reason;
    const said = reason && publicQuestionText(reason.replace(/[.!?]+$/u, ""));
    return said ? lowerFirst(said) : undefined;
  };
  const featureOf = (intent: TurnPlanIntent) => {
    const target = plannedCheck(intent)?.target;
    return intentFeatureId(intent) ?? (target?.type === "feature" ? target.featureId : undefined);
  };
  const beats: OutcomeBeat[] = [];
  const questionsByUtterance = new Map<number, NonNullable<OutcomeBeat["questions"]>>();
  const sourceQuestion = (result: IntentResult) => {
    const { span } = intents.get(result.intentId) ?? {};
    return span && knowledge.isPublicTranscriptText(span)
      ? { asker: nameOf(result.actor), text: span } : undefined;
  };
  for (const result of execution.results) {
    if (result.kind !== "talk" || result.status !== "applied") continue;
    const intent = intents.get(result.intentId);
    if (!intent || !["answer", "identity", "known", "refusal_gated", "refusal_unknown", "plea"].includes(intent.dialogueKind ?? "")) continue;
    const question = sourceQuestion(result);
    if (!question) continue;
    for (const seq of result.repeatOf === undefined ? result.eventSeqs : [result.repeatOf]) {
      if (bySeq.get(seq)?.type !== "npc_utterance") continue;
      const sources = questionsByUtterance.get(seq) ?? [];
      sources.push(question);
      questionsByUtterance.set(seq, sources);
    }
  }
  const questionsFor = (seq: number) => {
    const questions = questionsByUtterance.get(seq);
    return questions ? { questions } : {};
  };
  const structuredAnswers = new Map<number, { askers: string[]; limits: Map<string, string[]>; answeredIntentIds: string[] }>();
  const questionBeat = (beat: OutcomeBeat, status: NonNullable<OutcomeBeat["questionOutcome"]>["status"],
    speaker?: string, askers?: string[]) => ({
    ...beat, questionOutcome: { status, text: beat.fact, ...(speaker && { speaker }), ...(askers?.length && { askers }) },
  });
  const publicQuestionText = (text: string) => {
    const visible = knowledge.visibleText(text).replace(dialogueQuotes, "")
      .replace(/\bla informaci[oó]n disponible\b/giu, (phrase) => /^[A-Z]/u.test(phrase) ? "Lo que ven y oyen" : "lo que ven y oyen").trim();
    return visible && knowledge.isPublicTranscriptText(visible) && knowledge.routeText(visible) === visible ? visible : undefined;
  };
  const inWorldAnswer = (text: string, observer?: string) => {
    const subject = observer ? `${observer} ` : "";
    const voice = (part: string, phrasing: string) =>
      observer ? `${subject}${phrasing}` : /^[A-Z]/u.test(part) ? phrasing[0].toUpperCase() + phrasing.slice(1) : phrasing;
    return text
      .replace(/\bno (?:est[aá] (?:establecido|confirmado|documentado)(?: en (?:el )?canon)?|consta en (?:el )?canon|hay confirmaci[oó]n can[oó]nica de) que\b/giu,
        (part) => voice(part, observer ? "no puede dar por hecho que" : "no puedo dar por hecho que"))
      .replace(/\bno se sabe en (?:el )?canon\b/giu, (part) => voice(part, observer ? "no sabe" : "no sé"));
  };
  const publicAnswer = (text: string, observer?: string) => publicQuestionText(inWorldAnswer(text, observer));
  const clauseBeat = (ref: string, seat: string, response: string) => {
    const actor = nameOf(seat);
    const safeResponse = publicAnswer(response) ?? "Me quedó algo pendiente con vos. ¿Lo retomamos?";
    const fact = sentence(namesHero(safeResponse, actor, knowledge.publicNames)
      ? safeResponse : addressing(actor, safeResponse, knowledge.publicNames));
    return { ref, ...eventBeat(fact, { confirmedResult: fact }) };
  };
  const travelActions = new Map<number, NonNullable<OutcomeBeat["committedActions"]>>();
  const crossingByActor = new Map<string, number>();
  for (const result of execution.results) {
    if (result.status !== "applied" || result.deferredAttack) continue;
    const intent = intents.get(result.intentId);
    if (!intent) continue;
    let crossing: number | undefined;
    if (intent.kind === "travel") {
      crossing = result.eventSeqs.find((seq) => {
        const event = bySeq.get(seq);
        return event?.type === "scene_traveled" && event.payload.actorIds.includes(result.actor);
      });
      if (crossing !== undefined) crossingByActor.set(result.actor, crossing);
    } else if (intent.kind === "observe" && !intent.featureId) {
      crossing = crossingByActor.get(result.actor);
    }
    const declaration = crossing === undefined ? undefined : publicQuestionText(intent.span);
    if (crossing === undefined || !declaration) continue;
    const actions = travelActions.get(crossing) ?? [];
    if (!actions.some((action) => action.actor === nameOf(result.actor) && action.declaration === declaration)) {
      actions.push({ actor: nameOf(result.actor), declaration });
      travelActions.set(crossing, actions);
    }
  }
  for (const result of execution.results) {
    const question = intents.get(result.intentId)?.questionOutcome;
    const status = question?.status;
    if (result.kind !== "talk" || result.status !== "applied") continue;
    for (const seq of result.repeatOf === undefined ? result.eventSeqs : [result.repeatOf]) {
      const event = bySeq.get(seq);
      if (event?.type !== "npc_utterance") continue;
      const { response } = event.payload;
      const gated = response?.kind === "refusal" && response.reason === "gated";
      if (!gated && status !== "answered" && status !== "partially_answered") continue;
      const answer = structuredAnswers.get(seq) ?? { askers: [], limits: new Map<string, string[]>(), answeredIntentIds: [] };
      const { askers, limits, answeredIntentIds } = answer;
      const asker = nameOf(result.actor);
      if (!askers.includes(asker)) askers.push(asker);
      if (event.payload.narrativeHandoff && /\bventana\b/iu.test(intents.get(result.intentId)?.span ?? "")) {
        limits.set("No hace falta que la atajes por la ventana.", [asker]);
      } else if (question?.status === "partially_answered") {
        const limitation = publicAnswer(question.unresolved);
        if (limitation) {
          const quote = sentence(limitation[0].toUpperCase() + limitation.slice(1));
          const recipients = limits.get(quote) ?? [];
          if (!recipients.includes(asker)) recipients.push(asker);
          limits.set(quote, recipients);
        }
      }
      if (!gated && status === "answered") answeredIntentIds.push(result.intentId);
      structuredAnswers.set(seq, answer);
    }
  }
  const sealAnswer = (seq: number, beat: OutcomeBeat) => {
    const answer = structuredAnswers.get(seq);
    if (!answer || beat.kind !== "utterance" || !beat.quote || !beat.npc) return [beat];
    const event = bySeq.get(seq);
    const response = event?.type === "npc_utterance" ? event.payload.response : undefined;
    const { askers, limits, answeredIntentIds } = answer;
    const speaker = beat.npc.name;
    const shared = sentence(inWorldAnswer(beat.quote));
    const combined = [...new Set([shared, ...limits.keys()])].join(" ");
    const handoffLead = event?.type === "npc_utterance" && event.payload.narrativeHandoff?.lead;
    const factFor = (quote: string, recipients: string[]) => handoffLead
      ? `${knowledge.authoredText(handoffLead)} y dice: «${quote}»`
      : `«${quote}» —responde ${speaker} a ${listed(recipients)}.`;
    const split = limits.size > 1 || (limits.size > 0 && factFor(combined, askers).length > maxNarrationLine);
    const quote = split ? shared : combined;
    const fact = factFor(quote, askers);
    const primary = questionBeat({ ...beat, quote, fact, numbers: numbersIn(fact), confirmedResult: undefined,
      ...(answeredIntentIds.length && { answeredIntentIds }) },
      response?.kind === "refusal" && response.reason === "gated" ? "unknown"
        : limits.size ? "partially_answered" : "answered", speaker, askers);
    return split ? [primary, ...[...limits].map(([reply, recipients], index) => questionBeat({
      ref: `${beat.ref}:followup:${index + 1}`, ...eventBeat(factFor(reply, recipients), { kind: "utterance", quote: reply, npcId: beat.npcId }),
    }, "partially_answered", speaker, recipients))] : [primary];
  };
  const told = new Set<number>();
  const directions = new Map<string, { ref: string; index: number; opening: string; reasons: string[]; askers: string[]; answeredIntentIds: string[] }>();
  const repeated = new Set<number>();
  const questions = new Set<string>();
  const narratorAnswers = new Set<string>();
  const spokenAnswers = new Map<string, { ref: string; askers: string[] }>();
  const spokenAnswer = (ref: string, npcId: string, reply: string,
    status: "unknown" | "partially_answered" | "social", asker: string, visit: number,
    question?: NonNullable<OutcomeBeat["questions"]>[number]) => {
    const key = JSON.stringify([visit, npcId, status, questionKey(reply)]);
    const shared = spokenAnswers.get(key) ?? { ref, askers: [] };
    if (!shared.askers.includes(asker)) shared.askers.push(asker);
    const npc = nameOf(npcId);
    const fact = `«${reply}» —le dice ${npc} a ${listed(shared.askers)}.`;
    const index = beats.findIndex(({ ref }) => ref === shared.ref);
    const questions = [...beats[index]?.questions ?? [], ...question ? [question] : []];
    const beat = questionBeat({ ref: shared.ref, ...eventBeat(fact, { kind: "utterance", quote: reply, questions, npcId }) }, status, npc, shared.askers);
    if (index >= 0) beats[index] = beat;
    else beats.push(beat);
    spokenAnswers.set(key, shared);
  };
  const farewells = new Map<string, string[]>();
  const talkSummaries = new Set<string>();
  let findings: ReturnType<typeof committedFindings> | undefined;
  const refusals = new Map<string, { ref: string; actors: string[]; alternatives: string[]; obstacle?: string; need?: string;
    spent?: boolean; predicate?: boolean }>();
  const refusalCauses = new Map<string, string>();
  // Owed replies answer lines from earlier turns, so they come before this turn's actions.
  for (const { id, seat, span, answer, npcId } of execution.plan.replyAnswers ?? []) {
    const safeAnswer = publicAnswer(answer);
    if (!safeAnswer || safeAnswer !== answer.replace(dialogueQuotes, "").trim()
      || before.visibleText(answer) !== answer || knowledge.visibleText(answer) !== answer
      || !knowledge.isPublicTranscriptText(answer) || knowledge.routeText(answer) !== answer) continue;
    const question = before.visibleText(span) === span ? publicQuestionText(span) : undefined;
    const questions = question ? { questions: [{ asker: nameOf(seat), text: question }] } : {};
    const npc = npcId ? projectScene(planState, sessionId)?.npcs.get(npcId) : undefined;
    if (npc) {
      const label = nameOf(npc.id);
      const fact = `${label} le responde a ${nameOf(seat)}: «${safeAnswer}»`;
      beats.push({ ref: replyAnswerRef(id), kind: "utterance", fact, numbers: numbersIn(safeAnswer), quote: safeAnswer,
        npcId: npc.id, npc: { name: label, archetype: npc.archetype, voice: npc.voice }, ...questions });
    } else beats.push({ ...clauseBeat(replyAnswerRef(id), seat, safeAnswer), ...questions });
  }
  let currentVisit = execution.plan.sequence;
  let currentSeq = execution.plan.sequence;
  for (const result of execution.results) {
    if (result.kind === "query") continue;
    const ref = `r:${result.intentId}`;
    const intent = intents.get(result.intentId);
    if (result.status === "not_chosen") {
      // An unused alternative («si no, …») was conditional on the main action failing; that action's outcome already tells why.
      if (execution.plan.dispositions && intent && !intent.fallbackFor
        && execution.plan.inputs.some(({ seat, text }) => seat === result.actor && text.includes(intent.span))
        && !execution.results.some((other) => other.actor === result.actor && other.status !== "not_chosen"
          && intents.get(other.intentId)?.span === intent.span)) {
        const reason = result.summary ?? "Quedó sin hacerse porque se le dio prioridad a la otra acción.";
        beats.push(clauseBeat(ref, result.actor, reason));
      }
      continue;
    }
    if (result.combatConstraint) {
      const fact = result.combatConstraint;
      beats.push({ ref: `${ref}:constraint`, ...eventBeat(fact) });
    }
    const plannedQuestion = intent?.questionOutcome;
    for (const seq of result.eventSeqs) {
      currentSeq = Math.max(currentSeq, seq);
      if (bySeq.get(seq)?.type === "scene_traveled") currentVisit = Math.max(currentVisit, seq);
    }
    if (intent && stationaryPosition(intent) && ((result.status === "applied" && !result.deferredAttack) || recoveredPosition(result))) {
      const confirmedResult = result.status === "applied" && result.summary || `${nameOf(result.actor)} se queda donde está.`;
      beats.push({ ref, ...eventBeat(confirmedResult, { confirmedResult }) });
      continue;
    }
    if (result.status === "applied" && (intent?.dialogueKind === "local_guidance" || intent?.dialogueKind === "lead") && intent.npcId) {
      const destination = result.guidanceDestinationId ?? travelDestination(state, intent);
      const place = destination && (knowledge.sceneName(destination)
        ?? (result.guidanceDestinationId === destination ? state.sceneWorld?.scenes.get(destination)?.definition.name : undefined));
      const speaker = nameOf(intent.npcId);
      const asker = nameOf(result.actor);
      const reason = plannedQuestion?.status === "partially_answered" && publicAnswer(plannedQuestion.unresolved);
      const person = result.guidancePersonId;
      const opening = intent.dialogueKind === "lead" ? `Fíjense en ${place ?? "el lugar del que les hablé"}.`
        : person === intent.npcId ? "Soy yo."
          : person && !result.guidanceDestinationId
            ? knowledge.knowsName(person) ? `${nameOf(person)} está acá mismo.` : `Está acá mismo: es ${nameOf(person)}.`
            : !place ? "Preguntá en un comercio del pueblo."
              : person ? knowledge.knowsName(person) ? `Busquen a ${nameOf(person)} en ${place}.` : `Está en ${place}.`
                : `Vayan a ${place}.`;
      const key = `${intent.npcId}:${person ?? ""}:${destination ?? ""}`;
      const direction = directions.get(key) ?? { ref, index: beats.length, opening, reasons: [], askers: [], answeredIntentIds: [] };
      if (!reason) direction.answeredIntentIds.push(result.intentId);
      if (reason && !direction.reasons.includes(sentence(reason))) direction.reasons.push(sentence(reason));
      if (!direction.askers.includes(asker)) direction.askers.push(asker);
      directions.set(key, direction);
      const quote = [direction.opening, ...direction.reasons].join(" ");
      const status = direction.reasons.length ? "partially_answered" as const : "answered" as const;
      const fact = `«${quote}» —${direction.askers.length > 1 ? "les" : "le"} dice ${speaker} a ${listed(direction.askers)}.`;
      beats[direction.index] = questionBeat({ ref: direction.ref,
        ...eventBeat(fact, { kind: "utterance", quote, npcId: intent.npcId }),
        ...(direction.answeredIntentIds.length && { answeredIntentIds: direction.answeredIntentIds }) }, status, speaker, direction.askers);
      continue;
    }
    const target = intent?.targetId ?? intent?.npcId;
    const session = state.sessions.get(sessionId);
    const legacyAllyCallout = intent?.kind === "talk" && intent.dialogueKind === "callout"
      && result.rejection?.code === "invalid_target" && !result.eventSeqs.length
      && (!target || (target !== result.actor && state.party.has(target)
        && !session?.leftBehind?.has(target) && !session?.escapePositions?.has(target)));
    const calloutTarget = intent?.kind === "callout" || legacyAllyCallout ? target : intent?.npcId;
    const generalCallout = (intent?.kind === "callout" || legacyAllyCallout) && !target;
    if (intent && (calloutTarget || generalCallout) && ((result.status === "applied" && !result.deferredAttack
      && (intent.kind === "callout" || intent.dialogueKind === "callout"))
      || legacyAllyCallout
      || recoveredCallout(result))) {
      const speaker = nameOf(result.actor);
      const span = publicQuestionText(spokenWords(withoutAttribution(intent.span, speaker)));
      const mode = intent.kind === "callout" ? intent.calloutMode : "shout";
      const playerCallout = { speaker, ...(calloutTarget && { target: nameOf(calloutTarget) }), ...(mode && { mode }) };
      const lead = playerCalloutLead(playerCallout);
      const fact = sentence(span ? `${lead}: «${span}»` : lead);
      beats.push({ ref, ...eventBeat(fact, span
        ? { kind: "utterance", quote: span, playerCallout } : { requiredText: fact }) });
      continue;
    }
    if (result.status === "applied" && result.kind === "talk" && intent?.dialogueKind === "banter" && intent.npcId
      && result.eventSeqs.every((seq) => bySeq.get(seq)?.type === "npc_utterance") && result.repeatOf === undefined) {
      const reply = (plannedQuestion?.status === "social" && publicAnswer(plannedQuestion.reply)) || "Gracias por el gesto.";
      spokenAnswer(ref, intent.npcId, reply, "social", nameOf(result.actor), currentVisit, sourceQuestion(result));
      continue;
    }
    if (result.status === "applied" && result.kind === "talk" && plannedQuestion) {
      const asker = nameOf(result.actor);
      if ((plannedQuestion.status === "unknown" && !unspokenUnknownReasons.has(intent?.dialogueKind ?? ""))
        || (plannedQuestion.status === "partially_answered"
          && !(result.repeatOf === undefined ? result.eventSeqs : [result.repeatOf])
            .some((seq) => structuredAnswers.has(seq)))) {
        const narrated = plannedQuestion.status === "unknown" && plannedQuestion.voice === "narrator";
        const reason = publicAnswer(plannedQuestion.status === "partially_answered" ? plannedQuestion.unresolved : plannedQuestion.reason,
          narrated || !intent?.npcId ? asker : undefined);
        if (reason) {
          if (!narrated && intent?.npcId) {
            spokenAnswer(`${ref}:unresolved`, intent.npcId, reason, plannedQuestion.status, asker, currentVisit, sourceQuestion(result));
          } else if (!narratorAnswers.has(reason)) {
            narratorAnswers.add(reason);
            beats.push(questionBeat({ ref: `${ref}:unresolved`, ...eventBeat(reason) }, plannedQuestion.status));
          }
          if (plannedQuestion.status === "unknown") continue;
        }
      }
    }
    if (result.kind === "scene_question" && result.status === "applied" && !result.deferredAttack && intent) {
      if (!execution.plan.inputs.some(({ seat, text }) => seat === result.actor && text.includes(intent.span))) continue;
      const question = questionText(intent.span).replace(/[«»“”"]/gu, "");
      const key = plannedQuestion ? `${result.actor}:${questionKey(question)}` : questionKey(question);
      if (questions.has(key)) continue;
      questions.add(key);
      const questionSource = sourceQuestion(result);
      const departed = events.filter((event) => event.sessionId === sessionId && event.seq > execution.plan.sequence
        && event.seq <= currentVisit && event.type === "scene_traveled")
        .flatMap((event) => event.type === "scene_traveled"
          ? [state.sceneWorld?.scenes.get(event.payload.sceneId)?.definition.name] : []);
      const questionState = result.questionSequence === undefined
        ? currentVisit === sceneVisit ? state : stateAt(state, events, currentVisit)
        : stateAt(state, events, result.questionSequence);
      const sceneAnswer = (line: string) => departed.some((name) => name &&
        (mentionsTableTerm(line, name) || mentionsTableTerm(line, name.split(/\s+(?:de|del)\s+/iu)[0])))
        ? undefined : publicQuestionText(line);
      const grounded = (line: string) => {
        const observer = nameOf(result.actor);
        const publicLine = sceneAnswer(inWorldAnswer(line, observer)
          .replace(/\bdesde donde est[aá]s,?\s*/giu, `Desde donde está, ${observer} `)
          .replace(/\b(?:vos\s+)?(distingu[ií]s|ves|not[aá]s|est[aá]s)\b/giu, (_match, verb: string) =>
            ({ ves: "ve", notas: "nota", "notás": "nota", estas: "está", "estás": "está" }[verb.toLowerCase()] ?? "distingue")));
        if (!publicLine || !questionState.sessions.get(sessionId)?.combat) return publicLine;
        const parts = publicLine.split(/(?<=[.!?;])\s+/u);
        const control = /\b(?:pasar turno|(?:movimiento|acci[oó]n) (?:de |en )?(?:este|del) turno|(?:ya )?(?:usaste|gastaste|agotaste) (?:tu|el) (?:movimiento|acci[oó]n))\b/iu;
        const notes = parts.filter((part) => control.test(part));
        if (notes.length) combatGuidance?.push({ seat: result.actor, text: notes.join(" ") });
        return parts.filter((part) => !control.test(part)).join(" ") || undefined;
      };
      const reason = plannedQuestion?.status === "unknown" ? grounded(plannedQuestion.reason)
        : plannedQuestion?.status === "partially_answered" ? grounded(plannedQuestion.unresolved) : undefined;
      const confirmed = plannedQuestion?.status === "partially_answered" && plannedQuestion.confirmed
        ? grounded(plannedQuestion.confirmed) : undefined;
      const unresolved = () => {
        if (plannedQuestion?.status === "partially_answered" && reason) {
          beats.push(questionBeat({ ref: `${ref}:unresolved`, ...eventBeat(sentence(reason)) }, "partially_answered"));
        }
      };
      const sceneReply = (answer?: string) => {
        const fact = [answer ?? confirmed, reason].flatMap((line) => line ? [sentence(line)] : []).join(" ");
        const reply = { ref, ...eventBeat(fact, { ...questionSource && { questions: [questionSource] },
          ...answer && { confirmedResult: fact } }) };
        if (plannedQuestion && fact) {
          beats.push(questionBeat(reply, plannedQuestion.status === "partially_answered"
            ? "partially_answered" : answer ? "answered" : "unknown"));
        } else if (answer) beats.push(reply);
      };
      const targetId = intent.targetId;
      const corpse = targetId && questionState.sceneWorld?.actions.get(sessionId)?.monsters.get(targetId);
      const inspection = corpse && corpse.hp <= 0 && /\brespir\p{L}*\b/iu.test(question)
        && execution.results.find((entry) => entry.kind === "search_body" && entry.status === "applied"
          && intents.get(entry.intentId)?.npcId === targetId && entry.summary?.includes("El cuerpo no respira."));
      if (inspection) {
        const fact = `${nameOf(inspection.actor)} ve de cerca que el cuerpo no respira.`;
        beats.push(questionBeat({ ref, ...eventBeat(fact, { confirmedResult: fact,
          ...(questionSource && { questions: [questionSource] }) }) }, "answered"));
        continue;
      }
      const questionScene = plannedQuestion?.status === "visible" && targetId ? projectScene(questionState, sessionId) : undefined;
      const feature = targetId ? questionScene?.features.get(targetId) : undefined;
      const shownFeature = feature && !hiddenFeature(feature) ? feature : undefined;
      if (plannedQuestion?.status === "visible" && shownFeature && !intent.findingFromIntentId) {
        const said = plannedQuestion.description.split(/(?<=[.!?])\s+/u).flatMap((line) => grounded(line) ?? []);
        sceneReply(said.join(" ") || `${shownFeature.name} está ${shownFeature.state.replace(/_/g, " ")}`);
        continue;
      }
      const visibleTarget = targetId && (questionScene?.npcs.get(targetId) ?? shownFeature);
      if (plannedQuestion?.status === "visible" && visibleTarget) {
        if (intent.findingFromIntentId) {
          const source = execution.results.find(({ intentId }) => intentId === intent.findingFromIntentId);
          const observation = intents.get(intent.findingFromIntentId);
          const succeeded = source?.status === "applied" && source.actor === result.actor
            && observation && observation.targetId === intent.targetId && observation.improvisation?.stat === "PER"
            && source.eventSeqs.some((seq) => {
              const event = bySeq.get(seq);
              return event?.type === "rule_resolved" && event.payload.action === "improvise"
                && (event.payload.outcome as unknown as ActedOutcome).check?.success;
            });
          if (!succeeded) {
            sceneReply(questionScene?.npcs.has(visibleTarget.id)
              ? `${nameOf(result.actor)} no alcanza a distinguir hacia dónde mira ${nameOf(visibleTarget.id)}`
              : `${nameOf(result.actor)} no alcanza a distinguirlo en ${visibleTarget.name}`);
            continue;
          }
        }
        const seen = grounded(plannedQuestion.description) || plannedQuestion.description.split(/(?<=[.!?;])\s+/u)
          .flatMap((part) => grounded(part) ?? []).join(" ");
        if (seen) {
          sceneReply(seen);
          continue;
        }
      }
      if (!result.summary && asksForHelp(question)) {
        const fact = combatHelp(state, sessionId, result.actor);
        if (fact) combatGuidance?.push({ seat: result.actor, text: fact });
        continue;
      }
      if (result.summary) {
        sceneReply(grounded(result.summary));
        continue;
      }
      const check = intent.checkId && checkScene
        ? checkState.sceneWorld?.scenes.get(checkScene.id)?.definition.checks?.find(({ id }) => id === intent.checkId)
        : undefined;
      if (intent.findingRef || intent.findingFromIntentId || check) findings ??= committedFindings(state, events, sessionId, state.seq);
      const source = intent.findingFromIntentId && execution.results.find(({ intentId }) => intentId === intent.findingFromIntentId);
      if (source && source.status === "applied" && findings?.some(({ seq, fact }) => seq > execution.plan.sequence
        && source.eventSeqs.includes(seq) && publicFinding(fact, knowledge))) {
        unresolved();
        continue;
      }
      const explicit = intent.findingRef && findings?.find(({ ref, seq }) => ref === intent.findingRef && seq <= execution.plan.sequence);
      const reread = sameScene && source && source.kind === "interact" && source.rejection?.code === "already_resolved"
        ? intents.get(source.intentId) : undefined;
      const known = scene && reread?.transitionId ? findings?.find(({ sceneId, featureId, transitionId, seq }) => sceneId === scene.id
        && featureId === reread.featureId && transitionId === reread.transitionId && seq <= execution.plan.sequence) : undefined;
      const finding = publicFinding((explicit || known)?.fact, knowledge);
      if (finding) {
        beats.push({ ref, kind: "event", fact: "", numbers: [], finding });
        unresolved();
        continue;
      }
      const observed = check && findings?.filter(({ sceneId, checkId, seq }) =>
        sceneId === checkScene?.id && checkId === check.id && seq <= checkState.seq).at(-1);
      const observation = observed && bySeq.get(observed.seq);
      const reader = observation?.type === "rule_resolved"
        ? (observation.payload.outcome as StakesCheckOutcome).actorId : undefined;
      const availableCheck = check && !stakesCheckBlocker(checkState, { sessionId, actor: result.actor }, result.actor, check.id)
        && !checkKnowledge.hiddenTerms.some((term) => mentionsTableTerm(check.reason, term));
      const combat = Boolean(checkState.sessions.get(sessionId)?.combat);
      if (combat && sameScene && !reader && check?.observation && check.skill && check.stat !== "PER"
        && /\bpercepci[oó]n\b/iu.test(question)
        && !checkKnowledge.hiddenTerms.some((term) => mentionsTableTerm(check.reason, term))) {
        const actor = nameOf(result.actor);
        const fact = `Para ponerle nombre a lo que ve, ${actor} necesita estudiarlo, no solo mirarlo. Puede intentarlo cuando termine la pelea.`;
        beats.push({ ref, ...eventBeat(fact, { identifyByKnowledge: { actor, fact },
          ...(questionSource && { questions: [questionSource] }) }) });
        continue;
      }
      const featureAnswer = () => {
        const live = sceneQuestionAnswer(questionState, sessionId, question, questionState === state
          ? knowledge : tableKnowledge(questionState, sessionId), intent.targetId);
        return confirmed && live === sceneQuestionAnswer(planState, sessionId, question, tableKnowledge(planState, sessionId),
          intent.targetId)
          ? undefined : live;
      };
      const rule = availableCheck && check.skill ? SKILL_LABELS[check.skill] : check?.stat;
      const distinguishGlance = availableCheck && check.stat !== "PER" && /\bpercepci[oó]n\b/iu.test(question);
      const direct = reader && publicFinding(observed?.fact, knowledge)
        ? `${nameOf(result.actor)}, ${reader === result.actor ? "ya hiciste la prueba" : `${nameOf(reader)} ya hizo la prueba`}; no hace falta repetirla`
        : availableCheck
          ? distinguishGlance
            ? `Una ojeada no alcanza para saber qué es; ${nameOf(result.actor)} ${firstCrossing ? "podía intentar identificarla antes de salir" : "puede intentar identificarla"} con ${rule}`
            : `${nameOf(result.actor)} ${firstCrossing ? "podía intentarlo antes de salir, con" : "puede intentarlo con"} una prueba de ${rule}`
          : featureAnswer();
      if (direct || reason || confirmed) {
        sceneReply(direct);
        continue;
      }
      if (answeredQuestions.has(questionKey(question))) continue;
      const previous = ungroundedQuestions.get(result.actor);
      if (previous) {
        if (questionSource) (previous.questions ??= []).push(questionSource);
        continue;
      }
      const fact = `${nameOf(result.actor)}, lo que ven y oyen acá no alcanza para saberlo`;
      const beat = { ref, ...eventBeat(fact, questionSource ? { questions: [questionSource] } : {}) };
      ungroundedQuestions.set(result.actor, beat);
      beats.push(beat);
      continue;
    }
    if (result.status === "rejected" && result.rejection) {
      // The party's crossing this turn took this hero along, so telling a held-back departure would contradict the arrival.
      if (result.kind === "travel" && result.rejection.code === "dependency_not_met" && intent?.routeId
        && execution.committedSeqs.some((seq) => {
          const event = bySeq.get(seq);
          return event?.type === "scene_traveled" && event.payload.routeId === intent.routeId && event.payload.actorIds.includes(result.actor);
        })) continue;
      if (result.visibleInspection) {
        const feature = scene?.features.get(result.visibleInspection);
        if (feature) {
          beats.push({ ref, ...eventBeat(`${nameOf(result.actor)} puede leer ${feature.name}: los datos están a la vista`, {
            visibleInspection: { actor: nameOf(result.actor), feature: feature.name },
          }) });
          continue;
        }
      }
      const destination = intent && result.kind === "travel" ? travelDestination(state, intent) : undefined;
      if (intent && stateAt(state, events, currentVisit).sessions.get(sessionId)?.combat
        && (result.rejection.code === "out_of_range" || result.rejection.code === "movement_budget_exhausted")) {
        const actor = nameOf(result.actor);
        const targetId = intent.kind === "flee" ? intent.carryId : intent.targetId ?? intent.featureId;
        const targetZone = targetId && (scene?.positions.get(targetId) ?? state.party.get(targetId)?.sheet.zone
          ?? state.sceneWorld?.actions.get(sessionId)?.monsters.get(targetId)?.zone ?? scene?.features.get(targetId)?.zone);
        const target = targetId && !(intent.kind === "move_local" && intent.zone && intent.zone !== targetZone)
          && (scene?.features.get(targetId)?.name ?? (targetZone ? nameOf(targetId) : undefined));
        const tooFar = result.rejection.code === "out_of_range";
        const fact = tooFar
          ? target ? `${target} está fuera de alcance para ${actor}` : `${actor} no alcanza su objetivo`
          : `${actor} no avanza más`;
        beats.push({ ref, ...eventBeat(fact, { kind: "rejected",
          rejectedAction: { actor, reason: tooFar ? "out_of_reach" : "movement_unavailable", ...(target && { target }) },
          ...(tooFar && result.rejection.alternatives.length && { alternatives: result.rejection.alternatives.map(knowledge.routeText) }),
        }) });
        continue;
      }
      const featureNeed = !result.rejection.obstacle && intent && sameScene
        ? featureObstacle(state, sessionId, intent, result.rejection.code, knowledge) : undefined;
      const priorCause = result.rejection.code === "dependency_not_met" && featureNeed?.ready
        ? intent?.dependsOn?.map((id) => refusalCauses.get(id)).find(Boolean) : undefined;
      const prior = priorCause ? refusals.get(priorCause) : undefined;
      if (prior?.actors.includes(result.actor)) {
        refusalCauses.set(result.intentId, priorCause!);
        continue;
      }
      const blocker = prior?.need && featureNeed
        ? { need: featureNeed.need, text: `deja para después ${featureNeed.need}: antes hay que ${prior.need}` } : featureNeed;
      let obstacle = result.rejection.obstacle ?? blocker?.text;
      if (!obstacle && result.rejection.code === "action_budget_exhausted"
        && intent?.kind === "support" && intent.supportAction === "cover") {
        const target = intent.targetId && (state.party.has(intent.targetId) || scene?.npcs.has(intent.targetId)) && nameOf(intent.targetId);
        obstacle = `no llega a cubrir ${target ? `a ${target}` : "al grupo"} mientras se ocupa de lo anterior`;
      }
      if (result.rejection.code === "action_budget_exhausted" && intent) {
        const actor = nameOf(result.actor);
        const declaration = publicQuestionText(intent.span);
        const checked = checkReason(intent);
        const unreached = obstacle ? undefined
          : unreachedAction(intent, nameOf, publicQuestionText, scene?.id === sceneAtPlan?.id ? scene : sceneAtPlan) ?? (checked && `no llega a ${checked}`);
        const busy = unreached && busyWith(intents.get(spending.get(result.actor) ?? ""));
        const feature = unreached && !openWayTold ? scene?.features.get(featureOf(intent) ?? "") : undefined;
        const onward = feature && openWayPast(planState, sessionId, feature) ? openWayPast(state, sessionId, feature) : undefined;
        if (onward) openWayTold = true;
        const clause = unreached && knowledge.routeText(`${unreached}${busy ? ` mientras ${busy}` : ""}${
          onward ? `; igual, el paso a ${onward} ya está abierto por otro camino` : ""}`);
        const fact = sentence(obstacle ? `${actor} ${obstacle}`
          : clause ? `${busy ? "" : "Entre una cosa y otra, "}${actor} ${clause}` : `${actor} se concentra en lo primero y deja lo demás pendiente`);
        beats.push({ ref, ...eventBeat(fact, { kind: "rejected", occupiedActors: [actor], ...(busy && clause && { requiredText: clause }),
          rejectedAction: { actor, reason: "action_used", ...(declaration && { declaration }) },
        }) });
        continue;
      }
      if (result.rejection.code === "dependency_not_met") {
        if (!obstacle && scene && destination && destination !== scene.id) {
          const routes = scene.reachableExits.filter((route) => intent?.routeId ? route.id === intent.routeId : route.to === destination);
          const needs = routes.map((route) => routeNeed(state, sessionId, route));
          const need = needs.every(Boolean) ? needs[0] : undefined;
          const target = knowledge.sceneName(destination) ?? "ese lugar";
          const route = routes[0];
          const hasOpenRoute = destinations?.has(destination);
          if (need && !hasOpenRoute) blocked.add(destination);
          obstacle = need && route?.method === "social"
            ? `falta acordar el salvoconducto con ${nameOf(route.npcId)} ${hasOpenRoute ? "para cruzar con su escolta" : `para llegar a ${target}`}`
            : `el cruce hacia ${target} no se concreta${need ? `: falta ${need}` : ""}`;
        }
        if (!obstacle && (result.kind === "attack" || result.kind === "skill")) {
          obstacle = "no puede lanzar el golpe porque no logró preparar la maniobra anterior";
        }
        if (!obstacle) {
          if (intent && execution.plan.dispositions) {
            const actor = nameOf(result.actor);
            const npc = intent.kind === "talk" && intent.npcId ? nameOf(intent.npcId) : undefined;
            beats.push(clauseBeat(ref, result.actor, npc
              ? `${actor} todavía no llega a plantearle eso a ${npc}.`
              : `${actor} todavía no llega a hacer eso.`));
          }
          continue;
        }
      }
      if (destination && !destinations?.has(destination)
        && result.rejection.code === "route_unavailable" && ROUTE_NEED.test(result.rejection.message)) blocked.add(destination);
      if (obstacle) obstacle = knowledge.routeText(obstacle);
      const cause = obstacle ?? knowledge.routeText(refusalLine(result.kind, result.rejection));
      const group = refusals.get(cause) ?? { ref, actors: [], alternatives: [], obstacle, need: blocker?.need && knowledge.routeText(blocker.need),
        spent: result.rejection.code === "action_budget_exhausted",
        predicate: result.rejection.code === "dependency_not_met" && Boolean(result.rejection.obstacle) };
      if (!group.actors.includes(result.actor)) group.actors.push(result.actor);
      if (state.sessions.get(sessionId)?.combat) group.alternatives.push(...result.rejection.alternatives.map(knowledge.routeText));
      refusals.set(cause, group);
      refusalCauses.set(result.intentId, cause);
      continue;
    }
    if (result.status === "awaiting_roll") {
      const pending = execution.pendingRoll?.intentId === result.intentId ? execution.pendingRoll : undefined;
      if (pending) {
        beats.push({ ref, kind: "pending", fact: pending.fact, numbers: numbersIn(pending.fact) });
      }
      continue;
    }
    if (result.repeatOf !== undefined) {
      if (told.has(result.repeatOf) || repeated.has(result.repeatOf)) continue;
      repeated.add(result.repeatOf);
      const previous = bySeq.get(result.repeatOf);
      const settled = previous?.type === "npc_utterance" ? settledSince(state, events, previous, currentSeq) : undefined;
      if (previous?.type === "npc_utterance" && settled) {
        const npc = nameOf(previous.payload.npcId);
        const fact = sentence(`${npc} ya les había contado lo que sabía antes de ${settled}`);
        beats.push({ ref, ...eventBeat(fact, { confirmedResult: fact, ...questionsFor(result.repeatOf) }) });
        onRepetition?.({ kind: "stale_npc_line", detail: `${npc}: se omitió repetir una línea dicha antes de ${settled}.` });
        continue;
      }
      if (previous?.type === "npc_utterance" && structuredAnswers.has(previous.seq)) {
        beats.push(...tell(previous, state, sessionId, privatePayoffs, events)
          .flatMap((beat) => sealAnswer(previous.seq, { ...beat, ...questionsFor(previous.seq) })));
        continue;
      }
      if (previous?.type === "npc_utterance" && previous.payload.response?.kind === "known") {
        const { npcId, sceneId } = previous.payload;
        if (withoutTruce(state, events, sessionId, sceneId, npcId, execution.plan.sequence + 1)) {
          const reaction = distrustBeat(state, sessionId, npcId, false);
          if (reaction) beats.push({ ref: `${ref}:reaction`, ...reaction });
        }
        const fact = sentence(`${nameOf(previous.payload.npcId)} confirma: ${knowledge.authoredText(previous.payload.gist)}`);
        beats.push({ ref, ...eventBeat(fact, { confirmedResult: fact, ...questionsFor(result.repeatOf) }) });
        continue;
      }
      if (previous?.type === "npc_utterance" && previous.payload.response?.kind === "identity"
        && substantiveNpcs.has(previous.payload.npcId)) continue;
    }
    const before = beats.length;
    const allyStep = result.kind === "move_local" && intent?.targetId && state.party.has(intent.targetId)
      && (intent.moveAction ?? "step") === "step";
    if (result.approach) {
      const { targetId } = result.approach;
      const target = scene?.features.get(targetId);
      if (target || scene?.npcs.has(targetId)) {
        beats.push({ ref, ...eventBeat(result.summary ?? nameOf(result.actor), {
          approach: { actor: nameOf(result.actor), target: target?.name ?? nameOf(targetId), arrived: result.approach.arrived },
        }) });
        for (const seq of result.eventSeqs) told.add(seq);
      }
    }
    let suppressed = false;
    for (const seq of result.eventSeqs) {
      const event = bySeq.get(seq);
      if (event && !told.has(seq)) {
        const utterance = event.type === "npc_utterance" ? event.payload : undefined;
        if (utterance?.response?.kind === "farewell") {
          const key = JSON.stringify([utterance.gist, [...utterance.recipients].sort()]);
          const speakers = farewells.get(key);
          if (!speakers) {
            beats.push(...tell(event, state, sessionId, privatePayoffs, events));
            farewells.set(key, [utterance.npcId]);
          } else {
            suppressed = true;
            const npc = nameOf(utterance.npcId);
            if (!speakers.includes(utterance.npcId)) {
              speakers.push(utterance.npcId);
              beats.push({ ref: `e${seq}`, ...eventBeat(sentence(`${npc} también se despide`)) });
            }
            onRepetition?.({ kind: "repeated_npc_line", detail: `${npc}: se omitió repetir «${utterance.gist}», ya dicho en este turno.` });
          }
        } else if (utterance?.response?.kind === "acknowledge") {
          const key = JSON.stringify([utterance.npcId, utterance.response.offerId, [...utterance.recipients].sort()]);
          if (substantiveNpcs.has(utterance.npcId) || acknowledgments.has(key)) suppressed = true;
          else beats.push(...tell(event, state, sessionId, privatePayoffs, events));
          acknowledgments.add(key);
        } else if (utterance?.response?.kind === "refusal" && utterance.response.reason === "unknown") {
          const intent = intents.get(result.intentId);
          const span = intent?.span;
          const question = span && (intent?.dialogueKind === "refusal_unknown" || /¿[^¿?]+\?/u.test(span))
            && execution.plan.inputs.some(({ seat, text }) => seat === result.actor && text.includes(span))
            ? questionText(span) : undefined;
          const answered = answers.get(utterance.npcId);
          if (answered && (!question || answered.has(questionKey(question)))) {
            suppressed = true;
          } else {
            const reply = tell(event, state, sessionId, privatePayoffs, events);
            beats.push(...reply.map((beat) => ({ ...unansweredQuestion(beat), ...questionsFor(seq) })));
          }
        } else if (result.kind === "move_local" && event.type === "local_moved" && result.summary) {
          beats.push({ ref: `e${seq}`, ...eventBeat(result.summary, allyStep ? { confirmedResult: result.summary } : undefined) });
        } else {
          beats.push(...tell(event, state, sessionId, privatePayoffs, events, truceEnded, travelActions.get(seq))
            .flatMap((beat) => beat.kind === "utterance" ? sealAnswer(seq, { ...beat, ...questionsFor(seq) }) : [beat]));
        }
      }
      told.add(seq);
    }
    if (result.stoleNothingFrom) {
      const confirmedResult = sentence(`${nameOf(result.actor)} no encuentra monedas ni nada de valor encima de ${nameOf(result.stoleNothingFrom)}`);
      beats.push({ ref: `${ref}:theft`, ...eventBeat(confirmedResult, { confirmedResult }) });
    }
    if (result.deferredAttack) {
      const actor = nameOf(result.actor);
      const declaration = intent && publicQuestionText(intent.span);
      beats.push({ ref, ...eventBeat(`${actor} se prepara, pero todavía no actúa`, {
        ...(declaration && { localActions: [{ actor, declaration: `Se prepara sin llegar a realizar esta acción: «${declaration}»` }] }),
      }) });
    }
    if (beats.length === before && !suppressed && result.summary) {
      const targetlessObserve = result.kind === "observe" && !intent?.featureId;
      const resultState = targetlessObserve ? stateAt(state, events, currentSeq) : undefined;
      const safeObs = resultState
        ? safeTargetlessObservation(result.summary, resultState, sessionId, tableKnowledge(resultState, sessionId, undefined, params.transcript?.narration))
        : undefined;
      const summary = targetlessObserve
        ? (safeObs ?? defaultTargetlessObservation(nameOf(result.actor)))
        : result.summary;
      const positioning = (result.kind === "move_local" || (result.kind === "observe" && Boolean(intent?.featureId)))
        && result.status === "applied" && !result.eventSeqs.length
        && !intent?.dependsOn?.length && !intent?.fallbackFor && !result.combatConstraint
        && !stateAt(state, events, currentVisit).sessions.get(sessionId)?.combat && intent && publicQuestionText(intent.span);
      const fact = sentence(summary);
      const confirmedStep = allyStep && result.status === "applied" && !result.eventSeqs.length;
      if (result.kind === "talk" && talkSummaries.has(fact)) {
        onRepetition?.({ kind: "repeated_npc_line", detail: `Se omitió repetir «${fact}», ya dicho en este turno.` });
        continue;
      }
      if (result.kind === "talk") talkSummaries.add(fact);
      beats.push(result.kind === "pass_turn"
        ? { ref, ...eventBeat(`${nameOf(result.actor)} deja que otro actúe`) }
        : { ref, kind: "result", fact, numbers: numbersIn(summary),
          ...((confirmedStep || result.kind === "stay" || targetlessObserve) && { confirmedResult: fact }),
          ...(positioning && !confirmedStep && { localActions: [{ actor: nameOf(result.actor), declaration: positioning }] }) });
      const gesture = confirmedStep && intent?.gestureSpan && publicQuestionText(intent.gestureSpan);
      if (gesture) {
        const actor = nameOf(result.actor);
        beats.push({ ref: `${ref}:gesture`, ...eventBeat(`${actor} declara: «${gesture}»`, {
          gestureOnly: true, localActions: [{ actor, declaration: gesture }],
        }) });
      }
    }
    if (spentBeforeRefusal.has(result.intentId)) {
      const actionBeats = beats.slice(before);
      const speaker = actionBeats.find(({ kind, npc }) => kind === "utterance" && npc)?.npc;
      if (speaker) {
        const fact = sentence(`${nameOf(result.actor)} habla con ${speaker.name}`);
        beats.splice(before, 0, { ref: `${ref}:speaker`, ...eventBeat(fact, { confirmedResult: fact }) });
      }
      for (const beat of actionBeats) {
        if (beat.kind !== "utterance" && !beat.requiredText && !beat.confirmedResult
          && !beat.featureResult && !beat.unansweredBy) beat.confirmedResult = beat.fact;
      }
    }
  }
  const followUpTypes = new Set<CanonEvent["type"]>([
    "quest_set", "location_scene_changed", "kit_table_rolled", "table_result_revealed", "effect_applied", "effect_ended",
    "npc_ambushed",
  ]);
  const followUps = execution.committedSeqs.filter((seq) => followUpTypes.has(bySeq.get(seq)?.type ?? "run_started"));
  for (const seq of [...execution.combatSeqs ?? [], ...execution.directorSeqs ?? [], ...followUps]) {
    const event = bySeq.get(seq);
    if (event && !told.has(seq)) beats.push(...tell(event, state, sessionId, privatePayoffs, events));
    told.add(seq);
  }
  const blockedChoices = new Set([...blocked].map((id) => `Viajar a ${state.sceneWorld?.scenes.get(id)?.definition.name ?? id}`));
  for (const [cause, { ref, actors, alternatives, obstacle, need, spent, predicate }] of refusals) {
    const actorNames = actors.map(nameOf);
    const refusal = (spent || predicate) && actorNames.length > 1
      ? cause.replace(/^(no llega|no puede|se queda|espera)\b/u, (verb) => `${verb}n`) : cause;
    const fact = sentence(`${listed(actorNames)}${spent || predicate ? " " : ": "}${refusal}`);
    const options = [...new Set(alternatives)].filter((choice) => !blockedChoices.has(choice) && !mootChecks.has(choice)).slice(0, 3);
    beats.push({ ref, kind: "rejected", fact, numbers: numbersIn([fact, ...options].join(" ")), alternatives: options,
      ...(spent && { occupiedActors: actorNames }),
      ...(obstacle && (!spent || state.sessions.get(sessionId)?.combat || victory) && { requiredText: need ?? refusal }) });
  }
  for (const seat of refusedSeats(execution.plan)) {
    beats.push(clauseBeat(`refused:${execution.plan.turn}:${seat}`, seat, "Eso no llega a pasar así. ¿Qué hacés en cambio?"));
  }
  const combat = state.sessions.get(sessionId)?.combat;
  const fight = state.sceneWorld?.actions.get(sessionId);
  const actor = combat?.actor;
  if (actor && fight?.started && fight.moved && !execution.pendingRoll
    && !execution.combatSeqs?.some((seq) => bySeq.get(seq)?.type === "turn_started")
    && execution.results.some(({ actor: seat, rejection }) => seat === actor
      && (rejection?.code === "movement_budget_exhausted" || rejection?.code === "out_of_range"))) {
    const hero = projectCharacterSheets(state).get(actor);
    if (hero && hero.hp > 0 && !hero.caido && !hero.deathSaves.dead) {
      const available = (fight.actions.get(actor)?.used ?? 0) === 0 && !fight.deferredStuns.has(actor);
      const fact = available
        ? `${hero.name}, ya usaste tu movimiento de este turno; todavía podés usar tu acción para Esquivar o elegir Pasar turno.`
        : `${hero.name}, ya usaste tu movimiento de este turno; elegí Pasar turno para ceder la iniciativa.`;
      combatGuidance?.push({ seat: actor, text: fact });
    }
  }
  const exclude = new Set([...delivered, ...beats.map(({ ref }) => ref)]);
  const first = Math.min(...told);
  const sheets = [...projectCharacterSheets(state).values()];
  const partyGenders = Object.fromEntries(sheets.flatMap(({ name, gender }) => gender ? [[name, gender] as const] : []));
  const invitedId = [...execution.directorSeqs ?? [], ...execution.committedSeqs]
    .map((seq) => bySeq.get(seq))
    .find((event): event is Extract<CanonEvent, { type: "exploration_turn_completed" }> =>
      event?.type === "exploration_turn_completed" && Boolean(event.payload.invitedId))
    ?.payload.invitedId;
  const departure = departureInvitation(execution, state, nameOf, sceneVisit, deliveredKeys, knowledge);
  const baseInvitation = ending || execution.pendingRoll ? null : victory && sameScene ? { question: openQuestion, choices: [] } : departure?.invitation
    ?? (execution.plan.clarification ? null : invitationFor(state, sessionId));
  const addressedTo = victory && sameScene ? undefined : departure ? departure.invitation.addressedTo
    : (invitedId && !params.queuedSeats?.includes(invitedId) && nameOf(invitedId)) || undefined;
  const invitation = baseInvitation && { ...baseInvitation, ...(addressedTo && {
    addressedTo, ...(!departure && { question: "¿Qué hacés ahora?" }),
  }) };
  const steer = execution.plan.frustrated && invitation && !departure && sameScene && !victory
    && idleTurns(events, state, sessionId, sceneVisit) >= STEER_AFTER_IDLE_TURNS ? steerLead(state, sessionId, knowledge) : undefined;
  if (steer) beats.push({ ref: `steer:${sceneVisit}:${execution.plan.turn}`, ...eventBeat(`La atención vuelve a ${steer}`, { steer }) });
  const openedEnding = !ending && openEnding(state, sessionId);
  const planWorld = planState.sceneWorld;
  if (openedEnding && openedEnding.here && planWorld && routeBlocker(planWorld, sessionId, openedEnding.route)) {
    const to = knowledge.sceneName(openedEnding.route.to);
    const fact = `Queda abierto el paso hacia ${to ?? "adelante"}.`;
    beats.push({ ref: `ending-open:${openedEnding.route.id}`, ...eventBeat(fact, { requiredText: fact }) });
  }
  const refusalOnly = beats.length > 0 && beats.every(({ kind }) => kind === "rejected");
  const priorCallbacks = events.filter((event) =>
    event.seq < first && !(event.type === "npc_utterance" && event.seq >= sceneVisit));
  const visibleCombatDetails = state.sessions.get(sessionId)?.combat
    ? [...new Set([scene?.sensoryFrame, ...events.flatMap((event) =>
      event.sessionId === sessionId && event.type === "boss_tactic_used" && event.seq >= sceneVisit
        ? [event.payload.cue] : [])])].filter((detail): detail is string => Boolean(detail))
    : [];
  const combatFacts = committedCombatFacts(events, execution, state, sessionId,
    (id) => knowledge.visibleText(nameOf(id)), (text) => knowledge.visibleText(knowledge.publicNpcText(text)));
  const visits = state.sceneWorld?.visits.get(sessionId) ?? [];
  const revisitedScene = Boolean(scene && !sameScene && visits.filter((visit) => visit.sceneId === scene.id).length > 1);
  if (revisitedScene && scene?.sensoryFrame) {
    onRepetition?.({
      kind: "repeated_scene_frame",
      detail: `Reingreso a ${scene.name}: se omitió repetir el marco inicial de escena.`,
    });
  }
  const outcome = visibleOutcome({
    scene: scene ? { name: scene.name, question: openQuestion,
      ...(!sameScene && !revisitedScene && scene.sensoryFrame && { frame: scene.sensoryFrame }) } : null,
    party: projectPartyCharacters(state).map(({ name }) => name),
    authoredNames: knowledge.publicNames,
    ...(Object.keys(partyGenders).length && { partyGenders }),
    beats: distinctFindings(beats),
    ...offerMotifs(state, ending || sameScene || execution.pendingRoll ? undefined : scene?.regionId, delivered),
    callbacks: ending || refusalOnly || state.sessions.get(sessionId)?.combat ? [] : callbackCandidates(priorCallbacks, state, sessionId, exclude)
      .slice(0, OFFERED_CALLBACKS).map(({ ref, fact, settled }) => ({ ref, fact, ...(settled && { settled }) })),
    invitation,
    ...(victory && sameScene && { afterVictory: true as const }),
    ...(invitation && departure?.stayPromptKeys && { stayPromptKeys: departure.stayPromptKeys }),
    committedAttacks: combatFacts.attacks,
    ...(combatFacts.equipment.length && { combatEquipment: combatFacts.equipment }),
    ...(visibleCombatDetails.length && { visibleCombatDetails }),
  }, knowledge, before, bySeq);
  return { ...outcome, beats: conversationalBeats(outcome.beats) };
}

export const replyAnswerRef = (id: string) => `owed:${id}`;

/**
 * What one narrated turn settles in the table's reply ledger: owed replies the narration paid (answeredReplyIds), and this turn's
 * messages, held while an NPC talk left its question unknown or partly answered so a later beat can still pay it.
 */
export function turnReplyLedger(execution: PlanExecutionResult, events: readonly CanonEvent[], answeredReplyIds: readonly string[] = []):
  MessageReply[] {
  const answered = new Set(answeredReplyIds);
  const paid = (execution.plan.replyAnswers ?? []).flatMap(({ answer: _answer, ...source }) =>
    answered.has(source.id) ? [{ ...source, status: "answered_by" as const }] : []);
  const results = new Map(execution.results.map((result) => [result.intentId, result]));
  const bySeq = new Map(events.map((event) => [event.seq, event]));
  const spoken = (seqs: readonly number[]) => seqs.flatMap((seq) => {
    const event = bySeq.get(seq);
    return event?.type === "npc_utterance" ? [event.payload.gist] : [];
  });
  const unsettledAnswers = new Map(execution.plan.intents.flatMap<[string, string[]]>(({ id, kind, dialogueKind, questionOutcome }) =>
    questionOutcome?.status === "partially_answered"
      ? [[id, [questionOutcome.confirmed, questionOutcome.unresolved].filter((line) => line !== undefined)]]
      : kind === "talk" && questionOutcome?.status === "unknown"
        ? [[id, unspokenUnknownReasons.has(dialogueKind ?? "") ? [] : [questionOutcome.reason]]] : []));
  const current = (execution.plan.messageReplies ?? []).flatMap<MessageReply>((reply) => {
    if (reply.status !== "intent") return [reply];
    if (reply.clarification && answered.has(reply.id)) return [{ ...reply, status: "answered_by" }];
    const linked = reply.intentIds?.map((id) => results.get(id));
    const unanswered = linked?.some((result) =>
      result?.unansweredQuery || (result?.status === "applied" && unsettledAnswers.has(result.intentId)));
    const heard = linked?.flatMap((result) => result?.status === "applied" && unsettledAnswers.has(result.intentId)
      ? [...spoken(result.repeatOf === undefined ? result.eventSeqs : [result.repeatOf]), ...unsettledAnswers.get(result.intentId)!] : []);
    if (unanswered) return [{ ...reply, status: "held", ...(heard?.length && { heard }) }];
    if (reply.clarification) return [];
    if (linked?.every((result) => result?.status === "rejected" || result?.status === "not_chosen")) {
      return [{ ...reply, status: "rejected" }];
    }
    return [reply];
  });
  return [...current, ...paid];
}

function conversationalBeats(beats: readonly OutcomeBeat[]): OutcomeBeat[] {
  const ordered: OutcomeBeat[] = [];
  for (let i = 0; i < beats.length;) {
    const start = i;
    while (i < beats.length && (beats[i].approach || beats[i].visibleInspection || plainReply(beats[i]))) i++;
    if (start === i) {
      ordered.push(beats[i++]);
      continue;
    }
    const run = beats.slice(start, i);
    const actions = run.filter((beat) => !beat.quote);
    const replies = run.filter((beat) => beat.quote !== undefined);
    ordered.push(...actions);
    for (let j = 0; j < replies.length;) {
      const first = replies[j++];
      const sameSpeaker = [first];
      while (j < replies.length && replyIdentity(replies[j]) === replyIdentity(first)) sameSpeaker.push(replies[j++]);
      if (sameSpeaker.length <= 3) {
        ordered.push(...sameSpeaker);
        continue;
      }
      const size = Math.ceil(sameSpeaker.length / 3);
      for (let offset = 0; offset < sameSpeaker.length; offset += size) {
        const group = sameSpeaker.slice(offset, offset + size);
        const quoteParts = [...new Set(group.map((beat) => beat.quote!))];
        const quote = quoteParts.join(" ");
        const askers = [...new Set(group.flatMap((beat) => beat.questionOutcome?.askers ?? []))];
        const fact = `«${quote}»`;
        ordered.push({ ...group[0], quote, quoteParts, fact, numbers: numbersIn(quote), questions: group.flatMap((beat) => beat.questions ?? []),
          answeredIntentIds: group.flatMap((beat) => beat.answeredIntentIds ?? []),
          disclosures: [...new Set(group.flatMap((beat) => beat.disclosures ?? []))],
          questionOutcome: { ...group[0].questionOutcome!, text: fact, askers } });
      }
    }
  }
  return ordered;
}

function distinctFindings(beats: readonly OutcomeBeat[]): OutcomeBeat[] {
  const quotes = new Map<OutcomeBeat, string>();
  const emitted = new Set<string>();
  for (const { finding } of beats) {
    if (!finding || emitted.has(finding)) continue;
    const speaker = beats.find(({ quote, confirmedResult }) => (quote ?? confirmedResult)?.includes(finding));
    if (speaker) {
      quotes.set(speaker, speaker.quote ?? speaker.confirmedResult!);
      emitted.add(finding);
    }
  }
  return beats.flatMap(({ finding, ...beat }, index) => {
    const required = quotes.get(beats[index]);
    const original = beat.fact ? [required ? { ...beat, requiredText: required } : beat] : [];
    if (!finding || emitted.has(finding)) return original;
    emitted.add(finding);
    return [...original, { ref: original.length ? `${beat.ref}:finding` : beat.ref,
      ...eventBeat(finding, { requiredText: finding }) }];
  });
}

function visibleOutcome(outcome: SceneOutcome, knowledge: ReturnType<typeof tableKnowledge>,
  before: ReturnType<typeof tableKnowledge>, events: ReadonlyMap<number, CanonEvent>): SceneOutcome {
  const { visibleText, authoredText: authored, publicNpcText } = knowledge;
  const unrevealed = new Set(before.withheldNames.filter((term) => !knowledge.withheldNames.includes(term)));
  const mask = (value: string, revealed: readonly string[] = []) => {
    const pending = [...unrevealed].filter((name) => !revealed.includes(name));
    return pending.length ? value.replace(tableTermPattern(pending), (name) => before.visibleText(name)) : value;
  };
  const authoredText = (value: string) => mask(authored(value));
  const text = (value: string) => mask(visibleText(value));
  return {
    ...outcome,
    scene: outcome.scene && { ...outcome.scene, name: authoredText(outcome.scene.name),
      frame: outcome.scene.frame === undefined ? undefined : authoredText(outcome.scene.frame) },
    ...(outcome.visibleCombatDetails && { visibleCombatDetails: outcome.visibleCombatDetails.map(authoredText) }),
    motifs: outcome.motifs.map((motif) => ({ ...motif, text: authoredText(motif.text) })),
    recentImagery: outcome.recentImagery.map(authoredText),
    beats: outcome.beats.map((beat) => {
      const event = events.get(Number(/^e(\d+)(?:\.\d+)?(?::finding)?$/u.exec(beat.ref)?.[1]));
      const quote = beat.quote;
      const introduces = quote && event?.type === "npc_utterance"
        ? [...unrevealed].filter((name) => mentionsTableTerm(quote, name) && mentionsTableTerm(event.payload.gist, name))
        : [];
      const finding = !quote && beat.requiredText && (event?.type === "clue_revealed" || event?.type === "rule_resolved")
        ? [...unrevealed].filter((name) => mentionsTableTerm(beat.requiredText!, name)) : [];
      const preserved = introduces.length && quote ? `«${quote}»` : finding.length ? beat.requiredText : undefined;
      const dialogueText = (value: string) => {
        const start = preserved ? value.indexOf(preserved) : -1;
        return preserved && start >= 0
          ? text(value.slice(0, start)) + visibleText(preserved)
            + mask(visibleText(value.slice(start + preserved.length)), [...introduces, ...finding])
          : text(value);
      };
      const result = {
        ...beat,
        fact: dialogueText(beat.fact),
        ...(beat.handoffLead && { handoffLead: authoredText(beat.handoffLead) }),
        ...(beat.npc && { npc: { name: text(beat.npc.name), voice: authoredText(publicNpcText(beat.npc.voice)),
          archetype: authoredText(publicNpcText(beat.npc.archetype)) } }),
        ...(beat.unansweredBy && { unansweredBy: text(beat.unansweredBy) }),
        ...(beat.approach && { approach: { ...beat.approach, actor: text(beat.approach.actor), target: text(beat.approach.target) } }),
        ...(beat.visibleInspection && { visibleInspection: {
          actor: text(beat.visibleInspection.actor), feature: text(beat.visibleInspection.feature),
        } }),
        ...(beat.clueAtCost && { clueAtCost: { ...beat.clueAtCost, actor: text(beat.clueAtCost.actor),
          target: beat.clueAtCost.target && text(beat.clueAtCost.target), cost: beat.clueAtCost.cost.map(authoredText) } }),
        ...(beat.committedActions && { committedActions: beat.committedActions.map(({ actor, declaration }) =>
          ({ actor: text(actor), declaration: text(declaration) })) }),
        ...(beat.localActions && { localActions: beat.localActions.map(({ actor, declaration }) =>
          ({ actor: text(actor), declaration: text(declaration) })) }),
        ...(beat.rejectedAction && { rejectedAction: { ...beat.rejectedAction, actor: text(beat.rejectedAction.actor),
          ...(beat.rejectedAction.target && { target: text(beat.rejectedAction.target) }),
          ...(beat.rejectedAction.declaration && { declaration: text(beat.rejectedAction.declaration) }) } }),
        ...(beat.frightened && { frightened: { ...beat.frightened, target: text(beat.frightened.target),
          cue: authoredText(beat.frightened.cue), cause: authoredText(beat.frightened.cause) } }),
        ...(beat.identifyByKnowledge && { identifyByKnowledge: {
          actor: text(beat.identifyByKnowledge.actor), fact: text(beat.identifyByKnowledge.fact),
        } }),
        ...(beat.failedDistraction && { failedDistraction: { actor: text(beat.failedDistraction.actor),
          attempt: text(beat.failedDistraction.attempt), target: text(beat.failedDistraction.target) } }),
        ...(quote && { quote: introduces.length ? visibleText(quote) : text(quote) }),
        ...(beat.playerCallout && { playerCallout: {
          ...beat.playerCallout,
          speaker: text(beat.playerCallout.speaker), ...(beat.playerCallout.target && { target: text(beat.playerCallout.target) }),
        } }),
        ...(introduces.length && { introduces }),
        ...(finding.length && { revealsInFinding: finding }),
        ...(beat.price && { price: text(beat.price) }),
        ...(beat.disclosures && { disclosures: beat.disclosures.map(authoredText) }),
        ...(beat.alternatives && { alternatives: beat.alternatives.map(text) }),
        ...(beat.frame && { frame: authoredText(beat.frame) }),
        ...(beat.setting && { setting: authoredText(beat.setting) }),
        ...(beat.mood && { mood: authoredText(beat.mood) }),
        ...(beat.requiredText && { requiredText: beat.requiredText === quote && introduces.length ? visibleText(quote) : dialogueText(beat.requiredText) }),
        ...(beat.confirmedResult && { confirmedResult: dialogueText(beat.confirmedResult) }),
        ...(beat.questionOutcome && { questionOutcome: { ...beat.questionOutcome, text: dialogueText(beat.questionOutcome.text),
          ...(beat.questionOutcome.askers && { askers: beat.questionOutcome.askers.map(text) }),
          ...(beat.questionOutcome.speaker && { speaker: mask(visibleText(beat.questionOutcome.speaker), introduces) }) } }),
        ...(beat.featureResult && { featureResult: { ...beat.featureResult, feature: text(beat.featureResult.feature),
          action: text(beat.featureResult.action) } }),
      };
      for (const name of [...introduces, ...finding]) unrevealed.delete(name);
      return result;
    }),
    callbacks: outcome.callbacks.map((callback) => ({ ...callback, fact: text(callback.fact) })),
    invitation: outcome.invitation && { ...outcome.invitation, question: text(outcome.invitation.question),
      choices: outcome.invitation.choices.map(text),
},
  };
}

function departureInvitation(execution: PlanExecutionResult, state: Projection, nameOf: (id: string) => string,
  sceneVisit: number, delivered: ReadonlySet<string>, knowledge: ReturnType<typeof tableKnowledge>,
): { invitation: NonNullable<SceneOutcome["invitation"]>; stayPromptKeys?: string[] } | undefined {
  for (const { rejection } of execution.results) {
    if (rejection?.code !== "party_stayed" || !rejection.routeId) continue;
    const pending = (rejection.vetoIds ?? []).map((actor) => ({
      actor, key: `stay-prompt:${JSON.stringify([sceneVisit, rejection.routeId, actor])}`,
    })).filter(({ key }) => !delivered.has(key));
    if (!pending.length) continue;
    const addressedTo = listed(pending.map(({ actor }) => nameOf(actor)));
    const question = pending.length > 1 ? "¿Se quedan o van con el grupo?" : "¿Te quedás o vas con el grupo?";
    return { invitation: { question, addressedTo, choices: [] }, stayPromptKeys: pending.map(({ key }) => key) };
  }
  const held = execution.results.find(({ rejection }) => rejection?.code === "party_split");
  const travel = held && execution.plan.intents.find(({ id }) => id === held.intentId);
  const destination = travel && travelDestination(state, travel);
  if (!held?.rejection || !destination) return undefined;
  const sameDestination = (held.rejection.destinationIds ?? []).every((id) => id === destination);
  const name = sameDestination && knowledge.sceneName(destination);
  const question = name ? `¿Por dónde van hacia ${name}?` : "¿Por dónde siguen?";
  return { invitation: { question, choices: [...held.rejection.alternatives.map(knowledge.routeText), "Quedarse y seguir acá"] } };
}

/** Names not disclosed to the table in this session. */
export function withheldNames(state: Projection, sessionId: string): string[] {
  return tableKnowledge(state, sessionId).withheldNames;
}

/** Resume recap from visible canon: where the party is, the latest relevant choices and the open question. */
export function sessionRecap(_events: readonly CanonEvent[], state: Projection, sessionId: string,
  narration?: readonly HeardLine[]): string | undefined {
  const scene = projectScene(state, sessionId);
  if (!scene || scene.terminal || isPartyDefeated(state)) return undefined;
  const knowledge = tableKnowledge(state, sessionId, undefined, narration);
  const { visibleText, authoredText } = knowledge;
  return [
    `Hasta acá: están en ${authoredText(scene.name)}.`,
    openQuestion,
  ].map(visibleText).join(" ");
}

export function publicCombatLabel(text: string, cues: readonly string[]) {
  const descriptor = combatDescriptors(cues)[0] ?? "la criatura";
  return text.replace(combatPlaceholder, (match) => match.startsWith("L") ? `L${descriptor.slice(1)}` : descriptor);
}

function namesHero(text: string, name: string, publicNames: readonly string[]): boolean {
  const shared = new Set(publicNames.filter((other) => other !== name).flatMap((other) => other.split(/\s+/u)));
  return mentionsPhrase(text, name) || name.split(/\s+/u).some((part) => /^\p{Lu}\p{L}{2,}$/u.test(part)
    && !shared.has(part) && new RegExp(`(?<!\\p{L})${part}(?!\\p{L})`, "u").test(text));
}

function addressing(name: string, text: string, properNames: readonly string[]): string {
  const first = text.match(/^\p{L}+/u)?.[0] ?? "";
  const namesOther = properNames.some((known) => known !== name && text.startsWith(known) && !/\p{L}/u.test(text[known.length] ?? ""));
  if (!namesOther && /^\p{Lu}\p{L}{2,}$/u.test(first) && name.split(/\s+/u).includes(first)) return name + text.slice(first.length);
  const proper = properNames.some((known) => known.split(/\s+/u).includes(first));
  return `${name}, ${proper ? text : text[0].toLowerCase() + text.slice(1)}`;
}