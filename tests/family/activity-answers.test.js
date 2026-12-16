import test from "node:test";
import assert from "node:assert/strict";

process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";
const { visit } = await import("./_visit.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
const { activityQuestion } = await import("../../server/assistant/activity-reference.js");
useTempDocumentsDir();

const visible = r => [r.brief.lead, ...r.brief.lines].join(" ");
async function fixture(t) {
  const v = await visit();
  t.after(() => v.app.close());
  const { db, pid, ask } = v;
  const state = () => db.prepare("SELECT id,title,start_at,duration_minutes,status FROM tasks WHERE patient_id=? ORDER BY id").all(pid);
  const read = async text => {
    const before = state();
    const result = await ask(text);
    assert.deepEqual(result.proposals, []);
    assert.deepEqual(state(), before);
    return result;
  };
  return { ...v, read };
}

test("companions come from the dated activity, including after a title and time change", async t => {
  const { db, pid, read } = await fixture(t);
  const initial = await read("Who's driving him to the park today?");
  assert.match(visible(initial), /Ruth.*5:00 PM/);
  assert.ok(initial.citations.some(c => c.verified && /Park with Ruth/.test(c.quote)));
  db.prepare("UPDATE tasks SET title='Museum with Sam', start_at='2026-12-03T17:15' WHERE patient_id=? AND start_at LIKE '2026-12-03%' AND title LIKE 'Park%'").run(pid);
  for (const q of ["Who is Timmy going to the museum with?", "Who will take him to the museum and when?", "Who is joining him at the museum?"]) {
    const r = await read(q);
    assert.match(visible(r), /Museum with Sam.*5:15 PM/, q);
    assert.doesNotMatch(visible(r), /Ruth|headphones/);
  }
  assert.match(visible(await read("Who is taking him to the museum tomorrow?")), /which activity/i);
  db.prepare("UPDATE tasks SET title='Museum' WHERE patient_id=? AND title='Museum with Sam'").run(pid);
  const unnamed = await read("Who is taking him to the museum?");
  assert.match(visible(unnamed), /doesn.t say who/i);
  assert.doesNotMatch(visible(unnamed), /Sam|Ruth/);
  assert.match(visible(await read("Who is Timmy?")), /Timmy Miller/);
});

test("resolve references by subject and occurrence, and clarify tied or missing entries", () => {
  const date = "2026-12-03";
  const a = { id: "a", category: "recreation", title: "Chess with Iris", start_at: date + "T13:00", duration_minutes: 35 };
  const b = { ...a, id: "b", title: "Chess with Kai", start_at: date + "T17:00" };
  const query = (q, tasks = [a,b]) => activityQuestion(q, tasks, ["Zoë"], a, date);
  assert.equal(query("who is accompanying zoë to chess", [a]).slots.task.id, "a");
  assert.equal(query("who is taking zoë to chess").slots.clarifyActivity, "multiple");
  assert.equal(query("when does the chess session end").slots.clarifyActivity, "multiple");
  assert.equal(query("who is taking someone else to chess"), null);
  assert.equal(query("when does the drive to chess end").slots.clarifyActivity, "missing");
  assert.equal(query("how long is it", [b]).slots.clarifyActivity, "missing");
});

test("preparation follows the live event across turns and does not reuse a cancelled task", async t => {
  const { db, pid, read } = await fixture(t);
  assert.match(visible(await read("What do I need to prepare for it?")), /which activity/i);
  await read("What time is the speech call?");
  db.prepare("UPDATE tasks SET start_at='2026-12-03T16:35' WHERE patient_id=? AND title LIKE 'Speech therapy%'").run(pid);
  for (const q of ["What do we need to get ready for that?", "How should I prepare for the appointment?", "Anything I should bring for it?"]) {
    const r = await read(q);
    assert.match(visible(r), /4:35 PM.*talker.*more/i, q);
    assert.ok(r.citations.some(c => c.verified && /talker/i.test(c.quote)));
  }
  db.prepare("UPDATE tasks SET status='cancelled' WHERE patient_id=? AND title LIKE 'Speech therapy%'").run(pid);
  assert.match(visible(await read("What should we pack for it?")), /which activity/i);
});

test("finish times use the current duration, including overnight and paired questions", async t => {
  const { db, pid, read } = await fixture(t);
  db.prepare("UPDATE tasks SET title='Chess with Ivy', duration_minutes=35 WHERE patient_id=? AND start_at LIKE '2026-12-03%' AND title LIKE 'Park%'").run(pid);
  const pair = await read("When does the chess outing wrap up and when is dinner?");
  assert.match(visible(pair), /5:35 PM.*6:00 PM/);
  db.prepare("UPDATE tasks SET start_at='2026-12-03T23:40' WHERE patient_id=? AND title='Chess with Ivy'").run(pid);
  assert.match(visible(await read("When is the chess event over?")), /12:15 AM the next day/);
});

test("the visible reply carries dated school evidence without contradicting or repeating it", async t => {
  const { read } = await fixture(t);
  const r = await read("What did he do in class and when did he feel tired?");
  assert.match(visible(r), /swimming.*tired by 2 PM/i);
  assert.doesNotMatch(visible(r), /couldn.t verify|3 AM|beanbag/i);
  assert.equal(visible(r).match(/swimming/gi).length, 1);
  assert.ok(r.citations.some(c => c.verified && /swimming/i.test(c.quote)));
  const gap = await read("When did he feel tired at home?");
  assert.match(visible(gap), /couldn.t verify/i);
  assert.doesNotMatch(visible(gap), /2 PM|3 AM/);
  assert.match(visible(await read("When did he wake?")), /3 AM/i);
});

test("record labels cannot supply a subject for missing information", async t => {
  const { read } = await fixture(t);
  for (const q of ["Do his notes mention a compass?", "Which colour is his rucksack according to the records?"]) {
    const r = await read(q);
    assert.doesNotMatch(r.answer, /bath|shower chair/i);
    assert.match(visible(r), /didn.t leave|couldn.t|don.t mention/i);
  }
});
