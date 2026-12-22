/**
 * Upload storage helpers: classification, on-disk layout, and text extraction.
 *
 * Images are stored as-is under UPLOAD_DIR (one file per attachment id).
 * Text-ish files (and PDFs, via pdf-parse) are converted to UTF-8 text and
 * kept only in the database (Attachment.content) — their original bytes are
 * not retained.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AttachmentKind } from "./generated/prisma/client.js";

/** Per-file upload limit (multer enforces it; the error handler maps it to 413). */
export const MAX_FILE_SIZE = 15 * 1024 * 1024;

/** Per-message attachment cap enforced by the upload route. */
export const MAX_ATTACHMENTS_PER_UPLOAD = 10;

/** Extensions treated as text: read as UTF-8, stored as Attachment.content. */
const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl", ".log",
  ".yaml", ".yml", ".xml", ".html", ".htm", ".css", ".scss", ".sql", ".sh",
  ".bash", ".zsh", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py",
  ".rb", ".go", ".rs", ".java", ".kt", ".c", ".h", ".cpp", ".hpp", ".cs",
  ".php", ".swift", ".toml", ".ini", ".cfg", ".conf", ".env", ".editorconfig",
]);

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export type UploadKind = AttachmentKind | "pdf";

/**
 * Classify an upload. Returns null when the file type is not allowed
 * (caller answers 415). Extension is authoritative; the MIME type is
 * cross-checked for images (multer reports application/octet-stream for
 * many clients, so a missing/generic MIME never rejects on its own).
 */
export function classifyUpload(
  filename: string,
  mimeType: string,
): UploadKind | null {
  const ext = path.extname(filename.trim()).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) {
    // Reject an obviously wrong MIME (e.g. text/plain named .png) but accept
    // generic/empty ones.
    if (mimeType && !IMAGE_MIME_TYPES.has(mimeType) && !mimeType.startsWith("image/")) {
      return null;
    }
    return "image";
  }
  if (ext === ".pdf") return "pdf";
  if (TEXT_EXTENSIONS.has(ext)) return "text";
  // No known extension? Accept explicit text/* MIME types as text.
  if (mimeType.startsWith("text/")) return "text";
  return null;
}

/** Where uploaded images live. Bare-metal default: server/uploads (cwd-relative). */
export function uploadDir(): string {
  return path.resolve(process.env.UPLOAD_DIR?.trim() || "uploads");
}

export function newAttachmentId(): string {
  return randomUUID();
}

/** Write an image to the uploads volume; returns the relative storage key. */
export async function storeImage(
  attachmentId: string,
  extension: string,
  bytes: Buffer,
): Promise<string> {
  const dir = uploadDir();
  await mkdir(dir, { recursive: true });
  const storageKey = `${attachmentId}${extension}`;
  await writeFile(path.join(dir, storageKey), bytes);
  return storageKey;
}

/** Read an image's original bytes back (throws when missing). */
export async function readImage(storageKey: string): Promise<Buffer> {
  // Guard against path traversal: storage keys are always "<uuid>.<ext>".
  const safe = path.basename(storageKey);
  return readFile(path.join(uploadDir(), safe));
}

export async function deleteImage(storageKey: string): Promise<void> {
  const safe = path.basename(storageKey);
  const { unlink } = await import("node:fs/promises");
  try {
    await unlink(path.join(uploadDir(), safe));
  } catch {
    // Already gone — fine.
  }
}

/** Extract text from a PDF buffer (pdf-parse v2). */
export async function extractPdfText(bytes: Buffer): Promise<string> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(bytes) });
  try {
    const result = await parser.getText();
    return (result.text ?? "").trim();
  } finally {
    await parser.destroy().catch(() => {});
  }
}

/* ------------------------------ URL fetching ------------------------------ */

export class UrlFetchError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "UrlFetchError";
  }
}

export interface FetchedUrl {
  /** Suggested filename for the Attachment row (route may refine it). */
  filename: string;
  mimeType: string;
  bytes: Buffer;
}

const FETCH_TIMEOUT_MS = 20_000;
const IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
};

/**
 * Fetch a user-supplied URL for attachment. Server-side on purpose: browsers
 * block cross-origin fetches (CORS), the server does not. Enforces http(s)
 * only, a 20s timeout, and the same 15 MB cap as uploads.
 */
export async function fetchUrlBytes(url: string): Promise<FetchedUrl> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UrlFetchError("Enter a valid URL (including http:// or https://)", 400);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UrlFetchError("Only http(s) URLs can be attached", 400);
  }

  let res: Response;
  try {
    res = await fetch(parsed.href, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
      headers: {
        accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
        "user-agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 OpenChat",
      },
    });
  } catch (error) {
    const name = (error as Error)?.name;
    const reason =
      name === "TimeoutError" || name === "AbortError"
        ? "timed out after 20s"
        : error instanceof Error
          ? error.message
          : String(error);
    throw new UrlFetchError(`Could not reach ${parsed.hostname} (${reason})`, 502);
  }

  if (!res.ok) {
    throw new UrlFetchError(
      `The URL responded with HTTP ${res.status}`,
      res.status >= 400 && res.status < 500 ? res.status : 502,
    );
  }

  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_FILE_SIZE) {
    throw new UrlFetchError("Fetched content exceeds the 15 MB attachment limit", 413);
  }

  // Stream with a hard cap so a lying/missing content-length can't OOM us.
  const chunks: Buffer[] = [];
  let total = 0;
  if (res.body) {
    for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength;
      if (total > MAX_FILE_SIZE) {
        throw new UrlFetchError("Fetched content exceeds the 15 MB attachment limit", 413);
      }
      chunks.push(Buffer.from(chunk));
    }
  }
  const bytes = Buffer.concat(chunks);
  const mimeType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return { filename: suggestFilename(parsed, mimeType), mimeType, bytes };
}

/** Best-effort filename from the URL path / image MIME (HTML title refines later). */
function suggestFilename(parsed: URL, mimeType: string): string {
  if (mimeType && IMAGE_MIME_TO_EXT[mimeType]) return `image${IMAGE_MIME_TO_EXT[mimeType]}`;
  const last = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() ?? "");
  if (last && /\.[a-z0-9]{1,8}$/i.test(last)) return last.slice(0, 200);
  return last ? last.slice(0, 200) : parsed.hostname;
}

/**
 * Convert an HTML document to readable text: drop script/style/nav chrome,
 * unwrap <a> to "text (url)", collapse whitespace. Dependency-free on purpose
 * (same regex-scraping style as the DuckDuckGo search adapter).
 */
export function htmlToText(html: string): string {
  let text = html;
  // Drop non-content elements entirely.
  text = text.replace(/<(script|style|noscript|svg|head|iframe|object|embed)\b[\s\S]*?<\/\1>/gi, " ");
  text = text.replace(/<!--[\s\S]*?-->/g, " ");
  // Keep link targets: <a href="x">text</a> -> text (x)
  text = text.replace(
    /<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href: string, inner: string) => {
      const label = inner.replace(/<[^>]+>/g, "").trim();
      return label ? `${label} (${href})` : `(${href})`;
    },
  );
  // Block-level tags become line breaks.
  text = text.replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre|section|article|td|th)>/gi, "\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  // Everything else: strip remaining tags.
  text = text.replace(/<[^>]+>/g, " ");
  // Decode the common entities.
  text = text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_m, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 31 && n < 0x110000 ? String.fromCodePoint(n) : " ";
    });
  // Collapse whitespace; drop empty lines but keep single blanks.
  text = text
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .filter((line, i, all) => line !== "" || (all[i - 1] ?? "") !== "")
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text;
}

/** Extract the <title> of an HTML document ("" when absent). */
export function htmlTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!m) return "";
  return m[1]
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .trim()
    .slice(0, 200);
}