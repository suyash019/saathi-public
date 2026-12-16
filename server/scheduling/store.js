// Database access for scheduling: load requirements, tasks, other patients' busy time and the
// caregiver calendar; insert/update task rows. Everything patient-scoped takes an explicit
// patientId that callers have already access-checked (tools: executeTool; jobs: their own scope).
import { plain, plainAll } from "../db/connection.js";
import { newId, notFound, addDays, nowIso, localNow } from "../lib/util.js";
import { requirementFromRow, taskFromRow, taskToColumns, taskKey } from "./model.js";
import { loadAvailabilityRows, buildCalendar } from "./availability.js";
import { DATE_RE, LOCAL_RE } from "./time.js";

export function loadPatient(db, patientId) {
  const p = plain(db.prepare("SELECT id, display_name, preferred_name, timezone FROM patients WHERE id = ?").get(patientId));
  if (!p) throw notFound("Patient not found");
  return p;
}

export const patientNow = (db, patientId) => localNow(loadPatient(db, patientId).timezone || "America/New_York").local;

/** The caregiver a patient's schedule belongs to when none is given (first linked caregiver). */
export function defaultCaregiverFor(db, patientId) {
  return db.prepare("SELECT caregiver_id FROM caregiver_patients WHERE patient_id = ? ORDER BY created_at, caregiver_id LIMIT 1").get(patientId)?.caregiver_id ?? null;
}

export function loadRequirements(db, patientId, { activeOnly = true } = {}) {
  return plainAll(db.prepare(`SELECT * FROM care_requirements WHERE patient_id = ? ${activeOnly ? "AND active = 1" : ""} ORDER BY category, title, id`).all(patientId)).map(requirementFromRow);
}

/** Normalize a range bound: 'YYYY-MM-DD' (start of day; as end: inclusive day) or 'YYYY-MM-DDTHH:MM'. */
export function rangeBounds(start, end) {
  const s = DATE_RE.test(start) ? `${start}T00:00` : start;
  const e = DATE_RE.test(end) ? `${addDays(end, 1)}T00:00` : end;
  if (!LOCAL_RE.test(s) || !LOCAL_RE.test(e)) throw new Error("Range bounds must be YYYY-MM-DD or YYYY-MM-DDTHH:MM");
  return [s, e];
}

export function loadTaskRows(db, patientId, startLocal, endLocal) {
  return plainAll(db.prepare("SELECT * FROM tasks WHERE patient_id = ? AND start_at >= ? AND start_at < ? ORDER BY start_at, priority, title, id").all(patientId, startLocal, endLocal));
}

export const loadTasks = (db, patientId, startLocal, endLocal) => loadTaskRows(db, patientId, startLocal, endLocal).map(taskFromRow);

/**
 * Other patients' active attention tasks assigned to the same caregiver (busy time).
 * Only category/time/patient label are used downstream; titles of other patients are not exposed.
 */
export function loadExternalTasks(db, caregiverId, patientId, startLocal, endLocal) {
  if (!caregiverId) return [];
  return plainAll(
    db
      .prepare(
        `SELECT t.*, COALESCE(p.preferred_name, p.display_name) AS patient_label FROM tasks t
         JOIN patients p ON p.id = t.patient_id
         JOIN caregiver_patients cp ON cp.patient_id = t.patient_id AND cp.caregiver_id = ?
         WHERE t.caregiver_id = ? AND t.patient_id != ? AND t.start_at >= ? AND t.start_at < ?
           AND t.status IN ('scheduled','blocked') AND t.requires_attention = 1 AND p.archived_at IS NULL
         ORDER BY t.start_at, t.id`,
      )
      .all(caregiverId, caregiverId, patientId, startLocal, endLocal),
  ).map((r) => ({ ...taskFromRow(r), external: true, patient_label: r.patient_label, key: `ext:${r.id}` }));
}

export function loadCalendar(db, caregiverId, patientId, startDate, days) {
  return buildCalendar(loadAvailabilityRows(db, caregiverId, patientId), startDate, days);
}

/**
 * Everything validation needs for [startDate, endDate] (+1 day margin for overlaps across midnight).
 * @returns {{tasks: import('./model.js').SchedTask[], external: import('./model.js').SchedTask[], calendar: import('./availability.js').Calendar}}
 */
export function loadContext(db, { patientId, caregiverId, startDate, endDate }) {
  const lo = `${addDays(startDate, -1)}T00:00`;
  const hi = `${addDays(endDate, 2)}T00:00`;
  const days = Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000) + 1;
  return {
    tasks: loadTasks(db, patientId, lo, hi),
    external: loadExternalTasks(db, caregiverId, patientId, lo, hi),
    calendar: loadCalendar(db, caregiverId, patientId, startDate, Math.max(1, days)),
  };
}

export function getTaskRow(db, patientId, taskId) {
  const r = plain(db.prepare("SELECT * FROM tasks WHERE id = ? AND patient_id = ?").get(taskId, patientId));
  if (!r) throw notFound("Task not found");
  return r;
}
export const getTask = (db, patientId, taskId) => taskFromRow(getTaskRow(db, patientId, taskId));

const INSERT_COLS = [
  "caregiver_id",
  "requirement_id",
  "occurrence_key",
  "category",
  "title",
  "description",
  "start_at",
  "duration_minutes",
  "duration_source",
  "preferred_start",
  "preferred_end",
  "earliest_start",
  "latest_end",
  "fixed_start",
  "constraint_type",
  "constraint_basis",
  "priority",
  "status",
  "status_reason",
  "can_reschedule",
  "can_skip",
  "requires_attention",
  "dependencies_json",
  "linked_table",
  "linked_id",
  "instructions",
  "warnings_json",
];

/** Insert a SchedTask. Extra columns (origin, notes, edited_at, ...) via `extra`. Returns the id. */
export function insertTask(db, patientId, task, extra = {}) {
  const id = task.id || newId();
  const now = nowIso();
  const cols = taskToColumns(task);
  const all = { ...Object.fromEntries(INSERT_COLS.map((c) => [c, cols[c] ?? null])), origin: task.origin || "generated", ...extra };
  const names = Object.keys(all);
  db.prepare(`INSERT INTO tasks(id, patient_id, ${names.join(", ")}, created_at, updated_at) VALUES (?, ?, ${names.map(() => "?").join(", ")}, ?, ?)`).run(
    id,
    patientId,
    ...names.map((n) => all[n] ?? null),
    now,
    now,
  );
  return id;
}

/** Columns of `task` that differ from the stored row (generator updates). */
export function diffColumns(row, task) {
  const cols = taskToColumns(task);
  const out = {};
  for (const c of INSERT_COLS) if ((row[c] ?? null) !== (cols[c] ?? null)) out[c] = cols[c] ?? null;
  return out;
}

/** UPDATE with version bump. Optional optimistic check on `expectedVersion`. Returns true if a row changed. */
export function updateTaskColumns(db, patientId, id, changes, { expectedVersion = null } = {}) {
  const keys = Object.keys(changes);
  if (!keys.length) return false;
  const sql = `UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(", ")}, version = version + 1, updated_at = ? WHERE id = ? AND patient_id = ?${expectedVersion !== null ? " AND version = ?" : ""}`;
  const args = [...keys.map((k) => changes[k]), nowIso(), id, patientId, ...(expectedVersion !== null ? [expectedVersion] : [])];
  return db.prepare(sql).run(...args).changes > 0;
}

export { taskKey };
