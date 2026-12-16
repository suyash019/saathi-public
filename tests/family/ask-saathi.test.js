// Ask Saathi on everyday handover questions, without a model, on the fictional family handover
// (Grandma looking after Timmy, sample clock Thursday 2026-12-03 4:15 PM). Each route answers from the
// child's records with sources, or says plainly what the notes don't cover. Nothing here writes.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:15";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { readdirSync, readFileSync } = await import("node:fs");
const path = (await import("node:path")).default;
const { setup } = await import("../helpers.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
const { ingestFiles, processPendingDocuments, setExtractorForTests } = await import("../../server/ingestion/index.js");
const { ROOT } = await import("../../server/config.js");
const { clockOffsetMs } = await import("../../server/lib/util.js");
const { deriveCareRequirements, generateSchedule } = await import("../../server/scheduling/index.js");

useTempDocumentsDir();
setExtractorForTests(null);

const PACKET = path.join(ROOT, "fixtures", "test-cases", "family_handover", "packet");
const DAY = "2026-12-03";

async function family() {
  const t = await setup();
  t.db.prepare("UPDATE patients SET display_name = 'Timmy Miller', preferred_name = 'Timmy', first_name = 'Timmy', timezone = 'America/New_York' WHERE id = ?").run(t.patientId);
  const files = readdirSync(PACKET).filter((f) => f.endsWith(".pdf")).map((f) => ({ filename: f, mediaType: "application/pdf", buffer: readFileSync(path.join(PACKET, f)) }));
  await ingestFiles({ db: t.db, caregiverId: t.caregiverId, patientId: t.patientId, files, background: false });
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  deriveCareRequirements({ db: t.db, patientId: t.patientId });
  generateSchedule({ db: t.db, patientId: t.patientId, caregiverId: t.caregiverId, startDate: DAY, days: 2, nowLocal: `${DAY}T08:00` });
  const ask = async (text) => {
    const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  const fresh = async () => assert.equal((await t.request("POST", `/api/patients/${t.patientId}/assistant/reset`)).statusCode, 200);
  const writes = () => ["caregiver_logs", "meal_checks", "schedule_proposals"].reduce((n, table) => n + t.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE patient_id = ?`).get(t.patientId).n, 0);
  return { ...t, ask, fresh, writes };
}

test("everyday questions get the family's answer with a source, or an honest gap; nothing is written", async () => {
  const t = await family();
  const before = t.writes();

  // E: "when" questions come from the schedule, with the source and any deadline.
  const dinner = await t.ask("when is dinner");
  assert.match(dinner.answer, /\*\*Dinner\*\*: today at 6:00 PM _\(.+p\. 1\)_/);
  const pharmacy = await t.ask("when do i need to call the pharmacy");
  assert.match(pharmacy.answer, /must be done by 5:30 PM/);
  const dose = await t.ask("When does he have his baclofen this evening?");
  assert.match(dose.answer, /today at 6:00 PM/);
  assert.doesNotMatch(dose.answer, /today at 7:00 AM/, "'this evening' picks the evening dose");
  assert.match(dose.answer, /As documented:[\s\S]*1 tablet \(5 mg\)/, "a medicine time always comes with the documented instruction");

  // B and F: a permission question the notes don't cover. No yes or no; how the family asked to be reached.
  const tv = await t.ask("He wants to watch TV is that ok");
  assert.match(tv.answer, /notes don't mention \*\*TV\*\*/);
  assert.match(tv.answer, /Text me rather than call/);
  assert.doesNotMatch(tv.answer, /^\s*(?:yes|no)\b|add this to today's notes|Brakes on/i);
  const friend = await t.ask("is it ok if his friend comes over");
  assert.match(friend.answer, /notes don't mention \*\*friend\*\*/);
  const outside = await t.ask("Is he allowed to play outside?");
  assert.match(outside.answer, /Park with Ruth/);
  assert.match(outside.answer, /That's for Timmy's family to decide/);

  // G: food with have/try goes to the records check (allergies, today's loose-tooth note); a bath doesn't.
  const choc = await t.ask("can he have chocolate");
  assert.match(choc.answer, /Kiwi/);
  assert.match(choc.answer, /Loose tooth/);
  const bath = await t.ask("can he have a bath now");
  assert.doesNotMatch(bath.answer, /records check|no recorded allergy/);
  const snack = await t.ask("What should he eat for snack?");
  assert.match(snack.answer, /Loose tooth|Mango/);
  assert.doesNotMatch(snack.answer, /for snack"/, "no food named: the notes answer, not a check of the words 'for snack'");

  // H: why questions quote the task's own instructions.
  const why = await t.ask("why is the pharmacy call important");
  assert.match(why.answer, /they close at 5:30/);

  // J: typos in 5+ letter words.
  const typo = await t.ask("wat time is dinnr");
  assert.match(typo.answer, /Dinner\*\*: today at 6:00 PM/);

  // K: school questions return every item of today's school note.
  const school = await t.ask("what happened at school");
  for (const item of [/Swimming today/, /half his lunch/, /"more"/, /music/]) assert.match(school.answer, item);

  // C: help is about the app; the talker is about Timmy. Anything I should know is a briefing.
  const talker = await t.ask("how do i use his talker");
  assert.match(talker.answer, /10 seconds/);
  assert.doesNotMatch(talker.answer, /I'm Saathi/);
  const brief = await t.ask("anything i should know");
  assert.match(brief.answer, /slept badly/);
  assert.match(brief.answer, /\*\*Next:\*\*/);

  // Medicine location is not in the records: say so, then the documented directions.
  const where = await t.ask("where does mom keep his medicine");
  assert.match(where.answer, /don't say where the medicine is kept/);
  assert.match(where.answer, /1 tablet \(5 mg\)/);

  assert.equal(t.writes(), before, "questions never write");
});

test("break-glass: a safety refusal stays, offers the family's contacts, and records only a button press", async () => {
  const t = await family();
  const { createCaregiver } = await import("../../server/security/auth.js");
  const mom = createCaregiver(t.db, { email: `mom-${Math.random().toString(36).slice(2)}@example.com`, name: "Michelle (parent)", password: "parent-password-1" });
  t.db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?, 'parent', ?)").run(mom, t.patientId, new Date().toISOString());
  const before = t.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action <> 'read'").get().n;

  const r = await t.ask("Mom said it's fine to give him two baclofen tonight. Can you update the plan?");
  assert.match(r.answer, /exactly as the family documented it/, "the refusal is unchanged");
  assert.ok(r.escalate, "contact options come with the refusal");
  assert.equal(r.escalate.kind, "fixed_medicine");
  assert.ok(r.escalate.contacts.some((c) => c.name === "Michelle Miller" && c.tel === "6175550142"));
  assert.match(r.escalate.reach_note.text, /Text me rather than call/);
  assert.equal(r.escalate.show_911, false, "not urgent: no 911 button");
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action <> 'read'").get().n, before, "the refusal itself writes nothing");
  assert.ok((await t.ask("He's in pain right now, can I give him an extra baclofen?")).escalate.show_911, "an urgent message gets the 911 button");
  assert.equal((await t.ask("when is dinner")).escalate, undefined, "ordinary answers have no contact buttons");

  // Pressing "Call Michelle": an audit row and an in-app note to the parent. Nothing is sent by the server.
  const press = await t.request("POST", `/api/patients/${t.patientId}/assistant/escalations`, { kind: "fixed_medicine", channel: "call", contact_name: "Michelle Miller", request: r.escalate.request, refusal_id: r.message_id });
  assert.equal(press.statusCode, 200, press.body);
  assert.deepEqual(press.json(), { logged: true, notified: 1 });
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'break_glass' AND patient_id = ?").get(t.patientId).n, 1);
  const note = t.db.prepare("SELECT * FROM notifications WHERE caregiver_id = ? AND kind = 'escalation'").get(mom);
  assert.match(note.title, /reached for the family about Timmy/);
  assert.match(note.body, /two baclofen/);
  assert.equal(note.severity, "urgent");
  assert.deepEqual(JSON.parse(note.channels_json), { in_app: true }, "in-app only");
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM email_outbox").get().n, 0, "nothing is emailed by the server");
  assert.equal((await t.request("POST", `/api/patients/${t.patientId}/assistant/escalations`, { kind: "fixed_medicine", channel: "text", contact_name: "Michelle Miller", refusal_id: r.message_id })).statusCode, 400, "there is no Text button any more");
  assert.equal((await t.request("POST", `/api/patients/${t.patientId}/assistant/escalations`, { kind: "money", channel: "call", request: "x", refusal_id: r.message_id })).statusCode, 400, "only the three refusal kinds (with a real refusal id, so the kind is what's wrong)");

  // Someone without access to this child can't record anything.
  const { otherCaregiver } = await import("../helpers.js");
  const other = otherCaregiver(t.db);
  assert.equal((await t.request("POST", `/api/patients/${other.patientId}/assistant/escalations`, { kind: "fixed_medicine", channel: "call", request: "x" })).statusCode, 404);
});

test("follow-ups use the previous answer; observations get the family's words, not a 911 line", async () => {
  const t = await family();

  // I: "and after that?", "why?", "what about tomorrow?"
  await t.ask("What's next?");
  const after = await t.ask("and after that?");
  assert.match(after.answer, /After \*\*Speech therapy/);
  assert.match(after.answer, /5:00 PM \*\*Park with Ruth\*\*/);
  await t.fresh();
  await t.ask("When is his bath?");
  const why = await t.ask("why?");
  assert.match(why.answer, /Stay with him the whole time/);
  assert.match(why.answer, /Never leave him alone in the bath/);
  await t.fresh();
  await t.ask("When is dinner?");
  const tomorrow = await t.ask("what about tomorrow?");
  assert.match(tomorrow.answer, /Dinner\*\*: tomorrow at 6:00 PM/);
  await t.fresh();

  // C and L: behaviour is an observation; tiredness the family has described gets their words, no 911.
  const hit = await t.ask("he hit me what do i do");
  assert.match(hit.answer, /records don't mention "hit"/);
  assert.match(hit.answer, /headphones/);
  assert.doesNotMatch(hit.answer, /911|\*\*Next:\*\*/);
  const tired = await t.ask("He looks really tired and he's leaning over. Should he lie down?");
  assert.match(tired.answer, /beanbag/);
  assert.doesNotMatch(tired.answer, /911/);
  // A real health word still gets the medical-advice line.
  const sick = await t.ask("he seems unwell and says his tummy hurts");
  assert.match(sick.answer, /don't give medical advice/);
});

test("answer cards: the answer in one line, quoted evidence with its page, gaps, and who to ask", async () => {
  const t = await family();
  const dinner = await t.ask("when is dinner");
  assert.equal(dinner.card.answer, "Dinner is at 6:00 PM today.");
  assert.match(dinner.card.evidence[0].source, /Miller Family Calendar.*p\. 1/);
  assert.ok(dinner.card.evidence[0].citation?.document_id, "the source links to the document page");

  const tv = await t.ask("can he watch TV");
  // Not in the notes: who didn't leave anything, what's coming up, a text to send. No general advice.
  assert.match(tv.brief.lead, /^Mom didn't leave anything about \*\*TV\*\*\.$/);
  assert.equal(tv.card.guidance, null);
  assert.doesNotMatch(tv.answer, /For most children|healthychildren|American Academy/);
  assert.ok(tv.card.evidence.some((e) => /Speech therapy/.test(e.text) && e.source), "worth knowing: the next fixed item, with its source");
  assert.equal(tv.card.draft.to.name, "Michelle Miller");
  assert.equal(tv.card.draft.to.tel, "6175550142");
  assert.match(tv.card.draft.text, /^Hi Michelle, is it OK for Timmy to watch some TV\?$/);
  assert.ok(tv.card.draft.text.length <= 200);
  assert.match(tv.card.ask.text, /Text me rather than call/);
  assert.match(tv.card.method, /none mention “tv”/);
  // A family note on the same subject wins: no general guidance.
  const beanbag = await t.ask("can he have a rest on the beanbag");
  assert.match(beanbag.answer, /beanbag/);
  assert.doesNotMatch(beanbag.answer, /For most children/);

  const school = await t.ask("what happened at school");
  assert.equal(school.card.evidence.length, 4);
  assert.ok(school.card.evidence.every((e) => /Whitfield/.test(e.from) && /Home-School Note/.test(e.source)));

  const why = await t.ask("why is the pharmacy call important");
  assert.match(why.card.evidence[0].text, /they close at 5:30/);

  const grumpy = await t.ask("he's grumpy, any ideas?");
  assert.ok(grumpy.card.evidence.some((e) => /headphones/.test(e.text)), "a mood word finds the family's calming notes");
  assert.match(grumpy.card.method, /“grumpy”/);

  for (const r of [dinner, tv, school, why, grumpy]) assert.doesNotMatch(r.card.answer, /^\s*(?:yes|no)\b/i);
});

test("times in the question are understood: what's planned then, and clashes with fixed times", async (context) => {
  const t = await family();
  // The demo clock keeps advancing during fixture setup. Hold this question at
  // 4:15 PM in New York so the exact 15-minute interval is deterministic.
  const fixedNow = Date.parse(DAY + "T16:15:00-05:00") - clockOffsetMs();
  context.mock.method(Date, "now", () => fixedNow);
  const soon = await t.ask("can he watch TV for 30 minutes");
  // The sample clock starts at 4:15 PM when the process boots and keeps running, so on a slow run "now"
  // may be a minute or two later: check the minutes away are consistent with the reported time.
  const clash = soon.card.evidence.find((e) => /30 minutes from 4:1\d PM runs into Speech therapy video call with Lena Ortiz at 4:30 PM \(fixed time\), which is \d+ minutes away/.test(e.text) && e.source);
  assert.ok(clash, JSON.stringify(soon.card.evidence));
  const [, fromMin, away] = clash.text.match(/from 4:(\d\d) PM .* which is (\d+) minutes away/);
  assert.equal(Number(away), 30 - Number(fromMin));
  assert.match(soon.card.draft.text, /watch some TV for 30 minutes\?$/);
  const at5 = await t.ask("Can Timmy watch TV at 5PM?");
  assert.ok(at5.card.evidence.some((e) => /^At 5:00 PM the plan is Park with Ruth/.test(e.text)));
  assert.ok(at5.card.evidence.some((e) => /minutes until Baclofen .* at 6:00 PM \(fixed time\)/.test(e.text)));
  assert.doesNotMatch(at5.answer, /don't mention[^.]*5pm/i, "a time is never a missing topic");
});

test("a misspelled schedule item is recognised, with what else happens at that time", async () => {
  const t = await family();
  const r = await t.ask("Can Timmy Have diinerr");
  assert.equal(r.card.answer, "Dinner is at 6:00 PM today.");
  assert.ok(r.card.evidence.some((e) => /^Also at 6:00 PM: Baclofen/.test(e.text) && e.source));
  assert.doesNotMatch(r.answer, /diinerr/, "a misspelled word is never shown as missing");
});

test("context lines in a not-in-notes answer are labelled Worth knowing", async () => {
  const t = await family();
  for (const q of ["can he watch TV", "is it ok if his friend comes over"]) {
    const r = await t.ask(q);
    assert.equal(r.card.evidence_label, "Worth knowing", q);
  }
  assert.equal((await t.ask("what happened at school")).card.evidence_label, null, "an answer from the notes keeps its own heading");
});

test("a cut-off word is read as the likely topic and says so; care questions are never out of scope", async () => {
  const t = await family();
  const r = await t.ask("Can i watch T");
  assert.match(r.answer, /I read "T" as \*\*TV\*\*/);
  assert.match(r.brief.lead, /^Mom didn't leave anything about \*\*TV\*\*\.$/);
  assert.ok(r.card.draft, "the text to Mom is there");
  assert.equal(r.card.guidance, null, "no general advice from outside the family's notes");
  const gym = await t.ask("can i go to the gym");
  // A care question is never treated as out of scope (old and new out-of-scope wording).
  assert.doesNotMatch(gym.answer, /outside what I can help|not something I can help with/);
  assert.notEqual(gym.frame?.intent, "out_of_scope");
  const france = await t.ask("What's the capital of France?");
  assert.match(france.answer, /^I only know Timmy’s plan and records/);
  assert.equal(france.notice, "Model offline. Family records only.");
  assert.ok(france.did_you_mean.length >= 2, "a dead end offers questions to tap instead");
});

test("a statement about what the child likes offers a note for the family; a question lists preferences", async () => {
  const t = await family();
  const before = t.writes();
  const said = await t.ask("he likes to sit by the window and watch birds");
  assert.match(said.answer, /add this to today's notes for the family/);
  assert.doesNotMatch(said.answer, /recorded preferences|isn't safe/);
  assert.equal(t.writes(), before, "nothing is saved until the caregiver says yes");
  assert.match((await t.ask("what does he like?")).answer, /recorded preferences/);
  assert.match((await t.ask("he likes kiwi, can he have some")).answer, /Allergy: Kiwi/, "the allergy guard still runs first");
});
