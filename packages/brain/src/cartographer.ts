import { locationExits, navigationExitOpen, projectScene, routeBlocker } from "@astarion/engine";
import type { CanonEvent, EntityState, Navigation, Projection } from "@astarion/engine";
import { idSchema } from "@astarion/package-schema";
import type { KitConnection, SceneCondition } from "@astarion/package-schema";
import { z } from "zod";
import type {
  BrainContextRequest, ContextBundle, ContextTool, DmContextSystem, DmContextSystemFactory,
} from "./context-system.js";
import type { DmModel, Tool } from "./model.js";
import { observeTool, withModelRole } from "./observability.js";


type EntityMoved = Extract<CanonEvent, { type: "entity_moved" }>;

/** One connection walked in one direction, with whether canon meets its requirements now. */
export type MapLeg = {
  connectionId: string;
  kind: KitConnection["kind"];
  fromLocationId: string;
  toLocationId: string;
  hours: number;
  open: boolean;
  /** A passage the kit hides: the party only knows it once its requirements are met in play. */
  hidden?: true;
  requires?: SceneCondition[];
};

export type MapRoute = { locationIds: string[]; legs: MapLeg[]; hours: number };

/** Where a roaming entity stands relative to a route or to the party. */
export type EntitySighting = {
  entityId: string;
  name: string;
  locationId: string;
  where: "here" | "on_route" | "destination" | "adjacent";
  hidden?: true;
  movedAtSeq?: number;
};

export type RoutePlan =
  | { status: "here"; locationId: string; sightings: EntitySighting[] }
  | { status: "open"; route: MapRoute; sightings: EntitySighting[] }
  | { status: "blocked"; route: MapRoute; blockedBy: MapLeg[]; sightings: EntitySighting[] }
  | { status: "unreachable"; fromLocationId: string; toLocationId: string };

/** A change since the Game Master last looked that puts a roaming entity in the party's way. */
export type CartographerAlert = {
  kind: "entity_at_party" | "entity_approaching" | "crossed_paths" | "entity_on_route";
  entityId: string;
  name: string;
  locationId: string;
  seq: number;
  hidden?: true;
};

const DEFAULT_LEG_HOURS = 1;

const atlasOf = (state: Projection) => state.sceneWorld?.atlas;

/** The location the session's party stands in, if it has entered the map. */
export function partyLocationId(state: Projection, sessionId: string): string | undefined {
  const sceneId = state.sessions.get(sessionId)?.sceneId;
  return sceneId ? atlasOf(state)?.sceneLocation.get(sceneId) : undefined;
}

function legsFrom(state: Projection, locationId: string, sessionId?: string): MapLeg[] {
  return locationExits(state, locationId).map((exit) => {
    const { connection, toLocationId, open } = exit;
    return {
      connectionId: connection.id, kind: connection.kind, fromLocationId: locationId, toLocationId,
      hours: connection.travelHours ?? DEFAULT_LEG_HOURS,
      open: sessionId === undefined ? open : navigationExitOpen(state, sessionId, exit),
      ...(connection.hidden && { hidden: true as const }),
      ...(connection.requires?.length && { requires: connection.requires }),
    };
  });
}

/** Fastest route by travel hours (fewest legs on ties); `openOnly` skips connections whose requirements fail. */
export function findRoute(
  state: Projection, fromLocationId: string, toLocationId: string, { openOnly, sessionId }: { openOnly: boolean; sessionId?: string },
): MapRoute | undefined {
  const atlas = atlasOf(state);
  if (!atlas?.locations.has(fromLocationId) || !atlas.locations.has(toLocationId)) return undefined;
  const best = new Map<string, { hours: number; legs: MapLeg[] }>([[fromLocationId, { hours: 0, legs: [] }]]);
  const done = new Set<string>();
  for (;;) {
    let current: string | undefined;
    for (const [id, entry] of best) {
      if (done.has(id)) continue;
      const lead = current === undefined ? undefined : best.get(current)!;
      if (!lead || entry.hours < lead.hours || (entry.hours === lead.hours && entry.legs.length < lead.legs.length)) current = id;
    }
    if (current === undefined) return undefined;
    const { hours, legs } = best.get(current)!;
    if (current === toLocationId) {
      return { locationIds: [fromLocationId, ...legs.map(({ toLocationId: id }) => id)], legs, hours };
    }
    done.add(current);
    for (const leg of legsFrom(state, current, sessionId)) {
      if ((openOnly && !leg.open) || done.has(leg.toLocationId)) continue;
      const known = best.get(leg.toLocationId);
      const next = { hours: hours + leg.hours, legs: [...legs, leg] };
      if (!known || next.hours < known.hours || (next.hours === known.hours && next.legs.length < known.legs.length)) {
        best.set(leg.toLocationId, next);
      }
    }
  }
}

function sighting(entity: EntityState, where: EntitySighting["where"], locationId: string): EntitySighting {
  return {
    entityId: entity.definition.id, name: entity.definition.name, locationId, where,
    ...(entity.definition.hidden && { hidden: true as const }),
    ...(entity.movedBy && { movedAtSeq: entity.movedBy.seq }),
  };
}

const neighbours = (state: Projection, locationId: string) => new Set(legsFrom(state, locationId).map(({ toLocationId }) => toLocationId));

/** Roaming entities standing on a route (start, stops, destination) or one connection away from any of its locations. */
export function routeSightings(state: Projection, locationIds: readonly string[]): EntitySighting[] {
  const atlas = atlasOf(state);
  if (!atlas || !locationIds.length) return [];
  const [start] = locationIds;
  const destination = locationIds.at(-1)!;
  const onRoute = new Set(locationIds);
  const near = new Set(locationIds.flatMap((id) => [...neighbours(state, id)]).filter((id) => !onRoute.has(id)));
  return [...atlas.entities.values()].flatMap((entity) => {
    const { locationId } = entity;
    if (locationId === start) return [sighting(entity, "here", locationId)];
    if (locationId === destination) return [sighting(entity, "destination", locationId)];
    if (onRoute.has(locationId)) return [sighting(entity, "on_route", locationId)];
    return near.has(locationId) ? [sighting(entity, "adjacent", locationId)] : [];
  });
}

/**
 * The route a party at `fromLocationId` would take to `toLocationId`: the fastest open one, or else the fastest
 * route with the legs whose requirements still fail, and every roaming entity it would meet or pass near.
 */
export function planRoute(state: Projection, fromLocationId: string, toLocationId: string): RoutePlan {
  if (fromLocationId === toLocationId) {
    return { status: "here", locationId: fromLocationId, sightings: routeSightings(state, [fromLocationId]) };
  }
  const open = findRoute(state, fromLocationId, toLocationId, { openOnly: true });
  if (open) return { status: "open", route: open, sightings: routeSightings(state, open.locationIds) };
  const any = findRoute(state, fromLocationId, toLocationId, { openOnly: false });
  if (!any) return { status: "unreachable", fromLocationId, toLocationId };
  return {
    status: "blocked", route: any, blockedBy: any.legs.filter(({ open: legOpen }) => !legOpen),
    sightings: routeSightings(state, any.locationIds),
  };
}

/** The route behind a scene exit the party could take, from its scene's location to the destination scene's location. */
export function planSceneRoute(state: Projection, sessionId: string, routeId: string): RoutePlan | { error: string } {
  const world = state.sceneWorld;
  const route = world?.topology.routes.find(({ id }) => id === routeId);
  if (!world || !route) return { error: `Ruta desconocida: ${routeId}` };
  const from = partyLocationId(state, sessionId);
  const to = world.atlas.sceneLocation.get(route.to);
  if (!from || !to) return { error: `La ruta ${routeId} no une locaciones del mapa.` };
  if (world.atlas.sceneLocation.get(route.from) !== from) return { error: `La ruta ${routeId} no sale de la locación del grupo.` };
  const blocker = routeBlocker(world, sessionId, route);
  if (blocker) return { error: `La salida ${routeId} no está abierta: ${blocker}` };
  return planRoute(state, from, to);
}

/**
 * Hours the kit gives a trip through a scene exit: the legs of its committed navigation, or else the fastest way
 * between the two locations. Legs without `travelHours` add nothing, so a kit that sets no durations leaves the
 * trip's time to the Game Master's plan.
 */
export function tripHours(state: Projection, sessionId: string,
  { sceneId, routeId, navigation }: { sceneId: string; routeId: string; navigation?: Navigation }): number {
  const atlas = atlasOf(state);
  const route = state.sceneWorld?.topology.routes.find(({ id }) => id === routeId);
  const from = atlas?.sceneLocation.get(sceneId);
  const to = route && atlas?.sceneLocation.get(route.to);
  if (!atlas || !from || !to || from === to) return 0;
  const legs = navigation ? traveledLegs(atlas.connections, from, to, navigation)
    : (findRoute(state, from, to, { openOnly: true, sessionId }) ?? findRoute(state, from, to, { openOnly: false }))?.legs ?? [];
  return legs.reduce((hours, { connectionId }) =>
    hours + (atlas.connections.find(({ id }) => id === connectionId)?.travelHours ?? 0), 0);
}

/** Brain-only map: where the party and every roaming entity stand, the exits from here, and every place's current scene. */
export function mapOverview(state: Projection, sessionId: string) {
  const atlas = atlasOf(state);
  if (!atlas) return { error: "Esta partida no tiene mapa." };
  const here = partyLocationId(state, sessionId);
  const leftBehind = [...state.sessions.get(sessionId)?.leftBehind ?? []].flatMap(([heroId, sceneId]) => {
    const locationId = atlas.sceneLocation.get(sceneId);
    return locationId ? [{ heroId, locationId }] : [];
  });
  return {
    party: { ...(here && { locationId: here }), ...(leftBehind.length && { leftBehind }) },
    exits: here ? legsFrom(state, here) : [],
    entities: [...atlas.entities.values()].map((entity) => {
      const route = here ? findRoute(state, here, entity.locationId, { openOnly: false }) : undefined;
      return {
        ...sighting(entity, entity.locationId === here ? "here" : "adjacent", entity.locationId),
        ...(route && { hoursAway: route.hours, legsAway: route.legs.length }),
      };
    }).map(({ where, ...entity }) => entity),
    locations: [...atlas.locations.values()].map(({ definition, currentSceneId }) => ({
      id: definition.id, name: definition.name, regionId: definition.regionId, currentSceneId,
    })),
  };
}

/** When the party reached its current location; scene changes there do not count as arriving. */
function partyArrivalSeq(state: Projection, sessionId: string): number {
  const world = state.sceneWorld!;
  const visits = world.visits.get(sessionId) ?? [];
  const locationOf = (index: number) => world.atlas.sceneLocation.get(visits[index]!.sceneId);
  let first = visits.length - 1;
  while (first > 0 && locationOf(first - 1) === locationOf(first)) first--;
  return visits[first]?.entered.seq ?? 0;
}

const isEntityMove = (event: CanonEvent): event is EntityMoved => event.type === "entity_moved";

type TraveledLeg = { from: string; to: string; connectionId?: string };

function traveledLegs(connections: readonly KitConnection[], from: string, to: string, navigation?: Navigation): TraveledLeg[] {
  if (!navigation) return from === to ? [] : [{ from, to }];
  const legs: TraveledLeg[] = [];
  let at = from;
  for (const connectionId of navigation.connectionIds) {
    const connection = connections.find(({ id }) => id === connectionId);
    if (!connection) return [];
    const [start, end] = connection.between;
    const next = at === start ? end : at === end && !connection.oneWay ? start : undefined;
    if (!next) return [];
    legs.push({ from: at, to: next, connectionId });
    at = next;
  }
  return at === to ? legs : [];
}

/**
 * What changed after `sinceSeq` that puts a roaming entity in the party's way: an entity now standing where the
 * party is, one met at a stop along its route, one that moved next to the party, or one that took the same
 * connection the opposite way. With no `sinceSeq` every current one is new.
 */
export function cartographerAlerts(
  state: Projection, events: readonly CanonEvent[], sessionId: string, sinceSeq?: number,
): CartographerAlert[] {
  const atlas = atlasOf(state);
  const here = partyLocationId(state, sessionId);
  if (!atlas || !here || !atlas.entities.size) return [];
  const recent = sinceSeq === undefined ? [] : events.filter(({ seq }) => seq > sinceSeq);
  const partyArrivedAt = partyArrivalSeq(state, sessionId);
  const fresh = (seq: number) => sinceSeq === undefined || seq > sinceSeq;
  const near = neighbours(state, here);
  const alerts: CartographerAlert[] = [];
  const raise = (kind: CartographerAlert["kind"], entity: EntityState, seq: number, locationId = entity.locationId) => alerts.push({
    kind, entityId: entity.definition.id, name: entity.definition.name, locationId, seq,
    ...(entity.definition.hidden && { hidden: true as const }),
  });

  const trips = recent.flatMap((event) => {
    if (event.type !== "scene_traveled" || event.sessionId !== sessionId) return [];
    const route = state.sceneWorld!.topology.routes.find(({ id }) => id === event.payload.routeId);
    const from = atlas.sceneLocation.get(event.payload.sceneId);
    const to = route && atlas.sceneLocation.get(route.to);
    return from && to ? [{ seq: event.seq, legs: traveledLegs(atlas.connections, from, to, event.payload.navigation) }] : [];
  });
  const moves = recent.filter(isEntityMove).map((event) => {
    const { fromLocationId, toLocationId, cause } = event.payload;
    return { event, legs: traveledLegs(atlas.connections, fromLocationId, toLocationId,
      cause.kind === "proposal" ? cause.navigation : undefined) };
  });

  for (const entity of atlas.entities.values()) {
    const movedAt = entity.movedBy?.seq ?? 0;
    const entityMoves = moves.filter(({ event }) => event.payload.entityId === entity.definition.id);
    const crossing = entityMoves.find(({ event, legs }) => trips.some(({ seq, legs: partyLegs }) =>
      event.seq < seq && legs.some((patrol) => partyLegs.some((party) =>
        patrol.from === party.to && patrol.to === party.from
        && (!patrol.connectionId || !party.connectionId || patrol.connectionId === party.connectionId)))));
    let encounter: { locationId: string; seq: number } | undefined;
    for (const trip of trips) {
      const nextMove = entityMoves.find(({ event }) => event.seq > trip.seq)?.event;
      const locationId = nextMove?.payload.fromLocationId ?? entity.locationId;
      if (trip.legs.some(({ to }) => to === locationId)) encounter = { locationId, seq: trip.seq };
    }
    if (entity.locationId === here && (fresh(movedAt) || fresh(partyArrivedAt))) {
      raise("entity_at_party", entity, Math.max(movedAt, partyArrivedAt));
    } else if (crossing) {
      raise("crossed_paths", entity, crossing.event.seq);
    } else if (encounter) {
      raise("entity_on_route", entity, encounter.seq, encounter.locationId);
    } else if (near.has(entity.locationId) && fresh(movedAt) && movedAt > 0) {
      raise("entity_approaching", entity, movedAt);
    }
  }
  return alerts.sort((a, b) => a.seq - b.seq);
}

const ALERT_TEXT: Record<CartographerAlert["kind"], (alert: CartographerAlert) => string> = {
  entity_at_party: ({ name, locationId }) => `${name} está en ${locationId}, donde está el grupo.`,
  entity_approaching: ({ name, locationId }) => `${name} se movió a ${locationId}, a un tramo del grupo.`,
  crossed_paths: ({ name, locationId }) => `${name} se cruzó con el grupo en el camino y ahora está en ${locationId}.`,
  entity_on_route: ({ name, locationId }) => `El grupo encontró a ${name} en ${locationId} durante el viaje.`,
};

export function alertText(alert: CartographerAlert): string {
  return `${ALERT_TEXT[alert.kind](alert)}${alert.hidden ? " (la mesa no sabe que existe)" : ""}`;
}

const jsonSchema = (schema: z.ZodType) => {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(schema, { target: "draft-7", io: "input" });
  return parameters;
};

const routeArgs = z.strictObject({
  toLocationId: z.string().min(1).optional().describe("Locación de destino."),
  routeId: z.string().min(1).optional().describe("O una salida de reachableExits que el grupo quiere tomar."),
}).refine(({ toLocationId, routeId }) => Boolean(toLocationId) !== Boolean(routeId), "Indicá toLocationId o routeId, no ambos.");
const navigateArgs = z.strictObject({
  toLocationId: idSchema.optional().describe("Locación de destino."),
  routeId: idSchema.optional().describe("Salida de reachableExits elegida por el grupo, en vez de toLocationId."),
  entityId: idSchema.optional().describe("Entidad errante que se mueve. Omitilo para el grupo."),
}).refine(({ toLocationId, routeId, entityId }) => Boolean(toLocationId) !== Boolean(routeId) && !(routeId && entityId),
  "Indicá toLocationId o, solo para el grupo, routeId.");

function proposeNavigation(state: Projection, sessionId: string, args: z.infer<typeof navigateArgs>) {
  const { entityId, routeId } = args;
  const world = state.sceneWorld;
  if (!world) return { error: "Locación de destino desconocida." };
  const exits = entityId ? [] : projectScene(state, sessionId)?.reachableExits.filter((route) => !routeBlocker(world, sessionId, route)) ?? [];
  const chosen = routeId ? exits.find(({ id }) => id === routeId) : undefined;
  if (routeId && !chosen) return { error: "No hay una salida de escena habilitada con ese id." };
  const toLocationId = chosen ? world.atlas.sceneLocation.get(chosen.to) : args.toLocationId;
  if (!toLocationId || !world.atlas.locations.has(toLocationId)) return { error: "Locación de destino desconocida." };
  const fromLocationId = entityId ? world.atlas.entities.get(entityId)?.locationId : partyLocationId(state, sessionId);
  if (!fromLocationId) return { error: entityId ? "Entidad errante desconocida." : "El grupo todavía no está en el mapa." };
  if (fromLocationId === toLocationId) return { error: "Ya está en esa locación." };
  if (!entityId && state.sessions.get(sessionId)?.combat) return { error: "El grupo no puede viajar durante un combate." };
  const path = findRoute(state, fromLocationId, toLocationId, { openOnly: true, sessionId });
  if (!path) return { error: "No hay un camino abierto al destino." };
  const navigation = { fromLocationId, connectionIds: path.legs.map(({ connectionId }) => connectionId) };
  if (entityId) return { entityMove: { entityId, locationId: toLocationId, navigation } };

  const candidates = chosen ? [chosen] : exits.filter((route) => world.atlas.sceneLocation.get(route.to) === toLocationId);
  if (candidates.length > 1) {
    return { error: "Hay más de una salida habilitada; indicá la routeId que eligió el grupo.", routeIds: candidates.map(({ id }) => id) };
  }
  if (!candidates.length) return { error: "No hay una salida de escena habilitada a ese destino." };
  return { travel: { kind: "travel", routeId: candidates[0].id, navigation } };
}

const askArgs = z.strictObject({
  question: z.string().trim().min(1).max(300).describe("La pregunta sobre el mapa, en tus palabras."),
});
const answerSchema = z.strictObject({
  answer: z.string().trim().min(1).max(600).describe("Respuesta breve para el Game Master, solo con hechos del mapa recibido."),
  locationIds: z.array(z.string()).max(8).describe("ids de las locaciones que la respuesta menciona."),
  entityIds: z.array(z.string()).max(8).describe("ids de las entidades que la respuesta menciona."),
});

const ANSWER_TOOL: Tool = {
  name: "submit_map_answer",
  description: "Entregá la respuesta del Cartographer al Game Master.",
  parameters: jsonSchema(answerSchema),
};

export const CARTOGRAPHER_SYSTEM = `Sos el Cartographer de una mesa de rol: conocés el mapa, sus pasajes ocultos y dónde está cada criatura que se mueve por él. Respondés al Game Master, nunca a los jugadores.
- Usá solo los hechos del mapa que recibís (rutas, horas, tramos cerrados y sus requisitos, entidades y avistamientos). No inventes lugares, pasajes ni posiciones.
- Decí primero lo que cambia la decisión del Game Master: si la ruta está cerrada y qué falta, si cruza o termina donde hay una entidad, cuánto tarda.
- Marcá como secreto todo pasaje hidden o entidad hidden: el Game Master no debe nombrarlos ante la mesa hasta que la ficción los revele.
- Dos o tres frases, en castellano rioplatense. Listá en locationIds y entityIds los ids que mencionás.`;

export const CARTOGRAPHER_ADDENDUM = `Cartographer: conoce el mapa completo, los pasajes ocultos y dónde está cada entidad errante; es solo para vos, nunca para la mesa.
- map_overview: dónde está el grupo, las salidas desde acá (open, hidden, requires) y a cuántas horas está cada entidad.
- map_route: antes de proponer un travel, consultá la ruta a una locación o por una routeId: si está abierta, qué tramo falta y qué entidades encontraría o pasaría cerca. Si cruza una entidad, decidí vos cómo reacciona el mundo.
- navigate: propone mover al grupo o a una entidad errante por el mapa. Si el grupo eligió una salida, usá su routeId en vez de toLocationId. Copiá travel en el intent de viaje que corresponda a la declaración del jugador, o entityMove en entityMoves con un reason breve. No mueve nada por sí solo; el motor valida al confirmar el plan. No copies los datos del mapa al narrador.
- ask_cartographer: preguntas libres sobre el mapa; responde con hechos, no narra.
Un pasaje o una entidad hidden no se nombra ante la mesa hasta que la ficción lo revele.`;

/** The Cartographer's Brain tools for one planning request: deterministic graph queries plus a model that phrases answers. */
export function cartographerTools(model: Pick<DmModel, "generate">, request: Pick<BrainContextRequest, "state" | "sessionId" | "turn">): ContextTool[] {
  const { state, sessionId } = request;
  const traced = (name: string, args: unknown, run: () => Promise<object> | object) =>
    withModelRole("cartographer", () => observeTool({ id: `cartographer-${name}-${request.turn}`, name: `cartographer.${name}`, args }, run));
  return [
    {
      tool: { name: "map_overview", description: "Dónde está el grupo, sus salidas, cada entidad errante y la escena actual de cada locación.", parameters: { type: "object", additionalProperties: false, properties: {} } },
      execute: (args) => traced("overview", args, () => mapOverview(state, sessionId)),
    },
    {
      tool: { name: "map_route", description: "Valida una ruta del grupo y avisa qué entidades cruza o pasa cerca.", parameters: jsonSchema(routeArgs) },
      execute: (args) => traced("route", args, () => {
        const parsed = routeArgs.safeParse(args);
        if (!parsed.success) return { error: z.prettifyError(parsed.error) };
        const { toLocationId, routeId } = parsed.data;
        if (routeId) return planSceneRoute(state, sessionId, routeId);
        const from = partyLocationId(state, sessionId);
        if (!from) return { error: "El grupo todavía no está en el mapa." };
        if (!state.sceneWorld?.atlas.locations.has(toLocationId!)) return { error: `Locación desconocida: ${toLocationId}` };
        return planRoute(state, from, toLocationId!);
      }),
    },
    {
      tool: { name: "navigate", description: "Propone mover al grupo o a una entidad errante a una locación por un camino abierto. No cambia canon.", parameters: jsonSchema(navigateArgs) },
      execute: (args) => traced("navigate", args, () => {
        const parsed = navigateArgs.safeParse(args);
        return parsed.success ? proposeNavigation(state, sessionId, parsed.data) : { error: z.prettifyError(parsed.error) };
      }),
    },
    {
      tool: { name: "ask_cartographer", description: "Pregunta libre al Cartographer sobre el mapa; responde con hechos para vos.", parameters: jsonSchema(askArgs) },
      execute: (args) => traced("ask", args, async () => {
        const parsed = askArgs.safeParse(args);
        if (!parsed.success) return { error: z.prettifyError(parsed.error) };
        const overview = mapOverview(state, sessionId);
        if ("error" in overview) return overview;
        const from = overview.party.locationId;
        const routes = from ? overview.locations.filter(({ id }) => id !== from).map(({ id }) => ({ to: id, ...planRoute(state, from, id) })) : [];
        const brief = { question: parsed.data.question, map: overview, routes };
        const reply = await model.generate(CARTOGRAPHER_SYSTEM, [{ role: "user", text: JSON.stringify(brief) }], [ANSWER_TOOL]);
        const call = reply.calls?.find(({ name }) => name === ANSWER_TOOL.name);
        const answer = answerSchema.safeParse(call?.args);
        if (!answer.success) return { error: "El Cartographer no entregó una respuesta." };
        const knownLocations = new Set(overview.locations.map(({ id }) => id));
        const knownEntities = new Set(overview.entities.map(({ entityId }) => entityId));
        const unknown = [
          ...answer.data.locationIds.filter((id) => !knownLocations.has(id)),
          ...answer.data.entityIds.filter((id) => !knownEntities.has(id)),
        ];
        if (unknown.length) return { error: `El Cartographer citó ids que no están en el mapa: ${unknown.join(", ")}` };
        return answer.data;
      }),
    },
  ];
}

/**
 * Adds the Cartographer to any context system's Brain bundle: map tools, and alerts for roaming entities that
 * reached the party, moved next to it or crossed its path since the Brain's previous turn. The narrator never sees it.
 */
export function withCartographer(createBase: DmContextSystemFactory): DmContextSystemFactory {
  return (init) => {
    const base = createBase(init);
    let seen: { turn: number; sinceSeq: number | undefined; seq: number } | undefined;
    const system: DmContextSystem = {
      id: `${base.id}+cartographer`,
      async buildBrainContext(request): Promise<ContextBundle> {
        const bundle = await base.buildBrainContext(request);
        if (!request.state.sceneWorld) return bundle;
        const sinceSeq = seen?.turn === request.turn ? seen.sinceSeq : seen?.seq;
        seen = { turn: request.turn, sinceSeq, seq: request.state.seq };
        const alerts = withModelRole("cartographer", () => observeTool(
          { id: `cartographer-alerts-${request.turn}`, name: "cartographer.alerts", args: { sinceSeq: sinceSeq ?? null } },
          () => cartographerAlerts(request.state, request.events, request.sessionId, sinceSeq),
        ));
        const alertLines = alerts.length
          ? `\nAlertas del Cartographer desde tu último turno:\n${alerts.map((alert) => `- ${alertText(alert)}`).join("\n")}`
          : "";
        return {
          ...bundle,
          systemAddendum: [bundle.systemAddendum, `${CARTOGRAPHER_ADDENDUM}${alertLines}`].filter(Boolean).join("\n\n"),
          tools: [...bundle.tools ?? [], ...cartographerTools(init.model, request)],
          maxToolRounds: Math.max(bundle.maxToolRounds ?? 0, 3),
        };
      },
      buildNarratorContext: (request) => base.buildNarratorContext(request),
      ...(base.chimeInCues && { chimeInCues: (request) => base.chimeInCues!(request) }),
      ...(base.onTurnEnd && { onTurnEnd: (request) => base.onTurnEnd!(request) }),
      ...(base.exportState && { exportState: () => base.exportState!() }),
      ...(base.close && { close: () => base.close!() }),
    };
    return system;
  };
}
