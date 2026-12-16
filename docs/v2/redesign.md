# Astarion v2: a living table, with replayable rules

**Goal.** Make each game feel unique, immersive and fun to play without changing the rules under the players or forgetting what they did. A cautious group, a talkative group and a group that kicks the door in should all get a story worth playing. Their choices should change that story.

Keep the custom d20 rules unless Kerb approves a rules change. The engine is an idempotent, replayable state machine with a transactional event log. The model proposes; the engine decides. Material narration tells only what canon holds. Access stays private. Test games use brain reasoning ≥ medium and narrator reasoning = medium, with no OpenRouter ultrafast and total model spend under $20 across the testing round.

This supersedes the DM turn and narration design in [design.md](design.md) and replaces free-form improvisation pricing from [effects.md](effects.md) for new runs. Keep its preset, engine-owned roll and initiative principles. The private text table is the first proof surface; preserve the voice-first direction without gating this work on voice or changing retention policy.

## Actual-play reference target

Aim for the *experience* of actual play: an NPC with a reason to say no, room for the players to surprise the GM, a set piece with changing stakes, and the pleasure of hearing an earlier choice come back. Don't reproduce anyone's characters, lines, voices, plots, or show's pacing. A private friend table also needs room to think, ask rules questions and take breaks.

Use Critical Role campaign 2, Dimension 20, Ginny Di, Puffin Forest and Reddit/YouTube GM advice as references. Adapt techniques, not scripts; change rules only with Kerb's approval. The studies draw on selected episodes, transcripts and creator interviews; examples are qualitative, not estimates of what every table wants.

| Technique to study | Mechanism in this design | Status |
| --- | --- | --- |
| Distinct NPC agendas and voices | Wants, fears, boundaries, knowledge gates and direct replies; change the price, access, disclosure or deal, not just the mood | [Critical Role 2 study][cr2] T5–T6; [Dimension 20 study][d20-study] §7; [Ginny Di study][ginny] §4 |
| Player-driven spotlight | Named handoffs, pass option, elective backstory hooks, and a player can describe the finish without changing it | [Critical Role 2 study][cr2] T9–T11, T16; [Dimension 20 study][d20-study] §5; [Ginny Di study][ginny] §8 |
| Consequences that stick | Call the check as soon as intent is clear; the roll pays out an authored discovery, costs time or changes the world | [Critical Role 2 study][cr2] T1–T4; [Dimension 20 study][d20-study] §3; [Ginny Di study][ginny] §2 |
| A small reward for taking a real risk | A failed check can earn Inspiración for a later roll without cancelling the setback; a natural 20 passes any legal check by default | [Dimension 20 study][d20-study] §3, adapted with Kerb's approval |
| Set pieces with escalating stakes | Seed changing arena, NPC wants and visible boss threats, not a forced sequence | [Dimension 20 study][d20-study] §§2, 6 |
| Recurring NPCs and callbacks | Stable NPC and fact IDs, past disclosures and promises in scene context; start minor contacts with a small canon card | [Dimension 20 study][d20-study] §2; [Ginny Di study][ginny] smaller techniques (minor contacts: **lower confidence**, index/comments only) |
| Improvisation that rewards player ideas | Source-preserving stunts, clarify intent when needed, and reply “yes” or “no” with a consequence or legal alternative | [Dimension 20 study][d20-study] §4; [Critical Role 2 study][cr2] T13; [Ginny Di study][ginny] §1 |
| Frame the scene and leave when its question is answered | Canon recap, a short sensory opening, then compress only agreed travel or time without choices | [Critical Role 2 study][cr2] T11–T12, T15; [Dimension 20 study][d20-study] §1 |
| Combat and OOC clarity | Engine result, one image, one next-actor handoff; short non-consuming rules answers | [Critical Role 2 study][cr2] T7–T9, T14; [Dimension 20 study][d20-study] §§5–6 |
| Negotiation and costed choices | NPC motivations and red lines define offers; a setback can surface a new bargain, not erase a roll | [Ginny Di study][ginny] §§4–5 |
| Changing combat terrain | Authored triggers, visible warnings and counterplay; no live HP manipulation | [Ginny Di study][ginny] §6 (**lower confidence**, two supporting videos summary-only) |
| Presence without revealing the answer | Plain OOC numbers when visible, short in-fiction consequences, no leakage of hidden checks or information | [Ginny Di study][ginny] §7 (theater-of-the-mind extension: **lower confidence**, Patreon post/comments only) |
| Offer hooks, never force them | Prepared scenes are affordances; prune stale objectives and let players solve an obstacle sideways | [Puffin Forest study][puffin] §§1–3 (retold stories, paraphrased) |
| Put a deal and a payoff on the table | Telegraph threats before the roll; author parley, loss bargains and aftermaths with consequences that stick | [Puffin Forest study][puffin] §§1, 4 (retold stories, paraphrased) |
| Open on a change and two leads | Frame an actionable choice immediately; let the same mystery give players different roles | [Reddit/YouTube study][adjacent], techniques 1–3 and 10 (High Rollers, NADDPOD, Glass Cannon and archived r/DMAcademy) |
| Give the fact more than one way into play | Author stable clues independently of their delivery; preserve prerequisites and different risks for each approach | [Reddit/YouTube study][adjacent], techniques 4–5 and 7 (Colville, Sly Flourish and The Adventure Zone) |
| Make a cue actionable and show what changed | State source, timing and visible target of a threat; connect the resolution to that cue; use fresh imagery only when it helps | [Reddit/YouTube study][adjacent], techniques 8–12 (published transcript sources and archived r/AIDungeon feedback; the latter is anecdotal, not a proven fix) |

## Why the current loop misses

Sources: [scenario playtest][scenario], [player behavior playtest][behavior], [first stress run][stress1], [second stress run][stress2]. The old runs document specific failures, not a prediction of today's model quality.

- At Bóveda de Raíces, three real check passes (s24, s25, s28) yielded no usable result; the `check_resolved` outcome in `packages/engine/src/rulesets/d20/checks.ts` doesn't change the door. In the peace scenario the DM declared the vigía (s10) and invited questions, but no reply changed the player's options.
- In tactics T32–34 a spent potion was rejected, then the same declared use became an improvised revival with no item or MP spent (s150–151). `packages/engine/src/rulesets/d20/presets.ts` prices the selected effect, not its provenance. A legal-looking proposal can still be the wrong mechanic.
- No story beat in 72 turns across four non-aggressive groups. By contrast, the focused rematch won by T11 with an intelligible payoff and canonically hostile Druidas. Don't take away the parts of combat that worked: visible rolls, knockdowns, healing and the payoff after victory.
- `campaigns/canon-demo/campaign.json` already draws a weighted name for the southern slot. Both draws have the same position, exits, Queen and terminal portal; the package has no puzzle. Repeated damp-earth imagery (7 of 8 combat recaps in the Mac playtest) compounded the sameness; #60 addressed that symptom, not the lack of different things to discover.
- Stress tests preserved replayable canon while losing acknowledged work on an interrupted resolution or locking the table on a provider error. Missing peers could hold a round for ~94 s with no useful feedback. Valid canon and a recoverable turn are different requirements.

## 1. Collect → Plan → Adjudicate → Commit → Narrate

| Stage | Contract |
| --- | --- |
| Collect | Authenticate the seat and accept a typed envelope: `action`, `roll`, `query` or `ready`. Acknowledge an action only once the text and intent key are durable. Keep the deadline and eligible seats visible. |
| Plan | Brain sees the relevant scene and sheet projection and maps each action into a typed `TurnPlan`; it cannot call mutation tools mid-plan. Persist the selected plan for retry. |
| Adjudicate | Engine validates source, actor, timing, target, position, costs and stakes. A pending roll suspends its plan step. Resolve shared actions in a stable order and pair help with the intended action. |
| Commit | Append validated effects and per-intent outcomes under stable IDs. Revise nothing already committed. Once the turn completes, seal its event range and projection cursor. |
| Narrate | Assemble a `SceneOutcome` from that sealed result. Narration is read-only; only validated delivery records are written back. |

`TurnPlan` records ordered intents per player, one primary action and only player-authorized fallbacks. Closed catalog: `attack`, `skill`, `item`, `stunt`, `move_local`, `travel`, `check`, `talk`, `help`, `flee`, `interact`, `query`, `defend`, `rest`. Carry supporting text spans and canonical references, never model-supplied damage or resource deltas. An invalid candidate can fall back before spending; a legal action that fails its roll has already spent its action. Movement uses the existing one-move combat allowance; it isn't permission to swap the primary attack.

Example: “Retrocedo y tiro Proyectil arcano; si no tengo maná, esquivo.” Validate the step and then spell range at the new position. With no MP, try the authorized dodge. With MP and a missed spell, don't dodge afterward. If an extra unauthorised attack was requested, report the one-action limit rather than silently dropping it or substituting it for the spell. On genuine ambiguity, ask for clarification without burning an action, subject to the table deadline.

Queries (current PV/MP, known skills, rules, ranges) route to a read-only projection, including outside the asker's combat turn. Query-only traffic never posts, resets or consumes an action. Answer in plain Spanish table talk using only information visible to that seat: no hidden NPC knowledge or HP the table isn't entitled to see. Mixed questions and actions split; the question does not swallow the action. A roll reply carries the pending roll ID and uses the same validation and feedback in exploration and combat. For manual rolls, state the die, accepted input and who applies the modifier; a malformed reply leaves the same roll pending.

Rejections carry a typed reason and legal alternatives at the relevant projection cursor. Tell the obstacle and give an actionable option in-world; show the rules explanation separately when useful. Don't replace player consent with a legal suggestion.

The write boundary changes in `packages/dm-agent/src/index.ts`: replace the loop that decides and calls the next tool after seeing a tool result. Move action legality out of the adapter in `packages/dm-agent/src/d20.ts` and into the engine, not into a longer prompt. Replan only on explicit clarification or fresh player input, not to seek a second price or roll on the same action.

Minimum plan contract:

- Input: run, turn, seat, sequence, and the submitted text.
- Intent: kind, actor, target or destination, source, and a span of the input.
- Dependencies: which earlier steps must apply; which rejection can trigger each authorized fallback.
- Result: applied, rejected, not chosen, or awaiting roll, with adjudicated IDs and any actionable alternatives.

Concurrent intent conflicts are resolved against the latest committed step. If two players try to open one chest, share a legitimate coordinated attempt or record the second action as redundant after the first opens it; never grant two rewards.

## 2. Action legality: stunts, range and scope

- Replace free-form `improvise` with `stunt` for new runs. A proposal cites a source the actor can use: owned skill/item, reachable scene Feature or environment affordance. Engine policy defines what that source permits, its costs, timing, range and effect-tier ceilings. Rephrasing a skill/item neither grants ownership nor discounts its cost; choosing a higher DC doesn't waive it.
- Don't allow heal/revive, condition removal or resource gain from a stunt unless its validated source explicitly permits that operation. A torch can illuminate a crack, not heal a hero. Environment effects are bounded (e.g. interact with an authenticated loose chandelier); damage and conditions, including boss stun, obey source/balance caps. Reject invented or unsupported sources before rolling.
- Derive permitted range from weapon, skill, monster stat block or Feature; never accept range or a ranged exemption merely because the model proposes it. Apply engagement and zone rules after any accepted local movement.
- `move_local` changes position within a scene (or zones/engagements in combat); `travel` traverses a connected map edge outside combat. Circling the Bóveda never implies the party travels north. No silent group movement or party split based on one ambiguous sentence.
- **Huir (`flee`) is on by default for new redesign runs.** Declare the action toward a reachable connected scene exit or map edge, not a zone step. An invalid or blocked exit is rejected before spending or rolling. A boss may block escape only with an authored and telegraphed stat-block restriction.
- If no enemy is engaged with the hero, spend the action and leave combat that turn without a roll. Otherwise resolve an AGI check against the DEF of the highest-AGI engaged enemy (ties: initiative order, then stable ID); Ayuda applies. Success spends the action, removes that hero from initiative and engagements, and positions them at the declared exit. Failure spends the action, leaves the hero engaged, and gives the selected enemy one immediate free attack against that hero under normal attack legality and dice; no substitute attacker.
- Retreat is resolved hero by hero (each engaged hero rolls); don't move the party on the first success. The scene handles regrouping. When all heroes have escaped, commit `combat_fled`: no XP or loot, enemies retain their state, and the Director may advance an authored clock or apply pursuit pressure. Reuse existing check and roll events and commit escape or failure with its consequences under stable IDs; replay never rolls again.
- Pass a validated `helpedBy` into any check, with plausible participation and shared consequences. Ayuda grants Ventaja once; a present ally is not automatically helping, and `checks.ts` retains the existing cancellation rules.

## 3. Scene state and dialogue

A scene is the playable slice of a location, not a beat label. Its state projects from events and includes:

| State | Examples |
| --- | --- |
| Features | Door locked → forced → open; tile hidden → found. A spent chest stays spent. |
| NPCs | Want, fear, boundary, voice register, disposition, scoped memory, and knowledge/secrets with explicit reveal conditions. Present NPCs can respond, refuse or make a demand. |
| Clocks | Authored tracks such as “La Reina se entera” 0/4, with visible consequences when filled. Hidden clocks get legible signals, not leaked counters. |
| Pressure and spotlight | Eligible world moves, time since real progress, seen cues, who acted and who has been invited. |

Add versioned events and reducers for `feature_transitioned`, `clue_revealed`, `npc_disposition_changed`, `npc_utterance` (gist + disclosures) and `clock_advanced`. Also track session scene entry/exit and consequence provenance. Projection is the source of memory after reconnect or restart, not a process-local prose buffer.

For direct talk, the brain proposes a response, refusal, or stakes-bound check. It chooses from the NPC's available knowledge and agenda; the engine verifies reveal gates, known facts, target, recipients and any material promise/disposition change, then commits the gist and disclosures. The narrator voices that result without inventing a promise or another clue. Free banter can be color; once it bears on what a player knows or can do, commit it before speaking. A refusal should close a question, not ask the table to wait forever.

Store each clue as a stable authored fact with one or more validated discovery routes. A player may learn what the slab does by inspecting the seam, tripping it or asking an informed witness. The mechanism doesn't move, and the routes carry different costs or risks. Attribute rumors to their source so they can disagree without changing the underlying fact.

Answer in a short line in the NPC's voice when they can speak, or give a legible in-world reason when they can't. Use different wants and registers rather than caricature or copied performer voices. On success commit the change in the deal (e.g. a discount, price of access or name in a clue). For a later callback, quote or paraphrase only what the current audience knows.

Model an important negotiation as a small authored conversation state: what terms the NPC will consider, what arguments matter, and when they'll walk away. Track revealed motives, offers and patience only where they change play. A strong speech or high roll doesn't grant mind control or make a red line disappear. Start minor contacts with an identity, a want and a way to answer; flesh them out with validated facts if they recur.

Offer a villain's terms and stakes before combat when their agenda permits it; a parley can itself be the climax. A losing party can propose surrender if the opposition is willing to negotiate. Use an authored offer with a specific cost and canon obligation, not an invented revive, retroactive victory or guarantee of mercy. It must resolve while there is still a decision to make, not reopen a finished encounter.

## 4. Checks with stakes, not checks for everything

Every check binds a canonical target (Feature, NPC, clue, clock or rules-owned contest), difficulty source, and permissible success/failure transitions before dice. Engine validates that those outcomes are possible. Success applies its transition; failure makes something happen (cost, clock tick or complication), not necessarily granting success. Natural 1/20 adds an explicit authorized complication/bonus, not an unrendered boolean. Preserve engine-owned die math and the chosen roll source.

**Natural 20 always passes a legal check by default**, including stakes-bound checks. This preserves the baseline in [rules.md](rules.md) and `packages/engine/src/rulesets/d20/checks.ts:resolveCheck`: a kept natural 20 applies the success transition regardless of the total and renders its authorized bonus. It never makes an impossible action rollable. If a package/table opts out, use the normal total-versus-DC test on a natural 20; that toggle does not change attack crits or natural-1 behavior.

**Inspiración is on by default.** A hero earns one token when their check with real stakes fails; trivial, rejected and repeated attempts at the same unchanged intent never award one. Start with a cap of one held token per hero; simulate a cap of two before tuning. Spend a token before rolling to grant Ventaja on a later check or attack, subject to normal cancellation and non-stacking. The failed check still applies its stated consequence.

Expose the balance on the sheet. Commit `token_granted` or `token_spent` keyed by action ID, atomically with the failed result or the acceptance of the later roll's spend. A rejected action doesn't spend a token; a retry or reconnect never grants or spends twice. Resolve both package/table toggles at run creation and pin them with the ruleset; defaults apply to new runs only.

If there's no uncertain, consequential outcome, don't roll: tie luminous moss to a staff, or explain why it can't be done with what they have. If a check discovers the tile, mark it found; if forcing the door succeeds, change its state or yield the specified usable alternate route. Don't present a successful check as “still unconfirmed.” No reroll of the same unchanged attempt just to fish for a result.

When intent is clear, call the check directly: stat/skill, why, stakes, and the DC when visible to the player. If intent is unclear, ask one question distinguishing concrete readings; don't ask permission to roll again for an action already declared. Render the visible math after resolution. An authored partial clue may be a failure consequence or intermediate transition, not a new global degree-of-success rule.

Use transition references, not arbitrary effect payloads, for check stakes. Package constraints and engine rules determine the eligible edges; the plan selects a legal attempt and the engine applies the chosen edge and emits its outcome in the same atomic step.

An authored failure branch can expose a new bargain: “La puerta no cede; la vigía puede abrir el paso de servicio si dejás el farol como garantía.” Record the failure first and quote the cost before acceptance. Treat it as a separate choice with explicit consent, not a retroactive success, automatic cost, extra combat action or hidden change to the DC.

### Worked example: three ways into Bóveda de Raíces

This is an illustrative kit fixture, not a new rules decision or an account of the playtest.

1. The vigía needs proof the party won't open the breach. An honest offer to bring back the missing scout can make her helpful and reveal a safe way around the tile; a threat can close that offer while revealing she fears the sluice.
2. Investigating the threshold can find the tile. Record eligible Ayuda before the roll. A failure can dislodge gravel and tick the alarm, leaving the clue available from the vigía. If the tile is found, the table can spend time disabling it or choose a different route.
3. Force the gate as a noisy approach. Success opens it and advances the alarm; failure brings a guard to investigate, changing the scene without declaring a hero attack. A fight can gain access; it isn't the only way in.

Show the result and a changed decision: “La baldosa cede; queda al descubierto el pasador. Pueden aflojarlo o llamar a la vigía.” Render only the result and options the projection supports. On returning, the conversation and gateway state should still be true.

## 5. Director: world motion without railroading

Per scene, after K eligible completed turns without a progress event, the engine draws once from eligible authored pressure moves. Start with K=2 engaged exploration turns in the pilot, configurable in the package. Define progress by actual transitions (discovery, route unlocked, goal step, consequential agreement), not by prose, rolling a die or merely restarting a scene. Timers, peeking at status and retries do not simulate fictional turns.

A pressure move might bring the vigía out, open a route, intensify a warning or advance “La Reina se entera.” Filled clocks trigger authored beats (e.g. the Queen comes to confront the party); they don't require the players to fight or fabricate a hero's choice. Cap moves per turn, prevent repetitions and communicate changing risks before they become a punishment when possible. Record the trigger and RNG draw; replay never recontacts a model for pressure.

An above-rank threat gets an observable tell and a legible chance to disengage or parley when the situation permits. Tell players why an encounter matters. Don't force an escort NPC into the party or read past a scene the party has already left. React to the world they changed, not the scene the kit writer expected.

Require at least three meaningful paths per objective: combat, social, and investigation or stealth. Package lint checks typed routes, prerequisites, reachable resolution/fail-forward and at least three materially different paths, not three labels for one combat dependency. Scenario tests prove those paths can actually be played.

Track spotlight opportunities in projection. The director invites quieter players and supports passing; it never puts words in a hero's mouth or changes initiative. Give capable players room to build on each other's actions without consuming their choices.

Use an optional hook a player shares about their character to pick a relevant invitation or callback, within the kit's tone and canon. A hook is a way to offer attention, not a requirement to disclose personal history or a license to invent the hero's feelings. A timeout gets an honest table notice, not a fictional action attributed to the absent player.

Frame each scene in a few sentences: where the heroes are, what recently changed, and two actionable leads when the scene supports them. Someone can follow the cry at the bridge, ask the vigía about the bell, or do neither. Let one shared problem offer complementary roles instead of making everyone watch one hero solve it. Once the scene's question is answered or the players choose to leave, offer a cut. Compress uneventful travel only after the players choose the route; record traversed edges and elapsed time and stop before a decision or consequential encounter. At session open/resume recap the active goal, most relevant prior choice and unresolved thread from visible canon.

## 6. Seeded adventure kits

Package schema v2 adds compatible pools for location/route topology, NPC archetypes and agendas, objectives, complications, twists, boss motives/tactics and regional sensory palettes. Compose from typed constraints, not a live model's world rewrite. At run start draw with engine RNG and atomically commit `world_generated` with selected stable IDs, resolved topology and draw references. A seed plus package hash and runtime version reproduces the initial world; reload uses the committed world, never a new draw.

Example: the southern dungeon stays south. One run makes the sluice the safest entrance if the vigía trusts the group; another starts with a flooded sluice, a nervous courier and evidence the Queen is trying to contain the breach. The same hero rules apply, but the best route, alliance and objective can differ. Neither seed may invalidate all noncombat paths.

A player-introduced fact that becomes durable goes through `declare_fact` with author/source, scene provenance and palette/continuity bounds. It must not overwrite authored facts, grant a resource, resurrect the dead or break content limits. Let characters suggest useful color and hooks without making their assertion an automatic outcome.

The kit author supplies affordances, not a script:

| Material to author | What the table can do with it |
| --- | --- |
| Scene question, sensory frame and exits | Tell where they are, choose how to engage, and know where they can go. |
| NPC wants, fears and offers | Make a deal, refuse it, learn something or change the relationship. |
| Discoveries and consequences | Follow leads, use items or terrain, and find a new option after a setback. |
| Pressure and boss phase cues | Notice the threat rising early enough to respond to it. |

Bound generation and validate the result before opening seats. A contradictory or unsatisfiable combination is a generation error with reproducible diagnostics, not a reason to ask the brain to improvise a missing route.

## 7. Outcome-grounded narration

`SceneOutcome` includes committed events in order, utterances, revealed clues with audience scope, scene transitions, typed rejections/alternatives and an invitation when appropriate. Add only relevant scene palette and projected recent imagery; the narrator receives no mutation tools. Do not send secret state to an output channel that cannot reveal it.

Anchor each material claim to an outcome ID or visible canon reference. Render exact dice/effect numbers from engine data and present each outcome once. Keep separate expressive lines for grounded sensory detail, voice and callbacks. Record delivered motif IDs in the log, so reconnect doesn't reset imagery. An outcome check verifies references, coverage, order, visibility and supported propositions; references alone are not proof of the claim. Constrain material rendering to approved values/templates if free prose cannot be checked reliably.

One repair attempt against the same outcome, then render a deterministic recap with concrete choices. Never rerun mechanics to fix a draft. Remove the legacy `guard.ts`, `travel-guard.ts`, `combat-guard.ts` and `ambience.ts` paths only after parity on current fixtures; keep any still-used rendering concern at its proper boundary.

In combat, render each strike's visible number and consequence once, in order, with at most a brief weapon- and target-specific line. Announce a lost boss action as clearly as a hit. Give authored bosses a want, a register and distinct telegraphs tied to their real abilities. The table, not the narrator, emits one handoff with the current player and who is on deck; never prompt players to control the boss or invent another turn after the ending.

A set piece can evolve at an authored threshold: water rises, a visible support breaks, or help arrives with warning and counterplay. For an impending threat, say who or what is threatened, by what, and when it will resolve, at the precision the party can legitimately know. Then say what their response changed, even if it prevented the hit entirely. No silently adjusted HP, hidden rerolls, or retroactive stat changes to rescue the pacing. Keep unseen checks and discoveries out of seat-facing results.

After a decisive outcome, offer the acting player a short, skippable “¿Cómo lo querés hacer?” or “¿Qué se te cruza por la cabeza?” Only ask for color or an emotion the player chooses to share; this never changes the settled mechanics or blocks the ending. Keep simultaneous hidden choices for a later authored set piece with consent, clear stakes and recipient-scoped storage, not a default collection mode.

Close with what changed in the room, a character's reaction if it matters, and the concrete payoff or cost (including XP, items, obligations and faction changes when recorded). Use a fresh detail to show a change or locate a threat; omit atmosphere if there's nothing new. An epilogue can call out each hero's visible consequences or open threads. Do not repeat a prepared speech after the players leave, use the epilogue to reverse a death or erase a bargain, or prompt another turn after the run ends.

## 8. Durable, private table

Stable command IDs identify accepted intent, plan step and rules continuation. A repeat with identical input returns the recorded outcome; an ID collision with different input rejects. Update the command receipt and canonical batch in one transaction. Use a durable turn journal (`collected`, `planned`, `committed`, `narrated`, with per-step receipts and pending rolls). Complete the journal row and publish each stable recap cursor before sending it to the browser. Replay and retries do not call providers for closed steps.

Record `action_accepted` in the event log before acknowledging a player's submission, with a stable action ID, turn, seat and durable input reference. Seal each accepted action with one `action_resolved` or `action_rejected` keyed by that action ID, in the same transaction as the corresponding canon effects. A pending roll is not a completion. If an action spans multiple committed steps, record each step receipt atomically with its effects and seal the action with the final step. Dedupe completion by action ID and intermediate effects by command ID; a retry reads the stored result instead of applying an effect again.

An idempotent recorder makes the duplicate check and the write against the same canon head. Stable step IDs, input digests and expected cursors prevent a second resolver from treating the same acknowledgement as fresh work. Exactly-once applies to accepted canon effects, not to external model requests: a crash may regenerate an unpersisted plan or draft without repeating any committed effect.

| Interruption | Recovery |
| --- | --- |
| Accepted input, before plan | Resume from collected; same eligibility and deadline. |
| Planned / awaiting roll | Resume from immutable plan and pending roll ID. Don't ask for a second roll if the first was accepted. |
| Some actions or steps committed | Reconstruct the worklist from accepted action IDs minus terminal action IDs. Within each outstanding action, skip recorded command IDs and finish only its unfinished steps, in stored order. |
| Mechanics sealed, provider fails | Expose a retryable narration stage; use the same outcome or deterministic fallback. |
| Recap published, response lost | Replay the recorded recap/cursor; don't duplicate text or re-execute. |

Provider errors don't end a game. Retry on the same journal with user-visible phase and retry action, not a silent new turn. The current SQLite canon and hosted checkpoint are separate writes in `packages/dm-agent/src/multiplayer.ts` and `packages/engine/src/sqlite.ts`; #71 handles the no-commit resolving case. #70 adds provider retry, but after partial resolution it continues from canon and can drop accepted actions not yet processed. The per-action log closes that gap; neither canon sequence nor a turn-wide stage alone identifies outstanding actions.

Use seat tokens for identity and NFC-normalized name comparison (retaining existing case-insensitive uniqueness); naming never grants access. Offer an authenticated, short-lived/one-time seat recovery link for a fresh tab. No credentials in traces; keep protected invitations, logs and transcripts private. Show confirmed submissions, presence/readiness, deadline, explicit exploration timeout/absent-seat notices, and deterministic reconnect delivery. Release finished tables' SQLite handles after flushing, with read-only summary/replay available on demand. Hosts can explicitly close abandoned lobbies without deleting canon.

## 9. Versioning and cutover

- Pin the immutable package hash and runtime/ruleset version in new `run_started` events, and resolve a pinned package on restore. Current `packages/dm-agent/src/text-session.ts` loads the checked-in demo and overwrites its ruleset ref; restore must not apply today's package or mechanics to old canon.
- Preserve old event schemas, historical RNGs and reducers as read-only replay adapters, with fixtures from existing canon-demo games. Legacy checkpoints may opt out of live continuation on cutover but retain playable-history viewing and replay; never migrate by rewriting events or pretending acknowledged work executed. Keep legacy play available until the v2 pilot clears parity and announce the cutoff before archiving old live runs.
- Convert canon-demo into a v2 kit: ≥3 routes, about four recurring NPCs with agendas, two clocks, multiple palettes and a Bóveda Feature puzzle; multiple objectives and resolutions that don't all require killing the Queen. Keep the original package pinned for replay. Golden cases: the southern dungeon stays in place for the run; killing the Queen still makes the Druidas hostile.
- Roll out behind a new-run selector until v2 passes replay, acceptance, privacy and cost gates. Remove legacy active code after parity; preserve historical adapters. No public deployment or new data collection is part of the cutover.

## 10. Evaluation and release gates

Extend `sim/` from scripted/solo sweeps to persona tables (aggressive, cautious, social, chaotic, beginners). Give them only the opening and their visible state, not the story plan. Score consistency, rules legality, narration accuracy, UX, fun/comfort, speed and clarity. Measure table wait separately from processing, first useful response and full turn completion; log costs and retry thresholds. Deterministic fixtures and stub providers take the heavy matrix; medium-or-higher brain and medium narrator on real runs, reserve budget across runs and stop before the $20 cap.

| Gate | Test |
| --- | --- |
| Pace and agency | 4/4 non-aggressive tables reach a meaningful beat by turn 12; replay shows actual progress without a forced player decision. Include a peaceful path and a cautious recovery after failure. |
| Rules and causality | 0 free-resource effects; 0 passed checks without their committed transition. Replay range, Ayuda, actor order and result ownership, not just text. |
| Replay and delivery | 100% projection and dice equality; inject crash/provider failure at every boundary, including after a partial commit and after publishing a recap. No duplicate effects or lost acknowledged work. Old logs replay unchanged. |
| Uniqueness | Compare opening decision graphs across fixed seeds: topology and viable routes, sources of help/opposition, objective/outcomes and boss behavior. Ignore names, prose, RNG rolls and cosmetic differences. Include a seed pair with different viable routes and a distinct objective or alliance, and verify those differences in play; same seed and pinned inputs match exactly. |
| Immersion and comfort | Sample transcripts for intelligible NPC replies, remembered choices, varied relevant imagery, spotlight without pressure, accurate rolls and actionable setbacks. Check with persona debriefs and a private human pilot, not the narrator grading itself. |
| Actual-play comparison | For every final game transcript, ask “How would Critical Role have played this?” Compare each key scene side by side with a plausible CR2-style handling grounded in the [Critical Role 2 study][cr2]: NPC voice and agenda, roll calls and their payoffs, spotlight, callbacks, and pace. Record gaps as findings with a transcript reference and the missed opportunity. Compare techniques under the same rules and state; don't imitate performers or assume the cast's choices. |

Actual-play exercises: interview a reluctant NPC, resolve an accepted negotiation into a changed term, play an alarm-driven set piece, and return to an NPC after a long detour. In each, check whether players can tell what changed and choose what happens next without knowing the authored solution. Rehearse a quiet player passing a spotlight and an optional finish while the rest of the table remains informed.

Add an authored bargain fixture: the player declines a cost and keeps control, then in a separate run accepts and sees the named price recorded exactly once. A boss-phase fixture proves players get a warning, an opportunity to react and a changed arena without a hidden HP edit.

Add persona prompts that depart from the intended solution: poke an ominous Feature, bypass a door with a real source, threaten a contact, panic, joke, ask for XP or try to surrender. Verify the table responds to what they did, preserves facts and consent, and says what the attempt cost or changed. Treat [Puffin Forest][puffin] as evidence about memorable table outcomes, not about unedited turn timing.

Start the private pilot with a pacifist table and a beginner table before tuning voice or expanding the kit. Exercise an alarm without combat, an accessible clue with multiple discovery routes, a quick rules question during a telegraphed threat, and a terminal aftermath with no extra prompt. Check each result against replay.

Repository commands for future implementation: `pnpm test`, `pnpm replay`, `pnpm replay:fight` (Node 22); put focused regressions in the existing package/sim test suites. Voice metrics remain separate from measured text latency.

## Implementation pieces (one PR each)

Parallelize by the contracts below, not by stacking unrelated diffs. Define journal/receipt, scene projection, public envelope, and outcome adapter seams before integrating. Wave numbers indicate earliest integration; stubbed implementation and fixture preparation can start sooner.

| # | Wave | PR-sized piece | Depends on | Failing behavior addressed / acceptance |
| --- | --- | --- | --- | --- |
| 1 | W1 | Package schema v2 and linter | — | Reject unreachable scenes, missing alternative paths and invalid kit references. |
| 2 | W1 | Engine version pin and legacy readers | — | Pin package/runtime; old logs replay; define reducer registry. |
| 3 | W1 | Command IDs and turn journal | — | Deduplicate engine commands and persist turn stages and step receipts in SQLite; test stage recovery. |
| 4 | W2 | Durable per-action completion records | 2, 3 | Record accepted and terminal action IDs in canon. Inject a provider error after the first of several actions; retry/restart completes only outstanding actions with no duplicate effects. |
| 5 | W1 | Typed table protocol and seat lifecycle | — | Private API, NFC, reconnect, readiness/deadline/timeout, cleanup and lobby close; bridge old resolver until #14. |
| 6 | W2 | Scene, Feature, NPC and clock reducers | 1, 2 | Durable puzzle state, dispositions, clues, clocks and scene-local projections, including reachable exits. |
| 7 | W3 | Stakes-bound checks and Ayuda | 6 | Canonical outcomes for pass/fail/critical, no trivial rolls, validated help. |
| 8 | W3 | Action legality, sourced stunts and movement scopes | 2, 6 | Cost/range legality for source; local vs travel. Core preset authorization can start after 2; Feature sources and local movement need 6. |
| 9 | W3 | Huir escape resolution | 2, 6 | Use existing check/roll and attack rules with scene exits; test assisted, uncontested and failed escapes, independent hero exits, and replayable retreat without victory rewards. |
| 10 | W3 | Director pressure, clocks and spotlight | 6 | Scene progresses without waiting for a hostile declaration; seeded test clock, pause/decline controls. |
| 11 | W3 | Seeded run generation from kits | 1, 2, 6 | Pin selected world, reject deterministic invalid combinations; seed matrix. |
| 12 | W3 | Canonical NPC dialogue | 6 | Validate knowledge/reveal/refusal and commit utterance; can test via typed fixture before brain integration. |
| 13 | W2 | Query path from projection | 5 | Out-of-turn player-visible status, skills and rules; mixed input integration in #14. |
| 14 | W4 | Brain TurnPlan, closed catalog and runtime integration | 3, 4, 5, 7, 8, 9, 12, 13 | Ordered movement/action/fallback, budget and typed outcomes; wire journal, queries, dialogue and roll continuation. |
| 15 | W5 | Narrator on SceneOutcome | 12, 14 | Committed gameplay and dialogue only; reliable recap, distinct ambience and callback memory, narrator failure fallback. |
| 16 | W4 | Convert canon-demo into a v2 kit | 1, 10, 11 | Author against schema in W2; merge after seeded and director fixture proof. End-to-end verified with #14/#15. |
| 17 | W1 | Persona eval, structural diff, crash and cost harness | — | Start with the rubric, CR2 transcript comparison and deterministic fixtures; integrate stage, action and seed hooks after 3/4/11; run full evaluation on the converted kit. |
| 18 | W3 | Browser scene and sheet panels | 5, 6 | Show visible scene, clues, sheet and options only; no new authority or secret leakage. |
| 19 | W5 | Inspiración and pinned check options | 7, 14, 18 | Pin both defaults; verify natural 20 passes all legal checks when enabled. Exercise a qualifying miss, visible balance, later Ventaja, cap, and duplicate-safe replay; reject attempts to farm tokens. |
| 20 | W6 | Remove old live improvise and guard stack/v1 prompt | 15, 16, 17, 19; parity | Retire replaced code, retain replay adapters and private history; preserve applicable old regressions. |

Review runtime adoption in a private pilot before flipping the default. A PR merging a substrate is not proof that the player-visible replacement is complete.

## Finding coverage and bridge PRs

| High/Medium cluster | Evidence | Pieces |
| --- | --- | --- |
| Rules misuse and spatial scope | Free MP potion/revive/stuns, boss melee at Cerca, Huir swallowed, local circling travelled globally, missing Ventaja on Push s20 | 7, 8, 9, 14 |
| Checks and dialogue without outcomes | Bóveda success s24/25/28; vigía never answers; Queen forgets; moss over-rolled; natural-20 bonus not legible | 6, 7, 12, 15, 19 |
| Pacing | Puerta del Musgo “enter” loop; 0/4 non-aggressive tables reached a beat | 1, 6, 10, 11, 16, 17 |
| Protocol and legibility | Ignored meta/spells, swallowed extra action, wrong multi-action choice, unclear refusal, roll parser and auto/manual asymmetry, stun result omitted | 5, 7, 13, 14, 15, 18 |
| Table recovery and coordination | Lost accepted actions after partial resolution, provider dead end, rejoin/ready gaps and silent AFK, duplicate names, retained SQLite handles | 3, 4, 5, 17 |
| Repeated sensory imagery | Seven of eight Mac combat recaps reused damp-earth/moss imagery | 11, 15, 16 |

Keep bridge patches independently useful: #63 Ayuda, #64 local travel guard, #68 boss range, #72 waiting-table readiness and #73 roll feedback. Merged PR #65 explains why Huir is unavailable in the legacy runtime; piece #9 replaces that bridge for new runs. PR #70 adds provider retry; piece #4 completes recovery after partial action resolution. #71's restart fix and #66's medium defaults already landed at the research snapshot. Reuse their regression cases.

#57's prompt/table affordances can land now; scenes, director and browser projection (pieces #6/#10/#18) supersede the hand-written exploration context. #67's NPC-answer prompt gets replaced by canonical utterances (#12/#15). #69's successful-check language and hedge guard get replaced by a resolved transition and outcome narration (#7/#15). Do not duplicate these patches in the design implementation.

## Decisions for Kerb

**Converted kit content and tone.** Default: keep an original dark-fantasy gate, Rioplatense voseo and the southern-dungeon/hostile-Druidas canon regressions; add negotiation, investigation and rising pressure rather than another mandatory fight. Alternative: a lighter frontier mystery with the same engine and safety boundaries. Agree on tone and lines/veils before the private human pilot; use original content, not borrowed show or Solo Leveling IP.

[scenario]: https://kerbaras.devinenterprise.com/attachments/6572a430-9c0e-426d-9dfd-d661a8514426/scenario-report.md
[behavior]: https://kerbaras.devinenterprise.com/attachments/d74a0414-2e2b-422a-acfa-46b980c891b6/behavior-playtest-report.md
[stress1]: https://kerbaras.devinenterprise.com/attachments/a221dfbe-569d-40ab-97c2-6d5b47c958f4/report.md
[stress2]: https://kerbaras.devinenterprise.com/attachments/6c98abe9-5ad7-48a4-8c6c-465d46926cdb/report.md
[d20-study]: https://kerbaras.devinenterprise.com/attachments/6292a964-8727-4a77-b18e-7963deb091b1/dimension20-gm-techniques.md
[cr2]: https://kerbaras.devinenterprise.com/attachments/b204bbad-b6e5-4d5d-be9d-f03d7b10ca19/cr2-gm-techniques.md
[ginny]: https://kerbaras.devinenterprise.com/attachments/949b0639-bb1c-453e-8c96-031cea73afd8/ginny-di-techniques-for-astarion.md
[puffin]: https://kerbaras.devinenterprise.com/attachments/1dcb78da-e8c9-4956-a5bd-bbb21ba1ea93/puffin-forest-gm-lessons.md
[adjacent]: https://kerbaras.devinenterprise.com/attachments/0e31fc43-bd0d-418b-86f6-f106b9e129c8/reddit-youtube-gm-techniques.md
