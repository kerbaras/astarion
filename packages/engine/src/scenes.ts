import { isDeepStrictEqual } from "node:util";
import { parseAdventurePackage } from "@astarion/package-schema";
import type { CampaignPackageV2, NpcLoot } from "@astarion/package-schema";
import { applyLocalMove, authorizeFeatureStunt, clearEngagements, localActions } from "./action-legality.js";
import type { ActionState } from "./action-legality.js";
import type { ShownAsset } from "./assets.js";
import type { SessionDirector } from "./director.js";
import type { SceneEvent, EventV2, NpcDialogueCommand } from "./events.js";
import { initialStateV1 } from "./projections.js";
import type { Projection } from "./projections.js";
import { arrivalSceneId, createAtlas, navigationPathOpen, sceneLocation } from "./locations.js";
import type { Atlas } from "./locations.js";
import { createTableBook } from "./tables.js";
import { createTriggerBook } from "./triggers.js";
import type { TriggerBook } from "./triggers.js";
import type { MonsterRankId } from "./rulesets/d20/constants.js";
import type { TableBook } from "./tables.js";
import { leaveCombat } from "./turns.js";

type Kit = CampaignPackageV2["kit"];
type Topology = Kit["topologies"][number];
type Scene = Topology["scenes"][number];
type Route = Topology["routes"][number];
type KitRun = Extract<EventV2, { type: "run_started" }>;
type Provenance = Pick<SceneEvent, "seq" | "sessionId" | "actor"> & { cause: SceneEvent["payload"]["cause"] };
type Visit = { sceneId: string; routeId?: string; entered: Provenance; exited?: Provenance };
type Discovery = Pick<Extract<SceneEvent, { type: "clue_revealed" }>["payload"], "method" | "sourceId" | "recipients">
  & Provenance & { sceneId: string };
type Utterance = Pick<Extract<SceneEvent, { type: "npc_utterance" }>["payload"], "gist" | "disclosures" | "recipients" | "response" | "narrativeHandoff" | "propIds">
  & Provenance & { sceneId: string };
type NpcPromise = Pick<Extract<SceneEvent, { type: "npc_promised" }>["payload"], "what" | "owedTo" | "clueId" | "featureId">
  & Provenance & { sceneId: string };
type Handoff = Pick<Extract<SceneEvent, { type: "clue_handed_off" }>["payload"], "fromId" | "toId" | "open"> & Provenance;
type AskRoute = Extract<Kit["clues"][number]["discoveries"][number], { method: "ask" }>;
type FeatureState = Scene["features"][number] & { state: string; changedBy?: Provenance };
type ClockState = NonNullable<Scene["clocks"]>[number] & {
  progress: number; advancedBy?: Provenance; filledBy?: Provenance;
};
type NpcState = Kit["npcs"][number] & {
  /** The d20 rank a monster the Game Master spawned fights at. */
  rank?: MonsterRankId;
  disposition: string; changedBy?: Provenance & { sceneId: string }; utterances: Utterance[];
  promises?: NpcPromise[];
  relocations?: (Provenance & { location: { kind: "party" } | { kind: "scene"; id: string } })[];
  lootedBy?: (Provenance & { playerId: string; taken: string[] })[];
};
type Consequence = Kit["complications"][number] & { clockId: string; triggeredBy: Provenance };
type SceneState = {
  definition: Scene;
  features: Map<string, FeatureState>;
  clocks: Map<string, ClockState>;
  consequences: Consequence[];
  pressureCues: { moveId: string; cue: string; triggeredBy: Provenance }[];
  progressSeq: number;
  sessionProgress: Map<string, number>;
};

export type SceneWorld = {
  topology: Topology;
  scenes: Map<string, SceneState>;
  npcs: Map<string, NpcState>;
  clues: Map<string, { definition: Kit["clues"][number]; discoveries: Discovery[]; handoffs?: Handoff[] }>;
  complications: Map<string, Kit["complications"][number]>;
  visits: Map<string, Visit[]>;
  assets: Map<string, Map<string, ShownAsset>>;
  checkHelp: Map<number, Extract<EventV2, { type: "check_help_declared" }> & { visitSeq: number; targetState: string }>;
  actions: Map<string, ActionState>;
  director: Map<string, SessionDirector>;
  /** Locations, their current scenes, connections and scene triggers. */
  atlas: Atlas;
  /** Kit roll tables, their logged results, lasting effects and the game clock. */
  tables: TableBook;
  /** Kit-preset and Game Master triggers, and the count of closed table beats. */
  triggers: TriggerBook;
  objective?: Kit["objectives"][number];
  narratorVoiceId?: string;
};

export function initialStateV2(event: KitRun): Projection {
  const campaign = parseAdventurePackage(event.payload.campaignPackage);
  if (campaign.schemaVersion !== 2 || campaign.id !== event.payload.campaignId
    || campaign.ruleset.id !== event.payload.ruleset.id || campaign.ruleset.version !== event.payload.ruleset.version) {
    throw new Error("Pinned adventure kit does not match the run");
  }
  const { kit } = campaign;
  const topology = kit.topologies.find(({ id }) => id === event.payload.topologyId);
  if (!topology) throw new Error(`Unknown topology: ${event.payload.topologyId}`);
  return { ...initialStateV1(event), sceneWorld: createSceneWorld(topology, kit, campaign.audio?.narratorVoiceId) };
}

/** A scene as play first finds it: features in their initial states and clocks empty. */
export function sceneState(scene: Scene): SceneState {
  return {
    definition: scene,
    features: new Map(scene.features.map((feature) => [feature.id, { ...feature, state: feature.initialState }])),
    clocks: new Map((scene.clocks ?? []).map((clock) => [clock.id, { ...clock, progress: 0 }])),
    consequences: [],
    pressureCues: [],
    progressSeq: 0,
    sessionProgress: new Map(),
  };
}

export function createSceneWorld(topology: Topology, kit: Pick<Kit, "npcs" | "clues" | "complications">,
  narratorVoiceId?: string): SceneWorld {
  return {
    topology,
    ...(narratorVoiceId && { narratorVoiceId }),
    scenes: new Map(topology.scenes.map((scene) => [scene.id, sceneState(scene)])),
    npcs: new Map(kit.npcs.map((npc) => [npc.id, { ...npc, disposition: "neutral", utterances: [] }])),
    clues: new Map(kit.clues.map((clue) => [clue.id, { definition: clue, discoveries: [] }])),
    complications: new Map(kit.complications.map((complication) => [complication.id, complication])),
    visits: new Map(),
    assets: new Map(),
    checkHelp: new Map(),
    actions: new Map(),
    director: new Map(),
    atlas: createAtlas(topology),
    tables: createTableBook(topology),
    triggers: createTriggerBook(topology),
  };
}

/** An improvised scene has no routes of its own, so it is left the way its location's opening scene is. */
function exitSceneId(world: SceneWorld, sceneId: string): string {
  if (world.topology.scenes.some(({ id }) => id === sceneId)) return sceneId;
  return sceneLocation(world, sceneId)?.definition.initialSceneId ?? sceneId;
}

function reachableExits(world: SceneWorld, visits: readonly Visit[], sceneId: string): Route[] {
  const used = new Set(visits.map(({ routeId }) => routeId));
  const from = exitSceneId(world, sceneId);
  return world.topology.routes.filter((route) => route.from === from && route.requires.every((id) => used.has(id)));
}

/** Disposition of a kit NPC the session's party beat in a fight; it opens that NPC's combat routes. */
export const DEFEATED_DISPOSITION = "defeated";

/** Why this session cannot take an authored route yet, or undefined once its method's condition is met in canon. */
export function routeBlocker(world: SceneWorld, sessionId: string, route: Route): string | undefined {
  switch (route.method) {
    case "travel":
      return undefined;
    case "investigation":
      return world.clues.get(route.clueId)?.discoveries.some((entry) => entry.sessionId === sessionId)
        ? undefined : `clue ${route.clueId} is not discovered`;
    case "stealth": {
      const feature = world.scenes.get(route.from)?.features.get(route.featureId);
      const settled = feature && feature.state !== feature.initialState
        && !feature.transitions?.some(({ from }) => from === feature.state);
      return settled ? undefined : `Feature ${route.featureId} has not reached a final state`;
    }
    case "social":
      return dealStruck(world.npcs.get(route.npcId), sessionId, route.offerId)
        ? undefined : `deal ${route.offerId} with ${route.npcId} is not struck`;
    case "fail_forward":
      return [...world.scenes.get(route.from)?.clocks.values() ?? []].some(({ filledBy }) => filledBy)
        ? undefined : `no clock in ${route.from} is full`;
    case "combat": {
      const npc = world.npcs.get(route.npcId);
      return npc?.disposition === DEFEATED_DISPOSITION && npc.changedBy?.sessionId === sessionId
        ? undefined : `${route.npcId} is not defeated`;
    }
  }
}

/** The authored handoff after a scene's resolution is committed, without moving any heroes. */
export function sceneResolutionRoute(state: Projection, sessionId: string) {
  const sceneId = state.sessions.get(sessionId)?.sceneId;
  return sceneId ? resolutionRouteFrom(state, sessionId, sceneId) : undefined;
}

/**
 * An open way into a terminal scene, from the scene the party stands in or one it visited: taking it ends the adventure.
 * The committed resolution handoff comes first, then any other authored route whose condition is met; a route that
 * fulfils the run's objective wins over one that does not.
 */
export function openEnding(state: Projection, sessionId: string) {
  const world = state.sceneWorld;
  const here = state.sessions.get(sessionId)?.sceneId;
  if (!world || !here || world.scenes.get(here)?.definition.terminal) return;
  const visits = world.visits.get(sessionId) ?? [];
  const visited = visits.map(({ sceneId }) => sceneId).reverse();
  for (const sceneId of new Set([here, ...visited])) {
    const resolution = resolutionRouteFrom(state, sessionId, sceneId);
    const open = [...(resolution ? [resolution] : []), ...reachableExits(world, visits, sceneId)]
      .filter((route) => world.scenes.get(route.to)?.definition.terminal && !routeBlocker(world, sessionId, route));
    const route = open.find((route) => fulfilsObjective(world, sessionId, route)) ?? open[0];
    if (route) return { route, here: sceneId === here, objectiveMet: fulfilsObjective(world, sessionId, route) };
  }
}

/** Whether ending the run through this route fulfils its objective; a run without one has nothing left unmet. */
function fulfilsObjective(world: SceneWorld, sessionId: string, route: Route) {
  const { objective } = world;
  return !objective || (objective.routeIds.includes(route.id) && objectiveRequirementsMet(world, sessionId, route.to, objective));
}

function resolutionRouteFrom(state: Projection, sessionId: string, sceneId: string) {
  const world = state.sceneWorld;
  if (!world) return;
  const resolutionRouteId = world.scenes.get(sceneId)?.definition.resolutionRouteId;
  if (!resolutionRouteId) return;
  const authored = world.topology.routes.find((route) => route.id === resolutionRouteId && route.from === sceneId);
  if (!authored) return;
  const exits = reachableExits(world, world.visits.get(sessionId) ?? [], sceneId);
  const job = world.topology.jobRewards?.find(({ routeIds }) => routeIds.includes(authored.id));
  const handoff = exits.find((route) => route.id === resolutionRouteId);
  if (job) {
    if (handoff && !routeBlocker(world, sessionId, handoff)) return handoff;
    return exits.find((route) => route.to === authored.to && job.routeIds.includes(route.id)
      && !routeBlocker(world, sessionId, route));
  }
  if (!handoff) return;
  if (routeBlocker(world, sessionId, handoff)) return;
  const { objective } = world;
  if (!objective || objective.routeIds.includes(handoff.id)
    || !objectiveRequirementsMet(world, sessionId, handoff.to, objective)) return handoff;
  return exits.find((route) => route.to === handoff.to && objective.routeIds.includes(route.id)
    && !routeBlocker(world, sessionId, route)) ?? handoff;
}

export function dealStruck(npc: NpcState | undefined, sessionId: string, offerId: string, heard = (_seq: number) => true) {
  return npc?.utterances.some((entry) =>
    entry.sessionId === sessionId && entry.response?.kind === "deal" && entry.response.offerId === offerId && heard(entry.seq)) ?? false;
}

function objectiveRequirementsMet(world: SceneWorld, sessionId: string, sceneId: string, objective: NonNullable<SceneWorld["objective"]>) {
  return (objective.requires ?? []).every((req) => {
    const clue = world.clues.get(req.clueId);
    if (!clue) return false;
    return clue.discoveries.some((entry) => entry.sessionId === sessionId && (!req.sourceId || entry.sourceId === req.sourceId))
      || (req.handoffToNpcId !== undefined && Boolean(npcInScene(world, sessionId, sceneId, req.handoffToNpcId))
        && (clue.handoffs?.some((entry) =>
          entry.sessionId === sessionId && entry.fromId === req.sourceId && entry.toId === req.handoffToNpcId) ?? false));
  });
}

/** The authored route that brought this session into a terminal scene and whether it fulfils the run's objective. */
export function objectiveOutcome(state: Projection, sessionId: string) {
  const world = state.sceneWorld;
  const visit = world?.visits.get(sessionId)?.at(-1);
  if (!world || !visit || state.sessions.get(sessionId)?.sceneId !== visit.sceneId
    || !world.scenes.get(visit.sceneId)?.definition.terminal) return;
  const route = world.topology.routes.find(({ id }) => id === visit.routeId);
  if (!route) return;
  const { objective } = world;
  const achieved = objective
    ? objective.routeIds.includes(route.id) && objectiveRequirementsMet(world, sessionId, visit.sceneId, objective)
    : false;
  return { route, ...(objective && { objective, achieved }) };
}

function npcLocation(npc: NpcState, sessionId: string, throughSeq = Infinity) {
  return npc.relocations?.filter((entry) => entry.sessionId === sessionId && entry.seq <= throughSeq).at(-1)?.location;
}

export function npcInScene(world: SceneWorld, sessionId: string, sceneId: string, npcId: string) {
  const npc = world.npcs.get(npcId);
  if (!npc) return;
  const location = npcLocation(npc, sessionId);
  const present = location?.kind === "party" || (location?.kind === "scene"
    ? location.id === sceneId : world.scenes.get(sceneId)?.definition.npcIds.includes(npcId));
  return present ? npc : undefined;
}

export function defeatedNpcInScene(world: SceneWorld, sessionId: string, sceneId: string, npcId: string) {
  const npc = npcInScene(world, sessionId, sceneId, npcId);
  return npc?.disposition === DEFEATED_DISPOSITION && npc.changedBy?.sessionId === sessionId
    && npc.changedBy.sceneId === sceneId ? npc : undefined;
}

const lootId = (entry: NpcLoot[number]) => entry.kind === "coins" ? "coins" : entry.id;

/** What an NPC still carries in this session: its loot minus every entry someone already took. */
function untakenLoot(npc: NpcState, sessionId: string): NpcLoot | [] {
  const taken = new Set(npc.lootedBy?.flatMap((entry) => entry.sessionId === sessionId ? entry.taken : []));
  return npc.loot?.filter((entry) => !taken.has(lootId(entry))) ?? [];
}

/** The loot a living NPC present in this scene still carries, or only the object itemId when one is named. */
export function npcPurse(world: SceneWorld, sessionId: string, sceneId: string, npcId: string, itemId?: string): NpcLoot | [] {
  const npc = npcInScene(world, sessionId, sceneId, npcId);
  if (!npc || npc.disposition === DEFEATED_DISPOSITION) return [];
  const loot = untakenLoot(npc, sessionId);
  return itemId ? loot.filter((entry) => entry.kind === "item" && entry.id === itemId) : loot;
}

/** The loot still on a body defeated in this scene. */
export function bodyLoot(world: SceneWorld, sessionId: string, sceneId: string, npcId: string): NpcLoot | [] {
  const npc = defeatedNpcInScene(world, sessionId, sceneId, npcId);
  return npc ? untakenLoot(npc, sessionId) : [];
}

export function effectiveNpcWant(world: SceneWorld, sessionId: string, npc: NpcState): string {
  if (!npc.wantAfterHandoff) return npc.want;
  const handedOff = [...world.clues.values()].some((clue) =>
    clue.definition.prop?.holderNpcId === npc.id
    && (clue.handoffs?.some((entry) => entry.sessionId === sessionId && entry.fromId === npc.id) ?? false));
  return handedOff ? npc.wantAfterHandoff : npc.want;
}

export function escortedNpcs(world: SceneWorld, sessionId: string, throughSeq = Infinity) {
  return [...world.npcs.values()].filter((npc) => npcLocation(npc, sessionId, throughSeq)?.kind === "party");
}

export function clueProp(world: SceneWorld, sessionId: string, sceneId: string, clueId: string) {
  const clue = world.clues.get(clueId);
  const prop = clue?.definition.prop;
  const releases = prop?.releases.filter(({ topologyId }) => topologyId === world.topology.id);
  if (!prop || !releases?.length) return;
  const handoffs = clue?.handoffs?.filter((entry) => entry.sessionId === sessionId) ?? [];
  return {
    name: prop.name,
    holderId: handoffs.at(-1)?.toId ?? prop.holderNpcId,
    openable: prop.openable === true,
    open: handoffs.some((entry) => entry.open),
    transferable: handoffs.length > 0 || releases.some((release) => release.sceneId === sceneId),
  };
}

/** The party members with the table: everyone but the heroes a retreat left behind in another scene. */
export function presentHeroes(state: Projection, sessionId: string): string[] {
  const left = state.sessions.get(sessionId)?.leftBehind;
  return [...state.party.keys()].filter((id) => !left?.has(id));
}

type PlaceContent = Pick<Scene, "description" | "mood" | "images">;

/** The table-facing part of a place: GM notes and GM-only images never leave the engine through this view. */
function publicPlace({ description, mood, images }: PlaceContent) {
  return {
    description, mood,
    images: (images ?? []).filter(({ audience }) => audience === "players").map(({ id, src, caption }) => ({ id, src, caption })),
  };
}

function publicLocation(world: SceneWorld, sceneId: string) {
  const location = sceneLocation(world, sceneId);
  return location && { id: location.definition.id, name: location.definition.name, ...publicPlace(location.definition) };
}

/** Engine-side scene view. Audience filtering and adjudication of each exit's method belong to callers. */
export function projectScene(state: Projection, sessionId: string) {
  const world = state.sceneWorld;
  const sceneId = state.sessions.get(sessionId)?.sceneId;
  const scene = sceneId ? world?.scenes.get(sceneId) : undefined;
  if (!world || !scene) return;
  const visits = world.visits.get(sessionId) ?? [];
  return {
    id: scene.definition.id, name: scene.definition.name, regionId: scene.definition.regionId,
    x: scene.definition.x, y: scene.definition.y, question: scene.definition.question,
    sensoryFrame: scene.definition.sensoryFrame, terminal: scene.definition.terminal ?? false,
    ...publicPlace(scene.definition),
    location: world.atlas.authored ? publicLocation(world, scene.definition.id) : undefined,
    features: scene.features,
    clocks: scene.clocks,
    consequences: scene.consequences,
    pressureCues: scene.pressureCues,
    npcs: new Map([...new Set([...scene.definition.npcIds, ...world.npcs.keys()])].flatMap((id) => {
      const npc = npcInScene(world, sessionId, scene.definition.id, id);
      if (!npc) return [];
      const { relocations: _, ...visible } = npc;
      return [[id, { ...visible, want: effectiveNpcWant(world, sessionId, npc), escorting: npcLocation(npc, sessionId)?.kind === "party",
        utterances: npc.utterances.filter((entry) => entry.sceneId === sceneId && entry.sessionId === sessionId) }] as const];
    })),
    clues: new Map([...world.clues.values()].flatMap(({ definition, discoveries }) => {
      const local = discoveries.filter((entry) => entry.sceneId === sceneId && entry.sessionId === sessionId);
      return local.length ? [[definition.id, { fact: definition.fact, discoveries: local }] as const] : [];
    })),
    reachableExits: reachableExits(world, visits, scene.definition.id),
    positions: new Map(world.actions.get(sessionId)?.positions),
    reachAssists: new Map(world.actions.get(sessionId)?.reachAssists),
  };
}

function discoveryRoutes(
  world: SceneWorld, clueId: string, { sceneId, method, sourceId }: Pick<Discovery, "sceneId" | "method" | "sourceId">,
  sessionId?: string,
) {
  const clue = world.clues.get(clueId);
  const matching = (route: NonNullable<typeof clue>["definition"]["discoveries"][number]) => route.topologyId === world.topology.id
    && route.method === method && (route.method === "ask" ? route.npcId : route.featureId) === sourceId;
  const local = clue?.definition.discoveries.filter((route) => matching(route) && route.sceneId === sceneId);
  const npc = method === "ask" && sessionId ? npcInScene(world, sessionId, sceneId, sourceId) : undefined;
  const carried = !local?.length && npc && npcLocation(npc, sessionId!)
    ? clue?.definition.discoveries.filter((route) => matching(route) && route.method === "ask" && !route.gate)
    : undefined;
  const routes = local?.length ? local : carried;
  if (!clue || !routes?.length) {
    throw new Error(`No authored discovery for clue ${clueId} from ${sourceId} in ${sceneId}`);
  }
  return { clue, routes };
}

function gateOpen(scene: SceneState, { gate }: AskRoute) {
  return !gate || scene.features.get(gate.featureId)?.state === gate.state;
}

function discoveryFor(world: SceneWorld, scene: SceneState, clueId: string, discovery: Discovery) {
  const { clue, routes } = discoveryRoutes(world, clueId, discovery, discovery.sessionId);
  if (!routes.some((route) => route.method !== "ask" || gateOpen(scene, route))) {
    throw new Error(`NPC reveal gate is closed for clue ${clueId}`);
  }
  return clue.discoveries;
}

export function resolveNpcDialogue(
  state: Projection, sessionId: string, { sceneId, npcId, response, recipients }: Omit<NpcDialogueCommand, "type" | "cause">,
): Pick<Utterance, "gist" | "disclosures"> {
  const world = state.sceneWorld;
  const scene = world?.scenes.get(sceneId);
  if (!world || !scene || state.sessions.get(sessionId)?.sceneId !== sceneId) {
    throw new Error(`Scene ${sceneId} is not the active scene for session ${sessionId}`);
  }
  const npc = npcInScene(world, sessionId, sceneId, npcId);
  if (!npc) throw new Error(`NPC ${npcId} is not present in scene ${sceneId}`);
  for (const recipient of recipients) {
    if (!state.party.has(recipient)) throw new Error(`Unknown dialogue recipient: ${recipient}`);
  }
  const escorting = npcLocation(npc, sessionId)?.kind === "party";
  if (response.kind === "farewell") {
    if (npc.disposition === DEFEATED_DISPOSITION) throw new Error(`NPC ${npcId} is defeated`);
    return { gist: "Que les vaya bien.", disclosures: [] };
  }
  if (response.kind === "part" || response.kind === "escort"
    || (response.kind === "deal" && response.escort && !escorting)) {
    if (npc.disposition === DEFEATED_DISPOSITION) throw new Error(`NPC ${npcId} is defeated`);
    if (recipients.length !== state.party.size) throw new Error("Escort changes must be addressed to the whole party");
    if (response.kind === "part") {
      if (!escorting) throw new Error(`NPC ${npcId} is not escorting the party`);
      return { gist: "Nos separamos acá.", disclosures: [] };
    }
    if (response.kind === "escort") {
      if (escorting) throw new Error(`NPC ${npcId} is already escorting the party`);
      return { gist: "Voy con ustedes.", disclosures: [] };
    }
  }
  if (response.kind === "refusal" && response.reason === "boundary") {
    return { gist: "En eso no puedo ceder.", disclosures: [] };
  }
  if (response.kind === "refusal" && response.reason === "unknown") {
    return { gist: "No sé lo suficiente de eso para contestarte.", disclosures: [] };
  }
  if (response.kind === "agenda") {
    return { gist: "Prefiero guardarme eso.", disclosures: [] };
  }
  if (response.kind === "fear") {
    return { gist: "De eso no quiero hablar.", disclosures: [] };
  }
  if (response.kind === "identity") {
    return { gist: npc.introduction ?? `Me llamo ${npc.name}.`, disclosures: [] };
  }
  if (response.kind === "known") {
    const answer = npc.answers?.find(({ id }) => id === response.answerId);
    if (!answer) throw new Error(`NPC ${npcId} has no answer ${response.answerId}`);
    const after = answer.afterFeature;
    return { gist: after && scene.features.get(after.featureId)?.state === after.state ? after.line : answer.line, disclosures: [] };
  }
  if (response.kind === "deal" || response.kind === "offer" || response.kind === "acknowledge") {
    const offer = npc.offers.find(({ id }) => id === response.offerId);
    if (!offer) throw new Error(`NPC ${npcId} has no offer ${response.offerId}`);
    if (response.kind === "acknowledge") {
      if (!dealStruck(npc, sessionId, offer.id)) throw new Error(`Deal ${offer.id} has not been struck`);
      return { gist: offer.terms, disclosures: [] };
    }
    if (dealStruck(npc, sessionId, offer.id)) throw new Error(`Deal ${offer.id} is already struck`);
    return { gist: offer.terms, disclosures: [] };
  }
  const { clueId } = response;
  const { clue, routes } = discoveryRoutes(world, clueId, { method: "ask", sceneId, sourceId: npcId }, sessionId);
  const askRoutes = routes.filter((route) => route.method === "ask");
  const available = askRoutes.find((route) => gateOpen(scene, route));
  if (response.kind === "answer") {
    if (!available) throw new Error(`NPC reveal gate is closed for clue ${clueId}`);
    return { gist: available.answer ?? clue.definition.fact, disclosures: [clueId] };
  }
  if (available) throw new Error(`NPC reveal gate is open for clue ${clueId}`);
  const gate = askRoutes.find(({ gate }) => gate)?.gate;
  if (!gate) throw new Error(`No authored gated refusal for clue ${clueId}`);
  return { gist: gate.refusal, disclosures: [] };
}

function recordDiscovery(records: Discovery[], discovery: Discovery, scene: SceneState) {
  const revealed = new Set(records.filter(({ sceneId, sessionId }) =>
    sceneId === discovery.sceneId && sessionId === discovery.sessionId)
    .flatMap(({ recipients }) => recipients));
  if (discovery.recipients.some((id) => !revealed.has(id))) {
    scene.sessionProgress.set(discovery.sessionId, discovery.seq);
  }
  records.push(discovery);
}

export function advanceSceneClock(world: SceneWorld, scene: SceneState, clockId: string, amount: number, provenance: Provenance) {
  const clock = scene.clocks.get(clockId);
  if (!clock) throw new Error(`Unknown clock ${clockId} in scene ${scene.definition.id}`);
  if (amount > clock.segments - clock.progress) throw new Error(`Clock ${clockId} has fewer than ${amount} segments remaining`);
  clock.progress += amount;
  clock.advancedBy = provenance;
  if (clock.progress === clock.segments) {
    clock.filledBy = provenance;
    scene.consequences.push({ ...world.complications.get(clock.onFillComplicationId)!, clockId, triggeredBy: provenance });
  }
  return clock;
}

export function applySceneEvent(state: Projection, event: SceneEvent) {
  const world = state.sceneWorld!;
  const { seq, sessionId, actor, payload: { sceneId, cause } } = event;
  if (event.rng.length !== 0) throw new Error(`Wrong RNG draw count at event ${seq}`);
  if (cause.eventSeq !== undefined && cause.eventSeq >= seq) {
    throw new Error(`Consequence source event must precede event ${seq}`);
  }
  const scene = world.scenes.get(sceneId);
  if (!scene) throw new Error(`Unknown scene: ${sceneId}`);
  const provenance = { seq, sessionId, actor, cause };
  const session = state.sessions.get(sessionId) ?? { sceneId: null, initiative: [] };
  const visits = world.visits.get(sessionId) ?? [];
  const last = visits.at(-1);
  const director = world.director.get(sessionId);
  if (event.type !== "scene_entered" && session.sceneId !== sceneId) {
    throw new Error(`Scene ${sceneId} is not the active scene for session ${sessionId}`);
  }
  switch (event.type) {
    case "scene_traveled":
    case "scene_entered": {
      const { routeId } = event.payload;
      let destinationId = sceneId;
      if (event.type === "scene_traveled") {
        if (session.combat) throw new Error("Cannot travel during combat");
        const { actorIds } = event.payload;
        const present = presentHeroes(state, sessionId);
        const escaped = present.filter((id) => session.escapePositions?.get(id)?.exitId === routeId);
        const travelers = new Set(actorIds);
        const exactly = (ids: readonly string[]) => travelers.size === actorIds.length && ids.length === actorIds.length
          && ids.every((id) => travelers.has(id));
        if (!exactly(present) && !(escaped.length && exactly(escaped))) {
          throw new Error("Travel requires explicit participation by every hero present, or by those who escaped through that exit");
        }
        const route = reachableExits(world, visits, sceneId).find(({ id }) => id === routeId);
        if (!route) throw new Error(`Route ${routeId} is not a reachable exit from ${sceneId}`);
        const blocker = routeBlocker(world, sessionId, route);
        if (blocker) throw new Error(`Route ${routeId} is not open: ${blocker}`);
        if (event.payload.navigation && !navigationPathOpen(state, sessionId,
          world.atlas.sceneLocation.get(sceneId), world.atlas.sceneLocation.get(route.to), event.payload.navigation)) {
          throw new Error("Navigation path is not open");
        }
        destinationId = arrivalSceneId(world, route.to);
        for (const id of present) if (!travelers.has(id)) (session.leftBehind ??= new Map()).set(id, sceneId);
        for (const [id, at] of session.leftBehind ?? []) if (at === destinationId) session.leftBehind!.delete(id);
        if (!session.leftBehind?.size) delete session.leftBehind;
        delete session.escapePositions;
      }
      if (!last) {
        if (sceneId !== world.topology.entrySceneId || routeId !== undefined) {
          throw new Error(`Session must start at entry scene ${world.topology.entrySceneId}`);
        }
      } else if (routeId !== undefined) {
        if (!reachableExits(world, visits, last.sceneId).some((route) => route.id === routeId && arrivalSceneId(world, route.to) === destinationId)) {
          throw new Error(`Route ${routeId} is not a reachable exit from ${last.sceneId} to ${destinationId}`);
        }
        if (!visits.some((visit) => visit.routeId === routeId)) {
          director?.scenes.set(last.sceneId, { stalled: 0, progressCursor: seq });
          director?.scenes.set(destinationId, { stalled: 0, progressCursor: seq });
        }
      } else if (last.sceneId !== sceneId || !last.exited) {
        throw new Error("Scene entry requires a reachable exit or re-entry into the last exited scene");
      } else if (arrivalSceneId(world, sceneId) !== sceneId) {
        throw new Error(`Scene ${sceneId} is no longer what is happening at its location`);
      }
      if (last && !last.exited) last.exited = provenance;
      visits.push({ sceneId: destinationId, ...(routeId !== undefined && { routeId }), entered: provenance });
      world.visits.set(sessionId, visits);
      if (last?.sceneId !== destinationId) world.actions.delete(sessionId);
      session.sceneId = destinationId;
      if (director) delete director.invitation;
      break;
    }
    case "local_moved":
      applyLocalMove(state, event);
      break;
    case "scene_exited":
      last!.exited = provenance;
      session.sceneId = null;
      world.actions.get(sessionId)?.reachAssists.clear();
      if (director) delete director.invitation;
      break;
    case "feature_transitioned": {
      const { featureId, transitionId, actorId } = event.payload;
      const feature = scene.features.get(featureId);
      const transition = feature?.transitions?.find(({ id }) => id === transitionId);
      if (!feature || !transition) throw new Error(`Unknown transition ${transitionId} for Feature ${featureId}`);
      if (feature.state !== transition.from) {
        throw new Error(`Cannot apply transition ${transitionId} from Feature state ${feature.state}`);
      }
      if (actorId !== undefined) authorizeFeatureStunt(state, sessionId, actorId, featureId, feature.zone);
      if (feature.state !== transition.to) scene.progressSeq = seq;
      feature.state = transition.to;
      feature.changedBy = provenance;
      break;
    }
    case "clue_revealed": {
      const { clueId, method, sourceId, recipients } = event.payload;
      const discovery = { ...provenance, sceneId, method, sourceId, recipients };
      recordDiscovery(discoveryFor(world, scene, clueId, discovery), discovery, scene);
      break;
    }
    case "clue_handed_off": {
      const { clueId, playerId, fromId, toId, open, recovered } = event.payload;
      const prop = clueProp(world, sessionId, sceneId, clueId);
      const activeNpc = (id: string) => {
        const npc = npcInScene(world, sessionId, sceneId, id);
        return npc && npc.disposition !== DEFEATED_DISPOSITION;
      };
      const validTransfer = recovered
        ? !open && !session.combat && !session.escapePositions?.has(playerId) && !session.leftBehind?.has(playerId)
          && toId === playerId && defeatedNpcInScene(world, sessionId, sceneId, fromId)
        : (fromId === playerId || activeNpc(fromId)) && (state.party.has(toId) || activeNpc(toId));
      if (!prop?.transferable || prop.holderId !== fromId || fromId === toId || (open && (!prop.openable || prop.open))
        || !state.party.has(playerId) || !validTransfer) {
        throw new Error(`Invalid prop handoff for clue ${clueId}`);
      }
      (world.clues.get(clueId)!.handoffs ??= []).push({ ...provenance, fromId, toId, ...(open && { open }) });
      break;
    }
    case "body_looted":
    case "npc_robbed": {
      const { npcId, playerId, loot } = event.payload;
      const itemId = event.type === "npc_robbed" ? event.payload.itemId : undefined;
      const player = state.party.get(playerId);
      const carried = event.type === "body_looted" ? bodyLoot(world, sessionId, sceneId, npcId) : npcPurse(world, sessionId, sceneId, npcId, itemId);
      if (!player || session.combat || session.escapePositions?.has(playerId) || session.leftBehind?.has(playerId)
        || !isDeepStrictEqual(loot, carried)) {
        throw new Error(`Invalid ${event.type === "body_looted" ? "loot of body" : "theft from"} ${npcId}`);
      }
      (world.npcs.get(npcId)!.lootedBy ??= []).push({ ...provenance, playerId, taken: loot.map(lootId) });
      for (const entry of loot) {
        const [itemId, quantity] = entry.kind === "coins" ? ["coins", entry.amount] : [entry.id, entry.quantity];
        player.inventory.set(itemId, (player.inventory.get(itemId) ?? 0) + quantity);
      }
      scene.progressSeq = seq;
      break;
    }
    case "ware_bought": {
      const { npcId, playerId, wareId, quantity, price } = event.payload;
      const player = state.party.get(playerId);
      const seller = npcInScene(world, sessionId, sceneId, npcId);
      const ware = seller?.disposition === DEFEATED_DISPOSITION ? undefined : seller?.wares?.find(({ id }) => id === wareId);
      const coins = player?.inventory.get("coins") ?? 0;
      if (!player || !ware || ware.price !== price || session.combat
        || session.escapePositions?.has(playerId) || session.leftBehind?.has(playerId)) {
        throw new Error(`Invalid purchase of ${wareId} from ${npcId}`);
      }
      if (coins < price * quantity) throw new Error(`Not enough coins to buy ${wareId}`);
      if (coins === price * quantity) player.inventory.delete("coins");
      else player.inventory.set("coins", coins - price * quantity);
      player.inventory.set(wareId, (player.inventory.get(wareId) ?? 0) + quantity);
      break;
    }
    case "npc_promised": {
      const { npcId, what, owedTo, clueId, featureId } = event.payload;
      const npc = npcInScene(world, sessionId, sceneId, npcId);
      if (!npc) throw new Error(`NPC ${npcId} is not present in scene ${sceneId}`);
      if (Boolean(clueId) === Boolean(featureId)) throw new Error(`Promise by ${npcId} needs exactly one of clueId or featureId`);
      if (clueId && !world.clues.has(clueId)) throw new Error(`Unknown clue: ${clueId}`);
      if (featureId && !scene.features.has(featureId)) throw new Error(`Unknown feature ${featureId} in scene ${sceneId}`);
      (npc.promises ??= []).push({ ...provenance, sceneId, what, owedTo, ...(clueId && { clueId }), ...(featureId && { featureId }) });
      break;
    }
    case "npc_disposition_changed":
    case "npc_utterance": {
      const { npcId } = event.payload;
      const npc = npcInScene(world, sessionId, sceneId, npcId);
      if (!npc) throw new Error(`NPC ${npcId} is not present in scene ${sceneId}`);
      if (event.type === "npc_disposition_changed") {
        if (npc.disposition !== event.payload.disposition) scene.progressSeq = seq;
        npc.disposition = event.payload.disposition;
        npc.changedBy = { ...provenance, sceneId };
        if (npc.disposition === DEFEATED_DISPOSITION && npcLocation(npc, sessionId)?.kind === "party") {
          (npc.relocations ??= []).push({ ...provenance, location: { kind: "scene", id: sceneId } });
        }
      } else {
        const { gist, disclosures, recipients, response, ceasefire, narrativeHandoff } = event.payload;
        if (narrativeHandoff && (response || disclosures.length)) {
          throw new Error("A narrative handoff cannot apply dialogue or reveal clues");
        }
        if (ceasefire && (response?.kind !== "deal" || !session.combat?.order.some(({ id, active }) => id === npcId && active))) {
          throw new Error(`Ceasefire requires a deal with active combatant ${npcId}`);
        }
        if (response) {
          const expected = resolveNpcDialogue(state, sessionId, { sceneId, npcId, recipients, response });
          const legacyGist = response.kind === "agenda" ? effectiveNpcWant(world, sessionId, npc)
            : response.kind === "fear" ? npc.fear
            : response.kind === "refusal" && response.reason === "boundary" ? npc.boundary : undefined;
          if ((gist !== expected.gist && gist !== legacyGist) || disclosures.length !== expected.disclosures.length
            || disclosures.some((id, index) => id !== expected.disclosures[index])) {
            throw new Error(`Utterance does not match authored dialogue for NPC ${npcId}`);
          }
        }
        const discovery = { ...provenance, sceneId, method: "ask" as const, sourceId: npcId, recipients };
        const records = disclosures.map((clueId) => discoveryFor(world, scene, clueId, discovery));
        for (const discoveries of records) recordDiscovery(discoveries, discovery, scene);
        npc.utterances.push({ ...provenance, sceneId, gist, disclosures, recipients, ...(response && { response }),
          ...(narrativeHandoff && { narrativeHandoff }), ...(event.payload.propIds && { propIds: event.payload.propIds }) });
        if (response?.kind === "escort"
          || (response?.kind === "deal" && response.escort && npcLocation(npc, sessionId)?.kind !== "party")) {
          (npc.relocations ??= []).push({ ...provenance, location: { kind: "party" } });
        } else if (response?.kind === "part") {
          (npc.relocations ??= []).push({ ...provenance, location: { kind: "scene", id: sceneId } });
        }
        if (ceasefire) {
          const combat = leaveCombat(session.combat!, { id: npcId, reason: "removed" });
          combat.order.find(({ id }) => id === npcId)!.truce = true;
          session.combat = combat;
          session.initiative = session.initiative.filter((id) => id !== npcId);
          const local = localActions(state, sessionId);
          local.positions.delete(npcId);
          clearEngagements(local, npcId);
        }
      }
      break;
    }
    case "clock_advanced": {
      const { clockId, amount } = event.payload;
      advanceSceneClock(world, scene, clockId, amount, provenance);
      break;
    }
  }
  state.sessions.set(sessionId, session);
  state.seq = seq;
}
