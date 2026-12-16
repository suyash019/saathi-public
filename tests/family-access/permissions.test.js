// Family privileges: who can do what, enforced in executeTool, on document routes and on the members API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { family } from "./_family.js";
import { permissionsFor, can, ROLE_PRESETS, TOOL_PERMISSIONS, PERMISSIONS } from "../../server/family/permissions.js";
import { allTools } from "../../server/tools/registry.js";
import { localNow } from "../../server/lib/util.js";
// Tasks can only be marked done near their time (item 5); these tests are about who may, so the task is due now.
const dueNow = (f, taskId) => f.db.prepare("UPDATE tasks SET start_at = ? WHERE id = ?").run(localNow("America/New_York").local, taskId);

const denied = (r) => !r.ok && r.error.code === "permission_denied";
const DAY = "2030-03-04";

test("presets: parent all, grandparent and babysitter care, sibling schedule only; legacy roles keep full access", async () => {
  const f = await family();
  assert.deepEqual(permissionsFor(f.db, f.caregiverId, f.patientId), PERMISSIONS);
  // The caregiver on shift (Grandma, a babysitter) suggests schedule changes; a parent approves them.
  assert.deepEqual(permissionsFor(f.db, f.people.grandma.id, f.patientId), ["schedule.read", "schedule.propose", "tasks.complete", "medical.read", "notes.write"]);
  assert.deepEqual(permissionsFor(f.db, f.people.babysitter.id, f.patientId), ["schedule.read", "schedule.propose", "tasks.complete", "medical.read", "notes.write"]);
  assert.deepEqual(permissionsFor(f.db, f.people.sibling.id, f.patientId), ["schedule.read"]);
  assert.deepEqual(ROLE_PRESETS.primary_caregiver, PERMISSIONS);
  // Not a member: nothing.
  const o = f.other();
  assert.deepEqual(permissionsFor(f.db, o.caregiverId, f.patientId), []);
  // permissions_json replaces the preset.
  f.db.prepare("UPDATE caregiver_patients SET permissions_json = ? WHERE caregiver_id = ?").run(JSON.stringify(["schedule.read", "medical.read"]), f.people.sibling.id);
  assert.equal(can(f.db, f.people.sibling.id, f.patientId, "medical.read"), true);
  assert.equal(can(f.db, f.people.sibling.id, f.patientId, "tasks.complete"), false);
});

test("every mapped tool exists, and every patient tool that writes clinical records is mapped", async () => {
  const names = new Set(allTools().map((t) => t.name));
  for (const n of Object.keys(TOOL_PERMISSIONS)) assert.ok(names.has(n), `mapped tool ${n} exists`);
  for (const n of ["update_task", "create_task", "apply_schedule_proposal", "record_medication_status", "resolve_discrepancy", "get_patient_allergies", "list_documents", "get_source_document", "create_caregiver_log"])
    assert.ok(TOOL_PERMISSIONS[n], `${n} is mapped`);
});

test("Grandma reads medical details, completes tasks and suggests schedule changes, but cannot change the schedule directly, write medical records or manage members", async () => {
  const f = await family();
  assert.equal((await f.tool("grandma", "get_patient_allergies")).ok, true);
  assert.equal((await f.tool("grandma", "get_schedule", { start_date: DAY, end_date: DAY })).ok, true);
  assert.ok(denied(await f.tool("grandma", "resolve_discrepancy", { discrepancy_id: "x", resolution: "resolved", note: "Checked with the clinic" })));
  assert.ok(denied(await f.tool("grandma", "create_task", { title: "Park", category: "recreation", start_at: `${DAY}T15:00`, duration_minutes: 30 })), "Grandma can't add to the plan directly");
  const made = await f.tool("parent", "create_task", { title: "Park", category: "recreation", start_at: `${DAY}T15:00`, duration_minutes: 30 });
  assert.equal(made.ok, true, JSON.stringify(made.error));
  const taskId = made.data.task?.id ?? made.data.id;
  assert.ok(denied(await f.tool("grandma", "update_task", { task_id: taskId, start_at: `${DAY}T16:00` })), "or move a task");
  const suggested = await f.tool("grandma", "propose_schedule_changes", { request_summary: "Park a bit later", operations: [{ op: "move", task_id: taskId, start_at: `${DAY}T16:00` }] });
  assert.equal(suggested.ok, true, JSON.stringify(suggested.error));
  assert.ok(denied(await f.tool("grandma", "apply_schedule_proposal", { proposal_id: suggested.data.proposal_id })), "and can't approve her own suggestion");
  dueNow(f, taskId);
  const done = await f.tool("grandma", "complete_task", { task_id: taskId });
  assert.equal(done.ok, true, JSON.stringify(done.error));
  assert.equal((await f.http("grandma", "POST", `/api/children/${f.patientId}/invites`, {})).statusCode, 403);
  // Through the UI endpoint the refusal is a 403 with a plain message.
  const http = await f.http("grandma", "POST", `/api/patients/${f.patientId}/tools/resolve_discrepancy`, { discrepancy_id: "x", resolution: "resolved", note: "Checked with the clinic" });
  assert.equal(http.statusCode, 403);
  assert.match(http.json().error.message, /Ask a parent/);
});

test("someone who may only suggest changes proposes; a parent approves", async () => {
  const f = await family();
  f.db.prepare("UPDATE caregiver_patients SET permissions_json = ? WHERE caregiver_id = ?").run(JSON.stringify(["schedule.propose"]), f.people.sibling.id);
  const made = await f.tool("parent", "create_task", { title: "Park", category: "recreation", start_at: `${DAY}T15:00`, duration_minutes: 30 });
  const taskId = made.data.task?.id ?? made.data.id;
  assert.ok(denied(await f.tool("sibling", "update_task", { task_id: taskId, start_at: `${DAY}T16:00` })));
  const proposal = await f.tool("sibling", "propose_schedule_changes", { request_summary: "Park later please", operations: [{ op: "move", task_id: taskId, start_at: `${DAY}T16:00` }] });
  assert.equal(proposal.ok, true, JSON.stringify(proposal.error));
  assert.ok(denied(await f.tool("sibling", "apply_schedule_proposal", { proposal_id: proposal.data.proposal_id })));
  assert.equal((await f.tool("parent", "apply_schedule_proposal", { proposal_id: proposal.data.proposal_id })).ok, true);
});

test("the sibling sees the schedule only: no medical tools, no documents, no uploads", async () => {
  const f = await family();
  assert.equal((await f.tool("sibling", "get_schedule", { start_date: DAY, end_date: DAY })).ok, true);
  for (const [name, input] of [["get_patient_allergies", {}], ["get_active_medications", {}], ["list_documents", {}], ["search_patient_documents", { query: "allergy" }], ["get_patient_overview", {}], ["create_caregiver_log", { text: "Played cards" }]]) {
    const r = await f.tool("sibling", name, input);
    assert.ok(denied(r), `${name}: ${JSON.stringify(r.error)}`);
  }
  // Agents acting for the sibling inherit the same limits.
  assert.ok(denied(await f.tool("sibling", "get_patient_allergies", {}, "agent:assistant")));
  const doc = f.document();
  assert.equal((await f.http("sibling", "GET", `/api/documents/${doc}/file`)).statusCode, 403);
  assert.equal((await f.http("sibling", "GET", `/api/documents/${doc}/pages/1`)).statusCode, 403);
  assert.equal((await f.http("sibling", "GET", `/api/documents/${doc}`)).statusCode, 403);
  assert.equal((await f.http("sibling", "GET", `/api/patients/${f.patientId}/documents`)).statusCode, 403);
  // Grandma may read documents but not upload (documents.upload is a parent's).
  assert.notEqual((await f.http("grandma", "GET", `/api/patients/${f.patientId}/documents`)).statusCode, 403);
  assert.equal((await f.http("grandma", "POST", `/api/patients/${f.patientId}/documents`, {})).statusCode, 403);
  assert.equal((await f.http("grandma", "DELETE", `/api/documents/${doc}`)).statusCode, 403);
});

test("the babysitter can complete tasks but cannot change members or invite", async () => {
  const f = await family();
  const made = await f.tool("parent", "create_task", { title: "Snack", category: "meal", start_at: `${DAY}T15:30`, duration_minutes: 15 });
  const taskId = made.data.task?.id ?? made.data.id;
  dueNow(f, taskId);
  assert.equal((await f.tool("babysitter", "complete_task", { task_id: taskId })).ok, true);
  const patch = await f.http("babysitter", "PATCH", `/api/children/${f.patientId}/members/${f.people.sibling.id}`, { role: "parent" });
  assert.equal(patch.statusCode, 403);
  const del = await f.http("babysitter", "DELETE", `/api/children/${f.patientId}/members/${f.people.grandma.id}`);
  assert.equal(del.statusCode, 403);
  const inv = await f.http("babysitter", "POST", `/api/children/${f.patientId}/invites`, {});
  assert.equal(inv.statusCode, 403);
  // Members list: visible, but emails only to parents.
  const list = (await f.http("babysitter", "GET", `/api/children/${f.patientId}/members`)).json();
  assert.equal(list.can_manage, false);
  assert.ok(list.members.filter((m) => !m.is_you).every((m) => m.email === null));
  const parentView = (await f.http("parent", "GET", `/api/children/${f.patientId}/members`)).json();
  assert.equal(parentView.can_manage, true);
  assert.ok(parentView.members.every((m) => m.email));
});

test("expired babysitter access blocks routes, tools and agents, and hides the child", async () => {
  const f = await family();
  const doc = f.document();
  f.db.prepare("UPDATE caregiver_patients SET access_expires_at = ? WHERE caregiver_id = ?").run(new Date(Date.now() - 60_000).toISOString(), f.people.babysitter.id);
  const r = await f.tool("babysitter", "get_schedule", { start_date: DAY, end_date: DAY });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "not_found");
  assert.equal((await f.tool("babysitter", "get_schedule", { start_date: DAY, end_date: DAY }, "agent:assistant")).ok, false);
  assert.equal((await f.http("babysitter", "GET", `/api/patients/${f.patientId}`)).statusCode, 404);
  assert.equal((await f.http("babysitter", "POST", `/api/patients/${f.patientId}/activate`)).statusCode, 404);
  assert.equal((await f.http("babysitter", "GET", `/api/documents/${doc}/file`)).statusCode, 404);
  assert.equal((await f.http("babysitter", "GET", `/api/children/${f.patientId}`)).statusCode, 404);
  assert.equal((await f.http("babysitter", "GET", "/api/patients")).json().patients.length, 0);
  assert.equal((await f.http("babysitter", "GET", "/api/children")).json().children.length, 0);
  assert.deepEqual(permissionsFor(f.db, f.people.babysitter.id, f.patientId), []);
  // The parent still sees the expired membership and can extend it.
  const members = (await f.http("parent", "GET", `/api/children/${f.patientId}/members`)).json().members;
  assert.equal(members.find((m) => m.caregiver_id === f.people.babysitter.id).expired, true);
  const extend = await f.http("parent", "PATCH", `/api/children/${f.patientId}/members/${f.people.babysitter.id}`, { access_expires_at: new Date(Date.now() + 3600_000).toISOString() });
  assert.equal(extend.statusCode, 200, extend.body);
  assert.equal((await f.tool("babysitter", "get_schedule", { start_date: DAY, end_date: DAY })).ok, true);
});

test("another family can't see the child, its members or its documents", async () => {
  const f = await family();
  const o = f.other();
  const { signIn } = await import("./_family.js");
  const email = f.db.prepare("SELECT email FROM caregivers WHERE id = ?").get(o.caregiverId).email;
  const them = await signIn(f.app, email, "other-password-1");
  const doc = f.document();
  for (const url of [`/api/children/${f.patientId}`, `/api/children/${f.patientId}/members`, `/api/documents/${doc}/file`, `/api/patients/${f.patientId}`])
    assert.equal((await them.request("GET", url)).statusCode, 404, url);
  assert.equal((await them.request("POST", `/api/children/${f.patientId}/invites`, {})).statusCode, 404);
  assert.equal((await them.request("PATCH", `/api/children/${f.patientId}/members/${f.caregiverId}`, { role: "relative" })).statusCode, 404);
  const children = (await them.request("GET", "/api/children")).json().children;
  assert.deepEqual(children.map((c) => c.id), [o.patientId]);
});

test("members: a parent changes role, relationship, permissions and expiry; the last parent is protected; anyone may leave", async () => {
  const f = await family();
  const url = (id) => `/api/children/${f.patientId}/members/${id}`;
  // Change the sibling to a custom set.
  const custom = await f.http("parent", "PATCH", url(f.people.sibling.id), { relationship: "Big brother", permissions: ["schedule.read", "notes.write"] });
  assert.equal(custom.statusCode, 200, custom.body);
  assert.deepEqual(custom.json().member.permissions, ["schedule.read", "notes.write"]);
  assert.equal(custom.json().member.relationship, "Big brother");
  // A new role preset replaces the custom set.
  const role = await f.http("parent", "PATCH", url(f.people.sibling.id), { role: "viewer" });
  assert.deepEqual(role.json().member.permissions, ["schedule.read"]);
  assert.equal((await f.http("parent", "PATCH", url(f.people.sibling.id), { permissions: ["fly.plane"] })).statusCode, 400);
  // The only parent can't demote, restrict, expire or remove themself.
  for (const patch of [{ role: "babysitter" }, { permissions: ["schedule.read"] }, { access_expires_at: new Date(Date.now() + 3600_000).toISOString() }]) {
    const r = await f.http("parent", "PATCH", url(f.caregiverId), patch);
    assert.equal(r.statusCode, 409, JSON.stringify(patch));
    assert.equal(r.json().error.code, "last_parent");
  }
  assert.equal((await f.http("parent", "DELETE", url(f.caregiverId))).statusCode, 409);
  // With a second parent (Dad), Mom may step back.
  assert.equal((await f.http("parent", "PATCH", url(f.people.grandma.id), { role: "parent" })).statusCode, 200);
  assert.equal((await f.http("parent", "PATCH", url(f.caregiverId), { role: "family_caregiver" })).statusCode, 200);
  // Now Grandma is the only parent-level member and is protected in turn.
  assert.equal((await f.http("grandma", "DELETE", url(f.people.grandma.id))).statusCode, 409);
  // Anyone else may leave.
  const leave = await f.http("babysitter", "DELETE", url(f.people.babysitter.id));
  assert.equal(leave.statusCode, 200, leave.body);
  assert.equal(leave.json().left, true);
  assert.equal((await f.http("babysitter", "GET", `/api/children/${f.patientId}`)).statusCode, 404);
  // A parent revokes the sibling.
  assert.equal((await f.http("grandma", "DELETE", url(f.people.sibling.id))).statusCode, 200);
  assert.equal((await f.tool("sibling", "get_schedule", { start_date: DAY, end_date: DAY })).ok, false);
});
