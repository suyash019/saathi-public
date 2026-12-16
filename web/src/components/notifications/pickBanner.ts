// Which notification the family banner shows (the family layout has no bell). An urgent escalation
// (a helper reached for the family after a safety refusal) always comes first; then medication reminders
// and the newest other routine alert. Read items are never shown.
// Kept free of React so it can be tested on its own.

export type BannerNote = { id: string; kind: string; severity?: string | null; read_at?: string | null };

export const BANNER_KINDS = new Set(["escalation", "nudge", "medication_reminder", "appointment_reminder", "task_reminder", "overdue_task"]);

/**
 * What the banner fetches: unread escalations on their own (so newer routine items can never push one
 * off the list), and the newest unread items of any kind.
 */
export function bannerQueries(patientId: string): { escalations: string; recent: string } {
  const p = encodeURIComponent(patientId);
  return {
    escalations: `/api/notifications?patient_id=${p}&banner=1&unread=1&kind=escalation&limit=5`,
    recent: `/api/notifications?patient_id=${p}&banner=1&unread=1&limit=50`,
  };
}

export function pickBanner<T extends BannerNote>(list: T[] | null | undefined): T | null {
  const unread = (list ?? []).filter((n) => BANNER_KINDS.has(n.kind) && !n.read_at);
  return unread.find((n) => n.kind === "escalation" || n.severity === "urgent")
    ?? unread.find((n) => n.kind === "medication_reminder")
    ?? unread.find((n) => n.kind !== "overdue_task")
    ?? unread[0] ?? null;
}
