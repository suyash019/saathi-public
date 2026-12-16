// Landing page for the family role (the person covering the afternoon): one top-down page — where we are now,
// the next fixed thing, the afternoon as a timeline, what needs you, the update for the family.
// A parent lands on Prepare instead. All reads and writes go through the validated scheduling tools.
import { useCallback, useMemo, useState } from "react";
import { Link, Navigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { CalendarSync, ChevronRight, AlertTriangle, CheckCircle2, RotateCcw, X } from "lucide-react";
import { callTool, keys } from "../lib/api";
import { useActivePatient, useCareMode, useSession } from "../lib/session";
import { Button, ErrorNote, Spinner, cx } from "../components/ui";
import { FamilyUpdate, useShift } from "../components/schedule/ShiftCard";
import ParentAsk from "../components/parent/ParentAsk";
import { ParentDialog } from "../components/parent/ParentActions";
import { ChoiceCards } from "../components/adapt";
import { EventIcon } from "../components/parent/EventIcon";
import { openAssistant } from "../components/assistant/AssistantWidget";
import { firstName } from "../lib/words";
import { has } from "../lib/family";
import SessionTimeline, { visitTasks } from "../components/schedule/SessionTimeline";
import TaskDrawer from "../components/schedule/TaskDrawer";
import { useAppClock, useScheduleAction, useScheduleRange } from "../components/schedule/hooks";
import { addDays, fmtDay, fmtTime, isSampleClock, nextMonday, onAppClock, zonedNow } from "../components/schedule/helpers";
import type { Notice, ScheduleTask } from "../components/schedule/types";

export default function SchedulePage() {
  const mode = useCareMode();
  const patient = useActivePatient();
  if (mode === "parent") return <Navigate to="/prepare" replace />;
  return <FamilyToday key={patient.id} />;
}

/** "Marked missed" follow-up shared by both shapes of the page. */
export function useMissedNotice(run: ReturnType<typeof useScheduleAction>["run"], setNotice: (n: Notice | null) => void) {
  return useCallback(
    (t: ScheduleTask, carry: boolean) => {
      setNotice(
        carry
          ? {
              tone: "info",
              title: `"${t.title}" was marked missed. Carry it forward to the next free time?`,
              action: {
                label: "Carry forward",
                run: () => {
                  run<{ task: { start_at: string } }>("carry_forward_task", { task_id: t.id })
                    .then((r) => r && setNotice({ tone: "ok", title: `"${t.title}" moved to ${fmtDay(r.task.start_at.slice(0, 10))}, ${fmtTime(r.task.start_at)}.` }))
                    .catch(() => null);
                },
              },
            }
          : { tone: "info", title: `"${t.title}" was marked missed. Treatment and medication tasks are not carried forward.` },
      );
    },
    [run, setNotice],
  );
}

function FamilyToday() {
  const patient = useActivePatient();
  const pid = patient.id;
  const clock = useAppClock();
  const now = zonedNow(patient.timezone, clock);
  const today = now.date;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const day = useScheduleRange(pid, today, today);
  const shift = useShift(pid, today);
  const { run, pending } = useScheduleAction(pid, setNotice);
  const onMissed = (task: ScheduleTask) => setNotice({ tone: "info", title: `Marked “${task.title}” missed. The rest of the plan is unchanged.` });
  const tasksById = useMemo(() => new Map((day.data?.tasks ?? []).map((t) => [t.id, t] as const)), [day.data]);
  const openTask = openId ? tasksById.get(openId) ?? null : null;

  const { me } = useSession();
  const [change, setChange] = useState<string | null>(null);
  const name = firstName(patient);
  const s = shift.isError ? undefined : shift.data;
  const tasks = visitTasks(day.isError ? [] : day.data?.tasks ?? [], s);
  const flexible = tasks.filter(t => t.status === "scheduled" && t.end_at > now.local && !t.clinical && !t.medication &&
    ["recreation", "companionship"].includes(t.category) && t.constraint_type !== "hard");
  const selected = flexible.find(t => t.id === change);
  const canSuggest = has(patient, "schedule.propose") && !day.data?.pending_proposals.length;
  const ended = s?.window && now.local >= s.window.end;
  return (
    <div className="parent-day cc-visit">
      <header className="pd-greeting">
        <p className="pd-date">{fmtDay(today)} · {fmtTime(now.local)}</p>
        <h1>With <em>{name}</em></h1>
        <p>{me?.caregiver.name.split(" ")[0]}{s?.window && ` · ${ended ? "Visit ended at" : "Until"} ${fmtTime(s.window.end)} today`}</p>
      </header>
      <ParentAsk name={name} surface="visit"/>
      {notice && <NoticeBar notice={notice} onClose={() => setNotice(null)} />}
      {shift.isError && <ErrorNote error={shift.error}/>}
      <div className="pd-columns">
        <section className="pd-card cc-timeline" aria-labelledby="afternoon-h">
          <div className="pd-between"><h2 id="afternoon-h">{now.time < "12:00" ? "This morning" : now.time < "18:00" ? "This afternoon" : "This evening"}</h2>
            {canSuggest && !ended && <button className="cc-secondary" onClick={() => setChange("choose")}><CalendarSync size={16}/>Change plan</button>}
          </div>
          {day.isError ? <ErrorNote error={day.error}/> : day.isLoading || shift.isLoading ? <Spinner label="Loading the visit"/> :
            <SessionTimeline tasks={tasks} shift={s} nowLocal={now.local} run={run} busy={pending} onOpen={setOpenId}/>}
        </section>
        <div className="pd-aside">
          {day.data && <FamilyNeedsYou pid={pid} view={day.data} shiftData={s} onOpen={setOpenId} />}
          <section className="pd-card">
            {has(patient, "medical.read") && <div className="pd-sources">
              <Link to="/about#today">Today’s notes</Link><Link to="/about#communicates">How {name} communicates</Link><Link to="/contacts">Contacts</Link>
            </div>}
            {has(patient, "notes.write") ? <Link className="pd-review" to="/notes">Leave a visit update <ChevronRight size={17}/></Link> :
              <FamilyUpdate pid={pid} date={today}/>}
          </section>
        </div>
      </div>
      {change && <ParentDialog title="Change the plan" close={() => setChange(null)}>
        {selected ? <ChoiceCards key={selected.id} pid={pid} taskId={selected.id} onClose={() => setChange(null)}/> :
          <div className="grid gap-3"><p>Which plan changed?</p>
            {flexible.map(t => <button className="cc-secondary" key={t.id} onClick={() => setChange(t.id)}><EventIcon title={t.title} category={t.category}/>{t.title}</button>)}
            <button className="pd-link" onClick={() => { setChange(null); openAssistant(); }}>Tell Saathi what happened <ChevronRight size={15}/></button>
          </div>}
      </ParentDialog>}
      {isSampleClock() && has(patient, "schedule.write") && <RestartAfternoon tasks={day.data?.tasks ?? []} window={shift.data?.window ?? null} run={run} busy={pending} onNotice={setNotice} />}

      <TaskDrawer
        visit={{ complete: has(patient, "tasks.complete"), propose: canSuggest && !ended }}
        task={openTask}
        tasksById={tasksById}
        medicationRole={day.data?.medication_role ?? "reminder"}
        run={run}
        busy={pending}
        onClose={() => setOpenId(null)}
        onMissed={onMissed}
        onNotice={setNotice}
        onOpen={setOpenId}
      />
    </div>
  );
}

/** Family "needs you": changes waiting for approval, items not marked done, clashes. Nothing else. */
function FamilyNeedsYou({ pid, view, shiftData, onOpen }: { pid: string; view: NonNullable<ReturnType<typeof useScheduleRange>["data"]>; shiftData: ReturnType<typeof useShift>["data"]; onOpen: (id: string) => void }) {
  const patient = useActivePatient();
  const disc = useQuery({
    enabled: has(patient, "medical.read"),
    queryKey: keys.patient(pid, "schedule", "discrepancies"),
    queryFn: () => callTool<{ discrepancies: { id: string; description: string }[] }>(pid, "get_open_discrepancies", {}),
    staleTime: 60_000,
  });
  const proposals = view.pending_proposals;
  const notDone = shiftData?.needs_you.not_done.filter(t => !shiftData.deadlines.some(d => d.id === t.id && d.by > shiftData.now)) ?? [];
  const clashes = shiftData?.needs_you.clashes ?? [];
  const records = disc.data?.discrepancies ?? [];
  const nothing = !proposals.length && !notDone.length && !clashes.length && !records.length;
  return (
    <section className="pd-card" aria-labelledby="needs-h" id="needs-you">
      <h2 id="needs-h" className="mb-3 text-[1.3rem] font-semibold tracking-tight">Worth checking</h2>
      {nothing ? (
        <p className="flex items-center gap-2 rounded-2xl bg-ok-soft px-4 py-3 text-[1.05rem] font-medium text-ok">
          <CheckCircle2 size={20} aria-hidden /> Nothing right now.
        </p>
      ) : (
        <div className="space-y-3">
          {proposals.length > 0 && (
            <div className="rounded-2xl border border-primary/40 bg-surface p-4">
              <h3 className="font-semibold">Waiting for parent review</h3>
              <p>The plan stays the same until a parent approves.</p>
              {proposals.map(p => <p key={p.id} className="mt-2 text-sm">{p.summary.join(" · ")}</p>)}
            </div>
          )}
          {notDone.length > 0 && (
            <div className="rounded-2xl border border-warn/40 bg-surface p-4">
              <h3 className="font-semibold">Not marked done yet</h3>
              <p className="text-[0.95rem] text-muted">Tick them in the list above if they happened, or open one to say what changed.</p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {notDone.map((t) => (
                  <li key={t.id}>
                    <button onClick={() => onOpen(t.id)} className="min-h-11 rounded-xl border border-line px-3 text-left text-[1rem] hover:bg-warn-soft focus-visible:outline-2 focus-visible:outline-primary">
                      {fmtTime(t.start_at)} {t.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {[...clashes, ...records.map((r) => r.description)].map((m, i) => (
            <p key={i} className="flex gap-2 rounded-2xl bg-warn-soft px-4 py-3 text-[1rem] text-warn">
              <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden /> {m}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * Demo control (shown only on the labelled sample clock): un-ticks what was marked done this afternoon,
 * through the same uncomplete_task tool as the checkboxes. Dose records, "ran late" changes and notes
 * stay; a full restart needs a server-side reset (npm run reset-demo for now).
 */
function RestartAfternoon({ tasks, window, run, busy, onNotice }: { tasks: ScheduleTask[]; window: { start: string; end: string } | null; run: ReturnType<typeof useScheduleAction>["run"]; busy: boolean; onNotice: (n: Notice | null) => void }) {
  const done = tasks.filter((t) => t.status === "completed" && !t.medication && (!window || (t.start_at >= window.start && t.start_at < window.end)));
  const restart = async () => {
    let undone = 0;
    for (const t of done) if (await run("uncomplete_task", { task_id: t.id }, { quiet: true }).catch(() => null)) undone++;
    onNotice({ tone: "ok", title: `Reopened ${undone} of ${done.length} completed activities.`, items: [] });
  };
  if (!done.length) return null;
  return (
    <details className="pd-notes">
      <summary>Completed activities</summary>
      <p>Reopen this visit’s completed activities. Medication records, timing changes and notes are kept.</p>
      <Button size="sm" variant="ghost" disabled={busy} onClick={restart}>
        <RotateCcw size={14} aria-hidden /> Reopen activities
      </Button>
    </details>
  );
}

export function NoticeBar({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  const tone = {
    danger: "bg-danger-soft text-danger",
    warn: "bg-warn-soft text-warn",
    ok: "bg-ok-soft text-ok",
    info: "bg-primary-soft text-primary",
  }[notice.tone];
  return (
    <div role={notice.tone === "danger" ? "alert" : "status"} className={cx("flex items-start gap-3 rounded-lg p-3 text-sm", tone)}>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{notice.title}</p>
        {notice.items && (
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {notice.items.map((i, k) => (
              <li key={k}>{i}</li>
            ))}
          </ul>
        )}
        {notice.action && (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" onClick={notice.action.run}>
              {notice.action.label}
            </Button>
            {notice.secondary && (
              <Button size="sm" variant="secondary" onClick={notice.secondary.run}>
                {notice.secondary.label}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={onClose}>
              {notice.tone === "ok" ? "OK" : "Not now"}
            </Button>
          </div>
        )}
      </div>
      <button onClick={onClose} aria-label="Dismiss" className="rounded p-1 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-primary">
        <X size={15} />
      </button>
    </div>
  );
}
