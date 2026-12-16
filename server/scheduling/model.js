// Task and constraint representation for the scheduler.
//
// Everything here is plain data + pure functions so the scheduling algorithm can be replaced
// without touching persistence (see docs/scheduling-architecture.md, "Extension points").
//
//   care_requirements row --(requirementFromRow)--> Requirement
//   Requirement x date    --(expandRequirement)---> SchedTask candidates (start may be null)
//   tasks row             --(taskFromRow)---------> SchedTask (stored)
//   SchedTask             --(taskToColumns)-------> tasks columns
import { parseJson, toJson } from "../lib/util.js";
import { CATEGORIES, normalizeCategory } from "./categories.js";
import { abs, toLocal, at, dateOf, intervalOn, roundTo, dayOfWeek, addDays, mondayOf } from "./time.js";

/**
 * A dependency of one task on another (today: a medication anchored to a meal).
 * @typedef {object} Dependency
 * @property {'anchor'} kind
 * @property {string} requirement_id        requirement of the anchor task (e.g. the breakfast requirement)
 * @property {string} [occurrence_key]      anchor occurrence (filled when the task is expanded)
 * @property {string} [anchor]              'breakfast' | 'lunch' | 'dinner' | 'snack'
 * @property {'offset'|'within'|'before'|'after'} mode
 *   offset: start = anchor.start + offset_minutes (± tolerance)            e.g. "30 min before breakfast"
 *   within: anchor.start - tol <= start <= anchor.end                      e.g. "with breakfast"
 *   before: end <= anchor.start + tol (no interval documented)             e.g. "before breakfast"
 *   after:  start >= anchor.end - tol (no interval documented)             e.g. "after dinner"
 * @property {number} offset_minutes
 * @property {number} tolerance_minutes    validation rounding tolerance, NOT a clinical window
 * @property {string} [basis]
 */

/**
 * Recurring care requirement (task template) as stored in care_requirements.
 * @typedef {object} Requirement
 * @property {string} id
 * @property {string} patient_id
 * @property {string} category
 * @property {string} title
 * @property {string|null} description
 * @property {{freq:'daily'|'weekly'|'once'|'as_needed', days?:number[], times_per_day?:number, times?:string[], windows?:{start:string,end:string,target?:string}[], spread?:'duty_day', date?:string, start?:string, until?:string}} recurrence
 * @property {number|null} duration_minutes
 * @property {'documented'|'estimated'|'caregiver'|null} duration_source
 * @property {string|null} fixed_time                 'HH:MM'
 * @property {{start:string,end:string,target?:string}|null} preferred_window   'HH:MM' bounds
 * @property {{start:string,end:string}|null} allowed_window                     'HH:MM' bounds (documented hard window)
 * @property {'hard'|'soft'|'flexible'|'as_needed'} constraint_type
 * @property {string|null} constraint_basis
 * @property {number} priority
 * @property {boolean} requires_attention
 * @property {boolean} can_reschedule
 * @property {boolean} can_skip
 * @property {string|null} instructions
 * @property {string|null} linked_table
 * @property {string|null} linked_id
 * @property {string} origin
 * @property {boolean} active
 * @property {string|null} derivation_key
 * @property {string|null} source_table
 * @property {string|null} source_id
 * @property {string|null} caregiver_id
 * @property {Dependency[]} dependencies
 * @property {string} timing_status
 * @property {string|null} blocked_reason
 * @property {object[]} warnings
 */

/**
 * One schedulable task instance. The scheduler only sees these objects.
 * @typedef {object} SchedTask
 * @property {string} key                 identity inside a problem: `${requirement_id}|${occurrence_key}` or the task id
 * @property {string|null} id             tasks.id once stored (or pre-assigned before insert)
 * @property {string|null} requirement_id
 * @property {string|null} occurrence_key  e.g. '2026-12-01#1' or 'W2026-11-30#1'
 * @property {string} patient_id
 * @property {string|null} caregiver_id
 * @property {string} category
 * @property {string} title
 * @property {string|null} description
 * @property {string|null} instructions
 * @property {string|null} [notes]
 * @property {string} date                 occurrence date 'YYYY-MM-DD'
 * @property {string|null} start           'YYYY-MM-DDTHH:MM' (null until placed)
 * @property {number} duration             minutes
 * @property {'documented'|'estimated'|'caregiver'|null} duration_source
 * @property {string|null} fixed_start     documented start for hard tasks
 * @property {string|null} target          preferred start (candidates only)
 * @property {{start:string,end:string}|null} preferred_window   local datetimes; should contain the task (soft)
 * @property {{start:string,end:string}|null} allowed_window     local datetimes; must contain the task (hard)
 * @property {'hard'|'soft'|'flexible'|'as_needed'} constraint_type
 * @property {string|null} constraint_basis
 * @property {number} priority             1 = highest
 * @property {boolean} requires_attention  occupies the caregiver's attention (cannot overlap other attention tasks)
 * @property {boolean} can_reschedule
 * @property {boolean} can_skip
 * @property {Dependency[]} dependencies
 * @property {string|null} linked_table
 * @property {string|null} linked_id
 * @property {string} origin
 * @property {string} status
 * @property {string|null} status_reason
 * @property {boolean} locked
 * @property {boolean} edited
 * @property {boolean} [external]          another patient's task (busy time only)
 * @property {string} [patient_label]      display label for external tasks
 * @property {object[]} warnings
 * @property {number} [version]
 */

export const ACTIVE_STATUSES = new Set(["scheduled", "blocked"]);
export const OCCUPYING_STATUSES = new Set(["scheduled", "blocked", "completed"]);

export const taskKey = (t) => (t.requirement_id && t.occurrence_key ? `${t.requirement_id}|${t.occurrence_key}` : t.id);
export const depKey = (d) => `${d.requirement_id}|${d.occurrence_key}`;
export const startAbs = (t) => abs(t.start);
/** End of the time a task occupies: its planned end, or a later reported actual end (an overrun). */
export const endAbs = (t) => {
  const planned = abs(t.start) + t.duration;
  return t.actual_end ? Math.max(planned, abs(t.actual_end)) : planned;
};
export const endOf = (t) => toLocal(endAbs(t));

export const isMedication = (t) => t.category === "medication" || t.linked_table === "medications";
export const isClinical = (t) =>
  isMedication(t) || Boolean(CATEGORIES[t.category]?.clinical) || ["pt_exercises", "appointments", "medications"].includes(t.linked_table);
export const isHard = (t) => t.constraint_type === "hard";
/** The start time of these tasks comes from documentation and may never be changed by an edit or an agent. */
export const isTimeLocked = (t) => isHard(t) || isMedication(t);
// A flexible block is a suggestion. Only the documented window sets a deadline.
// Accept both scheduling tasks and the small task rows used by the background jobs.
export function flexibleDeadline(t) {
  if (isTimeLocked(t) || isClinical(t) || t.constraint_type === "as_needed") return null;
  return t.allowed_window?.end ?? (t.earliest_start && t.latest_end ? t.latest_end : null);
}

export function isPastDue(t, nowLocal, graceMinutes) {
  const deadline = flexibleDeadline(t);
  return deadline ? deadline < nowLocal : abs(t.start ?? t.start_at) + graceMinutes < abs(nowLocal);
}
export const isBreak = (t) => t.category === "break";
export const isActive = (t) => ACTIVE_STATUSES.has(t.status);

/** True when two tasks are linked by a dependency (in either direction). */
export function dependsOn(a, b) {
  if (!b.requirement_id || !b.occurrence_key) return false;
  return (a.dependencies || []).some((d) => d.requirement_id === b.requirement_id && d.occurrence_key === b.occurrence_key);
}

/**
 * May these two tasks overlap in time? (Attention rules; see docs/scheduling-architecture.md.)
 *  - a task that does not require attention can overlap anything
 *  - different caregivers can work in parallel unless the child is needed in both places
 *  - a task may overlap the task it is anchored to ("with breakfast")
 *  - medication reminders of the same patient may overlap each other (one med pass)
 *  - a medication reminder may overlap a meal of the same patient (med pass at mealtime);
 *    documented food instructions are checked separately (food_instruction warning)
 *  - a medication reminder may overlap companionship time with the same patient
 */
export function canOverlap(a, b, sharedChildActivity = false) {
  if (!a.requires_attention || !b.requires_attention) return true;
  if (!sharedChildActivity && a.caregiver_id && b.caregiver_id && a.caregiver_id !== b.caregiver_id) return true;
  if (dependsOn(a, b) || dependsOn(b, a)) return true;
  if (a.patient_id === b.patient_id) {
    if (isMedication(a) && isMedication(b)) return true;
    if ((isMedication(a) && b.category === "meal") || (isMedication(b) && a.category === "meal")) return true;
    // A medication reminder during companionship time is one visit, not two jobs at once.
    if ((isMedication(a) && b.category === "companionship") || (isMedication(b) && a.category === "companionship")) return true;
  }
  return false;
}

/** The generator may (re)place this stored task. Everything else is fixed. */
export function isGeneratorMovable(t, nowLocal) {
  if (!isActive(t)) return false;
  if (t.locked || t.edited) return false;
  if (t.origin !== "generated") return false;
  if (nowLocal && t.start && t.start < nowLocal) return false;
  return true;
}

// ---------------------------------------------------------------- rows <-> objects
const bool = (v) => v === 1 || v === true;

/** @returns {Requirement} */
export function requirementFromRow(row) {
  return {
    ...row,
    category: normalizeCategory(row.category),
    recurrence: parseJson(row.recurrence_json, { freq: "daily" }) || { freq: "daily" },
    preferred_window: parseJson(row.preferred_window_json),
    allowed_window: parseJson(row.allowed_window_json),
    requires_attention: bool(row.requires_attention),
    can_reschedule: bool(row.can_reschedule),
    can_skip: bool(row.can_skip),
    active: bool(row.active),
    dependencies: parseJson(row.dependencies_json, []) || [],
    warnings: parseJson(row.warnings_json, []) || [],
    timing_status: row.timing_status || "documented",
  };
}

/** @returns {SchedTask} */
export function taskFromRow(row) {
  const t = {
    id: row.id,
    requirement_id: row.requirement_id,
    occurrence_key: row.occurrence_key,
    patient_id: row.patient_id,
    caregiver_id: row.caregiver_id,
    category: normalizeCategory(row.category),
    title: row.title,
    description: row.description,
    instructions: row.instructions,
    notes: row.notes ?? null,
    date: occurrenceDate(row.occurrence_key) ?? dateOf(row.start_at),
    start: row.start_at,
    duration: row.duration_minutes,
    duration_source: row.duration_source ?? null,
    fixed_start: row.fixed_start ?? null,
    target: null,
    preferred_window: row.preferred_start && row.preferred_end ? { start: row.preferred_start, end: row.preferred_end } : null,
    allowed_window: row.earliest_start && row.latest_end ? { start: row.earliest_start, end: row.latest_end } : null,
    constraint_type: row.constraint_type,
    constraint_basis: row.constraint_basis ?? null,
    priority: row.priority,
    requires_attention: bool(row.requires_attention),
    can_reschedule: bool(row.can_reschedule),
    can_skip: bool(row.can_skip),
    dependencies: parseJson(row.dependencies_json, []) || [],
    linked_table: row.linked_table,
    linked_id: row.linked_id,
    origin: row.origin,
    status: row.status,
    status_reason: row.status_reason,
    locked: bool(row.locked),
    edited: Boolean(row.edited_at),
    warnings: parseJson(row.warnings_json, []) || [],
    version: row.version,
    completed_at: row.completed_at,
    actual_end: row.actual_end ?? null,
    carried_from_task_id: row.carried_from_task_id ?? null,
  };
  t.key = taskKey(t);
  return t;
}

/** Column values for INSERT/UPDATE of a tasks row (scheduling-owned fields only). */
export function taskToColumns(t) {
  return {
    caregiver_id: t.caregiver_id ?? null,
    requirement_id: t.requirement_id ?? null,
    occurrence_key: t.occurrence_key ?? null,
    category: t.category,
    title: t.title,
    description: t.description ?? null,
    start_at: t.start,
    duration_minutes: t.duration,
    duration_source: t.duration_source ?? null,
    preferred_start: t.preferred_window?.start ?? null,
    preferred_end: t.preferred_window?.end ?? null,
    earliest_start: t.allowed_window?.start ?? null,
    latest_end: t.allowed_window?.end ?? null,
    fixed_start: t.fixed_start ?? null,
    constraint_type: t.constraint_type,
    constraint_basis: t.constraint_basis ?? null,
    priority: t.priority,
    status: t.status,
    status_reason: t.status_reason ?? null,
    can_reschedule: t.can_reschedule ? 1 : 0,
    can_skip: t.can_skip ? 1 : 0,
    requires_attention: t.requires_attention ? 1 : 0,
    dependencies_json: t.dependencies?.length ? toJson(t.dependencies) : null,
    linked_table: t.linked_table ?? null,
    linked_id: t.linked_id ?? null,
    instructions: t.instructions ?? null,
    warnings_json: t.warnings?.length ? toJson(t.warnings) : null,
  };
}

/** '2026-12-01#2' -> '2026-12-01'; 'W2026-11-30#1' -> null (week-floating). */
export function occurrenceDate(key) {
  if (!key) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(key);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------- durations
/**
 * Estimated minutes for a PT exercise when no duration is documented:
 * sets x reps x (hold + ~4 s per rep) + 60 s rest between sets + 2 min setup, rounded up to 5, min 5.
 */
export function estimateExerciseDuration(ex) {
  const sets = ex.sets || 1;
  const reps = ex.reps || 10;
  const hold = ex.hold_seconds || 0;
  const seconds = sets * reps * (hold + 4) + Math.max(0, sets - 1) * 60 + 120;
  return Math.max(5, Math.ceil(seconds / 60 / 5) * 5);
}

export const defaultDuration = (category) => CATEGORIES[normalizeCategory(category)].defaultDuration;
export const defaultPriority = (category) => CATEGORIES[normalizeCategory(category)].defaultPriority;

// ---------------------------------------------------------------- recurrence expansion
/** Does a (non-floating) recurrence produce occurrences on this date? */
export function recurrenceMatches(rec, date) {
  if (!rec) return false;
  if (rec.start && date < rec.start) return false;
  if (rec.until && date > rec.until) return false;
  const days = Array.isArray(rec.days) && rec.days.length ? rec.days : null;
  switch (rec.freq) {
    case "once":
      return rec.date === date;
    case "as_needed":
      return false;
    case "weekly":
      return days ? days.includes(dayOfWeek(date)) : false;
    default:
      return days ? days.includes(dayOfWeek(date)) : true;
  }
}

/** Weekly requirement without documented days: one occurrence per week, the scheduler picks the day. */
export const isWeekFloating = (rec) => rec?.freq === "weekly" && !(Array.isArray(rec.days) && rec.days.length);

/**
 * Expand requirements into task candidates over the horizon.
 * @param {Requirement[]} requirements  active, schedulable requirements
 * @param {string[]} dates             horizon dates
 * @param {import('./availability.js').Calendar} calendar
 * @param {{patientId:string, caregiverId:string}} ids
 * @returns {SchedTask[]}
 */
export function expandRequirements(requirements, dates, calendar, ids) {
  const out = [];
  for (const req of requirements) {
    const rec = req.recurrence || { freq: "daily" };
    if (rec.freq === "as_needed" || req.constraint_type === "as_needed") continue;
    if (isWeekFloating(rec)) {
      const weeks = [...new Set(dates.map(mondayOf))];
      for (const monday of weeks) {
        const weekDates = dates.filter((d) => mondayOf(d) === monday && (!rec.start || d >= rec.start) && (!rec.until || d <= rec.until));
        if (!weekDates.length) continue;
        // Only generate when the horizon covers the week's remaining days (avoid squeezing into a partial week twice).
        const n = Math.max(1, rec.times_per_day || 1);
        for (let i = 1; i <= n; i++) {
          const t = baseTask(req, weekDates[0], `W${monday}#${i}`, ids);
          const first = calendar.coverBounds(weekDates[0]);
          const last = calendar.coverBounds(weekDates[weekDates.length - 1]);
          t.preferred_window = {
            start: first ? toLocal(first[0]) : at(weekDates[0], "00:00"),
            end: last ? toLocal(last[1]) : at(addDays(weekDates[weekDates.length - 1], 1), "00:00"),
          };
          t.week_dates = weekDates;
          applyAllowed(t, req, weekDates[0]);
          out.push(t);
        }
      }
      continue;
    }
    for (const date of dates) {
      if (!recurrenceMatches(rec, date)) continue;
      out.push(...expandOnDate(req, date, calendar, ids));
    }
  }
  return out;
}

function baseTask(req, date, occurrenceKey, ids) {
  const t = {
    id: null,
    requirement_id: req.id,
    occurrence_key: occurrenceKey,
    patient_id: ids.patientId,
    caregiver_id: req.caregiver_id || ids.caregiverId,
    category: req.category,
    title: req.title,
    description: req.description ?? null,
    instructions: req.instructions ?? null,
    date,
    start: null,
    duration: req.duration_minutes || defaultDuration(req.category),
    duration_source: req.duration_minutes ? req.duration_source || "documented" : "estimated",
    fixed_start: null,
    target: null,
    preferred_window: null,
    allowed_window: null,
    constraint_type: req.constraint_type,
    constraint_basis: req.constraint_basis ?? null,
    priority: req.priority ?? defaultPriority(req.category),
    requires_attention: req.requires_attention,
    can_reschedule: req.can_reschedule,
    can_skip: req.can_skip,
    dependencies: (req.dependencies || []).map((d) => ({ ...d, occurrence_key: d.occurrence_key ?? `${date}#1` })),
    linked_table: req.linked_table ?? null,
    linked_id: req.linked_id ?? null,
    origin: "generated",
    status: req.blocked_reason ? "blocked" : "scheduled",
    status_reason: req.blocked_reason ?? null,
    locked: false,
    edited: false,
    warnings: [],
    blocked: Boolean(req.blocked_reason),
  };
  t.key = taskKey(t);
  return t;
}

function applyAllowed(t, req, date) {
  if (req.allowed_window?.start && req.allowed_window?.end) {
    const [s, e] = intervalOn(date, req.allowed_window.start, req.allowed_window.end);
    t.allowed_window = { start: toLocal(s), end: toLocal(e) };
  }
}

function windowOn(date, w, duration = 30) {
  if (w.start === w.end || !w.end) {
    // A single documented/preferred time (zero-width window): ±30 min around it.
    const t = abs(at(date, w.start));
    return { start: toLocal(t - 30), end: toLocal(t + duration + 30), target: toLocal(t) };
  }
  const [s, e] = intervalOn(date, w.start, w.end);
  const target = w.target ? abs(at(date, w.target)) : s;
  return { start: toLocal(s), end: toLocal(e), target: toLocal(target < s ? target + 1440 : target) };
}

/** Occurrences of a requirement on one date. */
export function expandOnDate(req, date, calendar, ids) {
  const rec = req.recurrence || {};
  let n = Math.max(1, rec.times_per_day || (Array.isArray(rec.times) ? rec.times.length : 1));
  // N times a day but only one documented time/window: the first occurrence uses it. A hard
  // requirement never gets invented extra times (only the documented occurrence is generated);
  // soft/flexible ones spread the remaining occurrences across the duty day.
  const single = n > 1 && !rec.times?.length && !rec.windows?.length && Boolean(req.fixed_time || req.preferred_window);
  if (single && req.constraint_type === "hard") n = 1;
  const out = [];
  const spreadWindows = rec.spread === "duty_day" || (single && n > 1) ? spreadAcrossDay(calendar.coverBounds(date), n, req.duration_minutes || defaultDuration(req.category)) : null;
  for (let i = 1; i <= n; i++) {
    const t = baseTask(req, date, `${date}#${i}`, ids);
    applyAllowed(t, req, date);
    const first = n === 1 || (single && i === 1);
    const time = Array.isArray(rec.times) && rec.times[i - 1] ? rec.times[i - 1] : first ? req.fixed_time : null;
    const win = Array.isArray(rec.windows) && rec.windows[i - 1] ? rec.windows[i - 1] : first ? req.preferred_window : null;
    const relative = (t.dependencies || []).some((d) => d.kind === "anchor");
    if (time) {
      const start = at(date, time);
      if (t.constraint_type === "hard") {
        t.fixed_start = start;
        t.start = start;
        t.target = start;
      } else {
        // Soft task with a preferred clock time (e.g. a routine): ±30 min around it unless a window is given.
        t.target = start;
        if (win) {
          const w = windowOn(date, win, t.duration);
          t.preferred_window = { start: w.start, end: w.end };
        } else t.preferred_window = { start: toLocal(abs(start) - 30), end: toLocal(abs(start) + t.duration + 30) };
      }
    } else if (relative && t.constraint_type === "hard") {
      // Placed relative to its anchor after the anchor is placed.
    } else if (win) {
      const w = windowOn(date, win, t.duration);
      t.preferred_window = { start: w.start, end: w.end };
      t.target = w.target;
    } else if (spreadWindows) {
      const w = spreadWindows[i - 1];
      if (w) {
        t.preferred_window = { start: toLocal(w[0]), end: toLocal(w[1]) };
        t.target = toLocal(w[2]);
      }
    }
    if (t.constraint_type === "hard" && !t.fixed_start && !relative && !t.allowed_window && t.preferred_window) {
      // A documented window with no fixed time behaves as a hard window.
      t.allowed_window = { ...t.preferred_window };
    }
    out.push(t);
  }
  return out;
}

/**
 * Split the caregiver's duty day into n equal segments; each occurrence gets one segment as its
 * preferred window and the segment midpoint (rounded to 15 min) as its target start.
 * @returns {[number,number,number][]} [windowStart, windowEnd, target] in absolute minutes
 */
export function spreadAcrossDay(bounds, n, duration) {
  if (!bounds) return null;
  const [ds, de] = bounds;
  const len = (de - ds) / n;
  const out = [];
  for (let i = 0; i < n; i++) {
    const s = Math.round(ds + i * len);
    const e = Math.round(ds + (i + 1) * len);
    const mid = roundTo((s + e) / 2 - duration / 2, 15);
    out.push([s, e, Math.max(s, Math.min(mid, e - duration))]);
  }
  return out;
}

/** Human-readable label for violations and summaries. */
export const describe = (t) => `${t.title} (${t.start ? t.start.slice(11, 16) : "unscheduled"})`;
