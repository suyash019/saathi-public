// "It ran late, what can we still fit?" end to end: plan, nothing written, approve once, persisted,
// stale and repeated approvals refused, newer reports supersede older ones, other patients isolated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { seedMaya, nextMonday, tasksOf, insertAvailability, insertDocRequirement } from "./_fixtures.js";
import { addDays } from "../../server/lib/util.js";
import { deriveCareRequirements, generateSchedule, planAfterDelay, describeDelayPlan } from "../../server/scheduling/index.js";
import { isTimeLocked } from "../../server/scheduling/model.js";
import { abs } from "../../server/scheduling/time.js";

async function maya({ eveningTherapy = false } = {}) {
  const s = await setup({ patients: 2 });
  const start = nextMonday();
  const ids = seedMaya(s.db, { patientId: s.patientId, caregiverId: s.caregiverId, start });
  if (eveningTherapy) insertDocRequirement(s.db, s.patientId, { category: "therapy", title: "Evening knee exercises", preferred: { start: "19:30", end: "19:30" }, duration: 45, constraint_type: "soft" });
  deriveCareRequirements({ db: s.db, patientId: s.patientId });
  generateSchedule({ db: s.db, patientId: s.patientId, caregiverId: s.caregiverId, startDate: start, days: 1, nowLocal: `${addDays(start, -2)}T12:00` });
  const all = () => tasksOf(s.db, s.patientId);
  const visit = all().find((t) => t.linked_id === ids.ptMon);
  const plan = (input = {}) => planAfterDelay(s.db, { patientId: s.patientId, caregiverId: s.caregiverId, actor: "caregiver", taskId: visit.id, delayMinutes: 45, nowLocal: `${start}T12:15`, ...input });
  return { ...s, start, ids, all, visit, plan };
}

const snapshot = (rows) => rows.map((t) => `${t.id}|${t.start_at}|${t.actual_end ?? ""}|${t.version}|${t.status}`).join("\n");

test("delay: names the next documented commitment and the free time, and writes nothing", async () => {
  const { visit, plan, all, start } = await maya();
  const before = snapshot(all());
  const r = plan();
  assert.equal(r.status, "planned");
  assert.equal(r.delayed_task.actual_end, `${start}T12:15`);
  assert.equal(r.delayed_task.delay_minutes, 45);
  assert.ok(r.next_fixed, "there is a later documented-time task today");
  assert.ok(r.next_fixed.start_at >= r.delayed_task.actual_end);
  const nextRow = all().find((t) => t.id === r.next_fixed.id);
  assert.ok(isTimeLocked({ constraint_type: nextRow.constraint_type, category: nextRow.category, linked_table: nextRow.linked_table }), "the commitment is documented-time");
  // Free minutes = time to the commitment minus protected time (the 13:30 break) and other fixed tasks.
  const gap = abs(r.next_fixed.start_at) - abs(r.delayed_task.actual_end);
  assert.ok(r.free_minutes <= gap && r.free_minutes >= 0);
  assert.equal(r.open_minutes, Math.max(0, r.free_minutes - r.planned_minutes));
  // Nothing in the record changed: the end time and the moves wait for approval.
  assert.equal(snapshot(all()), before);
  assert.equal(r.written, false);
  assert.equal(r.proposal.status, "pending");
  assert.equal(r.proposal.operations[0].op, "record_actual_end");
  for (const o of r.proposal.operations.filter((o) => o.op === "move")) {
    const t = all().find((x) => x.id === o.task_id);
    assert.notEqual(t.constraint_type, "hard", `${t.title} has a documented time`);
    assert.notEqual(t.category, "medication");
  }
  const text = describeDelayPlan(r, "Maya");
  assert.match(text, /Next fixed commitment/);
  assert.match(text, /Nothing has changed yet|decide first/);
  assert.ok(!/\b(take|give|skip) (the |her |his )?(dose|medication|pill)/i.test(text), "never advises on doses");
  assert.equal(visit.actual_end, null);
});

test("delay: approving once saves the end time and moves; approving again changes nothing", async () => {
  const { plan, all, tool, visit, start } = await maya();
  const r = plan();
  assert.equal(r.proposal.validation.ok, true, JSON.stringify(r.proposal.validation.blocking));
  const a = await tool("apply_schedule_proposal", { proposal_id: r.proposal.id });
  assert.equal(a.ok, true, JSON.stringify(a.error));
  const afterFirst = snapshot(all());
  assert.equal(all().find((t) => t.id === visit.id).actual_end, `${start}T12:15`);
  for (const o of r.proposal.operations.filter((o) => o.op === "move")) assert.equal(all().find((t) => t.id === o.task_id).start_at, o.start_at);
  const again = await tool("apply_schedule_proposal", { proposal_id: r.proposal.id });
  assert.equal(again.ok, false);
  assert.equal(again.error.code, "not_pending");
  assert.equal(snapshot(all()), afterFirst, "a repeated approval is a no-op");
  // Free time now honours the overrun: nothing between the planned and actual end is offered.
  const slots = await tool("find_available_time_slots", { date: start, duration_minutes: 10 });
  assert.equal(slots.ok, true);
  for (const s of slots.data.slots) assert.ok(!(s.start < `${start}T12:15` && s.end > `${start}T11:30`), `slot ${s.start}-${s.end} overlaps the overrun`);
});

test("delay: a stale proposal expires instead of overwriting a newer change", async () => {
  const { plan, tool, all } = await maya();
  const r = plan();
  const moved = r.proposal.operations.find((o) => o.op === "move");
  assert.ok(moved, "the fixture produces at least one move");
  const t = all().find((x) => x.id === moved.task_id);
  const edit = await tool("update_task", { task_id: t.id, duration_minutes: t.duration_minutes + 5 });
  assert.equal(edit.ok, true, JSON.stringify(edit.error));
  const a = await tool("apply_schedule_proposal", { proposal_id: r.proposal.id });
  assert.equal(a.ok, false);
  assert.equal(a.error.code, "conflict");
  const row = all().find((x) => x.id === t.id);
  assert.equal(row.start_at, t.start_at, "the newer edit stands");
});

test("delay: a corrected report supersedes the earlier pending proposal", async () => {
  const { plan, db, patientId } = await maya();
  const first = plan({ delayMinutes: 30 });
  const second = plan({ delayMinutes: 60 });
  const status = (id) => db.prepare("SELECT status FROM schedule_proposals WHERE id = ? AND patient_id = ?").get(id, patientId).status;
  assert.equal(status(first.proposal.id), "superseded");
  assert.equal(status(second.proposal.id), "pending");
  const pending = db.prepare("SELECT COUNT(*) n FROM schedule_proposals WHERE patient_id = ? AND status = 'pending'").get(patientId).n;
  assert.equal(pending, 1, "one answer at a time");
});

test("delay: another patient's context can't see or apply the proposal", async () => {
  const { plan, tool, patientIds, all } = await maya();
  const r = plan();
  const before = snapshot(all());
  const other = await tool("apply_schedule_proposal", { proposal_id: r.proposal.id }, { patientId: patientIds[1] });
  assert.equal(other.ok, false);
  assert.equal(other.error.code, "not_found");
  assert.equal(snapshot(all()), before);
});

test("delay: with no task named, today's started appointment is used; with none, it asks", async () => {
  const s = await maya();
  const r = planAfterDelay(s.db, { patientId: s.patientId, caregiverId: s.caregiverId, actor: "caregiver", delayMinutes: 45, nowLocal: `${s.start}T12:00` });
  assert.equal(r.delayed_task.id, s.visit.id);
  const early = planAfterDelay(s.db, { patientId: s.patientId, caregiverId: s.caregiverId, actor: "caregiver", delayMinutes: 45, nowLocal: `${s.start}T06:30` });
  assert.equal(early.status, "needs_task");
  const noDelay = planAfterDelay(s.db, { patientId: s.patientId, caregiverId: s.caregiverId, actor: "caregiver", taskId: s.visit.id, nowLocal: `${s.start}T12:00` });
  assert.equal(noDelay.status, "needs_delay");
  assert.match(noDelay.question, /How late/);
});

test("delay: a treatment task that no longer fits is never pushed to tomorrow; dinner is never 'moved to tomorrow'", async () => {
  const { plan, all } = await maya({ eveningTherapy: true });
  const r = plan({ delayMinutes: 9 * 60 }); // the visit runs into the evening
  const treatment = r.cannot_fit.filter((c) => c.clinical);
  assert.ok(treatment.length >= 1, `expected the evening exercises not to fit: ${JSON.stringify(r.cannot_fit)}`);
  assert.ok(r.decision);
  assert.ok(r.decision.options.some((o) => o.tool === "mark_task_missed"));
  assert.ok(!r.decision.options.some((o) => o.tool === "carry_forward_task"), "treatment is not carried forward");
  const later = plan({ delayMinutes: 8 * 60 });
  if (later.cannot_fit.some((c) => c.category === "meal") && !later.cannot_fit.some((c) => c.clinical))
    assert.ok(!later.decision.options.some((o) => o.tool === "carry_forward_task"), "a meal is not moved to tomorrow");
  for (const o of r.proposal.operations.filter((o) => o.op === "move")) {
    const t = all().find((x) => x.id === o.task_id);
    assert.ok(!["medication"].includes(t.category) && t.constraint_type !== "hard");
  }
});

test("off days: tasks are planned through the day instead of stacking at one time", async () => {
  const s = await setup();
  const start = nextMonday();
  const ids = seedMaya(s.db, { patientId: s.patientId, caregiverId: s.caregiverId, start });
  insertAvailability(s.db, s.caregiverId, s.patientId, [{ kind: "off", date: addDays(start, 1), start: "00:00", end: "23:59", source: "service_agreement" }]);
  deriveCareRequirements({ db: s.db, patientId: s.patientId });
  generateSchedule({ db: s.db, patientId: s.patientId, caregiverId: s.caregiverId, startDate: start, days: 2, nowLocal: `${addDays(start, -2)}T12:00` });
  const offDay = tasksOf(s.db, s.patientId).filter((t) => t.start_at.startsWith(addDays(start, 1)));
  assert.ok(offDay.length > 3);
  const flexibleStarts = offDay.filter((t) => t.constraint_type === "flexible").map((t) => t.start_at);
  assert.equal(new Set(flexibleStarts).size, flexibleStarts.length, `flexible tasks share a start: ${flexibleStarts}`);
  assert.ok(!offDay.some((t) => t.category === "break"), "no 'your break' on a day off");
  assert.ok(ids.ptMon);
});

test("patients cared for by different caregivers don't conflict with each other", async () => {
  const s = await setup({ patients: 2 });
  const start = nextMonday();
  const { createCaregiver } = await import("../../server/security/auth.js");
  const aide = createCaregiver(s.db, { email: `aide-${Date.now()}@example.com`, name: "Aide", password: "aide-password-1" });
  // Patient 2 belongs to the aide; the signed-in caregiver also has access as backup.
  s.db.prepare("UPDATE caregiver_patients SET created_at = '2099-01-01' WHERE caregiver_id = ? AND patient_id = ?").run(s.caregiverId, s.patientIds[1]);
  s.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?, 'primary_caregiver', '2000-01-01')").run(aide, s.patientIds[1]);
  seedMaya(s.db, { patientId: s.patientId, caregiverId: s.caregiverId, start });
  seedMaya(s.db, { patientId: s.patientIds[1], caregiverId: aide, start });
  for (const pid of s.patientIds) {
    deriveCareRequirements({ db: s.db, patientId: pid });
    generateSchedule({ db: s.db, patientId: pid, startDate: start, days: 1, nowLocal: `${addDays(start, -2)}T12:00` });
  }
  const r = await s.tool("detect_schedule_conflicts", { start_date: start, end_date: start });
  assert.equal(r.ok, true);
  assert.ok(!r.data.errors.some((e) => e.code === "cross_patient_overlap"), "the other home's 8 AM medicines are the aide's, not mine");
});
