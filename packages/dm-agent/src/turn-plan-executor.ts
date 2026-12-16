import { formatRoll, projectScene, replay, resumeRule } from "@astarion/engine";
import type { CanonEvent, Command, EventContext, Projection, RollAnswer } from "@astarion/engine";
import {
  combatDistance, consumableIdSchema, d20Ruleset, JOB_SKILLS, WEAPONS,
} from "@astarion/engine/rulesets/d20";
import type { CharacterSheet, Combatant, D20Outcome, MonsterSheet } from "@astarion/engine/rulesets/d20";
import type { CommandIdentity } from "@astarion/engine/sqlite";
import type { CanonStore } from "./index.js";
import type { DmModel } from "./model.js";
import { withModelRole } from "./observability.js";
import { answerQuery } from "./query-answers.js";
import { rollInstructions } from "./roll-input.js";
import { PRIMARY_ACTION_KINDS, projectCharacterSheets } from "./turn-plan.js";
import type {
  Clarification, IntentRejection, IntentResult, RejectionCode, TurnPlan, TurnPlanIntent,
} from "./turn-plan.js";

export type PlanExecutionResult = {
  plan: TurnPlan;
  results: IntentResult[];
  committedSeqs: number[];
  pendingRoll?: { rollId: string; playerId: string; label: string; roll: string; instructions: string; intentId: string };
  clarification?: Clarification;
};

type ExecutionOptions = {
  manualRolls?: boolean;
  stepId?: string;
  existingResults?: readonly IntentResult[];
  resumedRoll?: { rollId: string; answer?: RollAnswer };
};

const SKILL_RANGES: Record<string, "self" | "cuerpo_a_cuerpo" | "cerca" | "lejos"> = {
  golpe_poderoso: "cuerpo_a_cuerpo",
  empuje: "cuerpo_a_cuerpo",
  postura_defensiva: "self",
  ataque_furtivo: "cuerpo_a_cuerpo",
  paso_sombras: "cerca",
  marca_cazador: "lejos",
  proyectil_arcano: "lejos",
  oleada_fuego: "cerca",
  escudo_arcano: "self",
  curar_heridas: "cerca",
  bendicion: "cerca",
  luz_purificadora: "cerca",
};

const RANGE_LIMIT: Record<"self" | "cuerpo_a_cuerpo" | "cerca" | "lejos", number> = {
  self: 0,
  cuerpo_a_cuerpo: 0,
  cerca: 1,
  lejos: 2,
};

function makeQuerySheet(hero: CharacterSheet) {
  const weapon = WEAPONS[hero.inventory.weapons[0] ?? "daga"];
  return {
    hp: hero.hp,
    maxHp: hero.maxHp,
    mp: hero.mp,
    maxMp: hero.maxMp,
    jobSkills: hero.jobSkills,
    trainedSkills: hero.trainedSkills,
    abilities: [
      { id: "atacar", name: `Atacar (${weapon.name})`, range: weapon.maxRange },
      ...hero.jobSkills.flatMap((id) => {
        const skill = JOB_SKILLS[id];
        return skill ? [{ id, name: skill.name, range: SKILL_RANGES[id] ?? ("cerca" as const) }] : [];
      }),
    ],
  };
}

function legalAlternatives(state: Projection, sessionId: string, actorId: string): string[] {
  const options: string[] = [];
  const session = state.sessions.get(sessionId);
  const combat = session?.combat;
  const scene = projectScene(state, sessionId);
  const sheets = projectCharacterSheets(state);
  const hero = sheets.get(actorId);
  if (combat) {
    if (hero && hero.hp > 0 && !hero.caido) {
      options.push("Esquivar (defend)");
      const weapon = WEAPONS[hero.inventory.weapons[0] ?? "daga"];
      options.push(`Atacar con ${weapon.name} (alcance ${weapon.maxRange})`);
      for (const skillId of hero.jobSkills) {
        const skill = JOB_SKILLS[skillId];
        if (skill && hero.mp >= skill.mpCost) options.push(`Usar ${skill.name} (${skill.mpCost} PM)`);
      }
      if (hero.inventory.consumables.pocion_vida > 0) options.push("Usar Poción de vida");
      if (hero.inventory.consumables.pocion_mana > 0) options.push("Usar Poción de maná");
      for (const exit of scene?.reachableExits ?? []) {
        if (exit.method === "travel") options.push(`Huir por ${exit.id}`);
      }
    }
    return options.slice(0, 5);
  }
  if (scene) {
    for (const check of state.sceneWorld?.scenes.get(scene.id)?.definition.checks ?? []) {
      options.push(`Intentar ${check.reason} (${check.id})`);
    }
    for (const npc of scene.npcs.values()) options.push(`Hablar con ${npc.name}`);
    for (const exit of scene.reachableExits) {
      if (exit.method === "travel") {
        const dest = state.sceneWorld?.scenes.get(exit.to)?.definition.name ?? exit.to;
        options.push(`Viajar a ${dest}`);
      }
    }
  }
  return options.slice(0, 5);
}

function classifyError(message: string): RejectionCode {
  const lower = message.toLowerCase();
  if (lower.includes("not enough mp") || lower.includes("maná") || lower.includes("mana")) return "insufficient_mp";
  if (lower.includes("missing") || lower.includes("poción") || lower.includes("consumible") || lower.includes("inventario")) return "missing_item";
  if (lower.includes("range") || lower.includes("alcance") || lower.includes("distancia")) return "out_of_range";
  if (lower.includes("gate is closed") || lower.includes("reveal gate")) return "gate_closed";
  if (lower.includes("cannot retry") || lower.includes("already known") || lower.includes("already")) return "already_resolved";
  if (lower.includes("roll") && (lower.includes("open") || lower.includes("pending") || lower.includes("pendiente"))) return "roll_pending";
  if (lower.includes("combat") || lower.includes("combate")) return "combat_restriction";
  if (lower.includes("salida") || lower.includes("route") || lower.includes("ruta")) return "route_unavailable";
  if (lower.includes("target") || lower.includes("objetivo") || lower.includes("not present")) return "invalid_target";
  if (lower.includes("no le queda una acción") || lower.includes("action")) return "action_budget_exhausted";
  return "rule_rejected";
}

function reject(
  intent: TurnPlanIntent,
  code: RejectionCode,
  message: string,
  state: Projection,
  sessionId: string,
): IntentResult {
  const rejection: IntentRejection = {
    code,
    message,
    alternatives: legalAlternatives(state, sessionId, intent.actor),
  };
  return {
    intentId: intent.id,
    kind: intent.kind,
    actor: intent.actor,
    status: "rejected",
    eventSeqs: [],
    rejection,
    spentAction: false,
  };
}

function summarizeRuleOutcome(event: CanonEvent): string {
  if (event.type === "combat_fled") return "El grupo logró huir del combate.";
  if (event.type === "npc_utterance") return event.payload.gist;
  if (event.type === "feature_transitioned") {
    return `Transición aplicada en ${event.payload.featureId} (${event.payload.transitionId}).`;
  }
  if (event.type === "scene_entered") return `El grupo llegó a la escena ${event.payload.sceneId}.`;
  if (event.type === "scene_traveled") return `El grupo viajó por ${event.payload.routeId}.`;
  if (event.type === "local_moved") return `${event.payload.actorId} se movió dentro de la escena.`;
  if (event.type === "check_help_declared") return `${event.actor} ayudó a ${event.payload.playerId}.`;
  if (event.type !== "rule_resolved") return `Evento ${event.type} registrado.`;
  const outcome = event.payload.outcome as Record<string, unknown>;
  switch (outcome.kind) {
    case "stakes_check_resolved": {
      const success = Boolean(outcome.success);
      const total = Number(outcome.total ?? 0);
      const dc = Number(outcome.difficulty ?? 0);
      return `${success ? "Éxito" : "Fallo"} en la prueba (${total} vs CD ${dc}): ${String(outcome.reason ?? "")}.`;
    }
    case "flee_resolved":
      return outcome.escaped
        ? "Logró escapar por la salida declarada."
        : "No logró escapar y quedó trabado en combate.";
    case "attack_resolved": {
      const hit = Boolean(outcome.hit);
      const damage = Number(outcome.damage ?? 0);
      return hit ? `Impacto confirmado (${damage} de daño).` : "El ataque falló.";
    }
    case "skill_used":
      return `Habilidad ${String(outcome.skillId ?? "")} resuelta.`;
    case "item_used":
      return `Objeto ${String(outcome.itemId ?? "")} usado.`;
    case "dodged":
      return "Adoptó postura defensiva para esquivar.";
    case "moved":
      return "Se reposicionó dentro de la escena.";
    case "rested":
      return "Completó el descanso.";
    default:
      return `Acción resuelta (${String(outcome.kind ?? event.payload.action)}).`;
  }
}

function resolveCombatant(
  state: Projection,
  sessionId: string,
  id: string,
): Combatant | undefined {
  const hero = projectCharacterSheets(state).get(id);
  if (hero) return { actorKind: "character", sheet: hero };
  const monster: MonsterSheet | undefined = state.sceneWorld?.actions.get(sessionId)?.monsters.get(id);
  if (monster) return { actorKind: "monster", sheet: monster };
  return undefined;
}

function isEngaged(state: Projection, sessionId: string, a: string, b: string): boolean {
  const fight = state.sceneWorld?.actions.get(sessionId);
  if (!fight) return false;
  return fight.deferredEngagementTarget !== b && (fight.engagements.get(a) === b || fight.engagements.get(b) === a);
}

export function executeTurnPlan(
  plan: TurnPlan,
  store: CanonStore,
  context: EventContext,
  options: ExecutionOptions = {},
): PlanExecutionResult {
  const stepId = options.stepId ?? "plan";
  const results: IntentResult[] = [...(options.existingResults ?? [])];
  const resultsById = new Map<string, IntentResult>(results.map((r) => [r.intentId, r]));
  const committedSeqs: number[] = [];

  if (plan.clarification && plan.intents.length === 0) {
    return { plan, results: [], committedSeqs: [], clarification: plan.clarification };
  }

  const recordIdempotent = (
    command: Command,
    intentId: string,
    subKey: string,
    actorOverride?: string,
  ): CanonEvent => {
    const events = store.read();
    const expectedSeq = events.at(-1)?.seq ?? 0;
    const identity: CommandIdentity = {
      id: JSON.stringify(["turn", plan.turn, stepId, intentId, subKey]),
      expectedSeq,
      step: { turn: plan.turn, id: stepId },
    };
    const ctx: EventContext = actorOverride ? { ...context, actor: actorOverride } : context;
    const event = store.record(command, ctx, d20Ruleset, identity);
    if (!committedSeqs.includes(event.seq)) committedSeqs.push(event.seq);
    return event;
  };

  const syncCombatSheets = (event: CanonEvent, intentId: string, prefix: string) => {
    if (event.type !== "rule_resolved") return;
    const outcome = event.payload.outcome as D20Outcome;
    const toSave: CharacterSheet[] = [];
    if (outcome.kind === "attack_resolved" && outcome.target.actorKind === "character") {
      toSave.push(outcome.target.sheet);
    } else if (outcome.kind === "skill_used") {
      toSave.push(outcome.actor);
      if (outcome.target?.actorKind === "character" && outcome.target.sheet.id !== outcome.actor.id) {
        toSave.push(outcome.target.sheet);
      }
    } else if (outcome.kind === "item_used") {
      toSave.push(outcome.actor);
      if (outcome.target.id !== outcome.actor.id) toSave.push(outcome.target);
    } else if (outcome.kind === "moved" && outcome.actor.actorKind === "character") {
      toSave.push(outcome.actor.sheet);
    } else if (outcome.kind === "rested") {
      toSave.push(outcome.character);
    }
    for (let i = 0; i < toSave.length; i++) {
      const sheet = toSave[i];
      recordIdempotent({ type: "set_sheet", playerId: sheet.id, sheet }, intentId, `${prefix}-sheet-${i}`);
    }
  };

  const pendingRollInfo = (event: Extract<CanonEvent, { type: "roll_requested" }>, intentId: string) => ({
    rollId: event.payload.rollId,
    playerId: event.payload.request.roller,
    label: event.payload.request.label,
    roll: formatRoll(event.payload.request),
    instructions: rollInstructions(event.payload.request),
    intentId,
  });

  // 1. Resume suspended roll if provided
  if (options.resumedRoll) {
    const waiting = results.find((r) => r.status === "awaiting_roll" && r.rollId === options.resumedRoll!.rollId);
    if (waiting) {
      const { rollId, answer } = options.resumedRoll;
      const existingRoll = replay(store.read(), d20Ruleset).rolls.get(rollId);
      const rollOwner = existingRoll?.request.roller ?? waiting.actor;
      if (existingRoll?.status !== "answered") {
        const answerEvent = recordIdempotent(
          { type: "answer_roll", rollId, ...(answer && { answer }) },
          waiting.intentId,
          `answer-${rollId}`,
          rollOwner,
        );
        waiting.eventSeqs.push(answerEvent.seq);
      }
      const stateAfterAnswer = replay(store.read(), d20Ruleset);
      const resumeCmd = resumeRule(stateAfterAnswer, rollId);
      const resumedEvent = recordIdempotent(resumeCmd, waiting.intentId, `resume-${rollId}`);
      waiting.eventSeqs.push(resumedEvent.seq);
      if (resumedEvent.type === "roll_requested") {
        waiting.rollId = resumedEvent.payload.rollId;
        return {
          plan,
          results,
          committedSeqs,
          pendingRoll: pendingRollInfo(resumedEvent, waiting.intentId),
        };
      }
      syncCombatSheets(resumedEvent, waiting.intentId, `resume-${rollId}`);
      waiting.status = "applied";
      waiting.rollId = undefined;
      waiting.spentAction = PRIMARY_ACTION_KINDS.has(waiting.kind);
      waiting.summary = summarizeRuleOutcome(resumedEvent);
    }
  }

  // 2. Reconstruct per-actor budget & help declarations from prior results + current projection
  const initialState = replay(store.read(), d20Ruleset);
  const actionSpent = new Set<string>();
  const movementUsed = new Set<string>();
  const helpSeqByTarget = new Map<string, number>();
  const combatHelperByTarget = new Map<string, string>();

  const initialFight = initialState.sceneWorld?.actions.get(context.sessionId);
  if (initialFight) {
    for (const [actor, spent] of initialFight.actions) {
      if (spent.used > 0) actionSpent.add(actor);
    }
  }
  for (const r of results) {
    if (r.status === "applied" || r.status === "awaiting_roll") {
      if (r.kind === "move_local") movementUsed.add(r.actor);
      if (r.spentAction) actionSpent.add(r.actor);
    }
  }

  // 3. Execute remaining intents in declared order
  const submittingSeats = new Set(plan.inputs.map(({ seat }) => seat));
  for (const intent of plan.intents) {
    if (resultsById.has(intent.id)) continue;

    const events = store.read();
    const state = replay(events, d20Ruleset);

    // Seat authorization: a plan cannot spend actions or resources for a seat that did not submit input this turn.
    if (submittingSeats.size > 0 && !submittingSeats.has(intent.actor)) {
      const rejected = reject(intent, "invalid_actor", "Ese jugador no envió una acción en este turno.", state, context.sessionId);
      results.push(rejected);
      resultsById.set(intent.id, rejected);
      continue;
    }

    // Check authorized fallback condition
    if (intent.fallbackFor) {
      const primary = resultsById.get(intent.fallbackFor.intentId);
      const rejectionMatches = primary?.status === "rejected"
        && (!intent.fallbackFor.onRejection
          || (primary.rejection !== undefined && intent.fallbackFor.onRejection.includes(primary.rejection.code)));
      if (!rejectionMatches) {
        const skipped: IntentResult = {
          intentId: intent.id,
          kind: intent.kind,
          actor: intent.actor,
          status: "not_chosen",
          eventSeqs: [],
          summary: primary?.status === "applied"
            ? "Alternativa no usada: la acción principal ya se ejecutó."
            : "Alternativa no activada.",
          spentAction: false,
        };
        results.push(skipped);
        resultsById.set(intent.id, skipped);
        continue;
      }
    }

    // Check dependencies
    if (intent.dependsOn?.length) {
      const failedDep = intent.dependsOn.map((id) => resultsById.get(id))
        .find((dep) => dep?.status !== "applied");
      if (failedDep !== undefined || intent.dependsOn.some((id) => !resultsById.has(id))) {
        const depResult: IntentResult = failedDep?.status === "rejected"
          ? reject(intent, "dependency_not_met", "El paso previo requerido no se aplicó.", state, context.sessionId)
          : {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "not_chosen",
            eventSeqs: [],
            summary: "No se ejecutó porque el paso previo no se aplicó.",
            spentAction: false,
          };
        results.push(depResult);
        resultsById.set(intent.id, depResult);
        continue;
      }
    }

    // Check per-turn movement & action budget (queries never consume budget)
    if (intent.kind === "move_local" && movementUsed.has(intent.actor)) {
      const rejected = reject(intent, "movement_budget_exhausted", "Ya usaste tu movimiento de este turno.", state, context.sessionId);
      results.push(rejected);
      resultsById.set(intent.id, rejected);
      continue;
    }
    if (PRIMARY_ACTION_KINDS.has(intent.kind) && actionSpent.has(intent.actor)) {
      const rejected = reject(
        intent,
        "action_budget_exhausted",
        "Solo podés hacer una acción primaria por turno.",
        state,
        context.sessionId,
      );
      results.push(rejected);
      resultsById.set(intent.id, rejected);
      continue;
    }

    // Adjudicate by closed catalog kind
    const outcome = adjudicateIntent(
      intent,
      state,
      context.sessionId,
      Boolean(options.manualRolls),
      recordIdempotent,
      syncCombatSheets,
      helpSeqByTarget,
      combatHelperByTarget,
    );

    results.push(outcome.result);
    resultsById.set(intent.id, outcome.result);

    if (outcome.result.status === "applied" || outcome.result.status === "awaiting_roll") {
      if (intent.kind === "move_local") movementUsed.add(intent.actor);
      if (outcome.result.spentAction) actionSpent.add(intent.actor);
    }

    if (outcome.pendingRollEvent) {
      return {
        plan,
        results,
        committedSeqs,
        pendingRoll: pendingRollInfo(outcome.pendingRollEvent, intent.id),
      };
    }
  }

  return { plan, results, committedSeqs };
}

function adjudicateIntent(
  intent: TurnPlanIntent,
  state: Projection,
  sessionId: string,
  manualRolls: boolean,
  recordIdempotent: (command: Command, intentId: string, subKey: string, actorOverride?: string) => CanonEvent,
  syncCombatSheets: (event: CanonEvent, intentId: string, prefix: string) => void,
  helpSeqByTarget: Map<string, number>,
  combatHelperByTarget: Map<string, string>,
): { result: IntentResult; pendingRollEvent?: Extract<CanonEvent, { type: "roll_requested" }> } {
  const sheets = projectCharacterSheets(state);
  const scene = projectScene(state, sessionId);
  const session = state.sessions.get(sessionId);
  const combat = session?.combat;
  const inCombat = Boolean(combat);

  try {
    switch (intent.kind) {
      case "query": {
        const hero = sheets.get(intent.actor);
        if (!hero) {
          return { result: reject(intent, "invalid_actor", "No se encontró la ficha del personaje.", state, sessionId) };
        }
        const otherNames = [...sheets.values()].filter(({ id }) => id !== hero.id).map(({ name }) => name);
        const queryAnswer = answerQuery(makeQuerySheet(hero), intent.question ?? intent.span, otherNames);
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [],
            queryAnswer,
            summary: queryAnswer,
            spentAction: false,
          },
        };
      }

      case "move_local": {
        const actor = resolveCombatant(state, sessionId, intent.actor);
        if (!actor) {
          return { result: reject(intent, "invalid_actor", "Actor desconocido para moverse.", state, sessionId) };
        }
        if (scene) {
          const hero = sheets.get(intent.actor);
          if (hero && (hero.hp <= 0 || hero.caido)) {
            return { result: reject(intent, "invalid_actor", "El personaje no puede moverse ahora.", state, sessionId) };
          }
          const action = intent.moveAction ?? "step";
          if (intent.targetId && !resolveCombatant(state, sessionId, intent.targetId)) {
            return { result: reject(intent, "invalid_target", "No se encontró el objetivo para acercarse.", state, sessionId) };
          }
          const currentZone = scene.positions.get(intent.actor) ?? actor.sheet.zone;
          const targetZone = intent.zone ?? currentZone;
          if (!inCombat && action === "step" && targetZone === currentZone && !intent.targetId) {
            return {
              result: {
                intentId: intent.id,
                kind: intent.kind,
                actor: intent.actor,
                status: "applied",
                eventSeqs: [],
                summary: `Movimiento local dentro de ${scene.name} sin abandonar el lugar.`,
                spentAction: false,
              },
            };
          }
          const command: Command = action === "stand_up"
            ? {
              type: "move_local",
              sceneId: scene.id,
              actorId: intent.actor,
              action: "stand_up",
              cause: { sourceId: intent.actor },
            }
            : {
              type: "move_local",
              sceneId: scene.id,
              actorId: intent.actor,
              action: "step",
              targetZone,
              ...(intent.targetId && { targetId: intent.targetId }),
              cause: { sourceId: intent.actor },
            };
          const event = recordIdempotent(command, intent.id, "move-local");
          return {
            result: {
              intentId: intent.id,
              kind: intent.kind,
              actor: intent.actor,
              status: "applied",
              eventSeqs: [event.seq],
              summary: `Movimiento local dentro de ${scene.name} sin abandonar el lugar.`,
              spentAction: false,
            },
          };
        }
        return { result: reject(intent, "route_unavailable", "No hay una escena activa para moverse.", state, sessionId) };
      }

      case "travel": {
        if (inCombat) {
          return {
            result: reject(
              intent,
              "combat_restriction",
              "No podés viajar a otra escena durante un combate; usá Huir si querés escapar.",
              state,
              sessionId,
            ),
          };
        }
        if (!scene) {
          return { result: reject(intent, "route_unavailable", "No hay una escena activa para viajar.", state, sessionId) };
        }
        if (intent.destinationId && intent.destinationId === scene.id) {
          return {
            result: reject(intent, "already_resolved", `El grupo ya está en ${scene.name}.`, state, sessionId),
          };
        }
        const route = scene.reachableExits.find((exit) =>
          exit.method === "travel" && (
            (intent.routeId && exit.id === intent.routeId)
            || (!intent.routeId && intent.destinationId && exit.to === intent.destinationId)
          ));
        if (!route) {
          return {
            result: reject(
              intent,
              "route_unavailable",
              "Esa ruta de viaje no está disponible desde la escena actual.",
              state,
              sessionId,
            ),
          };
        }
        const actorIds = [...sheets.keys()];
        const travelEvent = recordIdempotent({
          type: "travel",
          sceneId: scene.id,
          routeId: route.id,
          actorIds: actorIds.length > 0 ? actorIds : [intent.actor],
          cause: { sourceId: intent.actor },
        }, intent.id, "travel");
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [travelEvent.seq],
            summary: summarizeRuleOutcome(travelEvent),
            spentAction: true,
          },
        };
      }

      case "talk": {
        if (!scene) {
          return { result: reject(intent, "invalid_target", "No hay una escena activa para dialogar.", state, sessionId) };
        }
        const npc = intent.npcId ? scene.npcs.get(intent.npcId) : undefined;
        if (!npc) {
          return {
            result: reject(intent, "invalid_target", "Ese personaje no está presente en esta escena.", state, sessionId),
          };
        }
        const mode = intent.dialogueKind ?? (intent.clueId ? "answer" : "banter");
        if (mode === "banter") {
          return {
            result: {
              intentId: intent.id,
              kind: intent.kind,
              actor: intent.actor,
              status: "applied",
              eventSeqs: [],
              summary: `Intercambio con ${npc.name} sin revelaciones ni cambios materiales.`,
              spentAction: false,
            },
          };
        }
        const recipients = [...new Set([intent.actor, ...sheets.keys()])];
        const response = mode === "refusal_boundary"
          ? { kind: "refusal" as const, reason: "boundary" as const }
          : mode === "refusal_gated"
            ? { kind: "refusal" as const, reason: "gated" as const, clueId: intent.clueId ?? "" }
            : { kind: "answer" as const, clueId: intent.clueId ?? "" };
        if (response.kind !== "refusal" || response.reason === "gated") {
          if (!intent.clueId) {
            return {
              result: reject(intent, "invalid_source", "Falta la referencia de pista canónica para el diálogo.", state, sessionId),
            };
          }
        }
        const event = recordIdempotent({
          type: "npc_dialogue",
          sceneId: scene.id,
          npcId: npc.id,
          recipients,
          response,
          cause: { sourceId: intent.actor },
        }, intent.id, "dialogue");
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "help": {
        if (inCombat) {
          const targetId = intent.helpedPlayerId ?? intent.targetId;
          if (!targetId || targetId === intent.actor || !sheets.has(targetId)) {
            return { result: reject(intent, "invalid_target", "Indicá un aliado distinto al que ayudar.", state, sessionId) };
          }
          combatHelperByTarget.set(targetId, intent.actor);
          return {
            result: {
              intentId: intent.id,
              kind: intent.kind,
              actor: intent.actor,
              status: "applied",
              eventSeqs: [],
              summary: `${intent.actor} prepara Ayuda para ${targetId}.`,
              spentAction: true,
            },
          };
        }
        const checkId = intent.checkId;
        const helpedPlayerId = intent.helpedPlayerId ?? intent.targetId;
        if (!checkId || !helpedPlayerId) {
          return {
            result: reject(intent, "invalid_source", "La ayuda requiere una prueba y un aliado válidos.", state, sessionId),
          };
        }
        const checkDef = scene && state.sceneWorld?.scenes.get(scene.id)?.definition.checks?.find(({ id }) => id === checkId);
        const participation = checkDef?.help;
        if (!participation) {
          return {
            result: reject(intent, "invalid_source", "Esta prueba no admite Ayuda autorizada.", state, sessionId),
          };
        }
        const event = recordIdempotent({
          type: "declare_check_help",
          checkId,
          playerId: helpedPlayerId,
          participation,
        }, intent.id, "help", intent.actor);
        helpSeqByTarget.set(`${checkId}:${helpedPlayerId}`, event.seq);
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "check": {
        if (!intent.checkId) {
          return {
            result: reject(intent, "invalid_source", "Falta la prueba canónica de la escena (checkId).", state, sessionId),
          };
        }
        const helpSeq = helpSeqByTarget.get(`${intent.checkId}:${intent.actor}`);
        const event = recordIdempotent({
          type: "resolve_stakes_check",
          playerId: intent.actor,
          checkId: intent.checkId,
          ...(helpSeq !== undefined && { helpSeq }),
          ...(manualRolls && { manual: true }),
        }, intent.id, "stakes-check");
        if (event.type === "roll_requested") {
          return {
            result: {
              intentId: intent.id,
              kind: intent.kind,
              actor: intent.actor,
              status: "awaiting_roll",
              eventSeqs: [event.seq],
              rollId: event.payload.rollId,
              summary: `Esperando tirada ${formatRoll(event.payload.request)} (${event.payload.request.label}).`,
              spentAction: true,
            },
            pendingRollEvent: event,
          };
        }
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "interact": {
        if (!scene) {
          return { result: reject(intent, "invalid_target", "No hay una escena activa.", state, sessionId) };
        }
        const feature = intent.featureId ? scene.features.get(intent.featureId) : undefined;
        if (!feature) {
          return { result: reject(intent, "invalid_target", "Ese elemento no existe en esta escena.", state, sessionId) };
        }
        const transition = intent.transitionId
          ? feature.transitions?.find(({ id }) => id === intent.transitionId)
          : feature.transitions?.filter(({ from }) => from === feature.state).length === 1
            ? feature.transitions.find(({ from }) => from === feature.state)
            : undefined;
        if (!transition) {
          return {
            result: reject(intent, "invalid_source", "No hay una transición autorizada para ese elemento.", state, sessionId),
          };
        }
        if (feature.state === transition.to) {
          return {
            result: reject(intent, "already_resolved", `${feature.name} ya está en estado ${transition.to}.`, state, sessionId),
          };
        }
        if (feature.state !== transition.from) {
          return {
            result: reject(
              intent,
              "invalid_timing",
              `${feature.name} está en estado ${feature.state}, no en ${transition.from}.`,
              state,
              sessionId,
            ),
          };
        }
        const event = recordIdempotent({
          type: "transition_feature",
          sceneId: scene.id,
          featureId: feature.id,
          transitionId: transition.id,
          cause: { sourceId: intent.actor },
        }, intent.id, "feature");
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "flee": {
        if (!inCombat) {
          return { result: reject(intent, "combat_restriction", "Huir solo aplica durante un combate activo.", state, sessionId) };
        }
        const exitId = intent.exitId ?? intent.routeId;
        if (!exitId) {
          return { result: reject(intent, "route_unavailable", "Indicá una salida conectada para huir.", state, sessionId) };
        }
        const helpedBy = combatHelperByTarget.get(intent.actor);
        const event = recordIdempotent({
          type: "resolve_rule",
          action: "flee",
          args: { actorId: intent.actor, exitId, ...(helpedBy && { helpedBy }) },
          ...(manualRolls && { manual: [intent.actor] }),
        }, intent.id, "flee");
        if (event.type === "roll_requested") {
          return {
            result: {
              intentId: intent.id,
              kind: intent.kind,
              actor: intent.actor,
              status: "awaiting_roll",
              eventSeqs: [event.seq],
              rollId: event.payload.rollId,
              summary: `Esperando tirada para huir (${formatRoll(event.payload.request)}).`,
              spentAction: true,
            },
            pendingRollEvent: event,
          };
        }
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "attack": {
        const attacker = resolveCombatant(state, sessionId, intent.actor);
        const target = intent.targetId ? resolveCombatant(state, sessionId, intent.targetId) : undefined;
        if (!attacker) return { result: reject(intent, "invalid_actor", "Atacante desconocido.", state, sessionId) };
        if (!target) return { result: reject(intent, "invalid_target", "Indicá un objetivo válido para atacar.", state, sessionId) };
        if (attacker.sheet.hp <= 0) {
          return { result: reject(intent, "invalid_actor", "El atacante no está en condiciones de atacar.", state, sessionId) };
        }
        const engaged = isEngaged(state, sessionId, attacker.sheet.id, target.sheet.id);
        const distance = combatDistance(attacker.sheet.zone, target.sheet.zone, engaged);
        if (attacker.actorKind === "character") {
          const weapon = WEAPONS[attacker.sheet.inventory.weapons[0] ?? "daga"];
          if (distance > RANGE_LIMIT[weapon.maxRange]) {
            return {
              result: reject(
                intent,
                "out_of_range",
                `${weapon.name} (alcance ${weapon.maxRange}) no llega a ${target.sheet.name}.`,
                state,
                sessionId,
              ),
            };
          }
        }
        const isHero = attacker.actorKind === "character";
        const event = recordIdempotent({
          type: "resolve_rule",
          action: "attack",
          args: {
            attacker,
            target,
            engaged,
            ...(intent.stat && { stat: intent.stat }),
          },
          ...(isHero && manualRolls && { manual: [intent.actor] }),
        }, intent.id, "attack");
        if (event.type === "roll_requested") {
          return {
            result: {
              intentId: intent.id,
              kind: intent.kind,
              actor: intent.actor,
              status: "awaiting_roll",
              eventSeqs: [event.seq],
              rollId: event.payload.rollId,
              summary: `Esperando tirada de ataque (${formatRoll(event.payload.request)}).`,
              spentAction: true,
            },
            pendingRollEvent: event,
          };
        }
        syncCombatSheets(event, intent.id, "attack");
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "skill": {
        const hero = sheets.get(intent.actor);
        if (!hero) return { result: reject(intent, "invalid_actor", "Héroe desconocido.", state, sessionId) };
        const skillId = intent.abilityId;
        if (!skillId || !hero.jobSkills.includes(skillId) || !Object.hasOwn(JOB_SKILLS, skillId)) {
          return {
            result: reject(intent, "invalid_source", "El héroe no posee esa habilidad de profesión.", state, sessionId),
          };
        }
        const skill = JOB_SKILLS[skillId];
        if (hero.mp < skill.mpCost) {
          return {
            result: reject(
              intent,
              "insufficient_mp",
              `No alcanza el maná para ${skill.name} (tenés ${hero.mp} PM, requiere ${skill.mpCost} PM).`,
              state,
              sessionId,
            ),
          };
        }
        const target = intent.targetId ? resolveCombatant(state, sessionId, intent.targetId) : undefined;
        if (intent.targetId && !target) {
          return { result: reject(intent, "invalid_target", "Objetivo no encontrado para la habilidad.", state, sessionId) };
        }
        if (target) {
          const engaged = isEngaged(state, sessionId, hero.id, target.sheet.id);
          const distance = combatDistance(hero.zone, target.sheet.zone, engaged);
          const maxRange = SKILL_RANGES[skillId] ?? "cerca";
          if (distance > RANGE_LIMIT[maxRange]) {
            return {
              result: reject(
                intent,
                "out_of_range",
                `${skill.name} (alcance ${maxRange}) no llega a ${target.sheet.name}.`,
                state,
                sessionId,
              ),
            };
          }
        }
        const engaged = target ? isEngaged(state, sessionId, hero.id, target.sheet.id) : false;
        const event = recordIdempotent({
          type: "resolve_rule",
          action: "use_skill",
          args: {
            actor: hero,
            skillId,
            ...(target && { target }),
            engaged,
          },
          ...(manualRolls && { manual: [hero.id] }),
        }, intent.id, "skill");
        if (event.type === "roll_requested") {
          return {
            result: {
              intentId: intent.id,
              kind: intent.kind,
              actor: intent.actor,
              status: "awaiting_roll",
              eventSeqs: [event.seq],
              rollId: event.payload.rollId,
              summary: `Esperando tirada para ${skill.name} (${formatRoll(event.payload.request)}).`,
              spentAction: true,
            },
            pendingRollEvent: event,
          };
        }
        syncCombatSheets(event, intent.id, "skill");
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "item": {
        const hero = sheets.get(intent.actor);
        if (!hero) return { result: reject(intent, "invalid_actor", "Héroe desconocido.", state, sessionId) };
        const parsedItem = consumableIdSchema.safeParse(intent.itemId);
        if (!parsedItem.success) {
          return { result: reject(intent, "invalid_source", "Ese objeto no es un consumible válido.", state, sessionId) };
        }
        const itemId = parsedItem.data;
        if ((hero.inventory.consumables[itemId] ?? 0) <= 0) {
          return {
            result: reject(intent, "missing_item", `No te queda ${itemId} en el inventario.`, state, sessionId),
          };
        }
        const target = intent.targetId ? sheets.get(intent.targetId) : hero;
        if (!target) {
          return { result: reject(intent, "invalid_target", "No se encontró el destinatario del objeto.", state, sessionId) };
        }
        const event = recordIdempotent({
          type: "resolve_rule",
          action: "use_item",
          args: { actor: hero, itemId, target },
          ...(manualRolls && { manual: [hero.id] }),
        }, intent.id, "item");
        if (event.type === "roll_requested") {
          return {
            result: {
              intentId: intent.id,
              kind: intent.kind,
              actor: intent.actor,
              status: "awaiting_roll",
              eventSeqs: [event.seq],
              rollId: event.payload.rollId,
              summary: `Esperando tirada para usar ${itemId} (${formatRoll(event.payload.request)}).`,
              spentAction: true,
            },
            pendingRollEvent: event,
          };
        }
        syncCombatSheets(event, intent.id, "item");
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "defend": {
        if (!inCombat) {
          return { result: reject(intent, "combat_restriction", "Esquivar solo aplica durante un combate.", state, sessionId) };
        }
        const hero = sheets.get(intent.actor);
        if (!hero || hero.hp <= 0 || hero.caido) {
          return { result: reject(intent, "invalid_actor", "El personaje no puede esquivar en su estado actual.", state, sessionId) };
        }
        const event = recordIdempotent({
          type: "resolve_rule",
          action: "dodge",
          args: { actorId: hero.id },
        }, intent.id, "dodge");
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "rest": {
        if (inCombat) {
          return { result: reject(intent, "combat_restriction", "No podés descansar durante un combate.", state, sessionId) };
        }
        const hero = sheets.get(intent.actor);
        if (!hero || hero.deathSaves.dead) {
          return { result: reject(intent, "invalid_actor", "El personaje no puede descansar.", state, sessionId) };
        }
        const restKind = intent.restKind ?? "corto";
        const event = recordIdempotent({
          type: "resolve_rule",
          action: "rest",
          args: { character: hero, restKind },
        }, intent.id, "rest");
        syncCombatSheets(event, intent.id, "rest");
        return {
          result: {
            intentId: intent.id,
            kind: intent.kind,
            actor: intent.actor,
            status: "applied",
            eventSeqs: [event.seq],
            summary: summarizeRuleOutcome(event),
            spentAction: true,
          },
        };
      }

      case "stunt": {
        const source = intent.stuntSource;
        if (!source) {
          return {
            result: reject(
              intent,
              "invalid_source",
              "Una maniobra improvisada (stunt) requiere citar una fuente canónica (habilidad, objeto o elemento de escena).",
              state,
              sessionId,
            ),
          };
        }
        if (source.kind === "feature") {
          return adjudicateIntent(
            { ...intent, kind: "interact", featureId: source.id, transitionId: source.transitionId ?? intent.transitionId },
            state,
            sessionId,
            manualRolls,
            recordIdempotent,
            syncCombatSheets,
            helpSeqByTarget,
            combatHelperByTarget,
          );
        }
        if (source.kind === "skill") {
          return adjudicateIntent(
            { ...intent, kind: "skill", abilityId: source.id },
            state,
            sessionId,
            manualRolls,
            recordIdempotent,
            syncCombatSheets,
            helpSeqByTarget,
            combatHelperByTarget,
          );
        }
        return adjudicateIntent(
          { ...intent, kind: "item", itemId: source.id },
          state,
          sessionId,
          manualRolls,
          recordIdempotent,
          syncCombatSheets,
          helpSeqByTarget,
          combatHelperByTarget,
        );
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      result: reject(intent, classifyError(message), message, state, sessionId),
    };
  }
}

export function deterministicOutcomeFallback(execution: PlanExecutionResult): string {
  if (execution.clarification) {
    const readings = execution.clarification.readings.map((r, i) => `${i + 1}) ${r}`).join(" ");
    return `${execution.clarification.question} ${readings}`;
  }
  const parts: string[] = [];
  for (const r of execution.results) {
    if (r.kind === "query" && r.queryAnswer) {
      parts.push(r.queryAnswer);
    } else if (r.status === "applied" && r.summary) {
      parts.push(r.summary);
    } else if (r.status === "awaiting_roll" && execution.pendingRoll?.intentId === r.intentId) {
      parts.push(`Tirá ${execution.pendingRoll.roll} (${execution.pendingRoll.label}). ${execution.pendingRoll.instructions}`);
    } else if (r.status === "rejected" && r.rejection) {
      const alts = r.rejection.alternatives.length ? ` Opciones: ${r.rejection.alternatives.slice(0, 3).join("; ")}.` : "";
      parts.push(`${r.rejection.message}${alts}`);
    }
  }
  return parts.join(" ") || "El turno se resolvió sin cambios nuevos.";
}

const narratorInstructions = `Sos el narrador de Astarion v2. Narrá en español rioplatense, con voseo, en tono de fantasía oscura.
Reglas estrictas:
- Narrá ÚNICAMENTE los resultados confirmados en outcome. No inventes tiradas, daño, curación, promesas, pistas ni cambios de estado que no figuren en results o events.
- Si un intent fue rejected, contá brevemente el obstáculo en la ficción y mencioná una alternativa legal de alternatives sin asumir que el jugador la eligió.
- Si un intent está awaiting_roll, indicá brevemente qué se está intentando y la tirada pendiente.
- Mantené la narración concisa (2 a 4 oraciones), sin encabezados ni listas con viñetas.`;

export async function narrateTurnOutcome(
  model: DmModel,
  params: {
    state: Projection;
    sessionId: string;
    execution: PlanExecutionResult;
  },
): Promise<string> {
  const { execution, state, sessionId } = params;
  if (execution.clarification && execution.results.length === 0) {
    return deterministicOutcomeFallback(execution);
  }
  const queryParts = execution.results
    .filter((r) => r.kind === "query" && r.queryAnswer)
    .map((r) => r.queryAnswer!);
  const nonQueries = execution.results.filter((r) => r.kind !== "query");
  if (nonQueries.length === 0) {
    return queryParts.join(" ") || deterministicOutcomeFallback(execution);
  }

  const scene = projectScene(state, sessionId);
  const sheets = projectCharacterSheets(state);
  const payload = {
    scene: scene ? {
      id: scene.id,
      name: scene.name,
      question: scene.question,
      sensoryFrame: scene.sensoryFrame ?? null,
    } : null,
    party: [...sheets.values()].map(({ id, name, hp, maxHp, mp, maxMp }) => ({ id, name, hp, maxHp, mp, maxMp })),
    results: nonQueries.map((r) => ({
      intentId: r.intentId,
      kind: r.kind,
      actor: r.actor,
      actorName: sheets.get(r.actor)?.name ?? r.actor,
      status: r.status,
      summary: r.summary,
      rejection: r.rejection,
    })),
    pendingRoll: execution.pendingRoll ?? null,
  };

  try {
    const narrator = model.narrator ?? model;
    const reply = await withModelRole("narrator", () =>
      narrator.generate(narratorInstructions, [{ role: "user", text: JSON.stringify(payload) }], []));
    const prose = reply.text?.trim();
    if (prose) {
      return [...queryParts, prose].join("\n\n");
    }
  } catch {
    // Fall back to deterministic outcome rendering on narrator failure
  }
  return deterministicOutcomeFallback(execution);
}
