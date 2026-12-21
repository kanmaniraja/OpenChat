#!/usr/bin/env node
/**
 * specs:check — lightweight structural integrity check for /specs.
 *
 * Verifies (no dependencies, Node >= 20):
 *  1. Every spec file referenced in the specs/README.md tracker exists.
 *  2. Every .md file under specs/features/ has a tracker row.
 *  3. Every feature spec contains the template's required sections
 *     (Goal, User Stories, Acceptance Criteria, Edge Cases, Non-Goals)
 *     and a Status line with a valid value.
 *  4. Every tracker Status value is one of the allowed enum values.
 *
 * Exit code 0 = all good, 1 = problems found (prints them).
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const specsDir = join(root, "specs");
const readme = readFileSync(join(specsDir, "README.md"), "utf8");

const problems = [];
const VALID_STATUS = ["Draft", "Approved", "In Progress", "Implemented"];

/* ---- tracker table rows (path | phase | status | area | covers) ---- */
const tracker = [];
for (const line of readme.split("\n")) {
  if (!line.startsWith("|")) continue;
  const cells = line.split("|").map((c) => c.trim());
  // cells: ["", path, phase, status, area, covers, ""]
  if (cells.length < 5) continue;
  const pathMatch = cells[1].match(/`?(specs\/[\w./-]+\.md|`?[\w./-]+\.md`?)`?/);
  if (!pathMatch) continue;
  let rel = cells[1].replace(/[[\]`]/g, "").match(/([\w./-]+\.md)/)?.[1];
  if (!rel) continue;
  tracker.push({ rel, phase: cells[2], status: cells[3], area: cells[4] });
}

const seenFiles = new Set();
for (const t of tracker) {
  const full = join(specsDir, t.rel.replace(/^specs\//, ""));
  if (!existsSync(full)) {
    problems.push(`tracker references missing file: specs/${t.rel}`);
    continue;
  }
  seenFiles.add(t.rel.replace(/^specs\//, ""));
  const statusClean = t.status.replace(/\*\*/g, "").split(" ")[0];
  if (!VALID_STATUS.includes(statusClean) && !statusClean.startsWith("n/a")) {
    problems.push(`invalid status "${t.status}" for specs/${t.rel}`);
  }
}

/* ---- 2: every feature spec has a tracker row ---- */
const featuresDir = join(specsDir, "features");
const featureFiles = existsSync(featuresDir)
  ? readdirSync(featuresDir).filter((f) => f.endsWith(".md"))
  : [];
for (const f of featureFiles) {
  if (!seenFiles.has(`features/${f}`)) {
    problems.push(`specs/features/${f} has no row in specs/README.md tracker`);
  }
}

/* ---- 3: required template sections + Status line ---- */
const REQUIRED_SECTIONS = ["Goal", "User Stories", "Acceptance Criteria", "Edge Cases", "Non-Goals"];
for (const f of featureFiles) {
  const text = readFileSync(join(featuresDir, f), "utf8");
  for (const section of REQUIRED_SECTIONS) {
    if (!text.includes(`## ${section}`) && !text.includes(`### ${section}`) && !text.includes(section)) {
      problems.push(`specs/features/${f} is missing required section: ${section}`);
    }
  }
  const statusLine = text.match(/^\- \*\*Status:\*\*\s*(.+)$/m);
  if (!statusLine) {
    problems.push(`specs/features/${f} has no "- **Status:**" line`);
  } else {
    const s = statusLine[1].replace(/\*\*/g, "");
    if (!VALID_STATUS.some((v) => s.startsWith(v))) {
      problems.push(`specs/features/${f} status "${statusLine[1]}" not in enum`);
    }
  }
}

/* ---- template file sanity ---- */
const templatePath = join(specsDir, "templates", "feature-spec.md");
if (!existsSync(templatePath)) {
  problems.push("missing specs/templates/feature-spec.md");
} else {
  const t = readFileSync(templatePath, "utf8");
  for (const section of REQUIRED_SECTIONS) {
    if (!t.includes(section)) problems.push(`template missing section: ${section}`);
  }
}

/* ---- report ---- */
if (problems.length === 0) {
  console.log(`specs:check OK — ${tracker.length} tracker rows, ${featureFiles.length} feature specs, all structurally valid.`);
  process.exit(0);
} else {
  console.error(`specs:check found ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}