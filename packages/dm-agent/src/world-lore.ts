import { sceneLocation } from "@astarion/engine";
import type { Projection } from "@astarion/engine";
import type { PlaceImage } from "@astarion/package-schema";
import type { ContextTool } from "./context-system.js";

/** One retrievable piece of GM-only material about a location or scene. */
export type GmNoteChunk = { id: string; placeKind: "location" | "scene"; placeId: string; placeName: string; text: string };

type Place = { id: string; name: string; gmNotes?: string; images?: readonly PlaceImage[] };

const MAX_CHUNK = 700;
const MIN_PRIVATE_PASSAGE = 20;

function splitLong(paragraph: string): string[] {
  if (paragraph.length <= MAX_CHUNK) return [paragraph];
  const chunks: string[] = [];
  let current = "";
  for (const sentence of paragraph.match(/[^.!?…]+[.!?…]*\s*/gu) ?? [paragraph]) {
    if (current && current.length + sentence.length > MAX_CHUNK) {
      chunks.push(current.trim());
      current = "";
    }
    current += sentence;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function placeChunks(place: Place, placeKind: GmNoteChunk["placeKind"]): GmNoteChunk[] {
  const notes = (place.gmNotes ?? "").split(/\n\s*\n/u).map((paragraph) => paragraph.trim()).filter(Boolean).flatMap(splitLong);
  const images = (place.images ?? []).filter(({ audience }) => audience === "gm")
    .map(({ src, caption }) => `Imagen solo para el GM${caption ? `: ${caption}` : ""} (${src})`);
  return [...notes, ...images].map((text, index) => ({
    id: `${placeKind}:${place.id}:${index + 1}`, placeKind, placeId: place.id, placeName: place.name, text,
  }));
}

/** GM notes and GM-only image captions of every location and scene, split into lookup-sized chunks. */
export function gmNoteChunks(state: Projection): GmNoteChunk[] {
  const world = state.sceneWorld;
  if (!world) return [];
  return [
    ...[...world.atlas.locations.values()].flatMap(({ definition }) => world.atlas.authored ? placeChunks(definition, "location") : []),
    ...[...world.scenes.values()].flatMap(({ definition }) => placeChunks(definition, "scene")),
  ];
}

/** Hidden passages the table must never hear verbatim: GM note sentences, GM image captions, hidden crossings. */
export function gmOnlyPassages(state: Projection): string[] {
  const world = state.sceneWorld;
  if (!world) return [];
  const places: Place[] = [...[...world.atlas.locations.values()].map(({ definition }) => definition),
    ...[...world.scenes.values()].map(({ definition }) => definition)];
  const hiddenConnections = world.atlas.connections.filter(({ hidden, kind }) => hidden || kind === "hidden_passage");
  const hiddenLabels = [
    ...hiddenConnections.map(({ id }) => id),
    ...[...world.atlas.entities.values()].flatMap(({ definition }) => definition.hidden ? [definition.id, definition.name] : []),
  ];
  const passages = [
    ...places.flatMap(({ gmNotes }) => gmNotes?.match(/[^.!?…\n]+[.!?…]?/gu) ?? []),
    ...places.flatMap(({ images }) => (images ?? []).flatMap(({ audience, caption }) => audience === "gm" && caption ? [caption] : [])),
    ...hiddenConnections.flatMap(({ crossing }) => crossing ? [crossing] : []),
    ...unheardTableTexts(state),
  ].map((passage) => passage.trim()).filter((passage) => passage.length >= MIN_PRIVATE_PASSAGE);
  return [...new Set([...passages, ...hiddenLabels])];
}

/** Texts of table entries the party never learned, and of the entities tables move behind the screen. */
function unheardTableTexts(state: Projection): string[] {
  const world = state.sceneWorld!;
  const heard = new Map<string, Set<number>>();
  for (const { tableId, entryIndex, revealedSeq } of world.tables.rolls.values()) {
    if (revealedSeq !== undefined) heard.set(tableId, (heard.get(tableId) ?? new Set()).add(entryIndex));
  }
  const texts = [...world.tables.tables.values()].flatMap(({ id, entries }) => entries.flatMap((entry, index) => {
    if (heard.get(id)?.has(index)) return [];
    switch (entry.kind) {
      case "cue": return [entry.cue];
      case "effect": return [entry.effect.text];
      case "move_entity": return entry.cue ? [entry.cue] : [];
      default: return [];
    }
  }));
  const invented = [...world.tables.effects.values()]
    .filter((effect) => "rollSeq" in effect && world.tables.rolls.get(effect.rollSeq)?.revealedSeq === undefined)
    .map(({ effect }) => effect.text);
  const hiddenEntities = [...world.atlas.entities.values()].flatMap(({ definition }) =>
    [definition.gmNotes, definition.hidden ? definition.description : undefined].filter((text): text is string => Boolean(text)));
  return [...texts, ...invented, ...hiddenEntities];
}

const fold = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
const words = (text: string) => fold(text).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);

export type GmNotesQuery = { query?: string; placeId?: string; limit?: number };

/** Ranks chunks by query words, preferring where the party is now; an empty query returns the current place's notes. */
export function searchGmNotes(state: Projection, sessionId: string, { query = "", placeId, limit = 4 }: GmNotesQuery) {
  const world = state.sceneWorld;
  const sceneId = state.sessions.get(sessionId)?.sceneId;
  const locationId = world && sceneId ? sceneLocation(world, sceneId)?.definition.id : undefined;
  const here = new Set([sceneId, locationId].filter((id): id is string => Boolean(id)));
  const wanted = words(query);
  const chunks = gmNoteChunks(state).filter((chunk) => !placeId || chunk.placeId === placeId);
  const ranked = chunks.map((chunk) => {
    const haystack = new Set(words(`${chunk.placeName} ${chunk.text}`));
    const hits = wanted.filter((word) => haystack.has(word)).length;
    return { chunk, score: hits + (here.has(chunk.placeId) ? 0.5 : 0), hits };
  }).filter(({ hits, chunk }) => wanted.length ? hits > 0 : placeId !== undefined || here.has(chunk.placeId))
    .sort((a, b) => b.score - a.score);
  return {
    total: ranked.length,
    notes: ranked.slice(0, Math.max(1, Math.min(8, Math.trunc(limit)))).map(({ chunk }) => chunk),
  };
}

const lookupGmNotesParameters = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: { type: "string", description: "Palabras clave: un PNJ, un objeto, un secreto, un lugar. Vacío trae las notas del lugar actual." },
    placeId: { type: "string", description: "ID de una locación o escena para limitar la búsqueda." },
    limit: { type: "integer", minimum: 1, maximum: 8 },
  },
};

/** Brain-only tool over the kit's GM notes; never hand it to the narrator. Undefined when the kit has no GM notes. */
export function gmNotesLookupTool(state: Projection, sessionId: string): ContextTool | undefined {
  if (!gmNoteChunks(state).length) return undefined;
  return {
    tool: {
      name: "lookup_gm_notes",
      description: "Busca en las notas privadas del GM sobre locaciones y escenas (secretos, motivaciones, detalles para improvisar). Son solo para vos: usalas para decidir, nunca las cites ni las adelantes a la mesa.",
      parameters: lookupGmNotesParameters,
    },
    execute(rawArgs: unknown) {
      const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
      return searchGmNotes(state, sessionId, {
        ...(typeof args.query === "string" && { query: args.query }),
        ...(typeof args.placeId === "string" && { placeId: args.placeId }),
        ...(typeof args.limit === "number" && Number.isFinite(args.limit) && { limit: args.limit }),
      });
    },
  };
}
