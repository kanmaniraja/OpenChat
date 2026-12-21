/**
 * Unified LLM streaming adapters.
 *
 * Each provider protocol is implemented with native fetch and normalized to a
 * single interface: `streamChat()` yields text deltas as an async generator,
 * regardless of whether the wire format is OpenAI-style SSE, Anthropic typed
 * SSE events, Google Gemini SSE, or Ollama NDJSON. The /api/chat route turns
 * those deltas into one consistent SSE stream for the browser.
 *
 * Convention: `baseUrl` is the API root *without* trailing paths, e.g.
 *   openai:            https://api.openai.com/v1        (+ /chat/completions)
 *   openai_compatible: http://localhost:1234/v1         (+ /chat/completions)
 *   anthropic:          https://api.anthropic.com       (+ /v1/messages)
 *   google:             https://generativelanguage.googleapis.com (+ /v1beta/...)
 *   ollama:             http://localhost:11434          (+ /api/chat)
 */

export type ProviderType =
  | "openai"
  | "anthropic"
  | "google"
  | "ollama"
  | "openai_compatible";

export const PROVIDER_TYPES: ProviderType[] = [
  "openai",
  "anthropic",
  "google",
  "ollama",
  "openai_compatible",
];

/**
 * A message part: plain text or an image (base64, no data: prefix).
 * String content is the common case; arrays enable vision-capable models.
 */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string };

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

/** Flatten a message's content to plain text (image parts contribute nothing). */
export function textContent(content: string | ContentPart[]): string {
  if (typeof content === "string") return content;
  return content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

/** Extract the image parts of a message, in order. */
export function imageParts(content: string | ContentPart[]): Extract<ContentPart, { type: "image" }>[] {
  if (typeof content === "string") return [];
  return content.filter(
    (part): part is Extract<ContentPart, { type: "image" }> => part.type === "image",
  );
}

export interface LlmRequest {
  type: ProviderType;
  /** Resolved API root (defaults applied by resolveBaseUrl). */
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: LlmMessage[];
  signal: AbortSignal;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

/**
 * Trailing path segments that the OpenAI-style adapters append themselves.
 * Users sometimes paste the full endpoint URL (…/v1/chat/completions) from
 * another tool's docs; stripping these keeps both forms working. Idempotent
 * by construction: the adapter re-appends the same path it just removed.
 */
const TRAILING_OPENAI_ENDPOINT =
  /\/(?:chat\/completions|completions|embeddings|responses|models)\/?$/i;

/** Default API roots per provider type. ollama honours OLLAMA_BASE_URL. */
export function resolveBaseUrl(
  type: ProviderType,
  explicit?: string | null,
): string {
  const trimmed = explicit?.trim();
  if (trimmed) {
    const root = trimmed.replace(/\/+$/, "");
    if (type === "openai" || type === "openai_compatible") {
      return root.replace(TRAILING_OPENAI_ENDPOINT, "").replace(/\/+$/, "");
    }
    return root;
  }
  switch (type) {
    case "openai":
      return process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1";
    case "anthropic":
      return "https://api.anthropic.com";
    case "google":
      return "https://generativelanguage.googleapis.com";
    case "ollama":
      return (
        process.env.OLLAMA_BASE_URL?.trim() || "http://localhost:11434"
      );
    case "openai_compatible":
      throw new LlmError(
        "This provider needs a baseUrl (e.g. http://localhost:1234/v1 for LM Studio, or the OpenRouter/LM Studio/vLLM URL).",
        400,
      );
  }
}

/* ---------------------------------- HTTP ---------------------------------- */

async function readErrorBody(res: Response): Promise<string> {
  try {
    const text = await res.text();
    return text.length > 500 ? `${text.slice(0, 500)}…` : text;
  } catch {
    return "";
  }
}

/** Human hints for common upstream HTTP failures. */
const STATUS_HINTS: Record<number, string> = {
  401: "check the API key in Settings → Providers",
  403: "the key lacks access to this model — check permissions/quota",
  404: "check the model id and the base URL path — OpenAI-compatible servers usually require a /v1 prefix",
  429: "rate limited — slow down or check the provider quota",
  503: "the provider is overloaded — try again shortly",
};

async function toLlmError(res: Response): Promise<LlmError> {
  const body = await readErrorBody(res);
  const detail = body ? `: ${body}` : "";
  const hint = STATUS_HINTS[res.status] ? ` (${STATUS_HINTS[res.status]})` : "";
  return new LlmError(
    `Provider responded ${res.status} ${res.statusText}${hint}${detail}`,
    res.status,
  );
}

/**
 * Wrap fetch-level failures (DNS, connection refused, TLS) into an actionable
 * message. Client aborts pass through untouched.
 */
function networkError(baseUrl: string, error: unknown, signal: AbortSignal): never {
  if (error instanceof LlmError) throw error;
  if (signal.aborted || (error as Error)?.name === "AbortError") {
    throw error;
  }
  const reason = error instanceof Error ? error.message : String(error);
  throw new LlmError(
    `Could not reach the provider at ${baseUrl} (${reason}). Check that it is running and the base URL is correct.`,
    502,
  );
}

/** True when the URL has a non-empty path (e.g. http://host/v1). */
function hasUrlPath(url: string): boolean {
  try {
    return new URL(url).pathname.replace(/\/+$/, "") !== "";
  } catch {
    return true;
  }
}

/**
 * Extract an error message from a 2xx response that carries a JSON error
 * payload instead of the expected SSE stream. Some servers do this — LM
 * Studio answers unknown paths with HTTP 200 + {"error":"Unexpected endpoint
 * or method. (POST /chat/completions)"} and logs "Returning 200 anyway"
 * (lmstudio-bug-tracker#618). Returns null for ordinary responses.
 */
async function jsonErrorPayload(res: Response): Promise<string | null> {
  if (!res.ok) return null;
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) return null;
  // Read a clone so the original body stays available to the caller.
  const text = await res.clone().text();
  try {
    const parsed: unknown = JSON.parse(text);
    const error = (parsed as { error?: unknown })?.error;
    if (typeof error === "string") return error;
    if (error && typeof error === "object") {
      const message = (error as { message?: unknown }).message;
      if (typeof message === "string") return message;
    }
  } catch {
    /* not JSON after all */
  }
  return null;
}

/**
 * Fetch an OpenAI-compatible endpoint (chat/completions, models), healing the
 * classic local-server base-URL mistake: when the server responds with LM
 * Studio's "Unexpected endpoint or method" error and the base URL has no path
 * prefix, retry once with /v1 appended — that is where LM Studio (and most
 * OpenAI-compatible servers) expose their API. Any other JSON error payload
 * is thrown as an LlmError instead of being silently parsed as an empty SSE
 * stream.
 */
async function fetchOpenAIEndpoint(
  baseUrl: string,
  endpoint: string,
  init: RequestInit,
): Promise<Response> {
  let res = await fetch(`${baseUrl}${endpoint}`, init);
  let payload = await jsonErrorPayload(res);
  if (payload === null) return res;
  if (/unexpected endpoint or method/i.test(payload) && !hasUrlPath(baseUrl)) {
    const healed = await fetch(`${baseUrl}/v1${endpoint}`, init);
    const healedPayload = await jsonErrorPayload(healed);
    if (healedPayload === null) return healed;
    payload = healedPayload;
  }
  throw new LlmError(
    `Provider responded with an error payload: ${payload}`,
    502,
  );
}

/** Split a byte stream into newline-delimited lines (handles chunk boundaries). */
async function* readLines(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
        buffer = buffer.slice(newlineIndex + 1);
        if (line.length > 0) yield line;
      }
    }
    buffer += decoder.decode();
    const tail = buffer.trim();
    if (tail.length > 0) yield tail;
  } finally {
    reader.releaseLock();
  }
}

function authHeaders(
  type: ProviderType,
  apiKey: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (!apiKey) return headers;
  switch (type) {
    case "openai":
    case "openai_compatible":
    case "ollama": // ollama ignores auth, but harmless if set
      headers.authorization = `Bearer ${apiKey}`;
      break;
    case "anthropic":
      headers["x-api-key"] = apiKey;
      headers["anthropic-version"] = "2023-06-01";
      break;
    case "google":
      headers["x-goog-api-key"] = apiKey;
      break;
  }
  return headers;
}

/* ---------------------------- Wire encoders ------------------------------- */

/** OpenAI chat-completions content: string or text/image_url parts. */
function encodeOpenAIContent(content: string | ContentPart[]): unknown {
  if (typeof content === "string") return content;
  return content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : {
          type: "image_url",
          image_url: { url: `data:${part.mimeType};base64,${part.data}` },
        },
  );
}

/** Anthropic messages content: text or base64 image source blocks. */
function encodeAnthropicContent(content: string | ContentPart[]): unknown {
  if (typeof content === "string") return content;
  return content.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : {
          type: "image",
          source: {
            type: "base64",
            media_type: part.mimeType,
            data: part.data,
          },
        },
  );
}

/** Google Gemini parts: text or inline_data. */
function encodeGoogleContent(content: string | ContentPart[]): unknown[] {
  if (typeof content === "string") return [{ text: content }];
  return content.map((part) =>
    part.type === "text"
      ? { text: part.text }
      : { inline_data: { mime_type: part.mimeType, data: part.data } },
  );
}

/** Ollama /api/chat message: string content + parallel images array. */
function encodeOllamaMessage(message: LlmMessage): Record<string, unknown> {
  const images = imageParts(message.content).map((part) => part.data);
  return {
    role: message.role,
    content: textContent(message.content),
    ...(images.length > 0 ? { images } : {}),
  };
}

/* -------------------------------- Adapters -------------------------------- */

/** OpenAI chat completions SSE. Used by openai + openai_compatible. */
async function* streamOpenAI(
  request: LlmRequest,
): AsyncGenerator<string> {
  let res: Response;
  try {
    res = await fetchOpenAIEndpoint(request.baseUrl, "/chat/completions", {
      method: "POST",
      headers: authHeaders(request.type, request.apiKey),
      body: JSON.stringify({
        model: request.model,
        messages: request.messages.map((m) => ({
          role: m.role,
          content: encodeOpenAIContent(m.content),
        })),
        stream: true,
      }),
      signal: request.signal,
    });
  } catch (error) {
    networkError(request.baseUrl, error, request.signal);
  }
  if (!res.ok) throw await toLlmError(res);
  if (!res.body) throw new LlmError("Provider returned an empty body");

  for await (const line of readLines(res.body)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") return;
    try {
      const parsed = JSON.parse(payload) as {
        choices?: Array<{ delta?: { content?: string | null } }>;
      };
      const delta = parsed.choices?.[0]?.delta?.content;
      if (delta) yield delta;
    } catch {
      // Ignore malformed keep-alive payloads.
    }
  }
}

/** Anthropic messages SSE (typed events). */
async function* streamAnthropic(
  request: LlmRequest,
): AsyncGenerator<string> {
  const system = request.messages
    .filter((m) => m.role === "system")
    .map((m) => textContent(m.content))
    .join("\n");
  const messages = request.messages
    .filter((m) => m.role !== "system")
    .map(({ role, content }) => ({
      role,
      content: encodeAnthropicContent(content),
    }));

  let res: Response;
  try {
    res = await fetch(`${request.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        ...authHeaders("anthropic", request.apiKey),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: request.model,
        max_tokens: 4096,
        stream: true,
        ...(system ? { system } : {}),
        messages,
      }),
      signal: request.signal,
    });
  } catch (error) {
    networkError(request.baseUrl, error, request.signal);
  }
  if (!res.ok) throw await toLlmError(res);
  if (!res.body) throw new LlmError("Provider returned an empty body");

  let event = "";
  for await (const line of readLines(res.body)) {
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (event === "content_block_delta") {
      try {
        const parsed = JSON.parse(payload) as {
          delta?: { text?: string };
        };
        if (parsed.delta?.text) yield parsed.delta.text;
      } catch {
        // ignore
      }
    } else if (event === "error") {
      try {
        const parsed = JSON.parse(payload) as {
          error?: { message?: string };
        };
        throw new LlmError(
          `Anthropic stream error: ${parsed.error?.message ?? payload}`,
        );
      } catch (error) {
        if (error instanceof LlmError) throw error;
        throw new LlmError(`Anthropic stream error: ${payload}`);
      }
    }
    // message_start / message_stop / ping etc. are ignored.
  }
}

/** Google Gemini streamGenerateContent SSE. */
async function* streamGoogle(
  request: LlmRequest,
): AsyncGenerator<string> {
  const system = request.messages
    .filter((m) => m.role === "system")
    .map((m) => textContent(m.content))
    .join("\n");
  const contents = request.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: encodeGoogleContent(m.content),
    }));

  const url = `${request.baseUrl}/v1beta/models/${encodeURIComponent(
    request.model,
  )}:streamGenerateContent?alt=sse`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: authHeaders("google", request.apiKey),
      body: JSON.stringify({
        contents,
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      }),
      signal: request.signal,
    });
  } catch (error) {
    networkError(request.baseUrl, error, request.signal);
  }
  if (!res.ok) throw await toLlmError(res);
  if (!res.body) throw new LlmError("Provider returned an empty body");

  for await (const line of readLines(res.body)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") return;
    try {
      const parsed = JSON.parse(payload) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      const parts = parsed.candidates?.[0]?.content?.parts;
      if (parts) {
        for (const part of parts) {
          if (part.text) yield part.text;
        }
      }
    } catch {
      // ignore malformed payloads
    }
  }
}

/** Ollama /api/chat (NDJSON, not SSE — normalized here). */
async function* streamOllama(
  request: LlmRequest,
): AsyncGenerator<string> {
  let res: Response;
  try {
    res = await fetch(`${request.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages.map(encodeOllamaMessage),
        stream: true,
      }),
      signal: request.signal,
    });
  } catch (error) {
    networkError(request.baseUrl, error, request.signal);
  }
  if (!res.ok) throw await toLlmError(res);
  if (!res.body) throw new LlmError("Provider returned an empty body");

  for await (const line of readLines(res.body)) {
    try {
      const parsed = JSON.parse(line) as {
        message?: { content?: string };
        done?: boolean;
        error?: string;
      };
      if (parsed.error) throw new LlmError(`Ollama: ${parsed.error}`);
      if (parsed.message?.content) yield parsed.message.content;
      if (parsed.done) return;
    } catch (error) {
      if (error instanceof LlmError) throw error;
      // Non-JSON keep-alive lines are ignored.
    }
  }
}

/** Dispatch to the adapter for a provider type. */
export function streamChat(request: LlmRequest): AsyncGenerator<string> {
  switch (request.type) {
    case "openai":
    case "openai_compatible":
      return streamOpenAI(request);
    case "anthropic":
      return streamAnthropic(request);
    case "google":
      return streamGoogle(request);
    case "ollama":
      return streamOllama(request);
  }
}

/* ------------------------------ Model listing ------------------------------- */

/**
 * Fetch the available model ids for a provider. Used by
 * POST /api/providers/:id/test.
 */
export async function fetchModels(
  type: ProviderType,
  baseUrl: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<string[]> {
  try {
    return await listModels(type, baseUrl, apiKey, signal);
  } catch (error) {
    networkError(baseUrl, error, signal);
  }
}

async function listModels(
  type: ProviderType,
  baseUrl: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<string[]> {
  switch (type) {
    case "openai":
    case "openai_compatible": {
      const res = await fetchOpenAIEndpoint(baseUrl, "/models", {
        headers: authHeaders(type, apiKey),
        signal,
      });
      if (!res.ok) throw await toLlmError(res);
      const parsed = (await res.json()) as { data?: Array<{ id?: string }> };
      return (parsed.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => !!id)
        .sort();
    }
    case "anthropic": {
      const res = await fetch(`${baseUrl}/v1/models`, {
        headers: authHeaders("anthropic", apiKey),
        signal,
      });
      if (!res.ok) throw await toLlmError(res);
      const parsed = (await res.json()) as { data?: Array<{ id?: string }> };
      return (parsed.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => !!id)
        .sort();
    }
    case "google": {
      const res = await fetch(`${baseUrl}/v1beta/models`, {
        headers: authHeaders("google", apiKey),
        signal,
      });
      if (!res.ok) throw await toLlmError(res);
      const parsed = (await res.json()) as {
        models?: Array<{ name?: string }>;
      };
      return (parsed.models ?? [])
        .map((m) => m.name?.replace(/^models\//, ""))
        .filter((id): id is string => !!id)
        .sort();
    }
    case "ollama": {
      const res = await fetch(`${baseUrl}/api/tags`, { signal });
      if (!res.ok) throw await toLlmError(res);
      const parsed = (await res.json()) as {
        models?: Array<{ name?: string }>;
      };
      return (parsed.models ?? [])
        .map((m) => m.name)
        .filter((id): id is string => !!id)
        .sort();
    }
  }
}
