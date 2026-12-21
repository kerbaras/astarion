# Railway

Three services in one Railway project (US East), with only the API public:

| Service | Source | Public | Holds |
| --- | --- | --- | --- |
| `api` | repo root, `railway.json` + `Dockerfile` | yes, Railway domain | `ASTARION_GATEWAY_KEY` only, no provider key |
| `gateway` | root directory `deploy/gateway`, its `railway.json` | no | every provider key, budgets, rate limits |
| `Postgres` | Railway's Postgres template | no | `astarion` database for games, `litellm` database for the gateway |

Traces go to Langfuse Cloud (US); logs stay in Railway's log explorer, one JSON object per line.

## Postgres

Add the Postgres template, then create the gateway's own database so its keys and spend never share tables with games:

```sh
railway connect Postgres   # then: CREATE DATABASE litellm;
```

## Gateway

Root directory `deploy/gateway`, config file `deploy/gateway/railway.json`. Do not generate a domain for it; the API reaches it at `http://gateway.railway.internal:4000`.

| Variable | Value |
| --- | --- |
| `PORT` | `4000` (the gateway listens there, and Railway's deploy health check probes `PORT`) |
| `LITELLM_MASTER_KEY` | a long random `sk-...` string; admin only, never given to the API |
| `DATABASE_URL` | `postgresql://${{Postgres.PGUSER}}:${{Postgres.PGPASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/litellm` |
| `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `ELEVENLABS_API_KEY` | the provider keys |

Once it is up, issue the API's virtual key inside the gateway, which already holds the master key:

```sh
railway ssh --service gateway -- env MAX_BUDGET_USD=100 RPM_LIMIT=300 python /app/issue_api_key.py
```

The key's `max_budget` resets every `BUDGET_DURATION` (30 days by default); over budget the gateway answers 422, over `rpm_limit` 429. Change limits later with `/key/update`, or revoke the key with `/key/delete` without touching any provider key.

The key's budget does not cover OpenRouter or transcription: LiteLLM records OpenRouter pass-through calls at $0 and does not log `/audio/transcriptions` at all. Two provider-side caps are required deploy steps:

1. Give the gateway's `OPENROUTER_API_KEY` a credit limit in OpenRouter's key settings.
2. Issue the gateway's `OPENAI_API_KEY` from an OpenAI project with a monthly budget set.

## API

| Variable | Value |
| --- | --- |
| `ASTARION_GATEWAY_URL` | `http://gateway.railway.internal:4000` |
| `ASTARION_GATEWAY_KEY` | the virtual key from `issue-api-key.sh` |
| `ASTARION_DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `ASTARION_HOST_TOKEN` | a long random string (otherwise a fresh one is printed to the logs on every start) |
| `ASTARION_LOG_FORMAT` | `json` |
| `LANGFUSE_HOST` | `https://us.cloud.langfuse.com` |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | the Langfuse Cloud project keys |
| `ASTARION_PROVIDER`, `ASTARION_MODEL` | optional, as in local play |

Generate a Railway domain for this service only. The container listens on `$PORT` on all interfaces and points invites at `RAILWAY_PUBLIC_DOMAIN`.

`railway.json` keeps one replica and no health check on purpose: a host holds the database lock while it serves, so a rolling deploy's new host waits (up to a minute) for the old one to stop and let go, which a health check gating the old host's shutdown would deadlock. Games live in Postgres, so `/data` needs no volume; it only holds the working copy and the JSONL audit, which restart empty.

## Running locally against a gateway

```sh
docker build -t astarion-gateway deploy/gateway
# Docker's default bridge forwards published ports over IPv4, so listen on 0.0.0.0 here instead of Railway's "::".
docker run --rm -p 127.0.0.1:4000:4000 -e LITELLM_MASTER_KEY=sk-local -e DATABASE_URL=postgresql://... \
  -e OPENAI_API_KEY -e OPENROUTER_API_KEY -e GEMINI_API_KEY -e ELEVENLABS_API_KEY \
  astarion-gateway --config /app/config.yaml --host 0.0.0.0 --port 4000
ASTARION_GATEWAY_URL=http://127.0.0.1:4000 ASTARION_GATEWAY_KEY=sk-... pnpm dm host
```

Without `ASTARION_GATEWAY_URL` every call goes straight to each provider with its own `<PROVIDER>_API_KEY`, as before.
