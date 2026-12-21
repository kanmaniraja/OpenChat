import type { Response } from "express";

/**
 * Tiny SSE broadcast channel for conversation-level events (auto-generated
 * titles today). The client holds one EventSource open at /api/conversations/
 * events; every connected response receives each broadcast.
 *
 * Fire-and-forget by design: if a client is gone, its write fails silently and
 * the listener is dropped on "close".
 */

const listeners = new Set<Response>();
let heartbeat: ReturnType<typeof setInterval> | undefined;

export function addConversationEventClient(res: Response): void {
  res
    .status(200)
    .set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    })
    .flushHeaders();
  res.write(`data: ${JSON.stringify({ type: "hello" })}\n\n`);

  listeners.add(res);
  res.on("close", () => listeners.delete(res));

  // Keep intermediaries (nginx) from closing idle connections.
  if (!heartbeat) {
    heartbeat = setInterval(() => {
      for (const listener of listeners) {
        if (!listener.writableEnded) listener.write(": ping\n\n");
      }
      if (listeners.size === 0 && heartbeat) {
        clearInterval(heartbeat);
        heartbeat = undefined;
      }
    }, 25_000);
    heartbeat.unref?.();
  }
}

export function broadcastConversationEvent(event: Record<string, unknown>): void {
  const frame = `data: ${JSON.stringify(event)}\n\n`;
  for (const listener of listeners) {
    if (!listener.writableEnded) listener.write(frame);
  }
}