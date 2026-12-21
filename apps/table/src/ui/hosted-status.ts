import type { HostedTurn } from "../protocol/table";

const PHASES: Record<HostedTurn["phase"], string> = {
  lobby: "Esperando al grupo",
  waiting: "Recibiendo acciones",
  resolving: "Ciro resuelve",
  retryable: "Turno en pausa",
  finished: "Partida terminada",
};

export function pauseName(state: HostedTurn) {
  return state.pause?.cause === "narration" ? "Pausa del narrador" : "Mesa en pausa";
}

/** What the hosted table is doing now, in a few words. */
export function hostedStatus(state: HostedTurn, playerId: string, { offline = false, narrating = false } = {}) {
  const combat = state.combat;
  const mine = combat?.actorId === playerId;
  return offline
    ? state.paused ? `${pauseName(state)} · Sin conexión` : "Sin conexión con el anfitrión"
    : state.paused ? `${pauseName(state)} · Tu asiento sigue activo`
      : narrating ? "Ciro está narrando"
        : combat ? (mine ? "Combate · Tu turno" : `Combate · ${combat.actorName ?? "Ciro"} · Acción bloqueada`)
          : state.freeFlow ? "Recibiendo mensajes" : PHASES[state.phase];
}

export const clockText = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
