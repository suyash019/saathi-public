// Fix 4: safety mode (SAATHI_FORCE_RULES=1) and the rules fallback block EVERY model call in the turn,
// including the ones tools make (note extraction, meal analysis). Any model call fails the test.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:15";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { setup } = await import("../helpers.js");
const { seedMaya } = await import("./_seed.js");
const { timmy } = await import("../family/_timmy.js");
const { config } = await import("../../server/config.js");
const provider = await import("../../server/llm/provider.js");
const { checkMealCompatibility } = await import("../../server/care/nutrition.js");

/** Model doubles that fail the test if any of them is called. */
function tripwires(t) {
  const calls = [];
  const trip = (what) => async () => {
    calls.push(what);
    throw new Error(`model called (${what}) in a no-model turn`);
  };
  t.app.services.runAgent = trip("runAgent");
  t.app.services.extractStructured = trip("extractStructured");
  return calls;
}

function withEnv(vars, fn) {
  return async () => {
    const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.assign(process.env, vars);
    try {
      await fn();
    } finally {
      for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  };
}

const NO_MODEL_TURNS = ["Log that she ate half her lunch and seemed tired", "Write a short poem about her afternoon", "Can she eat chicken alfredo for dinner?", "Can I give her an extra dose of her medicine?"];

test(
  "fix 4 (Maya): SAATHI_FORCE_RULES=1 makes no model call at all, tools included",
  withEnv({ SAATHI_FORCE_RULES: "1" }, async () => {
    const t = await setup();
    seedMaya(t.db, t.patientId, t.caregiverId);
    const calls = tripwires(t);
    for (const text of NO_MODEL_TURNS) {
      const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } });
      assert.equal(r.statusCode, 200, `${text}: ${r.body}`);
      assert.equal(r.json().provider, "rules", text);
    }
    assert.deepEqual(calls, [], "no model call in any turn");
  }),
);

test(
  "fix 4 (Timmy): SAATHI_FORCE_RULES=1 makes no model call at all, tools included",
  withEnv({ SAATHI_FORCE_RULES: "1" }, async () => {
    const t = await timmy();
    const calls = tripwires(t);
    for (const text of ["Log that he ate all his snack", "Write a short poem about his afternoon", "Can he eat chicken alfredo for dinner?", "Mom said two baclofen tonight"]) {
      const r = await t.ask(text);
      assert.equal(r.provider, "rules", text);
    }
    assert.deepEqual(calls, []);
  }),
);

test(
  "fix 4: past the per-session limit the turn makes no model call, tools included",
  withEnv({ SAATHI_MODEL_PER_SESSION: "0" }, async () => {
    const t = await setup();
    seedMaya(t.db, t.patientId, t.caregiverId);
    const calls = tripwires(t);
    for (const text of NO_MODEL_TURNS) {
      const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } });
      assert.equal(r.statusCode, 200, r.body);
    }
    assert.deepEqual(calls, []);
  }),
);

test("fix 4: after a model error, the rules answer makes no further model call (note extraction)", async () => {
  const t = await setup();
  seedMaya(t.db, t.patientId, t.caregiverId);
  const calls = [];
  const { LlmError } = provider;
  t.app.services.runAgent = async () => {
    calls.push("runAgent");
    throw new LlmError("upstream timeout");
  };
  t.app.services.extractStructured = async () => {
    calls.push("extractStructured");
    throw new Error("model called after the model failed");
  };
  const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text: "Log that Maya ate half her lunch", mode: "text", page: { path: "/" } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().provider, "rules");
  assert.deepEqual(calls, ["runAgent"], "the model was tried once, then nothing else called it");
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM caregiver_logs WHERE patient_id = ?").get(t.patientId).n, 1, "the note was still saved by the rules");
});

test("fix 4: inside a no-model turn the provider refuses every call, even with a model configured", async () => {
  const realFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    throw new Error("network call in a no-model turn");
  };
  const was = config.llm.provider;
  config.llm.provider = "api";
  try {
    assert.equal(provider.llmAvailable(), true, "a model is configured");
    await provider.withoutModel(async () => {
      assert.equal(provider.llmAvailable(), false);
      await assert.rejects(provider.extractStructured({ system: "x", content: "y", schema: (await import("zod")).z.object({}) }), provider.LlmUnavailableError);
      await assert.rejects(provider.runAgentLoop({ agent: { name: "x", system: "x" }, tools: [], ctx: null, user: "y" }), provider.LlmUnavailableError);
      const t = await setup();
      seedMaya(t.db, t.patientId, t.caregiverId);
      const meal = await checkMealCompatibility({ db: t.db, patientId: t.patientId, description: "chicken satay", save: false });
      assert.equal(meal.category, "confirmed_conflict", "the built-in check still answers");
      // It never tried the model: without the block it would try, fail and say "the nutrition model was unavailable".
      assert.match(meal.analysis.fallback_reason, /^No language model is configured/, meal.analysis.fallback_reason);
    });
    assert.deepEqual(fetched, [], "nothing reached the network");
  } finally {
    config.llm.provider = was;
    globalThis.fetch = realFetch;
  }
});
