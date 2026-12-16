import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { nextMonday, tasksOf, insertDocRequirement, insertExercise } from "./_fixtures.js";
import { addDays } from "../../server/lib/util.js";
import { deriveCareRequirements, generateSchedule } from "../../server/scheduling/index.js";

test("several documents describing the same recurring item give one requirement, a sensible task count, and conflicts counted once per cluster", async () => {
  const { db, patientId, caregiverId } = await setup();
  const start = nextMonday();
  // The same organizer reminder described by the plan of care, the assignment sheet and the care plan.
  for (let i = 0; i < 3; i++) insertDocRequirement(db, patientId, { category: "household", title: i === 2 ? "Medication reminders (organizer)." : "Medication reminders (organizer)", preferred: { start: "10:50", end: "10:50" }, duration: 10, constraint_type: "flexible" });
  insertDocRequirement(db, patientId, { category: "other", title: "Daily care log", preferred: { start: "21:00", end: "21:00" }, duration: 15, constraint_type: "flexible" });
  insertDocRequirement(db, patientId, { category: "other", title: "Daily care log completed", preferred: { start: "21:00", end: "21:00" }, duration: 15, constraint_type: "flexible" });
  // Same title at two documented times is NOT a duplicate.
  insertDocRequirement(db, patientId, { category: "monitoring", title: "Blood glucose", fixed_time: "07:15", duration: 10, constraint_type: "hard" });
  insertDocRequirement(db, patientId, { category: "monitoring", title: "Blood glucose", fixed_time: "17:45", duration: 10, constraint_type: "hard" });
  // One row per documented time, each saying "twice a day" (R6).
  insertDocRequirement(db, patientId, { category: "personal_care", title: "Dressing assistance", preferred: { start: "07:30", end: "07:30" }, duration: 20, constraint_type: "soft", recurrence: { freq: "daily", times_per_day: 2 } });
  insertDocRequirement(db, patientId, { category: "personal_care", title: "Dressing assistance", preferred: { start: "20:15", end: "20:15" }, duration: 20, constraint_type: "soft", recurrence: { freq: "daily", times_per_day: 2 } });
  insertExercise(db, patientId, { name: "Heel prop", times_per_day: 3 });
  insertExercise(db, patientId, { name: "Heel prop (knee straightening stretch)", times_per_day: 3, duration_minutes: 10 });

  const d = deriveCareRequirements({ db, patientId });
  assert.equal(d.merged_duplicates, 3);
  const active = db.prepare("SELECT title FROM care_requirements WHERE patient_id = ? AND active = 1").all(patientId).map((r) => r.title);
  assert.equal(active.filter((t) => t.startsWith("Medication reminders")).length, 1);
  assert.equal(active.filter((t) => t.startsWith("Daily care log")).length, 1);
  assert.equal(active.filter((t) => t === "Blood glucose").length, 2);
  assert.equal(active.filter((t) => t.startsWith("Home exercise session")).length, 3, "one exercise (deduplicated), 3x/day -> 3 sessions");
  // no meal routine and no meal-anchored medication: no invented meal tasks
  assert.equal(active.filter((t) => ["Breakfast", "Lunch", "Dinner"].includes(t)).length, 0);

  generateSchedule({ db, patientId, caregiverId, startDate: start, days: 7, nowLocal: `${addDays(start, -1)}T12:00` });
  const day = tasksOf(db, patientId).filter((t) => t.start_at.startsWith(start) && t.status !== "cancelled");
  assert.equal(day.filter((t) => t.title.startsWith("Medication reminders")).length, 1);
  assert.equal(day.filter((t) => t.title === "Dressing assistance").length, 2);
  assert.equal(day.filter((t) => t.title.startsWith("Home exercise session")).length, 3);
  assert.ok(day.length <= 10, `${day.length} tasks on one day`);
  assert.equal(deriveCareRequirements({ db, patientId }).merged_duplicates, 0, "idempotent");

  // Five stacked attention tasks are ONE conflict, not ten pairwise ones.
  const r = generateSchedule({ db, patientId, caregiverId, startDate: start, days: 1, nowLocal: `${addDays(start, -1)}T12:00` });
  const before = r.conflicts.length;
  const now = new Date().toISOString();
  for (let i = 0; i < 5; i++)
    db.prepare("INSERT INTO tasks(id, patient_id, caregiver_id, category, title, start_at, duration_minutes, constraint_type, origin, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(`stack-${i}`, patientId, caregiverId, "household", `Chore ${i}`, `${start}T12:00`, 30, "flexible", "manual", now, now);
  const again = generateSchedule({ db, patientId, caregiverId, startDate: start, days: 1, nowLocal: `${addDays(start, -1)}T12:00` });
  const overlaps = again.conflicts.filter((c) => c.code === "attention_overlap" && c.task_ids.some((id) => id.startsWith("stack-")));
  assert.equal(overlaps.length, 1);
  assert.equal(overlaps[0].task_ids.filter((id) => id.startsWith("stack-")).length, 5);
  assert.match(overlaps[0].message, /5 tasks/);
  assert.equal(again.conflicts.length, before + 1);
});

test("a logged routine change (breakfast moves to 09:00) is picked up; documented medication times stay and a warning surfaces", async () => {
  const { db, patientId, caregiverId } = await setup();
  const { insertPreference, insertMedication } = await import("./_fixtures.js");
  const start = nextMonday();
  insertPreference(db, patientId, { item: "Breakfast", time: "07:30" });
  const fixedMed = insertMedication(db, patientId, { name: "Metformin", strength: "500 mg", sig: "08:00 with breakfast", schedules: [{ time: "08:00", anchor: "breakfast", offset: 0 }] });
  const relMed = insertMedication(db, patientId, { name: "Glipizide", strength: "5 mg", sig: "30 minutes before breakfast", schedules: [{ anchor: "breakfast", offset: -30 }] });
  const gen = () => {
    deriveCareRequirements({ db, patientId });
    return generateSchedule({ db, patientId, caregiverId, startDate: start, days: 1, nowLocal: `${addDays(start, -1)}T12:00` });
  };
  gen();
  // caregiver log: "breakfast is now at 9" -> old routine superseded, new one recorded
  db.prepare("UPDATE preferences SET record_status = 'superseded' WHERE patient_id = ? AND item = 'Breakfast'").run(patientId);
  insertPreference(db, patientId, { item: "Breakfast", time: "09:00" });
  gen();
  const ts = tasksOf(db, patientId).filter((t) => t.status !== "cancelled");
  assert.equal(ts.find((t) => t.linked_id === fixedMed).start_at, `${start}T08:00`, "documented clock time never moves");
  const breakfast = ts.find((t) => t.title === "Breakfast");
  assert.ok(breakfast.start_at <= `${start}T08:00`, "breakfast kept with the fixed-time dose");
  assert.ok(JSON.parse(breakfast.warnings_json || "[]").some((w) => w.code === "anchor_outside_preference"));
  const rel = ts.find((t) => t.linked_id === relMed);
  const mins = (s) => Date.parse(`${s}:00Z`) / 60000;
  assert.equal(mins(breakfast.start_at) - mins(rel.start_at), 30, "relative dose keeps its documented relation to breakfast");
});

test("exercises are grouped into sessions with icing as a follow-on step; generating mid-day never stacks leftovers at 'now'", async () => {
  const { db, patientId, caregiverId } = await setup();
  const { insertExercise: ie } = await import("./_fixtures.js");
  const start = nextMonday();
  ie(db, patientId, { name: "Ankle pumps", sets: 1, reps: 20, times_per_day: 3, instructions: "With the morning session, the afternoon session and at bedtime" });
  ie(db, patientId, { name: "Quad sets", sets: 2, reps: 10, hold_seconds: 5, times_per_day: 2, instructions: "Morning and afternoon sessions" });
  ie(db, patientId, { name: "Icing", duration_minutes: 20, instructions: "Ice the knee for 20 minutes after each exercise session and PT visit" });
  for (let i = 0; i < 5; i++) insertDocRequirement(db, patientId, { category: "household", title: `Chore ${i}`, duration: 60, constraint_type: "flexible" });
  deriveCareRequirements({ db, patientId });
  const reqs = db.prepare("SELECT title FROM care_requirements WHERE patient_id = ? AND active = 1 AND category = 'therapy'").all(patientId).map((r) => r.title).sort();
  assert.deepEqual(reqs, ["Home exercise session (afternoon)", "Home exercise session (bedtime)", "Home exercise session (morning)"]);
  generateSchedule({ db, patientId, caregiverId, startDate: start, days: 1, nowLocal: `${addDays(start, -1)}T12:00` });
  const ses = tasksOf(db, patientId).filter((t) => t.title.startsWith("Home exercise session"));
  assert.equal(ses.length, 3);
  const morning = ses.find((t) => t.title.endsWith("(morning)"));
  assert.match(morning.description, /Ankle pumps/);
  assert.match(morning.description, /Quad sets/);
  assert.match(morning.description, /Then: Icing/);
  assert.doesNotMatch(ses.find((t) => t.title.endsWith("(bedtime)")).description, /Quad sets/);

  // Generating late in the day: the remaining flexible chores are not stacked at the current time.
  const today = addDays(start, 1);
  const r = generateSchedule({ db, patientId, caregiverId, startDate: today, days: 1, nowLocal: `${today}T18:40` });
  const todays = tasksOf(db, patientId).filter((t) => t.start_at.startsWith(today) && t.status !== "cancelled");
  const starts = todays.map((t) => t.start_at);
  assert.equal(new Set(starts).size, starts.length, `stacked: ${starts.join(", ")}`);
  assert.ok(todays.every((t) => t.start_at >= `${today}T18:40`));
  assert.ok(r.unplaced.some((u) => u.reason === "no_time_today"));
  assert.equal(r.conflicts.length, 0);
});
