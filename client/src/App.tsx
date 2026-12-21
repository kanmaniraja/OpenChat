import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { Bot, Globe, MessageSquare, Paperclip, Sparkles } from "lucide-react";
import ChatHeader, { type ModelGroup } from "./components/ChatHeader.js";
import Composer, { type ComposerHandle } from "./components/Composer.js";
import MessageList, { type MessageListHandle } from "./components/MessageList.js";
import SettingsModal from "./components/SettingsModal.js";
import Sidebar from "./components/Sidebar.js";
import SystemPromptModal from "./components/SystemPromptModal.js";
import Toasts, { type Toast } from "./components/Toasts.js";
import {
  chatStream,
  deleteConversation,
  getConversation,
  getSearchSettings,
  listConversations,
  listProviders,
  openConversationEvents,
  patchConversation,
  type ConversationSummary,
  type ProviderDto,
} from "./lib/api.js";
import { streamDemoReply } from "./lib/demoStream.js";
import { chatReducer, loadState, scheduleSave } from "./lib/store.js";
import type { AttachmentInfo, Conversation } from "./lib/types.js";
import { useHealth } from "./lib/useHealth.js";
import { useMediaQuery } from "./lib/useMediaQuery.js";
import { uid } from "./lib/utils.js";

interface Suggestion {
  icon: typeof Globe;
  label: string;
  text: string;
  /** Highlights the composer's web-search toggle when a search is configured. */
  webSearch?: boolean;
}

const SUGGESTIONS: Suggestion[] = [
  {
    icon: Globe,
    label: "Search the web",
    text: "Search the web for the latest developments in AI",
    webSearch: true,
  },
  {
    icon: Paperclip,
    label: "Analyze a document",
    text: "Summarize the document I attach",
  },
  {
    icon: MessageSquare,
    label: "Chat with a local model",
    text: "Explain how local LLMs like Ollama and LM Studio work",
  },
  {
    icon: Sparkles,
    label: "Write something",
    text: "Write a short poem about the sea",
  },
];

function EmptyState({
  onSuggestion,
  searchReady,
}: {
  onSuggestion: (text: string, opts?: { webSearch?: boolean }) => void;
  searchReady: boolean;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 p-8 text-center">
      <div
        className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent"
        aria-hidden
      >
        <Bot className="h-6 w-6" aria-hidden />
      </div>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-ink">
          How can I help you today?
        </h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-ink-soft">
          Add a provider in Settings to chat with a real LLM — or start a chat
          to try the UI with the built-in demo responder.
        </p>
      </div>
      <div className="grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
        {SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion.label}
            type="button"
            onClick={() => onSuggestion(suggestion.text, { webSearch: suggestion.webSearch })}
            className="flex items-center gap-2.5 rounded-2xl border border-hairline px-4 py-3 text-left text-sm text-ink-soft transition hover:border-accent/40 hover:bg-accent-soft/40 hover:text-ink"
          >
            <suggestion.icon className="h-4 w-4 shrink-0 text-ink-faint" aria-hidden />
            <span className="min-w-0 truncate">{suggestion.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof DOMException
      ? error.name === "AbortError"
      : (error as { name?: string })?.name === "AbortError"
  );
}

/** Extract the conversation id from a /c/:id pathname (null otherwise). */
function conversationIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/c\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function matchesQuery(conversation: Conversation, q: string): boolean {
  return (
    conversation.title.toLowerCase().includes(q) ||
    conversation.messages.some((m) => m.content.toLowerCase().includes(q))
  );
}

function summaryToConversation(summary: ConversationSummary): Conversation {
  return {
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
  };
}

export default function App() {
  const [state, dispatch] = useReducer(chatReducer, undefined, loadState);
  const [draft, setDraft] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    window.matchMedia("(min-width: 768px)").matches,
  );
  const [systemPromptOpen, setSystemPromptOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(
    null,
  );
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [serverSearch, setServerSearch] = useState<
    ConversationSummary[] | null
  >(null);
  /** Whether the server-side web search can run (provider configured). */
  const [searchReady, setSearchReady] = useState(false);
  /** User toggle (composer globe) — searches the web on the next send. */
  const [webSearchOn, setWebSearchOn] = useState(false);
  /** True from send until the search_results frame (or stream end). */
  const [searchingWeb, setSearchingWeb] = useState(false);

  const streamController = useRef<AbortController | null>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const listRef = useRef<MessageListHandle>(null);
  /** Mirror of reducer state for event handlers that must not stale-close. */
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  /** Toasts for background API failures (rename/delete/prompt sync). */
  const [toasts, setToasts] = useState<Toast[]>([]);
  const pushToast = useCallback((message: string, kind: Toast["kind"] = "error") => {
    const id = uid();
    setToasts((current) => [...current.slice(-3), { id, message, kind }]);
    setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, 6000);
  }, []);
  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const isDesktop = useMediaQuery("(min-width: 768px)");
  const health = useHealth();

  const active =
    state.conversations.find((conversation) => conversation.id === state.activeId) ??
    null;

  // Debounced persistence of conversations + active selection (offline cache).
  useEffect(() => {
    scheduleSave(state);
  }, [state]);

  /** Reload the provider list from the server (Settings changes, first load). */
  const refreshProviders = useCallback(async () => {
    try {
      setProviders(await listProviders());
      setProvidersError(null);
    } catch (error) {
      setProvidersError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    void refreshProviders();
  }, [refreshProviders]);

  /** Refresh whether web search is configured (boot, Settings saves). */
  const refreshSearchSettings = useCallback(async () => {
    try {
      const settings = await getSearchSettings();
      setSearchReady(settings.configured);
    } catch {
      setSearchReady(false);
    }
  }, []);

  useEffect(() => {
    void refreshSearchSettings();
  }, [refreshSearchSettings]);

  /** Fetch a conversation's messages from the server and select it. */
  const openConversationOnServer = useCallback(async (id: string) => {
    try {
      const detail = await getConversation(id);
      dispatch({ type: "loadConversation", detail });
      dispatch({ type: "select", id });
      return true;
    } catch {
      return false;
    }
  }, []);

  // Boot: hydrate the conversation list, then resume the URL's /c/:id if any.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let list: ConversationSummary[] = [];
      try {
        list = await listConversations();
      } catch {
        // Offline: the localStorage cache still drives the UI.
      }
      if (cancelled) return;
      dispatch({ type: "hydrateServer", conversations: list });

      const urlId = conversationIdFromPath(window.location.pathname);
      if (!urlId) return;
      const known = list.some((c) => c.id === urlId);
      if (known) {
        dispatch({ type: "select", id: urlId });
        void openConversationOnServer(urlId);
      } else if (await openConversationOnServer(urlId)) {
        // Loaded fresh from the server.
      } else {
        // Points at a conversation the server doesn't know (deleted, or a
        // local-only demo chat from another browser): fall back to root.
        window.history.replaceState(null, "", "/");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [openConversationOnServer]);

  // Browser back/forward -> select the conversation named by the URL.
  useEffect(() => {
    const onPopState = () => {
      const id = conversationIdFromPath(window.location.pathname);
      if (!id) return;
      if (stateRef.current.conversations.some((c) => c.id === id)) {
        dispatch({ type: "select", id });
      } else {
        void openConversationOnServer(id).then((ok) => {
          if (!ok) window.history.replaceState(null, "", "/");
        });
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [openConversationOnServer]);

  // Active conversation <-> URL (/c/:id), so refresh resumes the session.
  useEffect(() => {
    const id = state.activeId;
    const current = conversationIdFromPath(window.location.pathname);
    if (id === current) return;
    if (id) {
      window.history.pushState(null, "", `/c/${encodeURIComponent(id)}`);
    } else {
      window.history.replaceState(null, "", "/");
    }
  }, [state.activeId]);

  // Auto-generated titles arrive on the server events channel.
  useEffect(() => {
    const close = openConversationEvents((event) => {
      if (
        event.type === "conversation.title" &&
        event.conversationId &&
        event.title
      ) {
        dispatch({
          type: "renameConversation",
          id: event.conversationId,
          title: event.title,
        });
      }
    });
    return close;
  }, []);

  // Model dropdown groups: enabled providers that can actually serve a model.
  const groups: ModelGroup[] = useMemo(
    () =>
      providers
        .filter((provider) => provider.isEnabled)
        .map((provider) => ({
          id: provider.id,
          label: provider.name,
          type: provider.type,
          models:
            provider.models.length > 0
              ? provider.models
              : provider.defaultModel
                ? [provider.defaultModel]
                : [],
        })),
    [providers],
  );

  // Sidebar search: server ?q= (title + message content) when available,
  // local filter as fallback while offline.
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setServerSearch(null);
      return;
    }
    const timer = setTimeout(() => {
      listConversations(q)
        .then(setServerSearch)
        .catch(() => setServerSearch(null));
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const displayedConversations = useMemo(() => {
    const sorted = [...state.conversations].sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sorted;
    if (serverSearch) {
      const serverIds = new Set(serverSearch.map((s) => s.id));
      const localExtra = sorted.filter(
        (c) => !c.persisted && matchesQuery(c, q) && !serverIds.has(c.id),
      );
      return [...serverSearch.map(summaryToConversation), ...localExtra];
    }
    return sorted.filter((c) => matchesQuery(c, q));
  }, [state.conversations, serverSearch, searchQuery]);

  const stopStreaming = useCallback(() => {
    streamController.current?.abort();
  }, []);

  /**
   * Resolve which provider/model should answer: the active conversation's own
   * selection if that provider is still enabled and the model still exists,
   * otherwise the user's preferred pick, otherwise the first group with
   * models. null = demo fallback (no provider).
   */
  const resolveSelection = useCallback((): {
    providerId: string;
    model: string;
  } | null => {
    const chosen = groups.find((group) => group.id === active?.providerId);
    if (chosen && active?.model && chosen.models.includes(active.model)) {
      return { providerId: chosen.id, model: active.model };
    }
    const preferred = state.preferred;
    const preferredGroup = groups.find(
      (group) => group.id === preferred?.providerId,
    );
    if (
      preferredGroup &&
      preferred &&
      preferredGroup.models.includes(preferred.model)
    ) {
      return { providerId: preferredGroup.id, model: preferred.model };
    }
    const first = groups.find((group) => group.models.length > 0);
    return first ? { providerId: first.id, model: first.models[0] } : null;
  }, [groups, active, state.preferred]);

  const runAssistantStream = useCallback(
    async (
      assistantMessageId: string,
      conversationId: string,
      input: string,
      selection: { providerId: string; model: string } | null,
      webSearchEnabled: boolean,
      attachmentIds?: string[],
    ) => {
      const controller = new AbortController();
      streamController.current = controller;
      setStreamingMessageId(assistantMessageId);
      const onChunk = (text: string) =>
        dispatch({ type: "appendChunk", messageId: assistantMessageId, text });

      try {
        if (!selection) {
          // No provider configured — simulated responder keeps the UI usable.
          await streamDemoReply({ input, signal: controller.signal, onChunk });
          dispatch({ type: "endAssistant", messageId: assistantMessageId, stopped: false });
        } else {
          let streamError: string | null = null;
          await chatStream(
            {
              conversationId,
              message: input,
              providerId: selection.providerId,
              model: selection.model,
              ...(webSearchEnabled ? { webSearchEnabled: true } : {}),
              ...(attachmentIds && attachmentIds.length > 0
                ? { attachmentIds }
                : {}),
            },
            {
              signal: controller.signal,
              onDelta: onChunk,
              onSearchResults: (sources) => {
                // "Searching web…" -> sources found: attach to the message.
                setSearchingWeb(false);
                if (sources.length > 0) {
                  dispatch({
                    type: "attachSearchSources",
                    messageId: assistantMessageId,
                    sources,
                  });
                }
              },
              onError: (message) => {
                streamError = message;
              },
            },
          );
          dispatch({
            type: "endAssistant",
            messageId: assistantMessageId,
            stopped: false,
            error: streamError ?? undefined,
          });
        }
      } catch (error) {
        if (isAbortError(error)) {
          dispatch({ type: "endAssistant", messageId: assistantMessageId, stopped: true });
        } else {
          dispatch({
            type: "endAssistant",
            messageId: assistantMessageId,
            stopped: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        setSearchingWeb(false);
        if (streamController.current === controller) {
          streamController.current = null;
        }
        setStreamingMessageId((current) =>
          current === assistantMessageId ? null : current,
        );
      }
    },
    [],
  );

  const send = useCallback(
    (text: string, attachments: AttachmentInfo[] = []) => {
      const trimmed = text.trim();
      if (!trimmed || streamController.current) return;

      const selection = resolveSelection();
      // Stable conversation id: the active one, or a fresh id for inline
      // creation. The server uses these ids as primary keys, so client and
      // server agree on conversation/message identity without any mapping.
      const conversationId = active?.id ?? uid();
      dispatch({
        type: "addUserMessage",
        text: trimmed,
        conversationId,
        providerId: selection?.providerId,
        model: selection?.model,
        persisted: !!selection,
        attachments,
      });
      // Keep the header badge + preferred pick in sync with what will answer.
      if (selection) {
        dispatch({
          type: "setModel",
          providerId: selection.providerId,
          model: selection.model,
        });
      }
      const assistantMessageId = uid();
      dispatch({ type: "startAssistant", id: assistantMessageId });
      setDraft("");
      // "Searching web…" pill shows until the search_results frame lands.
      setSearchingWeb(!!selection && webSearchOn);
      requestAnimationFrame(() => listRef.current?.scrollToBottom());
      void runAssistantStream(
        assistantMessageId,
        conversationId,
        trimmed,
        selection,
        !!selection && webSearchOn,
        attachments.map((attachment) => attachment.id),
      );
    },
    [active, resolveSelection, runAssistantStream, webSearchOn],
  );

  /** Drop the assistant message (and anything after it), then re-stream. */
  const regenerate = useCallback(
    (messageId: string) => {
      if (streamController.current || !active) return;
      const index = active.messages.findIndex((m) => m.id === messageId);
      if (index === -1) return;
      const preceding = active.messages[index - 1];
      if (!preceding || preceding.role !== "user") return;
      dispatch({ type: "truncateFrom", messageId });
      const assistantMessageId = uid();
      dispatch({ type: "startAssistant", id: assistantMessageId });
      requestAnimationFrame(() => listRef.current?.scrollToBottom());
      void runAssistantStream(
        assistantMessageId,
        active.id,
        preceding.content,
        resolveSelection(),
        webSearchOn && searchReady,
      );
    },
    [active, resolveSelection, runAssistantStream, webSearchOn, searchReady],
  );

  /** Load a user message back into the composer and drop it + everything after. */
  const editMessage = useCallback(
    (messageId: string) => {
      if (!active) return;
      const message = active.messages.find((m) => m.id === messageId);
      if (!message || message.role !== "user") return;
      dispatch({ type: "truncateFrom", messageId });
      setDraft(message.content);
      composerRef.current?.focus();
    },
    [active],
  );

  const handleNewChat = useCallback(() => {
    dispatch({ type: "newChat" });
    setDraft("");
    if (!isDesktop) setSidebarOpen(false);
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [isDesktop]);

  /** Starter suggestion: fill the composer (and arm web search when relevant). */
  const handleSuggestion = useCallback(
    (text: string, opts?: { webSearch?: boolean }) => {
      setDraft(text);
      if (opts?.webSearch && searchReady) setWebSearchOn(true);
      requestAnimationFrame(() => composerRef.current?.focus());
    },
    [searchReady],
  );

  const handleSelect = useCallback(
    (id: string) => {
      dispatch({ type: "select", id });
      if (!isDesktop) setSidebarOpen(false);
      // Resume server-persisted sessions: messages + provider/model restore.
      // Only fetch when the local cache is empty — replacing messages of a
      // conversation that is actively streaming would drop the in-flight
      // assistant message (the server hasn't saved it yet).
      const conversation = stateRef.current.conversations.find((c) => c.id === id);
      if (conversation?.persisted && conversation.messages.length === 0) {
        void openConversationOnServer(id);
      }
    },
    [isDesktop, openConversationOnServer],
  );

  const handleRename = useCallback(
    (id: string, title: string) => {
      dispatch({ type: "renameConversation", id, title });
      const conversation = stateRef.current.conversations.find((c) => c.id === id);
      if (conversation?.persisted) {
        patchConversation(id, { title }).catch((error) => {
          console.warn("[openchat] rename failed:", error);
          pushToast(`Rename failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    },
    [pushToast],
  );

  const handleDelete = useCallback(
    (id: string) => {
      const conversation = stateRef.current.conversations.find((c) => c.id === id);
      if (!conversation) return;
      if (!window.confirm(`Delete "${conversation.title}"?`)) return;
      dispatch({ type: "remove", id });
      if (conversation.persisted) {
        deleteConversation(id).catch((error) => {
          console.warn("[openchat] delete failed:", error);
          pushToast(`Delete failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    },
    [pushToast],
  );

  const handleSystemPromptSave = useCallback(
    (text: string) => {
      dispatch({ type: "setSystemPrompt", text });
      if (active?.persisted) {
        patchConversation(active.id, { systemPrompt: text }).catch((error) => {
          console.warn("[openchat] system prompt update failed:", error);
          pushToast(`System prompt update failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    },
    [active, pushToast],
  );

  // The header shows the *effective* selection (conversation pick, else the
  // user's preferred pick, else nothing) — not just the active conversation's.
  const effective = resolveSelection();
  const effectiveGroup = groups.find((group) => group.id === effective?.providerId);
  const modelLabel =
    effectiveGroup && effective?.model
      ? `${effectiveGroup.label} · ${effective.model}`
      : undefined;

  return (
    <div className="flex h-dvh overflow-hidden bg-canvas text-ink">
      <Sidebar
        open={sidebarOpen}
        conversations={displayedConversations}
        activeId={state.activeId}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        health={health}
        onToggle={() => setSidebarOpen((value) => !value)}
        onNewChat={handleNewChat}
        onSelect={handleSelect}
        onRename={handleRename}
        onDelete={handleDelete}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <ChatHeader
          title={active?.title ?? "OpenChat"}
          groups={groups}
          providerId={effective?.providerId ?? null}
          model={effective?.model || null}
          hasSystemPrompt={!!active?.systemPrompt}
          onToggleSidebar={() => setSidebarOpen((value) => !value)}
          onSetModel={(groupId, model) => {
            dispatch({ type: "setModel", providerId: groupId, model });
          }}
          onEditSystemPrompt={() => setSystemPromptOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onNewChat={handleNewChat}
        />

        {providersError && (
          <div className="border-b border-danger/30 bg-danger-soft px-4 py-1.5 text-center text-xs text-danger">
            Could not load providers: {providersError}
          </div>
        )}

        {active ? (
          <MessageList
            key={active.id}
            ref={listRef}
            messages={active.messages}
            streamingMessageId={streamingMessageId}
            searchingWeb={searchingWeb}
            modelLabel={modelLabel}
            onEdit={editMessage}
            onRegenerate={regenerate}
          />
        ) : (
          <EmptyState onSuggestion={handleSuggestion} searchReady={searchReady} />
        )}

        <Composer
          ref={composerRef}
          value={draft}
          onChange={setDraft}
          onSend={send}
          streaming={streamingMessageId !== null}
          onStop={stopStreaming}
          webSearchReady={searchReady}
          webSearchOn={webSearchOn}
          onToggleWebSearch={() => setWebSearchOn((value) => !value)}
        />
      </div>

      {systemPromptOpen && active && (
        <SystemPromptModal
          initial={active.systemPrompt}
          onSave={handleSystemPromptSave}
          onClose={() => setSystemPromptOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          health={health}
          providers={providers}
          onProvidersChanged={() => void refreshProviders()}
          onSearchChanged={() => void refreshSearchSettings()}
          onClose={() => setSettingsOpen(false)}
          onClearAll={() => dispatch({ type: "removeAll" })}
        />
      )}

      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}