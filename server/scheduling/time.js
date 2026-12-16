// Wall-clock time helpers for the scheduler.
//
// All scheduling happens in the patient's local wall-clock time ('YYYY-MM-DDTHH:MM'), stored as
// strings. Internally the engine converts them to integer "absolute minutes" (minutes since
// 1970-01-01T00:00 of a timezone-free wall clock) so interval arithmetic is plain integer math.
// DST transitions are deliberately ignored (a wall-clock day always has 1440 minutes).
import { addDays, dayOfWeek, toMinutes, fromMinutes } from "../lib/util.js";

export const LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 'YYYY-MM-DDTHH:MM' -> absolute minutes. */
export const abs = (local) => Date.parse(`${local}:00Z`) / 60000;
/** absolute minutes -> 'YYYY-MM-DDTHH:MM'. */
export const toLocal = (mins) => new Date(mins * 60000).toISOString().slice(0, 16);
export const at = (date, hhmm) => `${date}T${hhmm}`;
export const dateOf = (local) => local.slice(0, 10);
export const timeOf = (local) => local.slice(11, 16);
export const dayStart = (date) => abs(`${date}T00:00`);

export function datesInRange(startDate, days) {
  const out = [];
  for (let i = 0; i < days; i++) out.push(addDays(startDate, i));
  return out;
}

/** Monday on or before the date (ISO week start). */
export function mondayOf(date) {
  const dow = dayOfWeek(date);
  return addDays(date, -((dow + 6) % 7));
}

export const overlaps = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;
export const roundTo = (m, step) => Math.round(m / step) * step;
export const ceilTo = (m, step) => Math.ceil(m / step) * step;

/** HH:MM on a date plus optional offset; handles end <= start (crosses midnight). */
export function intervalOn(date, startHHMM, endHHMM) {
  const s = abs(at(date, startHHMM));
  let e = abs(at(date, endHHMM));
  if (e <= s) e += 1440;
  return [s, e];
}

/** Merge overlapping [start,end] intervals (sorted output). */
export function mergeIntervals(list) {
  const sorted = list.filter(([s, e]) => e > s).map(([s, e]) => [s, e]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else out.push(iv);
  }
  return out;
}

/** a minus b (both lists of intervals). */
export function subtractIntervals(a, b) {
  let out = mergeIntervals(a);
  for (const [bs, be] of mergeIntervals(b)) {
    const next = [];
    for (const [s, e] of out) {
      if (be <= s || bs >= e) next.push([s, e]);
      else {
        if (bs > s) next.push([s, bs]);
        if (be < e) next.push([be, e]);
      }
    }
    out = next;
  }
  return out;
}

/** a intersect b. */
export function intersectIntervals(a, b) {
  const out = [];
  for (const [as, ae] of mergeIntervals(a)) for (const [bs, be] of mergeIntervals(b)) {
    const s = Math.max(as, bs);
    const e = Math.min(ae, be);
    if (e > s) out.push([s, e]);
  }
  return mergeIntervals(out);
}

export function fmtTime(local) {
  if (!local) return "";
  return timeOf(local);
}

export { addDays, dayOfWeek, toMinutes, fromMinutes };

/** "2026-12-08T16:30" -> "4:30 PM" (the caregiver-facing clock). */
export function clock(local) {
  const [h, m] = String(local).slice(11, 16).split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Clock time, with the weekday and date when it is not on `refLocal`'s day ("Tue 8 Dec, 4:30 PM"). */
export function when(local, refLocal = null) {
  if (refLocal && String(local).slice(0, 10) === String(refLocal).slice(0, 10)) return clock(local);
  const d = new Date(`${String(local).slice(0, 10)}T12:00:00Z`);
  return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })}, ${clock(local)}`;
}
