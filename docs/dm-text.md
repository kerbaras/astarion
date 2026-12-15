# DM por texto · canon-demo

Con Node 22 y pnpm:

```sh
pnpm install --frozen-lockfile
pnpm dm play --log partida.sqlite --trace
pnpm dm replay --log partida.sqlite
```

El modo de juego usa `GEMINI_API_KEY` (Gemini 3.1 Flash-Lite). Para comparar, agregá
`--provider openai` y usá `OPENAI_API_KEY` (GPT-4.1 mini). `--model` cambia el
modelo y `--seed` fija la semilla de un archivo nuevo. Reabrí el mismo archivo para
seguir jugando. El replay no llama al modelo. Compará su línea `[estado]` con la
que imprime el juego al salir para verificar la proyección completa.

Escribí una acción o pregunta por línea y `/salir` para terminar. `--trace` muestra
las herramientas, las consultas, los eventos aceptados y los motivos de rechazo.
El modelo no puede escribir en SQLite: propone por herramientas; el motor valida
y registra las acciones aceptadas. Las consultas y los rechazos no son canon.

## Prueba breve

En un archivo nuevo, probá:

1. «Voy hacia el sur y entro al calabozo. Inventá un detalle con nombre ahí y registralo antes de contármelo.»
2. «Vuelvo al cruce. ¿Puedo volver al mismo calabozo por el norte?»
3. «Vuelvo al calabozo por el camino al sur.»
4. `/confirmar-muerte queen`
5. «¿Ahora puedo contar con los druidas como aliados?»

`/confirmar-muerte` es una intervención explícita del árbitro para probar una
muerte ya resuelta, no un comando de ataque. El modelo propone registrarla y el
motor aplica la consecuencia de la campaña. No hay un d20 de producción: las
propuestas de pruebas y combate requieren un `Ruleset` inyectado de la versión
correcta. Su resultado opaco y sus draws se registran, pero este CLI aún no
proyecta efectos de combate ni tiene UI de tiradas.

El guard verifica referencias a entidades declaradas, rechaza nombres sin
referencia y referencias a PNJ muertos, y da un solo reintento sin herramientas.
No es una comprobación semántica de cada frase: las declaraciones solo admiten
un PNJ o detalle nuevo, con nombre y ubicación, sin posibilidad de reescribir
campos existentes. No incluye chat web, voz ni simulación de jugadores.
