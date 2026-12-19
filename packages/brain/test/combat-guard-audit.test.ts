import assert from "node:assert/strict";
import { test } from "node:test";
import type { AttackOutcome, D20Outcome } from "@astarion/engine/rulesets/d20";
import { filterCombatProse } from "../src/combat-guard.js";
import type { CombatNarrationContext } from "../src/combat-guard.js";
import { guardNarration } from "../src/guard.js";

const actors = [{ id: "hero_1", name: "Tomás" }, { id: "hero_2", name: "Lena" }, { id: "hero_3", name: "Mira", role: "sanadora" },
  { id: "queen", name: "Reina Druida" }];
const attack = (attackerId: string, hit: boolean, damage: number): AttackOutcome => ({
  kind: "attack_resolved", attackerId, targetId: "queen", hit, damage,
  target: { actorKind: "monster", sheet: { id: "queen", hp: 40 } },
} as AttackOutcome);
const event = (outcome: D20Outcome) => ({ outcome, args: {} });
const dodge = (actorId: string) => event({ kind: "dodged", actorId });
const moves = [
  {"outcome":{"kind":"moved","action":"step","actor":{"actorKind":"character","sheet":{"id":"hero_1","name":"Tomás","job":"guerrero","gender":"masculino","level":1,"xp":0,"stats":{"FUE":3,"AGI":1,"PER":0,"VIT":2,"INT":-1},"trainedSkills":["atletismo","intimidar","supervivencia"],"jobSkills":["embestida"],"maxHp":14,"hp":14,"maxMp":2,"mp":2,"armor":"media","weapon":"mandoble","inventory":{"weapons":["mandoble"],"armors":["media"],"consumables":{"pocion_vida":1,"pocion_mana":0},"coins":0},"conditions":[],"deathSaves":{"successes":0,"failures":0,"stabilized":false,"dead":false},"caido":false,"zone":"cuerpo_a_cuerpo"}},"engageTargetId":"queen"},"args":{"actor":{"actorKind":"character","sheet":{"id":"hero_1","name":"Tomás","job":"guerrero","gender":"masculino","level":1,"xp":0,"stats":{"FUE":3,"AGI":1,"PER":0,"VIT":2,"INT":-1},"trainedSkills":["atletismo","intimidar","supervivencia"],"jobSkills":["embestida"],"maxHp":14,"hp":14,"maxMp":2,"mp":2,"armor":"media","weapon":"mandoble","inventory":{"weapons":["mandoble"],"armors":["media"],"consumables":{"pocion_vida":1,"pocion_mana":0},"coins":0},"conditions":[],"deathSaves":{"successes":0,"failures":0,"stabilized":false,"dead":false},"caido":false,"zone":"cerca"}},"action":"step","targetZone":"cuerpo_a_cuerpo","fearSourceZone":null,"engageTargetId":"queen","engageTargetZone":"cuerpo_a_cuerpo"}},
  {"outcome":{"kind":"moved","action":"step","actor":{"actorKind":"character","sheet":{"id":"hero_2","name":"Lena","job":"mago","gender":"femenino","level":1,"xp":0,"stats":{"FUE":-1,"AGI":2,"PER":1,"VIT":0,"INT":3},"trainedSkills":["saber_arcano","investigar","percibir"],"jobSkills":["proyectil_arcano"],"maxHp":10,"hp":10,"maxMp":10,"mp":9,"armor":"ninguna","weapon":"baston","inventory":{"weapons":["baston"],"armors":[],"consumables":{"pocion_vida":1,"pocion_mana":0},"coins":0},"conditions":[],"deathSaves":{"successes":0,"failures":0,"stabilized":false,"dead":false},"caido":false,"zone":"lejos"}}},"args":{"actor":{"actorKind":"character","sheet":{"id":"hero_2","name":"Lena","job":"mago","gender":"femenino","level":1,"xp":0,"stats":{"FUE":-1,"AGI":2,"PER":1,"VIT":0,"INT":3},"trainedSkills":["saber_arcano","investigar","percibir"],"jobSkills":["proyectil_arcano"],"maxHp":10,"hp":10,"maxMp":10,"mp":9,"armor":"ninguna","weapon":"baston","inventory":{"weapons":["baston"],"armors":[],"consumables":{"pocion_vida":1,"pocion_mana":0},"coins":0},"conditions":[],"deathSaves":{"successes":0,"failures":0,"stabilized":false,"dead":false},"caido":false,"zone":"cerca"}},"action":"step","targetZone":"lejos","fearSourceZone":null}},
  {"outcome":{"kind":"moved","action":"step","actor":{"actorKind":"character","sheet":{"id":"hero_3","name":"Mira","job":"sanador","gender":"femenino","level":1,"xp":0,"stats":{"FUE":-1,"AGI":0,"PER":2,"VIT":1,"INT":3},"trainedSkills":["medicina","persuadir","percibir"],"jobSkills":["curar"],"maxHp":12,"hp":12,"maxMp":10,"mp":10,"armor":"media","weapon":"maza","inventory":{"weapons":["maza"],"armors":["media"],"consumables":{"pocion_vida":1,"pocion_mana":0},"coins":0},"conditions":[],"deathSaves":{"successes":0,"failures":0,"stabilized":false,"dead":false},"caido":false,"zone":"lejos"}}},"args":{"actor":{"actorKind":"character","sheet":{"id":"hero_3","name":"Mira","job":"sanador","gender":"femenino","level":1,"xp":0,"stats":{"FUE":-1,"AGI":0,"PER":2,"VIT":1,"INT":3},"trainedSkills":["medicina","persuadir","percibir"],"jobSkills":["curar"],"maxHp":12,"hp":12,"maxMp":10,"mp":10,"armor":"media","weapon":"maza","inventory":{"weapons":["maza"],"armors":["media"],"consumables":{"pocion_vida":1,"pocion_mana":0},"coins":0},"conditions":[],"deathSaves":{"successes":0,"failures":0,"stabilized":false,"dead":false},"caido":false,"zone":"cerca"}},"action":"step","targetZone":"lejos","fearSourceZone":null}},
] as CombatNarrationContext["records"];
const opening = [moves[0], event(attack("hero_1", true, 9)), event({
  kind: "skill_used", actor: { id: "hero_2" }, skillId: "proyectil_arcano", attack: attack("hero_2", false, 0),
} as D20Outcome), dodge("hero_3")];

const baseline = [
  ["la [[queen]] retrocede un paso, visiblemente afectada por el golpe.", "", "opening", true, ""],
  ["desde la distancia, [[hero_2]] conjura un [[proyectil_arcano]], pero la energía chisporrotea y se disipa contra el escudo natural de la druida sin lograr impactarla.", "", "opening", false, ""],
  ["[[lena]] se retira rápidamente hacia una distancia segura, alejándose del peligro inmediato mientras se prepara para esquivar cualquier ataque que pueda venir en su dirección.", "hero_2", "retreat", false, ""],
  ["[[lena]] se retira rápidamente hacia una distancia segura, alejándose del peligro inmediato mientras se prepara para esquivar cualquier ataque que pueda venir en su dirección.", "hero_2", "retreat", false, ""],
  ["descargás un tajo potente con tu mandoble sobre la [[queen]], logrando conectar un golpe sólido que le arranca 13 puntos de vida.", "hero_1", "hit", false, ""],
  ["la druida retrocede un paso, visiblemente afectada por el impacto, mientras la sangre mana de la herida.", "hero_1", "hit", true, ""],
  ["[[mira]] se retira con agilidad hacia la retaguardia, alejándose de la peligrosa [[queen]], y se pone en guardia, lista para esquivar cualquier ataque.", "hero_3", "retreat", false, ""],
  ["ya estás a una distancia segura, [[lena]], así que te concentrás en mantenerte alerta y esquivar cualquier ataque que la [[queen]] intente lanzar contra vos.", "hero_2", "dodge", false, ""],
  ["la [[queen]] bloquea tu retirada, impidiéndote ganar distancia en este momento.", "hero_3", "dodge", true, ""],
  ["te mantenés a una distancia prudente, concentrada en esquivar cualquier arremetida de la [[queen]].", "hero_2", "dodge", false, ""],
  ["el cuerpo de [[tomas]] yace inerte sobre la tierra húmeda de la [[puerta_del_musgo]], apenas respirando tras el brutal embate de la [[reina_druida]].", "hero_1", "downed", false, ""],
  ["el guerrero no puede moverse ni alzar su mandoble en este estado.", "hero_1", "downed", false, ""],
  ["la [[reina druida]] te mantiene bajo su mirada, impidiéndote retroceder más.", "hero_3", "dodge", true, ""],
  ["te mantenés a una distancia prudente, asegurándote de que la [[queen]] no pueda alcanzarte.", "hero_2", "dodge", true, ""],
  ["[[tomás]] yace en el suelo, luchando por mantener el aliento mientras la sangre tiñe la tierra de la [[puerta del musgo]].", "hero_1", "downed", false, ""],
  ["el cuerpo de [[tomas]] yace inerte sobre la tierra húmeda de la [[southern_dungeon]], al borde del abismo.", "hero_1", "downed", false, ""],
  ["sus heridas son graves y cada aliento es una lucha agónica.", "hero_1", "downed", false, ""],
  ["[[mira]] se mantiene en su posición, preparándose para esquivar cualquier ataque mientras vigila a la [[reina]].", "hero_3", "dodge", false, ""],
  ["te mantenés en tu posición, concentrada en la [[queen]] mientras te preparás para esquivar cualquier ataque.", "hero_2", "dodge", false, ""],
  ["aunque no pudiste alejarte más, tus sentidos están agudizados y listos para reaccionar ante cualquier movimiento hostil.", "hero_2", "dodge", false, ""],
  ["el cuerpo de [[tomas]] yace inerte sobre la tierra húmeda de la [[southern_dungeon]], sin señales de vida tras sus fallidos intentos por aferrarse a ella.", "hero_1", "downed", false, "dead"],
  ["te concentrás en tus defensas, esquivando cualquier arremetida que la [[queen]] intente lanzar contra vos.", "hero_3", "dodge", false, ""],
  ["te mantenés firme en tu posición, concentrada en la [[queen]] mientras te preparás para esquivar cualquier ataque.", "hero_2", "dodge", false, ""],
  ["aunque no lográs alejarte más, tu defensa está lista.", "hero_2", "dodge", false, ""],
  ["te mantenés a distancia, alerta ante cualquier movimiento de la [[queen]], mientras te preparás para esquivar cualquier ataque que se dirija hacia vos.", "hero_3", "dodge", false, ""],
  ["el cuerpo de [[lena]] yace inerte sobre el suelo frío de la [[southern_dungeon]], incapaz de reaccionar ante la amenaza que se cierne sobre el grupo.", "hero_2", "downed", false, ""],
  ["la [[reina]] te tiene demasiado cerca como para permitirte retroceder sin más, así que te mantenés firme en tu posición y te preparás para esquivar sus ataques.", "hero_3", "dodge", true, ""],
  ["la [[reina]] te tiene demasiado cerca como para permitirte retroceder sin más, así que te mantenés firme en tu posición y te preparás para esquivar sus ataques.", "hero_3", "dodge", true, ""],
  ["el cuerpo de [[lena]] yace inerte sobre el suelo frío de la [[southern_dungeon]], sin fuerzas para levantarse ni lanzar sus hechizos.", "hero_2", "downed", false, ""],
] as const;
const revised = [
  ["por su parte, el [[proyectil_arcano]] lanzado por [[hero_2]] silba en el aire, pero la [[queen]] se mueve con agilidad sobrenatural y logra esquivarlo por poco, dejando que el hechizo impacte contra las raíces del entorno.", "", "opening", true, ""],
  ["tu mandoble corta el aire con un silbido y conecta de lleno contra la [[queen]], abriéndole una herida profunda que la hace retroceder un paso.", "hero_1", "hit", true, ""],
  ["la [[queen]] te bloquea el paso, impidiéndote retroceder más allá de donde estás.", "hero_3", "dodge", true, ""],
  ["sin poder alejarte, te concentrás en defenderte, esquivando cualquier ataque que se dirija hacia vos.", "hero_3", "dodge", false, ""],
  ["el cuerpo de [[tomás]] yace inerte sobre la tierra húmeda de [[southern_dungeon]], su mandoble apenas sostiene el peso de su brazo caído.", "hero_1", "downed", false, ""],
  ["a pesar de la gravedad de sus heridas, un leve aliento todavía escapa de sus labios, aferrándose a la vida tras su reciente recuperación.", "hero_1", "downed", true, ""],
  ["te mantenés alerta y te preparás para esquivar cualquier ataque que intente alcanzarte.", "hero_3", "dodge", false, ""],
  ["el cuerpo de [[tomas]] se desploma sobre la tierra húmeda de la [[southern_dungeon]], incapaz de sostener su mandoble mientras la sangre brota de sus heridas.", "hero_1", "downed", true, ""],
  ["la [[queen]] bloquea cualquier intento de retirada, manteniéndote bajo su vigilancia constante en la [[southern_dungeon]].", "hero_3", "dodge", true, ""],
  ["al no poder alejarte, te concentrás en defenderte, adoptando una postura cautelosa para esquivar sus ataques.", "hero_3", "dodge", false, ""],
  ["el cuerpo de [[tomas]] yace inerte sobre la tierra húmeda de la [[southern_dungeon]], mientras la [[queen]] se alza amenazante sobre él.", "hero_1", "downed", false, ""],
  ["el guerrero no puede moverse ni reaccionar en este estado.", "hero_1", "downed", false, ""],
  ["aunque no pudo alejarse más, ahora está preparada para defenderse.", "hero_3", "dodge", false, ""],
  ["aunque no pudo alejarse más, ahora está preparada para defenderse.", "hero_3", "dodge", false, ""],
  ["el cuerpo de [[tomas]] yace inerte sobre la piedra fría de la [[southern_dungeon]], aunque su respiración se ha estabilizado tras el último esfuerzo.", "hero_1", "downed", false, "stabilized"],
  ["la [[queen]] te presiona demasiado cerca como para que puedas alejarte sin exponerte, así que decidís mantenerte en tu posición y adoptar una postura defensiva, esquivando cualquier ataque que intente lanzarte.", "hero_2", "dodge", true, ""],
  ["[[tomás]] yace en el suelo, inmóvil y sin fuerzas, mientras la batalla ruge a su alrededor.", "hero_1", "downed", false, "downed"],
  ["sus heridas son graves, pero su respiración se mantiene estable por el momento.", "hero_1", "downed", false, "stabilized"],
  ["la [[reina]] te mantiene acorralada en el cuerpo a cuerpo, impidiéndote retroceder.", "hero_3", "dodge", true, ""],
  ["el cuerpo de [[tomas]] yace inerte sobre la tierra húmeda de la [[southern_dungeon]], estabilizado pero incapaz de reaccionar ante la amenaza que acecha.", "hero_1", "downed", false, "stabilized"],
] as const;

const stateAware = [
  ["arremetés con fuerza y tu mandoble impacta de lleno en la [[queen]], abriéndole una herida profunda que la hace retroceder un paso mientras gruñe de dolor.","hero_1","hit",true,""],
  ["la druida parece tambalearse, pero mantiene su postura amenazante.","hero_1","hit",true,""],
  ["la sanadora se retira con agilidad hacia la retaguardia, alejándose de la peligrosa [[queen]].","hero_3","retreat",false,""],
  ["ya estás en la zona más alejada posible, así que no podés retroceder más.","hero_2","dodge",false,""],
  ["el cuerpo de [[tomas]] yace inerte sobre la piedra fría de la [[southern_dungeon]], apenas aferrando su [[mandoble]] mientras su respiración se vuelve errática.","hero_1","downed",false,""],
  ["el cuerpo del guerrero yace inerte sobre la piedra fría de la [[southern_dungeon]], apenas aferrando su [[mandoble]] mientras su respiración se vuelve errática.","hero_1","downed",false,""],
  ["la [[queen]] bloquea cualquier intento de retirada, obligándote a mantenerte firme en tu posición.","hero_3","dodge",true,""],
  ["ante la imposibilidad de alejarte más, te concentrás en defenderte, esquivando los ataques que puedan venir.","hero_3","dodge",false,""],
  ["la [[queen]] te mantiene bajo una presión constante y no te permite retroceder, pero lográs ponerte en guardia para esquivar sus ataques.","hero_3","dodge",true,""],
  ["la [[reina]] te mantiene bajo su mirada, impidiéndote ganar más distancia.","hero_2","dodge",true,""],
  ["la [[queen]] te mantiene bajo su control, impidiéndote retroceder más allá de su alcance.","hero_1","dodge",true,""],
  ["la [[queen]] te mantiene bajo su control, impidiéndote retroceder más allá de su alcance.","hero_3","dodge",true,""],
  ["la [[reina druida]] te mantiene acorralada en el cuerpo a cuerpo y no te permite retroceder, pero lográs ponerte en guardia para esquivar sus próximos ataques.","hero_3","dodge",true,""],
  ["la vida se le escapa a [[mira]] entre las sombras de la [[southern_dungeon]], mientras la [[queen]] observa con frialdad cómo la sanadora se desploma en el suelo.","hero_3","downed",true,""],
  ["la vida se le escapa a la sanadora entre las sombras de la [[southern_dungeon]], mientras la [[queen]] observa con frialdad cómo la aliada se desploma en el suelo.","hero_3","downed",true,""],
] as const;

const stateFinal = [
  ["mientras tanto, [[hero_2]] intenta seguir el ataque con un [[proyectil_arcano]], pero la [[queen]] se mueve con agilidad sobrenatural y el destello de energía mágica se pierde inofensivamente contra las paredes de la [[southern_dungeon]].", "", "opening", true, ""],
  ["[[mira]] intenta retroceder, pero la presión del combate le impide alejarse más de su posición actual.", "hero_3", "dodge", false, ""],
  ["la [[queen]] se mueve con una gracia sobrenatural, buscando una apertura en la defensa de [[hero_1]], pero el guerrero logra mantener su posición y bloquear el embate.", "hero_2", "dodge", true, ""],
  ["la mesa confirma que [[tomas]] ha superado su tirada de salvación contra la muerte.", "hero_1", "downed", true, ""],
  ["la mesa confirma que el héroe ha superado su tirada de salvación contra la muerte.", "hero_1", "downed", true, ""],
  ["el terreno es traicionero y no te permite alejarte más de la posición en la que ya te encontrás, pero lográs concentrarte para anticipar cualquier ataque, manteniendo una postura defensiva firme.", "hero_3", "dodge", true, ""],
  ["el terreno es traicionero y no te permite alejarte más de la posición en la que ya te encontrás, pero lográs concentrarte para anticipar cualquier ataque, manteniendo una postura defensiva firme.", "hero_3", "dodge", true, ""],
  ["el cuerpo de [[hero_1]] yace inerte sobre el suelo de la [[southern_dungeon]], sin mostrar señales de vida tras los intentos fallidos por estabilizarlo.", "hero_1", "downed", true, "dead"],
  ["la [[queen]] te mantiene acorralada, impidiéndote retroceder más allá de tu posición actual.", "hero_3", "dodge", true, ""],
  ["la [[queen]] bloquea cualquier intento de alejarte más, manteniéndote bajo su mirada vigilante en la [[southern_dungeon]].", "hero_2", "dodge", true, ""],
  ["la [[reina druida]] te mantiene acorralada, impidiéndote retroceder.", "hero_3", "dodge", true, ""],
  ["el cuerpo de [[mira]] se desploma sobre la tierra húmeda de la [[southern_dungeon]], incapaz de reaccionar ante la embestida de la [[queen]].", "hero_3", "downed", true, ""],
] as const;

for (const [run, rows] of [["baseline", baseline], ["revised", revised], ["state-aware", stateAware], ["state-final", stateFinal]] as const) {
  for (const [index, [sentence, addressedId, outcome, remove, status]] of rows.entries()) {
    test(`combat filter audit ${run} #${index + 1}: ${remove ? "remove" : "preserve"}`, () => {
      const records = outcome === "opening" ? opening : outcome === "retreat" ? [moves[addressedId === "hero_2" ? 1 : 2], dodge(addressedId)]
        : outcome === "hit" ? [event(attack(addressedId, true, 13))] : outcome === "dodge" ? [dodge(addressedId)] : [];
      const combatants = actors.map((actor) => ({
        ...actor, downed: (outcome === "downed" && actor.id === addressedId) || (status === "downed" && actor.id === "hero_1"),
        dead: status === "dead" && actor.id === addressedId, stabilized: status === "stabilized" && actor.id === addressedId,
      }));
      assert.equal(filterCombatProse(sentence, { addressedId: addressedId || undefined, combatants, records }).text, remove ? "" : sentence);
    });
  }
}

test("a generic failed retreat keeps the subject of the following dodge prose", () => {
  const draft = "[[mira]] intenta retroceder, pero la presión del combate le impide alejarse más de su posición actual. se mantiene alerta y adopta una postura defensiva, preparándose para esquivar cualquier ataque.";
  assert.equal(filterCombatProse(draft, { addressedId: "hero_3", combatants: actors, records: [dodge("hero_3")] }).text, draft);
});

test("a strict combat recap keeps rising dust but drops an uncovered stand-up", () => {
  const context = { strictRecap: true, addressedId: "hero_3", combatants: actors, records: [] };
  const atmosphere = "el viento levanta polvo. se levanta polvo entre las raíces. se levanta la niebla.";
  const draft = `te levantás. se levanta del suelo. se levanta despacio. se incorpora. ${atmosphere}`;
  assert.equal(filterCombatProse(draft, context).text, atmosphere);
});

test("a hero's recorded retreat cannot cover a retreat attributed to the Queen", () => {
  const context = { addressedId: "hero_3", combatants: actors, records: [moves[2]] };
  for (const claim of ["la reina da un paso atrás.", "la reina retrocede.", "la [[queen]] da un paso atrás."]) {
    const result = filterCombatProse(`${claim} el eco del acero llena la sala.`, context);
    assert.equal(result.text, "el eco del acero llena la sala.", claim);
    assert.deepEqual([...result.covered], []);
  }
  for (const claim of ["das un paso atrás.", "la sanadora da un paso atrás.", "[[hero_3]] da un paso atrás."]) {
    const result = filterCombatProse(claim, context);
    assert.equal(result.text, claim);
    assert.deepEqual([...result.covered], [0]);
  }
});

const partyArrival = {
  addressedId: "hero_3", partyTravelers: ["hero_1", "hero_2", "hero_3"], combatants: actors,
  records: [{ outcome: { kind: "party_moved", locationId: "southern_dungeon" }, args: {} }],
} satisfies CombatNarrationContext;

test("an arrival is covered only when surviving party prose conveys the destination", () => {
  for (const draft of ["llegás a [[southern_dungeon]].", "los héroes avanzan hasta [[southern_dungeon]]."]) {
    const result = filterCombatProse(draft, partyArrival);
    assert.equal(result.text, draft);
    assert.deepEqual([...result.covered], [0]);
  }
  assert.deepEqual([...filterCombatProse("ustedes avanzan en silencio.", partyArrival).covered], []);
  assert.equal(filterCombatProse("la [[queen]] llega a [[southern_dungeon]].", partyArrival).text, "");
});

test("party travel keeps arrival and exploration prose after a leading adverbial", () => {
  const draft = "Por fin los héroes llegan a [[southern_dungeon]] y encuentran huellas frescas.";
  const result = filterCombatProse(draft, partyArrival);
  assert.equal(result.text, draft);
  assert.deepEqual([...result.covered], [0]);
});

test("party travel cannot name a destination other than the recorded one", () => {
  const result = filterCombatProse("los héroes avanzan hasta [[crossroads]].", partyArrival);
  assert.equal(result.text, "");
  assert.deepEqual([...result.covered], []);
});

test("party travel plans do not cover the recorded arrival", () => {
  const draft = "el grupo avanzará hasta [[southern_dungeon]].";
  const result = filterCombatProse(draft, partyArrival);
  assert.equal(result.text, draft);
  assert.deepEqual([...result.covered], []);
});

test("subjectless party arrivals preserve exploration clues at the recorded destination", () => {
  for (const phrase of ["Al llegar", "Llegando"]) {
    const draft = `${phrase} a [[southern_dungeon]], descubren huellas frescas.`;
    const result = filterCombatProse(draft, partyArrival);
    assert.equal(result.text, draft);
    assert.deepEqual([...result.covered], [0]);
    assert.equal(filterCombatProse(draft.replace("southern_dungeon", "crossroads"), partyArrival).text, "");
    assert.equal(filterCombatProse(draft.replace("descubren", "la [[queen]] descubre"), partyArrival).text, "");
  }
});

test("an off-roster NPC cannot take credit for recorded party travel", () => {
  const entities = new Map([
    ["hero_3", actors[2]],
    ["some_npc", { id: "some_npc", name: "Guardián" }],
    ["southern_dungeon", { id: "southern_dungeon", name: "Puerta del Musgo" }],
  ]);
  for (const claim of [
    "[[some_npc]] llega a [[southern_dungeon]].",
    "al llegar a [[southern_dungeon]], [[some_npc]] descubre huellas.",
    "al llegar a [[southern_dungeon]], [[hero_3]] y [[some_npc]] descubren huellas.",
  ]) {
    const result = guardNarration(`${claim} sopla un viento frío.`, entities, new Set(), undefined, partyArrival);
    assert.equal(result.text, "Sopla un viento frío.", claim);
    assert.deepEqual([...result.covered!], []);
  }
});

test("unrecorded arrivals are removed even if the turn records another kind of movement", () => {
  for (const draft of [
    "[[some_npc]] llega a [[southern_dungeon]].",
    "[[hero_1]] avanza hasta [[southern_dungeon]].",
  ]) {
    const result = filterCombatProse(draft, { ...partyArrival, records: [moves[0]] });
    assert.equal(result.text, "", draft);
    assert.deepEqual([...result.covered], []);
  }
});

test("party travel checks contracted destinations and does not credit negated movement", () => {
  assert.equal(filterCombatProse("los héroes avanzan al [[crossroads]].", partyArrival).text, "");
  assert.deepEqual([...filterCombatProse("los héroes llegan al [[southern_dungeon]].", partyArrival).covered], [0]);
  assert.deepEqual([...filterCombatProse("los héroes no avanzan hasta [[southern_dungeon]].", partyArrival).covered], []);
});

test("an explicit non-traveler takes precedence over second-person verb inflection", () => {
  const result = filterCombatProse("[[some_npc]] llegás a [[southern_dungeon]].", partyArrival);
  assert.equal(result.text, "");
  assert.deepEqual([...result.covered], []);
});

test("all explicitly coordinated travelers must belong to the party", () => {
  const draft = "[[hero_1]], [[hero_2]] y [[hero_3]] llegan a [[southern_dungeon]].";
  assert.deepEqual([...filterCombatProse(draft, partyArrival).covered], [0]);
  const mixed = filterCombatProse(draft.replace("hero_1", "some_npc"), partyArrival);
  assert.equal(mixed.text, "");
  assert.deepEqual([...mixed.covered], []);
});

test("coordinated destinations cannot introduce an unrecorded stop", () => {
  const result = filterCombatProse("los héroes avanzan hasta [[southern_dungeon]] y hasta [[crossroads]].", partyArrival);
  assert.equal(result.text, "");
  assert.deepEqual([...result.covered], []);
});

test("the recipient of an earlier action is not a traveler", () => {
  for (const draft of [
    "[[hero_1]] le habla a [[some_npc]] mientras [[hero_2]] llega a [[southern_dungeon]].",
    "[[hero_1]] le habla a [[some_npc]] y [[hero_2]] llega a [[southern_dungeon]].",
    "[[hero_1]] le habla a [[some_npc]], [[hero_2]] y [[hero_3]] llegan a [[southern_dungeon]].",
  ]) {
    const result = filterCombatProse(draft, partyArrival);
    assert.equal(result.text, draft);
    assert.deepEqual([...result.covered], [0]);
  }
});

test("the recipient of a separate action is not a travel destination", () => {
  for (const draft of [
    "los héroes llegan a [[southern_dungeon]] y le entregan la carta a [[some_npc]].",
    "los héroes llegan a [[southern_dungeon]] para entregarle la carta a [[some_npc]].",
    "los héroes avanzan lentamente hasta [[southern_dungeon]] para entregarle la carta a [[some_npc]].",
  ]) {
    const result = filterCombatProse(draft, partyArrival);
    assert.equal(result.text, draft);
    assert.deepEqual([...result.covered], [0]);
  }
});

const cast = [...actors.filter(({ id }) => id !== "hero_1"), { id: "hero_1", name: "Tomás", role: "guerrero" }];
const clauses = (draft: string, records: CombatNarrationContext["records"]) =>
  filterCombatProse(draft, { combatants: cast, records });

for (const [label, draft, records, kept] of [
  ["seed 42 T3 off-balance after a miss",
    "[[hero_3]] intenta golpear con su maza, pero la [[queen]] esquiva el ataque con un giro elegante, dejando a la sanadora fuera de balance.",
    [event(attack("hero_3", false, 0))],
    "[[hero_3]] intenta golpear con su maza, pero la [[queen]] esquiva el ataque con un giro elegante."],
  ["seed 43 T2 root barrier leaving the warrior exposed",
    "[[hero_1]] carga con furia contra la [[queen]], pero su mandoble resbala contra una barrera de raíces que brota del suelo en el último instante, dejando al guerrero expuesto.",
    [event(attack("hero_1", false, 0))],
    "[[hero_1]] carga con furia contra la [[queen]]."],
  ["seed 44 T3 protective bark from nowhere",
    "[[hero_1]] carga contra la [[queen]], pero su mandoble resbala contra una corteza protectora que surge de la nada, fallando el impacto.",
    [event(attack("hero_1", false, 0))],
    "[[hero_1]] carga contra la [[queen]], fallando el impacto."],
  ["seed 44 T3 fractured defense on a damage-only hit",
    "[[hero_3]] se suma al asalto y conecta un golpe certero con su maza, fracturando la defensa de la [[queen]] y dejándola visiblemente herida.",
    [event(attack("hero_3", true, 11))],
    "[[hero_3]] se suma al asalto y conecta un golpe certero con su maza, dejándola visiblemente herida."],
  ["a parried blow opening a gap in a hero's guard",
    "la [[queen]] desvía el golpe de [[hero_1]], abriéndole un hueco en la guardia.",
    [event(attack("hero_1", false, 0))],
    "la [[queen]] desvía el golpe de [[hero_1]]."],
  ["a hit that breaks the Queen's rhythm",
    "tu mandoble impacta en la [[queen]], haciendo que pierda el ritmo de su danza, mientras el musgo cruje bajo tus botas.",
    [event(attack("hero_1", true, 9))],
    "tu mandoble impacta en la [[queen]], mientras el musgo cruje bajo tus botas."],
  ["hosted seed 42 breach in the Queen's defenses",
    "tomás descarga un tajo potente sobre la [[queen]], logrando abrir una brecha en sus defensas y causándole 10 puntos de daño.",
    [event(attack("hero_1", true, 10))],
    "tomás descarga un tajo potente sobre la [[queen]], causándole 10 puntos de daño."],
  ["seed 42 T5 opening a breach in the Queen's defenses",
    "tu mandoble impacta contra la [[queen]], abriendo una brecha en sus defensas y causándole 10 puntos de daño.",
    [event(attack("hero_1", true, 10))],
    "tu mandoble impacta contra la [[queen]], causándole 10 puntos de daño."],
  ["seed 43 T8 the Queen's defense cracks",
    "tu mandoble impacta contra la [[queen]]. Su defensa se resquebraja ante tu ataque.",
    [event(attack("hero_1", true, 10))],
    "tu mandoble impacta contra la [[queen]]."],
  ["a summoned wall of thorns",
    "un muro de espinas aparece de la nada y detiene el ataque de [[hero_1]]. el eco del acero llena la sala.",
    [event(attack("hero_1", false, 0))],
    "el eco del acero llena la sala."],
] as const) test(`combat prose drops unrecorded effect clauses: ${label}`, () => {
  const result = clauses(draft, records);
  assert.equal(result.text, kept);
  assert.ok(result.removed > 0);
});

test("a subordinate fragment left by pruning a quoted ending cannot cover a recorded hit", () => {
  const draft = "cuando el golpe le causa 9 puntos de daño, la [[queen]] grita desde un muro de espinas que brota de la nada: «¡No!»";
  const result = clauses(draft, [event(attack("hero_1", true, 9))]);
  assert.deepEqual(result, { text: "", removed: 1, covered: new Set() });
});

for (const [label, draft, records] of [
  ["a recorded miss restated as a consequence",
    "[[hero_1]] carga contra la [[queen]], fallando el impacto por un palmo.", [event(attack("hero_1", false, 0))]],
  ["the wounded state of a recorded hit",
    "tu mandoble impacta en la [[queen]], abriéndole una herida que la hace gruñir de dolor.", [event(attack("hero_1", true, 9))]],
  ["blood flowing from a recorded wound",
    "tu mandoble impacta en la [[queen]], y la sangre que brota de la herida mancha el musgo.", [event(attack("hero_1", true, 9))]],
  ["hosted seed 42 mace sinking into a recorded hit",
    "[[hero_3]] golpea con precisión, hundiendo su maza en el costado de la [[queen]].", [event(attack("hero_3", true, 8))]],
  ["hosted seed 44 solid blow on a recorded hit",
    "[[hero_3]] arremete con su maza, conectando un golpe sólido que resuena contra la armadura de la [[queen]], dejándola visiblemente herida.",
    [event(attack("hero_3", true, 11))]],
  ["a blow that fails to connect on a recorded miss",
    "[[hero_3]] arremete con su maza, pero no logra conectar el golpe contra la [[queen]].", [event(attack("hero_3", false, 0))]],
  ["a stare that is not a strike",
    "la [[queen]] clava la mirada en [[hero_1]], esperando su próximo movimiento.", [event(attack("hero_1", false, 0))]],
  ["the attacker's own effort",
    "[[hero_1]] carga contra la [[queen]], rugiendo con furia, pero el golpe no la alcanza.", [event(attack("hero_1", false, 0))]],
  ["a blade cutting the air on a recorded miss",
    "El acero apenas corta el aire.", [event(attack("hero_1", false, 0))]],
  ["a blade cutting the air as it swings toward a hit",
    "El acero corta el aire y conecta con la [[queen]].", [event(attack("hero_1", true, 6))]],
  ["a natural barrier that only deflects a recorded miss",
    "el proyectil de [[hero_2]] se desvía al rozar una barrera natural de la [[queen]], perdiéndose entre las raíces.", [event(attack("hero_2", false, 0))]],
] as const) test(`combat prose keeps flavor clauses that assert no new effect: ${label}`, () => {
  const result = clauses(draft, records);
  assert.equal(result.text, draft);
  assert.equal(result.removed, 0);
});

test("a strike restated as a consequence clause is still checked against the recorded miss", () => {
  const result = clauses("[[hero_3]] arremete con su maza, conectando un golpe sólido contra la [[queen]]. el musgo cruje.", [event(attack("hero_3", false, 0))]);
  assert.equal(result.text, "el musgo cruje.");
});

test("seed 44 T7 cannot describe one hit twice as damage and lost life", () => {
  const draft = "Golpeás a la [[queen]] y le causás 6 puntos de daño. La maza impacta, restándole 6 puntos de vida. El musgo cruje.";
  const result = clauses(draft, [event(attack("hero_1", true, 6))]);
  assert.equal(result.text, "Golpeás a la [[queen]] y le causás 6 puntos de daño. El musgo cruje.");
  assert.deepEqual([...result.covered], [0]);
});

test("repeating damage and lost life in one sentence falls back to the recorded hit", () => {
  const result = clauses("Golpeás a la [[queen]] y le causás 6 puntos de daño, restándole 6 puntos de vida. El musgo cruje.",
    [event(attack("hero_1", true, 6))]);
  assert.equal(result.text, "El musgo cruje.");
  assert.equal(result.covered.size, 0);
});

test("two recorded hits can each deal the same amount of damage", () => {
  const draft = "[[hero_1]] golpea a la [[queen]] y le causa 6 puntos de daño. [[hero_3]] golpea a la [[queen]], restándole 6 puntos de vida.";
  const result = clauses(draft, [event(attack("hero_1", true, 6)), event(attack("hero_3", true, 6))]);
  assert.equal(result.text, draft);
  assert.deepEqual([...result.covered], [0, 1]);
});

test("an ambiguous recap does not cover another hero's equal-damage hit", () => {
  const firstHit = "[[hero_1]] golpea a la [[queen]] y le causa 6 puntos de daño.";
  const result = clauses(`${firstHit} La [[queen]] pierde 6 puntos de vida. El musgo cruje.`,
    [event(attack("hero_1", true, 6)), event(attack("hero_2", true, 6))]);
  assert.deepEqual(result, { text: `${firstHit} El musgo cruje.`, removed: 1, covered: new Set([0]) });
});

test("an explicit critical hit distinguishes equal damage without moving it ahead of the first hit", () => {
  const draft = "[[hero_1]] golpea a la [[queen]] y le causa 6 puntos de daño. La [[queen]] pierde 6 puntos de vida por un golpe crítico.";
  const result = clauses(draft, [
    event(attack("hero_1", true, 6)),
    event({ ...attack("hero_2", true, 6), critical: true }),
  ]);
  assert.deepEqual(result, { text: draft, removed: 0, covered: new Set([0, 1]) });
});

test("a critical hit does not make the other damage claim in its sentence critical", () => {
  const first = attack("hero_1", true, 6);
  const second = attack("hero_2", true, 8);
  for (const [draft, attacks] of [
    ["El primer golpe le resta 6 puntos de vida y el segundo le causa 8 puntos de daño con un golpe crítico.",
      [first, { ...second, critical: true }]],
    ["Un golpe crítico le causa 6 puntos de daño, mientras el segundo le resta 8 puntos de vida.",
      [{ ...first, critical: true }, second]],
  ] as const) {
    const result = clauses(draft, attacks.map(event));
    assert.deepEqual(result, { text: draft, removed: 0, covered: new Set([0, 1]) });
  }
});

test("an arrival keeps scenery that appears without any clash", () => {
  const draft = "llegás a [[southern_dungeon]], donde unas huellas que aparecen en el barro delatan el paso de los druidas.";
  const result = filterCombatProse(draft, partyArrival);
  assert.equal(result.text, draft);
  assert.deepEqual([...result.covered], [0]);
});

for (const [label, draft, records] of [
  ["on a dodge-only turn", "una barrera de raíces brota de la nada frente a [[hero_3]]. el musgo cruje.", [dodge("hero_3")]],
  ["in an attack sentence naming no combatant", "el proyectil se desvía contra un muro de espinas que brota del suelo. el musgo cruje.",
    [event(attack("hero_2", false, 0))]],
] as const) test(`combat prose drops a conjured barrier ${label}`, () => {
  assert.equal(clauses(draft, records).text, "el musgo cruje.");
});

test("an improvised hit is covered only when every effect it applied is narrated", () => {
  const torch = {
    kind: "acted", improvised: true, preset: { id: "antorcha", name: "Antorcha encendida", kind: "improvised" },
    actor: { actorKind: "character", sheet: { id: "hero_1", name: "Tomás" } },
    target: { actorKind: "monster", sheet: { id: "queen", hp: 36 } },
    attack: { hit: true, critical: false }, targetDowned: false,
    effects: [
      { stat: "hp", op: "sub", targetId: "queen", amount: 4, before: 40, after: 36 },
      { stat: "condition", op: "add", targetId: "queen", value: "aturdido", amount: null },
    ],
  } as unknown as D20Outcome;
  const damageOnly = clauses("[[hero_1]] arroja la antorcha encendida a la [[queen]] y le causa 4 puntos de daño.", [event(torch)]);
  assert.equal(damageOnly.covered.size, 0);
  const both = clauses("[[hero_1]] arroja la antorcha encendida a la [[queen]] y le causa 4 puntos de daño, dejándola aturdida.",
    [event(torch)]);
  assert.deepEqual([...both.covered], [0]);
});

test("seed 43 T7 keeps the sensory scene but not an unrecorded vine restraint", () => {
  const flavor = "el aire huele a tierra mojada. las raíces se enredan entre las piedras.";
  const draft = `la [[queen]] mira a [[hero_3]] y la rodea con una enredadera espinosa que le corta el paso. ${flavor}`;
  const result = filterCombatProse(draft, { addressedId: "hero_3", combatants: actors, records: [] });
  assert.doesNotMatch(result.text, /enredadera|corta el paso/u);
  assert.match(result.text, /el aire huele a tierra mojada/u);
  assert.match(result.text, /las raíces se enredan entre las piedras/u);
});

test("an impediment needs a matching recorded condition on the affected combatant", () => {
  const draft = "el aturdimiento impide actuar a [[hero_3]].";
  const stun = (targetId: string) => event({
    kind: "acted", preset: { kind: "action" }, improvised: false,
    effects: [{ stat: "condition", op: "set", targetId, value: "aturdido" }],
  } as D20Outcome);
  assert.equal(clauses(draft, [stun("hero_3")]).text, draft);
  assert.equal(clauses(draft, [stun("hero_2")]).text, "");
});

test("a recovery claim needs a recovery outcome for that combatant", () => {
  const draft = "[[hero_3]] deja de desangrarse. [[hero_2]] queda fuera de peligro.";
  const heal = event({
    kind: "item_used", itemId: "pocion_vida", target: { id: "hero_3" }, amount: 4,
  } as D20Outcome);
  assert.equal(clauses(draft, [heal]).text, "[[hero_3]] deja de desangrarse.");
});

test("health potion recovery isn't death-save stabilization", () => {
  const draft = "[[hero_3]] queda estabilizada. las gotas repiquetean contra la piedra.";
  const potion = event({
    kind: "item_used", itemId: "pocion_vida", target: { id: "hero_3" }, amount: 4,
  } as D20Outcome);
  const standing = { id: "hero_3", name: "Mira", downed: false, stabilized: false };
  assert.equal(filterCombatProse(draft, { records: [potion], combatants: [standing] }).text,
    "las gotas repiquetean contra la piedra.");
  assert.equal(filterCombatProse(draft, { records: [], combatants: [{ ...standing, downed: true, stabilized: true }] }).text, draft);
});

test("being down explains existing incapacity but doesn't ground a new restraint", () => {
  const tomas = { id: "tomas", name: "Tomás", downed: true };
  const inability = "la caída de [[tomas]] le impide moverse. estar caído le impide actuar a [[tomas]].";
  const restraint = "la enredadera le impide moverse a [[tomas]].";
  assert.equal(filterCombatProse(`${inability} ${restraint}`, { records: [], combatants: [tomas] }).text, inability);
  assert.equal(filterCombatProse(inability, { records: [], combatants: [{ ...tomas, downed: false }] }).text, "");
});

test("a rest only covers the recorded hero, duration and recovery", () => {
  const beto = { id: "beto", name: "Beto" };
  const outcome = (hpRecovered: number, mpRecovered: number) => event({
    kind: "rested", restKind: "corto", character: beto, hpRecovered, mpRecovered,
  } as D20Outcome);
  const check = (draft: string, records = [outcome(5, 1)]) => filterCombatProse(draft, { records, combatants: [beto] });
  const rest = "[[beto]] hace un descanso corto";
  assert.deepEqual([...check(`${rest} y recupera 5 de vida y 1 de energía mágica.`).covered], [0]);
  assert.deepEqual([...check(`${rest}.`, [outcome(0, 0)]).covered], [0]);
  assert.equal(check(`${rest} y recupera 6 de vida y 1 de energía mágica.`).text, "");
  assert.equal(check(`${rest} y recupera 5 de vida.`).text, "");
  assert.equal(check(`${rest}.`, []).text, "");
});
