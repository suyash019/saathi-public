// Item 5: a task can't be marked done more than 30 minutes before it starts (on the app clock, here the
// sample clock), except by a parent who says it was done early. Completing dinner never records the
// 6 PM medicine as given. Clock: Thu 2026-12-03, 4:05 PM.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");
const { createCaregiver } = await import("../../server/security/auth.js");
const { makeContext, executeTool } = await import("../../server/tools/registry.js");

async function family() {
  const mom = await timmy({ role: "parent" });
  const grandmaId = createCaregiver(mom.db, { email: `g-${Math.random().toString(36).slice(2)}@example.com`, name: "Susan Miller", password: "grandma-password-1" });
  mom.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, medication_role, created_at) VALUES (?,?,?,?,?)").run(grandmaId, mom.patientId, "family_caregiver", "assist", new Date().toISOString());
  const ctx = (caregiverId, at) => {
    const c = makeContext({ db: mom.db, caregiverId, patientId: mom.patientId, actor: "caregiver", timezone: "America/New_York" });
    if (at) c.now = () => ({ date: "2026-12-03", time: at, local: `2026-12-03T${at}` });
    return c;
  };
  const task = (like) => mom.db.prepare("SELECT * FROM tasks WHERE patient_id = ? AND title LIKE ? AND start_at LIKE '2026-12-03%'").get(mom.patientId, `${like}%`);
  return { mom, grandmaId, ctx, task };
}

test("at 4:05 Grandma can't mark the 6 PM dinner done; the refusal says when it is", async () => {
  const f = await family();
  const r = await executeTool("complete_task", { task_id: f.task("Dinner").id }, f.ctx(f.grandmaId));
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "not_yet");
  assert.match(r.error.message, /^Not yet: Dinner is at 6:00 PM\./);
  assert.equal(f.task("Dinner").status, "scheduled");
  // Through the app the refusal is a 409 with that message, never a stack trace.
  const http = await f.mom.app.inject({ method: "POST", url: `/api/patients/${f.mom.patientId}/tools/complete_task`, payload: { task_id: f.task("Dinner").id }, headers: { cookie: f.mom.cookie, "x-requested-with": "caregiver-app" } });
  assert.equal(http.statusCode, 409, http.body);
  assert.match(http.json().error.message, /Not yet/);
});

test("at 5:40 (within 30 minutes) Grandma can", async () => {
  const f = await family();
  const r = await executeTool("complete_task", { task_id: f.task("Dinner").id }, f.ctx(f.grandmaId, "17:40"));
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(f.task("Dinner").status, "completed");
});

test("Mom can mark it done early with the early flag, and it's recorded as done early; Grandma can't use the flag", async () => {
  const f = await family();
  const grandma = await executeTool("complete_task", { task_id: f.task("Dinner").id, early: true }, f.ctx(f.grandmaId));
  assert.equal(grandma.ok, false, "the flag is parent-only");
  const r = await executeTool("complete_task", { task_id: f.task("Dinner").id, early: true }, f.ctx(f.mom.caregiverId));
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const dinner = f.task("Dinner");
  assert.equal(dinner.status, "completed");
  assert.match(dinner.status_reason ?? "", /early/i);
});

test("completing dinner never records the 6 PM medicine as given", async () => {
  const f = await family();
  const before = f.task("Baclofen");
  await executeTool("complete_task", { task_id: f.task("Dinner").id }, f.ctx(f.grandmaId, "17:45"));
  const after = f.task("Baclofen");
  assert.equal(after.status, before.status);
  assert.equal(after.status, "scheduled");
  const given = f.mom.db.prepare("SELECT COUNT(*) n FROM medication_events WHERE patient_id = ?").get(f.mom.patientId)?.n ?? 0;
  assert.equal(given, 0, "no dose recorded");
});
