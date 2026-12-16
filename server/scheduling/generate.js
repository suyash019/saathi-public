// generateSchedule: requirements -> scheduling problem -> scheduler -> task rows (+ weekly snapshot).
//
// Idempotent: tasks are identified by (requirement_id, occurrence_key) (UNIQUE in the schema).
// Running it twice creates nothing new. Stored tasks that are completed/missed/skipped/cancelled/
// carried forward, locked, caregiver-edited, manual, or already in the past are FIXED: the generator
// never moves them, they only occupy time. Generated tasks that are still in the future and
// untouched are re-placed (deterministically, so an unchanged input gives an unchanged schedule).
// Future generated tasks whose requirement no longer produces them (course ended, medication
// discontinued, timing no longer documented) are cancelled, never deleted.
import { transaction } from "../db/connection.js";
import { newId, nowIso, toJson, addDays, badRequest } from "../lib/util.js";
import { expandRequirements, isGeneratorMovable, taskKey, isMedication, depKey, taskFromRow } from "./model.js";
import { getScheduler } from "./engine.js";
import { validateTasks } from "./validate.js";
import { loadPatient, defaultCaregiverFor, loadRequirements, loadTasks, loadExternalTasks, loadCalendar, insertTask, diffColumns, updateTaskColumns, patientNow, loadContext } from "./store.js";
import { plainAll } from "../db/connection.js";
import { datesInRange, mondayOf, DATE_RE, abs } from "./time.js";

const SCHEDULABLE_TIMING = new Set(["documented", "preference", "derived", "default"]);

/**
 * @param {object} p
 * @param {import('node:sqlite').DatabaseSync} p.db
 * @param {string} p.patientId
 * @param {string} [p.caregiverId]   defaults to the patient's first linked caregiver
 * @param {string} p.startDate       'YYYY-MM-DD'
 * @param {number} [p.days=7]
 * @param {string} [p.nowLocal]      override "now" (tests); defaults to the patient's local time
 * @param {object} [p.scheduler]     Scheduler implementation (defaults to getScheduler())
 * @returns {{created:number, updated:number, unchanged:number, cancelled:number, skipped_past:number, unplaced:object[], conflicts:object[], warnings:object[], algorithm:string, horizon:{start:string,end:string}}}
 */
export function generateSchedule({ db, patientId, caregiverId = null, startDate, days = 7, nowLocal = null, scheduler = getScheduler() }) {
  if (!DATE_RE.test(startDate || "")) throw badRequest("startDate must be YYYY-MM-DD");
  if (!(days >= 1 && days <= 62)) throw badRequest("days must be between 1 and 62");
  const patient = loadPatient(db, patientId);
  caregiverId ??= defaultCaregiverFor(db, patientId);
  nowLocal ??= patientNow(db, patientId);
  const dates = datesInRange(startDate, days);
  const endDate = dates[dates.length - 1];
  const horizonStart = `${startDate}T00:00`;
  const horizonEnd = `${addDays(endDate, 1)}T00:00`;
  const calendar = loadCalendar(db, caregiverId, patientId, startDate, days);

  // ---- requirements -> candidates
  const reqs = loadRequirements(db, patientId).filter((r) => {
    if (!SCHEDULABLE_TIMING.has(r.timing_status) || r.constraint_type === "as_needed") return false;
    if (r.category === "break" && r.caregiver_id && caregiverId && r.caregiver_id !== caregiverId) return false;
    return true;
  });
  // Document-origin duplicates of records the system derives (same linked record) are skipped.
  const systemLinks = new Set(reqs.filter((r) => r.origin === "system" && r.linked_table && r.linked_id).map((r) => `${r.linked_table}|${r.linked_id}`));
  const schedulable = reqs.filter((r) => r.origin === "system" || !(r.linked_table && systemLinks.has(`${r.linked_table}|${r.linked_id}`) && r.linked_table !== "meal_slot"));
  const reqById = new Map(schedulable.map((r) => [r.id, r]));
  // A caregiver break on a day the caregiver is off entirely is not a break (see buildCalendar).
  const candidates = expandRequirements(schedulable, dates, calendar, { patientId, caregiverId }).filter((c) => !(c.category === "break" && calendar.isOffDay(c.date)));

  // ---- existing tasks: by occurrence, and everything occupying time in the horizon
  const occRows = plainAll(
    db
      .prepare(
        `SELECT * FROM tasks WHERE patient_id = ? AND requirement_id IS NOT NULL AND (
           substr(occurrence_key, 1, 10) BETWEEN ? AND ? OR (occurrence_key LIKE 'W%' AND substr(occurrence_key, 2, 10) BETWEEN ? AND ?))`,
      )
      .all(patientId, startDate, endDate, mondayOf(startDate), endDate),
  );
  const inRange = loadTasks(db, patientId, `${addDays(startDate, -1)}T00:00`, `${addDays(endDate, 2)}T00:00`);
  const existingById = new Map(inRange.map((t) => [t.id, t]));
  for (const r of occRows) if (!existingById.has(r.id)) existingById.set(r.id, taskFromRow(r));
  const existingByKey = new Map();
  for (const t of existingById.values()) if (t.requirement_id && t.occurrence_key) existingByKey.set(taskKey(t), t);

  const toPlace = [];
  const fixed = [];
  const candidateKeys = new Set();
  let skippedPast = 0;
  for (const c of candidates) {
    candidateKeys.add(c.key);
    const e = existingByKey.get(c.key);
    if (e) {
      if (isGeneratorMovable(e, nowLocal)) {
        c.id = e.id;
        toPlace.push(c);
      }
      // otherwise the stored task stays as it is (fixed below)
      continue;
    }
    if (c.fixed_start && c.fixed_start < nowLocal) {
      skippedPast++; // never create reminders for times already past
      continue;
    }
    c.id = newId();
    toPlace.push(c);
  }
  const placingIds = new Set(toPlace.map((c) => c.id));
  const orphans = [];
  for (const t of existingById.values()) {
    if (placingIds.has(t.id)) continue;
    const isOrphan =
      t.origin === "generated" && t.requirement_id && !candidateKeys.has(taskKey(t)) && isGeneratorMovable(t, nowLocal) && (!t.caregiver_id || t.caregiver_id === caregiverId) && inHorizon(t, startDate, endDate);
    if (isOrphan) orphans.push(t);
    else fixed.push(t);
  }
  const external = loadExternalTasks(db, caregiverId, patientId, `${addDays(startDate, -1)}T00:00`, `${addDays(endDate, 2)}T00:00`);

  const problem = {
    patientId,
    caregiverId,
    dates,
    tasks: toPlace,
    fixed: [...fixed, ...external],
    calendar,
    notBefore: nowLocal > horizonStart ? nowLocal : null,
  };
  const result = scheduler.propose(problem);
  const placement = new Map(result.placements.map((p) => [p.key, p]));
  const engineWarnings = new Map();
  for (const w of result.warnings || []) {
    if (!engineWarnings.has(w.key)) engineWarnings.set(w.key, []);
    engineWarnings.get(w.key).push({ code: w.code, message: w.message });
  }

  const placed = toPlace.filter((c) => placement.has(c.key)).map((c) => ({ ...c, start: placement.get(c.key).start, warnings: [...(engineWarnings.get(c.key) || [])] }));
  attachPrepWarnings([...placed, ...fixed.filter((t) => !t.external)], placed, reqById);

  // ---- write
  const stats = { created: 0, updated: 0, unchanged: 0, cancelled: 0 };
  transaction(db, () => {
    for (const c of placed) {
      const e = existingById.get(c.id);
      if (!e) {
        insertTask(db, patientId, c, { origin: "generated" });
        stats.created++;
        continue;
      }
      const row = db.prepare("SELECT * FROM tasks WHERE id = ?").get(c.id);
      const changes = diffColumns(row, c);
      if (Object.keys(changes).length) {
        updateTaskColumns(db, patientId, c.id, changes);
        stats.updated++;
      } else stats.unchanged++;
    }
    for (const o of orphans) {
      updateTaskColumns(db, patientId, o.id, { status: "cancelled", status_reason: "No longer required by the current records (course ended, discontinued, or timing changed)." });
      stats.cancelled++;
    }
  });

  // ---- conflicts over the horizon (after writing) and the weekly snapshot
  const ctx = loadContext(db, { patientId, caregiverId, startDate, endDate });
  const horizonTasks = ctx.tasks.filter((t) => t.start >= horizonStart && t.start < horizonEnd);
  const keysInHorizon = new Set(horizonTasks.map((t) => t.key));
  const violations = validateTasks({ tasks: ctx.tasks, external: ctx.external, calendar: ctx.calendar }).filter((v) => v.task_keys.some((k) => keysInHorizon.has(k)));
  const conflicts = violations.filter((v) => v.severity === "error");
  const warnings = [
    ...violations.filter((v) => v.severity === "warning"),
    ...(calendar.assumedDuty ? [{ code: "assumed_duty_hours", severity: "warning", message: "No duty hours are documented for this caregiver; 07:00-21:00 is assumed.", task_keys: [], task_ids: [] }] : []),
    ...loadRequirements(db, patientId)
      .filter((r) => r.timing_status === "not_documented" || r.warnings?.length)
      .flatMap((r) => (r.warnings?.length ? r.warnings : [{ code: "timing_not_documented", message: `${r.title}: timing not documented.` }]).map((w) => ({ ...w, severity: "warning", requirement_id: r.id, task_keys: [], task_ids: [] }))),
  ];
  writeSnapshots(db, { patientId, caregiverId, dates, tasks: horizonTasks, conflicts, algorithm: scheduler.name || "custom" });

  return {
    ...stats,
    skipped_past: skippedPast,
    unplaced: result.unplaced || [],
    conflicts,
    warnings,
    algorithm: scheduler.name || "custom",
    horizon: { start: startDate, end: endDate },
    patient: { id: patient.id },
  };
}

function inHorizon(t, startDate, endDate) {
  const d = t.occurrence_key?.startsWith("W") ? t.occurrence_key.slice(1, 11) : t.occurrence_key?.slice(0, 10) || t.start.slice(0, 10);
  return d >= (t.occurrence_key?.startsWith("W") ? mondayOf(startDate) : startDate) && d <= endDate;
}

/**
 * Documented appointment prep that affects meals or medications adds a visible warning to the
 * affected tasks that day (and lists them on the appointment). Nothing is moved or skipped.
 */
function attachPrepWarnings(allTasks, placed, reqById) {
  const byDate = new Map();
  for (const t of allTasks) {
    if (!t.start) continue;
    const d = t.start.slice(0, 10);
    if (!byDate.has(d)) byDate.set(d, []);
    byDate.get(d).push(t);
  }
  for (const appt of placed) {
    if (appt.category !== "appointment") continue;
    const req = reqById.get(appt.requirement_id);
    const prep = (req?.warnings || []).find((w) => w.code === "appointment_prep");
    if (!prep) continue;
    const affects = new Set(prep.affects || []);
    const aStart = abs(appt.start);
    const aEnd = aStart + appt.duration;
    const sameDay = byDate.get(appt.start.slice(0, 10)) || [];
    const affectedMeals = affects.has("meals") ? sameDay.filter((t) => t.category === "meal" && abs(t.start) < aStart) : [];
    const mealKeys = new Set(affectedMeals.map((m) => m.key));
    const affectedMeds = sameDay.filter((t) => isMedication(t) && abs(t.start) <= aEnd && (affects.has("medications") || (t.dependencies || []).some((d) => mealKeys.has(depKey(d)))));
    const affected = [...affectedMeals, ...affectedMeds];
    if (!affected.length) continue;
    const when = appt.start.slice(11, 16);
    for (const t of affected) {
      if (!placed.includes(t)) continue; // fixed tasks keep their stored warnings
      t.warnings.push({ code: "appointment_prep", message: `${appt.title} at ${when} has documented prep instructions that may affect this ${t.category === "meal" ? "meal" : "medication"}. ${prep.message} Nothing was moved or skipped automatically.`, related_task_id: appt.id });
    }
    appt.warnings.push({ code: "appointment_prep", message: `${prep.message} Affected tasks today: ${affected.map((t) => `${t.title} (${t.start.slice(11, 16)})`).join(", ")}.`, affected_task_ids: affected.map((t) => t.id) });
  }
}

/** One snapshot per (patient, caregiver, ISO week); replaced on regeneration. */
function writeSnapshots(db, { patientId, caregiverId, dates, tasks, conflicts, algorithm }) {
  const weeks = [...new Set(dates.map(mondayOf))];
  const now = nowIso();
  for (const monday of weeks) {
    const end = addDays(monday, 7);
    const weekTasks = tasks.filter((t) => t.start >= `${monday}T00:00` && t.start < `${end}T00:00` && (!t.caregiver_id || !caregiverId || t.caregiver_id === caregiverId));
    const keys = new Set(weekTasks.map((t) => t.key));
    const compact = weekTasks.map((t) => ({ id: t.id, requirement_id: t.requirement_id, occurrence_key: t.occurrence_key, category: t.category, title: t.title, start: t.start, duration: t.duration, constraint_type: t.constraint_type, status: t.status }));
    const weekConflicts = conflicts.filter((c) => c.task_keys.some((k) => keys.has(k))).map((c) => ({ code: c.code, message: c.message, task_ids: c.task_ids }));
    const stats = {
      by_category: weekTasks.reduce((m, t) => ((m[t.category] = (m[t.category] || 0) + 1), m), {}),
      attention_minutes: weekTasks.filter((t) => t.requires_attention && t.status !== "cancelled").reduce((s, t) => s + t.duration, 0),
    };
    db.prepare(
      `INSERT INTO schedule_snapshots(id, patient_id, caregiver_id, week_start, algorithm, generated_at, task_count, tasks_json, conflicts_json, stats_json)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(patient_id, caregiver_id, week_start) DO UPDATE SET algorithm = excluded.algorithm, generated_at = excluded.generated_at,
         task_count = excluded.task_count, tasks_json = excluded.tasks_json, conflicts_json = excluded.conflicts_json, stats_json = excluded.stats_json`,
    ).run(newId(), patientId, caregiverId, monday, algorithm, now, compact.length, toJson(compact), toJson(weekConflicts), toJson(stats));
  }
}
