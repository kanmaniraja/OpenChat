# 00 — Architecture

- **Status:** Approved
- **Phase:** 0 (foundation)
- **Owning area:** infra (spans client + server)
- **Last reviewed:** 2026-12-21

## System overview

OpenChat is a self-hosted, LibreChat-style chat application for local and
remote LLMs. It is an **npm workspaces monorepo** with two deployable
services and one datastore:

- `client/` — React 19 + Vite 8 + TypeScript + Tailwind 4 (CSS-first, no
  `tailwind.config.js`) + lucide-react. No client-side router library:
  deep links (`/c/:id`) are handled with pushState/replaceState + popstate.
- `server/` — Express 5 + TypeScript (ESM, `NodeNext`) + Prisma 7 +
  PostgreSQL. Streams LLM responses over SSE; encrypts provider/search API
  keys at rest with AES-256-GCM.
- `postgres` — Postgres 16 (Docker image `postgres:16-alpine`), data in the
  named volume `pgdata`.

Node >= 20.19 is required (Vite 8 / Prisma 7 engines). TypeScript is pinned
to `~5.9.3` (Prisma 7's recommended range).

## Monorepo layout

```
/                       npm workspaces root (hoisted lockfile)
├── client/              React 19 + Vite 8 SPA (built by nginx in Docker)
│   ├── src/App.tsx      routing (activeId <-> /c/:id), provider selection
│   ├── src/components/  Sidebar, Composer, MessageList, SettingsModal, ...
│   └── src/lib/         store.ts (reducer+localStorage), api.ts (fetch/SSE),
│                        demoStream.ts (keyless fallback), markdown.tsx
├── server/              Express 5 API (ESM: relative imports use .js ext)
│   ├── prisma/          schema.prisma + prisma.config.ts (reads
│   │                    process.env.DATABASE_URL — NOT Prisma's env() helper)
│   ├── src/index.ts     bootstrap (dotenv-first), graceful shutdown, :3001
│   ├── src/app.ts       Express app: CORS, JSON 404, error handler
│   ├── src/db.ts        the single PrismaClient (@prisma/adapter-pg driver)
│   ├── src/routes/      health, providers, conversations, chat, settings, files
│   ├── src/llm/          adapters.ts (wire protocols), encrypt.ts, search.ts,
│   │                    title.ts
│   └── src/generated/   prisma-client output (gitignored)
├── scripts/             verify-providers.mjs, browser-smoke.mjs,
│                        smoke-providers.mjs, mock-openai.mjs
├── docker-compose.yml   postgres + server + client(nginx)
├── .env.example         env contract (see below)
└── specs/               this directory — the source of truth
```

## Service topology & networking

`docker compose up --build` brings up three services on one bridge network
(compose project `openchat`):

| Service | Host port (env override) | Container port | Notes |
|---------|--------------------------|----------------|-------|
| `postgres` | `${POSTGRES_PORT:-5432}` | 5432 | volume `pgdata`; healthcheck gates the server via `pg_isready` |
| `server` | `${SERVER_PORT:-3001}` | 3001 | runs `prisma db push` on startup (schema auto-syncs); volume `uploads` at `/uploads` |
| `client` | `${CLIENT_PORT:-8080}` | 80 | nginx serves the built SPA and proxies `/api` → server |

Networking rules:

- **Browser → API is same-origin** (`/api/...`): nginx reverse-proxies in
  Docker, the Vite dev proxy does it in bare-metal dev. `VITE_API_URL` must
  stay empty unless the client is served from a different origin.
- **nginx → server** uses Docker's embedded DNS (`resolver 127.0.0.11`) with
  a *variable* `proxy_pass`, so nginx survives the API container restarting.
- **nginx → SPA deep links**: `try_files ... /index.html` (no router
  library; `/c/:id` resolves client-side).
- **Host LLM servers (Ollama / LM Studio)**: the server container reaches a
  LLM running on the Docker host at `http://host.docker.internal:11434`
  (Ollama default). On **Linux**, compose maps this via
  `extra_hosts: ["host.docker.internal:host-gateway"]`; Docker Desktop
  provides it natively. `OLLAMA_BASE_URL` overrides per environment.
- **Server → Postgres**: inside compose the host is the `postgres` service;
  `DATABASE_URL` in the root `.env` is only used for bare-metal dev.

## Environment variable contract

Two env files by design: root `.env` (read by docker compose; Vite also loads
`VITE_*` from it via `envDir: repo root`) and `server/.env` (read by the API
via dotenv, cwd-relative — only needed for bare-metal dev).

### Implemented (see `.env.example`)

| Variable | Consumer | Required | Meaning |
|----------|----------|----------|---------|
| `DATABASE_URL` | server (Prisma) | bare-metal only | Postgres connection string; overridden to the `postgres` service inside compose |
| `PORT` | server | no (default 3001) | Express listen port |
| `ENCRYPTION_KEY` | server | required to store API keys | AES-256-GCM key material (SHA-256 of the value). Generate: `openssl rand -hex 32` |
| `OLLAMA_BASE_URL` | server | no | Ollama base URL as seen by the server; compose default `http://host.docker.internal:11434`, bare-metal default `http://localhost:11434` |
| `OPENAI_BASE_URL` | server | no | base URL override for `openai`-type providers (Azure/proxy) |
| `CORS_ORIGIN` | server | no | comma-separated origin allowlist; empty = allow all (acceptable for LAN self-hosting) |
| `UPLOAD_DIR` | server | no (compose sets `/uploads`) | where image attachment bytes are stored (bare-metal default: `server/uploads`) |
| `VITE_API_URL` | client (build-time) | no | base URL the browser uses for the API; **empty = same-origin `/api`** |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | compose | defaults `openchat` | Postgres credentials. ⚠ Changing `POSTGRES_PASSWORD` later bricks the existing `pgdata` volume's auth — keep it stable |
| `POSTGRES_PORT` / `SERVER_PORT` / `CLIENT_PORT` | compose | defaults 5432/3001/8080 | host port mappings |

### Planned (Phase 7 — see `features/07-auth-and-isolation.md`)

These do **not** exist yet; they are contract-frozen here so the auth feature
has a fixed target. They are marked PLANNED wherever they appear.

| Variable | Meaning (target) |
|----------|------------------|
| `JWT_ACCESS_SECRET` | HMAC secret for short-lived access tokens |
| `JWT_REFRESH_SECRET` | HMAC secret for rotating refresh tokens |
| `ALLOW_REGISTRATION` | `true`/`false` — whether `POST /api/auth/register` is open or invite-only |
| `CLIENT_ORIGIN` | canonical origin of the client (planned name; today's equivalent is `CORS_ORIGIN`) |

## Prisma 7 constraints (non-negotiable in this repo)

- The datasource URL is **not** in `schema.prisma`. CLI commands read it from
  `server/prisma.config.ts` (`process.env.DATABASE_URL`, so `prisma generate`
  works before any `.env` exists); the runtime client uses the
  `@prisma/adapter-pg` driver adapter in `server/src/db.ts` (Prisma 7
  requires a driver adapter — bare `new PrismaClient()` fails).
- Generator is `prisma-client` (new): output `server/src/generated/prisma`
  (gitignored), imported as `./generated/prisma/client.js`. `@prisma/client`
  stays a dependency (runtime import).
- After editing the schema: `npm run db:generate` (v7 never auto-generates),
  then `npm run db:push` (dev) or `db:migrate`.

## Process rules that bind this architecture

See `/AGENTS.md` (Spec First Rule, Contract Compliance, Security Invariants,
Verification Gate, Commit Hygiene) and `/specs/README.md` (workflow + status
tracker).