// Scheduling engine: a replaceable Scheduler interface and the greedy baseline implementation.
//
//   interface Scheduler {
//     name: string
//     propose(problem: SchedulingProblem) -> { placements, unplaced, warnings, stats }
//     validate(problem, placements) -> violations[]
//   }
//
// The baseline is intentionally simple, deterministic and explainable. It is the reference point
// for the optimization models described in docs/scheduling-architecture.md (time-indexed MILP,
// CP-SAT interval model). To plug in another algorithm implement the interface and call
// setScheduler(new MyScheduler()) (or pass `scheduler` to generateSchedule()).
//
// Greedy phases (each phase sorted deterministically; ties broken by task key):
//   1. hard tasks with a documented clock time        -> exactly at the documented time
//   2. hard tasks with a documented window            -> nearest feasible slot to the window start
//   3. soft caregiver breaks                          -> nearest feasible slot to the documented time
//   4. anchor tasks (meals) that hard tasks depend on -> nearest feasible slot to the preferred time
//                                                        that satisfies fixed dependents
//   5. hard tasks anchored to another task            -> anchor start + documented offset
//   6. soft tasks by priority                         -> preferred time or nearest feasible slot in window
//   7. flexible tasks                                 -> largest free attention gap (worst-fit), earliest on ties
// Feasible = inside duty hours, not in protected time (breaks, sleep), no attention overlap
// (see model.canOverlap), not before `notBefore`. Hard tasks are always placed; their conflicts are
// reported by validation and never resolved by moving them.
import { abs, toLocal, overlaps, ceilTo, dayStart, mergeIntervals, subtractIntervals, intersectIntervals, clock } from "./time.js";
import { depKey, isBreak, isHard, canOverlap, OCCUPYING_STATUSES, isTimeLocked, isActive, endAbs } from "./model.js";
import { protectedIntervals } from "./availability.js";
import { validateTasks } from "./validate.js";

/**
 * @typedef {object} SchedulingProblem
 * @property {string} patientId
 * @property {string} caregiverId
 * @property {string[]} dates                                    horizon dates
 * @property {import('./model.js').SchedTask[]} tasks           tasks to place (start ignored unless fixed_start)
 * @property {import('./model.js').SchedTask[]} fixed           immovable tasks (this patient's kept tasks + other patients' tasks with external=true)
 * @property {import('./availability.js').Calendar} calendar
 * @property {string|null} [notBefore]                           nothing new is placed before this local datetime
 */

/**
 * @typedef {object} Proposal
 * @property {{key:string, start:string, fallback?:boolean}[]} placements
 * @property {{key:string, reason:string, message:string}[]} unplaced
 * @property {{key:string, code:string, message:string}[]} warnings
 * @property {object} stats
 */

const DAY = 1440;
/** How far beyond its preferred window a soft task may be moved before it is reported as a conflict. */
export const WIDEN_MINUTES = 120;
const dayFloor = (m) => Math.floor(m / DAY) * DAY;

/** Busy intervals bucketed by day for fast overlap queries. */
export class BusyIndex {
  constructor() {
    this.buckets = new Map();
  }
  add(task, s, e) {
    const item = { task, s, e };
    for (let d = dayFloor(s); d < e; d += DAY) {
      if (!this.buckets.has(d)) this.buckets.set(d, []);
      this.buckets.get(d).push(item);
    }
    if (e <= s) {
      const d = dayFloor(s);
      if (!this.buckets.has(d)) this.buckets.set(d, []);
      this.buckets.get(d).push(item);
    }
  }
  query(s, e) {
    const out = new Set();
    for (let d = dayFloor(s); d <= dayFloor(Math.max(s, e - 1)); d += DAY) for (const it of this.buckets.get(d) || []) if (overlaps(s, e, it.s, it.e)) out.add(it);
    return [...out];
  }
}

export class GreedyBaselineScheduler {
  constructor({ stepMinutes = 5 } = {}) {
    this.name = "greedy-baseline-v1";
    this.step = stepMinutes;
  }

  /** @param {SchedulingProblem} problem @returns {Proposal} */
  propose(problem) {
    const step = this.step;
    const cal = problem.calendar;
    const notBefore = problem.notBefore ? abs(problem.notBefore) : null;
    const busy = new BusyIndex();
    const placed = new Map(); // key -> { task, s, e }
    const placements = [];
    const unplaced = [];
    const warnings = [];
    const fixedByKey = new Map();

    for (const f of problem.fixed) {
      if (!f.start || !OCCUPYING_STATUSES.has(f.status)) continue;
      const s = abs(f.start);
      busy.add(f, s, endAbs(f));
      fixedByKey.set(f.key, { task: f, s, e: endAbs(f) });
    }
    const tasks = problem.tasks.filter((t) => t.constraint_type !== "as_needed");
    const allBreakTasks = [...problem.fixed.filter((t) => isBreak(t) && isActive(t) && !t.external), ...tasks.filter(isBreak)];
    const prot = protectedIntervals(cal, allBreakTasks);

    const place = (t, s, extra = {}) => {
      placed.set(t.key, { task: t, s, e: s + t.duration });
      busy.add(t, s, s + t.duration);
      if (isBreak(t) && t.requires_attention === false) prot.push({ start: s, end: s + t.duration, kind: "break", hard: isHard(t), label: "your break", task_key: t.key });
      placements.push({ key: t.key, start: toLocal(s), ...extra });
    };

    const today = notBefore !== null ? toLocal(notBefore).slice(0, 10) : null;
    const isToday = (t) => today !== null && t.date === today;

    const feasible = (t, s, e, { ignoreCalendar = false } = {}) => {
      if (notBefore !== null && s < notBefore) return false;
      if (!ignoreCalendar && !isBreak(t) && !cal.inDuty(s, e)) return false;
      if (isBreak(t)) {
        for (const b of busy.query(s, e)) if (b.task.requires_attention && b.task.key !== t.key) return false;
        return true;
      }
      if (!t.requires_attention) return true;
      if (!ignoreCalendar) for (const p of prot) if (p.task_key !== t.key && overlaps(s, e, p.start, p.end)) return false;
      for (const b of busy.query(s, e)) if (b.task.key !== t.key && !canOverlap(t, b.task)) return false;
      return true;
    };

    const region = (t) => {
      if (t.constraint_type === "hard" && t.allowed_window) return [abs(t.allowed_window.start), abs(t.allowed_window.end)];
      let lo;
      let hi;
      if (t.preferred_window) [lo, hi] = [abs(t.preferred_window.start), abs(t.preferred_window.end)];
      else if (t.allowed_window) [lo, hi] = [abs(t.allowed_window.start), abs(t.allowed_window.end)];
      else {
        const b = cal.coverBounds(t.date);
        [lo, hi] = b;
      }
      if (t.allowed_window) {
        lo = Math.max(lo, abs(t.allowed_window.start));
        hi = Math.min(hi, abs(t.allowed_window.end));
      }
      return [lo, hi];
    };

    /** Candidate starts in [lo, hi - dur], nearest to target first (earlier wins ties). */
    const candidates = (lo, hi, dur, target) => {
      const last = hi - dur;
      if (last < lo) return [lo];
      const t0 = Math.min(Math.max(ceilTo(target, step), lo), last);
      const out = [t0];
      const maxK = Math.ceil(Math.max(t0 - lo, last - t0) / step);
      for (let k = 1; k <= maxK; k++) {
        if (t0 - k * step >= lo) out.push(t0 - k * step);
        if (t0 + k * step <= last) out.push(t0 + k * step);
      }
      return out;
    };

    const searchAndPlace = (t, lo, hi, target, { fallbackStart, reason, widen = null }) => {
      for (const s of candidates(lo, hi, t.duration, target)) {
        if (feasible(t, s, s + t.duration)) {
          place(t, s);
          return true;
        }
      }
      // Soft tasks: a preference violation is better than an overlap. Search up to WIDEN_MINUTES
      // around the preferred window (inside duty hours and any hard window), nearest to the preferred time.
      if (widen && (widen[0] < lo || widen[1] > hi)) {
        for (const s of candidates(widen[0], widen[1], t.duration, target)) {
          if (feasible(t, s, s + t.duration)) {
            place(t, s);
            warnings.push({ key: t.key, code: "moved_outside_preferred_window", message: "No free time in the preferred window; placed at the nearest free time instead." });
            return true;
          }
        }
      }
      const fb = fallbackStart ?? target;
      if (isToday(t)) {
        // Generating mid-day: never squeeze leftovers into the rest of today with conflicts.
        unplaced.push({ key: t.key, reason: "no_time_today", message: `No free time left today for ${t.title}; not scheduled for today.` });
        return false;
      }
      if (notBefore !== null && fb < notBefore) {
        unplaced.push({ key: t.key, reason: "past", message: `No time left for ${t.title} after now.` });
        return false;
      }
      place(t, fb, { fallback: true });
      unplaced.push({ key: t.key, reason, message: `No free time found for ${t.title} in its window; placed at ${toLocal(fb).slice(11, 16)} with a conflict to resolve.` });
      warnings.push({ key: t.key, code: "no_free_slot", message: `No conflict-free time was found for this task in its window. Please adjust it.` });
      return false;
    };

    // dependency graph
    const dependentsOf = new Map();
    for (const t of tasks) for (const d of t.dependencies || []) {
      if (d.kind !== "anchor") continue;
      const k = depKey(d);
      if (!dependentsOf.has(k)) dependentsOf.set(k, []);
      dependentsOf.get(k).push({ task: t, dep: d });
    }
    const isRelativeHard = (t) => isHard(t) && !t.fixed_start && (t.dependencies || []).some((d) => d.kind === "anchor");
    const hasHardDependents = (t) => (dependentsOf.get(t.key) || []).some(({ task }) => isHard(task));

    const phase1 = tasks.filter((t) => isHard(t) && t.fixed_start).sort(by((t) => [t.fixed_start, t.priority, t.key]));
    const phase2 = tasks.filter((t) => isHard(t) && !t.fixed_start && !isRelativeHard(t)).sort(by((t) => [t.allowed_window?.start || t.date, t.priority, t.key]));
    const rest = tasks.filter((t) => !isHard(t));
    const phase3 = rest.filter((t) => isBreak(t)).sort(by((t) => [t.target || t.date, t.key]));
    const phase4 = rest.filter((t) => !isBreak(t) && hasHardDependents(t)).sort(by((t) => [t.target || t.date, t.priority, t.key]));
    const phase5 = tasks.filter(isRelativeHard).sort(by((t) => [t.date, t.priority, t.key]));
    const phase6 = rest
      .filter((t) => !isBreak(t) && !hasHardDependents(t) && t.constraint_type === "soft")
      .sort(by((t) => { const [lo, hi] = region(t); return [t.priority, hi - lo, t.target || toLocal(lo), t.key]; }));
    const phase7 = rest.filter((t) => !isBreak(t) && !hasHardDependents(t) && t.constraint_type !== "soft").sort(by((t) => [t.priority, -t.duration, t.key]));

    // 1. documented clock times: always exactly there
    for (const t of phase1) place(t, abs(t.fixed_start));

    // 2. documented windows
    for (const t of phase2) {
      const [lo, hi] = region(t);
      searchAndPlace(t, lo, hi, t.target ? abs(t.target) : lo, { fallbackStart: lo, reason: "window_conflict" });
    }

    // Widened search region for soft tasks: up to WIDEN_MINUTES beyond the preferred window, inside
    // the caregiver's duty day and any documented hard window.
    const widened = (t) => {
      const b = cal.coverBounds(t.date);
      const [plo, phi] = region(t);
      let lo = Math.max(b[0], plo - WIDEN_MINUTES);
      let hi = Math.min(b[1], phi + WIDEN_MINUTES);
      if (t.allowed_window) {
        lo = Math.max(lo, abs(t.allowed_window.start));
        hi = Math.min(hi, abs(t.allowed_window.end));
      }
      return hi - lo >= t.duration ? [lo, hi] : null;
    };

    // 3. soft breaks (caregiver time is protected before ordinary tasks are placed)
    for (const t of phase3) {
      const [lo, hi] = region(t);
      searchAndPlace(t, lo, hi, t.target ? abs(t.target) : lo, { reason: "break_conflict", widen: widened(t) });
    }

    // 4. anchors with hard dependents
    for (const a of phase4) {
      const deps = dependentsOf.get(a.key) || [];
      let [lo, hi] = region(a);
      const target = a.target ? abs(a.target) : lo;
      // fixed dependents constrain the anchor start (strict: zero tolerance when generating)
      let cons = [-Infinity, Infinity];
      for (const { task: dt, dep } of deps) {
        if (!dt.fixed_start) continue;
        const s = abs(dt.fixed_start);
        const r = anchorStartRange(dep, s, dt.duration, a.duration);
        cons = [Math.max(cons[0], r[0]), Math.min(cons[1], r[1])];
      }
      if (cons[0] > -Infinity || cons[1] < Infinity) {
        const clo = Math.max(lo, cons[0]);
        const chi = Math.min(hi - a.duration, cons[1]) + a.duration;
        if (clo <= chi - a.duration) [lo, hi] = [clo, chi];
        else if (cons[0] <= cons[1]) {
          [lo, hi] = [cons[0] === -Infinity ? cons[1] : cons[0], (cons[1] === Infinity ? cons[0] : cons[1]) + a.duration];
          warnings.push({ key: a.key, code: "anchor_outside_preference", message: `${a.title} was placed outside its preferred time so that documented medication timing can be kept.` });
        }
      }
      const relDeps = deps.filter(({ task }) => !task.fixed_start && isHard(task));
      let done = false;
      for (const pass of [false, true]) {
        for (const s of candidates(lo, hi, a.duration, Math.min(Math.max(target, lo), hi - a.duration))) {
          if (!feasible(a, s, s + a.duration)) continue;
          const ok = relDeps.every(({ task, dep }) => {
            const rs = relativeStart(dep, s, a.duration, task.duration);
            return feasible(task, rs, rs + task.duration, { ignoreCalendar: pass });
          });
          if (ok) {
            place(a, s);
            done = true;
            break;
          }
        }
        if (done) break;
      }
      if (!done) searchAndPlace(a, lo, hi, Math.min(Math.max(target, lo), Math.max(lo, hi - a.duration)), { reason: "anchor_conflict" });
    }

    // 5. hard tasks anchored to another task: exactly at the documented relation
    for (const t of phase5) {
      const d = t.dependencies.find((x) => x.kind === "anchor");
      const anchor = placed.get(depKey(d)) || fixedByKey.get(depKey(d));
      if (!anchor) {
        unplaced.push({ key: t.key, reason: "anchor_missing", message: `${t.title} is documented relative to ${d.anchor || "another task"}, which is not scheduled on ${t.date}. No time was invented.` });
        continue;
      }
      const s = relativeStart(d, anchor.s, anchor.task.duration, t.duration);
      if (notBefore !== null && s < notBefore) {
        unplaced.push({ key: t.key, reason: "past", message: `${t.title} would be in the past.` });
        continue;
      }
      place(t, s);
    }

    // 6. soft tasks
    for (const t of phase6) {
      const [lo, hi] = region(t);
      searchAndPlace(t, lo, hi, t.target ? abs(t.target) : lo, { reason: "window_conflict", widen: widened(t) });
    }

    // 7. flexible tasks: worst-fit into free attention gaps
    for (const t of phase7) {
      const days = t.week_dates || [t.date];
      let best = null;
      let partial = null; // largest gap that is too short: least-overlap fallback
      for (const date of days) {
        let reg;
        if (t.week_dates && t.preferred_window) reg = intersectIntervals(cal.coverDutyOn(date), [[abs(t.preferred_window.start), abs(t.preferred_window.end)]]);
        else if (t.allowed_window) reg = [[abs(t.allowed_window.start), abs(t.allowed_window.end)]];
        else reg = intersectIntervals(cal.coverDutyOn(date), [[dayStart(date), dayStart(date) + DAY]]);
        if (t.allowed_window) reg = intersectIntervals(reg, [[abs(t.allowed_window.start), abs(t.allowed_window.end)]]);
        if (notBefore !== null) reg = subtractIntervals(reg, [[-Infinity, notBefore]]);
        const blocked = [];
        if (t.requires_attention) {
          for (const p of prot) blocked.push([p.start, p.end]);
          for (const [rs, re] of reg) for (const b of busy.query(rs, re)) if (!canOverlap(t, b.task)) blocked.push([b.s, b.e]);
        }
        for (const [gs, ge] of subtractIntervals(reg, blocked)) {
          const s = ceilTo(gs, step);
          const len = ge - gs;
          if (s + t.duration > ge) {
            if (s < ge && (!partial || len > partial.len)) partial = { s, len };
            continue;
          }
          if (!best || len > best.len || (len === best.len && s < best.s)) best = { s, len };
        }
      }
      if (best) place(t, best.s);
      else if (isToday(t) && days.length === 1) {
        unplaced.push({ key: t.key, reason: "no_time_today", message: `No free time left today for ${t.title}; not scheduled for today.` });
      } else {
        // The day is over-subscribed: start in the largest (too short) gap so the overlap is as small
        // as possible and fallbacks spread out instead of stacking at the start of the day.
        const first = cal.coverBounds(days[0]);
        const fb = partial ? partial.s : ceilTo(Math.max(first ? first[0] : dayStart(days[0]) + 7 * 60, notBefore ?? -Infinity), step);
        if (fb + t.duration > dayStart(days[days.length - 1]) + DAY) {
          unplaced.push({ key: t.key, reason: "no_time", message: `No time left for ${t.title}.` });
          continue;
        }
        place(t, fb, { fallback: true });
        unplaced.push({ key: t.key, reason: "no_free_gap", message: `No free gap long enough for ${t.title}; placed at ${toLocal(fb).slice(11, 16)} with a conflict to resolve.` });
        warnings.push({ key: t.key, code: "no_free_slot", message: "The day is full: no free time was long enough for this task. Please move, shorten or skip it." });
      }
    }

    return {
      placements,
      unplaced,
      warnings,
      stats: { algorithm: this.name, tasks: tasks.length, placed: placements.length, fallbacks: placements.filter((p) => p.fallback).length, unplaced: unplaced.filter((u) => !placed.has(u.key)).length },
    };
  }

  /** @param {SchedulingProblem} problem */
  validate(problem, placements) {
    return validatePlacements(problem, placements);
  }
}

/** Apply placements to the problem's tasks and run the pure validator. */
export function validatePlacements(problem, placements) {
  const at = new Map(placements.map((p) => [p.key, p.start]));
  const tasks = problem.tasks.filter((t) => at.has(t.key)).map((t) => ({ ...t, start: at.get(t.key) }));
  const own = problem.fixed.filter((t) => !t.external);
  const external = problem.fixed.filter((t) => t.external);
  return validateTasks({ tasks: [...own, ...tasks], external, calendar: problem.calendar });
}

/** Start of a dependent task given its anchor's start (documented relation, zero tolerance). */
export function relativeStart(dep, anchorStart, anchorDuration, duration) {
  switch (dep.mode) {
    case "within":
      return anchorStart + Math.max(0, dep.offset_minutes || 0);
    case "before":
      return anchorStart - duration;
    case "after":
      return anchorStart + anchorDuration;
    default:
      return anchorStart + (dep.offset_minutes || 0);
  }
}

/** Range of anchor starts that keep a FIXED dependent (start s) in its documented relation. */
export function anchorStartRange(dep, s, duration, anchorDuration) {
  switch (dep.mode) {
    case "within":
      return [s - anchorDuration + Math.min(duration, anchorDuration), s];
    case "before":
      return [s + duration, Infinity];
    case "after":
      return [-Infinity, s - anchorDuration];
    default:
      return [s - (dep.offset_minutes || 0), s - (dep.offset_minutes || 0)];
  }
}

const by = (f) => (a, b) => {
  const x = f(a);
  const y = f(b);
  for (let i = 0; i < x.length; i++) {
    if (x[i] === y[i]) continue;
    if (x[i] === undefined || x[i] === null) return 1;
    if (y[i] === undefined || y[i] === null) return -1;
    return x[i] < y[i] ? -1 : 1;
  }
  return 0;
};

// ---------------------------------------------------------------- overruns
/**
 * A task ran long: propose shifts for later soft/flexible tasks of the same day. Hard and
 * medication tasks never move; they are reported if the overrun now overlaps them.
 * Strategy: walk the movable tasks in their current order; keep a task if it is still feasible,
 * otherwise move it forward to the first feasible slot (within its windows, else within duty hours
 * with a warning). Pure function.
 * @returns {{operations:object[], notes:object[]}}
 */
export function planOverrunShifts({ tasks, external = [], calendar, overrunTask, actualEnd, step = 5 }) {
  const s0 = abs(overrunTask.start);
  const newEnd = abs(actualEnd);
  const day = overrunTask.start.slice(0, 10);
  const ops = [];
  const notes = [];
  const movable = tasks
    .filter((t) => t.key !== overrunTask.key && t.status === "scheduled" && t.start && t.start.slice(0, 10) === day && abs(t.start) >= s0 && !isTimeLocked(t) && t.can_reschedule && !t.locked && !isBreak(t))
    // More important first (lower priority number; soft before flexible), so housekeeping is the one
    // that gives way, not dinner. Same importance: earlier first.
    .sort((a, b) => a.priority - b.priority || (a.constraint_type === "soft" ? 0 : 1) - (b.constraint_type === "soft" ? 0 : 1) || abs(a.start) - abs(b.start) || String(a.key).localeCompare(String(b.key)));
  const movableKeys = new Set(movable.map((t) => t.key));
  const busy = new BusyIndex();
  for (const t of [...tasks.filter((x) => isActive(x) && x.start && !movableKeys.has(x.key) && x.key !== overrunTask.key), ...external.filter((x) => isActive(x) && x.start)]) busy.add(t, abs(t.start), endAbs(t));
  const extended = { ...overrunTask, duration: newEnd - s0 };
  busy.add(extended, s0, newEnd);
  const breakTasks = tasks.filter((t) => isBreak(t) && isActive(t) && t.start);
  const prot = protectedIntervals(calendar, breakTasks);
  const bounds = calendar.dayBounds(day);
  const dayEnd = bounds ? bounds[1] : dayStart(day) + 21 * 60;

  const feasible = (t, s, e, strictWindow) => {
    if (!calendar.inDuty(s, e)) return false;
    if (strictWindow) {
      const w = t.allowed_window || t.preferred_window;
      if (w && (s < abs(w.start) || e > abs(w.end))) return false;
    } else if (t.allowed_window && (s < abs(t.allowed_window.start) || e > abs(t.allowed_window.end))) return false;
    if (!t.requires_attention) return true;
    for (const p of prot) if (overlaps(s, e, p.start, p.end)) return false;
    for (const b of busy.query(s, e)) if (b.task.key !== t.key && !canOverlap(t, b.task)) return false;
    return true;
  };

  for (const h of tasks) {
    if (h.key === overrunTask.key || !isActive(h) || !h.start || !isTimeLocked(h)) continue;
    const hs = abs(h.start);
    if (hs < newEnd && hs + h.duration > s0 + overrunTask.duration && h.requires_attention && !canOverlap(h, overrunTask)) {
      notes.push({ task_id: h.id, kind: "hard_overlap", message: `${h.title} at ${clock(h.start)} has a documented time and stays where it is. It now overlaps the overrun; plan for it.` });
    }
  }

  // Only what the delay disturbs is re-planned: the extra time [planned end, new end] and wherever a
  // moved task lands. A task that already overlapped something before the delay stays where it is
  // (that conflict is pre-existing and is reported as such), instead of being reported as "no time".
  const disturbed = [[s0 + overrunTask.duration, newEnd]];
  const isDisturbed = (s, e) => disturbed.some(([a, b]) => overlaps(s, e, a, b));
  // Tasks the delay itself does not touch keep their place and are reserved first, so a task that has
  // to move fits around them instead of pushing them out ("Park with Ruth" at 5:00 stays at 5:00).
  const kept = new Set();
  for (const t of movable) {
    const s = abs(t.start);
    if (!isDisturbed(s, s + t.duration)) {
      busy.add(t, s, s + t.duration);
      kept.add(t.key);
    }
  }
  for (const t of movable) {
    if (kept.has(t.key)) continue;
    const s = abs(t.start);
    if (feasible(t, s, s + t.duration, false)) {
      busy.add(t, s, s + t.duration);
      continue;
    }
    let chosen = null;
    let outsideWindow = false;
    for (const strict of [true, false]) {
      for (let c = ceilTo(Math.max(s, newEnd), step); c + t.duration <= dayEnd; c += step) {
        if (feasible(t, c, c + t.duration, strict)) {
          chosen = c;
          outsideWindow = !strict;
          break;
        }
      }
      if (chosen !== null) break;
    }
    if (chosen === null) {
      notes.push({ task_id: t.id, kind: "no_time", message: `No free time is left today for ${t.title}. You could skip it or carry it forward.` });
      continue;
    }
    busy.add(t, chosen, chosen + t.duration);
    disturbed.push([chosen, chosen + t.duration]);
    ops.push({ op: "move", task_id: t.id, start_at: toLocal(chosen) });
    if (outsideWindow) notes.push({ task_id: t.id, kind: "outside_window", message: `${t.title} moves outside its preferred time.` });
  }
  return { operations: ops, notes };
}

// ---------------------------------------------------------------- free time
/**
 * Free attention time for the caregiver: duty hours minus protected time minus attention tasks
 * (this patient's and other patients'). Returns gaps of at least `duration` minutes.
 */
export function findFreeSlots({ calendar, tasks, dates, duration, window = null, notBefore = null, step = 5 }) {
  const out = [];
  const breakTasks = tasks.filter((t) => isBreak(t) && isActive(t) && t.start && !t.external);
  const prot = protectedIntervals(calendar, breakTasks);
  for (const date of dates) {
    let reg = calendar.dutyOn(date).map(([s, e]) => [Math.max(s, dayStart(date)), Math.min(e, dayStart(date) + DAY)]);
    if (window) reg = intersectIntervals(reg, [[abs(`${date}T${window.start}`), abs(`${date}T${window.end}`)]]);
    if (notBefore) reg = subtractIntervals(reg, [[-Infinity, abs(notBefore)]]);
    const blocked = prot.map((p) => [p.start, p.end]);
    for (const t of tasks) if (OCCUPYING_STATUSES.has(t.status) && t.start && t.requires_attention) blocked.push([abs(t.start), endAbs(t)]);
    for (const [gs, ge] of subtractIntervals(mergeIntervals(reg), blocked)) {
      const s = ceilTo(gs, step);
      if (ge - s >= duration) out.push({ start: toLocal(s), end: toLocal(ge), minutes: ge - s });
    }
  }
  return out;
}

// ---------------------------------------------------------------- scheduler registry (extension point)
let current = new GreedyBaselineScheduler();
/** The scheduler used by generateSchedule() unless one is passed explicitly. */
export const getScheduler = () => current;
/** Replace the active scheduler (must implement propose() and validate()). */
export function setScheduler(s) {
  if (!s || typeof s.propose !== "function" || typeof s.validate !== "function") throw new Error("A scheduler needs propose(problem) and validate(problem, placements)");
  current = s;
}
