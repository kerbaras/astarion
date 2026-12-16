# Design summary

## 1. One sentence

Players talk, a turn manager decides what reaches the DM, the DM agent (an LLM) reads canon and proposes actions through tools, the game engine (code) validates, rolls and appends events to a log, and the narrator voices the result while every screen re-renders from the same log.

```
Campaign Creator ──compiles──▶ Campaign package (JSON + assets, validated)
                                        │ loads
Players ─▶ Voice room ─▶ Turn manager ─▶ DM agent (LLM) ◀─tools─▶ Game engine ─▶ Event log (canon)
   ▲                                       │ narration + cues           │ projections
   └───────── Narrator audio (TTS, music, SFX) ◀┘          Player screens (dice, sheet, map, quests)
```

## 2. Canon: event-sourced, engine-owned

- **Event log is the only source of truth.** Append-only, one log per campaign run, stored in SQLite (one file per campaign, trivial to back up before each session). Every event has a sequence number, session id, actor, type, payload and the RNG draw it consumed.
- **State is a projection.** World state (locations, who is alive, faction attitudes, quest flags), party state (sheets, inventory, XP) and session state (scene, initiative order) are pure folds over the log. Restart = replay. A dropped player or crashed server loses nothing.
- **Determinism.** The engine uses a seeded RNG whose seed and draw index are logged, so `replay(log)` reproduces every roll and every derived number. This is how the Rules target (0 mismatches) is checked.
- **The model never writes state.** It calls tools that return either an accepted event or a rejection with a reason it must narrate around.
- **Improvisation becomes canon.** When the DM invents a named NPC, place detail or fact, it must call `declare_fact` first; the engine checks it against existing canon (no duplicate names, no contradiction with authored facts, no resurrecting the dead) and records it. Narration may only mention entities that exist in canon or were just declared.
- **Narration guard.** After the model drafts narration and before TTS, a cheap deterministic check extracts named entities and locations and compares them with canon; unknown or dead entities trigger one regenerate. Contradictions found later in review become regression cases.

The two vision cases fall out of this model: the southern dungeon is a fixed node on the generated map (generated once per run, then persisted), with a `visited`/`entered` flag; killing the druid queen emits `npc_killed` plus an authored consequence rule that sets the Druid faction attitude to `hostile`, which every later encounter generator and every DM prompt reads.

## 3. Campaign package (Creator ⇄ Runner contract)

A versioned directory validated by a JSON Schema (Zod in code):

| Part | Contents |
| --- | --- |
| `campaign.json` | Id, title, ruleset id and version, language, tone notes, content to avoid |
| `spine` | Acts → chapters → beats; each beat has entry conditions, goals, exits and fail-forward paths (a directed graph the linter checks for dead ends and unreachable beats) |
| `world` | Regions, fixed locations (authored), location *slots* filled by procedural tables, travel graph |
| `factions`, `npcs` | Attitudes, goals, secrets, voice id, consequence rules (`on npc_killed(queen) → faction(druids).attitude = hostile`) |
| `tables` | Weighted random tables for encounters, points of interest, loot, puzzles, weather; all chance comes from these via the engine RNG |
| `encounters`, `puzzles` | Stat blocks and puzzle state machines with solutions the engine checks |
| `rules` | Ruleset id plus campaign-specific classes, skills, items |
| `audio` | Cue names → files (ambient loops, music, SFX); narrator and NPC voice ids |
| `art` | Pre-made scene images and map tiles (no art generation during play in v1) |

"Authored spine, procedural flesh": at run start the engine instantiates slots from tables with the run seed and logs the result, so two runs differ and each run is fixed once rolled.

## 4. DM agent loop

[redesign.md](redesign.md) supersedes this turn pipeline and the narration guard above for new runs.

1. Turn manager delivers an *addressed turn*: speaker, transcript, current mode (exploration / social / combat).
2. Context builder assembles a compact prompt: system rules of conduct, the current beat and its goals, a canon slice (current location, present NPCs, relevant faction attitudes, open quests, last ~20 events summarized), and the speaker's sheet. Stable parts first so prompt caching applies.
3. The model calls tools; the engine answers. Tool set (v1): `look_up(entity)`, `move_party(to)`, `request_check(player, skill, dc, reason)`, `attack(...)`, `apply_damage`, `give_item`, `grant_xp`, `set_npc_attitude` (only via authored rules or a check), `declare_fact`, `advance_beat`, `start_combat` / `next_turn`, `offer_options(player, options[])`, `play_cue(name)`, `roll_table(table)`.
4. A check sends a roll request to the player's screen; the player taps to roll (the engine rolls; the animation covers model latency). The result returns as an event.
5. The model writes narration with inline cue tags and options for the next actor; guard (§2) → TTS stream.

Model choice is a config value. Starting point: a fast model with strong tool use and good Spanish (Gemini Flash class, since Kerb already has a Gemini key) for the live DM, and a larger model offline for the Creator. Measured in phase 2 on latency, tool discipline, Spanish quality and cost before phase 3.

## 5. Voice and table manners

- **Room.** LiveKit room (WebRTC). Players hear each other directly; table talk never touches the DM.
- **Addressing the DM.** Hold-to-talk button on the player's screen (also a keyboard key on desktop). Only held audio is streamed to STT, so table talk costs nothing and cannot interrupt. In combat, only the acting player's button is live; others can still talk to each other.
- **STT.** Streaming, per player, Spanish (es-AR hint, campaign keyterms such as NPC names).
- **Narrator.** Streaming TTS with the first audio chunk played as soon as it arrives; one narrator voice plus a small set of NPC voices. Music and ambience are client-side loops started by cue events, ducked under narration.
- **Latency budget (target < 3 s to first sound).** STT finalization ~0.3 s, model first tokens 0.8 to 1.5 s, TTS first byte ~0.1 to 0.3 s, network ~0.2 s. When a tool round trip pushes past budget, a short pre-rendered acknowledgment ("Veamos...") or the dice animation fills the gap.
- **Spotlight.** The turn manager tracks turns per player and tells the DM who has been quiet; options are offered to the quiet player first outside combat. Combat uses visible initiative order.

## 6. Clients

Web first (responsive, installable PWA) so a phone browser works on day one with no app store. Screen: hold-to-talk button, dice tray, character sheet, map (fog of war from the log), quest log, scene image, initiative bar. All views are projections pushed over the room's data channel.

## 7. Stack

| Concern | Choice | Rejected and why |
| --- | --- | --- |
| Language | TypeScript end to end (Node 22, pnpm monorepo) | Python: old code is not reusable, and Kerb's recent projects (spool, antiphon) are TS with Hono and Zod, which shares the package schema between engine, server and client |
| Engine | Pure TS library, no I/O, deterministic | Rule engine frameworks (PyKnow etc.): unnecessary for a small ruleset, harder to replay |
| Storage | SQLite per campaign (event log + snapshots) | Postgres: a server to run for a 5-person game |
| Server | Hono API + LiveKit Agents (Node) worker for the DM | Speech-to-speech models: weak at multi-speaker rooms and cannot be forced through tools reliably |
| Contracts | Zod schemas → JSON Schema for the package | — |
| Client | React + Vite PWA, LiveKit client SDK | Native app first: store friction for a friend group |
| Hosting | Kerb's machine or a small VM for the server; LiveKit Cloud free plan for the room | Paid hosting until a real need |

Layout: `packages/engine`, `packages/package-schema`, `packages/dm-agent`, `apps/server`, `apps/web`, `apps/creator` (phase 4), `campaigns/` (hand-written adventure for phases 2 and 3), `sim/` (simulated players).

## 8. Test strategy

- **Engine unit tests and property tests**: rules math, RNG replay, projections.
- **Replay check**: every logged session replays through the engine with identical results (Rules target).
- **Canon regression suite**: scripted scenarios run against the real DM agent with simulated players. Starts with *the dungeon in the south stays put* and *druids stay hostile after the queen dies*; every contradiction or rules error found becomes a case before the next session.
- **Simulated players**: LLM-driven player personas (cautious, chaotic, quiet, rules lawyer) play the text adventure end to end; phase 2 exit is 20 completed runs with 0 contradictions and 0 rule mismatches.
- **Package linter**: schema validation plus spine graph checks (reachability, no dead ends, every consequence rule references real entities).
- **Voice checks (phase 3)**: latency per turn, interruption count and turn share are computed from the log; resilience test drops and rejoins a player mid-session and diffs the projected state.

## 9. Order of work (phases 2 and 3)

1. Engine core: log, RNG, projections, the ruleset in [rules.md](rules.md).
2. Package schema and a hand-written 1-hour adventure (original, not Solo Leveling IP).
3. DM agent in text (CLI and a minimal web chat) with the tool set.
4. Simulated players and the canon regression suite; iterate until 20 clean runs.
5. Kerb plays one text session (phase 2 exit).
6. Voice: LiveKit room, hold-to-talk, STT, TTS, cues, web client screens.
7. Rehearsal with simulated voices, then the first real voice night (phase 3 exit).

## 10. Decision log

| Decision | Chosen | Rejected |
| --- | --- | --- |
| Canon store | Append-only event log + projections | Model memory / RAG over transcripts (drifts; violates principle 1) |
| Model's power | Proposes via tools; engine validates | Model edits state directly |
| Improvised facts | `declare_fact` before narration + narration guard | Trusting the prompt alone |
| Voice pipeline | STT → text LLM with tools → TTS | Speech-to-speech model |
| Addressing | Hold-to-talk | Always-on mic with an addressee classifier (cost, interruptions); kept as a later experiment |
| Procedural content | Authored tables rolled by engine RNG, logged | Model invents maps freely |
| Old code | Build fresh, keep prompts as reference | Revive 2025 Python code (nonfunctional) |
| Order | Runner first with a hand-written package, Creator in phase 4 | Creator first (package shape unknown until played) |
