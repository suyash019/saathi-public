// Supplementary cases, separate from the ten frozen hackathon examples. Each
// starts a fresh private visit as Grandma. A different adult decides in the app.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
process.env.SAATHI_DEMO_NOW = "2026-12-03T16:05";

const { setup } = await import("../helpers.js");
const { useTempDocumentsDir } = await import("../documents/doc-helpers.js");
useTempDocumentsDir();
const cases = JSON.parse(readFileSync(new URL("../../scripts/evals/visit-calendar-cases.json", import.meta.url), "utf8"));

for (const { name, text, expected } of cases) {
  test("private visit · " + name, async t => {
    const { app, db } = await setup({ patients: 0 });
    t.after(() => app.close());
    let cookie;
    async function request(url, payload) {
      const headers = { "x-requested-with": "caregiver-app" };
      if (cookie) headers.cookie = cookie;
      const res = await app.inject({ method: payload ? "POST" : "GET", url, headers, payload });
      assert.equal(res.statusCode, 200, res.body);
      if (res.headers["set-cookie"]) cookie = res.headers["set-cookie"].split(";")[0];
      return res.json();
    }
    async function enter(demo) {
      await request("/api/auth/login", { demo });
      return request("/api/auth/me");
    }
    const grandma = await enter("grandma");
    const id = grandma.active_patient_id;
    const path = "/api/patients/" + id;
    const snapshot = () => db.prepare("SELECT id, title, start_at, duration_minutes, status, version FROM tasks WHERE patient_id=? ORDER BY id").all(id);
    const pending = () => db.prepare("SELECT id FROM schedule_proposals WHERE patient_id=? AND status='pending' ORDER BY id").all(id).map(x => x.id);
    const before = snapshot();
    const reply = await request(path + "/assistant/messages", { text, mode: "text" });
    assert.deepEqual(snapshot(), before, "calendar at preview");
    if (expected.explain) {
      assert.deepEqual(pending(), []);
      assert.equal(reply.proposals.length, 0);
      assert.match(reply.answer, new RegExp(expected.explain, "i"));
      if (expected.cited) assert.ok(reply.citations.some(c => c.verified), "missing verified source");
      return;
    }

    assert.equal(reply.proposals.length, 1, reply.answer);
    const [draft] = reply.proposals;
    assert.equal(draft.status, "pending");
    assert.deepEqual(pending(), [draft.id]);
    assert.match(reply.answer, /parent.*approv/i);
    assert.equal(draft.operations.length, 1);
    const op = draft.operations[0];
    const original = expected.edit ? before.find(row => row.id === op.task_id) : undefined;
    if (expected.edit) assert.equal(original?.title, expected.title);
    else assert.equal(op.op, "create");
    assert.equal((op.title ?? original.title).toLowerCase(), expected.title.toLowerCase());
    const start = "2026-12-03T" + expected.time;
    assert.equal(op.start_at ?? original.start_at, start);
    assert.equal(op.duration_minutes ?? original.duration_minutes, expected.duration);

    const parent = await enter("mom");
    assert.equal(parent.active_patient_id, id);
    assert.notEqual(parent.caregiver.id, grandma.caregiver.id);
    assert.deepEqual(snapshot(), before, "calendar after handoff");
    const decision = expected.reject ? "reject" : "apply";
    const result = await request(path + "/tools/" + decision + "_schedule_proposal", { proposal_id: draft.id });
    assert.equal(result.data.proposal.status, expected.reject ? "rejected" : "applied");
    assert.deepEqual(pending(), []);
    if (expected.reject) return assert.deepEqual(snapshot(), before);
    const after = snapshot();
    const saved = after.filter(row => row.start_at === start && row.title.toLowerCase() === expected.title.toLowerCase());
    assert.equal(saved.length, 1);
    assert.equal(saved[0].duration_minutes, expected.duration);
    assert.equal(saved[0].status, "scheduled");
    if (original) assert.equal(saved[0].id, original.id);
    else assert.equal(after.length, before.length + 1);
    const other = rows => rows.filter(row => row.id !== saved[0].id);
    assert.deepEqual(other(after), other(before), "unrelated events");
  });
}
