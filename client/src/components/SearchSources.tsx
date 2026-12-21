import { useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink, Globe } from "lucide-react";
import type { SearchSource } from "../lib/types.js";
import { cx } from "../lib/utils.js";

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function initialOf(domain: string): string {
  return (domain[0] ?? "?").toUpperCase();
}

/**
 * Collapsible source list shown under assistant messages that used web
 * search. Default-collapsed to keep replies scannable; the summary row
 * doubles as the expand toggle.
 */
export default function SearchSources({ sources }: { sources: SearchSource[] }) {
  const [open, setOpen] = useState(false);
  if (sources.length === 0) return null;

  return (
    <div className="mt-3 rounded-xl border border-slate-800 bg-slate-900/60">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs text-slate-400 transition hover:text-slate-200"
      >
        <Globe className="h-3.5 w-3.5 text-emerald-400" aria-hidden />
        <span className="font-medium">
          {sources.length} web source{sources.length === 1 ? "" : "s"}
        </span>
        <span className="ml-auto">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          )}
        </span>
      </button>

      {open && (
        <ul className="space-y-px border-t border-slate-800 p-1.5">
          {sources.map((source, index) => {
            const domain = domainOf(source.url);
            return (
              <li key={`${source.url}-${index}`}>
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cx(
                    "flex items-start gap-2.5 rounded-lg px-2 py-1.5 transition hover:bg-slate-800/60",
                  )}
                  title={source.url}
                >
                  {/* Letter avatar stands in for a favicon — no third-party
                      fetches, works fully offline/self-hosted. */}
                  <span
                    className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-slate-800 text-[10px] font-semibold text-emerald-400 ring-1 ring-slate-700"
                    aria-hidden
                  >
                    {initialOf(domain)}
                  </span>
                  <span className="min-w-0">
                    <span className="flex items-center gap-1 text-sm text-slate-200">
                      <span className="truncate font-medium">
                        [{index + 1}] {source.title || domain}
                      </span>
                      <ExternalLink
                        className="h-3 w-3 shrink-0 text-slate-500"
                        aria-hidden
                      />
                    </span>
                    <span className="block truncate text-[11px] text-slate-500">
                      {domain}
                    </span>
                    {source.snippet && (
                      <span className="mt-0.5 line-clamp-2 block text-xs text-slate-400">
                        {source.snippet}
                      </span>
                    )}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}