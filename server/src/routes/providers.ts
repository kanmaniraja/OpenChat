import { Router } from "express";
import { prisma } from "../db.js";
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
  requireEncryptionKey,
} from "../llm/encrypt.js";
import {
  fetchModels,
  PROVIDER_TYPES,
  resolveBaseUrl,
  type ProviderType,
} from "../llm/adapters.js";

export const providersRouter = Router();

/** Shape sent to clients. API keys are NEVER included, only a mask. */
export interface ProviderDto {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string | null;
  apiKeyMasked: string | null;
  hasApiKey: boolean;
  defaultModel: string | null;
  models: string[];
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Mask a stored (encrypted) key for API responses, e.g. "sk-...wxyz". */
function maskStoredKey(stored: string | null): string | null {
  if (!stored) return null;
  try {
    return maskSecret(decryptSecret(stored, process.env.ENCRYPTION_KEY ?? ""));
  } catch {
    // Stored but undecryptable (ENCRYPTION_KEY missing/rotated) — don't leak.
    return "••••";
  }
}

function toDto(row: {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string | null;
  apiKey: string | null;
  defaultModel: string | null;
  models: unknown;
  isEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}): ProviderDto {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    baseUrl: row.baseUrl,
    apiKeyMasked: maskStoredKey(row.apiKey),
    hasApiKey: !!row.apiKey,
    defaultModel: row.defaultModel,
    models: Array.isArray(row.models) ? (row.models as string[]) : [],
    isEnabled: row.isEnabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isProviderType(value: unknown): value is ProviderType {
  return typeof value === "string" && (PROVIDER_TYPES as string[]).includes(value);
}

function encryptionKey(): string {
  return requireEncryptionKey();
}

/** Validate + normalize a create/update payload. */
function normalizeBody(body: unknown, partial: boolean): {
  data: Record<string, unknown>;
  error?: string;
  status?: number;
} {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { data: {}, error: "Body must be a JSON object", status: 400 };
  }
  const input = body as Record<string, unknown>;
  const data: Record<string, unknown> = {};

  if (input.name !== undefined || !partial) {
    if (typeof input.name !== "string" || input.name.trim() === "") {
      return { data: {}, error: "`name` is required", status: 400 };
    }
    data.name = input.name.trim();
  }
  if (input.type !== undefined || !partial) {
    if (!isProviderType(input.type)) {
      return {
        data: {},
        error: "`type` must be one of: " + PROVIDER_TYPES.join(", "),
        status: 400,
      };
    }
    data.type = input.type;
  }
  if (input.baseUrl !== undefined) {
    if (input.baseUrl !== null && typeof input.baseUrl !== "string") {
      return { data: {}, error: "`baseUrl` must be a string or null", status: 400 };
    }
    data.baseUrl =
      typeof input.baseUrl === "string" ? input.baseUrl.trim() || null : null;
  }
  if (input.apiKey !== undefined) {
    if (typeof input.apiKey !== "string") {
      return { data: {}, error: "`apiKey` must be a string", status: 400 };
    }
    // "" clears the stored key; undefined (absent) leaves it untouched.
    data.apiKey = input.apiKey === "" ? null : input.apiKey;
  }
  if (input.defaultModel !== undefined) {
    if (input.defaultModel !== null && typeof input.defaultModel !== "string") {
      return { data: {}, error: "`defaultModel` must be a string or null", status: 400 };
    }
    data.defaultModel =
      typeof input.defaultModel === "string" ? input.defaultModel.trim() || null : null;
  }
  if (input.isEnabled !== undefined) {
    if (typeof input.isEnabled !== "boolean") {
      return { data: {}, error: "`isEnabled` must be a boolean", status: 400 };
    }
    data.isEnabled = input.isEnabled;
  }
  return { data };
}

/* --------------------------------- Routes -------------------------------- */

providersRouter.get("/", async (_req, res) => {
  const rows = await prisma.providerConfig.findMany({
    orderBy: { createdAt: "asc" },
  });
  res.json(rows.map(toDto));
});

providersRouter.post("/", async (req, res) => {
  const { data, error, status } = normalizeBody(req.body, false);
  if (error) {
    res.status(status ?? 400).json({ error });
    return;
  }

  let apiKeyEncrypted: string | null = null;
  if (typeof data.apiKey === "string" && data.apiKey.length > 0) {
    apiKeyEncrypted = encryptSecret(data.apiKey, encryptionKey());
  }

  try {
    const row = await prisma.providerConfig.create({
      data: {
        name: data.name as string,
        type: data.type as ProviderType,
        baseUrl: (data.baseUrl as string | null) ?? null,
        apiKey: apiKeyEncrypted,
        defaultModel: (data.defaultModel as string | null) ?? null,
        isEnabled: data.isEnabled === undefined ? true : (data.isEnabled as boolean),
      },
    });
    res.status(201).json(toDto(row));
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      res.status(409).json({ error: `A provider named "${data.name}" already exists` });
      return;
    }
    throw err;
  }
});

providersRouter.patch("/:id", async (req, res) => {
  const { data, error, status } = normalizeBody(req.body, true);
  if (error) {
    res.status(status ?? 400).json({ error });
    return;
  }
  if (Object.keys(data).length === 0) {
    res.status(400).json({ error: "No fields to update" });
    return;
  }

  const update: Record<string, unknown> = { ...data };
  if (typeof update.apiKey === "string") {
    update.apiKey = encryptSecret(update.apiKey, encryptionKey());
  } else if (update.apiKey === null) {
    update.apiKey = null; // explicit clear
  }

  try {
    const row = await prisma.providerConfig.update({
      where: { id: req.params.id },
      data: update,
    });
    res.json(toDto(row));
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      res.status(409).json({ error: "A provider with that name already exists" });
      return;
    }
    if ((err as { code?: string }).code === "P2025") {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    throw err;
  }
});

providersRouter.delete("/:id", async (req, res) => {
  try {
    await prisma.providerConfig.delete({ where: { id: req.params.id } });
    res.status(204).end();
  } catch (err) {
    if ((err as { code?: string }).code === "P2025") {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    throw err;
  }
});

/**
 * POST /api/providers/:id/test
 * Connectivity check + dynamic model discovery. On success the fetched model
 * list is cached on the provider row (used by the client's model dropdown).
 */
providersRouter.post("/:id/test", async (req, res) => {
  const row = await prisma.providerConfig.findUnique({
    where: { id: req.params.id },
  });
  if (!row) {
    res.status(404).json({ error: "Provider not found" });
    return;
  }

  const started = Date.now();
  try {
    const baseUrl = resolveBaseUrl(row.type, row.baseUrl);
    const apiKey = row.apiKey ? decryptSecret(row.apiKey, encryptionKey()) : "";
    const models = await fetchModels(
      row.type,
      baseUrl,
      apiKey,
      AbortSignal.timeout(15_000),
    );

    await prisma.providerConfig.update({
      where: { id: row.id },
      data: { models },
    });

    res.json({
      ok: true,
      models,
      count: models.length,
      latencyMs: Date.now() - started,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown error connecting";
    res.json({ ok: false, error: message, latencyMs: Date.now() - started });
  }
});
