import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type Ref,
} from "react";
import type { ChatMessage } from "../lib/types.js";
import MessageRow from "./MessageRow.js";

export interface MessageListHandle {
  scrollToBottom: () => void;
}

export interface MessageListProps {
  messages: ChatMessage[];
  streamingMessageId: string | null;
  /** True while the server hasn't returned web-search results yet. */
  searchingWeb?: boolean;
  modelLabel?: string;
  onEdit: (id: string) => void;
  onRegenerate: (id: string) => void;
  ref?: Ref<MessageListHandle>;
}

export default function MessageList({
  messages,
  streamingMessageId,
  searchingWeb,
  modelLabel,
  onEdit,
  onRegenerate,
  ref,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const scrollToBottom = () => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    stickToBottom.current = true;
  };

  useImperativeHandle(ref, () => ({ scrollToBottom }), []);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickToBottom.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < 60;
  };

  // Follow new content (sent messages, stream chunks, truncations) while the
  // user is near the bottom. App remounts this component per conversation
  // (key={active.id}), which also resets scroll position on conversation
  // switches.
  useLayoutEffect(() => {
    if (stickToBottom.current) scrollToBottom();
  }, [messages]);

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      className="flex-1 overflow-y-auto overflow-x-hidden"
    >
      <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6">
        {messages.map((message) => (
          <MessageRow
            key={message.id}
            message={message}
            isStreaming={message.id === streamingMessageId}
            searchingWeb={
              searchingWeb && message.id === streamingMessageId
            }
            modelLabel={message.role === "assistant" ? modelLabel : undefined}
            onEdit={message.role === "user" ? onEdit : undefined}
            onRegenerate={message.role === "assistant" ? onRegenerate : undefined}
          />
        ))}
      </div>
    </div>
  );
}
