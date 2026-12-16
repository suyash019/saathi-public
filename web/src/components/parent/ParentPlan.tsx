import { useCallback, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowUpRight, Bell, ChevronDown, ChevronRight, Clock3, Plus } from "lucide-react";
import { useScheduleAction, useScheduleRange } from "../schedule/hooks";
import { fmtTime, zonedNow } from "../schedule/helpers";
import type { Shift } from "../schedule/ShiftCard";
import type { Notice, ScheduleTask } from "../schedule/types";
import { ProposalItem } from "../schedule/TodayPanel";
import { planDeadlines } from "../schedule/SwipeTask";
import TaskDrawer from "../schedule/TaskDrawer";
import { ErrorNote, Spinner } from "../ui";
import { NoticeBar, useMissedNotice } from "../../pages/SchedulePage";
import { EventForm, ParentDialog } from "./ParentActions";
import { AgendaItem, detail } from "./AgendaItem";

type Props = { pid: string; now: ReturnType<typeof zonedNow>; shift?: Shift; family: ReactNode };

export default function ParentPlan({ pid, now, shift, family }: Props) {
  const day = useScheduleRange(pid, now.date, now.date);
  const [openId, open] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const closeTask = useCallback(() => open(null), []);
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const { run, pending } = useScheduleAction(pid, setNotice);
  const onMissed = useMissedNotice(run, setNotice);
  const data = day.isError ? undefined : day.data;
  const tasks = (data?.tasks ?? []).filter(t => t.status !== "cancelled");
  const byId = new Map(tasks.map(t => [t.id, t]));
  const deadlines = planDeadlines(tasks, shift);
  const time = (t: ScheduleTask) => deadlines.get(t.id) ?? t.start_at;
  const today = tasks.filter(t => t.status === "completed" || (t.status === "scheduled" && ((t.actual_end || t.end_at) > now.local || time(t) >= now.local)))
    .sort((a, b) => time(a).localeCompare(time(b)));
  const next = today.find(t => t.status === "scheduled");
  const visible = all ? tasks : today;
  const openDeadlines = tasks.filter(t => (t.status === "scheduled" || t.status === "missed") && deadlines.has(t.id)).sort((a, b) => time(a).localeCompare(time(b)));
  const unresolved = tasks.filter(t => t.status === "blocked" || (t.overdue && !deadlines.has(t.id)) || t.medication_report?.status === "reminder_given");
  const proposals = data?.pending_proposals ?? [];
  return <>
    {notice && <NoticeBar notice={notice} onClose={() => setNotice(null)} />}
    <div className="pd-columns">
      <section className="pd-card pd-plan" aria-label="Today’s plan">
        <div className="pd-between"><h2>Today’s plan</h2><Link className="pd-link" to="/calendar">Full calendar <ArrowUpRight size={16}/></Link></div>
        {day.isError ? <ErrorNote error={day.error}/> : day.isLoading ? <Spinner label="Loading the schedule"/> :
          visible.length === 0 ? <p className="pd-empty">{tasks.length ? "No upcoming events today." : "Nothing scheduled for today."}</p> :
          <ol>{visible.map(t => <AgendaItem key={t.id} task={t} deadline={deadlines.get(t.id)} next={t.id === next?.id} now={now.local} all={all} onOpen={open} controls={{ run, busy: pending }} />)}</ol>}
        <div className="pd-between pd-footer">
          <button className="pd-link" onClick={() => setAdding(true)}><Plus size={17}/>Add event</button>
          {tasks.length > today.length && <button className="pd-link" onClick={() => setAll(!all)}>{all ? "Show upcoming" : `All day (${tasks.length})`}</button>}
        </div>
      </section>
      <div className="pd-aside">
        <section className="pd-card pd-attention" id="card-pending">
          <h2><Bell size={19} aria-hidden/>Needs your attention</h2>
          {!!proposals.length && <><p className="pd-caption">Pending approval · Calendar unchanged</p><ul className="space-y-2">{proposals.map(p =>
            <ProposalItem key={p.id} p={p} run={run} busy={pending} onNotice={setNotice} onOpen={id => open(id)}/>
          )}</ul></>}
          {openDeadlines.map(t => {
            // The display clock can advance before the next schedule refresh.
            const passed = time(t) < now.local || t.status === "missed";
            return <button key={t.id} className="pd-alert" onClick={() => open(t.id)}>
              <strong><Clock3 size={18}/>{passed ? "Deadline passed" : "Due by"} {fmtTime(time(t))}</strong>
              <span>{t.title}</span><small>{passed ? "No completion recorded" : t.deadline_tight ? detail(t) : "Check details"} <ChevronRight size={15}/></small>
            </button>;
          })}
          {unresolved.length > 0 && <details className="pd-unresolved"><summary>{unresolved.length} {unresolved.length === 1 ? "item needs" : "items need"} follow-up<ChevronDown size={16} aria-hidden/></summary>
            {unresolved.map(t => <button key={t.id} onClick={() => open(t.id)}>{t.title}<small>{detail(t)}</small></button>)}
          </details>}
          {day.isLoading ? <Spinner label="Checking for changes"/> : !data || !shift ? <p className="pd-caption">Couldn’t check all updates yet. Review the schedule.</p> :
            !proposals.length && !openDeadlines.length && !unresolved.length && <p className="pd-caption">No pending schedule changes or outstanding deadlines.</p>}
        </section>
        {family}
      </div>
    </div>
    {adding && <ParentDialog title="Add an event" close={() => setAdding(false)}>
      <EventForm pid={pid} today={now.date} onSaved={title => { setAdding(false); setNotice({ tone: "ok", title }); }}/>
    </ParentDialog>}
    <TaskDrawer task={openId ? byId.get(openId) ?? null : null} tasksById={byId} medicationRole={data?.medication_role ?? "reminder"}
      run={run} busy={pending} onClose={closeTask} onMissed={onMissed} onNotice={setNotice} onOpen={open} />
  </>;
}
