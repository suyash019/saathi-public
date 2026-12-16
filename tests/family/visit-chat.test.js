import test from "node:test";
import assert from "node:assert/strict";
import { visit } from "./_visit.js";
import { useTempDocumentsDir } from "../documents/doc-helpers.js";
import { historyForModel } from "../../server/assistant/conversation.js";

process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
useTempDocumentsDir();

test("the inline greeting, exact film dialogue, and recap use the current visit", async (t) => {
  const { app, ask, send, db, pid } = await visit();
  t.after(() => app.close());
  const hello = await ask("hellop");
  assert.match(hello.answer, /Saathi.*help/i);
  assert.deepEqual(hello.tool_trace, []);
  assert.doesNotMatch(hello.answer, /4:30 PM/);
  assert.ok(hello.suggestions.length);
  const park = await ask("Ruth can’t take us to the park today.");
  assert.match(park.answer, /Park with Ruth.*5:55 PM.*Step-free/is);
  assert.ok(park.alternatives?.task_id);
  const recap = await ask("What did we talk about earlier?");
  assert.match(recap.answer, /You wrote.*Ruth/);
  const shared = await ask("What did everyone else say today?");
  assert.match(shared.answer, /shared log.*private/s);
  assert.doesNotMatch(shared.answer, /Ruth/);
  const id = db.prepare("SELECT id FROM documents WHERE patient_id=? AND title LIKE '%School%'").get(pid).id;
  assert.match((await ask("Hey Saathi!", [id])).answer, /selected/);
  assert.match((await ask("How are you?", [id])).answer, /Thanks for asking/);
  await send("assistant/reset", {});
  assert.doesNotMatch((await ask("Recap this chat")).answer, /Ruth/);
});

test("the model keeps bounded recent exchanges even with long messages", () => {
  const turns = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: String(i) + " " + "x".repeat(1500) }));
  const history = historyForModel(turns);
  assert.ok(history.reduce((n, m) => n + m.content.length, 0) <= 6000);
  assert.equal(history[0].role, "user");
  assert.match(history.at(-1).content, /^29 /);
});

test("plain language, a tired child and a change of subject during an outing", async (t) => {
  const { app, ask } = await visit();
  t.after(() => app.close());
  const cases = [
    ["Hey, I'm taking over for a bit. What should I do first?", /4:30 PM/],
    ["Can you help me get ready for the call?", /speech therapy.*more/is],
    ["Ruth called out, any backup plan?", /5:55 PM/],
    ["Which one is easiest if he's tired?", /rest.*beanbag/is],
    ["How do I tell if he wants that?", /thumbs.up/i],
    ["What worked well for him at school?", /laughed.*music/i],
    ["How do I get his attention without rushing him?", /10 seconds/],
    ["What's the plan if things change?", /who can.t come.*how late/i],
  ];
  for (const [text, check] of cases) {
    const result = await ask(text);
    assert.match([result.brief.lead, ...result.brief.lines].join(" "), check);
  }
});
