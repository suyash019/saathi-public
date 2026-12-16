// Scheduling tools (workstream B). Thin wrappers: zod input validation here, every rule and every
// write in server/scheduling/*. The UI calls the same tools as the caregiver (actor 'caregiver').
//
// Agent access:
//   scheduling  everything
//   assistant   reads + propose_schedule_changes + handle_task_overrun + find_available_time_slots
//   monitor     reads + summaries
import { draftTodayEvent } from "../assistant/today-event.js";
import { recheckAlternative } from "./family.js";
import { proposalStatuses } from "../assistant/plan-status.js";
import { z } from "zod";
import { defineTool } from "./registry.js";
import { registerAgentInstructions } from "../llm/agents.js";
import { citationsFor } from "../lib/citations.js";
import { badRequest, addDays } from "../lib/util.js";
import {
  deriveCareRequirements,
  generateSchedule,
  buildScheduleView,
  buildDailySummary,
  buildWeeklySummary,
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
  planAfterDelay,
  findFreeSlots,
  CATEGORY_NAMES,
} from "../scheduling/index.js";
import { loadRequirements, loadContext, loadCalendar, loadTasks, loadExternalTasks } from "../scheduling/store.js";
import { loadAvailabilityRows, calendarIntervals } from "../scheduling/availability.js";
import { validateTasks } from "../scheduling/validate.js";
import { LOCAL_RE, DATE_RE, TIME_RE, datesInRange } from "../scheduling/time.js";

const READS = ["scheduling", "assistant", "monitor"];
const SCHEDULER = ["scheduling"];
const PROPOSERS = ["scheduling", "assistant"];

const localDT = z.string().regex(LOCAL_RE, "Use local time YYYY-MM-DDTHH:MM");
const dateStr = z.string().regex(DATE_RE, "Use YYYY-MM-DD");
const hhmm = z.string().regex(TIME_RE, "Use HH:MM (24 h)");
const minutes = z.number().int().min(1).max(720);
const category = z.enum(CATEGORY_NAMES);

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const today = (ctx) => ctx.now().date;

const RULES =
  "Hard tasks (documented clock times, appointments, documented breaks) never move. Medication tasks are completed only with record_medication_status and are never carried forward. Soft tasks have a preferred time; flexible tasks fit into free time. Breaks and sleep are protected. Overlaps of attention tasks (also across the caregiver's patients) are conflicts.";

function checkToday(ctx, start, end) {
  if (ctx.actor !== "agent:family_schedule") return;
  const today = ctx.now().date;
  if (start !== today || end !== today || ctx.services.turn?.requestDate !== today) throw badRequest("Choose today only.");
}

// ---------------------------------------------------------------- reads
defineTool({
  name: "get_schedule",
  description: `Get the patient's schedule between two dates (inclusive, max 42 days; agents: keep it to a few days): tasks with times, category, status, constraint type and basis, overdue flags, conflicts, warnings (timing not documented, blocked medications, appointment prep), planned meal dishes, caregiver availability, pending proposals and source citations. ${RULES}`,
  input: z.object({ start_date: dateStr, end_date: dateStr }),
  agents: [...READS, "family_schedule"],
  ui: true,
  handler: (i, ctx) => {
    checkToday(ctx,i.start_date,i.end_date);
    const span = daysBetween(i.start_date, i.end_date);
    if (span < 0 || span > 41) throw badRequest("end_date must be on or after start_date and within 42 days");
    if (ctx.actor === "agent:family_schedule") {
      const tasks=loadTasks(ctx.db, ctx.patient.id, i.start_date+"T00:00", addDays(i.start_date,1)+"T00:00");
      return { activities: tasks.filter(t=>t.status==="scheduled"||t.status==="in_progress").map(t=>({
        title:t.title, start:t.start.slice(11), duration_minutes:t.duration, fixed:t.constraint_type==="hard"
      })) };
    }
    const view = buildScheduleView({
      db: ctx.db,
      patientId: ctx.patient.id,
      caregiverId: ctx.caregiverId,
      start: i.start_date,
      end: i.end_date,
      nowLocal: ctx.now().local,
      medicationRole: ctx.patient.medication_role || "reminder",
    });
    // Every change touching these dates with its status (applied, pending, rejected, withdrawn, expired) and who decided.
    return { ...view, proposals: proposalStatuses(ctx.db, ctx.patient.id, { from: i.start_date, to: i.end_date }) };
  },
});

defineTool({
  name: "get_recurring_care_requirements",
  description:
    "List the recurring care requirements (task templates) behind the schedule: medications with documented times or meal anchors, as-needed (PRN) items that are never scheduled, PT exercises, appointments, meals, breaks and document-derived tasks. Each has constraint_type, constraint_basis, timing_status (documented | preference | derived | default | not_documented | as_needed), blocked_reason and citations.",
  input: z.object({ include_inactive: z.boolean().optional(), category: category.optional() }),
  agents: READS,
  ui: true,
  handler: (i, { db, patient }) => {
    let reqs = loadRequirements(db, patient.id, { activeOnly: !i.include_inactive });
    if (i.category) reqs = reqs.filter((r) => r.category === i.category);
    return {
      requirements: reqs.map((r) => ({
        id: r.id,
        category: r.category,
        title: r.title,
        description: r.description,
        recurrence: r.recurrence,
        duration_minutes: r.duration_minutes,
        duration_source: r.duration_source,
        fixed_time: r.fixed_time,
        preferred_window: r.preferred_window,
        allowed_window: r.allowed_window,
        constraint_type: r.constraint_type,
        constraint_basis: r.constraint_basis,
        timing_status: r.timing_status,
        blocked_reason: r.blocked_reason,
        dependencies: r.dependencies,
        priority: r.priority,
        requires_attention: r.requires_attention,
        can_skip: r.can_skip,
        instructions: r.instructions,
        linked_table: r.linked_table,
        linked_id: r.linked_id,
        origin: r.origin,
        active: r.active,
        warnings: r.warnings,
        classification_note: r.classification_note ?? null,
        citations: [...citationsFor(db, "care_requirements", r.id), ...(r.source_table ? citationsFor(db, r.source_table, r.source_id) : [])],
      })),
    };
  },
});

defineTool({
  name: "get_scheduling_constraints",
  description: `Constraints that govern the schedule for a week starting at a date (default today): caregiver duty hours, breaks and sleep, the hard (documented-time) tasks, requirements with undocumented timing, and the rules the validator enforces. ${RULES}`,
  input: z.object({ date: dateStr.optional() }),
  agents: READS,
  ui: true,
  handler: (i, ctx) => {
    const start = i.date || today(ctx);
    const end = addDays(start, 6);
    const c = loadContext(ctx.db, { patientId: ctx.patient.id, caregiverId: ctx.caregiverId, startDate: start, endDate: end });
    const reqs = loadRequirements(ctx.db, ctx.patient.id);
    return {
      range: { start, end },
      availability: calendarIntervals(c.calendar, start, end),
      duty_hours_assumed: c.calendar.assumedDuty,
      hard_tasks: c.tasks
        .filter((t) => t.constraint_type === "hard" && t.start >= `${start}T00:00` && t.start < `${addDays(end, 1)}T00:00` && ["scheduled", "blocked"].includes(t.status))
        .map((t) => ({ id: t.id, title: t.title, category: t.category, start_at: t.start, duration_minutes: t.duration, constraint_basis: t.constraint_basis, status: t.status })),
      requirements_by_constraint: reqs.reduce((m, r) => ((m[r.constraint_type] = (m[r.constraint_type] || 0) + 1), m), {}),
      timing_not_documented: reqs.filter((r) => r.timing_status === "not_documented").map((r) => ({ id: r.id, title: r.title, category: r.category })),
      rules: RULES,
    };
  },
});

defineTool({
  name: "get_caregiver_availability",
  description: "The signed-in caregiver's documented availability for this patient: duty hours, breaks (service agreement breaks are hard), sleep and time off, as weekly or date-specific rows.",
  input: z.object({}),
  agents: READS,
  ui: true,
  handler: (_, { db, caregiverId, patient }) => {
    const rows = loadAvailabilityRows(db, caregiverId, patient.id);
    return {
      availability: rows.map((r) => ({ ...r, citations: citationsFor(db, "caregiver_availability", r.id) })),
      duty_hours_assumed: !rows.some((r) => r.kind === "duty"),
      note: rows.some((r) => r.kind === "duty") ? null : "No duty hours are documented; the scheduler assumes 07:00-21:00.",
    };
  },
});

defineTool({
  name: "find_available_time_slots",
  description:
    "Find free time for the caregiver on a date (and optionally following days): duty hours minus breaks, sleep and every attention task of all the caregiver's patients. Optionally limit to a window (HH:MM). Returns gaps of at least duration_minutes.",
  input: z.object({ date: dateStr, duration_minutes: minutes, window: z.object({ start: hhmm, end: hhmm }).optional(), days: z.number().int().min(1).max(7).optional() }),
  agents: [...PROPOSERS, "family_schedule"],
  ui: true,
  handler: (i, ctx) => {
    checkToday(ctx,i.date,addDays(i.date,(i.days||1)-1));
    const dates = datesInRange(i.date, i.days || 1);
    const lo = `${addDays(dates[0], -1)}T00:00`;
    const hi = `${addDays(dates[dates.length - 1], 2)}T00:00`;
    const tasks = [...loadTasks(ctx.db, ctx.patient.id, lo, hi), ...loadExternalTasks(ctx.db, ctx.caregiverId, ctx.patient.id, lo, hi)];
    const calendar = loadCalendar(ctx.db, ctx.caregiverId, ctx.patient.id, dates[0], dates.length);
    const slots = findFreeSlots({ calendar, tasks, dates, duration: i.duration_minutes, window: i.window || null, notBefore: ctx.now().local });
    return { slots, duty_hours_assumed: calendar.assumedDuty };
  },
});

defineTool({
  name: "detect_schedule_conflicts",
  description:
    "Validate the schedule between two dates: overlapping attention tasks (also with the caregiver's other patients), hard tasks off their documented time, tasks outside documented windows or duty hours, tasks in breaks or sleep, medication-to-meal anchor violations, duplicates and blocked tasks. Returns errors and warnings with messages and task ids.",
  input: z.object({ start_date: dateStr, end_date: dateStr }),
  agents: [...READS, "family_schedule"],
  ui: true,
  handler: (i, ctx) => {
    checkToday(ctx,i.start_date,i.end_date);
    const span = daysBetween(i.start_date, i.end_date);
    if (span < 0 || span > 41) throw badRequest("end_date must be on or after start_date and within 42 days");
    const c = loadContext(ctx.db, { patientId: ctx.patient.id, caregiverId: ctx.caregiverId, startDate: i.start_date, endDate: i.end_date });
    const inRange = new Set(c.tasks.filter((t) => t.start >= `${i.start_date}T00:00` && t.start < `${addDays(i.end_date, 1)}T00:00`).map((t) => t.key));
    const violations = validateTasks({ tasks: c.tasks, external: c.external, calendar: c.calendar }).filter((v) => v.task_keys.some((k) => inRange.has(k)));
    if (ctx.actor === "agent:family_schedule") return { conflicts: violations.map(v=>({severity:v.severity,code:v.code})) };
    return { errors: violations.filter((v) => v.severity === "error"), warnings: violations.filter((v) => v.severity === "warning") };
  },
});

defineTool({
  name: "get_schedule_summary",
  description:
    "Operational summary for a day or the week containing a date: planned, completed, outstanding, overdue, missed tasks, meals, upcoming appointments and concerns (conflicts, blocked tasks, undocumented timing, open discrepancies). Not a clinical record.",
  input: z.object({ kind: z.enum(["daily", "weekly"]), date: dateStr.optional() }),
  agents: READS,
  ui: true,
  handler: (i, ctx) => {
    const args = { db: ctx.db, patientId: ctx.patient.id, caregiverId: ctx.caregiverId, date: i.date || today(ctx), nowLocal: ctx.now().local };
    return i.kind === "daily" ? buildDailySummary(args) : buildWeeklySummary(args);
  },
});

// ---------------------------------------------------------------- task changes
const scope = (ctx) => ({ db: ctx.db, patientId: ctx.patient.id, caregiverId: ctx.caregiverId, actor: ctx.actor });

defineTool({
  name: "create_task",
  description:
    "Add a one-off NON-clinical task (meal, personal care, household, errand, recreation, companionship, caregiver break, other) at a time. Clinical tasks (medication, therapy, appointment, monitoring) come only from documented records and are refused. Validated against overlaps, breaks and duty hours.",
  input: z.object({ title: z.string().min(1).max(200), category, start_at: localDT, duration_minutes: minutes.optional(), notes: z.string().max(2000).optional(), requires_attention: z.boolean().optional(), confirm_overlap: z.boolean().optional().describe("Keep it even though it overlaps a fixed-time task (asked first).") }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) => {
    const { confirm_overlap: confirmOverlap, ...input } = i;
    return createTask(ctx.db, { ...scope(ctx), input, confirmOverlap: Boolean(confirmOverlap) });
  },
});

defineTool({
  name: "update_task",
  description:
    "Change a task's start time, duration, title or notes. Hard tasks (documented times) and medication tasks: only duration and notes can change. Validated server-side; refused with the list of violations if the change would break a rule. Agents may only change routine non-clinical tasks; otherwise use propose_schedule_changes. apply_to_future (caregiver UI) saves a corrected duration estimate for future occurrences.",
  input: z.object({
    task_id: z.string().min(1),
    start_at: localDT.optional(),
    duration_minutes: minutes.optional(),
    title: z.string().min(1).max(200).optional(),
    notes: z.string().max(4000).optional(),
    expected_version: z.number().int().optional(),
    apply_to_future: z.boolean().optional(),
    confirm_overlap: z.boolean().optional(),
  }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) =>
    updateTask(ctx.db, {
      ...scope(ctx),
      confirmOverlap: Boolean(i.confirm_overlap),
      taskId: i.task_id,
      startAt: i.start_at,
      durationMinutes: i.duration_minutes,
      title: i.title,
      notes: i.notes,
      expectedVersion: i.expected_version ?? null,
      applyToFuture: Boolean(i.apply_to_future) && ctx.actor === "caregiver",
    }),
});

defineTool({
  name: "complete_task",
  description: "Mark an ordinary task done. Medication tasks are refused: record them with record_medication_status (medication_id, scheduled_for = the task's start_at, status, task_id).",
  input: z.object({ task_id: z.string().min(1), early: z.boolean().optional().describe("Parents only: it really was done more than 30 minutes before its time.") }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) => completeTask(ctx.db, { ...scope(ctx), taskId: i.task_id, early: Boolean(i.early), nowLocal: ctx.now().local }),
});

defineTool({
  name: "uncomplete_task",
  description: "Undo marking an ordinary task done (medication records are corrected in the medication module).",
  input: z.object({ task_id: z.string().min(1) }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) => uncompleteTask(ctx.db, { ...scope(ctx), taskId: i.task_id }),
});

defineTool({
  name: "mark_task_missed",
  description:
    "Mark an ordinary task as missed. Medication doses are recorded with record_medication_status instead. Nothing is carried forward automatically; non-clinical tasks may be carried forward only if the caregiver asks (carry_forward_task).",
  input: z.object({ task_id: z.string().min(1), reason: z.string().max(500).optional() }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) => markTaskMissed(ctx.db, { ...scope(ctx), taskId: i.task_id, reason: i.reason ?? null }),
});

defineTool({
  name: "carry_forward_task",
  description:
    "Only when the caregiver asks: move a missed or overdue NON-clinical task to a later time (start_at, or the next free slot). Medication and treatment tasks are never carried forward and you must never suggest taking a missed dose later.",
  input: z.object({ task_id: z.string().min(1), start_at: localDT.optional() }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) => carryForwardTask(ctx.db, { ...scope(ctx), taskId: i.task_id, startAt: i.start_at ?? null, nowLocal: ctx.now().local }),
});

defineTool({
  name: "skip_task",
  description: "Skip a task that is allowed to be skipped (can_skip). Medication and documented clinical tasks cannot be skipped here.",
  input: z.object({ task_id: z.string().min(1), reason: z.string().max(500).optional() }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) => skipTask(ctx.db, { ...scope(ctx), taskId: i.task_id, reason: i.reason ?? null }),
});

// ---------------------------------------------------------------- proposals
const operation = z.discriminatedUnion("op", [
  z.object({ op: z.literal("move"), task_id: z.string().min(1), start_at: localDT }),
  z.object({ op: z.literal("resize"), task_id: z.string().min(1), duration_minutes: minutes }),
  z.object({ op: z.literal("create"), title: z.string().min(1).max(200), category, start_at: localDT, duration_minutes: minutes.optional(), notes: z.string().max(2000).optional(), requires_attention: z.boolean().optional() }),
  z.object({ op: z.literal("cancel"), task_id: z.string().min(1), reason: z.string().max(500).optional() }),
]);

defineTool({
  name: "draft_today_event",
  description: "Prepare one everyday event for today. Add a new activity, edit its start time or duration, or revise the pending draft the user just saw. A parent approves separately.",
  input: z.object({
    action: z.enum(["add","edit"]), title:z.string().trim().min(1).max(90),
    start:hhmm.optional(), duration_minutes:minutes.optional(),
    offset_minutes:z.number().int().min(-720).max(720).optional(),
    relation:z.enum(["before","after"]).optional(), anchor:z.string().min(1).max(90).optional()
  }).strict(),
  agents: ["family_schedule"],
  permission: "schedule.propose",
  mutates: true,
  handler: draftTodayEvent,
});

defineTool({
  name: "propose_schedule_changes",
  description:
    "Prepare schedule changes for the caregiver to approve: operations move (task_id, start_at), resize (task_id, duration_minutes), create (non-clinical task) and cancel (non-clinical task). Nothing is written to the schedule. The result says whether each operation is possible, any violations, and whether it is a routine non-clinical edit. Pass request_summary: the caregiver's request in their words.",
  input: z.object({
    request_summary: z.string().min(3).max(1000).optional().describe("The caregiver's request, in their words (required)."),
    reason: z.string().min(3).max(1000).optional().describe("Alias of request_summary."),
    operations: z.array(operation).min(1).max(30),
  }),
  mutates: true,
  agents: PROPOSERS,
  ui: true,
  handler: (i, ctx) => {
    const summary = i.request_summary || i.reason;
    if (!summary) throw badRequest("request_summary (the caregiver's request) is required");
    const p = proposeChanges(ctx.db, { ...scope(ctx), requestSummary: summary, operations: i.operations });
    return { proposal_id: p.id, ...p };
  },
});

defineTool({
  name: "apply_schedule_proposal",
  description:
    "Apply a pending proposal after re-validating it. Agents may apply only proposals they created themselves whose every operation is a routine non-clinical edit the caregiver explicitly requested (no clinical or documented-time tasks, no cancellations); anything else must be approved by the caregiver in the app.",
  input: z.object({ proposal_id: z.string().min(1) }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) => applyProposal(ctx.db, { ...scope(ctx), proposalId: i.proposal_id, recheck: (input, create) => recheckAlternative(input, ctx, create) }),
});

defineTool({
  name: "reject_schedule_proposal",
  description: "Reject a pending schedule proposal (nothing changes).",
  input: z.object({ proposal_id: z.string().min(1), reason: z.string().max(500).optional() }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) => rejectProposal(ctx.db, { ...scope(ctx), proposalId: i.proposal_id, reason: i.reason ?? null }),
});

defineTool({
  name: "handle_task_overrun",
  description:
    "A task ran long (e.g. an appointment ended an hour late). Records the actual end and returns a proposal that shifts later soft/flexible tasks that day. Hard tasks (documented times, medications) never move; they are listed if the overrun now overlaps them. The caregiver approves the proposal.",
  input: z.object({ task_id: z.string().min(1), actual_end: localDT }),
  mutates: true,
  agents: PROPOSERS,
  ui: true,
  handler: (i, ctx) => handleOverrun(ctx.db, { ...scope(ctx), taskId: i.task_id, actualEnd: i.actual_end }),
});

defineTool({
  name: "plan_after_delay",
  description:
    "Something ran late (\"the appointment ran 45 minutes late, what can we still fit?\"). Give task_id, or leave it out to use today's most recent appointment, plus delay_minutes or actual_end. Returns the next documented-time commitment with its source, the free minutes before it, what still fits, what moves later, what can't happen today, which conflicts the delay created, a pending proposal (the end time and moves are saved only when the caregiver approves) and at most one decision for the caregiver. Writes nothing else.",
  input: z.object({ task_id: z.string().min(1).optional(), delay_minutes: z.number().int().min(1).max(720).optional(), actual_end: localDT.optional() }),
  mutates: true,
  agents: [...PROPOSERS, "family_schedule"],
  ui: true,
  handler: (i, ctx) => {
    if (ctx.actor !== "agent:family_schedule") return planAfterDelay(ctx.db, { ...scope(ctx), taskId:i.task_id??null, delayMinutes:i.delay_minutes??null, actualEnd:i.actual_end??null, nowLocal:ctx.now().local });
    const {turn,frame}=ctx.services;
    const task=frame?.slots?.task;
    if (!turn?.scheduleRequest?.delay || turn.delayResult || turn.draft || ctx.services.noWrites ||
        !task?.start_at?.startsWith(ctx.now().date) || turn.requestDate!==ctx.now().date ||
        i.actual_end || i.task_id && i.task_id!==task.id || i.delay_minutes!==frame.slots.delay_minutes)
      throw badRequest("Which scheduled activity ran late, and by how long?");
    const result=planAfterDelay(ctx.db,{...scope(ctx),taskId:task.id,delayMinutes:i.delay_minutes,nowLocal:ctx.now().local});
    turn.delayResult=result;
    return {status:result.status,proposal_id:result.proposal?.id};
  },
});

defineTool({
  name: "generate_weekly_schedule",
  description:
    "Refresh care requirements from the records and generate (or refresh) the schedule for 7 days from start_date (default: today). Idempotent: never duplicates tasks and never moves completed, locked or caregiver-edited tasks. Returns counts, conflicts and warnings.",
  input: z.object({ start_date: dateStr.optional(), days: z.number().int().min(1).max(14).optional() }),
  mutates: true,
  agents: SCHEDULER,
  ui: true,
  handler: (i, ctx) => {
    const requirements = deriveCareRequirements({ db: ctx.db, patientId: ctx.patient.id, today: today(ctx) });
    const r = generateSchedule({ db: ctx.db, patientId: ctx.patient.id, caregiverId: ctx.caregiverId, startDate: i.start_date || today(ctx), days: i.days || 7, nowLocal: ctx.now().local });
    return {
      requirements: { created: requirements.created, updated: requirements.updated, deactivated: requirements.deactivated },
      created: r.created,
      updated: r.updated,
      unchanged: r.unchanged,
      cancelled: r.cancelled,
      horizon: r.horizon,
      algorithm: r.algorithm,
      conflicts: r.conflicts.slice(0, 30).map((c) => ({ code: c.code, message: c.message, task_ids: c.task_ids })),
      warnings: r.warnings.slice(0, 30).map((w) => ({ code: w.code, message: w.message })),
      unplaced: r.unplaced,
    };
  },
});

// ---------------------------------------------------------------- agent instructions
registerAgentInstructions(
  "scheduling",
  `You are the scheduling agent for a professional caregiver. You keep the patient's daily and weekly schedule workable. Deterministic tools validate every change; you translate requests into tool calls and explain results.

How to work:
1. Look before you change: call get_schedule for the affected day(s) (keep ranges short) and use task ids from it. Use find_available_time_slots to find free time and get_scheduling_constraints for duty hours, breaks and documented times.
2. Translate the request into structured operations, then validate them with propose_schedule_changes (move: task_id + start_at; resize: task_id + duration_minutes; create: non-clinical task; cancel: non-clinical task). Pass the caregiver's words as request_summary.
   - "Maya's doctor's appointment ran an hour late, move the rest of my afternoon" -> find the appointment task, call handle_task_overrun with actual_end; it returns a proposal.
   - "Finish laundry before lunch tomorrow" -> find the laundry task and lunch tomorrow, find a free slot that ends before lunch starts, propose a move.
   - "Move PT exercises to the morning if her plan allows" -> check each exercise task's constraint_basis and window; propose moves only within what the plan documents; if the plan fixes times, say so and change nothing.
   - "Give me an hour break Wednesday afternoon" -> find a free hour Wednesday afternoon with find_available_time_slots, propose create (category break, 60 min).
3. Material changes need the caregiver's approval: anything touching medication, therapy, appointment or monitoring tasks, any cancellation, several tasks at once, or anything with warnings. Present the proposal plainly (what moves where, what the validator noted) and tell the caregiver to approve or reject it under Pending changes. You may apply a proposal yourself (apply_schedule_proposal) only when it is a routine non-clinical edit the caregiver explicitly asked for and it validated cleanly; the tool enforces this.
4. Never change documented clinical requirements: medication times, meal anchors ("30 min before breakfast"), appointment times and documented exercise times are fixed. Do not invent times for anything whose timing is not documented; say "timing not documented" and suggest asking the care team.
5. Medication tasks are recorded only with record_medication_status (the medication workflow), never with complete_task. Never carry forward, reschedule or suggest taking a missed or late dose; refer dose questions to the prescriber or pharmacist.
6. Missed non-clinical tasks are carried forward only when the caregiver asks (carry_forward_task).
7. Explain conflicts in plain words (which tasks, what time) and offer options; do not resolve conflicts between two documented-time tasks by moving either of them.
Dates and times are the patient's local wall-clock time (YYYY-MM-DDTHH:MM).`,
);
