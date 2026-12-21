// Interactive smoke test for the OpenChat client via Chrome DevTools Protocol.
// Usage: node cdp-smoke.mjs <chrome-binary> <profile-dir> <out-dir> <base-url>
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , chromeBin, profileDir, outDir, baseUrl] = process.argv;
mkdirSync(outDir, { recursive: true });
// Start from a clean browser profile every run: the app persists conversations
// (including "· stopped" badges) in localStorage, and stale state from a prior
// run would make first-load assertions flaky.
rmSync(profileDir, { recursive: true, force: true });
const DEBUG_PORT = 9222;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Demo-mode isolation ---
// This suite asserts the demo responder's canned replies, which only run with
// zero *enabled* providers. The database is shared with the user's real setup,
// so temporarily disable any enabled providers for the duration of the run and
// restore them at the end. The snapshot file makes a crashed run self-heal on
// the next start (restore-then-restart), so user providers can never stay
// disabled by a killed suite.
const apiBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
const snapshotPath = join(outDir, "provider-snapshot.json");
const setProviderEnabled = async (id, isEnabled) => {
  try {
    await fetch(`${apiBase}api/providers/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ isEnabled }),
    });
  } catch {
    /* stack unreachable — the suite's own checks will fail on their terms */
  }
};
if (existsSync(snapshotPath)) {
  // Self-heal a previous run that died between disable and restore.
  try {
    for (const id of JSON.parse(readFileSync(snapshotPath, "utf8"))) {
      await setProviderEnabled(id, true);
    }
  } finally {
    rmSync(snapshotPath, { force: true });
  }
}
let disabledForRun = [];
try {
  const res = await fetch(`${apiBase}api/providers`);
  if (res.ok) {
    const providers = await res.json();
    disabledForRun = (Array.isArray(providers) ? providers : [])
      .filter((p) => p.isEnabled)
      .map((p) => p.id);
    if (disabledForRun.length > 0) {
      writeFileSync(snapshotPath, JSON.stringify(disabledForRun));
      for (const id of disabledForRun) await setProviderEnabled(id, false);
    }
  }
} catch {
  /* stack unreachable — reported by the checks below */
}

let failures = 0;
function check(name, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failures++;
}

// --- Launch Chrome headless with remote debugging ---
import { spawn } from "node:child_process";
const chrome = spawn(chromeBin, [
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
chrome.on("error", (err) => {
  console.error("chrome spawn error:", err.message);
  process.exit(2);
});

// Wait for the debug endpoint
let targets = null;
for (let i = 0; i < 60; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
    if (res.ok) {
      targets = await res.json();
      break;
    }
  } catch {
    /* not up yet */
  }
  await sleep(500);
}
if (!targets) {
  console.error("FAIL  chrome devtools endpoint never came up");
  chrome.kill();
  process.exit(1);
}

// Open the app in a new tab (PUT is required by modern Chrome)
const tabRes = await fetch(
  `http://127.0.0.1:${DEBUG_PORT}/json/new?${encodeURIComponent(baseUrl)}`,
  { method: "PUT" },
);
if (!tabRes.ok) {
  console.error(`FAIL  /json/new returned ${tabRes.status}`);
  chrome.kill();
  process.exit(1);
}
const tab = await tabRes.json();

// --- Minimal CDP client ---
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

// Wait for the app to mount
await evaluate(
  `new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (document.querySelector("textarea")) { clearInterval(iv); resolve(true); }
      else if (Date.now() - t0 > 15000) { clearInterval(iv); reject(new Error("app never mounted")); }
    }, 100);
  })`,
  true,
);
check("app mounted (textarea present)", true);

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

const waitFor = async (predicateJs, timeoutMs = 45000, intervalMs = 250) => {
  const start = Date.now();
  for (;;) {
    const ok = await evaluate(`(() => ${predicateJs})()`);
    if (ok) return true;
    if (Date.now() - start > timeoutMs) return false;
    await sleep(intervalMs);
  }
};

// A stream is "finished" once the Stop button is gone again. Waiting for the
// final marker text alone is racy: trailing tokens can still be in flight.
const waitForStreamIdle = async (timeoutMs = 60000) =>
  waitFor(`!document.querySelector('[aria-label="Stop generating"]')`, timeoutMs);

// --- Test 1: send a message, stream completes, markdown renders ---
await typeAndSend("Explain markdown please");
const stopAppeared = await waitFor(
  `!!document.querySelector('[aria-label="Stop generating"]')`,
  5000,
);
check("Stop Generating button appears while streaming", stopAppeared);

const streamCompleted = await waitFor(
  `document.body.innerText.includes("Inline code like")`,
  60000,
);
check("demo stream completed", streamCompleted);
await waitForStreamIdle();
await sleep(400);

const markdownChecks = await evaluate(`(() => {
  const md = document.querySelector(".markdown");
  return {
    hasTable: !!md?.querySelector("table"),
    hasTh: !!md?.querySelector("th"),
    highlightedSpans: md ? md.querySelectorAll("pre code span[class*='hljs-']").length : 0,
    hasCheckbox: !!md?.querySelector('input[type="checkbox"]'),
    copyButtons: document.querySelectorAll('[aria-label="Copy code"]').length,
    headerTitle: document.querySelector("header h1")?.textContent?.trim(),
    sidebarHasConversation: [...document.querySelectorAll("nav[aria-label='Past conversations'] button span")].some(s => s.textContent === "Explain markdown please"),
    stoppedBadge: document.body.innerText.includes("· stopped"),
  };
})()`);
check("GFM table rendered", markdownChecks.hasTable && markdownChecks.hasTh);
check("syntax highlighting spans present", markdownChecks.highlightedSpans > 0, `${markdownChecks.highlightedSpans} spans`);
check("task-list checkbox rendered", markdownChecks.hasCheckbox);
check("code block Copy button present", markdownChecks.copyButtons >= 1);
check("conversation auto-titled from first message", markdownChecks.headerTitle === "Explain markdown please", markdownChecks.headerTitle);
check("sidebar lists the conversation", markdownChecks.sidebarHasConversation);
check("no stopped badge on completed message", !markdownChecks.stoppedBadge);

await screenshot("desktop-after-stream.png");

// --- Test 2: Stop Generating mid-stream marks the message as stopped ---
await typeAndSend("second message to stop");
await sleep(900);
const stopClicked = await evaluate(`(() => {
  const btn = document.querySelector('[aria-label="Stop generating"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`);
check("Stop button clickable", stopClicked);
const stoppedBadge = await waitFor(
  `document.body.innerText.includes("· stopped")`,
  8000,
);
check("stopped badge shown after Stop", stoppedBadge);
await screenshot("desktop-stopped.png");

// --- Test 3: Regenerate re-streams the last reply ---
await typeAndSend("third message");
const thirdCompleted = await waitFor(
  `document.body.innerText.includes("Inline code like")`,
  60000,
);
check("third message streamed to completion", thirdCompleted);
await waitForStreamIdle();
await sleep(300);
const assistantCountBefore = await evaluate(
  `document.querySelectorAll(".markdown").length`,
);
await evaluate(`(() => {
  const btns = [...document.querySelectorAll('[aria-label="Regenerate"]')];
  const last = btns[btns.length - 1];
  if (!last) return false;
  last.click();
  return true;
})()`);
const regenerated = await waitFor(
  `!!document.querySelector('[aria-label="Stop generating"]')`,
  5000,
);
check("Regenerate starts a new stream", regenerated);
const regenCompleted = await waitFor(
  `document.body.innerText.includes("Inline code like")`,
  60000,
);
check("regenerated stream completed", regenCompleted);
await sleep(300);
const assistantCountAfter = await evaluate(
  `document.querySelectorAll(".markdown").length`,
);
check(
  "regenerate replaced the assistant message (count stable)",
  assistantCountAfter === assistantCountBefore,
  `before=${assistantCountBefore} after=${assistantCountAfter}`,
);

// --- Test 4: Edit & resend on a user message ---
await evaluate(`(() => {
  const btns = [...document.querySelectorAll('[aria-label="Edit & resend"]')];
  const last = btns[btns.length - 1];
  if (!last) return false;
  last.click();
  return true;
})()`);
await sleep(200);
const draftRestored = await evaluate(
  `document.querySelector("textarea")?.value`,
);
check(
  "Edit loads message back into composer",
  draftRestored === "third message",
  `draft="${draftRestored}"`,
);
// Send the edited message; it should replace in place (count stable)
await evaluate(`(() => {
  const ta = document.querySelector("textarea");
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return true;
})()`);
const editedCompleted = await waitFor(
  `document.body.innerText.includes("Inline code like")`,
  60000,
);
check("edited message re-streamed", editedCompleted);
await waitForStreamIdle();

// --- Test 5: mobile viewport → sidebar becomes a slide-over drawer ---
await send("Emulation.setDeviceMetricsOverride", {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
});
await evaluate(`location.reload()`);
await sleep(500);
await evaluate(
  `new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (document.querySelector("textarea")) { clearInterval(iv); resolve(true); }
      else if (Date.now() - t0 > 15000) { clearInterval(iv); reject(new Error("no mount after reload")); }
    }, 100);
  })`,
  true,
);
const drawerHidden = await evaluate(`(() => {
  const aside = document.querySelector("aside");
  const rect = aside?.getBoundingClientRect();
  return rect ? rect.right <= 1 : null;
})()`);
check("sidebar off-canvas on mobile (fresh load)", drawerHidden === true);
await screenshot("mobile-closed.png");

const drawerOpened = await evaluate(`(() => {
  const btn = document.querySelector('[aria-label="Toggle sidebar"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`);
check("Toggle sidebar button present on mobile", drawerOpened);
await sleep(400);
const drawerVisible = await evaluate(`(() => {
  const aside = document.querySelector("aside");
  const rect = aside?.getBoundingClientRect();
  return rect ? rect.left === 0 : null;
})()`);
check("drawer slides in on mobile", drawerVisible === true);
await screenshot("mobile-open.png");

// --- Done ---
console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
// Restore providers disabled for demo-mode isolation (net-zero user state).
for (const id of disabledForRun) await setProviderEnabled(id, true);
rmSync(snapshotPath, { force: true });
ws.close();
chrome.kill();
process.exit(failures === 0 ? 0 : 1);
