// Item 1: model cost caps. A fake API client stands in for the model (no paid calls).
const { test, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { setup } = await import("../helpers.js");
const { config } = await import("../../server/config.js");
const provider = await import("../../server/llm/provider.js");
const budget = await import("../../server/llm/budget.js");

afterEach(() => {
  budget.resetBudgetForTests();
  provider.setApiClientForTests(null);
  for (const k of ["SAATHI_MODEL_DAILY_USD", "SAATHI_MODEL_TURNS_PER_HOUR"]) delete process.env[k];
});

/** A fake Anthropic client that keeps asking for a tool, so the loop has to stop on its own. */
function fakeClient(calls, usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }) {
  return {
    beta: {
      messages: {
        create: async (params, options) => {
          calls.push({ params, options });
          return { model: "fake", stop_reason: "tool_use", usage, content: [{ type: "tool_use", id: `t${calls.length}`, name: "noop", input: {} }] };
        },
      },
    },
  };
}

test("each call: 800 output tokens, a 30 s timeout, at most 6 turns, input trimmed to the budget, cost recorded", async () => {
  const calls = [];
  provider.setApiClientForTests(fakeClient(calls));
  const was = config.llm.provider;
  config.llm.provider = "api";
  try {
    const noop = { name: "noop", description: "x", input: (await import("zod")).z.object({}), handler: () => ({ big: "x".repeat(200_000) }) };
    const { registerToolForTests } = await import("../../server/tools/registry.js");
    registerToolForTests?.(noop);
    const history = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "earlier ".repeat(2000) }));
    const r = await provider.runAgentLoop({ agent: { name: "assistant", system: "SAFETY RULES" }, tools: [noop], ctx: { db: null }, history, user: "What's next?", maxTurns: 12 });
    assert.equal(calls.length, 6, "the loop stops after 6 turns");
    assert.equal(r.truncated, true);
    for (const c of calls) {
      assert.equal(c.params.max_tokens, 800);
      assert.equal(c.options?.timeout, 30_000);
      assert.match(c.params.system[0].text, /^SAFETY RULES/, "the safety instructions are never trimmed");
      const inputTokens = c.params.messages.reduce((n, m) => n + budget.estimateTokens(m.content), 0);
      assert.ok(inputTokens <= 12_000, `input ${inputTokens} tokens`);
      assert.ok(c.params.messages.some((m) => m.content === "What's next?"), "the question itself is kept");
    }
    assert.ok(budget.spentToday() > 0, "estimated spend is recorded");
  } finally {
    config.llm.provider = was;
  }
});

test("trimming drops the oldest history first, then shortens tool results", () => {
  const history = [
    { role: "user", content: "oldest ".repeat(4000) },
    { role: "assistant", content: "old answer" },
    { role: "user", content: "recent" },
    { role: "assistant", content: "recent answer" },
  ];
  const current = { role: "user", content: "Now?" };
  const out = budget.fitMessages([...history, current], 4, 200);
  assert.equal(out.at(-1).content, "Now?");
  assert.ok(!out.some((m) => String(m.content).startsWith("oldest")), "the oldest turn went first");
  const tool = [current, { role: "assistant", content: [{ type: "tool_use", id: "a", name: "x", input: {} }] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "y".repeat(50_000) }] }];
  const fitted = budget.fitMessages(tool, 0, 1000);
  assert.equal(fitted.length, 3, "tool_use and tool_result stay paired");
  assert.ok(fitted[2].content[0].content.length < 5000);
});

test("past the daily spend estimate everyone gets the rules path until midnight, and the reply says so", async () => {
  const t = await setup();
  const calls = [];
  t.app.services.runAgent = async () => (calls.push(1), { text: "MODEL", toolCalls: [], provider: "api", usage: {} });
  process.env.SAATHI_MODEL_DAILY_USD = "0.01";
  budget.recordUsage({ input_tokens: 10_000_000 });
  const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "Could you give me a quick tour of this app?", mode: "text" });
  assert.equal(r.statusCode, 200);
  assert.equal(calls.length, 0, "the model is not called");
  assert.match(r.json().answer, /spending limit is reached/);
  assert.match(r.json().notice, /Using built-in help/);
});

test("one question in flight per person: a second one at the same time is answered by the rules", async () => {
  const t = await setup();
  let release;
  const gate = new Promise((r) => (release = r));
  const calls = [];
  t.app.services.runAgent = async () => (calls.push(1), await gate, { text: "MODEL", toolCalls: [], provider: "api", usage: {} });
  const ask = () => t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "Could you give me a quick tour of this app?", mode: "text" });
  const first = ask();
  await new Promise((r) => setTimeout(r, 50));
  const second = await ask();
  release();
  await first;
  assert.equal(calls.length, 1);
  assert.match(second.json().answer, /already answering/);
});

test("a global hourly cap sits on top of the daily caps", () => {
  process.env.SAATHI_MODEL_TURNS_PER_HOUR = "2";
  const at = new Date("2026-12-03T16:00:00Z");
  assert.equal(budget.takeHourlyTurn(at), true);
  assert.equal(budget.takeHourlyTurn(at), true);
  assert.equal(budget.takeHourlyTurn(at), false);
  assert.equal(budget.takeHourlyTurn(new Date("2026-12-03T17:00:00Z")), true, "a new hour starts fresh");
});

test("a message longer than 1,500 characters is refused before anything runs", async () => {
  const t = await setup();
  const calls = [];
  t.app.services.runAgent = async () => (calls.push(1), { text: "MODEL", toolCalls: [], provider: "api", usage: {} });
  const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "a".repeat(1501), mode: "text" });
  assert.equal(r.statusCode, 400);
  assert.match(r.json().error.message, /1500 characters/);
  assert.doesNotMatch(r.body, /at .*\.js:\d+/, "no stack trace");
  assert.equal(calls.length, 0);
});
