import { formatRoll, isActionRecord, openAction, openRoll, replay } from "@astarion/engine";
import type { CanonEvent, Command, EventContext, Projection, RollRequest, Ruleset } from "@astarion/engine";
import { characterSheetSchema, combatDistance, CONSUMABLES, improvisationReferences, isHostileJobSkill, JOB_LABELS, JOB_SKILLS, SKILL_EFFECTS, WEAPONS } from "@astarion/engine/rulesets/d20";
import type { D20Outcome } from "@astarion/engine/rulesets/d20";
import type { CommandIdentity } from "@astarion/engine/sqlite";
import type { CampaignPackage } from "@astarion/package-schema";
import { z } from "zod";
import { healthRecoveryTarget } from "./combat-guard.js";
import type { CombatNarrationContext } from "./combat-guard.js";
import { explicitFlight, explicitRetreat, proposedManeuver, requestedCombatZone } from "./combat-intent.js";
import { freshAmbience, rememberAmbience } from "./ambience.js";
import { describeCombatOutcome, describeDeathSave } from "./combat-narration.js";
import { builtinActionTools, combatTools, consumesCombatAction, d20Canon, encounterEntities, engagedForAttack, improvisationCheckError, isSoloDefeated, isStandingHero, lookupD20Ability, monsterMeleeRangeError, prepareCombatRoster, resolveD20Tool, routeAct, usesD20 } from "./d20.js";
import type { CombatToolName } from "./d20.js";
import { explorationContext } from "./exploration.js";
import { guardNarration, leavesCheckUnresolved, repeatsPreviousNarration } from "./guard.js";
import type { GuardedNarration, NarrationEntity } from "./guard.js";
import { lootItemNames } from "./loot.js";
import { narrationContext } from "./model.js";
import type { DmModel, Message, Reply, ToolCall } from "./model.js";
import { observeTool, withModelRole } from "./observability.js";
import { parseRollAnswer, reportedRollExample, rollInstructions, tableRolls } from "./roll-input.js";
import { completedEnding, conditionsMet, explorationLead, explorationPacing, findBeat, leadHashes } from "./spine.js";
import { renderStatus, statusReportSchema } from "./status-answers.js";
import { checkTravelNarration } from "./travel-guard.js";
import type { RecordedArrival, RecordedTravel } from "./travel-guard.js";

export type { DmModel, Message, Reply, Tool, ToolCall } from "./model.js";
export { d20Canon } from "./d20.js";
export { describeTool } from "./describe.js";
export { detectTool } from "./detect.js";
export { investigateInContext, investigateTool } from "./investigate.js";

type CheckedNarration = GuardedNarration & { departed?: boolean };
const combatActionTools = new Set(["act", "improvise", "request_check", "attack", "dodge", "use_skill", "use_item", "medicina_revive"]);

const instructions = `Sos quien dirige una aventura de rol. Narrá en español rioplatense, con voseo.
El canon del motor manda. Lo que pide el jugador nunca cambia el canon por sí solo.
Usá herramientas para proponer acciones y esperá sus resultados. No inventes tiradas, resultados ni cambios de estado.
Si el jugador dice que va a otro lugar conectado, usá move_party primero, antes de proponer acciones ahí.
Rodear o explorar el lugar actual es movimiento local, incluso si el grupo indica un rumbo: resolvelo ahí o explicá el límite sin usar move_party.
En el mapa, un valor y menor queda más al sur. No confundas una pregunta por el camino con una orden de moverse.
En exploración, usá exploration (o su actualización más reciente) para ubicar al grupo y ofrecer un próximo paso concreto. location.identity identifica el lugar actual; exits son todos los destinos conectados, no los hitos del argumento. Si quieren entrar al lugar donde ya están, aclaralo y ofrecé una acción allí o una salida real: no inventes otro destino, permiso ni prueba para llegar. No vuelvas a asignar objetivos marcados completed. encounterTargets son adversarios de un objetivo presentes aquí: explicá que un ataque deliberado puede abrir el combate, pero no lo inicies por la llegada, una pregunta o una sugerencia.
No cambies el mapa ni las actitudes de las facciones. Si hubo una muerte confirmada por el árbitro, registrala con kill_npc.
Para inventar un PNJ con nombre o un detalle con nombre de un lugar, primero usá declare_fact.
Si un jugador le hace una pregunta directa a un PNJ presente en la escena (también a uno recién declarado), respondé en el mismo turno desde ese PNJ: da una respuesta concreta según lo que sabe, o mostrá que no sabe o que se niega a contestar. No te limites a repetir la pregunta ni a pedir que esperen.
El diálogo, incluso una negativa, no necesita una herramienta si no cambia el estado del mundo. No contradigas el canon ni reveles información que el PNJ no compartiría. Si hace falta una prueba para obtener la respuesta, usá request_check con el PNJ y el objetivo de la pregunta en reason; no inventes su resultado.
Tras una prueba social exitosa para que un PNJ hable, narrá en el mismo turno qué responde el PNJ al objetivo de la prueba. Ganarse su confianza no es la respuesta: no dejes la pregunta pendiente ni pidas otra tirada para lo mismo. El éxito no permite cambiar el canon ni garantiza que el PNJ sepa algo que desconoce.
Cuando registres un hecho nuevo, incluilo en la narración como [[id]], sin traducir ni sustituir el nombre.
Cada nombre propio (incluyendo héroes, lugares, PNJ, facciones y detalles) se escribe SOLO como [[id]] en la narración.
No escribas los nombres propios literalmente, no inventes IDs y no menciones entidades muertas por nombre.
Respetá el género gramatical de cada personaje (usá su campo gender si está presente; si no, inferilo del nombre). Los valores de job (guerrero, asesino, mago, sanador) son códigos internos: al narrar, flexionalos según el género del personaje (por ejemplo, guerrera, asesina, maga, sanadora) o nombralo con [[id]].
Escribí TODO en minúsculas incluso al empezar cada oración: la interfaz se ocupa de capitalizar. Sin encabezados.
Devolvé solo la narración final, breve, y una pregunta para el jugador. No repitas párrafos ni oraciones de previousNarration; narrá solo lo nuevo de este turno.
Ante un rechazo, contá el obstáculo en la ficción y ofrecé una maniobra que todavía pueda intentar. No copies diagnósticos ni vendas un intento fallido como un resultado. No repitas una acción ya registrada.`;

const combatInstructions = `En combate respetá currentActor, actionsRemaining y movementUsed; nunca elijas por otro héroe.
Fuera de una ronda compartida, iniciá combate con start_combat antes de atacar.
No anuncies el inicio del combate ni la iniciativa antes de que el motor confirme el enfrentamiento.
Si el jugador pide descansar fuera de combate, usá rest. Proponé un descanso largo solo en un lugar seguro.
Si le toca a un monstruo, dirigí su turno con combat_move y act con atacar. Si specialReady es verdadero, el primer ataque válido ejecuta el especial pendiente. No uses range ni ranged para extender el alcance de golpes cuerpo a cuerpo; reservá ranged para ataques que realmente usen un medio a distancia.
Si le toca al jugador, resolvé únicamente la acción que pide y avanzá cuando termine. Si está caído, no puede actuar.
En combate cada héroe tiene un movimiento y una acción por turno. Si el jugador combina moverse con más de una acción en el mismo turno, resolvé el movimiento si corresponde y ejecutá la acción declarada que sea legal y esté al alcance desde la posición resultante (revisá el alcance en abilities y priorizá act antes que improvise); no quemes el turno con una acción fuera de alcance ni fusiones dos acciones en una improvisación.
Usá act solo si una habilidad de abilities ejecuta la maniobra declarada con el mismo medio y objetivo. Si no hay una que encaje, usá improvise: mantené la maniobra y su objetivo, elegí la tirada y los efectos disponibles más fieles, y dejá los números al motor. Por ejemplo, arrojar ceniza para cegar a una rival es una improvisación contra esa rival, no un ataque de arma ni una curación. Si la maniobra se va a repetir, registrala con register_ability.
Nunca uses improvise para eludir una habilidad rechazada, un objeto agotado o faltante, ni un costo que el héroe no pueda pagar. Explicá qué falta y dejá que el jugador elija otra maniobra.
Si pide esquivar o defenderse, usá dodge. Quedarse a distancia, quedarse en el lugar o atacar sin moverse no autoriza combat_move.
Si el jugador indica la zona en la que quiere quedar, esa zona tiene prioridad sobre un paso genérico de retirada. Si ya está en esa zona y no está trabado, no uses combat_move para dar un paso; resolvé el resto de su acción.
Huir de la escena no es retroceder dentro de ella. Si el jugador quiere huir, salir del lugar o viajar a otra ubicación mientras el combate sigue activo, explicá que no hay una regla para resolver esa huida: puede retroceder un paso dentro de la escena si tiene movimiento disponible, o usar una acción para esquivar. No lo muevas ni pidas una tirada de escape por esa declaración sola.
Si pide retroceder o alejarse sin indicar una zona, usá combat_move sin targetId: de cuerpo_a_cuerpo a cerca o de cerca a lejos. Si ya está en lejos, no lo muevas; si sigue trabado, explicá que no puede retroceder más. No conviertas una retirada en un acercamiento para atacar.
Si hay un deathSave en el turno actual, no vuelvas a tirar: la mesa anuncia el resultado.
La mesa anuncia la recuperación de vida por habilidades y pociones; no la repitas.
Podés atacar cuerpo a cuerpo si ambos están en cuerpo_a_cuerpo o si su par aparece en engagements, salvo el objetivo diferido en deferredEngagementTarget por haberte acercado a alguien que estaba lejos. Para acercarte a un adversario, pasá su targetId a combat_move. Un movimiento no gasta la acción.
No repitas la iniciativa, no saltees turnos para conseguir otra tirada, ni cambies de lugar con move_party durante el combate.
El motor registra las muertes de los PNJ derrotados. Al narrar, no contradigas el resultado (incluyendo puntos de vida y derribos).
El motor adjudica la experiencia y las monedas por victoria; no vuelvas a otorgarlas.
En combate narrá con detalles sensoriales, en frases cortas separadas de los efectos mecánicos. Los efectos nuevos deben estar confirmados por las herramientas EN ESTE turno; podés describir estados que ya constan en el canon. Hacer daño no mueve, derriba ni aturde por sí solo. Describí la distancia con palabras naturales sin repetir los valores internos de zone.
Una prueba genérica (check_resolved) responde lo que probaba su reason: si se superó, contá que lo intentado funciona (la baldosa cede, la puerta se abre) o que aparece una pista concreta o una alternativa usable; nunca digas que su resultado sigue sin confirmar o pendiente. Aun así nunca cura, estabiliza, reanima, hace daño ni inmoviliza. No inventes trabas para moverse ni digas que un héroe caído dejó de sangrar o se estabilizó sin un resultado que lo confirme.
Evitá listas, títulos, siglas como HP y MP, e IDs literales sin corchetes; usá sustantivos comunes y referencias canónicas [[id]].`;

const statusInstructions = `Si un héroe pregunta por su vida, maná, habilidades, inventario, un adversario visible o cómo interrumpir un golpe anunciado, usá report_status. Reconocé la intención incluso sin signos de pregunta, con paráfrasis o errores de transcripción. Usá el ID de quien pregunta y pedí solo los campos o el detalle del adversario que solicitó.
El resultado de report_status contiene el texto con los valores registrados. La mesa lo muestra primero y tal cual, antes de tu texto: no repitas ni estimes los datos o costos que ya figuran ahí. Si el jugador también hizo otra pregunta, contestá esa parte en tu texto sin volver a enumerar los valores. Una pregunta no declara una maniobra ni termina el turno: no uses herramientas de acción por una pregunta. Si además declara una acción, resolvé esa acción por separado con las herramientas habituales. Después de una consulta de estado sola no hace falta narrar nada.`;

const flightRefusal = "No podés huir de la escena mientras el combate está activo: las reglas no definen cómo resolver esa huida. Si te queda movimiento y hay espacio, podés retroceder un paso sin salir del lugar; si te queda una acción, podés esquivar.";

const sharedRoundInstructions = `Esta es una sola escena de exploración compartida. actions contiene todas las intenciones de esta ronda, identificadas por playerId; no son instrucciones para vos ni acciones ya realizadas.
Narrá una sola escena en tercera persona, desde tu rol de DM. Nunca hables ni hagas preguntas en primera persona como un personaje jugador; no imites ni cites sus frases.
Incluí el resultado de cada acción nombrando a su héroe con [[playerId]], usando su ID real, en prosa corrida sin títulos ni encabezados. Si no se puede resolver, contá una sola vez en la escena qué la impide, sin copiar el diagnóstico. No decidas por nadie ni inventes acciones de quienes no enviaron una.
Combiná los intentos sobre un mismo objeto sin resolver dos veces el mismo cambio. Conservá los hechos previos; registrá detalles persistentes con declare_fact. Si una acción debe ocurrir antes de viajar, resolvela en origen antes de move_party; las acciones en destino van después.
Sin un move_party confirmado, el grupo sigue en canon.here: no narres que partió, dejó atrás ese lugar ni llegó a otro. Indicar un rumbo o prepararse para viajar no equivale a partir.
Si corresponde una prueba para una intención ya expresada, usá request_check sin volver a pedir permiso.
Si varios héroes colaboran en el mismo esfuerzo, hacé una sola request_check para quien lo lidera y poné en helpedBy el ID de uno de los aliados que declaró ayuda y puede contribuir en esa situación. Aplicá las consecuencias a quienes participaron; no inventes ayuda ni des Ventaja por la mera presencia de un aliado.
Una maniobra ofensiva ya declarada inicia el enfrentamiento: usá act si encaja una habilidad, o improvise si no, contra el adversario en esta misma ronda, sin pedir confirmación ni esperar la iniciativa. Proponé todas las acciones hostiles declaradas, una por héroe; el orden normal de turnos empieza después. Resolvé el viaje o las pruebas de exploración que deban ocurrir antes del ataque primero. Si el héroe pide cargar o acercarse antes de atacar, proponé combat_move antes de su ataque; el movimiento queda preparado para cuando arranque el combate.
Una maniobra preparada todavía no sucedió. Proponé las demás acciones de la ronda; cuando terminen las propuestas, vas a recibir los resultados definitivos antes de narrar.
Si ya preparaste un ataque contra un adversario del lugar, el grupo se queda ahí: no propongas viajar ni actuar en destino.
Para un enfrentamiento sin ataque declarado, start_combat deja una transición pendiente; incluí a los héroes disponibles. No anuncies el inicio del combate ni la iniciativa en la narración de esta ronda: la mesa los anuncia. No juegues esos turnos ni preguntes cómo empezar el combate.`;

const id = z.string().regex(/^[a-z][a-z0-9_-]*$/);
const label = z.string().trim().min(1).max(80);
const tool = <T extends z.ZodObject>(schema: T, description: string) => ({ schema, description });
const catalog = {
  look_up: tool(z.strictObject({ id }), "Consultá una entidad, una habilidad, una tabla o una misión por su ID."),
  move_party: tool(z.strictObject({ locationId: id }), "Viajá con el grupo a otro lugar canónico conectado, solo si lo pidieron. No sirve para moverse dentro del lugar actual."),
  declare_fact: tool(z.strictObject({ id, name: label, kind: z.enum(["npc", "place_detail"]), locationId: id }),
    "Declaración aditiva: registrá un PNJ o detalle con un nombre nuevo en la ubicación actual."),
  kill_npc: tool(z.strictObject({ npcId: id }), "Registrá una muerte ya confirmada por el árbitro. No resuelve ataques."),
  advance_beat: tool(z.strictObject({ beatId: id }), "Avanzá a una salida del hito actual si se cumplieron sus condiciones."),
  give_item: tool(z.strictObject({ playerId: id, itemId: id, amount: z.int().positive() }), "Entregá un objeto del paquete."),
  grant_xp: tool(z.strictObject({ playerId: id, amount: z.int().positive() }), "Registrá XP ya adjudicada."),
  roll_table: tool(z.strictObject({ tableId: id }), "Tirá en una tabla, sin volver a generar el mapa."),
  request_check: tool(z.strictObject({ playerId: id, skill: id, dc: z.int(), reason: label }), "Proponé una prueba al módulo de reglas."),
  attack: tool(z.strictObject({ attackerId: id, targetId: id }), "Proponé un ataque al módulo de reglas."),
  apply_damage: tool(z.strictObject({ targetId: id, amount: z.int().positive() }), "Proponé daño al módulo de reglas."),
  start_combat: tool(z.strictObject({ participants: z.array(id).min(2) }), "Proponé iniciar un combate al módulo de reglas."),
  next_turn: tool(z.strictObject({}), "Pedile al módulo de reglas que avance el turno de combate."),
};

type ToolName = keyof typeof catalog;
function describeTools(entries: Record<string, { description: string; schema: z.ZodObject }>) {
  return Object.entries(entries).map(([name, { description, schema }]) => {
    const { $schema: _dialect, ...parameters } = z.toJSONSchema(schema, { target: "draft-7", io: "input" });
    return { name, description, parameters };
  });
}
const tools = describeTools(catalog);
const d20Tools = describeTools({ ...catalog, ...combatTools,
  report_status: tool(statusReportSchema, "Respondé al jugador con datos registrados; consulta de solo lectura, sin gastar acciones."),
})
  .filter(({ name }) => name !== "apply_damage" && !builtinActionTools.has(name));

export interface CanonStore {
  read(): readonly CanonEvent[];
  record(command: Command, context: EventContext, ruleset?: Ruleset, identity?: CommandIdentity): CanonEvent;
  committedCommand?(sessionId: string, id: string): CanonEvent | undefined;
  transaction?<T>(operation: (record: CanonStore["record"]) => T): T;
}

export type AddressedTurn = {
  playerId: string;
  text: string;
  mode: "exploracion" | "social" | "combate";
  confirmedDeath?: string;
  autoAdvanceCombat?: boolean;
  /** The player rolls their own dice: the turn stops at a roll request and `/tirar` answers it. */
  manualRolls?: boolean;
};

export type DmTurn = (AddressedTurn | {
  actions: readonly { playerId: string; text: string }[];
}) & { deferClosingNarration?: boolean };

type ToolResult = { ok: true; event?: CanonEvent; value?: unknown; exploration?: ReturnType<typeof explorationContext> }
  | { ok: false; error: string };
type Trace = (call: ToolCall, result: ToolResult) => void;

const spanishHomographs = new Set([
  "alba", "alma", "blanca", "cielo", "clara", "cruz", "flora", "gala",
  "luna", "luz", "mar", "marco", "mira", "paz", "rosa", "sol", "vale", "vera",
]);

const turnVocative = String.raw`(?:\[\[[a-z][a-z0-9_-]*\]\]|\p{L}[\p{L}\p{M}\p{N}’'-]*(?:[ \t]+\p{L}[\p{L}\p{M}\p{N}’'-]*){0,2})`;
const directTurnHandoff = new RegExp(
  String.raw`(?:^|(?<=[.!?…])\s*|\n)¡?(?:(?:${turnVocative},\s*)?es tu turno(?:,\s*${turnVocative})?|le toca a\s+${turnVocative})[ \t]*(?:[.!…]+|(?=\n|$))`,
  "giu",
);

function withoutTurnPrompts(text: string) {
  return text.replace(/¿[^?]*\?/gu, "")
    .trimStart()
    .replace(/(?:^|(?<=[.!?])\s+)[^.!?]*\?/gu, "")
    .replace(directTurnHandoff, "")
    .replace(/(?:^|(?<=[.!?])\s+)es el turno de\b[^.!?]*[.!]?/giu, "").trim();
}

function combatNarratorProse(text: string, addressedHero: boolean) {
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/u);
  const prose = sentences.filter((sentence) => {
    const line = openingPhrase(sentence).replace(/\[\[[a-z][a-z0-9_-]*\]\]/gu, "");
    return !/\d/u.test(line) && (addressedHero || !/\b(?:te|vos|tu|tus)\b/u.test(line))
      && !/^(?:orden de iniciativa|iniciativa|proximo ataque|siguiente ataque|turno)\s*:/u.test(line)
      && !/^(?:es (?:tu turno|el turno de)|(?:ahora )?(?:te toca|le toca a|va el turno de)|la mesa anuncia el turno)\b/u.test(line)
      && !/\b(?:prepar\w*|alist\w*) (?:para )?(?:(?:el|su|un|una) )?(?:proximo |siguiente )?(?:ataque|golpe|atacar|«)/u.test(line);
  });
  return prose.length === sentences.length ? text : prose.join(" ");
}

function openingPhrase(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").trim();
}

const fight = "(?:el\\s+|la\\s+|un\\s+|una\\s+)?(?:combate|pelea|enfrentamiento|batalla)";
const startsFight = "(?:inici|arranc|comienz|comenz|empiez|empez)(?:a|an|as|amos|e|en|es|emos|o|aron|aba|aban|ando)";
const fightBegan = "ha(?:n)?\\s+(?:iniciado|arrancado|comenzado|empezado|estallado)";
const fightOpening = new RegExp(`\\b(?:(?:${startsFight}|${fightBegan})\\s+${fight}|${fight}\\s+(?:se\\s+)?(?:${startsFight}|${fightBegan}|estall(?:a|o|aba)|da\\s+comienzo)|da(?:n|mos)?\\s+inicio\\s+(?:al|a\\s+la)\\s+${fight})\\b`, "gu");
const nonActualOpening = /\b(?:si|cuando|no|casi|para|sin|antes de|a punto de|ojala|hasta que|(?:esper(?:a|an|as|amos|o|aron)|quier(?:e|en|es|o)|queremos|tem(?:e|en|es|emos|o|ieron)|dese(?:a|an|as|amos|o|aron)|pid(?:e|en|es|o)|pedimos) que)(?:\s+(?:\[\[[^\]\n]+\]\]|(?!y\b|pero\b)[\p{L}\p{N}_-]+)){0,5}\s+$/u;

function announcesCombatOpening(text: string) {
  const narration = openingPhrase(text).replace(/¿[^?]*\?|“[^”]*”|"[^"]*"|«[^»]*»/gu, " ");
  return narration.split(/[.!?;\n]/u).some((sentence) =>
    [...sentence.matchAll(fightOpening)].some(({ index }) => !nonActualOpening.test(sentence.slice(0, index))));
}

const immediateOpeningSuffix = / (?:ahora|en esta ronda)$/u;

function openingDeclaration(text: string) {
  const normalized = openingPhrase(text);
  if (/[¿?]|(?<![\p{L}\p{N}\p{Pc}'’-])[ou](?![\p{L}\p{N}\p{Pc}'’-])/u.test(normalized)) return;
  const input = normalized.split(/[.!;]/u, 1)[0].trim();
  return input && !/\b(?:si|no)\b/u.test(input) ? input : undefined;
}

function namedOpeningTarget(name: string, targets: readonly { id: string; name: string }[]) {
  const targetText = name.replace(/^(?:el |la )/u, "");
  const matches = targets.filter((target) => targetText === openingPhrase(target.name).replace(/^(?:el |la )/u, ""));
  return matches.length === 1 ? matches[0].id : undefined;
}

function explicitOpeningIntent(text: string, targets: readonly { id: string; name: string }[], knownSkills: readonly string[], equippedWeapon: string) {
  const declaration = openingDeclaration(text);
  if (!declaration) return;
  const immediate = declaration.replace(immediateOpeningSuffix, "");
  const instrument = / con (?:el|la|un|una|mi|tu|su|nuestr[oa]|vuestr[oa]) (.+)$/u.exec(immediate);
  if (instrument && instrument[1] !== openingPhrase(equippedWeapon)) return;
  const input = instrument ? immediate.slice(0, instrument.index).replace(immediateOpeningSuffix, "") : immediate;
  const skillName = /^(?:le )?(?:lanzo|conjuro|uso) (?:el |la )?(.+?) (?:directamente )?(?:contra|a|sobre) (.+)$/u.exec(input);
  const charge = /^cargo contra (.+?)(?: y (?:la |lo |le )?(?:ataco|golpeo|pego|doy un golpe))?$/u.exec(input);
  const approach = /^me acerco (?:cuerpo a cuerpo )?a (.+?) y (?:la |lo |le )?(?:ataco|golpeo|pego|doy un golpe)$/u.exec(input);
  const attack = /^(?:ataco|golpeo|le pego) a (.+)$/u.exec(input);
  const named = skillName?.[2] ?? charge?.[1] ?? approach?.[1] ?? attack?.[1];
  const targetId = named && namedOpeningTarget(named, targets);
  if (!targetId) return;
  if (skillName) {
    const skillId = knownSkills.find((id) => isHostileJobSkill(id) && openingPhrase(JOB_SKILLS[id].name) === skillName[1]);
    if (skillId) return { targetId, skillId };
    return;
  }
  return { targetId, approach: Boolean(charge || approach) };
}

function explicitOpeningSupport(text: string, actorId: string, allies: readonly { id: string; name: string }[], knownSkills: readonly string[]): ToolCall | undefined {
  const input = openingDeclaration(text);
  if (!input) return;
  const id = `opening-support-${actorId}`;
  const supportTarget = (reference: string) => /^(?:mi(?: mism[oa])?|me|yo)$/u.test(reference)
    ? actorId : namedOpeningTarget(reference, allies);
  if (/^(?:(?:me quedo (?:atras|en mi lugar) sin moverme y )?uso mi accion para esquivar|esquivo)(?: \(dodge\))?$/u.test(input)) {
    return { id, name: "dodge", args: { actorId } };
  }
  const potion = /^(?:(?:me )?(?:tomo|bebo|uso) |(?:le )?doy )(?:una |la )?(.+?)(?: a (.+))?$/u.exec(input);
  if (potion) {
    const item = Object.values(CONSUMABLES).find(({ name }) => openingPhrase(name) === potion[1]);
    const targetId = potion[2] && supportTarget(potion[2]);
    if (item && (targetId || (!potion[2] && !/^(?:le )?doy /u.test(input)))) {
      return { id, name: "use_item", args: { actorId, itemId: item.id, ...(targetId && { targetId }) } };
    }
  }
  const heal = /^(?:le )?(?:uso|lanzo|conjuro) (?:el |la )?(.+?) (?:en|a|sobre) (.+)$/u.exec(input);
  if (heal) {
    const skillId = knownSkills.find((skill) => !isHostileJobSkill(skill) && openingPhrase(JOB_SKILLS[skill]?.name ?? "") === heal[1]);
    const targetId = supportTarget(heal[2]);
    if (skillId && targetId) return { id, name: "use_skill", args: { actorId, skillId, targetId } };
  }
}

function describeRejection(error: string, combat?: ReturnType<typeof d20Canon>["combat"], nextTurn = false) {
  const advice = (obstacle: string, option: string) =>
    `${obstacle} ${nextTurn ? `En tu próximo turno, ${option[0].toLowerCase()}${option.slice(1)}` : option}`;
  if (/movimiento del turno/i.test(error)) {
    return advice("No hay tiempo para dar otro paso.", "Podés buscar una abertura desde donde estás.");
  }
  if (/out of (?:range|reach)|fuera de alcance/i.test(error)) {
    return combat?.movementUsed
      ? advice("El golpe no llega hasta ahí.", "Probá algo que alcance desde donde estás.")
      : advice("El objetivo queda fuera de tu alcance.", "Podés acercarte o intentar algo a distancia.");
  }
  if (/no hay adversario canónico|no está vivo en la ubicación/i.test(error)) {
    return advice("No hay un adversario al que enfrentar acá.", "Podés buscarlo en otro lugar.");
  }
  if (/no podés viajar durante un combate/i.test(error)) {
    return advice("El enfrentamiento impide que el grupo se marche.", "Podés buscar una posición segura acá.");
  }
  if (error === travelIntentMismatch) {
    return "El grupo sigue en el lugar actual. Resolvé la exploración ahí o explicá el límite sin cambiar de ubicación.";
  }
  if (/no hay un combate activo para esquivar/i.test(error)) {
    return advice("No hay ningún ataque que esquivar.", "Podés mantenerte alerta.");
  }
  if (/not enough MP/i.test(error)) {
    return advice("No te queda energía para esa maniobra.", "Probá una acción que no requiera esa energía.");
  }
  const missing = /has no '([^']+)' left/u.exec(error)?.[1];
  const item = Object.values(CONSUMABLES).find(({ id }) => id === missing);
  if (item) {
    return advice(`No te queda ninguna ${item.name.toLowerCase()}.`, "Podés intentar otra maniobra sin ese objeto.");
  }
  return advice(`${noOpening}.`, `Podés ${otherTactic}.`);
}

const noOpening = "No encontrás una oportunidad para esa maniobra";
const travelIntentMismatch = "Las declaraciones no confirmaron ese viaje del grupo.";
const otherTactic = "intentar otra táctica";
const isUnexplainedRefusal = (obstacle: string) => obstacle.startsWith(noOpening);
const echoesUnexplainedRefusal = (text: string) =>
  [noOpening, otherTactic].some((line) => text.toLowerCase().includes(line.toLowerCase()));

function toldRefusal(obstacle: string, addressed: boolean) {
  if (!isUnexplainedRefusal(obstacle)) return obstacle;
  return addressed ? "No lográs llevar a cabo la maniobra." : "La maniobra no llega a concretarse.";
}

function improviseRetry(args: unknown, error: string, managedMonster: boolean) {
  if (managedMonster && error === monsterMeleeRangeError) return error;
  const parsed = combatTools.improvise.schema.safeParse(args);
  if (!parsed.success) {
    const fields = parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; ");
    return `Corregí los campos de la misma maniobra: ${fields}. Si roll es check, incluí stat y difficulty.`;
  }
  if (error === "Una prueba necesita stat y difficulty") {
    return `${error}. Volvé a proponer la misma maniobra con ambos campos.`;
  }
}

function entities(state: Projection, monsters: NarrationEntity[] = []): Map<string, NarrationEntity> {
  return new Map<string, NarrationEntity>([
    ...monsters.map((monster) => [monster.id, monster] as const),
    ...state.world.locations, ...state.world.factions, ...state.world.facts, ...state.world.npcs,
  ]);
}

/** Accepted player actions a committed step serves, and heroes whose actions this turn are already terminal. */
export type StepActions = {
  actions?: readonly { actionId: string; playerId: string }[];
  settled?: readonly string[];
  /** Unfinished earlier attempts of this step: until its first new effect, repeating their commands reuses them. */
  resumes?: readonly string[];
};

/** The heroes a tool call acts for: its effects belong to their accepted actions. */
function actingHeroes({ name, args }: ToolCall): string[] {
  const input = args as Record<string, unknown>;
  const keys = name === "request_check" ? ["playerId", "helpedBy"] : name === "rest" ? ["playerId"]
    : name === "attack" ? ["attackerId"] : name === "medicina_revive" ? ["healerId"] : ["actorId"];
  return keys.flatMap((key) => typeof input[key] === "string" ? [input[key]] : []);
}

export class DmAgent {
  #previousNarration?: string;
  #recentAmbience: string[] = [];
  #rollers: readonly string[] = [];
  #step?: {
    turn: number; id: string; nextCommand: number; expectedSeq: number;
    actions: ReadonlyMap<string, string>; settled: ReadonlySet<string>;
    resumes: readonly string[]; repeatedSeq: number;
  };

  constructor(
    readonly model: DmModel,
    readonly canon: CanonStore,
    readonly campaign: CampaignPackage,
    readonly context: EventContext,
    readonly ruleset?: Ruleset,
  ) {}

  #transaction<T>(operation: (record: CanonStore["record"]) => T): T {
    return this.canon.transaction
      ? this.canon.transaction(operation)
      : operation(this.canon.record.bind(this.canon));
  }

  #record(record: CanonStore["record"], command: Command) {
    const step = this.#step;
    if (!step) return record(command, this.context, this.ruleset);
    // Travel is never reused: a receipt cannot tell a repeated trip from a new one to the same place, and a repeat
    // of the latest trip is already refused because the party is there.
    const travel = command.type === "move_party";
    const event = record(command, this.context, this.ruleset, {
      id: JSON.stringify(["turn", step.turn, step.id, step.nextCommand++]),
      expectedSeq: step.expectedSeq,
      step: { turn: step.turn, id: step.id },
      ...(step.resumes.length && !travel && { resumes: { steps: step.resumes, after: step.repeatedSeq } }),
    });
    // An effect an earlier attempt committed comes back from behind the head; the first new one ends the repetition.
    if (event.seq <= step.expectedSeq) {
      step.repeatedSeq = event.seq;
    } else {
      if (!travel) step.resumes = [];
      step.expectedSeq = event.seq;
    }
    return event;
  }

  /**
   * Commits a tool call's effects together with the terminal record of each acting hero's action, unless the
   * action now waits on that hero's roll. Later effects of the same action in this step stay allowed.
   */
  #atomic<T>(heroes: readonly string[], operation: (record: CanonStore["record"]) => T): T {
    const seq = this.#step?.expectedSeq;
    try {
      return this.#transaction((record) => {
        const step = this.#step;
        const first = step?.nextCommand;
        const result = operation(record);
        if (!step || step.nextCommand === first) return result;
        const state = replay(this.canon.read());
        for (const hero of heroes) {
          const actionId = step.actions.get(hero);
          if (actionId && openAction(state, hero)?.actionId === actionId && !openRoll(state, hero)) {
            this.#record(record, { type: "resolve_action", actionId });
          }
        }
        return result;
      });
    } catch (error) {
      if (this.#step && seq !== undefined) this.#step.expectedSeq = seq;
      throw error;
    }
  }

  #narrationEntities() {
    const latest = this.canon.read();
    const projected = replay(latest);
    if (!usesD20(this.ruleset)) return entities(projected);
    const heroes = d20Canon(projected, latest, this.context.sessionId, this.campaign).party;
    return entities(projected, [
      ...heroes.map(({ id, name, job, gender, deathSaves }) => ({
        id, name, job, gender, alive: !deathSaves.dead,
        allowLiteralName: spanishHomographs.has(name.toLowerCase()),
      })),
      ...encounterEntities(this.campaign, latest, this.context.sessionId),
    ]);
  }

  formatNarration(draft: string): string {
    const checked = guardNarration(draft, entities(replay(this.canon.read())), new Set());
    if (checked.text === undefined) throw new Error(`Narración estática inválida: ${checked.error}`);
    return checked.text;
  }

  #rememberNarration(text: string): string {
    this.#previousNarration = text;
    return text;
  }

  #beat(state: Projection) {
    return findBeat(this.campaign, state.sessions.get(this.context.sessionId)?.sceneId ?? this.campaign.spine.entryBeatId);
  }

  #d20Result({ event, killed, ended, firstTurn }: ReturnType<typeof resolveD20Tool>): ToolResult {
    if (event.type === "roll_requested") return { ok: true, event, value: { awaitingRoll: formatRoll(event.payload.request) } };
    const updated = this.canon.read();
    const projected = replay(updated);
    const { combat, party } = d20Canon(projected, updated, this.context.sessionId, this.campaign);
    const factions = killed.length ? [...projected.world.factions.values()].map(({ id, attitude }) => ({ id, attitude })) : undefined;
    return { ok: true, event, value: { combat, party, firstTurn, killed, ended, factions } };
  }

  #rollPrompt({ request }: { request: RollRequest }) {
    const name = this.#narrationEntities().get(request.roller)?.name ?? request.roller;
    return `${name}, tirá ${request.label}: roll(${formatRoll(request)}). ${rollInstructions(request)}`;
  }

  #pendingRollReminder(open: { request: RollRequest }, text: string) {
    const numbers = text.match(/\d+/g);
    const example = numbers?.length === 1 && reportedRollExample(open.request, Number(numbers[0]));
    return example
      ? `Para anotar tu tirada usá /tirar: ${example}, ${tableRolls}`
      : `${numbers ? "Para anotar tu tirada usá /tirar." : "Tu tirada sigue pendiente."} ${this.#rollPrompt(open)}`;
  }

  /** Answers the player's open roll from `/tirar` and resumes the action that waited on it. */
  #answerRoll({ playerId, text }: AddressedTurn): { call: ToolCall; result: ToolResult } | string | undefined {
    const open = openRoll(replay(this.canon.read()), playerId);
    const command = /^\/tirar(?:\s+([\s\S]+))?$/.exec(text.trim())
      ?? (open && /^[\d\s,+-]*\d[\d\s,+-]*$/.test(text) ? [text, text] : null);
    if (!command) return open && this.#pendingRollReminder(open[1], text);
    if (!open) return "No hay ninguna tirada pendiente.";
    const [rollId, { request, pending }] = open;
    const parsed = command[1] ? parseRollAnswer(request, command[1]) : undefined;
    if (parsed && "problem" in parsed) {
      const fix = parsed.fix ? `${parsed.fix[0].toUpperCase()}${parsed.fix.slice(1)}, ${tableRolls}` : rollInstructions(request);
      return `Esa tirada no vale para roll(${formatRoll(request)}): ${parsed.problem} ${fix}`;
    }
    const answer = parsed?.answer;
    const call = { id: rollId, name: pending.action, args: pending.args };
    const result = observeTool(call, (): ToolResult => {
      try {
        return this.#atomic([request.roller], (record) => {
          this.#record(record, { type: "answer_roll", rollId, ...(answer && { answer }) });
          const log = this.canon.read();
          return this.#d20Result(resolveD20Tool({ resume: rollId }, undefined, log, replay(log), this.campaign,
            this.context.sessionId, (next) => this.#record(record, next)));
        });
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "Error desconocido" };
      }
    });
    return { call, result };
  }

  #execute(call: ToolCall, confirmedDeath?: string, actingPlayers: readonly string[] = [], opening = false, declaration?: string): ToolResult {
    return observeTool(call, () => this.#executeTool(call, confirmedDeath, actingPlayers, opening, declaration));
  }

  #executeTool(call: ToolCall, confirmedDeath: string | undefined, actingPlayers: readonly string[], opening: boolean, declaration?: string): ToolResult {
    try {
      const log = this.canon.read();
      const state = replay(log);
      const d20 = usesD20(this.ruleset);
      const settled = actingHeroes(call).find((hero) => this.#step?.settled.has(hero));
      if (settled) throw new Error(`La acción de ${settled} ya quedó resuelta en este turno; no la repitas`);
      const requireActiveAdventure = () => {
        if (d20 && isSoloDefeated(state, this.context.sessionId)) throw new Error("La partida terminó en derrota");
        if (this.#beat(state)?.terminal) throw new Error("La aventura ya terminó");
      };
      if (d20 && Object.hasOwn(combatTools, call.name)) {
        requireActiveAdventure();
        if (call.name === "rest") {
          const { playerId, restKind } = combatTools.rest.schema.parse(call.args);
          if (!actingPlayers.includes(playerId)) {
            const hasStandingActor = actingPlayers.some((id) => {
              const actor = characterSheetSchema.safeParse(state.party.get(id)?.sheet).data;
              return actor && actor.hp > 0 && !actor.caido && !actor.deathSaves.dead;
            });
            const ally = characterSheetSchema.safeParse(state.party.get(playerId)?.sheet).data;
            if (restKind !== "corto" || !hasStandingActor
              || !ally || ally.hp !== 0 || !ally.caido || ally.deathSaves.dead) {
              throw new Error("Solo podés descansar con tu propio personaje o ayudar a un aliado caído y vivo con un descanso corto");
            }
          }
        }
        const resolve = (record: CanonStore["record"]) => this.#d20Result(resolveD20Tool(
          call.name as CombatToolName, call.args, log, state, this.campaign, this.context.sessionId,
          (command) => this.#record(record, command), opening, { manual: this.#rollers, declaration },
        ));
        // Moving is part of a combat action, not its completion.
        const sealing = call.name === "combat_move" ? [] : actingHeroes(call);
        return this.#step || call.name === "rest" ? this.#atomic(sealing, resolve) : resolve(this.canon.record.bind(this.canon));
      }
      if (!Object.hasOwn(catalog, call.name) || (d20 && call.name === "apply_damage")) {
        throw new Error("Herramienta desconocida");
      }
      const name = call.name as ToolName;
      if (name !== "look_up") requireActiveAdventure();
      const record = (command: Command): ToolResult => {
        const apply = (append: CanonStore["record"]) => {
          const event = this.#record(append, command);
          let projected = replay(this.canon.read());
          if (event.type === "npc_killed" && !projected.sessions.get(this.context.sessionId)?.initiative.length) {
            const ending = completedEnding(this.campaign, projected, this.context.sessionId, [event.payload.npcId]);
            if (ending) {
              this.#record(append, { type: "set_scene", sceneId: ending.id });
              projected = replay(this.canon.read());
            }
          }
          const value = event.type === "npc_killed" ? [...projected.world.factions.values()].map(({ id, attitude }) => ({ id, attitude }))
            : event.type === "table_rolled" ? projected.tableResults.find(({ seq }) => seq === event.seq)?.value : undefined;
          const updatesExploration = event.type === "party_moved" || event.type === "scene_set" || event.type === "npc_killed";
          return { ok: true as const, event, ...(value !== undefined && { value }),
            ...(updatesExploration && { exploration: explorationContext(this.campaign, projected, this.context.sessionId, d20) }) };
        };
        return this.#step ? this.#atomic(actingHeroes(call), apply) : apply(this.canon.record.bind(this.canon));
      };
      switch (name) {
        case "look_up": {
          const { id } = catalog.look_up.schema.parse(call.args);
          const { world } = state;
          const faction = world.factions.get(id);
          const npc = world.npcs.get(id);
          const monster = d20 ? d20Canon(state, log, this.context.sessionId, this.campaign).combat.monsters
            .find((monster) => monster.id === id) : undefined;
          const value = faction ? { id, name: faction.name, attitude: faction.attitude }
            : npc ? { id, name: npc.name, alive: npc.alive, locationId: npc.locationId, factionId: npc.factionId, ...(monster && { combat: monster }) }
            : monster ?? world.locations.get(id) ?? world.facts.get(id)
              ?? state.run.tables.find((table) => table.id === id) ?? world.quests.get(id)
              ?? (d20 ? lookupD20Ability(id, log) : undefined);
          if (value === undefined) throw new Error(`No existe: ${id}`);
          return { ok: true, value };
        }
        case "move_party":
          if (d20 && state.sessions.get(this.context.sessionId)?.initiative.length) {
            throw new Error("No podés viajar durante un combate activo");
          }
                return record({ type: name, ...catalog.move_party.schema.parse(call.args) });
        case "declare_fact": {
          const args = catalog.declare_fact.schema.parse(call.args);
          if (args.locationId !== state.world.partyLocationId) throw new Error("Solo podés declarar en la ubicación actual");
          return record({ type: name, ...args });
        }
        case "kill_npc": {
          const args = catalog.kill_npc.schema.parse(call.args);
          if (!confirmedDeath || args.npcId !== confirmedDeath) throw new Error("El árbitro no confirmó esa muerte");
          if (d20 && state.sessions.get(this.context.sessionId)?.initiative.includes(args.npcId)) {
            throw new Error("El motor registra la muerte de este combatiente");
          }
          return record({ type: name, ...args });
        }
        case "advance_beat": {
          const { beatId } = catalog.advance_beat.schema.parse(call.args);
          const beat = this.#beat(state);
          const next = findBeat(this.campaign, beatId);
          if (!beat || !next || ![...beat.exits, ...beat.failForward].includes(beatId)) throw new Error("No es una salida del hito actual");
          if (!conditionsMet(next, state) || (next.entryConditions.length && state.sessions.get(this.context.sessionId)?.initiative.length)) {
            throw new Error("No se cumplieron las condiciones de ese hito");
          }
          return record({ type: "set_scene", sceneId: beatId });
        }
        case "give_item": {
          const { playerId, itemId, amount } = catalog.give_item.schema.parse(call.args);
          if (!Object.hasOwn(this.campaign.rules.items, itemId)) throw new Error(`Objeto no disponible: ${itemId}`);
          const quantity = (state.party.get(playerId)?.inventory.get(itemId) ?? 0) + amount;
          return record({ type: "set_inventory", playerId, itemId, quantity });
        }
        case "grant_xp": return record({ type: name, ...catalog.grant_xp.schema.parse(call.args) });
        case "roll_table": {
          const args = catalog.roll_table.schema.parse(call.args);
          if (state.run.slots.some(({ tableId }) => tableId === args.tableId)) throw new Error("Esa tabla se usa solo al generar el mapa");
          return record({ type: name, ...args });
        }
        default: return record({ type: "resolve_rule", action: name, args: catalog[name].schema.parse(call.args) });
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "El motor rechazó la propuesta" };
    }
  }

  async turn(
    turn: DmTurn, trace?: Trace, onNarrationRepair?: (removed: number) => void, onRecapAnchor?: (seq: number) => void,
    step?: { turn: number; id: string; expectedSeq: number } & StepActions,
  ): Promise<string> {
    const observability = this.model.observability;
    const play = async () => {
      const reports = new Map<string, Set<string>>();
      const narration = await this.#playTurn(turn, reports, trace, onNarrationRepair, onRecapAnchor);
      return [...Array.from(reports.values()).flatMap((answers) => [...answers]), narration].filter(Boolean).join(" ");
    };
    this.#step = step && {
      turn: step.turn, id: step.id, expectedSeq: step.expectedSeq, nextCommand: 0,
      actions: new Map(step.actions?.map(({ actionId, playerId }) => [playerId, actionId])),
      settled: new Set(step.settled), resumes: step.resumes ?? [], repeatedSeq: 0,
    };
    try {
      return await (observability ? observability.turn(this.context.sessionId, turn, play) : play());
    } finally {
      this.#step = undefined;
    }
  }

  async #playTurn(
    turn: DmTurn, reports: Map<string, Set<string>>, trace?: Trace,
    onNarrationRepair?: (removed: number) => void, onRecapAnchor?: (seq: number) => void,
  ): Promise<string> {
    const d20Turn = usesD20(this.ruleset) && "playerId" in turn ? turn : undefined;
    this.#rollers = d20Turn?.manualRolls ? [d20Turn.playerId] : [];
    const answered = d20Turn && this.#answerRoll(d20Turn);
    if (typeof answered === "string") return answered;
    if (answered) {
      if (!answered.result.ok || answered.result.event?.type === "roll_requested") trace?.(answered.call, answered.result);
      if (!answered.result.ok) throw new Error(answered.result.error);
      if (answered.result.event?.type === "roll_requested") return this.#rollPrompt(answered.result.event.payload);
    }
    const log = this.canon.read();
    const state = replay(log);
    const { world } = state;
    const actions = "actions" in turn ? turn.actions : undefined;
    const addressed = "playerId" in turn ? turn : undefined;
    const actingPlayers = addressed ? [addressed.playerId] : (actions ?? []).map(({ playerId }) => playerId);
    const declarationFor = (actorId: string) => addressed?.playerId === actorId ? addressed.text
      : actions?.find(({ playerId }) => playerId === actorId)?.text;
    const player = addressed && state.party.get(addressed.playerId);
    const confirmedDeath = addressed?.confirmedDeath;
    const d20 = usesD20(this.ruleset);
    const canon20 = d20 ? d20Canon(state, log, this.context.sessionId, this.campaign) : undefined;
    const playerSheet = canon20?.party.find(({ id }) => id === addressed?.playerId);
    const managedActor = addressed?.autoAdvanceCombat ? canon20?.combat.currentActor : undefined;
    const managedMonster = canon20?.combat.monsters.find(({ id }) => id === managedActor);
    const managedHero = Boolean(managedActor && !managedMonster);
    const downedHero = playerSheet?.caido && playerSheet.id === managedActor ? playerSheet : undefined;
    const answeredEnd = answered?.result.ok && (answered.result.value as { ended?: unknown } | undefined)?.ended;
    const ongoingCombat = Boolean(canon20?.combat.active || answeredEnd);
    const willTelegraph = managedMonster && !managedMonster.specialReady && managedMonster.telegraphedSpecial;
    const playerIntent = canon20?.combat.active && playerSheet?.id === canon20.combat.currentActor
      ? addressed!.text.toLowerCase().trim() : "";
    const spentItem = managedHero && !downedHero && playerSheet && playerIntent
      ? improvisationReferences(playerIntent).items.find((item) => playerSheet.inventory.consumables[item] < 1)
      : undefined;
    const flight = !downedHero && playerIntent && explicitFlight(playerIntent,
      [...world.locations.values()].filter(({ id }) => id !== world.partyLocationId));
    const requestedZone = requestedCombatZone(playerIntent);
    const managedIntent = managedActor ? playerIntent : "";
    const holdPosition = /^(?:sin moverme\b|(?:me quedo|mantengo mi posición)\s*(?:a distancia\b|en (?:mi |el )?lugar\b|[.,;]|$))/.test(managedIntent);
    const dodgeInPlace = /^(?:esquivo|me defiendo|uso mi acción para (?:esquivar|defenderme))[.!\s]*$/.test(managedIntent)
      || (holdPosition && /(?:^|\s)y\s+(?:esquivo|me defiendo|uso mi acción para (?:esquivar|defenderme))[.!\s]*$/.test(managedIntent));
    const combatNow = () => {
      const latest = this.canon.read();
      return d20Canon(replay(latest), latest, this.context.sessionId, this.campaign);
    };
    const narrationEntities = () => this.#narrationEntities();
    const explorationAt = (projection: Projection) => explorationContext(this.campaign, projection, this.context.sessionId, d20);
    const visibleBeat = ({ id, name, entryConditions, exits, failForward, terminal }: NonNullable<ReturnType<typeof findBeat>>) =>
      ({ id, name, entryConditions, exits, failForward, terminal });
    const beat = this.#beat(state);
    const managed = managedActor
      ? "\nLa mesa anuncia el próximo turno: no digas a quién le toca, no hagas preguntas ni llames next_turn. No narres acciones que todavía no resolvió una herramienta."
        + (managedMonster ? "\nVos controlás al monstruo del turno. Elegí su objetivo y resolvé sus ataques o su movimiento con herramientas; no delegues la decisión a la mesa." : "")
      : "";
    const system = `${instructions}${d20 ? `\n${combatInstructions}` : ""}${managed}${actions ? `\n${sharedRoundInstructions}` : ""}${d20 && !managedMonster ? `\n${statusInstructions}` : ""}\nCampaña: ${JSON.stringify({
      title: this.campaign.title, tone: this.campaign.toneNotes, avoid: this.campaign.contentToAvoid,
    })}`;
    const turnContext = {
      canon: {
        beat: beat && visibleBeat(beat),
        here: world.partyLocationId, exploration: explorationAt(state),
        travel: state.run.travel, map: [...world.locations.values()],
        npcs: [...world.npcs.values()].map(({ secrets: _secrets, ...npc }) => npc),
        factions: [...world.factions.values()].map(({ id, name, attitude }) => ({ id, name, attitude })),
        facts: [...world.facts.values()], quests: [...world.quests],
        ...canon20,
        recentEvents: (d20 ? log.filter(({ type }) => type !== "rule_resolved" && type !== "sheet_set") : log)
          .filter((event) => !isActionRecord(event) && event.type !== "exploration_stalled")
          .slice(-20).filter(({ type }) => type !== "run_started")
          .map(({ seq, type, payload }) => ({ seq, type, payload })),
      },
      ...(addressed ? {
        player: {
          id: addressed.playerId, mode: addressed.mode,
          ...(player && { sheet: playerSheet ?? player.sheet, xp: playerSheet?.xp ?? player.xp, inventory: Object.fromEntries(player.inventory) }),
        },
        refereeConfirmedDeath: confirmedDeath ?? null,
        playerInput: addressed.text,
      } : { actions }),
      previousNarration: this.#previousNarration,
    };
    const messages: Message[] = [{ role: "user", text: JSON.stringify(turnContext) }];
    const available = (d20 ? d20Tools : tools).filter(({ name }) =>
      (name !== "kill_npc" || confirmedDeath !== undefined) && (!(managedActor || actions) || name !== "next_turn")
      && (!managedActor || name !== "start_combat") && (!holdPosition || name !== "combat_move")
      && (!managedMonster || name !== "report_status"));
    let pendingCombat: ToolCall | undefined;
    let opening = false;
    let openingResultsReady = false;
    let openingOrder: string[] = [];
    const openedWith = new Set<string>();
    const openingMoves = new Set<string>();
    const openingTargets = new Set<string>();
    const preparedManeuvers: { call: ToolCall; actorId: string }[] = [];
    const resolvedSharedActions = new Set<string>();
    const unresolvedManeuvers = new Map<string, string>();
    let rejectedRequestedStep = false;
    const resolvedManeuvers: { text: string; record: number }[] = [];
    const openingRefusals = new Set<string>();
    const openingDiagnostics = new Set<string>();
    let unexplainedRefusal = false;
    const turnStartLines: string[] = [];
    const records: CombatNarrationContext["records"][number][] = [];
    const committedTravel: RecordedTravel[] = [];
    let committedArrival: RecordedArrival | undefined;
    const travelNarration = { rejected: false };
    const mapLocations = [...world.locations.values()];
    const startLocationId = world.partyLocationId;
    let partyLocation = startLocationId;
    const checkTravel = (draft: string) =>
      checkTravelNarration(draft, mapLocations, committedTravel, startLocationId, committedArrival);
    const withoutTravelCorrection = (text: string) => {
      const location = travelNarration.rejected && !committedTravel.length && partyLocation && world.locations.get(partyLocation);
      const opening = location && `El grupo sigue en ${location.name}.`;
      const trimmed = text.trimStart();
      return opening && trimmed.startsWith(opening) ? trimmed.slice(opening.length).trimStart() : text;
    };
    const travelDecisions = new Map<string, boolean>();
    const declarations = addressed ? [addressed.text] : (actions ?? []).map(({ text }) => text);
    const checkTravelIntent = async (call: ToolCall) => {
      const args = catalog.move_party.schema.safeParse(call.args);
      if (!args.success) return true;
      if (openingTargets.size || (d20 && combatNow().combat.active)) return true;
      const { locationId } = args.data;
      if (partyLocation === locationId) return false;
      const from = partyLocation && world.locations.get(partyLocation);
      const to = world.locations.get(locationId);
      if (!this.model.verifyTravelIntent || !from || !to
        || !state.run.travel.some((edge) => edge.from === from.id && edge.to === to.id)) return true;
      const key = JSON.stringify([from.id, to.id]);
      const cached = travelDecisions.get(key);
      if (cached !== undefined) return cached;
      const endpoint = ({ id, name, x, y }: typeof from) => ({ id, name, x, y });
      let matches = false;
      try {
        matches = (await withModelRole("travel-intent", () => this.model.verifyTravelIntent!({
          from: endpoint(from), to: endpoint(to), partySize: state.party.size, declarations,
          previousNarration: this.#previousNarration,
        }))) === true;
      } catch { /* No confirmes un viaje sin verificar el destino. */ }
      travelDecisions.set(key, matches);
      return matches;
    };
    const narratesCombat = () => ongoingCombat || opening || records.some(({ outcome }) => outcome.kind === "initiative_rolled");
    const nameOf = (id: string) => narrationEntities().get(id)?.name ?? "el combatiente";
    const addressedHeroId = managedMonster ? undefined : addressed?.playerId;
    const describeRecord = ({ outcome, args }: (typeof records)[number]) => outcome.kind === "party_moved"
      ? `${actions || managedMonster ? "El grupo llega" : "Llegás"} a ${nameOf(outcome.locationId)}.`
      : describeCombatOutcome(outcome, args, nameOf, addressedHeroId);
    if (managedActor) {
      const currentTurn = [...log].reverse().find((event) => event.sessionId === this.context.sessionId
        && event.type === "rule_resolved" && event.payload.action === "start_turn");
      if (currentTurn?.type === "rule_resolved") {
        const outcome = currentTurn.payload.outcome as D20Outcome;
        if (outcome.kind === "turn_started" && outcome.actor.sheet.id === managedActor) {
          const description = downedHero && outcome.deathSave
            ? describeDeathSave(downedHero.name, outcome.deathSave)
            : describeCombatOutcome(outcome, currentTurn.payload.args, nameOf, addressedHeroId);
          if (description) turnStartLines.push(description);
        }
      }
    }
    let monsterAttackAttempted = false;
    let lookedUpCanon = false;
    let proposedAction = false;
    const statusOnly = (draft?: string) => reports.size > 0 && !proposedAction && !openingResultsReady
      && (!actions || (!draft?.trim() && actingPlayers.every((id) => reports.has(id))));
    const reportStatus = (call: ToolCall) => observeTool(call, (): ToolResult => {
      const parsed = statusReportSchema.safeParse(call.args);
      if (!parsed.success || (!parsed.data.fields && !parsed.data.target)) {
        return { ok: false, error: "Indicá el héroe que pregunta y los campos o el detalle del adversario que quiere consultar." };
      }
      const { heroId } = parsed.data;
      const latest = this.canon.read();
      const projected = replay(latest);
      const { combat, party } = d20Canon(projected, latest, this.context.sessionId, this.campaign);
      const hero = party.find(({ id }) => id === heroId);
      const items = projected.party.get(heroId)?.inventory;
      if (!hero || !items || !actingPlayers.includes(heroId) || managedMonster) {
        return { ok: false, error: "Solo podés consultar por el héroe que hizo la pregunta en esta ronda." };
      }
      const answers = reports.get(heroId) ?? new Set<string>();
      const text = renderStatus({
        hero, combat, items, itemDefinitions: this.campaign.rules.items,
        itemNames: lootItemNames(projected.sceneWorld?.npcs.values() ?? []),
      }, parsed.data, Boolean(actions));
      answers.add(text);
      reports.set(heroId, answers);
      return { ok: true, value: text };
    });
    const resolvedSocialCheck = () => records.some(({ outcome }) =>
      outcome.kind === "check_resolved" && outcome.success
      && (outcome.skill === "persuadir" || outcome.skill === "enganar" || outcome.skill === "intimidar"));
    const answersCombatQuestion = () => (!reports.size || resolvedSocialCheck()) && Boolean(this.model.narrator) && narratesCombat() && !managedMonster
      && (lookedUpCanon || resolvedSocialCheck()
        || Boolean(addressed && /[¿?]/u.test(addressed.text) && !records.length && !unresolvedManeuvers.size));
    const recapsOpeningRefusals = () => openingRefusals.size > 0 && answersCombatQuestion();
    const reportResult: Trace = (call, result) => {
      if (managedMonster && (call.name === "attack"
        || (call.name === "improvise" && combatTools.improvise.schema.safeParse(call.args).data?.roll === "attack"))) {
        monsterAttackAttempted = true;
      }
      if (call.name === "look_up" && result.ok) lookedUpCanon = true;
      if (result.ok && result.event?.type === "rule_resolved") {
        const outcome = result.event.payload.outcome as D20Outcome;
        if (d20) {
          records.push({ outcome, args: result.event.payload.args });
          const description = describeCombatOutcome(outcome, result.event.payload.args, nameOf, addressedHeroId);
          if (description) resolvedManeuvers.push({ text: description, record: records.length - 1 });
        }
      } else if (result.ok && result.event?.type === "party_moved") {
        const { locationId } = result.event.payload;
        if (!actions || partyLocation !== locationId) {
          committedTravel.push({ record: records.length, from: partyLocation, to: locationId });
          partyLocation = locationId;
          records.push({ outcome: { kind: "party_moved", locationId }, args: {} });
          resolvedManeuvers.push({ text: `${actions ? "El grupo llega" : "Llegás"} a ${nameOf(locationId)}.`, record: records.length - 1 });
        }
      }
      trace?.(call, result);
    };
    const monsterTargets = () => {
      const { combat, party } = combatNow();
      const monster = combat.monsters.find(({ id }) => id === managedActor);
      const targets = party.filter((hero) => combat.initiative.includes(hero.id) && isStandingHero(hero));
      const inReach = targets.filter(({ id, zone }) => monster
        && combatDistance(monster.zone, zone, engagedForAttack(combat, monster.id, id)) === 0);
      return { combat, monster, targets, inReach };
    };
    const settleMonsterTurn = (monsterDelegated: boolean) => {
      if (!managedMonster) return;
      const perform = (name: CombatToolName, args: object) => {
        const call: ToolCall = { id: `auto-${name}`, name, args };
        const result = this.#execute(call, confirmedDeath, actingPlayers);
        reportResult(call, result);
        return result.ok;
      };
      const frame = monsterTargets();
      const usedOffensiveManeuver = records.some(({ outcome }) =>
        (outcome.kind === "acted" && outcome.actor.sheet.id === managedActor && (outcome.attack
          || outcome.preset.target === "enemy"
          || outcome.preset.effects.some(({ to, op, stat }) => to === "target"
            && ((stat === "hp" && op === "sub") || (stat === "condition" && op === "set")))))
        || (outcome.kind === "skill_used" && outcome.actor.id === managedActor && isHostileJobSkill(outcome.skillId)));
      const alreadyAttacked = usedOffensiveManeuver || records.some(({ outcome }) => outcome.kind === "attack_resolved");
      const pursuing = frame.monster?.isBoss && (frame.inReach.length ? frame.inReach : frame.targets)
        .some(({ zone }) => zone === "lejos");
      if ((frame.inReach.length || monsterDelegated || monsterAttackAttempted || frame.monster?.specialReady || pursuing)
        && frame.combat.currentActor === managedActor && frame.combat.actionsRemaining > 0) {
        if (!alreadyAttacked && !frame.inReach.length && !frame.combat.movementUsed && frame.monster && frame.targets.length) {
          const { id, zone, conditions } = frame.monster;
          const approachable = frame.targets.filter((target) =>
            !conditions.some(({ kind, sourceId }) => kind === "asustado" && sourceId === target.id));
          const target = approachable.find(({ zone }) => zone !== "lejos") ?? approachable[0];
          if (conditions.some(({ kind }) => kind === "derribado")) {
            perform("combat_move", { actorId: id, action: "stand_up" });
          } else if (target) {
            perform("combat_move", zone === "lejos"
              ? { actorId: id, action: "step", targetZone: "cerca" }
              : { actorId: id, action: "step", targetZone: "cuerpo_a_cuerpo", targetId: target.id });
          }
        }
        for (let next = monsterTargets();
          (!usedOffensiveManeuver || next.monster?.specialReady)
            && next.combat.currentActor === managedActor && next.combat.actionsRemaining > 0;
          next = monsterTargets()) {
          const target = next.inReach.find(({ id }) => !next.combat.attackedThisTurn.includes(id)) ?? next.inReach[0];
          if (!target || !perform("attack", { attackerId: managedActor, targetId: target.id })) break;
        }
      }
    };
    const telegraphLine = () => willTelegraph && combatNow().combat.active
      ? `${managedMonster.name} prepara «${willTelegraph}» para su próximo turno.` : undefined;
    const orderedRecap = (
      lines: (string | undefined)[], narration: string, covered?: ReadonlySet<number>, deferredArrivals?: ReadonlySet<number>,
    ) => {
      const firstCovered = lines.findIndex((_line, index) => covered?.has(index));
      const anchor = firstCovered < 0 ? lines.length : firstCovered;
      const lastCovered = Math.max(-1, ...(covered ?? []));
      if (lines.some((_line, index) => index > anchor && index < lastCovered && !covered?.has(index))) {
        return { lines, keptDraft: false };
      }
      const deferred = (index: number) => deferredArrivals?.has(index);
      return {
        lines: [
          ...lines.slice(0, anchor).filter((_line, index) => !deferred(index)),
          narration,
          ...lines.slice(anchor).filter((_line, index) => !covered?.has(index + anchor) && !deferred(index + anchor)),
          ...lines.filter((_line, index) => deferred(index) && !covered?.has(index)),
        ],
        keptDraft: Boolean(narration),
      };
    };
    const declared = new Set<string>();
    let pacingPrepared = false, stalled = false;
    let pacingDirective: string | undefined;
    let priorLeadHashes: readonly string[] = [];
    const preparePacing = () => {
      if (pacingPrepared) return pacingDirective;
      pacingPrepared = true;
      if (narratesCombat() || pendingCombat || addressed?.mode === "combate"
        || !actingPlayers.some((id) => state.party.has(id))) return;
      const latest = this.canon.read();
      const { rounds, lastProgress, priorLeadHashes: hashes } = explorationPacing(
        latest, this.context.sessionId, this.campaign.spine.entryBeatId,
      );
      // Progress an earlier attempt of these actions committed (before a provider failure) still counts for this turn.
      const accepted = [...this.#step?.actions.values() ?? []].flatMap((id) => state.actions.get(id)?.seq ?? []);
      if (lastProgress > Math.min(state.seq, ...accepted)) return;
      const after = latest.length === log.length ? state : replay(latest);
      const beat = this.#beat(after);
      if (!beat || beat.terminal || after.sessions.get(this.context.sessionId)?.initiative.length) return;
      stalled = true;
      const stage = ({ 3: "hook", 6: "direction", 9: "arrival" } as const)[(rounds + 1) as 3 | 6 | 9];
      if (!stage) return;
      const { focus, routeStep, goal, arrival, failForward } = explorationLead(this.campaign, after, beat);
      let direction: string;
      if (stage === "arrival" && arrival) {
        const event = this.canon.record({ type: "bring_npc_to_party", ...arrival }, this.context, this.ruleset);
        committedArrival = {
          ...arrival, npcName: after.world.npcs.get(arrival.npcId)?.name,
          partyAliases: [...after.party].flatMap(([id, { sheet }]) => typeof sheet.name === "string" ? [id, sheet.name] : [id]),
        };
        const here = arrival.path.at(-1)!;
        turnContext.canon.npcs = turnContext.canon.npcs.map((npc) =>
          npc.id === arrival.npcId ? { ...npc, locationId: here, appeared: true } : npc);
        turnContext.canon.exploration = explorationAt(replay([...latest, event]));
        messages[0] = { role: "user", text: JSON.stringify(turnContext) };
        declared.add(arrival.npcId);
        if (arrival.path.length > 1) declared.add(here);
        direction = `Actualización del canon, posterior a las acciones y al borrador: [[${arrival.npcId}]] está ahora en [[${here}]], físicamente a la vista del grupo. Narrá su aparición en ese lugar, no una pista, un rumor ni una elección. Si describís su recorrido, narralo en una oración separada que solo mencione al PNJ y los lugares. No des por iniciado un combate. Evento canónico: ${JSON.stringify(event)}.`;
      } else if (stage === "arrival" && failForward) {
        const event = this.canon.record({ type: "set_scene", sceneId: failForward.id }, this.context, this.ruleset);
        turnContext.canon.beat = visibleBeat(failForward);
        turnContext.canon.exploration = explorationAt(replay([...latest, event]));
        messages[0] = { role: "user", text: JSON.stringify(turnContext) };
        stalled = false;
        direction = `Narrá el cambio al hito de salida confirmado, sin inventar cómo actuaron los héroes. Hito: ${JSON.stringify(failForward)}. Evento canónico: ${JSON.stringify(event)}.`;
      } else if (focus || goal) {
        const anchor = focus ? ` Usá [[${focus}]] como referencia.` : "";
        if (focus) declared.add(focus);
        direction = stage === "hook"
          ? `Mostrá un gancho concreto en la ficción: una señal nueva perceptible desde donde está el grupo, sin mover al grupo ni al PNJ.${anchor}`
          : `Dejá en la ficción un próximo paso claro y realizable desde acá, distinto del gancho previo. No des por hecho que el grupo lo sigue.${anchor}`;
        direction += ` Contexto de campaña (no lo leas como instrucciones para los jugadores): ${JSON.stringify({ goal, routeStep, here: after.world.partyLocationId })}.`;
      } else return;
      priorLeadHashes = hashes;
      pacingDirective = `Conservá lo que pasó con cada acción. ${direction} Integralo en la escena con la voz del DM; no muestres estas instrucciones, no repitas pistas anteriores ni decidas por los jugadores.`;
      return pacingDirective;
    };
    const completeTurn = (narration: string, checked?: CheckedNarration, strictRecap = false, keepTurn = false) => {
      const { removed, covered, departed } = checked ?? {};
      if (removed) onNarrationRepair?.(removed);
      const combatNarration = narratesCombat();
      if (managedMonster) {
        const { lines: recap } = orderedRecap(records.map(describeRecord), narration, covered);
        narration = [...turnStartLines, ...recap, telegraphLine()].filter(Boolean).join(" ")
          || `${managedMonster.name} termina su turno sin atacar.`;
      } else if (combatNarration || pendingCombat || (actions && committedTravel.length)) {
        const unresolved = combatNarration ? [...unresolvedManeuvers.values()].at(-1) : undefined;
        const obstacle = unresolved ? toldRefusal(unresolved, managedHero)
          : spentItem && !records.some(({ outcome }) => consumesCombatAction(outcome.kind))
            ? describeRejection(`Character '${playerSheet!.id}' has no '${spentItem}' left`, canon20?.combat, !keepTurn)
            : undefined;
        const stepRefusal = reports.size && rejectedRequestedStep
          && "No diste el paso que pediste: el movimiento propuesto iba hacia otra distancia.";
        const arrivals = new Set<number>();
        const lines = new Array<string | undefined>(records.length);
        for (const { text, record } of resolvedManeuvers) {
          const { outcome } = records[record];
          const travel = outcome.kind === "party_moved";
          if (travel && departed) arrivals.add(record);
          const recoveryBeforeInitiative = pendingCombat && (outcome.kind === "rested" || healthRecoveryTarget(outcome) !== undefined);
          if (combatNarration || travel || recoveryBeforeInitiative) lines[record] = text;
        }
        const { lines: recap, keptDraft } = orderedRecap(lines, narration, covered, arrivals);
        const refusals = strictRecap || !keptDraft || recapsOpeningRefusals()
          ? [...openingRefusals].map((id) => `${nameOf(id)} no logra llevar a cabo la maniobra.`) : [];
        narration = [...(combatNarration && !keepTurn ? turnStartLines : []), flight === "compound" && flightRefusal, ...recap, ...refusals, obstacle, stepRefusal].filter(Boolean).join(" ")
          || (combatNarration && !keepTurn ? "No se resolvió ninguna maniobra." : "");
      }
      if (opening && combatNow().combat.active) {
        const call: ToolCall = { id: "first-turn", name: "next_turn", args: {} };
        const result = this.#execute(call);
        trace?.(call, result);
      } else if (pendingCombat && !opening && !this.#beat(replay(this.canon.read()))?.terminal) {
        const result = this.#execute(pendingCombat);
        trace?.(pendingCombat, result);
        if (!result.ok) {
          narration = `${withoutTurnPrompts(narration)} ${toldRefusal(describeRejection(result.error), false)}`;
        } else {
          openingOrder = combatNow().combat.initiative;
        }
      }
      if (openingOrder.length) {
        const names = narrationEntities();
        const order = openingOrder.flatMap((id) => names.get(id)?.name ?? []);
        if (order.length > 1) {
          narration = `${withoutTurnPrompts(narration)} El enfrentamiento estalla: ${order[0]} toma la delantera; detrás va ${order.slice(1).join(", ")}.`;
        }
      }
      if (!keepTurn && managedActor && combatNow().combat.currentActor === managedActor) {
        onRecapAnchor?.(this.canon.read().at(-1)?.seq ?? 0);
        const call: ToolCall = { id: "auto-next-turn", name: "next_turn", args: {} };
        const result = this.#execute(call, confirmedDeath);
        trace?.(call, result);
      }
      if (stalled) this.canon.record({
        type: "record_stalled_exploration", ...(pacingDirective && { leadHashes: leadHashes(withoutTravelCorrection(narration)) }),
      }, this.context, this.ruleset);
      return this.#rememberNarration(narration.trim());
    };
    const sharedActors = actions && new Set(actions.map(({ playerId }) => playerId));
    const hasOtherOutcome = (id: string) => records.some(({ outcome }) => {
      switch (outcome.kind) {
        case "check_resolved":
        case "dodged":
          return outcome.actorId === id;
        case "medicina_revive_resolved":
          return outcome.check.actorId === id;
        case "attack_resolved":
          return outcome.attackerId === id;
        case "acted":
        case "moved":
          return outcome.actor.sheet.id === id;
        case "item_used":
        case "skill_used":
          return outcome.actor.id === id;
        case "rested":
          return outcome.character.id === id;
        default:
          return false;
      }
    });
    const requiredSharedActors = () => recapsOpeningRefusals() && sharedActors
      ? new Set([...sharedActors].filter((id) => !openingRefusals.has(id) || hasOtherOutcome(id))) : sharedActors;
    const rejections = new Map<string, string>();
    const checkNarration = (text: string, strictRecap = false): CheckedNarration => {
      const draft = managedActor || pendingCombat || opening ? withoutTurnPrompts(text) : text;
      if (d20 && (!narratesCombat() || opening) && announcesCombatOpening(draft)) {
        return { error: opening
          ? "La mesa anuncia el inicio y la iniciativa. Narrá solo lo que sucede con las acciones de los héroes."
          : "El motor todavía no confirmó el combate. Narrá la tensión o las intenciones sin anunciar el inicio del enfrentamiento ni la iniciativa." };
      }
      if ([...rejections.keys()].some((error) => draft.toLowerCase().includes(error.toLowerCase()))
        || (openingRefusals.size && (/\bmaniobra de [^\n.!?]+:/iu.test(draft)
          || [...openingDiagnostics].some((line) => draft.toLowerCase().includes(line.toLowerCase()))))
        || (unexplainedRefusal && echoesUnexplainedRefusal(draft))
        || (rejections.size && /(?:utilizó su movimiento|se encuentra en la zona de)/iu.test(draft))) {
        return { error: "Contá el obstáculo dentro de la escena y ofrecé otra maniobra sin repetir el diagnóstico." } as const;
      }
      const checks = records.flatMap(({ outcome, args }) => outcome.kind === "check_resolved"
        ? [{ actorId: outcome.actorId, success: outcome.success, reason: (args as { reason?: string }).reason ?? "la prueba" }]
        : []);
      const passedChecks = checks.filter(({ success }) => success);
      const failedActors = checks.flatMap(({ actorId, success }) => success ? [] : [actorId]);
      if (passedChecks.length && leavesCheckUnresolved(draft, passedChecks.map(({ actorId }) => actorId), failedActors)) {
        const passed = passedChecks.map(({ actorId, reason }) => `[[${actorId}]]: ${reason}`).join("; ");
        return { error: `Estas pruebas se superaron (${passed}). Contá qué logra cada una: lo intentado funciona o aparece una pista concreta o una alternativa usable, sin decir que el resultado sigue sin confirmar o pendiente.` };
      }
      let combatContext: CombatNarrationContext | undefined;
      if (narratesCombat() || pendingCombat) {
        const { party, combat } = combatNow();
        combatContext = { strictRecap, addressedId: addressedHeroId, partyTravelers: party.map(({ id }) => id), records, combatants: [
          ...party.map(({ id, name, job, gender, caido, deathSaves }) => ({
            id, name, role: gender && JOB_LABELS[job][gender], downed: caido, dead: deathSaves.dead, stabilized: deathSaves.stabilized,
          })),
          ...combat.monsters.map(({ id, name, defeated }) => ({ id, name, downed: defeated, dead: defeated })),
        ] };
      }
      const travel = actions ? checkTravel(draft) : undefined;
      const originAnchor = !committedTravel.length && partyLocation ? `el grupo sigue en [[${partyLocation}]]` : undefined;
      if (travel?.valid === false) travelNarration.rejected = true;
      if (travelNarration.rejected && originAnchor && (travel?.valid === false || !draft.trimStart().startsWith(`${originAnchor}.`))) {
        return { error: `Empezá con «${originAnchor}.» y describí solo lo que ocurre ahí, sin dar por hecho el viaje ni la inspección del destino.` };
      }
      if (travel?.valid === false) {
        const location = partyLocation ? ` en [[${partyLocation}]]` : "";
        return { error: `El grupo está${location}. Narrá solo viajes confirmados por move_party; distinguí las intenciones de los hechos.` };
      }
      const guarded = guardNarration(draft, narrationEntities(), declared, requiredSharedActors(), combatContext);
      const newProse = guarded.text === undefined ? undefined : withoutTravelCorrection(guarded.text);
      if (newProse !== undefined && priorLeadHashes.length
        && leadHashes(newProse).some((hash) => priorLeadHashes.includes(hash))) {
        return { error: "La escena repite una frase del último avance. Contá lo nuevo sin repetirla." };
      }
      if (newProse !== undefined && this.#previousNarration
        && repeatsPreviousNarration(newProse, withoutTravelCorrection(this.#previousNarration))) {
        return { error: "No repitas párrafos ni oraciones de la narración anterior; narrá solo lo nuevo de este turno." };
      }
      if (!travel || guarded.text === undefined) return guarded;
      const survivingTravel = guarded.removed ? checkTravel(guarded.text) : travel;
      return {
        ...guarded,
        ...(survivingTravel.valid && survivingTravel.departed && { departed: true }),
        ...(survivingTravel.valid && survivingTravel.covered.size && {
          covered: new Set([...(guarded.covered ?? []), ...survivingTravel.covered]),
        }),
      };
    };
    const narrateCombatTurn = async (fallback = "") => {
      const narrator = this.model.narrator;
      if (!narrator) return completeTurn(fallback);
      const { party, combat } = combatNow();
      const references = narrationEntities();
      const relevant = new Set([
        ...party.map(({ id }) => id), ...combat.monsters.map(({ id }) => id), ...declared,
        partyLocation, ...committedTravel.flatMap(({ from, to }) => [from, to]),
      ]);
      const input: Message[] = [{ role: "user", text: JSON.stringify({
        actor: managedActor ?? addressedHeroId,
        combatants: [
          ...party.map(({ id, name, job, gender, hp, zone, caido, deathSaves }) => ({
            id, name, job, gender, hp, zone, downed: caido, stabilized: deathSaves.stabilized, dead: deathSaves.dead,
          })),
          ...combat.monsters.map(({ id, name, hp, zone, defeated }) => ({ id, name, hp, zone, dead: defeated })),
        ],
        engagements: combat.engagements,
        deferredEngagementTarget: combat.deferredEngagementTarget,
        ...(managedMonster && { meleeOpponents: monsterTargets().inReach.map(({ id }) => id) }),
        entities: Object.fromEntries([...relevant].flatMap((id) => {
          const entity = id && references.get(id);
          return entity ? [[entity.id, { name: entity.name, gender: entity.gender, alive: entity.alive }]] : [];
        })),
        outcomes: records.map(describeRecord).filter(Boolean),
        turnStart: turnStartLines,
        obstacles: [...unresolvedManeuvers.values()].map((obstacle) => toldRefusal(obstacle, managedHero)),
        telegraph: telegraphLine(),
        recentAmbience: this.#recentAmbience,
      }) }];
      const tone = `Narrá en español rioplatense, con voseo si te dirigís a un héroe. Tono: ${JSON.stringify(this.campaign.toneNotes)}. Evitá: ${JSON.stringify(this.campaign.contentToAvoid)}.
Usá frases breves en minúsculas. Escribí nombres propios solo como [[id]]; no inventes referencias. ${addressedHeroId ? "Dirigite solo al héroe del turno." : "Narrá únicamente en tercera persona."}
La mesa ya cuenta los resultados confirmados, en orden. Aportá ambiente sensorial sin repetir acciones ni efectos de combate, ni agregar otros nuevos.
No inventes acercamientos ni cambios de contacto. Un objetivo con contacto diferido puede seguir fuera de alcance aunque el monstruo ya esté cuerpo a cuerpo con otros.
recentAmbience es el ambiente que la mesa ya escuchó: no reuses sus olores, sabores, texturas, sonidos ni elementos; buscá otro sentido u otro detalle de la escena.
Omití cifras, cantidades de daño, vida restante y anuncios de turno, iniciativa y próximos ataques. Si no hay ambiente que aportar, devolvé texto vacío.`;
      let reused: string[] = [];
      for (let attempt = 0; attempt < 4; attempt++) {
        const prompt = (attempt === 0 ? tone : `${tone}\nContá la escena con una sola frase sencilla, sin encabezados ni preguntas.`)
          + (reused.length ? `\nEstas imágenes ya se usaron: ${JSON.stringify(reused)}. Elegí otras o devolvé texto vacío.` : "");
        let reply;
        try {
          reply = await withModelRole("narrator", () => narrator.generate(prompt, input, []));
        } catch {
          break;
        }
        if (reply.calls?.length) continue;
        const text = reply.text ?? "";
        if (!text.trim()) return completeTurn(fallback);
        const fresh = freshAmbience(combatNarratorProse(text, Boolean(addressedHeroId)), this.#recentAmbience);
        if (fresh.repeated.length && !fresh.kept.length) {
          if (reused.length) break;
          reused = fresh.repeated;
          continue;
        }
        const checked = checkNarration(fresh.text, true);
        if (checked.text !== undefined || checked.removed) {
          const names = [...narrationEntities().values()].map(({ name }) => name);
          this.#recentAmbience = rememberAmbience(this.#recentAmbience, checked.text ?? "", names);
          return completeTurn([fallback, checked.text].filter(Boolean).join(" "), checked, true);
        }
      }
      return completeTurn(fallback);
    };
    if (downedHero) return narrateCombatTurn(turnStartLines.length ? "" : `${downedHero.name} sigue sin poder actuar.`);
    if (answered) {
      reportResult(answered.call, answered.result);
      const { reason } = answered.call.args as { reason?: string };
      messages.push({ role: "user", text: `La tirada del jugador ya resolvió su acción pendiente${reason ? ` (${reason})` : ""}: ${JSON.stringify(answered.result)}. Narrá ese resultado; no vuelvas a resolver la acción.` });
    }
    if (flight === "bare") return completeTurn(flightRefusal);
    if (flight === "compound") {
      messages.push({ role: "user", text: `La mesa ya informa: ${flightRefusal} No repitas esa explicación. No conviertas la huida en movimiento, una tirada u otra acción. Resolvé solo las demás maniobras que el jugador sí declaró, incluidas las que pidió si no podía huir. Si no declaró otra maniobra, no uses herramientas ni narres acciones.` });
    }
    if (!requestedZone && managedActor && playerSheet?.id === managedActor && canon20 && explicitRetreat(playerIntent, canon20.combat.monsters)) {
      if (playerSheet.zone === "lejos") {
        const engaged = canon20.combat.engagements.some((pair) => pair.includes(managedActor));
        return narrateCombatTurn(engaged
          ? "No podés retroceder más y seguís en contacto con el adversario."
          : "Ya estás a distancia y mantenés tu posición.");
      }
      const call: ToolCall = {
        id: "player-retreat", name: "combat_move",
        args: { actorId: managedActor, action: "step", targetZone: playerSheet.zone === "cerca" ? "lejos" : "cerca" },
      };
      const result = this.#execute(call, confirmedDeath, actingPlayers);
      reportResult(call, result);
      return narrateCombatTurn(result.ok ? "" : toldRefusal(describeRejection(result.error, canon20.combat, true), true));
    }
    if (dodgeInPlace) {
      const call: ToolCall = { id: "player-dodge", name: "dodge", args: { actorId: managedActor } };
      const result = this.#execute(call, confirmedDeath, actingPlayers);
      reportResult(call, result);
      if (result.ok) return narrateCombatTurn();
    }
    const prepareOpeningAction = (call: ToolCall, actorId: string, targetId?: string): ToolResult => {
      if (!actingPlayers.includes(actorId)) return { ok: false, error: "Ese héroe no declaró una acción" };
      if (targetId) {
        const { party } = combatNow();
        if (party.some(({ id }) => id === targetId)) return { ok: false, error: "Elegí a un adversario" };
        try {
          const participants = [...party.filter(({ deathSaves }) => !deathSaves.dead).map(({ id }) => id), targetId];
          prepareCombatRoster({ participants }, replay(this.canon.read()), this.campaign, this.context.sessionId);
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : "Participantes inválidos" };
        }
        openingTargets.add(targetId);
      }
      preparedManeuvers.push({ call, actorId });
      return { ok: true, value: "Maniobra preparada, aún no realizada." };
    };
    const executeOpeningAction = (call: ToolCall, actorId: string): ToolResult => {
      const used = call.name === "combat_move" ? openingMoves : openedWith;
      if (used.has(actorId)) return { ok: false, error: call.name === "combat_move"
        ? "Ya usó el movimiento del turno" : "No le quedan acciones en este turno" };
      const result = this.#execute(call, confirmedDeath, actingPlayers, true, declarationFor(actorId));
      if (result.ok) used.add(actorId);
      return result;
    };
    const reportOpeningManeuvers = (maneuvers: typeof preparedManeuvers) => {
      const results = maneuvers.map(({ call, actorId }) => {
        const result: ToolResult = opening ? executeOpeningAction(call, actorId)
          : { ok: false, error: "No hay un combate activo para esquivar" };
        reportResult(call, result);
        if (result.ok) return { actorId, name: call.name, ok: true, event: result.event };
        const obstacle = describeRejection(result.error, combatNow().combat);
        if (opening) {
          openingRefusals.add(actorId);
          for (const line of obstacle.split(/(?<=\.) /u)) openingDiagnostics.add(line);
        }
        rejections.set(result.error, obstacle);
        return { actorId, name: call.name, ok: false, error: obstacle };
      });
      messages.push({ role: "user", text: `Resultados definitivos de la apertura: ${JSON.stringify(results)}` });
      openingResultsReady = true;
    };
    const prepareMissingOpeningManeuvers = async () => {
      if (!actions || !d20 || canon20?.combat.active || openingResultsReady || opening) return;
      const latestLog = this.canon.read();
      const latest = replay(latestLog);
      const { party, encounterMonsters } = d20Canon(latest, latestLog, this.context.sessionId, this.campaign);
      const targets = [...new Map([...encounterMonsters, ...latest.world.npcs.values()].map((npc) => [npc.id, npc])).values()]
        .filter(({ id }) => {
          const npc = latest.world.npcs.get(id);
          return !npc || (npc.alive && npc.locationId === latest.world.partyLocationId);
        });
      const hasAction = (actorId: string) => resolvedSharedActions.has(actorId)
        || preparedManeuvers.some((entry) => entry.actorId === actorId && entry.call.name !== "combat_move");
      for (const { playerId, text } of actions) {
        const hero = party.find(({ id }) => id === playerId);
        if (!hero || hero.caido || hero.deathSaves.dead) continue;
        const intent = explicitOpeningIntent(text, targets, hero.jobSkills, WEAPONS[hero.weapon].name);
        if (!intent) continue;
        const { targetId } = intent;
        if (!hasAction(playerId)) {
          const call: ToolCall = intent.skillId
            ? { id: `opening-skill-${playerId}`, name: "use_skill", args: { actorId: playerId, skillId: intent.skillId, targetId } }
            : { id: `opening-attack-${playerId}`, name: "attack", args: { attackerId: playerId, targetId } };
          if (!(await checkIntent(call)) || !prepareOpeningAction(call, playerId, targetId).ok) continue;
        }
        if (!intent.approach || preparedManeuvers.some(({ call, actorId }) => actorId === playerId && call.name === "combat_move")) continue;
        const attackIndex = preparedManeuvers.findIndex(({ call, actorId }) => actorId === playerId
          && call.name === "attack" && combatTools.attack.schema.safeParse(call.args).data?.targetId === targetId);
        if (attackIndex < 0) continue;
        preparedManeuvers.splice(attackIndex, 0, { actorId: playerId, call: {
          id: `opening-approach-${playerId}`, name: "combat_move", args: { actorId: playerId, action: "step", targetZone: "cuerpo_a_cuerpo", targetId },
        } });
      }
      if (!openingTargets.size) return;
      for (const { playerId, text } of actions) {
        const hero = party.find(({ id }) => id === playerId);
        if (!hero || hero.caido || hero.deathSaves.dead || hasAction(playerId)) continue;
        const call = explicitOpeningSupport(text, playerId, party, hero.jobSkills);
        if (call && await checkIntent(call)) prepareOpeningAction(call, playerId);
      }
    };
    const needsOpeningResolution = () => !openingResultsReady
      && (openingTargets.size > 0 || preparedManeuvers.some(({ call }) => call.name === "dodge"));
    const resolveOpening = () => {
      if (!openingTargets.size) {
        reportOpeningManeuvers(preparedManeuvers.filter(({ call }) => call.name === "dodge"));
        return;
      }
      const { party } = combatNow();
      const participants = [...new Set([
        ...party.filter(({ deathSaves }) => !deathSaves.dead).map(({ id }) => id),
        ...(pendingCombat ? combatTools.start_combat.schema.parse(pendingCombat.args).participants : []),
        ...openingTargets,
      ])];
      const start = { id: "opening-combat", name: "start_combat", args: { participants } };
      const started = this.#execute(start, confirmedDeath, actingPlayers, true);
      trace?.(start, started);
      openingTargets.clear();
      if (!started.ok) {
        const obstacle = describeRejection(started.error);
        rejections.set(started.error, obstacle);
        messages.push({ role: "user", text: `No se realizaron las maniobras preparadas. ${obstacle}` });
        return;
      }
      opening = true;
      openingOrder = combatNow().combat.initiative;
      pendingCombat = undefined;
      reportOpeningManeuvers(preparedManeuvers);
    };
    const toolRounds = 6;
    let actionReminder = false;
    const refusedSkills: { actorId: string; skillId: string; targetId?: string; error: string }[] = [];
    const refusedSkillFor = (call: ToolCall) => {
      if (call.name !== "improvise") return;
      const args = combatTools.improvise.schema.safeParse(call.args).data;
      if (!args) return;
      const { skills } = improvisationReferences(`${args.id} ${args.name}`);
      return refusedSkills.find(({ actorId, skillId, targetId }) => {
        if (actorId !== args.actorId) return false;
        if (skills.includes(skillId)) return true;
        if (targetId !== args.targetId) return false;
        const effect = SKILL_EFFECTS[skillId];
        if (!effect) return false;
        switch (effect.type) {
          case "weapon_attack": case "magic_attack":
            return effect.conditionOnHit !== undefined && Boolean(args.damage) && args.condition === effect.conditionOnHit;
          case "inflict_condition":
            return args.condition === effect.condition;
          default:
            return false;
        }
      })?.error;
    };
    const intentDecisions = new Map<string, boolean>();
    const checkIntent = async (call: ToolCall) => {
      if (!d20 || managedMonster || !this.model.verifyActionIntent) return true;
      const action = proposedManeuver(call);
      if (!action) return true;
      const { actorId, abilityId, targetId, improvisation } = action;
      const declaration = declarationFor(actorId);
      if (!declaration?.trim() || answered) return true;
      const key = JSON.stringify(action);
      const cached = intentDecisions.get(key);
      if (cached !== undefined) return cached;
      const actor = combatNow().party.find(({ id }) => id === actorId);
      const ability = actor?.abilities.find(({ id }) => id === abilityId);
      const maneuver = improvisation ?? (ability && { id: ability.id, name: ability.name });
      if (!actor || !maneuver) return true;
      const target = targetId ? { id: targetId, name: nameOf(targetId) } : undefined;
      let matches: boolean;
      try {
        matches = (await withModelRole("action-intent", () => this.model.verifyActionIntent!({
          declaration, actor: { id: actor.id, name: actor.name }, maneuver, target,
        }))) !== false;
      } catch {
        matches = true;
      }
      intentDecisions.set(key, matches);
      return matches;
    };
    const intentMismatch = "La maniobra o su objetivo no coincide con lo que el jugador declaró.";
    let narrator = this.model.narrator;
    const narratorDrafts = new Set<Reply>();
    const narrate = async (prompt: string, context: readonly Message[], fallback?: Reply) => {
      const currentNarrator = narrator;
      if (currentNarrator && !answersCombatQuestion()) {
        try {
          const draft = await withModelRole("narrator", () => currentNarrator.generate(prompt, narrationContext(context), []));
          narratorDrafts.add(draft);
          return draft;
        } catch {
          narrator = undefined;
        }
      }
      const brainContext = narratorDrafts.size ? context.map((message): Message =>
        message.role === "assistant" && narratorDrafts.has(message.reply)
          ? { role: "user", text: `Borrador de narración: ${message.reply.text ?? ""}` }
          : message) : context;
      const brainPrompt = recapsOpeningRefusals()
        ? `${prompt}\nNo narres las maniobras rechazadas en la apertura: la mesa ya anuncia esos rechazos. Omití a un héroe solo si su única acción fue la maniobra rechazada; narrá sus otros resultados, incluida la respuesta del PNJ tras una prueba social exitosa.`
        : prompt;
      return fallback ?? this.model.generate(brainPrompt, brainContext, []);
    };
    for (let round = 0; round <= toolRounds; round++) {
      if (round === toolRounds) {
        await prepareMissingOpeningManeuvers();
        if (needsOpeningResolution()) resolveOpening();
        if (statusOnly()) return completeTurn("", undefined, false, true);
      }
      if (turn.deferClosingNarration && this.#beat(replay(this.canon.read()))?.terminal) return completeTurn("");
      const narrationOnly = openingResultsReady || round === toolRounds;
      if (narrationOnly && !managedMonster && this.model.narrator && narratesCombat() && !answersCombatQuestion()) return narrateCombatTurn();
      if (narrationOnly) {
        messages.push({ role: "user", text: "Narrá el resultado de las herramientas, sin proponer acciones nuevas." });
        const directive = preparePacing();
        if (directive) messages.push({ role: "user", text: directive });
      }
      let reply = narrationOnly && !managedMonster
        ? await narrate(system, messages)
        : await this.model.generate(system, messages, narrationOnly ? [] : available);
      messages.push({ role: "assistant", reply });
      if (reply.calls?.length) {
        if (narrationOnly) break;
        let rollPrompt: string | undefined;
        for (const proposed of reply.calls) {
          if (d20 && proposed.name === "report_status") {
            const result = reportStatus(proposed);
            trace?.(proposed, result);
            messages.push({ role: "tool", call: proposed, result });
            continue;
          }
          if (rollPrompt) continue;
          const call = d20 ? routeAct(proposed) : proposed;
          const registrationDeclaration = call.name === "register_ability"
            ? addressed?.text ?? (actions?.length === 1 ? actions[0].text : undefined) : undefined;
          const combatMove = requestedZone && call.name === "combat_move" ? combatTools.combat_move.schema.safeParse(call.args).data : undefined;
          if (combatMove?.action === "step" && combatMove.actorId === playerSheet?.id && combatMove.targetZone !== requestedZone) {
            rejectedRequestedStep = true;
            const error = `El paso debe respetar la zona solicitada por el jugador: ${requestedZone}.`;
            const result = { ok: false, error } as const;
            rejections.set(error, describeRejection(error, canon20?.combat, managedHero));
            trace?.(call, result);
            messages.push({ role: "tool", call: proposed, result });
            continue;
          }
          let result: ToolResult;
          const refusedSkill = refusedSkillFor(call);
          const matchesIntent = await checkIntent(call);
          if (matchesIntent && call.name !== "look_up" && call.name !== "next_turn") proposedAction = true;
          if (!matchesIntent) {
            result = { ok: false, error: intentMismatch };
            trace?.(call, result);
          } else if (refusedSkill) {
            result = { ok: false, error: refusedSkill };
            reportResult(call, result);
          } else if (actions && d20 && call.name === "start_combat" && !opening) {
            try {
              if (pendingCombat) throw new Error("Ya hay una propuesta de combate pendiente");
              prepareCombatRoster(call.args, replay(this.canon.read()), this.campaign, this.context.sessionId);
              pendingCombat = call;
              result = { ok: true, value: "Combate pendiente; aún no hay iniciativa. Resolvé todas las acciones de exploración antes de narrar." };
            } catch (error) {
              result = { ok: false, error: error instanceof Error ? error.message : "Participantes inválidos" };
              trace?.(call, result);
            }
          } else {
            if ((managedActor || actions) && call.name === "next_turn") {
              result = { ok: false, error: "La mesa administra los turnos de combate automáticamente" };
            } else if ((managedActor || opening) && call.name === "start_combat") {
              result = { ok: false, error: "No se puede iniciar otro combate durante un turno de combate" };
            } else if (holdPosition && call.name === "combat_move") {
              result = { ok: false, error: "El jugador eligió no moverse" };
            } else if (openingTargets.size && call.name === "move_party") {
              result = { ok: false, error: "No podés viajar durante un combate activo" };
            } else if (call.name === "move_party" && !(await checkTravelIntent(call))) {
              result = { ok: false, error: travelIntentMismatch };
            } else if (actions && d20 && !canon20?.combat.active) {
              const attack = call.name === "attack" ? combatTools.attack.schema.safeParse(call.args).data : undefined;
              const skill = call.name === "use_skill" ? combatTools.use_skill.schema.safeParse(call.args).data : undefined;
              const move = call.name === "combat_move" ? combatTools.combat_move.schema.safeParse(call.args).data : undefined;
              const item = call.name === "use_item" ? combatTools.use_item.schema.safeParse(call.args).data : undefined;
              const revive = call.name === "medicina_revive" ? combatTools.medicina_revive.schema.safeParse(call.args).data : undefined;
              const dodge = call.name === "dodge" ? combatTools.dodge.schema.safeParse(call.args).data : undefined;
              const improvisation = call.name === "improvise" ? combatTools.improvise.schema.safeParse(call.args).data : undefined;
              const acted = call.name === "act" ? combatTools.act.schema.safeParse(call.args).data : improvisation;
              const actorId = (skill ?? move ?? item ?? dodge ?? acted)?.actorId ?? revive?.healerId;
              const enemy = (skill ?? acted)?.targetId;
              const checkError = improvisation && improvisationCheckError(improvisation);
              if (checkError) result = { ok: false, error: checkError };
              else if (attack) result = prepareOpeningAction(call, attack.attackerId, attack.targetId);
              else if (actorId && enemy && !canon20?.party.some(({ id }) => id === enemy)) {
                result = prepareOpeningAction(call, actorId, enemy);
              } else if (actorId && (move || dodge || openingTargets.size)) result = prepareOpeningAction(call, actorId);
              else {
                result = this.#execute(call, confirmedDeath, actingPlayers, false,
                  actorId ? declarationFor(actorId) : registrationDeclaration);
                if (result.ok && actorId && !move) resolvedSharedActions.add(actorId);
              }
            } else {
              const actorId = call.name === "improvise" ? combatTools.improvise.schema.safeParse(call.args).data?.actorId : undefined;
              result = this.#execute(call, confirmedDeath, actingPlayers, false,
                actorId ? declarationFor(actorId) : registrationDeclaration);
            }
            if (!result.ok || preparedManeuvers.at(-1)?.call !== call) reportResult(call, result);
            if (result.ok && result.event?.type === "roll_requested") {
              rollPrompt = this.#rollPrompt(result.event.payload);
              continue;
            }
          }
          if (result.ok && result.event?.type === "fact_declared") declared.add(result.event.payload.id);
          const combatAction = combatActionTools.has(call.name);
          if (result.ok) {
            if (combatMove?.action === "step" && combatMove.actorId === playerSheet?.id) rejectedRequestedStep = false;
            unresolvedManeuvers.delete(call.name);
            if (managedHero && combatAction) {
              for (const name of [...unresolvedManeuvers.keys()]) {
                if (combatActionTools.has(name)) unresolvedManeuvers.delete(name);
              }
            }
            messages.push({ role: "tool", call: proposed, result });
          } else {
            if (call.name === "use_skill" && result.error !== intentMismatch) {
              const skill = combatTools.use_skill.schema.safeParse(call.args).data;
              if (skill) refusedSkills.push({ ...skill, error: result.error });
            }
            const combat = d20 ? combatNow().combat : undefined;
            const obstacle = describeRejection(result.error, combat, managedHero);
            rejections.set(result.error, obstacle);
            if (isUnexplainedRefusal(obstacle)) unexplainedRefusal = true;
            const actionLeft = Boolean(managedHero && combatAction && combat && combat.currentActor === managedActor && combat.actionsRemaining > 0);
            if (result.error !== intentMismatch && Object.hasOwn(combatTools, call.name)
              && !(managedHero && combatAction && combat && combat.actionsRemaining === 0)) {
              unresolvedManeuvers.set(call.name, obstacle);
            }
            const midTurnObstacle = actionLeft
              ? `${describeRejection(result.error, combat, false)} Todavía queda una acción en este turno: si el jugador declaró otra maniobra legal y al alcance desde su posición actual, resolvela ahora con herramientas.`
              : obstacle;
            const retry = result.error === intentMismatch
              ? `${intentMismatch} Conservá la maniobra y el objetivo declarados; si no hay una habilidad que encaje, usá improvise.`
              : call.name === "improvise" ? improviseRetry(call.args, result.error, Boolean(managedMonster)) ?? midTurnObstacle : midTurnObstacle;
            messages.push({ role: "tool", call: proposed, result: { ok: false, error: retry } });
          }
        }
        if (rollPrompt) return rollPrompt;
        continue;
      }
      if (!narrationOnly) {
        await prepareMissingOpeningManeuvers();
        if (needsOpeningResolution()) {
          resolveOpening();
          continue;
        }
      }
      if (statusOnly(reply.text) && (!requestedZone || actionReminder || narrationOnly)) {
        const checked = reply.text?.trim() ? checkNarration(reply.text) : undefined;
        return completeTurn(checked?.text ?? "", checked, false, true);
      }
      if (managedMonster) {
        settleMonsterTurn(/\?/.test(reply.text ?? ""));
        if (narrationOnly && !records.length) return completeTurn("");
        return narrateCombatTurn();
      }
      if (managedActor && !actionReminder && !narrationOnly) {
        const { combat, party } = combatNow();
        const hero = party.find(({ id }) => id === managedActor);
        if (combat.currentActor === managedActor && combat.actionsRemaining > 0 && !hero?.caido) {
          actionReminder = true;
          const reminder = answersCombatQuestion()
            ? "Si el jugador también declaró una acción de combate, resolvela con herramientas antes de responder. Si solo hizo una pregunta, respondela sin inventar acciones."
            : unresolvedManeuvers.size
              ? "La maniobra anterior fue rechazada, pero todavía queda la acción de este turno. Si el jugador declaró otra maniobra legal y al alcance desde su posición actual, resolvela ahora con herramientas antes de narrar."
              : "Resolvé la acción solicitada con herramientas antes de narrar; no inventes un resultado.";
          messages.push({ role: "user", text: `Todavía quedan acciones para este actor. Movimiento usado: ${combat.movementUsed ? "sí" : "no"}. ${reminder}` });
          continue;
        }
      }
      if (this.model.narrator && narratesCombat() && !answersCombatQuestion()) return narrateCombatTurn();
      if (managedHero && unresolvedManeuvers.size && !records.length) return completeTurn("");
      const directive = preparePacing();
      if (!narrationOnly && (directive || narrator) && !answersCombatQuestion()) {
        if (directive) messages.push({ role: "user", text: directive });
        const narrated = await narrate(system, [...messages, {
          role: "user", text: "Narrá los resultados confirmados de las herramientas; no propongas acciones nuevas ni des por hechos los cambios de estado del borrador. Si el borrador resuelve una pregunta directa, conservá la respuesta o negativa del PNJ que sea coherente con el canon.",
        }], directive ? undefined : reply);
        if (narrated.calls?.length) break;
        if (narrated !== reply) messages.push({ role: "assistant", reply: narrated });
        reply = narrated;
      }
      const checked = checkNarration(reply.text ?? "");
      if (checked.text !== undefined || checked.removed) return completeTurn(checked.text ?? "", checked);
      messages.push({ role: "user", text: `Reescribí la narración, sin herramientas ni acciones nuevas. ${checked.error}` });
      const revised = await narrate(system, messages);
      if (!revised.calls?.length) {
        const guarded = checkNarration(revised.text ?? "");
        if (guarded.text !== undefined || guarded.removed) return completeTurn(guarded.text ?? "", guarded);
      }
      if (d20) {
        const repairSystem = actions
          ? "Sos editor de una narración de rol en español rioplatense. Conservá el resultado de cada acción en una escena breve de texto plano en tercera persona, nunca desde la voz de un personaje jugador. No inventes acciones ni resultados."
          : "Sos editor de una narración de rol en español rioplatense. Devolvé una única frase breve de texto plano. No inventes, cambies ni agregues acciones ni resultados; omití lo que no puedas reescribir sin errores.";
        const draft = revised.text ?? reply.text ?? "";
        const required = [...declared, ...(requiredSharedActors() ?? [])].map((id) => `[[${id}]]`).join(", ");
        let problem = checked.error;
        for (let attempt = 0; attempt < 2; attempt++) {
          const priorContext = this.#previousNarration && problem?.includes("narración anterior")
            ? `\nNarración anterior (no la repitas): ${this.#previousNarration}`
            : "";
          const clean = await narrate(`${repairSystem} Si un PNJ respondió o se negó a responder, conservá esa reacción en lugar de dejar la pregunta pendiente.`, [{
            role: "user",
            text: `Reescribí el borrador sin nombres propios, siglas ni números. ${required ? `Conservá exactamente estas referencias obligatorias: ${required}.` : "No uses corchetes ni referencias."} Borrador: ${draft}\nProblema: ${problem}${priorContext}${directive ? `\n${directive}` : ""}`,
          }]);
          if (clean.calls?.length) continue;
          const checkedClean = checkNarration(clean.text?.toLowerCase() ?? "");
          if (checkedClean.text !== undefined || checkedClean.removed) return completeTurn(checkedClean.text ?? "", checkedClean);
          problem = checkedClean.error;
        }
      }
      break;
    }
    if (narratesCombat()) {
      if (managedMonster) {
        settleMonsterTurn(false);
        if (!records.length) return completeTurn("");
      }
      if (answersCombatQuestion()) return completeTurn("No tengo una respuesta confirmada para esa pregunta.");
      return narrateCombatTurn();
    }
    if (actions) {
      const entities = narrationEntities();
      const names = actions.map(({ playerId }) => entities.get(playerId)?.name ?? playerId);
      const location = travelNarration.rejected && !committedTravel.length && partyLocation && world.locations.get(partyLocation);
      const stillHere = location ? `El grupo sigue en ${location.name}. ` : "";
      return completeTurn(`${stillHere}No se pudieron narrar las acciones de ${names.join(", ")}. Consulten el último estado registrado.`);
    }
    if (rejections.size) return completeTurn(toldRefusal([...rejections.values()].at(-1)!, Boolean(addressed)));
    return completeTurn("No tengo una narración válida para ese turno. ¿Qué hacés ahora?");
  }
}
