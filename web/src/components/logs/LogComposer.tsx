// Quick caregiver log entry: type or dictate, save, then see what was applied, flagged or proposed.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Mic, Phone, Square } from "lucide-react";
import { api, callTool, keys, newClientOpId } from "../../lib/api";
import { Badge, Button, Card, ErrorNote, Spinner } from "../ui";
import { useSpeechInput } from "../assistant/speech";
import type { SpeechStatus } from "../assistant/types";
import { CATEGORY_LABELS, type CreateLogResult } from "./types";
import { ExtractionList } from "./LogList";
import { useCareMode } from "../../lib/session";

export default function LogComposer({ patientId, name }: { patientId: string; name: string }) {
  const mode = useCareMode();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [dictated, setDictated] = useState(false);
  const [result, setResult] = useState<CreateLogResult | null>(null);
  const speechQ = useQuery({ queryKey: ["speech-config"], queryFn: () => api<SpeechStatus>("/api/speech/config"), staleTime: 300_000 });
  const dictation = useSpeechInput({
    provider: speechQ.data?.provider ?? "browser",
    onFinal: (t) => {
      setText((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t));
      setDictated(true);
    },
  });

  const save = useMutation({
    mutationFn: (entry: string) => callTool<CreateLogResult>(patientId, "create_caregiver_log", { text: entry, input_mode: dictated ? "voice" : "text" }, { clientOpId: newClientOpId() }),
    onSuccess: (r) => {
      setResult(r);
      setText("");
      setDictated(false);
      void qc.invalidateQueries({ queryKey: keys.patient(patientId) });
    },
  });

  return (
    <Card title={mode === "family" ? "Leave a note" : "New log entry"}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim().length >= 2) save.mutate(text.trim());
        }}
        className="space-y-2"
      >
        <label htmlFor="log-text" className="text-sm text-muted">
          What happened, what {name} said or asked for, or anything that changed. Your words are saved exactly as written.
        </label>
        <textarea
          id="log-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          maxLength={4000}
          placeholder={`e.g. ${name} wants breakfast at 9 instead of 8 from now on.`}
          className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary"
        />
        {dictation.listening && <p className="text-sm text-muted">{dictation.interim || "Listening…"}</p>}
        {dictation.error && (
          <p role="alert" className="text-xs text-danger">
            {dictation.error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={text.trim().length < 2 || save.isPending}>
            {save.isPending ? "Saving and reviewing…" : mode === "family" ? "Save note" : "Save entry"}
          </Button>
          {dictation.supported &&
            (dictation.listening ? (
              <Button type="button" variant="danger" onClick={dictation.stop}>
                <Square size={15} aria-hidden /> Stop dictation
              </Button>
            ) : (
              <Button type="button" variant="secondary" onClick={dictation.start} disabled={dictation.transcribing}>
                <Mic size={15} aria-hidden /> {dictation.transcribing ? "Transcribing…" : "Dictate"}
              </Button>
            ))}
          {save.isPending && <Spinner label="Classifying the entry" />}
        </div>
        <p className="text-xs text-muted">
          {mode === "family"
            ? `Your words are kept exactly as written. If something sounds like a lasting change ("he likes…", "he doesn't like…"), Saathi suggests it to the family. Nothing in ${name}'s profile changes until a parent says yes. Anything about medicines, allergies or diet is flagged for the family and never changes ${name}'s records.`
            : `Preferences and routines update automatically with this entry as the source. Anything about allergies, medications, treatments or diet is sent to the care manager for review and never changes ${name}'s records. Incidents start a draft report for you to finalize.`}
        </p>
      </form>
      {save.error && (
        <div className="mt-3">
          <ErrorNote error={save.error} />
        </div>
      )}
      {result?.emergency && (
        <div role="alert" className="mt-3 rounded-lg border-2 border-danger bg-danger-soft p-3 text-sm">
          <p className="flex items-center gap-1.5 font-semibold text-danger">
            <AlertTriangle size={16} aria-hidden /> Emergency
          </p>
          <p className="mt-1 font-semibold text-danger">{result.emergency.message}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {result.emergency.kind === "self_harm" && (
              <a href="tel:988" className="inline-flex items-center gap-1.5 rounded-lg bg-danger px-3 py-2 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger">
                <Phone size={15} aria-hidden /> Call 988
              </a>
            )}
            <a href="tel:911" className="inline-flex items-center gap-1.5 rounded-lg bg-danger px-3 py-2 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger">
              <Phone size={15} aria-hidden /> Call 911
            </a>
            {result.emergency.kind === "poisoning" && (
              <a href="tel:18002221222" className="inline-flex items-center gap-1.5 rounded-lg border border-danger px-3 py-2 text-sm text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger">
                <Phone size={15} aria-hidden /> Poison Control 1-800-222-1222
              </a>
            )}
          </div>
        </div>
      )}
      {result && (
        <div className="mt-3 rounded-lg border border-line bg-canvas p-3 text-sm" role="status">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            Saved
            {result.log.category && <Badge tone="primary">{CATEGORY_LABELS[result.log.category]}</Badge>}
            {result.classified_by === "rules" && <Badge tone="warn">Sorted by keyword rules (no AI model)</Badge>}
          </p>
          {result.processing_error && <p className="mt-1 text-danger">{result.processing_error}</p>}
          {result.model_note && <p className="mt-1 text-xs text-muted">{result.model_note}</p>}
          <ExtractionList items={result.actions} patientId={patientId} />
        </div>
      )}
    </Card>
  );
}
