// Automatic "missed" handling (job, every tick).
//
// A task still 'scheduled' past its flexible deadline or block end + grace (in the
// patient's local time from the job's clock, so the sample clock is respected) is marked 'missed' with
// status_reason 'not checked off'. Skipped: caregiver breaks (categories that need no attention),
// as-needed items, locked tasks and anything not 'scheduled' (cancelled, completed, skipped, ...).
// Each task occurrence is auto-marked at most once (tasks.auto_missed_for = the start_at marked).
//
// Medicine tasks are never recorded as a missed DOSE: no medication_events row is written and the
// medication status is left alone. The task becomes 'missed' with status_reason 'no status recorded', and
// the family alert says "no status was recorded for a medicine reminder (6:00 PM)" — never advice to give
// a dose late or to double up. A later check-off (complete_task, or record_medication_status for medicine)
// is still allowed and flips the task to completed.
//
// Each auto-marked task becomes one system 'missed' change for the family pipeline (the only system change
// it accepts), so members with the 'missed' type on (parents by default) are told at once.
import { CATEGORIES } from "./categories.js";
import { flexibleDeadline, isMedication } from "./model.js";
import { abs, toLocal } from "./time.js";
import { activeVisitSql, visitNow } from "../family/visit-clock.js";
import { plainAll } from "../db/connection.js";
import { localNow, nowIso } from "../lib/util.js";
import { config } from "../config.js";
import { describeAutoMissed, recordAutoMissed } from "../notifications/family-changes.js";

export const AUTO_MISSED_GRACE_MINUTES = 10;
export const AUTO_MISSED_REASON = "not checked off";
export const AUTO_MISSED_MED_REASON = "no status recorded";
// Only recent starts (or recent deadlines for flexible tasks): a restart
// must not flood families with alerts about the whole morning. Older unchecked tasks stay 'scheduled'
// and still get the caregiver's own overdue reminder.
const LOOKBACK_HOURS = 3;
const NO_ATTENTION = Object.entries(CATEGORIES).filter(([, c]) => c.attention === false).map(([k]) => k);

/**
 * Mark ended, unchecked tasks missed for every active child. Returns the tasks marked.
 * @param {{ db: import('node:sqlite').DatabaseSync, now?: Date, graceMinutes?: number, deps?: object }} p
 */
export function autoMarkMissed({ db, now = new Date(), graceMinutes = AUTO_MISSED_GRACE_MINUTES, deps } = {}) {
  const marked = [];
  const failures = [];
  const patients = plainAll(db.prepare(
    `SELECT p.id, p.timezone, v.started_at FROM patients p LEFT JOIN demo_visits v ON v.patient_id = p.id
     WHERE p.archived_at IS NULL AND ${activeVisitSql}`,
  ).all());
  const excluded = NO_ATTENTION.map(() => "?").join(",") || "''";
  const select = db.prepare(
    `SELECT id, patient_id, title, category, linked_table, linked_id, start_at, duration_minutes,
            constraint_type, earliest_start, latest_end FROM tasks
     WHERE patient_id = ? AND status = 'scheduled' AND locked = 0 AND constraint_type != 'as_needed'
       AND category NOT IN (${excluded}) AND (start_at >= ? OR latest_end >= ?) AND start_at < ?
       AND (auto_missed_for IS NULL OR auto_missed_for != start_at)
     ORDER BY start_at`,
  );
  const mark = db.prepare(
    `UPDATE tasks SET status = 'missed', status_reason = ?, missed_at = ?, auto_missed_for = start_at, version = version + 1, updated_at = ?
     WHERE id = ? AND patient_id = ? AND status = 'scheduled' AND (auto_missed_for IS NULL OR auto_missed_for != start_at)`,
  );
  for (const p of patients) {
    const local = localNow(p.timezone || config.defaultTimezone, visitNow(p, now));
    const nowMin = abs(local.local);
    const since = toLocal(nowMin - LOOKBACK_HOURS * 60);
    const due = plainAll(select.all(p.id, ...NO_ATTENTION, since, since, local.local)).filter((t) => {
      const deadline = flexibleDeadline(t);
      if (deadline) return deadline >= since && deadline < local.local;
      return t.start_at >= since && abs(t.start_at) + Math.max(0, Number(t.duration_minutes) || 0) + graceMinutes <= nowMin;
    });
    if (!due.length) continue;
    const changes = [];
    const mine = [];
    const stamp = nowIso();
    db.exec("SAVEPOINT auto_missed");
    try {
      for (const t of due) {
        const r = mark.run(isMedication(t) ? AUTO_MISSED_MED_REASON : AUTO_MISSED_REASON, stamp, stamp, t.id, p.id);
        if (Number(r.changes) !== 1) continue; // checked off or marked meanwhile
        mine.push({ ...t, medication: isMedication(t) });
        changes.push(describeAutoMissed(db, { ...t, deadline_at: flexibleDeadline(t) }, local.date));
      }
      // One system change per task, recorded with the status change (same savepoint).
      for (const c of changes) recordAutoMissed({ db, patientId: p.id, changes: [c], now, deps });
      db.exec("RELEASE auto_missed");
      marked.push(...mine);
    } catch (e) {
      db.exec("ROLLBACK TO auto_missed");
      db.exec("RELEASE auto_missed");
      // One child's bad data must not stop every other family's alerts; this child is retried next tick.
      failures.push(e);
      console.error(`[auto-missed] child ${p.id} skipped this tick: ${e?.message ?? e}`);
    }
  }
  // Visible in job health (job_runs) when nothing could be marked at all.
  if (failures.length && !marked.length) throw failures[0];
  return marked;
}

/** Job wrapper ({ db, now } from the runner; `now` already includes the sample-clock offset). */
export async function autoMissedJob({ db, now = new Date(), ...rest } = {}) {
  const deps = Object.fromEntries(["pushSender", "emailTransport", "sendEmail", "fetchImpl", "canRead"].filter((k) => rest[k]).map((k) => [k, rest[k]]));
  const marked = autoMarkMissed({ db, now, deps });
  return { created: [], marked: marked.map((t) => ({ id: t.id, patient_id: t.patient_id, start_at: t.start_at, medication: t.medication })) };
}
