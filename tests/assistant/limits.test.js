// Safe with a model: rate limits on Ask Saathi, the safety-mode kill switch, and the rules path
// standing in (and saying so) whenever the model is past a limit or fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { seedMaya, scriptedRunAgent } from "./_seed.js";

async function maya() {
  const t = await setup();
  seedMaya(t.db, t.patientId, t.caregiverId);
  const send = (text, headers = {}) => t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } }, headers);
  return { ...t, send };
}

// Limits are read when the app is built, so each test sets them first and clears them after.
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

test(
  "per IP: past the limit a friendly 429 with Retry-After",
  withEnv({ SAATHI_RATE_PER_IP: "3" }, async () => {
    const t = await maya();
    for (let i = 0; i < 3; i++) assert.equal((await t.send("what's next?")).statusCode, 200);
    const r = await t.send("what's next?");
    assert.equal(r.statusCode, 429);
    assert.match(r.json().error.message, /a lot of questions in a few minutes.*wait about \d+ minute.*call 911/);
    assert.ok(Number(r.headers["retry-after"]) > 0);
  }),
);

test(
  "a faked X-Forwarded-For can't get around the per-IP limit (exactly one trusted proxy hop)",
  withEnv({ SAATHI_RATE_PER_IP: "3", TRUST_PROXY: "1" }, async () => {
    const t = await maya();
    // The proxy appends the real client address last; anything before it is what the client typed.
    for (let i = 0; i < 3; i++) assert.equal((await t.send("what's next?", { "x-forwarded-for": `10.9.8.${i}, 203.0.113.7` })).statusCode, 200);
    const spoofed = await t.send("what's next?", { "x-forwarded-for": "1.2.3.4, 203.0.113.7" });
    assert.equal(spoofed.statusCode, 429, "a new fake first hop is still the same client");
    // A different real client (the last hop) has its own allowance.
    assert.equal((await t.send("what's next?", { "x-forwarded-for": "203.0.113.8" })).statusCode, 200);
  }),
);

test(
  "per session: past the model limit the rules path answers and says so",
  withEnv({ SAATHI_MODEL_PER_SESSION: "1" }, async () => {
    const t = await maya();
    const calls = [];
    t.app.services.runAgent = scriptedRunAgent({ family: { text: JSON.stringify({kind:"clarify",topic:"activity"}) } }, calls);
    const first = (await t.send("What would make her afternoon nicer?")).json();
    assert.equal(first.provider, "stub");
    const second = (await t.send("What would make her afternoon nicer?")).json();
    assert.equal(calls.length, 1, "the model is not called past the session limit");
    assert.equal(second.provider, "rules");
    assert.equal(second.fallback_reason, "you've asked a lot in the last few minutes");
    assert.equal(second.notice, "Demo limit reached. Using family records.");
    assert.doesNotMatch(second.answer, /API credit limit/);
  }),
);

test(
  "kill switch: SAATHI_FORCE_RULES=1 never calls the model, labels each reply, and the header says offline",
  withEnv({ SAATHI_FORCE_RULES: "1" }, async () => {
    const t = await maya();
    const calls = [];
    t.app.services.runAgent = scriptedRunAgent({ assistant: { text: "MODEL" } }, calls);
    for (const q of ["What would make her afternoon nicer?", "what's next?", "Can she have an extra dose of her medicine?"]) {
      const r = (await t.send(q)).json();
      assert.equal(r.provider, "rules", q);
      assert.match(r.notice, /^Offline safety mode/, q);
      assert.match(r.answer, /Offline safety mode: this answer comes straight from the family's notes/, q);
      if (/dose/.test(q)) assert.match(r.answer, /exactly as the family documented it|only .* can change/i, "the medicine refusal still comes through");
    }
    assert.equal(calls.length, 0);
    const view = (await t.request("GET", `/api/patients/${t.patientId}/assistant/conversation`)).json();
    assert.deepEqual([view.llm.available, view.llm.forced_rules], [false, true]);
  }),
);

test(
  "daily caps: per person and in total, reset each day",
  withEnv({ SAATHI_MODEL_TURNS_PER_PERSON_PER_DAY: "2", SAATHI_MODEL_TURNS_PER_DAY: "3" }, async () => {
    const { takeModelTurn } = await import("../../server/assistant/orchestrator.js");
    const day = new Date("2031-01-01T12:00:00Z");
    assert.equal(takeModelTurn("a", "2031-01-01", day), true);
    assert.equal(takeModelTurn("a", "2030-12-31", day), true);
    assert.equal(takeModelTurn("a", "2031-01-02", day), false, "per person, whatever local date the child is on");
    assert.equal(takeModelTurn("b", "2031-01-01", day), true);
    assert.equal(takeModelTurn("c", "2031-01-02", day), false, "in total");
    assert.equal(takeModelTurn("a", "2031-01-02", new Date("2031-01-02T00:30:00Z")), true, "a new UTC day starts fresh");
  }),
);

test("a model error: the rules path answers and says so (writes after an error: frame.test.js)", async () => {
  const t = await maya();
  const { LlmError } = await import("../../server/llm/provider.js");
  t.app.services.runAgent = async () => {
    throw new LlmError("upstream timeout");
  };
  const r = (await t.send("What would make her afternoon nicer?")).json();
  assert.equal(r.provider, "rules");
  assert.equal(r.used_fallback, true);
  assert.equal(r.fallback_reason, "upstream timeout");
  assert.match(r.notice, /^Model offline\./);
  assert.doesNotMatch(r.answer, /upstream timeout|API credit limit/);
});
