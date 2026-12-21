/**
 * Simulated assistant streaming — fallback used when NO provider is configured
 * (App.tsx routes to the real POST /api/chat SSE stream once a provider exists).
 *
 * This keeps the chat UI (streaming, Stop Generating, Regenerate, markdown
 * rendering) exercisable end-to-end on a fresh install, and powers the
 * client smoke test without any API keys.
 */

export interface StreamOptions {
  /** The user's latest message (used to make the demo reply feel responsive). */
  input: string;
  signal: AbortSignal;
  onChunk: (text: string) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildDemoReply(input: string): string {
  const quoted =
    input.length > 240 ? `${input.slice(0, 240)}…` : input.replace(/\n/g, "\n> ");
  return [
    `> ${quoted}`,
    "",
    "This is a **simulated reply** — no LLM backend is wired up yet. The text below streams from `client/src/lib/demoStream.ts` so you can exercise the UI: streaming, Stop Generating, Regenerate, and markdown rendering.",
    "",
    "### What this renderer supports",
    "",
    "- **Bold**, *italic*, ~~strikethrough~~ and [links](https://example.com)",
    "- Task lists:",
    "",
    "  - [x] GFM tables",
    "  - [ ] Real provider streaming (later phase)",
    "",
    "| Feature | Status |",
    "| --- | --- |",
    "| Syntax highlighting | ✅ |",
    "| Copy button on code blocks | ✅ |",
    "| Hover actions (copy / edit / regenerate) | ✅ |",
    "",
    "```ts",
    "export function greet(name: string): string {",
    "  return `Hello, ${name}!`;",
    "}",
    "```",
    "",
    "---",
    "",
    "1. Ordered lists work too",
    "2. So do blockquotes:",
    "",
    "> The quick brown fox jumps over the lazy dog.",
    "",
    "Inline code like `const x = 1` renders with its own style.",
  ].join("\n");
}

/**
 * Streams `buildDemoReply` word-by-word with jittered delays until the signal
 * is aborted. Resolves when the full reply has been delivered; throws an
 * AbortError-shaped error if stopped mid-stream.
 */
export async function streamDemoReply({
  input,
  signal,
  onChunk,
}: StreamOptions): Promise<void> {
  const full = buildDemoReply(input);
  // Split into word + whitespace tokens so chunks look like real token flow.
  const tokens = full.split(/(\s+)/).filter((token) => token.length > 0);

  for (const token of tokens) {
    if (signal.aborted) {
      throw Object.assign(new Error("Aborted"), { name: "AbortError" });
    }
    onChunk(token);
    // Occasional longer pause (e.g. after sentence-ending punctuation) to feel
    // more like a real model.
    const pause = /[.!?]\s*$/.test(token)
      ? 120 + Math.random() * 160
      : 14 + Math.random() * 42;
    await sleep(pause);
  }
}
