# 02 — API contract

- **Status:** Approved (routes marked **PLANNED — Phase 7** are Draft)
- **Phase:** 0 (foundation)
- **Owning area:** server

## Global conventions

- Base path `/api`. All bodies are JSON unless stated (`multipart/form-data`
  for uploads only).
- Errors: `{ "error": string }` with a human-safe message (no stack traces,
  never secrets). Status codes: 400 validation, 404 missing row, 409 unique
  conflict, 413 upload too large, 415 unsupported type, 422 unparseable
  content, 502 upstream unreachable, 503 degraded dependency, 504 search
  timeout.
- Auth: **none today** — the API is single-tenant on a LAN. Phase 7
  (`features/07-auth-and-isolation.md`) adds bearer auth + per-user
  isolation; routes marked PLANNED below are its contract.
- Client transport: same-origin `/api` (Vite proxy in dev, nginx in Docker).
  See `00-architecture.md` for networking.

## GET /api/health — Implemented

| | |
|---|---|
| Auth | none |
| 200 | `{ status: "ok", db: "up", timestamp, uptime }` |
| 503 | `{ status: "degraded", db: "down", timestamp, uptime, error }` |

The client polls this every 15s (`useHealth`).

## /api/providers — Implemented

All responses use the `ProviderDto` shape:
`{ id, name, type, baseUrl, apiKeyMasked, hasApiKey, defaultModel, models: string[], isEnabled, createdAt, updatedAt }`.
**The raw API key is never returned**; `apiKeyMasked` is `sk-...wxyz`-style
or `••••` when the stored key can't be decrypted with the current
`ENCRYPTION_KEY` (rotated/missing).

| Route | Behavior | Errors |
|-------|----------|--------|
| `GET /` | all providers, `createdAt asc` | — |
| `POST /` | create. `name`+`type` required; `apiKey` (non-empty) requires `ENCRYPTION_KEY`. `apiKey: ""` clears. `isEnabled` defaults true | 400 validation; 409 duplicate `name` (P2002) |
| `PATCH /:id` | partial update; `apiKey: ""` clears, omitted leaves untouched | 400; 404; 409 |
| `DELETE /:id` | delete row | 404; 204 on success |
| `POST /:id/test` | connectivity check + model discovery; **caches model ids on the row** (`models` Json) | always 200: `{ ok: true, models, count, latencyMs }` or `{ ok: false, error, latencyMs }` (15s timeout) |

`type` must be one of `openai | anthropic | google | ollama |
openai_compatible` (API-facing spelling: "openai-compatible"). `baseUrl`
convention: API root without trailing endpoint paths — the resolver strips
pasted `/chat/completions`-style suffixes and auto-heals LM Studio's
missing-`/v1` case (see `features/03-llm-providers.md`).

## /api/conversations — Implemented

`ConversationSummary` shape:
`{ id, title, provider, providerId, model, systemPrompt, messageCount, createdAt, updatedAt }`.

| Route | Behavior | Errors |
|-------|----------|--------|
| `GET /?q=` | summaries, `updatedAt desc`, max 200. `q` filters title + message content, case-insensitive | — |
| `GET /events` | **SSE broadcast channel** (conversation-level events; heartbeat `: ping` every 25s). Registered BEFORE `/:id` — route order is load-bearing | — |
| `GET /:id` | summary + `messages: [{ id, role, content, searchSources, attachments: [{id, filename, mimeType, size, kind}], createdAt }]` (messages `createdAt asc`, max 500) | 404 |
| `PATCH /:id` | update `title` (non-empty, ≤200 chars), `systemPrompt` (string\|null), `model` (string) | 400; 404 (P2025) |
| `DELETE /:id` | delete; messages cascade via FK; attachment rows cascade; image bytes on disk are NOT purged (known edge case) | 404; 204 |

Events channel frames: `{type:"hello"}` on connect, then broadcasts such as
`{type:"conversation.title", conversationId, title}`.

## POST /api/chat — Implemented (the core endpoint)

Request body:

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `message` | string | yes | non-empty after trim |
| `providerId` | string | yes | must exist and be enabled |
| `model` | string | yes | |
| `conversationId` | string | no | client-minted id used as PK; server creates/self-heals the row; omitted → server cuid, returned in frames |
| `clientId` / `assistantId` | string | no | client-minted message PKs |
| `stream` | boolean | no | default true; `false` → single JSON response |
| `systemPrompt` | string | no | |
| `webSearchEnabled` | boolean | no | default false; requires configured search (else 400 with Settings hint) |
| `attachmentIds` | string[] | no | uploaded attachment ids; unknown id → 404 |

Pre-stream errors (all `400/404` JSON `{error}`): missing fields 400;
`systemPrompt`/`webSearchEnabled`/`attachmentIds` wrong types 400; provider
unknown 404; provider disabled 400; attachment missing 404; search not
configured 400; search timeout 504; search/upstream failure → the upstream's
humanized status (network failure 502).

**SSE response** (`stream !== false`): headers `text/event-stream`,
`X-Accel-Buffering: no`; frames are `data: {json}\n\n`:

| Frame | When | Payload |
|-------|------|---------|
| `search_results` | first, only when web search ran | `{ type, sources: SearchResult[] }` — emitted **before** `start` |
| `start` | stream begins | `{ type, conversationId }` |
| `delta` | per text chunk | `{ type, text }` |
| `done` | normal completion | `{ type, finishReason: "stop", conversationId }` |
| `error` | upstream failure mid-stream | `{ type, message }` (then stream ends) |

Abort handling: client disconnect is detected via `res.on("close")` +
`!res.writableEnded` (NOT `req.on("close")` — that fires when the body is
read). On abort the partial assistant message is still persisted; no `done`
frame is sent.

**JSON response** (`stream === false`): `{ content, finishReason: "stop",
conversationId, searchSources? }`.

Persistence: user message saved before streaming; assistant message saved at
stream end (complete, partial on abort, partial on error); attachments linked
to the user message (`updateMany`); first exchange of a brand-new conversation
triggers a background auto-title LLM call → persisted + broadcast as
`conversation.title` on `/api/conversations/events`.

**Context window (current, deliberate):** systemPrompt (+ search context
system message, + attachment-context system message) + current user message
only. **Conversation history is persisted but NOT sent to the model** — see
Non-Goals in `features/04-session-persistence.md`.

Message ordering sent to the LLM: `systemPrompt` → search-context system
message → attachment-context system message → user message (content is a
string, or `[{type:"text"}, {type:"image",...}]` parts when images attached).

## /api/settings/search — Implemented

Singleton row id `"main"`.

| Route | Behavior | Errors |
|-------|----------|--------|
| `GET /` | `{ provider, configured, hasApiKey, apiKeyMasked, baseUrl, maxResults }` — `configured` is server-computed (client never re-implements provider rules) | — |
| `PUT /` | partial update; `apiKey: ""` clears (needs `ENCRYPTION_KEY`); `maxResults` integer 1–20; `provider` ∈ search providers | 400 validation; no-fields 400 |
| `POST /test` | runs a live query ("openchat web search test", 15s timeout) using stored settings overlaid with unsaved form values; always 200: `{ ok: true, count, latencyMs, results: top-5 }` or `{ ok: false, error, latencyMs }` | — |

## /api/files — Implemented

| Route | Behavior | Errors |
|-------|----------|--------|
| `POST /upload` | `multipart/form-data`, field `files` (repeatable, ≤10 files, ≤15 MB each). Classifies by extension + MIME cross-check; text-ish → UTF-8 `content`; PDF → pdf-parse v2 extracted text (stored as kind `text`); images → bytes on `UPLOAD_DIR` (`storageKey`) | 400 no files; 415 unsupported type; 413 >15 MB (multer limit → central handler); 422 corrupt PDF |
| `GET /:id` | images: original bytes with original MIME; text/PDF: extracted text as `text/plain`. `Cache-Control: private, max-age=86400` (immutable per id) | 404 |
| `DELETE /:id` | delete row + disk file (images) | 404; 204 |
| `POST /fetch-url` | JSON `{url}` (http/https). Server-side fetch: 20s timeout, ≤15 MB, classify by response Content-Type + URL extension — text/HTML → readable text (HTML stripped of script/style/tags), PDF → pdf-parse text, image → bytes on `UPLOAD_DIR`. Returns `{attachments:[dto]}` like `/upload`; the row flows through the same `attachmentIds` chat pipeline | 400 bad/non-http URL; 415 unsupported type; 413 >15 MB; 504 timeout; 502 unreachable |

Upload happens **before** send; rows are linked to the user message by the
chat route, so conversation delete cascades the rows. URL-fetched rows behave
identically (fetch happens client-triggered via the composer's URL option).

## PLANNED — Phase 7: /api/auth/* (DRAFT — not implemented)

Contract frozen ahead of implementation; see
`features/07-auth-and-isolation.md`. Until Phase 7 lands, these routes must
not exist (an unknown `/api/*` path returns the JSON 404 from `app.ts`).

| Route | Target behavior |
|-------|-----------------|
| `POST /api/auth/register` | `{ email, password, name? }` → 201 `{ user, accessToken, refreshToken }`; 409 duplicate email; gated by `ALLOW_REGISTRATION`; rate-limited |
| `POST /api/auth/login` | `{ email, password }` → 200 same shape; 401 bad credentials; rate-limited |
| `POST /api/auth/refresh` | `{ refreshToken }` → rotates the refresh token (old one revoked), returns new pair |
| `POST /api/auth/logout` | bearer auth → revokes the presented refresh token; 204 |
| `GET /api/auth/me` | bearer auth → `{ id, email, name }` |

Rules that come with it (AGENTS.md Security Invariants): password hashes never
leave the server; refresh tokens stored hashed; every user-owned route gains
`where: { userId: req.user.id }`; rate limiting stays on login/register.