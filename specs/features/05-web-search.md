# Spec-05: Web search — Phase 5

- **Status:** Implemented
- **Phase:** 5
- **Owning area:** mixed (server search service + client composer)
- **Depends on:** Spec-03 (encryption helpers), `02-api-contract.md`
- **Last reviewed:** 2026-12-21

## Goal

Let the user ground answers in live web results: pick a search provider in
Settings, toggle a Globe button in the composer, and get cited, numbered
sources rendered as chips under the reply — persisted with the conversation.

## User Stories

- As a user, I want to enable web search per message so answers can cite
  current information.
- As a user, I want to choose my search backend (Tavily, Brave, SearXNG,
  DuckDuckGo, Google News) including a self-hosted SearXNG.
- As a user without any API key, I want news/current-events queries to return
  real headlines — Google News RSS is keyless and bot-detection-free.
- As a user, I want to see which sources were used, collapsed by default so
  it doesn't crowd the chat.
- As a user, I want my search API key encrypted like provider keys.

## Acceptance Criteria (Given/When/Then)

- **AC-1** — Given search is configured, When a message is sent with
  `webSearchEnabled: true`, Then a search runs BEFORE the LLM call (20s
  timeout, abort-linked to client disconnect) and results are injected as an
  extra **system message between systemPrompt and the user message**
  (`formatSearchContext`: numbered `[1]…` block + cite-inline instructions).
- **AC-2** — Given a web-searched message, When streaming, Then a
  `search_results` SSE frame arrives **before** `start`; non-stream JSON gains
  `searchSources`.
- **AC-3** — Given web search is NOT configured, When the user toggles the
  Globe, Then the composer disables it until configured; if forced via API,
  the server returns 400 with a Settings hint.
- **AC-4** — Given the five providers, When a search runs, Then each is
  normalized to `SearchResult[]` (Tavily POST /search, Brave
  `x-subscription-token`, SearXNG `?format=json`, DuckDuckGo HTML scrape with
  redirect unwrapping, Google News RSS `/rss/search?q=` XML parse).
- **AC-4b** — Given DuckDuckGo serves a bot-challenge page (HTTP 202 +
  challenge markup, no `result__a` links), When a search runs, Then the server
  fails with an actionable 429-style error naming the provider (never silent
  empty/garbage results).
- **AC-5** — Given sources persisted on the assistant message
  (`Message.searchSources` Json), When the conversation is reopened, Then
  citation chips render (collapsible, default-collapsed; letter avatars stand
  in for favicons — zero third-party fetches).
- **AC-6** — Given the Settings → Web search form, When saved/tested, Then
  the server-computed `configured` flag drives the UI (client never
  duplicates provider rules), the Test endpoint accepts unsaved form values,
  and `onChanged` notifies App so the Globe enables without a reload.
- **AC-7** — Given a search key with no `ENCRYPTION_KEY`, Then saving returns
  400 (same rule as provider keys — `requireEncryptionKey()`).

### Verification mapping

| AC | How it is verified | Status |
|----|--------------------|--------|
| AC-1..AC-4, AC-7 | `verify:providers` (full web-search path; mock-openai doubles as fake Tavily + fake Google News RSS) | ✅ verified |
| AC-4b | `verify:providers` (mock serves a fake DDG challenge page → loud 429) | ✅ verified |
| AC-5 | `verify` (searchSources echoed by GET detail) + `smoke:providers` (chips) | ✅ verified |
| AC-6 | `smoke:providers` (Settings section) + `smoke:client` (globe toggle) | ✅ verified |

## Edge Cases & Failure Modes

- Search failure → `searchNetworkError()` in search.ts (humanized); timeout →
  504 "Web search timed out".
- `SearchResult` is a type alias, not an interface — Prisma's
  `InputJsonValue` needs an implicit index signature; don't "clean it up".
- DuckDuckGo has no API key: scraping only, most fragile adapter; SearXNG
  needs a baseUrl.
- E2E: `mock-openai.mjs` serves a fake Tavily `POST /search` echoing the
  query; smoke configures search via the API *before* page reload (the app
  reads `configured` at boot) and points baseUrl at
  `http://host.docker.internal:4098` (server container → host mock); cleanup
  clears the key.

## Non-Goals

- No per-conversation search-memory / RAG over past chats.
- No result re-ranking or caching layer.
- No click-through prefetch of source pages (chips are links only).

## Changelog

- 2026-12-21 — spec written from the implemented search path during the SDD audit.