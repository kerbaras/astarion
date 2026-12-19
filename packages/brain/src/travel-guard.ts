type TravelLocation = { id: string; name: string };

export type RecordedTravel = { record: number; from: string | null; to: string };
export type RecordedArrival = { npcId: string; npcName?: string; path: readonly string[]; partyAliases?: readonly string[] };

const normalize = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const departure = /\b(?:abandon(?:a|an|o|aron)|dej(?:a|an|o|aron) atras|(?:sale|salen|salio|salieron|parte|parten|partio|partieron) del?)\s+/gu;
const routeDeparture = /\b(?:(?:se intern|se adentr|se encamina|se desplaz)(?:a|an|o|aron)|emprend(?:e|en|io|ieron) la marcha)\b/gu;
const arrival = /\b(?:(?:han? |habian? )llegado|lleg(?:a|an|o|aron)|alcanz(?:a|an|o|aron)|(?:entr|ingres)(?:a|an|o|aron)|avanz(?:a|an|o|aron) hasta|cruz(?:a|an|o|aron) el umbral|hasta (?:llegar|alcanzar))\s+/gu;
const insideDestination = /(?:^\s*(ya\s+)|\b(?:el grupo|la partida|los heroes|la compania)\s+(?:ya\s+)?(?:estan?|se encuentran?)\s+)(?:dentro del?|en el interior del?)\s+/gu;
const viaRoute = /^\s*(?:(?:por|en|hacia|al|a)\s+(?:(?:el|la|un|una)\s+)?(?:sendero|senda|camino|sur|norte|este|oeste)\b|\s*[.!?]|$)/u;
const arrivalComplement = /^(?:(?:finalmente|por fin|al fin|pronto|rapidamente|directamente|juntos|juntas|sanos y salvos|sin contratiempos|sin problemas|sin demora|con cautela|al cabo)\s+)*(?:(?:al?|en|hasta|ante|del?|frente a|delante de)\s+)?(?:(?:el |la |los |las )?(?:entrada|umbral|puertas?|ruinas?|muros?)\s+d(?:e|el)\s+)?/u;
const article = /^(?:el|la|los|las)\s+/u;
const genericDestination = /^(?:(?:el|la|los|las|su)\s+)?(?:calabozo|mazmorra|destino|lugar|entrada|umbral|portal|cueva|gruta|cripta|templo|ruinas|fortaleza|torre|santuario|boveda|campamento|aldea|pueblo|ciudad|posada|taberna|camara|sala|recinto)(?![\p{L}\p{N}_-])/u;
const partyArrivalSubject = /(?:\[\[[^\]]+\]\]|\b(?:el grupo|la partida|los heroes|las heroinas|la compania|el equipo)\b)/u;
const pluralArrivalVerb = /\b(?:han llegado|habian llegado|(?:lleg|alcanz|entr|ingres|avanz|cruz)(?:an|aron))\b/u;
const pluralDepartureVerb = /\b(?:abandonan|abandonaron|dejan|dejaron|salen|salieron|parten|partieron)\b/u;
const partyWords = /\b(?:grupos?|partida|equipos?|companias?|companer[oa]s?|heroes?|heroinas?|jugador(?:es|as?)?|aventurer[oa]s?|junt[oa]s|tod[oa]s|los demas|nos(?:otr[oa]s)?|ustedes?|vos(?:otr[oa]s)?|tu|yo|conmigo|contigo)\b/u;
const partyTravelVerb = /\b(?:(?:abandon|dej|lleg|alcanz|entr|ingres|avanz|cruz|intern|adentr|encamin|desplaz|viaj)(?:o|as|ás|amos|áis|aste|é|asteis|an|aron)|(?:sal|part)(?:go|es|ís|o|imos|í|iste|isteis)|emprend(?:o|es|és|emos|éis|í|iste|imos|isteis|en|ieron)|v(?:oy|as|amos|ais|an)|fu(?:i|iste|imos|isteis|eron)|(?:he|has|hemos|habéis) llegado)\b/u;
const proDropLead = /(?:^|,|\b(?:y|e|pero|luego|entonces|despues|al fin|finalmente|pronto))\s*$/u;
const nonActual = /\b(?:si|no|casi)(?:\s+(?!y\b|pero\b)\p{L}+){0,5}\s+$/u;
const temporal = /\b(?:cuando|cuando por fin|apenas|antes de que|despues de que)(?:\s+(?!y\b|pero\b)\p{L}+){0,5}\s+$/u;
const pastTravel = /\b(?:(?:abandon|dej|intern|adentr|encamin|desplaz|lleg|alcanz|entr|ingres|avanz|cruz)(?:o|aron)|(?:sal|part|emprend)(?:io|ieron)|(?:han?|habian?) llegado)\b/u;
const uncertainPlacement = /\b(?:quizas?|tal vez|acaso|puede que|podria[n]?|podriamos|probablemente|posiblemente|a lo mejor|en caso de que)\b/u;
const placementBoundary = /,|\s+(?:y|e|o|u|pero|aunque|mientras|sino)\s+/u;

export function checkTravelNarration(
  draft: string, locations: readonly TravelLocation[], travel: readonly RecordedTravel[], startLocationId: string | null = null,
  npcArrival?: RecordedArrival,
) {
  const aliases = locations.flatMap(({ id, name }) => [`[[${id}]]`, id, name].map((alias) => ({
    id, match: new RegExp(`^${escape(normalize(alias))}(?![\\p{L}\\p{N}_-])`, "u"),
  })));
  const locationAt = (text: string) => {
    const bare = text.replace(article, "");
    return aliases.find(({ match }) => match.test(text) || match.test(bare))?.id;
  };
  const covered = new Set<number>();
  let departed = false;
  const narration = draft.toLowerCase().normalize("NFC").replace(/¿[^?]*\?|“[^”]*”|"[^"]*"|«[^»]*»/gu, " ");
  const named = (names: readonly string[]) => names.length
    ? new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${names.map((name) => escape(normalize(name))).join("|")})(?![\\p{L}\\p{N}_-])`, "u")
    : undefined;
  const npcId = npcArrival && normalize(npcArrival.npcId);
  const npcName = named(npcArrival?.npcName ? [npcArrival.npcName] : []);
  const partyAlias = named(npcArrival?.partyAliases ?? []);
  const locationIds = new Set(locations.map(({ id }) => normalize(id)));
  const sentenceClauses = narration.split(/[.!?\n]/u).flatMap((originalSentence) => {
    const sentence = normalize(originalSentence);
    const references = [...sentence.matchAll(/\[\[([^\]]+)\]\]/gu)].map(([, id]) => id!);
    const npcTravel = Boolean(npcId && (references.includes(npcId) || npcName?.test(sentence))
      && !references.some((id) => id !== npcId && !locationIds.has(id))
      && !partyAlias?.test(sentence) && !partyWords.test(sentence)
      && !pluralDepartureVerb.test(sentence) && !pluralArrivalVerb.test(sentence) && !partyTravelVerb.test(originalSentence));
    return sentence.split(";").map((clause) => ({ clause, npcTravel }));
  });
  for (const { clause, npcTravel } of sentenceClauses) {
    for (const [pattern, kind] of [[departure, "from"], [routeDeparture, "route"], [arrival, "to"], [insideDestination, "to"]] as const) {
      for (const match of clause.matchAll(pattern)) {
        const lead = clause.slice(0, match.index);
        if (nonActual.test(lead) || (temporal.test(lead) && !pastTravel.test(match[0]))) continue;
        const following = clause.slice(match.index + match[0].length);
        if (pattern === insideDestination && (uncertainPlacement.test(lead) || (match[1]
          && uncertainPlacement.test(following.split(placementBoundary, 1)[0])))) continue;
        if (kind === "route") {
          const destination = locationAt(following.trimStart().replace(/^(?:al?|en|hacia)\s+/u, ""));
          if (destination ? !travel.some(({ to }) => to === destination) : !travel.length && viaRoute.test(following)) {
            return { valid: false } as const;
          }
          departed ||= Boolean(destination) || viaRoute.test(following);
          continue;
        }
        const targetText = kind === "to" ? following.replace(arrivalComplement, "") : following;
        const location = locationAt(targetText);
        if (npcArrival && npcTravel && pattern !== insideDestination) {
          const expected = kind === "from" ? npcArrival.path[0] : npcArrival.path.at(-1);
          if (location && location !== expected) return { valid: false } as const;
          if (location) continue;
        }
        if (!location) {
          if (kind === "to" && travel.length === 1 && genericDestination.test(targetText)
            && (pattern === insideDestination || partyArrivalSubject.test(lead)
              || (pluralArrivalVerb.test(match[0]) && proDropLead.test(lead)))) {
            covered.add(travel[0].record);
          }
          continue;
        }
        const committed = travel.find((move) => move[kind] === location);
        if (!committed) {
          if (kind === "to" && !travel.length && location === startLocationId) continue;
          return { valid: false } as const;
        }
        if (kind === "to") covered.add(committed.record);
        else departed = true;
      }
    }
  }
  return { valid: true, covered, ...(departed && { departed }) } as const;
}
