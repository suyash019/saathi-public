import test from "node:test";
import assert from "node:assert/strict";
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
const { visit } = await import("./_visit.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
useTempDocumentsDir();

// The private demo assigns the speech call to Grandma. In the original
// one-adult eval the person requesting the new event also owned the call.
for (const role of ["mom", "grandma"]) {
  test(role + " sees the child's busy time, including activities assigned to another adult", async ctx => {
    const { app, db, pid, ask } = await visit(role);
    ctx.after(() => app.close());
    for (const text of ["Put puzzles on our calendar at 4:40 PM.", "Schedule a story at 5:10 PM for 15 minutes."]) {
      const reply = await ask(text);
      assert.match(reply.answer, /overlap|conflict|already busy/i, text);
      assert.equal(reply.proposals.length, 0);
    }
    assert.equal(db.prepare("SELECT count(*) n FROM schedule_proposals WHERE patient_id=? AND status='pending'").get(pid).n, 0);
    const clear = await ask("Add blocks at 4:15 PM for 15 minutes.");
    assert.equal(clear.proposals.length, 1, clear.answer);
  });
}

test("the parent decision rechecks the child's schedule after an appointment changes", async ctx => {
  const { app, db, pid, ask } = await visit("mom");
  ctx.after(() => app.close());
  const r = await ask("Add watercolor at 8:10 PM for 15 minutes.");
  assert.equal(r.proposals.length, 1, r.answer);
  // The school has since changed the call time, without changing this new activity.
  assert.equal(db.prepare("UPDATE tasks SET start_at='2026-12-03T20:00' WHERE patient_id=? AND start_at='2026-12-03T16:30'").run(pid).changes, 1);
  const { applyProposal } = await import("../../server/scheduling/operations.js");
  const mom = db.prepare("SELECT mom_id FROM demo_visits WHERE patient_id=?").get(pid).mom_id;
  assert.throws(() => applyProposal(db, {
    patientId: pid, caregiverId: mom, actor: "caregiver", proposalId: r.proposals[0].id,
  }), /overlap|conflict|already busy/i);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM tasks WHERE patient_id=? AND lower(title)='watercolor'").get(pid).n, 0);
});
