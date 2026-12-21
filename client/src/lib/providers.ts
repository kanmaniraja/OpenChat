/**
 * Provider type metadata. The authoritative provider *rows* live in the
 * database (GET /api/providers); this file only carries labels and the
 * canonical type list shared with the server's Prisma enum.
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

export const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google Gemini",
  ollama: "Ollama",
  openai_compatible: "OpenAI-compatible",
};

/** Placeholder hints for the baseUrl field, per type. */
export const BASE_URL_PLACEHOLDERS: Record<ProviderType, string> = {
  openai: "https://api.openai.com/v1 (default)",
  anthropic: "https://api.anthropic.com (default)",
  google: "https://generativelanguage.googleapis.com (default)",
  ollama: "http://host.docker.internal:11434 (default in Docker)",
  openai_compatible: "http://localhost:1234/v1  (LM Studio, vLLM, OpenRouter…)",
};
