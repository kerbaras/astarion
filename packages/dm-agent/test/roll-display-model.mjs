export const seed = 42;

const call = (name, args) => ({ id: name, name, args });
const check = (playerId) => call("request_check", { playerId, stat: "PER", dc: 12, reason: "examinar las raíces" });
const move = (actorId, targetId) => call("combat_move", { actorId, action: "step", targetId, targetZone: "cuerpo_a_cuerpo" });
const attack = (attackerId, targetId) => call("attack", { attackerId, targetId });
const potion = (actorId) => call("use_item", { actorId, itemId: "pocion_vida" });
const travel = call("move_party", { locationId: "southern_dungeon" });

export const model = {
  async generate(_system, messages, tools) {
    if (messages.length !== 1 || !tools.length || !messages[0].text.startsWith("{")) {
      return { text: "las raíces rodean el claro." };
    }
    const { actions, player, playerInput, canon } = JSON.parse(messages[0].text);
    if (actions) return { calls: [
      travel,
      move("hero_1", "queen"),
      attack("hero_1", "queen"),
      potion("hero_2"),
    ] };
    if (player?.id === "queen") {
      const target = canon.party.find(({ id }) => id === "hero_1" || id === "ana");
      return { calls: [move("queen", target.id), attack("queen", target.id)] };
    }
    if (playerInput.startsWith("Examino")) return { calls: [check(player.id)] };
    if (playerInput.startsWith("Uso curar")) return { calls: [
      call("use_skill", { actorId: player.id, skillId: "curar", targetId: "hero_1" }),
    ] };
    if (playerInput.startsWith("Voy al sur")) return { calls: [travel] };
    if (playerInput.startsWith("Desafío")) return { calls: [
      call("start_combat", { participants: ["ana", "queen"] }),
    ] };
    if (playerInput.startsWith("Me acerco")) return { calls: [move("ana", "queen"), attack("ana", "queen")] };
    if (playerInput.startsWith("Tomo una poción")) return { calls: [potion("ana")] };
    if (playerInput.startsWith("Cedo")) return { calls: [call("next_turn", {})] };
    if (playerInput.startsWith("Que ataque")) return { calls: [
      move("queen", "ana"), attack("queen", "ana"), call("next_turn", {}),
    ] };
    return { text: "las raíces rodean el claro." };
  },
};
