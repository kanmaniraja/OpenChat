# OpenChat

A self-hosted, multi-provider AI chat application: LLM streaming from any
OpenAI-compatible / Anthropic / Google / Ollama backend, conversation
persistence, web search with citations, and file attachments (including
vision-capable images).

| Package | Stack |
| --- | --- |
| `client/` | React 19 + Vite 8 + TypeScript + Tailwind CSS 4 + lucide-react |
| `server/` | Node.js + Express 5 + TypeScript + Prisma ORM 7 (PostgreSQL) |

## Requirements

- Docker + Docker Compose (recommended), or Node.js >= 20.19 for bare-metal dev

## Quick start (Docker)

```bash
cp .env.example .env
# Set a secret so API keys can be encrypted at rest (required to save any key):
#   ENCRYPTION_KEY=$(openssl rand -hex 32)   <- put it in .env
# Also change POSTGRES_PASSWORD.
docker compose up --build
```

- App: http://localhost:8080 — nginx serves the client and proxies `/api` to the server
- API: http://localhost:3001 (`GET /api/health`)
- PostgreSQL: localhost:5432, persisted in the `pgdata` volume; uploaded images
  live in the `uploads` volume mounted at `/uploads` inside the server container

The server container runs `prisma db push` on every startup, so the database
schema is created/updated automatically. On first run, open **Settings** and add
a provider (below) — or just chat: with no providers configured the app uses a
built-in demo responder.

## Connecting models

Open **Settings → Providers**, then:

| Provider | Type | Base URL | Key |
| --- | --- | --- | --- |
| **Ollama** (local) | Ollama | `http://host.docker.internal:11434` (default) | none |
| **LM Studio** (local) | OpenAI-compatible | `http://host.docker.internal:1234` — with or without `/v1`, both work | any non-empty string |
| OpenAI | OpenAI | *(default)* | your key |
| Anthropic | Anthropic | *(default)* | your key |
| Google Gemini | Google | *(default)* | your key |

Notes:

- **Ollama**: `ollama serve` on the Docker host is enough. On Linux,
  `host.docker.internal` is mapped via `extra_hosts: host-gateway` in
  docker-compose.yml; Docker Desktop provides it automatically. Override with
  `OLLAMA_BASE_URL` if your Ollama lives elsewhere.
- **LM Studio**: enable the local server (default port 1234) and allow CORS in
  LM Studio's server settings. The type is *OpenAI-compatible*. LM Studio
  answers unknown paths with a confusing HTTP 200 + error body instead of a
  404, so the server auto-heals a missing `/v1` — you can paste the base URL
  with or without `/v1` (even the full `/chat/completions` endpoint) and it
  works.
- Click **Test** on a provider to verify connectivity and cache its model list —
  the header dropdown reads that cache.
- Keys are encrypted at rest (AES-256-GCM) and only ever returned masked.
  Saving a key requires `ENCRYPTION_KEY` to be set.

## Web search

Composer globe toggle → searches before each reply; the assistant cites sources
as `[1]`, `[2]`, … and a collapsible source list appears under the reply.
Configure it in **Settings → Web search**:

| Provider | What you need |
| --- | --- |
| **Tavily** | API key from [tavily.com](https://tavily.com) (hosted) |
| **Brave Search** | API key from Brave's Search API |
| **SearXNG** (self-hosted) | Base URL of your instance, e.g. `http://host.docker.internal:8888`. SearXNG must allow JSON output — in its `settings.yml`: `formats: [html, json]` |
| **DuckDuckGo** | nothing (keyless HTML-scrape fallback; best-effort — may hit bot challenges) |
| **Google News** | nothing (keyless, via Google News RSS — real headlines, best for news queries) |

Use the **Test search** button to run a live query before saving.

## File attachments

The composer offers two attach options — the paperclip (files, drag & drop)
and the link button (paste a URL; content is fetched **server-side**, so CORS
never blocks it). Up to 10 files per message, 15 MB each:

- **Text/code/CSV/JSON** and **PDF** → extracted text is injected into the model
  context with filename delimiters (truncated at 20k chars/file, 80k total).
- **PNG/JPEG/WebP images** → sent as base64 image blocks to vision-capable
  models (OpenAI, Anthropic, Gemini, Ollama vision models); thumbnails render
  in the chat with a lightbox preview.
- **URLs** → fetched on demand: HTML pages become readable text (scripts/styles
  stripped, links kept), PDFs are text-extracted, images attach as originals.

## Environment variables

See [`.env.example`](./.env.example) for the annotated file. Summary:

| Variable | Where | Purpose |
| --- | --- | --- |
| `ENCRYPTION_KEY` | root `.env` / `server/.env` | Secret encrypting provider + search API keys at rest. Required to save any key. `openssl rand -hex 32` |
| `DATABASE_URL` | `server/.env` | Postgres URL (bare-metal dev only; compose overrides the host) |
| `PORT` | server | API port (default 3001) |
| `UPLOAD_DIR` | server | Where image attachments are stored (bare-metal default `server/uploads`; compose: `/uploads` volume) |
| `OLLAMA_BASE_URL` | either | Ollama address as seen by the server (compose default: `http://host.docker.internal:11434`) |
| `OPENAI_BASE_URL` | either | Override the OpenAI endpoint (Azure/proxy) |
| `CORS_ORIGIN` | either | Comma-separated allowlist; empty = allow all |
| `VITE_API_URL` | root `.env` | Browser-side API base; leave empty for same-origin |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | root `.env` | Compose database credentials |
| `POSTGRES_PORT` / `SERVER_PORT` / `CLIENT_PORT` | root `.env` | Host port mappings |

## Local development (bare metal)

```bash
npm install
cp .env.example server/.env   # the API loads server/.env via dotenv (cwd-relative)
npm run db:generate           # generate the Prisma client into server/src/generated
npm run dev                  # server (:3001) + client (:5173, proxies /api)
```

Uploaded images go to `server/uploads/` when running outside Docker
(`UPLOAD_DIR` overrides). To develop against the Dockerized PostgreSQL:
`docker compose up -d postgres` and point `server/.env` at `localhost:5432`.

## Common commands (repo root)

| Command | What it does |
| --- | --- |
| `npm run dev` | server (tsx watch) + client (Vite) concurrently |
| `npm run build` / `npm run typecheck` | both workspaces |
| `npm run db:generate` / `db:push` / `db:migrate` / `db:studio` | Prisma workflows |
| `npm run verify:providers` | 48 API-level E2E checks (mock LLM + mock search, no Chrome) |
| `npm run smoke:providers` | full browser E2E against the compose stack (needs Chrome) |
| `npm run smoke:client` | demo-mode UI E2E (needs Chrome) |
| `npm run specs:check` | structural integrity check of the `/specs` tree |

Browser scripts need Google Chrome (override with `CHROME_PATH`); they wipe
their profile dirs per run and clean up after themselves. All suites coexist
with your real providers/conversations — they never delete or permanently
disable user data.

## Current limitations

- **Single-user**: there is no auth yet — anyone with network access to the
  API shares one workspace. Multi-user accounts + isolation are specced in
  [`specs/features/07-auth-and-isolation.md`](./specs/features/07-auth-and-isolation.md).
- **No conversation history sent to the model**: history is persisted and
  browsable, but each LLM call only sees the system prompt + current message.
  Context-window wiring is a planned phase (see the spec's Non-Goals).

## Layout

```
client/            React SPA (Vite); nginx.conf + Dockerfile for production serving
  src/components/  Sidebar, ChatHeader, MessageList/Row, Composer, SettingsModal,
                   ProvidersSection, WebSearchSection, SearchSources, AttachmentView, Toasts
  src/lib/         store.ts (chat reducer + localStorage cache), api.ts, llm-free
                   demoStream.ts, markdown.tsx, providers.ts, hooks
server/            Express API (ESM, NodeNext)
  prisma/          schema.prisma (Conversation, Message, Attachment, ProviderConfig, SearchConfig, User)
  src/routes/      chat, conversations, providers, settings (web search), files (uploads), health
  src/llm/         adapters.ts (OpenAI/Anthropic/Gemini/Ollama wire protocols),
                   search.ts (Tavily/Brave/SearXNG/DuckDuckGo/Google News), encrypt.ts, title.ts
scripts/           mock-openai.mjs (fake LLM + fake Tavily), E2E suites, check-specs.mjs
specs/             spec-driven development: contracts + per-feature specs (see specs/README.md)
docker-compose.yml postgres + server + client (+ pgdata & uploads volumes)
```

Deeper architecture notes (ID strategy, Prisma 7 quirks, ESM gotchas) live in
[AGENTS.md](./AGENTS.md); the behavioral contracts every change must satisfy
live in [specs/](./specs/README.md).