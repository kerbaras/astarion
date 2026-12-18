import type { KitAsset } from "@astarion/package-schema";
import type { CanonEvent } from "./events.js";
import type { Projection } from "./projections.js";
import { partyPlace } from "./tables.js";

export type ShownAsset = Omit<KitAsset, "revealedByDefault"> & { seq: number; presented: boolean };

function localAssets(state: Projection, sessionId: string): KitAsset[] {
  const world = state.sceneWorld;
  const { sceneId, locationId } = partyPlace(state, sessionId);
  return [
    ...(sceneId ? world?.scenes.get(sceneId)?.definition.assets ?? [] : []),
    ...(locationId ? world?.atlas.locations.get(locationId)?.definition.assets ?? [] : []),
  ];
}

export function shownAssets(state: Projection, sessionId: string): ShownAsset[] {
  return [...state.sceneWorld?.assets.get(sessionId)?.values() ?? []];
}

export function availableAssets(state: Projection, sessionId: string): KitAsset[] {
  const shown = state.sceneWorld?.assets.get(sessionId);
  return localAssets(state, sessionId).filter(({ id }) => !shown?.has(id));
}

function rememberAsset(state: Projection, sessionId: string, seq: number, presented: boolean, asset: KitAsset) {
  const { revealedByDefault: _default, ...publicAsset } = asset;
  const albums = state.sceneWorld!.assets;
  const album = albums.get(sessionId) ?? new Map<string, ShownAsset>();
  album.set(asset.id, { ...publicAsset, seq, presented });
  albums.set(sessionId, album);
}

export function revealDefaultAssets(state: Projection, sessionId: string, seq: number) {
  for (const asset of availableAssets(state, sessionId)) {
    if (asset.revealedByDefault) rememberAsset(state, sessionId, seq, false, asset);
  }
}

export function applyAssetShown(state: Projection, { sessionId, seq, payload, rng }: Extract<CanonEvent, { type: "asset_shown" }>) {
  if (rng.length) throw new Error("Showing an asset does not roll dice");
  const asset = availableAssets(state, sessionId).find(({ id }) => id === payload.assetId);
  if (!asset) throw new Error(`Asset is not available to show here: ${payload.assetId}`);
  rememberAsset(state, sessionId, seq, true, asset);
  state.seq = seq;
}
