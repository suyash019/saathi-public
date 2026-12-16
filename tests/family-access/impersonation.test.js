// QA finding: a babysitter could rename herself "Mom" and her schedule requests reached the parent
// attributed only by that display name. Profile names now refuse staff titles for everyone, parent
// titles for non-parents and copies of another member's first name; approval cards and notifications
// carry the role the server holds for the person on that child.
import { test } from "node:test";
import assert from "node:assert/strict";
import { family } from "./_family.js";
import { config } from "../../server/config.js";
import { dispatchSettled } from "../../server/notifications/family-changes.js";
import { listPendingProposals } from "../../server/scheduling/operations.js";
import { proposalsSince } from "../../server/assistant/collect.js";
import { displayNameProblem } from "../../server/family/attribution.js";
import { newId } from "../../server/lib/util.js";

config.email = {}; // never real email: mock outbox only

const rename = (f, who, name) => f.http(who, "PATCH", "/api/caregiver/profile", { name });
const nameOf = (f, id) => f.db.prepare("SELECT name FROM caregivers WHERE id = ?").get(id).name;

test("a babysitter can't call herself Mom (or any parent title); a parent can", async () => {
  const f = await family();
  for (const name of ["Mom", "mom", "Mommy Jane", "Dad", "Mother Ruth", "Parent", "Mama", "Mom's helper", "M​om", "Ｍｏｍ"]) {
    const res = await rename(f, "babysitter", name);
    assert.equal(res.statusCode, 400, `${JSON.stringify(name)}: ${res.body}`);
    assert.match(res.json().error.message, /only for a child's parents/);
  }
  assert.equal(nameOf(f, f.people.babysitter.id), "Babysitter Test", "name unchanged");
  // Grandma (family caregiver) and the view-only sibling aren't parents either.
  assert.equal((await rename(f, "grandma", "Mum")).statusCode, 400);
  assert.equal((await rename(f, "sibling", "Daddy")).statusCode, 400);
  // Ordinary names that merely contain those letters are fine.
  for (const name of ["Ruth", "Nana Kamala", "Damon", "Momo"]) {
    const res = await rename(f, "babysitter", name);
    assert.equal(res.statusCode, 200, `${name}: ${res.body}`);
  }

  const parent = await rename(f, "parent", "Mom");
  assert.equal(parent.statusCode, 200, parent.body);
  assert.equal(parent.json().caregiver.name, "Mom");
});

test("staff and clinician names are reserved for everyone, parents included", async () => {
  const f = await family();
  for (const who of ["parent", "babysitter"]) {
    for (const name of ["Saathi", "saathi team", "Admin", "System", "Saathi Support", "Care Manager", "Dr. Patel", "Doctor Ruth", "Nurse Joy", "Administrator"]) {
      const res = await rename(f, who, name);
      assert.equal(res.statusCode, 400, `${who} ${name}: ${res.body}`);
      assert.match(res.json().error.message, /reserved/);
    }
  }
  assert.equal((await rename(f, "babysitter", "Drew")).statusCode, 200, "whole words only");
});

test("nobody can take another family member's first name", async () => {
  const f = await family();
  // The parent is Michelle Miller; Grandma is "Grandma Test".
  for (const name of ["Michelle", "michelle B", "MICHELLE Smith"]) {
    const res = await rename(f, "babysitter", name);
    assert.equal(res.statusCode, 400, `${name}: ${res.body}`);
    assert.match(res.json().error.message, /already uses that first name/);
  }
  assert.equal((await rename(f, "parent", "Grandma Smith")).statusCode, 400, "parents too");
  // Keeping one's own first name (e.g. saving a phone number) is not a duplicate of oneself.
  const same = await f.http("parent", "PATCH", "/api/caregiver/profile", { name: "Michelle Miller", phone: "+15551234567" });
  assert.equal(same.statusCode, 200, same.body);
  // A member of an unrelated family doesn't count.
  const other = f.other();
  f.db.prepare("UPDATE caregivers SET name = 'Ruth Other' WHERE id = ?").run(other.caregiverId);
  assert.equal((await rename(f, "babysitter", "Ruth")).statusCode, 200);
  assert.equal(displayNameProblem(f.db, f.people.babysitter.id, "Ruth"), null);
});

test("a babysitter's request reaches the parent as 'Ruth (Babysitter)' on the approval card and the notification", async () => {
  const f = await family();
  assert.equal((await rename(f, "babysitter", "Ruth Diaz")).statusCode, 200);
  const day = "2026-12-05";
  const taskId = newId();
  const now = new Date().toISOString();
  f.db
    .prepare(
      `INSERT INTO tasks(id, patient_id, category, title, start_at, duration_minutes, constraint_type, origin, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?, 'manual', ?, ?)`,
    )
    .run(taskId, f.patientId, "recreation", "Park", `${day}T16:00`, 60, "flexible", now, now);
  const since = new Date(Date.now() - 1000).toISOString();

  const r = await f.tool("babysitter", "propose_schedule_changes", { request_summary: "Park later, Timmy is napping", operations: [{ op: "move", task_id: taskId, start_at: `${day}T17:15` }] });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.deepEqual(r.data.requested_by, { name: "Ruth", role: "babysitter", role_label: "Babysitter" });

  // The parent's approval card (schedule view) and the chat's proposal list carry the same requester.
  const [pending] = listPendingProposals(f.db, f.patientId);
  assert.equal(pending.requested_by.role_label, "Babysitter");
  assert.equal(pending.requested_by.name, "Ruth");
  const [chat] = proposalsSince(f.db, f.patientId, since);
  assert.deepEqual(chat.requested_by, pending.requested_by);

  // The parent's notification names her with her role.
  await dispatchSettled();
  const note = f.db.prepare("SELECT title, body FROM notifications WHERE caregiver_id = ? AND kind = 'schedule_change' ORDER BY created_at DESC").get(f.caregiverId);
  assert.ok(note, "the parent was notified");
  assert.equal(note.title, "Ruth (Babysitter) suggested a change to Timmy's schedule");
  const mail = f.db.prepare("SELECT body FROM family_notification_deliveries WHERE caregiver_id = ? AND channel = 'email'").get(f.caregiverId);
  assert.ok(mail, "an email delivery was queued");
  assert.match(mail.body, /^Ruth \(Babysitter\) suggested a change to Timmy's schedule:/);
});

test("a parent's own request is attributed by first name only in notifications, with the role on the card", async () => {
  const f = await family();
  const taskId = newId();
  const now = new Date().toISOString();
  f.db
    .prepare(`INSERT INTO tasks(id, patient_id, category, title, start_at, duration_minutes, constraint_type, origin, created_at, updated_at) VALUES (?,?,?,?,?,?,?, 'manual', ?, ?)`)
    .run(taskId, f.patientId, "recreation", "Park", "2026-12-05T16:00", 60, "flexible", now, now);
  // A second parent receives the notification.
  const dad = await f.add("dad", "parent", "Dad");
  f.db.prepare("UPDATE caregivers SET name = 'Vikram Rao' WHERE id = ?").run(dad.id);
  const r = await f.tool("parent", "propose_schedule_changes", { request_summary: "Park later today", operations: [{ op: "move", task_id: taskId, start_at: "2026-12-05T17:15" }] });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.deepEqual(r.data.requested_by, { name: "Michelle", role: "parent", role_label: "Parent" });
  await dispatchSettled();
  const note = f.db.prepare("SELECT title FROM notifications WHERE caregiver_id = ? AND kind = 'schedule_change'").get(dad.id);
  assert.ok(note, "Dad was notified");
  assert.equal(note.title, "Michelle suggested a change to Timmy's schedule");
});
