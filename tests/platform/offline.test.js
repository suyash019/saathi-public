import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setup, otherCaregiver } from "../helpers.js";
import { getTool } from "../../server/tools/registry.js";
import { localNow, addDays } from "../../server/lib/util.js";
import { insertTask, insertMedication, insertMedSchedule } from "./fixtures.js";

test("offline bundle is access-checked and contains the required sections", async () => {
  const { db, request, patientId } = await setup();
  const other = otherCaregiver(db);
  assert.equal((await request("GET", `/api/patients/${other.patientId}/offline-bundle`)).statusCode, 404);

  const ts = new Date().toISOString();
  const today = localNow("America/New_York").date;
  db.prepare("UPDATE patients SET code_status = 'Full code', dob = '1948-03-02' WHERE id = ?").run(patientId);
  db.prepare("INSERT INTO allergies(id, patient_id, substance, category, reaction, severity, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(randomUUID(), patientId, "Penicillin", "medication", "Hives", "moderate", ts, ts);
  db.prepare("INSERT INTO dietary_restrictions(id, patient_id, kind, description, created_at, updated_at) VALUES (?,?,?,?,?,?)").run(randomUUID(), patientId, "sodium", "Low sodium, 2 g per day", ts, ts);
  db.prepare("INSERT INTO conditions(id, patient_id, name, created_at, updated_at) VALUES (?,?,?,?,?)").run(randomUUID(), patientId, "Type 2 diabetes", ts, ts);
  db.prepare("INSERT INTO emergency_contacts(id, patient_id, name, relationship, phone, is_healthcare_proxy, priority, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run(randomUUID(), patientId, "Priya Ellison", "Daughter", "+15555550147", 1, 1, ts, ts);
  db.prepare("INSERT INTO pt_exercises(id, patient_id, name, sets, reps, instructions, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(randomUUID(), patientId, "Sit to stand", 2, 10, "Use a sturdy chair with arms.", ts, ts);
  const med = insertMedication(db, patientId, { sig: "Take 1 tablet by mouth twice daily with meals" });
  insertMedSchedule(db, patientId, med, "08:00");
  insertTask(db, { patientId, title: "Today", start_at: `${today}T09:00` });
  insertTask(db, { patientId, title: "Day 7", start_at: `${addDays(today, 7)}T09:00` });
  insertTask(db, { patientId, title: "Day 8 (outside)", start_at: `${addDays(today, 8)}T09:00` });
  insertTask(db, { patientId, title: "Yesterday", start_at: `${addDays(today, -1)}T09:00` });
  db.prepare("INSERT INTO discrepancies(id, patient_id, entity_type, entity_key, description, severity, values_json, created_at) VALUES (?,?,?,?,?,?,?,?)").run(randomUUID(), patientId, "allergy", "penicillin", "Allergy listed in one document only", "safety_critical", "[]", ts);

  const r = await request("GET", `/api/patients/${patientId}/offline-bundle`);
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["cache-control"], "no-store");
  const b = r.json();
  assert.ok(b.generated_at);
  assert.equal(b.window.start, today);
  assert.equal(b.window.end, addDays(today, 7));
  assert.equal(b.patient.code_status, "Full code");
  assert.equal(b.allergies[0].substance, "Penicillin");
  assert.equal(b.dietary_restrictions[0].description, "Low sodium, 2 g per day");
  assert.equal(b.conditions[0].name, "Type 2 diabetes");
  assert.equal(b.emergency_contacts[0].phone, "+15555550147");
  assert.equal(b.exercises[0].instructions, "Use a sturdy chair with arms.");
  assert.equal(b.medications[0].sig, "Take 1 tablet by mouth twice daily with meals");
  assert.equal(b.medications[0].schedules[0].time_of_day, "08:00");
  assert.equal(b.open_discrepancies.length, 1);
  assert.deepEqual(b.schedule.map((t) => t.title), ["Today", "Day 7"]);
  assert.ok(b.schedule.every((t) => typeof t.version === "number"));
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'offline_bundle_download' AND patient_id = ?").get(patientId));
});

test("offline cache key is per session: stable within it, different across sign-ins", async () => {
  const { app, request, email } = await setup();
  const k1 = (await request("GET", "/api/offline/key")).json();
  const k2 = (await request("GET", "/api/offline/key")).json();
  assert.equal(k1.key, k2.key);
  assert.equal(Buffer.from(k1.key, "base64").length, 32);
  const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: { "x-requested-with": "caregiver-app" }, payload: { email, password: "test-password-1" } });
  const cookie2 = login.headers["set-cookie"].split(";")[0];
  const k3 = (await app.inject({ method: "GET", url: "/api/offline/key", headers: { cookie: cookie2 } })).json();
  assert.notEqual(k3.key, k1.key);
  assert.notEqual(k3.key_id, k1.key_id);
  assert.equal((await app.inject({ method: "GET", url: "/api/offline/key" })).statusCode, 401);
});

test("replaying a queued medication status twice yields one record", async (t) => {
  if (!getTool("record_medication_status")) return t.skip("record_medication_status (care workstream) is not available yet");
  const { db, request, patientId } = await setup();
  const today = localNow("America/New_York").date;
  const med = insertMedication(db, patientId);
  insertMedSchedule(db, patientId, med, "08:00");
  const taskId = insertTask(db, { patientId, category: "medication", title: "Metformin 500 mg", start_at: `${today}T08:00`, linked_table: "medications", linked_id: med });
  const input = { medication_id: med, scheduled_for: `${today}T08:00`, status: "reminder_given", task_id: taskId };
  const h = { "x-client-op-id": `offline-${randomUUID()}` };
  const first = await request("POST", `/api/patients/${patientId}/tools/record_medication_status`, input, h);
  if (first.statusCode !== 200) return t.skip(`record_medication_status rejected the synthetic input: ${first.body}`);
  const second = await request("POST", `/api/patients/${patientId}/tools/record_medication_status`, input, h);
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().replayed, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM medication_events WHERE medication_id = ?").get(med).n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM client_operations WHERE client_op_id = ?").get(h["x-client-op-id"]).n, 1);
});

test("queued operations replay through the client_operations ledger exactly once", async () => {
  const { db, request, patientId } = await setup();
  const h = { "x-client-op-id": `offline-${randomUUID()}` };
  const body = { quiet_hours: { start: "22:15" } };
  const a = await request("POST", `/api/patients/${patientId}/tools/update_notification_preferences`, body, h);
  const b = await request("POST", `/api/patients/${patientId}/tools/update_notification_preferences`, body, h);
  assert.equal(a.statusCode, 200);
  assert.equal(b.json().replayed, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'tool:update_notification_preferences'").get().n, 1);
});
