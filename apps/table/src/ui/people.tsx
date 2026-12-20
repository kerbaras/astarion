import { Icon } from "../design/Icon";
import type { IconName } from "../design/Icon";

/** A person at the table: a circle with the first letter of their character. Never orange, never a picture. */
export function Disc({ name, large, speaking, muted, down }: { name: string; large?: boolean; speaking?: boolean; muted?: boolean; down?: boolean }) {
  return (
    <span className={`m-disc${large ? " m-disc--lg" : ""}${speaking ? " m-disc--speaking" : ""}${down ? " is-down" : ""}`} aria-hidden="true">
      {name.charAt(0).toUpperCase()}
      {muted && <span className="m-disc__badge"><Icon name="mic-off" /></span>}
    </span>
  );
}

/** The dashed empty disc that leads a row which acts, holding the action's glyph. */
export function ActionDisc({ icon }: { icon: IconName }) {
  return <span className="m-disc m-disc--empty" aria-hidden="true"><Icon name={icon} size="sm" /></span>;
}

/** Ciro when he is not the main thing on screen: a still orange ring that glows while he speaks. */
export function NarratorMark({ speaking, small }: { speaking?: boolean; small?: boolean }) {
  return <span className={`m-mark${small ? " m-mark--sm" : speaking ? "" : " m-mark--quiet"}`} aria-hidden="true" />;
}

/** Speaking bars, the trailing mark of whoever holds the floor. */
export function Bars() {
  return <span className="m-bars" aria-hidden="true"><i style={{ height: 8 }} /><i style={{ height: 16 }} /><i style={{ height: 11 }} /></span>;
}
