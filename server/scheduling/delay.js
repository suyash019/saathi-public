// "It ran late. What can we still fit before the next fixed commitment?"
//
// Deterministic: code finds the delayed task, the next documented-time commitment, the free minutes in
// between, what still fits, what moves and what can't happen today. It writes nothing except a pending
// proposal (handleOverrun); the reported end time and the moves are stored only when the caregiver
// approves. When nothing feasible exists it returns one decision for the caregiver instead.
import { badRequest } from "../lib/util.js";
import { isActive, isBreak, isTimeLocked, isMedication, isClinical, endAbs } from "./model.js";
import { validateTasks } from "./validate.js";
import { protectedIntervals } from "./availability.js";
import { handleOverrun } from "./operations.js";
import { buildScheduleView } from "./views.js";
import { loadContext, loadTasks, getTask, patientNow } from "./store.js";
import { abs, toLocal, dateOf, mergeIntervals, subtractIntervals, clock } from "./time.js";
import { addDays } from "../lib/util.js";

export { clock } from "./time.js";

const conflictKey = (v) => `${v.code}|${[...v.task_ids].sort().join(",")}`;
const isCommitment = (t) => isActive(t) && t.start && isTimeLocked(t) && !isBreak(t) && t.requires_attention;

/**
 * Candidates for "the appointment" / "it" when no task id is given: today's tasks that have started.
 * Appointments first, then longer non-medication tasks, most recent first.
 */
export function delayCandidates(db, patientId, nowLocal) {
  const day = dateOf(nowLocal);
  const started = loadTasks(db, patientId, `${day}T00:00`, `${addDays(day, 1)}T00:00`).filter(
    (t) => (isActive(t) || t.status === "completed") && t.start <= nowLocal && !isMedication(t) && !isBreak(t),
  );
  const recent = started.sort((a, b) => abs(b.start) - abs(a.start));
  const appts = recent.filter((t) => t.category === "appointment");
  return appts.length ? appts : recent.filter((t) => t.duration >= 20).slice(0, 3);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{patientId:string, caregiverId:string, actor:string, taskId?:string|null, delayMinutes?:number|null, actualEnd?:string|null, nowLocal?:string|null}} p
 */
export function planAfterDelay(db, { patientId, caregiverId, actor, taskId = null, delayMinutes = null, actualEnd = null, nowLocal = null }) {
  nowLocal ??= patientNow(db, patientId);
  let task;
  if (taskId) task = getTask(db, patientId, taskId);
  else {
    const cands = delayCandidates(db, patientId, nowLocal);
    if (cands.length !== 1 && !(cands.length && cands[0].category === "appointment")) {
      return {
        status: "needs_task",
        question: cands.length ? "Which one ran late?" : "Which task ran late? Nothing has started yet today.",
        candidates: cands.map((t) => ({ id: t.id, title: t.title, start_at: t.start })),
      };
    }
    task = cands[0];
  }
  const plannedEnd = toLocal(abs(task.start) + task.duration);
  if (!actualEnd) {
    if (!(Number.isInteger(delayMinutes) && delayMinutes > 0)) return { status: "needs_delay", question: `How late did "${task.title}" run, or when did it end?`, task: { id: task.id, title: task.title, planned_end: plannedEnd } };
    if (delayMinutes > 12 * 60) throw badRequest("A delay of more than 12 hours can't be right. Check the time.");
    actualEnd = toLocal(abs(plannedEnd) + delayMinutes);
  }
  const delay = abs(actualEnd) - abs(plannedEnd);
  const day = dateOf(task.start);
  const ctx = loadContext(db, { patientId, caregiverId, startDate: day, endDate: day });
  const onDay = (t) => t.start && dateOf(t.start) === day;

  // Conflicts already there, and the ones the delay itself creates (before any move).
  const before = validateTasks({ tasks: ctx.tasks, external: ctx.external, calendar: ctx.calendar }).filter((v) => v.severity === "error");
  const dayKeys = new Set(ctx.tasks.filter(onDay).map((t) => t.key));
  const relevant = (v) => v.task_keys.some((k) => dayKeys.has(k));
  const beforeSet = new Set(before.filter(relevant).map(conflictKey));
  const withEnd = ctx.tasks.map((t) => (t.id === task.id ? { ...t, actual_end: actualEnd } : t));
  const afterFact = validateTasks({ tasks: withEnd, external: ctx.external, calendar: ctx.calendar }).filter((v) => v.severity === "error" && relevant(v));
  const createdByDelay = afterFact.filter((v) => !beforeSet.has(conflictKey(v)));

  // Next documented-time commitment after the new end, and documented tasks the overrun now covers.
  const commitments = ctx.tasks.filter((t) => onDay(t) && t.id !== task.id && isCommitment(t)).sort((a, b) => abs(a.start) - abs(b.start));
  const next = commitments.find((t) => abs(t.start) >= abs(actualEnd)) || null;
  const covered = commitments.filter((t) => abs(t.start) >= abs(plannedEnd) && abs(t.start) < abs(actualEnd));
  const bounds = ctx.calendar.coverBounds(day);
  const boundary = next ? abs(next.start) : bounds[1];

  // Free minutes between the new end and that commitment (protected breaks and sleep don't count).
  const prot = protectedIntervals(ctx.calendar, ctx.tasks.filter((t) => isBreak(t) && isActive(t) && t.start));
  const fixedBusy = ctx.tasks.filter((t) => onDay(t) && t.id !== task.id && isCommitment(t)).map((t) => [abs(t.start), endAbs(t)]);
  const gaps = abs(actualEnd) < boundary ? subtractIntervals([[abs(actualEnd), boundary]], mergeIntervals([...prot.map((p) => [p.start, p.end]), ...fixedBusy])) : [];
  const freeMinutes = gaps.reduce((n, [s, e]) => n + (e - s), 0);

  const overrun = handleOverrun(db, { patientId, caregiverId, actor, taskId: task.id, actualEnd });
  const proposal = overrun.proposal;
  const moves = new Map((proposal?.operations || []).filter((o) => o.op === "move").map((o) => [o.task_id, o.start_at]));
  const noTime = new Set((overrun.notes || []).filter((n) => n.kind === "no_time").map((n) => n.task_id));

  const affected = ctx.tasks
    .filter((t) => onDay(t) && t.id !== task.id && isActive(t) && !isTimeLocked(t) && !isBreak(t) && abs(t.start) >= abs(task.start))
    .sort((a, b) => abs(a.start) - abs(b.start));
  const fits = [];
  const after = [];
  const cannot = [];
  for (const t of affected) {
    const item = { id: t.id, title: t.title, category: t.category, duration_minutes: t.duration, from: t.start, clinical: isClinical(t), deadline: t.allowed_window?.end ?? null };
    if (noTime.has(t.id)) {
      cannot.push({ ...item, reason: "No free time is left today." });
      continue;
    }
    const start = moves.get(t.id) || t.start;
    const row = { ...item, start_at: start, moved: moves.has(t.id) };
    if (abs(start) + t.duration <= boundary) {
      if (abs(t.start) < boundary || row.moved) fits.push(row);
    } else if (row.moved || abs(t.start) < boundary) after.push(row);
  }

  // Source for the next commitment, so "fixed" is never an unexplained claim.
  let nextOut = null;
  if (next) {
    const view = buildScheduleView({ db, patientId, caregiverId, start: day, end: day, nowLocal });
    const shaped = view.tasks.find((x) => x.id === next.id);
    nextOut = { id: next.id, title: next.title, start_at: next.start, category: next.category, constraint_basis: next.constraint_basis || null, citations: (shaped?.citations || []).slice(0, 2) };
  }

  const decision = decideFor(cannot, proposal);
  const byStart = (a, b) => abs(a.start_at) - abs(b.start_at);
  fits.sort(byStart);
  after.sort(byStart);
  const plannedMinutes = fits.reduce((n, t) => n + Math.max(0, Math.min(boundary, abs(t.start_at) + t.duration_minutes) - Math.max(abs(actualEnd), abs(t.start_at))), 0);
  return {
    status: delay > 0 ? "planned" : "no_overrun",
    now: nowLocal,
    planned_minutes: plannedMinutes,
    open_minutes: Math.max(0, freeMinutes - plannedMinutes),
    delayed_task: { id: task.id, title: task.title, start_at: task.start, planned_end: plannedEnd, actual_end: actualEnd, delay_minutes: delay },
    next_fixed: nextOut,
    free_minutes: freeMinutes,
    boundary: toLocal(boundary),
    fits_before: fits,
    moves_after: after,
    cannot_fit: cannot,
    covered_fixed: covered.map((t) => ({ id: t.id, title: t.title, start_at: t.start })),
    conflicts: {
      already_present: beforeSet.size,
      created_by_delay: createdByDelay.map((v) => v.message),
      blocking: proposal?.validation?.blocking?.map((v) => v.message) || [],
    },
    proposal: proposal || null,
    decision,
    written: false,
  };
}

// Which choices make sense depends on what can't fit. Treatment is never pushed to another day by the
// app; a meal or personal care is not "moved to tomorrow"; chores and outings can be.
const CARRY_OK = new Set(["household", "errand", "recreation", "companionship", "other"]);
function decideFor(cannot, proposal) {
  if (!cannot.length) {
    if (proposal && proposal.validation && proposal.validation.ok === false) {
      const why = proposal.validation.blocking?.[0]?.message || proposal.summary.find((s) => s.startsWith("Not possible")) || "The change breaks a schedule rule.";
      return { question: `I can't make this change safely: ${why} What would you like to do instead?`, options: [] };
    }
    return null;
  }
  // A documented deadline ("before 5:30, the pharmacy closes") comes first: it can't wait until tomorrow
  // without someone deciding that.
  const rank = (c) => (c.deadline && !c.clinical ? -1 : c.clinical ? 0 : CARRY_OK.has(c.category) ? 2 : 1);
  const sorted = [...cannot].sort((x, y) => rank(x) - rank(y));
  const kind = rank(sorted[0]);
  const group = sorted.filter((c) => rank(c) === kind);
  const rest = sorted.filter((c) => rank(c) !== kind);
  const names = group.map((c) => c.title).join(" and ");
  const also = rest.length ? ` (Also no time today for ${rest.map((c) => c.title).join(", ")}; you can decide those after.)` : "";
  const ids = group.map((c) => c.id);
  if (kind === -1) {
    const by = clock(group[0].deadline);
    return {
      question: `${names} has to be done by ${by} and no free slot is left before then. Do it now (about ${group[0].duration_minutes} minutes), or leave it for today?${also}`,
      options: [{ label: "I'll do it now", tool: null, task_ids: ids }, { label: "Leave it today", tool: "skip_task", task_ids: ids }],
    };
  }
  if (kind === 0)
    return {
      question: `There's no time left today for ${names}. It's part of the care plan, so Saathi won't move it to tomorrow. Mark it missed so the care team sees it, or keep it and fit it in yourself?${also}`,
      options: [{ label: "Mark missed", tool: "mark_task_missed", task_ids: ids }, { label: "Keep it", tool: null, task_ids: ids }],
    };
  if (kind === 1)
    return {
      question: `${names} no longer has a free slot today. Keep it at its usual time anyway (it will overlap), or skip it today?${also}`,
      options: [{ label: "Keep it", tool: null, task_ids: ids }, { label: "Skip today", tool: "skip_task", task_ids: ids }],
    };
  return {
    question: `There's no time left today for ${names}. Skip it today, or move it to tomorrow?${also}`,
    options: [{ label: "Skip today", tool: "skip_task", task_ids: ids }, { label: "Move to tomorrow", tool: "carry_forward_task", task_ids: ids }],
  };
}

/** Plain-language answer for the caregiver (deterministic; no model needed). */
export function describeDelayPlan(r, name = "") {
  if (r.status === "needs_task") return `${r.question}${r.candidates.length ? "\n" + r.candidates.map((c) => `- ${c.title} (${clock(c.start_at)})`).join("\n") : ""}`;
  if (r.status === "needs_delay") return r.question;
  const d = r.delayed_task;
  if (r.status === "no_overrun") return `"${d.title}" didn't run past its planned end (${clock(d.planned_end)}), so nothing needs to move.`;
  const lines = [`**${d.title}** ended at ${clock(d.actual_end)}, ${d.delay_minutes} minutes later than planned.`];
  if (r.next_fixed) {
    const src = r.next_fixed.citations?.[0];
    const basis = src ? ` (documented: ${src.document_title || src.filename}${src.page ? `, p. ${src.page}` : ""})` : r.next_fixed.constraint_basis ? ` (${r.next_fixed.constraint_basis})` : "";
    lines.push(`Next fixed commitment: **${clock(r.next_fixed.start_at)} ${r.next_fixed.title}**${basis}. Until then you have ${r.free_minutes} minutes outside fixed times: ${r.planned_minutes} already planned, **${r.open_minutes} open**.`);
  } else lines.push(`Nothing else today has a fixed time. Until ${clock(r.boundary)} you have ${r.free_minutes} minutes: ${r.planned_minutes} already planned, **${r.open_minutes} open**.`);
  for (const c of r.covered_fixed)
    lines.push(
      c.start_at < (r.now || "")
        ? `${c.title} was due at ${clock(c.start_at)}, during the delay. Its time is documented and doesn't move; record what happened on the Medications or Schedule page.`
        : `${c.title} has a documented time and stays at ${clock(c.start_at)}, inside the delay. Plan how to cover it.`,
    );
  if (r.fits_before.length) lines.push(`Still fits before then: ${r.fits_before.map((t) => `${t.title} ${t.moved ? `(moves to ${clock(t.start_at)})` : `(${clock(t.start_at)})`}`).join(", ")}.`);
  if (r.moves_after.length) lines.push(`Moves later: ${r.moves_after.map((t) => `${t.title} → ${clock(t.start_at)}`).join(", ")}.`);
  if (r.decision) lines.push(`**One decision for you:** ${r.decision.question}`);
  if (r.proposal?.status === "pending") lines.push(r.decision ? "Approve the rest below, or decide first." : "Nothing has changed yet. Approve below to save it.");
  return lines.join("\n\n");
}
