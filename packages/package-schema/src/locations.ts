import { z } from "zod";
import { kitAssetSchema } from "./assets.js";
import { idSchema, text } from "./primitives.js";

/** Who may see a piece of authored media: the table, or only the Game Master's side. */
export const MEDIA_AUDIENCES = ["players", "gm"] as const;
export type MediaAudience = (typeof MEDIA_AUDIENCES)[number];

export const placeImageSchema = z.strictObject({
  id: idSchema, audience: z.enum(MEDIA_AUDIENCES), src: text, caption: text.optional(),
});
export type PlaceImage = z.infer<typeof placeImageSchema>;

/**
 * Improvisation material shared by locations and scenes. `description`, `mood` and player images are public once
 * the party is there; `gmNotes` and GM images stay behind the Game Master's lookup tool and never reach the narrator.
 */
export const placeContentShape = {
  description: text.optional(),
  mood: text.optional(),
  images: z.array(placeImageSchema).optional(),
  assets: z.array(kitAssetSchema).optional(),
  gmNotes: text.optional(),
};

/**
 * A fact in canon that a scene trigger or a connection requirement can test. A `quest_flag` without `flag` holds once
 * the quest is set to anything, such as the `job_reward_<job id>` quest the engine sets when a job reward is paid.
 */
export const sceneConditionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("feature_state"), sceneId: idSchema, featureId: idSchema, state: idSchema }),
  z.strictObject({ type: z.literal("clue_discovered"), clueId: idSchema }),
  z.strictObject({ type: z.literal("prop_held"), clueId: idSchema }),
  z.strictObject({ type: z.literal("deal_struck"), npcId: idSchema, offerId: idSchema }),
  z.strictObject({ type: z.literal("npc_disposition"), npcId: idSchema, disposition: idSchema }),
  z.strictObject({ type: z.literal("clock_filled"), sceneId: idSchema, clockId: idSchema }),
  z.strictObject({ type: z.literal("scene_visited"), sceneId: idSchema }),
  z.strictObject({ type: z.literal("quest_flag"), questId: idSchema, flag: z.json().optional() }),
  z.strictObject({ type: z.literal("item_held"), itemId: idSchema }),
  z.strictObject({ type: z.literal("location_scene"), locationId: idSchema, sceneId: idSchema }),
]);
export type SceneCondition = z.infer<typeof sceneConditionSchema>;

/** How dangerous a place is, from 1 (a village road) to 5 (a dragon's lair); a place without one is tier 1. */
export const MAX_DANGER_TIER = 5;
export const dangerTierSchema = z.int().min(1).max(MAX_DANGER_TIER);

/** A stable place on the map. What is happening there right now is its current scene, which canon can change. */
export const kitLocationSchema = z.strictObject({
  id: idSchema, name: text, regionId: idSchema, x: z.number(), y: z.number(),
  initialSceneId: idSchema,
  dangerTier: dangerTierSchema.optional(),
  tags: z.array(idSchema).optional(),
  ...placeContentShape,
});
export type KitLocation = z.infer<typeof kitLocationSchema>;

export const CONNECTION_KINDS = ["road", "trail", "door", "stairs", "river", "hidden_passage"] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

/** An edge between two locations, two-way unless `oneWay` (then it runs from `between[0]` to `between[1]`). */
export const kitConnectionSchema = z.strictObject({
  id: idSchema,
  between: z.tuple([idSchema, idSchema]),
  kind: z.enum(CONNECTION_KINDS),
  oneWay: z.literal(true).optional(),
  hidden: z.literal(true).optional(),
  requires: z.array(sceneConditionSchema).optional(),
  travelHours: z.number().positive().optional(),
  crossing: text.optional(),
});
export type KitConnection = z.infer<typeof kitConnectionSchema>;

/**
 * Something that roams the map on its own, such as a dragon. Where it is now lives in canon: the engine moves it on
 * table results and accepted Game Master proposals. `gmNotes` and hidden entities never reach the narrator.
 */
export const kitEntitySchema = z.strictObject({
  id: idSchema, name: text, initialLocationId: idSchema,
  description: text.optional(),
  gmNotes: text.optional(),
  hidden: z.literal(true).optional(),
});
export type KitEntity = z.infer<typeof kitEntitySchema>;

/** Kit-declared rule: once every condition holds in canon, the engine switches `setScene.locationId` to `setScene.sceneId`. */
export const sceneTriggerSchema = z.strictObject({
  id: idSchema,
  when: z.array(sceneConditionSchema).min(1),
  setScene: z.strictObject({ locationId: idSchema, sceneId: idSchema }),
});
export type SceneTrigger = z.infer<typeof sceneTriggerSchema>;

type GraphScene = { id: string; name: string; regionId: string; x: number; y: number; locationId?: string };
type GraphRoute = { id: string; from: string; to: string };
type GraphTopology = {
  scenes: readonly GraphScene[];
  routes: readonly GraphRoute[];
  locations?: readonly KitLocation[];
  connections?: readonly KitConnection[];
  sceneTriggers?: readonly SceneTrigger[];
  entities?: readonly KitEntity[];
};

export type LocationGraph = {
  /** False when the graph was derived from a kit that predates locations. */
  authored: boolean;
  locations: KitLocation[];
  connections: KitConnection[];
  sceneTriggers: SceneTrigger[];
  entities: KitEntity[];
  /** Owning location of every scene. */
  sceneLocation: Map<string, string>;
};

/**
 * The topology's location graph. Kits that predate locations migrate on load: each scene becomes its own location
 * (same id, name and coordinates) and each pair of scenes joined by authored routes becomes a road.
 */
export function locationGraph(topology: GraphTopology): LocationGraph {
  if (topology.locations?.length) {
    return {
      authored: true,
      locations: [...topology.locations],
      connections: [...topology.connections ?? []],
      sceneTriggers: [...topology.sceneTriggers ?? []],
      entities: [...topology.entities ?? []],
      sceneLocation: new Map(topology.scenes.flatMap(({ id, locationId }) => locationId ? [[id, locationId] as const] : [])),
    };
  }
  const sceneIds = new Set(topology.scenes.map(({ id }) => id));
  const connections = new Map<string, KitConnection>();
  for (const { id, from, to } of topology.routes) {
    if (from === to || !sceneIds.has(from) || !sceneIds.has(to)) continue;
    const key = JSON.stringify([from, to].sort());
    const existing = connections.get(key);
    if (!existing) connections.set(key, { id, between: [from, to], kind: "road", oneWay: true });
    else if (existing.oneWay && existing.between[0] === to) delete existing.oneWay;
  }
  return {
    authored: false,
    locations: topology.scenes.map(({ id, name, regionId, x, y }) => ({ id, name, regionId, x, y, initialSceneId: id })),
    connections: [...connections.values()],
    sceneTriggers: [],
    entities: [...topology.entities ?? []],
    sceneLocation: new Map(topology.scenes.map(({ id }) => [id, id])),
  };
}
