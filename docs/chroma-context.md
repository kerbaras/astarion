# Chroma memory arm

The hosted game uses the default DM context unless a caller explicitly selects Chroma:

```ts
import { createChromaContextSystem } from "@astarion/dm-agent/chroma-context";
// Set contextSystem: createChromaContextSystem() in createGameServer's options.
```

On the same machine as the game, start Chroma in a Python 3.11 virtual environment.
Keep its data directory private and outside the checkout:

```sh
python3.11 -m venv "$HOME/.local/share/astarion-chroma-venv"
"$HOME/.local/share/astarion-chroma-venv/bin/pip" install 'chromadb==1.5.9'
umask 077
ANONYMIZED_TELEMETRY=FALSE "$HOME/.local/share/astarion-chroma-venv/bin/chroma" run \
  --host 127.0.0.1 --port 8000 --path "$HOME/.local/share/astarion-chroma-data"
```

On first use, the game downloads pinned multilingual E5-small model weights from
Hugging Face. Inference runs locally on CPU; no table text is sent to an embedding
API. Chroma receives only embeddings and hashed record IDs in a separate collection
per game. The game resolves hits against its current shared transcript and checks
visibility again. It passes at most four attributed recollections to either model;
they cannot change game rules or authorize any action. If retrieval is unavailable,
the game logs a warning and uses the default context.

Chroma is a derived index, not the save. Delete its data directory with the server
stopped to discard the index; a later request can rebuild it from the hosted game.

To select Chroma in the judged quality eval, start Chroma as above and run:

```sh
pnpm sim:eval --quality --live --arm chroma --kit /absolute/path/to/kit.json \
  --out-dir /absolute/path/to/new-private-output-dir --cap-usd 10
```

Use `--arm main` (the default) for the same eval with the default DM context.
Unlike normal hosting, `--arm chroma` interrupts a play if retrieval fails,
so the eval does not score default context as Chroma. Keep the kit and eval
output outside the checkout.
