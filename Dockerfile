FROM node:22.24.0-bookworm-slim AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/cli ./apps/cli
COPY apps/table ./apps/table
COPY sim ./sim
RUN corepack pnpm install --frozen-lockfile && corepack pnpm build \
  && corepack pnpm --filter @astarion/table build
COPY campaigns ./campaigns
COPY docs/v2/rules.md ./docs/v2/rules.md
COPY docs/v2/srd ./docs/v2/srd

FROM node:22.24.0-bookworm-slim
WORKDIR /app
ENV ASTARION_MESA_DIR=/app/apps/table/dist
COPY --from=build /app /app
RUN install -d -m 0700 -o node -g node /data
USER node
# Railway (and most container hosts) route to $PORT; RAILWAY_PUBLIC_DOMAIN, when set, is the origin invites point at.
CMD ["/bin/sh", "-c", "exec node apps/cli/dist/src/cli.js host --log /data/demo.jsonl --bind 0.0.0.0 --port \"${PORT:-8787}\" ${RAILWAY_PUBLIC_DOMAIN:+--public-url \"https://$RAILWAY_PUBLIC_DOMAIN\"}"]
