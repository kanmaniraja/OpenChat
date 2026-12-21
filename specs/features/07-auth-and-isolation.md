# Spec-07: Auth and user isolation — Phase 7

- **Status:** **Draft** (NOT implemented — no code may depend on this yet)
- **Phase:** 7
- **Owning area:** mixed (server auth + client login)
- **Depends on:** `01-database-schema.md` (PLANNED blocks), `02-api-contract.md` (PLANNED `/api/auth/*`)
- **Last reviewed:** 2026-12-21

## Goal

Turn the single-tenant LAN app into a multi-user one: email/password accounts
with JWT access + rotating refresh tokens, per-user isolation of every
user-owned row, and registration policy controlled by env.

> **Current reality (audited 2026-12-21):** there are NO `/api/auth/*`
> routes, no JWT middleware, no `RefreshToken` table, and no `userId`
> columns. The `User` model exists in the Prisma schema but is unused. This
> spec is the frozen target for that work; until it is Approved →
> Implemented, treat every "must" below as prospective.

## User Stories

- As a visitor, I want to register or log in so my chats are mine.
- As a user, I want my conversations, providers, and attachments invisible to
  other accounts.
- As an admin, I want to close registration (`ALLOW_REGISTRATION=false`) once
  my user base exists.
- As a user, I want to stay logged in across restarts without re-entering
  credentials constantly.

## Acceptance Criteria (Given/When/Then) — TARGET, all unverified

- **AC-1** — Given `ALLOW_REGISTRATION=true`, When `POST /api/auth/register`
  receives `{email, password, name?}`, Then a User is created (password
  hashed, e.g. bcrypt/argon2 — decide at freeze), 201 returns
  `{user, accessToken, refreshToken}`, and the access token is a JWT signed
  with `JWT_ACCESS_SECRET`.
- **AC-2** — Given registration is closed, When register is called, Then 403
  (or 401 — decide at freeze) with no user created.
- **AC-3** — Given valid credentials, When `POST /api/auth/login`, Then 200
  with the same token shape; bad credentials → 401 with an identical-shape
  error (no user enumeration).
- **AC-4** — Given a refresh token, When `POST /api/auth/refresh`, Then the
  old token is revoked (single-use rotation), new pair returned; a revoked or
  expired token → 401. Refresh tokens are stored **hashed** — the raw value
  never touches the DB or logs.
- **AC-5** — Given a bearer access token, When any user-owned route is
  called, Then rows are filtered by `where: { userId: req.user.id }`
  (conversations, messages via conversation, attachments, providers?, search
  config?) — decide the provider/search tenancy model at freeze (per-user vs
  shared instance-wide).
- **AC-6** — Given rate limiting on `/api/auth/login` and
  `/api/auth/register`, Then brute-force attempts are throttled (429) —
  implementation (in-memory vs DB bucket) decided at freeze.
- **AC-7** — Given the client, When tokens expire, Then the API layer
  transparently refreshes once and retries the request; logout revokes the
  refresh token and clears client state.
- **AC-8** — Given existing single-tenant data, When Phase 7 ships, Then a
  migration policy exists for orphan rows (assign to a first-run admin user,
  or leave `userId` null and treat null as "legacy/shared" — decide at
  freeze). This is the riskiest acceptance criterion; it MUST be specced
  before implementation, not discovered during it.

### Verification mapping

| AC | How it is verified | Status |
|----|--------------------|--------|
| all | TBD — new `scripts/verify-auth.mjs` + smoke coverage planned | ⬜ unverified (feature not built) |

## Edge Cases & Failure Modes (prospective)

- Token leakage via logs/errors: never log tokens or password hashes; error
  bodies stay `{error: string}` per `02-api-contract.md`.
- Refresh-token reuse detection (stolen token replay) — decide whether reuse
  of a revoked token revokes the whole family.
- CORS + credentials: bearer tokens avoid cookie CSRF entirely; keep
  Authorization-header auth, don't add cookies.
- `ENCRYPTION_KEY` rotation still degrades masks to `••••` (Spec-03 AC-8) —
  auth must not change that behavior.
- Migration of live data (AC-8) needs a rehearsal on a copy of `pgdata`
  before touching the real volume.

## Non-Goals

- No OAuth/social login, no SSO, no 2FA (candidate Phase 9+ specs).
- No per-user encryption keys (instance-level `ENCRYPTION_KEY` stays).
- No orgs/teams/roles beyond registered-vs-not.

## Changelog

- 2026-12-21 — drafted during the SDD audit to freeze the target contract
  ahead of implementation (Draft status by definition).