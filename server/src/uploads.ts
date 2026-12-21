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