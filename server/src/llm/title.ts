import { prisma } from "../db.js";
import {
  resolveBaseUrl,
  streamChat,
  type ProviderType,
} from "./adapters.js";
import { decryptSecret } from "./encrypt.js";

/**
 * Lightweight background title generation: one tiny LLM call asking for a
 * 3-6 word title of the conversation, based on its first user message.
 *
 * Uses the conversation's own provider/model (already configured + encrypted),
 * so there are no extra credentials. Any failure is non-fatal — the caller
 * keeps the heuristic title it already set.
 */

const TITLE_SYSTEM_PROMPT = [
  "You generate titles for chat conversations.",
  "Reply with ONLY the title: 3 to 6 words, no quotes, no trailing punctuation,",
  "no explanation. Use the user's language.",
].join(" ");

function sanitizeTitle(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^["'«»“”]+|["'«»“”]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "")
    .trim();
  if (cleaned.length === 0) return null;
  return cleaned.length > 80 ? `${cleaned.slice(0, 77)}…` : cleaned;
}

/**
 * Generate a title for `conversationId` and persist it. Returns the title on
 * success, null when the provider could not be used (the caller keeps the
 * heuristic title). Never throws.
 */
export async function generateConversationTitle(
  conversationId: string,
  firstUserMessage: string,
): Promise<string | null> {
  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { providerId: true, model: true },
    });
    if (!conversation?.providerId) return null;

    const provider = await prisma.providerConfig.findUnique({
      where: { id: conversation.providerId },
    });
    if (!provider || !provider.isEnabled) return null;

    const apiKey = provider.apiKey
      ? decryptSecret(provider.apiKey, process.env.ENCRYPTION_KEY ?? "")
      : "";
    const baseUrl = resolveBaseUrl(provider.type as ProviderType, provider.baseUrl);

    let content = "";
    for await (const delta of streamChat({
      type: provider.type as ProviderType,
      baseUrl,
      apiKey,
      model: conversation.model,
      messages: [
        { role: "system", content: TITLE_SYSTEM_PROMPT },
        {
          role: "user",
          content: firstUserMessage.slice(0, 2000),
        },
      ],
      signal: AbortSignal.timeout(30_000),
    })) {
      content += delta;
    }

    const title = sanitizeTitle(content);
    if (!title) return null;

    await prisma.conversation.update({
      where: { id: conversationId },
      data: { title },
    });
    return title;
  } catch (error) {
    console.warn("[openchat] title generation failed:", (error as Error).message);
    return null;
  }
}