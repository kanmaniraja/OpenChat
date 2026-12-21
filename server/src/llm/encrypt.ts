import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

/**
 * AES-256-GCM encryption for provider API keys at rest.
 *
 * The ENCRYPTION_KEY env secret is an arbitrary string; it is hashed with
 * SHA-256 to derive the 32-byte key. Stored format (base64 of the whole
 * blob): iv(12) || authTag(16) || ciphertext, prefixed with "enc:v1:".
 */
const PREFIX = "enc:v1:";

function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest(); // 32 bytes
}

export function encryptionConfigured(secret: string | undefined): boolean {
  return !!secret && secret.trim().length > 0;
}

/**
 * Return ENCRYPTION_KEY or throw a 400-shaped error. Used by routes that
 * store secrets (providers, search settings).
 */
export function requireEncryptionKey(): string {
  const secret = process.env.ENCRYPTION_KEY;
  if (!encryptionConfigured(secret)) {
    const error = new Error(
      "ENCRYPTION_KEY is not set. Set it (e.g. `openssl rand -hex 32`) to store secrets encrypted at rest.",
    ) as Error & { status?: number };
    error.status = 400;
    throw error;
  }
  return secret as string;
}

export function encryptSecret(plaintext: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return (
    PREFIX +
    Buffer.concat([iv, authTag, ciphertext]).toString("base64")
  );
}

export function decryptSecret(blob: string, secret: string): string {
  if (!blob.startsWith(PREFIX)) {
    throw new Error(
      "Stored secret is not in encrypted format (enc:v1:). Did the database come from an older version?",
    );
  }
  const raw = Buffer.from(blob.slice(PREFIX.length), "base64");
  if (raw.length < 28) throw new Error("Stored secret blob is truncated");
  const iv = raw.subarray(0, 12);
  const authTag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(secret), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

/**
 * Mask a secret for API responses, e.g. "sk-...wxyz".
 * Never returns the full value.
 */
export function maskSecret(value: string | null | undefined): string | null {
  if (!value) return null;
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 3)}...${value.slice(-4)}`;
}
