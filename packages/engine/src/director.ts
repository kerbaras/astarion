import { isDeepStrictEqual } from "node:util";
import type { DirectorCommand, DirectorEvent, EventContext } from "./events.js";
import type { Projection } from "./projections.js";
import { draw } from "./rng.js";
import { advanceSceneClock, sceneResolutionRoute } from "./scenes.js";
import { reservedStakesClocks } from "./stakes-checks.js";

type Turn = Extract<DirectorCommand, { type: "complete_exploration_turn" }>;
type SessionDirector = {
  paused: boolean;
  lastTurn: number;
  scenes: Map<string, { stalled: number; progressCursor: number }>;
  spotlight: Map<string, { actions: number; invitations: number; declined: boolean }>;
  invitation?: { sceneId: string; playerId: string };
};

export function projectDirector(state: Projection, sessionId: string): SessionDirector | undefined {
  return state.sceneWorld?.director.get(sessionId);
}

const initialDirector = (): SessionDirector => ({
  paused: false, lastTurn: 0, scenes: new Map(), spotlight: new Map(),
});

function activeScene(state: Projection, sessionId: string, sceneId: string) {
  const session = state.sessions.get(sessionId);
  const scene = state.sceneWorld?.scenes.get(sceneId);
  if (!scene || session?.sceneId !== sceneId) throw new Error(`Scene ${sceneId} is not active for ${sessionId}`);
  return { session, scene };
}

function planTurn(state: Projection, sessionId: string, turn: Omit<Turn, "type">, director: SessionDirector) {
  const { sceneId, seatIds, actedIds, passedIds } = turn;
  const { session, scene } = activeScene(state, sessionId, sceneId);
  if (session.combat || scene.definition.terminal) throw new Error("No exploration turn can be completed here");
  if (turn.turn <= director.lastTurn) throw new Error(`Turn ${turn.turn} already completed`);
  const participating = [...actedIds, ...passedIds];
  if (new Set(participating).size !== participating.length || participating.some((id) => !seatIds.includes(id))) {
    throw new Error("Exploration participants must be distinct table seats");
  }

  const prior = director.scenes.get(sceneId);
  const progress = Math.max(scene.progressSeq, scene.sessionProgress.get(sessionId) ?? 0) > (prior?.progressCursor ?? 0);
  const engaged = actedIds.length > 0;
  const tick = !director.paused && engaged && !sceneResolutionRoute(state, sessionId);
  const stalled = progress ? 0 : (prior?.stalled ?? 0) + Number(tick);
  const pressureDue = tick && stalled >= (scene.definition.pressureAfterTurns ?? 2);
  const reserved = pressureDue ? reservedStakesClocks(state, sceneId) : undefined;
  const eligible = pressureDue
    ? (scene.definition.pressureMoves ?? []).filter((move) => {
      if (scene.pressureCues.some(({ moveId }) => moveId === move.id)) return false;
      if (move.kind === "cue") return true;
      const clock = scene.clocks.get(move.clockId)!;
      return !reserved?.has(move.clockId) && clock.progress < clock.segments;
    })
    : [];
  const rng = eligible.length ? [draw(state.run.seed, state.nextDrawIndex, eligible.length)] : [];
  const move = rng.length ? eligible[rng[0].value - 1] : undefined;
  const invitedId = engaged ? seatIds.filter((id) =>
    !participating.includes(id) && !director.spotlight.get(id)?.declined
  ).sort((a, b) => {
    const first = director.spotlight.get(a);
    const second = director.spotlight.get(b);
    return (first?.actions ?? 0) - (second?.actions ?? 0)
      || (first?.invitations ?? 0) - (second?.invitations ?? 0);
  })[0] : undefined;
  return { scene, rng, move, invitedId, stalled: move ? 0 : stalled };
}

export function proposeDirector(state: Projection, command: DirectorCommand, context: EventContext): DirectorEvent {
  if (!state.sceneWorld) throw new Error("The Director requires an adventure kit");
  const envelope = { ...context, seq: state.seq + 1, rng: [] };
  switch (command.type) {
    case "set_pressure_paused":
      return { ...envelope, type: "pressure_pause_set", payload: { paused: command.paused } };
    case "decline_spotlight":
      return { ...envelope, type: "spotlight_declined", payload: { sceneId: command.sceneId, playerId: command.playerId } };
    case "complete_exploration_turn": {
      const { type: _, ...payload } = command;
      const { rng, move, invitedId } = planTurn(state, context.sessionId, payload,
        projectDirector(state, context.sessionId) ?? initialDirector());
      return {
        ...envelope, type: "exploration_turn_completed", rng,
        payload: { ...payload, ...(move && { pressureMoveId: move.id }), ...(invitedId && { invitedId }) },
      };
    }
  }
}

export function applyDirectorEvent(state: Projection, event: DirectorEvent) {
  const { sessionId, seq, actor } = event;
  const director = projectDirector(state, sessionId) ?? initialDirector();
  const spotlight = (id: string) => {
    const entry = director.spotlight.get(id) ?? { actions: 0, invitations: 0, declined: false };
    director.spotlight.set(id, entry);
    return entry;
  };
  if (event.type !== "exploration_turn_completed" && event.rng.length) throw new Error(`Wrong RNG draw count at event ${seq}`);
  switch (event.type) {
    case "pressure_pause_set":
      director.paused = event.payload.paused;
      break;
    case "spotlight_declined": {
      const { sceneId, playerId } = event.payload;
      activeScene(state, sessionId, sceneId);
      if (director.invitation?.sceneId !== sceneId || director.invitation.playerId !== playerId) {
        throw new Error("No current spotlight invitation for this seat");
      }
      spotlight(playerId).declined = true;
      delete director.invitation;
      break;
    }
    case "exploration_turn_completed": {
      const { sceneId, turn, actedIds, pressureMoveId, invitedId } = event.payload;
      const { scene, rng, move, invitedId: expectedInvite, stalled } = planTurn(state, sessionId, event.payload, director);
      if (!isDeepStrictEqual(event.rng, rng)) throw new Error(`Director RNG replay mismatch at event ${seq}`);
      if (pressureMoveId !== move?.id || invitedId !== expectedInvite) throw new Error(`Director outcome replay mismatch at event ${seq}`);
      if (move) {
        const provenance = { seq, sessionId, actor, cause: { sourceId: move.id } };
        let cue: string;
        if (move.kind === "cue") {
          cue = move.cue;
        } else {
          const clock = advanceSceneClock(state.sceneWorld!, scene, move.clockId, 1, provenance);
          cue = move.cue ?? clock.signal;
        }
        scene.pressureCues.push({ moveId: move.id, cue, triggeredBy: provenance });
      }
      for (const id of actedIds) {
        const seat = spotlight(id);
        seat.actions++;
        seat.declined = false;
      }
      if (invitedId) {
        spotlight(invitedId).invitations++;
        director.invitation = { sceneId, playerId: invitedId };
      } else {
        delete director.invitation;
      }
      director.lastTurn = turn;
      director.scenes.set(sceneId, { stalled, progressCursor: seq });
      state.nextDrawIndex += rng.length;
      break;
    }
  }
  state.sceneWorld!.director.set(sessionId, director);
  state.seq = seq;
}

export type { SessionDirector };
