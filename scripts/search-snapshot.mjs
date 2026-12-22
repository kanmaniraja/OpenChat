/**
 * Snapshot & restore the singleton SearchConfig row (id "main") around test
 * runs, so suites never clobber the user's real web-search settings.
 *
 * The encrypted apiKey is handled as an opaque ciphertext blob (enc:v1:...)
 * copied straight through psql — no plaintext key ever needs to exist in the
 * test scripts, and the restore keeps the user's key intact even though the
 * suite temporarily replaces it with a mock key.
 *
 * snapshotSearchConfig() returns:
 *   - undefined  when the snapshot could not be taken (no docker/psql) —
 *                 callers must then skip restore entirely;
 *   - null       when the row does not exist (restore = delete the row);
 *   - an object  when a row exists (restore = upsert it back verbatim).
 */

import { execFileSync } from "node:child_process";

const PG_CONTAINER = process.env.OPENCHAT_PG_CONTAINER ?? "openchat-postgres-1";
const PG_USER = process.env.OPENCHAT_PG_USER ?? "openchat";

function psql(statement) {
  return execFileSync(
    "docker",
    ["exec", "-i", PG_CONTAINER, "psql", "-U", PG_USER, "-tAc", statement],
    { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
}

/** SQL string literal escaping: wrap in single quotes, double embedded ones. */
function lit(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function snapshotSearchConfig() {
  try {
    const out = psql(
      `SELECT "provider", coalesce("apiKey", ''), coalesce("baseUrl", ''), "maxResults" ` +
        `FROM "SearchConfig" WHERE id = 'main'`,
    );
    if (!out) return null; // row missing -> default/unconfigured state
    // Column order: provider | apiKey | baseUrl | maxResults. provider, the
    // ciphertext and maxResults are pipe-safe; baseUrl is user input, so any
    // extra pipe-separated segments in the middle belong to it.
    const parts = out.split("|");
    return {
      provider: parts[0],
      apiKey: parts[1] || null, // stored ciphertext or null — never decrypted here
      baseUrl: parts.slice(2, -1).join("|") || null,
      maxResults: Number(parts.at(-1)),
    };
  } catch {
    return undefined; // docker/psql unavailable -> snapshot not possible
  }
}

export function restoreSearchConfig(snapshot) {
  if (snapshot === undefined) return "skipped (no psql snapshot)";
  try {
    if (snapshot === null) {
      psql(`DELETE FROM "SearchConfig" WHERE id = 'main'`);
    } else {
      psql(
        `INSERT INTO "SearchConfig" (id, provider, "apiKey", "baseUrl", "maxResults", "updatedAt") ` +
          `VALUES ('main', ${lit(snapshot.provider)}, ${
            snapshot.apiKey ? lit(snapshot.apiKey) : "NULL"
          }, ${snapshot.baseUrl ? lit(snapshot.baseUrl) : "NULL"}, ` +
          `${snapshot.maxResults}, now()) ` +
          `ON CONFLICT (id) DO UPDATE SET provider = EXCLUDED.provider, ` +
          `"apiKey" = EXCLUDED."apiKey", "baseUrl" = EXCLUDED."baseUrl", ` +
          `"maxResults" = EXCLUDED."maxResults", "updatedAt" = now()`,
      );
    }
    return "restored";
  } catch {
    return "restore failed";
  }
}
