# DM por texto · canon-demo

Con Node 22 y pnpm:

```sh
pnpm install --frozen-lockfile
pnpm dm play --log partida.sqlite --trace
pnpm dm replay --log partida.sqlite
```

`play`, `serve` y `host` usan por defecto Sol (`gpt-6.2-sol`, razonamiento
`medium`) como director y también como narrador sin herramientas. Ambos usan la
API oficial de OpenAI (Responses) con `OPENAI_API_KEY`. `host` pide el modo Fast de OpenAI (`service_tier: priority`)
para el director, el narrador y la revisión de prosa: los mismos modelos y el
mismo razonamiento responden entre dos y tres veces más rápido, al doble del
precio por token. `--service-tier default` vuelve al nivel estándar; `play` y
`serve` lo usan por defecto.
Al elegir OpenRouter explícitamente (por ejemplo, `--provider openrouter --model openai/gpt-6.2-sol`),
podés fijar una ruta sin fallback con `--openrouter-provider <ruta>` (por ejemplo,
`openai/ultrafast`) o `ASTARION_OPENROUTER_PROVIDER`. La variable solo se lee si
el director o el narrador usa OpenRouter; el flag requiere que uno de los dos
use OpenRouter.
Para jugar con Gemini 3.1 Flash-Lite en ambos roles, usá `--provider gemini`
y `GEMINI_API_KEY`. Si indicás `--provider` o `--model`, el narrador usa el
mismo modelo que el director salvo que indiques `--narrator-model` o
`ASTARION_NARRATOR_MODEL`. `--model` sin proveedor selecciona un modelo Gemini.
Un narrador explícito hereda el proveedor del director si no indicás
`--narrator-provider`. Si usabas un ID de OpenRouter para el narrador con el
director predeterminado, agregá `--narrator-provider openrouter` y configurá
`OPENROUTER_API_KEY`.

`--seed` fija la semilla de un archivo nuevo; sin `--seed`, cada archivo nuevo
usa una semilla al azar que queda registrada en el canon. `play` sigue en el
runtime anterior (runtime 1). Reabrí el mismo archivo para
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

## Observabilidad local con Langfuse

En el Mac del anfitrión, desde el checkout de Astarion, arrancá una mesa con:

```sh
pnpm dm host
```

Cada arranque sin `--log` crea un JSONL nuevo en `~/.local/state/astarion-demo/`
y guarda el canon en el directorio `<log>.games`. `host` y `serve` crean las
partidas nuevas en runtime 2 con el kit canon-demo v2 y una semilla nueva por
partida (registrada en el canon). `--seed n` fija la semilla y `--runtime 1`
vuelve al runtime anterior para las partidas nuevas. Las partidas guardadas
siguen en el runtime con el que empezaron y `pnpm dm replay` las reproduce sin
cambios. Para retomar un archivo
anterior, indicá `--log`. Podés indicar otro puerto con `--port`; el puerto
predeterminado sigue siendo 8787 en loopback.

Para un kit privado v2, definí `ASTARION_KIT_PATH=/ruta/absoluta/kit.private.json` antes de ejecutar `pnpm dm host` o `pnpm dm serve`; `--kit <ruta absoluta>` tiene prioridad.
Guardá el kit y los archivos SQLite de esas partidas fuera del repositorio: el canon incluye una copia del kit.

`host` lee las preferencias de modelos de `~/.astarion/host.env`, por ejemplo:

```dotenv
ASTARION_PROVIDER=openrouter
ASTARION_MODEL=openai/gpt-6.1-sol
ASTARION_REASONING_EFFORT=medium
ASTARION_OPENROUTER_PROVIDER=openai/ultrafast
ASTARION_NARRATOR_PROVIDER=openai
ASTARION_NARRATOR_MODEL=gpt-6.1-terra
ASTARION_NARRATOR_REASONING_EFFORT=medium
```

Los flags tienen prioridad sobre el entorno, y el entorno sobre el archivo.
Para cada rol se toma el modelo de las capas sin proveedor o cuyo proveedor
coincide con el elegido. El esfuerzo solo se hereda si el proveedor de esa capa
coincide; sin otro proveedor, el esfuerzo corresponde a OpenAI. Las claves de
los proveedores siguen viniendo del entorno (por ejemplo, `OPENROUTER_API_KEY`
y `OPENAI_API_KEY`); no las guardes en `host.env`.

Si no hay ninguna variable de conexión a Langfuse en el entorno, `host`
usa las claves `LANGFUSE_INIT_PROJECT_PUBLIC_KEY` y
`LANGFUSE_INIT_PROJECT_SECRET_KEY` de `~/.astarion/langfuse.env`, con
`http://127.0.0.1:3000`. Mantené ese archivo privado (modo `600`).
El arranque muestra los modelos, el archivo de preferencias, la ruta del
log y el destino de Langfuse sin imprimir las claves.

Langfuse es opcional y está desactivado por defecto. El stack de Docker Compose
expone solo la interfaz en `127.0.0.1:3000`; sus bases y colas no publican
puertos. Generá secretos para el stack la primera vez y guardalos en un gestor
de secretos (volvé a usar los mismos al reiniciarlo; no los guardes en Git):

```sh
for name in DB_PASSWORD SALT ENCRYPTION_KEY CLICKHOUSE_PASSWORD REDIS_PASSWORD MINIO_PASSWORD NEXTAUTH_SECRET; do
  export "LANGFUSE_${name}=$(openssl rand -hex 32)"
done
docker compose -f config/langfuse.compose.yml up -d
```

Abrí [Langfuse local](http://127.0.0.1:3000), creá un usuario, una organización y
un proyecto privado, y cargá sus claves de proyecto como `LANGFUSE_PUBLIC_KEY` y
`LANGFUSE_SECRET_KEY` en el entorno. Con las claves de los proveedores ya cargadas:

```sh
LANGFUSE_HOST=http://127.0.0.1:3000 pnpm dm play --log partida.sqlite
```

El mismo entorno funciona con `pnpm dm serve`. Si el DM y Langfuse comparten
una red privada de Docker Compose, usá el nombre de servicio sin puntos (por
ejemplo, `LANGFUSE_HOST=http://web:3000`). Si faltan claves o el host no es
loopback, una IPv4 de Tailscale o un nombre de servicio privado, el DM avisa
y sigue sin enviar trazas. Para acceder remotamente, usá un túnel privado por
tailnet; no expongas la interfaz ni uses Langfuse Cloud.
`--trace` sigue siendo solo la salida local de herramientas.

En **Tracing**, abrí un turno `dm.turn` para ver las generaciones del director,
del narrador y del verificador de intención, más las ejecuciones de herramientas.
Cada generación incluye mensajes, respuesta, parámetros, latencia y tokens si el
proveedor los informa. Desde una generación, abrí **Playground** para iterar sobre
los mensajes: configurá una conexión al proveedor en Langfuse para volver a
ejecutarlos. Los esquemas de herramientas quedan en los metadatos.

Las trazas pueden contener acciones, narración y estado de la campaña: mantené
privado el proyecto y sus volúmenes. No forman parte del canon, no se leen en
`replay` y un fallo de exportación no interrumpe el turno.

Para importar una partida multijugador pasada, usá una copia de su auditoría y
de su SQLite, con las mismas variables `LANGFUSE_HOST`, `LANGFUSE_PUBLIC_KEY` y
`LANGFUSE_SECRET_KEY`:

```sh
pnpm dm langfuse-import --log auditoria.jsonl --sqlite partida.sqlite --game game_ID
```

La importación agrupa las acciones, la narración y las herramientas por turno
en la sesión del juego. Usa los horarios de la auditoría y vincula las
herramientas con el tipo de evento canónico cuando existe. No vuelve a ejecutar
la partida ni inventa generaciones, tokens o duraciones de herramientas: la
auditoría no guarda esos datos. Si repetís la importación del mismo juego, se
actualizan las mismas trazas.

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

## Demo web para dos

1. Instalá las dependencias con Node 22 y `pnpm install --frozen-lockfile`.
   En la máquina anfitriona, configurá las claves de modelo y ejecutá:

   ```sh
   pnpm dm host --log demo.jsonl
   # Alternativa con GEMINI_API_KEY:
   pnpm dm host --log demo.jsonl --provider gemini
   ```

2. El juego abre una mesa nueva y escucha solo en `127.0.0.1:8787`. Para probar
   en esa máquina, abrí la invitación impresa. Para jugar desde otra máquina,
   ejecutá `ngrok http 8787` en otra terminal (requiere configurar ngrok), o
   un túnel rápido de Cloudflare sin cuenta:
   `cloudflared tunnel --url http://127.0.0.1:8787 --no-autoupdate`.
   Agregá la ruta corta `/p/…` impresa al origen **HTTPS** del túnel
   (`https://….trycloudflare.com` en Cloudflare) y compartí ese enlace. Si ya conocés el origen, pasalo al host con
   `--public-url https://tu-tunel` para que imprima el enlace completo.
3. La mesa no tiene contraseña salvo que la fijes con `ASTARION_GAME_PASSWORD`
   (12–128 caracteres ASCII visibles, sin espacios); en ese caso compartila
   **por separado** y cada dispositivo la escribe una sola vez. No compartas
   claves de modelo ni `ASTARION_HOST_TOKEN`.
4. Cada jugador abre el enlace en su propio navegador y elige un nombre y una
   clase; el navegador recuerda ese personaje al recargar. Cuando estén todos,
   cualquiera toca «Empezar la partida». Cuando aparezca «Escribí tu acción», escribí
   lo que hace tu personaje y enviá el mensaje. La narración se actualiza
   sola. Si hay una tirada pendiente, seguí el aviso: en `1d6 + 3`, si tu dado
   muestra 6, escribí `/tirar 9`. Si te pide quedarte con el dado más alto o más
   bajo, pasá cada dado por separado, sin sumar el modificador. También podés
   escribir `/tirar` solo para que tire la mesa. Para recargar, mantené la misma
   pestaña y volvé a ingresar la contraseña.

Al terminar, cerrá el túnel y el host con Ctrl+C. Mantené privados
`demo.jsonl` y `demo.jsonl.games/`: guardan el registro y el canon de la mesa.
No publiques el puerto local directamente ni expongas `pnpm dm serve` por
ngrok: ese modo conserva la API de playtest sin contraseña de jugador.

### Docker Compose con Langfuse

Con Docker y Compose v2.20 o posterior, copiá `.env.example` a `.env` con
`cp .env.example .env` y restringí sus permisos con `chmod 600 .env`.
Completá las claves de modelo, la contraseña del juego y la configuración de
Langfuse. Generá cada secreto con una ejecución distinta de
`openssl rand -hex 32`; para las dos claves del proyecto anteponé `pk-lf-`
y `sk-lf-` respectivamente. Elegí un email y una contraseña para acceder a
Langfuse. El primer arranque crea ese usuario, la organización, el proyecto y
las claves sin pasos manuales en la interfaz.

```sh
docker compose up --build -d
docker compose logs game
```

Usá la invitación impresa igual que arriba (`ngrok http 8787` apunta solo al
juego; no abras un túnel para Langfuse). Después de jugar un turno, entrá a
[Langfuse](http://127.0.0.1:3000) con tu usuario y abrí **Tracing** en
**Astarion Demo**: ahí aparecen las generaciones y las herramientas de cada
turno. Los prompts y las acciones se guardan en esa instancia privada.
`docker compose down` detiene todo sin borrar el canon, el JSONL ni las
trazas. No uses `down -v` si querés conservarlos.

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

Para consultar la mesa, enviá el token del asiento como `Authorization: Bearer`.
Con `ASTARION_GAME_PASSWORD`, `pnpm dm serve` también ofrece la página web en
loopback y exige esa contraseña en las solicitudes de los jugadores. En el
navegador, «Recuperar en otra pestaña» crea un enlace de un solo uso que vence
en cinco minutos. Al usarlo con la contraseña, el enlace transfiere el asiento
y la pestaña anterior pierde el acceso. No compartas el enlace.

`turnOrder.text` muestra el turno actual, quién sigue
y el orden de iniciativa, y `rollResults[].text` muestra las tiradas resueltas
con sus resultados. En cada consulta usá el último `rollCursor` como
`afterRoll` y `actionCursor` como `afterAction` (inicialmente 0), además del
cursor de narración `after`. `actions` incluye solo envíos confirmados, y
`readiness` distingue una conexión reciente de un asiento que ya está listo.

En exploración cada jugador propone una acción o elige pasar. Cuando todos
están listos o vence el plazo desde el primer envío, el DM resuelve las acciones recibidas
en una sola escena compartida. Si empieza un combate, la escena de exploración
se resuelve antes de fijar la iniciativa. En combate manda la iniciativa: el DM
dirige los monstruos y cede los turnos de jugadores que no enviaron una acción a
tiempo. La partida termina en un
hito terminal, cuando el grupo queda fuera de combate o si se agotan tantos
turnos de jugador consecutivos en combate como integrantes tiene la mesa.
Al vencer el plazo de exploración, la mesa nombra los asientos que no respondieron.
Para cerrar una sala, comenzada o no, el anfitrión (o la cuenta que la abrió)
envía `POST /games/<id>/close` con su token. Una partida en juego queda
terminada y deja de ocupar lugar entre las mesas abiertas del servidor. El
cierre conserva el registro para consultas autenticadas. Mientras el DM narra
un turno no se puede cerrar: hay que esperar a que termine. Con `{"phase":"lobby"}` solo
cierra si la sala sigue sin comenzar.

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
pnpm build && ASTARION_HOSTED_TRACE=1 node --test --test-name-pattern='a hosted party' packages/brain/dist/test/serve.test.js
```

La prueba usa el mismo `createGameServer` que `pnpm dm serve`, con un DM
determinista y un puerto local efímero. Muestra los pasos, las solicitudes
`curl` con credenciales ocultas y los campos relevantes del estado.

Para ver los turnos y las tiradas sin claves de modelo, corré la demostración
con semilla fija. `hosted` juega una mesa HTTP en loopback; `cli` ejecuta
`pnpm dm play` con el mismo director simulado:

```sh
pnpm build && node packages/brain/test/roll-display-demo.mjs hosted && node packages/brain/test/roll-display-demo.mjs cli
```
