# Spec-02: Chat UI — Phase 2

- **Status:** Implemented
- **Phase:** 2
- **Owning area:** client
- **Depends on:** Spec-03 (providers feed the composer), `02-api-contract.md`
- **Last reviewed:** 2026-12-21

## Goal

A responsive chat interface: conversation sidebar with search, streaming
markdown responses, provider/model selection, stop/regenerate/edit controls,
and a usable experience with zero configuration (demo responder) or with real
providers.

## User Stories

- As a user, I want to pick a provider and model from a dropdown so I can talk
  to any configured backend.
- As a user, I want to see tokens stream in as they arrive so long answers
  don't feel frozen.
- As a user, I want to stop a generation, regenerate, or edit my last message
  so I can iterate.
- As a user on a phone, I want the sidebar to be a drawer so the chat stays
  usable.
- As a user with no providers configured, I want the app to still respond so
  I can explore it.

## Acceptance Criteria (Given/When/Then)

- **AC-1** — Given at least one enabled provider with models, When the user
  sends a message, Then the assistant reply streams token-by-token into the
  active conversation and the Stop button is visible while streaming.
- **AC-2** — Given a streaming reply, When the user clicks Stop, Then the
  stream halts, the partial message is persisted server-side, and the UI
  allows a new send.
- **AC-3** — Given any assistant reply, When the user clicks Regenerate or
  edits their message, Then a new exchange replaces/continues correctly and
  only one stream runs at a time.
- **AC-4** — Given markdown in a reply (code fences, tables, lists), Then it
  renders with syntax highlighting (rehype-highlight + github-dark theme),
  copy-button code blocks, and real `<table>` layout inside a scroll wrapper.
- **AC-5** — Given zero enabled providers, When the user sends, Then the demo
  responder (`demoStream.ts`) simulates a reply so the UI stays usable
  keyless.
- **AC-6** — Given a wide viewport (≥768px), Then the sidebar is a static
  column; given a narrow viewport, Then the same `<aside>` becomes a fixed
  slide-over drawer driven by one `sidebarOpen` state + `useMediaQuery`.
- **AC-7** — Given the user types in a non-Latin IME, When they press Enter,
  Then the message is NOT sent mid-composition (`isComposing` guard).
- **AC-8** — Given an error from the API (bad key, provider down), Then a
  toast (`Toasts.tsx`, 6s auto-dismiss) or inline `role=alert` banner appears
  — no silent failures.
- **AC-9** — Given the composer's Enter key, Then the textarea auto-grows
  (`useLayoutEffect`) and Shift+Enter inserts a newline.

### Verification mapping

| AC | How it is verified | Status |
|----|--------------------|--------|
| AC-1..AC-4, AC-6..AC-9 | `npm run smoke:client` (CDP-driven Chrome E2E) | ✅ verified |
| AC-5 | `smoke:client` demo-mode isolation (disables providers at boot) | ✅ verified |
| AC-1 (real provider) | `npm run smoke:providers` against Mock OpenAI | ✅ verified |

## Edge Cases & Failure Modes

- Trailing stream tokens still in flight after "final" text arrives: the app
  correctly refuses a concurrent second stream; E2E scripts must wait for the
  Stop button to disappear, not just for text.
- Chrome's `innerText` applies CSS `text-transform` — sidebar text assertions
  must be case-insensitive (group headers render "TODAY").
- localStorage persistence (`openchat.conversations.v1` etc.) is an offline
  cache / demo store; the server is the source of truth for persisted
  conversations (`hydrateServer` merge: server wins).
- lucide-react 1.x dropped deprecated aliases (`Trash2` → `Trash`); verify an
  icon exists before using it.
- The Vite "chunks larger than 500 kB" build warning is expected
  (highlight.js + react-markdown).

## Non-Goals

- No client-side router library (App.tsx syncs `activeId` ↔ `/c/:id` with
  pushState/replaceState + popstate; nginx serves deep links).
- No virtualized message list (500-message cap per fetch server-side).
- No i18n, no themes beyond the Tailwind defaults.
- Sending conversation history to the model is explicitly out of scope here
  (see Spec-04 Non-Goals).

## Changelog

- 2026-12-21 — spec written from the implemented UI during the SDD audit.