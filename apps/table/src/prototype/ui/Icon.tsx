// The 26 icons from Kerb's pass, drawn as masks by components.css so they take
// the colour of their text.
export type IconName =
  | "mic"
  | "mic-off"
  | "keyboard"
  | "character"
  | "chapters"
  | "d20"
  | "heart"
  | "rune"
  | "shield"
  | "grimoire"
  | "pouch"
  | "flame"
  | "voice"
  | "pause"
  | "play"
  | "down"
  | "close"
  | "check"
  | "alert"
  | "map"
  | "hand"
  | "phone"
  | "sword"
  | "moon"
  | "send"
  | "more";

export const ICONS: { name: IconName; label: string }[] = [
  { name: "mic", label: "Hablar" },
  { name: "mic-off", label: "Silencio" },
  { name: "keyboard", label: "Escribir" },
  { name: "character", label: "Personaje" },
  { name: "chapters", label: "Capítulos" },
  { name: "d20", label: "Dado" },
  { name: "heart", label: "PV" },
  { name: "rune", label: "PM" },
  { name: "shield", label: "Defensa" },
  { name: "grimoire", label: "Grimorio" },
  { name: "pouch", label: "Bolso" },
  { name: "flame", label: "Inspiración" },
  { name: "voice", label: "Ciro" },
  { name: "pause", label: "Pausa" },
  { name: "play", label: "Seguir" },
  { name: "down", label: "Volver al presente" },
  { name: "close", label: "Cerrar" },
  { name: "check", label: "Hecho" },
  { name: "alert", label: "Aviso" },
  { name: "map", label: "Mapa" },
  { name: "hand", label: "Aviso rápido" },
  { name: "phone", label: "Colgar" },
  { name: "sword", label: "Ataque" },
  { name: "moon", label: "Cansancio" },
  { name: "send", label: "Enviar" },
  { name: "more", label: "Menú" },
];

export function Icon({ name, size }: { name: IconName; size?: "sm" | "lg" }) {
  return <i className={`a-icon a-icon--${name}${size ? ` a-icon--${size}` : ""}`} aria-hidden />;
}
