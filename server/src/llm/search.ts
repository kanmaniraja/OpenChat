/**
 * Web search service: unified query -> results across Tavily, Brave,
 * self-hosted SearXNG, and DuckDuckGo (HTML endpoint fallback).
 *
 * All adapters normalize to SearchResult[] and are capped at maxResults.
 * formatSearchContext() turns results into the system context block that is
 * injected before the user message in POST /api/chat.
 */

export type SearchProviderName =
  | "tavily"
  | "brave"
  | "searxng"
  | "duckduckgo"
  | "google_news";

export const SEARCH_PROVIDERS: SearchProviderName[] = [
  "tavily",
  "brave",
  "searxng",
  "duckduckgo",
  "google_news",
];

// Type alias (not interface): Prisma's Json input types require an implicit
// index signature, which interfaces don't get.
export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
};

export interface SearchSettings {
  provider: SearchProviderName;
  apiKey: string | null; // decrypted
  baseUrl: string | null;
  maxResults: number;
}

export class SearchError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "SearchError";
  }
}

/** Per-provider defaults; searxng, duckduckgo and google_news need no API key. */
const DEFAULT_BASE_URLS: Record<SearchProviderName, string> = {
  tavily: "https://api.tavily.com",
  brave: "https://api.search.brave.com",
  searxng: "",
  duckduckgo: "https://html.duckduckgo.com",
  google_news: "https://news.google.com",
};

/** Providers that require an API key before they can be used. */
export function searchNeedsApiKey(provider: SearchProviderName): boolean {
  return provider === "tavily" || provider === "brave";
}

/** True when the given settings can actually run a search. */
export function searchConfigured(settings: {
  provider: SearchProviderName;
  apiKey: string | null;
  baseUrl: string | null;
}): boolean {
  if (searchNeedsApiKey(settings.provider)) return !!settings.apiKey;
  if (settings.provider === "searxng") return !!settings.baseUrl;
  return true; // duckduckgo needs nothing
}

function trimBase(baseUrl: string | null | undefined, provider: SearchProviderName): string {
  const explicit = baseUrl?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const fallback = DEFAULT_BASE_URLS[provider];
  if (!fallback) {
    throw new SearchError(
      "SearXNG needs a base URL (Settings -> Web Search), e.g. http://localhost:8888",
      400,
    );
  }
  return fallback;
}

async function errorBody(res: Response): Promise<string> {
  try {
    const text = await res.text();
    return text.length > 300 ? `${text.slice(0, 300)}…` : text;
  } catch {
    return "";
  }
}

/* -------------------------------- Adapters -------------------------------- */

async function searchTavily(
  query: string,
  settings: SearchSettings,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const baseUrl = trimBase(settings.baseUrl, "tavily");
  const res = await fetch(`${baseUrl}/search`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}),
    },
    body: JSON.stringify({
      query,
      max_results: settings.maxResults,
      include_answer: false,
      include_raw_content: false,
    }),
    signal,
  });
  if (!res.ok) throw new SearchError(`Tavily responded ${res.status}${(await errorBody(res)) ? `: ${await errorBody(res)}` : ""}`, res.status);
  const parsed = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return normalize(parsed.results, settings.maxResults);
}

async function searchBrave(
  query: string,
  settings: SearchSettings,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const baseUrl = trimBase(settings.baseUrl, "brave");
  const url = `${baseUrl}/res/v1/web/search?q=${encodeURIComponent(query)}&count=${settings.maxResults}`;
  const res = await fetch(url, {
    headers: {
      accept: "application/json",
      ...(settings.apiKey ? { "x-subscription-token": settings.apiKey } : {}),
    },
    signal,
  });
  if (!res.ok) throw new SearchError(`Brave Search responded ${res.status}${(await errorBody(res)) ? `: ${await errorBody(res)}` : ""}`, res.status);
  const parsed = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return normalize(parsed.web?.results, settings.maxResults);
}

async function searchSearxng(
  query: string,
  settings: SearchSettings,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const baseUrl = trimBase(settings.baseUrl, "searxng");
  const url = `${baseUrl}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal,
  });
  if (!res.ok) {
    throw new SearchError(
      `SearXNG responded ${res.status} — the instance must allow format=json (settings.yml: formats: [html, json])`,
      res.status,
    );
  }
  const parsed = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return normalize(parsed.results, settings.maxResults);
}

/**
 * DuckDuckGo has no free official JSON API; the HTML endpoint is scraped
 * best-effort (documented fallback). Links are redirect-wrapped
 * (//duckduckgo.com/l/?uddg=<encoded>) and get unwrapped here.
 */
async function searchDuckDuckGo(
  query: string,
  settings: SearchSettings,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const baseUrl = trimBase(settings.baseUrl, "duckduckgo");
  const url = `${baseUrl}/html/?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      accept: "text/html",
      "user-agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    },
    signal,
  });
  if (!res.ok) throw new SearchError(`DuckDuckGo responded ${res.status}`, res.status);
  const html = await res.text();

  // DDG serves bot-challenge pages (HTTP 202 + "complete the following
  // challenge") when it suspects scraping. Fail loudly with guidance instead
  // of returning empty/garbage results.
  if (/complete the following challenge|bots use duckduckgo/i.test(html)) {
    throw new SearchError(
      "DuckDuckGo is serving a bot-challenge page for this network (rate-limited scraping). Wait a while, or switch to the Google News provider in Settings → Web Search — it is keyless and bot-detection-free.",
      429,
    );
  }

  const results: SearchResult[] = [];
  const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  const snippets: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = snippetRe.exec(html)) !== null && snippets.length < settings.maxResults) {
    snippets.push(stripTags(match[1] ?? ""));
  }
  let index = 0;
  while ((match = linkRe.exec(html)) !== null && results.length < settings.maxResults) {
    const href = unwrapDdgRedirect(match[1] ?? "");
    if (!href) continue;
    results.push({
      title: stripTags(match[2] ?? "") || href,
      url: href,
      snippet: snippets[index] ?? "",
    });
    index++;
  }
  return results;
}

/**
 * Google News RSS — keyless, bot-detection-free, real headlines with source
 * and publish date. `/rss/search?q=` covers arbitrary queries; the top-stories
 * feed is the empty-query case. Items are parsed with regexes (no XML dep),
 * matching the lightweight scraping style used for DuckDuckGo.
 */
async function searchGoogleNews(
  query: string,
  settings: SearchSettings,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const baseUrl = trimBase(settings.baseUrl, "google_news");
  const url = `${baseUrl}/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const res = await fetch(url, {
    headers: { accept: "application/rss+xml, application/xml, text/xml" },
    signal,
  });
  if (!res.ok) throw new SearchError(`Google News responded ${res.status}`, res.status);
  const xml = await res.text();

  const results: SearchResult[] = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/g;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(xml)) !== null && results.length < settings.maxResults) {
    const item = match[1] ?? "";
    const title = stripTags(tagText(item, "title"));
    const link = stripTags(tagText(item, "link"));
    if (!title || !link) continue;
    const source = stripTags(tagText(item, "source"));
    const pubDate = tagText(item, "pubDate").trim();
    const snippet = [source, pubDate].filter(Boolean).join(" — ");
    results.push({ title, url: link, snippet });
  }
  return results;
}

/** First `<tag>…</tag>` content (raw, still entity-encoded). "" when absent. */
function tagText(xml: string, tag: string): string {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(xml);
  return m?.[1] ?? "";
}

function unwrapDdgRedirect(href: string): string {
  if (!href) return "";
  try {
    const resolved = new URL(href, "https://duckduckgo.com");
    if (resolved.pathname === "/l/" || resolved.pathname.startsWith("/l/")) {
      return resolved.searchParams.get("uddg") ?? href;
    }
    return href.startsWith("//") ? `https:${href}` : href;
  } catch {
    return href;
  }
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

function normalize(
  rows: Array<{ title?: string; url?: string; content?: string; description?: string }> | undefined,
  maxResults: number,
): SearchResult[] {
  return (rows ?? [])
    .filter((row): row is NonNullable<typeof row> => !!row && !!row.url)
    .slice(0, maxResults)
    .map((row) => ({
      title: (row.title ?? "").trim() || row.url as string,
      url: row.url as string,
      snippet: (row.content ?? row.description ?? "").trim(),
    }));
}

/* --------------------------------- Public API -------------------------------- */

/** Run a web search with the given settings. Throws SearchError on failure. */
export async function searchWeb(
  query: string,
  settings: SearchSettings,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const capped = Math.max(1, Math.min(settings.maxResults, 20));
  const effective = { ...settings, maxResults: capped };
  try {
    switch (settings.provider) {
      case "tavily":
        return await searchTavily(query, effective, signal);
      case "brave":
        return await searchBrave(query, effective, signal);
      case "searxng":
        return await searchSearxng(query, effective, signal);
      case "duckduckgo":
        return await searchDuckDuckGo(query, effective, signal);
      case "google_news":
        return await searchGoogleNews(query, effective, signal);
    }
  } catch (error) {
    throw searchNetworkError(settings, error, signal);
  }
}

/** Turn fetch-level failures (DNS, refused, TLS, timeout) into actionable errors. */
function searchNetworkError(
  settings: SearchSettings,
  error: unknown,
  signal: AbortSignal,
): SearchError {
  if (error instanceof SearchError) return error;
  if (signal.aborted || (error as Error)?.name === "AbortError") {
    return new SearchError("Web search timed out (20s limit)", 504);
  }
  const reason = error instanceof Error ? error.message : String(error);
  return new SearchError(
    `Could not reach the search provider "${settings.provider}" (${reason}). Check the base URL / network in Settings → Web Search.`,
    502,
  );
}

/**
 * Format results into the system context block injected before the user
 * message. Instructs the model to answer from the sources and cite them
 * with [1], [2], ... markers.
 */
export function formatSearchContext(
  query: string,
  results: SearchResult[],
): string {
  if (results.length === 0) return "";
  const entries = results.map((result, index) =>
    [
      `[${index + 1}] ${result.title}`,
      result.url,
      result.snippet,
    ]
      .filter((line) => line !== "")
      .join("\n"),
  );
  return [
    `Web search results for the user's query: "${query}"`,
    "",
    ...entries,
    "",
    "Answer the user using these sources where relevant. Cite them inline with [1], [2], ... markers matching the numbering above (e.g. a sentence ending with [1] references the first source). If the sources do not cover the question, say so instead of guessing.",
  ].join("\n");
}