import assert from "node:assert/strict";
import { test } from "node:test";
import { freshAmbience, rememberAmbience } from "../src/ambience.js";

// Narrator atmosphere from the Mac mini game game_fa3b60d7f483d9310c74ef363d08637a (seed 42), cursors 21-37.
const macMiniAmbience = [
  "te llega un olor a tierra húmeda y musgo. el aire está frío.",
  "el aire huele a tierra húmeda. un leve crujido de hojas se mezcla con la respiración agitada.",
  "el aire huele a tierra húmeda. sentís un gusto terroso en la boca.",
  "el aire fresco tiene olor a tierra húmeda.",
  "el aire huele a tierra húmeda. un crujido seco resuena entre las sombras.",
  "el aire húmedo roza tu piel. flota un olor a tierra y musgo.",
  "un olor a tierra húmeda flota en el aire a tu alrededor.",
  "el aire se siente denso. un silencio espeso envuelve el lugar.",
];

function tell(drafts: readonly string[]) {
  let recent: string[] = [];
  return drafts.map((draft) => {
    const { text } = freshAmbience(draft, recent);
    recent = rememberAmbience(recent, text);
    return text;
  });
}

test("the Mac mini game's damp-earth atmosphere is told once, not every combat turn", () => {
  const told = tell(macMiniAmbience).join(" ");
  assert.equal(told.match(/h[uú]med/giu)?.length, 1);
  assert.equal(told.match(/tierra/giu)?.length, 1);
  assert.match(told, /un leve crujido de hojas se mezcla con la respiración agitada\./u);
  assert.match(told, /sentís un gusto terroso en la boca\./u);
  assert.match(told, /un silencio espeso envuelve el lugar\./u);
});

test("atmosphere with new images is kept", () => {
  const { kept, repeated } = freshAmbience(
    "un silencio espeso envuelve el claro. crujen las hojas secas entre las raíces.",
    ["el aire está frío.", "te llega un olor a musgo."],
  );
  assert.deepEqual(kept, ["un silencio espeso envuelve el claro.", "crujen las hojas secas entre las raíces."]);
  assert.deepEqual(repeated, []);
});

test("one reused image is enough to drop the sentence, whatever its inflection", () => {
  const { kept, repeated } = freshAmbience(
    "la humedad cala hasta los huesos. un búho chista a lo lejos.",
    ["te llega un olor a tierra húmeda y musgo."],
  );
  assert.deepEqual(kept, ["un búho chista a lo lejos."]);
  assert.deepEqual(repeated, ["la humedad cala hasta los huesos."]);
});

test("dropping a repeat keeps the other lines' breaks", () => {
  const { text } = freshAmbience("un búho chista\nel aire huele a musgo. crujen las ramas.", ["te llega un olor a musgo."]);
  assert.equal(text, "un búho chista\ncrujen las ramas.");
});

test("names the guard expanded are not held as images", () => {
  const recent = rememberAmbience([], "el grupo sigue en Puerta del Musgo. un búho chista.", ["Puerta del Musgo"]);
  assert.deepEqual(freshAmbience("unas piedras cubiertas de musgo asoman.", recent).repeated, []);
});

test("a name is only stripped as a whole word", () => {
  const recent = rememberAmbience([], "Albahaca silvestre perfuma el claro.", ["Alba"]);
  assert.deepEqual(freshAmbience("un aroma a albahaca flota.", recent).kept, []);
});

test("entity references are not treated as repeated images", () => {
  const { kept } = freshAmbience("[[queen]] jadea entre las raíces.", ["[[queen]] gruñe con furia contenida."]);
  assert.deepEqual(kept, ["[[queen]] jadea entre las raíces."]);
});

test("the table keeps only the most recent atmosphere", () => {
  const recent = rememberAmbience(["uno.", "dos.", "tres.", "cuatro.", "cinco."], "seis. siete.");
  assert.deepEqual(recent, ["dos.", "tres.", "cuatro.", "cinco.", "seis.", "siete."]);
});
