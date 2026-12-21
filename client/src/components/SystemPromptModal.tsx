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
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-300 transition hover:border-slate-500 hover:text-white"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onSave(text);
              onClose();
            }}
            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-emerald-500"
          >
            Save
          </button>
        </>
      }
    >
      <p className="mb-3 text-xs text-slate-500">
        Instructions for this conversation. They will be sent with every request
        once provider streaming is wired up.
      </p>
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={8}
        autoFocus
        placeholder="e.g. You are a concise, expert programming assistant…"
        className="w-full resize-y rounded-lg border border-slate-800 bg-slate-950 p-3 text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none"
      />
    </Modal>
  );
}
