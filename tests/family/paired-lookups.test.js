import test from "node:test";
import assert from "node:assert/strict";
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
const { visit } = await import("./_visit.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
useTempDocumentsDir();

const visible = r => [r.brief.lead, ...r.brief.lines].join(" ");

test("two questions are answered in order in one exchange, with evidence for both", async ctx => {
  const { app, ask, send } = await visit();
  ctx.after(() => app.close());
  app.services.runAgent = async () => assert.fail("both lookups are already resolved");
  const examples = [
    ["When is speech therapy, and what should I have ready for it?", /4:30 PM.*talker.*more/i],
    ["What did school say about lunch, and how did he sleep last night?", /half his lunch.*3 AM/i],
    ["What did Mom say about sleep? What did his teacher say about lunch?", /slept badly.*half his lunch/i],
    ["What helps with noise and how does he tell me yes?", /headphones.*thumbs-up/i],
    ["What's next, and what comes after that?", /4:30 PM.*Park with Ruth/i],
    ["When is dinner and when is the bath?", /6:00 PM.*6:45 PM/i],
    ["What time is dinner? What follows it?", /6:00 PM.*Bath/i],
    ["Who is Lena? When is the speech call?", /therapist.*4:30 PM/i],
    ["How does Timmy say yes, and what time is Lena’s call?", /thumbs.up.*4:30 PM/i],
    ["How is he doing today and how does Timmy say yes?", /laugh.*thumbs.up/i],
    ["When is his bath? And what did the teacher say about swimming?", /6:45 PM.*Swimming today/i],
  ];
  for (const [q, expected] of examples) {
    await send("assistant/reset", {});
    const r = await ask(q);
    assert.match(visible(r), expected, q);
    assert.equal(r.tool_trace.filter(x => x.name === "interpret").length, 2);
    assert.ok(r.citations.some(c => c.verified), q);
    assert.deepEqual(r.proposals, []);
    assert.equal((await send("assistant/conversation")).messages.length, 2);
  }
});

test("the two parts keep their author, source and separate uncertainty", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  const r = await ask("What did Dad say about sleep? What did Mom say about sleep?");
  assert.match(r.brief.lead, /couldn’t verify.*Dad/);
  assert.match(r.brief.lines[0], /Mom.*slept badly/);
  assert.match(r.notice, /Model offline/);
  const mixed = await ask("How can Saathi help, and what is coming up for him?");
  assert.match(visible(mixed), /family notes.*4:30 PM/);
  const read = await ask("What's on the calendar at 5 PM? Please don't change anything.");
  assert.match(visible(read), /Park with Ruth/);
  assert.deepEqual(read.proposals, []);
});

test("a second lookup becomes the reference for the next turn", async ctx => {
  const { app, ask } = await visit();
  ctx.after(() => app.close());
  await ask("When is bath? When is speech therapy?");
  assert.match(visible(await ask("What should I have ready for it?")), /talker.*more/i);
});
