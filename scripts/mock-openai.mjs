#!/usr/bin/env node
/**
 * Mock OpenAI-compatible API server for end-to-end testing — no API keys needed.
 *
 * Implements the two endpoints OpenChat's openai / openai_compatible adapters use:
 *   GET  /v1/models              -> { data: [{ id }, ...] }
 *   POST /v1/chat/completions   -> SSE stream of chat.completion.chunk deltas
 *
 * Auth: every request must send `Authorization: Bearer <MOCK_API_KEY>`
 * (default "sk-mock-1234567890abcd"); anything else gets a 401, which lets
 * the E2E test prove the server encrypts/decrypts keys correctly.
 *
 * Usage: MOCK_PORT=4098 MOCK_API_KEY=sk-… node scripts/mock-openai.mjs
 */
import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 4098);
const API_KEY = process.env.MOCK_API_KEY ?? "sk-mock-1234567890abcd";
const MODELS = ["mock-large", "mock-small", "mock-embed"];
/** Last POST /v1/chat/completions body, for /debug/last-chat-request. */
let lastChatRequest = null;
/**
 * Ring buffer of recent chat-completion bodies, for /debug/chat-requests.
 * Tests must not assume the last request is theirs: OpenChat fires an
 * async auto-title LLM call after every brand-new conversation's first
 * exchange, which can overwrite lastChatRequest mid-assertion.
 */
const chatRequests = [];

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// 1x1 transparent PNG, served at /page/image.png for URL-attachment E2E.
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);

  if (req.method === "GET" && url.pathname === "/v1/models") {
    if (req.headers.authorization !== `Bearer ${API_KEY}`) {
      send(res, 401, { error: { message: "Invalid API key" } });
      return;
    }
    send(res, 200, { object: "list", data: MODELS.map((id) => ({ id, object: "model" })) });
    return;
  }

  if (req.method === "GET" && url.pathname === "/debug/last-chat-request") {
    // E2E assertion hook: the last /v1/chat/completions body we received.
    send(res, 200, lastChatRequest ?? {});
    return;
  }

  if (req.method === "GET" && url.pathname === "/debug/chat-requests") {
    // E2E assertion hook: every /v1/chat/completions body we received
    // (bounded ring buffer) — race-free alternative to last-chat-request.
    send(res, 200, chatRequests);
    return;
  }

  if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
    if (req.headers.authorization !== `Bearer ${API_KEY}`) {
      send(res, 401, { error: { message: "Invalid API key" } });
      return;
    }
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        send(res, 400, { error: { message: "bad json" } });
        return;
      }
      lastChatRequest = parsed;
      chatRequests.push(parsed);
      if (chatRequests.length > 20) chatRequests.shift();
      // User content may be a string or an array of content parts
      // (multimodal); echo the text of the last user message.
      const lastUser = [...(parsed.messages ?? [])]
        .reverse()
        .find((m) => m.role === "user");
      const rawContent = lastUser?.content;
      const text = Array.isArray(rawContent)
        ? rawContent
            .filter((part) => part?.type === "text")
            .map((part) => part.text)
            .join("")
        : String(rawContent ?? "");
      const reply = `echo:${text.slice(0, 200)}`;

      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "connection": "keep-alive",
      });

      // Stream the reply word-by-word so abort behaviour is observable.
      const tokens = reply.split(/(?<= )/);
      let index = 0;
      let closed = false;
      // Node fires IncomingMessage "close" once the request body is read —
      // that is NOT a disconnect. res "close" with writableEnded=false is.
      res.on("close", () => {
        if (!res.writableEnded) closed = true;
      });

      const timer = setInterval(() => {
        if (closed) {
          clearInterval(timer);
          res.end();
          return;
        }
        if (index >= tokens.length) {
          res.write(`data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: "stop" }],
          })}\n\n`);
          res.write("data: [DONE]\n\n");
          clearInterval(timer);
          res.end();
          return;
        }
        const token = tokens[index++];
        res.write(`data: ${JSON.stringify({
          choices: [{ delta: { content: token } }],
        })}\n\n`);
      }, 15);
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/search") {
    // Fake Tavily-style search API (used by the web-search E2E checks).
    // Any bearer key is accepted; results echo the query so tests can assert.
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let query = "";
      let maxResults = 5;
      try {
        const parsed = JSON.parse(raw);
        query = String(parsed.query ?? "");
        maxResults = Number(parsed.max_results) || 5;
      } catch {
        /* tolerate; return empty results */
      }
      const count = Math.max(0, Math.min(maxResults, 20));
      const results = Array.from({ length: count }, (_, i) => ({
        title: `Mock result ${i + 1} for: ${query}`,
        url: `https://example.com/${i + 1}`,
        content: `Snippet ${i + 1} about "${query}"`,
      }));
      send(res, 200, { query, results });
    });
    return;
  }

  if (
    req.method === "GET" &&
    url.pathname === "/rss/search"
  ) {
    // Fake Google News RSS feed (web-search E2E checks). Echoes the query
    // into item titles so tests can assert; shape matches real Google News.
    const query = url.searchParams.get("q") ?? "";
    const items = Array.from({ length: 5 }, (_, i) => {
      const title = `Mock news ${i + 1} about: ${query}`;
      const link = `https://news.example.com/article/${i + 1}?q=${encodeURIComponent(query)}`;
      return `<item><title>${escapeXml(title)}</title><link>${link}</link><pubDate>Tue, 22 Dec 2026 12:00:00 GMT</pubDate><source>Mock Press ${i + 1}</source><description>&lt;a href="${link}"&gt;Read more&lt;/a&gt;</description></item>`;
    }).join("");
    send(res, 200, `<?xml version="1.0" encoding="UTF-8"?><rss><channel>${items}</channel></rss>`, {
      "content-type": "application/rss+xml; charset=utf-8",
    });
    return;
  }

  // Fake web pages for URL-attachment E2E (POST /api/files/fetch-url tests).
  if (req.method === "GET" && url.pathname === "/page/text") {
    send(res, 200, "Mock page text: the secret is 42.&more entities &amp; markup", {
      "content-type": "text/plain; charset=utf-8",
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/page/html") {
    send(res, 200, `<!DOCTYPE html><html><head><title>Mock HTML Title</title><style>body{color:red}</style><script>var junk=1;</script></head><body><h1>Heading One</h1><p>First paragraph with <a href="https://example.com/target">a link</a>.</p><ul><li>Item one</li><li>Item two</li></ul></body></html>`, {
      "content-type": "text/html; charset=utf-8",
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/page/image.png") {
    res.writeHead(200, { "content-type": "image/png", "content-length": String(PNG_1PX.byteLength) });
    res.end(PNG_1PX);
    return;
  }
  if (req.method === "GET" && url.pathname === "/page/binary") {
    send(res, 200, "not-text-bytes", { "content-type": "application/octet-stream" });
    return;
  }

  if (req.method === "GET" && url.pathname === "/html/") {
    // Fake DuckDuckGo bot-challenge page (AC-4b): the real DDG HTML endpoint
    // answers scraping with HTTP 202 + this challenge. The server must fail
    // loudly instead of returning empty results.
    send(res, 202, `<!DOCTYPE html><html><body><div class="challenge">Unfortunately, bots use DuckDuckGo too. Please complete the following challenge to confirm this search was made by a human.</div></body></html>`, {
      "content-type": "text/html; charset=utf-8",
    });
    return;
  }

  if (
    req.method === "GET" &&
    url.pathname === "/models"
  ) {
    // LM Studio quirk emulation (lmstudio-bug-tracker#618): its server
    // answers unknown paths with HTTP 200 + an error JSON body instead of
    // 404 ("Unexpected endpoint or method... Returning 200 anyway" in its
    // logs). Lets the E2E suite prove the adapter's missing-/v1 auto-heal.
    send(res, 200, {
      error: `Unexpected endpoint or method. (${req.method} ${url.pathname})`,
    });
    return;
  }

  if (
    req.method === "POST" &&
    url.pathname === "/chat/completions"
  ) {
    // Same quirk as GET /models above.
    send(res, 200, {
      error: `Unexpected endpoint or method. (${req.method} ${url.pathname})`,
    });
    return;
  }

  send(res, 404, { error: { message: "not found" } });
});

server.listen(PORT, () => {
  console.log(`[mock-openai] listening on http://localhost:${PORT}/v1`);
});