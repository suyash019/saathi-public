// Fix 6: an urgent escalation (the helper pressed Text/Call after a safety refusal) reaches the
// child's parent in the family layout, ahead of any routine nudge. Both families.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:15";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { setup } = await import("../helpers.js");
const { seedMaya } = await import("./_seed.js");
const { timmy } = await import("../family/_timmy.js");
const { createCaregiver } = await import("../../server/security/auth.js");
const { pickBanner, bannerQueries } = await import("../../web/src/components/notifications/pickBanner.ts");
const { readFileSync } = await import("node:fs");

/** A parent account for the child, signed in, with twelve routine nudges NEWER than any escalation. */
async function parentOf(t, patientId = t.patientId) {
  const email = `parent-${Math.random().toString(36).slice(2)}@example.com`;
  const id = createCaregiver(t.db, { email, name: "Test Parent", password: "parent-password-1" });
  t.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?, 'parent', ?)").run(id, patientId, new Date().toISOString());
  for (let i = 0; i < 12; i++)
    t.db
      .prepare("INSERT INTO notifications(id, caregiver_id, patient_id, kind, severity, title, body, dedupe_key, created_at) VALUES (?,?,?, 'nudge', 'info', 'Shift starts at 3:00 PM', 'Heads-up', ?, ?)")
      .run(`n-${id}-${i}`, id, patientId, `test-nudge-${id}-${i}`, `2099-01-01T00:00:${String(i).padStart(2, "0")}.000Z`);
  const login = await t.app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email, password: "parent-password-1" } });
  const cookie = login.headers["set-cookie"].split(";")[0];
  return (url) => t.app.inject({ method: "GET", url, headers: { cookie, "x-requested-with": "caregiver-app" } }).then((r) => r.json());
}

async function escalateAndCheck(t, ask, refusalText) {
  const get = await parentOf(t);
  const refusal = await ask(refusalText);
  assert.ok(refusal.escalate, "a safety refusal with buttons");
  const press = await t.request("POST", `/api/patients/${t.patientId}/assistant/escalations`, { kind: refusal.escalate.kind, channel: "call", contact_name: refusal.escalate.contacts[0]?.name, request: refusal.escalate.request, refusal_id: refusal.message_id });
  assert.equal(press.statusCode, 200, press.body);
  // Exactly what the family banner fetches.
  const q = bannerQueries(t.patientId);
  const notifications = [...(await get(q.escalations)).notifications, ...(await get(q.recent)).notifications];
  assert.ok(notifications.some((n) => n.kind === "escalation"), "the parent has the escalation, despite twelve newer nudges");
  const shown = pickBanner(notifications);
  assert.equal(shown?.kind, "escalation", "the family banner shows the escalation, ahead of newer nudges");
  assert.equal(shown.severity, "urgent");
  // A parent of another child is never told.
  const { createPatient } = await import("../../server/routes/core.js");
  const otherChild = createPatient(t.db, t.caregiverId, { display_name: "Someone Else" });
  const getOther = await parentOf(t, otherChild);
  const theirs = (await getOther("/api/notifications?unread=1&limit=50")).notifications;
  assert.ok(!theirs.some((n) => n.kind === "escalation"), "another child's parent gets no escalation");
}

test("fix 6 (Timmy): Mom sees the urgent escalation in the family banner", async () => {
  const t = await timmy();
  await escalateAndCheck(t, t.ask, "Mom said two baclofen tonight");
});

test("fix 6 (Maya): her family sees the urgent escalation in the family banner", async () => {
  const t = await setup();
  seedMaya(t.db, t.patientId, t.caregiverId);
  const ask = async (text) => (await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } })).json();
  await escalateAndCheck(t, ask, "Can I give her an extra metformin tablet tonight?");
});

test("fix 6: the family banner component really uses pickBanner and the shared queries", () => {
  const src = readFileSync(new URL("../../web/src/components/notifications/NudgeBanner.tsx", import.meta.url), "utf8");
  assert.ok(src.includes("pickBanner(list.data?.notifications)"), "the banner picks with pickBanner");
  assert.ok(src.includes("bannerQueries("), "the banner fetches the shared queries");
  assert.ok(!src.includes("SHOWN.has"), "the old kind filter is gone");
  const layout = readFileSync(new URL("../../web/src/components/Layout.tsx", import.meta.url), "utf8");
  // The family layout renders the banner (with or without props such as urgentOnly).
  assert.match(layout, /<NudgeBanner(?:\s[^>]*)?\s*\/>/, "the family layout renders the banner");
});

test("fix 6: urgent first, then the newest routine item; read items are never shown", () => {
  const list = [
    { id: "a", kind: "nudge", severity: "info", read_at: null },
    { id: "b", kind: "escalation", severity: "urgent", read_at: null },
    { id: "c", kind: "escalation", severity: "urgent", read_at: "2026-12-03T16:00:00Z" },
    { id: "d", kind: "message", severity: "info", read_at: null },
  ];
  assert.equal(pickBanner(list)?.id, "b");
  assert.equal(pickBanner(list.filter((n) => n.id !== "b"))?.id, "a");
  assert.equal(pickBanner([list[2], list[3]]), null);
  // The server lists newest first; the banner keeps that order for routine items.
  assert.equal(pickBanner([{ id: "new", kind: "nudge", read_at: null }, { id: "old", kind: "nudge", read_at: null }])?.id, "new");
});

test("advance reminders take priority over routine follow-ups, with urgent alerts first", () => {
  const notes = ["overdue_task", "appointment_reminder", "task_reminder", "medication_reminder", "escalation"]
    .map(kind => ({ id: kind, kind }));
  for (const expected of ["escalation", "medication_reminder", "appointment_reminder", "task_reminder", "overdue_task"]) {
    const shown = pickBanner(notes);
    assert.equal(shown.kind, expected);
    shown.read_at = "2026-12-03T17:46:00Z";
  }
  assert.equal(pickBanner(notes), null);
});
