// Task detail drawer: what to do, why it is at this time (constraint basis), sources, warnings and
// conflicts, and the actions allowed for this task. Medication tasks open a status picker that records
// through record_medication_status; they are never completed, skipped or carried forward here.
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, Info, Lock, Pill, X } from "lucide-react";
import type { MedicationRole, Notice, ScheduleTask } from "./types";
import { CATEGORY_META, MED_STATUS_LABEL, catColor, constraintLabel, fmtDateTime, fmtRange, fmtTime, medicationStatuses } from "./helpers";
import { Badge, Button, Citations, cx } from "../ui";

type Run = <T = any>(name: string, input: Record<string, unknown>, opts?: { quiet?: boolean }) => Promise<T | null>;

type Props = {
  task: ScheduleTask | null;
  visit?: { complete: boolean; propose: boolean };
  tasksById: Map<string, ScheduleTask>;
  medicationRole: MedicationRole;
  run: Run;
  busy: boolean;
  onClose: () => void;
  onMissed: (task: ScheduleTask, carryForwardAvailable: boolean) => void;
  onNotice: (n: Notice | null) => void;
  onOpen: (taskId: string) => void;
};

const relation = (d: ScheduleTask["dependencies"][number]) => {
  const a = d.anchor ?? "its anchor";
  if (d.mode === "within") return `with ${a}`;
  if (d.mode === "before") return `before ${a}`;
  if (d.mode === "after") return `after ${a}`;
  return d.offset_minutes < 0 ? `${-d.offset_minutes} min before ${a}` : `${d.offset_minutes} min after ${a}`;
};

export default function TaskDrawer({ task, visit, tasksById, medicationRole, run, busy, onClose, onMissed, onNotice, onOpen }: Props) {
  const panel = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const isOpen = Boolean(task);
  // Remember what opened the drawer and give focus back to it on close (keyboard users keep their place).
  useEffect(() => {
    if (!isOpen) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => opener.current?.focus?.();
  }, [isOpen]);
  useEffect(() => {
    if (!task) return;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panel.current) return;
      // Keep Tab inside the drawer while it is open.
      const f = [...panel.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex='-1'])")];
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    const el = panel.current;
    el?.addEventListener("keydown", onKey);
    return () => el?.removeEventListener("keydown", onKey);
  }, [task?.id, onClose]);
  if (!task) return null;
  const t = task;
  const active = t.status === "scheduled" || t.status === "blocked";
  const meta = CATEGORY_META[t.category] ?? CATEGORY_META.other;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/20" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-drawer-title"
        className="mt-auto flex max-h-[88vh] w-full flex-col overflow-y-auto rounded-t-2xl bg-surface shadow-2xl outline-none sm:mt-0 sm:h-full sm:max-h-none sm:w-[420px] sm:rounded-none motion-safe:transition-transform"
      >
        <header className="sticky top-0 flex items-start gap-3 border-b border-line bg-surface p-4" style={{ borderTop: `4px solid ${catColor(t.category)}` }}>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium" style={{ color: catColor(t.category) }}>
              {meta.label}
            </p>
            <h2 id="task-drawer-title" className="text-lg font-semibold leading-snug">
              {t.title}
            </h2>
            <p className="mt-0.5 text-sm text-muted">
              {fmtDateTime(t.start_at)} to {t.start_at.slice(0, 10) === t.end_at.slice(0, 10) ? fmtTime(t.end_at) : fmtDateTime(t.end_at)} · {t.duration_minutes} min
              {t.duration_source === "estimated" ? " (estimated)" : ""}
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary" aria-label="Close task details">
            <X size={18} />
          </button>
        </header>

        <div className="space-y-4 p-4 text-sm">
          <div className="flex flex-wrap gap-1.5">
            <StatusBadge t={t} />
            <Badge tone={t.constraint_type === "hard" ? "primary" : "neutral"}>
              {t.constraint_type === "hard" && <Lock size={11} />} {constraintLabel(t)}
            </Badge>
            {t.overdue && <Badge tone="danger">Overdue</Badge>}
            {t.edited && <Badge>Edited by you</Badge>}
            {t.origin === "carried_forward" && <Badge tone="accent">Carried forward</Badge>}
          </div>

          {t.status === "blocked" && (
            <p role="alert" className="flex gap-2 rounded-lg bg-danger-soft p-3 text-danger">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <span>{t.status_reason ?? "Clarify before giving."} The schedule keeps it visible but nothing should be given until the records are clarified.</span>
            </p>
          )}

          {t.conflicts.length > 0 && (
            <section aria-label="Conflicts" className="space-y-1.5">
              {t.conflicts.map((c, i) => (
                <p key={i} className={cx("flex gap-2 rounded-lg p-2.5", c.severity === "error" ? "bg-warn-soft text-warn" : "bg-canvas text-muted")}>
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                  <span>{c.message}</span>
                </p>
              ))}
              <OverlapLinks task={t} tasksById={tasksById} onOpen={onOpen} />
            </section>
          )}
          {t.warnings.length > 0 && (
            <section aria-label="Notes from the scheduler" className="space-y-1.5">
              {t.warnings.map((w, i) => (
                <p key={i} className="flex gap-2 rounded-lg bg-accent-soft p-2.5 text-ink">
                  <Info size={15} className="mt-0.5 shrink-0 text-accent" />
                  <span>{w.message}</span>
                </p>
              ))}
            </section>
          )}

          <section>
            <h3 className="mb-1 font-semibold">Why this time</h3>
            <p className="text-muted">{t.constraint_basis || "No timing constraint is documented; placed in free time."}</p>
            {t.timing_note && <p className="mt-1 text-muted">{t.timing_note}</p>}
            {t.dependencies.map((d, i) => (
              <p key={i} className="mt-1 text-muted">
                Documented {relation(d)}.
              </p>
            ))}
            {t.preferred_start && t.preferred_end && t.constraint_type !== "hard" && (
              <p className="mt-1 text-muted">
                Preferred between {fmtTime(t.preferred_start)} and {fmtTime(t.preferred_end)}.
              </p>
            )}
            {t.earliest_start && t.latest_end && (
              <p className="mt-1 text-muted">
                Must be between {fmtTime(t.earliest_start)} and {fmtTime(t.latest_end)}.
              </p>
            )}
            {t.actual_end && <p className="mt-1 text-muted">Actually ended at {fmtTime(t.actual_end)}.</p>}
          </section>

          {(t.instructions || t.description) && (
            <section>
              <h3 className="mb-1 font-semibold">Instructions</h3>
              {t.description && <p className="whitespace-pre-wrap">{t.description}</p>}
              {t.instructions && <p className="mt-1 whitespace-pre-wrap">{t.instructions}</p>}
            </section>
          )}

          {t.meal_plan.length > 0 && (
            <section>
              <h3 className="mb-1 font-semibold">Planned</h3>
              <ul className="list-disc pl-5">
                {t.meal_plan.map((m) => (
                  <li key={m.id}>{m.title}</li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h3 className="mb-1 font-semibold">Sources</h3>
            {t.citations.length ? <Citations items={t.citations} /> : <p className="text-muted">{t.origin === "manual" ? "Added by you." : "No source document linked."}</p>}
          </section>

          {(!visit || visit.complete) && (t.medication ? (
            <MedicationStatusPicker task={t} role={medicationRole} run={run} busy={busy} />
          ) : (
            <TaskActions task={t} run={run} busy={busy} onMissed={onMissed} visit={!!visit}/>
          ))}

          {!visit && active && <DurationEditor task={t} run={run} busy={busy} />}
          {(!visit || visit.propose) && active && t.status === "scheduled" && <OverrunForm family={!!visit} task={t} run={run} busy={busy} onNotice={onNotice} onClose={onClose} />}
          {visit ? t.notes && <p className="whitespace-pre-wrap">{t.notes}</p> : <NotesEditor task={t} run={run} busy={busy} />}
          {t.carried_from_task_id && tasksById.get(t.carried_from_task_id) && <p className="text-xs text-muted">Carried forward from {fmtDateTime(tasksById.get(t.carried_from_task_id)!.start_at)}.</p>}
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ t }: { t: ScheduleTask }) {
  if (t.medication_report) return <Badge tone={t.medication_report.status === "reminder_given" ? "warn" : "neutral"}>{t.medication_report.label}</Badge>;
  const map: Record<string, [string, "neutral" | "ok" | "warn" | "danger" | "primary" | "accent"]> = {
    scheduled: ["Scheduled", "neutral"],
    completed: ["Marked complete", "ok"],
    missed: ["Missed", "danger"],
    skipped: ["Skipped", "neutral"],
    cancelled: ["Cancelled", "neutral"],
    carried_forward: ["Carried forward", "accent"],
    blocked: ["On hold", "danger"],
  };
  const [label, tone] = map[t.status] ?? [t.status, "neutral"];
  return <Badge tone={tone}>{label}</Badge>;
}

function TaskActions({ task: t, run, busy, onMissed, visit }: { visit: boolean; task: ScheduleTask; run: Run; busy: boolean; onMissed: Props["onMissed"] }) {
  if (t.status === "blocked") return null;
  return (
    <section aria-label="Actions" className="flex flex-wrap gap-2 border-t border-line pt-4">
      {t.status === "completed" ? (
        <Button variant="secondary" disabled={busy} onClick={() => run("uncomplete_task", { task_id: t.id })}>
          Mark not done
        </Button>
      ) : (
        (t.status === "scheduled" || t.status === "missed") && (
          <Button disabled={busy} onClick={() => run("complete_task", { task_id: t.id })}>
            Mark done
          </Button>
        )
      )}
      {t.status === "scheduled" && (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={async () => {
            const r = await run<{ carry_forward_available: boolean }>("mark_task_missed", { task_id: t.id }).catch(() => null);
            if (r) onMissed(t, !visit && r.carry_forward_available);
          }}
        >
          Missed
        </Button>
      )}
      {!visit && t.status === "scheduled" && t.can_skip && (
        <Button variant="ghost" disabled={busy} onClick={() => run("skip_task", { task_id: t.id }).catch(() => null)}>
          Skip
        </Button>
      )}
      {!visit && t.status === "missed" && !t.clinical && (
        <Button variant="secondary" disabled={busy} onClick={() => run("carry_forward_task", { task_id: t.id }).catch(() => null)}>
          <CalendarClock size={15} /> Carry forward
        </Button>
      )}
      {t.clinical && t.status === "missed" && <p className="w-full text-xs text-muted">Treatment tasks are not carried forward. Ask the therapist or care manager about a missed session.</p>}
    </section>
  );
}

function MedicationStatusPicker({ task: t, role, run, busy }: { task: ScheduleTask; role: MedicationRole; run: Run; busy: boolean }) {
  const [note, setNote] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const statuses = medicationStatuses(role);
  const recorded = Boolean(t.medication_report) || (t.status !== "scheduled" && t.status !== "blocked");
  return (
    <section aria-label="Record medication status" className="space-y-2 border-t border-line pt-4">
      <h3 className="flex items-center gap-1.5 font-semibold">
        <Pill size={15} style={{ color: catColor("medication") }} /> Record what happened
      </h3>
      {recorded ? (
        <p className="text-muted">{t.medication_report?.label || t.status_reason || t.status}. This entry is already recorded. Corrections are made on the Medications page.</p>
      ) : t.status === "blocked" ? (
        <p className="text-muted">Recording is paused until the medication record is clarified.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {statuses.map((s) => (
              <Button
                key={s}
                size="sm"
                variant={s === "taken" || s === "administered" || s === "assisted" ? "primary" : "secondary"}
                disabled={busy}
                onClick={async () => {
                  const r = await run("record_medication_status", { medication_id: t.medication_id, scheduled_for: t.start_at, status: s, task_id: t.id, ...(note.trim() ? { note: note.trim() } : {}) }).catch(() => null);
                  if (r) setDone(MED_STATUS_LABEL[s] ?? s);
                }}
              >
                {MED_STATUS_LABEL[s] ?? s}
              </Button>
            ))}
          </div>
          <label className="block">
            <span className="text-xs text-muted">Note (optional)</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="mt-0.5 w-full rounded-lg border border-line px-2.5 py-1.5 focus-visible:outline-2 focus-visible:outline-primary" />
          </label>
          {role === "reminder" && <p className="text-xs text-muted">A reminder leaves intake unconfirmed. Only one report can be entered per dose.</p>}
        </>
      )}
      {done && <p className="text-ok">Recorded: {done}.</p>}
      <p className="text-xs text-muted">Recording a status never changes the medication schedule. For questions about a missed, refused or late dose, contact the prescriber or pharmacist.</p>
    </section>
  );
}

function DurationEditor({ task: t, run, busy }: { task: ScheduleTask; run: Run; busy: boolean }) {
  const [value, setValue] = useState(String(t.duration_minutes));
  const [future, setFuture] = useState(t.duration_source === "estimated");
  useEffect(() => setValue(String(t.duration_minutes)), [t.duration_minutes]);
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= 1 && n <= 720 && n !== t.duration_minutes;
  return (
    <form
      className="space-y-1.5 border-t border-line pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) run("update_task", { task_id: t.id, duration_minutes: n, expected_version: t.version, apply_to_future: future && Boolean(t.requirement_id) }).catch(() => null);
      }}
    >
      <label className="block font-semibold" htmlFor={`dur-${t.id}`}>
        Duration {t.duration_source === "estimated" && <span className="font-normal text-muted">(estimated; adjust it to what it really takes)</span>}
      </label>
      <div className="flex items-center gap-2">
        <input id={`dur-${t.id}`} type="number" min={1} max={720} value={value} onChange={(e) => setValue(e.target.value)} className="w-24 rounded-lg border border-line px-2.5 py-1.5 focus-visible:outline-2 focus-visible:outline-primary" />
        <span className="text-muted">min</span>
        <Button size="sm" variant="secondary" type="submit" disabled={!valid || busy}>
          Save
        </Button>
      </div>
      {t.requirement_id && (
        <label className="flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" checked={future} onChange={(e) => setFuture(e.target.checked)} className="focus-visible:outline-2 focus-visible:outline-primary" /> Use for future occurrences too
        </label>
      )}
    </form>
  );
}

/** The other tasks that share this task's time, as links: compare two clashing events in two taps. */
function OverlapLinks({ task: t, tasksById, onOpen }: { task: ScheduleTask; tasksById: Map<string, ScheduleTask>; onOpen: (id: string) => void }) {
  const end = (x: ScheduleTask) => (x.actual_end && x.actual_end > x.end_at ? x.actual_end : x.end_at);
  const others = [...tasksById.values()].filter(
    (o) => o.id !== t.id && o.requires_attention && (o.status === "scheduled" || o.status === "blocked") && o.start_at < end(t) && t.start_at < end(o),
  );
  if (!others.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted">Overlaps with:</span>
      {others.slice(0, 4).map((o) => (
        <button key={o.id} onClick={() => onOpen(o.id)} className="min-h-10 rounded-lg border border-line px-3 text-left hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary">
          {fmtTime(o.start_at)} {o.title}
        </button>
      ))}
    </div>
  );
}

type DelayPlan = {
  status: string;
  question?: string;
  next_fixed: { title: string; start_at: string } | null;
  open_minutes: number;
  free_minutes: number;
  fits_before: { title: string; start_at: string; moved: boolean }[];
  moves_after: { title: string; start_at: string }[];
  cannot_fit: { title: string }[];
  decision: { question: string } | null;
  proposal: { id: string; status: string; validation: { ok: boolean } } | null;
};

function OverrunForm({ task: t, run, busy, onNotice, onClose, family }: { family: boolean; task: ScheduleTask; run: Run; busy: boolean; onNotice: (n: Notice | null) => void; onClose: () => void }) {
  const [open, setOpen] = useState(false);
  const [time, setTime] = useState(t.end_at.slice(11, 16));
  if (!open)
    return (
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <CalendarClock size={15} /> Ran late?
      </Button>
    );
  return (
    <form
      className="space-y-1.5 rounded-lg bg-canvas p-3"
      onSubmit={(e) => {
        e.preventDefault();
        run<DelayPlan>("plan_after_delay", { task_id: t.id, actual_end: `${t.start_at.slice(0, 10)}T${time}` })
          .then((d) => {
            if (!d) return;
            setOpen(false);
            if (d.status !== "planned") {
              onNotice({ tone: "info", title: d.question ?? `"${t.title}" didn't run past its planned end, so nothing needs to move.` });
              return;
            }
            const items = [
              d.next_fixed ? `Next fixed: ${fmtTime(d.next_fixed.start_at)} ${d.next_fixed.title}. ${d.open_minutes} of ${d.free_minutes} minutes before it are open.` : `${d.open_minutes} minutes are open for the rest of the day.`,
              ...(d.fits_before.length ? [`Still fits: ${d.fits_before.map((x) => `${x.title} (${fmtTime(x.start_at)})`).join(", ")}`] : []),
              ...(d.moves_after.length ? [`Moves later: ${d.moves_after.map((x) => `${x.title} → ${fmtTime(x.start_at)}`).join(", ")}`] : []),
              ...(d.decision ? [`Decide: ${d.decision.question}`] : []),
            ];
            onNotice({
              tone: d.decision ? "warn" : "info",
              title: family ? "The plan is unchanged. A parent can review the suggestion on Today." : `Nothing has changed yet. Review the change under "Waiting for your approval".`,
              items,
              action: family ? undefined : { label: "Go to approval", run: () => { onClose(); setTimeout(() => document.getElementById("card-pending")?.scrollIntoView({ behavior: "smooth" }), 50); } },
            });
          })
          .catch(() => null);
      }}
    >
      <label className="block font-medium" htmlFor={`end-${t.id}`}>
        When did it actually end?
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input id={`end-${t.id}`} type="time" value={time} onChange={(e) => setTime(e.target.value)} className="min-h-10 rounded-lg border border-line px-2.5 py-1.5 focus-visible:outline-2 focus-visible:outline-primary" />
        <Button size="sm" type="submit" disabled={busy}>
          What still fits?
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      <p className="text-xs text-muted">Saathi works out what still fits before the next fixed time. {family ? "A parent reviews changes before anything moves." : "You approve before anything moves."} Documented times ({fmtRange(t)} and medications) never move.</p>
    </form>
  );
}

function NotesEditor({ task: t, run, busy }: { task: ScheduleTask; run: Run; busy: boolean }) {
  const [value, setValue] = useState(t.notes ?? "");
  useEffect(() => setValue(t.notes ?? ""), [t.notes]);
  return (
    <form
      className="space-y-1.5 border-t border-line pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        run("update_task", { task_id: t.id, notes: value }).catch(() => null);
      }}
    >
      <label className="block font-semibold" htmlFor={`notes-${t.id}`}>
        Your notes
      </label>
      <textarea id={`notes-${t.id}`} rows={2} value={value} onChange={(e) => setValue(e.target.value)} maxLength={4000} className="w-full rounded-lg border border-line px-2.5 py-1.5 focus-visible:outline-2 focus-visible:outline-primary" />
      <Button size="sm" variant="secondary" type="submit" disabled={busy || value === (t.notes ?? "")}>
        Save note
      </Button>
    </form>
  );
}
