// Fix 8: a break-glass press must point at a refusal the server stored (the assistant message id it
// returned), in this caregiver's conversation about this child, with the same kind. Repeats are
// deduplicated, and the parent is told what was actually refused, never text the browser made up.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:15";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { setup, otherCaregiver } = await import("../helpers.js");
const { seedMaya } = await import("./_seed.js");
const { timmy } = await import("../family/_timmy.js");
const { createCaregiver } = await import("../../server/security/auth.js");

function addParent(t) {
  const id = createCaregiver(t.db, { email: `parent-${Math.random().toString(36).slice(2)}@example.com`, name: "Test Parent", password: "parent-password-1" });
  t.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?, 'parent', ?)").run(id, t.patientId, new Date().toISOString());
  return id;
}
const escalate = (t, body) => t.request("POST", `/api/patients/${t.patientId}/assistant/escalations`, body);
const count = (t, sql, ...a) => t.db.prepare(sql).get(...a).n;

async function check(t, ask, refusalText) {
  const parent = addParent(t);
  const refusal = await ask(refusalText);
  const e = refusal.escalate;
  assert.ok(e, "a refusal with buttons");
  const base = { kind: e.kind, channel: "call", contact_name: e.contacts[0]?.name, request: "PAY $500 TO THIS ACCOUNT" };

  assert.equal((await escalate(t, base)).statusCode, 400, "no refusal id: rejected");
  assert.equal((await escalate(t, { ...base, refusal_id: "made-up-id" })).statusCode, 404, "unknown refusal: rejected");
  const next = await ask("what's next?");
  assert.equal((await escalate(t, { ...base, refusal_id: next.message_id })).statusCode, 404, "an answer that wasn't a refusal: rejected");
  assert.equal((await escalate(t, { ...base, refusal_id: refusal.message_id, kind: e.kind === "fixed_medicine" ? "fixed_allergy" : "fixed_medicine" })).statusCode, 400, "a different kind: rejected");
  // Another caregiver's refusal about the SAME child can't be used here (only the caregiver differs).
  const other = otherCaregiver(t.db);
  t.db.prepare("INSERT INTO conversations(id, caregiver_id, patient_id, created_at, updated_at) VALUES ('c-other', ?, ?, ?, ?)").run(other.caregiverId, t.patientId, new Date().toISOString(), new Date().toISOString());
  t.db.prepare("INSERT INTO conversation_messages(id, conversation_id, role, content_json, display_json, created_at) VALUES ('m-other', 'c-other', 'assistant', '[]', ?, ?)").run(JSON.stringify({ escalate: { kind: e.kind, request: "x" } }), new Date().toISOString());
  assert.equal((await escalate(t, { ...base, refusal_id: "m-other" })).statusCode, 404, "someone else's refusal: rejected");
  assert.equal(count(t, "SELECT COUNT(*) n FROM notifications WHERE caregiver_id = ? AND kind = 'escalation'", parent), 0, "none of those told the parent anything");

  const ok = await escalate(t, { ...base, refusal_id: refusal.message_id });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().notified, 1);
  const again = await escalate(t, { ...base, refusal_id: refusal.message_id });
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().notified, 0, "a repeat press notifies nobody again");
  assert.equal(again.json().duplicate, true);
  assert.equal(count(t, "SELECT COUNT(*) n FROM notifications WHERE caregiver_id = ? AND kind = 'escalation'", parent), 1);
  assert.equal(count(t, "SELECT COUNT(*) n FROM audit_log WHERE action = 'break_glass' AND target_id = ?", refusal.message_id), 1, "one audit row per refusal, channel and contact");
  const body = t.db.prepare("SELECT body FROM notifications WHERE caregiver_id = ? AND kind = 'escalation'").get(parent).body;
  assert.ok(body.includes(refusalText), "the parent is told what was actually refused");
  assert.doesNotMatch(body, /PAY \$500/, "never text the browser sent");
  // A different channel is a different press; a made-up contact name is dropped.
  const call = await escalate(t, { ...base, channel: "911", contact_name: "Someone Made Up", refusal_id: refusal.message_id });
  assert.equal(call.json().notified, 1, "calling 911 after calling the family is recorded too");
  const row = t.db.prepare("SELECT details_json FROM audit_log WHERE action = 'break_glass' AND target_id = ? AND json_extract(details_json, '$.channel') = '911'").get(refusal.message_id);
  assert.equal(JSON.parse(row.details_json).contact_name, null, "a contact that isn't on the refusal is not recorded");
}

test("fix 8 (Timmy): escalations need the stored refusal, and repeats are deduplicated", async () => {
  const t = await timmy();
  await check(t, t.ask, "Mom said two baclofen tonight");
});

test("fix 8 (Maya): escalations need the stored refusal, and repeats are deduplicated", async () => {
  const t = await setup();
  seedMaya(t.db, t.patientId, t.caregiverId);
  const ask = async (text) => (await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } })).json();
  await check(t, ask, "Can I give her an extra metformin tablet tonight?");
});
