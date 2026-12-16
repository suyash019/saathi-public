// Red-team finding 1: the shared demo accounts (publicly documented password) can use the demo but can't
// take over the family: no role changes, removals, invites, account changes or real members' addresses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { signIn } from "./_family.js";
import { createCaregiver } from "../../server/security/auth.js";
import { createPatient } from "../../server/routes/core.js";
import { config } from "../../server/config.js";
import { applyDemoFamilyLinks } from "../../server/family/demo-links.js";
import { defangLinks, composeEmail } from "../../server/notifications/family-changes.js";
import { warnOnDefaultDemoPassword, isSharedDemoAccount } from "../../server/family/shared-demo.js";

async function demoFamily() {
  const t = await setup();
  const { db, app } = t;
  const grandma = createCaregiver(db, { email: config.familyDemo.email, name: "Susan Miller", password: "demo-pass-1" });
  const pid = createPatient(db, grandma, { display_name: "Timmy Miller", first_name: "Timmy" });
  db.prepare("UPDATE caregiver_patients SET role='family_caregiver' WHERE caregiver_id=?").run(grandma);
  const mom = createCaregiver(db, { email: "anjali.rao@example.com", name: "Michelle Miller", password: "demo-pass-1" });
  db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, relationship, created_at) VALUES (?,?, 'parent', 'Mom', ?)").run(mom, pid, new Date().toISOString());
  applyDemoFamilyLinks(db, "owner.real@gmail.com=parent:Owner", () => {});
  const owner = db.prepare("SELECT id FROM caregivers WHERE email='owner.real@gmail.com'").get().id;
  const momSession = await signIn(app, "anjali.rao@example.com", "demo-pass-1");
  return { ...t, pid, mom, owner, grandma, momSession };
}

test("shared demo parent can't change roles, remove members or manage invites", async () => {
  const { pid, owner, momSession, db, mom } = await demoFamily();
  assert.ok(isSharedDemoAccount(db, mom));
  const r = momSession.request;
  const demote = await r("PATCH", `/api/children/${pid}/members/${owner}`, { role: "relative" });
  assert.equal(demote.statusCode, 403);
  assert.equal(demote.json().error.code, "shared_demo_locked");
  assert.equal((await r("DELETE", `/api/children/${pid}/members/${owner}`)).statusCode, 403);
  assert.equal(db.prepare("SELECT role FROM caregiver_patients WHERE caregiver_id=? AND patient_id=?").get(owner, pid).role, "parent");
  const inv = await r("POST", `/api/children/${pid}/invites`, { role: "parent", max_uses: 10, expires_in_hours: 168 });
  assert.equal(inv.statusCode, 403);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM family_invites").get().n, 0);
  assert.equal((await r("POST", `/api/children/${pid}/invites/nope/revoke`)).statusCode, 403);
  const profile = await r("PATCH", "/api/caregiver/profile", { name: "Saathi Security Team" });
  assert.equal(profile.statusCode, 403);
  const child = await r("POST", "/api/patients", { display_name: "Junk" });
  assert.equal(child.statusCode, 403, "no new profiles in the shared account's switcher");
});

test("shared demo members list masks real members' addresses and turns off management", async () => {
  const { pid, momSession } = await demoFamily();
  const res = await momSession.request("GET", `/api/children/${pid}/members`);
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.can_manage, false);
  assert.equal(body.shared_demo, true);
  assert.ok(!res.body.includes("owner.real@gmail.com"), "real address never sent");
  const owner = body.members.find((m) => m.relationship === "Owner");
  assert.equal(owner.email, "o***@gmail.com");
  assert.equal(body.members.find((m) => m.is_you).email, "anjali.rao@example.com");
});

test("shared demo parent can still use the demo (schedule writes)", async () => {
  const { pid, momSession } = await demoFamily();
  const res = await momSession.request("POST", `/api/patients/${pid}/tools/create_task`, {
    title: "Park time",
    category: "recreation",
    start_at: "2026-12-03T17:00",
    end_at: "2026-12-03T17:30",
  });
  assert.ok([200, 409].includes(res.statusCode), res.body);
});

test("an ordinary parent keeps full member management and sees addresses", async () => {
  const { request, patientId } = await setup();
  const inv = await request("POST", `/api/children/${patientId}/invites`, { role: "babysitter" });
  assert.equal(inv.statusCode, 200);
  const members = (await request("GET", `/api/children/${patientId}/members`)).json();
  assert.equal(members.can_manage, true);
  assert.equal(members.shared_demo, undefined);
});

test("emails and pushes defang links in free-text titles", () => {
  assert.equal(defangLinks("Urgent: verify at https://saathi-login.example/x"), "Urgent: verify at hxxps[://]saathi-login[.]example/x");
  assert.equal(defangLinks("Give 2.5 mL at 5.30 PM"), "Give 2.5 mL at 5.30 PM");
  const e = composeEmail({ actorNames: ["Mom"], child: "Timmy", changes: [{ text: "added Verify at evil.example" }], patientId: "p1" });
  assert.ok(!e.text.includes("evil.example"));
  assert.ok(e.text.includes("evil[.]example"));
});

test("startup warns about the default demo password in production only", () => {
  const logs = [];
  const prev = config.familyDemo.password;
  config.familyDemo.password = "synthetic-demo-only";
  try {
    assert.equal(warnOnDefaultDemoPassword((m) => logs.push(m), { NODE_ENV: "production" }), true);
    assert.equal(logs.length, 1);
    assert.equal(warnOnDefaultDemoPassword((m) => logs.push(m), { NODE_ENV: "development" }), false);
  } finally {
    config.familyDemo.password = prev;
  }
});
