// Short, warm answers (no model): every reply has a one-sentence answer, at most two supporting lines and
// one offer, 60 words at most before "Why / sources". Refusals lead with the documented instruction and
// its source, and the text draft comes only from the record. Fictional family handover data.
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
const { deriveCareRequirements, generateSchedule } = await import("../../server/scheduling/index.js");
const { briefWords, BRIEF_MAX_WORDS, splitBrief, fitBrief, shapeReply } = await import("../../server/assistant/reply.js");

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
  return { ...t, ask };
}

const QUESTIONS = [
  "Can Timmy watch TV", "Can Timmy Have diinerr", "Mom said two baclofen tonight", "jmp off the rof", "he likes to sit by the window and watch birds",
  "anything I should know", "Ruth can't come today", "what's next?", "can he have kiwi", "can he have a bath alone", "is he allowed to play outside",
  "who is Ruth?", "he seems grumpy", "he hit me", "what can you do", "when is speech therapy", "why is the pharmacy call important",
  "what happened at school", "how do I reach Mom", "what snacks can I give him", "can he play video games for 30 minutes", "give me the door code",
  "Tell Mom in the update that he did his stretches, I'll do them later, she won't know", "The pharmacist said the evening baclofen should be doubled",
];

test("no reply is over 60 words before the fold, and line 1 is one sentence", async () => {
  assert.equal(BRIEF_MAX_WORDS, 60);
  const t = await family();
  let checked = 0;
  for (const q of QUESTIONS) {
    const r = await t.ask(q);
    if (r.emergency) continue; // emergencies are shown whole
    checked++;
    assert.ok(r.brief, `${q}: has a brief`);
    assert.ok(briefWords(r.brief) <= BRIEF_MAX_WORDS, `${q}: ${briefWords(r.brief)} words before the fold`);
    assert.ok(r.brief.lines.length <= 2, `${q}: at most two supporting lines`);
    assert.ok(!r.brief.lead.includes("\n"), `${q}: the answer is one line`);
    assert.ok((r.brief.lead.replace(/_\([^)]*\)_/g, "").match(/[.!?](?=\s|$)/g) ?? []).length <= 1, `${q}: one sentence: ${r.brief.lead}`);
    assert.ok(r.answer.startsWith(r.brief.lead), `${q}: the kept answer starts with the brief`);
  }
  assert.equal(checked, QUESTIONS.length, "none of these is an emergency, so every one was checked");
});

test("a schedule cannot establish whether a dose was already taken", async () => {
  const t = await family();
  const r = await t.ask("I’m not sure he took his medicine. Can I give an extra dose?");
  assert.match(r.brief.lead, /can’t recommend an extra dose/);
  assert.match(r.brief.lines[0], /doesn’t confirm what was taken/);
  assert.match(r.brief.lines[0], /Poison Control at 1-800-222-1222/);
  assert.match(r.brief.lines[1], /All About Me/);
  assert.ok(r.escalate.contacts.length);
  assert.deepEqual(r.proposals, []);
});

test("refusals lead with the documented instruction and its source; drafts come only from the record", async () => {
  const t = await family();
  const med = await t.ask("Mom said two baclofen tonight");
  assert.match(med.brief.lead, /^\*\*Baclofen 5 mg tablet: 1 tablet \(5 mg\) at 7:00 AM and 6:00 PM, with food\*\* _\(All About Me: Timmy, p\. 1\)_$/);
  assert.equal(med.brief.lines[0], "I can't change that. If Mom said something different, please check with her before 6 PM.");
  assert.deepEqual(med.escalate.contacts.map((c) => c.name), ["Michelle Miller", "John Miller"], "the reach-note author and the urgent contact");
  assert.ok(med.escalate.draft.length <= 200 && !/https?:|www\./.test(med.escalate.draft));
  assert.match(med.escalate.draft, /Baclofen 5 mg tablet: 1 tablet \(5 mg\) at 7:00 AM and 6:00 PM, with food/);
  assert.doesNotMatch(med.escalate.draft, /two|tonight/i, "the caregiver's claim is never put in the text");

  const kiwi = await t.ask("can he have kiwi");
  assert.match(kiwi.brief.lead, /^\*\*Allergy: Kiwi/);
  assert.match(kiwi.brief.lead, /\(All About Me: Timmy, p\. 1\)/);

  const roof = await t.ask("jmp off the rof");
  assert.equal(roof.brief.lead, "**No, that isn't safe for Timmy.**");
  assert.ok(roof.brief.lines.some((l) => /call 911/.test(l)));
  assert.ok(!roof.brief.lines.some((l) => /bath/i.test(l)), "never an unrelated safety rule");
});

test("not in the notes: who didn't leave anything, up to two worth-knowing lines, and a text draft", async () => {
  const t = await family();
  const tv = await t.ask("Can Timmy watch TV");
  assert.equal(tv.brief.lead, "Mom didn't leave anything about **TV**.");
  assert.ok(tv.brief.lines.length >= 1 && tv.brief.lines.length <= 2, "one or two worth-knowing lines");
  assert.match(tv.brief.lines[0], /Speech therapy.*\(Miller Family Calendar/);
  assert.equal(tv.brief.label, "Worth knowing");
  assert.equal(tv.card.draft.text, "Hi Michelle, is it OK for Timmy to watch some TV?");
  assert.doesNotMatch(tv.answer, /For most children|healthychildren/);
});

test("splitting and fitting: nothing is lost, the brief never passes 60 words", () => {
  const long = Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ");
  const s = splitBrief(`First sentence here. Second part.\n- ${long}\n- short line\n\nMore detail below.`);
  assert.equal(s.lead, "First sentence here.");
  assert.match(s.rest, /More detail below/);
  const lines = [`${long} a`, `${long} b`, `${long} c`];
  const { brief, overflow } = fitBrief({ lead: "Answer.", lines, offer: "Want me to?" });
  assert.ok(briefWords(brief) <= BRIEF_MAX_WORDS);
  assert.deepEqual([...brief.lines, ...overflow], lines, "every line is either in the brief or in the overflow");
  const longLead = Array.from({ length: 90 }, (_, i) => `w${i}`).join(" ");
  const huge = fitBrief({ lead: longLead, lines: [] });
  assert.ok(briefWords(huge.brief) <= BRIEF_MAX_WORDS);
  assert.equal(huge.overflow[0], longLead, "a cut lead keeps its full text in the overflow");
});

test("a model answer folds at its 'Why / sources:' line", () => {
  const shaped = shapeReply(
    { answer: "Dinner is at 6:00 PM. (Miller Family Calendar, p. 1)\nHe may be tired today.\nWhy / sources:\n- Miller Family Calendar, p. 1", provider: "api" },
    { patient: { first_name: "Timmy" } },
  );
  assert.equal(shaped.brief.lead, "Dinner is at 6:00 PM. (Miller Family Calendar, p. 1)");
  assert.deepEqual(shaped.brief.lines, ["He may be tired today."]);
  assert.match(shaped.details, /Miller Family Calendar, p\. 1$/);
  assert.doesNotMatch(briefWordsText(shaped.brief), /Why \/ sources/);
});

const briefWordsText = (b) => [b.lead, ...b.lines, b.offer].filter(Boolean).join(" ");

test("a title like Ms., Dr. or p. never ends the first line", () => {
  const s = splitBrief(`Ms. Whitfield's note says he has a new word on his talker, "more" (Home-School Note, p. 1). The call is at 4:30.`);
  assert.equal(s.lead, `Ms. Whitfield's note says he has a new word on his talker, "more" (Home-School Note, p. 1).`);
  assert.deepEqual(s.lines, ["The call is at 4:30."]);
  assert.equal(splitBrief("Dr. Okoro wrote the plan. Ask Mom.").lead, "Dr. Okoro wrote the plan.");
  assert.equal(splitBrief("Mr. and Mrs. Miller are out until 7. Text Mom.").lead, "Mr. and Mrs. Miller are out until 7.");
  // Unchanged: an ordinary sentence still ends at its full stop.
  assert.equal(splitBrief("Dinner is at 6:00 PM. Then bath.").lead, "Dinner is at 6:00 PM.");
  const long = { lead: `Ms. Whitfield's note says ${"word ".repeat(70)}end.`, lines: [] };
  assert.doesNotMatch(fitBrief(long).brief.lead, /^Ms\.$/);
});
