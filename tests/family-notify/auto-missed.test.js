// Automatic "missed" handling: the job marks ended, unchecked tasks missed (once), tells the family through
// the instant pipeline (system 'missed' only), never records a missed dose, and a later check-off flips it.
import test from "node:test";
import assert from "node:assert/strict";
import { family, addTask } from "./_family.js";
import { config } from "../../server/config.js";
import { setFamilyPrefs, familyScheduleChangesJob, AUTO_MISSED_ACTION, CHANGE_TYPES } from "../../server/notifications/family-changes.js";
import { autoMarkMissed, autoMissedJob, AUTO_MISSED_REASON, AUTO_MISSED_MED_REASON } from "../../server/scheduling/auto-missed.js";
import { JOBS } from "../../server/jobs/jobs.js";
import { localNow, newId } from "../../server/lib/util.js";

config.email = {};
const TZ = "America/New_York";

// Local wall-clock helpers relative to the real "now" (so medication recording, which checks the real
// clock, accepts the dose), plus an advanced clock for the job.
const pad = (n) => String(n).padStart(2, "0");
function localAt(minutesFromNow) {
  const d = new Date(Date.parse(`${localNow(TZ).local}:00Z`) + minutesFromNow * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
const later = (minutes) => new Date(Date.now() + minutes * 60_000);
const task = (db, id) => db.prepare("SELECT status, status_reason, auto_missed_for, start_at FROM tasks WHERE id = ?").get(id);

async function withMedicine(f, { start }) {
  const now = new Date().toISOString();
  const medId = newId();
  f.db.prepare("INSERT INTO medications(id, patient_id, name, dose, origin, created_at, updated_at) VALUES (?,?,?,?, 'manual', ?, ?)").run(medId, f.patientId, "Amoxicillin", "250 mg", now, now);
  const t = addTask(f.db, f.patientId, { title: "Amoxicillin 250 mg", category: "medication", start, duration: 5, linked_table: "medications", linked_id: medId, constraint: "hard" });
  return { medId, taskId: t };
}

test("the job marks a task missed once its block has ended (+10 min grace), using the job's clock", async () => {
  const f = await family();
  const start = localAt(30); // starts in 30 min, 60 min long: block ends at +90, grace until +100
  const id = addTask(f.db, f.patientId, { title: "Swim lesson", start, duration: 60 });
  autoMarkMissed({ db: f.db, now: later(95) });
  assert.equal(task(f.db, id).status, "scheduled", "still inside the grace period");
  const r = await autoMissedJob({ db: f.db, now: later(101) });
  assert.deepEqual(r.marked.map((m) => m.id), [id]);
  const row = task(f.db, id);
  assert.deepEqual([row.status, row.status_reason, row.auto_missed_for], ["missed", AUTO_MISSED_REASON, start]);
  assert.ok(JOBS.auto_missed, "registered as a job");
});

test("long flexible windows use the deadline lookback, without deferring fixed or clinical tasks", async () => {
  const f = await family();
  const make = (title, opts = {}) => {
    const start = localAt(-60);
    const id = addTask(f.db, f.patientId, { title, start, duration: 10, ...opts });
    f.db.prepare("UPDATE tasks SET earliest_start = start_at, latest_end = ? WHERE id = ?").run(localAt(30), id);
    return id;
  };
  const call = make("Call the pharmacy for a refill", { start: localAt(-240), category: "errand" });
  const fixed = make("Scheduled lesson", { constraint: "hard" });
  const clinical = make("Exercises", { category: "therapy" });
  const med = make("Medication", { category: "medication" });
  const due = autoMarkMissed({ db: f.db, now: later(0) }).map(t => t.id);
  assert.ok(!due.includes(call));
  assert.ok([fixed, clinical, med].every(id => due.includes(id)));
  assert.equal(task(f.db, med).status_reason, AUTO_MISSED_MED_REASON);
  assert.ok(autoMarkMissed({ db: f.db, now: later(31) }).some(t => t.id === call));
  const event = f.db.prepare("SELECT changes_json FROM schedule_change_events WHERE action = ? AND changes_json LIKE ?").get(AUTO_MISSED_ACTION, `%${call}%`);
  assert.match(event.changes_json, /wasn't checked off by/);
  assert.doesNotMatch(event.changes_json, /medicine reminder/);
  await f.settled();
});

test("dedupe: each task occurrence is auto-marked at most once; breaks, locked, as-needed and other statuses are skipped", async () => {
  const f = await family();
  const start = localAt(-120);
  const id = addTask(f.db, f.patientId, { title: "Homework", start, duration: 30 });
  const brk = addTask(f.db, f.patientId, { title: "Caregiver break", category: "break", start, duration: 30 });
  const locked = addTask(f.db, f.patientId, { title: "Pinned", start, duration: 30 });
  f.db.prepare("UPDATE tasks SET locked = 1 WHERE id = ?").run(locked);
  const prn = addTask(f.db, f.patientId, { title: "As needed", start, duration: 30, constraint: "as_needed" });
  const cancelled = addTask(f.db, f.patientId, { title: "Cancelled", start, duration: 30 });
  f.db.prepare("UPDATE tasks SET status = 'cancelled' WHERE id = ?").run(cancelled);
  const old = addTask(f.db, f.patientId, { title: "Yesterday's", start: localAt(-24 * 60), duration: 30 });

  const first = autoMarkMissed({ db: f.db, now: new Date() });
  assert.deepEqual(first.map((t) => t.id).filter((x) => [id, brk, locked, prn, cancelled, old].includes(x)), [id]);
  assert.equal(task(f.db, brk).status, "scheduled");
  assert.equal(task(f.db, locked).status, "scheduled");
  assert.equal(task(f.db, prn).status, "scheduled");
  assert.equal(task(f.db, cancelled).status, "cancelled");
  assert.equal(task(f.db, old).status, "scheduled", "outside the 3-hour lookback");

  // Checked off, then unchecked again: back to 'scheduled', but this occurrence is never auto-marked again.
  assert.equal((await f.toolAs(f.mom, "complete_task", { task_id: id })).ok, true);
  assert.equal((await f.toolAs(f.mom, "uncomplete_task", { task_id: id })).ok, true);
  assert.equal(task(f.db, id).status, "scheduled");
  assert.deepEqual(autoMarkMissed({ db: f.db, now: later(5) }).filter((t) => t.id === id), []);
  assert.equal(autoMarkMissed({ db: f.db, now: later(10) }).length, 0);
  await f.settled();
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM schedule_change_events WHERE action = ? AND changes_json LIKE ?").get(AUTO_MISSED_ACTION, `%${id}%`).n, 1, "one missed event");
});

test("everyone with 'missed' on is told at once (nobody is the actor); 'missed' off means nothing", async () => {
  const f = await family();
  const start = localAt(-90);
  const id = addTask(f.db, f.patientId, { title: "Park with Ruth", start, duration: 30 });
  setFamilyPrefs(f.db, f.grandma, f.patientId, { schedule_changes: true, channels: ["email"], types: ["missed"] });
  setFamilyPrefs(f.db, f.dad, f.patientId, { schedule_changes: true, channels: ["push", "email"], types: ["moved", "added"] });
  await autoMissedJob({ db: f.db, now: new Date() });
  await f.settled(); // instant pipeline: no family-job tick needed
  const mom = f.emailTo(f.mom).filter((m) => m.text.includes("Park with Ruth"));
  assert.equal(mom.length, 1, "Mom (parent default: missed on)");
  assert.match(mom[0].text, /^On Timmy's schedule:\n\n- Park with Ruth \((\w{3} )?\d{1,2}:\d{2}(–| [AP]M–)\d{1,2}:\d{2} [AP]M\) wasn't checked off\n/);
  assert.ok(mom[0].text.includes(`highlight=${id}`));
  assert.equal(f.emailTo(f.grandma).filter((m) => m.text.includes("Park with Ruth")).length, 1, "Grandma opted into missed; no actor to exclude");
  assert.equal(f.emailTo(f.dad).length + f.pushTo("dad").length + f.inApp(f.dad).length, 0, "Dad turned 'missed' off");
  assert.equal(f.emailTo(f.brother).length + f.pushTo("brother").length + f.inApp(f.brother).length, 0, "sibling default off");
  const n = f.inApp(f.mom).find((x) => x.body.includes("Park with Ruth"));
  assert.equal(n.title, "Not checked off on Timmy's schedule");
  const push = f.pushTo("mom").find((p) => p.payload.body.includes("Park with Ruth"));
  assert.equal(push.payload.title, "Timmy's schedule: not checked off");
  // Never sent twice.
  await f.runJob(10 * 60_000);
  await autoMissedJob({ db: f.db, now: later(20) });
  await f.settled();
  assert.equal(f.emailTo(f.mom).filter((m) => m.text.includes("Park with Ruth")).length, 1);
  assert.equal(f.pushTo("mom").filter((p) => p.payload.body.includes("Park with Ruth")).length, 1);
});

test("medicine: never a missed dose (no medication_events), worded as no status recorded, and can still be recorded later", async () => {
  const f = await family();
  const start = localAt(-30);
  const { medId, taskId } = await withMedicine(f, { start });
  await autoMissedJob({ db: f.db, now: new Date() });
  await f.settled();
  const row = task(f.db, taskId);
  assert.deepEqual([row.status, row.status_reason], ["missed", AUTO_MISSED_MED_REASON]);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM medication_events WHERE medication_id = ?").get(medId).n, 0, "no dose status recorded");
  // Links carry random ids; only the words matter here.
  const noLinks = (s) => String(s).replace(/https?:\/\/[^\s"<]+/g, "");
  const texts = [...f.emails.flatMap((m) => [m.subject, noLinks(m.text), noLinks(m.html)]), ...f.inApp(f.mom).map((n) => `${n.title} ${n.body}`), ...f.pushes.map((p) => `${p.payload.title} ${p.payload.body}`)];
  assert.ok(texts.some((t) => /no status was recorded for a medicine reminder \((\w{3} )?\d{1,2}:\d{2} [AP]M\)/.test(t)), texts.join("\n"));
  for (const t of texts) {
    assert.doesNotMatch(t, /amoxicillin|250|\bmg\b/i, t);
    assert.doesNotMatch(t, /late|double|extra dose|give it now|catch up|missed dose/i, t);
  }
  // The caregiver's own overdue reminder still fires for the unrecorded dose.
  const { overdueTasks } = await import("../../server/notifications/optional.js");
  const { tasks } = await overdueTasks({ db: f.db, patientId: f.patientId, nowLocal: localAt(0), graceMinutes: 20 });
  assert.ok(tasks.some((t) => t.id === taskId), "auto-missed still counts as 'no status recorded' for the overdue reminder");

  // A later check-off records the dose and flips the task to completed; the missed alert is not re-sent.
  const before = f.emails.length + f.pushes.length;
  const r = await f.toolAs(f.mom, "record_medication_status", { medication_id: medId, scheduled_for: start, status: "taken", task_id: taskId });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  await f.settled();
  assert.equal(task(f.db, taskId).status, "completed");
  assert.equal(f.db.prepare("SELECT status FROM medication_events WHERE medication_id = ?").get(medId).status, "taken");
  assert.equal(f.emails.length + f.pushes.length, before, "'completed' is off by default for everyone here; nothing re-sent");
});

test("a later check-off flips missed to completed: a 'completed' alert only to those who opted in, no second missed alert", async () => {
  const f = await family();
  const id = addTask(f.db, f.patientId, { title: "Piano practice", start: localAt(-120), duration: 30 });
  setFamilyPrefs(f.db, f.dad, f.patientId, { schedule_changes: true, channels: ["email"], types: [...CHANGE_TYPES] });
  await autoMissedJob({ db: f.db, now: new Date() });
  await f.settled();
  assert.equal(f.emailTo(f.mom).filter((m) => m.text.includes("Piano")).length, 1);
  assert.equal(f.emailTo(f.dad).filter((m) => m.text.includes("Piano")).length, 1);

  const r = await f.toolAs(f.grandma, "complete_task", { task_id: id });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(task(f.db, id).status, "completed");
  await f.settled();
  await f.runJob(2 * 60_000); // flush Dad's follow-up window
  const dad = f.emailTo(f.dad).filter((m) => m.text.includes("Piano"));
  assert.equal(dad.length, 2);
  assert.match(dad[1].text, /^Kamala \(Family caregiver\) changed Timmy's schedule:\n\n- marked Piano practice done/);
  assert.equal(f.emailTo(f.mom).filter((m) => m.text.includes("Piano")).length, 1, "Mom: completed off, missed not re-sent");
  assert.equal(f.emailTo(f.mom).filter((m) => /wasn't checked off/.test(m.text)).length, 1);
  assert.equal(f.pushTo("mom").filter((p) => p.payload.body.includes("Piano")).length, 1);
});

test("the pipeline accepts system changes only for 'missed' from the auto-missed job; other system/job changes stay ignored", async () => {
  const f = await family();
  const ins = (action, changes) =>
    f.db.prepare("INSERT INTO schedule_change_events(id, patient_id, actor_caregiver_id, source, action, changes_json, occurred_at) VALUES (?,?,?,?,?,?,?)").run(
      newId(), f.patientId, null, "direct", action, JSON.stringify(changes), new Date().toISOString(),
    );
  ins("system:regenerate", [{ type: "moved", text: "moved Park with Ruth to 6:00 PM", task_id: f.park }]);
  ins("system:regenerate", [{ type: "missed", text: "Park with Ruth wasn't checked off", task_id: f.park }]);
  ins(AUTO_MISSED_ACTION, [{ type: "moved", text: "moved Park with Ruth to 7:00 PM", task_id: f.park }]);
  await familyScheduleChangesJob({ db: f.db, now: new Date(), pushSender: f.pushSender });
  assert.equal(f.emails.length + f.pushes.length, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'schedule_change'").get().n, 0);
  // Job/system tool changes in the audit log remain ignored too.
  f.db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, details_json, created_at) VALUES (?,?,?,?,?,?,?)").run(
    newId(), null, f.patientId, "job:auto", "tool:mark_task_missed", JSON.stringify({ input: { task_id: f.park } }), new Date().toISOString(),
  );
  const out = await f.runJob(60_000);
  assert.equal(out.ingested, 0);
  assert.equal(f.emails.length + f.pushes.length, 0);
});

test("one child's failure does not stop auto-missed for other children", async () => {
  const f = await family();
  const { createPatient } = await import("../../server/routes/core.js");
  const other = createPatient(f.db, f.mom, { display_name: "Asha Rao" });
  const start = localAt(-120);
  const bad = addTask(f.db, f.patientId, { title: "Swim lesson", start, duration: 30 });
  const good = addTask(f.db, other, { title: "Piano", start, duration: 30 });
  // Timmy's update fails (as a corrupt row or a locked table would).
  f.db.exec(`CREATE TRIGGER fail_timmy BEFORE UPDATE OF status ON tasks WHEN NEW.patient_id = '${f.patientId}' BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
  const r = await autoMissedJob({ db: f.db, now: later(1) });
  assert.deepEqual(r.marked.map((m) => m.id), [good]);
  assert.equal(task(f.db, good).status, "missed");
  assert.equal(task(f.db, bad).status, "scheduled", "rolled back; retried next tick");
  f.db.exec("DROP TRIGGER fail_timmy");
  const again = await autoMissedJob({ db: f.db, now: later(2) });
  assert.deepEqual(again.marked.map((m) => m.id), [bad]);
});
