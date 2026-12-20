# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV DATA_DIR=/app/data
# Commit des Builds, erscheint in /status und im Startlog
ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/data
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY src ./src
COPY scripts ./scripts
# Kein VOLUME hier: ein anonymes Volume würde auf älteren Docker-Versionen den
# Bind-Mount aus der compose-Datei überdecken (Bot startet mit leerer DB).
# Die Daten gehören in die compose-Datei (./data:/app/data).

# Läuft bewusst als root: bestehende ./data-Ordner auf dem NAS gehören root.
# Wer einen eigenen User will: "user: 1000:1000" in der compose-Datei setzen
# und ./data vorher entsprechend chown'en.

# Meldet "unhealthy", wenn der Wiki-Poll länger als 3 Intervalle steht.
HEALTHCHECK --interval=5m --timeout=20s --start-period=10m --retries=2 \
  CMD ["node", "src/ops/healthcheck.js"]

# tini reicht SIGTERM sauber an Node weiter (Datenbank wird beim Stoppen geschlossen).
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/index.js"]
