// In-app notifications. Cross-module contract (docs/architecture/contracts.md):
//   notify({ db, caregiverId, patientId, kind, title, body, severity, dedupeKey, related })
//
// - Dedupe: dedupe_key is unique; the same event (same dedupeKey for the same caregiver) is
//   stored once.
// - Preferences: per-kind in-app switches, quiet hours (caregiver's timezone; they defer family
//   schedule-change pushes and emails, see family-changes.js), lead times, briefing times.
//   Urgent notifications are always stored in-app.
// - Web push and email go out only for family schedule-change alerts (server/notifications/family-changes.js).
import { createHash } from "node:crypto";
import { z } from "zod";
import { plain, plainAll } from "../db/connection.js";
import { newId, nowIso, parseJson, toJson, localNow, addMinutesLocal, badRequest, notFound } from "../lib/util.js";
import { membershipRow, permissionsForRow } from "../family/permissions.js";

// ---------------------------------------------------------------- kinds and preferences
/** Notification kinds with their default in-app switch. Unknown kinds use `general`. */
export const KINDS = {
  medication_reminder: { label: "Medication reminders", in_app: true },
  appointment_reminder: { label: "Appointment reminders", in_app: true },
  task_reminder: { label: "Therapy and other task reminders", in_app: true },
  overdue_task: { label: "Tasks with no status recorded", in_app: true },
  refill_needed: { label: "Refills coming due", in_app: true },
  discrepancy: { label: "Unresolved safety-critical discrepancies", in_app: true },
  schedule_conflict: { label: "Schedule conflicts", in_app: true },
  briefing: { label: "Morning briefing and end-of-day summary", in_app: true },
  nudge: { label: "Handover nudges (start of shift, deadlines coming up)", in_app: true },
  escalation: { label: "A helper reached for the family after Saathi refused a change", in_app: true },
  general: { label: "Other notifications", in_app: true },
};
export const SEVERITIES = ["info", "warning", "urgent"];

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour)");
const KindPref = z.object({ in_app: z.boolean() });

// prefs_json saved before text messages were removed may still hold the old texting keys: z.object()
// strips unknown keys when reading (migration 770 also removes them).
export const PrefsSchema = z.object({
  quiet_hours: z.object({ enabled: z.boolean(), start: HHMM, end: HHMM }),
  lead_times: z.object({
    medication: z.number().int().min(0).max(240),
    appointment: z.number().int().min(0).max(1440),
    therapy: z.number().int().min(0).max(240),
  }),
  overdue_grace_minutes: z.number().int().min(5).max(240),
  briefings: z.object({
    morning_enabled: z.boolean(),
    morning_time: HHMM,
    evening_enabled: z.boolean(),
    evening_time: HHMM,
    model_phrasing: z.boolean(),
  }),
  kinds: z.object(Object.fromEntries(Object.keys(KINDS).map((k) => [k, KindPref]))),
});

/** Deep-partial patch accepted by updatePreferences / the settings form. */
export const PrefsPatchSchema = z
  .object({
    quiet_hours: PrefsSchema.shape.quiet_hours.partial(),
    lead_times: PrefsSchema.shape.lead_times.partial(),
    overdue_grace_minutes: z.number().int().min(5).max(240),
    briefings: PrefsSchema.shape.briefings.partial(),
    kinds: z.object(Object.fromEntries(Object.keys(KINDS).map((k) => [k, KindPref.partial()]))).partial(),
  })
  .partial()
  .strict();

export function defaultPreferences() {
  return {
    quiet_hours: { enabled: true, start: "21:30", end: "07:00" },
    lead_times: { medication: 15, appointment: 60, therapy: 0 },
    overdue_grace_minutes: 30,
    briefings: { morning_enabled: true, morning_time: "07:00", evening_enabled: true, evening_time: "20:00", model_phrasing: true },
    kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { in_app: v.in_app }])),
  };
}

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
function deepMerge(base, patch) {
  if (!isObj(patch)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = isObj(v) && isObj(base?.[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

/** Effective preferences (defaults merged with what the caregiver saved). */
export function getPreferences(db, caregiverId) {
  const row = db.prepare("SELECT prefs_json FROM notification_preferences WHERE caregiver_id = ?").get(caregiverId);
  const merged = deepMerge(defaultPreferences(), parseJson(row?.prefs_json, {}));
  // Drop anything that no longer validates (e.g. a removed kind) by falling back to defaults per field.
  const parsed = PrefsSchema.safeParse(merged);
  return parsed.success ? parsed.data : defaultPreferences();
}

export function updatePreferences(db, caregiverId, patch) {
  const p = PrefsPatchSchema.safeParse(patch ?? {});
  if (!p.success) throw badRequest("Invalid notification preferences", p.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  const next = deepMerge(getPreferences(db, caregiverId), p.data);
  const valid = PrefsSchema.parse(next);
  db.prepare(
    `INSERT INTO notification_preferences(caregiver_id, prefs_json, updated_at) VALUES (?,?,?)
     ON CONFLICT(caregiver_id) DO UPDATE SET prefs_json = excluded.prefs_json, updated_at = excluded.updated_at`,
  ).run(caregiverId, JSON.stringify(valid), nowIso());
  return valid;
}

/** True if 'HH:MM' falls inside the quiet-hours window (handles windows that cross midnight). */
export function isQuietHours(prefs, hhmm) {
  const q = prefs.quiet_hours;
  if (!q?.enabled || q.start === q.end) return false;
  return q.start < q.end ? hhmm >= q.start && hhmm < q.end : hhmm >= q.start || hhmm < q.end;
}

// ---------------------------------------------------------------- formatting
/** '14:05' -> '2:05 PM' */
export function formatTime(hhmm) {
  const m = /^(\d{2}):(\d{2})/.exec(String(hhmm ?? ""));
  if (!m) return null;
  const h = Number(m[1]);
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

// ---------------------------------------------------------------- notify
const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 24);

/**
 * Create an in-app notification (deduplicated).
 * @param {object} p
 * @param {import('node:sqlite').DatabaseSync} p.db
 * @param {string} p.caregiverId
 * @param {string|null} [p.patientId]
 * @param {string} [p.kind]            see KINDS; unknown kinds use the `general` preferences
 * @param {string} p.title             shown in the app (may name the patient/medication)
 * @param {string|null} [p.body]
 * @param {'info'|'warning'|'urgent'} [p.severity]
 * @param {string} [p.dedupeKey]       same key for the same event; defaults to kind+title+body+day
 * @param {{table?:string,id?:string}|null} [p.related]
 * @param {Date} [p.now]               injectable clock (jobs/tests)
 * @returns {Promise<{created:boolean, reason?:string, notification:object|null}>}
 */
export async function notify({ db, caregiverId, patientId = null, kind = "general", title, body = null, severity = "info", dedupeKey, related = null, now = new Date() }) {
  if (!db || !caregiverId || !title) throw new Error("notify requires db, caregiverId and title");
  const sev = SEVERITIES.includes(severity) ? severity : "info";
  const prefs = getPreferences(db, caregiverId);
  const kindPref = prefs.kinds[kind] ?? prefs.kinds.general;
  if (!kindPref.in_app && sev !== "urgent") return { created: false, reason: "disabled_by_preferences", notification: null };

  const day = now.toISOString().slice(0, 10);
  const key = `${caregiverId}|${dedupeKey ?? `${kind}:${patientId ?? "-"}:${hash(`${title}\n${body ?? ""}`)}:${day}`}`;
  const id = newId();
  const relTable = related?.table ?? related?.related_table ?? null;
  const relId = related?.id ?? related?.related_id ?? null;
  const r = db
    .prepare(
      `INSERT INTO notifications(id, caregiver_id, patient_id, kind, title, body, severity, dedupe_key, related_table, related_id, channels_json, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING`,
    )
    .run(id, caregiverId, patientId, kind, String(title).slice(0, 300), body == null ? null : String(body).slice(0, 4000), sev, key, relTable, relId, toJson({ in_app: true }), now.toISOString());
  if (Number(r.changes) === 0) {
    const existing = plain(db.prepare("SELECT * FROM notifications WHERE dedupe_key = ?").get(key));
    return { created: false, reason: "duplicate", notification: existing ? shape(existing) : null };
  }
  const row = plain(db.prepare("SELECT * FROM notifications WHERE id = ?").get(id));
  return { created: true, notification: shape(row) };
}

function shape(n) {
  // Two leftover, unused columns from the removed text-message feature are not returned.
  const { dedupe_key, channels_json, sms_status, sms_sent_at, ...rest } = n;
  return { ...rest, channels: parseJson(channels_json, null) };
}

// ---------------------------------------------------------------- reading
const ACCESS_FILTER = `n.caregiver_id = ? AND (n.patient_id IS NULL OR n.patient_id IN
  (SELECT cp.patient_id FROM caregiver_patients cp JOIN patients p ON p.id = cp.patient_id WHERE cp.caregiver_id = ? AND p.archived_at IS NULL
     AND (cp.access_expires_at IS NULL OR cp.access_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))))`;

/**
 * Notifications for a caregiver, limited to patients they can still access.
 * @param {{patientId?:string|null, unreadOnly?:boolean, kind?:string|null, limit?:number, banner?:boolean}} [opts]
 */
export function listNotifications(db, caregiverId, { patientId = null, unreadOnly = false, kind = null, limit = 50, banner = false } = {}) {
  const where = [ACCESS_FILTER];
  const args = [caregiverId, caregiverId];
  if (patientId) {
    where.push("(n.patient_id = ? OR n.patient_id IS NULL)");
    args.push(patientId);
  }
  if (unreadOnly) where.push("n.read_at IS NULL");
  if (kind) {
    where.push("n.kind = ?");
    args.push(kind);
  }
  if (banner) {
    // Keep history intact. Only surface a scheduled occurrence while its stored time still matches.
    const patient = db.prepare("SELECT timezone FROM patients WHERE id = ?").get(patientId);
    if (!patient) return [];
    const { local, date } = localNow(patient.timezone);
    const member = membershipRow(db, caregiverId, patientId);
    const permissions = permissionsForRow(member);
    const schedule = permissions.includes("schedule.read");
    const medical = permissions.includes("medical.read");
    where.push(`n.patient_id = ? AND (
      n.kind = 'escalation' OR n.severity = 'urgent' OR
      (? AND n.kind = 'nudge' AND n.related_id IS NULL AND n.dedupe_key = n.caregiver_id || '|nudge:shift:' || n.caregiver_id || ':' || n.patient_id || ':' || ?) OR
      (? AND n.related_table = 'tasks' AND EXISTS (
        SELECT 1 FROM tasks t WHERE t.id = n.related_id AND t.patient_id = n.patient_id
          AND t.status = 'scheduled' AND (? OR t.category != 'medication')
          AND (t.caregiver_id IS NULL OR t.caregiver_id = n.caregiver_id OR ?)
          AND (
            (n.kind IN ('medication_reminder','appointment_reminder','task_reminder') AND t.start_at >= ?
              AND n.dedupe_key = n.caregiver_id || '|reminder:' || t.id || ':' || t.start_at
              AND NOT EXISTS (SELECT 1 FROM medication_events m WHERE m.patient_id = t.patient_id
                AND m.medication_id = t.linked_id AND m.scheduled_for = t.start_at))
            OR (n.kind = 'nudge' AND t.latest_end >= ?
              AND n.dedupe_key = n.caregiver_id || '|nudge:deadline:' || t.id || ':' || t.latest_end)
            OR (n.kind = 'overdue_task' AND t.start_at BETWEEN ? AND ?
              AND n.dedupe_key = n.caregiver_id || '|overdue:' || t.id || ':' || t.start_at)
          )
      ))
    )`);
    args.push(patientId, Number(schedule), date, Number(schedule), Number(medical),
      Number(member?.role === "parent" && medical), local, local, addMinutesLocal(local, -12 * 60), local);
  }
  const rows = plainAll(
    db
      .prepare(
        `SELECT n.*, p.display_name AS patient_name, p.preferred_name AS patient_preferred_name FROM notifications n
         LEFT JOIN patients p ON p.id = n.patient_id WHERE ${where.join(" AND ")}
         ORDER BY n.created_at DESC LIMIT ?`,
      )
      .all(...args, Math.min(Math.max(1, limit), 200)),
  );
  return rows.map(shape);
}

export function unreadCount(db, caregiverId, { patientId = null } = {}) {
  const args = [caregiverId, caregiverId];
  let extra = "";
  if (patientId) {
    extra = " AND (n.patient_id = ? OR n.patient_id IS NULL)";
    args.push(patientId);
  }
  return db.prepare(`SELECT COUNT(*) n FROM notifications n WHERE ${ACCESS_FILTER} AND n.read_at IS NULL${extra}`).get(...args).n;
}

/** Mark one notification (or all, optionally for one patient) as read. Returns the number changed. */
export function markRead(db, caregiverId, { id = null, all = false, patientId = null, now = new Date() } = {}) {
  if (id) {
    const n = db.prepare(`SELECT n.id FROM notifications n WHERE n.id = ? AND ${ACCESS_FILTER}`).get(id, caregiverId, caregiverId);
    if (!n) throw notFound("Notification not found");
    return Number(db.prepare("UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ?").run(now.toISOString(), id).changes);
  }
  if (!all) throw badRequest("Give a notification id or all = true");
  const args = [now.toISOString(), caregiverId, caregiverId];
  let extra = "";
  if (patientId) {
    extra = " AND (n.patient_id = ? OR n.patient_id IS NULL)";
    args.push(patientId);
  }
  return Number(db.prepare(`UPDATE notifications AS n SET read_at = ? WHERE ${ACCESS_FILTER} AND n.read_at IS NULL${extra}`).run(...args).changes);
}
