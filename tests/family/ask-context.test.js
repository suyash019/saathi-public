import test from "node:test";
import assert from "node:assert/strict";
import { visit } from "./_visit.js";
import { profileTopic } from "../../server/assistant/chat-context.js";
import { useTempDocumentsDir } from "../documents/doc-helpers.js";

process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
useTempDocumentsDir();

const visible = (r) => [r.brief?.lead, ...(r.brief?.lines || [])].join(" ");
async function setup(t) {
  const v = await visit();
  t.after(() => v.app.close());
  return v;
}

for (const model of [true, false])
  test("profile and follow-ups with " + (model ? "a model returning unknown" : "no model"), async (t) => {
    const { app, ask, send } = await setup(t);
    let calls = 0;
    if (model)
      app.services.runAgent = async () => {
        calls++;
        return { provider: "stub", text: '{"kind":"unknown"}', toolCalls: [] };
      };
    for (const text of [
      "What can you tell me about Timmy? Hello?",
      "tell me anbout timmy",
      "Tell me abut him",
      "Could you tell me a bit aobut Timmy Miller?",
      "Can you give me a quick overveiw of my son?",
      "What should I know about Timmy as a new carer?",
      "Hi, tell me a little about Timmy Miller.",
      "Could you give me a quick overview of my son?",
      "What's he like?",
      "I'm new here. Can you tell me a little about him?",
      "Give me a summary of Timmy's needs",
      "I want to learn about Timmy",
      "What do I need to know about him?",
      "Hey Saathi, introduce me to Timmy please.",
    ]) {
      const r = await send("assistant/messages", { text, mode: "voice" });
      assert.match(visible(r), /Timmy Miller.*thumbs-up.*headphones/i, text);
      assert.ok(r.citations.length && r.citations.every((c) => c.verified));
      assert.ok(!r.decision && !r.proposals.length && !r.pending);
    }
    assert.match(visible(await ask("Tell me more")), /mango.*hand dryers/i);
    assert.match(visible(await ask("What else?")), /talker.*choices/i);
    assert.match(visible(await ask("What can you tell me about Timmy’s communication?")), /thumbs-up.*talker/i);
    assert.match(visible(await ask("What’s his favorite food?")), /mango/i);
    assert.match(visible(await ask("What does he enjoy?")), /mango/i);
    assert.match(visible(await ask("Tell me about Timmy’s dinner")), /Dinner.*6:00 PM/i);
    assert.match(visible(await ask("What can you tell me about his allergies?")), /fish.*kiwi/i);
    assert.equal(calls, 0, "verified profile and calendar lookups don't depend on model availability");
  });

test("a spelling slip in an introduction never changes its subject or drops a qualifier", () => {
  assert.equal(profileTopic("Give me an introductoin to Zoë", ["Zoë"]), "overview");
  for (const text of ["tell me anbout Tommy", "tell me about Timmy's lunch", "tell me anbout Timmy and dinner", "move reading before Timmy"]) {
    assert.notEqual(profileTopic(text, ["Timmy"]), "overview", text);
  }
});

test("a different name, only selected records, and no active preferences", async (t) => {
  const { db, pid, ask } = await setup(t);
  db.prepare("UPDATE patients SET display_name='Zoë Lee',preferred_name='Zoë' WHERE id=?").run(pid);
  const r = await ask("Um, can you tell me about Zoë Lee, please?");
  assert.match(visible(r), /Zoë Lee.*thumbs-up/);
  const doc = db.prepare("SELECT id FROM documents WHERE patient_id=? AND title LIKE '%School%'").get(pid);
  const scoped = await ask("Tell me about Zoë", [doc.id]);
  assert.ok(scoped.citations.length && scoped.citations.every((c) => c.verified && c.document_id === doc.id));
  assert.doesNotMatch(scoped.answer, /thumbs-up|dal with rice/i);
  db.prepare("UPDATE preferences SET record_status='superseded' WHERE patient_id=?").run(pid);
  assert.match((await ask("Who is Zoë?")).answer, /No verified personal preferences/);
});

test("rides, role descriptions, different providers and unnamed helpers use the live plan", async (t) => {
  const { ask, send, db, pid } = await setup(t);
  const state = () => db.prepare("SELECT id,status,start_at FROM tasks WHERE patient_id=? ORDER BY id").all(pid);
  const before = state();
  for (const text of [
    "Our neighbour can't take him today",
    "I just heard from Ruth. She's stuck at work. Who else can take him?",
    "Ruth can't give him a ride",
    "Ruth has to miss the outing",
    "Ruth can no longer drive us",
    "Ruth can't do the park run anymore",
  ]) {
    const r = await ask(text);
    assert.match(visible(r), /Park with Ruth.*5:55 PM.*step-free.*art at home/i, text);
    assert.ok(r.alternatives?.task_id);
  }
  const speech = await ask("Ruth is coming, Lena can't make the video appointment.");
  assert.match(visible(speech), /speech therapy.*4:30 PM/i);
  assert.ok(!speech.alternatives);
  await send("assistant/reset", {});
  assert.match((await ask("She cancelled")).answer, /Who do you mean/);
  assert.match(visible(await ask("Ruth")), /Park with Ruth/);
  for (const text of ["We lost our ride to the park", "What if the park visit falls through?"]) {
    const r = await ask(text);
    assert.match(visible(r), /Park with Ruth.*unchanged.*5:55 PM.*step-free/i);
    assert.ok(!r.decision && !r.alternatives);
  }
  for (const text of [
    "Ruth told me Timmy is sick",
    "Ruth and Lena both cancelled",
    "She can't take her pills",
    "Ruth didn't cancel",
    "Ruth's running 15 minutes late",
  ]) {
    const r = await ask(text);
    assert.ok(!r.alternatives && !r.decision, text);
  }
  const other = await ask("Ruth can't take us to the library today");
  assert.match(visible(other), /couldn’t match.*unchanged.*Park with Ruth/i);
  assert.ok(!other.decision && !other.alternatives);
  assert.deepEqual(state(), before);
});

test("a renamed activity and two helpers with the same first name need a full match", async (t) => {
  const { ask, db, pid } = await setup(t);
  db.prepare(
    "UPDATE emergency_contacts SET name=CASE relationship WHEN 'Dad' THEN 'Alex Chen' ELSE 'Alex Reid' END WHERE patient_id=? AND (relationship='Dad' OR name LIKE 'Ruth %')",
  ).run(pid);
  db.prepare("UPDATE tasks SET title='Pottery with Alex Reid',requirement_id=NULL WHERE patient_id=? AND title='Park with Ruth'").run(pid);
  const uncertain = await ask("Alex can't make it today.");
  assert.match(uncertain.answer, /full name/);
  assert.ok(!uncertain.decision && !uncertain.alternatives);
  const r = await ask("Alex Reid");
  assert.match(visible(r), /Pottery with Alex Reid.*5:00 PM/);
  assert.doesNotMatch(r.answer, /Ruth/);
  assert.doesNotMatch(visible(await ask("Alex Chen can't make it today.")), /Without Alex, .*Pottery/);
});

test("a missing family decision offers the original question, ordinary curiosity never drafts a message", async (t) => {
  const { ask, app } = await setup(t);
  app.services.runAgent = async () => ({ provider: "stub", text: '{"kind":"unknown"}', toolCalls: [] });
  const question = "Can I invite his friend after dinnr?";
  const r = await ask(question);
  assert.ok(r.card.draft.text.endsWith(question));
  assert.ok(!r.proposals.length && !r.decision);
  const social = await ask("Is Timmy friendly?");
  assert.match(visible(social), /don’t say whether Timmy is friendly.*10 seconds/);
  assert.ok(!social.card?.draft && !social.notice);
  assert.doesNotMatch(social.answer, /quick question|anything about friend\b/i);
  const observation = await ask("He is friendly");
  assert.notEqual(observation.frame?.intent, "personal_question");
});

test("profile evidence preserves qualifications and excludes unverified and disputed passages", async () => {
  const { personalQuestion, personalAnswer } = await import("../../server/assistant/personal-question.js");
  const question = personalQuestion("Is Mei friendly?", ["Mei"]);
  const quote = "Mei is friendly with people she knows, but may not want to talk to strangers.";
  const row = { kind: "preference", category: "communication", citations: [{ verified: true, document_id: "doc", quote }] };
  const r = personalAnswer(question, [row], "Mei");
  assert.deepEqual(r.brief.lines, ["“" + quote + "”"]);
  assert.equal(r.citations[0].quote, quote);
  const without = personalAnswer(
    question,
    [
      { ...row, status: "conflict" },
      { ...row, citations: [{ verified: false, document_id: "doc", quote }] },
    ],
    "Mei",
  );
  assert.deepEqual(without.citations, []);
  assert.doesNotMatch(without.answer, /friendly|strangers/);
});
