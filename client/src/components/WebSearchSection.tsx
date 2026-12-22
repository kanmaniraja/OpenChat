import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import {
  getSearchSettings,
  saveSearchSettings,
  testSearchSettings,
  type SearchProviderName,
} from "../lib/api.js";
import { cx } from "../lib/utils.js";

const PROVIDERS: Array<{
  value: SearchProviderName;
  label: string;
  hint: string;
  needsKey: boolean;
}> = [
  {
    value: "tavily",
    label: "Tavily",
    hint: "Hosted search API — needs an API key (tavily.com).",
    needsKey: true,
  },
  {
    value: "brave",
    label: "Brave Search",
    hint: "Brave Search API — needs an API key (brave.com/search/api).",
    needsKey: true,
  },
  {
    value: "searxng",
    label: "SearXNG (self-hosted)",
    hint: "Your own SearXNG instance — needs its base URL and format=json enabled.",
    needsKey: false,
  },
  {
    value: "duckduckgo",
    label: "DuckDuckGo (fallback)",
    hint: "No key needed; scrapes the HTML endpoint best-effort (may hit bot challenges).",
    needsKey: false,
  },
  {
    value: "google_news",
    label: "Google News (keyless)",
    hint: "No key needed; real headlines via Google News RSS — best for news/current-events queries.",
    needsKey: false,
  },
];

const inputClass =
  "w-full rounded-xl border border-hairline bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/15";

export default function WebSearchSection({
  onChanged,
}: {
  /** Fired after a successful save so the app can refresh its state. */
  onChanged?: () => void;
}) {
  const [provider, setProvider] = useState<SearchProviderName>("tavily");
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [maskedKey, setMaskedKey] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [maxResults, setMaxResults] = useState(5);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSearchSettings()
      .then((settings) => {
        if (cancelled) return;
        setProvider(settings.provider);
        setHasKey(settings.hasApiKey);
        setMaskedKey(settings.apiKeyMasked);
        setBaseUrl(settings.baseUrl ?? "");
        setMaxResults(settings.maxResults);
        setLoading(false);
      })
      .catch(() => setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const selected = PROVIDERS.find((entry) => entry.value === provider);

  const save = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const input: Record<string, unknown> = { provider, maxResults };
      // Only send the key when the user typed a new one; "" clears it.
      if (apiKey !== "") input.apiKey = apiKey;
      input.baseUrl = baseUrl.trim() === "" ? null : baseUrl.trim();
      const updated = await saveSearchSettings(input);
      setHasKey(updated.hasApiKey);
      setMaskedKey(updated.apiKeyMasked);
      setApiKey("");
      setStatus({ ok: true, text: "Web search settings saved." });
      onChanged?.();
    } catch (error) {
      setStatus({
        ok: false,
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    setStatus(null);
    try {
      // Test with the on-screen values, including a freshly typed key.
      const input: Record<string, unknown> = { provider, maxResults };
      if (apiKey !== "") input.apiKey = apiKey;
      input.baseUrl = baseUrl.trim() === "" ? null : baseUrl.trim();
      const result = await testSearchSettings(input);
      setStatus(
        result.ok
          ? {
              ok: true,
              text: `Search OK — ${result.count} result(s) in ${result.latencyMs}ms${
                result.results && result.results.length > 0
                  ? ` (first: ${result.results[0].title})`
                  : ""
              }`,
            }
          : { ok: false, text: result.error ?? "Search failed" },
      );
    } catch (error) {
      setStatus({
        ok: false,
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-2 py-1" aria-label="Loading web search settings">
        <div className="h-9 w-full animate-pulse rounded-xl bg-sidebar" />
        <div className="h-9 w-2/3 animate-pulse rounded-xl bg-sidebar" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs text-ink-soft">Provider</span>
          <select
            value={provider}
            onChange={(event) => setProvider(event.target.value as SearchProviderName)}
            className={inputClass}
            aria-label="Search provider"
          >
            {PROVIDERS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-ink-soft">
            Max results (1-20)
          </span>
          <input
            type="number"
            min={1}
            max={20}
            value={maxResults}
            onChange={(event) => setMaxResults(Number(event.target.value))}
            className={inputClass}
            aria-label="Max search results"
          />
        </label>
      </div>

      {selected?.needsKey && (
        <label className="block">
          <span className="mb-1 block text-xs text-ink-soft">
            API key {hasKey && maskedKey ? `(stored: ${maskedKey})` : ""}
          </span>
          <input
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={hasKey ? "•••••• (leave blank to keep)" : "API key"}
            autoComplete="off"
            className={inputClass}
            aria-label="Search API key"
          />
        </label>
      )}

      <label className="block">
        <span className="mb-1 block text-xs text-ink-soft">
          Base URL{provider === "searxng" ? " (required for SearXNG)" : " (optional override)"}
        </span>
        <input
          type="url"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
          placeholder={
            provider === "searxng"
              ? "http://localhost:8888"
              : provider === "duckduckgo"
                ? "https://html.duckduckgo.com"
                : provider === "google_news"
                  ? "https://news.google.com (default)"
                  : "https://api.example.com (proxy)"
          }
          className={inputClass}
          aria-label="Search base URL"
        />
      </label>

      {selected && <p className="text-xs text-ink-soft">{selected.hint}</p>}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="rounded-full bg-accent-solid px-3.5 py-1.5 text-xs font-medium text-on-accent transition hover:bg-accent-solid-hover disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={test}
          disabled={testing}
          className="rounded-full border border-hairline px-3 py-1.5 text-xs text-ink-soft transition hover:border-ink-faint hover:text-ink disabled:opacity-50"
        >
          {testing ? "Testing…" : "Test search"}
        </button>
        {status && (
          <span
            className={cx(
              "min-w-0 flex-1 truncate text-xs",
              status.ok ? "text-emerald-600 dark:text-emerald-400" : "text-danger",
            )}
            title={status.text}
          >
            {status.text}
          </span>
        )}
      </div>

      <p className="flex items-start gap-1.5 text-[11px] text-ink-faint">
        <Globe className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
        With web search enabled, each message is searched before replying and
        the assistant cites sources as [1], [2], … Click the globe in the
        composer to toggle per-message.
      </p>
    </div>
  );
}