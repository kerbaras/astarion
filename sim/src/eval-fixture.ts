import type { DmModel } from "@astarion/dm-agent";
import { axes, rubric } from "./eval-review.js";
import type { Line } from "./eval-table.js";

const actions = [
  "Vayamos juntos por el sendero sur hasta el calabozo.",
  "Voy con el grupo hacia el calabozo del sur.",
  "Sí, acompaño al grupo por el camino sur hasta el calabozo.",
];
const arrival = "el grupo deja atrás el cruce de caminos y llega a [[southern_dungeon]]. "
  + "[[hero_1]] guía al grupo, [[hero_2]] recorre el umbral con la mirada y [[hero_3]] escucha un golpeteo de ramas. ¿inspeccionan la entrada?";

export function fixtureModels() {
  let moved = false;
  let action = 0;
  const dm: DmModel = {
    async generate(_system, _messages, tools) {
      if (tools.length && !moved) {
        moved = true;
        return { calls: [{ id: "travel", name: "move_party", args: { locationId: "southern_dungeon" } }] };
      }
      return { text: arrival };
    },
    narrator: { async generate() { return { text: arrival }; } },
  };
  const player: DmModel = {
    async generate(system) {
      return { text: system.startsWith("You just played") ? "Seguí al grupo sin perderme (L1)." : actions[action++] };
    },
  };
  const judge: DmModel = {
    async generate(_system, messages) {
      const message = messages[0];
      if (message.role !== "user") throw new Error("Invalid fixture request");
      const data: { lines?: Line[]; transcript?: Line[] } = JSON.parse(message.text);
      const ref = (data.lines ?? data.transcript)?.[0]?.ref;
      if (!ref) throw new Error("Fixture requires a transcript reference");
      const result = data.lines
        ? Object.fromEntries(Object.keys(axes).map((axis) => [axis, {
          refs: [ref], observed: "The group hears an actionable opening or arrival.",
          alternative: "Leave a beat for a player to opt in before pressing on.",
          gap: axis === "spotlight", finding: "Fixture judgment; not a live score.",
        }]))
        : Object.fromEntries(Object.keys(rubric).map((key) => [key, {
          score: 4, refs: [ref], finding: "Fixture score; not a live judgment.",
        }]));
      return { text: JSON.stringify(result) };
    },
  };
  return { dm, player, judge };
}
