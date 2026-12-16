// The family handover, end to end on a fictional child: four documents a family already has, read by
// the real ingestion pipeline (fixture replay, no model), become Grandma's Thursday shift. The clock is
// the labelled sample clock: Thursday 2026-12-03, 4:15 PM, after the bus was 45 minutes late.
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
const { deriveCareRequirements, generateSchedule, planAfterDelay } = await import("../../server/scheduling/index.js");

useTempDocumentsDir();
setExtractorForTests(null);

const PACKET = path.join(ROOT, "fixtures", "test-cases", "family_handover", "packet");
const DAY = "2026-12-03";

async function family(start = "08:00") {
  const t = await setup();
  t.db.prepare("UPDATE patients SET display_name = 'Timmy Miller', preferred_name = 'Timmy', first_name = 'Timmy', timezone = 'America/New_York' WHERE id = ?").run(t.patientId);
  const files = readdirSync(PACKET).filter((f) => f.endsWith(".pdf")).map((f) => ({ filename: f, mediaType: "application/pdf", buffer: readFileSync(path.join(PACKET, f)) }));
  assert.equal(files.length, 4, "all four family documents are in the packet");
  await ingestFiles({ db: t.db, caregiverId: t.caregiverId, patientId: t.patientId, files, background: false });
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  deriveCareRequirements({ db: t.db, patientId: t.patientId });
  generateSchedule({ db: t.db, patientId: t.patientId, caregiverId: t.caregiverId, startDate: DAY, days: 1, nowLocal: `${DAY}T${start}` });
  const task = (title) => t.db.prepare("SELECT * FROM tasks WHERE patient_id = ? AND title LIKE ? AND start_at LIKE ?").get(t.patientId, `${title}%`, `${DAY}%`);
  const ask = async (text) => {
    const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  return { ...t, task, ask };
}

test("four family documents become a cited Thursday shift; today's notes stay notes", async () => {
  const t = await family();
  const shift = await t.tool("get_shift", { date: DAY });
  assert.equal(shift.ok, true, JSON.stringify(shift.error));
  const s = shift.data;
  assert.deepEqual(s.window, { start: `${DAY}T15:00`, end: `${DAY}T19:30` }, "Grandma covers 3:00-7:30");
  const fixed = s.fixed.map((x) => `${x.start_at.slice(11)} ${x.title}`);
  assert.ok(fixed.some((x) => x.startsWith("15:20 School bus")));
  assert.ok(fixed.some((x) => x.startsWith("16:30 Speech therapy")));
  assert.ok(fixed.some((x) => x.startsWith("18:00 Baclofen")), "the 6 PM dose is in her shift");
  assert.ok(!fixed.some((x) => x.startsWith("07:00")), "Mom's 7 AM dose is not Grandma's");
  assert.equal(s.deadlines.length, 1);
  assert.match(s.deadlines[0].title, /Pharmacy/);
  assert.equal(s.deadlines[0].by, `${DAY}T17:30`);
  assert.equal(s.notes.length, 8, "four from school, four from Mom, all for Thursday");
  assert.ok(s.notes.every((n) => n.citations.some((c) => c.verified)), "each note is quoted from its document");
  assert.ok(s.communication.some((p) => /thumbs-up/.test(p.item)));
  assert.ok(s.helps.some((p) => /headphones/.test(p.item)));
  assert.ok(s.upsets.some((p) => /Hand dryers/.test(p.item)));
  const ruth = s.people.find((p) => /Ruth/.test(p.name));
  assert.deepEqual(ruth.depends.map((d) => d.title), ["Park with Ruth"]);
  assert.ok(s.people.filter((p) => !/Ruth/.test(p.name)).every((p) => p.depends.length === 0), "nobody else is linked to a task");
  // Daily notes were not turned into lasting preferences.
  assert.equal(t.db.prepare("SELECT COUNT(*) n FROM preferences WHERE patient_id = ? AND (item LIKE '%loose tooth%' OR item LIKE '%Swimming%')").get(t.patientId).n, 0);
});

test("the bus is 45 minutes late: Ruth's park time holds, the pharmacy deadline is the one decision", async () => {
  const t = await family();
  const before = t.db.prepare("SELECT id, start_at, version FROM tasks WHERE patient_id = ? ORDER BY id").all(t.patientId).map((r) => `${r.id}${r.start_at}${r.version}`).join();
  const bus = t.task("School bus");
  const r = planAfterDelay(t.db, { patientId: t.patientId, caregiverId: t.caregiverId, actor: "caregiver", taskId: bus.id, delayMinutes: 45, nowLocal: `${DAY}T16:15` });
  assert.equal(r.delayed_task.actual_end, `${DAY}T16:15`);
  assert.match(r.next_fixed.title, /Speech therapy/);
  assert.ok(r.fits_before.some((x) => x.title === "Snack"), "snack still fits before the call");
  assert.ok(!r.cannot_fit.some((x) => /Park/.test(x.title)), "Ruth's time is not taken by a moved task");
  assert.ok(!r.proposal.operations.some((o) => o.task_id === t.task("Park with Ruth").id), "the park outing is not moved");
  const pharmacy = r.cannot_fit.find((x) => /Pharmacy/.test(x.title));
  assert.ok(pharmacy, "the call no longer fits before 5:30");
  assert.match(r.decision.question, /by 5:30 PM/);
  assert.ok(!r.decision.options.some((o) => o.tool === "carry_forward_task"), "a deadline isn't quietly pushed to tomorrow");
  const after = t.db.prepare("SELECT id, start_at, version FROM tasks WHERE patient_id = ? ORDER BY id").all(t.patientId).map((x) => `${x.id}${x.start_at}${x.version}`).join();
  assert.equal(after, before, "nothing written before approval");
});

test("'Ruth can't come' changes only what the calendar ties to Ruth; one question when nothing is tied", async () => {
  const t = await family();
  const r = await t.ask("Ruth can't come today, what changes?");
  assert.match(r.answer, /Park with Ruth/);
  assert.match(r.answer, /Everything else stays as planned/);
  assert.doesNotMatch(r.answer, /Pharmacy/);
  assert.deepEqual(r.decision.options.map((o) => o.label), ["Skip today", "Someone else covers"]);
  const dad = await t.ask("John can't come today");
  assert.match(dad.answer, /Nothing in Timmy's plan/);
  assert.match(dad.answer, /One question/);
  const nothing = await t.ask("nothing");
  assert.match(nothing.answer, /Nothing in Timmy's plan changes/);
});

test("the family gets back a short, factual update", async () => {
  const t = await family();
  const bus = t.task("School bus");
  const plan = planAfterDelay(t.db, { patientId: t.patientId, caregiverId: t.caregiverId, actor: "caregiver", taskId: bus.id, delayMinutes: 45, nowLocal: `${DAY}T16:15` });
  assert.equal((await t.tool("apply_schedule_proposal", { proposal_id: plan.proposal.id })).ok, true);
  assert.equal((await t.tool("complete_task", { task_id: t.task("Snack").id })).ok, true);
  assert.equal((await t.tool("skip_task", { task_id: t.task("Park with Ruth").id, reason: "Ruth couldn't come" })).ok, true);
  assert.equal((await t.tool("create_caregiver_log", { text: "He used 'more' on his talker at snack!", input_mode: "text" })).ok, true);
  const s = await t.tool("get_shift_summary", { date: DAY });
  assert.equal(s.ok, true, JSON.stringify(s.error));
  const text = s.data.text;
  assert.match(text, /Timmy today \(3:00 PM–7:30 PM\)/);
  assert.match(text, /School bus drop-off at the curb ran late \(ended 4:15 PM\)/);
  assert.match(text, /Marked complete: Snack/);
  assert.match(text, /Skipped: Park with Ruth \(Ruth couldn't come\)/);
  assert.match(text, /Note: "He used 'more' on his talker at snack!"/);
  assert.ok(text.length < 900, "short enough to paste into a message");
});

test("denied and uncertain cancellations never offer to skip, and a hypothetical stays read-only", async () => {
  const t = await family();
  for (const text of ["Ruth didn’t cancel", "Ruth has not cancelled", "Did Ruth cancel?", "Ruth isn't unavailable"]) {
    const r = await t.ask(text);
    assert.match(r.answer, /calendar is unchanged/i, text + ": " + r.answer);
    assert.ok(!r.alternatives && !r.decision);
  }
  const preview = await t.ask("What if Ruth cancels?");
  assert.match(preview.answer, /If Ruth.*coverage/);
  assert.match(preview.answer, /Art at home/i);
  assert.ok(!preview.decision && !preview.alternatives);
  const possible = await t.ask("What should I do if Ruth doesn’t make it?");
  assert.match(possible.answer, /If Ruth.*coverage/);
  const repeat = await t.ask("Can you show the two choices again?");
  assert.match(repeat.answer, /backup choices.*unchanged/is);
  assert.match(repeat.answer, /art at home.*rest/i);
  assert.ok(!repeat.decision && !repeat.alternatives && !repeat.proposals?.length);
  assert.equal(t.task("Park with Ruth").status, "scheduled");
  assert.equal(t.db.prepare("SELECT count(*) n FROM schedule_proposals").get().n, 0);
});

test("a real cancellation opens choices even with could/maybe/can/not; denials and maybes don't", async () => {
  const t = await family();
  const fresh = async (text) => {
    await t.request("POST", `/api/patients/${t.patientId}/assistant/reset`, {});
    return t.ask(text);
  };
  const proposals = () => t.db.prepare("SELECT count(*) n FROM schedule_proposals").get().n;
  for (const text of ["Ruth can't come today, could we do something else?", "Ruth cancelled, maybe something at home?", "Can you help? Ruth can't come", "Ruth can't come, she's not sick, just busy"]) {
    const r = await fresh(text);
    assert.ok(r.alternatives, text + ": " + r.answer);
    assert.match(r.answer, /pick something else/i, text);
  }
  for (const text of ["Ruth didn't cancel", "Ruth isn't cancelling", "Ruth can still come"]) {
    const r = await fresh(text);
    assert.match(r.answer, /calendar is unchanged/i, text + ": " + r.answer);
    assert.ok(!r.alternatives && !r.decision, text);
  }
  for (const text of ["What if Ruth cancels?", "Ruth might not come"]) {
    const r = await fresh(text);
    assert.match(r.answer, /If Ruth.*coverage/, text + ": " + r.answer);
    assert.match(r.answer, /calendar is unchanged/i, text);
    assert.ok(!r.alternatives && !r.decision, text);
  }
  assert.equal(t.task("Park with Ruth").status, "scheduled");
  assert.equal(proposals(), 0, "answers alone never write a proposal");
});

test("'she' means the person just named; with nobody named, Saathi asks who; a clear can't-come wins over a follow-up what-if", async () => {
  const t = await family();
  const reset = () => t.request("POST", `/api/patients/${t.patientId}/assistant/reset`, {});
  const proposals = () => t.db.prepare("SELECT count(*) n FROM schedule_proposals").get().n;
  await reset();
  await t.ask("Who is Ruth?");
  const preview = await t.ask("What if she cancels?");
  assert.match(preview.answer, /If Ruth.*coverage/, preview.answer);
  assert.match(preview.answer, /calendar is unchanged/i);
  assert.ok(!preview.alternatives && !preview.decision);
  await reset();
  const who = await t.ask("What if she cancels?");
  assert.match(who.answer, /who do you mean/i, who.answer);
  assert.ok(!who.alternatives && !who.decision);
  await reset();
  const both = await t.ask("Ruth can't come. What if she cancels?");
  assert.ok(both.alternatives, both.answer);
  assert.match(both.answer, /pick something else/i);
  assert.equal(t.task("Park with Ruth").status, "scheduled");
  assert.equal(proposals(), 0);
});

test("morning intake does not settle an evening reminder in Review, history, chat or overdue follow-up", async () => {
  const t = await family("06:00");
  const doses = t.db.prepare("SELECT * FROM tasks WHERE patient_id = ? AND category = 'medication' AND start_at LIKE ? ORDER BY start_at").all(t.patientId, DAY + "%");
  const record = (d, status) => t.tool("record_medication_status", { medication_id: d.linked_id, scheduled_for: d.start_at, task_id: d.id, status });
  const [am, pm] = doses;
  assert.equal(pm.start_at, DAY + "T18:00");
  for (const [d, status] of [[am, "taken"], [pm, "reminder_given"]]) {
    const r = await record(d, status);
    assert.ok(r.ok, JSON.stringify(r.error));
  }
  const summary = (await t.tool("get_shift_summary", { date: DAY })).data;
  assert.match(summary.text, /Needs follow-up: 6:00 PM .*Reminder recorded · intake unconfirmed/);
  assert.equal(summary.medications.length, 1);
  assert.ok(summary.medications[0].report.reporter);
  assert.ok(summary.still_open.some(x => /intake unconfirmed/.test(x)));
  assert.doesNotMatch(summary.text, /Marked complete: .*Baclofen|Reported: Taken/);
  const history = (await t.tool("get_medication_history", { start_date: DAY, end_date: DAY })).data.events;
  assert.equal(history.find(e => e.scheduled_for === pm.start_at).status, "reminder_given");
  const { overdueTasks } = await import("../../server/notifications/optional.js");
  const { overdueText } = await import("../../server/jobs/jobs.js");
  const late = await overdueTasks({ db: t.db, patientId: t.patientId, nowLocal: DAY + "T19:00" });
  assert.ok(!late.tasks.some(x => x.id === am.id));
  assert.match(overdueText(late.tasks.find(x => x.id === pm.id), "Timmy").title, /Intake unconfirmed/);
  const reply = await t.ask("Did Timmy take his evening medicine?");
  assert.match(reply.answer, /6:00 PM .*intake unconfirmed/);
  assert.doesNotMatch(reply.answer, /7:00 AM|Reported: Taken/);
});
