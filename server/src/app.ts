import cors from "cors";
import express from "express";
import { chatRouter } from "./routes/chat.js";
import { conversationsRouter } from "./routes/conversations.js";
import { filesRouter } from "./routes/files.js";
import { healthRouter } from "./routes/health.js";
import { providersRouter } from "./routes/providers.js";
import { settingsRouter } from "./routes/settings.js";

export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.use(express.json());

  // CORS_ORIGIN is a comma-separated allowlist; empty means allow all
  // (acceptable default for a self-hosted LAN app).
  const corsOrigin = process.env.CORS_ORIGIN;
  app.use(
    cors(
      corsOrigin
        ? { origin: corsOrigin.split(",").map((origin) => origin.trim()) }
        : {},
    ),
  );

  app.use("/api", healthRouter);
  app.use("/api/providers", providersRouter);
  app.use("/api/conversations", conversationsRouter);
  app.use("/api/settings", settingsRouter);
  app.use("/api/files", filesRouter);
  app.use("/api/chat", chatRouter);

  // JSON 404 for unknown routes
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Central error handler (Express 5 forwards rejected async handlers here)
  app.use(
    (
      err: Error & { status?: number; type?: string; code?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      // Multer errors get friendly statuses/messages.
      if (err.code === "LIMIT_FILE_SIZE") {
        err.status = 413;
        err.message = "File exceeds the 15 MB upload limit";
      } else if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
        err.status = 400;
        err.message = "Too many files (max 10 per upload)";
      }
      // Malformed JSON bodies surface as SyntaxError with status 400.
      const status =
        typeof err.status === "number" && err.status >= 400 && err.status < 600
          ? err.status
          : 500;
      if (status >= 500) console.error("[openchat] unhandled error:", err);
      res
        .status(status)
        .json({ error: status >= 500 ? "Internal server error" : err.message });
    },
  );

  return app;
}
