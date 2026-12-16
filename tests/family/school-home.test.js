// Goal 1, find and explain: "What did school and I both notice?" is answered on the first visible
// line from both of today's notes, each with its source; removing a note removes its claim and its
// source; Mom (the parent account) gets what changed and what she may need to do, not the helper's
// instructions. Fictional family packet, rules path (no model). Clock: Thu 2026-12-03, 4:05 PM.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");
const { citationsFor } = await import("../../server/lib/citations.js");
const { FAMILY_INSTRUCTIONS } = await import("../../server/llm/agents.js");

const first = (r) => [r.brief?.lead, ...(r.brief?.lines ?? [])].join("\n");
const note = (t, like) => t.db.prepare("SELECT * FROM handover_notes WHERE patient_id = ? AND item LIKE ?").get(t.patientId, like);
const sourceOf = (t, n) => citationsFor(t.db, "handover_notes", n.id).find((c) => c.document_id)?.document_title;
const fresh = async (t, text) => {
  await t.request("POST", `/api/patients/${t.patientId}/assistant/reset`, {});
  return t.ask(text);
};

test("school plus home: both notes on the first visible line, each with its own source", async () => {
  for (const [role, text] of [["family_caregiver", "Anything from school and Mom today?"], ["parent", "What did school and I both notice?"], ["family_caregiver", "What did school and Mom say today?"], ["family_caregiver", "What did his mother and the school notice?"], ["family_caregiver", "Did his teacher and his father say anything?"], ["family_caregiver", "Anything from Mom and his teacher?"], ["parent", "What did the school and my husband and I notice?"]]) {
    const t = await timmy({ role });
    const school = note(t, "Swimming today%");
    const home = note(t, "He slept badly%");
    const r = await fresh(t, text);
    const lead = r.brief?.lead ?? "";
    assert.match(lead, /tired by 2 PM/, `${text}: ${lead}`);
    assert.match(lead, /slept badly last night/, `${text}: ${lead}`);
    assert.ok(lead.includes(sourceOf(t, school)), `school source on line 1: ${lead}`);
    assert.ok(lead.includes(sourceOf(t, home)), `home source on line 1: ${lead}`);
    assert.ok(!r.dead_end && !r.decision && !r.alternatives);
  }
});

test("removing one note removes its claim and its source; the gap is said, not guessed", async () => {
  const t = await timmy();
  const school = note(t, "Swimming today%");
  const home = note(t, "He slept badly%");
  t.db.prepare("UPDATE handover_notes SET record_status = 'inactive' WHERE id = ?").run(home.id);
  let r = await fresh(t, "Anything from school and Mom today?");
  assert.match(r.brief.lead, /tired by 2 PM/);
  assert.doesNotMatch(r.answer, /slept badly/);
  assert.ok(!r.brief.lead.includes(sourceOf(t, home)), r.brief.lead);
  assert.match(r.brief.lead, /Mom.*(?:doesn't|don't|didn't) mention/i, r.brief.lead);

  t.db.prepare("UPDATE handover_notes SET record_status = 'active' WHERE id = ?").run(home.id);
  t.db.prepare("UPDATE handover_notes SET record_status = 'inactive' WHERE id = ?").run(school.id);
  r = await fresh(t, "Anything from school and Mom today?");
  assert.match(r.brief.lead, /slept badly last night/);
  assert.doesNotMatch(r.answer, /tired by 2/);
  assert.ok(!r.brief.lead.includes(sourceOf(t, school)), r.brief.lead);
  assert.match(r.brief.lead, /school.*(?:doesn't|don't|didn't) mention/i, r.brief.lead);

  t.db.prepare("UPDATE handover_notes SET record_status = 'inactive' WHERE patient_id = ? AND from_who LIKE '%school%'").run(t.patientId);
  r = await fresh(t, "Anything from school and Mom today?");
  assert.match(r.brief.lead, /no note from school/i, r.brief.lead);
  assert.match(r.brief.lead, /slept badly last night/);
});

test("Mom asking what changed gets today's notes and her to-dos, not the helper's instructions", async () => {
  const t = await timmy({ role: "parent" });
  const r = await fresh(t, "What changed today, and what do I need to do about it?");
  const top = first(r);
  assert.match(top, /tired by 2 PM|slept badly/, top);
  assert.match(top, /5:30 PM/, top);
  assert.match(top, /pharmacy/i, top);
  assert.doesNotMatch(r.answer, /your shift|text me|until 7:30/i, r.answer);
  // Her own "how to reach me" note isn't read back to her as a school-plus-home fact either.
  const both = await fresh(t, "What did school and I both notice?");
  assert.doesNotMatch(both.answer, /text me rather than call/i);
});

test("the helper's briefing keeps the helper's view (Mom's how-to-reach-me note stays)", async () => {
  const t = await timmy();
  const r = await fresh(t, "Anything from school and Mom today?");
  assert.match(r.answer, /Text me rather than call/);
});

test("the model is told the same: combine school and home on line 1, today's notes vs lasting guidance", () => {
  assert.match(FAMILY_INSTRUCTIONS, /school and (?:home|the family)[^.]*line 1/i);
  assert.match(FAMILY_INSTRUCTIONS, /today's notes[^.]*(?:only|expire)/i);
  assert.match(FAMILY_INSTRUCTIONS, /parent/i);
});
