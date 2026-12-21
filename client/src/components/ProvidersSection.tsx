import { useState } from "react";
import { Play, Plus, SquarePen, Trash } from "lucide-react";
import {
  createProvider,
  deleteProvider,
  testProvider,
  updateProvider,
  type ProviderDto,
  type ProviderInput,
  type TestResult,
} from "../lib/api.js";
import {
  BASE_URL_PLACEHOLDERS,
  PROVIDER_TYPES,
  PROVIDER_TYPE_LABELS,
  type ProviderType,
} from "../lib/providers.js";
import { cx } from "../lib/utils.js";

interface Draft {
  id?: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  isEnabled: boolean;
}

const emptyDraft: Draft = {
  name: "",
  type: "openai",
  baseUrl: "",
  apiKey: "",
  defaultModel: "",
  isEnabled: true,
};

const inputClass =
  "w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none";
const labelClass = "mb-1 block text-[11px] font-medium text-slate-500";
const primaryButton =
  "rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40";
const ghostButton =
  "rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-40";

function ProviderForm({
  initial,
  hasStoredKey,
  onSave,
  onCancel,
}: {
  initial: Draft;
  hasStoredKey: boolean;
  onSave: (input: ProviderInput, clearKey: boolean) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [clearKey, setClearKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const input: ProviderInput = {
        name: draft.name.trim(),
        type: draft.type,
        baseUrl: draft.baseUrl.trim() || null,
        defaultModel: draft.defaultModel.trim() || null,
        isEnabled: draft.isEnabled,
      };
      if (clearKey) input.apiKey = "";
      else if (draft.apiKey.trim() !== "") input.apiKey = draft.apiKey.trim();
      await onSave(input, clearKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="provider-name">
            Name
          </label>
          <input
            id="provider-name"
            className={inputClass}
            value={draft.name}
            onChange={(event) => set("name", event.target.value)}
            placeholder="e.g. LM Studio local"
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="provider-type">
            Type
          </label>
          <select
            id="provider-type"
            className={inputClass}
            value={draft.type}
            onChange={(event) => set("type", event.target.value as ProviderType)}
          >
            {PROVIDER_TYPES.map((type) => (
              <option key={type} value={type}>
                {PROVIDER_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label className={labelClass} htmlFor="provider-baseurl">
          Base URL{draft.type === "openai_compatible" ? " (required)" : ""}
        </label>
        <input
          id="provider-baseurl"
          className={inputClass}
          value={draft.baseUrl}
          onChange={(event) => set("baseUrl", event.target.value)}
          placeholder={BASE_URL_PLACEHOLDERS[draft.type]}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="provider-apikey">
            API key{hasStoredKey ? " (stored — leave blank to keep)" : ""}
          </label>
          <div className="flex gap-1.5">
            <input
              id="provider-apikey"
              type="password"
              autoComplete="off"
              className={inputClass}
              value={draft.apiKey}
              onChange={(event) => set("apiKey", event.target.value)}
              placeholder={hasStoredKey ? "••••••••" : "sk-… (optional for local providers)"}
              disabled={clearKey}
            />
            {hasStoredKey && (
              <button
                type="button"
                className={ghostButton}
                onClick={() => {
                  setClearKey((value) => !value);
                  setDraft((current) => ({ ...current, apiKey: "" }));
                }}
                title={clearKey ? "Keep stored key" : "Remove stored key"}
              >
                {clearKey ? "Keep key" : "Remove key"}
              </button>
            )}
          </div>
        </div>
        <div>
          <label className={labelClass} htmlFor="provider-default-model">
            Default model
          </label>
          <input
            id="provider-default-model"
            className={inputClass}
            value={draft.defaultModel}
            onChange={(event) => set("defaultModel", event.target.value)}
            placeholder="e.g. gpt-4o (refreshed by Test)"
          />
        </div>
      </div>

      <label className="flex items-center gap-2 text-xs text-slate-400">
        <input
          type="checkbox"
          checked={draft.isEnabled}
          onChange={(event) => set("isEnabled", event.target.checked)}
          className="accent-emerald-500"
        />
        Enabled
      </label>

      {error && <p className="text-xs text-rose-400">{error}</p>}

      <div className="flex justify-end gap-2">
        <button type="button" className={ghostButton} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className={primaryButton}
          disabled={busy || draft.name.trim() === ""}
          onClick={() => void submit()}
        >
          {busy ? "Saving…" : initial.id ? "Save changes" : "Add provider"}
        </button>
      </div>
    </div>
  );
}

export interface ProvidersSectionProps {
  providers: ProviderDto[];
  onChanged: () => void;
}

/** Live provider CRUD inside the Settings modal. */
export default function ProvidersSection({
  providers,
  onChanged,
}: ProvidersSectionProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult>>({});
  const [busyTest, setBusyTest] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const runTest = async (id: string) => {
    setBusyTest(id);
    try {
      const result = await testProvider(id);
      setTests((current) => ({ ...current, [id]: result }));
      onChanged(); // successful tests cache the model list server-side
    } catch (error) {
      setTests((current) => ({
        ...current,
        [id]: { ok: false, error: error instanceof Error ? error.message : String(error) },
      }));
    } finally {
      setBusyTest(null);
    }
  };

  /** Surface toggle/remove/save failures inline instead of swallowing them. */
  const runAction = async (action: () => Promise<void>) => {
    try {
      await action();
      setActionError(null);
      onChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const save = (input: ProviderInput, _clearKey: boolean) =>
    runAction(async () => {
      if (draft?.id) {
        await updateProvider(draft.id, input);
      } else {
        await createProvider(input);
      }
      setDraft(null);
    });

  const remove = (provider: ProviderDto) => {
    if (!window.confirm(`Delete provider "${provider.name}"?`)) return;
    void runAction(() => deleteProvider(provider.id).then(() => undefined));
  };

  const toggle = (provider: ProviderDto, isEnabled: boolean) => {
    void runAction(() =>
      updateProvider(provider.id, { isEnabled }).then(() => undefined),
    );
  };

  return (
    <div className="space-y-2">
      {actionError && (
        <p
          className="rounded-lg border border-rose-900/60 bg-rose-950/40 px-3 py-2 text-xs text-rose-300"
          role="alert"
        >
          {actionError}
        </p>
      )}
      {providers.length === 0 && draft === null && (
        <p className="rounded-lg border border-dashed border-slate-800 px-3 py-4 text-center text-xs text-slate-600">
          No providers configured yet. Add one to start chatting.
        </p>
      )}

      {providers.map((provider) => {
        const test = tests[provider.id];
        return (
          <div
            key={provider.id}
            data-provider-name={provider.name}
            className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-xs text-slate-400">
                <input
                  type="checkbox"
                  checked={provider.isEnabled}
                  onChange={(event) => void toggle(provider, event.target.checked)}
                  className="accent-emerald-500"
                  aria-label={`Enable ${provider.name}`}
                />
                <span className="font-medium text-slate-200">
                  {provider.name}
                </span>
              </label>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-400">
                {PROVIDER_TYPE_LABELS[provider.type]}
              </span>
              <span className="text-[11px] text-slate-600">
                {provider.hasApiKey
                  ? `key ${provider.apiKeyMasked ?? ""}`
                  : "no key"}{" "}
                · {provider.models.length} models
              </span>
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  className={ghostButton}
                  disabled={busyTest === provider.id}
                  onClick={() => void runTest(provider.id)}
                  title="Test connection and refresh model list"
                >
                  <Play className="h-3 w-3" aria-hidden />
                  {busyTest === provider.id ? "Testing…" : "Test"}
                </button>
                <button
                  type="button"
                  className={ghostButton}
                  onClick={() => {
                    setDraft({
                      id: provider.id,
                      name: provider.name,
                      type: provider.type,
                      baseUrl: provider.baseUrl ?? "",
                      apiKey: "",
                      defaultModel: provider.defaultModel ?? "",
                      isEnabled: provider.isEnabled,
                    });
                  }}
                >
                  <SquarePen className="h-3 w-3" aria-hidden />
                  Edit
                </button>
                <button
                  type="button"
                  className={cx(ghostButton, "hover:border-rose-800 hover:text-rose-400")}
                  onClick={() => void remove(provider)}
                >
                  <Trash className="h-3 w-3" aria-hidden />
                  Delete
                </button>
              </div>
            </div>

            {provider.baseUrl && (
              <p className="mt-1 truncate text-[11px] text-slate-600" title={provider.baseUrl}>
                {provider.baseUrl}
              </p>
            )}
            {test && (
              <p
                className={cx(
                  "mt-1 text-[11px]",
                  test.ok ? "text-emerald-400" : "text-rose-400",
                )}
              >
                {test.ok
                  ? `Connected in ${test.latencyMs}ms — ${test.count} models available`
                  : `Connection failed: ${test.error}`}
              </p>
            )}

            {draft?.id === provider.id && (
              <div className="mt-3">
                <ProviderForm
                  initial={draft}
                  hasStoredKey={provider.hasApiKey}
                  onSave={save}
                  onCancel={() => setDraft(null)}
                />
              </div>
            )}
          </div>
        );
      })}

      {draft === null ? (
        <button
          type="button"
          className={cx(primaryButton, "w-full")}
          onClick={() => setDraft({ ...emptyDraft })}
        >
          <Plus className="mr-1 inline h-3.5 w-3.5" aria-hidden />
          Add provider
        </button>
      ) : (
        draft.id === undefined && (
          <ProviderForm
            initial={draft}
            hasStoredKey={false}
            onSave={save}
            onCancel={() => setDraft(null)}
          />
        )
      )}
    </div>
  );
}
