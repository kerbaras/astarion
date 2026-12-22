import { arrivalSceneId, presentHeroes, projectScene, routeBlocker } from "@astarion/engine";
import type { Projection } from "@astarion/engine";
import { z } from "zod";
import { partyLocationId } from "./cartographer.js";
import { sanitizePublicValue } from "./context-system.js";
import type { ContextTool, NarratorContextRequest, TableKnowledge } from "./context-system.js";
import { hiddenFeature, withoutArticle } from "./table-knowledge.js";
import { projectPartyCharacters } from "./turn-plan.js";

export const DESCRIBE_ADDENDUM = `## describe
- Cuando quieras detallar algo que la mesa tiene delante (la escena, un elemento, alguien presente, un héroe, un lugar conocido), pedí describe con su nombre y pintalo solo con lo que devuelve.
- Si responde found: false, eso no está a la vista: no lo describas ni lo inventes.`;

const SCENE_TARGETS = new Set(["", "escena", "la escena", "aqui", "aca", "este lugar", "el lugar", "alrededor", "entorno"]);
const NOTHING_VISIBLE = { found: false, note: "Nada a la vista de la mesa responde a eso: no lo describas ni lo inventes." };

const describeArgs = z.strictObject({
  target: z.string().describe("Qué describir: \"escena\", o el nombre de un elemento a la vista, alguien presente, un héroe, un lugar conocido o algo que se ve."),
});

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Optional public prose, made safe to read aloud: unnamed NPCs by role, hidden features and unknown places generic. */
const proseFor = (knowledge: TableKnowledge) => (text: string | undefined) =>
  text ? knowledge.routeText(knowledge.authoredText(text)) : undefined;

function sceneDescription(state: Projection, sessionId: string, knowledge: TableKnowledge) {
  const world = state.sceneWorld;
  const scene = projectScene(state, sessionId);
  if (!world || !scene) return;
  const prose = proseFor(knowledge);
  const { location } = scene;
  return {
    kind: "scene",
    name: knowledge.sceneName(scene.id) ?? "este lugar",
    description: prose(scene.description),
    mood: prose(scene.mood),
    arrivalFrame: unchangedSinceArrival(state, sessionId) ? prose(scene.sensoryFrame) : undefined,
    images: scene.images.flatMap(({ caption }) => caption ? [prose(caption)] : []),
    location: location && {
      name: knowledge.sceneName(`location:${location.id}`) ?? location.name,
      description: prose(location.description),
      mood: prose(location.mood),
    },
    features: visibleFeatures(state, sessionId, knowledge).map(({ name, state: featureState }) => ({ name, state: featureState })),
    present: [...scene.npcs.keys()].map((id) => knowledge.npcLabel(id) ?? "la persona"),
    party: presentHeroes(state, sessionId).map((id) => String(state.party.get(id)!.sheet.name)),
    exits: scene.reachableExits.filter((route) => !routeBlocker(world, sessionId, route))
      .map((route) => knowledge.sceneName(arrivalSceneId(world, route.to)) ?? "camino adelante"),
  };
}

/** The authored arrival frame holds only until something in the scene changes during this visit. */
function unchangedSinceArrival(state: Projection, sessionId: string) {
  const sceneId = state.sessions.get(sessionId)?.sceneId;
  const scene = sceneId ? state.sceneWorld?.scenes.get(sceneId) : undefined;
  const arrived = state.sceneWorld?.visits.get(sessionId)?.filter((visit) => visit.sceneId === sceneId).at(-1)?.entered.seq ?? 0;
  return [...scene?.features.values() ?? []].every(({ changedBy }) => !changedBy || changedBy.seq < arrived);
}

function visibleFeatures(state: Projection, sessionId: string, knowledge: TableKnowledge) {
  const sceneId = state.sessions.get(sessionId)?.sceneId;
  const scene = sceneId ? state.sceneWorld?.scenes.get(sceneId) : undefined;
  return [...scene?.features.values() ?? []]
    .filter((feature) => !hiddenFeature(feature) || !knowledge.hiddenTerms.includes(feature.name));
}

function describeFeature(state: Projection, sessionId: string, knowledge: TableKnowledge, target: string) {
  const feature = visibleFeatures(state, sessionId, knowledge).find(({ id, name }) => fold(id) === target || fold(name) === target);
  if (!feature) return;
  const prose = proseFor(knowledge);
  return {
    kind: "feature", name: feature.name, state: feature.state, zone: feature.zone, approach: prose(feature.approach),
    leadsTo: feature.passageTo && knowledge.sceneName(feature.passageTo),
  };
}

function describeNpc(state: Projection, sessionId: string, knowledge: TableKnowledge, target: string) {
  const scene = projectScene(state, sessionId);
  for (const [id, npc] of scene?.npcs ?? []) {
    const label = knowledge.npcLabel(id) ?? "la persona";
    const names = [id, label, withoutArticle(label), ...knowledge.knowsName(id) ? [npc.name, npc.name.split(", ")[0]] : []];
    if (!names.some((name) => fold(name) === target)) continue;
    return {
      kind: "npc", label, disposition: npc.disposition, ...npc.escorting && { escortingParty: true },
      saidHere: npc.utterances.slice(-3).map(({ gist }) => proseFor(knowledge)(gist)),
    };
  }
}

const HEALTH = [[0, "caído"], [0.34, "malherido"], [0.99, "herido"], [1, "ileso"]] as const;

function describeHero(state: Projection, target: string) {
  for (const sheet of projectPartyCharacters(state)) {
    if (fold(sheet.id) !== target && fold(sheet.name) !== target) continue;
    const down = "caido" in sheet ? sheet.caido : sheet.dead;
    const ratio = down ? 0 : sheet.hp / Math.max(sheet.maxHp, 1);
    return {
      kind: "hero", name: sheet.name, job: sheet.job, ...("weapon" in sheet && { weapon: sheet.weapon, armor: sheet.armor }),
      ...("showVitals" in sheet && sheet.showVitals === false ? { facts: sheet.facts } : { health: HEALTH.find(([cap]) => ratio <= cap)![1] }),
      conditions: sheet.conditions.map((condition) => typeof condition === "string" ? condition : condition.kind),
    };
  }
}

function describeEntity(state: Projection, sessionId: string, knowledge: TableKnowledge, target: string) {
  const here = partyLocationId(state, sessionId);
  const entity = [...state.sceneWorld?.atlas.entities.values() ?? []].find(({ definition, locationId }) =>
    !definition.hidden && locationId === here && (fold(definition.id) === target || fold(definition.name) === target));
  return entity && { kind: "entity", name: entity.definition.name, description: proseFor(knowledge)(entity.definition.description) };
}

function describePlace(state: Projection, sessionId: string, knowledge: TableKnowledge, target: string) {
  const world = state.sceneWorld;
  if (!world) return;
  const visited = new Set(world.visits.get(sessionId)?.map(({ sceneId }) => sceneId));
  const places = [
    ...[...world.scenes].map(([id, { definition }]) => ({ key: id, id, place: definition, visited: visited.has(id) })),
    ...[...world.atlas.locations].map(([id, { definition }]) => ({
      key: `location:${id}`, id, place: definition, visited: [...visited].some((sceneId) => world.atlas.sceneLocation.get(sceneId) === id),
    })),
  ];
  const prose = proseFor(knowledge);
  for (const { key, id, place, visited: been } of places) {
    const name = knowledge.sceneName(key);
    if (!name || (fold(id) !== target && fold(name) !== target)) continue;
    return { kind: "place", name, visited: been, ...been && { description: prose(place.description), mood: prose(place.mood) } };
  }
}

/**
 * The narrator's in-story `describe`: one thing the table can see or already knows, in the public words canon has for
 * it. Hidden features, unnamed NPCs' names, hidden entities, unvisited places and GM notes never come back.
 */
export function describeTool(request: Pick<NarratorContextRequest, "state" | "sessionId" | "knowledge" | "isPublicText">): ContextTool {
  const { state, sessionId, knowledge, isPublicText } = request;
  const isPublic = (text: string) => isPublicText(text) && knowledge.isPublicTranscriptText(text);
  return {
    tool: {
      name: "describe",
      description: "Describe algo de la ficción con los datos públicos de canon: la escena, un elemento a la vista, alguien presente, un héroe, un lugar conocido o algo que se ve. Devuelve solo lo que la mesa puede percibir.",
      parameters: { type: "object", additionalProperties: false, properties: { target: { type: "string", description: describeArgs.shape.target.description } }, required: ["target"] },
    },
    execute(args) {
      const parsed = describeArgs.safeParse(args);
      if (!parsed.success) return { error: z.prettifyError(parsed.error) };
      const target = fold(parsed.data.target);
      const scene = projectScene(state, sessionId);
      const sceneName = scene && knowledge.sceneName(scene.id);
      const found = SCENE_TARGETS.has(target) || (sceneName && fold(sceneName) === target)
        ? sceneDescription(state, sessionId, knowledge)
        : describeFeature(state, sessionId, knowledge, target) ?? describeNpc(state, sessionId, knowledge, target)
          ?? describeHero(state, target) ?? describeEntity(state, sessionId, knowledge, target)
          ?? describePlace(state, sessionId, knowledge, target);
      return found ? sanitizePublicValue({ found: true, ...found }, isPublic) : NOTHING_VISIBLE;
    },
  };
}
