import { X } from "lucide-react";
import { cx } from "../lib/utils.js";

export interface Toast {
  id: string;
  message: string;
  kind: "error" | "info";
}

/**
 * Bottom-center toast stack. App owns the list (auto-dismiss + manual
 * close); used for background API failures that have no natural inline home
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
      className="pointer-events-none fixed bottom-4 left-1/2 z-50 flex w-[min(26rem,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-2"
      aria-live="polite"
      aria-label="Notifications"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.kind === "error" ? "alert" : "status"}
          className={cx(
            "pointer-events-auto flex items-start gap-2 rounded-2xl border px-3.5 py-2.5 text-xs shadow-lg backdrop-blur-md transition",
            toast.kind === "error"
              ? "border-danger/30 bg-danger-soft/95 text-danger"
              : "border-hairline bg-canvas/90 text-ink-soft",
          )}
        >
          <span className="min-w-0 flex-1 break-words">{toast.message}</span>
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
            className="rounded-full p-0.5 text-ink-faint transition hover:text-ink"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}