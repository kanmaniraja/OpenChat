import { Router } from "express";
import { prisma } from "../db.js";
import { broadcastConversationEvent } from "../events.js";
import {
  resolveBaseUrl,
  streamChat,
  type ContentPart,
  type LlmMessage,
  type ProviderType,
} from "../llm/adapters.js";
import { decryptSecret } from "../llm/encrypt.js";
import {
  formatSearchContext,
  searchConfigured,
  searchWeb,
  type SearchResult,
} from "../llm/search.js";
import { generateConversationTitle } from "../llm/title.js";
import { readImage } from "../uploads.js";
import { loadSearchSettings } from "./settings.js";

export const chatRouter = Router();

/** Human-safe error text for clients (never leaks keys or stack traces). */
function friendlyError(error: unknown): string {
  if (error instanceof Error) {
    // AbortError means the client disconnected; callers handle that separately.
    if (error.name === "AbortError") return "Request aborted";
    return error.message;
  }
  return "Unknown error";
}

function statusOf(error: unknown): number {
  const status = (error as { status?: number })?.status;
  return typeof status === "number" && status >= 400 && status < 600 ? status : 500;
}

/** Mirrors the client's titleFromText so both agree before title generation. */
function titleFromText(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 60 ? `${clean.slice(0, 60)}…` : clean || "New chat";
}

/**
 * POST /api/chat
 * Body: { conversationId?, clientId?, assistantId?, message, providerId,
 *         model, stream?, systemPrompt?, webSearchEnabled? }
 *
 * - conversationId: client-generated id; the conversation row is created with
 *   it on first use (self-healing if it was deleted server-side). Omitted ->
 *   the server generates a cuid and returns it in the SSE frames.
 * - clientId / assistantId: optional client-generated message ids, used as
 *   primary keys so client and server agree on message identity.
 * - webSearchEnabled: run the configured web search first, emit a
 *   `search_results` SSE event, inject a cited-sources context block into
 *   the LLM call, and persist the sources on the assistant message.
 *
 * Persistence: the user message is saved before streaming starts; the
 * assistant message (complete or partially stopped) is saved when the stream
 * ends. After the first exchange in a brand-new conversation, a background
 * LLM call generates a concise title and broadcasts it on
 * /api/conversations/events.
 *
 * stream !== false  -> SSE: data: {"type":"start"|"search_results"|"delta"|"done"|"error",...}
 * stream === false  -> JSON: { content, conversationId }
 */
chatRouter.post("/", async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const conversationId =
    typeof body.conversationId === "string" && body.conversationId.trim() !== ""
      ? body.conversationId.trim()
      : undefined;
  const clientId =
    typeof body.clientId === "string" && body.clientId.trim() !== ""
      ? body.clientId.trim()
      : undefined;
  const assistantId =
    typeof body.assistantId === "string" && body.assistantId.trim() !== ""
      ? body.assistantId.trim()
      : undefined;
  const message = body.message;
  const providerId = body.providerId;
  const model = body.model;
  const systemPrompt = body.systemPrompt;
  const stream = body.stream !== false;

  if (
    typeof message !== "string" ||
    message.trim() === "" ||
    typeof providerId !== "string" ||
    providerId.trim() === "" ||
    typeof model !== "string" ||
    model.trim() === ""
  ) {
    res
      .status(400)
      .json({ error: "message, providerId and model are required" });
    return;
  }
  if (systemPrompt !== undefined && typeof systemPrompt !== "string") {
    res.status(400).json({ error: "systemPrompt must be a string" });
    return;
  }
  if (body.webSearchEnabled !== undefined && typeof body.webSearchEnabled !== "boolean") {
    res.status(400).json({ error: "webSearchEnabled must be a boolean" });
    return;
  }
  if (body.attachmentIds !== undefined && !Array.isArray(body.attachmentIds)) {
    res.status(400).json({ error: "attachmentIds must be an array of strings" });
    return;
  }
  const attachmentIds: string[] = Array.isArray(body.attachmentIds)
    ? (body.attachmentIds as unknown[]).filter(
        (id): id is string => typeof id === "string" && id.trim() !== "",
      )
    : [];

  const row = await prisma.providerConfig.findUnique({
    where: { id: providerId },
  });
  if (!row) {
    res.status(404).json({ error: "Provider not found" });
    return;
  }
  if (!row.isEnabled) {
    res.status(400).json({ error: `Provider "${row.name}" is disabled` });
    return;
  }

  let apiKey = "";
  try {
    apiKey = row.apiKey
      ? decryptSecret(row.apiKey, process.env.ENCRYPTION_KEY ?? "")
      : "";
    const baseUrl = resolveBaseUrl(row.type as ProviderType, row.baseUrl);

    /* -------------------------- message attachments -------------------------- */

    // Text-ish attachments become one system context message (filename-
    // delimited, truncated); images become base64 content parts on the user
    // message (vision-capable models). Rows are linked to the user message
    // after it is saved.
    let attachmentContext: string | null = null;
    let imageParts: ContentPart[] = [];
    if (attachmentIds.length > 0) {
      const uniqueIds = [...new Set(attachmentIds)];
      const rows = await prisma.attachment.findMany({
        where: { id: { in: uniqueIds } },
      });
      const found = new Set(rows.map((r) => r.id));
      const missing = uniqueIds.filter((id) => !found.has(id));
      if (missing.length > 0) {
        res
          .status(404)
          .json({ error: `Attachment not found: ${missing.join(", ")}` });
        return;
      }

      // Truncation guards: per-file cap, then a global cap across files.
      const PER_FILE_CHARS = 20_000;
      const TOTAL_CHARS = 80_000;
      let totalChars = 0;
      const blocks: string[] = [];
      for (const row of rows) {
        if (row.kind === "image") {
          if (!row.storageKey) continue;
          const bytes = await readImage(row.storageKey);
          imageParts.push({
            type: "image",
            mimeType: row.mimeType,
            data: bytes.toString("base64"),
          });
          continue;
        }
        const full = row.content ?? "";
        let body = full;
        if (totalChars >= TOTAL_CHARS) {
          blocks.push(
            `--- Attached file: ${row.filename} (${row.mimeType}, ${row.size} bytes) ---\n[omitted: total attachment text limit reached]\n--- End attached file: ${row.filename} ---`,
          );
          continue;
        }
        const budget = Math.min(PER_FILE_CHARS, TOTAL_CHARS - totalChars);
        if (body.length > budget) {
          body = `${body.slice(0, budget)}\n…[truncated: ${full.length - budget} characters omitted]`;
        }
        totalChars += body.length;
        blocks.push(
          `--- Attached file: ${row.filename} (${row.mimeType}, ${row.size} bytes) ---\n${body}\n--- End attached file: ${row.filename} ---`,
        );
      }
      if (blocks.length > 0) {
        attachmentContext = [
          "The user attached the following file(s) to their message. Use them where relevant:",
          "",
          ...blocks,
        ].join("\n");
      }
    }

    const controller = new AbortController();
    // NOTE: Node fires IncomingMessage "close" as soon as the request body
    // has been read — that is NOT a client disconnect. The response stream's
    // "close" event with writableEnded=false is the real disconnect signal.
    const abortFromClient = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on("close", abortFromClient);

    /* ------------------------- optional web search ------------------------- */

    let searchSources: SearchResult[] = [];
    if (body.webSearchEnabled === true) {
      const settings = await loadSearchSettings();
      if (!searchConfigured(settings)) {
        res.status(400).json({
          error:
            "Web search is not configured — open Settings → Web Search and pick a provider (add an API key, or a SearXNG base URL).",
        });
        return;
      }
      try {
        searchSources = await searchWeb(
          message.trim(),
          settings,
          AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        );
      } catch (error) {
        // Timeout/abort of the search itself gets a friendlier message.
        if ((error as Error)?.name === "AbortError") {
          res.status(504).json({ error: "Web search timed out" });
        } else {
          res.status(statusOf(error)).json({ error: friendlyError(error) });
        }
        return;
      }
    }

    /* ----------------------- conversation upsert ----------------------- */

    const existing = conversationId
      ? await prisma.conversation.findUnique({
          where: { id: conversationId },
          select: { id: true },
        })
      : null;
    const isFirstExchange = !existing;

    const conversation = existing
      ? await prisma.conversation.update({
          where: { id: existing.id },
          data: {
            provider: row.type,
            providerId: row.id,
            model: model.trim(),
            ...(systemPrompt !== undefined
              ? { systemPrompt: systemPrompt.trim() === "" ? null : systemPrompt }
              : {}),
          },
        })
      : await prisma.conversation.create({
          data: {
            ...(conversationId ? { id: conversationId } : {}),
            title: titleFromText(message),
            provider: row.type,
            providerId: row.id,
            model: model.trim(),
            systemPrompt:
              typeof systemPrompt === "string" && systemPrompt.trim() !== ""
                ? systemPrompt
                : null,
          },
        });

    // Save the user message before streaming starts.
    const userMessageRow = await prisma.message.create({
      data: {
        ...(clientId ? { id: clientId } : {}),
        conversationId: conversation.id,
        role: "user",
        content: message,
      },
    });
    // Link uploaded attachments to the user message (cascades on delete).
    if (attachmentIds.length > 0) {
      await prisma.attachment.updateMany({
        where: { id: { in: [...new Set(attachmentIds)] } },
        data: { messageId: userMessageRow.id },
      });
    }

    const messages: LlmMessage[] = [];
    if (typeof systemPrompt === "string" && systemPrompt.trim() !== "") {
      messages.push({ role: "system", content: systemPrompt });
    }
    // Web-search context block sits between the system prompt and the user
    // message: numbered sources + instructions to cite them as [1], [2], ...
    if (searchSources.length > 0) {
      messages.push({
        role: "system",
        content: formatSearchContext(message.trim(), searchSources),
      });
    }
    // Attached-file text follows the same slot (closest to the user message).
    if (attachmentContext) {
      messages.push({ role: "system", content: attachmentContext });
    }
    messages.push({
      role: "user",
      // Vision models get a multimodal content array; text-only stays a string.
      content:
        imageParts.length > 0
          ? [{ type: "text", text: message }, ...imageParts]
          : message,
    });

    /** Persist the assistant message (complete or partial) once streaming ends. */
    const saveAssistant = async (content: string) => {
      if (content === "") return; // nothing worth storing
      try {
        await prisma.message.create({
          data: {
            ...(assistantId ? { id: assistantId } : {}),
            conversationId: conversation.id,
            role: "assistant",
            content,
            searchSources: searchSources.length > 0 ? searchSources : undefined,
          },
        });
      } catch (error) {
        // Duplicate id (retry with same assistantId) or DB hiccup — log, don't crash.
        console.warn("[openchat] could not save assistant message:", (error as Error).message);
      }
    };

    /** Background title generation for brand-new conversations (fire-and-forget). */
    const maybeGenerateTitle = () => {
      if (!isFirstExchange) return;
      void generateConversationTitle(conversation.id, message).then((title) => {
        if (title) {
          broadcastConversationEvent({
            type: "conversation.title",
            conversationId: conversation.id,
            title,
          });
        }
      });
    };

    try {
      if (!stream) {
        let content = "";
        for await (const delta of streamChat({
          type: row.type as ProviderType,
          baseUrl,
          apiKey,
          model: model.trim(),
          messages,
          signal: controller.signal,
        })) {
          content += delta;
        }
        await saveAssistant(content);
        maybeGenerateTitle();
        res.json({
          content,
          finishReason: "stop",
          conversationId: conversation.id,
          ...(searchSources.length > 0 ? { searchSources } : {}),
        });
        return;
      }

      res
        .status(200)
        .set({
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          // Tells nginx (and friends) not to buffer the stream.
          "X-Accel-Buffering": "no",
        })
        .flushHeaders();

      const write = (event: Record<string, unknown>) => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        }
      };

      // Sources land immediately so the UI can flip "Searching web…" -> the
      // citation chips before (or while) tokens stream in.
      if (searchSources.length > 0) {
        write({ type: "search_results", sources: searchSources });
      }
      write({ type: "start", conversationId: conversation.id });
      let content = "";
      let failed = false;
      try {
        for await (const delta of streamChat({
          type: row.type as ProviderType,
          baseUrl,
          apiKey,
          model: model.trim(),
          messages,
          signal: controller.signal,
        })) {
          if (res.writableEnded || controller.signal.aborted) break;
          content += delta;
          write({ type: "delta", text: delta });
        }
        if (!controller.signal.aborted) {
          write({ type: "done", finishReason: "stop", conversationId: conversation.id });
        }
      } catch (error) {
        failed = true;
        if (!controller.signal.aborted) {
          write({ type: "error", message: friendlyError(error) });
        }
      }
      // Save the assistant message (complete, or partial when stopped/errored).
      await saveAssistant(content);
      if (!failed) maybeGenerateTitle();
      res.end();
    } finally {
      res.removeListener("close", abortFromClient);
    }
  } catch (error) {
    // Errors before/around streaming setup.
    if (!res.headersSent) {
      res.status(statusOf(error)).json({ error: friendlyError(error) });
      return;
    }
    if (!res.writableEnded) res.end();
  }
});