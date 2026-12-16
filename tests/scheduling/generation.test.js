import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { seedMaya, nextMonday, tasksOf, insertMedication } from "./_fixtures.js";
import { addDays, newId, nowIso } from "../../server/lib/util.js";
import { deriveCareRequirements, generateSchedule, getScheduleRange } from "../../server/scheduling/index.js";

async function maya() {
  const s = await setup();
  const start = nextMonday();
  const ids = seedMaya(s.db, { patientId: s.patientId, caregiverId: s.caregiverId, start });
  const nowLocal = `${addDays(start, -2)}T12:00`;
  const gen = (extra = {}) => {
    deriveCareRequirements({ db: s.db, patientId: s.patientId, today: addDays(start, -2) });
    return generateSchedule({ db: s.db, patientId: s.patientId, caregiverId: s.caregiverId, startDate: start, days: 7, nowLocal, ...extra });
  };
  const byLinked = (id) => tasksOf(s.db, s.patientId).filter((t) => t.linked_id === id && t.status !== "cancelled");
  const byReqTitle = (title) => tasksOf(s.db, s.patientId).filter((t) => t.title === title && t.status !== "cancelled");
  return { ...s, start, ids, gen, byLinked, byReqTitle, nowLocal };
}

test("weekly schedule generation covers every documented occurrence and is idempotent", async () => {
  const { db, patientId, start, ids, gen, byLinked, byReqTitle } = await maya();
  const first = gen();
  assert.ok(first.created > 100, `created ${first.created}`);
  assert.equal(byLinked(ids.lisinopril).length, 7);
  assert.equal(byReqTitle("Breakfast").length, 7);
  assert.equal(byReqTitle("Blood glucose check").length, 7);
  // exercises are grouped into sessions: ankle pumps 3x/day and heel slides 2x/day -> 3 sessions/day
  const sessions = byReqTitle("Home exercise session (first)").concat(byReqTitle("Home exercise session (second)"), byReqTitle("Home exercise session (third)"));
  assert.equal(sessions.length, 21, "3 sessions a day for 7 days");
  assert.equal(sessions.filter((t) => /Ankle pumps/.test(t.description)).length, 21);
  assert.equal(sessions.filter((t) => /Heel slides/.test(t.description)).length, 14);
  assert.equal(byLinked(ids.heel).length, 0, "no separate per-exercise tasks");
  assert.equal(byLinked(ids.ptMon).length, 1);
  assert.equal(byLinked(ids.lab).length, 1);
  assert.equal(byReqTitle("Caregiver break").length, 7);
  assert.equal(byReqTitle("Laundry").length, 2, "documented Tue/Fri");
  assert.deepEqual(byReqTitle("Laundry").map((t) => new Date(`${t.start_at.slice(0, 10)}T00:00Z`).getUTCDay()).sort(), [2, 5]);
  assert.equal(byReqTitle("Grocery shopping").length, 1, "weekly without documented day: one per week");
  // the second run creates nothing, moves nothing
  const before = tasksOf(db, patientId);
  const second = gen();
  assert.equal(second.created, 0);
  assert.equal(second.updated, 0);
  assert.deepEqual(tasksOf(db, patientId).map((t) => [t.id, t.start_at, t.status]), before.map((t) => [t.id, t.start_at, t.status]));
  // weekly snapshot
  const snap = db.prepare("SELECT * FROM schedule_snapshots WHERE patient_id = ? AND week_start = ?").get(patientId, start);
  assert.ok(snap && snap.task_count === before.filter((t) => t.status !== "cancelled").length);
  // range read
  assert.equal(getScheduleRange({ db, patientId, start, end: start }).length, before.filter((t) => t.start_at.startsWith(start)).length);
});

test("documented medication times are enforced and never moved", async () => {
  const { db, patientId, caregiverId, start, ids, gen, byLinked, tool } = await maya();
  gen();
  for (const t of byLinked(ids.lisinopril)) {
    assert.equal(t.start_at.slice(11), "08:00");
    assert.equal(t.constraint_type, "hard");
    assert.equal(t.fixed_start, t.start_at);
  }
  // A conflicting manual task does not move the documented dose on regeneration.
  const now = nowIso();
  db.prepare(
    "INSERT INTO tasks(id, patient_id, caregiver_id, category, title, start_at, duration_minutes, constraint_type, origin, edited_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(newId(), patientId, caregiverId, "household", "Window cleaner visit", `${start}T07:55`, 30, "flexible", "manual", now, now, now);
  const r = gen();
  assert.equal(byLinked(ids.lisinopril)[0].start_at, `${start}T08:00`);
  assert.ok(r.conflicts.some((c) => c.code === "attention_overlap" && /Lisinopril/.test(c.message)));
  // Moving it is refused; changing its duration is allowed.
  const dose = byLinked(ids.lisinopril)[1];
  const move = await tool("update_task", { task_id: dose.id, start_at: dose.start_at.replace("08:00", "09:30") });
  assert.equal(move.ok, false);
  assert.equal(move.error.code, "hard_task");
  const resize = await tool("update_task", { task_id: dose.id, duration_minutes: 10 });
  assert.equal(resize.ok, true, JSON.stringify(resize.error));
  assert.equal(byLinked(ids.lisinopril)[1].start_at, dose.start_at);
});

test("meal-anchored medications follow the documented anchor and moving the meal is refused", async () => {
  const { db, patientId, ids, gen, byLinked, byReqTitle, tool } = await maya();
  gen();
  const breakfasts = byReqTitle("Breakfast");
  for (const b of breakfasts) {
    const day = b.start_at.slice(0, 10);
    const glip = byLinked(ids.glipizide).find((t) => t.start_at.startsWith(day));
    const met = byLinked(ids.metformin).find((t) => t.start_at.startsWith(day) && t.start_at < `${day}T12:00`);
    const mins = (s) => Date.parse(`${s}:00Z`) / 60000;
    assert.equal(mins(b.start_at) - mins(glip.start_at), 30, "30 min before breakfast");
    assert.ok(mins(met.start_at) >= mins(b.start_at) && mins(met.start_at) < mins(b.start_at) + b.duration_minutes, "with breakfast");
    const dep = JSON.parse(glip.dependencies_json)[0];
    assert.equal(dep.mode, "offset");
    assert.equal(dep.offset_minutes, -30);
    assert.equal(dep.requirement_id, b.requirement_id);
  }
  const r = await tool("update_task", { task_id: breakfasts[2].id, start_at: breakfasts[2].start_at.replace("07:30", "09:45") });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "schedule_violation");
  assert.ok(r.error.details.violations.some((v) => v.code === "dependency_violation"));
  assert.equal(tasksOf(db, patientId).find((t) => t.id === breakfasts[2].id).start_at, breakfasts[2].start_at);
});

test("PRN medications are never scheduled and undocumented timing creates no tasks but a visible warning", async () => {
  const { ids, gen, byLinked, tool, start } = await maya();
  gen();
  assert.equal(byLinked(ids.acetaminophen).length, 0);
  assert.equal(byLinked(ids.vitaminD).length, 0);
  const view = await tool("get_schedule", { start_date: start, end_date: addDays(start, 1) });
  assert.equal(view.ok, true);
  assert.ok(view.data.warnings.some((w) => w.code === "timing_not_documented" && /Vitamin D3/.test(w.message)));
  assert.ok(view.data.as_needed.some((r) => /Acetaminophen/.test(r.title)));
  const reqs = await tool("get_recurring_care_requirements", {});
  const prn = reqs.data.requirements.find((r) => r.linked_id === ids.acetaminophen);
  assert.equal(prn.constraint_type, "as_needed");
  assert.equal(reqs.data.requirements.find((r) => r.linked_id === ids.vitaminD).timing_status, "not_documented");
});

test("ended courses stop and discontinued medications cancel their future tasks", async () => {
  const { db, start, ids, gen, byLinked } = await maya();
  gen();
  const aspirin = byLinked(ids.aspirin);
  assert.equal(aspirin.length, 4, "course ends on day 4");
  assert.ok(aspirin.every((t) => t.start_at <= `${addDays(start, 3)}T23:59`));
  db.prepare("UPDATE medications SET discontinued_date = ? WHERE id = ?").run(addDays(start, 2), ids.lisinopril);
  const r = gen();
  assert.ok(r.cancelled >= 5);
  const active = byLinked(ids.lisinopril);
  assert.deepEqual(active.map((t) => t.start_at.slice(0, 10)), [start, addDays(start, 1)]);
});

test("conflict and needs_review medications produce blocked tasks: clarify before giving", async () => {
  const { ids, gen, byLinked, tool } = await maya();
  gen();
  for (const id of [ids.gabapentin, ids.docusate]) {
    const ts = byLinked(id);
    assert.equal(ts.length, 7);
    assert.ok(ts.every((t) => t.status === "blocked" && /clarify before giving/i.test(t.status_reason)));
  }
  const r = await tool("complete_task", { task_id: byLinked(ids.gabapentin)[0].id });
  assert.equal(r.ok, false);
});

test("appointment prep adds visible warnings to the day's meals and medications without moving or skipping them", async () => {
  const { start, ids, gen, byLinked, byReqTitle } = await maya();
  gen();
  const labDay = addDays(start, 1);
  const glip = byLinked(ids.glipizide);
  const onLab = glip.find((t) => t.start_at.startsWith(labDay));
  const other = glip.find((t) => t.start_at.startsWith(addDays(start, 2)));
  assert.equal(onLab.start_at.slice(11), other.start_at.slice(11), "medication time unchanged on the lab day");
  assert.equal(onLab.status, "scheduled");
  assert.ok(JSON.parse(onLab.warnings_json).some((w) => w.code === "appointment_prep"));
  const breakfast = byReqTitle("Breakfast").find((t) => t.start_at.startsWith(labDay));
  assert.equal(breakfast.status, "scheduled");
  assert.ok(JSON.parse(breakfast.warnings_json).some((w) => w.code === "appointment_prep"));
  const lab = byLinked(ids.lab)[0];
  const w = JSON.parse(lab.warnings_json).find((x) => x.code === "appointment_prep");
  assert.ok(w.affected_task_ids.includes(onLab.id));
});

test("breaks are protected: ordinary tasks are never placed in them; documented doses in a break raise a warning", async () => {
  const { db, patientId, start, gen } = await maya();
  insertMedication(db, patientId, { name: "Calcium", strength: "600 mg", sig: "Take at 2 PM", schedules: [{ time: "14:00" }] });
  const r = gen();
  const mins = (s) => Date.parse(`${s}:00Z`) / 60000;
  for (let i = 0; i < 7; i++) {
    const day = addDays(start, i);
    const b0 = mins(`${day}T13:30`);
    const b1 = mins(`${day}T14:30`);
    for (const t of tasksOf(db, patientId).filter((x) => x.start_at.startsWith(day) && x.requires_attention && x.constraint_type !== "hard")) {
      const s = mins(t.start_at);
      assert.ok(s + t.duration_minutes <= b0 || s >= b1, `${t.title} at ${t.start_at} is inside the break`);
    }
  }
  const calcium = tasksOf(db, patientId).filter((t) => t.title.startsWith("Calcium"));
  assert.ok(calcium.every((t) => t.start_at.endsWith("14:00")));
  assert.ok(r.warnings.some((w) => w.code === "inside_break" && /Calcium/.test(w.message)));
});

test("completed and caregiver-edited tasks are never moved by regeneration", async () => {
  const { db, patientId, start, gen, byReqTitle, tool } = await maya();
  gen();
  const bath = byReqTitle("Sponge bath").find((t) => t.start_at.startsWith(addDays(start, 2)));
  const free = (await tool("find_available_time_slots", { date: addDays(start, 2), duration_minutes: 30, window: { start: "10:30", end: "13:30" } })).data.slots[0].start;
  const moved = await tool("update_task", { task_id: bath.id, start_at: free });
  assert.equal(moved.ok, true, JSON.stringify(moved.error));
  const laundry = byReqTitle("Laundry")[0];
  // A future task: done early on purpose (item 5 allows that for someone who can approve).
  assert.equal((await tool("complete_task", { task_id: laundry.id, early: true })).ok, true);
  db.prepare("UPDATE care_requirements SET preferred_window_json = ? WHERE title = 'Sponge bath'").run(JSON.stringify({ start: "15:00", end: "15:00" }));
  gen();
  const after = tasksOf(db, patientId);
  assert.equal(after.find((t) => t.id === bath.id).start_at, free);
  assert.equal(after.find((t) => t.id === laundry.id).status, "completed");
  assert.equal(after.find((t) => t.id === laundry.id).start_at, laundry.start_at);
  // other (unedited) sponge baths followed the new preferred time
  assert.ok(byReqTitle("Sponge bath").filter((t) => t.id !== bath.id).every((t) => t.start_at.slice(11) >= "14:30"));
});

test("the generate_weekly_schedule tool derives requirements and generates through validated code", async () => {
  const { db, patientId, caregiverId, tool } = await setup();
  const start = nextMonday();
  seedMaya(db, { patientId, caregiverId, start });
  const r = await tool("generate_weekly_schedule", { start_date: start });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.ok(r.data.created > 100);
  const again = await tool("generate_weekly_schedule", { start_date: start });
  assert.equal(again.data.created, 0);
  const dup = db.prepare("SELECT requirement_id, occurrence_key, COUNT(*) n FROM tasks WHERE patient_id = ? AND requirement_id IS NOT NULL GROUP BY 1, 2 HAVING n > 1").all(patientId);
  assert.equal(dup.length, 0);
});
