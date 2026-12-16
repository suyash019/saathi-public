// Shared notification types and helpers (bell, notifications page, settings).
import type { ReactNode } from "react";
import { AlertOctagon, AlertTriangle, Bell, CalendarClock, ClipboardList, Info, Pill, RefreshCw, Sunrise } from "lucide-react";
import { cx } from "../ui";

export type AppNotification = {
  id: string;
  caregiver_id: string;
  patient_id: string | null;
  patient_name?: string | null;
  patient_preferred_name?: string | null;
  kind: string;
  title: string;
  body: string | null;
  severity: "info" | "warning" | "urgent";
  related_table: string | null;
  related_id: string | null;
  /** Delivery per channel: always in-app; family schedule-change alerts also list push and email. */
  channels: { in_app: boolean; push?: { status: string; reason?: string }; email?: { status: string; reason?: string } } | null;
  created_at: string;
  read_at: string | null;
};

export type Briefing = {
  id: string;
  kind: "morning" | "evening";
  for_date: string;
  content_md: string;
  generated_by: string;
  uses_template: boolean;
  created_at: string;
  fresh: boolean;
  summary: { tasks: number | null; completed: number | null; discrepancies: number } | null;
};

export const KIND_LABELS: Record<string, string> = {
  medication_reminder: "Medication reminder",
  appointment_reminder: "Appointment reminder",
  task_reminder: "Task reminder",
  overdue_task: "No status recorded",
  refill_needed: "Refill",
  discrepancy: "Discrepancy",
  schedule_conflict: "Schedule conflict",
  briefing: "Briefing",
  nudge: "Heads-up",
  escalation: "Asked for help",
  integration: "Integration",
  medication_prn_limit: "Medication limit",
  general: "Other",
};

export const NOTIFICATION_KEYS = {
  summary: ["notifications", "summary"] as const,
  all: ["notifications"] as const,
};

export function KindIcon({ kind, severity, size = 16 }: { kind: string; severity: AppNotification["severity"]; size?: number }) {
  const tone = severity === "urgent" ? "text-danger" : severity === "warning" ? "text-warn" : "text-primary";
  const Icon =
    severity === "urgent"
      ? AlertOctagon
      : kind.startsWith("medication") || kind === "refill_needed"
        ? Pill
        : kind === "appointment_reminder" || kind === "schedule_conflict" || kind === "task_reminder"
          ? CalendarClock
          : kind === "overdue_task"
            ? ClipboardList
            : kind === "discrepancy"
              ? AlertTriangle
              : kind === "briefing"
                ? Sunrise
                : kind === "integration"
                  ? RefreshCw
                  : kind === "general"
                    ? Info
                    : Bell;
  return <Icon size={size} aria-hidden className={cx("shrink-0", tone)} />;
}

export function timeAgo(iso: string, now = Date.now()) {
  const diff = Math.round((now - new Date(iso).getTime()) / 1000);
  if (diff < 45) return "just now";
  if (diff < 3600) return `${Math.round(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)} h ago`;
  if (diff < 7 * 86400) return `${Math.round(diff / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
}

export function formatLocalTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

// ---------------------------------------------------------------- minimal markdown (no HTML injection)
function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|_(.+?)_/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(m[1] !== undefined ? <strong key={`${keyBase}-b${i++}`}>{m[1]}</strong> : <em key={`${keyBase}-i${i++}`}>{m[2]}</em>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Renders the briefing markdown subset (##, ###, bullets, bold, italics) as React elements. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (!list.length) return;
    const items = list;
    blocks.push(
      <ul key={`ul${blocks.length}`} className="ml-5 list-disc space-y-0.5">
        {items.map((li, j) => (
          <li key={j}>{inline(li, `li${blocks.length}-${j}`)}</li>
        ))}
      </ul>,
    );
    list = [];
  };
  text.split(/\r?\n/).forEach((raw, idx) => {
    const line = raw.trimEnd();
    if (/^\s*[-*] /.test(line)) {
      list.push(line.replace(/^\s*[-*] /, ""));
      return;
    }
    flush();
    if (!line.trim()) return;
    if (line.startsWith("### ")) blocks.push(<h4 key={idx} className="mt-3 text-sm font-semibold">{inline(line.slice(4), `h${idx}`)}</h4>);
    else if (line.startsWith("## ")) blocks.push(<h3 key={idx} className="text-base font-semibold">{inline(line.slice(3), `h${idx}`)}</h3>);
    else if (line.startsWith("# ")) blocks.push(<h3 key={idx} className="text-base font-semibold">{inline(line.slice(2), `h${idx}`)}</h3>);
    else blocks.push(<p key={idx} className="mt-1">{inline(line, `p${idx}`)}</p>);
  });
  flush();
  return <div className={cx("space-y-1 text-sm leading-relaxed", className)}>{blocks}</div>;
}
