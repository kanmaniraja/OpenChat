import { useState } from "react";
import Modal from "./Modal.js";

export interface SystemPromptModalProps {
  initial: string;
  onSave: (text: string) => void;
  onClose: () => void;
}

export default function SystemPromptModal({
  initial,
  onSave,
  onClose,
}: SystemPromptModalProps) {
  const [text, setText] = useState(initial);

  return (
    <Modal
      title="System prompt"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-hairline px-4 py-1.5 text-sm text-ink-soft transition hover:border-ink-faint hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onSave(text);
              onClose();
            }}
            className="rounded-full bg-accent-solid px-4 py-1.5 text-sm font-medium text-on-accent transition hover:bg-accent-solid-hover"
          >
            Save
          </button>
        </>
      }
    >
      <p className="mb-3 text-xs text-ink-soft">
        Instructions for this conversation. They will be sent with every request
        once provider streaming is wired up.
      </p>
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={8}
        autoFocus
        placeholder="e.g. You are a concise, expert programming assistant…"
        className="w-full resize-y rounded-xl border border-hairline bg-canvas p-3 text-sm text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/15"
      />
    </Modal>
  );
}