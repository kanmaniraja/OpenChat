export type ChatRole = "user" | "assistant";

/** One web-search source attached to an assistant message (server-persisted). */
export type SearchSource = {
  title: string;
  url: string;
  snippet: string;
};

/**
 * An uploaded file attached to a user message. Image previews use
 * GET /api/files/:id (derived client-side from the id); text attachments
 * keep their extracted text server-side only.
 */
export type AttachmentInfo = {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  kind: "text" | "image";
};

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  createdAt: number;
  /** Set when the user pressed "Stop generating" mid-stream. */
  stopped?: boolean;
  /** Set when the provider stream failed (bad key, network, quota…). */
  error?: string;
  /** Web-search sources used for this assistant reply (if any). */
  searchSources?: SearchSource[];
  /** Files attached to this user message (if any). */
  attachments?: AttachmentInfo[];
}

export interface Conversation {
  id: string;
  title: string;
  /** ProviderConfig row id from the server (undefined until a provider is picked). */
  providerId?: string;
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  /** True when the conversation row exists (or will exist) on the server. */
  persisted?: boolean;
  /** Server-side message count, shown before messages are loaded. */
  messageCount?: number;
  createdAt: number;
  updatedAt: number;
}
