# Each new demo visitor starts their own fictional Thursday afternoon.
# No model or API key is needed. Set
# ANTHROPIC_API_KEY (and optionally CLAUDE_MODEL) on the host to switch Ask Saathi's open questions to Claude.
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json ./web/
RUN npm ci --omit=dev && npm --prefix web ci
COPY . .
RUN VITE_FIXTURE_PREVIEW=true npm run build && rm -rf web/node_modules
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4177 \
    DATA_DIR=/app/.data \
    EMBEDDINGS_PROVIDER=local \
    JOBS_ENABLED=true \
    SAATHI_PRIVATE_DEMO=1 \
    SAATHI_DEMO_NOW=2026-12-03T16:05 \
    SAATHI_OFFLINE=1 \
    CAREGIVER_SKIP_DOTENV=1 \
    SAATHI_MODEL_TURNS_PER_PERSON_PER_DAY=20 \
    SAATHI_MODEL_TURNS_PER_DAY=70
EXPOSE 4177
# Seed the fictional demo only on first boot (or when RESEED_ON_BOOT=1), so accounts and changes made
# on a persistent volume (Railway: mount it at /app/.data) survive redeploys.
CMD ["sh", "-c", "if [ \"$RESEED_ON_BOOT\" = 1 ] || [ ! -f \"$DATA_DIR/app.db\" ]; then node scripts/seed-demo.js --reset --fixture; fi && exec node server/index.js"]
