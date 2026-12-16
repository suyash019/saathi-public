// The handed-over shift: what the person covering this afternoon needs first, and the short update the
// family gets back. Deterministic reads only, scoped to the active patient and to the caregiver's own
// hours that day; every fact keeps its source.
//
//   get_shift          "With Timmy until 7:30": next, fixed times, deadlines, what needs you, today's
//                      notes from school and family, how he communicates, who's who, safety.
//   get_shift_summary  what happened vs the plan, changes approved, notes in the caregiver's own words,
//                      decisions still open. Plain text the caregiver can copy into a message.
import { z } from "zod";
import { defineTool } from "./registry.js";
import { plainAll } from "../db/connection.js";
import { citationsFor } from "../lib/citations.js";
import { localNow, clockOffsetMs } from "../lib/util.js";
import { buildScheduleView } from "../scheduling/views.js";
import { clock } from "../scheduling/time.js";
import { tasksDependingOn, firstPerRequirement } from "../assistant/shift-answers.js";

const READS = ["assistant", "scheduling", "monitor"];
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const live = "record_status IN ('active','needs_review','conflict')";
const withCites = (db, table, rows) => rows.map((r) => ({ ...r, citations: citationsFor(db, table, r.id).slice(0, 2) }));

/** Local date (on the app clock) of an ISO timestamp. */
const localDateOf = (iso, tz) => localNow(tz, new Date(Date.parse(iso) + clockOffsetMs())).date;

function shiftView(db, patient, caregiverId, date, nowLocal) {
  const view = buildScheduleView({ db, patientId: patient.id, caregiverId, start: date, end: date, nowLocal });
  const duty = view.availability.filter((a) => a.kind === "duty" && a.start.slice(0, 10) === date && !a.assumed);
  const window = duty.length ? { start: duty.map((d) => d.start).sort()[0], end: duty.map((d) => d.end).sort().at(-1) } : null;
  const inShift = (t) => !window || (t.start_at >= window.start && t.start_at < window.end);
  return { view, window, inShift };
}

defineTool({
  name: "get_shift",
  description:
    "The caregiver's shift for a day (default today): the hours they cover, what's next, documented fixed times and deadlines, what needs them, notes about today from school or family, how the person communicates and what helps or upsets them, who's who (with what depends on each person) and safety rules. All cited. Use for 'what's next', 'what do I need to know' and handover questions.",
  input: z.object({ date: dateStr.optional() }),
  agents: READS,
  ui: true,
  handler: (i, { db, caregiverId, patient }) => {
    const tz = patient.timezone || "America/New_York";
    const now = localNow(tz);
    const date = i.date || now.date;
    const { view, window, inShift } = shiftView(db, patient, caregiverId, date, now.local);
    const tasks = view.tasks.filter((t) => t.category !== "break" && t.status !== "cancelled" && inShift(t));
    const fixedOf = (t) => t.constraint_type === "hard" || t.medication;
    const upcoming = tasks.filter((t) => t.status === "scheduled" && (t.actual_end || t.end_at) > now.local).sort((a, b) => (a.start_at < b.start_at ? -1 : 1));
    const lite = (t) => ({ id: t.id, title: t.title, category: t.category, start_at: t.start_at, end_at: t.actual_end || t.end_at, fixed: fixedOf(t), status: t.status, citations: t.citations.slice(0, 1) });
    const ids = new Set(tasks.map((t) => t.id));
    const clashes = view.conflicts.filter((c) => c.task_ids?.some((id) => ids.has(id)) && !/documented times|All have documented times/.test(c.message));
    const prefs = withCites(db, "preferences", plainAll(db.prepare(`SELECT id, category, item, details FROM preferences WHERE patient_id = ? AND ${live} AND category IN ('communication','comfort','distress') ORDER BY category, created_at`).all(patient.id)));
    const notes = withCites(db, "handover_notes", plainAll(db.prepare(`SELECT id, note_date, from_who, item, details FROM handover_notes WHERE patient_id = ? AND ${live} AND note_date = ? ORDER BY created_at`).all(patient.id, date)));
    const safety = withCites(db, "safety_precautions", plainAll(db.prepare(`SELECT id, precaution, details FROM safety_precautions WHERE patient_id = ? AND ${live} AND COALESCE(category,'') NOT IN ('advance_directive','physical_therapy','home_safety') ORDER BY created_at LIMIT 4`).all(patient.id)));
    const contacts = withCites(db, "emergency_contacts", plainAll(db.prepare(`SELECT id, name, relationship, phone, priority FROM emergency_contacts WHERE patient_id = ? AND ${live} ORDER BY COALESCE(priority, 99), name`).all(patient.id)));
    const c = { db, patientId: patient.id };
    const people = contacts.map((p) => ({
      ...p,
      depends: firstPerRequirement(tasksDependingOn(c, p, { from: `${date}T00:00`, days: 1 })).map((d) => ({ task_id: d.task.id, title: d.task.title, start_at: d.task.start_at, quote: d.quote })),
    }));
    const deadlines = tasks
      .filter((t) => t.status === "scheduled" && t.latest_end && !fixedOf(t) && t.latest_end.slice(0, 10) === date)
      .map((t) => ({ id: t.id, title: t.title, by: t.latest_end, tight: t.deadline_tight, duration_minutes: t.duration_minutes, basis: t.constraint_basis, citations: t.citations.slice(0, 1) }))
      .sort((a, b) => a.by.localeCompare(b.by));
    return {
      date,
      now: now.local,
      window,
      person: { name: patient.preferred_name || patient.first_name || patient.display_name },
      next: upcoming.slice(0, 4).map(lite),
      fixed: tasks.filter((t) => fixedOf(t) && t.status === "scheduled").map(lite),
      deadlines,
      needs_you: {
        approvals: view.pending_proposals.length,
        not_done: tasks.filter((t) => t.overdue).map(lite),
        clashes: clashes.map((v) => v.message),
      },
      notes,
      communication: prefs.filter((p) => p.category === "communication"),
      helps: prefs.filter((p) => p.category === "comfort"),
      upsets: prefs.filter((p) => p.category === "distress"),
      people,
      safety,
    };
  },
});

defineTool({
  name: "get_shift_summary",
  description:
    "End-of-shift update for the family (default today): what was done, moved, skipped or missed during the caregiver's hours, schedule changes approved, notes in the caregiver's own words and decisions still open. Deterministic; nothing is inferred. Returns structured parts and a short plain-text message.",
  input: z.object({ date: dateStr.optional() }),
  agents: READS,
  ui: true,
  handler: (i, { db, caregiverId, patient }) => {
    const tz = patient.timezone || "America/New_York";
    const now = localNow(tz);
    const date = i.date || now.date;
    const { view, window, inShift } = shiftView(db, patient, caregiverId, date, now.local);
    const name = patient.preferred_name || patient.first_name || patient.display_name;
    const tasks = view.tasks.filter((t) => t.category !== "break" && inShift(t));
    const medications = tasks.filter(t => t.medication).map(t => ({
      id: t.id, title: t.title, scheduled_for: t.start_at, report: t.medication_report ?? null,
    }));
    const done = tasks.filter((t) => !t.medication && t.status === "completed");
    const notDone = tasks.filter((t) => !t.medication && ["skipped", "missed", "carried_forward"].includes(t.status));
    const late = tasks.filter((t) => t.actual_end);
    const open = tasks.filter((t) => !t.medication && t.status === "scheduled" && (t.deadline_at ? t.start_at <= now.local : t.end_at <= now.local));
    const approved = view.recent_changes.filter((p) => p.status === "applied" && p.decided_at && localDateOf(p.decided_at, tz) === date);
    const logs = plainAll(db.prepare("SELECT raw_text, created_at FROM caregiver_logs WHERE patient_id = ? AND created_at >= ? ORDER BY created_at").all(patient.id, new Date(Date.now() - 36 * 3600 * 1000).toISOString())).filter((l) => localDateOf(l.created_at, tz) === date);
    const pending = view.pending_proposals;
    const lines = [`${name} today${window ? ` (${clock(window.start)}–${clock(window.end)})` : ""}:`];
    const unresolved = [];
    const reports = [];
    for (const m of medications) {
      const r = m.report;
      const entry = r ? localNow(tz, new Date(Date.parse(r.recorded_at) + clockOffsetMs())).local : null;
      const attribution = r ? ` (${r.reporter || "Reporter unknown"}, entered ${entry.slice(0, 10) === date ? "" : entry.slice(0, 10) + " "}${clock(entry)})` : "";
      const label = r?.label ?? (m.scheduled_for > now.local ? "Scheduled · no report yet" : "No report · intake unconfirmed");
      const line = `${clock(m.scheduled_for)} ${m.title} — ${label}${attribution}`;
      if (r?.status === "reminder_given" || (!r && m.scheduled_for <= now.local)) unresolved.push(line);
      else reports.push(line);
    }
    if (unresolved.length) lines.push(`Needs follow-up: ${unresolved.join("; ")}.`);
    for (const t of tasks.filter(t => t.category === "recreation" && t.status === "scheduled"))
      lines.push(`On the calendar: ${clock(t.start_at)} ${t.title}. Participation unconfirmed.`);
    for (const p of pending) lines.push(`Pending approval · calendar unchanged: ${p.reason || "Schedule change"}`);
    lines.push(...reports);
    if (done.length) lines.push(`Marked complete: ${done.map((t) => t.title).join(", ")}.`);
    for (const t of late) lines.push(`${t.title} ran late (ended ${clock(t.actual_end)}).`);
    for (const p of approved) for (const s of p.summary.filter((x) => !x.startsWith("Record that"))) lines.push(`Changed: ${s.replace(/"/g, "")}.`);
    for (const t of notDone) lines.push(`${t.status === "skipped" ? "Skipped" : t.status === "missed" ? "Missed" : "Moved to another day"}: ${t.title}${t.status_reason && !/^Skipped$/.test(t.status_reason) ? ` (${t.status_reason})` : ""}.`);
    for (const l of logs) lines.push(`Note: "${l.raw_text}"`);
    const decisions = open.map((t) => {
      if (!t.deadline_at) return `${t.title} (${clock(t.start_at)}) isn't marked done`;
      const timing = t.overdue ? "was due by" : "due by";
      const warning = t.deadline_tight ? `, less than ${t.duration_minutes} min left` : "";
      return `${t.title} (${timing} ${clock(t.deadline_at)}${warning}) isn't marked done`;
    });
    if (decisions.length) lines.push(`Still open: ${decisions.join("; ")}.`);
    if (lines.length === 1) lines.push("Nothing recorded yet.");
    return {
      date,
      window,
      done: done.map((t) => ({ id: t.id, title: t.title, completed_at: t.completed_at })),
      not_done: notDone.map((t) => ({ id: t.id, title: t.title, status: t.status, reason: t.status_reason })),
      ran_late: late.map((t) => ({ id: t.id, title: t.title, actual_end: t.actual_end })),
      changes_approved: approved.map((p) => ({ id: p.id, decided_at: p.decided_at, summary: p.summary })),
      notes: logs.map((l) => ({ text: l.raw_text, at: l.created_at })),
      medications,
      still_open: [...unresolved, ...pending.map(p => p.reason || "Schedule change"), ...decisions],
      text: lines.join("\n"),
    };
  },
});
