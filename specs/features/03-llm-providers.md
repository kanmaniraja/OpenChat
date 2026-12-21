# Spec-03: LLM providers — Phase 3

- **Status:** Implemented
- **Phase:** 3
- **Owning area:** mixed (server adapters + client settings)
- **Depends on:** `01-database-schema.md` (ProviderConfig), `02-api-contract.md`
- **Last reviewed:** 2026-12-21

## Goal

Let the user configure any number of LLM backends (OpenAI, Anthropic, Google,
Ollama, any OpenAI-compatible server incl. LM Studio) and chat with them,
with API keys encrypted at rest and never echoed.

## User Stories

- As a user, I want to add providers through Settings so I'm not editing env
  files or the database by hand.
- As a user, I want a Test button so I find out immediately if a base URL or
  key is wrong.
- As a user, I want my API keys encrypted in the database so a DB leak doesn't
  expose them.
- As a user with LM Studio, I want `http://host:1234` and
  `http://host:1234/v1` to both work without reading bug trackers.

## Acceptance Criteria (Given/When/Then)

- **AC-1** — Given `ENCRYPTION_KEY` is set, When a provider is saved with an
  API key, Then the stored value is an `enc:v1:` AES-256-GCM blob and every
  read exposes only `maskSecret()` output (`sk-...abcd`). Without
  `ENCRYPTION_KEY`, saving a key returns 400.
- **AC-2** — Given two providers with the same name, When the second is
  created, Then the API returns 409.
- **AC-3** — Given a saved provider, When `POST /api/providers/:id/test`
  succeeds, Then the row's `models` Json cache is refreshed and the client's
  model dropdown reads that cache.
- **AC-4** — Given any of the four wire protocols (OpenAI-compatible SSE,
  Anthropic typed SSE, Google Gemini SSE, Ollama NDJSON), When the user sends
  a message, Then deltas are normalized to one async generator of text
  (adapters.ts) and stream identically in the UI.
- **AC-5** — Given an unreachable provider or wrong base URL, When the user
  chats or tests, Then the error names the base URL and suggests checking it
  (502 / inline banner) — no raw fetch-failure dumps.
- **AC-6** — Given an upstream HTTP error (401/403/429/...), Then the human
  message appends the `STATUS_HINTS` guidance (check API key, rate limited,
  …).
- **AC-7** — Given an LM Studio base URL without `/v1` (its server answers
  unknown paths with HTTP 200 + error JSON, lmstudio-bug-tracker#618), When
  the user chats, Then the adapter detects the 200-with-error-JSON body,
  retries once with `/v1` appended, and succeeds. A pasted full endpoint URL
  (`.../chat/completions`) is normalized by `resolveBaseUrl`.
- **AC-8** — Given `ENCRYPTION_KEY` is rotated/removed, Then stored keys
  degrade to `••••` masks instead of crashing every read.
- **AC-9** — Given a disabled provider, When the user tries to chat with it,
  Then the API returns 400 naming the provider.

### Verification mapping

| AC | How it is verified | Status |
|----|--------------------|--------|
| AC-1..AC-3, AC-8, AC-9 | `npm run verify:providers` (48 checks) | ✅ verified |
| AC-4 | verify (all four protocols via mock + live LM Studio) | ✅ verified |
| AC-5, AC-6 | verify (unreachable-provider + wrong-key checks) | ✅ verified |
| AC-7 | verify section 27b (3 checks; mock emulates the quirk) + live LM Studio 10.0.0.136:1234 | ✅ verified 2026-12-21 |
| AC-1 (UI path) | `smoke:providers` (Settings Test → bad-key banner) | ✅ verified |

## Edge Cases & Failure Modes

- **LM Studio quirk** (AC-7): unknown paths → 200 + error JSON, not 404.
  `fetchOpenAIEndpoint()` treats 200-with-error-JSON as an error; heal retries
  with `/v1` only for LM Studio's exact message with a path-less base URL.
  `openai_compatible` type **requires** an explicit baseUrl.
- Key rotation makes stored keys undecryptable → masks degrade to `••••`
  (never a 500).
- Provider deletion leaves `Conversation.providerId` dangling (no FK by
  design); the client's `resolveSelection()` falls back to the preferred
  selection or demo mode.
- Multimodal content: `LlmMessage.content` is `string | ContentPart[]`; each
  adapter encodes per wire protocol (OpenAI `image_url` data URLs, Anthropic
  base64 `source`, Gemini `inline_data`, Ollama `images` array).
- Mock server (`scripts/mock-openai.mjs`) requires Bearer auth so the key
  encryption path is genuinely exercised by verify.

## Non-Goals

- No per-provider usage/cost tracking, no streaming of tool calls.
- No provider-side fallback chains (one provider per message).
- No OAuth/provider browser flows — API keys and base URLs only.

## Changelog

- 2026-12-21 — spec written from the implemented adapters during the SDD audit.