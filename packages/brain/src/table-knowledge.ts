import { partyPlace, presentHeroes, projectScene } from "@astarion/engine";
import type { ActiveEffect, Projection } from "@astarion/engine";
import { identifiedNpc } from "./findings.js";
import { systemTable } from "./system-table.js";
import { gmOnlyPassages } from "./world-lore.js";
import { parseAdventurePackage } from "@astarion/package-schema";
import { contracted } from "@astarion/narrator/scene-outcome";
import { mentionsTableTerm, tableTermPattern } from "@astarion/narrator/table-terms";

export { mentionsTableTerm, tableTermPattern } from "@astarion/narrator/table-terms";

type Gender = "femenino" | "masculino";
type Npc = { name: string; archetype: string; gender?: Gender };
const ARTICLES = { femenino: ["la", "las"], masculino: ["el", "los"] } as const;
const leadingArticle = /^(?:el|la|los|las|un|una|unos|unas)\s/iu;
const cardinal = /^(?:dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)\s+/u;
const NOUN_GENDERS: Record<string, Gender> = { mujer: "femenino", mujeres: "femenino", hombre: "masculino", hombres: "masculino" };
const COMMON_GENDER = new Set([
  "guarda", "guía", "centinela", "colega", "recluta", "camarada", "testigo", "mecenas",
  "pirata", "acróbata", "autómata", "idiota", "patriota", "políglota", "hipócrita",
]);

/** The grammatical gender of a role's head noun from its ending, when the ending settles it; nouns used for either gender stay undecided. */
function nounGender(noun: string, plural: boolean): Gender | undefined {
  if (NOUN_GENDERS[noun]) return NOUN_GENDERS[noun];
  if (COMMON_GENDER.has(plural ? noun.replace(/s$/u, "") : noun) || COMMON_GENDER.has(noun) || /(?:ista|eta|ía|cida|crata)s?$/u.test(noun)) return undefined;
  if ((plural ? /(?:as|ciones|siones|dades|tudes)$/u : /(?:a|ción|sión|dad|tud)$/u).test(noun)) return "femenino";
  if ((plural ? /(?:os|ores|ones)$/u : /(?:o|or|ón)$/u).test(noun)) return "masculino";
  return undefined;
}

/** A lowercase role label with its definite article: the kit's gender wins, else the head noun's ending decides; bare when neither does. */
export function withArticle(label: string, gender?: Gender) {
  if (leadingArticle.test(label)) return label;
  const counted = cardinal.test(label);
  const head = label.replace(cardinal, "").split(/\s/u, 1)[0];
  const article = gender ?? nounGender(head, counted);
  return article ? `${ARTICLES[article][counted ? 1 : 0]} ${label}` : label;
}

/** A role label without its leading article, for matching what a player or the narrator calls the NPC. */
export const withoutArticle = (label: string) => label.replace(leadingArticle, "");

/** Merges the article a role label brings with the one already in front of the name it replaced: "la la", "el la" and "al la" read "la", "a la". */
function withSingleArticles(text: string) {
  return contracted(text)
    .replace(/(?<![\p{L}\p{M}\p{N}])(?:el|la|los|las) (el|la|los|las) /giu, (whole, second: string) =>
      (/^\p{Lu}/u.test(whole) ? second.charAt(0).toUpperCase() : second.charAt(0).toLowerCase()) + second.slice(1).toLowerCase() + " ")
    .replace(/(?<![\p{L}\p{M}\p{N}])([Aa]|[Dd]e)l el /gu, "$1l ")
    .replace(/(?<![\p{L}\p{M}\p{N}])([Aa]|[Dd]e)l (la|las|los) /gu, "$1 $2 ");
}

export type HeardLine = { text: string; kind?: "dm" | "table"; recipients?: readonly string[] };

function nameForms(name: string) {
  return [...new Set([name, name.split(", ")[0]])];
}

export const hiddenFeature = ({ state }: { state: string }) =>
  /^(?:ocult[oa]s?|hidden|undiscovered|sin_descubrir)$/iu.test(state);

export function agentEffectTargetIsPublic(state: Projection, sessionId: string, effect: Extract<ActiveEffect, { source: "agent" }>) {
  if (effect.sessionId !== sessionId) return false;
  const world = state.sceneWorld;
  const { target } = effect;
  switch (target.kind) {
    case "hero": return presentHeroes(state, sessionId).includes(target.heroId);
    case "party": return target.sessionId === sessionId;
    case "npc": return projectScene(state, sessionId)?.npcs.has(target.npcId) === true;
    case "entity": {
      const entity = world?.atlas.entities.get(target.entityId);
      return Boolean(entity && !entity.definition.hidden && entity.locationId === partyPlace(state, sessionId).locationId);
    }
    case "location": return world?.visits.get(sessionId)?.some(({ sceneId }) =>
      world.atlas.sceneLocation.get(sceneId) === target.locationId) === true;
  }
}

export function tableKnowledge(state: Projection, sessionId: string, audience = [...state.party.keys()],
  narration: readonly HeardLine[] = []) {
  const world = state.sceneWorld;
  const campaign = state.run.campaignPackage === undefined ? undefined : parseAdventurePackage(state.run.campaignPackage);
  const npcs = new Map([...(campaign?.schemaVersion === 2 ? campaign.kit.npcs.map((npc) => [npc.id, npc] as const) : []),
    ...world?.npcs ?? []]);
  const privateNpcTerms = [...new Set([...npcs.values()].flatMap(({ want, wantAfterHandoff, fear, boundary }) =>
    [want, wantAfterHandoff, fear, boundary].flatMap((term) => term?.trim() ? [term.trim()] : [])))];
  const mentionsPrivateNpcTerm = (text: string) => privateNpcTerms.some((term) => mentionsTableTerm(text, term));
  const publicFacts: string[] = [];
  const coversTable = (recipients: readonly string[]) => audience.every((id) => recipients.includes(id));
  const heard = narration.filter(({ kind, recipients }) => kind !== "table" && (!recipients || coversTable(recipients)))
    .map(({ text }) => text);
  const known = new Set<string>();
  for (const npc of world?.npcs.values() ?? []) {
    for (const line of npc.utterances) {
      if (line.sessionId !== sessionId || !coversTable(line.recipients)
        || line.response?.kind === "acknowledge") continue;
      const response = line.response;
      const words = response?.kind === "deal" ? npc.offers.find(({ id }) => id === response.offerId)?.seal : line.gist;
      if (words && !mentionsPrivateNpcTerm(words)) publicFacts.push(words);
    }
  }
  const publicClues = new Set<string>();
  const disclosedFeatures = new Map<string, Set<string>>();
  for (const [id, clue] of world?.clues ?? []) {
    const recipients = clue.discoveries.filter((entry) => entry.sessionId === sessionId).flatMap((entry) => entry.recipients);
    if (!recipients.length || !coversTable(recipients)) continue;
    publicClues.add(id);
    publicFacts.push(clue.definition.fact);
    for (const discovery of clue.definition.discoveries) {
      if (discovery.topologyId !== world?.topology.id || !("featureId" in discovery)) continue;
      const features = disclosedFeatures.get(discovery.sceneId) ?? new Set<string>();
      features.add(discovery.featureId);
      disclosedFeatures.set(discovery.sceneId, features);
    }
  }
  for (const scene of world?.scenes.values() ?? []) {
    for (const { id: featureId, transitions } of scene.definition.features) {
      const feature = scene.features.get(featureId);
      if (feature?.changedBy?.sessionId !== sessionId) continue;
      const finding = transitions?.find(({ to }) => to === feature.state)?.finding;
      if (!finding) continue;
      for (const [id, clue] of world?.clues ?? []) {
        if (publicClues.has(id) || !mentionsTableTerm(finding, clue.definition.fact)) continue;
        publicClues.add(id);
        publicFacts.push(clue.definition.fact);
      }
    }
  }
  const identified = new Map<string, string[]>();
  for (const { result } of state.ruleResults) {
    const found = identifiedNpc(result);
    if (found && !mentionsPrivateNpcTerm(found.finding)) {
      identified.set(found.npcId, [...identified.get(found.npcId) ?? [], found.finding]);
    }
  }
  for (const [id, npc] of npcs) {
    const names = (fact: string) => nameForms(npc.name).some((name) => mentionsTableTerm(fact, name));
    if (publicFacts.some(names) || identified.get(id)?.some(names)) known.add(id);
  }
  const unnamed = [...npcs].filter(([id]) => !known.has(id)).map(([, npc]) => npc);
  const npcRole = ({ name, archetype, gender }: Npc) => {
    const role = name.split(", ")[1] ?? archetype;
    const safe = (label: string) => !unnamed.some((npc) =>
      nameForms(npc.name).some((term) => mentionsTableTerm(label, term))) && !mentionsPrivateNpcTerm(label);
    const label = withArticle(role.toLowerCase(), gender);
    if (safe(label)) return label;
    if (/^(?:bestia|criatura|animal)\b/iu.test(name) && role.toLowerCase().startsWith(name.toLowerCase() + " ")) {
      const descriptor = `la criatura${role.slice(name.length)}`;
      if (safe(descriptor)) return descriptor.toLowerCase();
    }
    return "la persona";
  };
  const heroNames = new Set([...state.party.values()].map(({ sheet }) => String(sheet.name).toLowerCase()));
  const isHeroName = (name: string) => heroNames.has(name.toLowerCase());
  const unnamedForms = unnamed.flatMap((npc) => nameForms(npc.name).map((name) => [name, npcRole(npc)] as const));
  const hiddenTerms = new Set<string>();
  for (const { id, hidden, kind, crossing } of world?.atlas.connections ?? []) {
    if (!hidden && kind !== "hidden_passage") continue;
    hiddenTerms.add(id);
    if (crossing) hiddenTerms.add(crossing);
  }
  for (const { definition } of world?.atlas.entities.values() ?? []) {
    if (!definition.hidden) continue;
    hiddenTerms.add(definition.id);
    hiddenTerms.add(definition.name);
  }
  for (const [sceneId, scene] of world?.scenes ?? []) {
    const undisclosed = (feature: { id: string; state: string }) =>
      hiddenFeature(feature) && !disclosedFeatures.get(sceneId)?.has(feature.id);
    for (const feature of scene.features.values()) {
      if (!undisclosed(feature)) continue;
      hiddenTerms.add(feature.name);
      hiddenTerms.add(feature.name.split(/\s+/u)[0]);
    }
    for (const { reason, target } of scene.definition.checks ?? []) {
      const feature = target.type === "feature" && scene.features.get(target.featureId);
      if ((feature && undisclosed(feature))
        || (target.type === "clue" && !publicClues.has(target.clueId))) hiddenTerms.add(reason);
    }
  }
  const replacements = [
    ...unnamedForms,
    ...[...hiddenTerms].map((term) => [term, "ese detalle"] as const),
  ];
  const byTerm = new Map(replacements.map(([from, to]) => [from.toLowerCase(), to]));
  const authoredTerms = [...byTerm.keys()];
  const authoredPattern = tableTermPattern(authoredTerms);
  const attributedPattern = tableTermPattern([...authoredTerms, ...heroNames]);
  const replacementFor = (term: string, preserveHeroes: boolean) =>
    preserveHeroes && isHeroName(term) ? undefined : byTerm.get(term.toLowerCase());
  const redact = (text: string, pattern: RegExp, preserveHeroes: boolean) => {
    if (!authoredTerms.length) return text;
    let articled = false;
    const redacted = text.replace(pattern, (match, offset: number) => {
      const replacement = replacementFor(match, preserveHeroes);
      if (!replacement) return match;
      articled ||= /^(?:el|la|los|las) /u.test(replacement);
      return offset === 0 && /^[\p{Lu}]/u.test(match)
        ? replacement.charAt(0).toUpperCase() + replacement.slice(1) : replacement;
    });
    return articled ? withSingleArticles(redacted) : redacted;
  };
  const privateNpcPattern = tableTermPattern(privateNpcTerms);
  const publicNpcText = (text: string) => privateNpcTerms.length ? text.replace(privateNpcPattern, "ese asunto") : text;
  const authoredText = (text: string) => redact(text, authoredPattern, false);
  const visibleText = (text: string) => redact(text, attributedPattern, true);
  const visitedScenes = new Set(world?.visits.get(sessionId)?.map(({ sceneId }) => sceneId));
  const visitedLocations = new Set([...visitedScenes].map((id) => world?.atlas.sceneLocation.get(id)));
  const sceneNames = world
    ? [...world.scenes].map(([id, { definition: { name } }]) => ({ id, name, visited: visitedScenes.has(id) })).concat(
      world.atlas.authored ? [...world.atlas.locations.keys()].map((id) => ({
        id: `location:${id}`, name: world.atlas.locations.get(id)!.definition.name, visited: visitedLocations.has(id),
      })) : [])
    : [...state.world.locations.values()];
  const knownSceneNames = new Map(sceneNames.filter(({ name, visited }) =>
    visited || heard.some((text) => mentionsTableTerm(text, name))).map(({ id, name }) => [id, name]));
  const withheldSceneNames = [...new Set(sceneNames.filter(({ id }) => !knownSceneNames.has(id)).map(({ name }) => name))];
  const here = partyPlace(state, sessionId).locationId;
  const unseenNames = [
    ...withheldSceneNames,
    ...[...world?.atlas.entities.values() ?? []].flatMap(({ definition, locationId }) =>
      definition.hidden || locationId !== here ? [definition.id, definition.name] : []),
  ];
  const referencesUnseenTarget = (text: string) => unseenNames.some((term) => mentionsTableTerm(text, term));
  const privateEffectTerms = [...world?.tables.effects.values() ?? []].flatMap((effect) => {
    if (!("source" in effect)) return [];
    const { name, text, endsWhen } = effect.effect;
    const terms = [name, text, ...endsWhen ? [endsWhen] : []];
    return agentEffectTargetIsPublic(state, sessionId, effect) ? terms.filter(referencesUnseenTarget) : terms;
  });
  const privateEffectRelatedTerms = [...new Set(privateEffectTerms)];
  const scenePattern = tableTermPattern(withheldSceneNames);
  // A fact quoted mid-sentence loses its closing period ("…del Molino, Kael"), so terms match without it.
  const quotable = (text: string) => text.trim().replace(/[.!?…]+$/u, "") || text.trim();
  const privateClueFacts = [...world?.clues.values() ?? []].filter(({ definition }) => !publicClues.has(definition.id))
    .map(({ definition }) => quotable(definition.fact));
  const gmPassages = gmOnlyPassages(state).map(quotable);
  const isPublicFactText = (text: string) => {
    if (authoredTerms.length) {
      for (const [term] of text.matchAll(attributedPattern)) {
        if (replacementFor(term, true) !== undefined) return false;
      }
    }
    return !privateClueFacts.some((term) => mentionsTableTerm(text, term))
      && !gmPassages.some((passage) => mentionsTableTerm(text, passage));
  };
  return {
    knowsName: (id: string) => known.has(id),
    publicNames: [...state.party.values()].map(({ sheet }) => String(sheet.name))
      .concat([...known].flatMap((id) => nameForms(npcs.get(id)!.name)), [...knownSceneNames.values()]),
    mentionsName: (id: string, text: string) => {
      const npc = npcs.get(id);
      return npc && nameForms(npc.name).some((name) => mentionsTableTerm(text, name));
    },
    npcLabel: (id: string) => {
      const npc = npcs.get(id);
      return npc ? known.has(id) ? npc.name : npcRole(npc) : undefined;
    },
    npcNameForText: (id: string, name: string) => {
      const npc = npcs.get(id);
      return npc && !known.has(id) && isHeroName(name) ? npcRole(npc) : name;
    },
    withheldNames: unnamedForms.map(([name]) => name),
    withheldSceneNames,
    sceneName: (id: string) => knownSceneNames.get(id),
    routeText: (text: string) => withheldSceneNames.length ? text.replace(scenePattern, "ese lugar") : text,
    hiddenTerms: [...hiddenTerms],
    privateNpcTerms,
    publicNpcText,
    isPublicFactText,
    /** Whether a clue the whole table heard has pointed out this hidden feature. */
    isDisclosedFeature: (sceneId: string, featureId: string) => disclosedFeatures.get(sceneId)?.has(featureId) ?? false,
    isPublicTranscriptText: (text: string) => isPublicFactText(text) && !mentionsPrivateNpcTerm(text)
      && !privateEffectRelatedTerms.some((term) => mentionsTableTerm(text, term)),
    publicRollLabel: (label: string) => [...hiddenTerms].some((term) => mentionsTableTerm(label, term))
      ? "examinar el lugar" : authoredText(systemTable(state.run.ruleset)?.rollLabel?.(label) ?? label),
    authoredText,
    visibleText,
  };
}
