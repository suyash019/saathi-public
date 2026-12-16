// A retried or replayed action can't apply twice, can't land on another record, and a committed write
// is never reported as failed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setup } from "../helpers.js";
import { makeContext, executeTool } from "../../server/tools/registry.js";

const logCount = (db, patientId) => db.prepare("SELECT COUNT(*) n FROM caregiver_logs WHERE patient_id = ?").get(patientId).n;

test("an action already in flight under the same id is not run a second time", async () => {
  const { db, request, patientId, caregiverId } = await setup();
  const id = `offline-${randomUUID()}`;
  const h = { "x-client-op-id": id };
  const body = { text: "Maya ate half her lunch", input_mode: "text" };
  // Another tab has claimed this id and is still saving (result not stored yet).
  db.prepare("INSERT INTO client_operations(client_op_id, caregiver_id, patient_id, op, result_json, applied_at) VALUES (?,?,?,?,NULL,?)").run(id, caregiverId, patientId, "create_caregiver_log", new Date().toISOString());
  const second = await request("POST", `/api/patients/${patientId}/tools/create_caregiver_log`, body, h);
  assert.equal(second.statusCode, 503, "the offline queue keeps it and retries later");
  assert.equal(second.json().error.code, "in_progress");
  assert.equal(logCount(db, patientId), 0);
});

test("replaying a finished action returns the stored result and saves nothing new", async () => {
  const { db, request, patientId } = await setup();
  const h = { "x-client-op-id": `offline-${randomUUID()}` };
  const body = { text: "Maya ate half her lunch", input_mode: "text" };
  const first = await request("POST", `/api/patients/${patientId}/tools/create_caregiver_log`, body, h);
  assert.equal(first.statusCode, 200, first.body);
  const later = await request("POST", `/api/patients/${patientId}/tools/create_caregiver_log`, body, h);
  assert.equal(later.statusCode, 200);
  assert.equal(later.json().replayed, true);
  assert.equal(logCount(db, patientId), 1);
});

test("an operation id can't be reused for another tool or another patient", async () => {
  const { db, request, patientIds } = await setup({ patients: 2 });
  const h = { "x-client-op-id": `offline-${randomUUID()}` };
  const first = await request("POST", `/api/patients/${patientIds[0]}/tools/create_caregiver_log`, { text: "Slept well", input_mode: "text" }, h);
  assert.equal(first.statusCode, 200);
  const otherPatient = await request("POST", `/api/patients/${patientIds[1]}/tools/create_caregiver_log`, { text: "Slept well", input_mode: "text" }, h);
  assert.equal(otherPatient.statusCode, 409);
  assert.equal(otherPatient.json().error.code, "op_id_reused");
  const otherTool = await request("POST", `/api/patients/${patientIds[0]}/tools/update_notification_preferences`, { quiet_hours: { start: "22:00" } }, h);
  assert.equal(otherTool.statusCode, 409);
  assert.equal(logCount(db, patientIds[1]), 0, "nothing landed on the other patient");
});

test("a rejected action frees its id so the retry can run", async () => {
  const { db, request, patientId } = await setup();
  const h = { "x-client-op-id": `offline-${randomUUID()}` };
  const bad = await request("POST", `/api/patients/${patientId}/tools/create_caregiver_log`, { text: "", input_mode: "text" }, h);
  assert.notEqual(bad.statusCode, 200);
  const good = await request("POST", `/api/patients/${patientId}/tools/create_caregiver_log`, { text: "Walked to the mailbox", input_mode: "text" }, h);
  assert.equal(good.statusCode, 200, good.body);
  assert.equal(logCount(db, patientId), 1);
});

test("a write that committed is reported as done even if the audit insert fails", async () => {
  const { db, caregiverId, patientId } = await setup();
  const ctx = makeContext({ db, caregiverId, patientId, actor: "caregiver" });
  ctx.audit = () => {
    throw new Error("disk full");
  };
  const original = console.error;
  console.error = () => {};
  try {
    const r = await executeTool("create_caregiver_log", { text: "Watered the plants with Maya", input_mode: "text" }, ctx);
    assert.equal(r.ok, true, "not reported as failed, so no retry duplicates it");
  } finally {
    console.error = original;
  }
  assert.equal(logCount(db, patientId), 1);
});
