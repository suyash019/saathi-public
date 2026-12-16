// Schedule operations behind the tools: edits, completion, missed/carry-forward, proposals,
// overruns. Every state change is validated deterministically here before it is written.
//
// Authorization model (enforced in code, not by prompts):
//  - actor 'caregiver' (the app UI): may change soft/flexible tasks, including soft therapy tasks;
//    may change only duration and notes of hard or medication tasks.
//  - actor 'agent:<name>': may directly change only routine, non-clinical, non-hard tasks, and only
//    when the change has no blocking violation. Anything else must go through a proposal that the
//    caregiver approves. An agent may apply a proposal only if it created it itself and every
//    operation is a routine non-clinical edit (move/resize/create; never cancel).
//  - Medication tasks are completed only through record_medication_status (workstream C).
//  - Medication and treatment tasks are never carried forward; the app never suggests taking a
//    missed dose later.
import { transaction, plain } from "../db/connection.js";
import { AppError, newId, nowIso, toJson, parseJson, badRequest, notFound, conflict, addDays, addMinutesLocal } from "../lib/util.js";
import { NON_CLINICAL_CATEGORIES, CATEGORIES } from "./categories.js";
import { isActive, isClinical, isHard, isMedication, isTimeLocked, taskKey, endOf } from "./model.js";
import { validateTasks, partitionViolations } from "./validate.js";
import { planOverrunShifts, findFreeSlots } from "./engine.js";
import { loadContext, getTask, getTaskRow, insertTask, updateTaskColumns, patientNow, loadTasks, loadExternalTasks, loadCalendar } from "./store.js";
import { LOCAL_RE, abs, dateOf, toLocal, clock, when } from "./time.js";
import { can } from "../family/permissions.js";
import { memberAttribution } from "../family/attribution.js";

// A parent (schedule.approve) approves changes and decides about clinical and fixed-time tasks. Checked
// here so every path (app routes, the tools route, direct tool calls, the model's tools) gets the same rule.
const isApprover = (db, caregiverId, patientId) => can(db, caregiverId, patientId, "schedule.approve");
const parentOnly = (what) => new AppError(403, "parent_approval_required", `Only a parent can ${what}. Suggest it instead, and they can approve it under Pending changes.`);

export const isAgentActor = (actor) => String(actor || "").startsWith("agent:");

const MED_STATUS_HINT =
  "Medication tasks are recorded with record_medication_status (medication_id, scheduled_for, status: reminder_given, taken, refused, missed, unavailable, ...). Use the medication status picker on the task.";
const NO_CARRY_CLINICAL =
  "Medication and treatment tasks are never carried forward. For questions about a missed dose or treatment, contact the prescriber, pharmacist or therapist.";

function opError(code, message, details) {
  return new AppError(400, code, message, details);
}

function publicTask(t) {
  return {
    id: t.id,
    title: t.title,
    category: t.category,
    start_at: t.start,
    end_at: t.start ? endOf(t) : null,
    duration_minutes: t.duration,
    status: t.status,
    constraint_type: t.constraint_type,
    version: t.version,
  };
}

// ---------------------------------------------------------------- simulation
/**
 * Apply operations to copies of the stored tasks and validate the result.
 * @param {object} p
 * @param {{op:'move'|'resize'|'create'|'cancel', task_id?:string, start_at?:string, duration_minutes?:number, title?:string, category?:string, notes?:string, requires_attention?:boolean, reason?:string}[]} p.operations
 * @returns {{ok:boolean, op_results:object[], blocking:object[], warnings:object[], routine_non_clinical:boolean, base_versions:Record<string,number>, touched:Map<string,object>, originals:Map<string,object>, created:object[]}}
 */
export function simulateOperations(db, { patientId, caregiverId, actor, operations, asApprover = false, childActivity = false }) {
  const touched = new Map();
  const factOnly = new Set(); // tasks whose only change is a recorded actual end
  const originals = new Map();
  const created = [];
  const opResults = [];
  const dates = new Set();
  let routine = operations.length > 0;
  for (const [index, op] of operations.entries()) {
    try {
      if (op.op === "create") {
        if (!NON_CLINICAL_CATEGORIES.includes(op.category)) throw opError("clinical_create", `New ${op.category} tasks can't be created from the schedule. Clinical tasks come only from documented records.`);
        if (!LOCAL_RE.test(op.start_at || "")) throw opError("invalid_time", "start_at must be YYYY-MM-DDTHH:MM");
        const t = newManualTask({ patientId, caregiverId, actor, input: op });
        created.push(t);
        dates.add(dateOf(t.start));
        opResults.push({ index, op: op.op, ok: true, summary: `Add "${t.title}" at ${when(t.start)} (${t.duration} min)` });
        continue;
      }
      if (!op.task_id) throw opError("invalid_operation", "task_id is required");
      const orig = originals.get(op.task_id) || getTask(db, patientId, op.task_id);
      originals.set(orig.id, orig);
      const t = touched.get(orig.id) || { ...orig };
      dates.add(dateOf(orig.start));
      if (op.op === "record_actual_end") {
        // A fact the caregiver reported ("it ran 45 minutes late"), stored when the proposal is approved.
        // It is not a schedule edit: the conflicts it causes are shown but never block it.
        if (!(isActive(orig) || orig.status === "completed")) throw opError("not_active", `"${orig.title}" is ${orig.status}; its end time can't be recorded.`);
        if (!LOCAL_RE.test(op.actual_end || "")) throw opError("invalid_time", "actual_end must be YYYY-MM-DDTHH:MM");
        if (abs(op.actual_end) <= abs(orig.start)) throw opError("invalid_time", "The actual end must be after the task started.");
        t.actual_end = op.actual_end;
        touched.set(orig.id, t);
        factOnly.add(orig.id);
        opResults.push({ index, op: op.op, ok: true, task_id: orig.id, summary: `Record that "${orig.title}" ended at ${clock(op.actual_end)} (planned ${clock(toLocal(abs(orig.start) + orig.duration))})` });
        routine = false;
        continue;
      }
      factOnly.delete(orig.id);
      if (!isActive(orig)) throw opError("not_active", `"${orig.title}" is ${orig.status} and can't be changed.`);
      if (op.op === "move") {
        if (!LOCAL_RE.test(op.start_at || "")) throw opError("invalid_time", "start_at must be YYYY-MM-DDTHH:MM");
        if (isTimeLocked(orig))
          throw opError("hard_task", `"${orig.title}" has a documented time${orig.constraint_basis ? ` (${orig.constraint_basis})` : ""} and can't be moved. If the documented time is wrong, update the source record first.`);
        if (!orig.can_reschedule) throw opError("not_reschedulable", `"${orig.title}" can't be rescheduled.`);
        t.start = op.start_at;
        dates.add(dateOf(op.start_at));
        opResults.push({ index, op: op.op, ok: true, task_id: orig.id, summary: `Move "${orig.title}" from ${when(orig.start, op.start_at)} to ${when(op.start_at, orig.start)}` });
      } else if (op.op === "resize") {
        const d = Number(op.duration_minutes);
        if (!Number.isInteger(d) || d < 1 || d > 720) throw opError("invalid_duration", "duration_minutes must be 1-720");
        t.duration = d;
        t.duration_source = "caregiver";
        opResults.push({ index, op: op.op, ok: true, task_id: orig.id, summary: `Change "${orig.title}" to ${d} min (was ${orig.duration})` });
      } else if (op.op === "skip") {
        if (isClinical(orig) || isTimeLocked(orig) || !orig.can_skip) throw opError("cannot_skip", "This activity cannot be skipped here.");
        t.status = "skipped";
        t.status_reason = op.reason || "Skipped";
        opResults.push({ index, op: op.op, ok: true, task_id: orig.id, summary: `Skip "${orig.title}" (${when(orig.start)})` });
      } else if (op.op === "cancel") {
        if (isClinical(orig)) throw opError("clinical_cancel", `"${orig.title}" is a clinical task and can't be cancelled from the schedule. Discuss changes with the care team.`);
        t.status = "cancelled";
        t.status_reason = op.reason || "Cancelled";
        opResults.push({ index, op: op.op, ok: true, task_id: orig.id, summary: `Cancel "${orig.title}" (${when(orig.start)})` });
      } else throw opError("invalid_operation", `Unknown operation ${op.op}`);
      touched.set(orig.id, t);
      const routineOp = (op.op === "move" || op.op === "resize") && !isClinical(orig) && !isHard(orig) && !orig.locked;
      if (!routineOp) routine = false;
    } catch (e) {
      routine = false;
      if (e instanceof AppError) opResults.push({ index, op: op.op, ok: false, code: e.code, message: e.message, task_id: op.task_id });
      else throw e;
    }
  }
  const sorted = [...dates].sort();
  let violations = [];
  const changedKeys = new Set([...touched.values()].filter((t) => !factOnly.has(t.id)).map((t) => t.key).concat(created.map((t) => t.key)));
  if (sorted.length) {
    const ctx = loadContext(db, { patientId, caregiverId, startDate: sorted[0], endDate: sorted[sorted.length - 1] });
    const tasks = ctx.tasks.map((t) => touched.get(t.id) || withActualEnd(t));
    for (const t of touched.values()) if (!tasks.some((x) => x.id === t.id)) tasks.push(t); // moved in from outside the loaded range
    tasks.push(...created);
    violations = validateTasks({
      tasks,
      external: ctx.external,
      // The child has one schedule, even if a different adult asks or approves.
      // Keep unrelated caregiver work and ordinary manual edits independent.
      childActivityKeys: childActivity ? changedKeys : undefined,
      calendar: ctx.calendar,
      baseline: new Map([...originals.values()].map((t) => [t.id, t])),
      // A proposal is checked as the caregiver who will approve it would apply it; applying re-checks
      // with the real actor, so an agent still can't apply a clinical change itself.
      auth: { allowClinicalChanges: actor === "caregiver" || asApprover },
    });
  }
  const { blocking, other } = partitionViolations(violations, changedKeys);
  const warnings = other.filter((x) => !x.preexisting);
  const opsOk = opResults.every((r) => r.ok);
  return {
    ok: opsOk && blocking.length === 0,
    op_results: opResults,
    blocking,
    warnings,
    routine_non_clinical: routine && opsOk && blocking.length === 0,
    base_versions: Object.fromEntries([...originals.values()].map((t) => [t.id, t.version])),
    touched,
    originals,
    created,
  };
}

/** A task that ran over occupies time until its reported actual end. */
function withActualEnd(t) {
  if (!t.actual_end || !t.start) return t;
  const actual = abs(t.actual_end) - abs(t.start);
  return actual > t.duration ? { ...t, duration: actual } : t;
}

function newManualTask({ patientId, caregiverId, actor, input }) {
  const id = newId();
  const category = input.category || "other";
  const info = CATEGORIES[category];
  const t = {
    id,
    key: id,
    requirement_id: null,
    occurrence_key: null,
    patient_id: patientId,
    caregiver_id: caregiverId,
    category,
    title: String(input.title || info.label).slice(0, 200),
    description: null,
    instructions: null,
    notes: input.notes ?? null,
    date: dateOf(input.start_at),
    start: input.start_at,
    duration: input.duration_minutes || info.defaultDuration,
    duration_source: "caregiver",
    fixed_start: null,
    target: null,
    preferred_window: null,
    allowed_window: null,
    constraint_type: category === "break" ? "soft" : "flexible",
    constraint_basis: isAgentActor(actor) ? "Added by the assistant at the caregiver's request" : "Added by the caregiver",
    priority: info.defaultPriority,
    requires_attention: input.requires_attention ?? info.attention,
    can_reschedule: true,
    can_skip: true,
    dependencies: [],
    linked_table: null,
    linked_id: null,
    origin: isAgentActor(actor) ? "assistant" : "manual",
    status: "scheduled",
    status_reason: null,
    locked: false,
    edited: true,
    warnings: [],
    created: true,
    version: 1,
  };
  return t;
}

/** Write a successful simulation. Optimistic: refuses if any task changed since it was read. */
function writeSimulation(db, sim, { patientId, caregiverId, actor }) {
  const now = nowIso();
  const editor = isAgentActor(actor) ? actor : caregiverId;
  transaction(db, () => {
    for (const t of sim.touched.values()) {
      const orig = sim.originals.get(t.id);
      const changes = {};
      if (t.start !== orig.start) changes.start_at = t.start;
      if (t.duration !== orig.duration) {
        changes.duration_minutes = t.duration;
        changes.duration_source = "caregiver";
      }
      if (t.status !== orig.status) {
        changes.status = t.status;
        changes.status_reason = t.status_reason;
      }
      if ((t.actual_end ?? null) !== (orig.actual_end ?? null)) changes.actual_end = t.actual_end;
      if (changes.start_at || changes.duration_minutes) {
        changes.edited_at = now;
        changes.edited_by = editor;
      }
      if (!updateTaskColumns(db, patientId, t.id, changes, { expectedVersion: orig.version }))
        throw conflict(`"${orig.title}" changed since this was prepared. Refresh and try again.`);
    }
    for (const c of sim.created) insertTask(db, patientId, c, { origin: c.origin, notes: c.notes ?? null, edited_at: now, edited_by: editor });
  });
}

// ---------------------------------------------------------------- direct task edits
/**
 * update_task. Hard/medication tasks: only duration and notes. Agents: only routine non-clinical edits.
 * Returns { task, warnings } or throws AppError('schedule_violation', details: { violations }).
 */
export function updateTask(db, { patientId, caregiverId, actor, taskId, startAt, durationMinutes, title, notes, expectedVersion = null, applyToFuture = false, confirmOverlap = false }) {
  const orig = getTask(db, patientId, taskId);
  if (expectedVersion !== null && expectedVersion !== orig.version) throw conflict(`"${orig.title}" was changed elsewhere. Refresh and try again.`, { current_version: orig.version });
  const agent = isAgentActor(actor);
  const wantsMove = startAt !== undefined && startAt !== null && startAt !== orig.start;
  const wantsResize = durationMinutes !== undefined && durationMinutes !== null && durationMinutes !== orig.duration;
  const wantsTitle = title !== undefined && title !== null && title !== orig.title;
  const wantsNotes = notes !== undefined && notes !== null && notes !== (orig.notes ?? null);
  if (!wantsMove && !wantsResize && !wantsTitle && !wantsNotes) return { task: publicTask(orig), warnings: [], changed: false };
  if (agent && (isClinical(orig) || isHard(orig)))
    throw new AppError(403, "caregiver_approval_required", `"${orig.title}" is a clinical or documented task. Use propose_schedule_changes so the caregiver can approve any change.`);
  if (wantsResize && (isClinical(orig) || isTimeLocked(orig)) && !isApprover(db, caregiverId, patientId)) throw parentOnly(`change how long "${orig.title}" takes`);
  if (wantsTitle && (isClinical(orig) || isHard(orig))) throw opError("hard_task", `The title of "${orig.title}" comes from the documented record and can't be edited here.`);
  if (!isActive(orig) && (wantsMove || wantsResize)) throw opError("not_active", `"${orig.title}" is ${orig.status}; only notes can be changed.`);

  const ops = [];
  if (wantsMove) ops.push({ op: "move", task_id: taskId, start_at: startAt });
  if (wantsResize) ops.push({ op: "resize", task_id: taskId, duration_minutes: durationMinutes });
  let warnings = [];
  if (ops.length) {
    const sim = simulateOperations(db, { patientId, caregiverId, actor, operations: ops });
    const failed = sim.op_results.find((r) => !r.ok);
    if (failed) throw opError(failed.code, failed.message);
    if (sim.blocking.length) throw new AppError(422, "schedule_violation", sim.blocking[0].message, { violations: sim.blocking, warnings: sim.warnings });
    // Only an otherwise valid move gets the question.
    const clashes = fixedClashes(db, patientId, { start: wantsMove ? startAt : orig.start, minutes: wantsResize ? durationMinutes : orig.duration, excludeId: taskId, title: orig.title });
    if (!isTimeLocked(orig)) requireOverlapConfirm(clashes, confirmOverlap);
    writeSimulation(db, sim, { patientId, caregiverId, actor });
    warnings = [...(isTimeLocked(orig) ? [] : clashes), ...sim.warnings];
  }
  const extra = {};
  if (wantsTitle) {
    extra.title = String(title).slice(0, 200);
    extra.edited_at = nowIso();
    extra.edited_by = isAgentActor(actor) ? actor : caregiverId;
  }
  if (wantsNotes) extra.notes = String(notes).slice(0, 4000);
  if (Object.keys(extra).length) updateTaskColumns(db, patientId, taskId, extra);
  if (wantsResize && applyToFuture && orig.requirement_id) applyDurationToRequirement(db, { patientId, task: orig, duration: durationMinutes });
  const task = getTask(db, patientId, taskId);
  return { task: publicTask(task), warnings, changed: true };
}

/** A caregiver-corrected estimate becomes the requirement's duration for future occurrences. */
function applyDurationToRequirement(db, { patientId, task, duration }) {
  db.prepare("UPDATE care_requirements SET duration_minutes = ?, duration_source = 'caregiver', updated_at = ? WHERE id = ? AND patient_id = ?").run(duration, nowIso(), task.requirement_id, patientId);
  db.prepare(
    `UPDATE tasks SET duration_minutes = ?, duration_source = 'caregiver', version = version + 1, updated_at = ?
     WHERE patient_id = ? AND requirement_id = ? AND status = 'scheduled' AND edited_at IS NULL AND start_at > ?`,
  ).run(duration, nowIso(), patientId, task.requirement_id, task.start);
}

// A new or moved event over a fixed-time task (documented time or medication) needs the caller to confirm;
// until then nothing is saved. Returns the clashes as plain warnings.
function fixedClashes(db, patientId, { start, minutes, excludeId = null, title }) {
  if (!start || !minutes) return [];
  const end = addMinutesLocal(start, minutes);
  const rows = db.prepare("SELECT id, title, start_at, duration_minutes, constraint_type, category FROM tasks WHERE patient_id = ? AND status = 'scheduled' AND start_at >= ? AND start_at < ? AND id != ?")
    .all(patientId, addDays(start.slice(0, 10), -1) + "T00:00", end, excludeId ?? "");
  return rows
    .filter((t) => (t.constraint_type === "hard" || t.category === "medication") && t.start_at < end && addMinutesLocal(t.start_at, t.duration_minutes || 0) > start)
    .map((t) => ({ code: "fixed_overlap", task_id: t.id, message: `"${title}" at ${clock(start)} overlaps ${t.title} at ${clock(t.start_at)} (fixed time).` }));
}
function requireOverlapConfirm(clashes, confirm) {
  if (clashes.length && !confirm)
    throw new AppError(409, "overlap_confirm", `${clashes.map((c) => c.message).join(" ")} Keep it anyway? Confirm to save it.`, { clashes });
}

export function createTask(db, { patientId, caregiverId, actor, input, confirmOverlap = false }) {
  const sim = simulateOperations(db, { patientId, caregiverId, actor, operations: [{ op: "create", ...input }] });
  const failed = sim.op_results.find((r) => !r.ok);
  if (failed) throw opError(failed.code, failed.message);
  if (sim.blocking.length) throw new AppError(422, "schedule_violation", sim.blocking[0].message, { violations: sim.blocking, warnings: sim.warnings });
  // Only an otherwise valid event gets the question.
  const clashes = fixedClashes(db, patientId, { start: input.start_at, minutes: input.duration_minutes ?? 30, title: input.title });
  requireOverlapConfirm(clashes, confirmOverlap);
  writeSimulation(db, sim, { patientId, caregiverId, actor });
  return { task: publicTask(getTask(db, patientId, sim.created[0].id)), warnings: [...clashes, ...sim.warnings] };
}

// ---------------------------------------------------------------- status changes
export function completeTask(db, { patientId, caregiverId, taskId, early = false, nowLocal = null }) {
  const t = getTask(db, patientId, taskId);
  if (isMedication(t)) throw new AppError(400, "use_record_medication_status", MED_STATUS_HINT, { tool: "record_medication_status", medication_id: t.linked_id, scheduled_for: t.start, task_id: t.id });
  if (t.status === "completed") return { task: publicTask(t), changed: false };
  // Not more than SAATHI_EARLY_COMPLETE_MINUTES (30) before it starts, on the app clock (the sample clock in a
  // demo). A parent may mark it done early on purpose; that is recorded.
  const now = nowLocal ?? patientNow(db, patientId);
  const tooEarly = t.start > addMinutesLocal(now, Number(process.env.SAATHI_EARLY_COMPLETE_MINUTES) || 30);
  const parent = isApprover(db, caregiverId, patientId);
  if (tooEarly && !(early && parent)) throw new AppError(409, "not_yet", `Not yet: ${t.title} is at ${clock(t.start)}.${parent ? " If it really was done early, mark it done early." : ""}`);
  if (t.status === "blocked") throw opError("blocked_task", `"${t.title}" is on hold: ${t.status_reason || "clarify it first"}.`);
  if (!["scheduled", "missed"].includes(t.status)) throw opError("invalid_status", `"${t.title}" is ${t.status} and can't be completed.`);
  updateTaskColumns(db, patientId, taskId, { status: "completed", status_reason: tooEarly ? `Done early (marked at ${clock(now)})` : null, completed_at: nowIso(), completed_by: caregiverId, missed_at: null });
  return { task: publicTask(getTask(db, patientId, taskId)), changed: true };
}

export function uncompleteTask(db, { patientId, taskId }) {
  const t = getTask(db, patientId, taskId);
  if (isMedication(t)) throw new AppError(400, "use_record_medication_status", MED_STATUS_HINT, { tool: "record_medication_status", medication_id: t.linked_id, scheduled_for: t.start, task_id: t.id });
  if (t.status !== "completed") throw opError("invalid_status", `"${t.title}" is not completed.`);
  updateTaskColumns(db, patientId, taskId, { status: "scheduled", completed_at: null, completed_by: null });
  return { task: publicTask(getTask(db, patientId, taskId)) };
}

export function markTaskMissed(db, { patientId, taskId, reason = null }) {
  const t = getTask(db, patientId, taskId);
  if (isMedication(t)) throw new AppError(400, "use_record_medication_status", `${MED_STATUS_HINT} Record status "missed" there.`, { tool: "record_medication_status", medication_id: t.linked_id, scheduled_for: t.start, task_id: t.id });
  if (t.status === "missed") return { task: publicTask(t), carry_forward_available: !isClinical(t) };
  if (t.status !== "scheduled") throw opError("invalid_status", `"${t.title}" is ${t.status}.`);
  updateTaskColumns(db, patientId, taskId, { status: "missed", status_reason: reason, missed_at: nowIso() });
  const clinical = isClinical(t);
  return {
    task: publicTask(getTask(db, patientId, taskId)),
    carry_forward_available: !clinical,
    prompt: clinical ? NO_CARRY_CLINICAL : `Carry "${t.title}" forward to a later time? It will only be moved if you ask.`,
  };
}

// A saved grant only covers flexible activities inside the current documented visit.
export function routineAllowed(db, patientId, caregiverId, taskId) {
  if (!can(db, caregiverId, patientId, "schedule.routine")) return false;
  const t = getTask(db, patientId, taskId);
  if (!["recreation", "companionship", "errand"].includes(t.category) || t.locked || isClinical(t) || isTimeLocked(t) || t.status !== "scheduled") return false;
  const now = patientNow(db, patientId);
  const cal = loadCalendar(db, caregiverId, patientId, dateOf(now), 1);
  return !cal.assumedDuty && now < endOf(t) && cal.inDuty(abs(now), abs(now) + 1) &&
    cal.inDuty(abs(t.start), abs(endOf(t)));
}

export function skipTask(db, { patientId, caregiverId, taskId, reason = null, actor = "caregiver" }) {
  const t = getTask(db, patientId, taskId);
  if (isMedication(t)) throw new AppError(400, "use_record_medication_status", MED_STATUS_HINT, { tool: "record_medication_status", medication_id: t.linked_id, scheduled_for: t.start, task_id: t.id });
  if (!t.can_skip) throw opError("cannot_skip", `"${t.title}" can't be skipped${t.constraint_basis ? ` (${t.constraint_basis})` : ""}.`);
  if ((isClinical(t) || isTimeLocked(t)) && !isApprover(db, caregiverId, patientId)) throw parentOnly(`skip "${t.title}"`);
  if (t.status !== "scheduled") throw opError("invalid_status", `"${t.title}" is ${t.status}.`);
  if (!isApprover(db, caregiverId, patientId) && !(actor === "caregiver" && routineAllowed(db, patientId, caregiverId, taskId))) {
    if (!can(db, caregiverId, patientId, "schedule.propose")) throw parentOnly("skip this activity");
    const proposal = proposeChanges(db, { patientId, caregiverId, actor, requestSummary: reason || "Skip " + t.title,
      operations: [{ op: "skip", task_id: taskId, reason: reason || "Skipped" }] });
    return { proposal, proposal_id: proposal.id, task: publicTask(t) };
  }
  updateTaskColumns(db, patientId, taskId, { status: "skipped", status_reason: reason || "Skipped" });
  return { task: publicTask(getTask(db, patientId, taskId)) };
}

/**
 * Carry a missed (or overdue) non-clinical task forward to a later slot (next free slot unless
 * start_at is given). Creates a new task (origin 'carried_forward'); the original is marked.
 */
export function carryForwardTask(db, { patientId, caregiverId, actor, taskId, startAt = null, nowLocal = null }) {
  const t = getTask(db, patientId, taskId);
  if (isClinical(t)) throw opError("clinical_no_carry_forward", NO_CARRY_CLINICAL);
  if (!["missed", "scheduled", "skipped"].includes(t.status)) throw opError("invalid_status", `"${t.title}" is ${t.status} and can't be carried forward.`);
  nowLocal ??= patientNow(db, patientId);
  let start = startAt;
  if (!start) {
    const from = t.start > nowLocal ? endOf(t) : nowLocal;
    const dates = [0, 1, 2, 3].map((i) => addDays(dateOf(from), i));
    const lo = `${addDays(dates[0], -1)}T00:00`;
    const hi = `${addDays(dates[3], 2)}T00:00`;
    const tasks = [...loadTasks(db, patientId, lo, hi), ...loadExternalTasks(db, caregiverId, patientId, lo, hi)];
    const slots = findFreeSlots({ calendar: loadCalendar(db, caregiverId, patientId, dates[0], 4), tasks, dates, duration: t.duration, notBefore: from });
    if (!slots.length) throw opError("no_free_slot", `No free time found in the next days for "${t.title}". Choose a time.`);
    start = slots[0].start;
  }
  const sim = simulateOperations(db, {
    patientId,
    caregiverId,
    actor,
    operations: [{ op: "create", title: t.title, category: t.category, start_at: start, duration_minutes: t.duration, notes: t.notes, requires_attention: t.requires_attention }],
  });
  const failed = sim.op_results.find((r) => !r.ok);
  if (failed) throw opError(failed.code, failed.message);
  if (sim.blocking.length) throw new AppError(422, "schedule_violation", sim.blocking[0].message, { violations: sim.blocking });
  const c = sim.created[0];
  c.origin = "carried_forward";
  c.instructions = t.instructions;
  c.description = t.description;
  c.constraint_basis = `Carried forward from ${t.start.replace("T", " ")} at the caregiver's request`;
  transaction(db, () => {
    insertTask(db, patientId, c, { origin: "carried_forward", notes: t.notes ?? null, carried_from_task_id: t.id, edited_at: nowIso(), edited_by: isAgentActor(actor) ? actor : caregiverId });
    updateTaskColumns(db, patientId, t.id, { status: "carried_forward", status_reason: `Carried forward to ${start.replace("T", " ")}` });
  });
  return { original: publicTask(getTask(db, patientId, t.id)), task: publicTask(getTask(db, patientId, c.id)), warnings: sim.warnings };
}

// ---------------------------------------------------------------- proposals
function proposalRow(db, patientId, id) {
  const p = plain(db.prepare("SELECT * FROM schedule_proposals WHERE id = ? AND patient_id = ?").get(id, patientId));
  if (!p) throw notFound("Proposal not found");
  return p;
}

/** { name, role, role_label } of the caregiver a proposal was made for, or null. */
export function requestedBy(db, p) {
  if (!db || !p?.caregiver_id || !p?.patient_id) return null;
  return memberAttribution(db, p.caregiver_id, p.patient_id);
}

/**
 * The proposal as the app shows it. With db, requested_by names the person whose request it was
 * (first name plus the role the server holds for them on this child), so a parent approving a change
 * sees "Ruth (Babysitter)" whatever Ruth calls herself. Without db (or without a requester) it is null.
 */
export function shapeProposal(p, db = null) {
  const validation = parseJson(p.validation_json, {}) || {};
  return {
    id: p.id,
    status: p.status,
    created_by: p.created_by,
    requested_by: requestedBy(db, p),
    reason: p.reason,
    created_at: p.created_at,
    decided_at: p.decided_at,
    operations: parseJson(p.operations_json, []),
    summary: (validation.op_results || []).map((r) => (r.ok ? r.summary : `Not possible: ${r.message}`)),
    validation: {
      ok: validation.ok,
      blocking: validation.blocking || [],
      warnings: validation.warnings || [],
      routine_non_clinical: validation.routine_non_clinical,
      requires_caregiver_approval: Boolean(validation.todayOnly) || !validation.routine_non_clinical,
    },
    notes: validation.notes || [],
  };
}

/** Store a proposal with its validation result. Never writes to tasks. */
export function proposeChanges(db, { patientId, caregiverId, actor, requestSummary, operations, notes = [], alternative, todayOnly, replaces }) {
  if (!operations.length) throw badRequest("A proposal needs at least one operation");
  const sim = simulateOperations(db, { patientId, caregiverId, actor, operations, asApprover: true, childActivity: Boolean(todayOnly) });
  const id = newId();
  const createdBy = isAgentActor(actor) ? actor : actor === "caregiver" ? "caregiver" : "system";
  const validation = {
    ok: sim.ok,
    op_results: sim.op_results,
    blocking: sim.blocking,
    warnings: sim.warnings,
    routine_non_clinical: sim.routine_non_clinical,
    base_versions: sim.base_versions,
    alternative,
    ...(todayOnly ? { todayOnly, requires_caregiver_approval: true } : {}),
    violations: [...sim.blocking, ...sim.warnings],
    notes,
  };
  const touchedIds = new Set(operations.map((o) => o.task_id).filter(Boolean));
  transaction(db, () => {
    // An assistant suggestion that breaks a rule is explained in the reply, not left waiting as a
    // "change to approve" that can never be approved.
    const status = !sim.ok && isAgentActor(actor) ? "expired" : "pending";
    db.prepare(
      "INSERT INTO schedule_proposals(id, patient_id, caregiver_id, created_by, reason, status, operations_json, validation_json, created_at, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(id, patientId, caregiverId, createdBy, requestSummary, status, toJson(operations), toJson(validation), nowIso(), status === "pending" ? null : nowIso());
    if (status === "pending" && replaces) {
      const changed = db.prepare("UPDATE schedule_proposals SET status='superseded', decided_at=? WHERE id=? AND patient_id=? AND caregiver_id=? AND created_by='agent:family_schedule' AND status='pending'").run(nowIso(),replaces,patientId,caregiverId);
      if (!changed.changes) throw conflict("That draft has already changed. Please check today's calendar.");
    }
    // A newer proposal for the same tasks replaces an older pending one, so the caregiver never sees
    // two competing answers ("move it to 3" then "make it 4") and can't approve the stale one.
    if (touchedIds.size && status === "pending")
      for (const old of db.prepare("SELECT id, operations_json FROM schedule_proposals WHERE patient_id = ? AND status = 'pending' AND id != ?").all(patientId, id)) {
        const ops = parseJson(old.operations_json, []) || [];
        if (ops.some((o) => o.task_id && touchedIds.has(o.task_id)))
          db.prepare("UPDATE schedule_proposals SET status = 'superseded', decided_at = ? WHERE id = ? AND status = 'pending'").run(nowIso(), old.id);
      }
  });
  return shapeProposal(proposalRow(db, patientId, id), db);
}

export function applyProposal(db, { patientId, caregiverId, actor, proposalId, recheck }) {
  const p = proposalRow(db, patientId, proposalId);
  if (p.status !== "pending") throw opError("not_pending", `This proposal is already ${p.status}.`);
  const stored = parseJson(p.validation_json, {}) || {};
  const operations = parseJson(p.operations_json, []);
  if (stored.todayOnly) {
    if (actor !== "caregiver" || !isApprover(db, caregiverId, patientId)) throw parentOnly("approve this change");
    const now = patientNow(db, patientId);
    const passed = operations.some(op => (op.start_at && op.start_at < now) || (op.task_id && getTask(db, patientId, op.task_id).start < now));
    if (stored.todayOnly !== dateOf(now) || passed) {
      db.prepare("UPDATE schedule_proposals SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'").run(nowIso(), p.id);
      throw conflict("The proposed time has passed. Please request a new change for today.");
    }
  }
  // Only the server-produced replacement for this adult's own visit can be delegated.
  const delegated = actor === "caregiver" && p.caregiver_id === caregiverId && p.created_by === "caregiver" &&
    stored.alternative?.confirmed_by_helper === true && operations.length === 2 && operations[0].op === "cancel" &&
    operations[0].task_id === stored.alternative.task_id && operations[1].op === "create" &&
    operations[1].category === "recreation" && routineAllowed(db, patientId, caregiverId, operations[0].task_id);
  if (!isApprover(db, caregiverId, patientId) && !delegated) throw parentOnly("approve this change");
  if (isAgentActor(actor)) {
    const own = p.created_by === actor;
    if (!own || !stored.routine_non_clinical || !p.reason)
      throw new AppError(
        403,
        "caregiver_approval_required",
        "This change touches a clinical, documented or cancelled task (or was not prepared by you from the caregiver's request). The caregiver must approve it in the app under Pending changes.",
      );
  }
  // Stale check: every task must be unchanged since the proposal was made.
  for (const [taskId, version] of Object.entries(stored.base_versions || {})) {
    const row = db.prepare("SELECT version FROM tasks WHERE id = ? AND patient_id = ?").get(taskId, patientId);
    if (!row || row.version !== version) {
      db.prepare("UPDATE schedule_proposals SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'").run(nowIso(), p.id);
      throw conflict("The schedule changed since this proposal was made, so it expired. Ask for a new proposal.");
    }
  }
  if (stored.alternative) {
    if (!recheck) throw conflict("This alternative needs a fresh check before approval.");
    const expired = recheck(stored.alternative, operations.find(o => o.op === "create"));
    if (expired) {
      db.prepare("UPDATE schedule_proposals SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'").run(nowIso(), p.id);
      const options = expired.remaining.length ? ` Current options: ${expired.remaining.join(", ")}.` : "";
      throw conflict(`Proposal expired. ${expired.reason}${options} Check the choices again. The calendar is unchanged.`, expired);
    }
  }
  const sim = simulateOperations(db, { patientId, caregiverId, actor, operations, childActivity: Boolean(stored.todayOnly) });
  if (!sim.ok) {
    const first = sim.op_results.find((r) => !r.ok);
    throw new AppError(422, "schedule_violation", first ? first.message : sim.blocking[0].message, { violations: sim.blocking, op_results: sim.op_results });
  }
  if (isAgentActor(actor) && !sim.routine_non_clinical) throw new AppError(403, "caregiver_approval_required", "This change needs the caregiver's approval in the app.");
  transaction(db, () => {
    const current = proposalRow(db, patientId, proposalId);
    if (current.status !== "pending") throw opError("not_pending", `This proposal is already ${current.status}.`);
    writeSimulation(db, sim, { patientId, caregiverId, actor });
    db.prepare("UPDATE schedule_proposals SET status = 'applied', decided_at = ?, validation_json = ? WHERE id = ?").run(nowIso(), toJson({ ...stored, applied_by: actor, applied_by_id: caregiverId }), p.id);
  });
  return { proposal: shapeProposal(proposalRow(db, patientId, p.id), db), applied: sim.op_results.length, warnings: sim.warnings };
}

export function rejectProposal(db, { patientId, caregiverId, proposalId, reason = null }) {
  const p = proposalRow(db, patientId, proposalId);
  if (p.status !== "pending") throw opError("not_pending", `This proposal is already ${p.status}.`);
  // A parent turns down any suggestion; anyone else may only withdraw their own.
  if (!isApprover(db, caregiverId, patientId) && p.caregiver_id !== caregiverId) throw parentOnly("turn down someone else's suggestion");
  const v = parseJson(p.validation_json, {}) || {};
  const changed = db.prepare("UPDATE schedule_proposals SET status = 'rejected', decided_at = ?, validation_json = ? WHERE id = ? AND status = 'pending'")
    .run(nowIso(), toJson({ ...v, rejection_reason: reason, rejected_by_id: caregiverId }), p.id).changes;
  if (!changed) throw opError("not_pending", `This proposal is already ${proposalRow(db, patientId, proposalId).status}.`);
  return { proposal: shapeProposal(proposalRow(db, patientId, p.id), db) };
}

/** Changes decided since `sinceIso` (newest first): what the caregiver approved or turned down. */
export function listRecentDecisions(db, patientId, sinceIso) {
  return db
    .prepare("SELECT * FROM schedule_proposals WHERE patient_id = ? AND status IN ('applied','rejected') AND decided_at >= ? ORDER BY decided_at DESC LIMIT 10")
    .all(patientId, sinceIso)
    .map((r) => shapeProposal({ ...r }, db));
}

export function listPendingProposals(db, patientId) {
  return db
    .prepare("SELECT * FROM schedule_proposals WHERE patient_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 20")
    .all(patientId)
    .map((r) => shapeProposal({ ...r }, db));
}

// ---------------------------------------------------------------- overruns
/**
 * A task ran long (actual_end). Records the actual end and proposes shifts for later soft/flexible
 * tasks the same day. Hard tasks never move. Returns { proposal|null, notes }.
 */
export function handleOverrun(db, { patientId, caregiverId, actor, taskId, actualEnd }) {
  const t = getTask(db, patientId, taskId);
  if (!LOCAL_RE.test(actualEnd || "")) throw badRequest("actual_end must be YYYY-MM-DDTHH:MM");
  if (abs(actualEnd) <= abs(t.start)) throw badRequest("actual_end must be after the task's start");
  if (!(isActive(t) || t.status === "completed")) throw badRequest(`"${t.title}" is ${t.status}; an overrun can't be recorded for it.`);
  if (abs(actualEnd) - abs(t.start) > 12 * 60) throw badRequest("An overrun of more than 12 hours can't be right. Check the end time.");
  const overrun = abs(actualEnd) - (abs(t.start) + t.duration);
  if (overrun <= 0) return { proposal: null, notes: [], message: `"${t.title}" did not run over; nothing needs to move.` };
  const day = dateOf(t.start);
  const ctx = loadContext(db, { patientId, caregiverId, startDate: day, endDate: day });
  const plan = planOverrunShifts({ tasks: ctx.tasks, external: ctx.external, calendar: ctx.calendar, overrunTask: { ...t }, actualEnd });
  // Nothing is written yet. The reported end is the proposal's first operation and is stored with the
  // moves when the caregiver approves, so a question ("what if it runs late?") or a rejected proposal
  // leaves the record untouched, and a stale or repeated approval is caught by the version check.
  const operations = [{ op: "record_actual_end", task_id: t.id, actual_end: actualEnd }, ...plan.operations];
  const proposal = proposeChanges(db, {
    patientId,
    caregiverId,
    actor,
    requestSummary: `"${t.title}" ran ${overrun} min over (ended ${clock(actualEnd)}). Shift the rest of the day.`,
    operations,
    notes: plan.notes,
  });
  return { proposal, notes: plan.notes };
}
