# DM por texto · canon-demo

Con Node 22 y pnpm:

```sh
pnpm install --frozen-lockfile
pnpm dm play --log partida.sqlite --trace
pnpm dm replay --log partida.sqlite
```

Tanto `play` como `serve` usan por defecto Sol (`openai/gpt-6.1-sol`, razonamiento
`medium`, con `OPENROUTER_API_KEY`) como director y Terra (`gpt-6.1-terra`,
razonamiento `low`, con `OPENAI_API_KEY`) como narrador sin herramientas.
Para jugar con Gemini 3.1 Flash-Lite en ambos roles, usá `--provider gemini`
y `GEMINI_API_KEY`. Si indicás `--provider` o `--model`, el narrador usa el
mismo modelo que el director salvo que indiques `--narrator-model` o
`ASTARION_NARRATOR_MODEL`. `--model` sin proveedor selecciona un modelo Gemini;
`--narrator-provider` permite elegir otro proveedor para un narrador explícito.

`--seed` fija la semilla de un archivo nuevo. Reabrí el mismo archivo para
seguir jugando. El replay no llama al modelo y vuelve a calcular los resultados
d20 con la semilla y las acciones registradas. Compará su línea `[estado]` con la
que imprime el juego al salir para verificar la proyección completa. Los
archivos de la versión anterior (sin d20) siguen siendo reproducibles con
`replay`; para jugar con d20, usá un archivo nuevo.

Escribí una acción o pregunta por línea y `/salir` para terminar. `--trace` muestra
las herramientas, las consultas, los eventos aceptados y los motivos de rechazo.
Jugás como Ana, una guerrera de nivel 1 con mandoble y una poción de vida. No hace
falta crear una ficha. El modelo no puede escribir en SQLite: propone por
herramientas; el motor tira, valida y registra las acciones aceptadas. Las
consultas y los rechazos no son canon. Durante el combate, `[combate]` muestra
de quién es el turno, quién sigue, la iniciativa, los puntos de vida y las
zonas. Las líneas `[tirada]` muestran los dados, la DEF o CD cuando corresponde
y el resultado registrado. Si Ana cae a 0 puntos de
vida y no queda nadie en pie de su lado, la partida termina en derrota (no
significa que Ana haya muerto). El archivo se puede reproducir, pero para jugar
otra partida hay que usar un archivo nuevo.

## Prueba breve

En un archivo nuevo, probá:

1. «Busco el sendero al sur. Hago una prueba de supervivencia.»
2. «Voy al sur y entro al calabozo.»
3. «Desafío a la reina druida. Tirá iniciativa.»
4. En tu turno, acercate a cuerpo a cuerpo, atacá con el mandoble y cedé el turno.
   Si le toca a la reina, pedile al DM que resuelva su turno.
5. Si derrotás a la reina, preguntá cómo reaccionan los druidas. El motor
   registra su muerte y aplica la consecuencia de la campaña.

`/confirmar-muerte` es una intervención explícita del árbitro para probar una
muerte ya resuelta fuera de combate, no un atajo para derrotar a un adversario
en combate.

El guard verifica referencias a entidades declaradas, rechaza nombres sin
referencia y referencias a PNJ muertos, y pide correcciones sin herramientas.
No es una comprobación semántica de cada frase: las declaraciones solo admiten
un PNJ o detalle nuevo, con nombre y ubicación, sin posibilidad de reescribir
campos existentes. No incluye chat web, voz ni simulación de jugadores.

## Playtest multijugador por HTTP

```sh
pnpm dm serve --log playtest.jsonl --port 8787 --turn-timeout 90
curl http://127.0.0.1:8787/
```

La API escucha solo en loopback. Para jugar desde otras máquinas, el anfitrión
puede reenviarla por una red privada (por ejemplo, Tailscale Serve, no Funnel).
La guía en `GET /` muestra cómo crear una mesa de dos o tres jugadores, unirse
con nombre y clase, consultar la narración incremental y enviar acciones.
Para crear una mesa, enviá el token del anfitrión como `Authorization: Bearer`.
Podés fijarlo con `ASTARION_HOST_TOKEN`; si no, el servidor genera uno y solo
lo muestra en su consola al arrancar. Compartí el ID de la mesa, no ese token.
Cada jugador guarda su propio token.

Al consultar la mesa, `turnOrder.text` muestra el turno actual, quién sigue
y el orden de iniciativa, y `rollResults[].text` muestra las tiradas resueltas
con sus resultados. En cada consulta usá el último `rollCursor` como
`afterRoll` (inicialmente 0), además del cursor de narración `after`.

En exploración cada jugador propone una acción. Cuando todos enviaron la suya o
vence el plazo desde la primera acción, el DM resuelve las acciones recibidas
en una sola escena compartida. Si empieza un combate, la escena de exploración
se resuelve antes de fijar la iniciativa. En combate manda la iniciativa: el DM
dirige los monstruos y cede los turnos de jugadores que no enviaron una acción a
tiempo. La partida termina en un
hito terminal, cuando el grupo queda fuera de combate o si se agotan tantos
turnos de jugador consecutivos en combate como integrantes tiene la mesa.

Cada mesa guarda su canon en un archivo `<gameId>.sqlite`. Por defecto se
guardan en el directorio `<archivo-jsonl>.games` (en el ejemplo,
`playtest.jsonl.games/`); podés elegir otro con `--data-dir`. Mantené ese
directorio privado: también guarda los datos para reanudar las mesas. Al
reiniciar con el mismo directorio, siguen funcionando los IDs y tokens de
jugadores. Si se interrumpe una resolución, se conserva el canon ya escrito
sin volver a ejecutar las acciones de ese turno.
Solo un servidor puede usar el directorio a la vez.

```sh
pnpm dm replay --log "playtest.jsonl.games/${GAME}.sqlite"
```

El JSONL sigue siendo un registro separado de solicitudes, acciones y
narraciones; no registra cabeceras de autenticación.

Para reproducir por HTTP el combate, las recompensas, el descanso y el final
con la reina sin una clave de modelo:

```sh
pnpm build && ASTARION_HOSTED_TRACE=1 node --test --test-name-pattern='a hosted party' packages/dm-agent/dist/test/serve.test.js
```

La prueba usa el mismo `createGameServer` que `pnpm dm serve`, con un DM
determinista y un puerto local efímero. Muestra los pasos, las solicitudes
`curl` con credenciales ocultas y los campos relevantes del estado.

Para ver los turnos y las tiradas sin claves de modelo, corré la demostración
con semilla fija. `hosted` juega una mesa HTTP en loopback; `cli` ejecuta
`pnpm dm play` con el mismo director simulado:

```sh
pnpm build && node packages/dm-agent/test/roll-display-demo.mjs hosted && node packages/dm-agent/test/roll-display-demo.mjs cli
```
