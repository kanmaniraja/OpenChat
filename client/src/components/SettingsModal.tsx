import { useState } from "react";
import type { ProviderDto } from "../lib/api.js";
import { setTheme, useTheme } from "../lib/theme.js";
import type { HealthState } from "../lib/useHealth.js";
import { cx } from "../lib/utils.js";
import Modal from "./Modal.js";
import ProvidersSection from "./ProvidersSection.js";
import WebSearchSection from "./WebSearchSection.js";

export interface SettingsModalProps {
  health: HealthState;
  providers: ProviderDto[];
  onProvidersChanged: () => void;
  onSearchChanged?: () => void;
  onClose: () => void;
  onClearAll: () => void;
}

type Pane = "general" | "providers" | "search" | "data";

const PANES: Array<{ id: Pane; label: string }> = [
  { id: "general", label: "General" },
  { id: "providers", label: "Providers" },
  { id: "search", label: "Web search" },
  { id: "data", label: "Data" },
];

export default function SettingsModal({
  health,
  providers,
  onProvidersChanged,
  onSearchChanged,
  onClose,
  onClearAll,
}: SettingsModalProps) {
  // Providers is the default pane: it's the heart of the app (and what the
  // E2E suite checks for right after opening Settings).
  const [pane, setPane] = useState<Pane>("providers");
  const { theme } = useTheme();

  return (
    <Modal
      title="Settings"
      onClose={onClose}
      wide
      footer={
        <button
          type="button"
          onClick={onClose}
          className="rounded-full border border-hairline px-4 py-1.5 text-sm text-ink-soft transition hover:border-ink-faint hover:text-ink"
        >
          Close
        </button>
      }
    >
      <div className="flex flex-col gap-5 text-sm sm:flex-row">
        {/* Left nav */}
        <nav
          className="flex shrink-0 gap-1 overflow-x-auto sm:w-40 sm:flex-col"
          aria-label="Settings sections"
        >
          {PANES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => setPane(entry.id)}
              aria-current={pane === entry.id ? "page" : undefined}
              className={cx(
                "shrink-0 rounded-lg px-3 py-1.5 text-left transition",
                pane === entry.id
                  ? "bg-accent-soft font-medium text-accent"
                  : "text-ink-soft hover:bg-row-hover hover:text-ink",
              )}
            >
              {entry.label}
            </button>
          ))}
        </nav>

        {/* Right pane */}
        <div className="min-w-0 flex-1">
          {pane === "general" && (
            <div className="space-y-4">
              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                  Appearance
                </h3>
                <div className="flex items-center justify-between gap-3 rounded-xl border border-hairline px-3.5 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">Theme</p>
                    <p className="text-xs text-ink-faint">
                      Your choice is remembered on this device.
                    </p>
                  </div>
                  <div
                    className="flex shrink-0 rounded-full border border-hairline p-0.5"
                    role="group"
                    aria-label="Theme"
                  >
                    {(["light", "dark"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setTheme(mode)}
                        aria-pressed={theme === mode}
                        className={cx(
                          "rounded-full px-3 py-1 text-xs capitalize transition",
                          theme === mode
                            ? "bg-accent-solid text-on-accent"
                            : "text-ink-soft hover:text-ink",
                        )}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>
              </section>

              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-faint">
                  Connection
                </h3>
                <div className="flex items-center gap-2 rounded-xl border border-hairline px-3.5 py-3">
                  <span
                    className={cx(
                      "h-2 w-2 shrink-0 rounded-full",
                      health.state === "online"
                        ? "bg-emerald-500"
                        : health.state === "offline"
                          ? "bg-danger"
                          : "animate-pulse bg-ink-faint",
                    )}
                    aria-hidden
                  />
                  <span className="text-ink-soft">
                    {health.state === "online"
                      ? `API online${
                          health.health?.uptime !== undefined
                            ? ` · server uptime ${health.health.uptime}s`
                            : ""
                        }`
                      : health.state === "offline"
                        ? `API unreachable${health.message ? ` (${health.message})` : ""}`
                        : "Checking API…"}
                  </span>
                </div>
              </section>
            </div>
          )}

          {pane === "providers" && (
            <section>
              <p className="mb-3 text-xs text-ink-soft">
                API keys are encrypted at rest (AES-256-GCM) and never leave
                the server. Use <span className="text-ink">Test</span> to check
                connectivity and refresh each provider&apos;s model list.
              </p>
              <ProvidersSection
                providers={providers}
                onChanged={onProvidersChanged}
              />
            </section>
          )}

          {pane === "search" && (
            <section>
              <WebSearchSection onChanged={onSearchChanged} />
            </section>
          )}

          {pane === "data" && (
            <section className="space-y-3">
              <p className="text-xs text-ink-soft">
                Conversations are persisted server-side (PostgreSQL); this
                browser&apos;s localStorage is only an offline cache.
              </p>
              <button
                type="button"
                onClick={() => {
                  if (
                    window.confirm(
                      "Delete ALL conversations from this browser? This cannot be undone.",
                    )
                  ) {
                    onClearAll();
                  }
                }}
                className="rounded-full border border-danger/40 px-4 py-1.5 text-xs text-danger transition hover:bg-danger-soft"
              >
                Delete all conversations
              </button>
            </section>
          )}
        </div>
      </div>
    </Modal>
  );
}