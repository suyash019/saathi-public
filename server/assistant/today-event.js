// Bind each request to today and, for explicit revisions, the last pending draft.
import { storableFrame } from "./frame.js";
import { transaction } from "../db/connection.js";
import { can } from "../family/permissions.js";
import { makeContext, executeTool } from "../tools/registry.js";
import { loadContext, loadTasks, rangeBounds } from "../scheduling/store.js";
import { endOf, isActive, isClinical, isTimeLocked } from "../scheduling/model.js";
import { proposeChanges } from "../scheduling/operations.js";
import { clock } from "../scheduling/time.js";
import { addMinutesLocal, badRequest } from "../lib/util.js";

import { checkedEvent, clinical, ordinary, titleKey, todayRequest } from "./calendar-request.js";
import { taskCites } from "./task-sources.js";
import { findFreeSlots } from "../scheduling/engine.js";
import { describeDelayPlan } from "../scheduling/delay.js";
export { todayRequest } from "./calendar-request.js";

// "When is dinner? Fit in 20 minutes of reading after it." Resolve that
// single reference from today's calendar. The second clause still has to
// parse as an explicit new activity and goes through the normal draft tool.
export function planAroundLookup({ db, patientId, now, text, page }) {
  const parts = text.match(/^(?:when(?: is|['’]s)|what time is) (.+?)(?:\?\s*|,?\s+and\s+)(?:then )?((?:please )?(?:(?:can|could|would) you )?(?:add|schedule|fit in|squeeze in|make room for|set aside)\s+.+)$/i);
  if (!parts || /\b(?:if|unless|maybe|hypothetically|instead|don['’]t|not|never|without)\b/i.test(text)) return null;
  const [, subject, command] = parts;
  const relative = command.match(/\b(before|after) (?:it|that|this)(?: (?:event|activity|call))?(?=$|[,.?!]|\s+(?:for|and|before|after)\b)/i);
  if (!relative || /[.?!]\s+\S/.test(command)) return null;
  const selected = page?.path?.startsWith("/calendar?") && new URLSearchParams(page.path.split("?")[1]).get("date");
  if ((selected && selected !== now.date && !/\btoday\b/i.test(subject)) || /\b(?:tomorrow|yesterday|next|last|week)\b/i.test(subject))
    return { error: "I can only draft around an activity on today’s calendar. Which one should I use?" };
  const relation = relative[1].toLowerCase();
  const event = todayRequest(command.replace(relative[0], relation + " the reference activity"));
  if (event?.error) return event;
  if (event?.action !== "add" || !event.title || !event.window?.[relation]) return null;
  const tasks = loadTasks(db, patientId, ...rangeBounds(now.date, now.date)).filter(t => t.status === "scheduled");
  const key = titleKey(subject.replace(/\btoday\b/gi, "").replace(/^(?:the|his|her|our) /i, "").replace(/['’]s\b/g, ""));
  const words = key.split(" ").filter(Boolean);
  const matches = words.length ? tasks.filter(t => words.every(w => titleKey(t.title).split(" ").includes(w))) : [];
  if (matches.length !== 1) return { error: "Which event on today’s calendar should I plan around? Please use its title." };
  const task = matches[0];
  event.window[relation] = task.title;
  event.command = command;
  event.reference = { id: task.id, version: task.version, relation };
  return event;
}

// Only the immediately preceding answer can supply the subject of "it".
// A clarification carries its draft reference, never a copy of its old operations.
export function pendingEvent(db, patientId, caregiverId, prior, date) {
  const last = prior.at(-1);
  const display = last?.role === "assistant" ? last.display : null;
  const id = display?.today_draft_id ?? display?.proposals?.find(p => p.created_by === "agent:family_schedule")?.id;
  return id ? readDraft(db, patientId, caregiverId, id, date) : null;
}

function readDraft(db, patientId, caregiverId, id, date) {
  const closed = { unavailable: "That draft is no longer pending. Name the activity to suggest a new change for today." };
  const changed = { unavailable: "The calendar changed since that draft. Name the activity to suggest a fresh change." };
  const row = db
    .prepare(
      "SELECT * FROM schedule_proposals WHERE id=? AND patient_id=? AND caregiver_id=? AND created_by='agent:family_schedule' AND status='pending'",
    )
    .get(id, patientId, caregiverId);
  if (!row) return closed;
  const validation = JSON.parse(row.validation_json);
  if (validation.todayOnly !== date) return closed;
  const ops = JSON.parse(row.operations_json);
  const add = ops.length === 1 && ops[0].op === "create" && ops[0].category === "other" ? ops[0] : null;
  if (!add && (!ops.length || ops.some(op => op.task_id !== ops[0].task_id || !["move", "resize"].includes(op.op)))) return changed;
  const task = add
    ? null
    : db.prepare("SELECT id,title,start_at,duration_minutes,version FROM tasks WHERE patient_id=? AND id=?").get(patientId, ops[0].task_id);
  if (!add && (!task || task.version !== validation.base_versions?.[task.id])) return changed;
  return {
    id,
    action: add ? "add" : "edit",
    title: add?.title ?? task.title,
    taskId: task?.id,
    start: (ops.find((o) => o.start_at)?.start_at ?? task.start_at).slice(11, 16),
    minutes: ops.find((o) => o.duration_minutes)?.duration_minutes ?? task.duration_minutes,
  };
}

function chooseTime(ctx, event, task, tasks, duration, now) {
  let exact = event.start ? now.date + "T" + event.start : null;
  // "Add reading at 5:50" at 3 PM means 5:50 PM: a bare 1-11 o'clock that has already passed today
  // is read as the afternoon/evening time, unless the request said AM or morning.
  const said = String(ctx.services?.turn?.userText ?? "");
  if (exact && exact < now.local && !/\d\s*a\.?\s?m\b|\bmorning\b/i.test(said)) {
    const h = Number(event.start.slice(0, 2));
    const pm = h >= 1 && h < 12 ? `${now.date}T${String(h + 12).padStart(2, "0")}${event.start.slice(2)}` : null;
    if (pm && pm >= now.local) exact = pm;
  }
  if (event.offset) {
    const base = event.previous ? now.date + "T" + event.previous.start : task?.start;
    if (!base) return { error: "Which activity should I move?" };
    const start = addMinutesLocal(base, event.offset);
    return start.startsWith(now.date) ? { start } : { error: "That move would leave today’s calendar." };
  }
  if (!event.auto) return { start: exact ?? task?.start };
  const boundaries = {};
  for (const [relation, anchor] of Object.entries(event.window ?? {})) {
    const matches = matchTitle(tasks, anchor);
    if (matches.length !== 1)
      return {
        error: matches.length
          ? "Which activity should I plan around? More than one matches."
          : "I couldn’t find that reference activity today. What title does Calendar show?",
      };
    if (matches[0].id === task?.id) return { error: "Which other activity should I plan around?" };
    if (event.reference?.relation === relation) {
      const ref = matches[0];
      if (ref.id !== event.reference.id || ref.version !== event.reference.version || ref.status !== "scheduled")
        return { error: "The reference event changed. Please check today’s calendar and ask again." };
      ctx.services.turn.reference = ref;
    }
    boundaries[relation] = matches[0];
  }
  const { after, before } = boundaries;
  const lower = after ? endOf(after) : now.local;
  const upper = before ? before.start : now.date + "T23:59";
  const reason = [
    after && (event.reference?.relation === "after"
      ? after.title + " runs from " + clock(after.start) + " to " + clock(lower)
      : after.title + " ends at " + clock(lower)),
    before && before.title + " starts at " + clock(upper),
  ].filter(Boolean).join(". ");
  const {
    calendar,
    tasks: all,
    external,
  } = loadContext(ctx.db, { patientId: ctx.patientId, caregiverId: ctx.caregiverId, startDate: now.date, endDate: now.date });
  const slots =
    lower < upper
      ? findFreeSlots({
          calendar,
          tasks: [...all.filter((t) => t.id !== task?.id), ...external],
          dates: [now.date],
          duration,
          window: { start: lower.slice(11), end: upper.slice(11) },
          notBefore: now.local,
        })
      : [];
  const slot = slots.find((s) => !exact || (exact >= s.start && addMinutesLocal(exact, duration) <= s.end));
  if (!slot)
    return {
      error:
        (reason ? reason + ". " : "") +
        "I couldn’t fit " +
        duration +
        " minutes into that window. Would a shorter activity or a different time work?",
    };
  const start = exact ?? slot.start;
  const adjacent = tasks.find((t) => t.id !== task?.id && t.id !== after?.id && endOf(t) === start && t.requires_attention);
  const explanation =
    [
      reason,
      adjacent && adjacent.title + " ends at " + clock(start),
      "There’s room from " + clock(start) + " to " + clock(addMinutesLocal(start, duration)),
    ]
      .filter(Boolean)
      .join(". ") + ".";
  return { start, explanation };
}
function matchTitle(tasks, title) {
  const key = titleKey(title);
  const exact = tasks.filter((t) => titleKey(t.title) === key);
  return exact.length ? exact : tasks.filter((t) => (" " + titleKey(t.title) + " ").includes(" " + key + " "));
}
export function draftTodayEvent(input, ctx) {
  const turn = ctx.services.turn;
  const event = turn && checkedEvent(input, turn);
  if (!event || turn.draft || turn.delayResult || ctx.services.noWrites) throw badRequest("No matching schedule request.");
  if (!event.previous) return prepareTodayEvent(event, ctx, turn);
  // A decision may have arrived while the model was choosing tools.
  return transaction(ctx.db, () => {
    const latest = readDraft(ctx.db, ctx.patientId, ctx.caregiverId, event.previous.id, turn.requestDate);
    if (latest.unavailable) return (turn.draft = { message: latest.unavailable, closed: true });
    return prepareTodayEvent(event, ctx, turn);
  });
}

function prepareTodayEvent(event, ctx, turn) {
  const { action } = event;
  const { db, patientId, caregiverId, actor } = ctx;
  const now = ctx.now();
  if (turn.requestDate !== now.date) throw badRequest("The day changed. Please request a new event for today.");
  const tasks = loadTasks(db, patientId, ...rangeBounds(now.date, now.date)).filter(isActive);
  const key = titleKey(event.title);
  let task;
  const stop = (message) => (turn.draft = { message });
  if (action === "edit") {
    const matches = event.previous?.taskId ? tasks.filter((t) => t.id === event.previous.taskId) : matchTitle(tasks, event.title);
    if (matches.length !== 1)
      return stop(
        matches.length
          ? "More than one activity matches. Please select the right one in Calendar."
          : "I couldn't find that activity today. What title does Calendar show?",
      );
    task = matches[0];
    if (event.shorten && event.minutes >= task.duration) return stop("That wouldn’t make the activity shorter. How many minutes should it last?");
    if (isClinical(task) || isTimeLocked(task) || clinical.test(task.title)) return stop(ordinary);
  }
  const duration = event.minutes ?? task?.duration ?? 30;
  const { start, explanation, error } = chooseTime(ctx, event, task, tasks, duration, now);
  if (error) return stop(error);
  if (!start) return stop("What time should I use today?");
  if (start < now.local || (task && task.start < now.local) || (event.previous && now.date + "T" + event.previous.start < now.local))
    return stop("That time has passed. Choose an upcoming activity and time today.");
  if (event.previous && start.slice(11) === event.previous.start && duration === event.previous.minutes)
    return stop("That draft already has the requested time and duration.");
  if (Number(start.slice(11, 13)) * 60 + Number(start.slice(14, 16)) + duration > 1440)
    return stop("Choose a time and duration that finish by midnight today.");
  const ops = [];
  if (task) {
    if (start !== task.start) ops.push({ op: "move", task_id: task.id, start_at: start });
    if (duration !== task.duration) ops.push({ op: "resize", task_id: task.id, duration_minutes: duration });
    if (!ops.length) return stop(event.previous
      ? "The activity already has that time and duration on the calendar. Reject the earlier draft to keep the current schedule."
      : "That activity already has the requested time and duration.");
  } else {
    if (tasks.some((t) => titleKey(t.title) === key && t.start === start))
      return stop("That activity is already on today's calendar at that time.");
    ops.push({ op: "create", category: "other", title: event.title, start_at: start, duration_minutes: duration });
  }
  const summary = (task ? "Edit " : "Add ") + (task?.title ?? event.title) + " at " + clock(start) + " (" + duration + " min)";
  const p = proposeChanges(db, {
    patientId,
    caregiverId,
    actor,
    requestSummary: summary,
    operations: ops,
    todayOnly: now.date,
    replaces: event.previous?.id,
  });
  if (p.status !== "pending")
    return stop(
      p.validation.blocking[0]?.message ??
        p.summary.find((s) => s.startsWith("Not possible")) ??
        "That change doesn't fit today's plan. Please choose another time.",
    );
  if (task) turn.editFrame = storableFrame({ intent: "move", slots: { task: { ...task, start_at: task.start }, date: now.date } });
  return (turn.draft = { proposal_id: p.id, explanation, summary: p.summary.join(". ") });
}

export async function todayReply({ db, caregiverId, patientId, timezone, services, event, run, fallbackReason }) {
  const { turn } = services;
  turn.scheduleRequest = event;
  let model;
  if (!event.error && run) {
    model = await run("family_schedule", { db, caregiverId, patientId, timezone, user: event.command ?? turn.userText, services, onEvent: turn.onEvent });
  }
  if (event.delay && !turn.delayResult) return null; // use the established deterministic delay response
  let error = event.error;
  const acted = Boolean(model && (turn.draft || turn.delayResult));
  const trace = (model?.toolCalls ?? []).map((t) => ({
    name: t.name,
    ok: t.ok,
    summary: t.ok ? "Checked today’s calendar" : "Request could not be verified",
  }));
  if (!error && !turn.draft && !turn.delayResult) {
    if (!event.action || !event.title) error = "What activity and time should I use? Try “Add reading after dinner for 20 minutes”.";
    else {
      const ctx = makeContext({ db, caregiverId, patientId, timezone, actor: "agent:family_schedule", services });
      const r = await executeTool("draft_today_event", { action: event.action, title: event.title }, ctx);
      if (!r.ok) error = r.error.message;
      trace.push({ name: "draft_today_event", ok: r.ok, summary: "Local calendar check" });
    }
  }
  const meta = {
    provider: acted ? model.provider : "rules",
    model: model?.model,
    usage: model?.usage,
    tool_trace: trace,
    used_fallback: !acted && !event.error,
    ...(acted || event.error ? {} : { fallback_reason: fallbackReason || (model ? "no_verified_model_draft" : "local_scheduler") }),
  };
  if (turn.delayResult) {
    const d = turn.delayResult;
    return { ...meta, intent: "delay", answer: describeDelayPlan(d), citations: d.next_fixed?.citations ?? [], decision: d.decision };
  }
  const draft = turn.draft;
  const status = error ?? draft?.message ?? draft?.explanation ?? (event.previous ? "I’ve revised the draft for today." : "I’ve prepared a change for today.");
  const ref = turn.reference;
  const lead = ref && !status.includes(clock(ref.start)) ? ref.title + " starts at " + clock(ref.start) + ". " + status : status;
  if (ref) {
    meta.citations = taskCites({ db, patientId }, ref);
    meta.tool_trace.unshift({ name: "records:schedule", ok: true, summary: "Checked the reference event on today’s calendar" });
  }
  const lines = draft?.proposal_id
    ? [
        draft.summary,
        can(db, caregiverId, patientId, "schedule.approve")
          ? "Review and approve below to update the calendar."
          : "A parent needs to approve this before the calendar changes.",
      ]
    : [];
  return {
    ...meta,
    answer: [lead, ...lines].join("\n"),
    brief: { lead, lines, rest: "" },
    intent: "today_event",
    frame: turn.editFrame,
    todayProposal: draft?.proposal_id ?? null,
    todayDraftId: draft?.proposal_id ?? (draft?.closed ? null : event.previous?.id),
  };
}
