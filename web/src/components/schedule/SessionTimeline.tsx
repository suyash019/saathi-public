import { useState } from "react";
import SwipeTask, { planDeadlines, type TaskControls } from "./SwipeTask";
import { fmtTime } from "./helpers";
import { EventIcon } from "../parent/EventIcon";
import { detail } from "../parent/AgendaItem";
import type { ScheduleTask } from "./types";
import type { Shift } from "./ShiftCard";

type Props = TaskControls & {
  tasks: ScheduleTask[];
  shift: Shift | undefined;
  nowLocal: string;
};

export function visitTasks(tasks: ScheduleTask[], shift?: Shift) {
  const window = shift?.window;
  return tasks.filter(t => t.category !== "break" && t.status !== "cancelled" &&
    (!window || (t.start_at >= window.start && t.start_at < window.end)));
}

export default function SessionTimeline({ tasks, shift, nowLocal, run, busy, onOpen }: Props) {
  const [all, showAll] = useState(false);
  const deadlines = planDeadlines(tasks, shift);
  const time = (t: ScheduleTask) => deadlines.get(t.id) ?? t.start_at;
  const rows = [...tasks].sort((a, b) => time(a).localeCompare(time(b)));
  const shown = rows.filter(t => t.status === "completed" || t.status === "blocked" ||
    (t.status === "missed" && t.deadline_at) || t.medication_report?.status === "reminder_given" ||
    t.status === "scheduled" && (t.deadline_at || time(t) >= nowLocal || (t.actual_end || t.end_at) > nowLocal || t.medication && !t.medication_report));
  const visible = all ? rows : shown;
  return <>
    {!visible.length && <p className="pd-empty">No more activities planned for this visit.</p>}
    <ol aria-label="Visit activities">
      {visible.map(t => {
        const due = deadlines.get(t.id);
        const current = !due && t.status === "scheduled" && t.start_at <= nowLocal && nowLocal < (t.actual_end || t.end_at);
        return <SwipeTask key={t.id} task={t} run={run} busy={busy} onOpen={onOpen} className="cc-row cc-task">
          <time dateTime={time(t)}>{due && "By "}{fmtTime(time(t))}</time>
          <button className="cc-task-link" onClick={() => onOpen(t.id)}>
            <EventIcon title={t.title} category={t.category}/>
            <span className="cc-copy"><strong>{t.title}</strong>
              <small>{current && "Now · "}{t.constraint_type === "hard" && "Fixed · "}{detail(t)}{t.actual_end && ` · Ended ${fmtTime(t.actual_end)}`}</small>
            </span>
          </button>
        </SwipeTask>;
      })}
    </ol>
    {rows.length > shown.length && <button className="pd-link" aria-expanded={all} onClick={() => showAll(!all)}>{all ? "Show upcoming" : `Earlier activities (${rows.length - shown.length})`}</button>}
  </>;
}
