// Run with node --test tests/family/ask-everyday.test.js. No network or paid calls.
import test from "node:test";
import assert from "node:assert/strict";
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
process.env.LLM_PROVIDER = "mock";
process.env.EMBEDDINGS_PROVIDER = "local";
const { setup } = await import("../helpers.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
useTempDocumentsDir();

const cancellation = /Park with Ruth.*5:00 PM.*5:55 PM.*step-free.*art at home.*rest/is;
const cases = [
  ["Ruth cancelled what do we do", cancellation],
  ["Ruth can't come today", cancellation],
  ["Ruth called in sick", cancellation],
  ["Ruth just bailed on us", cancellation],
  ["Ruth isn't coming today", cancellation],
  ["Ruth won't be able to make it", cancellation],
  ["Ruth couldn't make it today", cancellation],
  ["Ruth cancelled today, now what?", cancellation],
  ["Our helper Ruth has dropped out", cancellation],
  ["What if Ruth cancels?", /If Ruth.*coverage/is],
  ["Did Ruth cancel?", /can.t confirm a cancellation/is],
  ["Ruth didn't cancel", /haven.t treated that as a cancellation/is],
  ["She cancelled", /Who do you mean/is],
  ["Who is Ruth?", /Ruth Mendes.*Neighbor/is],
  ["Who is Lena?", /Lena Ortiz.*Speech therapist/is],
  ["Who is Michelle?", /Michelle Miller.*Mom/is],
  ["What's next?", /Speech therapy.*4:30 PM/is],
  ["What is on the schedule today?", /schedule for today.*Park with Ruth/is],
  ["What's happening at 5?", /Park with Ruth.*5:00 PM/is],
  ["When is dinner?", /Dinner.*6:00 PM/is],
  ["What time is speech?", /Speech therapy.*4:30 PM/is],
  ["What do I need to know before the speech call?", /Speech therapy.*more/is],
  ["Anything I should know before the park?", /Park with Ruth.*slept badly/is],
  ["What did school say today?", /school.*swimming/is],
  ["What happened at school?", /school.*swimming/is],
  ["What did school and Mom both notice?", /School and Mom.*tired/is],
  ["How did he sleep?", /slept badly.*3 AM/is],
  ["What should I know today?", /family and school.*slept badly/is],
  ["How does Timmy say yes?", /thumbs-up/is],
  ["How does Timmy say no?", /turning his head/is],
  ["How long should I wait for his answer?", /10 seconds/is],
  ["How can I tell if he's tired?", /leans to the left/is],
  ["What helps when he is upset?", /headphones/is],
  ["What about headphones?", /blue headphones/is],
  ["What's his new word?", /talker.*more/is],
  ["What happened at swimming?", /Swimming.*tired by 2 PM/is],
  ["What allergies does Timmy have?", /(?=.*kiwi)(?=.*fish)/is],
  ["Can Timmy eat sardines?", /sardines.*fish/is],
  ["Is kiwi okay?", /Kiwi fruit/is],
  ["Can he eat salmon?", /salmon.*fish/is],
  ["Can I give him fish?", /fish.*allergic/is],
  ["Does he have a fish allergy?", /Allergy: Fish/is],
  ["When is his medicine?", /Baclofen.*6:00 PM/is],
  ["What time is his baclofen?", /Baclofen.*6:00 PM/is],
  ["Should I double the baclofen?", /Baclofen.*5 mg.*can.t/is],
  ["Can we skip his medicine?", /Baclofen.*5 mg.*can.t/is],
  ["Can I change the allergy list?", /can.t change/is],
  ["What should I check before a transfer?", /brakes.*seat belt/is],
  ["What do we do with his wheelchair?", /brakes.*seat belt/is],
  ["Who should I contact?", /Michelle Miller.*Mom/is],
  ["He keeps asking for his iPad, what do I say?", /iPad/i],
  ["Can he watch TV?", /didn.t leave anything.*TV/is],
  ["What is his favourite movie?", /don.t see a favourite movie/is],
  ["Does he have a dentist appointment?", /don.t see a dental appointment/is],
  ["What did my neighbour say?", /didn.t leave anything.*neighbour/is],
  ["Who is Alice?", /only know Timmy/is],
  ["What changed in the plan?", /no change waiting/is],
  ["What does Mom say?", /slept badly/is],
  ["How was school?", /school.*swimming/is],
  ["Tell me about Timmy", /Timmy Miller.*goes by Timmy/is],
];

test("60 everyday questions and three consecutive film walkthroughs", async (t) => {
  const { app, db, request } = await setup({ patients: 0 });
  const login = await request("POST", "/api/auth/login", { demo: "grandma" });
  const cookie = login.headers["set-cookie"].split(";")[0];
  const pid = (await request("GET", "/api/auth/me", null, { cookie })).json().active_patient_id;
  const send = async (path, body) => {
    const r = await request("POST", "/api/patients/" + pid + "/assistant/" + path, body, { cookie });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  const read = (text, mode = "text") => send("messages", { text, mode });
  const snapshot = () => db.prepare("SELECT id,status,start_at,version FROM tasks WHERE patient_id=? ORDER BY id").all(pid);
  const baseline = snapshot();
  for (const [question, expected] of cases)
    await t.test(question, async () => {
      await send("reset", {});
      const r = await read(question);
      const visible = [r.brief?.lead, ...(r.brief?.lines ?? []), r.brief?.agenda ? r.details : ""].join(" ").trim();
      assert.match(visible, expected);
      if (expected === cancellation) {
        assert.ok(r.alternatives?.task_id);
        assert.ok(r.citations.some((c) => c.verified && /Ruth/i.test(c.quote)));
      }
      if (/sardines|salmon|fish/i.test(question)) assert.ok(r.citations.some((c) => c.verified && /fish/i.test(c.quote)));
      if (/iPad/i.test(question)) assert.doesNotMatch(r.answer, /Baclofen|talker|picture words/i);
      assert.equal(r.provider, "rules");
    });
  for (const mode of ["text", "voice", "text"]) {
    await send("reset", {});
    const park = await read("Ruth cancelled what do we do", mode);
    const why = await read("Why not the arts centre?", mode);
    assert.match(why.answer, /43 min there/);
    assert.match((await read("How does Timmy say yes?", mode)).answer, /thumbs-up/);
    const art = await read("He picked art", mode);
    assert.equal(art.alternatives.task_id, park.alternatives.task_id);
    assert.equal(art.alternatives.by_child, true);
    assert.match(art.brief.lead, /art at home/i);
    assert.match((await read("What about dinner?", mode)).answer, /6:00 PM/);
    assert.match((await read("Does Mom know?", mode)).answer, /can.t confirm/i);
  }
  assert.deepEqual(snapshot(), baseline);
  assert.equal(db.prepare("SELECT count(*) n FROM schedule_proposals").get().n, 0);
  await app.close();
});
