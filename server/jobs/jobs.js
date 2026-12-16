// Background jobs. Deterministic triggers only: no model runs on a timer except the optional
// phrasing of the twice-daily briefings (see server/notifications/briefings.js).
//
// Each job is a plain async function ({ db, now, ...deps }) -> { created, details } so tests can
// call it directly with an injected clock. Notifications are deduplicated by notify(), so running
// a job twice for the same moment never creates duplicates.
import { permissionsForRow } from "../family/permissions.js";
import { activeVisitSql, visitNow } from "../family/visit-clock.js";
import { createHash } from "node:crypto";
import { plain, plainAll } from "../db/connection.js";
import { addMinutesLocal, localNow } from "../lib/util.js";
import { notify as defaultNotify, getPreferences, formatTime } from "../notifications/index.js";
import { generateBriefing } from "../notifications/briefings.js";
import { optionalImport, overdueTasks, refillsDue } from "../notifications/optional.js";
import { citationsFor } from "../lib/citations.js";
import { buildScheduleView } from "../scheduling/views.js";
import { familyScheduleChangesJob } from "../notifications/family-changes.js";
import { autoMissedJob } from "../scheduling/auto-missed.js";

const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 20);
/** Log a per-family failure inside a job loop and carry on with the next family. */
export function jobLoopError(pair, e) {
  console.error(`job: skipped patient ${pair?.patient_id} for caregiver ${pair?.caregiver_id}: ${e?.message ?? e}`);
}

const nameOf = (p) => p.preferred_name || p.first_name || p.display_name;
const fmt = (local) => formatTime(String(local).slice(11, 16));

/** Every active caregiver/patient link with the patient row and caregiver timezone. */
export function caregiverPatientPairs(db) {
  return plainAll(
    db
      .prepare(
        `SELECT cp.caregiver_id, cp.medication_role, cp.role, cp.permissions_json, p.id AS patient_id, p.display_name, p.preferred_name, p.first_name, p.timezone,
                c.timezone AS caregiver_timezone, v.started_at
         FROM caregiver_patients cp JOIN patients p ON p.id = cp.patient_id JOIN caregivers c ON c.id = cp.caregiver_id
         LEFT JOIN demo_visits v ON v.patient_id = p.id
         WHERE p.archived_at IS NULL AND ${activeVisitSql} AND (cp.access_expires_at IS NULL OR cp.access_expires_at > ?)
         ORDER BY cp.caregiver_id, p.created_at`,
      )
      .all(new Date().toISOString()),
  );
}

function prefsCache(db) {
  const m = new Map();
  return (cg) => {
    if (!m.has(cg)) m.set(cg, getPreferences(db, cg));
    return m.get(cg);
  };
}

const forCaregiver = "(caregiver_id IS NULL OR caregiver_id = ?)";

// ---------------------------------------------------------------- upcoming reminders
const REMINDER_KIND = { medication: "medication_reminder", appointment: "appointment_reminder", therapy: "task_reminder" };

/** Reminders for medication, appointment (and optionally therapy) tasks starting within the lead time. */
export async function upcomingRemindersJob({ db, now: tick = new Date(), notify = defaultNotify }) {
  const prefsOf = prefsCache(db);
  const created = [];
  for (const pair of caregiverPatientPairs(db)) {
    try {
      const now = visitNow(pair, tick);
      const prefs = prefsOf(pair.caregiver_id);
      const local = localNow(pair.timezone, now).local;
      const permissions = permissionsForRow(pair);
      const sharedPlan = pair.role === "parent" && permissions.includes("schedule.read") && permissions.includes("medical.read");
      for (const [category, kind] of Object.entries(REMINDER_KIND)) {
        const lead = prefs.lead_times[category] ?? 0;
        if (!lead) continue;
        const tasks = plainAll(
          db
            .prepare(
              `SELECT id, caregiver_id, category, title, start_at, linked_table, linked_id FROM tasks WHERE patient_id = ? AND category = ? AND status = 'scheduled'
               AND constraint_type != 'as_needed' AND start_at > ? AND start_at <= ? AND (? OR ${forCaregiver}) ORDER BY start_at`,
            )
            .all(pair.patient_id, category, local, addMinutesLocal(local, lead), Number(sharedPlan), pair.caregiver_id),
        );
        for (const task of tasks) {
          // Parents can follow the shared plan without taking over the assigned carer's task.
          const watching = Boolean(task.caregiver_id && task.caregiver_id !== pair.caregiver_id);
          const r = await notify({
            db,
            caregiverId: pair.caregiver_id,
            patientId: pair.patient_id,
            kind,
            title: `${watching ? "Shared plan · " : ""}${task.title} at ${fmt(task.start_at)}`,
            body: reminderBody(db, task, nameOf(pair), watching),
            severity: "info",
            dedupeKey: `reminder:${task.id}:${task.start_at}`,
            related: { table: "tasks", id: task.id },
            now,
          });
          if (r.created) created.push(r.notification);
        }
      }
    } catch (e) {
      // One bad family (for example a corrupt row) must not stop the job for everyone else.
      jobLoopError(pair, e);
    }
  }
  return { created };
}

function reminderBody(db, task, patientName, watching) {
  const assignment = watching ? "Another carer is assigned to this activity. " : "";
  if (task.category === "medication") {
    const med = task.linked_table === "medications" ? plain(db.prepare("SELECT id, name, sig, dose, food_instructions, special_instructions, record_status FROM medications WHERE id = ?").get(task.linked_id)) : null;
    const disputed = med?.record_status === "conflict" ? " This medication's details are disputed between documents: check the open discrepancy before acting." : "";
    // Quote the directions exactly as documented, with where they come from; never reworded. A
    // disputed record is not quoted, only flagged.
    const said = med && med.record_status !== "conflict" ? [med.sig || med.dose, med.food_instructions, med.special_instructions].filter(Boolean).join(", ") : "";
    const src = said ? docSource(db, "medications", med.id) : "";
    const quote = said ? `: "${med.name}: ${said}"${src ? ` (${src})` : ""}` : "";
    const record = watching ? "" : " Record what happens in the app (for example taken or refused).";
    return `${assignment}Scheduled for ${patientName} at ${fmt(task.start_at)}, from the documented instructions${quote}.${record}${disputed}`;
  }
  if (task.category === "appointment") {
    const a = task.linked_table === "appointments" ? plain(db.prepare("SELECT provider_name, location, transport FROM appointments WHERE id = ?").get(task.linked_id)) : null;
    const parts = [a?.provider_name && `With ${a.provider_name}`, a?.location && `at ${a.location}`].filter(Boolean).join(" ");
    return `${assignment}${patientName}'s appointment at ${fmt(task.start_at)}.${parts ? ` ${parts}.` : ""}${a?.transport ? ` Transport: ${a.transport}.` : ""}`;
  }
  return `${assignment}For ${patientName} at ${fmt(task.start_at)}.`;
}

/** "All About Me: Timmy, p. 1": the first document a fact is cited from, or "" when none. */
function docSource(db, table, id) {
  const c = citationsFor(db, table, id).find((x) => x.document_id);
  return c ? `${c.document_title || c.filename || "document"}${c.page ? `, p. ${c.page}` : ""}` : "";
}

// ---------------------------------------------------------------- handover nudges
// Push, not pull: the caregiver hears about the shift without asking. Two triggers, both from stored
// data only: the start of a recorded duty window, and a documented deadline (tasks.latest_end) coming
// up. Medication reminders and overdue tasks have their own jobs above. Times a tool merely suggests
// (an outing's "leave by") are not stored and never trigger anything. No model runs here.
const DEADLINE_LEAD_MINUTES = 60;
const SHIFT_LEAD_MINUTES = 15;

export async function handoverNudgesJob({ db, now: tick = new Date(), notify = defaultNotify }) {
  const created = [];
  for (const pair of caregiverPatientPairs(db)) {
    try {
      const now = visitNow(pair, tick);
      const { local, date } = localNow(pair.timezone, now);
      const name = nameOf(pair);
      const send = async (n) => {
        const r = await notify({ db, caregiverId: pair.caregiver_id, patientId: pair.patient_id, kind: "nudge", severity: "info", now, ...n });
        if (r.created) created.push(r.notification);
      };

      // Start of shift: only a recorded duty window counts (an assumed one is not this caregiver's shift).
      const view = buildScheduleView({ db, patientId: pair.patient_id, caregiverId: pair.caregiver_id, start: date, end: date, nowLocal: local });
      const duty = view.availability.filter((a) => a.kind === "duty" && !a.assumed && a.start.slice(0, 10) === date).sort((a, b) => (a.start < b.start ? -1 : 1))[0];
      if (duty && local >= addMinutesLocal(duty.start, -SHIFT_LEAD_MINUTES) && local < addMinutesLocal(duty.start, 30)) {
        const upcoming = view.tasks.filter((t) => t.status === "scheduled" && t.category !== "break" && t.start_at >= duty.start && t.start_at < duty.end).slice(0, 3);
        const notes = db.prepare("SELECT COUNT(*) n FROM handover_notes WHERE patient_id = ? AND record_status = 'active' AND note_date = ?").get(pair.patient_id, date).n;
        await send({
          title: `Your time with ${name} starts at ${fmt(duty.start)}`,
          body: `${upcoming.length ? `First up: ${upcoming.map((t) => `${fmt(t.start_at)} ${t.title}`).join("; ")}.` : "Nothing is scheduled in your shift yet."}${notes ? ` ${notes} note${notes === 1 ? "" : "s"} about today from the family or school: ask Saathi "anything I should know?"` : ""}`,
          dedupeKey: `nudge:shift:${pair.caregiver_id}:${pair.patient_id}:${date}`,
        });
      }

      // Documented deadlines within the next hour, for tasks still open.
      const due = plainAll(
        db
          .prepare(
            `SELECT id, title, start_at, latest_end, instructions, requirement_id FROM tasks WHERE patient_id = ? AND status = 'scheduled' AND latest_end IS NOT NULL
             AND latest_end > ? AND latest_end <= ? AND ${forCaregiver} ORDER BY latest_end`,
          )
          .all(pair.patient_id, local, addMinutesLocal(local, DEADLINE_LEAD_MINUTES), pair.caregiver_id),
      );
      for (const t of due) {
        const req = t.requirement_id ? plain(db.prepare("SELECT id, source_table, source_id FROM care_requirements WHERE id = ?").get(t.requirement_id)) : null;
        const src = docSource(db, "tasks", t.id) || (req ? docSource(db, "care_requirements", req.id) || (req.source_table && req.source_table !== "meal_slot" ? docSource(db, req.source_table, req.source_id) : "") : "");
        await send({
          title: `Must be done by ${fmt(t.latest_end)}: ${t.title}`,
          body: `Not marked done yet.${t.instructions ? ` The plan says: "${t.instructions}"${src ? ` (${src})` : ""}` : ""}`,
          dedupeKey: `nudge:deadline:${t.id}:${t.latest_end}`,
          related: { table: "tasks", id: t.id },
          severity: "warning",
        });
      }
    } catch (e) {
      // One bad family (for example a corrupt row) must not stop the job for everyone else.
      jobLoopError(pair, e);
    }
  }
  return { created };
}

// ---------------------------------------------------------------- overdue tasks
/**
 * Tasks with no status recorded after their time + grace. Wording never suggests giving a missed
 * dose late or doubling up: it asks the caregiver to record what happened and refers dose
 * questions to the prescriber or pharmacist.
 */
export async function overdueTasksJob({ db, now: tick = new Date(), notify = defaultNotify }) {
  const prefsOf = prefsCache(db);
  const created = [];
  for (const pair of caregiverPatientPairs(db)) {
    try {
      const now = visitNow(pair, tick);
      const prefs = prefsOf(pair.caregiver_id);
      const local = localNow(pair.timezone, now).local;
      const { tasks } = await overdueTasks({ db, patientId: pair.patient_id, nowLocal: local, graceMinutes: prefs.overdue_grace_minutes });
      for (const task of tasks) {
        if (task.caregiver_id && task.caregiver_id !== pair.caregiver_id) continue;
        const r = await notify({
          db,
          caregiverId: pair.caregiver_id,
          patientId: pair.patient_id,
          kind: "overdue_task",
          ...overdueText(task, nameOf(pair)),
          severity: task.category === "medication" && task.constraint_type === "hard" ? "warning" : "info",
          dedupeKey: `overdue:${task.id}:${task.start_at}`,
          related: { table: "tasks", id: task.id },
          now,
        });
        if (r.created) created.push(r.notification);
      }
    } catch (e) {
      // One bad family (for example a corrupt row) must not stop the job for everyone else.
      jobLoopError(pair, e);
    }
  }
  return { created };
}

export function overdueText(task, patientName) {
  if (task.deadline_at) return {
    title: `Not marked done: ${task.title} (due by ${fmt(task.deadline_at)})`,
    body: `The deadline for ${patientName} has passed. Record what happened in the app.`,
  };
  const when = fmt(task.start_at);
  if (task.reminder_only) return {
    title: `Intake unconfirmed: ${task.title} (${when})`,
    body: `Only a reminder was recorded for ${patientName} at ${when}. Check with the caregiver about what happened.`,
  };
  if (task.category === "medication") {
    return {
      title: `No status recorded: ${task.title} (${when})`,
      body: `${patientName}'s ${when} medication task has no status yet. Record what happened in the app (for example taken, refused or missed). For questions about a missed or late dose, contact the prescriber or pharmacist.`,
    };
  }
  return {
    title: `Not marked done: ${task.title} (${when})`,
    body: `Scheduled for ${patientName} at ${when}. Mark it done, skipped or rescheduled in the app.`,
  };
}

// ---------------------------------------------------------------- refills
export async function refillJob({ db, now: tick = new Date(), notify = defaultNotify, withinDays = 7 }) {
  const created = [];
  const byPatient = new Map();
  for (const pair of caregiverPatientPairs(db)) {
    try {
      const now = visitNow(pair, tick);
      const today = localNow(pair.timezone, now).date;
      if (!byPatient.has(pair.patient_id)) byPatient.set(pair.patient_id, await refillsDue({ db, patientId: pair.patient_id, today, withinDays }));
      for (const item of byPatient.get(pair.patient_id).items) {
        const r = await notify({
          db,
          caregiverId: pair.caregiver_id,
          patientId: pair.patient_id,
          kind: "refill_needed",
          title: `Refill coming due: ${item.name}`,
          body: `About ${item.days_left} day${item.days_left === 1 ? "" : "s"} of supply left for ${nameOf(pair)} by the recorded count (runs out around ${item.run_out_date}). Check with the pharmacy${item.refills_remaining === 0 ? "; no refills remain on record, so the prescriber may need to authorize more" : ""}.`,
          severity: item.days_left <= 2 ? "warning" : "info",
          dedupeKey: `refill:${item.medication_id}:${item.run_out_date}`,
          related: { table: "medications", id: item.medication_id },
          now,
        });
        if (r.created) created.push(r.notification);
      }
    } catch (e) {
      // One bad family (for example a corrupt row) must not stop the job for everyone else.
      jobLoopError(pair, e);
    }
  }
  return { created };
}

// ---------------------------------------------------------------- discrepancies (daily)
export async function discrepancyJob({ db, now: tick = new Date(), notify = defaultNotify }) {
  const prefsOf = prefsCache(db);
  const created = [];
  for (const pair of caregiverPatientPairs(db)) {
    try {
      const now = visitNow(pair, tick);
      const local = localNow(pair.timezone, now);
      if (local.time < prefsOf(pair.caregiver_id).briefings.morning_time) continue; // once a day, from the morning on
      const open = plainAll(
        db.prepare("SELECT id, description FROM discrepancies WHERE patient_id = ? AND status = 'open' AND severity = 'safety_critical' ORDER BY created_at").all(pair.patient_id),
      );
      if (!open.length) continue;
      const list = open.slice(0, 3).map((d) => `- ${d.description}`).join("\n");
      const r = await notify({
        db,
        caregiverId: pair.caregiver_id,
        patientId: pair.patient_id,
        kind: "discrepancy",
        title: `${open.length} safety-critical discrepanc${open.length === 1 ? "y" : "ies"} still open for ${nameOf(pair)}`,
        body: `${list}${open.length > 3 ? `\n- …and ${open.length - 3} more` : ""}\nClarify with the prescriber, pharmacist or care manager. Disputed records are marked in the app; do not act on them until clarified.`,
        severity: "warning",
        dedupeKey: `discrepancies:${pair.patient_id}:${local.date}`,
        related: { table: "discrepancies", id: open[0].id },
        now,
      });
      if (r.created) created.push(r.notification);
    } catch (e) {
      // One bad family (for example a corrupt row) must not stop the job for everyone else.
      jobLoopError(pair, e);
    }
  }
  return { created };
}

// ---------------------------------------------------------------- schedule conflicts
/**
 * Conflicts in the next 48 hours: the scheduling workstream's validateSchedule() when available,
 * otherwise blocked tasks and overlaps that involve an appointment.
 */
const MAX_INDIVIDUAL_CONFLICTS = 3;

export async function scheduleConflictJob({ db, now: tick = new Date(), notify = defaultNotify, hours = 48 }) {
  const sched = await optionalImport("scheduling/index.js");
  const created = [];
  for (const pair of caregiverPatientPairs(db)) {
    try {
      const now = visitNow(pair, tick);
      const local = localNow(pair.timezone, now).local;
      const tasks = plainAll(
        db
          .prepare(
            `SELECT * FROM tasks WHERE patient_id = ? AND start_at >= ? AND start_at < ? AND status IN ('scheduled','blocked') AND ${forCaregiver} ORDER BY start_at`,
          )
          .all(pair.patient_id, local, addMinutesLocal(local, hours * 60), pair.caregiver_id),
      );
      if (!tasks.length) continue;
      let conflicts = null;
      if (typeof sched?.validateSchedule === "function") {
        try {
          const v = await sched.validateSchedule({ db, patientId: pair.patient_id, caregiverId: pair.caregiver_id, tasks });
          if (v && Array.isArray(v.violations)) {
            conflicts = v.violations
              .filter((x) => !x.severity || ["hard", "error", "critical", "conflict"].includes(String(x.severity).toLowerCase()))
              .map((x) => ({
                message: String(x.message ?? x.description ?? x.reason ?? x.type ?? "Schedule conflict"),
                taskIds: [x.task_ids, x.taskIds, x.task_id, x.taskId].flat().filter(Boolean).map(String),
              }));
          }
        } catch (e) {
          console.warn(`[jobs] validateSchedule failed, using fallback: ${e?.message}`);
        }
      }
      conflicts ??= fallbackConflicts(tasks);
      if (!conflicts.length) continue;
      const today = localNow(pair.timezone, now).date;
      // Many conflicts: one digest per patient per day instead of a flood of notifications.
      if (conflicts.length > MAX_INDIVIDUAL_CONFLICTS) {
        const firstTask = tasks.find((x) => conflicts[0].taskIds.includes(x.id));
        const r = await notify({
          db,
          caregiverId: pair.caregiver_id,
          patientId: pair.patient_id,
          kind: "schedule_conflict",
          title: `${conflicts.length} schedule conflicts in the next ${hours} hours for ${nameOf(pair)}`,
          body: [
            ...conflicts.slice(0, 3).map((c) => `- ${c.message}`),
            `- …and ${conflicts.length - 3} more. Review them on the schedule; the app will not move documented-time tasks on its own.`,
          ].join("\n"),
          severity: "warning",
          dedupeKey: `conflict-digest:${pair.patient_id}:${today}`,
          related: firstTask ? { table: "tasks", id: firstTask.id } : null,
          now,
        });
        if (r.created) created.push(r.notification);
        continue;
      }
      for (const c of conflicts) {
        const first = tasks.find((x) => c.taskIds.includes(x.id));
        const r = await notify({
          db,
          caregiverId: pair.caregiver_id,
          patientId: pair.patient_id,
          kind: "schedule_conflict",
          title: `Schedule conflict for ${nameOf(pair)}${first ? ` around ${fmt(first.start_at)}` : ""}`,
          body: `${c.message} Review it on the schedule; the app will not move documented-time tasks on its own.`,
          severity: "warning",
          dedupeKey: `conflict:${pair.patient_id}:${hash(`${c.message}|${[...c.taskIds].sort().join(",")}`)}`,
          related: first ? { table: "tasks", id: first.id } : null,
          now,
        });
        if (r.created) created.push(r.notification);
      }
    } catch (e) {
      // One bad family (for example a corrupt row) must not stop the job for everyone else.
      jobLoopError(pair, e);
    }
  }
  return { created };
}

export function fallbackConflicts(tasks) {
  const out = [];
  for (const x of tasks.filter((x) => x.status === "blocked")) {
    out.push({ message: `"${x.title}" at ${fmt(x.start_at)} could not be placed without breaking a documented constraint${x.status_reason ? ` (${x.status_reason})` : ""}.`, taskIds: [x.id] });
  }
  const live = tasks.filter((x) => x.status === "scheduled" && x.constraint_type === "hard");
  const endOf = (x) => addMinutesLocal(x.start_at, Number(x.duration_minutes) || 0);
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i];
      const b = live[j];
      if (b.start_at >= endOf(a)) continue;
      if (a.category !== "appointment" && b.category !== "appointment") continue;
      out.push({ message: `"${a.title}" (${fmt(a.start_at)}) overlaps "${b.title}" (${fmt(b.start_at)}).`, taskIds: [a.id, b.id] });
    }
  }
  return out;
}

// ---------------------------------------------------------------- briefings
const BRIEFING_WINDOWS = { morning: { end: "14:00" }, evening: { end: "24:00" } };

/** Generate the morning briefing / end-of-day summary once per day after the configured time. */
export async function briefingJob({ db, now: tick = new Date(), kind, notify = defaultNotify, useModel = true }) {
  const prefsOf = prefsCache(db);
  const created = [];
  for (const pair of caregiverPatientPairs(db)) {
    try {
      const now = visitNow(pair, tick);
      // Briefings carry medical detail: only members who may read it get one (red-team finding 5).
      if (!permissionsForRow(pair).includes("medical.read")) continue;
      const b = prefsOf(pair.caregiver_id).briefings;
      const enabled = kind === "morning" ? b.morning_enabled : b.evening_enabled;
      const at = kind === "morning" ? b.morning_time : b.evening_time;
      const local = localNow(pair.timezone, now);
      if (!enabled || local.time < at || local.time >= BRIEFING_WINDOWS[kind].end) continue;
      const exists = db.prepare("SELECT 1 FROM briefings WHERE patient_id = ? AND caregiver_id = ? AND kind = ? AND for_date = ?").get(pair.patient_id, pair.caregiver_id, kind, local.date);
      if (exists) continue;
      const briefing = await generateBriefing({ db, caregiverId: pair.caregiver_id, patientId: pair.patient_id, kind, date: local.date, now, useModel: useModel && b.model_phrasing });
      const s = briefing.summary ?? {};
      const r = await notify({
        db,
        caregiverId: pair.caregiver_id,
        patientId: pair.patient_id,
        kind: "briefing",
        title: kind === "morning" ? `Morning briefing for ${nameOf(pair)} is ready` : `End-of-day summary for ${nameOf(pair)} is ready`,
        body:
          kind === "morning"
            ? `${s.tasks ?? 0} task${s.tasks === 1 ? "" : "s"} today.${s.discrepancies ? ` ${s.discrepancies} open discrepanc${s.discrepancies === 1 ? "y" : "ies"}.` : ""}`
            : `${s.completed ?? 0} of ${s.tasks ?? 0} tasks completed today.`,
        severity: "info",
        dedupeKey: `briefing:${kind}:${pair.patient_id}:${local.date}`,
        related: { table: "briefings", id: briefing.id },
        now,
      });
      created.push({ briefing_id: briefing.id, notification: r.notification ?? null });
    } catch (e) {
      // One bad family (for example a corrupt row) must not stop the job for everyone else.
      jobLoopError(pair, e);
    }
  }
  return { created };
}

// ---------------------------------------------------------------- registry
/** name -> { run, everyMinutes } ; everyMinutes throttles a job across ticks (0 = every tick). */
export const JOBS = {
  upcoming_reminders: { run: upcomingRemindersJob, everyMinutes: 0 },
  overdue_tasks: { run: overdueTasksJob, everyMinutes: 0 },
  handover_nudges: { run: handoverNudgesJob, everyMinutes: 0 },
  schedule_conflicts: { run: scheduleConflictJob, everyMinutes: 15 },
  refills: { run: refillJob, everyMinutes: 60 },
  discrepancies: { run: discrepancyJob, everyMinutes: 30 },
  morning_briefing: { run: (deps) => briefingJob({ ...deps, kind: "morning" }), everyMinutes: 0 },
  evening_summary: { run: (deps) => briefingJob({ ...deps, kind: "evening" }), everyMinutes: 0 },
  // F2: tell other family members (who opted in) when someone changes a child's schedule.
  // Before the family job: tasks whose block ended unchecked become "missed" (system alert to the family).
  auto_missed: { run: autoMissedJob, everyMinutes: 0 },
  family_schedule_changes: { run: familyScheduleChangesJob, everyMinutes: 0 },
};
