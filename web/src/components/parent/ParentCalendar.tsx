import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { ArrowRight, CalendarDays, ChevronLeft, ChevronRight, HeartHandshake, Plus, X } from "lucide-react";
import { useActivePatient, useCareMode } from "../../lib/session";
import { firstName } from "../../lib/words";
import { ErrorNote, Spinner } from "../ui";
import { addDays, catColor, fmtDay, fmtTime, zonedNow } from "../schedule/helpers";
import { useScheduleAction, useScheduleRange } from "../schedule/hooks";
import { useShift } from "../schedule/ShiftCard";
import type { Notice, ScheduleTask } from "../schedule/types";
import TaskDrawer from "../schedule/TaskDrawer";
import { CompanionMark } from "../Brand";
import { openAssistant } from "../assistant/AssistantWidget";
import { NoticeBar, useMissedNotice } from "../../pages/SchedulePage";
import { AgendaItem } from "./AgendaItem";
import { planDeadlines } from "../schedule/SwipeTask";
import { EventForm, ParentDialog } from "./ParentActions";
import "./parent.css";
import "./calendar.css";

// Work in the child's local calendar. UTC below is only used for arithmetic on date strings.
const first = (date: string) => date.slice(0, 7) + "-01";
function offsetMonth(date: string, offset: number) {
  const d = new Date(first(date) + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + offset);
  return d.toISOString().slice(0, 10);
}
function validDate(s: string | null): s is string {
  return !!s && /^(19|20|21)\d\d-\d\d-\d\d$/.test(s) && !isNaN(Date.parse(s)) && addDays(s, 0) === s;
}
const label = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { ...options, timeZone: "UTC" });

export default function ParentCalendar() {
  const patient = useActivePatient();
  if (useCareMode() !== "parent") return <Navigate to="/" replace/>;
  return <Calendar key={patient.id}/>;
}

function Calendar() {
  const patient = useActivePatient();
  const pid = patient.id;
  const [params, setParams] = useSearchParams();
  const [now, setNow] = useState(() => zonedNow(patient.timezone));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(zonedNow(patient.timezone)), 30000);
    return () => clearInterval(timer);
  }, [patient.timezone]);
  const today = now.date;
  const requested = params.get("date");
  const day = validDate(requested) ? requested : today;
  const start = first(day);
  const end = addDays(offsetMonth(day, 1), -1);
  // The extra week lets the shortcut cross a month boundary within get_schedule's 42-day limit.
  const q = useScheduleRange(pid, start, addDays(end, 7));
  const shift = useShift(pid, day);
  const [adding, setAdding] = useState(false);
  const [id, setId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  const { run, pending } = useScheduleAction(pid, setNotice);
  const onMissed = useMissedNotice(run, setNotice);
  const closeTask = useCallback(() => setId(null), []);
  const grid = useRef<HTMLDivElement>(null);
  const focusDay = useRef(false);
  useEffect(() => {
    if (focusDay.current) grid.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    focusDay.current = false;
  }, [day]);

  function select(date: string, keyboard = false) {
    if (!validDate(date)) return;
    focusDay.current = keyboard && date !== day;
    setParams(date === today ? {} : { date }, { replace: true, preventScrollReset: true });
    setShowEarlier(false);
    setNotice(null);
    setId(null);
  }
  function moveMonth(offset: number, keyboard = false) {
    const target = offsetMonth(day, offset);
    const last = addDays(offsetMonth(target, 1), -1);
    const date = target.slice(0, 8) + day.slice(8);
    select(date > last ? last : date, keyboard);
  }
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) select(addDays(day, step[e.key]), true);
    else if (e.key === "PageUp" || e.key === "PageDown") moveMonth(e.key === "PageUp" ? -1 : 1, true);
    else return;
    e.preventDefault();
  }

  const loading = q.isLoading || q.isPlaceholderData;
  const data = loading || q.isError ? undefined : q.data;
  const byDay = new Map<string, ScheduleTask[]>();
  const byId = new Map<string, ScheduleTask>();
  for (const task of data?.tasks ?? []) {
    if (task.status === "cancelled") continue;
    const until = task.actual_end || task.end_at;
    for (let date = task.start_at.slice(0, 10); date <= end && date + "T00:00" < until; date = addDays(date, 1)) {
      if (!byDay.has(date)) byDay.set(date, []);
      byDay.get(date)!.push(task);
    }
    byId.set(task.id, task);
  }
  const tasks = byDay.get(day) ?? [];
  const due = planDeadlines(tasks, shift.isError ? undefined : shift.data);
  const at = (t: ScheduleTask) => due.get(t.id) || t.start_at;
  const remaining = tasks.filter(t => t.status === "scheduled" && ((t.actual_end || t.end_at) > now.local || at(t) >= now.local))
    .sort((a, b) => at(a).localeCompare(at(b)));
  const filter = day === today && remaining.length > 0 && remaining.length < tasks.length;
  const upcomingOnly = filter && !showEarlier;
  const visible = upcomingOnly ? remaining : tasks;
  const later = [...byId.values()].filter(t => t.start_at.slice(0, 10) > day && t.status === "scheduled")
    .sort((a,b) => a.start_at.localeCompare(b.start_at))[0];
  const dates = Array.from({ length: Number(end.slice(8)) }, (_, i) => addDays(start, i));
  const heading = day === today ? "Today" : day === addDays(today, 1) ? "Tomorrow" :
    day === addDays(today, -1) ? "Yesterday" : label(day, { weekday: "long" });
  const arrows = (unit: "day" | "month") => <div className="pc-arrows">
    {[-1, 1].map(delta => <button key={delta} aria-label={`${delta < 0 ? "Previous" : "Next"} ${unit}`}
      onClick={() => unit === "day" ? select(addDays(day, delta)) : moveMonth(delta)}>
      {delta < 0 ? <ChevronLeft size={18}/> : <ChevronRight size={18}/>}
    </button>)}
  </div>;

  return <div className="parent-day">
    {notice && <NoticeBar notice={notice} onClose={() => setNotice(null)}/>}
    <section className="pc-shell">
      <header className="pc-header">
        <h1>{firstName(patient)}’s calendar</h1>
        <div className="pc-actions">
          <button className="pc-add" onClick={() => setAdding(true)}><Plus size={18}/>Add event</button>
        </div>
        <button className="pc-close" aria-label="Ask Saathi about the calendar" title="Ask Saathi" onClick={() => openAssistant()}><CompanionMark className="w-8" /></button>
        <Link className="pc-close" aria-label="Back to Today" to="/prepare"><X size={20}/></Link>
      </header>
      <div className="pc-body">
        <aside className="pc-month" aria-label="Month">
          <div className="pd-between">
            <h2 aria-live="polite">{label(start, { month: "long", year: "numeric" })}</h2>
            <div className="pc-month-nav"><button className="pc-today" onClick={() => select(today)}>Today</button>{arrows("month")}</div>
          </div>
          <div className="pc-grid" ref={grid} onKeyDown={onKey} role="group" aria-label="Choose a date. Arrow keys move by day or week. Page Up and Page Down change month.">
            {["Mo","Tu","We","Th","Fr","Sa","Su"].map(d => <span key={d} aria-hidden>{d}</span>)}
            {dates.map(date => {
              const entries = byDay.get(date) || [];
              const count = entries.length;
              const name = label(date, { dateStyle: "full" });
              return <button key={date} onClick={() => select(date)} aria-pressed={day === date} tabIndex={day === date ? 0 : -1}
                aria-current={today === date ? "date" : undefined} aria-label={loading || q.isError ? name : `${name}, ${count} ${count === 1 ? "item" : "items"}`}
                style={date === start ? { gridColumnStart: (new Date(start).getUTCDay() + 6) % 7 + 1 } : undefined}>
                {Number(date.slice(8))}
                <span className="pc-dots" aria-hidden>{entries.slice(0, 4).map(t => <i key={t.id} style={{ backgroundColor: catColor(t.category) }}/>)}</span>
              </button>;
            })}
          </div>
          <p className="pc-key"><span className="pc-dots" aria-hidden>{["therapy","recreation","meal"].map(c => <i key={c} style={{ backgroundColor: catColor(c) }}/>)}</span>Dots show calendar items</p>
          {later && <button className="pc-jump" onClick={() => select(later.start_at.slice(0,10))}>
            <span><small>Next on {fmtDay(later.start_at.slice(0,10))}</small><strong>{later.title} · {fmtTime(later.start_at)}</strong></span><ArrowRight size={18}/>
          </button>}
        </aside>
        <section className="pc-agenda" aria-label="Day agenda">
          <div className="pd-between">
            <div aria-live="polite"><p className="pd-date">{label(day, { month: "long", day: "numeric", year: "numeric" })}</p>
              <div className="pd-heading"><h2>{heading}</h2>{data && <span>{visible.length} {upcomingOnly ? "upcoming" : visible.length === 1 ? "item" : "items"}</span>}</div>
            </div>
            {arrows("day")}
          </div>
          {loading ? <Spinner label="Loading calendar"/> : q.isError ? <><ErrorNote error={q.error}/><button className="pd-link" onClick={() => void q.refetch()}>Retry</button></> :
            tasks.length ? <>
              {filter && <button className="pd-link pc-earlier" onClick={() => setShowEarlier(!showEarlier)}>{showEarlier ? "Show upcoming" : `Show all ${tasks.length} items`}</button>}
              {shift.isError && <p role="status">Showing scheduled times. Deadlines couldn’t be checked.</p>}
              <ol>{visible.map(t => <AgendaItem key={t.id} task={t} day={day} deadline={due.get(t.id)} next={day === today && remaining[0]?.id === t.id} now={now.local} all={!upcomingOnly} onOpen={setId}/>)}</ol>
            </> : <div className="pc-empty"><CalendarDays size={34}/><h3>No events on the calendar</h3>
              {day >= today && <button className="pd-link" onClick={() => setAdding(true)}>Add an event for this day <ArrowRight size={16}/></button>}</div>}
          {!!data?.pending_proposals.length && <Link id="card-pending" className="pd-link" to="/prepare">Review pending changes on Today <ArrowRight size={16}/></Link>}
          <Link to="/family" className="pc-family"><HeartHandshake size={18}/>{shift.data?.window ? `Duty hours · ${fmtTime(shift.data.window.start)}–${fmtTime(shift.data.window.end)} · Check access` : "Coverage unconfirmed · Family & access"} <ChevronRight size={16}/></Link>
        </section>
      </div>
      <footer className="pc-footer"><span>Times shown in {patient.timezone.replaceAll("_", " ")}</span>
        <Link to={`/children/${pid}?tab=schedule`}>Week view <ArrowRight size={15}/></Link>
      </footer>
    </section>
    {adding && <ParentDialog title="Add an event" close={() => setAdding(false)}>
      <EventForm pid={pid} today={today} initialDate={day < today ? today : day} onSaved={(title, date) => { setAdding(false); select(date); setNotice({ tone: "ok", title }); }}/>
    </ParentDialog>}
    <TaskDrawer task={id ? byId.get(id) ?? null : null} tasksById={byId} medicationRole={data?.medication_role ?? "reminder"}
      run={run} busy={pending} onClose={closeTask} onMissed={onMissed} onNotice={setNotice} onOpen={setId}/>
  </div>;
}
