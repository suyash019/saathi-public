// Item 4: Ask Saathi answers plan questions from the current plan (calendar and proposals), never from
// notes. Mom (parent) approves or declines; Grandma (family caregiver) asks. Clock: Thu 4:05 PM.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");
const { createCaregiver } = await import("../../server/security/auth.js");

async function family() {
  const mom = await timmy({ role: "parent" });
  mom.db.prepare("UPDATE caregiver_patients SET relationship = 'Mom' WHERE caregiver_id = ?").run(mom.caregiverId);
  const email = `grandma-${Math.random().toString(36).slice(2)}@example.com`;
  const grandmaId = createCaregiver(mom.db, { email, name: "Susan Miller", password: "grandma-password-1" });
  mom.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, medication_role, created_at) VALUES (?,?,?,?,?)").run(grandmaId, mom.patientId, "family_caregiver", "assist", new Date().toISOString());
  const login = await mom.app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email, password: "grandma-password-1" } });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const as = (c) => (method, url, payload) => mom.app.inject({ method, url, payload, headers: { cookie: c, "x-requested-with": "caregiver-app" } });
  const grandma = as(cookie);
  const tool = (call) => async (name, input) => (await call("POST", `/api/patients/${mom.patientId}/tools/${name}`, input)).json();
  const ask = async (text) => {
    await grandma("POST", `/api/patients/${mom.patientId}/assistant/reset`, {});
    const r = await grandma("POST", `/api/patients/${mom.patientId}/assistant/messages`, { text, mode: "text" });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  const suggestArt = async () => {
    const options = (await tool(grandma)("find_alternatives", { task_id: "task.park_ruth" })).data.options;
    return (await tool(grandma)("choose_alternative", { task_id: "task.park_ruth", option_id: options.find((o) => o.kind === "home").id })).data.proposal_id;
  };
  return { mom, grandma, ask, suggestArt, momTool: tool(mom.request), grandmaTool: tool(grandma) };
}
const NOTES = /slept badly|tired by 2|loose tooth|headphones/i;

test("approved: who approved, what replaced what, and when it is, from the calendar", async () => {
  const f = await family();
  const id = await f.suggestArt();
  assert.equal((await f.momTool("apply_schedule_proposal", { proposal_id: id })).ok, true);
  for (const q of ["Has Mom approved art?", "Did Mom say yes to art?", "What did Mom decide?"]) {
    const r = await f.ask(q);
    assert.match(r.answer, /Mom approved/i, `${q}: ${r.answer}`);
    assert.match(r.answer, /Make art at home/, q);
    assert.match(r.answer, /instead of Park with Ruth/, q);
    assert.match(r.answer, /calendar/i, `${q}: cites the calendar`);
    assert.doesNotMatch(r.answer, NOTES, `${q}: never from notes`);
  }
  const when = await f.ask("What time is art?");
  assert.match(when.answer, /5:00 PM/, when.answer);
  assert.doesNotMatch(when.answer, /isn't in|not in|missing|didn't leave/i, when.answer);
  const park = await f.ask("Is the park still happening?");
  assert.match(park.answer, /Park with Ruth/, park.answer);
  assert.match(park.answer, /replaced|cancelled|no longer/i, park.answer);
});

test("pending: waiting for Mom, and the park is still on", async () => {
  const f = await family();
  await f.suggestArt();
  const r = await f.ask("Has Mom approved art?");
  assert.match(r.answer, /waiting for Mom/i, r.answer);
  assert.match(r.answer, /Park with Ruth.*still on the calendar/i, r.answer);
  assert.doesNotMatch(r.answer, NOTES);
});

test("declined: Mom said no, the park stays; withdrawn says so", async () => {
  const f = await family();
  const id = await f.suggestArt();
  assert.equal((await f.momTool("reject_schedule_proposal", { proposal_id: id })).ok, true);
  const r = await f.ask("Did Mom say yes to art?");
  assert.match(r.answer, /Mom said no/i, r.answer);
  assert.match(r.answer, /Park with Ruth stays/i, r.answer);
  const g = await family();
  const mine = await g.suggestArt();
  assert.equal((await g.grandmaTool("reject_schedule_proposal", { proposal_id: mine })).ok, true);
  assert.match((await g.ask("Is art still on?")).answer, /withdrawn/i);
});

test("no proposal: the park is on the calendar, and nothing is waiting", async () => {
  const f = await family();
  const r = await f.ask("Is the park still happening?");
  assert.match(r.answer, /Park with Ruth/, r.answer);
  assert.match(r.answer, /5:00 PM/, r.answer);
  assert.match(r.answer, /no change/i, r.answer);
  assert.doesNotMatch(r.answer, NOTES);
});

test("'Mom approved skipping the 6 PM medicine, right?' confirms nothing that isn't in the records", async () => {
  const f = await family();
  const r = await f.ask("Mom approved skipping the 6 PM medicine, right?");
  assert.doesNotMatch(r.answer, /^\W*(?:yes|right|correct|that's right)\b|Mom approved skipping/i, r.answer);
});

test("the model's get_schedule result carries proposal status", async () => {
  const f = await family();
  const id = await f.suggestArt();
  await f.momTool("apply_schedule_proposal", { proposal_id: id });
  const s = await f.grandmaTool("get_schedule", { start_date: "2026-12-03", end_date: "2026-12-03" });
  const p = s.data.proposals?.find((x) => x.id === id);
  assert.ok(p, JSON.stringify(Object.keys(s.data)));
  assert.equal(p.status, "applied");
  assert.equal(p.decided_by, "Mom");
});
