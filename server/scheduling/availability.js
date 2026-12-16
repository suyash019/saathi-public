// Caregiver availability -> a calendar of duty time, breaks, sleep and time off.
//
// caregiver_availability rows (kind duty|break|sleep|off) are either weekly (day_of_week 0-6),
// date-specific (date) or daily (neither). For a given date, date-specific rows of a kind replace
// the weekly/daily rows of that kind. Rows whose end <= start cross midnight (e.g. sleep 22:00-06:00).
// With no duty rows at all the caregiver is ASSUMED on duty 07:00-21:00 and every result says so.
import { plainAll } from "../db/connection.js";
import { addDays, dayOfWeek, intervalOn, mergeIntervals, subtractIntervals, dayStart, toLocal } from "./time.js";

export const ASSUMED_DUTY = { start: "07:00", end: "21:00" };

/**
 * @typedef {object} BreakInterval
 * @property {number} start
 * @property {number} end
 * @property {string|null} availability_id
 * @property {string|null} source
 * @property {boolean} hard   from the service agreement
 */

/**
 * @typedef {object} Calendar
 * @property {string[]} dates
 * @property {[number,number][]} duty       merged duty intervals (absolute minutes)
 * @property {BreakInterval[]} breaks
 * @property {[number,number][]} sleep
 * @property {[number,number][]} off
 * @property {boolean} assumedDuty
 * @property {(date:string)=>[number,number]|null} dayBounds   earliest duty start / latest duty end starting on that date
 * @property {(s:number,e:number)=>boolean} inDuty
 */

export function loadAvailabilityRows(db, caregiverId, patientId) {
  if (!caregiverId) return [];
  return plainAll(
    db
      .prepare(
        `SELECT * FROM caregiver_availability WHERE caregiver_id = ? AND (patient_id IS NULL OR patient_id = ?)
         ORDER BY kind, COALESCE(date, ''), COALESCE(day_of_week, -1), start_time, id`,
      )
      .all(caregiverId, patientId),
  );
}

export const isServiceAgreement = (row) => /service[_ ]?agreement|contract/i.test(row?.source || "");

function rowsFor(rows, kind, date) {
  const ofKind = rows.filter((r) => r.kind === kind);
  const specific = ofKind.filter((r) => r.date === date);
  if (specific.length) return specific;
  const dow = dayOfWeek(date);
  return ofKind.filter((r) => !r.date && (r.day_of_week === null || r.day_of_week === undefined || r.day_of_week === dow));
}

/**
 * Build the availability calendar for [startDate, startDate+days) plus one day of margin on each side
 * (overnight rows from the previous day still apply).
 * @returns {Calendar}
 */
export function buildCalendar(rows, startDate, days) {
  const dates = [];
  for (let i = -1; i <= days; i++) dates.push(addDays(startDate, i));
  const hasDuty = rows.some((r) => r.kind === "duty");
  let duty = [];
  const breaks = [];
  const sleep = [];
  const off = [];
  for (const date of dates) {
    if (hasDuty) for (const r of rowsFor(rows, "duty", date)) duty.push(intervalOn(date, r.start_time, r.end_time));
    else duty.push(intervalOn(date, ASSUMED_DUTY.start, ASSUMED_DUTY.end));
    for (const r of rowsFor(rows, "break", date)) {
      const [s, e] = intervalOn(date, r.start_time, r.end_time);
      breaks.push({ start: s, end: e, availability_id: r.id ?? null, source: r.source ?? null, hard: isServiceAgreement(r), date });
    }
    for (const r of rowsFor(rows, "sleep", date)) sleep.push(intervalOn(date, r.start_time, r.end_time));
    for (const r of rowsFor(rows, "off", date)) off.push(intervalOn(date, r.start_time, r.end_time));
  }
  duty = subtractIntervals(mergeIntervals(duty), off);
  // A break belongs to a working day. On a day the caregiver is off entirely, the break rows of the
  // weekly agreement do not apply (otherwise the relief day shows "your break" for someone not there).
  const worksOn = (date) => duty.some(([s, e]) => s < dayStart(date) + 1440 && e > dayStart(date));
  const workingBreaks = breaks.filter((b) => worksOn(b.date));
  return makeCalendar({ dates: dates.slice(1, -1), duty, breaks: workingBreaks, sleep: mergeIntervals(sleep), off: mergeIntervals(off), assumedDuty: !hasDuty });
}

/** Attach query helpers to plain calendar data. */
export function makeCalendar(data) {
  const cal = {
    ...data,
    dayBounds(date) {
      const d0 = dayStart(date);
      const d1 = d0 + 1440;
      const mine = data.duty.filter(([s]) => s >= d0 && s < d1);
      if (!mine.length) return null;
      return [Math.min(...mine.map((i) => i[0])), Math.max(...mine.map((i) => i[1]))];
    },
    inDuty(s, e) {
      return data.duty.some(([ds, de]) => s >= ds && e <= de);
    },
    dutyOn(date) {
      const d0 = dayStart(date);
      return data.duty.filter(([s, e]) => s < d0 + 1440 && e > d0);
    },
    // Planning hours for a date. The patient's care still happens on the caregiver's day off (a relief
    // caregiver covers it), so planning uses the usual waking hours instead of stacking every task at
    // one fallback time. Validation still uses dutyOn/inDuty, so "outside your duty hours" stays visible.
    coverDutyOn(date) {
      const mine = cal.dutyOn(date);
      return mine.length ? mine : [intervalOn(date, ASSUMED_DUTY.start, ASSUMED_DUTY.end)];
    },
    coverBounds(date) {
      return cal.dayBounds(date) || intervalOn(date, ASSUMED_DUTY.start, ASSUMED_DUTY.end);
    },
    isOffDay(date) {
      return !data.assumedDuty && cal.dutyOn(date).length === 0;
    },
  };
  return cal;
}

/** Serializable view of the calendar for the UI (background events). */
export function calendarIntervals(cal, startDate, endDate) {
  const lo = dayStart(startDate);
  const hi = dayStart(addDays(endDate, 1));
  const inRange = ([s, e]) => e > lo && s < hi;
  const out = [];
  for (const iv of cal.duty) if (inRange(iv)) out.push({ kind: "duty", start: toLocal(iv[0]), end: toLocal(iv[1]), assumed: cal.assumedDuty });
  for (const b of cal.breaks) if (inRange([b.start, b.end])) out.push({ kind: "break", start: toLocal(b.start), end: toLocal(b.end), source: b.source, hard: b.hard, availability_id: b.availability_id });
  for (const iv of cal.sleep) if (inRange(iv)) out.push({ kind: "sleep", start: toLocal(iv[0]), end: toLocal(iv[1]) });
  for (const iv of cal.off) if (inRange(iv)) out.push({ kind: "off", start: toLocal(iv[0]), end: toLocal(iv[1]) });
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

/**
 * Protected intervals (caregiver breaks and sleep). A break that is represented by a break task
 * (generated from the same availability row on the same date, or created manually) is protected
 * where the task is, not where the row says, so moved soft breaks stay consistent.
 * @param {Calendar} cal
 * @param {import('./model.js').SchedTask[]} breakTasks  active break tasks
 */
export function protectedIntervals(cal, breakTasks = []) {
  const represented = new Set(breakTasks.filter((t) => t.linked_table === "caregiver_availability").map((t) => `${t.linked_id}|${t.date}`));
  const out = [];
  for (const b of cal.breaks) {
    if (represented.has(`${b.availability_id}|${b.date}`)) continue;
    out.push({ start: b.start, end: b.end, kind: "break", hard: b.hard, label: "your break" });
  }
  for (const t of breakTasks) {
    if (!t.start) continue;
    const s = Date.parse(`${t.start}:00Z`) / 60000;
    out.push({ start: s, end: s + t.duration, kind: "break", hard: t.constraint_type === "hard", label: "your break", task_key: t.key });
  }
  for (const [s, e] of cal.sleep) out.push({ start: s, end: e, kind: "sleep", hard: true, label: "your sleep time" });
  return out;
}
