// "Ruth can't come today": Saathi checks the plan, sees Park with Ruth needs Ruth, and offers Timmy two
// picture choices he can point at, because his profile says to hold choices up so he can point:
// Art at home (crayon) and Rest (bed). Without Ruth there is no adult to take him out, so outings stay
// on the full board for the adults, not on the picture cards. A parent's tap updates the plan; a
// helper's tap goes to a parent to approve. Fictional family packet. Clock: Thu 2026-12-03, 4:05 PM.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");

const taskStatus = (t, title) => t.db.prepare("SELECT status FROM tasks WHERE patient_id = ? AND title = ? AND start_at LIKE '2026-12-03%'").get(t.patientId, title)?.status ?? null;
const pick = (t, taskId, optionId) =>
  t.request("POST", `/api/patients/${t.patientId}/tools/choose_alternative`, { task_id: taskId, option_id: optionId, chosen_by: "person", confirm_change: true, reason: "Park with Ruth fell through" });

for (const role of ["parent", "family_caregiver", "babysitter"]) {
  test(`${role}: "ruth cant come today" offers Art at home and Rest as picture choices`, async (ctx) => {
    const t = await timmy({ role });
    ctx.after(() => t.app.close());
    const r = await t.ask("ruth cant come today");
    assert.ok(r.alternatives, r.answer);
    assert.equal(r.alternatives.escort_unavailable, true);
    assert.deepEqual(r.alternatives.choices.map((c) => [c.label, c.emoji]), [["Art at home", "🖍️"], ["Rest", "🛏️"]]);
    assert.match(r.brief.lines[0], /Home by 5:55 PM.*Step-free/, "the constraint comes first");
    assert.match(r.brief.lines[1], /choose with pictures: 🖍️ \*\*Art at home\*\* or 🛏️ \*\*Rest\*\*/);
    assert.match(r.brief.lines[1], /Hold them up so he can point/, "how to offer comes from his profile");
    assert.equal(taskStatus(t, "Park with Ruth"), "scheduled", "asking changes nothing");
  });
}

test("a parent's tap on a picture updates the plan at once", async (ctx) => {
  const t = await timmy({ role: "parent" });
  ctx.after(() => t.app.close());
  const r = await t.ask("Ruth can't come today");
  const res = await pick(t, r.alternatives.task_id, "home-art");
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().data.proposal.status, "applied");
  assert.equal(taskStatus(t, "Park with Ruth"), "cancelled");
  assert.equal(taskStatus(t, "Make art at home"), "scheduled");
});

test("a helper's tap goes to a parent; Rest is a choice too; the plan waits for approval", async (ctx) => {
  const t = await timmy({ role: "family_caregiver" });
  ctx.after(() => t.app.close());
  const r = await t.ask("Ruth can't come today");
  const res = await pick(t, r.alternatives.task_id, "break");
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().data.proposal.status, "pending");
  assert.equal(taskStatus(t, "Park with Ruth"), "scheduled");
});

test("without the escort flag the board keeps the best outing and home; a what-if offers no picture tap", async (ctx) => {
  const t = await timmy();
  ctx.after(() => t.app.close());
  const plain = await t.tool("find_alternatives", { task_id: "task.park_ruth" });
  assert.equal(plain.data.child_choices[1], "home-art");
  assert.equal(plain.data.options.find((o) => o.kind === "rest").emoji, "🛏️");
  assert.deepEqual(plain.data.options.find((o) => o.kind === "home").confirm, [], "nothing to sign off for an activity at home");
  const noEscort = await t.tool("find_alternatives", { task_id: "task.park_ruth", escort_unavailable: true });
  assert.deepEqual(noEscort.data.child_choices, ["home-art", "break"]);
  const whatIf = await t.ask("What if Ruth can't come?");
  assert.ok(!whatIf.alternatives?.choices, whatIf.answer);
});
