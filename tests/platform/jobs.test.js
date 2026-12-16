import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { overdueTasksJob, upcomingRemindersJob, scheduleConflictJob, refillJob, discrepancyJob, briefingJob, fallbackConflicts } from "../../server/jobs/jobs.js";
import { runTick, createTicker } from "../../server/jobs/runner.js";
import { refillsDue } from "../../server/notifications/optional.js";
import { insertTask, insertMedication, insertMedSchedule, insertAppointment, insertDiscrepancy, nyTime, MISSED_DOSE_ADVICE } from "./fixtures.js";

test("overdue job uses the injected clock and never suggests giving a missed dose", async () => {
  const { db, patientId } = await setup();
  const medId = insertMedication(db, patientId);
  const taskId = insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: "2026-12-01T08:00", linked_table: "medications", linked_id: medId });

  assert.equal((await overdueTasksJob({ db, now: nyTime("2026-12-01T07:00") })).created.length, 0, "not due yet");
  assert.equal((await overdueTasksJob({ db, now: nyTime("2026-12-01T08:10") })).created.length, 0, "inside the grace period");

  const late = await overdueTasksJob({ db, now: nyTime("2026-12-01T10:30") });
  assert.equal(late.created.length, 1);
  const n = late.created[0];
  assert.equal(n.kind, "overdue_task");
  assert.equal(n.related_id, taskId);
  assert.match(n.title, /No status recorded/);
  assert.match(n.body, /prescriber or pharmacist/);
  assert.doesNotMatch(`${n.title} ${n.body}`, MISSED_DOSE_ADVICE);

  // Same moment again, and later: no duplicates.
  assert.equal((await overdueTasksJob({ db, now: nyTime("2026-12-01T10:31") })).created.length, 0);
  assert.equal((await overdueTasksJob({ db, now: nyTime("2026-12-01T13:00") })).created.length, 0);

  // Once a status is recorded the task is no longer overdue.
  db.prepare("UPDATE tasks SET status = 'completed' WHERE id = ?").run(taskId);
  insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: "2026-12-01T20:00", linked_table: "medications", linked_id: medId, status: "completed" });
  assert.equal((await overdueTasksJob({ db, now: nyTime("2026-12-01T22:00") })).created.length, 0);
});

test("get_overdue_tasks tool lists unrecorded tasks with neutral guidance", async () => {
  const { db, patientId, tool } = await setup();
  // Relative to the real clock: the tool uses ctx.now().
  const { localNow, addMinutesLocal } = await import("../../server/lib/util.js");
  const local = localNow("America/New_York").local;
  insertTask(db, { patientId, category: "medication", title: "Lisinopril 10 mg", start_at: addMinutesLocal(local, -120) });
  insertTask(db, { patientId, category: "medication", title: "Later dose", start_at: addMinutesLocal(local, 120) });
  const r = await tool("get_overdue_tasks", {}, { actor: "agent:monitor" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.data.tasks.map((t) => t.title), ["Lisinopril 10 mg"]);
  assert.doesNotMatch(r.data.note, MISSED_DOSE_ADVICE);
});

test("reminder job respects lead times and fires once per task occurrence", async () => {
  const { db, patientId } = await setup();
  const apptId = insertAppointment(db, patientId, { starts_at: "2026-12-01T11:00" });
  insertTask(db, { patientId, category: "appointment", title: "Cardiology follow-up", start_at: "2026-12-01T11:00", duration: 60, linked_table: "appointments", linked_id: apptId });
  insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: "2026-12-01T08:00" });
  insertTask(db, { patientId, category: "personal_care", title: "Shower assist", start_at: "2026-12-01T08:05" });

  const early = await upcomingRemindersJob({ db, now: nyTime("2026-12-01T07:30") });
  assert.equal(early.created.length, 0);
  const med = await upcomingRemindersJob({ db, now: nyTime("2026-12-01T07:50") });
  assert.equal(med.created.length, 1, "medication (15 min lead); personal care has no reminder");
  assert.equal(med.created[0].kind, "medication_reminder");
  assert.match(med.created[0].body, /documented instructions/);
  assert.equal((await upcomingRemindersJob({ db, now: nyTime("2026-12-01T07:55") })).created.length, 0);

  const appt = await upcomingRemindersJob({ db, now: nyTime("2026-12-01T10:05") });
  assert.equal(appt.created.length, 1);
  assert.equal(appt.created[0].kind, "appointment_reminder");
  assert.match(appt.created[0].body, /Riverside Clinic/);
});

test("conflict, refill and discrepancy jobs are deterministic and daily items fire once a day", async () => {
  const { db, patientId } = await setup();
  // Two hard tasks overlapping an appointment.
  insertTask(db, { patientId, category: "appointment", title: "Podiatry", start_at: "2026-12-01T13:00", duration: 60 });
  insertTask(db, { patientId, category: "therapy", title: "Home PT visit", start_at: "2026-12-01T13:30", duration: 45 });
  const conflicts = fallbackConflicts(db.prepare("SELECT * FROM tasks").all().map((r) => ({ ...r })));
  assert.equal(conflicts.length, 1);
  const c = await scheduleConflictJob({ db, now: nyTime("2026-12-01T09:00") });
  assert.ok(c.created.length >= 1);
  assert.equal((await scheduleConflictJob({ db, now: nyTime("2026-12-01T09:20") })).created.length, 0);

  // Refill by recorded count: 6 tablets counted, 1 per dose, twice daily = 3 days.
  const med = insertMedication(db, patientId, { name: "Furosemide", strength: "20 mg", units_per_dose: 1, refills_remaining: 0 });
  insertMedSchedule(db, patientId, med, "08:00");
  insertMedSchedule(db, patientId, med, "16:00");
  db.prepare("INSERT INTO medication_inventory_counts(id, patient_id, medication_id, count, counted_at) VALUES (?,?,?,?,?)").run("count-1", patientId, med, 6, "2026-12-01T07:00:00.000Z");
  insertMedication(db, patientId, { name: "Unknown count med", units_per_dose: 1 }); // no count: unknown, never "fine"
  const due = await refillsDue({ db, patientId, today: "2026-12-01", withinDays: 7 });
  assert.equal(due.items.length, 1, `source ${due.source}`);
  assert.equal(due.items[0].days_left, 3);
  assert.equal(due.items[0].run_out_date, "2026-12-04");
  assert.ok(due.unknown.includes("Unknown count med"));
  const r = await refillJob({ db, now: nyTime("2026-12-01T09:00") });
  assert.equal(r.created.length, 1);
  assert.match(r.created[0].title, /Furosemide/);
  assert.match(r.created[0].body, /prescriber may need to authorize/);
  assert.equal((await refillJob({ db, now: nyTime("2026-12-01T15:00") })).created.length, 0);

  // Safety-critical discrepancies: once per day, not before the morning time.
  insertDiscrepancy(db, patientId);
  assert.equal((await discrepancyJob({ db, now: nyTime("2026-12-01T05:00") })).created.length, 0);
  const d1 = await discrepancyJob({ db, now: nyTime("2026-12-01T08:00") });
  assert.equal(d1.created.length, 1);
  assert.match(d1.created[0].body, /do not act on them until clarified/);
  assert.equal((await discrepancyJob({ db, now: nyTime("2026-12-01T18:00") })).created.length, 0);
  assert.equal((await discrepancyJob({ db, now: nyTime("2026-12-02T08:00") })).created.length, 1);
});

test("many schedule conflicts become one daily digest instead of a flood", async () => {
  const { db, patientId } = await setup();
  for (let i = 0; i < 5; i++) insertTask(db, { patientId, category: "appointment", title: `Visit ${i + 1}`, start_at: "2026-12-01T15:00", duration: 60 });
  const first = await scheduleConflictJob({ db, now: nyTime("2026-12-01T09:00") });
  assert.equal(first.created.length, 1);
  assert.match(first.created[0].title, /schedule conflicts in the next 48 hours/);
  assert.equal((await scheduleConflictJob({ db, now: nyTime("2026-12-01T12:00") })).created.length, 0, "one digest per day");
});

test("morning briefing job runs once after the configured time", async () => {
  const { db, patientId } = await setup();
  insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: "2026-12-01T08:00" });
  assert.equal((await briefingJob({ db, kind: "morning", now: nyTime("2026-12-01T06:30") })).created.length, 0);
  const first = await briefingJob({ db, kind: "morning", now: nyTime("2026-12-01T07:05") });
  assert.equal(first.created.length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM briefings WHERE kind = 'morning'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'briefing'").get().n, 1);
  assert.equal((await briefingJob({ db, kind: "morning", now: nyTime("2026-12-01T07:06") })).created.length, 0);
  assert.equal((await briefingJob({ db, kind: "evening", now: nyTime("2026-12-01T19:00") })).created.length, 0);
  assert.equal((await briefingJob({ db, kind: "evening", now: nyTime("2026-12-01T20:01") })).created.length, 1);
  void patientId;
});

test("ticks never overlap and one failing job does not stop the others", async () => {
  const { db } = await setup();
  const tick = createTicker(async () => {
    await new Promise((r) => setTimeout(r, 30));
    return "done";
  });
  const [a, b] = await Promise.all([tick(), tick()]);
  assert.equal(a, "done");
  assert.equal(b.skipped, true);
  assert.equal(await tick(), "done");

  let ran = 0;
  const registry = {
    broken: { everyMinutes: 0, run: async () => { throw new Error("boom"); } },
    fine: { everyMinutes: 0, run: async () => { ran++; return { created: [1, 2] }; } },
    hourly: { everyMinutes: 60, run: async () => { ran++; return { created: [] }; } },
  };
  const quiet = { error: () => {} };
  const r1 = await runTick({ db, registry, now: nyTime("2026-12-01T09:00"), log: quiet });
  assert.equal(r1.broken.status, "error");
  assert.equal(r1.fine.status, "ok");
  assert.equal(r1.fine.created, 2);
  assert.equal(r1.hourly.status, "ok");
  const r2 = await runTick({ db, registry, now: nyTime("2026-12-01T09:01"), log: quiet });
  assert.equal(r2.hourly.status, "skipped", "throttled job waits for its interval");
  assert.equal(ran, 3);
  const rows = db.prepare("SELECT job, last_status FROM job_runs ORDER BY job").all().map((r) => `${r.job}:${r.last_status}`);
  assert.deepEqual(rows, ["broken:error", "fine:ok", "hourly:ok"]);

  // The real job set runs end-to-end on an empty database without errors.
  const all = await runTick({ db, now: nyTime("2026-12-01T09:00"), force: true, log: quiet });
  for (const [name, res] of Object.entries(all)) assert.notEqual(res.status, "error", `${name}: ${res.error}`);
});
