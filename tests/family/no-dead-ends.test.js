// No dead ends (no model): misses get 2-3 "Did you mean" questions from the child's own tasks, people
// and notes; every family answer comes with next questions from today's schedule and notes, never
// the elder-care examples. Fictional family handover data.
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
const { shortTitle, didYouMean } = await import("../../server/assistant/suggest.js");
const { localNow } = await import("../../server/lib/util.js");

useTempDocumentsDir();
setExtractorForTests(null);

const PACKET = path.join(ROOT, "fixtures", "test-cases", "family_handover", "packet");
const DAY = "2026-12-03";

async function family() {
  const t = await setup();
  t.db.prepare("UPDATE patients SET display_name = 'Timmy Miller', preferred_name = 'Timmy', first_name = 'Timmy', timezone = 'America/New_York' WHERE id = ?").run(t.patientId);
  // A family helper, like Grandma in the demo (suggestions are for family accounts).
  t.db.prepare("UPDATE caregiver_patients SET role = 'family_caregiver' WHERE caregiver_id = ? AND patient_id = ?").run(t.caregiverId, t.patientId);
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

const ELDER = /laundry|daughter|appointments\?|oatmeal|breakfast at 9/i;

test("a dead end offers the closest people, tasks and notes as questions", async () => {
  const t = await family();
  const ruth = await t.ask("who is ruthie");
  assert.ok(ruth.did_you_mean.includes("Who is Ruth?"), JSON.stringify(ruth.did_you_mean));
  assert.doesNotMatch(ruth.brief.lead, /617-555|neighbo/i, "a near-miss name is offered as a question, never answered as if it were Ruth");
  // Tasks and note words count too, not only people.
  const now = localNow("America/New_York");
  const patient = t.db.prepare("SELECT * FROM patients WHERE id = ?").get(t.patientId);
  assert.ok(didYouMean({ db: t.db, patientId: t.patientId, patient, now, text: "the spech therpy" }).includes("When is speech therapy?"));
  assert.ok(didYouMean({ db: t.db, patientId: t.patientId, patient, now, text: "headphone stuff" }).some((q) => /headphones/.test(q)));
  for (const q of ["What's the capital of France?", "asdf qwer", "zzz qqq"]) {
    const r = await t.ask(q);
    assert.ok(r.did_you_mean.length >= 2 && r.did_you_mean.length <= 3, q);
    assert.doesNotMatch(r.answer, /outside what I can help|couldn't read that|couldn't find that in/, q);
  }
});

test("each suggested question gets a real answer, never another dead end", async () => {
  const t = await family();
  const view = (await t.request("GET", `/api/patients/${t.patientId}/assistant/conversation`)).json();
  assert.ok(view.suggestions.length >= 3, JSON.stringify(view.suggestions));
  assert.doesNotMatch(view.suggestions.join(" | "), ELDER, "no elder-care examples for a family");
  const asked = await t.ask("what's next?");
  assert.ok(asked.suggestions.includes("And after that?"), "a follow-up fits the answer just given");
  for (const q of [...new Set([...view.suggestions, ...asked.suggestions])]) {
    const r = await t.ask(q);
    assert.ok(!r.did_you_mean, `${q}: answered, not a dead end`);
    assert.doesNotMatch(r.brief.lead, /didn't leave anything|couldn't match|not something I can help|couldn't make that out/, `${q}: a real answer: ${r.brief.lead}`);
    assert.ok(r.citations.length > 0 || r.card?.evidence?.length > 0, `${q}: backed by the family's records`);
    assert.doesNotMatch(r.answer, ELDER, q);
  }
});

test("short task titles read naturally in a question", () => {
  assert.equal(shortTitle("Speech therapy video call with Lena Ortiz"), "speech therapy");
  assert.equal(shortTitle("Park with Ruth"), "park with Ruth");
  assert.equal(shortTitle("Dinner"), "dinner");
});
