// Saathi is only for parents and the family they invite: there is no professional role or shell.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setup } from "../helpers.js";
import { signIn } from "./_family.js";
import { createCaregiver } from "../../server/security/auth.js";
import { PERMISSIONS, ROLE_LABELS, ROLE_PRESETS, permissionsFor } from "../../server/family/permissions.js";
import { careMode } from "../../web/src/lib/words.ts";

test("a brand-new account that adds a child is that child's parent", async () => {
  const { db, app } = await setup({ patients: 0 });
  const email = `new-${Math.random().toString(36).slice(2)}@example.com`;
  createCaregiver(db, { email, name: "New Parent", password: "new-parent-password-1" });
  const me = await signIn(app, email, "new-parent-password-1");
  assert.equal((await me.request("GET", "/api/patients")).json().patients.length, 0);
  const r = await me.request("POST", "/api/patients", { display_name: "Test Child" });
  assert.equal(r.statusCode, 200);
  const id = r.json().patient.id;
  const row = db.prepare("SELECT role FROM caregiver_patients WHERE patient_id = ?").get(id);
  assert.equal(row.role, "parent");
  const listed = (await me.request("GET", "/api/patients")).json();
  assert.equal(listed.active_patient_id, id);
  assert.equal(listed.patients[0].care_role, "parent");
  assert.equal(careMode(listed.patients[0]), "parent");
});

test("migration 750 turns legacy primary/backup caregiver rows into parents", async () => {
  const { db, caregiverId, patientId } = await setup();
  db.prepare("UPDATE caregiver_patients SET role = 'primary_caregiver' WHERE caregiver_id = ? AND patient_id = ?").run(caregiverId, patientId);
  db.exec(readFileSync(new URL("../../server/db/migrations/750_parent_only.sql", import.meta.url), "utf8"));
  assert.equal(db.prepare("SELECT role FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId).role, "parent");
});

test("a stored primary_caregiver role is treated as a parent", async () => {
  const { db, caregiverId, patientId } = await setup();
  db.prepare("UPDATE caregiver_patients SET role = 'primary_caregiver' WHERE caregiver_id = ? AND patient_id = ?").run(caregiverId, patientId);
  assert.deepEqual(permissionsFor(db, caregiverId, patientId), PERMISSIONS);
  assert.deepEqual(ROLE_PRESETS.primary_caregiver, ROLE_PRESETS.parent);
  assert.equal(ROLE_LABELS.primary_caregiver, "Parent");
  assert.equal(careMode({ care_role: "primary_caregiver" }), "parent");
  assert.equal(careMode({ care_role: "backup_caregiver" }), "parent");
});

test("careMode only ever answers parent or family", () => {
  for (const role of ["parent", "primary_caregiver", "backup_caregiver", "owner", "", null, undefined, "something_else"])
    assert.equal(careMode({ care_role: role }), "parent", String(role));
  assert.equal(careMode(null), "parent");
  for (const role of ["family_caregiver", "babysitter", "relative"]) assert.equal(careMode({ care_role: role }), "family", role);
});
