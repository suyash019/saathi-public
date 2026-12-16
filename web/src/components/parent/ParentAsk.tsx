import { useEffect, useRef, useState } from "react";
import { ArrowUp, ChevronDown, ChevronUp, MessageCircle, Mic, Square, Headphones } from "lucide-react";
import { modelLabel, useAssistant } from "../assistant/useAssistant";
import { useSpeechInput, useSpeechOutput } from "../assistant/speech";
import { PhotoTextInput } from "../assistant/PhotoTextInput";
import { toSpeech } from "../assistant/Markdown";
import { AnswerCard, UserBubble } from "../assistant/AssistantMessage";
import { openAssistant } from "../assistant/AssistantWidget";
import { ErrorNote } from "../ui";
import { AssistantProgress } from "../Brand";

export default function ParentAsk({ name, surface = "today" }: { name: string; surface?: "records" | "visit" | "today" }) {
  const { scope } = useAssistant();
  return <VisitChat key={scope} name={name} surface={surface} />;
}

function VisitChat({ name, surface }: { name: string; surface: "records" | "visit" | "today" }) {
  const { conversation, send, progress, decide, act, draft, setDraft, busy, maxChars, tooLong, unsent, restoreUnsent } = useAssistant();
  const [expanded, setExpanded] = useState(false);
  const transcript = useRef<HTMLDivElement>(null);
  const messages = conversation.data?.messages ?? [];
  const last = messages.at(-1);
  const [voiceDraft, setVoiceDraft] = useState(false);
  const provider = conversation.data?.speech?.provider ?? "browser";
  const out = useSpeechOutput(provider);
  const review = (words: string) => {
    setDraft((prev) => [prev.trim(), words].filter(Boolean).join(" "));
    setVoiceDraft(true);
  };
  const input = useSpeechInput({ provider, onFinal: review, onPartial: review });
  const recording = input.transcribing || input.listening;
  const choices =
    last?.role === "assistant" && !last.display?.decision && !last.display?.emergency
      ? (last.display?.did_you_mean ?? last.display?.suggestions)
      : undefined;
  const visit = surface === "visit";
  const records = surface === "records";
  const offline = conversation.data && (!conversation.data.llm.available || conversation.data.llm.forced_rules);
  const showThread = expanded || Boolean(progress);

  useEffect(() => {
    const panel = transcript.current;
    const latest = panel?.lastElementChild as HTMLElement | null;
    if (panel && latest) panel.scrollTop = latest.offsetTop - 12;
  }, [showThread, last?.id, progress]);

  function ask(question?: string) {
    const text = (question ?? draft).trim();
    if (!text || busy || recording || text.length > maxChars) return;
    out.stop();
    input.clearError();
    const page = visit
      ? { path: "/", label: "Today’s visit" }
      : records
        ? { path: "/documents", label: "Records" }
        : { path: "/prepare", label: "Today’s plan" };
    setExpanded(true);
    const voice = !question && voiceDraft;
    send.mutate(
      { text, mode: voice ? "voice" : "text", page },
      {
        onSuccess: (r) => {
          if (!voice) return;
          setVoiceDraft(false);
          setDraft("");
          if (conversation.data?.caregiver_preferences.voice_replies !== "off" && out.supported) {
            const spoken =
              r.emergency && !r.emergency.conditional
                ? r.emergency.spoken
                : toSpeech(r.brief ? [r.brief.lead, ...r.brief.lines, r.brief.offer].filter(Boolean).join("\n") : r.answer);
            void out.speak(spoken);
          }
        },
      },
    );
    if (!voice && !question) setDraft("");
  }

  return (
    <section className={records ? "cc-ask" : "pd-ask"} aria-label="Ask Saathi">
      {records && <strong>Ask Saathi</strong>}
      <div className="pd-composer">
        {messages.length > 0 && (
          <button
            className="pd-resume"
            type="button"
            aria-expanded={showThread}
            disabled={Boolean(progress)}
            onClick={() => setExpanded(!expanded)}
          >
            <MessageCircle size={17} aria-hidden />
            {showThread ? (
              <>
                Hide conversation <ChevronUp size={16} aria-hidden />
              </>
            ) : (
              <>
                Resume conversation <ChevronDown size={16} aria-hidden />
              </>
            )}
          </button>
        )}
        {showThread && (messages.length > 0 || progress) && (
          <div className="pd-chat space-y-3" ref={transcript} role="log" aria-label="Conversation with Saathi">
            {messages.map((m) =>
              m.role === "user" ? (
                <UserBubble key={m.id} m={m} />
              ) : (
                <AnswerCard
                  key={m.id}
                  m={m}
                  onDecide={decide}
                  onAction={act}
                  onSpeak={out.supported ? (words) => void out.speak(toSpeech(words)) : undefined}
                />
              ),
            )}
            {progress && <AssistantProgress label={progress} />}
          </div>
        )}
        {conversation.isError && (
          <>
            <ErrorNote error={conversation.error} />
            <button className="pd-link" onClick={() => void conversation.refetch()}>
              Retry chat
            </button>
          </>
        )}
        {send.isError && <ErrorNote error={send.error} />}
        {showThread && !draft && !busy && !recording && choices?.length ? (
          <div className="pd-ask-next" aria-label="Follow-up questions">
            {choices.slice(0, 2).map((question) => (
              <button type="button" key={question} onClick={() => ask(question)}>
                {question}
              </button>
            ))}
          </div>
        ) : null}
        {unsent && <button type="button" className="pd-link" onClick={restoreUnsent}>Insert unsent message before this draft</button>}
        {(recording || input.error || voiceDraft || out.speaking || tooLong) && (
          <div className="pd-voice-review" role="status">
            {tooLong
              ? `Shorten your message to ${maxChars.toLocaleString()} characters. ${(draft.trim().length - maxChars).toLocaleString()} over the limit.`
              : recording
                ? input.interim || (input.listening ? "Listening… tap stop to review." : "Writing out your question…")
                : input.error || (voiceDraft ? "Check the words, especially names and times, before sending." : null)}
            {out.speaking && (
              <button type="button" onClick={out.stop}>
                Stop reading
              </button>
            )}
          </div>
        )}
        <form
          className="pd-question"
          onSubmit={(e) => {
            e.preventDefault();
            ask();
          }}
        >
          <div className="pd-prompt">
            <button className="pd-companion" type="button" aria-label="Open full chat and voice" onClick={() => openAssistant()}>
              <img src="/icon.svg" width="34" height="34" alt="" />
            </button>
            <textarea
              rows={1}
              aria-label={visit ? "Ask about this visit" : records ? "Ask about these records" : `Ask Saathi about ${name}`}
              placeholder="Ask Saathi…"
              aria-invalid={tooLong}
              value={draft}
              readOnly={recording || (voiceDraft && busy)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  ask();
                }
              }}
              onChange={(e) => {
                setDraft(e.target.value);
                if (!e.target.value) {
                  setVoiceDraft(false);
                  input.clearError();
                }
              }}
            />
          </div>
          <div className="pd-chat-tools">
            <button type="button" className="pd-full" onClick={() => openAssistant()}>
              <Headphones size={17} aria-hidden /> Full chat &amp; voice
            </button>
            <PhotoTextInput disabled={busy || recording} />
            <button
              type="button"
              className="saathi-input-tool"
              aria-pressed={input.listening}
              aria-label={input.listening ? "Stop recording and review" : "Dictate a question"}
              disabled={busy || input.transcribing}
              onClick={() => {
                out.stop();
                if (input.listening) input.stop();
                else input.start();
              }}
            >
              {input.listening ? <Square size={19} /> : <Mic size={22} />}
            </button>
            <button
              className="pd-send"
              type="submit"
              disabled={busy || recording || !draft.trim() || tooLong}
              aria-label="Send question"
            >
              <ArrowUp size={22} />
            </button>
          </div>
        </form>
      </div>
      {conversation.data && (
        <small className="pd-chat-mode">
          <span className={offline ? "text-danger" : undefined}>{modelLabel(conversation.data.llm)}</span>
          {offline ? " · Built-in help and shared information" : " · Family records"}
        </small>
      )}
    </section>
  );
}
