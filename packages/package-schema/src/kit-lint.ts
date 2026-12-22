import type { CampaignPackageV2 } from "./kit.js";
import { locationGraph } from "./locations.js";
import type { SceneCondition } from "./locations.js";
import { tableShapeIssues } from "./tables.js";

type Kit = CampaignPackageV2["kit"];
type Topology = Kit["topologies"][number];
type Route = Topology["routes"][number];
type Feature = Topology["scenes"][number]["features"][number];
const maxRouteStates = 10_000;

function reachableFeatureStates({ initialState, transitions = [] }: Feature): Set<string> {
  const outgoing = new Map<string, string[]>();
  for (const { from, to } of transitions) {
    const edges = outgoing.get(from) ?? [];
    edges.push(to);
    outgoing.set(from, edges);
  }
  const reachable = new Set([initialState]);
  for (const state of reachable) {
    for (const next of outgoing.get(state) ?? []) reachable.add(next);
  }
  return reachable;
}

function trace(topology: Topology, routes: Route[]) {
  const usedAsPrerequisites = new Set(routes.flatMap((route) => route.requires));
  // A location's current scene can change, so a route reaches whichever of its destination's sibling scenes is current,
  // and a kit trigger can move a party already there into the trigger's scene.
  const { sceneLocation, sceneTriggers } = locationGraph(topology);
  const siblings = (sceneId: string) => {
    const locationId = sceneLocation.get(sceneId);
    return topology.scenes.filter((scene) => scene.id === sceneId || (locationId && sceneLocation.get(scene.id) === locationId))
      .map(({ id }) => id);
  };
  const outgoing = new Map<string, { id: string; to: string; requires: string[] }[]>();
  const connect = (from: string, edge: { id: string; to: string; requires: string[] }) => {
    const edges = outgoing.get(from) ?? [];
    edges.push(edge);
    outgoing.set(from, edges);
  };
  for (const route of routes) {
    for (const to of siblings(route.to)) connect(route.from, { id: route.id, to, requires: route.requires });
  }
  for (const { id, setScene } of sceneTriggers) {
    for (const from of siblings(setScene.sceneId)) {
      if (from !== setScene.sceneId) connect(from, { id: `trigger:${id}`, to: setScene.sceneId, requires: [] });
    }
  }
  const key = (sceneId: string, used: string[]) => JSON.stringify([sceneId, used]);
  const entry = key(topology.entrySceneId, []);
  const states = new Map([[entry, { sceneId: topology.entrySceneId, used: [] as string[] }]]);
  const incoming = new Map<string, { previous: string; routeId: string }[]>();
  const endings = new Set(topology.scenes.filter((scene) => scene.terminal).map((scene) => scene.id));
  const pending: string[] = [];
  const reachedScenes = new Set<string>();
  // Keep the prerequisites earned on this walk, not the union of mutually exclusive branches.
  for (const [current, { sceneId, used }] of states) {
    reachedScenes.add(sceneId);
    if (endings.has(sceneId) || (topology.openEnded && sceneId === topology.entrySceneId)) pending.push(current);
    if (endings.has(sceneId)) continue;
    for (const route of outgoing.get(sceneId) ?? []) {
      if (!route.requires.every((id) => used.includes(id))) continue;
      const nextUsed = usedAsPrerequisites.has(route.id) && !used.includes(route.id) ? [...used, route.id].sort() : used;
      const next = key(route.to, nextUsed);
      if (!states.has(next)) {
        if (states.size === maxRouteStates) return undefined;
        states.set(next, { sceneId: route.to, used: nextUsed });
      }
      const edges = incoming.get(next) ?? [];
      edges.push({ previous: current, routeId: route.id });
      incoming.set(next, edges);
    }
  }
  const playableRoutes = new Set<string>();
  const visited = new Set<string>();
  while (pending.length) {
    const current = pending.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const { previous, routeId } of incoming.get(current) ?? []) {
      playableRoutes.add(routeId);
      pending.push(previous);
    }
  }
  const strandedScenes = new Set<string>();
  for (const [state, { sceneId }] of states) {
    if (!visited.has(state)) strandedScenes.add(sceneId);
  }
  return { reachedScenes, strandedScenes, playableRoutes };
}

export function lintAdventureKit(kit: Kit): string[] {
  const issues: string[] = [];
  function index<T extends { id: string }>(items: T[], kind: string): Map<string, T> {
    const byId = new Map<string, T>();
    for (const item of items) {
      if (byId.has(item.id)) issues.push(`Duplicate ${kind}: ${item.id}`);
      byId.set(item.id, item);
    }
    return byId;
  }
  function reference<T>(items: ReadonlyMap<string, T> | ReadonlySet<string>, id: string, owner: string, kind: string): boolean {
    if (items.has(id)) return true;
    issues.push(`${owner} references unknown ${kind} ${id}`);
    return false;
  }
  const regions = index(kit.regions, "region");
  const npcs = index(kit.npcs, "NPC");
  const offers = new Map(kit.npcs.map((npc) => [npc.id, index(npc.offers, `offer in NPC ${npc.id}`)]));
  for (const npc of kit.npcs) index(npc.answers ?? [], `answer in NPC ${npc.id}`);
  const lootNames = new Map<string, string>();
  for (const npc of kit.npcs) {
    const loot = npc.loot ?? [];
    if (loot.filter(({ kind }) => kind === "coins").length > 1) issues.push(`NPC ${npc.id} loot lists coins more than once`);
    for (const [label, item] of [
      ...[...index(loot.filter((entry) => entry.kind === "item"), `loot item in NPC ${npc.id}`).values()].map((entry) => ["Loot item", entry] as const),
      ...[...index(npc.wares ?? [], `ware in NPC ${npc.id}`).values()].map((entry) => ["Ware", entry] as const),
    ]) {
      const name = lootNames.get(item.id) ?? item.name;
      if (name !== item.name) issues.push(`${label} ${item.id} in NPC ${npc.id} is named ${item.name}, elsewhere ${name}`);
      lootNames.set(item.id, name);
    }
  }
  const clues = index(kit.clues, "clue");
  const topologies = index(kit.topologies, "topology");
  const scenesByTopology = new Map(kit.topologies.map((topology) => [topology.id, index(topology.scenes,
    `scene in topology ${topology.id}`)]));
  const featuresByTopology = new Map([...scenesByTopology].map(([topologyId, scenes]) => [topologyId,
    new Map([...scenes.values()].map((scene) => [scene.id, index(scene.features, `Feature in scene ${scene.id}`)]))]));
  for (const npc of kit.npcs) {
    for (const { id, afterFeature } of npc.answers ?? []) {
      if (afterFeature && !kit.topologies.some(({ scenes }) => scenes.some((scene) => scene.npcIds.includes(npc.id)
        && scene.features.some((feature) => feature.id === afterFeature.featureId && feature.states.includes(afterFeature.state))))) {
        issues.push(`Answer ${id} in NPC ${npc.id} has no matching local Feature state ${afterFeature.featureId}/${afterFeature.state}`);
      }
    }
  }
  const objectives = index(kit.objectives, "objective");
  for (const objective of objectives.values()) reference(topologies, objective.topologyId, `Objective ${objective.id}`, "topology");
  for (const boss of index(kit.bosses, "boss").values()) reference(npcs, boss.npcId, `Boss ${boss.id}`, "NPC");
  for (const palette of index(kit.palettes, "palette").values()) {
    reference(regions, palette.regionId, `Palette ${palette.id}`, "region");
  }
  const complications = index(kit.complications, "complication");
  for (const complication of complications.values()) {
    const owner = `Complication ${complication.id}`;
    if (reference(topologies, complication.topologyId, owner, "topology")) {
      reference(scenesByTopology.get(complication.topologyId)!, complication.sceneId, owner, "scene");
    }
  }
  for (const twist of index(kit.twists, "twist").values()) {
    const owner = `Twist ${twist.id}`;
    reference(topologies, twist.topologyId, owner, "topology");
    if (reference(clues, twist.clueId, owner, "clue")
      && !clues.get(twist.clueId)!.discoveries.some(({ topologyId }) => topologyId === twist.topologyId)) {
      issues.push(`${owner} has no discovery of clue ${twist.clueId} in topology ${twist.topologyId}`);
    }
  }
  for (const clue of clues.values()) {
    const owner = `Clue ${clue.id}`;
    if (clue.prop) {
      const { holderNpcId, releases } = clue.prop;
      const holderExists = reference(npcs, holderNpcId, owner, "prop holder NPC");
      for (const { topologyId, sceneId } of releases) {
        if (reference(topologies, topologyId, owner, "topology")) {
          const scenes = scenesByTopology.get(topologyId)!;
          reference(scenes, sceneId, owner, "prop release scene");
          if (!clue.discoveries.some((discovery) => discovery.topologyId === topologyId)) {
            issues.push(`${owner} has no discovery in prop release topology ${topologyId}`);
          }
          if (holderExists && ![...scenes.values()].some((scene) => scene.npcIds.includes(holderNpcId))) {
            issues.push(`${owner} prop holder NPC ${holderNpcId} is not present in topology ${topologyId}`);
          }
        }
      }
    }
    for (const discovery of clue.discoveries) {
      if (!reference(topologies, discovery.topologyId, owner, "topology")) continue;
      const scenes = scenesByTopology.get(discovery.topologyId)!;
      if (!reference(scenes, discovery.sceneId, owner, "scene")) continue;
      const scene = scenes.get(discovery.sceneId)!;
      const features = featuresByTopology.get(discovery.topologyId)!.get(scene.id)!;
      if (discovery.method === "ask") {
        reference(new Set(scene.npcIds), discovery.npcId, owner, `NPC in scene ${scene.id}:`);
        const gate = discovery.gate;
        if (gate && reference(features, gate.featureId, owner, "reveal gate Feature")) {
          const feature = features.get(gate.featureId)!;
          if (!feature.states.includes(gate.state)) {
            issues.push(`${owner} references unknown reveal gate state ${gate.state} for Feature ${gate.featureId}`);
          } else if (!reachableFeatureStates(feature).has(gate.state)) {
            issues.push(`${owner} references unreachable reveal gate state ${gate.state} for Feature ${gate.featureId}`);
          }
        }
        const settledBy = discovery.settledBy;
        if (settledBy && reference(features, settledBy.featureId, owner, "settling Feature")
          && !features.get(settledBy.featureId)!.transitions?.some(({ id }) => id === settledBy.transitionId)) {
          issues.push(`${owner} references unknown settling transition ${settledBy.transitionId} for Feature ${settledBy.featureId}`);
        }
      } else {
        if (!features.has(discovery.featureId)) {
          issues.push(`${owner} references unknown Feature ${discovery.featureId} in scene ${scene.id}`);
        }
      }
    }
  }
  for (const topology of topologies.values()) {
    const { id, entrySceneId } = topology;
    const owner = `Topology ${id}`;
    const scenes = scenesByTopology.get(id)!;
    const features = featuresByTopology.get(id)!;
    const routes = index(topology.routes, `route in topology ${id}`);
    issues.push(...lintLocations(topology, kit));
    issues.push(...lintTables(topology), ...lintTriggers(topology, kit));
    const assetIds = new Set<string>();
    for (const place of [...topology.scenes, ...topology.locations ?? []]) {
      for (const { id } of place.assets ?? []) {
        if (assetIds.has(id)) issues.push(`Duplicate asset in topology ${topology.id}: ${id}`);
        assetIds.add(id);
      }
    }
    const jobRoutes = new Set<string>();
    for (const reward of index(topology.jobRewards ?? [], `job reward in topology ${id}`).values()) {
      const rewardOwner = `Job reward ${reward.id}`;
      for (const routeId of reward.routeIds) {
        if (jobRoutes.has(routeId)) issues.push(`Route ${routeId} is listed in more than one job reward or listed twice`);
        jobRoutes.add(routeId);
        if (!reference(routes, routeId, rewardOwner, "route")) continue;
        const route = routes.get(routeId)!;
        if (!route.crossing || !scenes.get(route.to)?.npcIds.includes(reward.npcId)) {
          issues.push(`${rewardOwner} needs a proof crossing on route ${routeId} and its NPC ${reward.npcId} at the destination`);
        }
        if (route.method === "combat" && route.npcId === reward.npcId) {
          issues.push(`${rewardOwner} cannot use route ${routeId} to defeat its payer ${reward.npcId}`);
        }
      }
    }
    reference(scenes, entrySceneId, owner, "entry scene");
    for (const scene of scenes.values()) {
      reference(regions, scene.regionId, `Scene ${scene.id}`, "region");
      for (const npcId of scene.npcIds) reference(npcs, npcId, `Scene ${scene.id}`, "NPC");
      if (scene.resolutionRouteId) {
        const route = routes.get(scene.resolutionRouteId);
        if (route?.from !== scene.id || (!scenes.get(route.to)?.terminal && !jobRoutes.has(route.id))) {
          issues.push(`Scene ${scene.id} needs a local resolution route ${scene.resolutionRouteId} to a terminal scene or job reward`);
        }
      }
      const clocks = index(scene.clocks ?? [], `clock in scene ${scene.id}`);
      for (const clock of clocks.values()) {
        const complication = complications.get(clock.onFillComplicationId);
        if (complication?.topologyId !== id || complication.sceneId !== scene.id) {
          issues.push(`Clock ${clock.id} needs a complication in scene ${scene.id} of topology ${id}: ${clock.onFillComplicationId}`);
        }
      }
      for (const move of index(scene.pressureMoves ?? [], `pressure move in scene ${scene.id}`).values()) {
        if (move.kind === "advance_clock") reference(clocks, move.clockId, `Pressure move ${move.id}`, "clock");
      }
      for (const feature of features.get(scene.id)!.values()) {
        if (feature.passageTo && (!scenes.has(feature.passageTo)
          || !topology.routes.some(({ from, to }) => from === scene.id && to === feature.passageTo))) {
          issues.push(`Feature ${feature.id} needs a route from ${scene.id} to its passage destination ${feature.passageTo}`);
        }
        const states = new Set(feature.states);
        if (states.size !== feature.states.length) issues.push(`Duplicate state in Feature ${feature.id}`);
        reference(states, feature.initialState, `Feature ${feature.id}`, "initial state");
        for (const transition of index(feature.transitions ?? [], `transition in Feature ${feature.id}`).values()) {
          reference(states, transition.from, `Transition ${transition.id}`, "source state");
          reference(states, transition.to, `Transition ${transition.id}`, "destination state");
        }
      }
      for (const check of index(scene.checks ?? [], `check in scene ${scene.id}`).values()) {
        const label = `Check ${check.id} in scene ${scene.id}`;
        if (check.requiresReach && (check.target.type !== "feature"
          || features.get(scene.id)!.get(check.target.featureId)?.zone === undefined)) {
          issues.push(`${label} requires reach but does not target a positioned Feature`);
        }
        const edges = [...check.success, ...check.failure, ...check.natural20, ...check.natural1];
        for (const edge of [undefined, ...edges]) {
          const ref = edge ?? check.target;
          switch (ref.type) {
            case "feature": {
              const feature = features.get(scene.id)!.get(ref.featureId);
              if (!feature) issues.push(`${label} references unknown Feature ${ref.featureId}`);
              else if (edge?.type === "feature") {
                const transition = feature.transitions?.find(({ id, from, to }) => id === edge.transitionId && from !== to);
                if (!transition) {
                  issues.push(`${label} references unknown or trivial transition ${edge.transitionId} on Feature ${ref.featureId}`);
                } else if (check.observation && !transition.observation) {
                  issues.push(`${label} is observational and cannot perform transition ${edge.transitionId} on Feature ${ref.featureId}`);
                }
              }
              break;
            }
            case "clock":
              reference(clocks, ref.clockId, label, "clock");
              break;
            case "npc":
              reference(new Set(scene.npcIds), ref.npcId, label, "local NPC");
              if (edge?.type === "npc" && edge.from === edge.disposition) issues.push(`${label} has a trivial disposition edge`);
              break;
            case "clue": {
              const found = clues.get(ref.clueId)?.discoveries.some((route) => route.topologyId === id
                && route.sceneId === scene.id && (edge?.type !== "clue" || (route.method === edge.method
                  && (route.method === "ask" ? route.npcId : route.featureId) === edge.sourceId)));
              if (!found) issues.push(`${label} references a clue without a matching local discovery: ${ref.clueId}`);
              break;
            }
          }
        }
        const outcomes = {
          success: check.success,
          failure: check.failure,
          natural20: [...check.success, ...check.natural20],
          natural1: [...check.failure, ...check.natural1],
        };
        for (const [outcome, effects] of Object.entries(outcomes)) {
          const totals = new Map<string, number>();
          for (const effect of effects) {
            if (effect.type === "clock") {
              totals.set(effect.clockId, (totals.get(effect.clockId) ?? 0) + effect.amount);
            }
          }
          for (const [clockId, total] of totals) {
            const clock = clocks.get(clockId);
            if (clock && total > clock.segments) {
              issues.push(`${label} outcome ${outcome} advances clock ${clockId} by ${total}, exceeding its ${clock.segments} segments`);
            }
          }
        }
      }
    }
    const usable: Route[] = [];
    for (const route of routes.values()) {
      const routeOwner = `Route ${route.id}`;
      const from = reference(scenes, route.from, routeOwner, "source scene");
      const to = reference(scenes, route.to, routeOwner, "destination scene");
      for (const prerequisite of route.requires) reference(routes, prerequisite, routeOwner, "prerequisite route");
      if (!from || !to) continue;
      const scene = scenes.get(route.from)!;
      if (scene.terminal) issues.push(`Terminal scene ${scene.id} in topology ${id} has exits`);
      const issueCount = issues.length;
      if (route.method === "combat" || route.method === "social") {
        reference(new Set(scene.npcIds), route.npcId, routeOwner, `NPC in scene ${scene.id}:`);
      }
      if (route.method === "social" && offers.has(route.npcId)) {
        reference(offers.get(route.npcId)!, route.offerId, routeOwner, `offer for NPC ${route.npcId}:`);
      }
      if (route.method === "stealth") reference(features.get(scene.id)!, route.featureId, routeOwner, "Feature");
      if (route.method === "investigation" && reference(clues, route.clueId, routeOwner, "clue")) {
        if (!clues.get(route.clueId)!.discoveries.some(({ topologyId, sceneId }) => topologyId === id && sceneId === scene.id)) {
          issues.push(`${routeOwner} has no discovery of clue ${route.clueId} in scene ${scene.id}`);
        }
      }
      if (issueCount === issues.length) usable.push(route);
    }
    const graph = trace(topology, usable);
    if (!graph) {
      issues.push(`${owner} exceeds the route analysis limit of ${maxRouteStates} states`);
      continue;
    }
    const { reachedScenes, strandedScenes, playableRoutes } = graph;
    for (const sceneId of scenes.keys()) {
      if (!reachedScenes.has(sceneId)) issues.push(`Unreachable scene ${sceneId} in topology ${id}`);
      else if (strandedScenes.has(sceneId)) issues.push(`Scene ${sceneId} has no path to ${topology.openEnded ? "the hub or an ending" : "an ending"} in topology ${id} for some arrivals`);
    }
    for (const route of usable) {
      if (route.method === "fail_forward" && !playableRoutes.has(route.id)) {
        issues.push(`Fail-forward route ${route.id} has no playable path in topology ${id}`);
      }
    }
    const localObjectives = [...objectives.values()].filter((objective) => objective.topologyId === id);
    if (!localObjectives.length) issues.push(`${owner} has no objectives`);
    for (const objective of localObjectives) {
      const objectiveOwner = `Objective ${objective.id}`;
      for (const req of objective.requires ?? []) {
        if (req.type === "clue" && reference(clues, req.clueId, objectiveOwner, "required clue")) {
          const clue = clues.get(req.clueId)!;
          const discoverable = clue.discoveries.some((discovery) =>
            discovery.topologyId === id && reachedScenes.has(discovery.sceneId)
            && (!req.sourceId || (discovery.method === "ask" ? discovery.npcId : discovery.featureId) === req.sourceId));
          const recipient = req.handoffToNpcId;
          if (recipient) {
            const handoff = clue.prop && req.sourceId === clue.prop.holderNpcId && recipient !== req.sourceId
              && reference(npcs, recipient, objectiveOwner, "handoff recipient")
              && topology.scenes.some(({ id: sceneId, npcIds }) => reachedScenes.has(sceneId) && npcIds.includes(recipient))
              && clue.prop.releases.some(({ topologyId, sceneId }) => topologyId === id && reachedScenes.has(sceneId));
            if (!handoff) issues.push(`${objectiveOwner} requires an invalid handoff of clue ${req.clueId} in topology ${id}`);
          } else if (!discoverable) {
            issues.push(`${objectiveOwner} requires clue ${req.clueId} with no reachable discovery in topology ${id}`);
          }
        }
      }
      const paths = objective.routeIds.flatMap((routeId) =>
        reference(routes, routeId, objectiveOwner, `route in topology ${id}:`) ? [routes.get(routeId)!] : []);
      if (objective.routePolicy === "any") {
        if (!paths.some(({ id }) => playableRoutes.has(id))) issues.push(`${objectiveOwner} needs a playable path`);
        continue;
      }
      const alternatives = new Set(objective.routeIds);
      const hasPath = (methods: Route["method"][], combatAllowed: boolean) => {
        const candidates = paths.filter((route) => methods.includes(route.method));
        if (!candidates.length) return false;
        const eligible = usable.filter((route) => {
          if (!combatAllowed && route.method === "combat") return false;
          return !alternatives.has(route.id) || methods.includes(route.method);
        });
        const playable = trace(topology, eligible)?.playableRoutes;
        return candidates.some((route) => playable?.has(route.id));
      };
      if (!hasPath(["combat"], true)) {
        issues.push(`${objectiveOwner} needs a playable combat path`);
      }
      if (!hasPath(["social"], false)) {
        issues.push(`${objectiveOwner} needs a playable social path without combat`);
      }
      if (!hasPath(["investigation", "stealth"], false)) {
        issues.push(`${objectiveOwner} needs a playable investigation or stealth path without combat`);
      }
    }
  }
  return issues;
}

function lintTables(topology: Topology): string[] {
  const issues: string[] = [];
  const locations = new Set(locationGraph(topology).locations.map(({ id }) => id));
  const scenes = new Set(topology.scenes.map(({ id }) => id));
  const entities = new Set((topology.entities ?? []).map(({ id }) => id));
  const seen = new Set<string>();
  for (const table of topology.tables ?? []) {
    if (seen.has(table.id)) issues.push(`Duplicate table in topology ${topology.id}: ${table.id}`);
    seen.add(table.id);
    issues.push(...tableShapeIssues(table));
    const { scope } = table;
    if (scope.kind === "location" && !locations.has(scope.locationId)) {
      issues.push(`Table ${table.id} is scoped to unknown location ${scope.locationId}`);
    }
    if (scope.kind === "scene" && !scenes.has(scope.sceneId)) issues.push(`Table ${table.id} is scoped to unknown scene ${scope.sceneId}`);
    for (const entry of table.entries) {
      if (entry.kind !== "move_entity") continue;
      if (!entities.has(entry.entityId)) issues.push(`Table ${table.id} moves unknown entity ${entry.entityId}`);
      if (!locations.has(entry.toLocationId)) issues.push(`Table ${table.id} moves ${entry.entityId} to unknown location ${entry.toLocationId}`);
    }
  }
  return issues;
}

function lintTriggers(topology: Topology, kit: Kit): string[] {
  const issues: string[] = [];
  const locations = new Set(locationGraph(topology).locations.map(({ id }) => id));
  const scenes = new Map(topology.scenes.map((scene) => [scene.id, scene]));
  const tables = new Set((topology.tables ?? []).map(({ id }) => id));
  const npcs = new Set(kit.npcs.map(({ id }) => id));
  const seen = new Set<string>();
  for (const { id, when, then } of topology.triggers ?? []) {
    if (seen.has(id)) issues.push(`Duplicate trigger in topology ${topology.id}: ${id}`);
    seen.add(id);
    if (when.on === "beat" && when.locationId && !locations.has(when.locationId)) issues.push(`Trigger ${id} counts beats at unknown location ${when.locationId}`);
    if ((when.on === "scene_entered" || when.on === "feature_transitioned") && !scenes.has(when.sceneId)) issues.push(`Trigger ${id} watches unknown scene ${when.sceneId}`);
    if (when.on === "feature_transitioned" && !scenes.get(when.sceneId)?.features.some((feature) => feature.id === when.featureId)) {
      issues.push(`Trigger ${id} watches unknown feature ${when.featureId}`);
    }
    if (when.on === "table_rolled" && !tables.has(when.tableId)) issues.push(`Trigger ${id} watches unknown table ${when.tableId}`);
    for (const action of then) {
      if (action.do === "roll_table" && !tables.has(action.tableId)) issues.push(`Trigger ${id} rolls unknown table ${action.tableId}`);
      if (action.do === "ambush" && !npcs.has(action.npcId)) issues.push(`Trigger ${id} ambushes with unknown NPC ${action.npcId}`);
    }
  }
  return issues;
}

function lintLocations(topology: Topology, kit: Kit): string[] {
  const issues: string[] = [];
  const owner = `Topology ${topology.id}`;
  const scenes = new Map(topology.scenes.map((scene) => [scene.id, scene]));
  const locations = new Map((topology.locations ?? []).map((location) => [location.id, location]));
  const mapLocations = new Set(locationGraph(topology).locations.map(({ id }) => id));
  const seenEntities = new Set<string>();
  for (const entity of topology.entities ?? []) {
    if (seenEntities.has(entity.id)) issues.push(`Duplicate entity in topology ${topology.id}: ${entity.id}`);
    seenEntities.add(entity.id);
    if (!mapLocations.has(entity.initialLocationId)) {
      issues.push(`Entity ${entity.id} starts at unknown location ${entity.initialLocationId}`);
    }
  }
  if (!locations.size) {
    if (topology.connections?.length || topology.sceneTriggers?.length) {
      issues.push(`${owner} declares connections or scene triggers without locations`);
    }
    for (const scene of topology.scenes) {
      if (scene.locationId) issues.push(`${owner} scene ${scene.id} names location ${scene.locationId} but the topology has no locations`);
    }
    return issues;
  }
  const duplicates = (items: readonly { id: string }[], kind: string) => {
    const seen = new Set<string>();
    for (const { id } of items) {
      if (seen.has(id)) issues.push(`Duplicate ${kind} in topology ${topology.id}: ${id}`);
      seen.add(id);
    }
  };
  duplicates(topology.locations!, "location");
  duplicates(topology.connections ?? [], "connection");
  duplicates(topology.sceneTriggers ?? [], "scene trigger");
  const regions = new Set(kit.regions.map(({ id }) => id));
  for (const scene of topology.scenes) {
    if (!scene.locationId) issues.push(`${owner} scene ${scene.id} has no locationId`);
    else if (!locations.has(scene.locationId)) issues.push(`${owner} scene ${scene.id} references unknown location ${scene.locationId}`);
  }
  for (const location of locations.values()) {
    if (!regions.has(location.regionId)) issues.push(`Location ${location.id} references unknown region ${location.regionId}`);
    if (scenes.get(location.initialSceneId)?.locationId !== location.id) {
      issues.push(`Location ${location.id} initial scene ${location.initialSceneId} is not one of its scenes`);
    }
  }
  const entry = scenes.get(topology.entrySceneId);
  const entryLocation = entry?.locationId && locations.get(entry.locationId);
  if (entryLocation && entryLocation.initialSceneId !== entry.id) {
    issues.push(`${owner} entry scene ${entry.id} must be the initial scene of location ${entryLocation.id}`);
  }
  const clues = new Map(kit.clues.map((clue) => [clue.id, clue]));
  const npcs = new Map(kit.npcs.map((npc) => [npc.id, npc]));
  const condition = (where: string, entry: SceneCondition) => {
    const scene = "sceneId" in entry ? scenes.get(entry.sceneId) : undefined;
    switch (entry.type) {
      case "feature_state": {
        const feature = scene?.features.find(({ id }) => id === entry.featureId);
        if (!feature?.states.includes(entry.state)) {
          issues.push(`${where} references unknown Feature state ${entry.sceneId}/${entry.featureId}/${entry.state}`);
        }
        return;
      }
      case "clock_filled":
        if (!scene?.clocks?.some(({ id }) => id === entry.clockId)) {
          issues.push(`${where} references unknown clock ${entry.sceneId}/${entry.clockId}`);
        }
        return;
      case "scene_visited":
        if (!scene) issues.push(`${where} references unknown scene ${entry.sceneId}`);
        return;
      case "clue_discovered":
      case "prop_held":
        if (!clues.has(entry.clueId)) issues.push(`${where} references unknown clue ${entry.clueId}`);
        else if (entry.type === "prop_held" && !clues.get(entry.clueId)!.prop) {
          issues.push(`${where} references clue ${entry.clueId}, which has no prop`);
        }
        return;
      case "deal_struck":
        if (!npcs.get(entry.npcId)?.offers.some(({ id }) => id === entry.offerId)) {
          issues.push(`${where} references unknown offer ${entry.npcId}/${entry.offerId}`);
        }
        return;
      case "npc_disposition":
        if (!npcs.has(entry.npcId)) issues.push(`${where} references unknown NPC ${entry.npcId}`);
        return;
      case "location_scene":
        if (scenes.get(entry.sceneId)?.locationId !== entry.locationId || !locations.has(entry.locationId)) {
          issues.push(`${where} references scene ${entry.sceneId}, which is not in location ${entry.locationId}`);
        }
        return;
      case "quest_flag":
      case "item_held":
        return;
    }
  };
  for (const connection of topology.connections ?? []) {
    const where = `Connection ${connection.id}`;
    const [from, to] = connection.between;
    if (from === to) issues.push(`${where} must join two different locations`);
    for (const id of connection.between) {
      if (!locations.has(id)) issues.push(`${where} references unknown location ${id}`);
    }
    for (const entry of connection.requires ?? []) condition(where, entry);
  }
  for (const trigger of topology.sceneTriggers ?? []) {
    const where = `Scene trigger ${trigger.id}`;
    const { locationId, sceneId } = trigger.setScene;
    if (!locations.has(locationId)) issues.push(`${where} references unknown location ${locationId}`);
    else if (scenes.get(sceneId)?.locationId !== locationId) {
      issues.push(`${where} sets scene ${sceneId}, which is not in location ${locationId}`);
    }
    for (const entry of trigger.when) condition(where, entry);
  }
  return issues;
}
