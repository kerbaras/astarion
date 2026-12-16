type TravelLocation = { id: string; name: string };

export type RecordedTravel = { record: number; from: string | null; to: string };
export type RecordedArrival = { npcId: string; path: readonly string[] };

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
const subjectLink = /\b(?:y|e|o|u|ni|a|ante|con|contra|de|en|entre|hacia|para|por|sin|sobre|tras)\s*$/u;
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
  const narration = normalize(draft).replace(/¿[^?]*\?|“[^”]*”|"[^"]*"|«[^»]*»/gu, " ");
  const npcReference = npcArrival && new RegExp(`\\[\\[${escape(normalize(npcArrival.npcId))}\\]\\]\\s*$`, "u");
  const loneNpcSubject = (lead: string, verb: string) => {
    if (pluralDepartureVerb.test(verb) || pluralArrivalVerb.test(verb)) return false;
    const reference = npcReference?.exec(lead);
    if (!reference) return false;
    const localLead = lead.slice(lead.lastIndexOf(",", reference.index) + 1, reference.index);
    return !partyArrivalSubject.test(localLead) && !subjectLink.test(localLead);
  };
  for (const clause of narration.split(/[.!?;\n]/u)) {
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
        if (npcArrival && pattern !== insideDestination && loneNpcSubject(lead, match[0])) {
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
