import type { ProviderType } from "./providers.js";
import type { AttachmentInfo, SearchSource } from "./types.js";

/**
 * Base URL for API requests.
 *
 * Empty by default -> same-origin requests, which work in both dev (Vite
 * proxies /api to the server) and production (nginx proxies /api).
 * Set VITE_API_URL only when the client is served from a different origin.
 */
const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, init);
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      // keep the HTTP message
    }
    throw new Error(message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/* ------------------------------- health -------------------------------- */

export type HealthStatus = {
  status: string;
  db: string;
  timestamp?: string;
  uptime?: number;
  error?: string;
};

export async function fetchHealth(): Promise<HealthStatus> {
  const response = await fetch(`${API_BASE}/api/health`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  return (await response.json()) as HealthStatus;
}

/* ------------------------------- providers -------------------------------- */

export interface ProviderDto {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string | null;
  apiKeyMasked: string | null;
  hasApiKey: boolean;
  defaultModel: string | null;
  models: string[];
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderInput {
  name?: string;
  type?: ProviderType;
  baseUrl?: string | null;
  /** Omit to keep the stored key; "" clears it. */
  apiKey?: string;
  defaultModel?: string | null;
  isEnabled?: boolean;
}

export function listProviders(): Promise<ProviderDto[]> {
  return request<ProviderDto[]>("/api/providers");
}

export function createProvider(input: ProviderInput): Promise<ProviderDto> {
  return request<ProviderDto>("/api/providers", json(input));
}

export function updateProvider(
  id: string,
  input: ProviderInput,
): Promise<ProviderDto> {
  return request<ProviderDto>(`/api/providers/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function deleteProvider(id: string): Promise<void> {
  return request<void>(`/api/providers/${id}`, { method: "DELETE" });
}

export interface TestResult {
  ok: boolean;
  models?: string[];
  count?: number;
  latencyMs?: number;
  error?: string;
}

export function testProvider(id: string): Promise<TestResult> {
  return request<TestResult>(`/api/providers/${id}/test`, { method: "POST" });
}

/* ------------------------------ conversations ------------------------------ */

export interface ConversationSummary {
  id: string;
  title: string;
  provider: string;
  providerId: string | null;
  model: string;
  systemPrompt: string | null;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationDetail extends ConversationSummary {
  messages: Array<{
    id: string;
    role: string;
    content: string;
    /** Web-search sources persisted on assistant messages (null when absent). */
    searchSources: SearchSource[] | null;
    /** Uploaded files linked to this message (empty when none). */
    attachments: AttachmentInfo[];
    createdAt: string;
  }>;
}

export function listConversations(q?: string): Promise<ConversationSummary[]> {
  const query = q && q.trim() !== "" ? `?q=${encodeURIComponent(q.trim())}` : "";
  return request<ConversationSummary[]>(`/api/conversations${query}`);
}

export function getConversation(id: string): Promise<ConversationDetail> {
  return request<ConversationDetail>(`/api/conversations/${encodeURIComponent(id)}`);
}

export function patchConversation(
  id: string,
  patch: { title?: string; systemPrompt?: string | null; model?: string },
): Promise<ConversationSummary> {
  return request<ConversationSummary>(`/api/conversations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function deleteConversation(id: string): Promise<void> {
  return request<void>(`/api/conversations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export interface ConversationEvent {
  type: string;
  conversationId?: string;
  title?: string;
}

/**
 * Open the server conversation-events channel (SSE). Returns a close function.
 * EventSource reconnects automatically; on unrecoverable failure the callback
 * fires once and we stop retrying (the app falls back to polling-free UX).
 */
export function openConversationEvents(
  onEvent: (event: ConversationEvent) => void,
  onDown?: () => void,
): () => void {
  const source = new EventSource(`${API_BASE}/api/conversations/events`);
  let closed = false;
  source.onmessage = (message) => {
    try {
      const event = JSON.parse(message.data) as ConversationEvent;
      if (event.type && event.type !== "hello") onEvent(event);
    } catch {
      // ignore malformed frames
    }
  };
  source.onerror = () => {
    // EventSource retries on its own; only surface persistent failure.
    if (!closed) onDown?.();
  };
  return () => {
    closed = true;
    source.close();
  };
}

/* ------------------------------ file attachments --------------------------- */

/**
 * Upload files to POST /api/files/upload (multipart). Uses XMLHttpRequest
 * because fetch() cannot report upload progress. Each file is uploaded as
 * its own request so progress/errors are per-chip.
 */
export function uploadFile(
  file: File,
  onProgress?: (fraction: number) => void,
): Promise<AttachmentInfo> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append("files", file, file.name);
    xhr.open("POST", `${API_BASE}/api/files/upload`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(event.loaded / event.total);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as {
            attachments?: AttachmentInfo[];
          };
          const attachment = parsed.attachments?.[0];
          if (attachment) resolve(attachment);
          else reject(new Error("Upload returned no attachment"));
        } catch {
          reject(new Error("Invalid upload response"));
        }
      } else {
        let message = `HTTP ${xhr.status}`;
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          if (parsed?.error) message = parsed.error;
        } catch {
          /* keep the HTTP message */
        }
        reject(new Error(message));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed (network error)"));
    xhr.send(form);
  });
}

/** Remove an unlinked attachment (e.g. a chip removed before sending). */
export function deleteAttachment(id: string): Promise<void> {
  return request<void>(`/api/files/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * Fetch a URL's content server-side and store it as an attachment
 * (POST /api/files/fetch-url). The server does the fetching because
 * browsers block cross-origin reads (CORS); the returned row flows through
 * the same attachmentIds chat pipeline as an uploaded file.
 */
export function fetchUrlAttachment(url: string): Promise<AttachmentInfo> {
  return request<{ attachments: AttachmentInfo[] }>("/api/files/fetch-url", {
    ...json({ url }),
  }).then((body) => {
    const attachment = body.attachments?.[0];
    if (!attachment) throw new Error("Fetch returned no attachment");
    return attachment;
  });
}

/** Direct URL for an attachment's bytes (images render; text opens as plain text). */
export function attachmentUrl(id: string): string {
  return `${API_BASE}/api/files/${encodeURIComponent(id)}`;
}

/* ------------------------------ web search ------------------------------- */

export type SearchProviderName =
  | "tavily"
  | "brave"
  | "searxng"
  | "duckduckgo"
  | "google_news";

export interface SearchSettingsDto {
  provider: SearchProviderName;
  /** Server-computed: true when a search can actually run. */
  configured: boolean;
  hasApiKey: boolean;
  apiKeyMasked: string | null;
  baseUrl: string | null;
  maxResults: number;
}

export interface SearchSettingsInput {
  provider?: SearchProviderName;
  /** Omit to keep the stored key; "" clears it. */
  apiKey?: string;
  baseUrl?: string | null;
  maxResults?: number;
}

export function getSearchSettings(): Promise<SearchSettingsDto> {
  return request<SearchSettingsDto>("/api/settings/search");
}

export function saveSearchSettings(
  input: SearchSettingsInput,
): Promise<SearchSettingsDto> {
  return request<SearchSettingsDto>("/api/settings/search", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}

export interface SearchTestResult {
  ok: boolean;
  count?: number;
  latencyMs?: number;
  error?: string;
  results?: SearchSource[];
}

/** Run a live search with (optionally unsaved) settings — Settings → Test. */
export function testSearchSettings(
  input: SearchSettingsInput = {},
): Promise<SearchTestResult> {
  return request<SearchTestResult>("/api/settings/search/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
}

/* --------------------------------- chat ---------------------------------- */

export interface ChatRequestBody {
  conversationId: string;
  message: string;
  providerId: string;
  model: string;
  systemPrompt?: string;
  /** Run the configured web search before calling the LLM. */
  webSearchEnabled?: boolean;
  /** Uploaded-file ids (POST /api/files/upload) attached to this message. */
  attachmentIds?: string[];
}

export interface ChatStreamHandlers {
  signal: AbortSignal;
  onDelta: (text: string) => void;
  /** Web-search sources arrived (only when webSearchEnabled was sent). */
  onSearchResults?: (sources: SearchSource[]) => void;
  onDone?: () => void;
  onError?: (message: string) => void;
}

/**
 * POST /api/chat with stream:true and parse the SSE frame stream:
 * data: {"type":"start"|"delta"|"done"|"error", ...}
 * Aborts surface as AbortError from fetch/reader reads.
 */
export async function chatStream(
  body: ChatRequestBody,
  handlers: ChatStreamHandlers,
): Promise<void> {
  const response = await fetch(`${API_BASE}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, stream: true }),
    signal: handlers.signal,
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const parsed = (await response.json()) as { error?: string };
      if (parsed?.error) message = parsed.error;
    } catch {
      // keep the HTTP message
    }
    throw new Error(message);
  }
  if (!response.body) throw new Error("Server returned no response body");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const handleFrame = (frame: string) => {
    for (const line of frame.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        const event = JSON.parse(payload) as {
          type?: string;
          text?: string;
          message?: string;
          sources?: SearchSource[];
        };
        if (event.type === "delta" && event.text) handlers.onDelta(event.text);
        else if (event.type === "search_results" && event.sources) {
          handlers.onSearchResults?.(event.sources);
        } else if (event.type === "error") {
          handlers.onError?.(event.message ?? "Stream error");
        } else if (event.type === "done") handlers.onDone?.();
      } catch {
        // ignore malformed frames
      }
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let separator: number;
    while ((separator = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      handleFrame(frame);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) handleFrame(buffer);
}
