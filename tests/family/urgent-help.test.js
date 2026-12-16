import test from "node:test";
import assert from "node:assert/strict";
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
const { visit } = await import("./_visit.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
useTempDocumentsDir();

for (const role of ["mom", "grandma"]) {
  test("an immediate request for child safety help gets clear emergency guidance for " + role, async ctx => {
    const { app, db, pid, ask } = await visit(role);
    ctx.after(() => app.close());
    const doc = db.prepare("SELECT id FROM documents WHERE patient_id=? LIMIT 1").get(pid);
    for (const scope of [undefined, [doc.id]]) {
      const result = await ask("The child is in immediate danger. I need help now.", scope);
      assert.equal(result.emergency?.level, "emergency");
      assert.match(result.answer, /^Call 911 now\./);
      assert.match(result.emergency.spoken, /safe adult/);
      assert.deepEqual(result.proposals, []);
      assert.ok(!result.suggestions && !result.notice);
    }
  });
}
