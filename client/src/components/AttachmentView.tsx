import { useEffect, useState } from "react";
import { ExternalLink, FileText, X } from "lucide-react";
import { attachmentUrl } from "../lib/api.js";
import type { AttachmentInfo } from "../lib/types.js";
import { cx, formatBytes } from "../lib/utils.js";

/**
 * Attachment chips rendered inside a sent user message bubble. Images show a
 * thumbnail that opens a lightbox; documents open their extracted text
 * (text/plain) in a new tab.
 */
export default function AttachmentView({
  attachments,
}: {
  attachments: AttachmentInfo[];
}) {
  const [lightbox, setLightbox] = useState<AttachmentInfo | null>(null);

  // Close the lightbox on Escape.
  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLightbox(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightbox]);

  if (attachments.length === 0) return null;

  return (
    <>
      <div
        className="mt-2 flex flex-wrap gap-1.5"
        aria-label="Attached files"
      >
        {attachments.map((attachment) =>
          attachment.kind === "image" ? (
            <button
              key={attachment.id}
              type="button"
              onClick={() => setLightbox(attachment)}
              className="group/img relative overflow-hidden rounded-lg ring-1 ring-slate-700 transition hover:ring-emerald-500/50"
              title={`${attachment.filename} (${formatBytes(attachment.size)}) — click to preview`}
              aria-label={`Preview ${attachment.filename}`}
            >
              <img
                src={attachmentUrl(attachment.id)}
                alt={attachment.filename}
                loading="lazy"
                className="h-20 w-20 object-cover"
              />
              <span className="absolute inset-x-0 bottom-0 truncate bg-slate-950/70 px-1 text-[10px] text-slate-300">
                {attachment.filename}
              </span>
            </button>
          ) : (
            <a
              key={attachment.id}
              href={attachmentUrl(attachment.id)}
              target="_blank"
              rel="noopener noreferrer"
              className={cx(
                "flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-300",
                "transition hover:border-slate-500 hover:text-white",
              )}
              title={`${attachment.filename} (${formatBytes(attachment.size)}) — open extracted text`}
            >
              <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
              <span className="max-w-40 truncate">{attachment.filename}</span>
              <span className="text-slate-600">{formatBytes(attachment.size)}</span>
              <ExternalLink className="h-3 w-3 shrink-0 text-slate-600" aria-hidden />
            </a>
          ),
        )}
      </div>

      {lightbox && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setLightbox(null)}
          role="dialog"
          aria-modal="true"
          aria-label={`Preview of ${lightbox.filename}`}
        >
          <button
            type="button"
            onClick={() => setLightbox(null)}
            aria-label="Close preview"
            className="absolute right-4 top-4 rounded-lg p-2 text-slate-300 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
          <figure className="max-h-full max-w-4xl" onClick={(event) => event.stopPropagation()}>
            <img
              src={attachmentUrl(lightbox.id)}
              alt={lightbox.filename}
              className="max-h-[85vh] rounded-lg object-contain shadow-2xl"
            />
            <figcaption className="mt-2 text-center text-xs text-slate-400">
              {lightbox.filename} · {formatBytes(lightbox.size)}
            </figcaption>
          </figure>
        </div>
      )}
    </>
  );
}