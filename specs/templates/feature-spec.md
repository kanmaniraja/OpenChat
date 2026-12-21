# Spec-NN: <Feature name> — Phase <N>

<!--
TEMPLATE — copy this file to /specs/features/NN-<name>.md and fill in every
section before any code is written. Rules (see /specs/README.md):

  1. A spec starts as Status: Draft.
  2. Review & Freeze flips it to Approved — at that point tests may be written
     against it, then implementation, then verification.
  3. Never edit an Approved/Implemented spec silently: propose the change in
     the spec first (this keeps code and specs from drifting), bump the Status
     back to Draft or In Progress as appropriate, and note the change in the
     Changelog at the bottom.
-->

- **Status:** Draft | Approved | In Progress | Implemented
- **Phase:** <N>
- **Owning area:** client | server | infra | mixed
- **Depends on:** <spec files or "none">
- **Last reviewed:** <YYYY-MM-DD>

## Goal

One paragraph: what this feature does and why it exists. No implementation
details here — those live in the code once the spec is Approved.

## User Stories

- As a <role>, I want <capability> so that <benefit>.
- ...

## Acceptance Criteria (Given/When/Then)

Each criterion is a testable contract. Number them (AC-1, AC-2, …); the
verification gate (AGENTS.md rule 4) reports against these IDs.

- **AC-1** — Given <precondition>, When <action>, Then <observable outcome>.
- **AC-2** — ...

### Verification mapping

| AC | How it is verified | Status |
|----|--------------------|--------|
| AC-1 | `npm run verify:providers` check "<name>" | ⬜ unverified |
| AC-2 | `npm run smoke:client` / manual | ⬜ unverified |

## Edge Cases & Failure Modes

Enumerate the ways this feature can fail and the required behavior for each
(error codes, UI states, persistence guarantees). Every failure mode listed
here must eventually have a test or an explicit "unverified" note.

- <input/condition> → <required behavior>

## Non-Goals

What this feature deliberately does NOT do (prevents scope creep and sets
expectations for future phases).

- ...

## Changelog

- <YYYY-MM-DD> — drafted from scratch.