import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { cx } from "../lib/utils.js";

export interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Wider panel for two-column layouts (Settings). */
  wide?: boolean;
}

/** Calm dialog: overlay click and Escape close it. */
export default function Modal({ title, onClose, children, footer, wide }: ModalProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="absolute inset-0 bg-[var(--oc-overlay)] backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden
      />
      <div
        className={cx(
          "relative flex max-h-[80vh] w-full flex-col overflow-hidden rounded-2xl border border-hairline bg-canvas shadow-2xl",
          wide ? "max-w-2xl" : "max-w-lg",
        )}
      >
        <div className="flex items-center justify-between px-5 pb-1 pt-4">
          <h2 className="text-base font-semibold tracking-tight text-ink">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-full p-1.5 text-ink-faint transition hover:bg-row-hover hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-3">{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-hairline px-5 py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}