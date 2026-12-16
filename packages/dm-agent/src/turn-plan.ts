import { dealStruck, inspirationBalance, projectScene, routeBlocker, stakesCheckBlocker } from "@astarion/engine";
import type { CanonEvent, Projection } from "@astarion/engine";
import { characterSheetSchema, JOB_SKILLS, WEAPONS } from "@astarion/engine/rulesets/d20";
import type { CharacterSheet } from "@astarion/engine/rulesets/d20";
import { idSchema } from "@astarion/package-schema";
import { z } from "zod";
import type { DmModel, Message, Tool } from "./model.js";
import { withModelRole } from "./observability.js";

export const TURN_PLAN_KINDS = [
  "attack",
  "skill",
  "item",
  "stunt",
  "move_local",
  "travel",
  "check",
  "talk",
  "help",
  "flee",
  "interact",
  "query",
  "defend",
  "rest",
  "support",
] as const;

export type TurnPlanKind = (typeof TURN_PLAN_KINDS)[number];

export const REJECTION_CODES = [
  "action_budget_exhausted",
  "movement_budget_exhausted",
  "insufficient_mp",
  "missing_item",
  "out_of_range",
  "invalid_target",
  "invalid_source",
  "invalid_actor",
  "invalid_timing",
  "combat_restriction",
  "route_unavailable",
  "already_resolved",
  "dependency_not_met",
  "gate_closed",
  "roll_pending",
  "rule_rejected",
  "party_split",
] as const;

export type RejectionCode = (typeof REJECTION_CODES)[number];

const zoneSchema = z.enum(["cuerpo_a_cuerpo", "cerca", "lejos"]);
const statSchema = z.enum(["FUE", "AGI", "PER", "VIT", "INT"]);
const dialogueKindSchema = z.enum(["answer", "agenda", "fear", "refusal_boundary", "refusal_gated", "refusal_unknown", "offer", "deal", "acknowledge", "escort", "part", "threat", "plea", "banter", "farewell"]);

export const stuntSourceSchema = z.strictObject({
  kind: z.enum(["skill", "item", "feature"]),
  id: idSchema,
  transitionId: idSchema.optional(),
});

export const fallbackRuleSchema = z.strictObject({
  intentId: idSchema,
  onRejection: z.array(z.enum(REJECTION_CODES)).min(1).optional(),
});

export const turnPlanIntentSchema = z.strictObject({
  id: idSchema,
  kind: z.enum(TURN_PLAN_KINDS),
  actor: idSchema,
  span: z.string().trim().min(1).max(300),
  dependsOn: z.array(idSchema).optional(),
  fallbackFor: fallbackRuleSchema.optional(),
  targetId: idSchema.optional(),
  abilityId: idSchema.optional(),
  itemId: idSchema.optional(),
  featureId: idSchema.optional(),
  transitionId: idSchema.optional(),
  checkId: idSchema.optional(),
  inspiration: z.literal(true).optional(),
  participation: z.string().trim().min(1).max(160).optional(),
  supportAction: z.enum(["cover", "guard", "watch", "listen", "assist"]).optional(),
  helpedPlayerId: idSchema.optional(),
  npcId: idSchema.optional(),
  dialogueKind: dialogueKindSchema.optional(),
  clueId: idSchema.optional(),
  offerId: idSchema.optional(),
  escort: z.literal(true).optional(),
  routeId: idSchema.optional(),
  exitId: idSchema.optional(),
  carryId: idSchema.optional(),
  destinationId: idSchema.optional(),
  zone: zoneSchema.optional(),
  moveAction: z.enum(["step", "stand_up", "engage", "disengage"]).optional(),
  restKind: z.enum(["corto", "largo"]).optional(),
  stat: statSchema.optional(),
  question: z.string().trim().min(1).max(400).optional(),
  stuntSource: stuntSourceSchema.optional(),
});

export type TurnPlanIntent = z.infer<typeof turnPlanIntentSchema>;

export const clarificationSchema = z.strictObject({
  seat: idSchema,
  question: z.string().trim().min(1).max(240),
  readings: z.array(z.string().trim().min(1).max(120)).min(2).max(4),
});

export type Clarification = z.infer<typeof clarificationSchema>;

export const turnPlanDraftSchema = z.strictObject({
  intents: z.array(turnPlanIntentSchema).max(24),
  clarification: clarificationSchema.optional(),
}).superRefine((plan, ctx) => {
  const seen = new Set<string>();
  for (let i = 0; i < plan.intents.length; i++) {
    const intent = plan.intents[i];
    if (seen.has(intent.id)) {
      ctx.addIssue({ code: "custom", path: ["intents", i, "id"], message: `Duplicate intent id: ${intent.id}` });
    }
    for (const dep of intent.dependsOn ?? []) {
      if (!seen.has(dep)) {
        ctx.addIssue({ code: "custom", path: ["intents", i, "dependsOn"], message: `Dependency ${dep} must precede ${intent.id}` });
      }
    }
    if (intent.fallbackFor && !seen.has(intent.fallbackFor.intentId)) {
      ctx.addIssue({
        code: "custom", path: ["intents", i, "fallbackFor", "intentId"],
        message: `Fallback target ${intent.fallbackFor.intentId} must precede ${intent.id}`,
      });
    }
    seen.add(intent.id);
  }
});

export type TurnPlanDraft = z.infer<typeof turnPlanDraftSchema>;

export const turnPlanSchema = z.strictObject({
  runId: z.string().min(1),
  turn: z.int().positive(),
  sequence: z.int().nonnegative(),
  inputs: z.array(z.strictObject({ seat: idSchema, text: z.string().trim().min(1).max(1000) })),
  intents: z.array(turnPlanIntentSchema).max(24),
  clarification: clarificationSchema.optional(),
});

export type TurnPlan = z.infer<typeof turnPlanSchema>;

export type IntentRejection = {
  code: RejectionCode;
  message: string;
  alternatives: string[];
  obstacle?: string;
};

export type IntentResult = {
  intentId: string;
  kind: TurnPlanKind;
  actor: string;
  status: "applied" | "rejected" | "not_chosen" | "awaiting_roll";
  eventSeqs: number[];
  rollId?: string;
  rejection?: IntentRejection;
  queryAnswer?: string;
  summary?: string;
  deferredAttack?: string;
  spentAction?: boolean;
  /** Seq of the earlier utterance a repeated question is answered with, instead of a new line. */
  repeatOf?: number;
};

export const PRIMARY_ACTION_KINDS: ReadonlySet<TurnPlanKind> = new Set([
  "attack",
  "skill",
  "item",
  "stunt",
  "check",
  "talk",
  "help",
  "flee",
  "interact",
  "defend",
  "rest",
  "support",
]);

const PLAN_TOOL_NAME = "submit_turn_plan";

function buildPlanTool(): Tool {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(turnPlanDraftSchema, { target: "draft-7", io: "input" });
  return {
    name: PLAN_TOOL_NAME,
    description: "Devolvé el TurnPlan estructurado para las declaraciones de este turno. No ejecuta mutaciones ni tiradas.",
    parameters,
  };
}

const planTools: readonly Tool[] = [buildPlanTool()];

const plannerInstructions = `Sos el planificador (Brain) de Astarion v2. Tu único trabajo es traducir las declaraciones de los jugadores en un TurnPlan tipado llamando a ${PLAN_TOOL_NAME}.
Reglas estrictas:
- Catálogo cerrado de intents (usá SOLO estos kinds): ${TURN_PLAN_KINDS.join(", ")}.
- Nunca inventes daño, curación, costos, resultados de tiradas ni cambios de estado. Usá únicamente referencias canónicas presentes en el contexto (IDs de habilidades, objetos, features, transiciones, pruebas, PNJs, pistas, rutas y salidas).
- Conservá el orden declarado por cada jugador. En combate, el movimiento local (move_local) precede a la acción si el jugador pide moverse antes de actuar; indicá dependsOn cuando un paso depende de otro.
- Fallback autorizado: usá fallbackFor SOLO cuando el jugador autorizó explícitamente una alternativa condicional (por ejemplo, "si no tengo maná, esquivo"). Nunca inventes un fallback no autorizado por el jugador.
- Si el jugador pide más de una acción primaria sin condición ("ataco y además lanzo un hechizo"), incluí ambas en orden para que el motor aplique el límite de una acción y reporte el rechazo con claridad; no silencies ni sustituyas acciones.
- Consultas (query): kind:"query" es SOLO una pregunta fuera de personaje sobre la propia ficha (PV, PM, habilidades, alcances, entrenamiento) o sobre las reglas (qué dado se tira, cómo funciona una prueba, ventaja, acciones por turno, qué pasa a 0 PV, experiencia y niveles). Si además declara una acción, separalos en un intent kind:"query" (con question) y el intent de la acción.
- Preguntas dentro de la ficción no son query: preguntarle algo a un PNJ presente es kind:"talk"; mirar, revisar o buscar un hallazgo concreto es kind:"check" si corresponde una prueba de scene.checks (o kind:"interact" si una transición lo resuelve). Una pregunta a los compañeros es charla de mesa y no lleva intent.
- Posturas y apoyo: no omitas las declaraciones claras que no requieren tirar. Usá kind:"support" con supportAction:"cover" para cubrir al grupo, "guard" para montar guardia o mantenerse cerca protegiendo a alguien, "watch" para hacer de vigía, "listen" para ponerse a escuchar y "assist" para apoyar una maniobra sin una Ayuda autorizada. Conservá el detalle declarado en span. No son ataques, Esquivar ni maniobras que cambien el estado del lugar. En combate, "me cubro de los bastonazos" o esquivar para protegerse a sí mismo es kind:"defend".
  - "Me quedo cerca de Mara" o "me quedo junto a la reja con el mandoble listo" son "guard": incluí el targetId de Mara o el featureId de la reja. "Me pongo junto a Mara" sí declara un movimiento.
- Posición en combate: si dice que se pone junto a un aliado o que avanza un tramo hacia un enemigo, usá kind:"move_local", moveAction:"step" y targetId como referencia (zone opcional; sin zone, el motor da un paso hacia esa referencia). Esto no traba combate, incluso en la misma zona. Solo si explícitamente busca trabarse cuerpo a cuerpo con un enemigo, usá moveAction:"engage" con ese targetId. Si se queda donde ya está para cubrir o vigilar, es support, no un movimiento obligatorio.
  - Si declara que retrocede o se destraba sin salir de la escena ("retrocedo junto a Mara"), usá moveAction:"disengage" con el aliado como referencia, si lo nombra. Si no da destino ni referencia, omití zone y targetId: el motor retrocede un tramo si hay espacio. "Me pongo junto a Mara" sin retirada es "step" y en la misma zona conserva la traba existente.
- Movimiento: move_local es dentro de la escena o entre zonas en combate; travel es tomar una ruta de reachableExits (routeId) fuera de combate, sea cual sea su method; solo las rutas con open:true están abiertas y needs dice qué falta en las demás. Rodear o explorar el lugar actual nunca es travel. El grupo viaja junto: un travel es la decisión de ese héroe solamente. Agregá un intent travel (misma routeId) por cada héroe cuyo jugador dice que va o sigue a otro ("voy con Ana", "la seguimos", "vamos"), aunque también haga otra cosa antes de salir; nunca para un héroe cuyo jugador declaró otra cosa sin decir que va. heldDepartures son los viajes que el turno anterior dejó esperando al grupo: si un jugador dice que va o sigue a ese líder ("voy con Ana", "vamos con ella"), usá la routeId de ese líder aunque haya varias salidas abiertas.
- Huir (flee): en combate, si el jugador declara huir o escapar por una salida, usá kind:"flee" con exitId de reachableExits. Si declara que carga a un aliado caído para llevárselo, incluí carryId (ID de ese aliado) en el mismo intent; no inventes una huida separada para el aliado.
- Diálogo: hablar con un PNJ presente es kind:"talk" con npcId. Elegí dialogueKind por lo que preguntó o dijo el jugador, no por lo que el PNJ podría ofrecer. No contestes una pregunta con un trato no relacionado.
  - Un saludo de despedida o un agradecimiento al salir ("Gracias, Nerea") es "farewell", separado de travel y antes de salir. No es una petición, una prueba ni "part", que cambia una escolta.
  - Preguntas y entregas: "answer" con clueId para una pista que responde la pregunta o cumple una entrega/revelación prometida (p. ej. abrir una carta tras una escolta) y tiene gate abierto; "refusal_gated" con clueId si esa pista tiene gate cerrado; "agenda" si pregunta por want, "fear" si pregunta por fear, "refusal_boundary" si lo pedido cruza boundary y "refusal_unknown" si no hay respuesta en canon. "banter" es charla sin una pregunta concreta. No inventes una pista ni uses otra pista o el boundary para esquivar la pregunta.
  - Negociación: "offer" con offerId solo si los términos responden a lo que el jugador plantea (pide ayuda, paso o algo que el PNJ controla, ofrece sus propios términos antes de pelear, o falta entregar algo que el trato exige en el acto). "deal" con offerId solo si acepta explícitamente y cumple lo que debe entregar o mostrar en el acto; para un compromiso futuro (p. ej. escoltar al PNJ) alcanza con comprometerse. Si offers[].status es "struck", ese trato sigue vigente: usá "acknowledge" con offerId si preguntan por el trato, por lo pactado o vuelven a aceptar; nunca lo vuelvas a ofrecer, sellar o condicionar. "proposed" significa que se propuso pero aún no se selló.
  - Escolta: si un trato que se acaba de aceptar incluye que ese PNJ se suma al grupo para viajar juntos, agregá escort:true al mismo "deal". Si ya tiene escorting:true, sellá cualquier trato nuevo sin volver a sumarlo. Para un acuerdo explícito de viajar juntos sin sellar un trato nuevo, usá "escort"; no lo uses para una propuesta todavía abierta ni si contradice los límites del PNJ. Un PNJ con escorting:true sigue al grupo sin declaraciones nuevas, hasta que explícitamente acuerden separarse con "part" (p. ej. al dejarlo en un lugar seguro tras cumplir el trato). Nunca lo despidas solo porque cambió la escena.
  - "threat" para intimidar y "plea" para suplicar o persuadir al PNJ de ceder. El motor usa su prueba de intimidar o persuadir si existe, o su boundary si no.
  - Si varios héroes le preguntan lo mismo al mismo PNJ en un turno, emití un solo talk: la respuesta es para todo el grupo. Acercarse a un PNJ presente es kind:"move_local" con targetId = id del PNJ.
- Pruebas y Ayuda: en exploración, usá kind:"check" con un checkId autorizado de scene.checks; si el héroe figura en unavailableFor de esa prueba, no la uses para él (salvo que el motivo diga "without new Ayuda" y otro héroe declare Ayuda en esa prueba este turno): buscá otro héroe, otra prueba, una ruta abierta de reachableExits o la acción que la ficción pide. Si otro héroe declara ayudar en esa prueba, agregá un intent kind:"help" (con checkId, helpedPlayerId y participation) ANTES del intent kind:"check". Si el jugador dice que gasta su Inspiración, agregá inspiration:true a ese intent kind:"check" o kind:"attack" aunque su héroe tenga inspiration 0: el motor rechaza el gasto sin tirar y la acción queda disponible. Nunca agregues inspiration:true si el jugador no lo dijo.
  - Si varios héroes ayudan en la misma prueba, agregá un intent help para cada uno y una sola prueba para quien la lidera; la Ventaja no se acumula.
- Combate: para atacar con el arma usá kind:"attack" con targetId; habilidades de profesión, kind:"skill" con abilityId de jobSkills (y targetId si apunta a alguien); pociones, kind:"item" con itemId de consumables (targetId opcional, por defecto el propio héroe). En combate, los objetivos enemigos son combat.monsters. Fuera de combate, atacar o usar una habilidad hostil contra un PNJ presente de scene.npcs (targetId = id del PNJ) abre el combate: el motor tira iniciativa. Nunca ataques ni hables con un PNJ con disposition "defeated". El motor acerca al héroe cuerpo a cuerpo si todavía no usó su movimiento.
- Interacción directa con Features: usá kind:"interact" con featureId y transitionId para la transición sin prueba, o kind:"stunt" con stuntSource para la maniobra improvisada. Asigná la transición al héroe que declara hacer la maniobra concreta; una intención general de ayudar o lograr el mismo objetivo no equivale a esa maniobra. Si un héroe sujeta, ilumina o cubre mientras otro hace el cambio, no le asignes al primero la transición del segundo, ni como stunt. Usá Ayuda solo para una prueba que la admita. Si no queda claro quién hace el cambio, preguntá en vez de decidirlo por el orden de las declaraciones.
- Si declaran pasos distintos sobre el mismo feature, indicá el transitionId de cada paso según lo que dijo el héroe. Una transición cuyo from todavía no coincide con state requiere un paso previo que la habilite; no la uses para convertir dos intentos de la misma maniobra en pasos distintos.
- Ambigüedad genuina: si una declaración no puede mapearse sin adivinar, usá clarification con el seat de quien la hizo, una sola pregunta breve y 2-4 lecturas concretas. La mesa lee la pregunta y las lecturas textualmente: escribilas dentro de la ficción, sin preámbulo, IDs ni explicaciones sobre requisitos de salidas, transiciones o el plan. Un camino cerrado no vuelve ambigua una maniobra independiente que sí se puede hacer. Omití solo la acción ambigua y las que dependen de aclararla. Incluí en intents todas las acciones independientes y claras del turno, incluso otras acciones de ese mismo seat. Dejá intents vacío solo si no queda ninguna.
- Respuesta a una aclaración: si un input trae clarification, interpretá su text como posible respuesta a esa pregunta. selectedReading, si aparece, ya indica la opción que eligió; si no, reconocé cuando el jugador nombra o describe una de las readings. Aplicá la elección a la parte pendiente de originalText, sin repetir los plannedSpans que ya se procesaron. Si el jugador cambia de tema, respondé solo a su nueva declaración. Nunca uses la aclaración de un seat para otro.`;

export function projectCharacterSheets(state: Projection): Map<string, CharacterSheet> {
  const result = new Map<string, CharacterSheet>();
  for (const [id, { sheet }] of state.party) {
    const parsed = characterSheetSchema.safeParse(sheet);
    if (parsed.success && parsed.data.id === id) result.set(id, parsed.data);
  }
  return result;
}

type Route = NonNullable<Projection["sceneWorld"]>["topology"]["routes"][number];

/** The scene a travel intent heads for, by its destination or its route. */
export function travelDestination(state: Projection, { destinationId, routeId }: Pick<TurnPlanIntent, "destinationId" | "routeId">) {
  return destinationId ?? state.sceneWorld?.topology.routes.find(({ id }) => id === routeId)?.to;
}

export type HeldDeparture = Pick<TurnPlanIntent, "actor" | "routeId" | "destinationId">;

type PendingClarification = Clarification & { originalText: string; plannedSpans: string[] };

export function pendingClarification(plan: TurnPlan): PendingClarification | undefined {
  const clarification = plan.clarification;
  const input = clarification && plan.inputs.find(({ seat }) => seat === clarification.seat);
  if (!clarification || !input) return undefined;
  return {
    ...clarification,
    originalText: input.text,
    plannedSpans: plan.intents.filter(({ actor }) => actor === input.seat).map(({ span }) => span),
  };
}

function clarificationContext({ seat: _seat, originalText, question, readings, plannedSpans }: PendingClarification, reply: string) {
  const choice = reply.toLowerCase().trim().replace(/[.!)]$/u, "");
  const number = /^(?:opci[oó]n\s+)?([1-4])$/u.exec(choice)?.[1];
  const index = number ? Number(number) - 1
    : ["primera", "segunda", "tercera", "cuarta"].indexOf(choice.replace(/^la\s+/u, ""));
  const selectedReading = readings[index];
  return { originalText, question, readings, plannedSpans, ...(selectedReading && { selectedReading }) };
}

/** The travels a turn left waiting for the table, so a later "voy con Ana" can follow the way Ana chose. */
export function heldDepartures(plan: TurnPlan, results: readonly IntentResult[]): HeldDeparture[] {
  return results.flatMap(({ intentId, rejection }) => {
    const travel = rejection?.code === "party_split" ? plan.intents.find(({ id }) => id === intentId) : undefined;
    return travel ? [{ actor: travel.actor, routeId: travel.routeId, destinationId: travel.destinationId }] : [];
  });
}

/** What the fiction still asks before the party can take an authored route, or undefined once the engine opens it. */
export function routeNeed(state: Projection, sessionId: string, route: Route): string | undefined {
  const world = state.sceneWorld;
  if (!world || !routeBlocker(world, sessionId, route)) return undefined;
  switch (route.method) {
    case "investigation":
      return "descubrir la pista que marca ese camino";
    case "stealth":
      return `terminar de preparar ${world.scenes.get(route.from)?.features.get(route.featureId)?.name ?? route.featureId}`;
    case "social": {
      const npc = world.npcs.get(route.npcId);
      const terms = npc?.offers.find(({ id }) => id === route.offerId)?.terms;
      return `cerrar el trato con ${npc?.name ?? route.npcId}${terms ? `: «${terms}»` : ""}`;
    }
    case "fail_forward":
      return "que la presión de la escena se desborde";
    case "combat":
      return `vencer a ${world.npcs.get(route.npcId)?.name ?? route.npcId}`;
    case "travel":
      return undefined;
  }
}

export type PlanContext = ReturnType<typeof buildPlanContext>;

export function buildPlanContext(
  state: Projection,
  events: readonly CanonEvent[],
  sessionId: string,
  inputs: readonly { seat: string; text: string }[],
  held: readonly HeldDeparture[] = [],
  clarification?: PendingClarification,
) {
  const scene = projectScene(state, sessionId);
  const world = state.sceneWorld;
  const session = state.sessions.get(sessionId);
  const combat = session?.combat;
  const sheets = projectCharacterSheets(state);
  const seatSet = new Set(inputs.map(({ seat }) => seat));

  const party = [...sheets.values()].map((hero) => ({
    id: hero.id,
    name: hero.name,
    job: hero.job,
    hp: hero.hp,
    maxHp: hero.maxHp,
    mp: hero.mp,
    maxMp: hero.maxMp,
    inspiration: inspirationBalance(state, hero.id),
    zone: scene?.positions.get(hero.id) ?? hero.zone,
    caido: hero.caido,
    escapedTo: session?.escapePositions?.get(hero.id)?.destinationId ?? null,
    conditions: hero.conditions.map(({ kind }) => kind),
    weapons: hero.inventory.weapons.map((id) => ({ id, name: WEAPONS[id].name, range: WEAPONS[id].maxRange })),
    jobSkills: hero.jobSkills.flatMap((id) => {
      const skill = JOB_SKILLS[id];
      return skill ? [{ id, name: skill.name, mpCost: skill.mpCost }] : [];
    }),
    consumables: Object.entries(hero.inventory.consumables).filter(([, qty]) => qty > 0)
      .map(([id, qty]) => ({ id, qty })),
    trainedSkills: hero.trainedSkills,
  }));

  const sceneContext = scene && world ? {
    id: scene.id,
    name: scene.name,
    question: scene.question,
    sensoryFrame: scene.sensoryFrame ?? null,
    terminal: scene.terminal,
    features: [...scene.features.values()].map((feature) => ({
      id: feature.id,
      name: feature.name,
      state: feature.state,
      transitions: (feature.transitions ?? [])
        .map(({ id, from, to, action }) => ({ id, from, to, action })),
    })),
    checks: (world.scenes.get(scene.id)?.definition.checks ?? []).map((check) => ({
      id: check.id,
      target: check.target,
      stat: check.stat,
      skill: check.skill ?? null,
      dc: check.dc,
      reason: check.reason,
      help: check.help ?? null,
      unavailableFor: party.flatMap(({ id }) => {
        const reason = stakesCheckBlocker(state, { sessionId, actor: id }, id, check.id);
        return reason ? [{ heroId: id, reason }] : [];
      }),
    })),
    npcs: [...scene.npcs.values()].map((npc) => {
      const askClues = [...world.clues.values()].flatMap(({ definition }) => {
        const local = definition.discoveries.filter((discovery) =>
          discovery.topologyId === world.topology.id
          && discovery.sceneId === scene.id
          && discovery.method === "ask"
          && discovery.npcId === npc.id);
        const routes = local.length ? local
          : npc.escorting ? definition.discoveries.filter((discovery) =>
            discovery.topologyId === world.topology.id
            && discovery.method === "ask"
            && discovery.npcId === npc.id
            && !discovery.gate).slice(0, 1) : [];
        return routes
          .map((discovery) => {
            if (discovery.method !== "ask") return null;
            const gateOpen = !discovery.gate
              || scene.features.get(discovery.gate.featureId)?.state === discovery.gate.state;
            return {
              clueId: definition.id,
              fact: definition.fact,
              gateOpen,
              ...(discovery.gate && { gateFeatureId: discovery.gate.featureId, gateRequiredState: discovery.gate.state }),
            };
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
      });
      return {
        id: npc.id,
        name: npc.name,
        archetype: npc.archetype,
        disposition: npc.disposition,
        escorting: npc.escorting,
        want: npc.want,
        fear: npc.fear,
        boundary: npc.boundary,
        offers: npc.offers.map(({ id, terms, cost }) => {
          const history = world.npcs.get(npc.id);
          const proposed = history?.utterances.some((entry) => entry.sessionId === sessionId
            && entry.response?.kind === "offer" && entry.response.offerId === id);
          const status = dealStruck(history, sessionId, id) ? "struck" : proposed ? "proposed" : "open";
          return { id, terms, cost, status };
        }),
        askClues,
      };
    }),
    clocks: [...scene.clocks.values()].map(({ id, name, progress, segments, signal }) => ({
      id, name, progress, segments, signal,
    })),
    reachableExits: scene.reachableExits.map((route) => {
      const needs = routeNeed(state, sessionId, route);
      return {
        id: route.id,
        to: route.to,
        toName: world.scenes.get(route.to)?.definition.name ?? route.to,
        method: route.method,
        open: !needs,
        ...(needs && { needs }),
      };
    }),
    knownClues: [...scene.clues.entries()].map(([id, { fact, discoveries }]) => ({
      id,
      fact,
      knownBy: [...new Set(discoveries.flatMap(({ recipients }) => recipients))].filter((r) => seatSet.has(r) || sheets.has(r)),
    })),
  } : null;

  const actionState = state.sceneWorld?.actions.get(sessionId);
  const combatContext = combat ? {
    active: true,
    round: combat.round,
    currentActor: combat.actor,
    order: combat.order.filter(({ active }) => active).map(({ id }) => id),
    monsters: actionState
      ? [...actionState.monsters.values()].filter(({ id }) => combat.order.some((entry) => entry.id === id && entry.active)).map((monster) => ({
        id: monster.id, name: monster.name, hp: monster.hp, maxHp: monster.maxHp,
        zone: actionState.positions.get(monster.id) ?? monster.zone, isBoss: monster.isBoss,
        escapeRestriction: monster.escapeRestriction ?? null,
      }))
      : [],
    engagements: actionState ? [...actionState.engagements.entries()] : [],
    spentActors: actionState ? [...actionState.actions.entries()].filter(([, s]) => s.used > 0).map(([actor]) => actor) : [],
  } : { active: false };

  const heldContext = held.flatMap(({ actor, routeId, destinationId }) => {
    const exit = scene?.reachableExits.find((route) => routeId ? route.id === routeId : route.to === destinationId);
    const leader = sheets.get(actor);
    return exit && leader ? [{ leaderId: actor, leaderName: leader.name, routeId: exit.id, to: exit.to }] : [];
  });

  return {
    sequence: events.at(-1)?.seq ?? state.seq,
    scene: sceneContext,
    combat: combatContext,
    party,
    heldDepartures: heldContext,
    inputs: inputs.map((input) => clarification?.seat === input.seat
      ? { ...input, clarification: clarificationContext(clarification, input.text) }
      : input),
  };
}

function extractDraftFromReply(reply: { text?: string; calls?: { name: string; args: unknown }[] }): unknown {
  const planCall = reply.calls?.find((call) => call.name === PLAN_TOOL_NAME);
  if (planCall) return planCall.args;
  const text = reply.text?.trim();
  if (!text) return undefined;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/u.exec(text)?.[1] ?? text;
  return JSON.parse(fenced);
}

function competingFeatureAction(intents: readonly TurnPlanIntent[], scene: PlanContext["scene"]) {
  type Branch = { applied: Set<string>; rejected: Map<string, readonly RejectionCode[] | undefined> };
  const branches = new Map<string, Branch>();
  const claims = new Map<string, TurnPlanIntent[]>();
  for (const intent of intents) {
    const applied = new Set([intent.id]);
    const rejected: Branch["rejected"] = new Map();
    if (intent.fallbackFor) rejected.set(intent.fallbackFor.intentId, intent.fallbackFor.onRejection);
    for (const id of intent.dependsOn ?? []) {
      const dependency = branches.get(id)!;
      for (const required of dependency.applied) applied.add(required);
      for (const [id, codes] of dependency.rejected) {
        const existing = rejected.get(id);
        rejected.set(id, existing && codes ? existing.filter((code) => codes.includes(code)) : existing ?? codes);
      }
    }
    branches.set(intent.id, { applied, rejected });

    const source = intent.kind === "stunt" && intent.stuntSource?.kind === "feature" ? intent.stuntSource : undefined;
    const featureId = intent.kind === "interact" ? intent.featureId : source?.id;
    const feature = scene?.features.find(({ id }) => id === featureId);
    if (!feature) continue;
    const available = feature.transitions.filter(({ from }) => from === feature.state);
    const transitionId = source?.transitionId ?? intent.transitionId ?? (available.length === 1 ? available[0].id : undefined);
    if (!transitionId) continue;
    const key = JSON.stringify([feature.id, transitionId]);
    const matching = claims.get(key) ?? [];
    for (const prior of matching) {
      if (prior.actor === intent.actor) continue;
      const priorBranch = branches.get(prior.id)!;
      if ([...priorBranch.rejected.keys()].some((id) => applied.has(id))
        || [...rejected].some(([id, codes]) => {
          if (priorBranch.applied.has(id)) return true;
          const priorCodes = priorBranch.rejected.get(id);
          return codes !== undefined && priorCodes !== undefined && !codes.some((code) => priorCodes.includes(code));
        })) continue;
      return `Una misma maniobra de ${feature.name} figura para ${prior.actor} («${prior.span}») y ${intent.actor} («${intent.span}»). `
        + "Si son pasos distintos, indicá el transitionId de cada maniobra declarada. Si es una sola maniobra, asignala solo al héroe que dijo hacer el cambio, no al que lo apoya. Si no queda claro, preguntá.";
    }
    matching.push(intent);
    claims.set(key, matching);
  }
}

export async function planTurn(
  model: DmModel,
  params: {
    runId: string;
    turn: number;
    sessionId: string;
    state: Projection;
    events: readonly CanonEvent[];
    inputs: readonly { seat: string; text: string }[];
    heldDepartures?: readonly HeldDeparture[];
    clarification?: PendingClarification;
  },
): Promise<TurnPlan> {
  const context = buildPlanContext(params.state, params.events, params.sessionId, params.inputs, params.heldDepartures, params.clarification);
  const messages: Message[] = [{ role: "user", text: JSON.stringify(context) }];

  let lastError = "El planificador no devolvió un TurnPlan válido.";
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await withModelRole("brain", () =>
      model.generate(plannerInstructions, messages, planTools));
    let raw: unknown;
    try {
      raw = extractDraftFromReply(reply);
    } catch (error) {
      lastError = error instanceof Error ? error.message : "JSON inválido en TurnPlan";
      messages.push({
        role: "user",
        text: `El TurnPlan no se pudo parsear (${lastError}). Llamá a ${PLAN_TOOL_NAME} con un JSON válido que cumpla el esquema.`,
      });
      continue;
    }
    const parsed = turnPlanDraftSchema.safeParse(raw);
    const problem = parsed.success
      ? (parsed.data.clarification && !/^¿[^¿?]+\?$/u.test(parsed.data.clarification.question)
        ? "La aclaración debe ser una sola pregunta dentro de la ficción, sin preámbulo."
        : competingFeatureAction(parsed.data.intents, context.scene))
      : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    if (parsed.success && !problem) {
      return turnPlanSchema.parse({
        runId: params.runId,
        turn: params.turn,
        sequence: context.sequence,
        inputs: [...params.inputs],
        intents: parsed.data.intents,
        ...(parsed.data.clarification && { clarification: parsed.data.clarification }),
      });
    }
    lastError = problem ?? lastError;
    messages.push({
      role: "user",
      text: `El TurnPlan anterior (${JSON.stringify(raw ?? {})}) falló la validación: ${lastError}. Corregilo y llamá a ${PLAN_TOOL_NAME}.`,
    });
  }
  throw new Error(`No se pudo obtener un TurnPlan válido: ${lastError}`);
}
