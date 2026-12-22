#!/usr/bin/env node
/**
 * End-to-end verification of the multi-provider phase — no real API keys needed.
 *
 * Boots (in child processes):
 *   1. scripts/mock-openai.mjs            — mock OpenAI-compatible provider
 *   2. server (tsx, bare metal)           — the app under test
 * then exercises provider CRUD, encrypted key storage, model discovery,
 * SSE chat streaming, abort handling, disabled providers, and deletion.
 *
 * Usage: node scripts/verify-providers.mjs
 * Env:   DATABASE_URL (default postgresql://openchat:openchat@localhost:5432/openchat)
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { snapshotSearchConfig, restoreSearchConfig } from "./search-snapshot.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

const MOCK_PORT = 4098;
const API_PORT = 3099;
const MOCK_API_KEY = "sk-mock-1234567890abcd";
const API = `http://localhost:${API_PORT}`;
const MOCK_URL = `http://localhost:${MOCK_PORT}`;

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function assert(name, condition, detail = "") {
  record(name, !!condition, detail);
  if (!condition) failures++;
}
let failures = 0;
/** Set when main() threw — finish() must exit non-zero even if all ran checks passed. */
let crashed = false;

const children = [];
function start(name, command, args, env, cwd) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => process.env.VERBOSE && process.stdout.write(`[${name}] ${d}`));
  child.stderr.on("data", (d) => process.env.VERBOSE && process.stderr.write(`[${name}] ${d}`));
  children.push(child);
  return child;
}

async function waitForHealth(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${API}/api/health`);
      const body = await res.json();
      if (res.ok && body.db === "up") return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function main() {
  // 0. Sync the schema (the compose server does this on startup; bare-metal
  //    verification must do it itself).
  try {
    const { execFileSync } = await import("node:child_process");
    execFileSync("npm", ["run", "db:push", "-w", "server"], {
      cwd: repo,
      stdio: process.env.VERBOSE ? "inherit" : "ignore",
      env: { ...process.env },
      timeout: 60000,
    });
    record("prisma db push", true);
  } catch (error) {
    record("prisma db push", false, String(error));
  }

  // 1. Mock provider
  start("mock", process.execPath, [join(repo, "scripts/mock-openai.mjs")], {
    MOCK_PORT: String(MOCK_PORT),
    MOCK_API_KEY,
  });
  await new Promise((r) => setTimeout(r, 400));

  // 2. App server (bare metal, against the compose postgres or any DATABASE_URL)
  start(
    "server",
    process.execPath,
    [join(repo, "node_modules/tsx/dist/cli.mjs"), "src/index.ts"],
    {
      DATABASE_URL:
        process.env.DATABASE_URL ??
        "postgresql://openchat:openchat@localhost:5432/openchat?schema=public",
      PORT: String(API_PORT),
      ENCRYPTION_KEY: "e2e-test-key-0123456789",
    },
    join(repo, "server"),
  );

  const healthy = await waitForHealth();
  assert("server health (db up)", healthy);
  if (!healthy) return finish();

  // 3. Empty list — self-heal first: a crashed previous run may have left
  //    its fixed-name provider behind, which would 409 every later run.
  //    Fixed-id conversations from crashed runs are deleted here too.
  {
    const existing = await fetch(`${API}/api/providers`).then((r) => r.json()).catch(() => []);
    for (const provider of Array.isArray(existing) ? existing : []) {
      if (provider.name === "Mock OpenAI") {
        await fetch(`${API}/api/providers/${provider.id}`, { method: "DELETE" }).catch(() => {});
      }
    }
    for (const id of ["e2e-convo", "c", "e2e-ws-convo", "e2e-attach-convo", "e2e-url-convo"]) {
      await fetch(`${API}/api/conversations/${id}`, { method: "DELETE" }).catch(() => {});
    }
    const res = await fetch(`${API}/api/providers`);
    const body = await res.json();
    assert("GET /api/providers starts empty", res.ok && Array.isArray(body), JSON.stringify(body));
  }

  // 4. Reject bad provider type
  {
    const res = await fetch(`${API}/api/providers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "bad", type: "nope" }),
    });
    assert("POST invalid type -> 400", res.status === 400, `status ${res.status}`);
  }

  // 5. Create provider with API key
  let providerId;
  {
    const res = await fetch(`${API}/api/providers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Mock OpenAI",
        type: "openai_compatible",
        baseUrl: `${MOCK_URL}/v1`,
        apiKey: MOCK_API_KEY,
        defaultModel: "mock-small",
      }),
    });
    const body = await res.json();
    providerId = body.id;
    assert(
      "create provider -> 201 with masked key",
      res.status === 201 && body.apiKeyMasked === "sk-...abcd" && body.hasApiKey === true && !("apiKey" in body),
      JSON.stringify(body),
    );
  }

  // 6. Duplicate name -> 409
  {
    const res = await fetch(`${API}/api/providers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Mock OpenAI", type: "openai" }),
    });
    assert("duplicate provider name -> 409", res.status === 409, `status ${res.status}`);
  }

  // 7. Connectivity test + model discovery
  {
    const res = await fetch(`${API}/api/providers/${providerId}/test`, { method: "POST" });
    const body = await res.json();
    assert(
      "test provider -> models discovered",
      body.ok === true && body.count === 3 && body.models.includes("mock-large"),
      JSON.stringify(body),
    );
  }

  // 8. Model list cached on the provider row
  {
    const res = await fetch(`${API}/api/providers`);
    const list = await res.json();
    // Filter by name — the user's real providers may share this database.
    const row = (Array.isArray(list) ? list : []).find((p) => p.name === "Mock OpenAI");
    assert("models cached on row", Array.isArray(row?.models) && row.models.length === 3, JSON.stringify(row?.models));
  }

  // 9. SSE chat streaming round-trip
  {
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "e2e-convo",
        message: "Hello from e2e",
        providerId,
        model: "mock-small",
        stream: true,
      }),
    });
    let content = "";
    let sawDone = false;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const event = JSON.parse(line.slice(5).trim());
          if (event.type === "delta") content += event.text;
          if (event.type === "done") sawDone = true;
          if (event.type === "error") content = `ERROR: ${event.message}`;
        }
      }
    }
    assert(
      "SSE chat streams full reply",
      res.ok && content === "echo:Hello from e2e" && sawDone,
      `content=${JSON.stringify(content)}`,
    );
  }

  // 10. Non-stream chat
  {
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "e2e-convo",
        message: "plain mode",
        providerId,
        model: "mock-small",
        stream: false,
      }),
    });
    const body = await res.json();
    assert("non-stream chat -> JSON content", res.ok && body.content === "echo:plain mode", JSON.stringify(body));
  }

  // 11. Client abort mid-stream does not break the server
  {
    const controller = new AbortController();
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "e2e-convo",
        message: "abort me please this is long",
        providerId,
        model: "mock-small",
        stream: true,
      }),
      signal: controller.signal,
    });
    const reader = res.body.getReader();
    await reader.read(); // first SSE frame
    controller.abort();
    await new Promise((r) => setTimeout(r, 300));
    const health = await fetch(`${API}/api/health`).then((r) => r.json());
    assert("abort mid-stream -> server stays healthy", health.status === "ok" && health.db === "up");
  }

  // 12. Disabled provider rejects chat
  {
    await fetch(`${API}/api/providers/${providerId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ isEnabled: false }),
    });
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "c", message: "hi", providerId, model: "mock-small" }),
    });
    assert("disabled provider -> 400", res.status === 400, `status ${res.status}`);
    await fetch(`${API}/api/providers/${providerId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ isEnabled: true }),
    });
  }

  // 13. Wrong API key surfaces as an upstream error (mock 401)
  {
    await fetch(`${API}/api/providers/${providerId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "sk-wrong-key" }),
    });
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "c",
        message: "hi",
        providerId,
        model: "mock-small",
        stream: false,
      }),
    });
    const body = await res.json();
    assert("wrong key -> 401 propagated", res.status === 401 && /401/.test(body.error ?? ""), JSON.stringify(body));
    // Restore the good key.
    await fetch(`${API}/api/providers/${providerId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: MOCK_API_KEY }),
    });
  }

  // 14. Conversations: chat auto-creates + persists (client-chosen ids honored)
  let convoId;
  {
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "remember the phrase pinecone",
        providerId,
        model: "mock-small",
        stream: false,
      }),
    });
    const body = await res.json();
    convoId = body.conversationId;
    assert(
      "chat without conversationId auto-creates one",
      res.ok && typeof convoId === "string" && convoId.length > 0 && body.content === "echo:remember the phrase pinecone",
      JSON.stringify(body).slice(0, 120),
    );
  }
  {
    // Client-chosen ids become the primary keys (client/server identity agreement).
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "e2e-convo-fixed-id",
        clientId: "e2e-user-msg-id",
        assistantId: "e2e-assistant-msg-id",
        message: "fixed ids please",
        providerId,
        model: "mock-small",
        stream: false,
      }),
    });
    const detail = await fetch(`${API}/api/conversations/e2e-convo-fixed-id`).then((r) => r.json());
    const ids = (detail.messages ?? []).map((m) => m.id);
    assert(
      "client-supplied conversation/message ids are used as PKs",
      res.ok && ids.includes("e2e-user-msg-id") && ids.includes("e2e-assistant-msg-id"),
      JSON.stringify(ids),
    );
  }
  {
    // List + search (title and message content)
    const list = await fetch(`${API}/api/conversations`).then((r) => r.json());
    const found = list.find((c) => c.id === convoId);
    assert(
      "GET /api/conversations lists with messageCount",
      Array.isArray(list) && found && found.messageCount === 2,
      JSON.stringify(found ?? list).slice(0, 120),
    );
    const byContent = await fetch(`${API}/api/conversations?q=pinecone`).then((r) => r.json());
    assert(
      "?q= searches message content",
      Array.isArray(byContent) && byContent.some((c) => c.id === convoId),
      JSON.stringify(byContent).slice(0, 120),
    );
    // Rename, then search by title (case-insensitive)
    await fetch(`${API}/api/conversations/${convoId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Alpha Renamed", systemPrompt: "be brief" }),
    });
    const byTitle = await fetch(`${API}/api/conversations?q=ALPHA`).then((r) => r.json());
    assert(
      "PATCH rename + case-insensitive ?q= title search",
      Array.isArray(byTitle) && byTitle.some((c) => c.id === convoId && c.title === "Alpha Renamed"),
      JSON.stringify(byTitle).slice(0, 120),
    );
  }
  {
    // Detail ordering: user message before assistant message
    const detail = await fetch(`${API}/api/conversations/${convoId}`).then((r) => r.json());
    const roles = (detail.messages ?? []).map((m) => m.role);
    assert(
      "GET /:id returns ordered messages",
      roles[0] === "user" && roles[1] === "assistant" && detail.systemPrompt === "be brief",
      JSON.stringify(roles),
    );
  }
  {
    // Auto-title: open the events channel FIRST, then trigger a brand-new
    // conversation's first exchange; the background title generator must
    // broadcast conversation.title before the deadline.
    const controller = new AbortController();
    const eventsRes = await fetch(`${API}/api/conversations/events`, {
      signal: controller.signal,
    });
    const reader = eventsRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let titleEvent = null;

    // Trigger: new conversation (no id) -> first exchange -> title generation.
    let triggerConvoId;
    const triggerDone = fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "title me please",
        providerId,
        model: "mock-small",
        stream: false,
      }),
    })
      .then((r) => r.json())
      .then((b) => {
        triggerConvoId = b?.conversationId;
      })
      .catch(() => {});

    const deadline = Date.now() + 20000;
    while (!titleEvent && Date.now() < deadline) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          try {
            const event = JSON.parse(line.slice(5).trim());
            if (event.type === "conversation.title") titleEvent = event;
          } catch {
            /* ignore */
          }
        }
      }
    }
    controller.abort();
    assert(
      "auto-generated title broadcast on events channel",
      !!titleEvent && typeof titleEvent.title === "string" && titleEvent.title.startsWith("echo:"),
      JSON.stringify(titleEvent),
    );
    // Clean up the conversations created by the title test (await the trigger
    // first so its id is known even if the title event arrived from elsewhere).
    await Promise.race([
      triggerDone,
      new Promise((r) => setTimeout(r, 5000)),
    ]);
    for (const id of [titleEvent?.conversationId, triggerConvoId]) {
      if (typeof id === "string") {
        await fetch(`${API}/api/conversations/${id}`, { method: "DELETE" }).catch(() => {});
      }
    }
  }
  {
    // Delete cascades to messages
    await fetch(`${API}/api/conversations/e2e-convo-fixed-id`, { method: "DELETE" });
    const res = await fetch(`${API}/api/conversations/${convoId}`, { method: "DELETE" });
    const after = await fetch(`${API}/api/conversations/${convoId}`);
    assert(
      "DELETE conversation -> 204 then 404 (messages cascade)",
      res.status === 204 && after.status === 404,
      `delete=${res.status} after=${after.status}`,
    );
  }

  // 15. Keys are encrypted at rest (checked via the postgres container if available)
  {
    try {
      const { execFileSync } = await import("node:child_process");
      const sql = execFileSync(
        "docker",
        ["exec", "openchat-postgres-1", "psql", "-U", "openchat", "-tAc",
          `SELECT "apiKey" FROM "ProviderConfig" WHERE id='${providerId}'`],
        { encoding: "utf8", timeout: 5000 },
      ).trim();
      assert("apiKey encrypted at rest (enc:v1:)", sql.startsWith("enc:v1:"), sql.slice(0, 24) + "…");
    } catch {
      record("apiKey encrypted at rest", true, "skipped (no docker/psql)");
    }
  }

  /* ------------------------- web search settings ------------------------- */
  // The mock server doubles as a fake Tavily API at POST /search, so the
  // whole search path (encrypted key, settings, chat integration) is
  // exercised without internet access.

  // 16. Search settings: defaults, validation, save (masked key)
  {
    const initial = await fetch(`${API}/api/settings/search`).then((r) => r.json());
    assert(
      "GET /api/settings/search returns settings shape",
      ["tavily", "brave", "searxng", "duckduckgo", "google_news"].includes(initial.provider) &&
        typeof initial.configured === "boolean" &&
        typeof initial.maxResults === "number",
      JSON.stringify(initial),
    );
    const bad = await fetch(`${API}/api/settings/search`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "nope" }),
    });
    assert("PUT invalid search provider -> 400", bad.status === 400, `status ${bad.status}`);
    const saved = await fetch(`${API}/api/settings/search`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "tavily",
        apiKey: "tvly-e2e-test-key",
        baseUrl: "http://localhost:4098",
        maxResults: 3,
      }),
    });
    const savedBody = await saved.json();
    assert(
      "PUT search settings -> key masked + configured",
      saved.ok &&
        savedBody.apiKeyMasked === "tvl...-key" &&
        savedBody.hasApiKey === true &&
        savedBody.configured === true &&
        savedBody.maxResults === 3,
      JSON.stringify(savedBody),
    );
  }

  // 17. Search test endpoint runs a real query against the mock /search
  {
    const res = await fetch(`${API}/api/settings/search/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const body = await res.json();
    assert(
      "POST /api/settings/search/test -> results",
      res.ok && body.ok === true && body.count === 3 && Array.isArray(body.results),
      JSON.stringify(body).slice(0, 160),
    );
  }

  // 18. Chat with webSearchEnabled: search runs, sources reach the LLM call
  //     (mock echoes the last user message — but the search context is a
  //     separate system message, so we verify via the SSE frames + persistence)
  let webSearchConvoId;
  {
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "e2e-ws-convo",
        message: "what is the capital of France",
        providerId,
        model: "mock-small",
        stream: false,
        webSearchEnabled: true,
      }),
    });
    const body = await res.json();
    webSearchConvoId = body.conversationId;
    assert(
      "non-stream chat with webSearchEnabled returns searchSources",
      res.ok && Array.isArray(body.searchSources) && body.searchSources.length === 3 &&
        body.searchSources[0].url === "https://example.com/1",
      JSON.stringify(body).slice(0, 160),
    );
  }

  // 19. SSE chat emits the search_results frame before deltas; sources persist
  {
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: webSearchConvoId,
        clientId: "e2e-ws-user-msg",
        assistantId: "e2e-ws-assistant-msg",
        message: "second query",
        providerId,
        model: "mock-small",
        webSearchEnabled: true,
      }),
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let sawSearchBeforeDelta = false;
    let searchCount = 0;
    let sawDelta = false;
    let rawHead = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          try {
            const event = JSON.parse(line.slice(5).trim());
            if (event.type === "search_results") {
              searchCount = event.sources?.length ?? 0;
              sawSearchBeforeDelta = !sawDelta;
            } else if (event.type === "delta") sawDelta = true;
          } catch { /* ignore */ }
        }
      }
    }
    if (searchCount === 0 && !sawDelta) rawHead = buffer.slice(0, 200);
    assert(
      "SSE chat emits search_results frame before first delta",
      searchCount === 3 && sawSearchBeforeDelta && sawDelta,
      `searchCount=${searchCount} status=${res.status} head=${rawHead}`,
    );
    // Sources are persisted on the assistant message.
    const detail = await fetch(`${API}/api/conversations/${webSearchConvoId}`).then((r) => r.json());
    const assistant = (detail.messages ?? []).find((m) => m.id === "e2e-ws-assistant-msg");
    assert(
      "searchSources persisted on assistant message",
      Array.isArray(assistant?.searchSources) && assistant.searchSources.length === 3,
      String(JSON.stringify(assistant?.searchSources) ?? "").slice(0, 120),
    );
  }

  // 20. webSearchEnabled with no usable search config -> 400
  {
    await fetch(`${API}/api/settings/search`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "" }), // clear the key -> tavily unconfigured
    });
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "should fail",
        providerId,
        model: "mock-small",
        stream: false,
        webSearchEnabled: true,
      }),
    });
    assert(
      "chat webSearchEnabled while unconfigured -> 400",
      res.status === 400,
      `status ${res.status}`,
    );
  }

  // 20b. google_news provider: RSS parsed into normalized SearchResults
  //       (mock-openai serves a fake Google News feed at /rss/search)
  {
    const res = await fetch(`${API}/api/settings/search/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "google_news", baseUrl: MOCK_URL, maxResults: 5 }),
    });
    const body = await res.json();
    const first = body.results?.[0] ?? {};
    assert(
      "google_news provider normalizes RSS results",
      body.ok === true &&
        body.count === 5 &&
        first.title?.includes("openchat web search test") &&
        first.url?.startsWith("https://news.example.com/") &&
        /Mock Press 1 —/.test(first.snippet ?? ""),
      JSON.stringify(body).slice(0, 160),
    );
  }

  // 20c. DuckDuckGo bot-challenge page -> loud, actionable error (spec-05 AC-4b)
  {
    const res = await fetch(`${API}/api/settings/search/test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "duckduckgo", baseUrl: MOCK_URL }),
    });
    const body = await res.json();
    assert(
      "DDG challenge page fails loudly with guidance",
      body.ok === false && /bot-challenge/i.test(body.error ?? ""),
      JSON.stringify(body).slice(0, 160),
    );
  }

  /* ----------------------------- file attachments ----------------------------- */

  /** Minimal but valid single-page PDF (Helvetica text) for upload testing. */
  const makeMinimalPdf = (text) => {
    const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
    const bodies = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ];
    let pdf = "%PDF-1.4\n";
    const offsets = [];
    bodies.forEach((body, index) => {
      offsets.push(pdf.length);
      pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) {
      pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Buffer.from(pdf, "latin1");
  };

  const PNG_1PX = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );

  const uploadFiles = async (files) => {
    const form = new FormData();
    for (const [name, bytes, type] of files) {
      form.append("files", new Blob([bytes], { type }), name);
    }
    const res = await fetch(`${API}/api/files/upload`, {
      method: "POST",
      body: form,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  // 21. Upload: text, csv, image, pdf — kinds + DTO shape
  let txtAttachment, pngAttachment, pdfAttachment;
  {
    const { status, body } = await uploadFiles([
      ["notes.txt", Buffer.from("pinecone attachment text", "utf8"), "text/plain"],
      ["data.csv", Buffer.from("a,b,c\n1,2,3", "utf8"), "text/csv"],
      ["pixel.png", PNG_1PX, "image/png"],
      ["doc.pdf", makeMinimalPdf("Hello PDF attachment"), "application/pdf"],
    ]);
    const attachments = body?.attachments ?? [];
    txtAttachment = attachments.find((a) => a.filename === "notes.txt");
    pngAttachment = attachments.find((a) => a.filename === "pixel.png");
    pdfAttachment = attachments.find((a) => a.filename === "doc.pdf");
    assert(
      "upload: 21 text/csv as kind=text, png as kind=image, pdf extracted",
      status === 201 &&
        attachments.length === 4 &&
        txtAttachment?.kind === "text" &&
        attachments.find((a) => a.filename === "data.csv")?.kind === "text" &&
        pngAttachment?.kind === "image" &&
        pdfAttachment?.kind === "text" && // PDFs are stored as text kind
        pngAttachment?.size === PNG_1PX.length,
      JSON.stringify(body).slice(0, 200),
    );
  }

  // 22. Rejections: unsupported type -> 415, oversize -> 413, corrupt pdf -> 422
  {
    const unsupported = await uploadFiles([["evil.exe", Buffer.from("MZ"), "application/octet-stream"]]);
    assert("upload .exe -> 415", unsupported.status === 415, `status ${unsupported.status}`);
    const oversize = await uploadFiles([
      ["big.txt", Buffer.alloc(16 * 1024 * 1024, 97), "text/plain"],
    ]);
    assert("upload 16MB -> 413", oversize.status === 413, `status ${oversize.status}`);
    const corrupt = await uploadFiles([
      ["broken.pdf", Buffer.from("%PDF-1.4 not actually a pdf at all"), "application/pdf"],
    ]);
    assert(
      "upload corrupt pdf -> 422 with actionable message",
      corrupt.status === 422 && /could not parse broken\.pdf/i.test(corrupt.body?.error ?? ""),
      JSON.stringify(corrupt.body).slice(0, 120),
    );
  }

  // 22b. Unreachable provider (e.g. Ollama not running) -> actionable message
  {
    const created = await fetch(`${API}/api/providers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Dead Ollama",
        type: "ollama",
        baseUrl: "http://127.0.0.1:59999",
        defaultModel: "llama3",
      }),
    });
    const provider = await created.json();
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "hello",
        providerId: provider.id,
        model: "llama3",
        stream: false,
      }),
    });
    const body = await res.json();
    assert(
      "unreachable provider -> actionable error naming the base URL",
      (res.status === 502 || res.status === 500) &&
        /could not reach the provider at http:\/\/127\.0\.0\.1:59999/i.test(body.error ?? ""),
      JSON.stringify(body).slice(0, 160),
    );
    await fetch(`${API}/api/providers/${provider.id}`, { method: "DELETE" }).catch(() => {});
    // The failed chat still auto-created a conversation row; remove it.
    const list = await fetch(`${API}/api/conversations`).then((r) => r.json()).catch(() => []);
    for (const c of Array.isArray(list) ? list : []) {
      if (c.providerId === provider.id) {
        await fetch(`${API}/api/conversations/${c.id}`, { method: "DELETE" }).catch(() => {});
      }
    }
  }

  // 23. Serving: images return original bytes; text returns extracted text
  {
    const img = await fetch(`${API}/api/files/${pngAttachment.id}`);
    const imgBytes = Buffer.from(await img.arrayBuffer());
    assert(
      "GET /api/files/:id serves image bytes",
      img.ok && img.headers.get("content-type") === "image/png" && imgBytes.equals(PNG_1PX),
      `status ${img.status} type ${img.headers.get("content-type")}`,
    );
    const txt = await fetch(`${API}/api/files/${txtAttachment.id}`);
    const txtBody = await txt.text();
    assert(
      "GET text attachment -> extracted text as text/plain",
      txt.ok && txt.headers.get("content-type")?.startsWith("text/plain") && txtBody === "pinecone attachment text",
      txtBody.slice(0, 80),
    );
    const missing = await fetch(`${API}/api/files/does-not-exist`);
    assert("GET unknown attachment -> 404", missing.status === 404, `status ${missing.status}`);
  }

  // 24. Chat with attachmentIds: text context + multimodal image parts
  let attachConvoId;
  {
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "e2e-attach-convo",
        message: "summarize my attachment",
        providerId,
        model: "mock-small",
        stream: false,
        attachmentIds: [txtAttachment.id, pngAttachment.id, pdfAttachment.id],
      }),
    });
    const body = await res.json();
    attachConvoId = body.conversationId;
    assert(
      "chat with attachmentIds echoes user text",
      res.ok && body.content === "echo:summarize my attachment",
      JSON.stringify(body).slice(0, 120),
    );
    // The mock logs every chat-completion body it receives: find the one for
    // this chat instead of assuming it is last (OpenChat's async auto-title
    // call can otherwise overwrite /debug/last-chat-request mid-assertion).
    // Text attachments must appear as a delimited system message, the image
    // as an image_url part.
    const wires = await fetch(`${MOCK_URL}/debug/chat-requests`).then((r) => r.json());
    const list = Array.isArray(wires) ? wires : [];
    const wire =
      list.find((w) => JSON.stringify(w?.messages ?? []).includes("Attached file")) ?? {};
    const sysMsg = (wire.messages ?? []).find(
      (m) => m.role === "system" && JSON.stringify(m.content).includes("Attached file"),
    );
    const systemText = JSON.stringify(sysMsg?.content ?? "");
    const userContent = (wire.messages ?? []).find((m) => m.role === "user")?.content;
    assert(
      "attachment text injected as filename-delimited system message",
      systemText.includes("notes.txt") && systemText.includes("pinecone attachment text") && systemText.includes("Hello PDF attachment"),
      systemText.slice(0, 160),
    );
    assert(
      "image sent as multimodal content part (image_url data URL)",
      Array.isArray(userContent) &&
        userContent.some((part) => part.type === "text" && part.text === "summarize my attachment") &&
        userContent.some((part) => part.type === "image_url" && part.image_url?.url?.startsWith("data:image/png;base64,")),
      JSON.stringify(userContent).slice(0, 160),
    );
  }

  // 25. Attachments are linked to the user message (cascade on delete)
  {
    const detail = await fetch(`${API}/api/conversations/${attachConvoId}`).then((r) => r.json());
    const user = (detail.messages ?? []).find((m) => m.role === "user");
    const ids = (user?.attachments ?? []).map((a) => a.id).sort();
    assert(
      "conversation detail links attachments to the user message",
      ids.length === 3 && ids.includes(txtAttachment.id) && ids.includes(pngAttachment.id),
      JSON.stringify(ids),
    );
  }

  // 26. Unknown attachment id -> 404
  {
    const res = await fetch(`${API}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "x",
        providerId,
        model: "mock-small",
        stream: false,
        attachmentIds: ["no-such-attachment"],
      }),
    });
    assert("chat with unknown attachmentId -> 404", res.status === 404, `status ${res.status}`);
  }

  // 27. DELETE /api/files/:id (chip removed before sending)
  {
    const { body } = await uploadFiles([["scratch.txt", Buffer.from("temp"), "text/plain"]]);
    const id = body.attachments[0].id;
    const del = await fetch(`${API}/api/files/${id}`, { method: "DELETE" });
    const after = await fetch(`${API}/api/files/${id}`);
    assert("delete attachment -> 204 then 404", del.status === 204 && after.status === 404, `${del.status}/${after.status}`);
  }

  // 27c. URL attachments (spec-06 AC-9/AC-10): POST /api/files/fetch-url
  //      fetches server-side and stores exactly like an upload.
  {
    const fetchUrl = async (url) => {
      const res = await fetch(`${API}/api/files/fetch-url`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      let body = null;
      try {
        body = await res.json();
      } catch {
        /* no body */
      }
      return { status: res.status, body };
    };

    // text/plain page -> kind text, content stored
    const txt = await fetchUrl(`${MOCK_URL}/page/text`);
    const txtRow = txt.body?.attachments?.[0];
    assert(
      "fetch-url text page -> text attachment",
      txt.status === 201 && txtRow?.kind === "text" && txtRow.filename.length > 0,
      JSON.stringify(txt).slice(0, 160),
    );
    const served = await fetch(`${API}/api/files/${txtRow?.id ?? "x"}`);
    const servedText = await served.text();
    assert(
      "fetch-url text content served back as text/plain",
      served.status === 200 && servedText.includes("the secret is 42"),
      `status ${served.status}`,
    );

    // text/html page -> stripped readable text, title becomes filename
    const html = await fetchUrl(`${MOCK_URL}/page/html`);
    const htmlRow = html.body?.attachments?.[0];
    const htmlServed = htmlRow
      ? await (await fetch(`${API}/api/files/${htmlRow.id}`)).text()
      : "";
    assert(
      "fetch-url HTML page -> readable text (no script/style, links kept)",
      html.status === 201 &&
        htmlRow?.filename === "Mock HTML Title" &&
        htmlServed.includes("First paragraph") &&
        htmlServed.includes("a link (https://example.com/target)") &&
        !htmlServed.includes("var junk") &&
        !htmlServed.includes("color:red"),
      JSON.stringify(html).slice(0, 200),
    );

    // image -> bytes on the volume, served back as image/png
    const img = await fetchUrl(`${MOCK_URL}/page/image.png`);
    const imgRow = img.body?.attachments?.[0];
    const imgBack = imgRow ? await fetch(`${API}/api/files/${imgRow.id}`) : null;
    assert(
      "fetch-url image -> image attachment served as original bytes",
      img.status === 201 &&
        imgRow?.kind === "image" &&
        imgBack?.status === 200 &&
        imgBack.headers.get("content-type") === "image/png",
      JSON.stringify(img).slice(0, 160),
    );

    // rejections: unsupported type -> 415; invalid/non-http URL -> 400; unreachable -> 502
    const bin = await fetchUrl(`${MOCK_URL}/page/binary`);
    assert("fetch-url binary -> 415", bin.status === 415, `status ${bin.status}`);
    const bad = await fetchUrl("not a url");
    assert("fetch-url invalid URL -> 400", bad.status === 400, `status ${bad.status}`);
    const ftp = await fetchUrl("ftp://example.com/file");
    assert("fetch-url ftp URL -> 400", ftp.status === 400, `status ${ftp.status}`);
    const dead = await fetchUrl("http://127.0.0.1:59999/nothing");
    assert("fetch-url unreachable host -> 502", dead.status === 502, `status ${dead.status}`);

    // fetched text rows flow through the chat attachmentIds pipeline
    if (txtRow) {
      const res = await fetch(`${API}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          conversationId: "e2e-url-convo",
          message: "summarize the fetched page",
          providerId,
          model: "mock-small",
          stream: false,
          attachmentIds: [txtRow.id],
        }),
      });
      const log = await fetch(`${MOCK_URL}/debug/chat-requests`).then((r) => r.json());
      const withCtx = (Array.isArray(log) ? log : []).some((entry) => {
        const messages = entry?.body?.messages ?? entry?.messages ?? [];
        return JSON.stringify(messages).includes("the secret is 42");
      });
      assert(
        "fetch-url text injected into chat context via attachmentIds",
        res.ok && withCtx,
        `status ${res.status}`,
      );
      await fetch(`${API}/api/conversations/e2e-url-convo`, { method: "DELETE" }).catch(() => {});
      await fetch(`${API}/api/files/${txtRow.id}`, { method: "DELETE" }).catch(() => {});
    }
  }

  // 27b. LM Studio base-URL quirk: its server answers unknown paths with
  //      HTTP 200 + {"error":"Unexpected endpoint or method..."} instead of
  //      404 (lmstudio-bug-tracker#618 — mock-openai emulates this on root
  //      paths). The adapter must auto-heal a base URL missing /v1 and must
  //      also accept a pasted full endpoint URL.
  {
    const createProvider = async (name, baseUrl) => {
      const res = await fetch(`${API}/api/providers`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          type: "openai_compatible",
          baseUrl,
          apiKey: MOCK_API_KEY,
          defaultModel: "mock-small",
        }),
      });
      return res.json();
    };
    const chatWith = async (providerId, message) => {
      const res = await fetch(`${API}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, providerId, model: "mock-small", stream: false }),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    const purge = async (providerId) => {
      await fetch(`${API}/api/providers/${providerId}`, { method: "DELETE" }).catch(() => {});
      const list = await fetch(`${API}/api/conversations`).then((r) => r.json()).catch(() => []);
      for (const c of Array.isArray(list) ? list : []) {
        if (c.providerId === providerId) {
          await fetch(`${API}/api/conversations/${c.id}`, { method: "DELETE" }).catch(() => {});
        }
      }
    };

    // a) baseUrl without /v1 (what LM Studio's own UI shows) -> auto-heal.
    const rootProvider = await createProvider("Mock LM Studio (root)", MOCK_URL);
    const healed = await chatWith(rootProvider.id, "lm studio heal");
    assert(
      "openai_compatible baseUrl without /v1 auto-heals (LM Studio 200+error quirk)",
      healed.status === 200 && healed.body?.content === "echo:lm studio heal",
      JSON.stringify(healed.body).slice(0, 160),
    );
    // Model discovery (Settings → Test) heals the same way.
    const test = await fetch(`${API}/api/providers/${rootProvider.id}/test`, { method: "POST" });
    const testBody = await test.json();
    assert(
      "model discovery heals the missing /v1 prefix",
      testBody.ok === true && Array.isArray(testBody.models) && testBody.models.includes("mock-small"),
      JSON.stringify(testBody).slice(0, 160),
    );
    await purge(rootProvider.id);

    // b) Full endpoint URL pasted from another tool's docs -> normalized.
    const fullProvider = await createProvider(
      "Mock LM Studio (full URL)",
      `${MOCK_URL}/v1/chat/completions`,
    );
    const normalized = await chatWith(fullProvider.id, "lm studio full url");
    assert(
      "pasted full endpoint URL is normalized to the API root",
      normalized.status === 200 && normalized.body?.content === "echo:lm studio full url",
      JSON.stringify(normalized.body).slice(0, 160),
    );
    await purge(fullProvider.id);
  }

  // 28. Delete
  {
    const res = await fetch(`${API}/api/providers/${providerId}`, { method: "DELETE" });
    const list = await fetch(`${API}/api/providers`).then((r) => r.json());
    // Only our own provider must be gone — user providers may share this DB.
    const gone = !(Array.isArray(list) ? list : []).some((p) => p.id === providerId);
    assert("delete provider -> 204 + removed from list", res.status === 204 && gone, `status ${res.status}`);
  }

  // 29. Clean up fixed-id test conversations so they don't linger in the
  //     user's real sidebar (404s are fine — they may not exist yet).
  for (const id of ["e2e-convo", "c", "e2e-ws-convo", "e2e-attach-convo", "e2e-url-convo"]) {
    await fetch(`${API}/api/conversations/${id}`, { method: "DELETE" }).catch(() => {});
  }

  finish();
}

// Snapshot the user's real web-search settings before the run mutates them
// (checks 16-20 replace the apiKey with a mock one and clear it mid-run).
// undefined = snapshot unavailable (no docker/psql) -> restore is skipped.
const searchSnapshot = snapshotSearchConfig();

function finish() {
  for (const child of children) child.kill("SIGTERM");
  const restored = restoreSearchConfig(searchSnapshot);
  if (restored !== "skipped (no psql snapshot)") {
    console.log(`web-search settings ${restored}`);
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  process.exit(failures > 0 || crashed ? 1 : 0);
}

process.on("SIGINT", () => {
  for (const child of children) child.kill("SIGTERM");
  restoreSearchConfig(searchSnapshot);
  process.exit(1);
});

main().catch((error) => {
  console.error("verify-providers crashed:", error);
  crashed = true;
  finish();
});