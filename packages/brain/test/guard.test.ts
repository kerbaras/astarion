import assert from "node:assert/strict";
import { test } from "node:test";
import type { AttackOutcome, D20Outcome } from "@astarion/engine/rulesets/d20";
import { guardNarration, putsOffAnswer, repeatsPreviousNarration, retellsHeard } from "../src/guard.js";

const entities = new Map([["hero_1", { id: "hero_1", name: "Mira", allowLiteral: true }]]);
const guard = (draft: string) => guardNarration(draft, entities, new Set(), new Set(["hero_1"]));

test("shared narration permits an NPC speaking in first person", () => {
  for (const dialogue of [
    "la reina grita: «¡mi bosque!»",
    "la reina grita: “¡mi bosque!”",
    'la reina grita: "¡mi bosque!"',
    "la reina grita: —¡mi bosque!",
    "—¡mi bosque! —grita la reina.",
    "la reina grita —¡mi bosque!— desde el umbral.",
  ]) {
    assert.ok("text" in guard(dialogue + "\n[[hero_1]] retrocede."), dialogue);
  }
});

test("shared narration rejects first-person prose even when it also contains NPC dialogue", () => {
  for (const draft of [
    "yo abro el cofre mientras [[hero_1]] espera.",
    "[[hero_1]] señala mi cofre.",
    "la reina grita: «¡mi bosque!» y yo abro el cofre mientras [[hero_1]] espera.",
    "—¡mi bosque! —grita la reina y yo abro el cofre mientras [[hero_1]] espera.",
    "la reina grita:\n—¡mi bosque!\n[[hero_1]] señala mi cofre.",
  ]) {
    assert.match(guard(draft).error ?? "", /tercera persona/, draft);
  }
});

test("quoted NPC dialogue still has to pass the other narration checks", () => {
  const checked = guard("la reina grita: «¡Mi bosque de [[lugar_inventado]]!» mientras [[hero_1]] retrocede.");
  assert.match(checked.error ?? "", /Mayúscula fuera de una referencia: Mi/);
  assert.match(checked.error ?? "", /Referencia desconocida o muerta: lugar_inventado/);
});

const combatEntities = new Map([...entities,
  ["hero_2", { id: "hero_2", name: "Tomás", allowLiteral: true }],
  ["queen", { id: "queen", name: "Reina Druida", allowLiteral: true }],
  ["southern_dungeon", { id: "southern_dungeon", name: "Puerta del Musgo", allowLiteral: true }],
]);
const hit = {
  kind: "attack_resolved", attackerId: "hero_1", targetId: "queen", hit: true, damage: 7,
  target: { actorKind: "monster", sheet: { id: "queen", hp: 40 } },
} as AttackOutcome;
const combatGuard = (draft: string, outcomes: readonly D20Outcome[] = [hit]) =>
  guardNarration(draft, combatEntities, new Set(), undefined, {
    addressedId: "hero_1", records: outcomes.map((outcome) => ({ outcome, args: {} })),
  });

for (const [turn, draft, surviving] of [
  [4, "tu mandoblazo impacta con fuerza en el pecho de la [[queen]], logrando que retroceda un paso mientras la sangre brota de su túnica. el golpe parece haberla desestabilizado, pero la amenaza de su ataque especial sigue latente.", undefined],
  [9, "el proyectil de energía pura impacta de lleno en la [[queen]], que retrocede un paso mientras su túnica humea por el impacto arcano.", undefined],
  [12, "el proyectil de energía pura impacta de lleno en el pecho de la [[queen]], haciéndola retroceder mientras un destello arcano ilumina la penumbra de la [[southern_dungeon]]. la druida gruñe de dolor, visiblemente herida, pero se mantiene en pie.",
    "La druida gruñe de dolor, visiblemente herida, pero se mantiene en pie."],
  [13, "el proyectil de energía arcana impacta de lleno en el pecho de la [[queen]], haciéndola retroceder mientras un destello violeta recorre su túnica. la [[queen]] gruñe de dolor, visiblemente herida, pero se mantiene firme en su posición.",
    "La Reina Druida gruñe de dolor, visiblemente herida, pero se mantiene firme en su posición."],
  [15, "el proyectil de energía pura impacta de lleno en el pecho de la [[queen]], haciéndola retroceder mientras un destello arcano ilumina la penumbra de la [[southern_dungeon]]. la druida gruñe de dolor, pero se mantiene en pie, observando con desprecio a quienes osaron desafiarla.",
    "La druida gruñe de dolor, pero se mantiene en pie, observando con desprecio a quienes osaron desafiarla."],
] as const) test(`combat prose filters unsupported effects from playtest turn ${turn}`, () => {
  assert.equal(combatGuard(draft).text, surviving);
});

test("turn 14's zone label is removed without filtering natural uses of cerca", () => {
  assert.equal(combatGuard("[[queen]] se mueve a cerca. la luz tiembla cerca de las paredes.", []).text,
    "La luz tiembla cerca de las paredes.");
});

test("combat prose checks hit, target, exact damage and newly applied conditions", () => {
  const { text } = combatGuard("el golpe le causa 7 puntos de daño a la [[queen]]. le quedan 40 puntos de vida. la [[queen]] queda aturdida. le causás 7 puntos de daño a [[hero_1]]. le infligís 8 puntos de daño a la [[queen]].");
  assert.equal(text, "El golpe le causa 7 puntos de daño a la Reina Druida. Le quedan 40 puntos de vida.");
  assert.equal(combatGuard("la [[queen]] queda derribada.", [{
    kind: "skill_used", actor: { id: "hero_1" }, target: hit.target, appliedCondition: "derribado", attack: hit,
  } as D20Outcome]).text, "La Reina Druida queda derribada.");
});

test("the legitimate miss description from turn 11 survives unchanged", () => {
  assert.equal(combatGuard("el proyectil arcano de la maga se desvía inofensivamente al rozar una barrera natural de la [[queen]]. la maga mantiene su distancia, pero el ataque no logra impactar.", [{ ...hit, hit: false }]).text,
    "El proyectil arcano de la maga se desvía inofensivamente al rozar una barrera natural de la Reina Druida. La maga mantiene su distancia, pero el ataque no logra impactar.");
});

test("a cut-off combat sentence cannot replace the recorded outcome", () => {
  const miss = { ...hit, hit: false };
  const result = combatGuard("el eco del acero llena la sala. el mandoble no alcanza a la [[queen]], mientras la soberana observa el fallo con una sonrisa gélida, así que", [miss]);
  assert.equal(result.text, "El eco del acero llena la sala.");
  assert.deepEqual([...result.covered ?? []], []);
});

test("combat prose keeps the speaker introduction across a dialogue line break", () => {
  const result = combatGuard("la [[queen]] dice:\n«nadie cruza.»", []);
  assert.equal(result.text, "La Reina Druida dice:\n«Nadie cruza.»");
});

test("combat prose preserves a completed quote before a cut-off sentence", () => {
  const result = combatGuard("la [[queen]] dice: «nadie cruza.» el viento sopla, pero", []);
  assert.equal(result.text, "La Reina Druida dice: «nadie cruza.»");
  assert.equal(result.removed, 1);
});

test("a quote within a sentence does not detach the actor from an attack claim", () => {
  const draft = "[[hero_2]] grita «¡rendite!» y falla contra la [[queen]].";
  const otherHeroHit = { ...hit, attackerId: "hero_2" };
  const result = combatGuard(draft, [{ ...hit, hit: false }, otherHeroHit]);
  assert.deepEqual([...result.covered ?? []], []);
  assert.equal(result.text, undefined);
});

test("a failed move does not mean the enemy blocked the retreat", () => {
  assert.equal(combatGuard("la [[queen]] bloquea cualquier intento de retirada, obligándote a mantener tu posición en la [[southern_dungeon]]. la luz tiembla cerca de las paredes.", []).text,
    "La luz tiembla cerca de las paredes.");
});

test("a correct damage claim covers its attack, but flavor alone does not", () => {
  const result = combatGuard("el golpe le causa 7 puntos de daño a la [[queen]]. la druida gruñe.");
  assert.equal(result.text, "El golpe le causa 7 puntos de daño a la Reina Druida. La druida gruñe.");
  assert.deepEqual([...result.covered ?? []], [0]);
  assert.deepEqual([...combatGuard("el golpe le arranca 7 puntos de vida a la [[queen]].").covered ?? []], [0]);
  assert.deepEqual([...combatGuard("la druida gruñe.").covered ?? []], []);
});

test("damage is not attributed to the recorded target as attacker", () => {
  for (const draft of [
    "la [[queen]] te causa 7 puntos de daño.",
    "la [[queen]] ataca a [[hero_1]] y le causa 7 puntos de daño.",
  ]) {
    const result = combatGuard(draft);
    assert.equal(result.text, undefined, draft);
    assert.deepEqual([...result.covered ?? []], []);
  }
  const result = combatGuard("[[hero_1]] ataca a la [[queen]] y le causa 7 puntos de daño.");
  assert.equal(result.text, "Mira ataca a la Reina Druida y le causa 7 puntos de daño.");
  assert.deepEqual([...result.covered ?? []], [0]);
});

test("a hit without movement does not make the target step back or stagger", () => {
  for (const movement of ["la reina da un paso atrás.", "la [[queen]] trastabilla.", "la reina da dos pasos hacia atrás."]) {
    const result = combatGuard(`${movement} la druida gruñe de dolor.`);
    assert.equal(result.text, "La druida gruñe de dolor.", movement);
    assert.equal(result.removed, 1);
  }
});

test("only the hero who dodged can be narrated as preparing to dodge", () => {
  const records = [{ kind: "dodged", actorId: "hero_1" }] as const;
  for (const draft of [
    "la [[queen]] se prepara para esquivar.",
    "la [[queen]] se mantiene alerta y se prepara para esquivar los ataques de [[hero_1]].",
  ]) {
    const result = combatGuard(draft, records);
    assert.equal(result.text, undefined, draft);
    assert.deepEqual([...result.covered ?? []], []);
  }
  for (const draft of [
    "[[hero_1]] se prepara para esquivar a la [[queen]].",
    "te preparás para esquivar cualquier ataque de la [[queen]].",
    "te mantenés alerta ante la [[queen]] mientras te preparás para esquivar.",
  ]) {
    const result = combatGuard(draft, records);
    assert.ok(result.text, draft);
    assert.deepEqual([...result.covered ?? []], [0]);
  }
});

test("guard rejects leaked section headings while keeping dialogue introductions", () => {
  for (const draft of [
    "resultado de las acciones:\n\n[[hero_1]] se planta firme frente al umbral.",
    "resultado de las acciones: [[hero_1]] se planta firme frente al umbral.",
    "resumen de la ronda:\n[[hero_1]] observa la entrada.",
    "## escena\n[[hero_1]] observa la entrada.",
    "**resultado de las acciones:**\n[[hero_1]] observa la entrada.",
    "diálogo:\n\n«nadie pasa.»\n[[hero_1]] observa la entrada.",
    "notas:\n\n«nadie pasa.»\n[[hero_1]] observa la entrada.",
  ]) {
    assert.match(guard(draft).error ?? "", /encabezad/i, draft);
  }
  assert.match(
    combatGuard("la [[queen]] trastabilla. la druida gruñe.\nresultado de las acciones: [[hero_1]] observa la entrada.").error ?? "",
    /encabezad/i,
  );
  assert.equal(
    guard("la reina dice:\n«nadie pasa.»\n[[hero_1]] observa la entrada.").text,
    "La reina dice:\n«Nadie pasa.»\nMira observa la entrada.",
  );
  assert.equal(
    guard("la reina dice:\n\n«nadie pasa.»\n[[hero_1]] observa la entrada.").text,
    "La reina dice:\n\n«Nadie pasa.»\nMira observa la entrada.",
  );
});

test("repeatsPreviousNarration catches copied paragraphs and long sentences without flagging short replies", () => {
  const previous = "Tomás se coloca al frente, con el mandoble desenvainado y el cuerpo tenso, mientras Lena golpea el suelo con su bastón, invocando una ráfaga de aire que comienza a arremolinarse.\n\nCon la visibilidad recuperada gracias al esfuerzo conjunto, el camino hacia el sur queda libre.";
  assert.equal(repeatsPreviousNarration(`${previous.split("\n\n")[0]}\n\nTras dejar atrás el cruce de caminos, el grupo llega ante la entrada del calabozo.`, previous), true);
  assert.equal(repeatsPreviousNarration("Con la visibilidad recuperada gracias al esfuerzo conjunto, el camino hacia el sur queda libre. Tomás avanza.", previous), true);
  assert.equal(repeatsPreviousNarration("Tras dejar atrás el cruce de caminos, el grupo llega ante la entrada del calabozo.", previous), false);
  assert.equal(repeatsPreviousNarration("Ves 1 en Encrucijada.", "Ves 1 en Encrucijada."), false);
});

test("an owed answer retells what was heard only when each sentence was said as is", () => {
  const heard = ["Sobre las brasas hay una olla tapada.", "No se sabe si la olla está caliente."];
  assert.equal(retellsHeard("Sobre las  brasas hay una olla tapada.", heard), true);
  assert.equal(retellsHeard("sobre las brasas hay una olla tapada", heard), true, "a dropped period is still a retelling");
  assert.equal(retellsHeard("¡Sobre las brasas hay una olla tapada!", heard), true, "an exclaimed fact is still a retelling");
  assert.equal(retellsHeard("La olla está caliente.", ["¿La olla está caliente?"]), false, "answering a question heard aloud is new");
  assert.equal(retellsHeard("La olla está caliente.", heard), false, "a confirmation inside an earlier doubt is new");
  assert.equal(retellsHeard("Sobre las brasas hay una olla tapada. Huele a cebolla.", heard), false);
  assert.equal(retellsHeard("Sobre las brasas hay una olla tapada."), false);
});

test("an owed answer that promises to tell it later only puts the question off", () => {
  assert.equal(putsOffAnswer("Aún no se sabe, Kael: el sobre de despacho no está abierto. Cuando lo abramos, te lo digo."), true);
  assert.equal(putsOffAnswer("Cuando lo abramos, yo misma le contesto."), true);
  assert.equal(putsOffAnswer("El sobre de despacho no está abierto. Cuando lo abramos, te lo digo.", ["El sobre de despacho no está abierto."]), true, "a heard line plus a promise still puts it off");
  assert.equal(putsOffAnswer("El sobre de despacho no está abierto. Cuando lo abramos, te lo digo."), false, "a line the table never heard answers something");
  assert.equal(putsOffAnswer("Todavía no saben quién tiene la llave."), false, "a plain not-known-yet is a final answer");
  assert.equal(putsOffAnswer("No lo sé, y nadie en el registro lo sabe."), false, "a final I-don't-know settles it");
  assert.equal(putsOffAnswer("La destinataria es Mara del Molino."), false);
  assert.equal(putsOffAnswer("La destinataria es Mara del Molino. La hora, cuando abramos el otro sobre, te la digo."), false, "an answer that also promises another detail pays");
  assert.equal(putsOffAnswer("Aún no salió el barco; sigue amarrado en el muelle."), false, "a not-yet that is the answer settles it");
});
