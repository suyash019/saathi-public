// A child's schedule on their profile page: today and the rest of the week. Controls follow the
// member's permissions (the server enforces the same rules): tick off tasks with tasks.complete,
// suggest a new time with schedule.propose, approve suggestions with schedule.write.
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, Check, Pill } from "lucide-react";
import { useScheduleAction, useScheduleRange } from "../schedule/hooks";
import { ProposalItem } from "../schedule/TodayPanel";
import { addDays, catColor, fmtDay, fmtRange, notCheckedOff, zonedNow } from "../schedule/helpers";
import type { Notice, ScheduleTask } from "../schedule/types";
import { Badge, Button, Card, EmptyState, ErrorNote, Spinner, cx } from "../ui";
import { has, type Child } from "../../lib/family";

const DONE_STATUS: Record<string, string> = { completed: "Done", missed: "Missed", skipped: "Skipped", cancelled: "Cancelled", carried_forward: "Moved", blocked: "Blocked" };

/** `highlight` (a task id, e.g. from a "Susan changed Timmy's schedule" alert) is scrolled to and marked. */
export default function ChildSchedule({ child, highlight = null, onOpenFull }: { child: Child; highlight?: string | null; onOpenFull: () => void }) {
  const pid = child.id;
  const now = zonedNow(child.timezone);
  const today = now.date;
  const q = useScheduleRange(pid, today, addDays(today, 6));
  const [notice, setNotice] = useState<Notice | null>(null);
  const { run, pending } = useScheduleAction(pid, setNotice);
  const canDo = has(child.me, "tasks.complete");
  const canPropose = has(child.me, "schedule.propose");
  const canWrite = has(child.me, "schedule.write");

  const tasks = useMemo(() => (q.data?.tasks ?? []).filter((t) => t.status !== "cancelled" && t.category !== "break"), [q.data]);
  const byDay = useMemo(() => {
    const m = new Map<string, ScheduleTask[]>();
    for (let i = 0; i < 7; i++) m.set(addDays(today, i), []);
    for (const t of tasks) m.get(t.start_at.slice(0, 10))?.push(t);
    return m;
  }, [tasks, today]);
  const todays = byDay.get(today) ?? [];
  const proposals = q.data?.pending_proposals ?? [];

  const highlightFound = Boolean(highlight && tasks.some((t) => t.id === highlight));
  const scrolled = useRef<string | null>(null);
  useEffect(() => {
    if (!highlight || !highlightFound || scrolled.current === highlight) return;
    scrolled.current = highlight;
    const el = document.getElementById(`task-${highlight}`);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    el?.focus({ preventScroll: true });
  }, [highlight, highlightFound]);

  const toggle = (t: ScheduleTask) => run(t.status === "completed" ? "uncomplete_task" : "complete_task", { task_id: t.id }).catch(() => null);

  if (q.isLoading) return <Spinner label="Loading the schedule" />;
  if (q.isError) return <ErrorNote error={q.error} />;

  return (
    <div className="space-y-4">
      <div aria-live="polite">
        {notice && (
          <div className={cx("rounded-xl px-3 py-2 text-sm", notice.tone === "danger" ? "bg-danger-soft text-danger" : notice.tone === "ok" ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn")}>
            <p className="font-medium">{notice.title}</p>
            {notice.items?.length ? (
              <ul className="mt-1 list-disc pl-5">
                {notice.items.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            ) : null}
          </div>
        )}
      </div>

      {highlight && q.isSuccess && !highlightFound && <p className="rounded-xl bg-canvas px-3 py-2 text-sm text-muted">The changed item isn't in this week's schedule any more. It may have been cancelled or moved further ahead.</p>}

      <Card title={`Today, ${fmtDay(today)}`} actions={<Button size="sm" variant="secondary" onClick={onOpenFull}>{canWrite ? "Edit in the calendar" : "Open today's view"}</Button>}>
        {todays.length === 0 ? (
          <p className="text-sm text-muted">Nothing is scheduled today.</p>
        ) : (
          <ul className="divide-y divide-line">
            {todays.map((t) => (
              <TaskLine key={t.id} t={t} canDo={canDo} busy={pending} onToggle={toggle} highlighted={t.id === highlight} />
            ))}
          </ul>
        )}
        {canDo && todays.some((t) => t.medication) && <p className="mt-2 text-xs text-muted">Doses are recorded from today's view, so the dose and the time are checked against the instructions.</p>}
      </Card>

      {proposals.length > 0 && (
        <Card title={canWrite ? "Waiting for your approval" : "Suggested changes waiting for a parent"}>
          {canWrite ? (
            <ul className="space-y-3">
              {proposals.map((p) => (
                <ProposalItem key={p.id} p={p} run={run} busy={pending} onNotice={setNotice} onOpen={() => undefined} />
              ))}
            </ul>
          ) : (
            <ul className="space-y-1 text-sm">
              {proposals.map((p) => (
                <li key={p.id}>{p.summary?.[0] ?? p.reason ?? "A schedule change"}</li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {canPropose && !canWrite && <SuggestChange tasks={tasks.filter((t) => t.status === "scheduled" && t.draggable && !t.medication)} run={run} busy={pending} onNotice={setNotice} />}

      <Card title="This week">
        {tasks.length === 0 ? (
          <EmptyState title="Nothing scheduled this week" />
        ) : (
          <div className="space-y-2">
            {[...byDay.entries()].slice(1).map(([day, list]) => (
              <details key={day} className="group rounded-lg border border-line" open={list.some((t) => t.id === highlight) || undefined}>
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 focus-visible:outline-2 focus-visible:outline-primary">
                  <span className="font-medium">{fmtDay(day)}</span>
                  <span className="text-sm text-muted">{list.length ? `${list.length} item${list.length === 1 ? "" : "s"}` : "Free"}</span>
                </summary>
                {list.length > 0 && (
                  <ul className="divide-y divide-line border-t border-line px-1">
                    {list.map((t) => (
                      <TaskLine key={t.id} t={t} canDo={false} busy={pending} onToggle={toggle} highlighted={t.id === highlight} />
                    ))}
                  </ul>
                )}
              </details>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function TaskLine({ t, canDo, busy, onToggle, highlighted = false }: { t: ScheduleTask; canDo: boolean; busy: boolean; onToggle: (t: ScheduleTask) => void; highlighted?: boolean }) {
  const done = t.status === "completed";
  const missed = t.status === "missed";
  const tickable = canDo && !t.medication && (t.status === "scheduled" || done);
  // A missed task can still be marked done (a late check-off); medicine is recorded from the full schedule.
  const lateDone = canDo && !t.medication && missed;
  return (
    <li
      id={`task-${t.id}`}
      tabIndex={highlighted ? -1 : undefined}
      aria-current={highlighted ? "true" : undefined}
      className={cx(
        "flex flex-wrap items-center gap-3 px-2 py-2.5 focus-visible:outline-2 focus-visible:outline-primary",
        missed && "rounded-lg border border-dashed border-danger bg-danger-soft",
        highlighted && "rounded-lg bg-accent-soft ring-2 ring-accent",
      )}
    >
      <span aria-hidden className="h-8 w-1 shrink-0 rounded-full" style={{ background: catColor(t.category) }} />
      <div className="min-w-0 flex-1">
        <p className={cx("font-medium", done && "text-muted line-through")}>
          {t.medication && <Pill size={14} className="mr-1 inline text-danger" aria-label="Medication" />}
          {t.title}
          {highlighted && <span className="ml-2 text-sm font-normal text-warn">Just changed</span>}
        </p>
        <p className="text-sm text-muted">
          {fmtRange(t)}
          {t.overdue && t.status === "scheduled" ? " · overdue" : ""}
          {missed && notCheckedOff(t) ? (t.medication ? " · no status recorded" : " · wasn't checked off") : ""}
        </p>
      </div>
      {missed && (
        <Badge tone="danger">
          <AlertTriangle size={12} aria-hidden /> Missed
        </Badge>
      )}
      {lateDone && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => onToggle(t)} aria-label={`Mark "${t.title}" done`}>
          <Check size={14} aria-hidden /> Mark done
        </Button>
      )}
      {DONE_STATUS[t.status] && !tickable && !missed && <Badge tone={done ? "ok" : "neutral"}>{DONE_STATUS[t.status]}</Badge>}
      {tickable && (
        <button
          type="button"
          disabled={busy}
          onClick={() => onToggle(t)}
          aria-pressed={done}
          aria-label={done ? `Mark "${t.title}" not done` : `Mark "${t.title}" done`}
          className={cx(
            "grid h-11 w-11 shrink-0 place-items-center rounded-full border-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50",
            done ? "border-ok bg-ok text-white" : "border-line text-transparent hover:border-ok hover:text-ok",
          )}
        >
          <Check size={20} aria-hidden />
        </button>
      )}
    </li>
  );
}

type Run = ReturnType<typeof useScheduleAction>["run"];

/** Suggest a new time for one item. Nothing changes until a parent approves it. */
function SuggestChange({ tasks, run, busy, onNotice }: { tasks: ScheduleTask[]; run: Run; busy: boolean; onNotice: (n: Notice | null) => void }) {
  const [taskId, setTaskId] = useState("");
  const [time, setTime] = useState("");
  const [why, setWhy] = useState("");
  const task = tasks.find((t) => t.id === taskId);
  if (!tasks.length) return null;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task || !time) return;
    const r = await run("propose_schedule_changes", {
      request_summary: why.trim().length >= 3 ? why.trim() : `Move ${task.title}`,
      operations: [{ op: "move", task_id: task.id, start_at: time }],
    }).catch(() => null);
    if (r) {
      onNotice({ tone: "ok", title: `Suggested: "${task.title}" at a new time. A parent will approve or decline it.` });
      setTaskId("");
      setTime("");
      setWhy("");
    }
  };
  return (
    <Card title={<span className="inline-flex items-center gap-2"><CalendarClock size={17} aria-hidden /> Suggest a change</span>}>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium sm:col-span-2">
          Which item
          <select required value={taskId} onChange={(e) => { setTaskId(e.target.value); const t = tasks.find((x) => x.id === e.target.value); if (t) setTime(t.start_at); }} className="mt-1 block min-h-11 w-full rounded-lg border border-line bg-surface px-3">
            <option value="">Choose…</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {fmtDay(t.start_at.slice(0, 10))} {fmtRange(t)} · {t.title}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium">
          New start
          <input type="datetime-local" required value={time} onChange={(e) => setTime(e.target.value)} className="mt-1 block min-h-11 w-full rounded-lg border border-line bg-surface px-3" />
        </label>
        <label className="text-sm font-medium">
          Why (optional)
          <input type="text" maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Swimming ran late" className="mt-1 block min-h-11 w-full rounded-lg border border-line bg-surface px-3" />
        </label>
        <div className="sm:col-span-2">
          <Button type="submit" disabled={busy || !task || !time}>Send suggestion</Button>
          <p className="mt-2 text-xs text-muted">Nothing changes until a parent approves it. Times written in the records (medicines, appointments) can't be moved.</p>
        </div>
      </form>
    </Card>
  );
}
