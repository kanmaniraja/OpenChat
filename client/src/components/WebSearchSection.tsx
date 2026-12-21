import { useEffect, useState } from "react";
import { Globe, Loader2 } from "lucide-react";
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
    hint: "No key needed; scrapes the HTML endpoint best-effort.",
    needsKey: false,
  },
];

const inputClass =
  "w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none";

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
      <div className="flex items-center gap-2 px-1 py-2 text-xs text-slate-500">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        Loading web search settings…
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs text-slate-500">Provider</span>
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
          <span className="mb-1 block text-xs text-slate-500">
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
          <span className="mb-1 block text-xs text-slate-500">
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
        <span className="mb-1 block text-xs text-slate-500">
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
                : "https://api.example.com (proxy)"
          }
          className={inputClass}
          aria-label="Search base URL"
        />
      </label>

      {selected && <p className="text-xs text-slate-500">{selected.hint}</p>}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={test}
          disabled={testing}
          className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 transition hover:border-slate-500 hover:text-white disabled:opacity-50"
        >
          {testing ? "Testing…" : "Test search"}
        </button>
        {status && (
          <span
            className={cx(
              "min-w-0 flex-1 truncate text-xs",
              status.ok ? "text-emerald-400" : "text-rose-400",
            )}
            title={status.text}
          >
            {status.text}
          </span>
        )}
      </div>

      <p className="flex items-start gap-1.5 text-[11px] text-slate-600">
        <Globe className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
        With web search enabled, each message is searched before replying and
        the assistant cites sources as [1], [2], … Click the globe in the
        composer to toggle per-message.
      </p>
    </div>
  );
}