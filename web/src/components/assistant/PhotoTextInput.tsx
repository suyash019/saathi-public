import { useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { api } from "../../lib/api";
import { useSession } from "../../lib/session";
import { useAssistant } from "./useAssistant";

// A photo is a source of editable text. It is never a chat message or a family record.
export function PhotoTextInput({ disabled }: { disabled: boolean }) {
  const { activePatient } = useSession();
  const { conversation, setDraft, draft, maxChars } = useAssistant();
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const current = useRef<AbortController | null>(null);
  const [words, setWords] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => () => current.current?.abort(), []);
  if (!activePatient || !conversation.data?.photo_text) return null;
  const room = maxChars - (draft.trim() ? draft.trim().length + 1 : 0);
  async function read(file: File) {
    const request = new AbortController();
    current.current = request;
    setWords("");
    setError("");
    setPending(true);
    dialog.current?.showModal();
    try {
      if (file.size > 6 * 1024 * 1024) throw new Error("Use a photo under 6 MB.");
      const body = new FormData();
      body.append("image", file);
      const result = await api<{ text: string }>("/api/patients/" + activePatient!.id + "/assistant/photo-text", {
        body,
        signal: request.signal,
      });
      if (!request.signal.aborted) setWords(result.text);
    } catch (e) {
      if (!request.signal.aborted) setError(e instanceof Error ? e.message : "Choose a clearer photo.");
    } finally {
      if (!request.signal.aborted) setPending(false);
    }
  }
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        aria-label="Photo of printed text"
        accept="image/jpeg,image/png,image/heic,image/heif,image/webp"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void read(file);
        }}
      />
      <button
        type="button"
        disabled={disabled}
        className="saathi-input-tool"
        aria-label="Read text from a photo"
        title="Read text from a photo"
        onClick={() => input.current?.click()}
      >
        <Camera size={21} />
      </button>
      <dialog
        ref={dialog}
        aria-label="Review photo text"
        className="saathi-photo"
        onClose={() => {
          current.current?.abort();
          setWords("");
          setError("");
        }}
      >
        <div className="flex items-center justify-between">
          <strong>Review photo text</strong>
          <button type="button" className="saathi-input-tool" aria-label="Close photo review" onClick={() => dialog.current?.close()}>
            <X size={20} />
          </button>
        </div>
        <p className="mb-3 text-sm text-muted">
          This Mac reads the words in your photo. Check the text before adding it to your question. The photo isn’t saved.
        </p>
        {pending ? (
          <p role="status">Reading text…</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : (
          <textarea
            className="w-full rounded-xl border border-line p-3"
            rows={5}
            aria-label="Edit photo text"
            value={words}
            onChange={(e) => setWords(e.target.value)}
          />
        )}
        {words.trim().length > room && <p role="alert">Shorten the text to fit the question.</p>}
        <button
          className="mt-3 rounded-full bg-primary px-4 py-2 text-white disabled:opacity-50"
          type="button"
          disabled={disabled || pending || !words.trim() || words.trim().length > room}
          onClick={() => {
            setDraft([draft.trim(), words.trim()].filter(Boolean).join(" "));
            dialog.current?.close();
          }}
        >
          Add to question
        </button>
      </dialog>
    </>
  );
}
