# AGENTS.md

## Spec-Driven Development rules (read first)

The source of truth for what the system *is* lives in `/specs` (workflow +
status tracker: `/specs/README.md`; foundation contracts:
`specs/00-architecture.md`, `01-database-schema.md`, `02-api-contract.md`;
per-feature contracts: `specs/features/*.md`). These rules bind every change:

1. **Spec First Rule.** Before modifying `/client`, `/server`, or
   `docker-compose.yml` for any non-trivial change, read the relevant
   `/specs` file(s) first. If the change alters behavior, update the spec
   before or alongside the code — never let code and specs drift. A spec that
   disagrees with the code is a bug in the process; fix the doc in the same
   commit, and bump the spec's Status if the contract changed.
2. **Contract Compliance.** Do not invent undocumented API routes, SSE event
   names, or Prisma fields. Propose changes in `specs/02-api-contract.md` or
   `specs/01-database-schema.md` first (Draft → review → Approved), then
   implement. New feature work starts from
   `specs/templates/feature-spec.md` and gets a tracker row in
   `/specs/README.md`.
3. **Security Invariants.** Never expose raw API keys or password hashes in
   responses (providers/search keys are AES-256-GCM at rest; reads expose only
   masks). When Phase 7 auth lands, enforce `requireAuth` and
   `where: { userId: req.user.id }` on all user-owned data, and keep rate
   limiting on `/api/auth/login` + `/api/auth/register`. Until then the API
   is single-tenant by design — do not half-wire auth.
4. **Verification Gate.** After implementing a change, report which
   Acceptance Criteria (AC IDs) from `/specs/features/*.md` pass and which
   remain unverified. Every spec has a "Verification mapping" table — keep it
   honest; ⬜ unverified is a valid answer, a wrong ✅ is not.
5. **Commit Hygiene.** Use concise conventional commits tied to spec IDs, e.g.
   `feat(chat): implement SSE abort handling [spec:03]`. Spec-only changes:
   `docs(specs): ...`.

## Stack (pinned majors — verified 2026-12-21)

npm workspaces monorepo: `client/` (React 19 + Vite 8 + TS + Tailwind 4 + lucide-react) and `server/` (Express 5 + TS + Prisma 7 + PostgreSQL). Node >= 20.19 required (Vite 8 / Prisma 7 engines).

- **Prisma npm `latest` is 8.0.0-rc — do not install it.** Schema/client are written for stable Prisma 7 (`^7.10.1`). TypeScript is intentionally pinned to `~5.9.3` (Prisma 7's recommended range); `npm view typescript` shows 7.x as latest.
- Tailwind 4 is CSS-first: `@import "tailwindcss"` in `client/src/index.css` + the `@tailwindcss/vite` plugin. There is deliberately no `tailwind.config.js`.
- lucide-react: use current canonical icon names (e.g. `CircleCheck`, `CircleX`), not deprecated aliases.

## Prisma 7 quirks (the biggest gotcha in this repo)

- The DB URL is **not** in `schema.prisma`. CLI commands read it from `server/prisma.config.ts`; the runtime client gets it via the `@prisma/adapter-pg` driver adapter in `server/src/db.ts` (Prisma 7 requires a driver adapter — `new PrismaClient()` alone fails).
- The generated client uses the new `prisma-client` generator: output is `server/src/generated/prisma` (gitignored), imported as `./generated/prisma/client.js`. It also imports `@prisma/client/runtime/client` at runtime, so `@prisma/client` must stay a dependency.
- After editing `schema.prisma`: `npm run db:generate` (v7 never auto-generates; `--skip-generate` flags were removed), then `npm run db:push` or `db:migrate`.
- `prisma.config.ts` reads `process.env.DATABASE_URL` (not Prisma's `env()` helper) so `prisma generate` works before any `.env` exists. Keep it that way.

## Commands

- `npm install` at the root installs both workspaces (hoisted lockfile at root).
- `npm run dev` — concurrently: server via `tsx watch` (:3001) + client via Vite (:5173, proxies `/api` → :3001).
- `npm run build` / `npm run typecheck` — both workspaces.
- `npm run db:generate|db:push|db:migrate|db:studio` — all target the server workspace.
- `npm run smoke:client` — headless-Chrome E2E of the chat UI (send → stream → Stop → Regenerate → Edit → mobile drawer). Requires Google Chrome (or set `CHROME_PATH`); points at `SMOKE_URL` (default http://localhost:8080/, i.e. the compose stack).
- `docker compose up --build` — full stack; the server container runs `prisma db push` on every startup (schema auto-syncs). Postgres data persists in the `pgdata` volume.

## Two env files (by design)

- Root `.env` (copy of `.env.example`): read by docker compose; Vite also loads `VITE_*` vars from it (`envDir` points at the repo root).
- `server/.env`: read by the API via dotenv (cwd-relative) for bare-metal dev. Only needed outside Docker.
- `VITE_API_URL` empty = same-origin `/api` requests (works via Vite proxy in dev, nginx in Docker). Only set it for cross-origin serving.

## Architecture notes

- Server is ESM (`"type": "module"`, tsconfig `NodeNext`): **relative imports in `server/src` must use `.js` extensions** (`./db.js`), even though the source files are `.ts`.
- Server layout: `src/index.ts` (bootstrap, dotenv-first import, graceful shutdown) → `src/app.ts` (Express app, CORS, JSON 404, error handler) → `src/routes/*`; `src/db.ts` owns the single PrismaClient.
- `GET /api/health` returns 200 `{status:"ok",db:"up"}` or 503 `{status:"degraded",db:"down"}` — the client polls it every 15s.
- Client calls the API same-origin at `/api/...`; there is no client-side router yet.
- Docker images build per-service with the package dir as context (`build: ./server`, `./client`). **Images do not use the lockfile** — they resolve from `package.json` ranges at build time; the root `package-lock.json` only governs local dev installs.
- nginx (`client/nginx.conf`) resolves the `server` upstream via Docker's embedded DNS (`resolver 127.0.0.11`) with a variable `proxy_pass`, so nginx survives the API container restarting.

## Multi-provider LLM phase (server)

- **Adapters** (`server/src/llm/adapters.ts`): native-fetch streaming per wire protocol — OpenAI-compatible SSE (`openai` + `openai_compatible`), Anthropic typed SSE, Google Gemini SSE, Ollama NDJSON — all normalized to one async generator of text deltas. `resolveBaseUrl` applies per-type defaults; `openai_compatible` **requires** an explicit baseUrl. baseUrl convention: API root *without* trailing paths.
- **Encryption** (`server/src/llm/encrypt.ts`): AES-256-GCM, key = SHA-256 of `ENCRYPTION_KEY`; stored as `enc:v1:` + base64(iv‖tag‖ct). Saving a provider **with** a key returns 400 unless `ENCRYPTION_KEY` is set; reads only ever expose `maskSecret()` output (`sk-...abcd`). Rotating the key makes stored keys undecryptable → masks degrade to `••••` instead of crashing.
- **Routes**: `/api/providers` CRUD (name unique → 409) + `POST /api/providers/:id/test` (connectivity check, caches model ids on the row in the `models` Json column — the header dropdown reads that cache). `/api/chat` accepts `{conversationId, message, providerId, model, stream?, systemPrompt?}`; `stream !== false` → SSE frames `{type:"start"|"delta"|"done"|"error"}`.
- **Node trap (cost us an hour)**: `req.on("close")` fires as soon as the request *body* is read — it is NOT a client-disconnect signal. Detect disconnects with `res.on("close")` + `!res.writableEnded` (see `routes/chat.ts` and `scripts/mock-openai.mjs`).
- **LM Studio base-URL quirk**: its server answers unknown paths with **HTTP 200 + `{"error":"Unexpected endpoint or method. (POST /chat/completions)"}`** instead of 404 (lmstudio-bug-tracker#618 — "Returning 200 anyway" is its log line). `fetchOpenAIEndpoint()` in adapters.ts treats a 200-with-error-JSON body as an error and, for LM Studio's exact message with a path-less base URL, retries once with `/v1` appended — so `http://host:1234` and `http://host:1234/v1` both work. `resolveBaseUrl` also strips trailing endpoint paths (`/chat/completions` etc.) from explicit openai-type URLs, so pasting a full endpoint URL is fine. The mock server emulates the quirk on root paths so verify regression-tests the heal.
- Ollama inside Docker: `http://host.docker.internal:11434` (compose adds `extra_hosts: host-gateway` for Linux). `OLLAMA_BASE_URL` overrides per environment.

## Conversation persistence (server + client)

- **Client-generated ids ARE the server primary keys.** The client mints UUIDs (`uid()`) for conversations and messages and sends them on `POST /api/chat` (`conversationId`, `clientId`, `assistantId`); the chat route uses them as PKs (cuid fallback when omitted). No id mapping anywhere — client and server agree on identity by construction, and the chat route self-heals deleted conversations (upsert-by-id).
- **`/api/conversations`** (`server/src/routes/conversations.ts`): list (updatedAt desc, `?q=` searches title + message content, case-insensitive), detail with ordered messages, PATCH (title/systemPrompt/model), DELETE (messages cascade via the schema relation). **`GET /events` is registered before `GET /:id`** so "events" isn't captured as an id — keep that order if routes are ever reordered.
- **Auto-title**: after the first exchange in a brand-new conversation, `server/src/llm/title.ts` makes one tiny LLM call (same provider/model as the conversation, 30s timeout) for a 3-6 word title, persists it, and broadcasts `{type:"conversation.title"}` on the SSE events channel (`server/src/events.ts`, heartbeat pings every 25s). Failure is silent — the heuristic `titleFromText` title stays.
- **`POST /api/chat` persistence**: user message saved before streaming; assistant message saved when the stream ends (complete, partial on abort, partial on error). LLM calls still send only systemPrompt + current message — **conversation history is persisted but NOT yet sent to the model**; wiring history into the context window is a deliberate next phase.
- **Client**: `hydrateServer` merges server summaries into the reducer (server wins for persisted conversations; localStorage remains the offline cache / demo-mode store). `persisted` flag on a Conversation routes rename/delete/system-prompt mutations to the API. `state.preferred` + conversation rows carry provider/model, so resuming a session restores the last-used provider/model via `resolveSelection()`.
- **Routing**: no router library — App.tsx syncs `activeId` <-> `/c/:id` with pushState/replaceState + a popstate listener; nginx `try_files ... /index.html` serves deep links. Boot resumes the URL's conversation (fetches messages if unknown).
- **Sidebar search**: App owns the query; debounced server `?q=` search merges with local-only (demo) matches; falls back to client-side filtering when offline. Sidebar text checks in tests must be case-insensitive — Chrome's `innerText` applies CSS `text-transform` (group headers render "TODAY").

## Web search (server + client)

- **Settings**: singleton `SearchConfig` row (id `"main"`; provider enum tavily/brave/searxng/duckduckgo/google_news, AES-256-GCM-encrypted apiKey, baseUrl override, maxResults 1-20). `GET/PUT /api/settings/search` (GET/PUT responses include a server-computed `configured` flag so the client never duplicates provider rules); `POST /api/settings/search/test` runs a live query (accepts unsaved form values). Search keys require `ENCRYPTION_KEY` like provider keys — reuse `requireEncryptionKey()`.
- **Service** (`server/src/llm/search.ts`): all five providers normalize to `SearchResult[]` (Tavily POST /search, Brave `x-subscription-token`, SearXNG `?format=json`, DuckDuckGo HTML scrape with redirect unwrapping, Google News RSS regex parse). DDG bot-challenge pages (HTTP 202 + challenge markup) raise a loud 429 SearchError with guidance — never silent empty results. `formatSearchContext()` builds the numbered `[1]…` source block injected as an extra **system message between systemPrompt and the user message**, instructing the model to cite inline. `SearchResult` is a type alias, not an interface — Prisma's `InputJsonValue` needs an implicit index signature.
- **Chat integration**: `webSearchEnabled: true` runs the search before the LLM call (20s timeout, abort-linked to client disconnect); unconfigured search → 400 with a Settings hint. SSE gets a `search_results` frame **before** `start`; non-stream JSON gains `searchSources`. Sources are persisted on the assistant message (`Message.searchSources` Json) and echoed by `GET /api/conversations/:id` so restored chats render citation chips.
- **Client**: composer Globe toggle (`aria-pressed`, disabled until `searchReady`); App holds `searchReady`/`webSearchOn`/`searchingWeb` — the "Searching web…" pill shows in the streaming row until the `search_results` frame lands (`attachSearchSources` reducer action locates the message by id). `SearchSources.tsx` renders a collapsible, default-collapsed list (letter avatar stands in for a favicon — zero third-party fetches). Settings → Web search section (`WebSearchSection.tsx`) notifies App via `onChanged` so the globe enables without a reload.
- **E2E trick**: `scripts/mock-openai.mjs` doubles as a fake Tavily API (`POST /search`, echoes the query into results), so both suites exercise the whole search path offline. Smoke configures search via the API *before* its page reload (the app reads `configured` at boot) and points baseUrl at `http://host.docker.internal:4098` (server container → host mock); it clears the key at cleanup.

## File attachments (server + client)

- **Schema**: `Attachment` table (id, filename, mimeType, size, kind enum text|image, extracted `content` for text/PDF, `storageKey` for images) with `messageId` FK cascading from Message. The old unused `Message.attachments Json?` column was dropped (Prisma 7 demanded explicit consent — `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` + `--accept-data-loss`, once).
- **Uploads** (`POST /api/files/upload`, multer memoryStorage, 15 MB/file, max 10): `server/src/uploads.ts` classifies by extension (text list + `.pdf` + image exts), cross-checks MIME for images, 415 otherwise; multer `LIMIT_FILE_SIZE` maps to 413 in the central error handler. Text files are stored as UTF-8 in `Attachment.content`; PDFs go through **pdf-parse v2** (`new PDFParse({data}) → getText()` — v2 is ESM-native, no createRequire hack needed); images are written to `UPLOAD_DIR` (bare metal: `server/uploads`, Docker: named `uploads` volume at `/uploads`). `GET /api/files/:id` serves image bytes (original MIME) or extracted text (text/plain); `DELETE /api/files/:id` removes row + disk file.
- **Docker gotcha**: the server image runs as `node`; the Dockerfile must `mkdir /uploads && chown node:node` **before** `USER node` so a fresh named volume inherits writable ownership (a root-owned volume left over from an earlier run needs `docker volume rm openchat_uploads` once).
- **Chat integration**: `attachmentIds: string[]` → unknown id 404s; text attachments become one filename-delimited system message (`--- Attached file: name (mime, N bytes) ---`, 20k chars/file, 80k total truncation guards); images become base64 `ContentPart`s on the user message. Rows are linked to the saved user message (`updateMany`), so conversation delete cascades them.
- **Multimodal adapters**: `LlmMessage.content` is now `string | ContentPart[]`; each adapter encodes per wire protocol (OpenAI `image_url` data URLs, Anthropic base64 `source` blocks, Gemini `inline_data`, Ollama parallel `images` array). Helpers: `textContent()` / `imageParts()`. The mock server handles array content and exposes `GET /debug/last-chat-request` so verify asserts the exact wire body.
- **Client**: Composer owns pending chips (upload-on-add via XHR for progress, per-chip error state, remove calls DELETE, object-URL thumbnails revoked on clear); `data-state`/`data-filename` attributes on chips make them E2E-addressable. Sent bubbles render `AttachmentView` (image thumbnails → lightbox with Escape-close; document chips open extracted text in a new tab). `attachmentUrl(id)` derives `/api/files/:id` client-side.
- **URL attachments** (`POST /api/files/fetch-url`, spec-06 AC-9/10): the composer has TWO attach options — paperclip (files) and link button (inline URL input, Enter submits / Escape cancels). Fetch is **server-side on purpose** (browsers block cross-origin fetches via CORS); `fetchUrlBytes()` in uploads.ts enforces http(s)-only (400), 20s timeout (504→surfaced as fetch error), 15MB streamed cap (413), then classifies by response Content-Type: text/HTML → `htmlToText()` (dependency-free regex strip; `<a href>` → "text (url)"; `<title>` becomes the filename), PDF → pdf-parse (422 corrupt), image → volume bytes. Response shape matches `/upload` (`{attachments:[dto]}`) so chips, `attachmentIds` context injection, persistence, and reload-restore all work unchanged. mock-openai serves fake pages at `/page/{text,html,image.png,binary}` for E2E; smoke drives the real URL input via `host.docker.internal:${MOCK_PORT}` (fetch happens inside the server container).

## Error-handling conventions (polish pass)

- **Network-level provider failures** (Ollama down, wrong base URL) are wrapped in `networkError()` in `adapters.ts` → "Could not reach the provider at <baseUrl> …" (502). AbortError/aborted signals pass through untouched; `LlmError`s are re-thrown as-is. `fetchModels` is wrapped the same way. Search failures go through `searchNetworkError()` in `search.ts`.
- **Upstream HTTP statuses** get human hints via `STATUS_HINTS` in adapters.ts (401 → check API key, 429 → rate limited, …), appended to the "Provider responded NNN" message.
- **Corrupt PDFs** → 422 "Could not parse <name> as PDF: …" (files route catches extract errors per file).
- **Client silent-failure sinks are gone**: ProvidersSection toggle/remove/save route through `runAction` (inline role=alert banner); App rename/delete/system-prompt failures raise toasts (`Toasts.tsx`, 6s auto-dismiss, App owns the stack). Provider-form and web-search errors were already inline.
- **verify-providers is self-healing**: it deletes any leftover "Mock OpenAI" provider at boot (a mid-run crash once poisoned later runs with a 409 duplicate-name cascade) and cleans up the conversation its unreachable-provider check creates. A crash now exits non-zero (`crashed` flag) instead of reporting a misleading "N/N passed".
- README.md is the user-facing doc (quick start, Ollama/LM Studio, web search, env table); AGENTS.md stays the internal architecture log.

## Test scripts

- `npm run verify:providers` — 59 API-level checks: boots `scripts/mock-openai.mjs` (:4098, requires Bearer auth so key encryption is exercised; also serves a fake Tavily `POST /search`, a fake Google News RSS `/rss/search`, a fake DDG challenge `/html/`, fake web pages at `/page/*`, and a `/debug/chat-requests` wire-inspection endpoint) + a bare-metal server (:3099), runs `db:push`, then provider CRUD / masked key / model discovery / SSE / abort / disabled-provider / wrong-key / encrypted-at-rest (via `docker exec psql`) / delete, conversation auto-create, client-id PKs, `?q=` search, PATCH, auto-title broadcast over the events channel, cascade delete, the full web-search path, file attachments (multipart upload kinds, 415/413 rejections, serving, filename-delimited text context, multimodal image_url encoding, message linking, DELETE cleanup), and URL attachments (fetch-url kinds, 400/415/502 rejections, chat-context injection). No Chrome needed. Ends by deleting its fixed-id test conversations.
- `npm run smoke:providers` — browser E2E (CDP, port 9223): auto-creates root `.env` with a random `ENCRYPTION_KEY` **and pins `POSTGRES_PASSWORD=openchat` to match the existing pgdata volume** (changing it would brick the volume's auth), rebuilds the stack, then drives the real UI: dropdown pick → streamed echo → Settings Test → bad-key error banner → URL `/c/:id` sync → Today grouping → inline rename (verified server-side) → reload resumes session → web search (globe toggle → sources chips) → file attachments (`DOM.setFileInputFiles` → chips → bubble thumbnails → lightbox → reload restore) → server search → confirm-delete. Auto-accepts `window.confirm` via `Page.handleJavaScriptDialog`. Cleans up its provider; conversations it creates are deleted by its own delete test.
- **Search-settings safety net** (`scripts/search-snapshot.mjs`, shared by both suites): the suites must exercise the search path with mock keys, but they must not destroy the user's real web-search config. Each suite snapshots the `SearchConfig` row via `docker exec psql` at boot and restores it verbatim at cleanup (the encrypted `apiKey` ciphertext is copied as an opaque blob — no plaintext key ever touches the scripts). If docker/psql is unavailable the snapshot is `undefined` and restore is skipped. **Do not add `PUT {apiKey:""}` cleanup to any suite** — that is what silently disabled the user's globe icon before this helper existed.
- `npm run smoke:client` — demo-responder UI suite; now wipes its Chrome profile per run (persisted localStorage otherwise leaks "· stopped" badges between runs).
- Both browser scripts wipe their profile dirs at start; keep new assertions independent of restored state.
- **Shared-database hardening** (the dev Postgres also holds the user's real providers/conversations, and suites must never assume an empty DB):
  - `verify-providers` self-heals at boot: deletes leftover fixed-name providers and fixed-id conversations (`e2e-convo`, `c`, `e2e-ws-convo`, `e2e-attach-convo` — every conversation it creates uses one of these ids). Assertions filter to its own fixtures (e.g. dropdown options are matched by model name, not count).
  - `mock-openai.mjs` keeps a ring buffer of chat bodies (`GET /debug/chat-requests`). Tests must search that log instead of reading `/debug/last-chat-request`: OpenChat fires an **async auto-title LLM call** after every brand-new conversation's first exchange, which overwrites lastChatRequest mid-assertion (~1-in-3 runs crashed on this race before the fix).
  - `smoke:client` (browser-smoke.mjs) asserts demo-responder canned text, which only runs with **zero enabled providers** — so it disables all enabled providers at boot and restores them at the end, with a `.smoke/provider-snapshot.json` snapshot that makes a crashed run self-heal on the next start. `smoke:providers` scopes its Test-button click to `[data-provider-name="Mock OpenAI"]` (attribute added in ProvidersSection.tsx) because the user's real provider row sorts first (createdAt asc).

## Client chat UI

- State lives in `client/src/lib/store.ts`: a pure `chatReducer` + debounced localStorage persistence (keys `openchat.conversations.v1`, `openchat.activeConversation.v1`, `openchat.preferredSelection.v1`). Message-scoped reducer actions locate their conversation **by message id**, so a stream keeps writing to its own conversation even if the user switches chats. `state.preferred` remembers the last dropdown pick and seeds new conversations / send-time fallback when no conversation has a valid selection.
- **`client/src/lib/demoStream.ts` is the no-provider fallback**: with zero enabled providers the app simulates a reply so the UI (and `smoke:client`) stays usable keyless. Real providers route through `chatStream()` in `client/src/lib/api.ts` (fetch + ReadableStream SSE parsing, AbortSignal) — keep both paths behind `resolveSelection()` in App.tsx.
- Markdown rendering: `client/src/lib/markdown.tsx` overrides react-markdown's `pre` (CodeBlock with one-click Copy), `a`, and `table`. The `table` override must render a real `<table>` inside a scroll wrapper — replacing it with a bare `<div>` breaks table layout. GFM via remark-gfm; code highlighting via rehype-highlight; the `highlight.js/styles/github-dark.css` theme is imported in `main.tsx`; element styling lives in `index.css` under `.markdown`.
- Composer: Enter-to-send is guarded against IME (`event.nativeEvent.isComposing`); auto-grow via `useLayoutEffect`. Exposing `focus()`/`scrollToBottom()` uses the React 19 ref-as-prop pattern (`ref?: Ref<Handle>` in props + `useImperativeHandle`).
- Responsive sidebar: one `sidebarOpen` state in `App.tsx` + `useMediaQuery("(min-width: 768px)")`; the same `<aside>` is CSS-switched between a fixed slide-over drawer (mobile) and a static column (desktop).
- lucide-react 1.x dropped some deprecated aliases (e.g. `Trash2` no longer exists — use `Trash`). Verify an icon exists before using it: `grep "declare const <Name>" node_modules/lucide-react/dist/lucide-react.d.ts`.
- The Vite build warning "Some chunks are larger than 500 kB" is expected (highlight.js + react-markdown) — not an error; optimize later if it matters.
- Smoke-test gotcha: when scripting browser tests, wait for the Stop button to disappear between sends; waiting only for final reply text is racy because trailing stream tokens are still in flight (the app correctly refuses a second concurrent stream).

## Environment quirks on this machine

- System `/usr/bin/git` is blocked by the unaccepted Xcode CLT license (`sudo xcodebuild -license accept` needs the user's password). Until then, git commands fail; `brew install git` also refuses. The repo is **not yet a git repository** — run `git init` once the license is accepted.
- Docker Desktop must be running before `docker compose` works.
