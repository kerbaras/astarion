import { z } from "zod";
import type { BrainContextRequest, ContextTool } from "./context-system.js";
import { sceneImprovisationSchema } from "./d20.js";
import type { DmModel } from "./model.js";
import { observeTool, withModelRole } from "./observability.js";
import { previewIntents, requestRuling } from "./rulekeeper.js";
import { ruleEntries } from "./rules-manual.js";
import type { RuleEntry } from "./rules-manual.js";
import { turnPlanIntentSchema } from "./turn-plan.js";
import type { TurnPlanIntent } from "./turn-plan.js";

const effectSchema = sceneImprovisationSchema.pick({ damage: true, healing: true, healSelf: true, condition: true, consumedItemIds: true });

const actArgs = z.strictObject({
  actor: z.string().min(1).describe("ID del héroe que actúa."),
  action: z.string().trim().min(1).max(300).describe("Lo que intenta, con las palabras literales del jugador: será el span del intent."),
  name: z.string().trim().min(1).max(60).describe("Nombre breve de la maniobra; por ejemplo, trepar el muro."),
  targetId: z.string().min(1).optional().describe("ID canónico del objetivo, si es otra persona, criatura o elemento de la escena."),
  hostile: z.boolean().optional().describe("true si la maniobra va contra un objetivo que se resiste, como derribar o desarmar a alguien: abre combate si no lo hay."),
  effect: effectSchema.optional().describe("Solo si la maniobra daña, cura, impone una condición o gasta consumibles; el motor fija los números."),
  onFailure: sceneImprovisationSchema.shape.onFailure,
  finding: sceneImprovisationSchema.shape.finding,
});
export type ActArgs = z.infer<typeof actArgs>;

export const ACT_ADDENDUM = `- act: cuando un jugador intenta algo libre que ninguna acción canónica cubre, pasale su héroe, sus palabras literales, un nombre breve y el objetivo. Marcá hostile si va contra alguien que se resiste. Si hay riesgo, pasá onFailure con lo que le cuesta fallar; solo se usa si el Rulekeeper pide una Prueba improvisada. El Rulekeeper decide la Prueba o el ataque, el motor la valida sin tirar dados y te devuelve el intent listo: copialo tal cual en submit_turn_plan. Si vuelve rejected, usá el motivo y las alternativas; no fijes vos stat ni dificultad.`;

const jsonSchema = (schema: z.ZodType) => {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(schema, { target: "draft-7", io: "input" });
  return parameters;
};

/** A snake_case preset id from the maneuver's name. */
function maneuverId(name: string) {
  const slug = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return slug.slice(0, 48).replace(/_+$/, "") || "maniobra";
}

/** Who an improvised maneuver aims at: an enemy in the fight, an ally in the party, the actor, or anything else in the scene. */
function maneuverTarget({ actor, targetId, effect, hostile }: ActArgs, request: Pick<BrainContextRequest, "sessionId" | "state">, roll: "check" | "none") {
  if (!targetId || targetId === actor) return roll === "none" && !effect ? "any" : "self";
  if (hostile || request.state.sceneWorld?.actions.get(request.sessionId)?.monsters.has(targetId)) return "enemy";
  return request.state.party.has(targetId) ? "ally" : "any";
}

/** The complete plan intent for a settled ruling (`null` when no roll is needed), before the engine has seen it. */
function intentFor(args: ActArgs, id: string, ruled: Record<string, unknown> | null, request: Pick<BrainContextRequest, "sessionId" | "state">) {
  const base = { id, actor: args.actor, span: args.action };
  const target = args.targetId && args.targetId !== args.actor ? { targetId: args.targetId } : {};
  const maneuver = { id: maneuverId(args.name), name: args.name, ...args.effect, ...(args.finding && { finding: args.finding }) };
  if (args.hostile && !target.targetId) return { error: "Una maniobra hostil necesita targetId." };
  if (ruled?.kind === "attack") {
    if (!target.targetId) return { error: "Un ataque necesita targetId." };
    return args.effect
      ? { ...base, kind: "improvise", ...target, improvisation: { ...maneuver, target: "enemy", roll: "attack" } }
      : { ...base, kind: "attack", ...target };
  }
  if (ruled?.kind === "check" || ruled?.recallId) {
    return args.effect ? { error: "Una prueba o un recuerdo de la escena no lleva effect: declaralo en un intent propio." } : { ...base, ...ruled };
  }
  const check = (ruled?.improvisation ?? { roll: "none" }) as { roll: "check" | "none" };
  return { ...base, kind: "improvise", ...target,
    improvisation: { ...maneuver, target: maneuverTarget(args, request, check.roll), ...check,
      ...(check.roll === "check" && args.onFailure && { onFailure: args.onFailure }) } };
}

/**
 * The `act` tool: a free-form in-story action becomes one plan intent. The Rulekeeper rules which roll it needs, and
 * the engine checks the intent on a scratch copy of canon, so the Brain gets back an intent it can submit as is, or
 * the engine's reason for refusing it. Nothing is committed and no die is rolled until the plan reaches the commit gate.
 */
export function actTool(model: Pick<DmModel, "generate">, request: BrainContextRequest): ContextTool {
  let entries: readonly RuleEntry[] | undefined;
  let acts = 0;
  return {
    tool: {
      name: "act",
      description: "Convierte una acción libre de un jugador en un intent validado por el Rulekeeper y el motor, sin tirar dados.",
      parameters: jsonSchema(actArgs),
    },
    execute: (raw) => withModelRole("rulekeeper", () => observeTool(
      { id: `rulekeeper-act-${request.turn}-${acts + 1}`, name: "rulekeeper.act", args: raw },
      async () => {
        const parsed = actArgs.safeParse(raw);
        if (!parsed.success) return { error: z.prettifyError(parsed.error) };
        const args = parsed.data;
        const ruled = await requestRuling(model, request, entries ??= ruleEntries(request.state, request.sessionId), args.actor, args.action);
        if ("error" in ruled) return ruled;
        if (ruled.ruling.roll === "impossible") return { ruling: ruled.ruling, error: "El Rulekeeper lo juzga imposible." };
        const draft = intentFor(args, `act_${++acts}`, ruled.intent, request);
        if ("error" in draft) return { ruling: ruled.ruling, error: draft.error };
        const intent = turnPlanIntentSchema.safeParse(draft);
        if (!intent.success) return { ruling: ruled.ruling, error: z.prettifyError(intent.error) };
        const preview = previewIntents([intent.data as TurnPlanIntent], request);
        if ("error" in preview) return { ruling: ruled.ruling, error: preview.error };
        const [verdict] = preview.results;
        return verdict.verdict === "rejected" ? { ruling: ruled.ruling, verdict } : { ruling: ruled.ruling, intent: intent.data, verdict };
      },
    )),
  };
}
