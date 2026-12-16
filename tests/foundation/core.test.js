import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, otherCaregiver } from "../helpers.js";
import { encryptBuffer, decryptBuffer } from "../../server/security/auth.js";
import { verifyQuote } from "../../server/lib/citations.js";
import { makeContext, executeTool } from "../../server/tools/registry.js";

test("unauthenticated API calls are rejected", async () => {
  const { app } = await setup();
  const r = await app.inject({ method: "GET", url: "/api/patients" });
  assert.equal(r.statusCode, 401);
});

test("state-changing calls require the app header (CSRF guard)", async () => {
  const { app, cookie, patientId } = await setup();
  const r = await app.inject({ method: "POST", url: `/api/patients/${patientId}/activate`, headers: { cookie } });
  assert.equal(r.statusCode, 403);
});

test("caregiver lists and switches between their own patient profiles", async () => {
  const { request, patientIds } = await setup({ patients: 2 });
  const list = (await request("GET", "/api/patients")).json();
  assert.equal(list.patients.length, 2);
  const act = await request("POST", `/api/patients/${patientIds[1]}/activate`);
  assert.equal(act.statusCode, 200);
  const me = (await request("GET", "/api/auth/me")).json();
  assert.equal(me.active_patient_id, patientIds[1]);
});

test("a caregiver cannot reach another caregiver's patient through routes or tools", async () => {
  const { db, request, caregiverId } = await setup();
  const other = otherCaregiver(db);
  assert.equal((await request("GET", `/api/patients/${other.patientId}`)).statusCode, 404);
  assert.equal((await request("POST", `/api/patients/${other.patientId}/tools/get_patient_profile`, {})).statusCode, 404);
  const ctx = makeContext({ db, caregiverId, patientId: other.patientId, actor: "agent:assistant" });
  const r = await executeTool("get_patient_allergies", {}, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "not_found");
});

test("tool input is validated server-side and unknown or unpermitted tools are refused", async () => {
  const { tool } = await setup();
  assert.equal((await tool("does_not_exist", {})).error.code, "unknown_tool");
  assert.equal((await tool("get_patient_preferences", { category: "not-a-category" })).error.code, "invalid_input");
  // resolve_discrepancy is caregiver-only: an agent may not call it.
  const r = await tool("resolve_discrepancy", { discrepancy_id: "x", resolution: "resolved", note: "confirmed by RN" }, { actor: "agent:assistant" });
  assert.equal(r.error.code, "tool_not_permitted");
});

test("tool reads are bound to the active patient", async () => {
  const { db, tool, patientIds } = await setup({ patients: 2 });
  const now = new Date().toISOString();
  db.prepare("INSERT INTO allergies(id, patient_id, substance, category, created_at, updated_at) VALUES ('a1', ?, 'peanuts', 'food', ?, ?)").run(patientIds[0], now, now);
  const a = await tool("get_patient_allergies", {}, { patientId: patientIds[0] });
  const b = await tool("get_patient_allergies", {}, { patientId: patientIds[1] });
  assert.equal(a.data.allergies.length, 1);
  assert.equal(b.data.allergies.length, 0);
});

test("files are encrypted at rest with AES-256-GCM and tampering is detected", () => {
  const plain = Buffer.from("synthetic document bytes");
  const enc = encryptBuffer(plain);
  assert.notDeepEqual(enc.subarray(32), plain);
  assert.deepEqual(decryptBuffer(enc), plain);
  enc[enc.length - 1] ^= 1;
  assert.throws(() => decryptBuffer(enc));
});

test("quote verification accepts layout noise but rejects changed numbers", () => {
  const page = "Metformin 1000 mg tablet: take 1 tablet by mouth twice daily\nwith breakfast and dinner.";
  assert.equal(verifyQuote(page, "take 1 tablet by mouth twice daily with breakfast and dinner").verified, true);
  assert.equal(verifyQuote(page, "Metformin 500 mg tablet: take 1 tablet by mouth twice daily").verified, false);
  assert.equal(verifyQuote(page, "Lisinopril 20 mg").verified, false);
});

test("repeated failed sign-ins are throttled", async () => {
  const { app, email } = await setup();
  const attempt = (password) =>
    app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email, password } });
  // 5 failed sign-ins per account and address (SAATHI_LOGIN_FAILURES), then a 15-minute lockout.
  for (let i = 0; i < 5; i++) assert.equal((await attempt("wrong-password")).statusCode, 401);
  assert.equal((await attempt("wrong-password")).statusCode, 429);
  assert.equal((await attempt("test-password-1")).statusCode, 429, "even the right password waits out the lockout");
});

test("idempotent client operations replay instead of applying twice", async () => {
  const { request, patientId } = await setup();
  const h = { "x-client-op-id": "op-123" };
  const first = (await request("POST", `/api/patients/${patientId}/tools/get_patient_profile`, {}, h)).json();
  const second = (await request("POST", `/api/patients/${patientId}/tools/get_patient_profile`, {}, h)).json();
  assert.equal(first.ok, true);
  assert.equal(second.replayed, true);
});
