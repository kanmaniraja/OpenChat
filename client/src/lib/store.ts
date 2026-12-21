import type { Conversation } from "./types.js";
import type { AttachmentInfo, ChatMessage, SearchSource } from "./types.js";
import type { ConversationDetail, ConversationSummary } from "./api.js";
import { uid } from "./utils.js";

const KEY_CONVERSATIONS = "openchat.conversations.v1";
const KEY_ACTIVE = "openchat.activeConversation.v1";
const KEY_PREFERRED = "openchat.preferredSelection.v1";

export interface ChatState {
  conversations: Conversation[];
  activeId: string | null;
  /**
   * Last provider/model the user picked in the header dropdown. Applied to
   * new conversations and used as the send-time fallback while no
   * conversation (or none with a valid selection) is active.
   */
  preferred: { providerId: string; model: string } | null;
}

export type ChatAction =
  | { type: "newChat" }
  | { type: "select"; id: string }
  | { type: "remove"; id: string }
  | { type: "removeAll" }
  | {
      type: "addUserMessage";
      text: string;
      /** Client-generated id; used when sending creates a conversation inline. */
      conversationId?: string;
      providerId?: string;
      model?: string;
      /** Whether this send goes through the server (real provider selected). */
      persisted?: boolean;
      /** Uploaded files attached to this message. */
      attachments?: AttachmentInfo[];
    }
  | { type: "startAssistant"; id: string }
  | { type: "appendChunk"; messageId: string; text: string }
  /** Attach web-search sources to a message (search_results SSE frame). */
  | { type: "attachSearchSources"; messageId: string; sources: SearchSource[] }
  | { type: "endAssistant"; messageId: string; stopped: boolean; error?: string }
  | { type: "setSystemPrompt"; text: string }
  | { type: "setModel"; providerId?: string; model?: string }
  | { type: "truncateFrom"; messageId: string }
  /** Merge server conversation summaries (sidebar list) into local state. */
  | { type: "hydrateServer"; conversations: ConversationSummary[] }
  /** Replace one conversation's messages + meta from GET /api/conversations/:id. */
  | { type: "loadConversation"; detail: ConversationDetail }
  /** Local title change (App also PATCHes the server when persisted). */
  | { type: "renameConversation"; id: string; title: string };

function titleFromText(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 60 ? `${clean.slice(0, 60)}…` : clean || "New chat";
}

function makeConversation(id?: string, providerId?: string, model?: string): Conversation {
  const now = Date.now();
  return {
    id: id ?? uid(),
    title: "New chat",
    providerId,
    model: model ?? "",
    systemPrompt: "",
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

function withConversation(
  state: ChatState,
  id: string,
  fn: (c: Conversation) => Conversation,
): ChatState {
  return {
    ...state,
    conversations: state.conversations.map((c) =>
      c.id === id ? { ...fn(c), updatedAt: Date.now() } : c,
    ),
  };
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "newChat": {
      const conversation = makeConversation(
        undefined,
        state.preferred?.providerId || undefined,
        state.preferred?.model,
      );
      return {
        ...state,
        conversations: [conversation, ...state.conversations],
        activeId: conversation.id,
      };
    }

    case "select":
      return state.activeId === action.id
        ? state
        : { ...state, activeId: action.id };

    case "remove": {
      const conversations = state.conversations.filter(
        (c) => c.id !== action.id,
      );
      let activeId = state.activeId;
      if (activeId === action.id) {
        activeId =
          [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)[0]
            ?.id ?? null;
      }
      return { ...state, conversations, activeId };
    }

    case "removeAll":
      return { ...state, conversations: [], activeId: null };

    case "addUserMessage": {
      const text = action.text;
      const userMessage = {
        id: uid(),
        role: "user" as const,
        content: text,
        createdAt: Date.now(),
        ...(action.attachments && action.attachments.length > 0
          ? { attachments: action.attachments }
          : {}),
      };
      // Sending with no conversation open creates one inline.
      if (!state.activeId) {
        const conversation = makeConversation(action.conversationId);
        conversation.providerId = action.providerId;
        conversation.model = action.model ?? "";
        conversation.persisted = action.persisted;
        conversation.title = titleFromText(text);
        conversation.messages = [userMessage];
        return {
          ...state,
          conversations: [conversation, ...state.conversations],
          activeId: conversation.id,
        };
      }
      return withConversation(state, state.activeId, (c) => {
        const hasUserMessage = c.messages.some((m) => m.role === "user");
        return {
          ...c,
          persisted: action.persisted || c.persisted,
          // First user message titles the conversation, LibreChat-style.
          title: hasUserMessage ? c.title : titleFromText(text),
          messages: [...c.messages, userMessage],
        };
      });
    }

    case "startAssistant": {
      if (!state.activeId) return state;
      return withConversation(state, state.activeId, (c) => ({
        ...c,
        messages: [
          ...c.messages,
          { id: action.id, role: "assistant", content: "", createdAt: Date.now() },
        ],
      }));
    }

    case "appendChunk": {
      // The streaming message may belong to a conversation that is no longer
      // active (user switched chats mid-stream), so search by message id.
      const target = state.conversations.find((c) =>
        c.messages.some((m) => m.id === action.messageId),
      );
      if (!target) return state;
      return withConversation(state, target.id, (c) => ({
        ...c,
        messages: c.messages.map((m) =>
          m.id === action.messageId
            ? { ...m, content: m.content + action.text }
            : m,
        ),
      }));
    }

    case "attachSearchSources": {
      const target = state.conversations.find((c) =>
        c.messages.some((m) => m.id === action.messageId),
      );
      if (!target) return state;
      return withConversation(state, target.id, (c) => ({
        ...c,
        messages: c.messages.map((m) =>
          m.id === action.messageId
            ? { ...m, searchSources: action.sources }
            : m,
        ),
      }));
    }

    case "endAssistant": {
      const target = state.conversations.find((c) =>
        c.messages.some((m) => m.id === action.messageId),
      );
      if (!target) return state;
      return withConversation(state, target.id, (c) => ({
        ...c,
        messages: c.messages
          .map((m) =>
            m.id === action.messageId
              ? {
                  ...m,
                  stopped: action.stopped || m.stopped,
                  error: action.error ?? m.error,
                }
              : m,
          )
          // Drop assistant messages that were stopped before any content
          // arrived (nothing worth showing). Errors are always kept so the
          // user sees why the stream failed.
          .filter(
            (m) => !(m.id === action.messageId && m.stopped && !m.content),
          ),
      }));
    }

    case "setSystemPrompt": {
      if (!state.activeId) return state;
      return withConversation(state, state.activeId, (c) => ({
        ...c,
        systemPrompt: action.text,
      }));
    }

    case "setModel": {
      // Always remember the pick (drives the header + future conversations),
      // and apply it to the active conversation when there is one.
      const preferred = action.providerId
        ? { providerId: action.providerId, model: action.model ?? "" }
        : null;
      const next = { ...state, preferred };
      if (!state.activeId) return next;
      return withConversation(next, state.activeId, (c) => ({
        ...c,
        providerId: action.providerId,
        model: action.model ?? "",
      }));
    }

    case "truncateFrom": {
      // Removes the message with `messageId` and everything after it.
      // Used by "edit & resend" (user message) and "regenerate" (assistant).
      const target = state.conversations.find((c) =>
        c.messages.some((m) => m.id === action.messageId),
      );
      if (!target) return state;
      return withConversation(state, target.id, (c) => {
        const idx = c.messages.findIndex((m) => m.id === action.messageId);
        return idx === -1 ? c : { ...c, messages: c.messages.slice(0, idx) };
      });
    }

    case "hydrateServer": {
      // Server summaries are authoritative for persisted conversations; local
      // messages stay until loadConversation replaces them, and local-only
      // (demo) conversations are kept as-is.
      const byId = new Map(state.conversations.map((c) => [c.id, c]));
      for (const summary of action.conversations) {
        const existing = byId.get(summary.id);
        if (existing) {
          const updated: Conversation = {
            ...existing,
            title: summary.title,
            providerId: summary.providerId ?? undefined,
            model: summary.model,
            systemPrompt: summary.systemPrompt ?? "",
            messageCount: summary.messageCount,
            persisted: true,
            updatedAt: Date.parse(summary.updatedAt),
            createdAt: Date.parse(summary.createdAt),
          };
          byId.set(summary.id, updated);
        } else {
          byId.set(summary.id, {
            id: summary.id,
            title: summary.title,
            providerId: summary.providerId ?? undefined,
            model: summary.model,
            systemPrompt: summary.systemPrompt ?? "",
            messages: [],
            persisted: true,
            messageCount: summary.messageCount,
            createdAt: Date.parse(summary.createdAt),
            updatedAt: Date.parse(summary.updatedAt),
          });
        }
      }
      return { ...state, conversations: [...byId.values()] };
    }

    case "loadConversation": {
      const detail = action.detail;
      const messages: ChatMessage[] = detail.messages.map((m) => ({
        id: m.id,
        role: m.role === "user" ? "user" : "assistant",
        content: m.content,
        ...(m.searchSources ? { searchSources: m.searchSources } : {}),
        ...(m.attachments && m.attachments.length > 0
          ? { attachments: m.attachments }
          : {}),
        createdAt: Date.parse(m.createdAt),
      }));
      const next: Conversation = {
        id: detail.id,
        title: detail.title,
        providerId: detail.providerId ?? undefined,
        model: detail.model,
        systemPrompt: detail.systemPrompt ?? "",
        messages,
        persisted: true,
        messageCount: detail.messageCount,
        createdAt: Date.parse(detail.createdAt),
        updatedAt: Date.parse(detail.updatedAt),
      };
      const exists = state.conversations.some((c) => c.id === detail.id);
      return {
        ...state,
        conversations: exists
          ? state.conversations.map((c) => (c.id === detail.id ? next : c))
          : [next, ...state.conversations],
      };
    }

    case "renameConversation": {
      return withConversation(state, action.id, (c) => ({
        ...c,
        title: action.title,
      }));
    }

    default:
      return state;
  }
}

function parseConversations(raw: string | null): Conversation[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is Conversation =>
        !!c && typeof c === "object" && typeof (c as Conversation).id === "string",
    );
  } catch {
    console.warn("[openchat] could not parse stored conversations");
    return [];
  }
}

function parsePreferred(raw: string | null): ChatState["preferred"] {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { providerId?: unknown; model?: unknown };
    if (
      parsed &&
      typeof parsed.providerId === "string" &&
      parsed.providerId &&
      typeof parsed.model === "string"
    ) {
      return { providerId: parsed.providerId, model: parsed.model };
    }
  } catch {
    // fall through
  }
  return null;
}

export function loadState(): ChatState {
  let conversations: Conversation[] = [];
  try {
    conversations = parseConversations(
      localStorage.getItem(KEY_CONVERSATIONS),
    );
    const storedActive = localStorage.getItem(KEY_ACTIVE);
    const activeId =
      storedActive && conversations.some((c) => c.id === storedActive)
        ? storedActive
        : ([...conversations].sort((a, b) => b.updatedAt - a.updatedAt)[0]
            ?.id ?? null);
    return {
      conversations,
      activeId,
      preferred: parsePreferred(localStorage.getItem(KEY_PREFERRED)),
    };
  } catch {
    return { conversations: [], activeId: null, preferred: null };
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** Debounced persistence so streaming chunk updates don't thrash localStorage. */
export function scheduleSave(state: ChatState): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveState(state), 250);
}

export function saveState(state: ChatState): void {
  try {
    localStorage.setItem(KEY_CONVERSATIONS, JSON.stringify(state.conversations));
    if (state.activeId) {
      localStorage.setItem(KEY_ACTIVE, state.activeId);
    } else {
      localStorage.removeItem(KEY_ACTIVE);
    }
    if (state.preferred) {
      localStorage.setItem(KEY_PREFERRED, JSON.stringify(state.preferred));
    } else {
      localStorage.removeItem(KEY_PREFERRED);
    }
  } catch (error) {
    console.warn("[openchat] could not persist conversations:", error);
  }
}
