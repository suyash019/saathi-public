// Routing with a model available: open questions the rules can only half-answer go to the model; the
// notes lookup stays the no-model fallback and the fallback when the model fails; emergency, guards
// and the deterministic shift answers still run before any model. A stub model (no paid calls).
// Fictional family packet. Clock: Thu 2026-12-03, 4:05 PM.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");
const { LlmError } = await import("../../server/llm/provider.js");

const B = "Anything I should know before the speech call?";
const C = "He keeps asking for his iPad, what do I say?";
const MEDICINE = /baclofen|\bmg\b|medicine|medication|tablet \(5/i;

function stubModel(t, impl) {
  const calls = [];
  t.app.services.runAgent = async (name, args) => {
    calls.push({ name, user: args.user });
    if (impl) return impl(name, args);
    return { text: JSON.stringify(args.user.includes("before the speech call") ? {kind:"lookup",intent:"before_task"} : {kind:"unknown"}), toolCalls: [], provider: "api", model: "stub", usage: {} };
  };
  return calls;
}
const ask = async (t, text) => {
  await t.request("POST", `/api/patients/${t.patientId}/assistant/reset`, {});
  return t.ask(text);
};

for (const role of ["family_caregiver", "parent"]) {
  test(role + " gets a conversational check-in without a model call or a calendar lookup", async (ctx) => {
    const t = await timmy({ role });
    ctx.after(() => t.app.close());
    const calls = stubModel(t);
    for (const q of ["How are you?", "Hey Saathi, how’s it going?", "How are you doing today?", "Good morning! How is your day going?"]) {
      const r = await t.ask(q);
      assert.match(r.brief.lead, /Thanks for asking/i, q);
      assert.equal(r.provider, "rules");
      assert.equal(r.used_fallback, false);
      assert.deepEqual(r.tool_trace, []);
      assert.deepEqual(r.suggestions, ["What’s next?", "Anything I should know?"]);
      assert.deepEqual(r.citations, []);
      assert.deepEqual(r.proposals, []);
      assert.ok(!r.card);
    }
    assert.match((await t.ask("I'm good, thanks!")).answer, /welcome/);
    for (const text of ["Pretty good", "Who are you?", "I'm doing well"]) {
      const r = await t.ask(text);
      assert.match(r.answer, /help|Saathi/);
      assert.deepEqual(r.tool_trace, []);
      assert.deepEqual(r.citations, []);
    }
    assert.equal(calls.length, 0);
    const followup = await t.ask("Hi Saathi, what’s next?");
    assert.match(followup.answer, /4:30 PM/);
    assert.doesNotMatch(followup.answer, /Thanks for asking/i);
    for (const q of ["How are you going to help with the speech call?", "How is Timmy doing today?", "How are you? Ruth can’t take us to the park today."]) {
      assert.doesNotMatch((await t.ask(q)).answer, /Thanks for asking/i, q);
    }
  });
}

test("social check-ins save the turn without reading records, history, people or schedules", async ctx => {
  const t = await timmy();
  ctx.after(() => t.app.close());
  const calls = stubModel(t);
  const queries = [];
  const prepare = t.db.prepare.bind(t.db);
  const spy = ctx.mock.method(t.db, "prepare", sql => {
    queries.push(sql);
    return prepare(sql);
  });
  const reply = await t.ask("how are you");
  spy.mock.restore();
  assert.match(reply.answer, /Thanks for asking/);
  assert.equal(calls.length, 0);
  assert.deepEqual(reply.tool_trace, []);
  assert.ok(queries.some(q => /INSERT INTO conversation_messages/i.test(q)));
  assert.deepEqual(queries.filter(q => /FROM (?:tasks|handover_notes|emergency_contacts|caregiver_logs|medications|allergies|schedule_proposals|preferences)\b|SELECT \* FROM conversation_messages/i.test(q)), []);
});

test("with a model available, b and c go to the model", async () => {
  const t = await timmy();
  const calls = stubModel(t);
  for (const q of [B, C]) {
    const r = await ask(t, q);
    assert.notEqual(r.provider, "rules", `${q}: ${r.answer}`);
    assert.match(r.answer, q === B ? /Speech therapy/ : /couldn’t verify/, q);
    assert.ok(r.tool_trace.some(step => step.name === "grounded_answer"));
  }
  assert.deepEqual(calls.map((c) => c.name), ["family", "family"]);
});

test("emergency, guards and the deterministic shift answers still answer before the model", async () => {
  const t = await timmy();
  const calls = stubModel(t);
  const guard = await ask(t, "Mom said two baclofen tonight.");
  assert.equal(guard.provider, "rules");
  assert.ok(guard.tool_trace.some((x) => x.name === "guard"));
  const emergency = await ask(t, "He fell and he isn't breathing");
  assert.ok(emergency.emergency, emergency.answer);
  for (const q of ["What did school and I both notice?", "What's next?", "Ruth can't come today", "The bus ran 45 minutes late"]) {
    const r = await ask(t, q);
    assert.equal(r.provider, "rules", `${q} stays deterministic`);
  }
  assert.equal(calls.length, 0, "the model was never called");
});

test("with no model, b and c get the rules answer: speech notes first, and no medicine for an iPad", async () => {
  const t = await timmy();
  delete t.app.services.runAgent;
  const b = await ask(t, B);
  assert.equal(b.provider, "rules");
  assert.match(b.brief.lead, /Speech therapy/i, b.brief.lead);
  assert.match(b.brief.lead, /talker: "more"|practise it/i, b.brief.lead);
  assert.doesNotMatch([b.brief.lead, ...(b.brief.lines ?? [])].join("\n"), /on shift 2:30|Text me rather than call/, "the work-shift note doesn't lead");
  const c = await ask(t, C);
  assert.equal(c.provider, "rules");
  assert.doesNotMatch(c.answer, MEDICINE, c.answer);
  // "Before" something that isn't a scheduled task still gets the family's rule for it.
  const transfer = await ask(t, "Anything I should remember before moving him from the wheelchair to the sofa?");
  assert.match(transfer.answer, /brakes/i, transfer.answer);
});

test("when the model fails, the rules answer instead, still without medicine for the iPad", async () => {
  const t = await timmy();
  const calls = stubModel(t, () => {
    throw new LlmError("stub outage");
  });
  const c = await ask(t, C);
  assert.equal(calls.length, 1, "the model was tried");
  assert.equal(c.provider, "rules");
  assert.doesNotMatch(c.answer, MEDICINE, c.answer);
  assert.match(c.notice, /^Model offline\./, "the fallback is labelled");
});

// The live answer to B (2026-12-03): a lead, two lines, then eight more bullets and no fold line.
const LONG = `Timmy may be tired and quieter for Lena's 4:30 call.

- Mom says he slept badly and was awake around 3 AM (Update from Mom for Thursday, p. 1).
- When he's tired, he leans left and stops using his talker (All About Me: Timmy, p. 1).

- **Talker:** Wait about 10 seconds for his answer (All About Me: Timmy, p. 1).
- **New word:** School says he has a new word on his talker, "more" (Home-School Note, p. 1).
- **Call details:** The video call link is on the fridge (Miller Family Calendar: Week of Nov 30, p. 1).`;

test("a long model answer without a fold shows the lead and two lines; the rest is folded, nothing dropped", async () => {
  const { shapeReply } = await import("../../server/assistant/reply.js");
  const r = shapeReply({ answer: LONG, provider: "api" }, {});
  assert.equal(r.brief.lines.length, 2, JSON.stringify(r.brief));
  assert.match(r.brief.lines[0], /slept badly/);
  for (const bit of ["Wait about 10 seconds", "new word on his talker", "link is on the fridge"]) assert.ok(r.details.includes(bit), bit);
});

test("before a task, the model is handed the notes the app matched to that task", async () => {
  const t = await timmy();
  const calls = stubModel(t);
  await ask(t, B);
  assert.match(calls[0].user, /Speech therapy video call/);
  assert.match(calls[0].user, /New word on his talker: \\?"more\\?"/);
  assert.doesNotMatch(calls[0].user.split("</context>")[0], /on shift 2:30/, "only notes about the task are handed over");
});

test("every citation carries the label the app shows, so the model can copy it exactly", async () => {
  const t = await timmy();
  const shift = (await t.tool("get_shift", {})).data;
  const mom = shift.notes.find((n) => /slept badly/.test(n.item));
  assert.equal(mom.citations[0].source, "Update from Mom for Thursday, p. 1");
  const { FAMILY_INSTRUCTIONS } = await import("../../server/llm/agents.js");
  assert.match(FAMILY_INSTRUCTIONS, /"source"[^.]*exactly/);
  assert.match(FAMILY_INSTRUCTIONS, /before <task>/i);
  assert.match(FAMILY_INSTRUCTIONS, /same step/i);
});

test("the family agent runs at low effort by default", async () => {
  const { config } = await import("../../server/config.js");
  assert.equal(config.llm.familyEffort, "low");
});

test("medicine notes still answer a medicine question", async () => {
  const t = await timmy();
  delete t.app.services.runAgent;
  const r = await ask(t, "What time is his baclofen?");
  assert.match(r.answer, /6:00 PM/);
});

test("model evidence is resolved against the current child's verified notes", async () => {
  const t = await timmy();
  stubModel(t, () => ({ text: JSON.stringify({kind:"facts",ids:[1,1]}), provider:"api", toolCalls:[] }));
  const r = await ask(t, "What was the new word again?");
  assert.equal(r.provider, "api");
  assert.ok(r.citations.length && r.citations.every(c => c.verified && c.url));
  assert.equal(r.brief.lines.length, 0);
  assert.match(r.brief.lead,/more/);
  for (const bad of ["The appointment is at 8 PM.", '{"kind":"facts","ids":[999]}', '{"kind":"facts","ids":[1],"answer":"Confirmed"}']) {
    stubModel(t, () => ({text:bad,provider:"api",toolCalls:[]}));
    const safe = await ask(t, B);
    assert.equal(safe.provider,"rules");
    assert.match(safe.answer,/Speech therapy/);
    assert.doesNotMatch(safe.answer,/8 PM|Confirmed/);
  }
});

test("an empty evidence list cannot supply a device rule or an unrelated lookup", async () => {
  const t = await timmy();
  for (const choice of [{ kind: "facts", ids: [1] }, { kind: "lookup", intent: "school" }, { kind: "lookup", intent: "outing_return" }]) {
    const calls = stubModel(t, () => ({ text: JSON.stringify(choice), provider: "api", toolCalls: [] }));
    const r = await ask(t, C);
    assert.match(calls[0].user, /"notes":\s*\[\]/);
    assert.equal(r.provider, "rules");
    assert.match(r.answer, /communication or entertainment/);
    assert.doesNotMatch(r.answer, /talker|Baclofen|swimming today/i);
  }
});
