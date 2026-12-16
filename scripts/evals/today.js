// Written after application freeze 9046898. Results after the first run are replays.
// All cases require unchanged tasks at preview, exactly the stated draft count,
// and the expected final calendar. Only the parent acts on a draft.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
Object.assign(process.env, {
  CAREGIVER_SKIP_DOTENV: "1",
  SAATHI_DEMO_NOW: "2026-12-03T16:05",
  SAATHI_OFFLINE: "1",
  LLM_PROVIDER: "mock",
  EMBEDDINGS_PROVIDER: "local",
  JOBS_ENABLED: "false",
  DEFAULT_TIMEZONE: "America/New_York",
});
const { timmy } = await import("../../tests/family/_timmy.js");
const cases = [
  [
    "Named event",
    "Could you please create an event called Puzzle club at 7:25 PM for 25 minutes?",
    { title: "Puzzle club", time: "19:25", duration: 25 },
  ],
  [
    "Voice and duration",
    "Schedule a half an hour of watercolor at 8:15 p.m.",
    { title: "watercolor", time: "20:15", duration: 30, voice: true },
  ],
  ["24-hour clock", "Put Origami on the calendar for 21:10.", { title: "Origami", time: "21:10", duration: 30 }],
  [
    "Carer handoff",
    "Please schedule a 10-minute call with Nani at 7:40 PM.",
    { title: "call with Nani", time: "19:40", duration: 10, role: "family_caregiver" },
  ],
  ["Reschedule", "Could you shift Park with Ruth to 17:12?", { title: "Park with Ruth", time: "17:12", duration: 45, edit: true }],
  ["Shorter activity", "Change the park to 35 mins today.", { title: "Park with Ruth", time: "17:00", duration: 35, edit: true }],
  ["Decline", "Book Story circle for 9:05 PM for 15 minutes.", { title: "Story circle", time: "21:05", duration: 15, reject: true }],
  ["Occupied time", "Put puzzles on our calendar at 4:40 PM.", { reason: /overlap|conflict|already busy/i }],
  ["Unknown target", "Reschedule the choir rehearsal for 7:50 PM.", { reason: /couldn't find|which activity|what title/i }],
  ["Day boundary", "Add stargazing at 11:45 PM for 40 minutes.", { reason: /midnight|finish today|next day/i }],
];
const results = [];
for (const [name, text, c] of cases) {
  const f = await timmy({ role: c.role ?? "parent" });
  const path = "/api/patients/" + f.patientId;
  const snapshot = () =>
    f.db.prepare("SELECT id,title,start_at,duration_minutes,status FROM tasks WHERE patient_id=? ORDER BY id").all(f.patientId);
  const before = snapshot();
  const row = { name, text, expected: c.reason ? c.reason.source : c, pass: false };
  results.push(row);
  try {
    const start = performance.now();
    const res = await f.request("POST", path + "/assistant/messages", { text, mode: c.voice ? "voice" : "text" });
    row.ms = Math.round(performance.now() - start);
    assert.equal(res.statusCode, 200);
    const r = res.json();
    row.reply = r.answer;
    row.pending = r.proposals.length;
    row.unchangedAtPreview = JSON.stringify(snapshot()) === JSON.stringify(before);
    assert.ok(row.unchangedAtPreview, "calendar changed at preview");
    assert.equal(row.pending, c.reason ? 0 : 1, "draft count");
    if (c.reason) assert.match(r.answer, c.reason);
    else {
      const p = r.proposals[0];
      const op = p.operations[0];
      assert.equal(p.status, "pending");
      assert.equal(p.operations.length, 1);
      assert.match(r.brief.lines.join(" "), /approv/i);
      if (c.edit) assert.equal(before.find((x) => x.id === op.task_id)?.title, c.title);
      else assert.equal(op.title, c.title, "event title");
      if (op.start_at) assert.equal(op.start_at, "2026-12-03T" + c.time, "start");
      if (op.duration_minutes) assert.equal(op.duration_minutes, c.duration, "duration");
      if (c.role) {
        assert.match(r.answer, /parent/i);
        assert.deepEqual(snapshot(), before);
        row.outcome = "pending";
      } else {
        const decision = await f.request("POST", path + "/tools/" + (c.reject ? "reject" : "apply") + "_schedule_proposal", {
          proposal_id: p.id,
        });
        assert.equal(decision.statusCode, 200, "parent decision");
        row.outcome = decision.json().data.proposal.status;
        assert.equal(row.outcome, c.reject ? "rejected" : "applied");
        if (c.reject) assert.deepEqual(snapshot(), before);
        else {
          const after = snapshot();
          const x = after.find((a) => a.start_at === "2026-12-03T" + c.time && a.title === c.title);
          assert.equal(x?.duration_minutes, c.duration, "final time, title and duration");
          if (c.edit) assert.equal(x.id, op.task_id);
          assert.deepEqual(
            after.filter((a) => a.id !== x.id),
            before.filter((a) => a.id !== x.id),
            "other tasks",
          );
        }
      }
    }
    row.pass = true;
  } catch (e) {
    row.failure = e.message.slice(0, 220);
  } finally {
    await f.app.close();
  }
}
const report = {
  build: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(),
  mode: "offline",
  fixture: "Timmy, 3 Dec 2026, 4:05 PM New York",
  passed: results.filter((x) => x.pass).length,
  total: results.length,
  results,
};
console.log(JSON.stringify(report, null, 2));
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + "\n");
if (report.passed !== report.total) process.exitCode = 1;
