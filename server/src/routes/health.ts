import { Router } from "express";
import { prisma } from "../db.js";

export const healthRouter = Router();

/**
 * GET /api/health
 *
 * 200 { status: "ok", db: "up", ... }        - API + database reachable
 * 503 { status: "degraded", db: "down", ... } - database unreachable
 */
healthRouter.get("/health", async (_req, res) => {
  const base = {
    timestamp: new Date().toISOString(),
    uptime: Math.round(process.uptime()),
  };

  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ...base, status: "ok", db: "up" });
  } catch (error) {
    res.status(503).json({
      ...base,
      status: "degraded",
      db: "down",
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
