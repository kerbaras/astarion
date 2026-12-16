import { readFileSync } from "node:fs";
import { parseAdventurePackage } from "./index.js";

const [path, ...extra] = process.argv.slice(2);
if (!path || extra.length) {
  console.error("Usage: node packages/package-schema/dist/src/lint-cli.js <campaign.json>");
  process.exitCode = 2;
} else {
  try {
    const campaign = parseAdventurePackage(JSON.parse(readFileSync(path, "utf8")));
    console.log(`OK: ${campaign.id} (schema v${campaign.schemaVersion}) — ${path}`);
  } catch (error) {
    console.error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
