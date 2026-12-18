import { existsSync, readFileSync } from "node:fs";
import { LEGACY_RUNTIME_VERSION, replay, resolvePinnedCampaign, rulesetFor, SCENE_RUNTIME_VERSION } from "@astarion/engine";
import type { CanonEvent } from "@astarion/engine";
import { characterSheetSchema, d20Ruleset } from "@astarion/engine/rulesets/d20";
import type { D20Outcome } from "@astarion/engine/rulesets/d20";
import type { SqliteCanonLog } from "@astarion/engine/sqlite";
import { parseAdventurePackage, parseCampaignPackage } from "@astarion/package-schema";
import type { CampaignPackageV2 } from "@astarion/package-schema";
import { usesD20 } from "./d20.js";
import { DmAgent } from "./index.js";
import type { DmModel } from "./index.js";

const campaignFile = new URL("../../../../campaigns/canon-demo/campaign.json", import.meta.url);
const kitCampaignFile = new URL("../../../../campaigns/canon-demo/kit.json", import.meta.url);
const legacyCampaignFile = new URL("../../../../campaigns/canon-demo/legacy-runtime-1.json", import.meta.url);
const context = { sessionId: "texto", actor: "dm" };
const starter = {
  id: "ana", name: "Ana", job: "guerrero", gender: "femenino", startingWeapon: "mandoble",
  stats: { FUE: 3, VIT: 2, AGI: 1, PER: 0, INT: -1 },
  trainedSkills: ["atletismo", "percibir", "supervivencia"],
  consumables: { pocion_vida: 1, pocion_mana: 0 },
};

export function loadDemoCampaign() {
  return parseCampaignPackage({
    ...JSON.parse(readFileSync(campaignFile, "utf8")),
    ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
  });
}

export function loadDemoKitCampaign(): CampaignPackageV2 {
  if (!existsSync(kitCampaignFile)) {
    throw new Error("No se encontró campaigns/canon-demo/kit.json para iniciar una partida en runtime 2.");
  }
  const parsed = parseAdventurePackage({
    ...JSON.parse(readFileSync(kitCampaignFile, "utf8")),
    ruleset: { id: d20Ruleset.id, version: d20Ruleset.version },
  });
  if (parsed.schemaVersion !== 2) throw new Error("El paquete de aventura de runtime 2 debe usar schemaVersion 2.");
  return parsed;
}

export function restoreKitCampaign(events: readonly CanonEvent[]): CampaignPackageV2 {
  const header = events[0];
  if (header?.type !== "run_started" || (header.payload.runtimeVersion ?? 1) < SCENE_RUNTIME_VERSION) {
    throw new Error("El archivo no corresponde a una partida de runtime 2.");
  }
  const campaign = resolvePinnedCampaign(header);
  if (!campaign || campaign.schemaVersion !== 2 || campaign.id !== header.payload.campaignId || !rulesetFor(campaign.ruleset)) {
    throw new Error("El paquete de campaña fijado no corresponde a la partida guardada.");
  }
  return campaign;
}

export function restoreDemoCampaign(events: readonly CanonEvent[]) {
  const header = events[0];
  if (header?.type !== "run_started" || header.payload.campaignId !== "canon_demo") {
    throw new Error("El archivo no corresponde a canon-demo");
  }
  if (!usesD20(header.payload.ruleset) || (header.payload.runtimeVersion ?? 1) !== LEGACY_RUNTIME_VERSION) {
    throw new Error("El archivo no usa esta versión de d20. Usá replay para leerlo o elegí un archivo nuevo para jugar.");
  }
  const campaign = resolvePinnedCampaign(header)
    ?? parseCampaignPackage(JSON.parse(readFileSync(legacyCampaignFile, "utf8")));
  if (campaign.schemaVersion !== 1 || campaign.id !== header.payload.campaignId || !usesD20(campaign.ruleset)) {
    throw new Error("El paquete de campaña no corresponde a la partida guardada.");
  }
  return campaign;
}

export function startTextSession(log: SqliteCanonLog, model: DmModel, seed: number) {
  const setup = { ...context, actor: "arranque" };
  const events = log.read();
  const campaign = events.length ? restoreDemoCampaign(events) : loadDemoCampaign();
  const state = projectTextLog(events.length ? events : log.initialize(campaign, seed, setup));
  if (events.length && events[0].sessionId !== context.sessionId) {
    throw new Error("El archivo no pertenece a una partida de texto. Usá un archivo nuevo para jugar.");
  }
  if (!state.world.partyLocationId) log.record({ type: "move_party", locationId: "crossroads" }, setup, d20Ruleset);
  if (!state.party.has(starter.id)) {
    const event = log.record({ type: "resolve_rule", action: "create_character", args: starter }, setup, d20Ruleset);
    if (event.type !== "rule_resolved") throw new Error("Se esperaba la creación de una ficha d20");
    const outcome = event.payload.outcome as D20Outcome;
    if (outcome.kind !== "character_created") throw new Error("Se esperaba la creación de una ficha d20");
    const sheet = characterSheetSchema.parse(outcome.character);
    log.record({ type: "set_sheet", playerId: starter.id, sheet }, setup, d20Ruleset);
  }
  return { agent: new DmAgent(model, log, campaign, context, d20Ruleset), playerId: starter.id, playerName: starter.name };
}

function projectTextLog(events: readonly CanonEvent[]) {
  return replay(events, "pinned");
}

export function textSnapshot(log: SqliteCanonLog): string {
  return JSON.stringify(projectTextLog(log.read()), (_key, value: unknown) => value instanceof Map ? [...value] : value);
}
