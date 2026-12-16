# Astarion playtest evaluation

**live** · seed 42 · turn_limit · 6 completed round(s)
Seats: Kael (cautious), Sora (social), Lyra (beginner)
Models: brain: OpenAI gpt-6.2-sol medium; narrator: OpenAI gpt-6.1-terra medium; player: OpenAI gpt-6.1-terra medium; judge: OpenAI gpt-6.1-terra medium

## Scorecard (1–5)

| Category | Score | Evidence |
| --- | ---: | --- |
| consistency | 4 | The group stays at Encrucijada until it advances south, and Kael retains his mandoble. The Queen’s account of guarding the entrance without knowing what lies beyond remains consistent. The transcript tests only a small portion of the setting. (L1, L9, L14, L17, L21, L25) |
| narration | 2 | The first search is described as yielding no confirmed details despite the successful check in canon seq 10; tracks appear only after a second successful check. Later failures are reported accurately, but descriptions are sparse and the Queen’s voice is functional rather than distinctive; there are no sound cues. (L5, L9, L13, L17, L21, L25) |
| legality | 4 | The logged checks use correct bonuses, difficulty comparisons and non-stacking advantage for help. A second check repeats the successful search, but the supplied rules do not prohibit that reroll. Failed checks show no visible Inspiration balance; whether they had the real stakes required to earn a token is unclear. Combat and most other rules were not tested. (L5, L9, L13, L17, L25) |
| ux | 3 | The DM addresses individual declarations and preserves Kael’s nonthreatening stance. However, Sora’s first question goes unanswered, her failure to reach the door lacks an explanation, and the unprompted mention of attacking the Queen made Lyra uncomfortable. No roll totals or reasons for failed checks are communicated in the dialogue. (L3, L5, L7, L9, L18, L21, L24, L25) |
| fun | 3 | Cooperative investigation and meeting the Queen give the players choices and a social alternative; the debriefs describe both as engaging. Repeated inconclusive investigations and the initially unrevealed search result limit payoff and momentum. There is no explicit invitation to pass or ask rules questions. (L5, L9, L13, L17, L21, L25) |
| clarity | 3 | The tracks, arrival at the door and Queen’s purpose are eventually clear, and talking or examining the threshold are explicit options. The first successful search gives no actionable result, Sora’s inability to reach the door is unexplained, and after the threshold check the DM gives no concrete next options. (L5, L9, L13, L17, L21, L25) |
| speed | 2 | p95 processing 16.64 s |

## Crashes, stalls and dead ends

None detected. A turn limit is not a campaign ending.

Canon replay checked (16 events).

## Round timings (seconds)

First recap is the first published DM response after submission, excluding the next-actor handoff; it is a proxy, not a usefulness judgment.
Table wait includes simulated player generation. These are text timings, not voice latency.

| Turn | Table wait | Processing | First recap after submission | Full turn |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 2.77 | 10.68 | 10.67 | 13.45 |
| 2 | 2.34 | 14.88 | 14.87 | 17.23 |
| 3 | 2.23 | 8.57 | 8.56 | 10.80 |
| 4 | 2.48 | 16.64 | 16.63 | 19.12 |
| 5 | 2.47 | 13.75 | 13.75 | 16.22 |
| 6 | 1.50 | 7.36 | 7.35 | 8.86 |

## Spend (not a score)

Usage-based estimate: **$0.205171** · cap $9.000000 · unconfirmed reservations $0.000000 · 46 dispatched calls

- player: $0.025918 (21 calls)
- brain: $0.122041 (16 calls)
- narrator: $0.026740 (6 calls)
- judge: $0.030472 (3 calls)

## How would Critical Role campaign 2 have played this?

Technique reference: [CR2 study](https://kerbaras.devinenterprise.com/attachments/b204bbad-b6e5-4d5d-be9d-f03d7b10ca19/cr2-gm-techniques.md). Counterfactual handling, not reenactment or changes to canon.

2/2 scenes reviewed. Gap counts: spotlight 2, npcVoice 0, description 2, pacing 1, consequence 1.

### S1 · crossroads · opening · exploration (L1–L16)

| Technique | Observed | CR2-style handling | Finding |
| --- | --- | --- | --- |
| spotlight | Kael and Lyra's overlapping searches were combined, while Sora's question went unanswered and her approach to the door did not progress. | After resolving the search, offer Sora a named, skippable handoff: ask whether she wants to pursue her question or approach the door. Let Lyra confirm how she helps rather than assigning her a further action. | Gap: missed opportunity (L2, L3, L4, L5, L7, L9) |
| npcVoice | Sora asked the group about the dungeon, but no NPC appeared and the question remained unresolved. | There was no real NPC-voice opportunity. Address the question through the players' established knowledge or ask whether anyone wants to respond, without inventing an answer or an NPC. | not applicable (L3, L5) |
| description | The opening placed the dungeon south among trees; the later result revealed tracks in mud, but did little to clarify the party's position or what had changed. | Describe the tracks in the muddy southern path when revealed, then make clear that the party remains at the crossroads and has not reached the door. Keep the tracks' maker and direction unknown, and distinguish the check result from its fictional description. | Gap: missed opportunity (L1, L5, L9, L13) |
| pacing | The initial search had a clear intent, but its result was not narrated until the players asked again. After the failed identification, the group chose to advance. | Prompt the engine check once intent and stakes are clear and reveal the tracks promptly. Preserve both recorded search successes and the later failed identification, but avoid making players restate the search; once the tracks yield no further answer, frame their chosen cautious advance without assuming its outcome. | Gap: missed opportunity (L2, L4, L5, L6, L8, L9, L13, L14, L15, L16) |
| consequence | Two successful search checks led to tracks, though the first success was not paid out promptly. The later failed check left their maker and direction unknown. | Pay out the initial success with the established tracks immediately, retain the second success without inventing another discovery, and let the failed identification limit what the party knows as it decides whether to move on. Apply Inspiration only if that failure qualifies under the table's enabled rules and established stakes. | Gap: missed opportunity (L5, L9, L10, L11, L12, L13) |

### S2 · southern_dungeon · opening · exploration (L17–L25)

| Technique | Observed | CR2-style handling | Finding |
| --- | --- | --- | --- |
| spotlight | The GM invited group choices and followed the players’ questions and Lyra’s examination, but used general rather than named handoffs. | After resolving the answers and examination, offer a skippable handoff: “Lyra, the threshold remains uncertain. Kael, Sora, anything you want to do—or does the group want to move on?” | Gap: missed opportunity (L17, L18, L19, L20, L21, L24, L25) |
| npcVoice | The Druid Queen answers each question concretely, admits she has not crossed the door, and explains that she watches to warn travelers. | Retain her direct answers and emphasize her practical, warning-focused manner without implying knowledge she lacks. There is no earlier NPC contact to recall. | strength (L18, L19, L20, L21, L22, L23, L25) |
| description | The GM establishes the arrival and the Queen’s presence, but gives little spatial or sensory framing. The combat warning is presented alongside the fiction. | Open on the group at the door and Sora’s inability to hear what is beyond it; clarify the Queen’s position if established. Keep the attack warning separate from her dialogue, without placing an unconfirmed threat beyond the door. | Gap: missed opportunity (L17, L21, L25) |
| pacing | Sora’s listening and Lyra’s examination resolve after clear intentions, and the GM returns control after the Queen answers and the examination ends. | Retain those check points, using the engine and player tap. Briefly frame each check’s uncertainty beforehand, then move promptly to the choice once the answer is known. | strength (L17, L21, L24, L25) |
| consequence | Both checks fail: Sora cannot tell whether anyone is beyond the door, and Lyra cannot establish whether the threshold is magical or dangerous. The Queen also cannot tell them what lies beyond. | Keep those uncertainties in place and make the resulting choice explicit: continue talking or decide how to approach the threshold without that information. Do not add a complication or grant a successful discovery; apply Inspiration only if the run’s setting and eligibility support it. | strength (L17, L21, L24, L25) |

## Simulated player debriefs

- **Kael:** - **Engaging:** As cautious Kael, I liked investigating with Lyra and then approaching the door prepared but nonthreateningly (L2, L9, L14, L18). Meeting the Druid Queen offered another way to learn before entering (L17–L21).
- **Uncomfortable:** The first search gave no confirmed details, so we had to ask again (L5–L9). Even after finding tracks, we couldn’t learn their origin or direction, and the threshold check was inconclusive (L13, L25).
- **What changed and what next?** Mostly clear: we found tracks, reached the door, and learned the Queen was guarding it to warn visitors (L9, L17, L25). Talking to her or examining the threshold were explicit options (L21), but after both yielded limited information, the safest next step was less clear (L25).
- **Sora:** - Me enganchó encontrar a la Reina Druida y poder hablar con ella: respondió a mi saludo y explicó por qué vigilaba la entrada (L19, L21, L23, L25).
- Fue frustrante que mi primera pregunta quedara sin respuesta y que varios intentos de investigar no aclararan mucho (L3, L5, L11, L13).
- Sí entendí que encontramos huellas y luego llegamos a la puerta, donde estaba la Reina (L9, L17). Al final podía seguir hablando o revisar el umbral, aunque seguía sin saber qué había dentro ni si la entrada era segura (L21, L25).
- **Lyra:** - Me resultó entretenido investigar las huellas con el grupo y conocer a la Reina Druida (L9–L12, L17–L20).
- Como principiante, me frustró un poco que la primera revisión no aclarara nada y que luego tampoco pudiéramos interpretar las huellas (L5, L13). La mención de atacar a la Reina me resultó algo incómoda, aunque también se ofrecían opciones no violentas (L21).
- Sí entendí que encontramos huellas y después llegamos a la Puerta del Musgo (L9, L17). Pero no siempre sabía por qué una acción no daba resultado, como cuando Sora no alcanzó la puerta (L7, L9).
- Al final sabía que podíamos seguir hablando o revisar el umbral (L21), pero mi revisión no aclaró si había magia o peligro, así que no tenía muy claro cuál era el mejor paso siguiente (L24–L25).

## Transcript

- **L1** (turn 1, canon 9) **DM:** El grupo se reúne en Encrucijada. Hacia el sur, entre los árboles, se esconde un calabozo. ¿Qué hacen?
- **L2** (turn 1, canon 9) **Kael:** Examino el camino hacia el sur en busca de huellas o señales de peligro antes de que avancemos.
- **L3** (turn 1, canon 9) **Sora:** —¿Alguno sabe quién está en ese calabozo y por qué?
- **L4** (turn 1, canon 9) **Lyra:** ¿Puedo observar el camino hacia el sur para ver si hay algún peligro antes de avanzar?
- **L5** (turn 1, canon 10) **DM:** En Encrucijada, Kael examina con atención el camino hacia el sur, ayudado por Lyra. La revisión es minuciosa, aunque no hay detalles confirmados sobre huellas o peligros. Sora pregunta quién está en el calabozo y por qué, pero la respuesta queda sin aclarar. ¿Qué hacen?
- **L6** (turn 2, canon 10) **Kael:** ¿Qué señales de peligro o huellas distingo en el camino después de revisarlo con Lyra?
- **L7** (turn 2, canon 10) **Sora:** —Me acerco con sigilo a la Puerta del Musgo para escuchar si hay alguien del otro lado.
- **L8** (turn 2, canon 10) **Lyra:** ¿La revisión del camino reveló alguna huella o señal de peligro?
- **L9** (turn 2, canon 12) **DM:** Kael, con la ayuda de Lyra, distingue Huellas en el barro durante la revisión del camino. Sora no alcanza la puerta para escuchar qué hay del otro lado; el grupo sigue en Encrucijada. ¿Qué hacen?
- **L10** (turn 3, canon 12) **Kael:** Examino las huellas en el barro para determinar de qué son y en qué dirección van.
- **L11** (turn 3, canon 12) **Sora:** —Examino las huellas en el barro para intentar saber quién las dejó y hacia dónde iba.
- **L12** (turn 3, canon 12) **Lyra:** Me agacho para examinar las huellas en el barro y tratar de averiguar hacia dónde van.
- **L13** (turn 3, canon 13) **DM:** Kael examina Huellas en el barro junto a Sora y Lyra, pero no consiguen determinar quién o qué las dejó ni en qué dirección iba. ¿Qué hacen?
- **L14** (turn 4, canon 13) **Kael:** Avanzo con cautela hacia la Puerta del Musgo, al frente del grupo y con el mandoble preparado.
- **L15** (turn 4, canon 13) **Sora:** —Avanzo con sigilo hacia la Puerta del Musgo para escuchar si hay alguien del otro lado.
- **L16** (turn 4, canon 13) **Lyra:** —No podemos sacar mucho más de estas huellas. Propongo que avancemos juntos hacia la Puerta del Musgo, con cuidado.
- **L17** (turn 4, canon 15) **DM:** El grupo llega a Puerta del Musgo. Kael encabeza el avance con el mandoble preparado y Lyra acompaña al grupo hasta Puerta del Musgo, el calabozo del sur. Sora procura avanzar en silencio y escucha, pero no logra distinguir si hay alguien del otro lado. Reina Druida se encuentra en este lugar. ¿Qué hacen?
- **L18** (turn 5, canon 15) **Kael:** Mantengo el mandoble preparado sin apuntarlo hacia ella y le pregunto a la Reina Druida: «¿Sabés qué peligros nos esperan detrás de esta puerta?».
- **L19** (turn 5, canon 15) **Sora:** —Saludo a la Reina Druida: ¿qué te trae a la Puerta del Musgo?
- **L20** (turn 5, canon 15) **Lyra:** —Hola, ¿sos la Reina Druida? ¿Qué nos podés contar de este lugar?
- **L21** (turn 5, canon 15) **DM:** Kael mantiene el mandoble preparado sin apuntarle. Reina Druida le responde: «no sé qué peligros hay del otro lado. No crucé la puerta». Ante el saludo de Sora, dice: «vine a vigilar la entrada». Luego asiente a Lyra: «sí, soy yo. Esto es Puerta del Musgo, el calabozo del sur». Un ataque deliberado contra Reina Druida puede abrir el combate. ¿Quieren seguir hablando con ella o revisar el umbral?
- **L22** (turn 6, canon 15) **Kael:** —Reina, ¿por qué vigilás la entrada?
- **L23** (turn 6, canon 15) **Sora:** —¿Por qué vigilás la entrada, Reina Druida?
- **L24** (turn 6, canon 15) **Lyra:** Reviso el umbral con cuidado para ver si tiene alguna señal de magia o peligro.
- **L25** (turn 6, canon 16) **DM:** Ante la pregunta de Kael y Sora, Reina Druida responde: «para advertirles a quienes se acerquen. No hace falta saber qué hay adentro para decirles que no entren a ciegas». Lyra examina el umbral, pero no logra determinar si hay magia ni descartar un peligro. ¿Qué hace el grupo?
