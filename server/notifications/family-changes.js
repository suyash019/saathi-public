// F2 Family schedule-change notifications (instant).
//
// When a family member changes a child's schedule, the OTHER members who opted in get an in-app
// notification plus a web push and/or email ("Timmy's schedule changed: Susan moved Park with Ruth to
// 5:15 PM"). The person who made the change is never notified.
//
// Record, then dispatch (transactional-outbox style):
//   1. Emit at write time. executeTool (server/tools/registry.js) calls emitToolChange() right after a
//      successful schedule-related tool by a person (actor 'caregiver', or an agent acting in that
//      caregiver's conversation; system/job/monitor actors are ignored). It inserts one
//      schedule_change_events row (keyed by the audit row id) with typed changes, then schedules
//      dispatch with setImmediate. The tool result never waits for, or fails because of, delivery.
//   2. Dispatch immediately. Recipients are members who may read the schedule, minus the actor, expired
//      access and disabled accounts, whose private prefs are on and include the change type (no channels:
//      in-app only). The FIRST change for a (child, recipient) goes out at once and opens a 60-second
//      window; further changes inside the window are held and sent as ONE follow-up when it ends (timer;
//      the job flushes lost timers).
//   3. Safety net (job, every tick): pick up audit rows that were never emitted (dedupe on audit_id),
//      dispatch leftover events, flush held windows, retry failed deliveries with backoff (3 attempts).
//      Deliveries are claimed ('sending') before any network call, so nothing is sent twice; access and
//      settings are checked again right before each send.
//
// Change types: moved (time, length, name or notes), added, removed, skipped, missed, completed,
// proposal (a change waiting for approval). Code paths that change tasks without a tool call use
// recordScheduleChange(). The ONLY system (no-person) change accepted is AUTO_MISSED_ACTION from
// server/scheduling/auto-missed.js, and only its 'missed' items ("Park with Ruth (5:00–5:30 PM) wasn't
// checked off"); nobody is the actor, so nobody is excluded. All other system/job changes are ignored.
//
// Privacy: medication tasks are always "a medicine reminder" (no drug names or doses). Notes are never
// quoted. A member's preferences are only ever read for that member (no tool or route exposes others').
// Pushes and emails respect quiet hours (deferred, then combined into one message) and a per-recipient
// hourly limit per channel. Emails go to the member's account address and escape every interpolated
// value in HTML.
import { createHash } from "node:crypto";
import { z } from "zod";
import { config } from "../config.js";
import { plain, plainAll } from "../db/connection.js";
import { newId, toJson, parseJson, localNow, dayOfWeek, badRequest, clockOffsetMs } from "../lib/util.js";
import { sendPushToCaregiver, defaultPushSender, pushKeySource, subscriptionCount } from "../integrations/webpush.js";
import { sendEmail as defaultSendEmail, emailStatus, maskEmail, redactEmails, EMAIL_RE } from "../integrations/email.js";
import { getPreferences, isQuietHours, formatTime } from "./index.js";
import { actorLabel } from "../family/attribution.js";

// ---------------------------------------------------------------- constants
/** Tool audit actions that change (or propose changing) a child's schedule. */
export const SCHEDULE_ACTIONS = [
  "tool:create_task",
  "tool:update_task",
  "tool:carry_forward_task",
  "tool:skip_task",
  "tool:complete_task",
  "tool:uncomplete_task",
  "tool:mark_task_missed",
  "tool:record_medication_status",
  "tool:apply_schedule_proposal", // expanded into its operations
  "tool:draft_today_event",
  "tool:propose_schedule_changes",
  "tool:plan_after_delay",
  "tool:handle_task_overrun",
  "tool:choose_alternative",
  "tool:generate_weekly_schedule",
];
// Not included on purpose: reject_schedule_proposal (nothing changes) and read-only tools.

export const CHANGE_TYPES = ["moved", "added", "removed", "skipped", "missed", "completed", "proposal"];
/** Types on for parents by default (and for anyone who opts in without choosing). */
export const DEFAULT_ON_TYPES = CHANGE_TYPES.filter((t) => t !== "completed");
export const FOLLOWUP_WINDOW_MS = 60_000;
export const FAMILY_MAX_PER_HOUR = 6; // per recipient and channel
export const MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = [60_000, 5 * 60_000];
const SENDING_STALE_MS = 10 * 60_000;
const DELIVERY_MAX_AGE_MS = 12 * 3600_000; // deferred/backlogged messages older than this are dropped
const FIRST_RUN_LOOKBACK_MS = 10 * 60_000;
const CHECKPOINT_KEY = "family_changes:audit_rowid";
export const CHANNELS = ["push", "email"];
const EMAIL_MAX_CHANGES = 25; // changes listed in one email

// Defaults when a member saved nothing: parents ON (push + email; every type except "completed");
// grandparents, babysitters, caregivers, relatives and siblings OFF. caregiver_patients.relationship (F1)
// is free text ("Dad", "Grandma"), so it is matched by word.
const PARENT_RELATIONSHIP = /^(?:my\s+)?(?:parent|mother|father|mom|mum|mommy|mummy|mama|dad|daddy|papa|guardian|legal guardian|step[- ]?(?:mother|father|mom|dad|parent))\b/i;
const PARENT_ROLES = new Set(["parent", "guardian"]);
// The profile's creator/owner (primary_caregiver) is normally a parent: ON unless a relationship says otherwise.
const OWNER_ROLES = new Set(["primary_caregiver", "owner"]);

const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 24);
const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const firstName = (name) => String(name ?? "").trim().split(/\s+/)[0] || "Someone";
const childName = (p) => firstName(p.preferred_name || p.first_name || p.display_name);
const realNowMs = (now) => now.getTime() - clockOffsetMs();
// Every `now` in this module is on the app clock (the sample clock when one is set), like the job runner's;
// stored window ends and occurred_at are real time (realNowMs). Mixing the two broke retries and windows.
const clockNow = () => new Date(Date.now() + clockOffsetMs());
const typeOf = (c) => (CHANGE_TYPES.includes(c?.type) ? c.type : "moved");

// ---------------------------------------------------------------- medication anonymization
const MED_WORDS =
  /\b(medicine|medicines|medication|medications|meds?|dose|doses|dosage|mg|mcg|ml|tablets?|pills?|capsules?|inhaler|insulin|syrup|drops|puffs?|injection|ointment|antibiotics?|prescription|rx|epipen|nebuli[sz]er)\b/i;

function medicationNames(db, patientId) {
  return plainAll(db.prepare("SELECT name, generic_name, brand_name FROM medications WHERE patient_id = ?").all(patientId))
    .flatMap((m) => [m.name, m.generic_name, m.brand_name])
    .filter((n) => n && String(n).trim().length >= 3)
    .map((n) => String(n).toLowerCase().split(/\s+/)[0]);
}

/** True if a task (or a free-text title) is medication-related. */
export function isMedicationLike({ category = null, linked_table = null, title = "" } = {}, medNames = []) {
  if (category === "medication" || linked_table === "medications") return true;
  const t = String(title ?? "").toLowerCase();
  return MED_WORDS.test(t) || medNames.some((n) => t.includes(n));
}

// ---------------------------------------------------------------- describing changes
function when(local, today) {
  if (!local) return null;
  const date = String(local).slice(0, 10);
  const time = formatTime(String(local).slice(11, 16));
  if (date === today) return time;
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dayOfWeek(date)];
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  if (days > 0 && days < 7) return `${wd} ${time}`;
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(date.slice(5, 7)) - 1];
  return `${wd}, ${mon} ${Number(date.slice(8, 10))}, ${time}`;
}

const PRESENT = { moved: "move", changed: "change", added: "add", cancelled: "cancel", renamed: "rename", updated: "update" };
const presentTense = (text) => String(text ?? "").replace(/^(\w+)/, (w) => PRESENT[w] ?? w);

function describer(db, patientId, today) {
  const meds = medicationNames(db, patientId);
  const taskOf = (id) => (id ? plain(db.prepare("SELECT id, title, category, linked_table, start_at, duration_minutes FROM tasks WHERE id = ? AND patient_id = ?").get(id, patientId)) : null);
  const label = (t) => (isMedicationLike(t ?? {}, meds) ? "a medicine reminder" : t?.title ? clip(t.title, 40) : "a task");
  const med = (t) => isMedicationLike(t ?? {}, meds);
  const createdId = (title, start) =>
    db.prepare("SELECT id FROM tasks WHERE patient_id = ? AND title = ? AND start_at = ? ORDER BY created_at DESC LIMIT 1").get(patientId, title, start)?.id ?? null;
  const onTask = (type, text) => (taskId) => {
    const t = taskOf(taskId);
    return { type, text: text(label(t), t), task_id: taskId ?? null, medication: med(t) };
  };
  const d = {
    meds,
    move: (taskId, start) => {
      const t = taskOf(taskId);
      return { type: "moved", text: `moved ${label(t)} to ${when(start ?? t?.start_at, today)}`, task_id: taskId, medication: med(t) };
    },
    resize: (taskId, minutes) => {
      const t = taskOf(taskId);
      return { type: "moved", text: `changed ${label(t)} to ${minutes ?? t?.duration_minutes} min`, task_id: taskId, medication: med(t) };
    },
    create: (title, category, start, taskId = undefined) => {
      const t = { title, category, start_at: start };
      return { type: "added", text: `added ${label(t)} for ${when(start, today)}`, task_id: taskId ?? createdId(title, start), medication: med(t) };
    },
    cancel: onTask("removed", (l) => `cancelled ${l}`),
    skip: onTask("skipped", (l) => `skipped ${l}`),
    retitle: onTask("moved", (l) => `renamed ${l}`),
    notes: onTask("moved", (l) => `updated the notes for ${l}`),
    complete: onTask("completed", (l) => `marked ${l} done`),
    uncomplete: onTask("completed", (l) => `marked ${l} not done`),
    missed: onTask("missed", (l) => `marked ${l} missed`),
    op: (o) =>
      o.op === "move" ? d.move(o.task_id, o.start_at)
      : o.op === "resize" ? d.resize(o.task_id, o.duration_minutes)
      : o.op === "create" ? d.create(o.title, o.category, o.start_at, null)
      : o.op === "skip" ? d.skip(o.task_id)
      : o.op === "cancel" ? d.cancel(o.task_id)
      : null,
    proposal: (p) => {
      const items = (parseJson(p?.operations_json, []) || []).map(d.op).filter(Boolean);
      const first = items[0];
      const more = items.length > 1 ? ` and ${items.length - 1} more` : "";
      return {
        type: "proposal",
        text: first ? `${presentTense(first.text)}${more}, waiting for approval` : "a schedule change waiting for approval",
        task_id: first?.task_id ?? null,
        medication: items.some((i) => i.medication),
      };
    },
  };
  return d;
}

// A proposal created by this tool call: from the result if we have it, else (safety net) the newest
// pending proposal for the child created around the audit time.
function proposalFor(db, patientId, data, hasResult, createdAt) {
  const ids = [data?.proposal_id, data?.proposal?.id, data?.proposal?.proposal_id, data?.alternative?.proposal_id].filter((x) => typeof x === "string");
  for (const id of ids) {
    const p = plain(db.prepare("SELECT * FROM schedule_proposals WHERE id = ? AND patient_id = ? AND status = 'pending'").get(id, patientId));
    if (p) return p;
  }
  if (hasResult) return null;
  const t = Date.parse(createdAt);
  return plain(
    db
      .prepare("SELECT * FROM schedule_proposals WHERE patient_id = ? AND status = 'pending' AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT 1")
      .get(patientId, new Date(t - 30_000).toISOString(), new Date(t + 5_000).toISOString()),
  );
}

const MED_DONE = new Set(["taken", "assisted", "administered"]);
const MED_NOT_GIVEN = new Set(["missed", "refused", "unavailable"]);

/**
 * Typed change descriptions for one schedule tool call (null = nothing worth telling anyone).
 * `data` is the tool result when known (emit at write time); the safety net passes only the input.
 */
export function describeChange(db, { action, input = {}, data = undefined, hasResult = false, patientId, today, createdAt = new Date().toISOString() }) {
  const d = describer(db, patientId, today);
  switch (action) {
    case "tool:update_task": {
      if (input.start_at) return [d.move(input.task_id, input.start_at)];
      if (input.duration_minutes) return [d.resize(input.task_id, input.duration_minutes)];
      if (input.title) return [d.retitle(input.task_id)];
      if (input.notes !== undefined) return [d.notes(input.task_id)];
      return null;
    }
    case "tool:create_task":
      return [d.create(input.title, input.category, input.start_at, data?.task?.id)];
    case "tool:carry_forward_task":
      return [d.move(data?.task?.id ?? input.task_id, data?.task?.start_at ?? input.start_at ?? null)];
    case "tool:skip_task":
      if (data?.proposal_id) {
        const p = proposalFor(db, patientId, data, hasResult, createdAt);
        return p ? [d.proposal(p)] : null;
      }
      return [d.skip(input.task_id)];
    case "tool:complete_task":
      return hasResult && data?.changed === false ? null : [d.complete(input.task_id)];
    case "tool:uncomplete_task":
      return [d.uncomplete(input.task_id)];
    case "tool:mark_task_missed":
      return [d.missed(input.task_id)];
    case "tool:record_medication_status": {
      const taskId =
        input.task_id ??
        db.prepare("SELECT id FROM tasks WHERE patient_id = ? AND linked_table = 'medications' AND linked_id = ? AND start_at = ? LIMIT 1").get(patientId, input.medication_id, String(input.scheduled_for ?? "").slice(0, 16))?.id ??
        null;
      const base = { task_id: taskId, medication: true };
      if (MED_DONE.has(input.status)) return [{ ...base, type: "completed", text: "marked a medicine reminder done" }];
      if (MED_NOT_GIVEN.has(input.status)) return [{ ...base, type: "missed", text: input.status === "missed" ? "marked a medicine reminder missed" : "marked a medicine reminder not given" }];
      if (input.status === "held") return [{ ...base, type: "skipped", text: "skipped a medicine reminder" }];
      return null; // reminder_given: nothing changed on the schedule
    }
    case "tool:apply_schedule_proposal": {
      if (hasResult && data?.proposal?.status && data.proposal.status !== "applied") return null;
      const p = plain(db.prepare("SELECT operations_json FROM schedule_proposals WHERE id = ? AND patient_id = ?").get(input.proposal_id, patientId));
      const out = (parseJson(p?.operations_json, []) || []).map(d.op).filter(Boolean);
      return out.length ? out : [{ type: "moved", text: "approved a schedule change", task_id: null, medication: false }];
    }
    case "tool:draft_today_event":
    case "tool:propose_schedule_changes":
    case "tool:plan_after_delay":
    case "tool:handle_task_overrun":
    case "tool:choose_alternative": {
      if (data?.proposal?.status === "applied") return (data.proposal.operations ?? []).map(d.op).filter(Boolean);
      const p = proposalFor(db, patientId, data, hasResult, createdAt);
      return p ? [d.proposal(p)] : null;
    }
    case "tool:generate_weekly_schedule": {
      // Only worth telling if tasks actually changed around the time of the refresh.
      const since = new Date(Date.parse(createdAt) - 15_000).toISOString();
      const changed = db.prepare("SELECT COUNT(*) n FROM tasks WHERE patient_id = ? AND updated_at >= ?").get(patientId, since).n;
      return changed ? [{ type: "moved", text: "refreshed the week's schedule", task_id: null, medication: false }] : null;
    }
    default:
      return null;
  }
}

/** Change descriptions for one audit row (safety net: input only). */
export function describeAuditRow(db, row, today) {
  return describeChange(db, { action: row.action, input: parseJson(row.details_json, {})?.input ?? {}, hasResult: false, patientId: row.patient_id, today, createdAt: row.created_at });
}

/** A person (not a job, system or background agent) made this change. */
export function isPersonActor(actor, caregiverId) {
  if (!caregiverId || !actor) return false;
  if (actor === "caregiver") return true;
  // Ask Saathi applies routine edits the caregiver asked for in their own conversation.
  return actor.startsWith("agent:") && actor !== "agent:monitor";
}

// ---------------------------------------------------------------- dispatch plumbing
// Test/server dependency injection per database: { pushSender, emailTransport, sendEmail, fetchImpl, canRead }.
const configured = new WeakMap();
export function configureFamilyNotify(db, deps = {}) {
  configured.set(db, { ...(configured.get(db) ?? {}), ...deps });
}
const depsFor = (db, extra = {}) => ({ ...(configured.get(db) ?? {}), ...Object.fromEntries(Object.entries(extra ?? {}).filter(([, v]) => v !== undefined)) });

// One dispatch at a time per database (tool-triggered, timers and the job), so a delivery is claimed once.
const chains = new WeakMap();
const runningSince = new WeakMap(); // db -> real ms the current dispatch started
const STUCK_MS = 5 * 60_000; // longer than any send can take (every network call has a timeout)
function runExclusive(db, fn) {
  const prev = chains.get(db) ?? Promise.resolve();
  const next = prev.then(async () => {
    runningSince.set(db, Date.now());
    try {
      return await fn();
    } finally {
      runningSince.delete(db);
    }
  });
  chains.set(db, next.catch(() => {}));
  return next;
}

const inflight = new Set();
const timers = new WeakMap(); // db -> Map(key -> { at, handle })
const logError = (db, where, e) => {
  if (db?.isOpen === false) return; // a test closed its database while a dispatch was queued
  console.error(`[family-changes] ${where}:`, redactEmails(e?.message ?? e)); // never a full address in logs
};

/** Run dispatch on the next turn of the event loop (never blocks the caller). */
export function scheduleDispatch(db, deps = {}) {
  const p = new Promise((resolve) => {
    setImmediate(() => {
      if (db?.isOpen === false) return resolve(null);
      runExclusive(db, () => dispatchNow(db, clockNow(), depsFor(db, deps))).then(resolve, (e) => {
        logError(db, "dispatch failed (the job will retry)", e);
        resolve(null);
      });
    });
  });
  inflight.add(p);
  p.finally(() => inflight.delete(p));
  return p;
}

/** Resolves when every scheduled dispatch so far (and any it scheduled) has finished. For tests. */
export async function dispatchSettled() {
  while (inflight.size) await Promise.all([...inflight]);
}

function armWindowTimer(db, caregiverId, patientId, endsAtIso, deps) {
  if (!timers.has(db)) timers.set(db, new Map());
  const map = timers.get(db);
  const key = `${caregiverId}|${patientId}`;
  const at = Date.parse(endsAtIso);
  if (map.get(key)?.at === at) return;
  if (map.get(key)) clearTimeout(map.get(key).handle);
  const delay = Math.max(0, at - Date.now()) + 25; // `at` is real time
  const handle = setTimeout(() => {
    map.delete(key);
    scheduleDispatch(db, deps);
  }, delay);
  handle.unref?.();
  map.set(key, { at, handle });
}

// ---------------------------------------------------------------- event intake
function insertEvent(db, { patientId, actorCaregiverId, source, auditId = null, action, changes, occurredAt }) {
  return Number(
    db
      .prepare(
        `INSERT INTO schedule_change_events(id, patient_id, actor_caregiver_id, source, audit_id, action, changes_json, occurred_at)
         VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(audit_id) DO NOTHING`,
      )
      .run(newId(), patientId, actorCaregiverId, source, auditId, action, JSON.stringify(changes), occurredAt).changes,
  );
}

/** The one system change the family pipeline accepts: a task auto-marked missed ("not checked off"). */
export const AUTO_MISSED_ACTION = "system:not_checked_off";

function timeRange(startLocal, minutes) {
  const s = Date.parse(`${startLocal}:00Z`);
  const e = new Date(s + Math.max(0, Number(minutes) || 0) * 60_000).toISOString().slice(11, 16);
  const a = formatTime(String(startLocal).slice(11, 16));
  const b = formatTime(e);
  if (!minutes || a === b) return a;
  const [at, ap] = a.split(" ");
  const [bt, bp] = b.split(" ");
  return ap === bp ? `${at}–${bt} ${bp}` : `${a}–${b}`;
}

/**
 * Typed change for a task the auto-missed job marked: "Park with Ruth (5:00–5:30 PM) wasn't checked off",
 * or for medicine "no status was recorded for a medicine reminder (6:00 PM)" (never a dose instruction).
 */
export function describeAutoMissed(db, task, today) {
  const meds = medicationNames(db, task.patient_id);
  const med = isMedicationLike(task, meds);
  if (task.deadline_at) {
    // An errand mentioning a medicine is still an errand. Keep sensitive titles out of notifications.
    const label = med ? "A task" : clip(task.title, 40);
    return { type: "missed", text: `${label} wasn't checked off by ${when(task.deadline_at, today)}`, task_id: task.id, medication: med, system: true };
  }
  const day = String(task.start_at).slice(0, 10);
  const prefix = day !== today ? `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dayOfWeek(day)]} ` : "";
  const range = `${prefix}${med ? formatTime(String(task.start_at).slice(11, 16)) : timeRange(task.start_at, task.duration_minutes)}`;
  return med
    ? { type: "missed", text: `no status was recorded for a medicine reminder (${range})`, task_id: task.id, medication: true, system: true }
    : { type: "missed", text: `${clip(task.title, 40)} (${range}) wasn't checked off`, task_id: task.id, medication: false, system: true };
}

/** Record a system "not checked off" change (no actor: nobody is excluded) and dispatch it. */
export function recordAutoMissed({ db, patientId, changes, now = clockNow(), deps } = {}) {
  insertEvent(db, { patientId, actorCaregiverId: null, source: "direct", action: AUTO_MISSED_ACTION, changes, occurredAt: new Date(realNowMs(now)).toISOString() });
  scheduleDispatch(db, deps);
}

/**
 * Called by executeTool right after a successful mutating tool (and its audit row). Records the change
 * and schedules dispatch. Never throws: on any error the safety net picks the audit row up later.
 */
export function emitToolChange({ db, name, input, data, ctx, auditId = null, now = clockNow() }) {
  try {
    const action = `tool:${name}`;
    if (!SCHEDULE_ACTIONS.includes(action)) return { emitted: false, reason: "not_schedule" };
    const patientId = ctx.patient?.id ?? ctx.patientId;
    if (!patientId || !isPersonActor(ctx.actor, ctx.caregiverId)) return { emitted: false, reason: "no_person_actor" };
    const occurredAt = new Date(realNowMs(now)).toISOString();
    let changes;
    try {
      // "today" is the child's day (task times are the child's wall clock), not the actor's time zone.
      const tz = db.prepare("SELECT timezone FROM patients WHERE id = ?").get(patientId)?.timezone || config.defaultTimezone;
      changes = describeChange(db, { action, input, data, hasResult: true, patientId, today: localNow(tz, now).date, createdAt: occurredAt });
    } catch {
      changes = [{ type: "moved", text: "changed the schedule", task_id: null, medication: false }];
    }
    if (!changes?.length) return { emitted: false, reason: "no_change" };
    insertEvent(db, { patientId, actorCaregiverId: ctx.caregiverId, source: "audit", auditId, action, changes, occurredAt });
    scheduleDispatch(db, ctx.services?.familyNotify);
    return { emitted: true };
  } catch (e) {
    logError(db, `could not record ${name} (the job will pick it up)`, e);
    return { emitted: false, reason: "error" };
  }
}

/**
 * For code paths that change tasks without a tool (so no audit record): record a change and dispatch.
 * `summary` is a short phrase like "moved Park with Ruth to 5:15 PM"; medication wording is replaced.
 * Changes without a person (actorCaregiverId null) are ignored, like job/system changes.
 */
export function recordScheduleChange({ db, patientId, actorCaregiverId, summary, taskIds = [], type = "moved", now = clockNow(), deps } = {}) {
  if (!db || !patientId || !actorCaregiverId) return { recorded: false, reason: "no_person_actor" };
  const meds = medicationNames(db, patientId);
  const medTask = taskIds.some((id) => {
    const t = plain(db.prepare("SELECT title, category, linked_table FROM tasks WHERE id = ? AND patient_id = ?").get(id, patientId));
    return t && isMedicationLike(t, meds);
  });
  const text = medTask || isMedicationLike({ title: summary }, meds) ? "changed a medicine reminder" : clip(summary || "changed the schedule", 80);
  insertEvent(db, {
    patientId,
    actorCaregiverId,
    source: "direct",
    action: "direct",
    changes: [{ type: CHANGE_TYPES.includes(type) ? type : "moved", text, task_id: taskIds[0] ?? null, medication: medTask }],
    occurredAt: new Date(realNowMs(now)).toISOString(),
  });
  scheduleDispatch(db, deps);
  return { recorded: true };
}

/** Safety net: read audit rows since the checkpoint and store schedule changes that were never emitted. */
export function ingestAuditLog(db, now = clockNow()) {
  const realNow = realNowMs(now);
  let checkpoint = db.prepare("SELECT value FROM kv_state WHERE key = ?").get(CHECKPOINT_KEY)?.value;
  if (checkpoint === undefined) {
    // First run: start shortly before now instead of replaying history.
    const cutoff = new Date(realNow - FIRST_RUN_LOOKBACK_MS).toISOString();
    checkpoint = db.prepare("SELECT COALESCE(MAX(rowid), 0) r FROM audit_log WHERE created_at < ?").get(cutoff).r;
  }
  checkpoint = Number(checkpoint);
  const max = Number(db.prepare("SELECT COALESCE(MAX(rowid), 0) r FROM audit_log").get().r);
  let ingested = 0;
  if (max > checkpoint) {
    const rows = plainAll(
      db
        .prepare(`SELECT rowid AS rid, * FROM audit_log WHERE rowid > ? AND rowid <= ? AND action IN (${SCHEDULE_ACTIONS.map(() => "?").join(",")}) ORDER BY rowid`)
        .all(checkpoint, max, ...SCHEDULE_ACTIONS),
    );
    for (const row of rows) {
      if (!row.patient_id || !isPersonActor(row.actor, row.caregiver_id)) continue;
      if (db.prepare("SELECT 1 FROM schedule_change_events WHERE audit_id = ?").get(row.id)) continue; // emitted at write time
      const p = plain(db.prepare("SELECT timezone FROM patients WHERE id = ?").get(row.patient_id));
      if (!p) continue;
      let changes;
      try {
        changes = describeAuditRow(db, row, localNow(p.timezone || config.defaultTimezone, now).date);
      } catch {
        changes = [{ type: "moved", text: "changed the schedule", task_id: null, medication: false }];
      }
      if (!changes?.length) continue;
      ingested += insertEvent(db, { patientId: row.patient_id, actorCaregiverId: row.caregiver_id, source: "audit", auditId: row.id, action: row.action, changes, occurredAt: row.created_at });
    }
  }
  db.prepare(
    `INSERT INTO kv_state(key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(CHECKPOINT_KEY, String(Math.max(max, checkpoint)), now.toISOString());
  return ingested;
}

// ---------------------------------------------------------------- members and preferences (own only)
const columnsOf = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

/** Default preference for a member without a saved row. */
export function defaultFamilyPrefs({ role = null, relationship = null } = {}) {
  const rel = relationship ? String(relationship).trim() : "";
  const r = String(role ?? "").trim().toLowerCase();
  const on = PARENT_ROLES.has(r) || PARENT_RELATIONSHIP.test(rel) || (OWNER_ROLES.has(r) && !rel);
  return { schedule_changes: on, channels: on ? [...CHANNELS] : [], types: on ? [...DEFAULT_ON_TYPES] : [], source: "default" };
}

function memberRows(db, patientId) {
  const cols = columnsOf(db, "caregiver_patients");
  const extra = ["relationship", "permissions_json", "access_expires_at"].map((c) => (cols.has(c) ? `cp.${c}` : `NULL AS ${c}`)).join(", ");
  // Accounts an admin disabled get nothing (their sessions are already gone).
  const active = columnsOf(db, "caregivers").has("disabled_at") ? " AND c.disabled_at IS NULL" : "";
  return plainAll(
    db
      .prepare(`SELECT cp.caregiver_id, cp.role, ${extra}, c.name, c.timezone FROM caregiver_patients cp JOIN caregivers c ON c.id = cp.caregiver_id WHERE cp.patient_id = ?${active}`)
      .all(patientId),
  );
}

function memberRow(db, caregiverId, patientId) {
  return memberRows(db, patientId).find((m) => m.caregiver_id === caregiverId) ?? null;
}

const cleanTypes = (list) => CHANGE_TYPES.filter((t) => (list || []).includes(t));

/**
 * One member's own preference for one child. Server-internal: routes call it only with the signed-in
 * member's id, and dispatch uses it to decide delivery. No tool or route returns another member's prefs.
 */
export function getFamilyPrefs(db, caregiverId, patientId, member = memberRow(db, caregiverId, patientId)) {
  const row = plain(db.prepare("SELECT schedule_changes, channels_json, types_json, updated_at FROM family_notification_prefs WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId));
  if (!row) return defaultFamilyPrefs(member ?? {});
  // Channels no longer offered (text messages, in rows saved before they were removed) are dropped silently.
  const channels = (parseJson(row.channels_json, []) || []).filter((c) => CHANNELS.includes(c));
  // A saved row without types (saved before types existed, or never chosen): every type except "completed".
  const types = row.types_json ? cleanTypes(parseJson(row.types_json, [])) : [...DEFAULT_ON_TYPES];
  return { schedule_changes: Boolean(row.schedule_changes), channels, types, source: "saved", updated_at: row.updated_at };
}

const PrefsInput = z
  .object({
    schedule_changes: z.boolean(),
    channels: z.array(z.enum(CHANNELS)).max(CHANNELS.length),
    types: z.array(z.enum(CHANGE_TYPES)).max(CHANGE_TYPES.length).optional(),
  })
  .strict();

/** Save the caller's own preference for one child (access is checked by the route). */
export function setFamilyPrefs(db, caregiverId, patientId, body, now = new Date()) {
  const p = PrefsInput.safeParse(body ?? {});
  if (!p.success) throw badRequest("Invalid notification settings", p.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  const channels = [...new Set(p.data.channels)];
  if (p.data.schedule_changes && channels.includes("email") && !emailFor(db, caregiverId)) throw badRequest("Your account has no usable email address for email alerts");
  // Types left out keep what was saved (NULL = every type except "completed").
  const savedTypes = db.prepare("SELECT types_json FROM family_notification_prefs WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId)?.types_json ?? null;
  const types = p.data.types !== undefined ? JSON.stringify(cleanTypes(p.data.types)) : savedTypes;
  db.prepare(
    `INSERT INTO family_notification_prefs(caregiver_id, patient_id, schedule_changes, channels_json, types_json, updated_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(caregiver_id, patient_id) DO UPDATE SET schedule_changes = excluded.schedule_changes, channels_json = excluded.channels_json,
       types_json = excluded.types_json, updated_at = excluded.updated_at`,
  ).run(caregiverId, patientId, p.data.schedule_changes ? 1 : 0, JSON.stringify(channels), types, now.toISOString());
  return getFamilyPrefs(db, caregiverId, patientId);
}

/** The member's account email (where email alerts go), or null if it is not a usable address. */
export function emailFor(db, caregiverId) {
  const email = db.prepare("SELECT email FROM caregivers WHERE id = ?").get(caregiverId)?.email;
  return email && EMAIL_RE.test(String(email).trim()) ? String(email).trim() : null;
}

/** Current channel status for the settings component (the signed-in member's own). */
export function channelStatus(db, caregiverId) {
  return {
    push: { key_source: pushKeySource(), subscriptions: subscriptionCount(db, caregiverId) },
    email: (() => {
      const st = emailStatus();
      const addr = emailFor(db, caregiverId);
      return { mode: st.mode, live: st.live, has_address: Boolean(addr), address_masked: addr ? maskEmail(addr) : null };
    })(),
  };
}

// ---------------------------------------------------------------- access
let permissionsModule;
async function loadPermissions() {
  if (permissionsModule === undefined) {
    try {
      permissionsModule = await import("../family/permissions.js");
    } catch (e) {
      if (e?.code === "ERR_MODULE_NOT_FOUND" && String(e.message).includes("permissions")) permissionsModule = null;
      else {
        console.error("[family-changes] server/family/permissions.js failed to load; nobody is notified", e);
        permissionsModule = { can: () => false };
      }
    }
  }
  return permissionsModule;
}

/** May this member read the child's schedule now? (F1 permissions if present, else membership.) */
export async function canReadSchedule(db, member, patientId, now = new Date()) {
  if (!member) return false;
  // access_expires_at is real time; `now` is the app clock.
  if (member.access_expires_at && Date.parse(member.access_expires_at) <= realNowMs(now)) return false;
  const mod = await loadPermissions();
  if (typeof mod?.can === "function") {
    try {
      return Boolean(await mod.can(db, member.caregiver_id, patientId, "schedule.read"));
    } catch {
      return false;
    }
  }
  return true; // membership row exists
}

// ---------------------------------------------------------------- messages
function joinNames(names) {
  if (names.length <= 1) return names[0] ?? "Someone";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} other${names.length - 2 === 1 ? "" : "s"}`;
}

export function childPath(patientId, taskId = null) {
  return `/children/${encodeURIComponent(patientId)}?tab=schedule${taskId ? `&highlight=${encodeURIComponent(taskId)}` : ""}`;
}
export const absoluteLink = (path) => `${String(config.appBaseUrl).replace(/\/+$/, "")}${path}`;

// "changed", or "suggested a change to" when everything is waiting for approval.
const verbFor = (changes) => (changes.length && changes.every((c) => typeOf(c) === "proposal") ? (changes.length === 1 ? "suggested a change to" : "suggested changes to") : "changed");

/** Compose push, email and in-app text for one recipient. */
export function composeMessage({ actorNames, child, changes, patientId }) {
  // No actor: the system "not checked off" alert ("Timmy's schedule: not checked off" / "Park with Ruth
  // (5:00–5:30 PM) wasn't checked off").
  const system = !actorNames.length;
  const who = joinNames(actorNames);
  const verb = verbFor(changes);
  const first = changes[0];
  const more = changes.length > 1 ? ` (+${changes.length - 1} more)` : "";
  const taskId = changes.find((c) => c.task_id)?.task_id ?? null;
  const path = childPath(patientId, taskId);
  return {
    path,
    push: system
      ? { title: `${child}'s schedule: not checked off`, body: `${clip(defangLinks(first.text), 140)}${more}`, url: path, tag: `schedule-${patientId}` }
      : { title: `${child}'s schedule changed`, body: `${who} ${clip(defangLinks(first.text), 120)}${more}`, url: path, tag: `schedule-${patientId}` },
    inApp: { title: system ? `Not checked off on ${child}'s schedule` : `${who} ${verb} ${child}'s schedule`, body: changes.slice(0, 10).map((c) => `• ${c.text}`).join("\n") + (changes.length > 10 ? `\n+${changes.length - 10} more` : "") },
    taskId,
    email: composeEmail({ actorNames, child, changes, patientId, taskId }),
  };
}

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Escape text for HTML element content and quoted attributes. */
export const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
const oneLine = (s) => String(s ?? "").replace(/[\r\n\t]+/g, " ").trim();

/**
 * Task titles are free text typed by members (including whoever signs in to the shared demo family), so
 * links and domain names in them are made non-clickable before they go out by email or push:
 * "verify at saathi-login.example" -> "verify at saathi-login[.]example".
 */
export const defangLinks = (s) =>
  String(s ?? "")
    .replace(/\b(h)ttp(s?):\/\//gi, "$1xxp$2[://]")
    .replace(/\b([a-z0-9-]*[a-z][a-z0-9-]*)\.(?=[a-z][a-z0-9-]+)/gi, "$1[.]");

/**
 * Email for one recipient: subject "<Child>'s schedule changed", plain text and simple accessible HTML
 * listing the (already anonymised) changes, the schedule link and a footer to turn emails off.
 * Change texts never contain notes or medicine names (see describer()).
 */
export function composeEmail({ actorNames, child, changes, patientId, taskId = null, paused = false }) {
  const who = oneLine(joinNames(actorNames));
  const kid = oneLine(child);
  const texts = changes.map((c) => defangLinks(oneLine(typeof c === "string" ? c : c?.text))).filter(Boolean);
  const shown = texts.slice(0, EMAIL_MAX_CHANGES).map((t) => clip(t, 160));
  const more = texts.length - shown.length;
  const scheduleLink = absoluteLink(childPath(patientId, taskId));
  const settingsLink = absoluteLink(`/children/${encodeURIComponent(patientId)}?tab=family`);
  const subject = `${kid}'s schedule changed`;
  const objs = changes.filter((c) => c && typeof c === "object");
  const verb = objs.length === changes.length ? verbFor(objs) : "changed";
  const system = !actorNames.length;
  const intro = paused
    ? `${system ? "There were" : `${who} made`} ${texts.length} change${texts.length === 1 ? "" : "s"} to ${kid}'s schedule while notifications were paused:`
    : system
      ? `On ${kid}'s schedule:`
      : `${who} ${verb} ${kid}'s schedule:`;
  const footer = `You get these because email alerts are on for ${kid}. Change this: ${settingsLink}`;
  const text = [intro, "", ...shown.map((t) => `- ${t}`), ...(more > 0 ? [`- and ${more} more`] : []), "", `Open the schedule: ${scheduleLink}`, "", "--", footer, ""].join("\n");
  const e = escapeHtml;
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:24px;background:#ffffff;color:#1f2933;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">
<main style="max-width:560px;margin:0 auto">
<h1 style="font-size:20px;line-height:1.3;margin:0 0 12px">${e(subject)}</h1>
<p style="margin:0 0 8px">${e(intro)}</p>
<ul style="margin:0 0 16px;padding-left:20px">
${shown.map((t) => `<li>${e(t)}</li>`).join("\n")}${more > 0 ? `\n<li>and ${more} more</li>` : ""}
</ul>
<p style="margin:0 0 16px"><a href="${e(scheduleLink)}" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:bold">Open the schedule</a></p>
<p style="margin:0 0 24px;font-size:14px">Or copy this link: ${e(scheduleLink)}</p>
<hr style="border:none;border-top:1px solid #d9dee3;margin:0 0 12px">
<p style="margin:0;font-size:13px;color:#52606d">You get these because email alerts are on for ${e(kid)}. <a href="${e(settingsLink)}" style="color:#1d4ed8">Change this</a>: ${e(settingsLink)}</p>
</main>
</body>
</html>`;
  return { subject, text, html };
}

// ---------------------------------------------------------------- dispatch: recipients, windows, notifications
// Display names are free text, so anyone who isn't a parent of this child is named with the role the
// server holds for them ("Ruth (Babysitter) moved Park..."); parents stay "Susan".
function nameOf(db, id, patientId) {
  return actorLabel(db, id, patientId);
}

const CLOCK_TIME = /\b\d{1,2}:\d{2} [AP]M\b/;
/** "Timmy's time, EST" when the member's clock differs from the child's (task times are the child's). */
function childTimeNote(db, patient, caregiverId, child, now) {
  const ptz = patient.timezone || config.defaultTimezone;
  const ctz = db.prepare("SELECT timezone FROM caregivers WHERE id = ?").get(caregiverId)?.timezone || config.defaultTimezone;
  try {
    if (ptz === ctz || localNow(ptz, now).local === localNow(ctz, now).local) return null;
    const abbr = new Intl.DateTimeFormat("en-US", { timeZone: ptz, timeZoneName: "short" }).formatToParts(now).find((p) => p.type === "timeZoneName")?.value;
    return `${child}'s time${abbr ? `, ${abbr}` : ""}`;
  } catch {
    return null; // unknown zone name: leave the text alone
  }
}

/** Create the in-app notification and channel deliveries for one recipient (synchronous; inside a savepoint). */
function createNotification(db, { patient, caregiverId, channels, batchId, actorIds, changes, now, stale }) {
  const child = childName(patient);
  const note = childTimeNote(db, patient, caregiverId, child, now);
  if (note) changes = changes.map((c) => (CLOCK_TIME.test(c.text) ? { ...c, text: `${c.text} (${note})` } : c));
  const names = actorIds.map((id) => nameOf(db, id, patient.id));
  const msg = composeMessage({ actorNames: names, child, changes, patientId: patient.id });
  const notificationId = newId();
  const channelState = { in_app: true, ...Object.fromEntries(channels.map((c) => [c, { status: stale ? "skipped" : "queued" }])) };
  const r = db
    .prepare(
      `INSERT INTO notifications(id, caregiver_id, patient_id, kind, title, body, severity, dedupe_key, related_table, related_id, channels_json, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING`,
    )
    .run(notificationId, caregiverId, patient.id, "schedule_change", msg.inApp.title.slice(0, 300), msg.inApp.body.slice(0, 4000), "info", `${caregiverId}|family_change:${batchId}`, msg.taskId ? "tasks" : null, msg.taskId, toJson(channelState), now.toISOString());
  if (Number(r.changes) === 0) return null; // already notified for this batch
  const meta = toJson({ actors: actorIds, actor_names: names, count: changes.length, child, task_id: msg.taskId, changes: changes.slice(0, 50).map((c) => c.text), types: [...new Set(changes.map(typeOf))] });
  for (const channel of channels) {
    db.prepare(
      `INSERT INTO family_notification_deliveries(id, batch_id, notification_id, caregiver_id, patient_id, channel, status, reason, body, title, path, meta_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(batch_id, caregiver_id, channel) DO NOTHING`,
    ).run(
      newId(), batchId, notificationId, caregiverId, patient.id, channel,
      stale ? "skipped" : "pending", stale ? "stale" : null,
      channel === "email" ? msg.email.text : msg.push.body,
      channel === "push" ? msg.push.title : channel === "email" ? msg.email.subject : null, msg.path, meta,
      now.toISOString(), now.toISOString(),
    );
  }
  return plain(db.prepare("SELECT * FROM notifications WHERE id = ?").get(notificationId));
}

function openWindow(db, caregiverId, patientId, endsAtIso) {
  db.prepare(
    `INSERT INTO family_notify_windows(caregiver_id, patient_id, window_ends_at) VALUES (?,?,?)
     ON CONFLICT(caregiver_id, patient_id) DO UPDATE SET window_ends_at = excluded.window_ends_at`,
  ).run(caregiverId, patientId, endsAtIso);
}

function inSavepoint(db, fn) {
  db.exec("SAVEPOINT family_dispatch");
  try {
    const out = fn();
    db.exec("RELEASE family_dispatch");
    return out;
  } catch (e) {
    db.exec("ROLLBACK TO family_dispatch");
    db.exec("RELEASE family_dispatch");
    throw e;
  }
}

/** Who gets this event, with their type-filtered changes. */
async function recipientsFor(db, event, changes, now, canRead) {
  const out = [];
  // Changes without a person are ignored, except the system "not checked off" (missed) change, and for
  // that one only its 'missed' items. Nobody is the actor then, so nobody is excluded.
  const system = !event.actor_caregiver_id;
  if (system && event.action !== AUTO_MISSED_ACTION) return out;
  const eligible = system ? changes.filter((c) => typeOf(c) === "missed") : changes;
  for (const member of memberRows(db, event.patient_id)) {
    // Never tell people about their own changes.
    if (!system && member.caregiver_id === event.actor_caregiver_id) continue;
    const prefs = getFamilyPrefs(db, member.caregiver_id, event.patient_id, member);
    if (!prefs.schedule_changes) continue; // no channels left: in-app only
    const mine = eligible.filter((c) => prefs.types.includes(typeOf(c)));
    if (!mine.length) continue;
    if (!(await canRead(db, member, event.patient_id, now))) continue;
    out.push({ member, prefs, changes: mine });
  }
  return out;
}

/**
 * Dispatch every unprocessed event: the first change per (child, recipient) creates a notification now;
 * changes inside that recipient's open 60-second window are held for one follow-up.
 */
export async function dispatchEvents(db, now = clockNow(), { canRead = canReadSchedule, ...deps } = {}) {
  const realNow = realNowMs(now);
  const created = [];
  const events = plainAll(db.prepare("SELECT rowid AS rid, * FROM schedule_change_events WHERE processed_at IS NULL ORDER BY occurred_at, rowid").all());
  for (const ev of events) {
    try {
      const patient = plain(db.prepare("SELECT id, display_name, preferred_name, first_name, timezone, archived_at FROM patients WHERE id = ?").get(ev.patient_id));
      const changes = (parseJson(ev.changes_json, []) || []).map((c) => ({ ...c, type: typeOf(c) }));
      const plans = patient && !patient.archived_at && changes.length ? await recipientsFor(db, ev, changes, now, canRead) : [];
      const stale = realNow - Date.parse(ev.occurred_at) > DELIVERY_MAX_AGE_MS;
      const arm = [];
      inSavepoint(db, () => {
        const claimed = db.prepare("UPDATE schedule_change_events SET processed_at = ?, batch_id = ? WHERE id = ? AND processed_at IS NULL").run(now.toISOString(), hash(ev.id), ev.id);
        if (Number(claimed.changes) === 0) return; // another dispatch got it
        for (const pl of plans) {
          const cg = pl.member.caregiver_id;
          const win = db.prepare("SELECT window_ends_at FROM family_notify_windows WHERE caregiver_id = ? AND patient_id = ?").get(cg, ev.patient_id);
          const insertRecipient = db.prepare(
            "INSERT INTO family_change_recipients(event_id, caregiver_id, patient_id, status, changes_json, window_ends_at, batch_id, created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
          );
          // A window that just ended but whose follow-up hasn't gone out yet (timer lost or a few ms late):
          // join that follow-up instead of sending a second message right next to it.
          const unflushed = db.prepare("SELECT MAX(window_ends_at) w FROM family_change_recipients WHERE caregiver_id = ? AND patient_id = ? AND status = 'held'").get(cg, ev.patient_id)?.w;
          const holdUntil = win && Date.parse(win.window_ends_at) > realNow ? win.window_ends_at : unflushed;
          if (holdUntil && !stale) {
            insertRecipient.run(ev.id, cg, ev.patient_id, "held", JSON.stringify(pl.changes), holdUntil, null, now.toISOString());
            arm.push([cg, ev.patient_id, holdUntil]);
          } else {
            const batchId = hash(`now|${ev.id}|${cg}`);
            insertRecipient.run(ev.id, cg, ev.patient_id, "sent", JSON.stringify(pl.changes), null, batchId, now.toISOString());
            const n = createNotification(db, { patient, caregiverId: cg, channels: pl.prefs.channels, batchId, actorIds: ev.actor_caregiver_id ? [ev.actor_caregiver_id] : [], changes: pl.changes, now, stale });
            if (n) created.push(n);
            openWindow(db, cg, ev.patient_id, new Date(realNow + FOLLOWUP_WINDOW_MS).toISOString());
          }
        }
      });
      for (const [cg, pid, at] of arm) armWindowTimer(db, cg, pid, at, { canRead, ...deps });
    } catch (e) {
      logError(db, `dispatch of event ${ev.id} failed (left for the job)`, e);
    }
  }
  return created;
}

/** Send one follow-up per (recipient, child) whose window has ended, with every change held in it. */
export async function flushHeldWindows(db, now = clockNow(), { canRead = canReadSchedule } = {}) {
  const realNow = realNowMs(now);
  const rows = plainAll(
    db
      .prepare(
        `SELECT r.*, e.actor_caregiver_id FROM family_change_recipients r JOIN schedule_change_events e ON e.id = r.event_id
         WHERE r.status = 'held' AND r.window_ends_at <= ? ORDER BY e.occurred_at, e.rowid`,
      )
      .all(new Date(realNow).toISOString()),
  );
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.caregiver_id}|${r.patient_id}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const created = [];
  for (const group of groups.values()) {
    try {
      const { caregiver_id: cg, patient_id: pid } = group[0];
      const patient = plain(db.prepare("SELECT id, display_name, preferred_name, first_name, timezone, archived_at FROM patients WHERE id = ?").get(pid));
      const member = memberRow(db, cg, pid);
      // Settings or access may have changed while the change was held: honour the current state.
      const prefs = getFamilyPrefs(db, cg, pid, member);
      const changes = group.flatMap((r) => parseJson(r.changes_json, []) || []).filter((c) => prefs.types.includes(typeOf(c)));
      const ok = patient && !patient.archived_at && prefs.schedule_changes && changes.length && (await canRead(db, member, pid, now));
      const eventIds = group.map((r) => r.event_id);
      const batchId = hash(`later|${cg}|${[...eventIds].sort().join(",")}`);
      inSavepoint(db, () => {
        const mark = db.prepare("UPDATE family_change_recipients SET status = 'sent', batch_id = ? WHERE event_id = ? AND caregiver_id = ? AND status = 'held'");
        let claimed = 0;
        for (const id of eventIds) claimed += Number(mark.run(ok ? batchId : null, id, cg).changes);
        if (!claimed || !ok) return;
        const actorIds = [...new Set(group.map((r) => r.actor_caregiver_id).filter(Boolean))];
        const n = createNotification(db, { patient, caregiverId: cg, channels: prefs.channels, batchId, actorIds, changes, now, stale: false });
        if (n) created.push(n);
        openWindow(db, cg, pid, new Date(realNow + FOLLOWUP_WINDOW_MS).toISOString());
      });
    } catch (e) {
      logError(db, "follow-up flush failed (left for the job)", e);
    }
  }
  return created;
}

// ---------------------------------------------------------------- delivery
function setDelivery(db, id, status, reason, now, { retry = false } = {}) {
  let next = null;
  if (status === "failed" && retry) {
    const attempts = db.prepare("SELECT attempts FROM family_notification_deliveries WHERE id = ?").get(id)?.attempts ?? MAX_ATTEMPTS;
    if (attempts < MAX_ATTEMPTS) next = new Date(now.getTime() + RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)]).toISOString();
  }
  db.prepare("UPDATE family_notification_deliveries SET status = ?, reason = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?").run(status, reason ?? null, next, now.toISOString(), id);
}

function syncNotificationChannels(db, notificationId, now = new Date()) {
  if (!notificationId) return;
  const rows = db.prepare("SELECT channel, status, reason, next_attempt_at FROM family_notification_deliveries WHERE notification_id = ?").all(notificationId);
  const channels = { in_app: true };
  for (const r of rows) {
    channels[r.channel] = { status: r.status === "sending" ? "queued" : r.status, ...(r.reason ? { reason: r.reason } : {}), ...(r.status === "failed" && r.next_attempt_at ? { retry_at: r.next_attempt_at } : {}) };
  }
  db.prepare("UPDATE notifications SET channels_json = ? WHERE id = ?").run(toJson(channels), notificationId);
}

/** Claim a delivery row before the network call; false if someone else has it or it is done. */
function claim(db, id, now) {
  return (
    Number(
      db
        .prepare("UPDATE family_notification_deliveries SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status IN ('pending','deferred','failed')")
        .run(now.toISOString(), id).changes,
    ) === 1
  );
}

/**
 * Send pending/deferred messages and due retries. Quiet hours defer; several deferred messages to the
 * same person about the same child are combined into one when quiet hours end. Failed sends are retried
 * with backoff (MAX_ATTEMPTS in all). A sender that throws counts as a failure; nothing here throws.
 */
export async function deliverPending(db, now = clockNow(), { pushSender = defaultPushSender, fetchImpl, sendEmail = defaultSendEmail, emailTransport, canRead = canReadSchedule } = {}) {
  const rows = plainAll(
    db
      .prepare(
        "SELECT * FROM family_notification_deliveries WHERE status IN ('pending','deferred') OR (status = 'failed' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?) ORDER BY created_at, rowid",
      )
      .all(now.toISOString()),
  );
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.caregiver_id}|${r.patient_id}|${r.channel}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const results = [];
  const touched = new Set();
  for (const group of groups.values()) {
    // One recipient's failure (a database error, a bad row) must not block everyone else's messages.
    try {
      const fresh = [];
      for (const r of group) {
        touched.add(r.notification_id);
        if (now.getTime() - Date.parse(r.created_at) > DELIVERY_MAX_AGE_MS) setDelivery(db, r.id, "skipped", "expired", now);
        else fresh.push(r);
      }
      if (!fresh.length) continue;
      const { caregiver_id: cg, channel, patient_id: pid } = fresh[0];
      // Access, the account or the member's settings may have changed while this waited (quiet hours,
      // retries): a babysitter whose access expired overnight must not get the 7 AM push.
      const member = memberRow(db, cg, pid);
      const fam = getFamilyPrefs(db, cg, pid, member);
      let allowed;
      try {
        allowed = Boolean(member) && (await canRead(db, member, pid, now));
      } catch {
        continue; // unknown right now: leave it for the next run
      }
      const stop = !allowed ? "no_access" : !fam.schedule_changes || !fam.channels.includes(channel) ? "turned_off" : null;
      if (stop) {
        for (const r of fresh) setDelivery(db, r.id, "skipped", stop, now);
        continue;
      }
      const prefs = getPreferences(db, cg);
      const tz = db.prepare("SELECT timezone FROM caregivers WHERE id = ?").get(cg)?.timezone || config.defaultTimezone;
      if (isQuietHours(prefs, localNow(tz, now).time)) {
        for (const r of fresh) if (r.status !== "deferred") setDelivery(db, r.id, "deferred", "quiet_hours", now);
        continue;
      }
      // One message for the group: the latest one, or a combined summary after quiet hours.
      const latest = fresh[fresh.length - 1];
      let body = latest.body;
      let title = latest.title;
      let combined = null;
      if (fresh.length > 1) {
        const metas = fresh.map((r) => parseJson(r.meta_json, {}) || {});
        const names = [...new Set(metas.flatMap((m) => m.actor_names ?? []))];
        const count = metas.reduce((n, m) => n + (m.count ?? 1), 0);
        const child = metas[0].child ?? "your child";
        // "Paused" only after quiet hours; a retry that meets a newer message is just combined.
        const paused = fresh.some((r) => r.status === "deferred");
        const summary = `${names.length ? `${joinNames(names)} made` : "There were"} ${count} changes to ${child}'s schedule${paused ? " while notifications were paused" : ""}`;
        body = summary;
        title = `${child}'s schedule changed`;
        combined = { names, child, changes: metas.flatMap((m) => m.changes ?? []), paused };
        for (const r of fresh.slice(0, -1)) setDelivery(db, r.id, "skipped", "combined", now);
      }
      const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
      const recent = db.prepare("SELECT COUNT(*) n FROM family_notification_deliveries WHERE caregiver_id = ? AND channel = ? AND status IN ('sent','mocked') AND updated_at > ?").get(cg, channel, hourAgo).n;
      if (recent >= FAMILY_MAX_PER_HOUR) {
        setDelivery(db, latest.id, "skipped", "rate_limited", now);
        results.push({ id: latest.id, channel, status: "skipped", reason: "rate_limited" });
        continue;
      }
      const skip = (reason) => {
        setDelivery(db, latest.id, "skipped", reason, now);
        results.push({ id: latest.id, channel, status: "skipped", reason });
      };
      let to = null;
      if (channel === "email") {
        to = emailFor(db, cg);
        if (!to) {
          skip("no_address");
          continue;
        }
        const sentHour = db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE caregiver_id = ? AND created_at > ? AND status IN ('sent','mocked')").get(cg, hourAgo).n;
        if (sentHour >= FAMILY_MAX_PER_HOUR) {
          skip("rate_limited");
          continue;
        }
      }
      if (!claim(db, latest.id, now)) continue; // another dispatch is sending it
      let status;
      let reason = null;
      let retry = true;
      try {
        if (channel === "email") {
          // Rebuild from the stored (anonymised) change texts so HTML is generated and escaped in one place.
          const m = parseJson(latest.meta_json, {}) || {};
          const mail = combined
            ? composeEmail({ actorNames: combined.names, child: combined.child, changes: combined.changes, patientId: latest.patient_id, taskId: m.task_id ?? null, paused: combined.paused })
            : composeEmail({ actorNames: m.actor_names ?? [], child: m.child ?? "your child", changes: m.changes?.length ? m.changes : [body], patientId: latest.patient_id, taskId: m.task_id ?? null });
          const res = await sendEmail({ db, caregiverId: cg, to, subject: mail.subject, text: mail.text, html: mail.html, now, ...(emailTransport ? { transport: emailTransport } : {}), ...(fetchImpl ? { fetchImpl } : {}) });
          status = ["sent", "mocked", "skipped"].includes(res.status) ? res.status : "failed";
          reason = res.error ?? null;
        } else {
          const res = await sendPushToCaregiver({ db, caregiverId: cg, payload: { title, body, url: latest.path, tag: `schedule-${latest.patient_id}` }, sender: pushSender, now });
          status = res.status;
          reason = res.reason ?? null;
          retry = res.reason !== "subscription_gone";
        }
      } catch (e) {
        status = "failed";
        reason = clip(`send error: ${e?.message ?? e}`, 200);
      }
      setDelivery(db, latest.id, status, reason, now, { retry });
      results.push({ id: latest.id, channel, status, ...(reason ? { reason } : {}), ...(to && channel === "email" ? { to: maskEmail(to) } : {}) }); // results can end up in logs
    } catch (e) {
      logError(db, `delivery to one recipient failed (left for the job)`, e);
    }
  }
  for (const id of touched) syncNotificationChannels(db, id, now);
  return results;
}

/** Dispatch events, flush due follow-ups, deliver. Run under runExclusive. */
async function dispatchNow(db, now, deps) {
  const created = await dispatchEvents(db, now, deps);
  created.push(...(await flushHeldWindows(db, now, deps)));
  const deliveries = await deliverPending(db, now, deps);
  return { created, deliveries };
}

// ---------------------------------------------------------------- job (safety net)
/**
 * Background job (every tick): pick up audit rows that were never emitted, dispatch leftover events,
 * flush held follow-ups whose timer was lost, retry failed deliveries, and release interrupted sends.
 * Deps are injectable for tests: pushSender, fetchImpl, canRead, sendEmail, emailTransport.
 */
export async function familyScheduleChangesJob({ db, now = clockNow(), pushSender, fetchImpl, canRead, sendEmail, emailTransport } = {}) {
  const deps = depsFor(db, { pushSender, fetchImpl, canRead, sendEmail, emailTransport });
  // A dispatch that never finishes (a provider ignoring its timeout) must not hang the job runner, which
  // would stop every other job too: skip this tick and say so.
  const since = runningSince.get(db);
  if (since && realNowMs(now) - since > STUCK_MS) {
    logError(db, "job skipped", new Error(`a dispatch has been running for ${Math.round((realNowMs(now) - since) / 60_000)} min`));
    return { created: [], ingested: 0, deliveries: [], stuck: true };
  }
  return runExclusive(db, async () => {
    const ingested = ingestAuditLog(db, now);
    // A crash between claiming and sending leaves 'sending' rows: never resend them (at most once), but
    // show the member the channel failed instead of "queued" forever.
    const staleBefore = new Date(now.getTime() - SENDING_STALE_MS).toISOString();
    const stuck = db.prepare("SELECT DISTINCT notification_id FROM family_notification_deliveries WHERE status = 'sending' AND updated_at < ?").all(staleBefore);
    db.prepare("UPDATE family_notification_deliveries SET status = 'failed', reason = 'interrupted', next_attempt_at = NULL, updated_at = ? WHERE status = 'sending' AND updated_at < ?").run(now.toISOString(), staleBefore);
    for (const r of stuck) syncNotificationChannels(db, r.notification_id, now);
    const { created, deliveries } = await dispatchNow(db, now, deps);
    return { created, ingested, deliveries };
  });
}

// ---------------------------------------------------------------- test message
/**
 * Send a test push and/or email to the signed-in member only (bypasses quiet hours, not the
 * hourly limits). The email goes to the member's own account address, never to an address from the request.
 */
export async function sendTestToSelf(db, caregiverId, patientId, { channels = CHANNELS, now = clockNow(), pushSender = defaultPushSender, fetchImpl, sendEmail = defaultSendEmail, emailTransport } = {}) {
  const patient = plain(db.prepare("SELECT display_name, preferred_name, first_name FROM patients WHERE id = ?").get(patientId));
  const child = childName(patient ?? {});
  const path = childPath(patientId);
  const out = {};
  if (channels.includes("push")) {
    const r = await sendPushToCaregiver({ db, caregiverId, payload: { title: "Saathi test notification", body: `Notifications about ${child}'s schedule will look like this.`, url: path, tag: `test-${patientId}` }, sender: pushSender, now });
    out.push = { status: r.status, ...(r.reason ? { reason: r.reason } : {}), devices: r.sent };
  }
  if (channels.includes("email")) {
    const to = emailFor(db, caregiverId);
    const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
    const n = db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE caregiver_id = ? AND created_at > ? AND status IN ('sent','mocked')").get(caregiverId, hourAgo).n;
    if (!to) out.email = { status: "skipped", reason: "no_address" };
    else if (n >= FAMILY_MAX_PER_HOUR) out.email = { status: "skipped", reason: "rate_limited" };
    else {
      const mail = composeEmail({ actorNames: ["Someone in your family"], child, changes: ["(test) this is what a schedule-change email looks like"], patientId });
      const r = await sendEmail({
        db,
        caregiverId,
        to,
        now,
        html: mail.html.replace(/<h1([^>]*)>/, '<p style="margin:0 0 8px;font-weight:bold">Saathi test email</p><h1$1>'),
        subject: `Saathi test: ${mail.subject}`,
        text: `Saathi test email\n\n${mail.text}`,
        ...(emailTransport ? { transport: emailTransport } : {}),
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      out.email = { status: r.status, provider: r.provider, mock: r.provider === "mock", to_masked: maskEmail(to), ...(r.error ? { reason: r.error } : {}) };
    }
  }
  return out;
}
