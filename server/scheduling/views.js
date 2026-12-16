// Read models for the schedule: the calendar/dashboard view, overdue tasks, daily/weekly
// summaries. Summaries are operational (what was done / outstanding / upcoming). They are never
// written as caregiver logs or clinical records.
import { STATUS_LABELS } from "../care/medications.js";
import { plainAll } from "../db/connection.js";
import { parseJson, addDays } from "../lib/util.js";
import { citationsFor } from "../lib/citations.js";
import { CATEGORIES } from "./categories.js";
import { taskFromRow, endOf, isClinical, isMedication, isTimeLocked, flexibleDeadline, isPastDue } from "./model.js";
import { validateTasks } from "./validate.js";
import { calendarIntervals } from "./availability.js";
import { loadContext, loadRequirements, rangeBounds, loadTaskRows, patientNow } from "./store.js";
import { listPendingProposals, listRecentDecisions } from "./operations.js";
import { abs, mondayOf, toLocal } from "./time.js";

const DEFAULT_GRACE = 15;

/** Citations for a task: its own, its requirement's, the requirement's source record and the linked record. */
function makeCitationLookup(db) {
  const cache = new Map();
  const get = (table, id) => {
    if (!table || !id || table === "meal_slot") return [];
    const k = `${table}|${id}`;
    if (!cache.has(k)) cache.set(k, citationsFor(db, table, id));
    return cache.get(k);
  };
  return (task, req) => {
    const all = [...get("tasks", task.id), ...(req ? [...get("care_requirements", req.id), ...get(req.source_table, req.source_id)] : []), ...get(task.linked_table, task.linked_id)];
    const seen = new Set();
    return all.filter((c) => !seen.has(c.citation_id) && seen.add(c.citation_id));
  };
}

function mealPlanLookup(db, patientId, startDate, endDate) {
  const rows = plainAll(
    db
      .prepare(
        `SELECT i.date, i.meal, i.title, i.id, i.notes FROM meal_plan_items i JOIN meal_plans m ON m.id = i.meal_plan_id
         WHERE i.patient_id = ? AND i.date BETWEEN ? AND ? AND m.status != 'archived' ORDER BY i.date, i.meal, i.created_at`,
      )
      .all(patientId, startDate, endDate),
  );
  const map = new Map();
  for (const r of rows) {
    const k = `${r.date}|${r.meal}`;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ id: r.id, title: r.title, notes: r.notes });
  }
  return map;
}

/** Shape a stored task for the UI/agents. */
export function shapeTask(t, { req, citations, meals, nowLocal, violationsByTask, graceMinutes = DEFAULT_GRACE }) {
  // end_at is the planned end; a reported later end is shown separately as actual_end.
  const end = toLocal(abs(t.start) + t.duration);
  const actualEnd = t.actual_end && t.actual_end > end ? t.actual_end : null;
  const deadline = flexibleDeadline(t);
  const overdue = t.status === "scheduled" && t.category !== "break" && isPastDue(t, nowLocal, graceMinutes);
  const medication = isMedication(t);
  const conflicts = (violationsByTask.get(t.key) || []).map((v) => ({ code: v.code, severity: v.severity, message: v.message }));
  return {
    id: t.id,
    title: t.title,
    category: t.category,
    category_label: CATEGORIES[t.category]?.label ?? t.category,
    color: CATEGORIES[t.category]?.color,
    start_at: t.start,
    end_at: end,
    actual_end: actualEnd,
    duration_minutes: t.duration,
    duration_source: t.duration_source,
    status: t.status,
    status_reason: t.status_reason,
    constraint_type: t.constraint_type,
    constraint_basis: t.constraint_basis,
    priority: t.priority,
    requires_attention: t.requires_attention,
    can_reschedule: t.can_reschedule,
    can_skip: t.can_skip && !medication,
    locked: t.locked,
    edited: t.edited,
    clinical: isClinical(t),
    medication,
    medication_id: medication && t.linked_table === "medications" ? t.linked_id : null,
    draggable: t.status === "scheduled" && !isTimeLocked(t) && t.can_reschedule,
    resizable: t.status === "scheduled" || t.status === "blocked",
    overdue,
    deadline_at: deadline,
    deadline_tight: !!deadline && t.status === "scheduled" && deadline >= nowLocal && abs(deadline) - abs(nowLocal) < t.duration,
    preferred_start: t.preferred_window?.start ?? null,
    preferred_end: t.preferred_window?.end ?? null,
    earliest_start: t.allowed_window?.start ?? null,
    latest_end: t.allowed_window?.end ?? null,
    fixed_start: t.fixed_start,
    dependencies: t.dependencies,
    linked_table: t.linked_table,
    linked_id: t.linked_id,
    requirement_id: t.requirement_id,
    occurrence_key: t.occurrence_key,
    origin: t.origin,
    description: t.description,
    instructions: t.instructions,
    notes: t.notes ?? null,
    warnings: t.warnings || [],
    conflicts,
    meal_plan: t.category === "meal" && t.linked_table === "meal_slot" ? meals.get(`${t.start.slice(0, 10)}|${t.linked_id}`) || [] : [],
    citations: citations(t, req),
    version: t.version,
    completed_at: t.completed_at ?? null,
    carried_from_task_id: t.carried_from_task_id ?? null,
    timing_note: req?.timing_status === "default" ? "Default time (no documented routine)" : req?.timing_status === "derived" ? "Time chosen by the scheduler within the documented frequency" : null,
  };
}

/**
 * Everything the schedule screen and agents need for a date range.
 * @param {{db, patientId:string, caregiverId:string, start:string, end:string, nowLocal?:string, medicationRole?:string}} p
 */
export function buildScheduleView({ db, patientId, caregiverId, start, end, nowLocal = null, medicationRole = "reminder" }) {
  nowLocal ??= patientNow(db, patientId);
  const [lo, hi] = rangeBounds(start, end);
  const startDate = lo.slice(0, 10);
  const endDate = addDays(hi.slice(0, 10), hi.endsWith("T00:00") ? -1 : 0);
  const ctx = loadContext(db, { patientId, caregiverId, startDate, endDate });
  const reqs = loadRequirements(db, patientId, { activeOnly: false });
  const reqById = new Map(reqs.map((r) => [r.id, r]));
  const violations = validateTasks({ tasks: ctx.tasks, external: ctx.external, calendar: ctx.calendar });
  const violationsByTask = new Map();
  for (const v of violations) for (const k of v.task_keys) {
    if (!violationsByTask.has(k)) violationsByTask.set(k, []);
    violationsByTask.get(k).push(v);
  }
  // Include carryovers once, even on the first day of a new month. End is exclusive.
  const inView = ctx.tasks.filter(t => t.start < hi && (t.start >= lo || endOf(t) > lo));
  const keys = new Set(inView.map((t) => t.key));
  const citations = makeCitationLookup(db);
  const meals = mealPlanLookup(db, patientId, startDate, endDate);
  const tasks = inView.filter((t) => t.status !== "cancelled").map((t) => shapeTask(t, { req: reqById.get(t.requirement_id), citations, meals, nowLocal, violationsByTask }));
  // Match the documented occurrence, never just the medication or day.
  const reports = db.prepare(`SELECT e.status, e.recorded_at, c.name AS reporter
    FROM medication_events e LEFT JOIN caregivers c ON c.id = e.recorded_by
    WHERE e.patient_id = ? AND e.medication_id = ? AND e.scheduled_for = ?`);
  for (const t of tasks) {
    if (!t.medication_id) continue;
    const report = reports.get(patientId, t.medication_id, t.start_at);
    if (report) t.medication_report = { ...report, label: report.status === "reminder_given"
      ? "Reminder recorded · intake unconfirmed" : `Reported: ${STATUS_LABELS[report.status]}` };
  }
  const rangeViolations = violations.filter((v) => v.task_keys.some((k) => keys.has(k)));
  const reqWarnings = reqs
    .filter((r) => r.active && (r.timing_status === "not_documented" || r.blocked_reason || r.warnings?.length))
    .flatMap((r) => {
      const out = [];
      const cites = [...citationsFor(db, "care_requirements", r.id), ...(r.source_table ? citationsFor(db, r.source_table, r.source_id) : [])];
      if (r.timing_status === "not_documented" && !r.warnings?.some((w) => w.code === "timing_not_documented"))
        out.push({ code: "timing_not_documented", message: `${r.title}: timing not documented, so nothing is scheduled. Confirm it with the care team.` });
      for (const w of r.warnings || []) {
        // appointment prep is relevant only around the appointment itself
        if (w.code === "appointment_prep" && !(r.recurrence?.date >= startDate && r.recurrence?.date <= addDays(endDate, 7))) continue;
        out.push({ code: w.code, message: w.message });
      }
      if (r.blocked_reason) out.push({ code: "blocked", message: `${r.title}: ${r.blocked_reason}` });
      return out.map((w) => ({ ...w, requirement_id: r.id, category: r.category, title: r.title, citations: cites }));
    });
  return {
    range: { start: lo, end: hi },
    now: nowLocal,
    medication_role: medicationRole,
    tasks,
    conflicts: rangeViolations.filter((v) => v.severity === "error"),
    warnings: [
      ...rangeViolations.filter((v) => v.severity === "warning"),
      ...reqWarnings,
      ...(ctx.calendar.assumedDuty ? [{ code: "assumed_duty_hours", message: "No duty hours are documented; 07:00-21:00 is assumed. Add your availability to improve the schedule." }] : []),
    ],
    availability: calendarIntervals(ctx.calendar, startDate, endDate),
    pending_proposals: listPendingProposals(db, patientId),
    // "Did my change stick?": what was approved or turned down in the last day, after any refresh.
    recent_changes: listRecentDecisions(db, patientId, new Date(Date.now() - 24 * 3600 * 1000).toISOString()),
    as_needed: reqs
      .filter((r) => r.active && r.constraint_type === "as_needed")
      .map((r) => ({ requirement_id: r.id, title: r.title, category: r.category, instructions: r.instructions, linked_table: r.linked_table, linked_id: r.linked_id, constraint_basis: r.constraint_basis })),
  };
}

/**
 * Tasks with no status recorded past their deadline or start (+ grace): still 'scheduled', or auto-marked
 * missed because nobody checked them off (server/scheduling/auto-missed.js) — those still need a status.
 */
export function findOverdueTasks({ db, patientId, nowLocal = null, graceMinutes = DEFAULT_GRACE, lookbackHours = 36 }) {
  nowLocal ??= patientNow(db, patientId);
  const from = toLocal(abs(nowLocal) - lookbackHours * 60);
  return plainAll(
    db
      .prepare(
        `SELECT * FROM tasks WHERE patient_id = ? AND (status = 'scheduled' OR (status = 'missed' AND auto_missed_for = start_at))
         AND constraint_type != 'as_needed' AND category != 'break'
         AND (start_at >= ? OR latest_end >= ?) AND start_at <= ? ORDER BY start_at, priority, id`,
      )
      .all(patientId, from, from, nowLocal),
  )
    .map(taskFromRow)
    .filter((t) => (flexibleDeadline(t) ?? t.start) >= from && isPastDue(t, nowLocal, graceMinutes))
    .map((t) => ({
      id: t.id,
      title: t.title,
      category: t.category,
      start_at: t.start,
      duration_minutes: t.duration,
      deadline_at: flexibleDeadline(t),
      overdue_minutes: abs(nowLocal) - abs(flexibleDeadline(t) ?? t.start),
      medication: isMedication(t),
      medication_id: isMedication(t) ? t.linked_id : null,
      clinical: isClinical(t),
      constraint_type: t.constraint_type,
      priority: t.priority,
      auto_missed: t.status === "missed",
    }));
}

/** Tasks in a range (rows with parsed JSON). start/end: dates (inclusive) or local datetimes (end exclusive). */
export function getScheduleRange({ db, patientId, start, end }) {
  const [lo, hi] = rangeBounds(start, end);
  return loadTaskRows(db, patientId, lo, hi).map((r) => ({ ...r, dependencies: parseJson(r.dependencies_json, []), warnings: parseJson(r.warnings_json, []) }));
}

// ---------------------------------------------------------------- summaries
const NOT_CLINICAL =
  "Operational summary of the schedule (what was planned, done and still open). It is not a clinical record or care log; medication administration is recorded separately.";

function counts(tasks, nowLocal) {
  const c = { planned: 0, completed: 0, outstanding: 0, overdue: 0, missed: 0, skipped: 0, carried_forward: 0, blocked: 0 };
  for (const t of tasks) {
    if (t.status === "cancelled" || t.category === "break") continue;
    c.planned++;
    if (t.status === "completed") c.completed++;
    else if (t.status === "missed") c.missed++;
    else if (t.status === "skipped") c.skipped++;
    else if (t.status === "carried_forward") c.carried_forward++;
    else if (t.status === "blocked") c.blocked++;
    else if (t.status === "scheduled") {
      if (isPastDue(t, nowLocal, DEFAULT_GRACE)) c.overdue++;
      else c.outstanding++;
    }
  }
  return c;
}

function concernsFor(db, patientId, tasks, violations, nowLocal) {
  const out = [];
  const errors = violations.filter((v) => v.severity === "error");
  for (const v of errors.slice(0, 10)) out.push({ kind: "conflict", message: v.message, task_ids: v.task_ids });
  for (const t of tasks.filter((x) => x.status === "blocked")) out.push({ kind: "blocked", message: `${t.title} (${t.start.slice(11, 16)}) is on hold: ${t.status_reason}`, task_ids: [t.id] });
  for (const t of tasks.filter((x) => x.status === "scheduled" && x.category !== "break" && isPastDue(x, nowLocal, DEFAULT_GRACE)))
    out.push({ kind: "overdue", message: `${t.title} was due at ${(flexibleDeadline(t) ?? t.start).replace("T", " ")}.`, task_ids: [t.id] });
  for (const t of tasks.filter((x) => x.status === "missed")) out.push({ kind: "missed", message: `${t.title} (${t.start.replace("T", " ")}) was marked missed.`, task_ids: [t.id] });
  for (const r of loadRequirements(db, patientId).filter((x) => x.timing_status === "not_documented"))
    out.push({ kind: "timing_not_documented", message: `${r.title}: timing not documented; nothing is scheduled.`, requirement_id: r.id });
  const disc = db.prepare("SELECT COUNT(*) n, SUM(severity = 'safety_critical') sc FROM discrepancies WHERE patient_id = ? AND status = 'open'").get(patientId);
  if (disc.n) out.push({ kind: "open_discrepancies", message: `${disc.n} open discrepancies in the records${disc.sc ? ` (${disc.sc} safety-critical)` : ""} need clarification.`, count: disc.n });
  return out;
}

function appointmentsFrom(tasks) {
  return tasks
    .filter((t) => t.category === "appointment" && ["scheduled", "blocked"].includes(t.status))
    .map((t) => ({ id: t.id, title: t.title, start_at: t.start, duration_minutes: t.duration, instructions: t.instructions, warnings: t.warnings, status: t.status }));
}

export function buildDailySummary({ db, patientId, caregiverId, date, nowLocal = null }) {
  nowLocal ??= patientNow(db, patientId);
  const ctx = loadContext(db, { patientId, caregiverId, startDate: date, endDate: addDays(date, 7) });
  const day = ctx.tasks.filter((t) => t.start.slice(0, 10) === date);
  const violations = validateTasks({ tasks: ctx.tasks, external: ctx.external, calendar: ctx.calendar }).filter((v) => v.task_keys.some((k) => day.some((t) => t.key === k)));
  const upcoming = ctx.tasks.filter((t) => t.start.slice(0, 10) >= date && t.start.slice(0, 10) <= addDays(date, 7));
  const meals = mealPlanLookup(db, patientId, date, date);
  return {
    kind: "daily",
    date,
    now: nowLocal,
    counts: counts(day, nowLocal),
    by_category: Object.fromEntries(
      Object.keys(CATEGORIES)
        .map((c) => [c, counts(day.filter((t) => t.category === c), nowLocal)])
        .filter(([, v]) => v.planned > 0),
    ),
    completed: day.filter((t) => t.status === "completed").map((t) => ({ id: t.id, title: t.title, start_at: t.start })),
    outstanding: day.filter((t) => t.status === "scheduled" && t.category !== "break").map((t) => ({ id: t.id, title: t.title, start_at: t.start, category: t.category })),
    missed: day.filter((t) => t.status === "missed").map((t) => ({ id: t.id, title: t.title, start_at: t.start })),
    meals: day.filter((t) => t.category === "meal" && t.status !== "cancelled").map((t) => ({ id: t.id, title: t.title, start_at: t.start, planned: meals.get(`${date}|${t.linked_id}`)?.map((m) => m.title) || [] })),
    upcoming_appointments: appointmentsFrom(upcoming),
    concerns: concernsFor(db, patientId, day, violations, nowLocal),
    note: NOT_CLINICAL,
  };
}

export function buildWeeklySummary({ db, patientId, caregiverId, date, nowLocal = null }) {
  nowLocal ??= patientNow(db, patientId);
  const monday = mondayOf(date);
  const sunday = addDays(monday, 6);
  const ctx = loadContext(db, { patientId, caregiverId, startDate: monday, endDate: addDays(sunday, 7) });
  const week = ctx.tasks.filter((t) => t.start >= `${monday}T00:00` && t.start < `${addDays(sunday, 1)}T00:00`);
  const keys = new Set(week.map((t) => t.key));
  const violations = validateTasks({ tasks: ctx.tasks, external: ctx.external, calendar: ctx.calendar }).filter((v) => v.task_keys.some((k) => keys.has(k)));
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    days.push({ date: d, counts: counts(week.filter((t) => t.start.slice(0, 10) === d), nowLocal) });
  }
  const snapshot = db.prepare("SELECT generated_at, task_count, algorithm FROM schedule_snapshots WHERE patient_id = ? AND week_start = ? AND (caregiver_id = ? OR ? IS NULL) ORDER BY generated_at DESC LIMIT 1").get(patientId, monday, caregiverId, caregiverId);
  const byCat = {};
  for (const c of Object.keys(CATEGORIES)) {
    const k = counts(week.filter((t) => t.category === c), nowLocal);
    if (k.planned) byCat[c] = { ...k, completion_rate: k.planned ? Math.round((k.completed / k.planned) * 100) / 100 : null };
  }
  return {
    kind: "weekly",
    week_start: monday,
    week_end: sunday,
    now: nowLocal,
    counts: counts(week, nowLocal),
    by_category: byCat,
    days,
    upcoming_appointments: appointmentsFrom(ctx.tasks.filter((t) => t.start.slice(0, 10) >= monday && t.start.slice(0, 10) <= addDays(sunday, 7))),
    concerns: concernsFor(db, patientId, week, violations, nowLocal),
    snapshot: snapshot ? { ...snapshot } : null,
    note: NOT_CLINICAL,
  };
}
