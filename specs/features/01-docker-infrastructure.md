# Spec-01: Docker infrastructure — Phase 1

- **Status:** Implemented
- **Phase:** 1
- **Owning area:** infra
- **Depends on:** none (foundation: `specs/00-architecture.md`)
- **Last reviewed:** 2026-12-21

## Goal

One command (`docker compose up --build`) brings up the full stack — Postgres,
the Express API, and the nginx-served SPA — with persistent data, a healthy
startup order, and no manual schema steps.

## User Stories

- As a self-hoster, I want one command to start everything so I don't have to
  install Node/Postgres locally.
- As a self-hoster, I want my conversations and uploads to survive
  `docker compose down` so the app feels like a product, not a demo.
- As a self-hoster on Linux, I want the API container to reach Ollama/LM
  Studio on my Docker host without extra configuration.

## Acceptance Criteria (Given/When/Then)

- **AC-1** — Given Docker Desktop/Engine running, When `docker compose up
  --build` completes, Then three containers are up, the server logs that the
  schema is synced, and `http://localhost:8080/api/health` returns
  `{status:"ok",db:"up"}`.
- **AC-2** — Given the stack has run once, When `docker compose down &&
  docker compose up`, Then previous conversations and provider configs are
  still present (`pgdata` volume) and uploaded images still render (`uploads`
  volume).
- **AC-3** — Given the schema has changed, When the server container starts,
  Then it runs `prisma db push` so dev databases self-sync (no migrate step).
- **AC-4** — Given the server container restarts (crash or redeploy), Then
  nginx keeps answering (no 502 storm) because its upstream is resolved via
  Docker DNS (`resolver 127.0.0.11`) with a variable `proxy_pass`.
- **AC-5** — Given the API is on Linux under compose, When a provider points
  at `http://host.docker.internal:11434` (Ollama), Then the server container
  can reach it (thanks to `extra_hosts: host.docker.internal:host-gateway`).
- **AC-6** — Given default env, When the browser loads `:8080`, Then all API
  calls are same-origin `/api/...` (nginx proxy), and deep links like
  `/c/:id` load the SPA (`try_files ... /index.html`).

### Verification mapping

| AC | How it is verified | Status |
|----|--------------------|--------|
| AC-1 | `npm run smoke:providers` (boots the compose stack) | ✅ verified 2026-12-21 |
| AC-2 | manual / volume persistence (pgdata, uploads) | ✅ verified manually |
| AC-3 | server startup log line during smoke runs | ✅ verified (every smoke run) |
| AC-4 | nginx.conf design + smoke runs that restart the API | ✅ verified |
| AC-5 | compose `extra_hosts`; user's LM Studio on LAN verified reachable | ✅ verified 2026-12-21 |
| AC-6 | `npm run smoke:client` (deep-link + reload-resume checks) | ✅ verified |

## Edge Cases & Failure Modes

- A root-owned `uploads` volume left over from an earlier run breaks image
  writes (server runs as `node`). Fix once: `docker volume rm
  openchat_uploads`. The Dockerfile `mkdir /uploads && chown node:node`
  before `USER node` prevents it for fresh volumes.
- Changing `POSTGRES_PASSWORD` in `.env` bricks the existing `pgdata` volume's
  auth. `smoke:providers` pins `POSTGRES_PASSWORD=openchat` to match the
  volume for this reason. Documented in `00-architecture.md`.
- Port collisions: host ports are env-overridable
  (`POSTGRES_PORT`/`SERVER_PORT`/`CLIENT_PORT`).
- Postgres healthcheck gates the server (`condition: service_healthy`), so a
  cold start doesn't race the database.

## Non-Goals

- No TLS/HTTPS termination (LAN app; put it behind a reverse proxy if needed).
- No horizontal scaling, no migrations-in-production story yet (`db push` is
  the dev sync mechanism; real migrations arrive with Phase 7's schema work).
- No image signing/scanning.

## Changelog

- 2026-12-21 — spec written from the implemented stack during the SDD audit.