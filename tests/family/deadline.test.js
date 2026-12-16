// Test the real family packet and the same clock used by the hands-off job.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const { default: assert } = await import("node:assert/strict");
const { timmy } = await import("./_timmy.js");
const { nyTime } = await import("../platform/fixtures.js");
const { autoMarkMissed } = await import("../../server/scheduling/auto-missed.js");
const { buildScheduleView, buildDailySummary, findOverdueTasks } = await import("../../server/scheduling/views.js");

const date = "2026-12-03";
const at = (time) => `${date}T${time}`;

async function scenario() {
  const { db, patientId, caregiverId, tool } = await timmy({ role: "parent" });
  const params = { db, patientId, caregiverId };
  const { id } = db.prepare("SELECT id FROM tasks WHERE patient_id = ? AND title LIKE 'Call Maple%' AND start_at LIKE ?").get(patientId, `${date}%`);
  return {
    id, tool,
    tick: (time) => autoMarkMissed({ db, now: nyTime(at(time)) }).some(t => t.id === id),
    task: (time) => buildScheduleView({ ...params, start: date, end: date, nowLocal: at(time) }).tasks.find(t => t.id === id),
    concern: (time) => buildDailySummary({ ...params, date, nowLocal: at(time) }).concerns.find(c => c.kind === "overdue" && c.task_ids.includes(id)),
    reminder: (time) => findOverdueTasks({ ...params, nowLocal: at(time) }).find(t => t.id === id),
  };
}

test("the pharmacy call stays open through its documented window, then expires once", async () => {
  const s = await scenario();
  for (const time of ["16:05", "17:19", "17:20", "17:21", "17:30"]) {
    assert.equal(s.tick(time), false, time);
    const task = s.task(time);
    assert.equal(task.status, "scheduled", time);
    assert.equal(task.overdue, false, time);
    assert.equal(task.deadline_at, at("17:30"));
    assert.equal(task.deadline_tight, time > "17:20", time);
    assert.equal(s.reminder(time), undefined);
    assert.equal(s.concern(time), undefined);
  }
  const shift = (await s.tool("get_shift", { date })).data;
  assert.equal(shift.deadlines.find(d => d.id === s.id).by, at("17:30"));
  assert.ok(!shift.needs_you.not_done.some(t => t.id === s.id));
  const summary = (await s.tool("get_shift_summary", { date })).data;
  assert.match(summary.text, /Pharmacy[^\n]*by 5:30 PM/);
  assert.doesNotMatch(summary.text, /Pharmacy[^\n]*3:30 PM/);
  assert.equal(s.task("17:31").overdue, true);
  assert.equal(s.reminder("17:31").overdue_minutes, 1);
  assert.match(s.concern("17:31").message, /17:30/);
  assert.equal(s.tick("17:31"), true);
  assert.equal(s.tick("17:32"), false);
  assert.equal(s.task("17:32").status, "missed");
});

test("a check-off within the window removes the deadline from open work", async () => {
  const s = await scenario();
  assert.equal(s.tick("16:05"), false);
  const result = await s.tool("complete_task", { task_id: s.id });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(s.tick("17:31"), false);
  assert.equal(s.task("17:31").status, "completed");
  assert.equal(s.task("17:31").deadline_tight, false);
  assert.ok(!(await s.tool("get_shift", { date })).data.deadlines.some(d => d.id === s.id));
  const recap = (await s.tool("get_shift_summary", { date })).data;
  assert.ok(recap.done.some(t => t.id === s.id));
  assert.ok(!recap.still_open.some(line => line.includes("Pharmacy")));
});
