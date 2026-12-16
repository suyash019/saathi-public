import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { seedMaya, nextMonday, tasksOf } from "./_fixtures.js";
import { addDays, newId, nowIso } from "../../server/lib/util.js";
import { deriveCareRequirements, generateSchedule, validateSchedule } from "../../server/scheduling/index.js";
import { validateTasks } from "../../server/scheduling/validate.js";
import { makeCalendar } from "../../server/scheduling/availability.js";

function insertTask(db, patientId, caregiverId, { title, start, duration = 30, category = "household", constraint = "flexible", attention = 1 }) {
  const id = newId();
  const now = nowIso();
  db.prepare(
    "INSERT INTO tasks(id, patient_id, caregiver_id, category, title, start_at, duration_minutes, constraint_type, requires_attention, origin, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(id, patientId, caregiverId, category, title, start, duration, constraint, attention, "manual", now, now);
  return id;
}

test("overlapping attention tasks are detected; non-attention tasks and med passes may overlap", async () => {
  const { db, patientId, caregiverId, tool } = await setup();
  const day = nextMonday();
  const a = insertTask(db, patientId, caregiverId, { title: "Vacuum", start: `${day}T10:00`, duration: 45 });
  const b = insertTask(db, patientId, caregiverId, { title: "Phone pharmacy", start: `${day}T10:30`, category: "errand" });
  insertTask(db, patientId, caregiverId, { title: "Dishwasher running", start: `${day}T10:00`, attention: 0 });
  const r = await tool("detect_schedule_conflicts", { start_date: day, end_date: day });
  assert.equal(r.ok, true);
  const overlaps = r.data.errors.filter((v) => v.code === "attention_overlap");
  assert.equal(overlaps.length, 1);
  assert.deepEqual(overlaps[0].task_ids.sort(), [a, b].sort());

  // pure validator: two medication reminders at the same time are one med pass, not a conflict
  const cal = makeCalendar({ dates: [day], duty: [], breaks: [], sleep: [], off: [], assumedDuty: false });
  const med = (id) => ({ id, key: id, patient_id: "p", caregiver_id: "c", category: "medication", linked_table: "medications", title: id, start: `${day}T08:00`, duration: 5, status: "scheduled", constraint_type: "hard", requires_attention: true, dependencies: [] });
  const v = validateTasks({ tasks: [med("m1"), med("m2")], calendar: null });
  assert.equal(v.filter((x) => x.code === "attention_overlap").length, 0);
  assert.ok(cal);
});

test("cross-patient conflicts are detected for one caregiver with two patients, without exposing the other patient's task", async () => {
  const { db, caregiverId, patientIds, tool } = await setup({ patients: 2 });
  const [a, b] = patientIds;
  const day = nextMonday();
  insertTask(db, b, caregiverId, { title: "Warfarin 5 mg", category: "medication", start: `${day}T09:00`, duration: 60, constraint: "hard" });
  // The generator treats patient B's task as busy time for patient A.
  db.prepare(
    "INSERT INTO care_requirements(id, patient_id, category, title, recurrence_json, duration_minutes, allowed_window_json, constraint_type, origin, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).run(newId(), a, "household", "Tidy kitchen", JSON.stringify({ freq: "once", date: day }), 90, JSON.stringify({ start: "08:45", end: "11:45" }), "flexible", "document", nowIso(), nowIso());
  deriveCareRequirements({ db, patientId: a });
  generateSchedule({ db, patientId: a, caregiverId, startDate: day, days: 1, nowLocal: `${addDays(day, -1)}T12:00` });
  const tidy = tasksOf(db, a).find((t) => t.title === "Tidy kitchen");
  // allowed 08:45-11:45 and patient B's 09:00-10:00 task: the only 90-minute gap starts at 10:00
  assert.equal(tidy.start_at, `${day}T10:00`);
  const manual = insertTask(db, a, caregiverId, { title: "Walk to mailbox", category: "recreation", start: `${day}T09:15`, duration: 20 });
  const r = await tool("detect_schedule_conflicts", { start_date: day, end_date: day }, { patientId: a });
  const cross = r.data.errors.filter((v) => v.code === "cross_patient_overlap");
  assert.ok(cross.some((v) => v.task_ids.includes(manual)));
  assert.ok(cross.every((v) => !/Warfarin/.test(v.message)), "other patient's task title is not exposed");
  // and an edit into the other patient's time is refused
  const t = tasksOf(db, a).find((x) => x.title === "Tidy kitchen");
  const move = await tool("update_task", { task_id: t.id, start_at: `${day}T08:30` }, { patientId: a });
  assert.equal(move.ok, false);
  assert.ok(move.error.details.violations.some((v) => v.code === "cross_patient_overlap"));
});

test("update_task validates moves: windows, breaks, overlaps, versions, titles and agent limits", async () => {
  const { db, patientId, caregiverId, tool } = await setup();
  const start = nextMonday();
  const ids = seedMaya(db, { patientId, caregiverId, start });
  deriveCareRequirements({ db, patientId });
  generateSchedule({ db, patientId, caregiverId, startDate: start, days: 3, nowLocal: `${addDays(start, -1)}T12:00` });
  const all = () => tasksOf(db, patientId);
  const day = addDays(start, 2);
  const laundry = all().find((t) => t.title === "Laundry");
  const lunch = all().find((t) => t.title === "Lunch" && t.start_at.startsWith(laundry.start_at.slice(0, 10)));
  const ld = laundry.start_at.slice(0, 10);

  // into the caregiver's documented break
  let r = await tool("update_task", { task_id: laundry.id, start_at: `${ld}T13:45` });
  assert.equal(r.ok, false);
  assert.ok(r.error.details.violations.some((v) => v.code === "inside_break"));
  // onto lunch
  r = await tool("update_task", { task_id: laundry.id, start_at: lunch.start_at });
  assert.equal(r.ok, false);
  assert.ok(r.error.details.violations.some((v) => v.code === "attention_overlap"));
  // a free slot is accepted
  r = await tool("find_available_time_slots", { date: ld, duration_minutes: 60, window: { start: "18:00", end: "21:00" } });
  assert.ok(r.data.slots.length > 0);
  r = await tool("update_task", { task_id: laundry.id, start_at: r.data.slots[0].start, expected_version: laundry.version });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  // stale version is refused
  r = await tool("update_task", { task_id: laundry.id, start_at: `${ld}T19:30`, expected_version: laundry.version });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "conflict");
  // medication titles come from the record
  const lis = all().find((t) => t.linked_id === ids.lisinopril);
  r = await tool("update_task", { task_id: lis.id, title: "Blood pressure pill" });
  assert.equal(r.ok, false);
  // agents may not edit clinical tasks directly
  const ankle = all().find((t) => t.linked_id === ids.ankle && t.start_at.startsWith(day));
  r = await tool("update_task", { task_id: ankle.id, start_at: ankle.start_at.replace(/T\d\d:\d\d/, "T08:45") }, { actor: "agent:scheduling" });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "caregiver_approval_required");
  // but an agent may make a routine non-clinical change that validates
  const groceries = all().find((t) => t.title === "Grocery shopping");
  const slots = await tool("find_available_time_slots", { date: groceries.start_at.slice(0, 10), duration_minutes: 60 }, { actor: "agent:scheduling" });
  const free = slots.data.slots.find((s) => s.start !== groceries.start_at);
  r = await tool("update_task", { task_id: groceries.id, start_at: free.start }, { actor: "agent:scheduling" });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  // monitor agent cannot change the schedule at all
  r = await tool("update_task", { task_id: groceries.id, notes: "x" }, { actor: "agent:monitor" });
  assert.equal(r.error.code, "tool_not_permitted");
});

test("validateSchedule (cross-module contract) reports blocking violations for proposed edits only", async () => {
  const { db, patientId, caregiverId } = await setup();
  const start = nextMonday();
  seedMaya(db, { patientId, caregiverId, start });
  deriveCareRequirements({ db, patientId });
  generateSchedule({ db, patientId, caregiverId, startDate: start, days: 1, nowLocal: `${addDays(start, -1)}T12:00` });
  const ts = tasksOf(db, patientId);
  const unchanged = validateSchedule({ db, patientId, caregiverId, tasks: ts });
  assert.equal(unchanged.ok, true);
  assert.ok(Array.isArray(unchanged.violations));
  const lunch = ts.find((t) => t.title === "Lunch");
  const bath = ts.find((t) => t.title === "Sponge bath");
  const v = validateSchedule({ db, patientId, caregiverId, tasks: [{ id: bath.id, start_at: lunch.start_at }] });
  assert.equal(v.ok, false);
  assert.ok(v.violations.some((x) => x.code === "attention_overlap" && x.severity === "error"));
});
