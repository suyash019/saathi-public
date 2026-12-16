import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Check, Pill, Undo2 } from "lucide-react";
import { has } from "../../lib/family";
import { useActivePatient } from "../../lib/session";
import type { Shift } from "./ShiftCard";
import type { ScheduleTask } from "./types";
import "./swipe-task.css";

export type TaskControls = {
  run: (name: string, input: Record<string, unknown>) => Promise<unknown>;
  busy: boolean;
  onOpen: (id: string) => void;
};

// Prefer the schedule row even while the shift query is refreshing. Keep the
// deadline visible after a check-off or a missed window, without reopening it.
export function planDeadlines(tasks: ScheduleTask[], shift?: Shift) {
  const deadlines = new Map(shift?.deadlines.map(d => [d.id, d.by]));
  const window = shift?.window;
  for (const t of tasks) {
    if (t.deadline_at && ["scheduled", "completed", "missed"].includes(t.status)) {
      deadlines.set(t.id, t.deadline_at);
      continue;
    }
    if (t.status === "completed" && !t.medication && t.constraint_type !== "hard" && t.latest_end &&
        t.latest_end.slice(0, 10) === shift?.date && (!window || (t.start_at >= window.start && t.start_at < window.end))) {
      deadlines.set(t.id, t.latest_end);
    }
  }
  return deadlines;
}

const threshold = 64;
type Drag = { id: number; x: number; y: number; status: string; vertical: boolean };

export default function SwipeTask({ task, run, busy, onOpen, children, className = "" }:
  TaskControls & { task: ScheduleTask; children: ReactNode; className?: string }) {
  const patient = useActivePatient();
  const allowed = has(patient, "tasks.complete") && ["scheduled", "completed", "missed"].includes(task.status);
  const done = task.status === "completed";
  const medication = task.medication;
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const saving = useRef(false);
  const [offset, move] = useState(0);
  const hint = medication ? "Medication details" : done ? "Undo" : "Done";
  const Icon = medication ? Pill : done ? Undo2 : Check;

  async function activate() {
    if (!allowed || busy || saving.current) return;
    if (medication) return onOpen(task.id);
    saving.current = true;
    try {
      await run(done ? "uncomplete_task" : "complete_task", { task_id: task.id });
    } catch {
      // useScheduleAction shows the error and refreshes the authoritative status.
    } finally {
      saving.current = false;
    }
  }

  function start(e: PointerEvent) {
    if (!e.isPrimary || e.button !== 0) return;
    suppressClick.current = false;
    if (!allowed || busy) return;
    // Keep ordinary taps on their own button, even when they start on its icon.
    ((e.target as Element).closest("button") ?? e.currentTarget).setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, status: task.status, vertical: false };
  }

  function distance(e: PointerEvent) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return 0;
    const dx = e.clientX - d.x, dy = Math.abs(e.clientY - d.y);
    if (Math.max(Math.abs(dx), dy) < 8) return 0;
    suppressClick.current = true;
    if (dy >= Math.abs(dx)) d.vertical = true;
    return d.vertical ? 0 : dx;
  }

  function end(e: PointerEvent) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const commit = e.type === "pointerup" && d.status === task.status && Math.abs(distance(e)) >= threshold;
    drag.current = null;
    move(0);
    if (commit) void activate();
  }

  const missed = task.status === "missed";
  return <li className={`swipe-task${done ? " is-done" : ""}${missed ? " is-missed" : ""}${allowed ? " can-swipe" : ""}`}
    onPointerDown={start} onPointerMove={e => {
      if (drag.current?.id === e.pointerId) move(Math.max(-110, Math.min(110, distance(e))));
    }} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
    onClickCapture={e => {
      if (suppressClick.current && e.detail > 0) {
        e.preventDefault();
        e.stopPropagation();
      }
    }}>
    {offset !== 0 && <span aria-hidden className={`swipe-hint${Math.abs(offset) >= threshold ? " ready" : ""}`}
      style={{ width: Math.abs(offset), [offset > 0 ? "left" : "right"]: 0 }}>
      <Icon size={22}/>{medication ? "Details" : hint}
    </span>}
    <div className={`swipe-content ${className}`} style={offset ? { transform: `translateX(${offset}px)`, transition: "none" } : undefined}>
      {children}
      {allowed && <button type="button" className="swipe-check" disabled={busy}
        role={medication ? undefined : "checkbox"} aria-checked={medication ? undefined : done}
        aria-label={medication ? (task.medication_report ? `${task.title}: ${task.medication_report.label}` : `Record ${task.title}`)
          : `${task.title}: ${done ? "done, undo" : "mark done"}`}
        title={`${hint} · Tap or swipe`} onClick={activate}>
        {done ? <Check size={20} aria-hidden/> : medication ? <Pill size={18} aria-hidden/> : null}
      </button>}
    </div>
  </li>;
}
