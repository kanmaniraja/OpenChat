# 01 — Database schema (Prisma 7 / PostgreSQL)

- **Status:** Approved (the "PLANNED — Phase 7" blocks are Draft until auth lands)
- **Phase:** 0 (foundation)
- **Owning area:** server
- **Source of truth:** `server/prisma/schema.prisma`. This document mirrors it
  exactly; if the schema changes, change this file in the same commit.

## Conventions

- All ids are `String @id @default(cuid())` **except** `Attachment.id`
  (server-minted, no default) and `SearchConfig.id` (fixed `"main"`).
- Timestamps: `createdAt DateTime @default(now())`,
  `updatedAt DateTime @updatedAt` on every row that can change.
- Secrets (`ProviderConfig.apiKey`, `SearchConfig.apiKey`) are stored only as
  `enc:v1:` + base64(iv12 ‖ authTag16 ‖ ciphertext) AES-256-GCM blobs. Raw
  secrets must never appear in any response (AGENTS.md Security Invariants).
- Enums: `ProviderType` (openai, anthropic, google, ollama,
  openai_compatible — the API-facing name is "openai-compatible"; enum values
  cannot contain dashes), `SearchProvider` (tavily, brave, searxng,
  duckduckgo, google_news), `AttachmentKind` (text, image).

## Current models (Implemented)

### SearchConfig — singleton web-search settings

| Field | Type | Notes |
|-------|------|-------|
| id | String @id @default("main") | singleton row id is literally `"main"` |
| provider | SearchProvider @default(tavily) | |
| apiKey | String? | AES-256-GCM encrypted when `ENCRYPTION_KEY` is set |
| baseUrl | String? | self-hosted SearXNG (or proxy) override |
| maxResults | Int @default(5) | API-validated range 1–20 |
| updatedAt | DateTime @updatedAt | |

### User — exists but UNUSED (auth not wired up)

| Field | Type | Notes |
|-------|------|-------|
| id | String @id @default(cuid()) | |
| email | String @unique | |
| name | String? | |
| createdAt / updatedAt | DateTime | |

No other table references `User` yet. **PLANNED — Phase 7**: relations and
`userId` ownership columns land with `features/07-auth-and-isolation.md`.

### Conversation

| Field | Type | Notes |
|-------|------|-------|
| id | String @id @default(cuid()) | client may mint the id (client-id-as-PK) |
| title | String @default("New chat") | heuristic first, then LLM auto-title |
| provider | String | provider *type* at last use (denormalized for display) |
| providerId | String? | ProviderConfig.id at last use (no FK — providers may be deleted) |
| model | String | |
| systemPrompt | String? | |
| createdAt / updatedAt | DateTime | `@@index([updatedAt])` backs the sidebar's "newest activity first" ordering |
| messages | Message[] | relation, cascade |

### Message

| Field | Type | Notes |
|-------|------|-------|
| id | String @id @default(cuid()) | client may mint the id (`clientId`/`assistantId`) |
| conversationId | String | FK → Conversation, **onDelete: Cascade**; `@@index([conversationId])` |
| role | String | "user" \| "assistant" \| "system" \| "tool" (plain String, not enum) |
| content | String | |
| searchSources | Json? | web-search sources on assistant messages |
| createdAt | DateTime @default(now()) | |
| attachments | Attachment[] | relation, cascade |

### Attachment

| Field | Type | Notes |
|-------|------|-------|
| id | String @id | **no default** — server-minted (`newAttachmentId()`) |
| messageId | String? | FK → Message, **onDelete: Cascade**; `@@index([messageId])`. Null until the message is saved (upload happens before send) |
| filename | String | truncated to 200 chars |
| mimeType | String | |
| size | Int | |
| kind | AttachmentKind | text (.txt/.md/.csv/.json/source/.pdf) \| image (.png/.jpg/.jpeg/.webp) |
| content | String? | extracted text for text/pdf kinds (PDFs are stored as kind=text) |
| storageKey | String? | relative path under `UPLOAD_DIR` (images only) |
| createdAt | DateTime @default(now()) | |

### ProviderConfig

| Field | Type | Notes |
|-------|------|-------|
| id | String @id @default(cuid()) | |
| name | String @unique | duplicate → API 409 |
| type | ProviderType | |
| baseUrl | String? | convention: API root without trailing paths (resolver normalizes) |
| apiKey | String? | AES-256-GCM encrypted; responses expose only a mask |
| defaultModel | String? | |
| models | Json? | cached model ids, refreshed by `POST /api/providers/:id/test` |
| isEnabled | Boolean @default(true) | |
| createdAt / updatedAt | DateTime | list endpoint orders by `createdAt asc` |

## Indexing & cascade rules (current)

- `Conversation @@index([updatedAt])` — sidebar list ordering.
- `Message @@index([conversationId])` + FK cascade — deleting a conversation
  deletes its messages.
- `Attachment @@index([messageId])` + FK cascade — deleting a message
  deletes its attachment rows. Image *bytes* on the uploads volume are removed
  by `DELETE /api/files/:id`; cascade-deleted attachment rows do **not**
  currently trigger disk cleanup (orphaned image bytes are acceptable, tracked
  as an edge case in `features/06-file-attachments.md`).
- `ProviderConfig.name @unique`, `User.email @unique`.

## PLANNED — Phase 7 additions (Draft, see features/07)

Not in `schema.prisma` yet. When Phase 7 is implemented these land via a
migration; until then **no code may reference them**:

1. `userId String?` columns on `Conversation` (and a
   `@@index([userId, updatedAt])`), with `User` relations
   (`onDelete: Cascade` or `SetNull` — decide at freeze time).
2. `RefreshToken` model: id, tokenHash (never the raw token), userId,
   expiresAt, createdAt, revokedAt?.
3. Strict per-user isolation: every user-owned query gains
   `where: { userId: req.user.id }` (AGENTS.md rule 3).

## Schema change procedure (Prisma 7)

1. Edit `server/prisma/schema.prisma`.
2. Update this file in the same commit (they must not drift).
3. `npm run db:generate` (never auto-runs in v7) → `npm run db:push` (dev) or
   `npm run db:migrate`.
4. Dangerous operations (data loss) require explicit consent env + flag; the
   repo has precedent: dropping the unused `Message.attachments Json?` column
   needed `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` + `--accept-data-loss`.