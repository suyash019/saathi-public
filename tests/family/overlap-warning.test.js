// Item 8: adding or moving an event over a fixed-time task (the 4:30 speech call) returns a warning
// naming the clash, and nothing is saved until the caller confirms. Mom (parent). Clock: Thu 4:05 PM.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");

const DAY = "2026-12-03";
async function family() {
  const t = await timmy({ role: "parent" });
  const tool = async (name, input) => t.request("POST", `/api/patients/${t.patientId}/tools/${name}`, input);
  const count = (title) => t.db.prepare("SELECT COUNT(*) n FROM tasks WHERE patient_id = ? AND title = ?").get(t.patientId, title).n;
  const task = (like) => t.db.prepare("SELECT * FROM tasks WHERE patient_id = ? AND title LIKE ? AND start_at LIKE ?").get(t.patientId, `${like}%`, `${DAY}%`);
  return { t, tool, count, task };
}

test("adding an event at 4:35, during the 4:30 speech call, asks to confirm and names the clash", async () => {
  const f = await family();
  // Something he does on his own (no one needs to watch), so confirming can keep it.
  const input = { title: "Blocks on the rug", category: "recreation", start_at: `${DAY}T16:35`, duration_minutes: 20, requires_attention: false };
  const r = await f.tool("create_task", input);
  assert.equal(r.statusCode, 409, r.body);
  assert.equal(r.json().error.code, "overlap_confirm");
  assert.match(r.json().error.message, /Speech therapy video call with Lena Ortiz at 4:30 PM/);
  assert.doesNotMatch(r.body, /at .*\.js:\d+/);
  assert.equal(f.count("Blocks on the rug"), 0, "nothing saved until confirmed");
  const ok = await f.tool("create_task", { ...input, confirm_overlap: true });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(f.count("Blocks on the rug"), 1);
  assert.ok(ok.json().data.warnings.some((w) => /Speech therapy/.test(w.message)), "the clash stays as a warning");
  // Something that needs Grandma at the same time as the call stays refused even when confirmed (existing rule).
  const busy = await f.tool("create_task", { ...input, title: "Paint with Grandma", requires_attention: true, confirm_overlap: true });
  assert.equal(busy.statusCode, 422, busy.body);
  assert.match(busy.json().error.message, /Both need your attention/);
});

test("moving an event onto the speech call asks too; a clear slot doesn't", async () => {
  const f = await family();
  assert.equal((await f.tool("create_task", { title: "Puzzle", category: "recreation", start_at: `${DAY}T19:00`, duration_minutes: 15, requires_attention: false })).statusCode, 200);
  const bath = f.task("Puzzle");
  const moved = await f.tool("update_task", { task_id: bath.id, start_at: `${DAY}T16:40` });
  assert.equal(moved.statusCode, 409, moved.body);
  assert.match(moved.json().error.message, /Speech therapy/);
  assert.equal(f.task("Puzzle").start_at, bath.start_at, "not moved");
  assert.equal((await f.tool("update_task", { task_id: bath.id, start_at: `${DAY}T16:40`, confirm_overlap: true })).statusCode, 200);
  assert.equal((await f.tool("create_task", { title: "Story time", category: "recreation", start_at: `${DAY}T19:30`, duration_minutes: 15 })).statusCode, 200, "no clash, no question");
});
