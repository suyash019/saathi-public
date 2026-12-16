import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { X } from "lucide-react";
import { api, callTool, keys, newClientOpId } from "../../lib/api";
import { WarningList } from "../documents/parts";
import { clientCheck, uploadDocuments, type BatchStatus } from "../documents/types";
import { Button, ErrorNote, Spinner } from "../ui";
import LogComposer from "../logs/LogComposer";
import { CATEGORY_META, CREATABLE, fmtDateTime } from "../schedule/helpers";
import { withOverlapConfirmation } from "../schedule/hooks";
import type { Category } from "../schedule/types";
import { EventIcon } from "./EventIcon";
import { describeEventTime, parseEventTime } from "./eventTime";

export function ParentDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} onCancel={close} aria-labelledby="pd-title" className="pd-dialog">
    <div className="pd-between"><h2 id="pd-title">{title}</h2><button type="button" aria-label="Close" onClick={close}><X size={22} /></button></div>
    {children}
  </dialog>;
}

export type RecordKind = "Health PDF" | "Photo" | "Note";
export function RecordForm({ pid, name, kind, onOpen }: { pid: string; name: string; kind: RecordKind; onOpen?: () => void }) {
  if (kind === "Note") return <>
    <p className="mb-3 text-sm">This saves a caregiver log. Saathi may update preferences or suggest changes from your note.</p>
    <LogComposer patientId={pid} name={name} />
    <Link className="pd-link" to="/review">See all notes</Link>
  </>;
  return <Upload pid={pid} kind={kind} onOpen={onOpen}/>;
}

function Upload({ pid, kind, onOpen }: { pid: string; kind: RecordKind; onOpen?: () => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<File>();
  const [progress, setProgress] = useState(0);
  const upload = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Choose a file first.");
      const issue = clientCheck(file);
      if (issue) throw new Error(issue);
      const result = await uploadDocuments(pid, [file], (n, size) => setProgress(Math.round(n / size * 100)));
      const item = result.documents[0];
      if (!item || item.status === "rejected") throw new Error(item?.error || "The file was rejected.");
      return { batchId: result.batch_id, item };
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.patient(pid, "documents") }),
  });
  const batchId = upload.data?.batchId;
  const batch = useQuery({
    queryKey: keys.patient(pid, "documents", "batch", batchId),
    queryFn: () => api<BatchStatus>(`/api/patients/${pid}/documents/batches/${batchId}`),
    enabled: !!batchId && upload.data?.item.status !== "duplicate",
    refetchInterval: q => q.state.data?.status === "complete" || q.state.error ? false : 1500,
  });
  useEffect(() => {
    if (batch.data?.status === "complete") void qc.invalidateQueries({ queryKey: keys.patient(pid) });
  }, [batch.data?.status, pid, qc]);
  if (upload.data) {
    const result = batch.data?.items[0];
    return <div className="space-y-3" role="status">
      {upload.data.item.status === "duplicate" ? <p>Already in Records. No copy was added.</p> :
       batch.isError ? <ErrorNote error={batch.error}/> :
       !batchId ? <p>Upload received. Check processing status in Records.</p> :
       batch.data?.status !== "complete" ? <Spinner label="Uploaded. Processing the record…"/> :
       result?.status !== "processed" ? <p>{result?.error || "Processing is unconfirmed. Check Records."}</p> :
       <p>Added to Records. {result?.warnings.length ? "Check the processing warnings before relying on this record." : "Review the extracted details and check the schedule."}</p>}
      {result?.warnings.length ? <WarningList warnings={result.warnings}/> : null}
      <Link className="pd-link" to="/documents" onClick={onOpen}>Open Records</Link>
    </div>;
  }
  return <form className="pd-form" onSubmit={e => { e.preventDefault(); if (!upload.isPending) upload.mutate(); }}>
    <label>{kind}
      <input type="file" required accept={kind === "Photo" ? "image/jpeg,image/png,image/webp" : "application/pdf"} onChange={e => setFile(e.target.files?.[0])}/>
    </label>
    <p>Use fictional data only. People with medical access can see uploaded records. Processing can update records and the schedule automatically. Check the results after uploading.</p>
    {upload.isError && <ErrorNote error={upload.error}/>}
    <Button disabled={upload.isPending || !file}>{upload.isPending ? `Uploading ${progress}%` : "Upload and process"}</Button>
  </form>;
}

export function EventForm({ pid, today, initialDate = today, onSaved }: { pid: string; today: string; initialDate?: string; onSaved: (message: string, date: string) => void }) {
  const [title, setTitle] = useState("");
  const timeInput = useRef<HTMLInputElement>(null);
  const [time, setTime] = useState("");
  const [showTimeError, setShowTimeError] = useState(false);
  const normalized = parseEventTime(time);
  const invalidTime = showTimeError && !normalized;
  const [category, setCategory] = useState<Category>("other");
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: async ({ form, time }: { form: FormData; time: string }) => {
      const start = `${form.get("date")}T${time}`;
      const input = { title: title.trim(), category, start_at: start, duration_minutes: Number(form.get("duration")) };
      const saved = await withOverlapConfirmation(confirmation =>
        callTool(pid, "create_task", { ...input, ...confirmation }, { clientOpId: newClientOpId() }));
      if (!saved) return null;
      return { message: `Added “${title.trim()}” · ${fmtDateTime(start)}`, date: start.slice(0, 10) };
    },
    onSuccess: saved => {
      if (!saved) return;
      void qc.invalidateQueries({ queryKey: keys.patient(pid, "schedule") });
      onSaved(saved.message, saved.date);
    },
  });
  return <form className="pd-form" onSubmit={e => {
    e.preventDefault();
    if (!normalized) {
      setShowTimeError(true);
      timeInput.current?.focus();
      return;
    }
    if (!add.isPending) add.mutate({ form: new FormData(e.currentTarget), time: normalized });
  }}>
    <label>Event title<span className="flex items-center gap-2"><EventIcon title={title} category={category}/><input required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} /></span></label>
    <div className="grid grid-cols-2 items-start gap-3"><label>Date<input required type="date" name="date" min={today} defaultValue={initialDate}/></label>
      <div className="min-w-0">
        <label htmlFor="event-time">Time</label>
        <input id="event-time" ref={timeInput} name="time" className="mt-1" type="text"
          placeholder="2:30 PM" autoComplete="off" spellCheck={false}
          aria-required="true" aria-invalid={invalidTime} aria-describedby="event-time-hint"
          value={time} onChange={e => setTime(e.target.value)}
          onBlur={() => setShowTimeError(time.trim().length > 0)}/>
        <small id="event-time-hint" className={invalidTime ? "text-danger" : "text-muted"} role={invalidTime ? "alert" : undefined}>
          {invalidTime ? "Enter a valid time, such as 2:30 PM or 14:30." :
            normalized ? describeEventTime(normalized) :
            "Use AM/PM or 24-hour time."}
        </small>
      </div>
    </div>
    <div className="grid grid-cols-2 gap-3"><label>Category<select value={category} onChange={e => setCategory(e.target.value as Category)}>{CREATABLE.map(c => <option key={c} value={c}>{CATEGORY_META[c].label}</option>)}</select></label>
      <label>Minutes<input type="number" required min={1} name="duration" defaultValue={30}/></label></div>
    <p>For everyday plans only. Add clinical appointments, treatments and medication schedules through Records.</p>
    {add.isError && <ErrorNote error={add.error}/>}
    <Button disabled={add.isPending || !title.trim()}>{add.isPending ? "Adding…" : "Add to calendar"}</Button>
  </form>;
}
