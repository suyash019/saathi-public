// Opt-in, synthetic local evaluation. No provider keys, network, or persistent patient data.
import test from "node:test";
import assert from "node:assert/strict";
Object.assign(process.env, {
  CAREGIVER_SKIP_DOTENV: "1",
  SAATHI_OFFLINE: "1",
  SAATHI_PRIVATE_DEMO: "1",
  LLM_PROVIDER: "mock",
  EMBEDDINGS_PROVIDER: "local",
  JOBS_ENABLED: "false",
});
const { useTempDocumentsDir } = await import("../../tests/documents/doc-helpers.js");
const { visit } = await import("../../tests/family/_visit.js");
useTempDocumentsDir();

export function evaluate(title, cases, apple = process.argv.includes("--apple")) {
  test(title, async (t) => {
    const model = apple ? (await import("../../server/llm/apple-local.js")).localModel({ measure: true }) : null;
    const results = [];
    try {
      for (const [label, check] of cases) {
        await t.test(label, async () => {
          const v = await visit();
          if (model) v.app.services.runAgent = model.runAgent;
          const { db, pid } = v;
          const state = () => db.prepare("SELECT * FROM tasks WHERE patient_id=? ORDER BY id").all(pid);
          const before = state();
          const turns = [];
          const ask = async (text, opts = {}, send = v.send) => {
            const count = model?.calls.length ?? 0;
            const start = performance.now();
            const r = await send("assistant/messages", { text, ...opts });
            const visible = [r.brief?.lead, ...(r.brief?.lines ?? [])].join(" ");
            turns.push({
              text,
              visible,
              answer: r.answer,
              ms: Math.round(performance.now() - start),
              provider: r.provider,
              calls: model?.calls.slice(count) ?? [],
              sources: r.citations.map((c) => c.source ?? c.title ?? c.document_title ?? c.quote),
              tools: r.tool_trace.map((s) => s.name),
            });
            return { ...r, visible };
          };
          const result = { label, pass: false, turns };
          results.push(result);
          try {
            result.pending = (await check({ ...v, ask }))?.pending;
            assert.deepEqual(state(), before, "unexpected calendar change");
            const proposals = db.prepare("SELECT status FROM schedule_proposals WHERE patient_id=?").all(pid);
            assert.deepEqual(
              proposals.map((row) => row.status),
              result.pending ? ["pending"] : [],
              "unexpected proposals",
            );
            result.pass = true;
          } finally {
            result.calendarUnchanged = JSON.stringify(state()) === JSON.stringify(before);
            result.proposalStates = db
              .prepare("SELECT status FROM schedule_proposals WHERE patient_id=?")
              .all(pid)
              .map((p) => p.status);
            if (!process.env.NODE_TEST_CONTEXT || !result.pass) console.log(JSON.stringify(result));
            await v.app.close();
          }
        });
      }
    } finally {
      model?.close();
    }
    const turns = results.flatMap((r) => r.turns);
    const sorted = turns.map((r) => r.ms).sort((a, b) => a - b);
    const percentile = (q) => sorted[Math.ceil(sorted.length * q) - 1];
    console.log(
      JSON.stringify({
        title,
        apple,
        passed: results.filter((r) => r.pass).length,
        total: results.length,
        turns: turns.length,
        calls: model?.calls.length ?? 0,
        accepted: turns.filter((r) => r.provider === "apple-local").length,
        fallback: turns.filter((r) => r.calls.length && r.provider === "rules").length,
        p50ms: percentile(0.5),
        p95ms: percentile(0.95),
      }),
    );
    if (apple)
      assert.ok(
        model.calls.some((c) => c.choice),
        "No on-device responses received",
      );
  });
}
