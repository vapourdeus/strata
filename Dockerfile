# Strata: single container serving the API, WebSockets and the built web app on one port.

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:24-bookworm-slim AS runtime
# git powers agent worktrees and repository import.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    STRATA_DATA_DIR=/app/data \
    DATABASE_URL=file:/app/data/strata.db
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY server ./server
# The server imports shared code from src at runtime (types, models, plan, sample data).
COPY src/types ./src/types
COPY src/lib ./src/lib
COPY src/data ./src/data
COPY src/lib ./src/lib
COPY vendor ./vendor
COPY tsconfig.json ./
# Optional: the Claude and Codex CLIs, which the Claude subscription token and ChatGPT sign-in need.
# Build with --build-arg AI_CLIS=true (or AI_CLIS=true in deploy/.env).
ARG AI_CLIS=false
RUN if [ "$AI_CLIS" = "true" ]; then npm install -g @anthropic-ai/claude-code @openai/codex && npm cache clean --force; fi
RUN mkdir -p /app/data && chown -R node:node /app
USER node
VOLUME ["/app/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "server/index.ts"]
