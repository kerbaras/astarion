import Svg, { Path, Rect } from "react-native-svg";

type Icon = { color: string; size?: number };

export function MicIcon({ color, size = 20 }: Icon) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Rect x={9} y={3} width={6} height={11} rx={3} />
      <Path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </Svg>
  );
}

/** A speaker with sound waves when Ciro's voice is on, struck through when it is off. */
export function SpeakerIcon({ color, size = 20, on }: Icon & { on: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      {on ? <Path d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" /> : <Path d="M16 9.5l5 5M21 9.5l-5 5" />}
    </Svg>
  );
}
