// Category colors (keep in sync with server/scheduling/categories.js and --color-cat-* in index.css)
// and wall-clock time helpers. Times are the patient's local wall clock: 'YYYY-MM-DDTHH:MM'.
import type { Category, ScheduleTask } from "./types";

export const CATEGORY_META: Record<Category, { label: string; color: string }> = {
  medication: { label: "Medication", color: "var(--color-cat-medication, #b3261e)" },
  therapy: { label: "Therapy & exercises", color: "var(--color-cat-therapy, #6a4bb3)" },
  appointment: { label: "Appointment", color: "var(--color-cat-appointment, #1f5fa8)" },
  meal: { label: "Meal", color: "var(--color-cat-meal, #c9773a)" },
  personal_care: { label: "Personal care", color: "var(--color-cat-personal-care, #2f7d6d)" },
  household: { label: "Household", color: "var(--color-cat-household, #6b7280)" },
  errand: { label: "Errand", color: "var(--color-cat-errand, #7c5e2a)" },
  monitoring: { label: "Monitoring", color: "var(--color-cat-monitoring, #a3366b)" },
  recreation: { label: "Recreation", color: "var(--color-cat-recreation, #5b7a1f)" },
  companionship: { label: "Companionship", color: "var(--color-cat-companionship, #4d7c8a)" },
  break: { label: "Caregiver break", color: "var(--color-cat-break, #9ca3af)" },
  other: { label: "Other", color: "var(--color-cat-other, #475569)" },
};

/** Categories a caregiver may add from the schedule (clinical tasks come only from records). */
export const CREATABLE: Category[] = ["meal", "personal_care", "household", "errand", "recreation", "companionship", "break", "other"];

export const catColor = (c: string) => CATEGORY_META[c as Category]?.color ?? CATEGORY_META.other.color;

const pad = (n: number) => String(n).padStart(2, "0");

/** Current wall-clock time in a timezone. */
// The server may run a labelled sample clock for demos; the app's "now" follows it.
let clockOffset = 0;
export const setClockOffset = (ms: number) => {
  clockOffset = Number.isFinite(ms) ? ms : 0;
};
export const appNow = () => new Date(Date.now() + clockOffset);
export const isSampleClock = () => clockOffset !== 0;
/** A real timestamp (ms) on the app clock: shifted the same way as appNow(). */
export const onAppClock = (ms: number) => new Date(ms + clockOffset);

export function zonedNow(timeZone: string, at = appNow()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, time: `${parts.hour}:${parts.minute}`, local: `${date}T${parts.hour}:${parts.minute}` };
}

export function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const dayOfWeek = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const mondayOf = (date: string) => addDays(date, -((dayOfWeek(date) + 6) % 7));
export const nextMonday = (date: string) => addDays(mondayOf(date), 7);

/** Browser-local Date (as FullCalendar uses with timeZone 'local') -> wall-clock string. */
export const toLocalString = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
/** Wall-clock string -> browser-local Date with the same wall-clock reading. */
export const fromLocalString = (s: string) => new Date(`${s}:00`);

/** Missed because nobody checked it off in time (server/scheduling/auto-missed.js): can still be marked done. */
export const notCheckedOff = (t: ScheduleTask) => t.status === "missed" && (t.status_reason === "not checked off" || t.status_reason === "no status recorded");

export const minutesBetween = (a: string, b: string) => Math.round((fromLocalString(b).getTime() - fromLocalString(a).getTime()) / 60000);

export function fmtTime(local: string | null | undefined) {
  if (!local) return "";
  return fromLocalString(local).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
export function fmtDay(date: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}
export function fmtDateTime(local: string) {
  return `${fmtDay(local.slice(0, 10))}, ${fmtTime(local)}`;
}
export const fmtRange = (t: Pick<ScheduleTask, "start_at" | "end_at">) => `${fmtTime(t.start_at)}–${fmtTime(t.end_at)}`;

export function constraintLabel(t: Pick<ScheduleTask, "constraint_type" | "medication">) {
  if (t.constraint_type === "hard") return "Documented time";
  if (t.constraint_type === "soft") return "Preferred time";
  if (t.constraint_type === "flexible") return "Flexible";
  return "As needed";
}

/** Medication statuses this caregiver may record (server enforces the same rule). */
export function medicationStatuses(role: string) {
  const base = ["reminder_given", "taken", "refused", "missed", "unavailable"];
  if (role === "administer") return ["administered", "assisted", ...base];
  if (role === "assist") return ["assisted", ...base];
  return base;
}
export const MED_STATUS_LABEL: Record<string, string> = {
  reminder_given: "Reminder given",
  taken: "Taken",
  assisted: "Taken with my assistance",
  administered: "Administered",
  refused: "Refused",
  missed: "Missed",
  unavailable: "Medication unavailable",
};

export const errorItems = (e: unknown): string[] => {
  const d = (e as { details?: { violations?: { message: string }[]; warnings?: { message: string }[] } })?.details;
  return [...(d?.violations ?? []).map((v) => v.message)];
};
