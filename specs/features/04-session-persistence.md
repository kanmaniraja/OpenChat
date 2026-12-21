# Spec-04: Session persistence — Phase 4

- **Status:** Implemented
- **Phase:** 4
- **Owning area:** mixed (server routes + client store)
- **Depends on:** Spec-03, `01-database-schema.md`, `02-api-contract.md`
- **Last reviewed:** 2026-12-21

## Goal

Conversations survive reloads and are findable: the client's ids ARE the
server's primary keys (no id mapping), the sidebar searches title + message
content, deep links resume sessions, and brand-new conversations get an
LLM-written title broadcast to all open tabs.

## User Stories

- As a user, I want my chat history to still be there after a reload or
  restart.
- As a user, I want to search my past conversations from the sidebar.
- As a user, I want a descriptive title on new chats without typing one.
- As a user, I want to rename/delete conversations and set a system prompt.
- As a user, I want a shared URL (`/c/:id`) to open the same conversation.

## Acceptance Criteria (Given/When/Then)

- **AC-1** — Given the client mints UUIDs (`uid()`) for conversations and
  messages and sends them on `POST /api/chat`, Then the server uses them as
  primary keys verbatim (cuid fallback when omitted) — client and server
  agree on identity by construction.
- **AC-2** — Given a deleted conversation that the client still references,
  When the user sends again, Then the chat route self-heals by upserting the
  conversation row (no 404 dead-end).
- **AC-3** — Given several conversations, When the sidebar lists them, Then
  they are ordered by `updatedAt desc` (max 200) and grouped Today/etc.
- **AC-4** — Given `?q=foo`, When the sidebar search runs, Then the server
  filters title + message content case-insensitively and merges with local
  demo-mode matches; offline falls back to client-side filtering.
- **AC-5** — Given the first exchange in a brand-new conversation, Then an
  async auto-title LLM call (same provider/model, 30s timeout) persists a
  3–6 word title and broadcasts `{type:"conversation.title"}` on
  `/api/conversations/events`; failure is silent (heuristic `titleFromText`
  stands).
- **AC-6** — Given a rename/rename/delete/system-prompt change on a
  `persisted` conversation, Then the mutation goes to the API and failures
  raise a toast (no silent failure).
- **AC-7** — Given URL `/c/:id`, When the app boots, Then it resumes that
  conversation (fetching messages if unknown); back/forward works (popstate).
- **AC-8** — Given a completed/aborted/errored stream, Then the assistant
  message is persisted (complete, partial on abort, partial on error).
- **AC-9** — Given two browser tabs, When one triggers auto-title, Then both
  see the title update via the SSE events channel (heartbeat keeps nginx from
  closing idle connections).

### Verification mapping

| AC | How it is verified | Status |
|----|--------------------|--------|
| AC-1, AC-2, AC-4, AC-5, AC-8 | `verify:providers` (client-id PKs, `?q=`, auto-title broadcast, cascade) | ✅ verified |
| AC-3, AC-6, AC-7, AC-9 | `smoke:providers` (URL sync, Today grouping, inline rename verified server-side, reload resumes) | ✅ verified |
| Demo-mode sidebar behavior | `smoke:client` | ✅ verified |

## Edge Cases & Failure Modes

- **Auto-title race in tests**: the title LLM call is async and hits the same
  mock as the chat under test — E2E wire assertions must search the mock's
  ring buffer (`GET /debug/chat-requests`), never assume request order.
- Shared dev database: suites must never assume an empty DB; verify
  self-heals fixed-id fixtures at boot (`e2e-convo`, `c`, `e2e-ws-convo`,
  `e2e-attach-convo`).
- `GET /events` must stay registered before `GET /:id` or "events" is captured
  as an id.
- localStorage remains the offline cache / demo-mode store; `hydrateServer`
  lets the server win for persisted conversations.
- Deleted conversation cascade removes messages + attachment rows, but image
  bytes on disk are not purged (accepted; see Spec-06 edge cases).

## Non-Goals

- **Conversation history is persisted but NOT sent to the model.** The LLM
  receives systemPrompt (+ search/attachment context) + the current message
  only. Wiring history into the context window is a deliberate future phase —
  when it happens, spec it here first (this is the single most likely
  "spec drift" trap in the repo).
- No multi-user isolation yet (Phase 7).
- No message-level editing/branching UI beyond edit-and-resend.

## Changelog

- 2026-12-21 — spec written from the implemented persistence layer during the SDD audit.