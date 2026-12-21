import { Router } from "express";
import { prisma } from "../db.js";
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
  requireEncryptionKey,
} from "../llm/encrypt.js";
import {
  SEARCH_PROVIDERS,
  searchConfigured,
  searchWeb,
  type SearchProviderName,
  type SearchSettings,
} from "../llm/search.js";

export const settingsRouter = Router();

/** Singleton SearchConfig row id. */
const SEARCH_CONFIG_ID = "main";

function isSearchProvider(value: unknown): value is SearchProviderName {
  return (
    typeof value === "string" &&
    (SEARCH_PROVIDERS as string[]).includes(value)
  );
}

/**
 * Load the effective search settings (decrypted). Shared with the chat route.
 * Falls back to sane defaults when nothing is stored; an undecryptable key
 * (ENCRYPTION_KEY rotated/missing) degrades to "no key" instead of throwing.
 */
export async function loadSearchSettings(): Promise<SearchSettings> {
  const row = await prisma.searchConfig.findUnique({
    where: { id: SEARCH_CONFIG_ID },
  });
  if (!row) {
    return { provider: "tavily", apiKey: null, baseUrl: null, maxResults: 5 };
  }
  let apiKey: string | null = null;
  if (row.apiKey) {
    try {
      apiKey = decryptSecret(row.apiKey, process.env.ENCRYPTION_KEY ?? "");
    } catch {
      apiKey = null;
    }
  }
  return {
    provider: row.provider,
    apiKey,
    baseUrl: row.baseUrl,
    maxResults: row.maxResults,
  };
}

/** GET /api/settings/search — never exposes the raw key. */
settingsRouter.get("/search", async (_req, res) => {
  const settings = await loadSearchSettings();
  res.json({
    provider: settings.provider,
    // Server-computed: can a search actually run with these settings?
    configured: searchConfigured(settings),
    hasApiKey: !!settings.apiKey,
    apiKeyMasked: maskSecret(settings.apiKey),
    baseUrl: settings.baseUrl,
    maxResults: settings.maxResults,
  });
});

/** PUT /api/settings/search — provider, apiKey ("" clears), baseUrl, maxResults. */
settingsRouter.put("/search", async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const data: {
    provider?: SearchProviderName;
    apiKey?: string | null;
    baseUrl?: string | null;
    maxResults?: number;
  } = {};

  if (body.provider !== undefined) {
    if (!isSearchProvider(body.provider)) {
      res
        .status(400)
        .json({ error: `provider must be one of: ${SEARCH_PROVIDERS.join(", ")}` });
      return;
    }
    data.provider = body.provider;
  }
  if (body.apiKey !== undefined) {
    if (typeof body.apiKey !== "string") {
      res.status(400).json({ error: "apiKey must be a string" });
      return;
    }
    data.apiKey = body.apiKey === "" ? null : encryptSecret(body.apiKey, requireEncryptionKey());
  }
  if (body.baseUrl !== undefined) {
    if (body.baseUrl !== null && typeof body.baseUrl !== "string") {
      res.status(400).json({ error: "baseUrl must be a string or null" });
      return;
    }
    data.baseUrl =
      typeof body.baseUrl === "string" ? body.baseUrl.trim() || null : null;
  }
  if (body.maxResults !== undefined) {
    const value = Number(body.maxResults);
    if (!Number.isInteger(value) || value < 1 || value > 20) {
      res.status(400).json({ error: "maxResults must be an integer 1-20" });
      return;
    }
    data.maxResults = value;
  }
  if (Object.keys(data).length === 0) {
    res.status(400).json({ error: "No fields to update" });
    return;
  }

  const row = await prisma.searchConfig.upsert({
    where: { id: SEARCH_CONFIG_ID },
    create: { id: SEARCH_CONFIG_ID, ...data },
    update: data,
  });
  const updated = await loadSearchSettings();
  res.json({
    provider: updated.provider,
    configured: searchConfigured(updated),
    hasApiKey: !!updated.apiKey,
    apiKeyMasked: maskSecret(updated.apiKey),
    baseUrl: updated.baseUrl,
    maxResults: updated.maxResults,
  });
});

/**
 * POST /api/settings/search/test — run a real search with the stored
 * settings and report how many results came back.
 */
settingsRouter.post("/search/test", async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  // Allow testing unsaved settings from the UI form.
  let settings = await loadSearchSettings();
  if (typeof body.provider === "string" && isSearchProvider(body.provider)) {
    settings = { ...settings, provider: body.provider };
  }
  if (body.apiKey !== undefined && typeof body.apiKey === "string") {
    settings = { ...settings, apiKey: body.apiKey === "" ? null : body.apiKey };
  }
  if (body.baseUrl !== undefined) {
    settings = {
      ...settings,
      baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : settings.baseUrl,
    };
  }
  if (body.maxResults !== undefined) {
    const value = Number(body.maxResults);
    if (Number.isInteger(value) && value >= 1 && value <= 20) {
      settings = { ...settings, maxResults: value };
    }
  }

  const started = Date.now();
  try {
    const results = await searchWeb(
      "openchat web search test",
      settings,
      AbortSignal.timeout(15_000),
    );
    res.json({
      ok: true,
      count: results.length,
      latencyMs: Date.now() - started,
      results: results.slice(0, 5),
    });
  } catch (error) {
    res.json({
      ok: false,
      error: error instanceof Error ? error.message : "Search failed",
      latencyMs: Date.now() - started,
    });
  }
});