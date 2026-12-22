#!/usr/bin/env node
// Browser E2E for the multi-provider phase, via Chrome DevTools Protocol.
//
// Proves the full chain: browser UI -> nginx -> Express /api/chat -> provider
// adapter -> mock OpenAI-compatible server. No real API keys needed.
//
// Usage:
//   node scripts/smoke-providers.mjs [chrome-binary] [profile-dir] [out-dir] [base-url]
// Env:
//   CHROME_PATH   Chrome binary (default: macOS app path)
//   VERBOSE=1      show child-process output + docker build logs
//
// What it does:
//   1. Ensures the root .env has an ENCRYPTION_KEY (creates it from
//      .env.example with a random key; POSTGRES_PASSWORD is pinned to
//      "openchat" to match the existing pgdata volume) and recreates the
//      compose stack with fresh images.
//   2. Starts scripts/mock-openai.mjs on :4098.
//   3. Creates a "Mock OpenAI" provider via the API (encrypted key at rest)
//      and discovers its models.
//   4. Drives headless Chrome: header model dropdown -> pick mock-small ->
//      send -> real streamed echo reply; Settings modal shows the provider,
//      Test button succeeds; a bad key surfaces as a "Stream error" banner.
//   5. Cleans up the provider and exits non-zero on any failure.

import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotSearchConfig, restoreSearchConfig } from "./search-snapshot.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const [, , chromeArg, profileArg, outArg, baseArg] = process.argv;

// Snapshot of the user's real web-search settings, captured once the DB is
// reachable and restored by cleanup() — see scripts/search-snapshot.mjs.
// Stays undefined (-> restore skipped) if never captured.
let searchSnapshot;

const chromeBin =
  chromeArg ??
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profileDir = profileArg ?? join(repo, ".smoke-providers/profile");
const outDir = outArg ?? join(repo, ".smoke-providers");
const baseUrl = (baseArg ?? process.env.SMOKE_URL ?? "http://localhost:8080/").replace(/\/$/, "") + "/";
const DEBUG_PORT = 9223;
const MOCK_PORT = 4098;
const MOCK_API_KEY = "sk-smoke-abcdef1234567890";
const PROVIDER_NAME = "Mock OpenAI";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failures++;
}

const children = [];
function spawnChild(name, command, args, opts = {}) {
  const child = spawn(command, args, {
    ...opts,
    stdio: opts.verbose ? "inherit" : "ignore",
  });
  children.push(child);
  return child;
}
let searchRestored = false;
function cleanup() {
  for (const child of children) {
    try {
      child.kill("SIGTERM");
    } catch {
      /* already dead */
    }
  }
  // Put the user's real web-search settings back (no-op when the snapshot
  // was unavailable, e.g. no docker/psql). Idempotent: cleanup() runs both
  // explicitly and from the process exit handler.
  if (!searchRestored) {
    searchRestored = true;
    const restored = restoreSearchConfig(searchSnapshot);
    if (restored !== "skipped (no psql snapshot)") {
      console.log(`web-search settings ${restored}`);
    }
  }
}
process.on("exit", cleanup);
process.on("SIGINT", () => {
  cleanup();
  process.exit(1);
});

/* ------------------------------ 1. env + stack ------------------------------ */

const envPath = join(repo, ".env");
if (!existsSync(envPath) || !readFileSync(envPath, "utf8").includes("ENCRYPTION_KEY=")) {
  const template = readFileSync(join(repo, ".env.example"), "utf8");
  let env = template.replace(
    /^ENCRYPTION_KEY=$/m,
    `ENCRYPTION_KEY=${randomBytes(32).toString("hex")}`,
  );
  // Match the credentials already baked into the existing pgdata volume.
  env = env.replace(/^POSTGRES_PASSWORD=.*$/m, "POSTGRES_PASSWORD=openchat");
  writeFileSync(envPath, env);
  console.log("Created root .env with a fresh ENCRYPTION_KEY (POSTGRES_PASSWORD=openchat).");
}

console.log("Building + restarting the compose stack…");
try {
  execFileSync("docker", ["compose", "up", "--build", "-d"], {
    cwd: repo,
    stdio: process.env.VERBOSE ? "inherit" : "ignore",
    timeout: 600000,
  });
} catch (error) {
  console.error("docker compose failed:", error.message);
  process.exit(1);
}

async function waitForHealth(timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}api/health`);
      const body = await res.json();
      if (res.ok && body.db === "up") return true;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  return false;
}
check("compose stack healthy", await waitForHealth());
// The run replaces the user's search settings with mock values mid-flight;
// the snapshot above (taken now that the DB is reachable) is restored by
// cleanup() instead of the old "leave unconfigured" wipe (shared-DB rule).
searchSnapshot = snapshotSearchConfig();
if (failures > 0) {
  cleanup();
  process.exit(1);
}

/* ------------------------------ 2. mock provider ---------------------------- */

spawnChild("mock", process.execPath, [join(repo, "scripts/mock-openai.mjs")], {
  env: { ...process.env, MOCK_PORT: String(MOCK_PORT), MOCK_API_KEY },
  verbose: !!process.env.VERBOSE,
});

let mockUp = false;
for (let i = 0; i < 40 && !mockUp; i++) {
  try {
    const res = await fetch(`http://localhost:${MOCK_PORT}/v1/models`, {
      headers: { authorization: `Bearer ${MOCK_API_KEY}` },
    });
    mockUp = res.ok;
  } catch {
    await sleep(250);
  }
}
check("mock OpenAI-compatible server up", mockUp);
if (!mockUp) {
  cleanup();
  process.exit(1);
}

/* --------------------------- 3. provider via API --------------------------- */

async function api(path, init) {
  const res = await fetch(`${baseUrl}api${path}`, init);
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

// Remove any leftover provider from a previous run (name is unique).
{
  const { body } = await api("/providers");
  for (const row of Array.isArray(body) ? body : []) {
    if (row.name === PROVIDER_NAME) await api(`/providers/${row.id}`, { method: "DELETE" });
  }
}

let providerId;
{
  const { status, body } = await api("/providers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: PROVIDER_NAME,
      type: "openai_compatible",
      baseUrl: `http://host.docker.internal:${MOCK_PORT}/v1`,
      apiKey: MOCK_API_KEY,
      defaultModel: "mock-small",
    }),
  });
  providerId = body?.id;
  check(
    "provider created, key masked + encrypted",
    status === 201 && body?.apiKeyMasked === "sk-...7890" && body?.hasApiKey === true,
    JSON.stringify(body?.apiKeyMasked ?? body),
  );
}
{
  const { body } = await api(`/providers/${providerId}/test`, { method: "POST" });
  check(
    "provider test discovers 3 models",
    body?.ok === true && body?.count === 3,
    JSON.stringify(body),
  );
}

/* ------------------------------ 4. browser -------------------------------- */

mkdirSync(outDir, { recursive: true });
// Clean profile per run so restored conversations can't skew assertions.
rmSync(profileDir, { recursive: true, force: true });
const chrome = spawnChild("chrome", chromeBin, [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-features=TranslateUI",
  "--remote-allow-origins=*",
  `--user-data-dir=${profileDir}`,
  `--remote-debugging-port=${DEBUG_PORT}`,
  "--window-size=1280,800",
  "about:blank",
]);

let tab = null;
for (let i = 0; i < 60 && !tab; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?${encodeURIComponent(baseUrl)}`, {
      method: "PUT",
    });
    if (res.ok) tab = await res.json();
  } catch {
    /* not up yet */
  }
  if (!tab) await sleep(500);
}
if (!tab) {
  check("chrome devtools endpoint", false);
  cleanup();
  process.exit(1);
}

const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});

let nextId = 0;
const pending = new Map();
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  } else if (msg.method === "Page.javascriptDialogOpening") {
    // Auto-accept window.confirm (delete-conversation flow).
    send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression, awaitPromise = false) => {
  const res = await send("Runtime.evaluate", {
    expression,
    awaitPromise,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(
      `page exception: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`,
    );
  }
  return res.result?.value;
};
const screenshot = async (name) => {
  const res = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(outDir, name), Buffer.from(res.data, "base64"));
};

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", {
  width: 1280,
  height: 800,
  deviceScaleFactor: 1,
  mobile: false,
});

const waitFor = async (predicateJs, timeoutMs = 45000, intervalMs = 250) => {
  const start = Date.now();
  for (;;) {
    const ok = await evaluate(`(() => ${predicateJs})()`);
    if (ok) return true;
    if (Date.now() - start > timeoutMs) return false;
    await sleep(intervalMs);
  }
};
const waitForStreamIdle = async (timeoutMs = 60000) =>
  waitFor(`!document.querySelector('[aria-label="Stop generating"]')`, timeoutMs);
const typeAndSend = async (text) => {
  await evaluate(
    `(() => {
      const ta = document.querySelector("textarea");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      setter.call(ta, ${JSON.stringify(text)});
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`,
  );
  await sleep(120);
  await evaluate(`(() => {
    const ta = document.querySelector("textarea");
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    return true;
  })()`);
};
const clickButtonByText = (text) =>
  evaluate(`(() => {
    const button = [...document.querySelectorAll("button")]
      .find((b) => b.textContent.trim().startsWith(${JSON.stringify(text)}));
    if (!button) return false;
    button.click();
    return true;
  })()`);

check(
  "app mounted",
  await waitFor(`!!document.querySelector("textarea")`, 15000),
);

// --- Header model dropdown: pick mock-small ---
// Wait until providers have loaded: before that the trigger reads
// "Set up providers…" and clicking it opens Settings instead of the dropdown.
check(
  "dropdown trigger present",
  await waitFor(
    `(() => {
      const b = document.querySelector('button[aria-haspopup="listbox"]');
      return !!b && !b.textContent.includes("Set up providers");
    })()`,
    10000,
  ),
);
await evaluate(`document.querySelector('button[aria-haspopup="listbox"]').click()`);
// Fixture-scoped: the dropdown groups models per enabled provider, so the
// user's real providers (shared database) may add options of their own.
// Assert our three mock models are present, not an exact total.
const optionsVisible = await waitFor(
  `(() => {
    const names = [...document.querySelectorAll('[role="option"]')].map((el) => el.textContent);
    return ["mock-large", "mock-small", "mock-embed"].every((m) => names.some((t) => t.includes(m)));
  })()`,
  10000,
);
check("dropdown lists the mock provider's 3 models", optionsVisible);
await evaluate(`(() => {
  const option = [...document.querySelectorAll('[role="option"]')]
    .find((el) => el.textContent.includes("mock-small"));
  if (option) option.click();
  return !!option;
})()`);
check(
  "header shows 'Mock OpenAI · mock-small' after picking",
  await waitFor(
    `document.querySelector('button[aria-haspopup="listbox"]')?.textContent.includes("Mock OpenAI · mock-small")`,
    10000,
  ),
);

// --- Send a message; the real mock provider must answer ---
await typeAndSend("hello provider");
const idleAfterReal = await waitForStreamIdle();
const echoed = await waitFor(`document.body.innerText.includes("echo:hello provider")`, 30000);
check("real provider stream completed (echo)", idleAfterReal && echoed);
await sleep(300);
await screenshot("provider-chat.png");

// --- Settings modal: provider row, masked key, Test button ---
check("settings button clickable", await clickButtonByText("Settings"));
const rowVisible = await waitFor(
  `document.body.innerText.includes(${JSON.stringify(PROVIDER_NAME)}) && document.body.innerText.includes("sk-...7890") && document.body.innerText.includes("3 models")`,
  10000,
);
check("settings lists provider (masked key + 3 models)", rowVisible);
await screenshot("provider-settings.png");
// Scope the Test click to the suite's own provider row: the user's real
// providers may be listed above it (createdAt asc) and would otherwise win
// the "first button starting with Test" search.
check(
  "test button clickable",
  await evaluate(`(() => {
    const row = document.querySelector('[data-provider-name=${JSON.stringify(PROVIDER_NAME)}]');
    const button = row && [...row.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("Test"));
    if (!button) return false;
    button.click();
    return true;
  })()`),
);
const testOk = await waitFor(`document.body.innerText.includes("Connected in")`, 20000);
check("settings Test reports success", testOk);
await clickButtonByText("Close");
await sleep(300);

// --- Error path: corrupt the stored key -> "Stream error" banner ---
{
  const res = await fetch(`${baseUrl}api/providers/${providerId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ apiKey: "sk-wrong-key" }),
  });
  check("key can be replaced via PATCH", res.ok);
}
await typeAndSend("trigger error");
const errorBanner = await waitFor(`document.body.innerText.includes("Stream error:")`, 30000);
check("bad key surfaces as Stream error banner", errorBanner);
await screenshot("provider-error.png");

/* ------------------- 5. persistence & management (new phase) ------------------- */

// URL sync: the active conversation lives at /c/:id
const urlSynced = await evaluate(`location.pathname.startsWith("/c/")`);
check("URL syncs to /c/:id for the active conversation", urlSynced);

// Sidebar date grouping: a fresh conversation lands under "Today"
// (innerText applies CSS text-transform, so compare case-insensitively)
const todayGroup = await evaluate(
  `(document.querySelector('nav[aria-label="Past conversations"]')?.innerText ?? "").toLowerCase().includes("today")`,
);
check("sidebar groups conversations under Today", !!todayGroup);

// Server-side conversation was created (list via API)
let persistedConvoId = null;
{
  const list = await fetch(`${baseUrl}api/conversations`).then((r) => r.json());
  persistedConvoId = Array.isArray(list) && list.length > 0 ? list[0].id : null;
  check("conversation persisted server-side", !!persistedConvoId);
}

// Inline rename: pencil button -> input -> Enter -> title sticks (server PATCH)
check("rename pencil clickable", await evaluate(`(() => {
  const btn = document.querySelector('nav[aria-label="Past conversations"] button[aria-label^="Rename"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`));
const renameTyped = await evaluate(`(() => {
  const input = document.querySelector('nav[aria-label="Past conversations"] input[aria-label^="Rename"]');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "Renamed via UI");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`);
check("rename input appeared and was filled", renameTyped);
await evaluate(`(() => {
  const input = document.querySelector('nav[aria-label="Past conversations"] input[aria-label^="Rename"]');
  if (!input) return false;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return true;
})()`);
const renameStuck = await waitFor(
  `document.querySelector('nav[aria-label="Past conversations"]')?.innerText.includes("Renamed via UI")`,
  5000,
);
check("renamed title shown in sidebar", renameStuck);
{
  const detail = persistedConvoId
    ? await fetch(`${baseUrl}api/conversations/${persistedConvoId}`).then((r) => r.json()).catch(() => null)
    : null;
  check("rename persisted to server", detail?.title === "Renamed via UI", JSON.stringify(detail?.title));
}

// Refresh resumes the session from the server (URL + messages survive reload)
// Configure web search first (Tavily wire protocol -> fake /search on the mock
// server) so the reloaded app boots with search ready.
{
  const res = await fetch(`${baseUrl}api/settings/search`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider: "tavily",
      apiKey: "tvly-smoke-key",
      baseUrl: `http://host.docker.internal:${MOCK_PORT}`,
      maxResults: 3,
    }),
  });
  check("web search configured via API", res.ok);
}
await send("Page.reload");
const reloaded = await waitFor(`!!document.querySelector("textarea")`, 15000);
const resumedUrl = await evaluate(`location.pathname.startsWith("/c/")`);
const resumedMessages = await waitFor(
  `document.body.innerText.includes("echo:hello provider")`,
  15000,
);
check("page reload keeps /c/:id URL", reloaded && resumedUrl);
check("messages restored after reload (server persistence)", resumedMessages);

/* ------------------- 6. web search: toggle -> sources ------------------- */

// The composer globe is enabled once search is configured; click turns it on.
check("globe toggle present + enabled", await evaluate(`(() => {
  const btn = document.querySelector('button[aria-label="Toggle web search"]');
  return !!btn && !btn.disabled;
})()`));
await evaluate(`document.querySelector('button[aria-label="Toggle web search"]').click()`);
check("globe toggle switches on (aria-pressed)", await waitFor(
  `document.querySelector('button[aria-label="Toggle web search"]')?.getAttribute("aria-pressed") === "true"`,
  5000,
));

await typeAndSend("smoke web search please");
const searchStreamDone = await waitFor(
  `!document.querySelector('button[aria-label="Stop generating"]')`,
  60000,
);
check("web-search reply streamed to completion", searchStreamDone);
const sourcesSummary = await waitFor(
  `document.body.innerText.toLowerCase().includes("3 web sources")`,
  8000,
);
check("source summary shown under assistant reply", sourcesSummary);

// Expand the collapsible source list and confirm real links appear.
await evaluate(`(() => {
  const btn = [...document.querySelectorAll("button")].find((b) =>
    b.innerText.toLowerCase().includes("web source"),
  );
  if (btn) btn.click();
  return true;
})()`);
const sourceLinks = await waitFor(
  `document.body.innerText.includes("example.com") && document.body.innerText.includes("Mock result 1 for:")`,
  5000,
);
check("expanded sources show titles + domains", sourceLinks);
await screenshot("web-search-sources.png");

/* ------------------- 7. file attachments: upload -> bubble ------------------- */

// Prepare real files and inject them into the (hidden) file input via CDP.
const uploadTxt = join(outDir, "upload-notes.txt");
const uploadPng = join(outDir, "pixel.png");
writeFileSync(uploadTxt, "smoke attachment payload for e2e");
writeFileSync(
  uploadPng,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);
{
  const { root } = await send("DOM.getDocument", { depth: -1 });
  const { nodeId } = await send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: 'input[type="file"]',
  });
  check("file input present in composer", nodeId > 0);
  await send("DOM.setFileInputFiles", {
    files: [uploadTxt, uploadPng],
    nodeId,
  });
}
// Chips appear and finish uploading (data-state=ready on both).
const chipsReady = await waitFor(
  `document.querySelectorAll('[data-state="ready"]').length === 2`,
  15000,
);
if (!chipsReady) {
  console.log(
    "DEBUG chips:",
    await evaluate(
      `[...document.querySelectorAll('[data-state]')].map((e) => e.dataset.state + ":" + e.dataset.filename).join(" | ") || "(none)"`,
    ),
  );
  console.log(
    "DEBUG pending box:",
    await evaluate(`document.querySelector('[aria-label="Pending attachments"]')?.outerHTML?.slice(0, 300) ?? "(none)"`),
  );
}
check("attachment chips uploaded (2 ready)", chipsReady);

await typeAndSend("describe my attachment");
await waitForStreamIdle();
// The user bubble renders the attachment chips; the image thumbnail loads
// from the server.
const bubbleAttachments = await waitFor(
  `(() => {
    const box = document.querySelector('[aria-label="Attached files"]');
    return !!box && box.innerText.includes("upload-notes.txt") && !!box.querySelector("img[src*='/api/files/']");
  })()`,
  10000,
);
check("sent user bubble shows attachment chips + thumbnail", bubbleAttachments);

// Lightbox: click the image thumbnail -> dialog; Escape closes it.
check("image thumbnail opens lightbox", await evaluate(`(() => {
  const box = document.querySelector('[aria-label="Attached files"]');
  const img = box?.querySelector("img");
  if (!img) return false;
  img.closest("button")?.click();
  return true;
})()`));
const lightboxOpen = await waitFor(`!!document.querySelector('[role="dialog"]')`, 5000);
check("image lightbox opens", lightboxOpen);
await evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
await sleep(300);
check(
  "lightbox closes on Escape",
  !(await evaluate(`!!document.querySelector('[role="dialog"]')`)),
);
await screenshot("attachments.png");

// Attachments survive a reload (server-persisted + linked to the message).
await send("Page.reload");
await waitFor(`!!document.querySelector("textarea")`, 15000);
const restoredAttachments = await waitFor(
  `(() => {
    const box = document.querySelector('[aria-label="Attached files"]');
    return !!box && box.innerText.includes("upload-notes.txt");
  })()`,
  15000,
);
check("attachments restored after reload", restoredAttachments);

/* --------------- 7b. URL attachments: link button -> fetch -> send --------------- */

// The fetch happens server-side (inside the container), so the URL must be
// reachable from there: host.docker.internal -> host mock server.
check("URL attach button present", await evaluate(`(() => {
  const btn = document.querySelector('button[aria-label="Attach from URL"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`));
const urlInputAppeared = await waitFor(`!!document.querySelector('input[aria-label="URL to attach"]')`, 5000);
check("URL input opens", urlInputAppeared);
await evaluate(`(() => {
  const input = document.querySelector('input[aria-label="URL to attach"]');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "http://host.docker.internal:${MOCK_PORT}/page/html");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return true;
})()`);
const urlChipReady = await waitFor(
  `(() => document.querySelectorAll('[data-state="ready"][data-filename="Mock HTML Title"]').length === 1)()`,
  15000,
);
check("URL chip fetched and ready (server-side fetch)", urlChipReady);
await typeAndSend("summarize the fetched page");
await waitForStreamIdle();
const urlBubble = await waitFor(
  `(() => {
    const boxes = document.querySelectorAll('[aria-label="Attached files"]');
    const box = boxes[boxes.length - 1];
    return !!box && box.innerText.includes("Mock HTML Title");
  })()`,
  10000,
);
check("sent bubble shows URL attachment chip", urlBubble);
await screenshot("url-attachment.png");

// Sidebar search hits the server ?q= endpoint (title + message content)
await evaluate(`(() => {
  const input = document.querySelector('input[type="search"]');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "Renamed via");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`);
const searchHit = await waitFor(
  `document.querySelector('nav[aria-label="Past conversations"]')?.innerText.includes("Renamed via UI")`,
  8000,
);
check("sidebar search finds the conversation (server ?q=)", searchHit);
await evaluate(`(() => {
  const input = document.querySelector('input[type="search"]');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`);
await sleep(400);

// Delete with confirmation: confirm dialog auto-accepted -> gone locally + server-side.
// Count-based: stale conversations from earlier runs may also be listed.
const deleteButtonsBefore = await evaluate(
  `document.querySelectorAll('nav[aria-label="Past conversations"] button[aria-label^="Delete"]').length`,
);
check("delete button clickable", await evaluate(`(() => {
  const btn = document.querySelector('nav[aria-label="Past conversations"] button[aria-label^="Delete"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`));
const deletedFromSidebar = await waitFor(
  `document.querySelectorAll('nav[aria-label="Past conversations"] button[aria-label^="Delete"]').length < ${deleteButtonsBefore}`,
  8000,
);
check("conversation removed from sidebar after confirm", deletedFromSidebar);
{
  // Poll: the browser fires DELETE asynchronously; the sidebar update is
  // instant (local dispatch) but the server round-trip may lag.
  await evaluate(
    `window.__deleteCheck = null; fetch("${baseUrl}api/conversations/${persistedConvoId}").then((r) => { window.__deleteCheck = r.status; }); true`,
  );
  const gone = await waitFor(`window.__deleteCheck === 404`, 8000);
  check("conversation deleted server-side", gone);
}

// --- Cleanup ---
{
  const res = await fetch(`${baseUrl}api/providers/${providerId}`, { method: "DELETE" });
  check("provider deleted", res.status === 204);
  // Web-search settings are restored verbatim (ciphertext included) by
  // cleanup() via the boot-time snapshot — see scripts/search-snapshot.mjs.
}

ws.close();
cleanup();

const total = failures === 0;
console.log(total ? "\nALL PROVIDER CHECKS PASSED" : `\n${failures} check(s) failed`);
console.log(`Screenshots in ${outDir}`);
process.exit(total ? 0 : 1);