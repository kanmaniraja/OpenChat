# Spec-06: File attachments — Phase 6

- **Status:** Implemented
- **Phase:** 6
- **Owning area:** mixed (server uploads + client composer/bubbles)
- **Depends on:** Spec-03 (multimodal adapters), `01-database-schema.md`
- **Last reviewed:** 2026-12-21

## Goal

Let users attach files to a message: text-ish files and PDFs become extracted
text context for the model; images become native multimodal content parts;
everything is persisted with the conversation and rendered back in bubbles.

## User Stories

- As a user, I want to attach a .txt/.md/.csv/.json/source file or a PDF and
  ask questions about it.
- As a user, I want to attach an image and have vision-capable models see it.
- As a user, I want to see upload progress and per-chip errors.
- As a user, I want attachments to reappear when I reopen the conversation.
- As a user, I want to paste a URL and have its content fetched and attached
  to my message (two attach options: Files and URL).

## Acceptance Criteria (Given/When/Then)

- **AC-1** — Given `POST /api/files/upload` (multipart, field `files`, ≤10
  files, ≤15 MB each), Then each file is classified by extension with a MIME
  cross-check for images: text-ish → UTF-8 `Attachment.content`; `.pdf` →
  pdf-parse v2 extracted text (stored as kind `text`); images → original bytes
  under `UPLOAD_DIR` with `storageKey`.
- **AC-2** — Given an unsupported type, oversized file, or zero files, Then
  the API returns 415 / 413 / 400 respectively with an actionable message.
- **AC-3** — Given a corrupt PDF, Then 422 "Could not parse <name> as PDF:
  …" (per-file catch in the files route).
- **AC-4** — Given `attachmentIds` on `POST /api/chat`, Then unknown ids
  404; text attachments become ONE filename-delimited system message
  (`--- Attached file: name (mime, N bytes) ---`, 20k chars/file, 80k total
  truncation guards); images become base64 `ContentPart`s on the user message
  (encoded per wire protocol by each adapter).
- **AC-5** — Given attachments linked to a saved user message, When the
  conversation is deleted, Then attachment rows cascade (DB) — image bytes on
  disk are NOT purged (accepted trade-off, see Edge cases).
- **AC-6** — Given a sent bubble with attachments, Then images render as
  thumbnails → lightbox (Escape closes); document chips open the extracted
  text in a new tab (`GET /api/files/:id` serves text/plain for those).
- **AC-7** — Given the composer, Then chips upload on add via XHR (progress),
  show per-chip error state, remove via `DELETE /api/files/:id` (row + disk
  file), and object-URL thumbnails are revoked on clear.
- **AC-8** — Given a reload, Then attachments restored from
  `GET /api/conversations/:id` render (thumbnails/chips) via
  `attachmentUrl(id)` → `/api/files/:id`.
- **AC-9** — Given the composer, Then there are TWO attach options: the
  paperclip (Files, existing flow) and a link button (URL) that toggles an
  inline URL input; Enter submits, Escape cancels, and URL chips count toward
  the same 10-chip cap with the same per-chip error/remove behavior.
- **AC-10** — Given `POST /api/files/fetch-url` `{url}`, Then the server
  fetches it (http/https only → else 400; 20s timeout → 504; >15 MB → 413;
  unsupported content type → 415) and stores it exactly like an upload:
  text pages → readable text (HTML is stripped of script/style/tags), PDFs →
  pdf-parse text (corrupt → 422), images → bytes under `UPLOAD_DIR`; the
  response shape matches `POST /upload` (`{attachments:[dto]}`), and the
  fetched row flows through the same `attachmentIds` chat pipeline (AC-4).

### Verification mapping

| AC | How it is verified | Status |
|----|--------------------|--------|
| AC-1..AC-5 | `verify:providers` (multipart kinds, 415/413/422, serving, delimited context, multimodal `image_url` wire body via ring-buffer search, message linking, DELETE cleanup) | ✅ verified |
| AC-6..AC-8 | `smoke:providers` (`DOM.setFileInputFiles` → chips → thumbnails → lightbox → reload restore) | ✅ verified |
| AC-9..AC-10 | `verify:providers` (fetch-url: text/html/image kinds, 400/415/502 rejections, chat context injection) + `smoke:providers` (URL input → chip → send → bubble) | ✅ verified |

## Edge Cases & Failure Modes

- multer `LIMIT_FILE_SIZE` maps to 413 in the central error handler; memory
  storage means the whole batch is buffered — the 10-file/15 MB caps bound it.
- Docker: server image runs as `node`; Dockerfile must `mkdir /uploads &&
  chown node:node` **before** `USER node` or a fresh named volume is
  root-owned. A root-owned volume from an older run needs
  `docker volume rm openchat_uploads` once.
- Orphaned image bytes: cascade-deleted Attachment rows don't trigger disk
  cleanup. Accepted for now; a periodic GC is a plausible Phase 9+ spec.
- PDFs are stored as kind `text` (extracted text only; original bytes are not
  retained) — `GET /api/files/:id` serves text/plain for them by design.
- E2E chips are addressed via `data-state`/`data-filename` attributes.

## Non-Goals

- No audio/video attachments, no office documents (.docx/.xlsx) — PDF and
  text-ish only.
- No client-side compression/resizing of images.
- No content-addressed dedupe storage.

## Changelog

- 2026-12-21 — spec written from the implemented upload path during the SDD audit.
- 2026-12-22 — AC-9/AC-10: URL attachments (`POST /api/files/fetch-url`,
  server-side fetch so CORS never blocks it; two composer attach options).