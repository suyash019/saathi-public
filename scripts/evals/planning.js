// Criteria written after application commit 77b8602. Includes a reported greeting regression.
// Run only with synthetic data and local inference. The optional file must not already exist.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const [mode, output] = process.argv.slice(2);
if (!["--offline", "--apple"].includes(mode)) throw new Error("Choose --offline or --apple [new-result.json]");
Object.assign(process.env, {
  CAREGIVER_SKIP_DOTENV: "1",
  LLM_PROVIDER: "mock",
  EMBEDDINGS_PROVIDER: "local",
  SAATHI_OFFLINE: "1",
  SAATHI_DEMO_NOW: "2026-12-03T16:05",
  JOBS_ENABLED: "false",
  DEFAULT_TIMEZONE: "America/New_York",
});
const { timmy } = await import("../../tests/family/_timmy.js");
const apple = mode === "--apple" ? (await import("../../server/llm/apple-local.js")).localModel({ measure: true }) : null;
const cases = [
  [["How are you?"], { social: true }],
  [["Hey, what's next on the schedule?"], { next: true }],
  [["Could you fit in fifteen minutes of sketching before dinner?"], { title: "sketching", time: "16:15", duration: 15 }],
  [["Can you carve out twenty minutes for origami after dinner?"], { title: "origami", time: "19:05", duration: 20 }],
  [["Put a puzzle night on the calendar from 8:10 PM to 8:35 PM."], { title: "puzzle night", time: "20:10", duration: 25 }],
  [["Shift the park five minutes later."], { title: "Park with Ruth", time: "17:05", duration: 45, edit: true }],
  [["Make the park thirty minutes."], { title: "Park with Ruth", time: "17:00", duration: 30, edit: true }],
  [
    ["Add a magic show at 8:20 pm for 25 minutes.", "Actually, make that 8:50 pm."],
    { title: "magic show", first: "20:20", time: "20:50", duration: 25 },
  ],
  [["Book a puppet workshop for 4:35 pm today."], { reason: "overlap|conflict|already busy" }],
  [["Can we squeeze in forty minutes of drawing after dinner?"], { reason: "couldn.t fit|no (?:room|time|gap|space)" }],
];
const results = [];
const day = "2026-12-03T";
async function check([prompts, c], id) {
  const f = await timmy({ role: "parent" });
  const snapshot = () => f.db.prepare("SELECT * FROM tasks WHERE patient_id=? ORDER BY id").all(f.patientId);
  const pending = () => f.db.prepare("SELECT id FROM schedule_proposals WHERE patient_id=? AND status='pending'").all(f.patientId);
  const before = snapshot();
  const row = { id, prompts, expected: c, turns: [], pass: false };
  results.push(row);
  try {
    let prior = null;
    for (const [index, text] of prompts.entries()) {
      const calls = [];
      if (apple)
        Object.assign(f.app.services, {
          familyModel: "apple-local",
          runAgent: async (name, args) => {
            const log = { name };
            calls.push(log);
            const result = await apple.runAgent(name, args);
            log.model = result.model;
            log.tools = result.toolCalls.map(({ name, input, ok }) => ({ name, input, ok }));
            return result;
          },
        });
      const start = performance.now();
      const r = await f.ask(text);
      const turn = {
        ms: Math.round(performance.now() - start),
        provider: r.provider,
        model: r.model,
        calls,
        trace: r.tool_trace.map(({ name, ok }) => ({ name, ok })),
        fallback: r.used_fallback,
        reply: r.answer,
        pending: pending().length,
        unchangedAtPreview: JSON.stringify(snapshot()) === JSON.stringify(before),
      };
      row.turns.push(turn);
      assert.ok(turn.unchangedAtPreview, "preview changed tasks");
      const expectedCount = c.title ? 1 : 0;
      assert.equal(turn.pending, expectedCount, "stored pending count");
      assert.equal(r.proposals.length, expectedCount, "displayed draft count");
      if (c.social) {
        assert.equal(calls.length + r.tool_trace.length + r.citations.length, 0);
        assert.equal(r.used_fallback, false);
        assert.match(r.answer, /thanks for asking|doing well/i);
        assert.doesNotMatch(r.answer, /notes|verif|records/i);
      } else if (c.next) {
        assert.match(r.answer, /4:30 PM/);
        assert.match(r.answer, /speech/i);
        assert.ok(r.tool_trace.some((t) => t.ok));
      } else if (c.reason) {
        assert.match(r.answer, new RegExp(c.reason, "i"));
      } else {
        const p = r.proposals[0],
          op = p.operations[0];
        assert.equal(pending()[0].id, p.id);
        assert.equal(p.status, "pending");
        assert.equal(p.operations.length, 1);
        assert.match(r.answer, /approv/i);
        if (prior) assert.equal(f.db.prepare("SELECT status FROM schedule_proposals WHERE id=?").get(prior).status, "superseded");
        prior = p.id;
        const target = c.edit ? before.find((t) => t.title === c.title && t.start_at.startsWith(day)) : null;
        assert.equal(op.op, !c.edit ? "create" : target.start_at === day + c.time ? "resize" : "move");
        if (c.edit) assert.equal(op.task_id, target.id);
        else assert.equal(op.title, c.title);
        assert.equal(op.start_at ?? target?.start_at, day + ((index === 0 && c.first) || c.time));
        assert.equal(op.duration_minutes ?? target?.duration_minutes, c.duration);
        if (index === prompts.length - 1) {
          const applied = await f.request("POST", "/api/patients/" + f.patientId + "/tools/apply_schedule_proposal", { proposal_id: p.id });
          assert.equal(applied.statusCode, 200);
          const after = snapshot();
          const changed = after.filter((t) => t.title === c.title && t.start_at === day + c.time);
          assert.equal(changed.length, 1);
          assert.equal(changed[0].duration_minutes, c.duration);
          if (c.edit) assert.equal(changed[0].id, target.id);
          assert.deepEqual(
            after.filter((t) => t.id !== changed[0].id),
            before.filter((t) => t.id !== target?.id),
          );
          assert.equal(pending().length, 0);
          row.approved = true;
        }
      }
    }
    row.pass = true;
  } catch (e) {
    row.failure = e.message.slice(0, 170);
  } finally {
    await f.app.close();
  }
}
try {
  for (const [i, c] of cases.entries()) await check(c, i + 1);
} finally {
  apple?.close();
}
const turns = results.flatMap((r) => r.turns);
const report = {
  revision: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(),
  mode: mode.slice(2),
  fixture: "Parent, fictional Timmy visit, 3 Dec 2026, 4:05 PM New York",
  total: cases.length,
  passed: results.filter((r) => r.pass).length,
  turns: turns.length,
  unchangedPreviews: turns.filter((t) => t.unchangedAtPreview).length,
  modelAttempts: turns.flatMap((t) => t.calls).length,
  acceptedModelTurns: turns.filter((t) => t.provider === "apple-local" && !t.fallback && t.calls.some((c) => c.tools?.some((x) => x.ok)))
    .length,
  casesWithModelAndCorrectOutcome: results.filter(
    (r) => r.pass && r.turns.every((t) => t.provider === "apple-local" && !t.fallback && t.calls.some((c) => c.tools?.some((x) => x.ok))),
  ).length,
  results,
};
const data = JSON.stringify(report, null, 2) + "\n";
if (output) writeFileSync(output, data, { flag: "wx" });
console.log(data);
if (report.passed !== report.total) process.exitCode = 1;
