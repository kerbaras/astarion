import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fromJson, ScalarType, toJson } from "@bufbuild/protobuf";
import type { DescField, DescMessage, JsonValue } from "@bufbuild/protobuf";
import { z } from "zod";
import { CueSheetSchema, GatedCueSchema } from "../src/gen/astarion/v1/cue_sheet_pb.js";
import { TurnPlanDraftSchema, TurnPlanSchema } from "../src/gen/astarion/v1/turn_plan_pb.js";
import { cueSheetSchema, gatedCueSchema } from "../src/gm-storyteller-context.js";
import { turnPlanDraftSchema, turnPlanSchema } from "../src/turn-plan.js";
import type { TurnPlan, TurnPlanDraft } from "../src/turn-plan.js";

type JsonSchema = {
  type?: string; properties?: Record<string, JsonSchema>; required?: string[];
  items?: JsonSchema; anyOf?: JsonSchema[]; additionalProperties?: unknown;
  const?: unknown; enum?: unknown[]; minimum?: number; exclusiveMinimum?: number; minLength?: number; pattern?: string;
};

const scalars: Record<string, ScalarType> = { string: ScalarType.STRING, integer: ScalarType.INT32, number: ScalarType.DOUBLE, boolean: ScalarType.BOOL };

/** The object's fields; a union of objects (a discriminated union in Zod) is one message holding every variant's fields. */
function objectFields(node: JsonSchema) {
  const variants = node.anyOf ?? [node];
  const properties: Record<string, JsonSchema> = Object.assign({}, ...variants.map((variant) => variant.properties ?? {}));
  const required = Object.keys(properties).filter((key) => variants.every((variant) => variant.required?.includes(key)));
  return { properties, required };
}

/** Every difference between a Zod schema (as JSON Schema) and the proto message that mirrors it. */
function drift(node: JsonSchema, message: DescMessage, path: string): string[] {
  const { properties, required } = objectFields(node);
  const fields = new Map(message.fields.map((field) => [field.jsonName, field]));
  const issues = [...fields.keys()].filter((key) => !(key in properties)).map((key) => `${path}.${key}: only in proto`);
  for (const [key, child] of Object.entries(properties)) {
    const field = fields.get(key);
    if (!field) issues.push(`${path}.${key}: missing from ${message.typeName}`);
    else issues.push(...fieldDrift(child, field, required.includes(key), `${path}.${key}`));
  }
  return issues;
}

function fieldDrift(node: JsonSchema, field: DescField, required: boolean, path: string): string[] {
  if (node.type === "array") {
    if (field.fieldKind !== "list") return [`${path}: is a list in Zod`];
    if (field.listKind === "enum") return [`${path}: unexpected enum list`];
    return itemDrift(node.items ?? {}, field.listKind === "message" ? field.message : field.scalar, path);
  }
  if (field.fieldKind === "list") return [`${path}: is a list only in proto`];
  if (field.fieldKind === "message") return itemDrift(node, field.message, path);
  if (field.fieldKind !== "scalar") return [`${path}: unexpected ${field.fieldKind}`];
  const explicit = field.proto.proto3Optional === true;
  const needsPresence = !required || zeroIsValid(node);
  return [
    ...itemDrift(node, field.scalar, path),
    ...(explicit !== needsPresence ? [`${path}: ${needsPresence ? "needs" : "must not have"} optional in proto`] : []),
  ];
}

/** proto3 drops a field holding its zero value unless it is `optional`, so a required field whose zero value Zod accepts needs it. */
function zeroIsValid(node: JsonSchema) {
  if (node.type === "integer") return (node.minimum ?? 0) <= 0 && node.exclusiveMinimum === undefined;
  if (node.type === "boolean") return node.const !== true;
  if (node.enum) return node.enum.includes("");
  return !node.minLength && !node.pattern && node.const === undefined;
}

function itemDrift(node: JsonSchema, expected: DescMessage | ScalarType, path: string): string[] {
  if (!node.type && !node.anyOf) return [];
  if (typeof expected === "number") return scalars[node.type ?? ""] === expected ? [] : [`${path}: ${node.type} in Zod`];
  if (expected.typeName === "google.protobuf.Struct") return node.type === "object" && !node.properties ? [] : [`${path}: not a free-form object in Zod`];
  return drift(node, expected, path);
}

const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema;

for (const [name, schema, message] of [
  ["TurnPlanDraft", turnPlanDraftSchema, TurnPlanDraftSchema],
  ["TurnPlan", turnPlanSchema, TurnPlanSchema],
  ["CueSheet", cueSheetSchema, CueSheetSchema],
  ["GatedCue", gatedCueSchema, GatedCueSchema],
] as const) {
  test(`the ${name} proto has every field of its Zod schema, with the same type and presence`, () => {
    assert.deepEqual(drift(jsonSchema(schema), message, name), []);
  });
}

test("the drift check catches a Zod field the proto lacks", () => {
  const widened = turnPlanDraftSchema.safeExtend({ mood: z.string().optional() });
  assert.deepEqual(drift(jsonSchema(widened), TurnPlanDraftSchema, "TurnPlanDraft"), ["TurnPlanDraft.mood: missing from astarion.v1.TurnPlanDraft"]);
});

/** proto3 cannot tell an empty list from a missing one, so a round trip drops empty lists. */
function withoutEmptyLists(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmptyLists);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => !Array.isArray(entry) || entry.length)
    .map(([key, entry]) => [key, withoutEmptyLists(entry)]));
}

const drafts = JSON.parse(readFileSync(new URL("../../test/fixtures/turn-plan-drafts.json", import.meta.url), "utf8")) as TurnPlanDraft[];

test("accepted Brain plans keep their JSON through the TurnPlanDraft proto", () => {
  assert.ok(drafts.length >= 8);
  for (const draft of drafts) {
    turnPlanDraftSchema.parse(draft);
    const message = fromJson(TurnPlanDraftSchema, draft as JsonValue);
    assert.deepEqual(toJson(TurnPlanDraftSchema, message), withoutEmptyLists(draft));
  }
});

test("a committed TurnPlan keeps its JSON through the TurnPlan proto", () => {
  const [draft] = drafts;
  const plan: TurnPlan = turnPlanSchema.parse({
    runId: "run_1", turn: 3, sequence: 41,
    inputs: [{ id: "m1", seat: draft.intents[0].actor, text: draft.intents[0].span, carriedOver: false }],
    intents: draft.intents,
    messageReplies: [{ id: "r1", messageId: "m1", turn: 3, seat: draft.intents[0].actor, span: draft.intents[0].span,
      status: "intent", intentIds: [draft.intents[0].id] }],
    frustrated: false, decision: "advance",
  });
  assert.deepEqual(toJson(TurnPlanSchema, fromJson(TurnPlanSchema, plan as JsonValue)), withoutEmptyLists(plan));
});

test("an unknown plan key fails to decode instead of being dropped", () => {
  assert.throws(() => fromJson(TurnPlanDraftSchema, { intents: [], mood: "tense" }), /mood/);
});
