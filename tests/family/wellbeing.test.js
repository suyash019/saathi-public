import test from "node:test";
import assert from "node:assert/strict";
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";
const { timmy } = await import("./_timmy.js");
const { wellbeingScope } = await import("../../server/assistant/chat-context.js");
const question = "how is Timmy doing today";

test("communication cues and waking times lead with the relevant source, including in voice mode", async ctx => {
  const t = await timmy();
  ctx.after(() => t.app.close());
  t.app.services.runAgent = () => assert.fail("the family note directly answers this question");
  for (const [text, expected, unrelated] of [
    ["How does he signal yes and no?", /thumbs.up.*head away/i, /mango/i],
    ["When was he awake overnight?", /3 AM/i, /on shift/i],
    ["What time did he wake up last night according to Mum?", /3 AM/i, /on shift/i],
  ]) {
    const res = await t.request("POST", "/api/patients/" + t.patientId + "/assistant/messages", { mode: "voice", text });
    assert.equal(res.statusCode, 200);
    const r = res.json();
    assert.match([r.brief.lead, ...r.brief.lines].join(" "), expected);
    assert.ok(r.citations.some(c => c.verified && expected.test(c.quote)));
    assert.doesNotMatch(r.answer, unrelated);
    assert.deepEqual(r.proposals, []);
  }
});

test("a check-in refers to this child and date, with any narrower subject left to its own lookup", () => {
  for (const q of ["I’m fine thanks. How’s Timmy?", "Can you catch me up on his day so far?"])
    assert.equal(wellbeingScope(q, ["Timmy"]), "all", q);
  for (const q of ["How is Ruth doing today?", "How are you?", "How was he yesterday?", "How is Timmy doing with speech?",
    "How is he doing tomorrow?", "How is Timmy doing today and when is dinner?", "How does Timmy say yes?"]) {
    assert.equal(wellbeingScope(q, ["Timmy"]), null, q);
  }
});

test("a school-specific preparation request stays on the named appointment and source", async ctx => {
  const t = await timmy();
  ctx.after(() => t.app.close());
  const r = await t.ask("Before seeing Lena what should we remember from school?");
  assert.match(r.answer, /speech therapy.*talker.*more/i);
  assert.doesNotMatch(r.answer, /on shift|other notes|rather than call/i);
  assert.ok(r.citations.some(c => c.verified && /talker/.test(c.quote)));
});

for (const role of ["parent", "family_caregiver"]) {
  test(role + " gets dated observations instead of a keyword search for doing", async ctx => {
    const t = await timmy({ role });
    ctx.after(() => t.app.close());
    for (const q of [question, "How’s Timmy doing?", "How is he feeling today?", "How has his day been?", "How’s my child?"]) {
      const r = await t.ask(q);
      const visible = [r.brief.lead, ...r.brief.lines].join(" ");
      assert.match(visible, /School.*laughed.*music/i, q);
      assert.match(visible, /Mom.*slept badly/i, q);
      assert.doesNotMatch(r.answer, /anything about|pharmacy|on shift|text me/i);
      assert.ok(r.citations.length >= 2);
      assert.deepEqual(r.proposals, []);
    }
    const school = await t.ask("How is Timmy doing at school today?");
    assert.match(school.answer, /tired by 2 PM/);
    assert.doesNotMatch(school.answer, /Mom|slept badly/);
    const home = await t.ask("How is he doing at home?");
    assert.match(home.answer, /slept badly/);
    assert.doesNotMatch(home.answer, /School|music/);
    t.db.prepare("UPDATE handover_notes SET note_date='2026-12-02' WHERE patient_id=?").run(t.patientId);
    const empty = await t.ask(question);
    assert.match(empty.answer, /don’t have an update/);
    assert.deepEqual(empty.citations, []);
    assert.doesNotMatch(empty.answer, /laughed|slept badly|tired/);
  });
}

test("the family model sees observations, and its selection keeps the original text and source", async ctx => {
  const t = await timmy();
  ctx.after(() => t.app.close());
  const calls = [];
  t.app.services.runAgent = async (agent, args) => {
    calls.push({agent, user: args.user});
    return { text: '{"kind":"facts","ids":[1]}', provider: "api", toolCalls: [] };
  };
  const r = await t.ask(question);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agent, "family");
  assert.match(calls[0].user, /laughed a lot in music/);
  assert.match(calls[0].user, /tired by 2 PM/);
  assert.doesNotMatch(calls[0].user, /on shift|rather than call|baclofen/i);
  assert.equal(r.provider, "api");
  assert.match(r.brief.lead, /School.*laughed/);
  assert.match(r.brief.lines.join(" "), /Mom.*slept badly/);
  assert.ok(r.citations.length && r.citations.every(c => c.verified && c.url));
  t.app.services.runAgent = async () => ({ text: '{"kind":"unknown"}', provider: "api", toolCalls: [] });
  const fallback = await t.ask(question);
  assert.equal(fallback.used_fallback, true);
  assert.match(fallback.brief.lead, /School.*laughed/);
});

test("food preferences and calming aids retain different meanings in model and offline answers", async ctx => {
  const { preferenceEvidence } = await import("../../server/assistant/note-focus.js");
  const rows = [
    { kind: "preference", category: "comfort", text: "Piano songs help with quiet time." },
    { kind: "preference", category: "food_like", text: "Pears and toast" },
    { kind: "today", text: "Had pasta for lunch." },
  ];
  assert.deepEqual(preferenceEvidence("What foods does she like?", rows), [rows[1]]);
  assert.equal(preferenceEvidence("Does she enjoy eating strawberries?", rows), null);
  assert.deepEqual(preferenceEvidence("What’s her favorite song?", rows), []);
  const song = { kind: "preference", category: "comfort", text: "Her favourite song is Twinkle Twinkle." };
  assert.deepEqual(preferenceEvidence("What’s her favorite song?", [...rows, song]), [song]);
  const t = await timmy();
  ctx.after(() => t.app.close());
  const q = "Do the notes say what his favourite song is called?";
  const offline = await t.ask(q);
  assert.doesNotMatch(offline.answer, /counting songs|headphones/);
  assert.deepEqual(offline.citations, []);
  t.app.services.runAgent = async () => ({ text: '{"kind":"facts","ids":[1]}', provider: "api", toolCalls: [] });
  const model = await t.ask(q);
  assert.doesNotMatch(model.answer, /counting songs|headphones/);
  assert.deepEqual(model.citations, []);
});
