import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTravelNarration } from "../src/travel-guard.js";

const locations = [
  { id: "river", name: "Vado del Río" },
  { id: "ruin", name: "Atalaya de Mármol" },
  { id: "dock", name: "Muelle del Alba" },
];
const travel = [{ record: 3, from: "river", to: "ruin" }];

test("a canon-confirmed NPC arrival is not party travel", () => {
  const arrival = { npcId: "queen", path: ["ruin", "river"] };
  assert.deepEqual(checkTravelNarration(
    "[[queen]] sale de [[ruin]] y llega a [[river]].", locations, [], "river", arrival,
  ), { valid: true, covered: new Set() });
  assert.deepEqual(checkTravelNarration(
    "[[queen]] sale de [[ruin]] y el grupo llega a [[dock]].", locations, [], "river", arrival,
  ), { valid: false });
  assert.deepEqual(checkTravelNarration(
    "[[queen]] sale de [[dock]] y llega a [[river]].", locations, [], "river", arrival,
  ), { valid: false });
});

test("naming an arriving NPC last does not authorize a shared departure", () => {
  const arrival = { npcId: "queen", npcName: "Reina Druida", partyAliases: ["Lena"], path: ["ruin", "river"] };
  for (const draft of [
    "el grupo y [[queen]] salen de [[ruin]].",
    "tras unos instantes, el grupo y [[queen]] salen de [[ruin]].",
    "tras unos instantes, el grupo junto a [[queen]] parte de [[ruin]].",
    "el grupo, acompañado por [[queen]] parte de [[ruin]].",
    "[[hero_1]], [[hero_2]] y [[queen]] abandonan [[ruin]].",
    "[[queen]] salen de [[ruin]].",
    "en compañía del grupo, [[queen]] parte de [[ruin]].",
    "en compañía del grupo, Reina Druida parte de [[ruin]].",
    "el grupo y Reina Druida dejan atrás [[ruin]].",
    "Reina Druida parte de [[ruin]] con Lena.",
    "[[queen]] parte de [[ruin]] con [[hero_1]].",
    "[[queen]] parte de [[ruin]] y luego llegamos a [[river]].",
    "mientras el grupo espera, [[queen]] parte de [[ruin]].",
  ]) {
    assert.deepEqual(checkTravelNarration(draft, locations, [], "river", arrival), { valid: false }, draft);
  }
  assert.deepEqual(checkTravelNarration(
    "entonces [[queen]] sale de [[ruin]].", locations, [], "river", arrival,
  ), { valid: true, covered: new Set() });
});

test("introductory prose does not hide the subject of a confirmed NPC departure", () => {
  const arrival = { npcId: "queen", npcName: "Reina Druida", path: ["ruin", "river"] };
  for (const draft of [
    "tras unos instantes, [[queen]] parte de [[ruin]] y llega a [[river]].",
    "Tras unos instantes, Reina Druida parte de [[ruin]].",
    "Tras unos instantes, Reina Druida partió de [[ruin]] y llegó a [[river]].",
    "por fin [[queen]] parte de [[ruin]] y llega a [[river]].",
  ]) {
    assert.deepEqual(checkTravelNarration(draft, locations, [], "river", arrival), { valid: true, covered: new Set() }, draft);
  }
});

test("travel claims must use the recorded origin and destination", () => {
  for (const draft of [
    "el grupo abandona el [[river]] y se interna por el sendero.",
    "lena y mira llegan ante la entrada de la atalaya de mármol.",
    "el grupo cruza el umbral de [[ruin]].",
    "los héroes se desplazan por la senda hasta alcanzar la atalaya de mármol.",
  ]) {
    assert.equal(checkTravelNarration(draft, locations, []).valid, false, draft);
    assert.equal(checkTravelNarration(draft, locations, travel).valid, true, draft);
  }
  for (const draft of ["el grupo deja atrás el [[dock]].", "el grupo ingresa en el muelle del alba.",
    "el grupo llega a [[river]].", "el grupo llega a [[ruin]] y luego llega al muelle del alba."]) {
    assert.equal(checkTravelNarration(draft, locations, travel).valid, false, draft);
  }
});

test("only a matched arrival covers a recorded move", () => {
  assert.deepEqual(checkTravelNarration("el grupo llega a la atalaya de mármol.", locations, travel),
    { valid: true, covered: new Set([3]) });
  assert.deepEqual(checkTravelNarration("tras una marcha silenciosa, llegan frente a la [[ruin]].", locations, travel),
    { valid: true, covered: new Set([3]) });
  assert.deepEqual(checkTravelNarration("tras una caminata tensa, llegan finalmente ante la [[ruin]].", locations, travel),
    { valid: true, covered: new Set([3]) });
  assert.deepEqual(checkTravelNarration("el grupo llega por fin a la entrada del calabozo.", locations, travel),
    { valid: true, covered: new Set([3]) });
  assert.deepEqual(checkTravelNarration("el grupo sale del [[river]].", locations, travel),
    { valid: true, covered: new Set(), departed: true });
});

test("an arrival recap agrees with an unchanged starting location without covering a move", () => {
  assert.deepEqual(checkTravelNarration("ya llegaron a la atalaya de mármol.", locations, [], "ruin"),
    { valid: true, covered: new Set() });
  assert.deepEqual(checkTravelNarration("el grupo abandona la atalaya de mármol.", locations, [], "ruin"), { valid: false });
  assert.deepEqual(checkTravelNarration("el grupo llega al vado del río.", locations, travel, "river"), { valid: false });
});

test("only a confirmed destination interior covers travel", () => {
  assert.deepEqual(checkTravelNarration("el grupo ya está en el interior de [[ruin]].", locations, travel),
    { valid: true, covered: new Set([3]) });
  assert.deepEqual(checkTravelNarration("ya dentro de [[dock]], el grupo busca refugio.", locations, travel), { valid: false });
  assert.deepEqual(checkTravelNarration("si el grupo está dentro de [[dock]], podría buscar refugio.", locations, travel),
    { valid: true, covered: new Set() });
});

test("interior descriptions without actual party placement do not claim travel", () => {
  for (const draft of [
    "dentro de [[ruin]] podría haber trampas.",
    "en el interior de [[ruin]] hay trampas.",
    "quizá el grupo ya está dentro de [[ruin]].",
    "si el grupo ya está en el interior de [[ruin]], podrá buscar refugio.",
  ]) {
    for (const moves of [[], travel]) {
      assert.deepEqual(checkTravelNarration(draft, locations, moves, "river"), { valid: true, covered: new Set() }, draft);
    }
  }
});

test("uncertainty in a later clause does not erase confirmed party placement", () => {
  for (const draft of [
    "ya dentro de [[ruin]], quizá el grupo pueda buscar refugio.",
    "ya dentro de [[ruin]], podría haber trampas.",
    "ya dentro de [[ruin]] y quizá todavía haya trampas.",
  ]) {
    assert.deepEqual(checkTravelNarration(draft, locations, travel), { valid: true, covered: new Set([3]) }, draft);
    assert.deepEqual(checkTravelNarration(draft, locations, [], "river"), { valid: false }, draft);
  }
});

test("directions and preparations do not claim travel", () => {
  for (const draft of [
    "señalan el camino hacia [[ruin]] y quieren ir al sur.",
    "se preparan para llegar al muelle del alba.",
    "planean abandonar el vado del río.",
    "si llegan a la atalaya de mármol, podrían buscar refugio.",
    "no llegan a la atalaya de mármol.",
    "¿salen del vado del río?",
    "una bandada sale de entre las ramas.",
  ]) assert.deepEqual(checkTravelNarration(draft, locations, []), { valid: true, covered: new Set() }, draft);
});

test("temporal clauses distinguish completed trips from future or conditional trips", () => {
  for (const draft of [
    "cuando el grupo llega a la atalaya de mármol, podrá buscar refugio.",
    "apenas salen del vado del río, les convendría mirar atrás.",
    "después de que el grupo llega a la atalaya de mármol, podría buscar refugio.",
    "si el grupo llegó a la atalaya de mármol, habrá huellas.",
    "el grupo casi llegó a la atalaya de mármol.",
    "el grupo no llegó a la atalaya de mármol.",
  ]) assert.deepEqual(checkTravelNarration(draft, locations, []), { valid: true, covered: new Set() }, draft);

  for (const draft of [
    "cuando el grupo llegó a la atalaya de mármol, encontró huellas.",
    "apenas salieron del vado del río, oyeron un grito.",
    "después de que el grupo llegó a la atalaya de mármol, empezó a llover.",
  ]) {
    assert.equal(checkTravelNarration(draft, locations, []).valid, false, draft);
    assert.equal(checkTravelNarration(draft, locations, travel).valid, true, draft);
  }
});

test("a generic destination arrival covers a single committed move without duplicating it", () => {
  for (const draft of [
    "tras dejar atrás el cruce de caminos, el grupo llega ante la entrada del calabozo, una estructura de piedra antigua.",
    "tras una marcha tensa, llegan a la entrada de la mazmorra.",
    "el grupo llega a su destino.",
    "el grupo cruza el umbral del calabozo.",
    "ya dentro del calabozo, los héroes examinan la piedra.",
  ]) {
    assert.deepEqual(checkTravelNarration(draft, locations, travel), { valid: true, covered: new Set([3]) }, draft);
  }
  for (const draft of [
    "la niebla entra en el calabozo.",
    "el viento llega a la entrada.",
    "los cuervos llegan al calabozo.",
    "unas sombras entran en la mazmorra.",
    "el grupo llega a un acuerdo.",
    "si el grupo llega al calabozo, podrá descansar.",
  ]) {
    assert.deepEqual(checkTravelNarration(draft, locations, travel), { valid: true, covered: new Set() }, draft);
  }
  const twoMoves = [travel[0], { record: 4, from: "ruin", to: "dock" }];
  assert.deepEqual(checkTravelNarration("el grupo llega ante la entrada del calabozo.", locations, twoMoves),
    { valid: true, covered: new Set() });
  assert.equal(checkTravelNarration("el grupo llega ante la entrada del calabozo y luego llega a [[dock]].", locations, travel).valid, false);
});
