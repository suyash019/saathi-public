// Scheduling module public API (contract: docs/architecture/contracts.md, "Cross-module functions").
//
//   deriveCareRequirements({ db, patientId })                                  -> { created, updated, ... }
//   generateSchedule({ db, patientId, caregiverId, startDate, days })          -> { created, conflicts, ... }
//   validateSchedule({ db, patientId, caregiverId, tasks })                    -> { ok, violations }
//   findOverdueTasks({ db, patientId, nowLocal, graceMinutes })                -> tasks[]
//   getScheduleRange({ db, patientId, start, end })                            -> tasks[]
//
// Design and the optimization roadmap: docs/scheduling-architecture.md.
import { taskFromRow, taskKey } from "./model.js";
import { validateTasks, partitionViolations } from "./validate.js";
import { loadContext, getTaskRow, defaultCaregiverFor } from "./store.js";
import { LOCAL_RE } from "./time.js";

export { deriveCareRequirements, classifyRequirement, prepEffects } from "./requirements.js";
export { generateSchedule } from "./generate.js";
export { findOverdueTasks, getScheduleRange, buildScheduleView, buildDailySummary, buildWeeklySummary } from "./views.js";
export {
  updateTask,
  createTask,
  completeTask,
  uncompleteTask,
  markTaskMissed,
  skipTask,
  carryForwardTask,
  proposeChanges,
  applyProposal,
  rejectProposal,
  handleOverrun,
  simulateOperations,
  listPendingProposals,
} from "./operations.js";
export { GreedyBaselineScheduler, getScheduler, setScheduler, planOverrunShifts, findFreeSlots } from "./engine.js";
export { CATEGORIES, CATEGORY_NAMES, NON_CLINICAL_CATEGORIES } from "./categories.js";
export { planAfterDelay, describeDelayPlan, delayCandidates, clock } from "./delay.js";

/**
 * Validate tasks against the stored schedule. `tasks` may be stored rows, SchedTask objects or
 * partial edits ({ id, start_at?, duration_minutes? }); edits are overlaid on the stored rows.
 * Returns { ok, violations, blocking } (overlaps one per pair; granularity 'cluster' groups them): `ok` is false when an error-level violation involves a task
 * that differs from what is stored (or is new). `violations` lists everything in the affected range.
 */
export function validateSchedule({ db, patientId, caregiverId = null, tasks = [], auth = { allowClinicalChanges: true }, granularity = "pair" }) {
  caregiverId ??= defaultCaregiverFor(db, patientId);
  const given = tasks.map((t) => normalize(db, patientId, caregiverId, t)).filter(Boolean);
  if (!given.length) return { ok: true, violations: [], blocking: [] };
  const dates = given.map((t) => t.start.slice(0, 10)).sort();
  const ctx = loadContext(db, { patientId, caregiverId, startDate: dates[0], endDate: dates[dates.length - 1] });
  const stored = new Map(ctx.tasks.map((t) => [t.id, t]));
  const changed = new Set();
  const baseline = new Map();
  for (const t of given) {
    const s = t.id ? stored.get(t.id) || safeStored(db, patientId, t.id) : null;
    if (!s || s.start !== t.start || s.duration !== t.duration || s.status !== t.status) {
      changed.add(t.key);
      if (s) baseline.set(s.id, s);
    }
  }
  const merged = new Map(ctx.tasks.map((t) => [t.id, t]));
  for (const t of given) merged.set(t.id || t.key, t);
  const violations = validateTasks({ tasks: [...merged.values()], external: ctx.external, calendar: ctx.calendar, baseline, auth });
  const keys = new Set(given.map((t) => t.key));
  const relevant = violations.filter((v) => v.task_keys.some((k) => keys.has(k)));
  const { blocking } = partitionViolations(relevant, changed);
  const byKey = new Map([...merged.values()].map((t) => [t.key, t]));
  return { ok: blocking.length === 0, violations: granularity === "pair" ? relevant.flatMap((x) => toPairs(x, byKey)) : relevant, blocking };
}

/** Contract granularity: one attention_overlap violation per overlapping pair (clusters expanded). */
function toPairs(x, byKey) {
  if (x.code !== "attention_overlap" || !Array.isArray(x.details?.pairs) || x.details.pairs.length < 2) return [x];
  return x.details.pairs.map(([a, b, unavoidable]) => {
    const ta = byKey.get(a);
    const tb = byKey.get(b);
    const name = (t, k) => (t ? `"${t.title}" (${t.start.slice(11, 16)})` : k);
    return {
      ...x,
      message: `${name(ta, a)} overlaps ${name(tb, b)}. Both need your attention.`,
      task_keys: [a, b],
      task_ids: [ta?.id, tb?.id].filter(Boolean),
      details: { pairs: [[a, b, unavoidable]], ...(unavoidable ? { unavoidable: true } : {}), cluster_size: x.task_keys.length },
    };
  });
}

function safeStored(db, patientId, id) {
  try {
    return taskFromRow(getTaskRow(db, patientId, id));
  } catch {
    return null;
  }
}

function normalize(db, patientId, caregiverId, t) {
  if (!t) return null;
  if (t.key && t.start !== undefined && t.duration !== undefined) return t; // already a SchedTask
  const base = t.id ? safeStored(db, patientId, t.id) : null;
  const row = { ...(base ? {} : { patient_id: patientId, caregiver_id: caregiverId, status: "scheduled", priority: 3, requires_attention: 1, can_reschedule: 1, can_skip: 1, constraint_type: "flexible", category: "other", title: "Task", origin: "manual" }), ...t };
  const merged = base
    ? {
        ...base,
        start: t.start_at ?? t.start ?? base.start,
        duration: t.duration_minutes ?? t.duration ?? base.duration,
        status: t.status ?? base.status,
        title: t.title ?? base.title,
      }
    : taskFromRow({ ...row, start_at: t.start_at ?? t.start, duration_minutes: t.duration_minutes ?? t.duration ?? 30, dependencies_json: row.dependencies_json ?? null, warnings_json: null });
  if (!merged.start || !LOCAL_RE.test(merged.start)) return null;
  merged.key = merged.key || taskKey(merged) || merged.id;
  return merged;
}
