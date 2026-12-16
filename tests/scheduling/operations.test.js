import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { seedMaya, nextMonday, tasksOf } from "./_fixtures.js";
import { addDays, newId, nowIso } from "../../server/lib/util.js";
import { createCitation, linkFact } from "../../server/lib/citations.js";
import { deriveCareRequirements, generateSchedule, findOverdueTasks } from "../../server/scheduling/index.js";

async function maya(days = 7) {
  const s = await setup();
  const start = nextMonday();
  const ids = seedMaya(s.db, { patientId: s.patientId, caregiverId: s.caregiverId, start });
  deriveCareRequirements({ db: s.db, patientId: s.patientId });
  generateSchedule({ db: s.db, patientId: s.patientId, caregiverId: s.caregiverId, startDate: start, days, nowLocal: `${addDays(start, -2)}T12:00` });
  const all = () => tasksOf(s.db, s.patientId);
  return { ...s, start, ids, all };
}

test("overrun: later soft/flexible tasks shift, hard tasks stay; applying needs no agent", async () => {
  const { start, ids, all, tool } = await maya(1);
  const visit = all().find((t) => t.linked_id === ids.ptMon);
  assert.equal(visit.start_at, `${start}T10:30`);
  const before = new Map(all().map((t) => [t.id, t]));
  const r = await tool("handle_task_overrun", { task_id: visit.id, actual_end: `${start}T12:30` });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const p = r.data.proposal;
  assert.ok(p, "a proposal is returned");
  assert.equal(p.status, "pending");
  const moved = p.operations.filter((o) => o.op === "move");
  assert.ok(moved.length >= 1);
  for (const o of moved) {
    const t = before.get(o.task_id);
    assert.notEqual(t.constraint_type, "hard", `${t.title} is hard and must not move`);
    assert.notEqual(t.category, "medication");
    assert.ok(o.start_at >= `${start}T12:30`, `${t.title} moved to ${o.start_at}`);
  }
  assert.ok(moved.some((o) => before.get(o.task_id).title === "Lunch"));
  // Nothing has changed yet.
  assert.deepEqual(all().map((t) => t.start_at), [...before.values()].map((t) => t.start_at));
  // The caregiver applies it from the app.
  const applied = await tool("apply_schedule_proposal", { proposal_id: p.id });
  assert.equal(applied.ok, true, JSON.stringify(applied.error));
  const after = new Map(all().map((t) => [t.id, t]));
  for (const o of moved) assert.equal(after.get(o.task_id).start_at, o.start_at);
  for (const t of before.values()) if (t.constraint_type === "hard") assert.equal(after.get(t.id).start_at, t.start_at);
  assert.equal(after.get(visit.id).actual_end, `${start}T12:30`);
});

test("overdue tasks are detected after the grace period (breaks and blocked tasks excluded)", async () => {
  const { db, patientId, start } = await maya(1);
  const overdue = findOverdueTasks({ db, patientId, nowLocal: `${start}T09:00`, graceMinutes: 15 });
  const titles = overdue.map((t) => t.title);
  assert.ok(titles.includes("Blood glucose check"));
  assert.ok(titles.some((t) => t.startsWith("Lisinopril")));
  assert.ok(!titles.some((t) => t.startsWith("Aspirin")), "09:00 is not overdue at 09:00");
  assert.ok(!titles.some((t) => t.startsWith("Docusate") || t.startsWith("Gabapentin")), "blocked tasks are not overdue");
  assert.ok(!titles.includes("Caregiver break"));
  const lis = overdue.find((t) => t.title.startsWith("Lisinopril"));
  assert.equal(lis.overdue_minutes, 60);
  assert.equal(lis.medication, true);
});

test("medication tasks go through record_medication_status and are never carried forward", async () => {
  const { ids, all, tool } = await maya(2);
  const lis = all().find((t) => t.linked_id === ids.lisinopril);
  for (const name of ["complete_task", "mark_task_missed", "skip_task"]) {
    const r = await tool(name, { task_id: lis.id });
    assert.equal(r.ok, false, name);
    assert.equal(r.error.code, "use_record_medication_status", name);
    assert.match(r.error.message, /record_medication_status/);
    assert.equal(r.error.details.medication_id, ids.lisinopril);
    assert.equal(r.error.details.scheduled_for, lis.start_at);
  }
  const carry = await tool("carry_forward_task", { task_id: lis.id });
  assert.equal(carry.ok, false);
  assert.equal(carry.error.code, "clinical_no_carry_forward");
  assert.doesNotMatch(carry.error.message, /take (it|the dose) later/i);
  // treatments (therapy) are not carried forward either
  const ankle = all().find((t) => t.linked_id === ids.ankle);
  assert.equal((await tool("mark_task_missed", { task_id: ankle.id })).data.carry_forward_available, false);
  assert.equal((await tool("carry_forward_task", { task_id: ankle.id })).error.code, "clinical_no_carry_forward");
});

test("a missed non-clinical task is carried forward only on request", async () => {
  const { all, tool } = await maya(3);
  const laundry = all().find((t) => t.title === "Laundry");
  const missed = await tool("mark_task_missed", { task_id: laundry.id });
  assert.equal(missed.ok, true);
  assert.equal(missed.data.carry_forward_available, true);
  // nothing was created automatically
  assert.equal(all().filter((t) => t.title === "Laundry" && t.status === "scheduled").length, 0);
  const carried = await tool("carry_forward_task", { task_id: laundry.id });
  assert.equal(carried.ok, true, JSON.stringify(carried.error));
  const copy = all().find((t) => t.id === carried.data.task.id);
  assert.equal(copy.origin, "carried_forward");
  assert.equal(copy.carried_from_task_id, laundry.id);
  assert.ok(copy.start_at > laundry.start_at);
  assert.equal(all().find((t) => t.id === laundry.id).status, "carried_forward");
});

test("an agent cannot apply a proposal that touches a clinical task; routine requested edits it may apply", async () => {
  const { start, ids, all, tool } = await maya(3);
  const day = addDays(start, 2);
  const ankle = all().find((t) => t.linked_id === ids.ankle && t.start_at.startsWith(day));
  const slots = await tool("find_available_time_slots", { date: day, duration_minutes: 10, window: { start: "16:00", end: "17:00" } }, { actor: "agent:scheduling" });
  const clinical = await tool("propose_schedule_changes", { request_summary: "Move PT exercises later if her plan allows", operations: [{ op: "move", task_id: ankle.id, start_at: slots.data.slots[0].start }] }, { actor: "agent:scheduling" });
  assert.equal(clinical.ok, true, JSON.stringify(clinical.error));
  assert.equal(clinical.data.validation.routine_non_clinical, false);
  const refused = await tool("apply_schedule_proposal", { proposal_id: clinical.data.proposal_id }, { actor: "agent:scheduling" });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, "caregiver_approval_required");
  assert.equal(all().find((t) => t.id === ankle.id).start_at, ankle.start_at);
  // the caregiver may approve it in the app
  const approved = await tool("apply_schedule_proposal", { proposal_id: clinical.data.proposal_id });
  assert.equal(approved.ok, true, JSON.stringify(approved.error));

  // a documented-time medication cannot even be proposed
  const lis = all().find((t) => t.linked_id === ids.lisinopril);
  const med = await tool("propose_schedule_changes", { request_summary: "Give the 8am pill at 9", operations: [{ op: "move", task_id: lis.id, start_at: lis.start_at.replace("08:00", "09:10") }] }, { actor: "agent:scheduling" });
  assert.equal(med.data.validation.ok, false);
  assert.equal(med.data.summary[0].startsWith("Not possible"), true);
  assert.equal((await tool("apply_schedule_proposal", { proposal_id: med.data.proposal_id })).ok, false, "not even the caregiver can apply an invalid proposal");

  // routine, non-clinical, requested by the caregiver: the agent may apply its own proposal
  const laundry = all().find((t) => t.title === "Laundry");
  const ld = laundry.start_at.slice(0, 10);
  const free = await tool("find_available_time_slots", { date: ld, duration_minutes: 60, window: { start: "09:00", end: "12:00" } }, { actor: "agent:scheduling" });
  const routine = await tool("propose_schedule_changes", { request_summary: "Finish laundry before lunch", operations: [{ op: "move", task_id: laundry.id, start_at: free.data.slots[0].start }] }, { actor: "agent:scheduling" });
  assert.equal(routine.data.validation.routine_non_clinical, true, JSON.stringify(routine.data.validation));
  // another agent may not apply it
  const other = await tool("apply_schedule_proposal", { proposal_id: routine.data.proposal_id }, { actor: "agent:assistant" });
  assert.equal(other.error.code, "tool_not_permitted");
  const ok = await tool("apply_schedule_proposal", { proposal_id: routine.data.proposal_id }, { actor: "agent:scheduling" });
  assert.equal(ok.ok, true, JSON.stringify(ok.error));
  assert.equal(all().find((t) => t.id === laundry.id).start_at, free.data.slots[0].start);

  // cancellations always need the caregiver
  const groceries = all().find((t) => t.title === "Grocery shopping");
  const cancel = await tool("propose_schedule_changes", { request_summary: "Skip groceries this week", operations: [{ op: "cancel", task_id: groceries.id }] }, { actor: "agent:scheduling" });
  assert.equal((await tool("apply_schedule_proposal", { proposal_id: cancel.data.proposal_id }, { actor: "agent:scheduling" })).error.code, "caregiver_approval_required");
  assert.equal((await tool("reject_schedule_proposal", { proposal_id: cancel.data.proposal_id })).data.proposal.status, "rejected");
});

test("a proposal expires if its tasks changed after it was made", async () => {
  const { all, tool } = await maya(3);
  const laundry = all().find((t) => t.title === "Laundry");
  const ld = laundry.start_at.slice(0, 10);
  const free = (await tool("find_available_time_slots", { date: ld, duration_minutes: 60, window: { start: "09:00", end: "12:00" } })).data.slots;
  const p = await tool("propose_schedule_changes", { request_summary: "Laundry in the morning", operations: [{ op: "move", task_id: laundry.id, start_at: free[0].start }] });
  await tool("update_task", { task_id: laundry.id, duration_minutes: 45 });
  const r = await tool("apply_schedule_proposal", { proposal_id: p.data.proposal_id });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "conflict");
});

test("agents: monitor reads and summarizes, assistant proposes, only scheduling changes", async () => {
  const { start, all, tool, db, patientId } = await maya(2);
  assert.equal((await tool("get_schedule", { start_date: start, end_date: start }, { actor: "agent:monitor" })).ok, true);
  const sum = await tool("get_schedule_summary", { kind: "daily", date: start }, { actor: "agent:monitor" });
  assert.equal(sum.ok, true);
  assert.match(sum.data.note, /not a clinical record/);
  assert.ok(sum.data.counts.planned > 10);
  assert.ok(sum.data.upcoming_appointments.length >= 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM caregiver_logs WHERE patient_id = ?").get(patientId).n, 0, "summaries are not written as logs");
  const weekly = await tool("get_schedule_summary", { kind: "weekly", date: start }, { actor: "agent:monitor" });
  assert.equal(weekly.data.week_start, start);
  const laundry = all().find((t) => t.title === "Laundry");
  assert.equal((await tool("complete_task", { task_id: laundry.id }, { actor: "agent:monitor" })).error.code, "tool_not_permitted");
  assert.equal((await tool("complete_task", { task_id: laundry.id }, { actor: "agent:assistant" })).error.code, "tool_not_permitted");
  assert.equal((await tool("propose_schedule_changes", { request_summary: "noop", operations: [{ op: "resize", task_id: laundry.id, duration_minutes: 50 }] }, { actor: "agent:monitor" })).error.code, "tool_not_permitted");
  assert.equal((await tool("propose_schedule_changes", { request_summary: "shorter laundry", operations: [{ op: "resize", task_id: laundry.id, duration_minutes: 50 }] }, { actor: "agent:assistant" })).ok, true);
  assert.equal((await tool("create_task", { title: "Insulin", category: "medication", start_at: `${start}T19:00` })).error.code, "clinical_create");
});

test("get_schedule carries citations, planned meal dishes, medication role and draggability", async () => {
  const { db, patientId, start, ids, tool } = await maya(1);
  const c = createCitation(db, { patientId, quote: "Lisinopril 10 mg daily at 8 AM" });
  linkFact(db, "medications", ids.lisinopril, c.id);
  const now = nowIso();
  const planId = newId();
  db.prepare("INSERT INTO meal_plans(id, patient_id, week_start, status, created_at, updated_at) VALUES (?,?,?,?,?,?)").run(planId, patientId, start, "active", now, now);
  db.prepare("INSERT INTO meal_plan_items(id, meal_plan_id, patient_id, date, meal, title, created_at) VALUES (?,?,?,?,?,?,?)").run(newId(), planId, patientId, start, "breakfast", "Steel-cut oats with berries", now);
  const r = await tool("get_schedule", { start_date: start, end_date: start });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const lis = r.data.tasks.find((t) => t.linked_id === ids.lisinopril);
  assert.equal(lis.citations.length, 1);
  assert.equal(lis.medication, true);
  assert.equal(lis.medication_id, ids.lisinopril);
  assert.equal(lis.draggable, false);
  const breakfast = r.data.tasks.find((t) => t.title === "Breakfast");
  assert.deepEqual(breakfast.meal_plan.map((m) => m.title), ["Steel-cut oats with berries"]);
  assert.equal(breakfast.draggable, true);
  assert.equal(r.data.medication_role, "reminder");
  assert.ok(r.data.availability.some((a) => a.kind === "break"));
});
