// Flow 2: who can change the plan. Grandma (family_caregiver) proposes; only a parent (schedule.approve)
// approves, on every path: the app's tool route, a direct tool call and the model's tools. Clinical and
// fixed-time tasks can only be skipped or resized by a parent. Two signed-in adults on one fictional
// child (Timmy); delegation is not built yet, so Grandma never approves. Clock: Thu 2026-12-03, 4:05 PM.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");
const { createCaregiver } = await import("../../server/security/auth.js");
const { makeContext, executeTool } = await import("../../server/tools/registry.js");

const DAY = "2026-12-03";

/** Mom (parent, the fixture's signed-in caregiver) and Grandma (family_caregiver, her own sign-in). */
async function family() {
  const mom = await timmy({ role: "parent" });
  const email = `grandma-${Math.random().toString(36).slice(2)}@example.com`;
  const grandmaId = createCaregiver(mom.db, { email, name: "Susan Miller", password: "grandma-password-1" });
  mom.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, medication_role, created_at) VALUES (?,?,?,?,?)").run(grandmaId, mom.patientId, "family_caregiver", "assist", new Date().toISOString());
  const login = await mom.app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email, password: "grandma-password-1" } });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const api = (who) => (name, input) =>
    (who === "mom" ? mom.request : (m, url, payload) => mom.app.inject({ method: m, url, payload, headers: { cookie, "x-requested-with": "caregiver-app" } }))("POST", `/api/patients/${mom.patientId}/tools/${name}`, input);
  const direct = (caregiverId, actor = "caregiver") => (name, input) => executeTool(name, input, makeContext({ db: mom.db, caregiverId, patientId: mom.patientId, actor, timezone: "America/New_York" }));
  const task = (like) => mom.db.prepare("SELECT * FROM tasks WHERE patient_id = ? AND title LIKE ? AND start_at LIKE ?").get(mom.patientId, `${like}%`, `${DAY}%`);
  const count = (sql, ...p) => mom.db.prepare(sql).get(...p).n;
  const snapshot = () => mom.db.prepare("SELECT id, status, start_at, duration_minutes, version FROM tasks WHERE patient_id = ? ORDER BY id").all(mom.patientId).map((r) => Object.values(r).join("|")).join("\n");
  const homeOption = async () => (await direct(grandmaId)("find_alternatives", { task_id: "task.park_ruth" })).data.options.find((o) => o.kind === "home");
  return { mom, grandmaId, grandma: api("grandma"), momApi: api("mom"), direct, task, count, snapshot, homeOption };
}
const pending = (f) => f.count("SELECT COUNT(*) n FROM schedule_proposals WHERE patient_id = ? AND status = 'pending'", f.mom.patientId);

test("Grandma suggests art; she can't approve it through the app, a direct tool call or the model's tools; Mom can, once", async () => {
  const f = await family();
  const art = await f.homeOption();
  const pick = await f.grandma("choose_alternative", { task_id: "task.park_ruth", option_id: art.id, chosen_by: "person" });
  assert.equal(pick.statusCode, 200, pick.body);
  const id = pick.json().data.proposal_id;
  assert.equal(pending(f), 1, "exactly one pending proposal");
  assert.equal(f.task("Park with Ruth").status, "scheduled", "park stays until a parent approves");

  const viaApp = await f.grandma("apply_schedule_proposal", { proposal_id: id });
  assert.equal(viaApp.statusCode, 403, viaApp.body);
  for (const actor of ["caregiver", "agent:assistant", "agent:scheduling"]) {
    const r = await f.direct(f.grandmaId, actor)("apply_schedule_proposal", { proposal_id: id });
    assert.equal(r.ok, false, `${actor} applied it`);
  }
  assert.equal(f.task("Park with Ruth").status, "scheduled");
  assert.equal(f.mom.db.prepare("SELECT status FROM schedule_proposals WHERE id = ?").get(id).status, "pending");

  const approved = await f.momApi("apply_schedule_proposal", { proposal_id: id });
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal(f.task("Park with Ruth").status, "cancelled");
  const artCount = () => f.count("SELECT COUNT(*) n FROM tasks WHERE patient_id = ? AND title = ? AND status = 'scheduled'", f.mom.patientId, art.title);
  assert.equal(artCount(), 1, "art replaces park");
  const again = await f.momApi("apply_schedule_proposal", { proposal_id: id });
  assert.notEqual(again.statusCode, 200, "a repeated approval is refused");
  assert.equal(artCount(), 1, "and writes nothing");

  // Mom and Grandma see the same day.
  const view = async (call) => (await call("get_schedule", { start_date: DAY, end_date: DAY })).json().data.tasks.map((t) => `${t.title}|${t.status}`).sort().join("\n");
  assert.equal(await view(f.grandma), await view(f.momApi));
});

test("Neither (no choice) changes nothing", async () => {
  const f = await family();
  const before = f.snapshot();
  await f.homeOption(); // the choices were shown; nobody picked
  assert.equal(pending(f), 0);
  assert.equal(f.snapshot(), before);
  assert.equal(f.task("Park with Ruth").status, "scheduled");
});

test("rejected, withdrawn and stale proposals never write; Grandma can withdraw only her own", async () => {
  const f = await family();
  const art = await f.homeOption();
  const propose = async (call) => (await call("choose_alternative", { task_id: "task.park_ruth", option_id: art.id })).json().data.proposal_id;
  const status = (id) => f.mom.db.prepare("SELECT status FROM schedule_proposals WHERE id = ?").get(id).status;

  const withdrawn = await propose(f.grandma);
  assert.equal((await f.grandma("reject_schedule_proposal", { proposal_id: withdrawn, reason: "Changed my mind" })).statusCode, 200);
  assert.equal(status(withdrawn), "rejected");
  assert.notEqual((await f.momApi("apply_schedule_proposal", { proposal_id: withdrawn })).statusCode, 200);

  const rejected = await propose(f.grandma);
  assert.equal((await f.momApi("reject_schedule_proposal", { proposal_id: rejected })).statusCode, 200);
  assert.notEqual((await f.momApi("apply_schedule_proposal", { proposal_id: rejected })).statusCode, 200);

  const moms = await propose(f.momApi);
  { const r = await f.grandma("reject_schedule_proposal", { proposal_id: moms }); assert.equal(r.statusCode, 403, r.body); }
  assert.equal(status(moms), "pending");

  // Stale: park changed after the suggestion, so approval expires it.
  const park = f.task("Park with Ruth");
  assert.equal((await f.momApi("update_task", { task_id: park.id, notes: "Bring the blue headphones" })).statusCode, 200);
  assert.notEqual((await f.momApi("apply_schedule_proposal", { proposal_id: moms })).statusCode, 200);
  assert.equal(status(moms), "expired");
  assert.equal(f.task("Park with Ruth").status, "scheduled", "nothing was written");
  assert.equal(f.count("SELECT COUNT(*) n FROM tasks WHERE patient_id = ? AND title = ?", f.mom.patientId, art.title), 0);
});

test("only a parent can skip or resize therapy, medication, appointment or fixed-time tasks; Grandma can still skip the park", async () => {
  const f = await family();
  // As PT tasks are generated elsewhere: clinical and skippable.
  f.mom.db.prepare("UPDATE tasks SET category = 'therapy' WHERE patient_id = ? AND title LIKE 'Leg stretches%'").run(f.mom.patientId);
  f.mom.db.prepare("UPDATE tasks SET can_skip = 1 WHERE patient_id = ? AND title LIKE 'Speech therapy%'").run(f.mom.patientId);
  const therapy = f.task("Leg stretches");
  const fixed = f.task("Speech therapy");
  for (const t of [therapy, fixed]) {
    const r = await f.grandma("skip_task", { task_id: t.id, reason: "He's tired" });
    assert.equal(r.statusCode, 403, `${t.title}: ${r.body}`);
    assert.equal(f.task(t.title.slice(0, 12)).status, "scheduled");
  }
  const meds = await f.grandma("skip_task", { task_id: f.task("Baclofen").id });
  assert.notEqual(meds.statusCode, 200, "medication is never skipped here");

  // Even someone given schedule.write without schedule.approve can't resize these.
  f.mom.db.prepare("UPDATE caregiver_patients SET permissions_json = ? WHERE caregiver_id = ? AND patient_id = ?").run(JSON.stringify(["schedule.read", "schedule.write", "schedule.propose", "tasks.complete"]), f.grandmaId, f.mom.patientId);
  for (const t of [therapy, fixed]) {
    const r = await f.grandma("update_task", { task_id: t.id, duration_minutes: t.duration_minutes + 10 });
    assert.equal(r.statusCode, 403, `${t.title}: ${r.body}`);
  }
  const bath = f.task("Bath");
  const resized = await f.grandma("update_task", { task_id: bath.id, duration_minutes: bath.duration_minutes + 5 });
  assert.equal(resized.statusCode, 200, `a routine task can still be resized: ${resized.body}`);
  f.mom.db.prepare("UPDATE caregiver_patients SET permissions_json = NULL WHERE caregiver_id = ? AND patient_id = ?").run(f.grandmaId, f.mom.patientId);

  const park = f.task("Park with Ruth");
  const skip = await f.grandma("skip_task", { task_id: park.id, reason: "Ruth couldn't come" });
  assert.equal(skip.statusCode, 200, skip.body);
  assert.equal(skip.json().data.proposal.status, "pending");
  assert.equal(f.mom.db.prepare("SELECT status FROM tasks WHERE id=?").get(park.id).status, "scheduled");
  const approve = await f.momApi("apply_schedule_proposal", { proposal_id: skip.json().data.proposal_id });
  assert.equal(approve.statusCode, 200, approve.body);
  assert.equal(f.mom.db.prepare("SELECT status FROM tasks WHERE id=?").get(park.id).status, "skipped");
  assert.equal((await f.momApi("skip_task", { task_id: therapy.id, reason: "Rest day" })).statusCode, 200, "Mom can skip therapy");
});

test("Grandma's default role proposes but can't write the schedule directly", async () => {
  const f = await family();
  const snack = f.task("Snack");
  assert.equal((await f.grandma("update_task", { task_id: snack.id, start_at: `${DAY}T15:50` })).statusCode, 403);
  assert.equal((await f.grandma("create_task", { title: "Extra walk", category: "recreation", start_at: `${DAY}T19:00`, duration_minutes: 20 })).statusCode, 403);
  assert.equal(f.task("Snack").start_at, snack.start_at);
});

test("a fresh visit starts with park, and nothing pending or approved from another visit", async () => {
  const first = await family();
  const art = await first.homeOption();
  const id = (await first.grandma("choose_alternative", { task_id: "task.park_ruth", option_id: art.id })).json().data.proposal_id;
  await first.momApi("apply_schedule_proposal", { proposal_id: id });
  const fresh = await family();
  assert.equal(fresh.task("Park with Ruth").status, "scheduled");
  assert.equal(pending(fresh), 0);
  assert.equal(fresh.count("SELECT COUNT(*) n FROM tasks WHERE patient_id = ? AND title = ?", fresh.mom.patientId, art.title), 0);
});
