import { z } from "zod";
import { D20_SKILLS, D20_STATS } from "./d20-checks.js";
import { kitConnectionSchema, kitEntitySchema, kitLocationSchema, placeContentShape, sceneTriggerSchema } from "./locations.js";
import { idSchema, packageRulesetSchema, text } from "./primitives.js";
import { kitTableSchema } from "./tables.js";
import { kitTriggerSchema } from "./triggers.js";

const identified = { id: idSchema };
const named = { ...identified, name: text };
const ids = z.array(idSchema);
const featureSchema = z.strictObject({
  ...named, initialState: idSchema, states: ids.min(1),
  passageTo: idSchema.optional(),
  zone: z.enum(["cuerpo_a_cuerpo", "cerca", "lejos"]).optional(),
  approach: text.optional(),
  transitions: z.array(z.strictObject({
    ...identified, from: idSchema, to: idSchema, action: text, observation: z.literal(true).optional(), finding: text.optional(),
  })).optional(),
});
const featureTarget = z.strictObject({ type: z.literal("feature"), featureId: idSchema });
const clueTarget = z.strictObject({ type: z.literal("clue"), clueId: idSchema });
const npcTarget = z.strictObject({ type: z.literal("npc"), npcId: idSchema });
const clockTarget = z.strictObject({ type: z.literal("clock"), clockId: idSchema });
const checkEdge = z.discriminatedUnion("type", [
  featureTarget.extend({ transitionId: idSchema }),
  clueTarget.extend({ method: z.enum(["inspect", "trigger", "ask"]), sourceId: idSchema }),
  npcTarget.extend({ from: idSchema, disposition: idSchema }),
  clockTarget.extend({ amount: z.int().positive() }),
]);
const checkEdges = z.array(checkEdge).min(1);
const stakesCheck = z.strictObject({
  ...identified,
  target: z.discriminatedUnion("type", [featureTarget, clueTarget, npcTarget, clockTarget]),
  requiresReach: z.literal(true).optional(),
  stat: z.enum(D20_STATS), skill: z.enum(D20_SKILLS).optional(), dc: z.int().min(1).max(40), reason: text,
  help: text.optional(),
  observation: z.literal(true).optional(),
  success: checkEdges, failure: checkEdges, natural20: z.array(checkEdge), natural1: checkEdges,
});
export type StakesCheckDefinition = z.infer<typeof stakesCheck>;

const sceneSchema = z.strictObject({
  ...named, regionId: idSchema, x: z.number(), y: z.number(), question: text, sensoryFrame: text.optional(),
  terminal: z.boolean().optional(), npcIds: ids, features: z.array(featureSchema),
  locationId: idSchema.optional(),
  ...placeContentShape,
  resolutionRouteId: idSchema.optional(),
  clocks: z.array(z.strictObject({
    ...named, segments: z.int().positive(), signal: text, onFillComplicationId: idSchema,
  })).optional(),
  pressureAfterTurns: z.int().positive().optional(),
  checks: z.array(stakesCheck).optional(),
  recalls: z.array(z.strictObject({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), subject: text.max(60),
    stat: z.enum(D20_STATS), skill: z.enum(D20_SKILLS),
    difficulty: z.enum(["facil", "media", "dificil", "muy_dificil", "casi_imposible"]),
    finding: text,
  })).optional(),
  pressureMoves: z.array(z.discriminatedUnion("kind", [
    z.strictObject({ ...identified, kind: z.literal("cue"), cue: text }),
    z.strictObject({ ...identified, kind: z.literal("advance_clock"), clockId: idSchema, cue: text.optional() }),
  ])).optional(),
});
const route = { ...identified, from: idSchema, to: idSchema, requires: ids, crossing: text.optional() };
const routeSchema = z.discriminatedUnion("method", [
  z.strictObject({ ...route, method: z.literal("travel") }),
  z.strictObject({ ...route, method: z.literal("fail_forward") }),
  z.strictObject({ ...route, method: z.literal("combat"), npcId: idSchema }),
  z.strictObject({ ...route, method: z.literal("social"), npcId: idSchema, offerId: idSchema }),
  z.strictObject({ ...route, method: z.literal("investigation"), clueId: idSchema }),
  z.strictObject({ ...route, method: z.literal("stealth"), featureId: idSchema }),
]);
export const kitTopologySchema = z.strictObject({
  ...identified, entrySceneId: idSchema, scenes: z.array(sceneSchema).min(1), routes: z.array(routeSchema),
  openEnded: z.literal(true).optional(),
  locations: z.array(kitLocationSchema).optional(),
  connections: z.array(kitConnectionSchema).optional(),
  sceneTriggers: z.array(sceneTriggerSchema).optional(),
  entities: z.array(kitEntitySchema).optional(),
  tables: z.array(kitTableSchema).optional(),
  triggers: z.array(kitTriggerSchema).optional(),
  jobRewards: z.array(z.strictObject({
    ...identified, routeIds: ids.min(1), npcId: idSchema, amount: z.int().positive(), proof: text,
  })).optional(),
});
/** What a defeated NPC carries: coins and kit items the party may take from the body once per run. */
export const npcLootSchema = z.array(z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("coins"), amount: z.int().positive() }),
  z.strictObject({
    kind: z.literal("item"), id: idSchema.refine((id) => id !== "coins", "Use a coins entry for coins"), name: text,
    quantity: z.int().positive(),
  }),
])).min(1);
/** What an NPC sells: each ware's unit price in gold pieces (po), paid from the buyer's coins. */
export const npcWaresSchema = z.array(z.strictObject({
  ...identified, name: text, price: z.int().positive(),
}).refine(({ id }) => id !== "coins", "A ware cannot be coins")).min(1);
const npcSchema = z.strictObject({
  ...named, archetype: text, want: text, wantAfterHandoff: text.optional(), fear: text, boundary: text, voice: text,
  /** The archetype's grammatical gender, so text that names the NPC by role gives it its article: «a la encargada». */
  gender: z.enum(["femenino", "masculino"]).optional(),
  voiceId: text.optional(),
  monsterId: idSchema.optional(),
  introduction: text.optional(),
  answers: z.array(z.strictObject({
    ...identified, topic: text, line: text,
    afterFeature: z.strictObject({ featureId: idSchema, state: idSchema, line: text }).optional(),
  })).optional(),
  offers: z.array(z.strictObject({ ...identified, terms: text, cost: text, seal: text.optional(), sealAction: text.optional() })),
  loot: npcLootSchema.optional(),
  wares: npcWaresSchema.optional(),
});
const discovery = { topologyId: idSchema, sceneId: idSchema };
const clueSchema = z.strictObject({
  ...identified, fact: text,
  prop: z.strictObject({
    name: text, holderNpcId: idSchema, releases: z.array(z.strictObject(discovery)).min(1), openable: z.literal(true).optional(),
  }).optional(),
  discoveries: z.array(z.discriminatedUnion("method", [
    z.strictObject({ ...discovery, method: z.literal("inspect"), featureId: idSchema, stakes: text.optional() }),
    z.strictObject({ ...discovery, method: z.literal("trigger"), featureId: idSchema, stakes: text.optional() }),
    z.strictObject({
      ...discovery, method: z.literal("ask"), npcId: idSchema, stakes: text.optional(), answer: text.optional(),
      gate: z.strictObject({ featureId: idSchema, state: idSchema, refusal: text }).optional(),
      settledBy: z.strictObject({ featureId: idSchema, transitionId: idSchema }).optional(),
    }),
  ])).min(1),
});
const objectiveRequirementSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("clue"), clueId: idSchema, sourceId: idSchema.optional(), handoffToNpcId: idSchema.optional() }),
]);
const objectiveSchema = z.strictObject({
  ...identified, topologyId: idSchema, goal: text, routeIds: ids,
  routePolicy: z.literal("any").optional(),
  requires: z.array(objectiveRequirementSchema).optional(),
});

export const campaignPackageV2Schema = z.strictObject({
  schemaVersion: z.literal(2), ...identified, title: text, ruleset: packageRulesetSchema,
  language: text, toneNotes: z.array(text), contentToAvoid: z.array(text),
  audio: z.strictObject({ narratorVoiceId: text.optional() }).optional(),
  kit: z.strictObject({
    regions: z.array(z.strictObject(named)).min(1),
    topologies: z.array(kitTopologySchema).min(1),
    npcs: z.array(npcSchema),
    clues: z.array(clueSchema),
    objectives: z.array(objectiveSchema).min(1),
    complications: z.array(z.strictObject({
        ...identified, topologyId: idSchema, sceneId: idSchema, cue: text,
    })),
    twists: z.array(z.strictObject({
      ...identified, topologyId: idSchema, clueId: idSchema, description: text,
    })),
    bosses: z.array(z.strictObject({
      ...identified, npcId: idSchema, motive: text,
      stats: z.strictObject({
        rank: z.enum(["E", "D", "C", "B", "A", "S"]).optional(),
        hp: z.int().positive().optional(),
        def: z.int().positive().optional(),
        attackBonus: z.int().optional(),
        damageDice: z.strictObject({ count: z.int().positive(), sides: z.int().min(2) }).optional(),
        damageBonus: z.int().optional(),
        attackRange: z.enum(["cuerpo_a_cuerpo", "cerca", "lejos"]).optional(),
        actionsPerRound: z.int().positive().optional(),
        xp: z.int().nonnegative().optional(),
        agi: z.int().optional(),
        traits: z.array(text).max(2).optional(),
        telegraphedSpecial: text.nullable().optional(),
      }).optional(),
      tactics: z.array(z.strictObject({
        cue: text, tactic: text,
        effect: z.discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("entangle") }),
          z.strictObject({ kind: z.literal("push") }),
          z.strictObject({ kind: z.literal("frighten") }),
          z.strictObject({ kind: z.literal("advance_clock"), clockId: idSchema }),
        ]).optional(),
      })).min(1),
    })),
    palettes: z.array(z.strictObject({ ...identified, regionId: idSchema, details: z.array(text).min(1) })),
  }),
});

export type CampaignPackageV2 = z.infer<typeof campaignPackageV2Schema>;
export type NpcLoot = z.infer<typeof npcLootSchema>;
export type NpcWares = z.infer<typeof npcWaresSchema>;
