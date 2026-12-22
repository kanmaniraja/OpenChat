# OpenChat Specs — Spec-Driven Development

Every feature, API contract, and architectural decision in this repository is
defined **in a spec before code is written or modified**. Specs live in
`/specs`; the agent-operating rules that enforce this live in `/AGENTS.md`.

## The SDD workflow

```
Draft Spec ──► Review & Freeze ──► Write/Update Tests ──► Implement ──► Verify ──► Mark Implemented
   (anyone)         (Status:          (tests encode          (code)      (verification     (Status:
                    Approved)           the AC IDs)                            gate)         Implemented)
```

1. **Draft Spec** — copy `templates/feature-spec.md` (or a contract doc for
   schema/API changes) into `/specs/features/`. Status: `Draft`.
2. **Review & Freeze** — the spec is reviewed against the current code and
   other specs; ambiguities are resolved *in the document*. Status: `Approved`.
   An Approved spec is a contract: code must conform to it, not the reverse.
3. **Write/Update Tests** — add checks that encode the Acceptance Criteria
   (AC IDs). They should fail (or be skipped) until implementation lands.
4. **Implement** — minimal change satisfying the ACs. If implementation
   reveals the spec was wrong, **update the spec first**, then the code.
5. **Verify** — run the relevant suites (`verify:providers`, `smoke:client`,
   `smoke:providers`, `typecheck`, `build`) and report per-AC pass/fail
   (AGENTS.md rule 4, the Verification Gate).
6. **Mark Implemented** — flip the Status in this README's tracker and in the
   spec file itself; fill in the Verification mapping table.

Behavior change without a spec update is a bug in the *process*, not just the
code. Never let code and specs drift (AGENTS.md rule 1).

## Status tracker

| Spec file | Phase | Status | Owning area | Covers |
|-----------|-------|--------|-------------|--------|
| [`00-architecture.md`](00-architecture.md) | 0 (foundation) | Approved | infra | topology, env contract, networking |
| [`01-database-schema.md`](01-database-schema.md) | 0 (foundation) | Approved (auth section Draft) | server | Prisma models, indexes, cascades |
| [`02-api-contract.md`](02-api-contract.md) | 0 (foundation) | Approved (auth routes Draft) | server | every HTTP/SSE endpoint |
| [`features/01-docker-infrastructure.md`](features/01-docker-infrastructure.md) | 1 | Implemented | infra | compose stack, nginx, volumes |
| [`features/02-chat-ui.md`](features/02-chat-ui.md) | 2 | Implemented | client | sidebar, composer, streaming, markdown |
| [`features/03-llm-providers.md`](features/03-llm-providers.md) | 3 | Implemented | mixed | provider CRUD, adapters, key encryption |
| [`features/04-session-persistence.md`](features/04-session-persistence.md) | 4 | Implemented | mixed | client-id PKs, auto-title, search |
| [`features/05-web-search.md`](features/05-web-search.md) | 5 | Implemented | mixed | tavily/brave/searxng/duckduckgo/google_news |
| [`features/06-file-attachments.md`](features/06-file-attachments.md) | 6 | Implemented | mixed | upload, extraction, multimodal |
| [`features/07-auth-and-isolation.md`](features/07-auth-and-isolation.md) | 7 | **Draft** | mixed | users, JWT, per-user isolation (NOT built) |
| `templates/feature-spec.md` | 8+ (future) | n/a | — | blank template for Phase 9+ |

Status legend: `Draft` = proposal, may change freely · `Approved` = frozen
contract · `In Progress` = tests/implementation underway · `Implemented` =
code exists and verification mapping is filled in.

## How to propose a new feature (Phase 9+)

1. `cp specs/templates/feature-spec.md specs/features/NN-<name>.md` and fill
   it in (Status: Draft). Add a row to the tracker above.
2. If it touches data shape or HTTP/SSE surface, also draft the change in
   `01-database-schema.md` / `02-api-contract.md` first.
3. Run it through Review & Freeze, then the workflow above.

## Known gaps found during the SDD audit (2026-12-21)

These are the mismatches between the *requested* target architecture and the
*current* code, recorded so nobody assumes more exists than does:

1. **No auth.** There are no `/api/auth/*` routes, no JWT middleware, no
   `RefreshToken` table, and no `userId` columns. The `User` model exists in
   the Prisma schema but is unused ("auth is not wired up yet"). The API is a
   single-tenant LAN app. → Fully specified in
   `features/07-auth-and-isolation.md` (Status: Draft); the schema/API changes
   it requires are marked **PLANNED** in `01`/`02`.
2. **Env var naming.** `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`,
   `ALLOW_REGISTRATION` do not exist yet (planned with Phase 7). The current
   CORS variable is `CORS_ORIGIN` (server) — `CLIENT_ORIGIN` is the planned
   Phase 7 name; both are documented in the env contract in `00-architecture.md`.
3. **Conversation history is persisted but not sent to the model.** `POST
   /api/chat` sends only systemPrompt + current message; wiring history into
   the context window is a deliberate future phase (tracked as a Non-Goal in
   `features/04-session-persistence.md`).