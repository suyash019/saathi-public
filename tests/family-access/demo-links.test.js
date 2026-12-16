import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { parseDemoFamilyLinks, applyDemoFamilyLinks } from "../../server/family/demo-links.js";
import { createCaregiver } from "../../server/security/auth.js";
import { config } from "../../server/config.js";
import { newId, nowIso } from "../../server/lib/util.js";

function seedTimmy(db) {
  const grandma = createCaregiver(db, { email: config.familyDemo.email, name: "Susan Miller", password: "x-demo-1" });
  const pid = newId();
  const now = nowIso();
  db.prepare("INSERT INTO patients(id, display_name, first_name, timezone, created_at, updated_at) VALUES (?, 'Timmy Miller', 'Timmy', 'America/New_York', ?, ?)").run(pid, now, now);
  db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?, 'family_caregiver', ?)").run(grandma, pid, now);
  return pid;
}

test("parses roles and relationships and rejects bad entries", () => {
  const { entries, errors } = parseDemoFamilyLinks("A@Gmail.com=parent:Mom, b@gmail.com=family_caregiver, c@gmail.com=admin, not-an-email=parent");
  assert.deepEqual(entries, [
    { email: "a@gmail.com", role: "parent", relationship: "Mom" },
    { email: "b@gmail.com", role: "family_caregiver", relationship: "Grandma" },
  ]);
  assert.equal(errors.length, 2);
});

test("links real addresses into Timmy's family, idempotently, without passwords", async () => {
  const { db } = await setup();
  const pid = seedTimmy(db);
  const logs = [];
  const raw = "mom.real@gmail.com=parent:Mom, gran.real@gmail.com=family_caregiver:Grandma";
  assert.equal(applyDemoFamilyLinks(db, raw, (m) => logs.push(m)).linked, 2);
  assert.equal(applyDemoFamilyLinks(db, raw, () => {}).linked, 2); // second boot changes nothing new
  const rows = db.prepare("SELECT c.email, c.password_hash, cp.role, cp.relationship FROM caregiver_patients cp JOIN caregivers c ON c.id = cp.caregiver_id WHERE cp.patient_id = ? ORDER BY c.email").all(pid).map((r) => ({ ...r }));
  const mom = rows.find((r) => r.email === "mom.real@gmail.com");
  assert.equal(mom.role, "parent");
  assert.equal(mom.relationship, "Mom");
  assert.match(mom.password_hash, /no-password/, "linked accounts can only sign in with Google");
  assert.equal(rows.filter((r) => r.email === "gran.real@gmail.com").length, 1);
  assert.ok(logs.every((l) => !l.includes("mom.real@gmail.com")), "addresses are masked in logs");
});

test("does nothing when the demo family is not seeded", async () => {
  const { db } = await setup();
  assert.equal(applyDemoFamilyLinks(db, "x@gmail.com=parent", () => {}).linked, 0);
});
