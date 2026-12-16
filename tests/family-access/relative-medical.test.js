// Red-team finding 5: a view-only relative can't read medical detail through the briefing tool or the
// patient row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { family } from "./_family.js";

test("a relative can't generate a daily briefing; a parent can", async () => {
  const f = await family();
  const r = await f.http("sibling", "POST", `/api/patients/${f.patientId}/tools/generate_daily_briefing`, { kind: "evening", date: "2026-12-03", refresh: true });
  assert.equal(r.statusCode, 403, r.body);
  const p = await f.http("parent", "POST", `/api/patients/${f.patientId}/tools/generate_daily_briefing`, { kind: "evening", date: "2026-12-03" });
  assert.equal(p.statusCode, 200, p.body);
});

test("GET /api/patients/:id hides address, DOB and medical fields from members without medical.read", async () => {
  const f = await family();
  f.db.prepare("UPDATE patients SET dob = '2019-04-01', address_json = ?, mrn = 'MRN-1', code_status = 'Full code' WHERE id = ?").run(JSON.stringify({ line1: "1 Test St" }), f.patientId);
  const rel = (await f.http("sibling", "GET", `/api/patients/${f.patientId}`)).json().patient;
  assert.equal(rel.id, f.patientId);
  for (const k of ["dob", "address_json", "mrn", "code_status", "phone"]) assert.equal(rel[k], undefined, k);
  const list = (await f.http("sibling", "GET", "/api/patients")).json().patients;
  assert.equal(list.find((x) => x.id === f.patientId).dob, null);
  const par = (await f.http("parent", "GET", `/api/patients/${f.patientId}`)).json().patient;
  assert.equal(par.dob, "2019-04-01");
  assert.equal(par.mrn, "MRN-1");
});
