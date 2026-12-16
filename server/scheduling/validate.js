// Pure schedule validation. No database access: callers pass tasks, other patients' busy tasks,
// the availability calendar and (optionally) the stored versions of changed tasks.
//
// Every rule returns violations of the shape
//   { code, severity: 'error'|'warning', message, task_keys: string[], task_ids: string[], details? }
// Severity is intrinsic to the rule. Callers decide what blocks a change: a mutating tool refuses a
// change when an 'error' violation involves a task it changed or created ("blocking"); violations
// among untouched tasks are reported but never block (they already existed).
//
// Rules (codes):
//   attention_overlap       two attention tasks of the same caregiver overlap               error
//   cross_patient_overlap   overlap with another patient's task for the same caregiver      error
//   hard_time_changed       a hard task is not at its documented time                       error
//   outside_allowed_window  outside a documented (hard) window                              error
//   outside_preferred_window outside the preferred window                                   warning
//   outside_duty_hours      not inside the caregiver's duty hours                           warning
//   inside_break / inside_sleep  overlaps protected caregiver time: warning for hard clinical
//                           tasks (the conflict is surfaced, the task is not moved), else error
//   dependency_violation    anchored task not where its documented anchor says              error
//   dependency_missing      anchor task missing or not active                               warning
//   duplicate_occurrence    same requirement + occurrence twice                             error
//   clinical_unauthorized   clinical task changed without caregiver authorization           error
//   blocked_task            task blocked until a record is clarified                        warning
//   food_instruction        medication with an empty-stomach instruction overlaps a meal    warning
import { abs, toLocal, timeOf } from "./time.js";
import { canOverlap, isActive, isClinical, isHard, isMedication, isBreak, isTimeLocked, endAbs, depKey, taskKey } from "./model.js";
import { protectedIntervals } from "./availability.js";

const hhmm = (mins) => timeOf(toLocal(mins));
const span = (t) => `${t.start.slice(11, 16)}-${hhmm(endAbs(t))}`;
const label = (t) => `"${t.title}" (${span(t)})`;

function v(code, severity, message, tasks, details) {
  return {
    code,
    severity,
    message,
    task_keys: tasks.map((t) => t.key ?? taskKey(t)),
    task_ids: tasks.map((t) => t.id).filter(Boolean),
    ...(details ? { details } : {}),
  };
}

/**
 * @param {object} input
 * @param {import('./model.js').SchedTask[]} input.tasks        this patient's tasks (incl. proposed changes)
 * @param {import('./model.js').SchedTask[]} [input.external]   other patients' tasks for the same caregiver
 * @param {import('./availability.js').Calendar} [input.calendar]
 * @param {Map<string, import('./model.js').SchedTask>} [input.baseline]  stored versions keyed by task id
 * @param {{allowClinicalChanges?: boolean}} [input.auth]
 * @param {Set<string>} [input.childActivityKeys] Proposed activities requiring this child's time.
 * @returns {object[]} violations
 */
export function validateTasks({ tasks, external = [], calendar = null, baseline = null, auth = {}, childActivityKeys }) {
  const out = [];
  const active = tasks.filter((t) => isActive(t) && t.start && t.duration > 0).map((t) => ({ ...t, key: t.key ?? taskKey(t) }));
  active.sort((a, b) => abs(a.start) - abs(b.start) || String(a.key).localeCompare(String(b.key)));
  const byKey = new Map(active.map((t) => [t.key, t]));
  const allByKey = new Map(tasks.map((t) => [t.key ?? taskKey(t), t]));

  // duplicates
  const seen = new Map();
  for (const t of tasks) {
    if (t.status === "cancelled" || !t.requirement_id || !t.occurrence_key) continue;
    const k = `${t.requirement_id}|${t.occurrence_key}`;
    if (seen.has(k)) out.push(v("duplicate_occurrence", "error", `${label(t)} is scheduled twice for the same occurrence.`, [seen.get(k), t]));
    else seen.set(k, t);
  }

  // attention overlaps (sweep). Pairs are grouped into clusters of mutually overlapping tasks so N
  // stacked tasks produce ONE readable conflict, not N(N-1)/2. details.pairs keeps the pairwise
  // facts (with `unavoidable` when both tasks have documented times) for blocking decisions.
  const pairs = [];
  for (let i = 0; i < active.length; i++) {
    const a = active[i];
    const aEnd = endAbs(a);
    for (let j = i + 1; j < active.length; j++) {
      const b = active[j];
      if (abs(b.start) >= aEnd) break;
      const shared = a.patient_id === b.patient_id && (childActivityKeys?.has(a.key) || childActivityKeys?.has(b.key));
      if (canOverlap(a, b, shared)) continue;
      pairs.push([a, b, isTimeLocked(a) && isTimeLocked(b)]);
    }
  }
  for (const cluster of clusterPairs(pairs)) {
    const members = cluster.members.sort((x, y) => abs(x.start) - abs(y.start) || String(x.key).localeCompare(String(y.key)));
    const allLocked = cluster.pairs.every((p) => p[2]);
    const details = { pairs: cluster.pairs.map(([a, b, u]) => [a.key, b.key, u]), ...(allLocked ? { unavoidable: true } : {}) };
    let message;
    if (members.length === 2) {
      const [a, b] = members;
      message = allLocked
        ? `${label(a)} and ${label(b)} both have documented times and overlap. Plan how to cover both (for example, ask for help); the times are not changed.`
        : `${label(a)} overlaps ${label(b)}. ${childActivityKeys ? "Choose another time for this activity." : "Both need your attention."}`;
    } else {
      const s0 = Math.min(...members.map((m) => abs(m.start)));
      const e0 = Math.max(...members.map(endAbs));
      const names = members.slice(0, 6).map(label).join(", ");
      message = `${members.length} tasks that each need your attention overlap between ${hhmm(s0)} and ${hhmm(e0)}: ${names}${members.length > 6 ? ` and ${members.length - 6} more` : ""}.${allLocked ? " All have documented times; plan coverage, the times are not changed." : ""}`;
    }
    out.push(v("attention_overlap", "error", message, members, details));
  }

  // cross-patient overlaps for the same caregiver (one violation per own task)
  const ext = external.filter((t) => isActive(t) && t.start && t.requires_attention);
  for (const a of active) {
    if (!a.requires_attention) continue;
    const hits = ext.filter((b) => !(a.caregiver_id && b.caregiver_id && a.caregiver_id !== b.caregiver_id) && abs(a.start) < endAbs(b) && abs(b.start) < endAbs(a));
    if (!hits.length) continue;
    const desc = hits
      .slice(0, 3)
      .map((b) => `a ${b.category.replace("_", " ")} task for ${b.patient_label || "another patient"} (${span(b)})`)
      .join(", ");
    out.push(
      v("cross_patient_overlap", "error", `${label(a)} overlaps ${desc}${hits.length > 3 ? ` and ${hits.length - 3} more` : ""}.`, [a], {
        other_patient_ids: [...new Set(hits.map((b) => b.patient_id))],
        other_tasks: hits.map((b) => ({ category: b.category, start: b.start, duration: b.duration, patient_label: b.patient_label || null })),
      }),
    );
  }

  for (const t of active) {
    const s = abs(t.start);
    const e = endAbs(t);
    // documented fixed time
    if (isHard(t) && t.fixed_start && t.start !== t.fixed_start) {
      out.push(v("hard_time_changed", "error", `${label(t)} has a documented time of ${t.fixed_start.slice(11, 16)}${t.constraint_basis ? ` (${t.constraint_basis})` : ""}. It cannot be moved.`, [t]));
    }
    // windows
    if (t.allowed_window && (s < abs(t.allowed_window.start) || e > abs(t.allowed_window.end))) {
      out.push(v("outside_allowed_window", "error", `${label(t)} must stay between ${t.allowed_window.start.slice(11, 16)} and ${t.allowed_window.end.slice(11, 16)}${t.constraint_basis ? ` (${t.constraint_basis})` : ""}.`, [t]));
    } else if (!t.fixed_start && t.preferred_window && (s < abs(t.preferred_window.start) || e > abs(t.preferred_window.end))) {
      out.push(v("outside_preferred_window", "warning", `${label(t)} is outside its preferred time (${t.preferred_window.start.slice(11, 16)}-${t.preferred_window.end.slice(11, 16)}).`, [t]));
    }
    // blocked
    if (t.status === "blocked") out.push(v("blocked_task", "warning", `${label(t)} is on hold: ${String(t.status_reason || "clarify before giving").replace(/\.$/, "")}.`, [t]));
  }

  // caregiver calendar
  if (calendar) {
    const breakTasks = active.filter(isBreak);
    const prot = protectedIntervals(calendar, breakTasks);
    for (const t of active) {
      const s = abs(t.start);
      const e = endAbs(t);
      if (!isBreak(t) && !calendar.inDuty(s, e)) {
        out.push(
          v(
            "outside_duty_hours",
            "warning",
            calendar.assumedDuty
              ? `${label(t)} is outside the assumed duty hours (07:00-21:00; no duty hours are documented).`
              : `${label(t)} is outside your duty hours. Arrange coverage if someone else will do it.`,
            [t],
          ),
        );
      }
      if (isBreak(t) || !t.requires_attention) continue;
      for (const p of prot) {
        if (p.task_key && p.task_key === t.key) continue;
        if (s < p.end && p.start < e) {
          const hardClinical = isHard(t) && isClinical(t);
          out.push(
            v(
              p.kind === "sleep" ? "inside_sleep" : "inside_break",
              hardClinical ? "warning" : "error",
              hardClinical
                ? `${label(t)} has a documented time during ${p.label} (${hhmm(p.start)}-${hhmm(p.end)}). It stays at its documented time; plan coverage or adjust the break.`
                : `${label(t)} falls during ${p.label} (${hhmm(p.start)}-${hhmm(p.end)}), which is protected time.`,
              [t],
              { protected: { kind: p.kind, start: toLocal(p.start), end: toLocal(p.end) } },
            ),
          );
          break;
        }
      }
    }
  }

  // dependencies
  for (const t of active) {
    for (const d of t.dependencies || []) {
      if (d.kind !== "anchor") continue;
      const anchor = byKey.get(depKey(d));
      if (!anchor) {
        const inactive = allByKey.get(depKey(d));
        out.push(v("dependency_missing", "warning", `${label(t)} is documented ${relation(d)}, but that ${d.anchor || "task"} is ${inactive ? inactive.status : "not scheduled"}.`, [t], { dependency: d }));
        continue;
      }
      if (!dependencySatisfied(t, anchor, d)) {
        out.push(
          v("dependency_violation", "error", `${label(t)} is documented ${relation(d)}${d.basis ? ` (${d.basis})` : ""}, but ${anchor.title} is at ${span(anchor)}.`, [t, anchor], { dependency: d }),
        );
      }
    }
  }

  // documented food instruction vs meals (warning only; never moves anything)
  for (const t of active) {
    if (!isMedication(t) || !/empty stomach|before (meals|food|eating)|without food/i.test(`${t.instructions || ""} ${t.description || ""}`)) continue;
    if ((t.dependencies || []).length) continue; // anchored meds are checked by their dependency
    for (const m of active) {
      if (m.category !== "meal" || m.patient_id !== t.patient_id) continue;
      if (abs(t.start) < endAbs(m) && abs(m.start) < endAbs(t)) {
        out.push(v("food_instruction", "warning", `${label(t)} has a documented food instruction ("${(t.instructions || t.description || "").slice(0, 120)}") and overlaps ${label(m)}. Check the instruction; the schedule was not changed.`, [t, m]));
      }
    }
  }

  // clinical changes without authorization
  if (baseline && !auth.allowClinicalChanges) {
    for (const t of tasks) {
      const before = t.id ? baseline.get(t.id) : null;
      if (!isClinical(t)) continue;
      if (!before) {
        if (t.created) out.push(v("clinical_unauthorized", "error", `Creating clinical task ${t.title} requires a documented instruction and caregiver approval.`, [t]));
        continue;
      }
      if (before.start !== t.start || before.duration !== t.duration || before.title !== t.title || before.status !== t.status) {
        out.push(v("clinical_unauthorized", "error", `${t.title} is a clinical task; changing it needs the caregiver's approval.`, [t]));
      }
    }
  }
  return out;
}

export function relation(d) {
  const a = d.anchor || "its anchor";
  if (d.mode === "within") return `with ${a}`;
  if (d.mode === "before") return `before ${a}`;
  if (d.mode === "after") return `after ${a}`;
  const m = Math.abs(d.offset_minutes || 0);
  return d.offset_minutes < 0 ? `${m} min before ${a}` : d.offset_minutes > 0 ? `${m} min after ${a}` : `at ${a}`;
}

/** Is the dependent task where its documented anchor relation puts it? */
export function dependencySatisfied(t, anchor, d) {
  const tol = d.tolerance_minutes ?? 5;
  const s = abs(t.start);
  const a0 = abs(anchor.start);
  const a1 = a0 + anchor.duration;
  switch (d.mode) {
    case "within":
      return s >= a0 - tol && s <= a1 + tol - Math.min(t.duration, anchor.duration);
    case "before":
      return s + t.duration <= a0 + tol;
    case "after":
      return s >= a1 - tol;
    default:
      return Math.abs(s - a0 - (d.offset_minutes || 0)) <= tol;
  }
}

/**
 * Split violations into those that block a change (errors touching changed/created tasks) and the rest.
 * @param {object[]} violations
 * @param {Set<string>} changedKeys
 */
export function partitionViolations(violations, changedKeys) {
  const blocking = [];
  const other = [];
  for (const x of violations) {
    const touches = x.task_keys.some((k) => changedKeys.has(k)) || x.task_ids.some((k) => changedKeys.has(k));
    // Overlaps between two documented (time-locked) tasks cannot be fixed by moving either one;
    // they are surfaced as conflicts but never block an unrelated edit such as a duration change.
    // For overlap clusters only pairs that involve a changed task count.
    const blocks = Array.isArray(x.details?.pairs)
      ? x.details.pairs.some(([a, b, unavoidable]) => !unavoidable && (changedKeys.has(a) || changedKeys.has(b)))
      : touches && !x.details?.unavoidable;
    if (x.severity === "error" && blocks) blocking.push(x);
    else other.push(touches ? x : { ...x, preexisting: true });
  }
  return { blocking, other };
}

/** Union-find over overlapping pairs -> clusters { members, pairs }. */
function clusterPairs(pairs) {
  const parent = new Map();
  const find = (k) => {
    while (parent.get(k) !== k) {
      parent.set(k, parent.get(parent.get(k)));
      k = parent.get(k);
    }
    return k;
  };
  const tasks = new Map();
  for (const [a, b] of pairs) {
    for (const t of [a, b]) if (!parent.has(t.key)) {
      parent.set(t.key, t.key);
      tasks.set(t.key, t);
    }
    const ra = find(a.key);
    const rb = find(b.key);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map();
  for (const k of parent.keys()) {
    const r = find(k);
    if (!groups.has(r)) groups.set(r, { members: [], pairs: [] });
    groups.get(r).members.push(tasks.get(k));
  }
  for (const p of pairs) groups.get(find(p[0].key)).pairs.push(p);
  return [...groups.values()];
}
