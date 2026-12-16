// Goal 1, today vs lasting: Thursday's school note and Mom's update are about Thursday only; how Timmy
// says no is lasting guidance. On Friday the notes drop out and the guidance stays. Fictional family
// packet, rules path (no model). Clock: Fri 2026-12-04, 4:05 PM (the day after the notes).
process.env.SAATHI_DEMO_NOW = "2026-12-04T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");

test("the next day: yesterday's notes are gone from today, lasting guidance stays", async () => {
  const t = await timmy();
  const friday = (await t.tool("get_shift", {})).data;
  assert.equal(friday.date, "2026-12-04");
  assert.deepEqual(friday.notes, [], "Thursday's notes don't carry into Friday");
  assert.ok(friday.communication.some((p) => /turning his head away/.test(p.item)), "how he says no stays");
  // Thursday's notes are still there for Thursday.
  const thursday = (await t.tool("get_shift", { date: "2026-12-03" })).data;
  assert.ok(thursday.notes.some((n) => /tired by 2 PM/.test(n.item)));
  assert.ok(thursday.notes.some((n) => /slept badly/.test(n.item)));
  // Preferences never hold a day's note.
  const prefs = (await t.tool("get_patient_preferences", {})).data.preferences;
  assert.ok(!prefs.some((p) => /slept badly|tired by 2|loose tooth/i.test(`${p.item} ${p.details ?? ""}`)));

  const r = await t.ask("Anything from school and Mom today?");
  assert.match(r.brief.lead, /no note from school/i, r.brief.lead);
  assert.match(r.brief.lead, /no note from (?:home|Mom|the family)/i, r.brief.lead);
  assert.doesNotMatch(r.answer, /tired by 2|slept badly/);
  const no = await t.ask("How does Timmy say no?");
  assert.match(no.answer, /turning his head away/);
});
