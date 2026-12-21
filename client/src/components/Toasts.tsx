import { X } from "lucide-react";
import { cx } from "../lib/utils.js";

export interface Toast {
  id: string;
  message: string;
  kind: "error" | "info";
}

/**
 * Bottom-right toast stack. App owns the list (auto-dismiss + manual close);
 * used for background API failures that have no natural inline home
 * (rename/delete/system-prompt sync errors).
 */
export default function Toasts({
  toasts,
  onDismiss,
}: {
  toasts: Toast[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2"
      aria-live="polite"
      aria-label="Notifications"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.kind === "error" ? "alert" : "status"}
          className={cx(
            "pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2 text-xs shadow-lg",
            toast.kind === "error"
              ? "border-rose-900/60 bg-rose-950/95 text-rose-200"
              : "border-slate-700 bg-slate-900/95 text-slate-200",
          )}
        >
          <span className="min-w-0 flex-1 break-words">{toast.message}</span>
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
            className="rounded p-0.5 text-slate-500 transition hover:text-slate-200"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}