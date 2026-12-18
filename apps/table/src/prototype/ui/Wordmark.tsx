import appIcon from "../brand/astarion-app-icon.svg?raw";
import wordmark from "../brand/astarion-wordmark.svg?raw";

const dataUri = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

/** Kerb's wordmark: the ribbon and «Astarion» drawn as one mark. */
export function Wordmark({ height = 40 }: { height?: number }) {
  return <img className="wordmark" src={dataUri(wordmark)} alt="Astarion" height={height} width={Math.round((height * 258) / 56)} />;
}

export function AppIcon({ size = 64 }: { size?: number }) {
  return <img className="app-icon" src={dataUri(appIcon)} alt="" width={size} height={size} />;
}

export const APP_ICON_URI = dataUri(appIcon);
