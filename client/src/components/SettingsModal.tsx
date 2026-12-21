import type { ProviderDto } from "../lib/api.js";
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

const sectionTitle =
  "mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500";

export default function SettingsModal({
  health,
  providers,
  onProvidersChanged,
  onSearchChanged,
  onClose,
  onClearAll,
}: SettingsModalProps) {
  return (
    <Modal
      title="Settings"
      onClose={onClose}
      footer={
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 transition hover:border-slate-500 hover:text-white"
        >
          Close
        </button>
      }
    >
      <div className="space-y-5 text-sm">
        <section>
          <h3 className={sectionTitle}>Connection</h3>
          <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2">
            <span
              className={cx(
                "h-2 w-2 shrink-0 rounded-full",
                health.state === "online"
                  ? "bg-emerald-400"
                  : health.state === "offline"
                    ? "bg-rose-500"
                    : "animate-pulse bg-slate-600",
              )}
              aria-hidden
            />
            <span className="text-slate-300">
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

        <section>
          <h3 className={sectionTitle}>Providers</h3>
          <p className="mb-2 text-xs text-slate-500">
            API keys are encrypted at rest (AES-256-GCM) and never leave the
            server. Use <span className="text-slate-400">Test</span> to check
            connectivity and refresh each provider&apos;s model list.
          </p>
          <ProvidersSection
            providers={providers}
            onChanged={onProvidersChanged}
          />
        </section>

        <section>
          <h3 className={sectionTitle}>Web search</h3>
          <WebSearchSection onChanged={onSearchChanged} />
        </section>

        <section>
          <h3 className={sectionTitle}>Local data</h3>
          <p className="mb-2 text-xs text-slate-500">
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
            className="rounded-lg border border-rose-900 px-3 py-1.5 text-xs text-rose-400 transition hover:bg-rose-950/50"
          >
            Delete all conversations
          </button>
        </section>
      </div>
    </Modal>
  );
}