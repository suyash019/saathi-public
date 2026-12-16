// The expanded conversation uses the same draft, history and pending turn as inline chat.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import { Keyboard, Mic, RotateCcw, Send, Square, Volume2, VolumeX, X } from "lucide-react";
import { useSession } from "../../lib/session";
import type { PatientSummary } from "../../lib/api";
import { Button, cx, ErrorNote, Spinner } from "../ui";
import { modelLabel, useAssistant, type PageContext } from "./useAssistant";
import { useSpeechInput, useSpeechOutput } from "./speech";
import { AnswerCard, UserBubble } from "./AssistantMessage";
import { AssistantProgress, CompanionMark } from "../Brand";
import { PhotoTextInput } from "./PhotoTextInput";
import { toSpeech } from "./Markdown";

type Mode = "text" | "voice";
const MODE_KEY = "saathi.assistant.mode";
export const OPEN_EVENT = "saathi:open-assistant";

/** Open the assistant from anywhere, optionally with a drafted question. */
export function openAssistant(text?: string) {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { text } }));
}

const PAGE_LABELS: Record<string, string> = {
  "": "Today & schedule",
  about: "About the young person",
  notes: "Notes & update",
  prepare: "Today’s plan",
  calendar: "Family calendar",
  review: "Review the afternoon",
  documents: "Records",
  family: "Family & access",
  contacts: "Contacts",
  settings: "Settings",
};

function pageContext(pathname: string, search: string): PageContext {
  const seg = pathname.split("/")[1] ?? "";
  const params = new URLSearchParams(search);
  const detailParts: string[] = [];
  const docMatch = pathname.match(/^\/documents\/([^/]+)/);
  if (docMatch) detailParts.push(`viewing document ${docMatch[1]}${params.get("page") ? ` page ${params.get("page")}` : ""}`);
  for (const [k, v] of params) if (/^(exercise|medication|task|date|entry|incident)/.test(k)) detailParts.push(`${k}=${v}`);
  return { path: `${pathname}${search}`.slice(0, 300), label: PAGE_LABELS[seg] ?? seg, ...(detailParts.length ? { detail: detailParts.join(", ").slice(0, 300) } : {}) };
}

const readMode = (): Mode | null => {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === "text" || v === "voice" ? v : null;
  } catch {
    return null;
  }
};

export default function AssistantWidget() {
  const { activePatient } = useSession();
  if (!activePatient) return null;
  return <AssistantWidgetInner key={activePatient.id} patient={activePatient} />;
}

function AssistantWidgetInner({ patient }: { patient: PatientSummary }) {
  const name = patient.preferred_name || patient.display_name.split(/\s+/)[0];
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [savedMode, setModeState] = useState<Mode | null>(readMode);
  const mode = savedMode ?? "text";
  const [announce, setAnnounce] = useState("");
  const [autoSpeak, setAutoSpeak] = useState(true);
  const opener = useRef<HTMLElement | null>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seenRef = useRef<string | null>(null);

  const { conversation, send, reset, progress, scope, documentCount, draft, setDraft, decide, act, remember,
    busy, maxChars, tooLong, unsent, restoreUnsent } = useAssistant();
  const view = conversation.data;
  const messages = useMemo(() => view?.messages ?? [], [view?.messages]);
  const speechProvider = view?.speech?.provider ?? "browser";
  const out = useSpeechOutput(speechProvider);
  const page = useMemo(() => pageContext(location.pathname, location.search), [location.pathname, location.search]);

  const submit = useCallback(
    (text: string, how: Mode) => {
      const t = text.trim();
      if (!t || busy || t.length > maxChars) return;
      out.stop();
      send.mutate({ text: t, mode: how, page });
      if (how === "text") setDraft("");
    },
    [busy, send, page, out, setDraft, maxChars],
  );
  // An empty edit is still a draft. Keep the editor open until Send or Discard.
  const [transcript, setTranscript] = useState<string | null>(null);
  const voiceTooLong = (transcript?.trim().length ?? 0) > maxChars;
  const input = useSpeechInput({ provider: speechProvider, onFinal: setTranscript, onPartial: setTranscript });
  useEffect(() => {
    input.cancel();
    out.stop();
    setTranscript(null);
    seenRef.current = null;
  }, [scope]);

  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* storage unavailable: the choice lasts for this session only */
    }
    void remember("input_mode", m);
    if (m === "text") {
      input.cancel();
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  // Initial mode from the caregiver's stored preference when this browser has none.
  useEffect(() => {
    const pref = view?.caregiver_preferences?.input_mode;
    if (!savedMode && (pref === "text" || pref === "voice")) setModeState(pref);
    if (view?.caregiver_preferences?.voice_replies === "off") setAutoSpeak(false);
  }, [view?.caregiver_preferences, savedMode]);

  // Open from elsewhere in the app.
  useEffect(() => {
    const h = (e: Event) => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
      const text = (e as CustomEvent<{ text?: string }>).detail?.text;
      if (text || draft) setModeState("text");
      if (text) setDraft(current => current || text);
    };
    window.addEventListener(OPEN_EVENT, h);
    return () => window.removeEventListener(OPEN_EVENT, h);
  }, [draft, setDraft]);

  // Focus management: focus inside the panel when it opens; back to the launcher when it closes.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      panelRef.current?.showModal();
      inputRef.current?.focus();
    } else if (wasOpen.current) {
      input.cancel();
      out.stop();
      (opener.current?.isConnected ? opener.current : launcherRef.current)?.focus();
      opener.current = null;
    }
    wasOpen.current = open;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Mark history loaded from the server as already seen (never re-spoken).
  useEffect(() => {
    if (seenRef.current === null && conversation.isSuccess) seenRef.current = messages.length ? messages[messages.length - 1].id : "";
  }, [conversation.isSuccess, messages]);

  // Scroll to the newest message, announce new answers, and speak them in voice mode.
  const last = messages[messages.length - 1];
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    if (seenRef.current === null || !last || last.role !== "assistant" || last.id === seenRef.current) return;
    seenRef.current = last.id;
    const em = last.display?.emergency;
    const brief = last.display?.brief;
    const spoken = em && !em.conditional ? em.spoken : toSpeech(brief ? [brief.lead,...brief.lines,brief.offer].filter(Boolean).join("\n") : last.text);
    setAnnounce(`Assistant: ${spoken.slice(0, 400)}`);
    if (open && mode === "voice" && autoSpeak) void out.speak(spoken);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last?.id, messages.length, progress, open]);

  // The mode comes from the server's provider: a model only when one is configured and not switched off.
  return (
    <>
      <button
        ref={launcherRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={open}
        aria-controls="assistant-panel"
        aria-label={`Ask Saathi about ${name}`}
        className={cx(
          "assistant-launcher fixed right-4 bottom-4 z-40 inline-flex h-12 items-center justify-center gap-2 rounded-full px-4 bg-primary text-white shadow-lg hover:bg-primary-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-safe:transition",
          open && "hidden",
        )}
      >
        <CompanionMark className="saathi-launcher-mark" /><span className="text-sm font-semibold">Ask Saathi</span>
      </button>

      {open && (
        <dialog
          id="assistant-panel"
          ref={panelRef}
          aria-labelledby="assistant-title"
          onCancel={e => { e.preventDefault(); setOpen(false); }}
          onKeyDown={e => {
            if (e.key === "Escape" && panelRef.current?.querySelector('[role="dialog"]')) e.preventDefault();
          }}
          onClick={e => {
            if (e.target === e.currentTarget) {
              const bounds = e.currentTarget.getBoundingClientRect();
              if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) setOpen(false);
            }
            if (e.target instanceof Element && e.target.closest('a[href^="/documents/"]')) setOpen(false);
          }}
          className="m-auto h-dvh max-h-dvh w-full max-w-none flex-col bg-surface text-ink open:flex backdrop:bg-ink/35 backdrop:backdrop-blur-sm sm:h-[min(760px,88dvh)] sm:w-[min(720px,92vw)] sm:rounded-2xl sm:shadow-2xl"
        >
          <div aria-live="polite" aria-atomic="true" className="sr-only">{announce}</div>
          <header className="flex items-center gap-2 border-b border-line px-3 py-2">
            <div className="min-w-0 flex-1">
              <h2 id="assistant-title" className="flex items-center gap-1 text-sm font-semibold">
                <CompanionMark className="w-8" /> Saathi
              </h2>
              <p className="truncate text-xs text-muted">{name}{documentCount ? ` · Only ${documentCount} selected record${documentCount === 1 ? "" : "s"}` : null}
                {view?.llm && <span className={view.llm.available ? undefined : "text-danger"}> · {modelLabel(view.llm)}</span>}
              </p>
            </div>
            {mode && (
              <div role="radiogroup" aria-label="Conversation mode" className="flex rounded-lg border border-line p-0.5">
                {(["text", "voice"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={mode === m}
                    onClick={() => setMode(m)}
                    className={cx("inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs focus-visible:outline-2 focus-visible:outline-primary", mode === m ? "bg-primary text-white" : "text-ink hover:bg-canvas")}
                  >
                    {m === "text" ? <Keyboard size={13} aria-hidden /> : <Mic size={13} aria-hidden />}
                    {m === "text" ? "Text" : "Voice"}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                if (messages.length && window.confirm("Start a new conversation? The current one stays in the record.")) reset.mutate();
              }}
              disabled={!messages.length || reset.isPending || busy}
              aria-label="Start a new conversation"
              title="New conversation"
              className="rounded-lg p-1.5 text-muted hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40"
            >
              <RotateCcw size={16} aria-hidden />
            </button>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close assistant" className="rounded-lg p-1.5 text-muted hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-primary">
              <X size={18} aria-hidden />
            </button>
          </header>

          <div ref={listRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
            {conversation.isLoading && <Spinner label="Loading conversation" />}
            {conversation.error && <ErrorNote error={conversation.error} />}
            {messages.map((m) =>
              m.role === "user" ? <UserBubble key={m.id} m={m} /> : <AnswerCard key={m.id} m={m} onDecide={decide} onAction={act} onSpeak={out.supported ? (t) => void out.speak(toSpeech(t)) : undefined} />,
            )}
            {progress && <AssistantProgress label={progress} />}
            {send.error && <ErrorNote error={send.error} />}
          </div>

          {mode === "text" && unsent && <button type="button" className="pd-link px-3" onClick={restoreUnsent}>Insert unsent message before this draft</button>}
          {mode === "text" && tooLong && <p role="status" className="px-3 text-sm text-danger">
            Shorten your message to {maxChars.toLocaleString()} characters. {(draft.trim().length - maxChars).toLocaleString()} over the limit.
          </p>}
          {mode === "text" && (
            <form
              className="flex items-end gap-2 border-t border-line p-3 sm:p-5"
              onSubmit={(e) => {
                e.preventDefault();
                submit(draft, "text");
              }}
            >
              <label htmlFor="assistant-input" className="sr-only">
                Message the assistant
              </label>
              <textarea
                id="assistant-input"
                ref={inputRef}
                rows={1}
                value={draft}
                aria-invalid={tooLong}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    submit(draft, "text");
                  }
                }}
                placeholder="Ask Saathi"
                className="max-h-32 min-h-[40px] min-w-0 flex-1 resize-none rounded-lg border border-line bg-surface px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary"
              />
              <PhotoTextInput key={scope} disabled={busy} />
              <Button type="submit" disabled={!draft.trim() || busy || tooLong} aria-label="Send message">
                <Send size={16} aria-hidden />
              </Button>
            </form>
          )}

          {mode === "voice" && (
            <div className="border-t border-line p-3">
              {voiceTooLong && <p role="status" className="mb-2 text-sm text-danger">Shorten your message to {maxChars.toLocaleString()} characters.</p>}
              {transcript !== null && <form className="space-y-2" onSubmit={e => {
                e.preventDefault();
                if (!busy && !voiceTooLong && transcript.trim()) {
                  const words = transcript.trim();
                  send.mutate({ text: words, mode: "voice", page }, { onSuccess: () => { setTranscript(null); input.clearError(); } });
                }
              }}>
                <label className="block text-sm">
                  Check the words, especially names and times, before sending.
                  <textarea aria-label="Review voice message" rows={3} className="mt-1 block w-full resize-y rounded-xl border border-line p-2 text-base" value={transcript} disabled={busy} onChange={e => setTranscript(e.target.value)} />
                </label>
                <div className="flex justify-end gap-2">
                  <Button type="button" disabled={busy} variant="ghost" onClick={() => { setTranscript(null); input.clearError(); }}>Discard</Button>
                  <Button type="submit" disabled={busy || !transcript.trim() || voiceTooLong}>Send</Button>
                </div>
              </form>}
              {input.error && (
                <p role="alert" className="mb-2 text-xs text-danger">
                  {input.error}
                </p>
              )}
              {(input.listening || input.interim) && <p className="mb-2 min-h-5 text-center text-sm text-muted">{input.interim || "Listening…"}</p>}
              {transcript === null && <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setAutoSpeak((v) => !v)}
                  aria-pressed={autoSpeak}
                  aria-label="Read answers aloud"
                  title={autoSpeak ? "Spoken replies on" : "Spoken replies off"}
                  className="rounded-full p-2 text-muted hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary"
                >
                  {autoSpeak ? <Volume2 size={18} aria-hidden /> : <VolumeX size={18} aria-hidden />}
                </button>
                {input.listening ? (
                  <button
                    type="button"
                    onClick={input.stop}
                    className="relative grid h-16 w-16 place-items-center rounded-full bg-danger text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger"
                    aria-label="Stop listening and review"
                  >
                    <span className="absolute inset-0 rounded-full bg-danger/40 motion-safe:animate-ping" aria-hidden />
                    <Square size={22} aria-hidden className="relative" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      out.stop();
                      input.clearError();
                      input.start();
                    }}
                    disabled={!input.supported || busy || input.transcribing}
                    className="grid h-16 w-16 place-items-center rounded-full bg-primary text-white hover:bg-primary-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50"
                    aria-label="Tap to talk"
                  >
                    {input.transcribing ? <Spinner /> : <Mic size={26} aria-hidden />}
                  </button>
                )}
                {out.speaking ? (
                  <button type="button" onClick={out.stop} className="rounded-full p-2 text-muted hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary" aria-label="Stop speaking" title="Stop speaking">
                    <Square size={18} aria-hidden />
                  </button>
                ) : (
                  <span className="w-[34px]" aria-hidden />
                )}
              </div>}
              {transcript === null && <p className="mt-2 text-center text-xs text-muted" role="status">
                {!input.supported
                  ? "Voice input isn't supported in this browser. Switch to Text."
                  : input.listening
                    ? "Listening. Tap the square when you're done."
                    : input.transcribing
                      ? "Transcribing…"
                      : busy
                        ? null
                        : "Tap the microphone and speak."}
              </p>}
            </div>
          )}
        </dialog>
      )}
    </>
  );
}
