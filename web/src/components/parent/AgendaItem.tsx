import { AlertTriangle, ChevronRight } from "lucide-react";
import type { CSSProperties } from "react";
import { catColor, fmtTime, MED_STATUS_LABEL } from "../schedule/helpers";
import type { ScheduleTask } from "../schedule/types";
import SwipeTask, { type TaskControls } from "../schedule/SwipeTask";
import { EventIcon } from "./EventIcon";

export function detail(t: ScheduleTask) {
  if (t.medication_report) return t.medication_report.label || MED_STATUS_LABEL[t.medication_report.status];
  if (t.status === "missed") {
    const reason = t.medication ? "Missed · No status recorded"
      : t.deadline_at ? "Deadline passed · No completion recorded"
      : t.status_reason === "not checked off" ? "Missed · Not checked off" : "Missed";
    return <span className="swipe-missed"><AlertTriangle size={13} aria-hidden />{reason}</span>;
  }
  if (t.deadline_at && t.overdue) return "Deadline passed · No completion recorded";
  if (t.deadline_tight) return `Less than ${t.duration_minutes} min left · May not fit`;
  if (t.status !== "scheduled") return t.status.replaceAll("_", " ");
  if (t.medication) return t.overdue ? "No report · Intake unconfirmed" : "Scheduled · No report yet";
  if (t.overdue) return "No completion recorded";
  return `${t.category_label} · ${t.duration_minutes} min`;
}

type Props = {
  task: ScheduleTask;
  deadline?: string;
  controls?: Pick<TaskControls, "run" | "busy">;
  next: boolean;
  now: string;
  day?: string;
  all: boolean;
  onOpen: (id: string) => void;
};

export function AgendaItem({ task: t, deadline, next, now, day = now.slice(0, 10), all, onOpen, controls }: Props) {
  const label = t.status === "completed" ? "" : deadline ? "Deadline" : next ? (t.start_at <= now ? "Now" : "Up next") : "";
  const carryover = t.start_at.slice(0, 10) < day;
  const at = carryover ? t.actual_end || t.end_at : all || !deadline ? t.start_at : deadline;
  const description = deadline && t.status === "scheduled" && deadline < now
    ? "Deadline passed · No completion recorded"
    : deadline && t.status === "scheduled" && !t.deadline_tight && !t.overdue ? "No completion recorded" : detail(t);
  const event = <button className="pd-event" onClick={() => onOpen(t.id)}>
    <time dateTime={at}>{carryover ? <span>Until </span> : deadline && !all && <span>By </span>}{fmtTime(at)}</time>
    <span style={{ "--event-color": catColor(t.category) } as CSSProperties} className={`pd-entry${next ? " is-next" : ""}`}>
      <EventIcon title={t.title} category={t.category}/>
      <span className="pd-description"><strong>{t.title}</strong><small>
        {carryover && `Started at ${fmtTime(t.start_at)} the previous day · `}
        {deadline && all && `By ${fmtTime(deadline)} · `}{description}
      </small></span>
      {label && <span className={deadline ? "pd-tag due" : "pd-tag"}>{label}</span>}
      <ChevronRight aria-hidden size={16}/>
    </span>
  </button>;
  return controls ? <SwipeTask task={t} onOpen={onOpen} {...controls}>{event}</SwipeTask> : <li>{event}</li>;
}
