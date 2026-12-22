import path from "node:path";
import multer from "multer";
import { Router } from "express";
import { prisma } from "../db.js";
import type { AttachmentKind } from "../generated/prisma/client.js";
import {
  MAX_ATTACHMENTS_PER_UPLOAD,
  MAX_FILE_SIZE,
  UrlFetchError,
  classifyUpload,
  extractPdfText,
  fetchUrlBytes,
  htmlTitle,
  htmlToText,
  newAttachmentId,
  readImage,
  storeImage,
} from "../uploads.js";

export const filesRouter = Router();

/**
 * Multer buffer storage: files are validated + processed in the route handler
 * (images go to the uploads volume, text/PDFs are converted to extracted text
 * and only the text is kept). 15 MB per file, max 10 files per request.
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: MAX_ATTACHMENTS_PER_UPLOAD,
    fields: 0,
    parts: MAX_ATTACHMENTS_PER_UPLOAD + 1,
  },
});

interface AttachmentDto {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  kind: AttachmentKind;
}

function toDto(row: {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  kind: AttachmentKind;
}): AttachmentDto {
  return {
    id: row.id,
    filename: row.filename,
    mimeType: row.mimeType,
    size: row.size,
    kind: row.kind,
  };
}

/**
 * POST /api/files/upload — multipart/form-data, field "files" (repeatable).
 * Validates type + size, extracts text for text-ish files and PDFs, stores
 * image bytes on the uploads volume, and returns one DTO per attachment.
 */
filesRouter.post(
  "/upload",
  upload.array("files", MAX_ATTACHMENTS_PER_UPLOAD),
  async (req, res) => {
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (files.length === 0) {
      res.status(400).json({ error: "No files uploaded (field name must be \"files\")" });
      return;
    }

    const created: AttachmentDto[] = [];
    for (const file of files) {
      // Prefer the browser-supplied name; multer can mangle UTF-8 names.
      const filename = file.originalname?.trim() || "upload";
      const kind = classifyUpload(filename, file.mimetype);
      if (!kind) {
        res.status(415).json({
          error: `Unsupported file type: ${filename} (${file.mimetype || "unknown"}). Allowed: text files, source code, .pdf, .png/.jpg/.jpeg/.webp`,
        });
        return;
      }

      const id = newAttachmentId();
      let content: string | null = null;
      let storageKey: string | null = null;

      if (kind === "image") {
        const ext = path.extname(filename).toLowerCase();
        storageKey = await storeImage(id, ext, file.buffer);
      } else if (kind === "pdf") {
        try {
          content = await extractPdfText(file.buffer);
        } catch (error) {
          res.status(422).json({
            error: `Could not parse ${filename} as PDF: ${error instanceof Error ? error.message : "unreadable file"}`,
          });
          return;
        }
      } else {
        content = file.buffer.toString("utf8");
      }

      const row = await prisma.attachment.create({
        data: {
          id,
          filename: filename.slice(0, 200),
          mimeType: file.mimetype || "application/octet-stream",
          size: file.size,
          kind: kind === "pdf" ? "text" : kind, // PDFs are stored as text kind
          content,
          storageKey,
        },
      });
      created.push(toDto(row));
    }

    res.status(201).json({ attachments: created });
  },
);

/**
 * POST /api/files/fetch-url — JSON {url}. Fetches the URL server-side (the
 * browser can't: CORS) and stores it exactly like an upload: text-ish pages →
 * readable text content, PDFs → extracted text, images → bytes on the volume.
 * Returns {attachments:[dto]} so the client chip pipeline is identical.
 */
filesRouter.post("/fetch-url", async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const url = typeof body.url === "string" ? body.url.trim() : "";
    if (!url) {
      res.status(400).json({ error: "url is required" });
      return;
    }

    const fetched = await fetchUrlBytes(url);
    const { filename, mimeType, bytes } = fetched;

    // Classify: response MIME wins; fall back to the URL's extension.
    let kind: "text" | "image" | "pdf" | null = null;
    if (mimeType.startsWith("image/") && ["image/png", "image/jpeg", "image/webp"].includes(mimeType)) {
      kind = "image";
    } else if (mimeType === "application/pdf" || /\.pdf$/i.test(filename)) {
      kind = "pdf";
    } else if (
      mimeType.startsWith("text/") ||
      mimeType === "application/json" ||
      mimeType === "application/xml" ||
      mimeType === "application/xhtml+xml" ||
      classifyUpload(filename, mimeType) === "text"
    ) {
      kind = "text";
    }
    if (!kind) {
      res.status(415).json({
        error: `Unsupported content from URL (${mimeType || "unknown type"}). Allowed: text pages, JSON/XML, PDFs, PNG/JPEG/WebP images`,
      });
      return;
    }

    const id = newAttachmentId();
    let content: string | null = null;
    let storageKey: string | null = null;
    let finalFilename = filename.slice(0, 200) || "fetched-page";
    let finalMime = mimeType || "application/octet-stream";

    if (kind === "image") {
      const ext = path.extname(filename).toLowerCase() || ".png";
      storageKey = await storeImage(id, ext, bytes);
    } else if (kind === "pdf") {
      try {
        content = await extractPdfText(bytes);
      } catch (error) {
        res.status(422).json({
          error: `Could not parse the fetched PDF: ${error instanceof Error ? error.message : "unreadable content"}`,
        });
        return;
      }
      finalMime = "application/pdf";
    } else {
      const raw = bytes.toString("utf8");
      const isHtml =
        finalMime === "text/html" || finalMime === "application/xhtml+xml" || /\.html?$/i.test(finalFilename);
      content = isHtml ? htmlToText(raw) : raw;
      if (isHtml) {
        const title = htmlTitle(raw);
        if (title) finalFilename = title;
      }
    }

    const row = await prisma.attachment.create({
      data: {
        id,
        filename: finalFilename,
        mimeType: finalMime,
        size: bytes.byteLength,
        kind: kind === "pdf" ? "text" : kind,
        content,
        storageKey,
      },
    });
    res.status(201).json({ attachments: [toDto(row)] });
  } catch (error) {
    if (error instanceof UrlFetchError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    next(error);
  }
});

/**
 * GET /api/files/:id — serve an attachment's bytes.
 * Images: original bytes with their MIME type. Text/PDF: the extracted text
 * as text/plain (original bytes are not retained for those kinds).
 */
filesRouter.get("/:id", async (req, res) => {
  const row = await prisma.attachment.findUnique({
    where: { id: req.params.id },
  });
  if (!row) {
    res.status(404).json({ error: "Attachment not found" });
    return;
  }
  res.set({
    "Content-Type":
      row.kind === "image" ? row.mimeType : "text/plain; charset=utf-8",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
    "Cache-Control": "private, max-age=86400", // content is immutable per id
  });
  if (row.kind === "image" && row.storageKey) {
    const bytes = await readImage(row.storageKey);
    res.set("Content-Length", String(bytes.byteLength));
    res.end(bytes);
    return;
  }
  res.end(row.content ?? "");
});

/** DELETE /api/files/:id — remove an attachment (e.g. a chip removed pre-send). */
filesRouter.delete("/:id", async (req, res) => {
  const row = await prisma.attachment.findUnique({
    where: { id: req.params.id },
    select: { id: true, storageKey: true },
  });
  if (!row) {
    res.status(404).json({ error: "Attachment not found" });
    return;
  }
  await prisma.attachment.delete({ where: { id: row.id } });
  if (row.storageKey) {
    const { deleteImage } = await import("../uploads.js");
    await deleteImage(row.storageKey);
  }
  res.status(204).end();
});