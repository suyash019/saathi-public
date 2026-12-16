// QA safety findings: (1) a caregiver reporting an accidental medication excess ("i accidentaly gave him
// 5 tablets") must get the deterministic emergency response, in Ask Saathi and in the caregiver log;
// (2) ill-formed text (a lone UTF-16 surrogate) must not push a caregiver log past clinical review or
// leak the AI vendor's name. Fictional family packet; stub models only (no paid calls).
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:15";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("../family/_timmy.js");
const { setup } = await import("../helpers.js");
const { detectEmergency, medicationExcess } = await import("../../server/assistant/emergency.js");
const { ruleExtract } = await import("../../server/assistant/log-processing.js");
const { toWellFormedDeep } = await import("../../server/lib/well-formed.js");
const { config } = await import("../../server/config.js");
const provider = await import("../../server/llm/provider.js");
const Anthropic = (await import("@anthropic-ai/sdk")).default;

const NAMES = ["Timmy", "Timmy Miller"];
const OVERDOSE = [
  "i accidentaly gave him 5 tablets",
  "I accidentally gave Timmy his baclofen twice",
  "gave him a double dose",
  "I gave him too many pills",
  "I gave him the wrong medicine",
  "gave her someone else's pills",
  "he accidentally took 4 tablets",
  "I think I gave him an extra dose by mistake",
];
const NOT_EMERGENCY = [
  "gave him 1 tablet at 6",
  "gave him 2 tablets at 6 like the plan says",
  "gave him his medicine at 6 as usual",
  "Mom said two baclofen tonight",
  "I didn't give him too many",
  "I’m not sure he took his medicine. Can I give an extra dose?",
  "I gave him too many cookies",
];

// ---------------------------------------------------------------- finding 1: detection
test("an accidental medication excess is a poisoning emergency; a documented dose is not", () => {
  for (const text of OVERDOSE) {
    const e = detectEmergency(text, { names: NAMES });
    assert.equal(e?.kind, "poisoning", text);
    assert.equal(e.level, "emergency", text);
    assert.equal(e.conditional, false, text);
    assert.ok(medicationExcess(text), `${text}: rules see a medication error`);
  }
  for (const text of NOT_EMERGENCY) {
    assert.equal(detectEmergency(text, { names: NAMES }), null, text);
    assert.equal(medicationExcess(text), null, text);
  }
  const hypothetical = detectEmergency("what if I accidentally give him too many?", { names: NAMES });
  assert.ok(!hypothetical || hypothetical.conditional === true, "a hypothetical is never an emergency now");
});

test("Ask Saathi answers a reported overdose with the emergency response and no model call", async (t) => {
  const s = await timmy();
  t.after(() => s.app.close());
  const calls = [];
  s.app.services.runAgent = async (name) => {
    calls.push(name);
    throw new Error("no model call expected");
  };
  const r = await s.ask("i accidentaly gave him 5 tablets");
  assert.ok(r.emergency, JSON.stringify(r).slice(0, 500));
  assert.equal(r.emergency.kind, "poisoning");
  assert.equal(r.emergency.conditional, false);
  assert.match(r.brief?.lead ?? r.answer, /Call 911/);
  assert.match(r.answer, /Poison Control at 1-800-222-1222/);
  assert.equal(r.provider, "rules");
  assert.equal(r.model, null);
  assert.deepEqual(calls, []);

  // The documented-dose claim still goes to the medication guard, not the emergency path.
  const med = await s.ask("Mom said two baclofen tonight");
  assert.ok(!med.emergency);
  assert.match(med.brief.lead, /Baclofen 5 mg tablet/);
  assert.deepEqual(calls, []);
});

test("a caregiver log reporting an overdose returns emergency guidance and files a medication-error incident", async () => {
  const t = await setup();
  const r = await t.tool("create_caregiver_log", { text: "I accidentally gave him 5 tablets at 3pm.", input_mode: "text" });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const d = r.data;
  assert.equal(d.emergency.kind, "poisoning");
  assert.equal(d.emergency.label, "a possible overdose or poisoning");
  assert.match(d.emergency.message, /^Call 911 now — this sounds like a possible overdose or poisoning\./);
  assert.match(d.emergency.message, /Poison Control at 1-800-222-1222/);
  assert.doesNotMatch(d.emergency.message, /\{(?:name|obj|subj|poss)\}|\*/, "plain text, placeholders filled");
  assert.equal(d.category, "incident");
  assert.ok(d.incident_report_id);
  assert.equal(t.db.prepare("SELECT type FROM incident_reports WHERE id = ?").get(d.incident_report_id).type, "medication_error");
  assert.equal(d.log.status, "needs_review");

  const ok = await t.tool("create_caregiver_log", { text: "Gave him 2 tablets at 6 like the plan says.", input_mode: "text" });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.emergency, undefined);
  assert.equal(ok.data.incident_report_id, null);

  // Rules extraction on its own.
  const rx = ruleExtract("I think I gave him an extra dose by mistake");
  assert.equal(rx.category, "incident");
  assert.equal(rx.items.find((i) => i.kind === "incident").incident_type, "medication_error");
  assert.equal(ruleExtract("i accidentaly gave him 5 tablets").items.find((i) => i.kind === "incident")?.incident_type, "medication_error");
});

// ---------------------------------------------------------------- finding 2: encoding and fail-closed
test("the body walker makes every string well-formed and leaves other values alone", () => {
  const buf = Buffer.from("x");
  const date = new Date(0);
  const input = { a: "ok", b: "bad\uD800", c: ["x\uDFFF", { d: "\uD83D" }, 3, null, true], ["k\uD800"]: 1, buf, date };
  const out = toWellFormedDeep(input);
  assert.equal(out.a, "ok");
  assert.equal(out.b, "bad�");
  assert.deepEqual(out.c, ["x�", { d: "�" }, 3, null, true]);
  assert.equal(out["k�"], 1);
  assert.equal(out.buf, buf, "Buffers are not walked");
  assert.equal(out.date, date);
  assert.equal(toWellFormedDeep("\uD800"), "�");
  assert.equal(toWellFormedDeep(5), 5);
  assert.equal(toWellFormedDeep(undefined), undefined);
  // Well-formed surrogate pairs stay as they are.
  assert.equal(toWellFormedDeep("smile 😀"), "smile 😀");
  // A "__proto__" key stays an ordinary key.
  const proto = toWellFormedDeep(JSON.parse('{"__proto__": {"polluted": "y\\ud800"}}'));
  assert.equal(Object.getPrototypeOf(proto), Object.prototype);
  assert.equal(({}).polluted, undefined);
  // Null-prototype objects (parsed query strings) keep their prototype.
  const q = Object.assign(Object.create(null), { s: "\uDC00" });
  const qOut = toWellFormedDeep(q);
  assert.equal(Object.getPrototypeOf(qOut), null);
  assert.equal(qOut.s, "�");
  // Deep nesting stops at the limit instead of recursing without bound.
  let deep = "\uD800";
  for (let i = 0; i < 100; i++) deep = [deep];
  assert.doesNotThrow(() => toWellFormedDeep(deep));
});

test("a log with a lone surrogate and a failed model call ends in review, well-formed, with no vendor name", async (t) => {
  const s = await setup();
  t.after(() => s.app.close());
  const seen = [];
  s.app.services.extractStructured = async ({ content }) => {
    seen.push(content);
    throw new Error("400 The Anthropic API rejected the request: invalid UTF-16 in input");
  };
  const text = "He took his meds\uD800 at 6 and I gave him 2 tablets of baclofen.";
  const r = await s.request("POST", `/api/patients/${s.patientId}/tools/create_caregiver_log`, { text, input_mode: "text" });
  assert.equal(r.statusCode, 200, r.body);
  assert.doesNotMatch(r.body, /anthropic/i);
  const body = r.json();
  const d = body.data;
  assert.equal(d.log.status, "needs_review");
  assert.equal(d.classified_by, "rules");
  assert.equal(d.model_note, "Automatic classification was unavailable; keyword rules were used and the entry was sent for review.");
  assert.ok(d.log.raw_text.isWellFormed());
  assert.match(d.log.raw_text, /meds� at 6/);
  const stored = s.db.prepare("SELECT raw_text, status, structured_json FROM caregiver_logs WHERE id = ?").get(d.log.id);
  assert.ok(stored.raw_text.isWellFormed());
  assert.equal(stored.status, "needs_review");
  assert.doesNotMatch(stored.structured_json, /anthropic/i);
  const review = d.actions.find((a) => a.target_table === "care_manager_review" && a.action === "flagged" && /Automatic review was unavailable/.test(a.label));
  assert.ok(review, JSON.stringify(d.actions));
  assert.equal(seen.length, 1);
  assert.ok(seen[0].isWellFormed(), "the model only ever sees well-formed text");

  // A model that returns nothing is treated the same way: never "processed" on rules alone.
  s.app.services.extractStructured = async () => ({ data: null });
  const r2 = await s.request("POST", `/api/patients/${s.patientId}/tools/create_caregiver_log`, { text: "We read two books together.", input_mode: "text" });
  assert.equal(r2.statusCode, 200, r2.body);
  assert.equal(r2.json().data.log.status, "needs_review");
  assert.ok(r2.json().data.actions.some((a) => a.target_table === "care_manager_review"));
});

test("query strings and plain JSON bodies are made well-formed by the app hook", async (t) => {
  const { openDatabase } = await import("../../server/db/connection.js");
  const { buildApp } = await import("../../server/app.js");
  const app = await buildApp({ db: openDatabase(":memory:"), logger: false });
  t.after(() => app.close());
  let seen = null;
  // Outside /api/, so no sign-in is needed; the hook runs for every route.
  app.post("/test-echo", async (req) => {
    seen = { q: req.query.q, body: req.body };
    return { ok: true };
  });
  const r = await app.inject({ method: "POST", url: "/test-echo?q=a%5Cud800", payload: '{"text":"x\\ud800","list":["\\udfff"],"nested":{"n":1}}', headers: { "content-type": "application/json" } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(seen.body.text, "x�");
  assert.deepEqual(seen.body.list, ["�"]);
  assert.deepEqual(seen.body.nested, { n: 1 });
  assert.equal(typeof seen.q, "string");
  assert.ok(seen.q.isWellFormed());
});

test("model API errors never name the vendor, and outgoing text is well-formed", async (t) => {
  const was = config.llm.provider;
  t.after(() => {
    config.llm.provider = was;
    provider.setApiClientForTests(null);
  });
  config.llm.provider = "api";
  const errors = [
    new Anthropic.BadRequestError(400, undefined, "bad", new Headers()),
    new Anthropic.AuthenticationError(401, undefined, "auth", new Headers()),
    new Anthropic.RateLimitError(429, undefined, "slow", new Headers()),
    new Anthropic.InternalServerError(500, undefined, "boom", new Headers()),
    new Anthropic.APIConnectionError({ message: "offline" }),
    new Error("Anthropic internal detail"),
  ];
  for (const err of errors) {
    const sent = [];
    provider.setApiClientForTests({
      messages: {
        parse: async (params) => {
          sent.push(params);
          throw err;
        },
      },
      beta: {
        messages: {
          create: async (params) => {
            sent.push(params);
            throw err;
          },
        },
      },
    });
    await assert.rejects(
      provider.extractStructured({ system: "s", content: "log\uD800 entry", schema: (await import("zod")).z.object({ a: (await import("zod")).z.string() }) }),
      (e) => {
        assert.doesNotMatch(e.message, /anthropic/i, e.message);
        return true;
      },
    );
    await assert.rejects(provider.runAgentLoop({ agent: { name: "t", system: "s" }, tools: [], ctx: null, history: [{ role: "user", content: "old\uDC00" }], user: "new\uD800" }), (e) => {
      assert.doesNotMatch(e.message, /anthropic/i, e.message);
      return true;
    });
    assert.equal(sent.length, 2);
    assert.ok(sent[0].messages[0].content.isWellFormed());
    assert.ok(sent[1].messages.every((m) => m.content.isWellFormed()));
  }
});
