import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import type { ChimeInCues } from "@astarion/narrator/chime-in";
import { ACT_ADDENDUM, actTool } from "./act.js";
import { cartographerAlerts, alertText, CARTOGRAPHER_ADDENDUM, cartographerTools } from "./cartographer.js";
import type { CartographerAlert } from "./cartographer.js";
import type {
  BrainContextRequest,
  ChimeInCueRequest,
  ContextBundle,
  ContextTool,
  DmContextSystem,
  DmContextSystemInit,
  NarratorContextRequest,
  NarratorContextResult,
} from "./context-system.js";
import { DESCRIBE_ADDENDUM, describeTool } from "./describe.js";
import { detectTool } from "./detect.js";
import { createGmStorytellerContextSystem } from "./gm-storyteller-context.js";
import type { GameMasterMemory } from "./gm-long-qdrant.js";
import { investigateTool } from "./investigate.js";
import { joinNarratorDirection } from "@astarion/narrator/narrator";
import { observeTool, withModelRole } from "./observability.js";
import { RULEKEEPER_APPLY_ADDENDUM, RULEKEEPER_LOOKUP_ADDENDUM, rulekeeperTools, rulesTextAddendum } from "./rulekeeper.js";
import { mentionsTableTerm } from "./table-knowledge.js";
import { settleText } from "./open-items.js";
import { narratorCueSchema } from "./turn-plan.js";
import type { NarratorCue, TurnPlan } from "./turn-plan.js";

const GAME_MASTER_ADDENDUM = `## Game Master
Sos el Game Master: orquestás la mesa. Leés la charla, decidís si un momento está listo para avanzar o si conviene dejarla correr, y delegás solo cuando lo necesitás. Cada consulta demora a la mesa: la mayoría de los momentos no necesitan ninguna.
- Storyteller: su brief y cueSheet ya están acá; consult_storyteller solo ante un giro brusco del grupo.
- Rulekeeper: rules_lookup solo ante una regla dudosa; act ante una acción libre cuya Prueba no es obvia. Tus intents igual pasan por él al confirmar el plan.
- Cartographer: navigate para proponer un viaje; map_* para consultar el mapa o cuando hay alertas de entidades.
- investigate: ante una búsqueda declarada, consultá qué intent propone la escena; no copies hallazgos ocultos al narrador.
- detect: cuando un héroe busca algo oculto. Su resultado es solo para vos; proponé la prueba en el plan sin anticipar el hallazgo.
- narratorCue (en submit_turn_plan, opcional) es tu nota pública al narrador: focus, qué tiene que aterrizar y con qué de lo que dijo cada jugador conecta; spotlight, ids de asientos a nombrar; pacing linger o brisk; ambience, hasta tres detalles ambientales para que suelte si la charla sigue sin vos. Nada de secretos, notas del DM, resultados ocultos, pistas ni opciones.`;

const GAME_MASTER_TOOL_ROUNDS = 2;
const MAX_CHIME_IN_CUES = 6;

type SavedGameMaster = { gameMaster: 1; storyteller?: unknown; cue?: { turn: number; cue: NarratorCue } };

type Desk = { alerts: CartographerAlert[]; tools: ContextTool[] };

/** Brain-side channels: GM-only material from each sub-agent, joined into one bundle. */
const BrainChannels = Annotation.Root({
  request: Annotation<BrainContextRequest>(),
  story: Annotation<ContextBundle>(),
  rules: Annotation<ContextTool[]>(),
  map: Annotation<Desk | undefined>(),
  bundle: Annotation<ContextBundle>(),
});
type BrainState = typeof BrainChannels.State;

/** Narrator-side channels: only public text ever enters them. */
const NarratorChannels = Annotation.Root({
  request: Annotation<NarratorContextRequest>(),
  direction: Annotation<NarratorContextResult>(),
  gameMasterCue: Annotation<Record<string, unknown> | undefined>(),
  bundle: Annotation<NarratorContextResult>(),
});
type NarratorState = typeof NarratorChannels.State;

function parseSaved(raw: unknown): SavedGameMaster | undefined {
  if (typeof raw !== "object" || raw === null || (raw as { gameMaster?: unknown }).gameMaster !== 1) return undefined;
  const saved = raw as SavedGameMaster;
  const cue = saved.cue && Number.isInteger(saved.cue.turn) && narratorCueSchema.safeParse(saved.cue.cue);
  return { gameMaster: 1, storyteller: saved.storyteller, ...(cue && cue.success && { cue: { turn: saved.cue!.turn, cue: cue.data } }) };
}

/** What the table is still owed, beside every answer an NPC here may now give, so the Brain settles each item once it can. */
function openItemsBrief({ openItems, planContext, state, transcript, knowledge }: BrainContextRequest): string | undefined {
  if (!openItems?.length) return undefined;
  const name = (id: string) => transcript?.names.get(id) ?? state.sceneWorld?.npcs.get(id)?.name ?? (id === "dm" ? "la mesa" : id);
  const items = openItems.map((item) => {
    const told = item.heard?.filter(knowledge.isPublicTranscriptText) ?? [];
    return `- ${item.id} [${item.kind}, ${item.status}${item.waitingOn ? `: espera ${item.waitingOn}` : ""}], ${name(item.owedBy)} le debe a ${
      item.owedTo.map(name).join(", ")}: «${item.what}»${told.length ? ` (la mesa ya escuchó: «${told.join(" ")}»; repetirlo no la salda)` : ""
    }; se salda con ${settleText(item)}`;
  });
  const answers = [...new Set(planContext.scene?.npcs.flatMap(({ name: npc, askClues }) => askClues
    .filter(({ gateOpen, fact }) => gateOpen && knowledge.isPublicTranscriptText(fact))
    .map(({ clueId, fact }) => `- ${npc} (${clueId}): ${fact}`)) ?? [])];
  return [
    "## Pendientes de la mesa",
    "La mesa sigue esperando estos openItems (id, kind, status, quién le debe qué a quién y cómo se salda):",
    ...items,
    ...answers.length ? ["Lo que la mesa ya escuchó y un PNJ de acá puede confirmar (askClues con gate abierto):", ...answers] : [],
    "Saldá cada ítem due en este plan, y cada respuesta pendiente en cuanto algo de eso la responda (replyAnswers con su id, su span exacto y la respuesta concreta, dirigida a quien preguntó), aunque nadie la vuelva a pedir. Nunca la saldes con un dato que no responde esa pregunta.",
  ].join("\n\n");
}

/** Runs one graph node inside its own Langfuse span, under the sub-agent's role. */
function node<S, U>(role: "storyteller" | "rulekeeper" | "cartographer" | "narrator", name: string, run: (state: S) => U | Promise<U>) {
  return (state: S) => withModelRole(role, () => observeTool({ id: `${name}-${Date.now()}`, name, args: {} }, () => run(state)));
}

/**
 * The Game Master runtime (`--context game-master`, default for hosted games). Two LangGraph graphs per beat:
 * - Brain: the Storyteller brief, the Rulekeeper and the Cartographer fan out in parallel and join into one bundle,
 *   whose tools let the Game Master delegate further only when it needs to.
 * - Narrator: the Storyteller's public direction and the Game Master's narratorCue for this turn join into the
 *   narrator bundle. Its channels hold only public text: the cue is scrubbed before it enters the graph.
 * The engine stays the only writer: every plan reaches it through the Rulekeeper commit gate in the runtime.
 */
export function createGameMasterContextSystem(init: DmContextSystemInit, memory?: GameMasterMemory): DmContextSystem {
  const saved = parseSaved(init.savedState);
  const storyteller = createGmStorytellerContextSystem({ ...init, savedState: saved ? saved.storyteller : init.savedState }, memory);
  const gatedCuesFor = ({ state, sessionId }: Pick<BrainContextRequest, "state" | "sessionId">) => {
    const story = storyteller.exportState();
    return story?.lastSceneId !== undefined && story.lastSceneId !== state.sessions.get(sessionId)?.sceneId
      ? [] : story?.cueSheet.gatedCues ?? [];
  };
  const narratorRequest = <T extends NarratorContextRequest | ChimeInCueRequest>(request: T): T => {
    const secrets = gatedCuesFor(request).map(({ secret }) => secret);
    return { ...request, isPublicText: (text: string) => request.isPublicText(text)
      && !secrets.some((secret) => mentionsTableTerm(text, secret)) };
  };
  let cue = saved?.cue;
  let seen: { turn: number; sinceSeq: number | undefined; seq: number } | undefined;

  const brainGraph = new StateGraph(BrainChannels)
    .addNode("storyteller", node("storyteller", "game-master.storyteller", async ({ request }: BrainState) =>
      ({ story: await storyteller.buildBrainContext(request) })))
    .addNode("rulekeeper", node("rulekeeper", "game-master.rulekeeper", ({ request }: BrainState) =>
      ({ rules: [...rulekeeperTools(init.model, request, init.rulesSearch, init.rulesShelf).filter(({ tool }) => tool.name !== "rules_ruling" && tool.name !== "rules_preview"), actTool(init.model, request)] })))
    .addNode("cartographer", node("cartographer", "game-master.cartographer", ({ request }: BrainState) => {
      if (!request.state.sceneWorld?.atlas) return { map: undefined };
      const sinceSeq = seen?.turn === request.turn ? seen.sinceSeq : seen?.seq;
      seen = { turn: request.turn, sinceSeq, seq: request.state.seq };
      return { map: {
        alerts: cartographerAlerts(request.state, request.events, request.sessionId, sinceSeq),
        tools: cartographerTools(init.model, request),
      } };
    }))
    .addNode("brief", ({ request, story, rules, map }) => {
      const alerts = map?.alerts.length
        ? `\nAlertas del Cartographer desde tu último turno:\n${map.alerts.map((alert) => `- ${alertText(alert)}`).join("\n")}`
        : "";
      return { bundle: {
        ...story,
        systemAddendum: [GAME_MASTER_ADDENDUM, story.systemAddendum, `${RULEKEEPER_LOOKUP_ADDENDUM}${rulesTextAddendum(request.state, init.rulesShelf)}\n${RULEKEEPER_APPLY_ADDENDUM}\n${ACT_ADDENDUM}`,
          map && `${CARTOGRAPHER_ADDENDUM}${alerts}`, openItemsBrief(request)].filter(Boolean).join("\n\n"),
        tools: [...story.tools ?? [], ...rules, investigateTool(request, gatedCuesFor(request)), ...map?.tools ?? [], detectTool(request)],
        maxToolRounds: GAME_MASTER_TOOL_ROUNDS,
        narratorCue: true,
      } };
    })
    .addEdge(START, "storyteller")
    .addEdge(START, "rulekeeper")
    .addEdge(START, "cartographer")
    .addEdge(["storyteller", "rulekeeper", "cartographer"], "brief")
    .addEdge("brief", END)
    .compile();

  const narratorGraph = new StateGraph(NarratorChannels)
    .addNode("storyteller", node("storyteller", "game-master.direction", async ({ request }: NarratorState) =>
      ({ direction: await storyteller.buildNarratorContext(request) })))
    .addNode("gameMaster", node("narrator", "game-master.cue", ({ request }: NarratorState) =>
      ({ gameMasterCue: cue?.turn === request.turn ? publicCue(cue.cue, request) : undefined })))
    .addNode("voice", ({ request, direction, gameMasterCue }) => ({ bundle: joinNarratorDirection({
      ...direction,
      systemAddendum: [direction.systemAddendum, DESCRIBE_ADDENDUM].filter(Boolean).join("\n\n"),
      tools: [...direction.tools ?? [], describeTool(request)],
    }, gameMasterCue) }))
    .addEdge(START, "storyteller")
    .addEdge(START, "gameMaster")
    .addEdge(["storyteller", "gameMaster"], "voice")
    .addEdge("voice", END)
    .compile();

  const snapshot = (story: unknown): SavedGameMaster =>
    ({ gameMaster: 1, ...(story !== undefined && { storyteller: story }), ...(cue && { cue }) });

  return {
    id: "game-master",

    async buildBrainContext(request) {
      const { bundle } = await brainGraph.invoke({ request });
      if (!memory) return bundle;
      const extra = await memory.context("brain", request.transcript, request.knowledge, request.inputs.map(({ text }) => text));
      return {
        ...bundle, messages: [...extra.messages ?? [], ...bundle.messages ?? []],
        systemAddendum: [bundle.systemAddendum, extra.systemAddendum].filter(Boolean).join("\n\n"),
      };
    },

    async buildNarratorContext(request) {
      const safeRequest = narratorRequest(request);
      const { bundle } = await narratorGraph.invoke({ request: safeRequest });
      if (!memory) return bundle;
      const extra = await memory.context("narrator", safeRequest.transcript, safeRequest.knowledge, undefined,
        safeRequest.isPublicText, safeRequest);
      return {
        ...bundle, messages: [...extra.messages ?? [], ...bundle.messages ?? []],
        systemAddendum: [bundle.systemAddendum, extra.systemAddendum].filter(Boolean).join("\n\n"),
      };
    },

    onPlan(plan: TurnPlan) {
      cue = plan.narratorCue ? { turn: plan.turn, cue: plan.narratorCue } : undefined;
    },

    chimeInCues(request: ChimeInCueRequest): ChimeInCues | undefined {
      const safeRequest = narratorRequest(request);
      const story = storyteller.chimeInCues?.(safeRequest);
      const ambience = cue?.cue.ambience?.filter(safeRequest.isPublicText) ?? [];
      const freeCues = [...new Set([...ambience, ...story?.freeCues ?? []])].slice(0, MAX_CHIME_IN_CUES);
      if (!freeCues.length && !story?.storytellerDirection) return undefined;
      return { freeCues, ...(story?.storytellerDirection && { storytellerDirection: story.storytellerDirection }) };
    },

    onTurnEnd: (request) => storyteller.onTurnEnd?.({
      ...request,
      ...(request.saveState && { saveState: (story: unknown) => request.saveState!(snapshot(story)) }),
    }),

    exportState: () => snapshot(storyteller.exportState?.()),

    async close() {
      try { await storyteller.close?.(); } finally { await memory?.close(); }
    },
  };
}

/** The cue as the narrator may read it: public text only, spotlight seats by their table names. */
function publicCue(cue: NarratorCue, request: NarratorContextRequest): Record<string, unknown> | undefined {
  const focus = cue.focus && request.isPublicText(cue.focus) ? cue.focus : undefined;
  const spotlight = cue.spotlight?.map((id) => request.transcript?.names.get(id)).filter((name): name is string =>
    Boolean(name && request.isPublicText(name))) ?? [];
  if (!focus && !spotlight.length && !cue.pacing) return undefined;
  return { ...(focus && { focus }), ...(spotlight.length && { spotlight }), ...(cue.pacing && { pacing: cue.pacing }) };
}
