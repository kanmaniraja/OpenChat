import { Router } from "express";
import { prisma } from "../db.js";
import { addConversationEventClient } from "../events.js";

export const conversationsRouter = Router();

/** Summary shape used by the sidebar list (messages excluded). */
interface ConversationSummaryDto {
  id: string;
  title: string;
  provider: string;
  providerId: string | null;
  model: string;
  systemPrompt: string | null;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

function toSummary(row: {
  id: string;
  title: string;
  provider: string;
  providerId: string | null;
  model: string;
  systemPrompt: string | null;
  createdAt: Date;
  updatedAt: Date;
  _count?: { messages: number };
}): ConversationSummaryDto {
  return {
    id: row.id,
    title: row.title,
    provider: row.provider,
    providerId: row.providerId,
    model: row.model,
    systemPrompt: row.systemPrompt,
    messageCount: row._count?.messages ?? 0,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * GET /api/conversations/events
 * SSE channel broadcasting conversation-level events (auto-generated titles).
 * Registered BEFORE "/:id" so "events" is not treated as an id.
 */
conversationsRouter.get("/events", (_req, res) => {
  addConversationEventClient(res);
});

/**
 * GET /api/conversations?q=
 * All conversations, newest activity first. `q` filters across title and
 * message content (case-insensitive).
 */
conversationsRouter.get("/", async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const where = q
    ? {
        OR: [
          { title: { contains: q, mode: "insensitive" as const } },
          {
            messages: {
              some: { content: { contains: q, mode: "insensitive" as const } },
            },
          },
        ],
      }
    : {};

  const rows = await prisma.conversation.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    include: { _count: { select: { messages: true } } },
    take: 200,
  });
  res.json(rows.map(toSummary));
});

/** GET /api/conversations/:id — conversation plus all its messages. */
conversationsRouter.get("/:id", async (req, res) => {
  const row = await prisma.conversation.findUnique({
    where: { id: req.params.id },
    include: {
      messages: {
        orderBy: { createdAt: "asc" },
        take: 500,
        include: { attachments: true },
      },
      _count: { select: { messages: true } },
    },
  });
  if (!row) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }
  res.json({
    ...toSummary(row),
    messages: row.messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      // Web-search sources persisted on assistant messages (null when absent).
      searchSources: m.searchSources ?? null,
      // Uploaded files linked to this message (empty when none).
      attachments: m.attachments.map((a) => ({
        id: a.id,
        filename: a.filename,
        mimeType: a.mimeType,
        size: a.size,
        kind: a.kind,
      })),
      createdAt: m.createdAt.toISOString(),
    })),
  });
});

/** PATCH /api/conversations/:id — rename and/or update prompt/model. */
conversationsRouter.patch("/:id", async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const data: Record<string, unknown> = {};

  if (body.title !== undefined) {
    if (typeof body.title !== "string" || body.title.trim() === "") {
      res.status(400).json({ error: "title must be a non-empty string" });
      return;
    }
    data.title = body.title.trim().slice(0, 200);
  }
  if (body.systemPrompt !== undefined) {
    if (body.systemPrompt !== null && typeof body.systemPrompt !== "string") {
      res.status(400).json({ error: "systemPrompt must be a string or null" });
      return;
    }
    data.systemPrompt =
      typeof body.systemPrompt === "string" ? body.systemPrompt : null;
  }
  if (body.model !== undefined) {
    if (typeof body.model !== "string") {
      res.status(400).json({ error: "model must be a string" });
      return;
    }
    data.model = body.model.trim();
  }
  if (Object.keys(data).length === 0) {
    res.status(400).json({ error: "No fields to update" });
    return;
  }

  try {
    const row = await prisma.conversation.update({
      where: { id: req.params.id },
      data,
    });
    res.json(toSummary(row));
  } catch (error) {
    if ((error as { code?: string }).code === "P2025") {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }
    throw error;
  }
});

/** DELETE /api/conversations/:id — messages cascade via the schema relation. */
conversationsRouter.delete("/:id", async (req, res) => {
  try {
    await prisma.conversation.delete({ where: { id: req.params.id } });
    res.status(204).end();
  } catch (error) {
    if ((error as { code?: string }).code === "P2025") {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }
    throw error;
  }
});