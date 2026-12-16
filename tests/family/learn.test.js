// Learn: a helper's observation becomes a suggestion for the parent, never a silent profile change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { seedMaya } from "../assistant/_seed.js";
import { createCaregiver } from "../../server/security/auth.js";
import { makeContext, executeTool } from "../../server/tools/registry.js";

async function family() {
  const t = await setup();
  seedMaya(t.db, t.patientId, t.caregiverId);
  // The signed-in caregiver is a family helper (Grandma); a parent owns the profile.
  t.db.prepare("UPDATE caregiver_patients SET role = 'family_caregiver', medication_role = 'assist' WHERE caregiver_id = ? AND patient_id = ?").run(t.caregiverId, t.patientId);
  const parentId = createCaregiver(t.db, { email: `parent-${Math.random().toString(36).slice(2)}@example.com`, name: "Parent", password: "parent-password-1" });
  t.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, medication_role, created_at) VALUES (?,?, 'parent', 'administer', ?)").run(parentId, t.patientId, new Date().toISOString());
  const asParent = (name, input) => executeTool(name, input, makeContext({ db: t.db, caregiverId: parentId, patientId: t.patientId, actor: "caregiver", timezone: "America/New_York" }));
  const active = (re) => t.db.prepare("SELECT * FROM preferences WHERE patient_id = ? AND record_status = 'active'").all(t.patientId).filter((p) => re.test(p.item));
  return { ...t, parentId, asParent, active };
}

for (const role of ["babysitter", "relative"]) {
  test(`a ${role}'s routine and preference notes are suggestions too, and they can't decide`, async () => {
    const t = await family();
    t.db.prepare("UPDATE caregiver_patients SET role = ?, permissions_json = ? WHERE caregiver_id = ? AND patient_id = ?").run(
      role,
      role === "relative" ? JSON.stringify(["schedule.read", "notes.write"]) : null,
      t.caregiverId,
      t.patientId,
    );
    const before = t.db.prepare("SELECT COUNT(*) n FROM preferences WHERE patient_id = ?").get(t.patientId).n;
    const r = await t.tool("create_caregiver_log", { text: "Maya doesn't like salmon anymore, she pushed it away today" });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.equal(t.db.prepare("SELECT COUNT(*) n FROM preferences WHERE patient_id = ?").get(t.patientId).n, before, "the profile is unchanged");
    const [p] = t.db.prepare("SELECT * FROM profile_proposals WHERE patient_id = ?").all(t.patientId);
    assert.ok(p, "a proposal was created");
    const self = await t.tool("decide_profile_proposal", { proposal_id: p.id, decision: "approve" });
    assert.equal(self.ok, false);
    assert.equal(t.db.prepare("SELECT status FROM profile_proposals WHERE id = ?").get(p.id).status, "pending");
  });
}

test("a helper's preference observation is suggested, not applied", async () => {
  const t = await family();
  const before = t.db.prepare("SELECT COUNT(*) n FROM preferences WHERE patient_id = ?").get(t.patientId).n;
  const r = await t.tool("create_caregiver_log", { text: "Maya doesn't like salmon anymore, she pushed it away today" });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM preferences WHERE patient_id = ?").get(t.patientId).n, before, "the profile is unchanged");
  assert.equal(t.active(/salmon/).length, 1, "the family's 'enjoys salmon' still stands");
  const list = await t.tool("list_profile_proposals", {});
  assert.equal(list.data.can_decide, false, "a helper can't decide");
  assert.equal(list.data.proposals.length, 1);
  assert.equal(list.data.proposals[0].status, "pending");
  assert.match(list.data.proposals[0].summary, /salmon/i);
});

test("a helper can't approve their own suggestion; a parent's approval applies it once", async () => {
  const t = await family();
  await t.tool("create_caregiver_log", { text: "Maya doesn't like salmon anymore, she pushed it away today" });
  const [p] = (await t.tool("list_profile_proposals", {})).data.proposals;
  const self = await t.tool("decide_profile_proposal", { proposal_id: p.id, decision: "approve" });
  assert.equal(self.ok, false);
  // Refused by the permission map (medical.write, parents only) before the tool's own parent check.
  assert.ok(["permission_denied", "parent_review_required"].includes(self.error.code), self.error.code);
  const ok = await t.asParent("decide_profile_proposal", { proposal_id: p.id, decision: "approve" });
  assert.equal(ok.ok, true, JSON.stringify(ok.error));
  assert.equal(ok.data.status, "approved");
  assert.equal(t.active(/salmon/).filter((x) => x.category === "food_dislike").length, 1, "now recorded as a dislike, sourced from the log");
  const again = await t.asParent("decide_profile_proposal", { proposal_id: p.id, decision: "approve" });
  assert.equal(again.data.already_decided, true, "deciding twice changes nothing");
});

test("a rejected suggestion leaves the profile alone, and no agent can decide", async () => {
  const t = await family();
  await t.tool("create_caregiver_log", { text: "Maya doesn't like salmon anymore" });
  const [p] = (await t.tool("list_profile_proposals", {})).data.proposals;
  const agent = await executeTool("decide_profile_proposal", { proposal_id: p.id, decision: "approve" }, makeContext({ db: t.db, caregiverId: t.parentId, patientId: t.patientId, actor: "agent:assistant" }));
  assert.equal(agent.ok, false);
  assert.equal(agent.error.code, "tool_not_permitted");
  const no = await t.asParent("decide_profile_proposal", { proposal_id: p.id, decision: "reject" });
  assert.equal(no.data.status, "rejected");
  assert.equal(t.active(/salmon/).length, 1);
  assert.equal(t.active(/salmon/)[0].category, "food_like");
});

test("a parent's own log entry still updates the profile directly", async () => {
  const t = await family();
  const r = await t.asParent("create_caregiver_log", { text: "Maya doesn't like salmon anymore" });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM profile_proposals WHERE patient_id = ?").get(t.patientId).n, 0);
  assert.equal(t.active(/salmon/).filter((x) => x.category === "food_dislike").length, 1);
});
