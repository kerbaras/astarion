# Astarion v2 engine core

With Node 22 (22.13 or later) and the pnpm version pinned in `package.json`:

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm test
pnpm replay
```

The demo records a short session in a temporary SQLite file, closes the writer, reopens the file and asserts that the full projected state and dice match the state from the accepted events. It uses the example package in [`campaigns/canon-demo`](../campaigns/canon-demo/campaign.json).

- **Campaign contract:** `@astarion/package-schema` exports the Zod schema and its JSON Schema. A versioned `campaign.json` describes the campaign and references assets by relative path. Use `parseCampaignPackage` for structural validation plus reference and spine graph checks. This validates paths, not the presence of asset files.
- **Canon and replay:** The pure `@astarion/engine` API builds the initial events (`startRun`), validates a proposed command and produces an event (`propose`), and folds the events back into state (`replay`). The initial event snapshots the authored canon used by the engine, including tables and consequences, so replay doesn't need the original package. Procedural slots are rolled and logged once at initialization.
- **Persistence:** `@astarion/engine/sqlite` appends accepted events transactionally in one file per campaign run. A restart rebuilds world, party and per-session state from canon; no saved projection or ruleset implementation is needed. Each random event records its draw indices, bounds and values, which replay checks against the logged seed.

Sheets, stat blocks and campaign rules data are opaque to the core. The exported `Ruleset` interface is a seam for future mechanical resolution. Canon records the package's ruleset ID and version so the engine can require an exact match before invoking a module. A resolver takes a JSON proposal and returns a JSON outcome synchronously, using only the engine-supplied indexed `draw(bound)` callback for randomness (returns an integer from 1 through `bound`). This PR doesn't load or invoke a resolver.

Combat, checks, progression math, the DM agent and narration checks are not part of this step.
