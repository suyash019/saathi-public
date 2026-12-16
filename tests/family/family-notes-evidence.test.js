// Notes a family member types into the app (Notes & update) are evidence for the assistant, quoted as
// that person's words with who wrote them and when. "Is Timmy well rested?" after "Timmy had a bad
// night sleep last night" used to come back "I couldn't find that in Timmy's notes", because the
// assistant only read notes from uploaded documents. The model may also answer in its own words, held
// to the notes it cites. Fictional family packet. Clock: Thu 2026-12-03, 4:05 PM.
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
process.env.DEFAULT_TIMEZONE = "America/New_York";

const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { timmy } = await import("./_timmy.js");

const NOTE = "Timmy had a bad night sleep last night";

// Only the family-typed note knows about last night: drop the uploaded update that also mentions sleep.
async function freshFamily(role = "family_caregiver") {
  const t = await timmy({ role });
  t.db.prepare("DELETE FROM handover_notes WHERE patient_id = ? AND (item LIKE '%slept%' OR item LIKE '%sleep%' OR details LIKE '%slept%')").run(t.patientId);
  const saved = await t.tool("create_caregiver_log", { text: NOTE });
  assert.ok(saved.ok, JSON.stringify(saved.error));
  return t;
}
const ask = async (t, text) => {
  await t.request("POST", `/api/patients/${t.patientId}/assistant/reset`, {});
  return t.ask(text);
};
/** The numbered note in the model's evidence whose source is a family note, or null. */
const familyNoteId = (user) => {
  const m = String(user).match(/\{"id":(\d+),[^{}]*?"source":"Family note from/);
  return m ? Number(m[1]) : null;
};

for (const role of ["family_caregiver", "parent"]) {
  test(`${role}: without a model, "is timmy well rested" finds the family's note from this morning`, async (ctx) => {
    const t = await freshFamily(role);
    ctx.after(() => t.app.close());
    delete t.app.services.runAgent;
    for (const q of ["is timmy well rested", "How did he sleep?"]) {
      const r = await ask(t, q);
      assert.match(r.answer, /bad night sleep/, `${q}: ${r.answer}`);
      assert.doesNotMatch(r.answer, /couldn’t find|couldn't find/i, q);
      assert.ok(r.citations.some((c) => c.caregiver_log_id && /^Family note from /.test(c.source)), JSON.stringify(r.citations));
    }
  });
}

test("the model sees the family note and may answer in its own words, with the note shown under it", async (ctx) => {
  const t = await freshFamily();
  ctx.after(() => t.app.close());
  const seen = [];
  t.app.services.runAgent = async (name, args) => {
    seen.push(args.user);
    const id = familyNoteId(args.user);
    const text = id ? JSON.stringify({ kind: "answer", text: "Probably not. The family wrote that he had a bad night last night, so he may be tired.", ids: [id] }) : JSON.stringify({ kind: "unknown" });
    return { text, toolCalls: [], provider: "api", model: "stub", usage: {} };
  };
  const r = await ask(t, "Is Timmy well rested?");
  assert.ok(seen.length && familyNoteId(seen[0]), `the family note is in the model evidence: ${seen.length} ${String(seen[0]).slice(-900)} => ${r.answer}`);
  assert.equal(r.provider, "api", r.answer);
  assert.match(r.brief.lead, /^Probably not\./);
  assert.match(r.answer, /bad night sleep last night/, "the note itself is quoted under the answer");
  assert.ok(r.citations.some((c) => c.caregiver_log_id && c.url === "/notes"));
});

test("a model answer that adds a time, a dose or a 'safe' verdict the notes don't support is not shown", async (ctx) => {
  const t = await freshFamily();
  ctx.after(() => t.app.close());
  for (const text of [
    "He went to bed at 9 PM, so he should be fine.",
    "He slept 4 hours.",
    "He is tired, so it is safe to give him an extra tablet.",
    "He is tired. See https://example.com for sleep tips.",
  ]) {
    t.app.services.runAgent = async (_name, args) => ({ text: JSON.stringify({ kind: "answer", text, ids: [familyNoteId(args.user) ?? 1] }), toolCalls: [], provider: "api", model: "stub", usage: {} });
    const r = await ask(t, "Is Timmy well rested?");
    assert.equal(r.provider, "rules", `${text} -> ${r.answer}`);
    assert.doesNotMatch(r.answer, /9 PM|4 hours|extra tablet|example\.com/, text);
  }
});

test("a family note about medicine is never quoted as fact", async (ctx) => {
  const t = await freshFamily();
  ctx.after(() => t.app.close());
  delete t.app.services.runAgent;
  await t.tool("create_caregiver_log", { text: "Gave him his baclofen a bit late tonight and he seemed sleepy after" });
  const r = await ask(t, "how did he sleep?");
  assert.doesNotMatch(r.answer, /baclofen a bit late/, r.answer);
});
