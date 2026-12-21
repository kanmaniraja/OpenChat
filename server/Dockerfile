# Build context is server/ only (see docker-compose.yml).
# NOTE: no lockfile is copied in - the image resolves deps from package.json
# ranges at build time. The root package-lock.json governs local dev installs.
FROM node:22-slim AS build
WORKDIR /app

# Prisma's engine detection wants the `openssl` CLI binary, absent from -slim images
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY tsconfig.json prisma.config.ts ./
COPY prisma ./prisma
# Generates the Prisma client into src/generated/prisma (compiled by tsc below)
RUN npx prisma generate

COPY src ./src
RUN npx tsc -p tsconfig.json

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production

# Prisma's engine detection wants the `openssl` CLI binary, absent from -slim images
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

# prisma.config.ts + schema are needed at runtime: the container startup
# command runs `prisma db push` to sync the database schema automatically.
COPY prisma.config.ts ./
COPY prisma ./prisma

COPY --from=build /app/dist ./dist

# Uploads volume mount point, owned by the runtime user. A fresh named volume
# inherits this directory's ownership on first mount, so the node user can
# write to /uploads inside the container.
RUN mkdir -p /uploads && chown node:node /uploads

EXPOSE 3001
USER node

# Sync schema on every startup (idempotent), then serve.
CMD ["sh", "-c", "npx prisma db push && exec node dist/index.js"]
