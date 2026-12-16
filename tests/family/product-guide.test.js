import test from "node:test";
import assert from "node:assert/strict";
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
const { visit } = await import("./_visit.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
useTempDocumentsDir();

function publicAnswer(reply, expected) {
  assert.match(reply.answer, expected);
  assert.deepEqual(reply.citations, []);
  assert.deepEqual(reply.tool_trace, []);
  assert.deepEqual(reply.proposals, []);
  assert.ok(!reply.card);
  assert.doesNotMatch(reply.answer, /Timmy|Miller|baclofen|couldn.t verify/i);
}

test("ordinary onboarding and feedback use short, verified product copy", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  app.services.runAgent = async () => assert.fail("product FAQs need no model");
  for (const [question, expected] of [
    ["What is Saathi?", /coordinate a child’s day/],
    ["How can Saathi help?", /What’s left today/],
    ["Why is Saathi terrible?", /What went wrong/],
    ["Why should I trust you?", /Why \/ sources/],
    ["How do I upload a file?", /Add record/],
    ["How do approvals work?", /draft/],
    ["How can I see my notes?", /Ask selected/],
    ["Why are you so slow?", /Sorry for the wait/],
    ["Can you book a taxi?", /can’t make it/],
    ["Can you help if the internet goes down?", /previously saved information/],
    ["Can you walk me through the app?", /family notes/],
    ["What is Saathi and how can it help me plan my day?", /coordinate a child’s day/],
  ]) {
    const r = await ask(question);
    publicAnswer(r, expected);
    assert.equal(r.provider, "rules");
    assert.equal(r.used_fallback, false);
    assert.ok(!r.notice);
  }
});

test("offline answers distinguish help, calendar and the family's notes", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  for (const q of ["What is Saathi?", "Could you give me a quick tour of this app?"]) {
    const reply = await ask(q);
    publicAnswer(reply, /plan/);
    assert.equal(reply.notice, "Model offline. Using built-in help.");
  }
  assert.equal((await ask("When is Lena’s call?")).notice, "Model offline. Using the calendar.");
  assert.equal((await ask("How is Timmy doing today?")).notice, "Model offline. Checked family records.");
});

test("model status, offline capabilities and getting started need no family lookup", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  for (const q of ["Is AI turned on?", "Which model are you using?", "Why are you offline?", "Are you online right now?"]) {
    const reply = await ask(q);
    publicAnswer(reply, /still check shared notes/);
    assert.match(reply.notice, /^Model offline/);
  }
  for (const q of ["What if I lose signal?", "Can you check shared records offline?", "What can you do without AI?"]) {
    publicAnswer(await ask(q), /Without internet/);
  }
  publicAnswer(await ask("I don’t know what to ask."), /What’s left today/);
  publicAnswer(await ask("Where did this answer come from?"), /Why \/ sources/);
  publicAnswer(await ask("Why didn’t you use the model?"), /straightforward lookups/);
  app.services.familyModel = "apple-local";
  app.services.runAgent = async () => assert.fail("status does not need inference");
  const status = await ask("Is the model working?");
  publicAnswer(status, /On-device AI is configured/);
  assert.equal(status.notice, undefined);
  assert.equal(status.provider, "rules");
});

test("a less familiar app question gets a single topic choice, without family context", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  await ask("When is speech therapy?");
  const q = "Could you give me a quick tour of this app?";
  const calls = [];
  const replies = ['{"topic":"examples"}', '{"topic":"records"}', "A made-up capability"];
  app.services.runAgent = async (name, args) => {
    calls.push([name, args.user, Object.keys(args).sort()]);
    return { provider: "api", model: "fixture", text: replies.shift(), toolCalls: [] };
  };
  for (let i = 0; i < 3; i++) {
    const r = await ask(q);
    assert.equal(calls.length, i + 1);
    assert.deepEqual(calls[i], ["family_guide", q, ["onEvent", "user"]]);
    publicAnswer(r, /What’s left today/);
    assert.equal(r.provider, i === 0 ? "api" : "rules");
    assert.ok(!r.notice, "an unmatched topic is not an outage");
  }
});

test("app mentions and criticism leave actual care questions intact", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  for (const [q, answer] of [
    ["This is awful. When is Lena's call?", /4:30 PM/],
    ["Does Saathi know if he ate lunch?", /half his lunch/i],
    ["This is wrong, what time is dinner?", /6:00 PM/],
    ["What did Saathi say about his school day?", /laughed a lot in music/i],
    ["What did Saathi say about lunch at school?", /half his lunch/i],
    ["How does Timmy feel today?", /laughed a lot in music/i],
  ]) {
    const r = await ask(q);
    assert.match(r.answer, answer);
    assert.ok(r.citations.some(c => c.verified), q);
  }
  const note = await ask("He had an awful night.");
  assert.match(note.answer, /add this to today.s notes/i);
});

test("an incidental word match is not enough to answer an unrelated question", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  for (const q of ["What do my car brakes cost?", "Who is on the cover of Vogue this month?"]) {
    const r = await ask(q);
    assert.deepEqual(r.citations, []);
    assert.doesNotMatch(r.answer, /wheelchair|school note/i);
    assert.deepEqual(r.proposals, []);
  }
});
