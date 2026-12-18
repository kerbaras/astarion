import { ChevronDown, VolumeX } from "lucide-react";
import { CAMPAIGN } from "../data/story";
import { useTable } from "../state/context";
import { voiceLive } from "../state/table";
import { Ciro } from "../ui/Glyphs";

export function PrototypeBand() {
  const { open } = useTable();
  return (
    <div className="proto-band">
      <span className="caption">Prototipo · voz y mesa simuladas</span>
      <button type="button" className="tertiary proto-band-button" onClick={() => open({ kind: "prototipo" })}>
        Estados
      </button>
    </div>
  );
}

export function TopBar({ sceneNumber, sceneTitle }: { sceneNumber: number; sceneTitle: string }) {
  const { state, open } = useTable();
  const live = voiceLive(state);
  const combat = state.mode === "combate";
  return (
    <header className="top-bar">
      <button type="button" className="top-title" onClick={() => open({ kind: "capitulos" })} aria-label={`Capítulos. Ahora: escena ${sceneNumber}, ${sceneTitle}`}>
        <span className="caption">
          Cap. {CAMPAIGN.chapter} · Escena {sceneNumber}
        </span>
        <span className="top-scene">
          <span className="top-scene-text">{sceneTitle}</span>
          <ChevronDown size={18} strokeLinecap="square" aria-hidden />
        </span>
      </button>
      <span className={`state-chip${combat ? " is-combat" : ""}`}>{combat ? `Combate · ronda ${state.round}` : "Exploración"}</span>
      <button
        type="button"
        className={`icon-button ciro-toggle${live ? " is-on" : ""}`}
        onClick={() => open({ kind: "voz" })}
        aria-label={live ? "Voz de Ciro: activada. Ajustes de voz" : "Voz de Ciro: apagada. Ajustes de voz"}
      >
        {live ? <Ciro /> : <VolumeX size={24} strokeLinecap="square" />}
      </button>
    </header>
  );
}
