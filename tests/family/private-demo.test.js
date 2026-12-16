import { visit } from "./_visit.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { useTempDocumentsDir } from "../documents/doc-helpers.js";
useTempDocumentsDir();
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";

test("new visitors get their own family and clock, switching adults shares the plan only", async () => {
  const { app, db } = await setup({ patients: 0 });
  const req = async (cookie, url, payload) => {
    const r = await app.inject({
      method: payload ? "POST" : "GET",
      url,
      headers: { "x-requested-with": "caregiver-app", ...(cookie ? { cookie } : {}) },
      payload,
    });
    assert.equal(r.statusCode, 200, r.body);
    return r;
  };
  const enter = async (demo, last, reset = false) => {
    const r = await req(last, "/api/auth/login", { demo, reset });
    const cookie = r.headers["set-cookie"].split(";")[0];
    const me = (await req(cookie, "/api/auth/me")).json();
    assert.equal(me.private_demo, true);
    assert.equal(new Date(Date.now() + me.clock.offset_ms).toISOString().slice(0, 16), "2026-12-03T21:05");
    return { cookie, pid: me.active_patient_id, id: me.caregiver.id };
  };
  const a = await enter("grandma");
  const b = await enter("grandma");
  assert.notEqual(a.pid, b.pid);
  assert.notEqual(a.id, b.id);
  const path = (p) => "/api/patients/" + p.pid + "/assistant/";
  const ask = async (p, text) => (await req(p.cookie, path(p) + "messages", { text })).json();
  const history = async (p) => (await req(p.cookie, path(p) + "conversation")).json().messages;
  const ruth = await ask(a, "ruth cancelled what do we do");
  assert.ok(ruth.alternatives, ruth.answer);
  assert.equal((await history(b)).length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM allergies WHERE patient_id=?").get(a.pid).n, 2);
  const fish = await ask(a, "Can Timmy eat sardines?");
  assert.match(fish.answer, /fish/i);
  assert.ok(fish.citations.some((c) => /fish/i.test(c.quote)));
  const mom = await enter("mom", a.cookie);
  assert.equal(mom.pid, a.pid);
  assert.equal((await history(mom)).length, 0);
  const back = await enter("grandma", mom.cookie);
  assert.equal((await history(back)).length, 4);
  const fresh = await enter("grandma", back.cookie, true);
  assert.notEqual(fresh.pid, a.pid);
  assert.equal((await history(fresh)).length, 0);
});

test("selected records have independent sources, history, follow-ups and reset", async () => {
  const { db, pid, ask, send, grandma } = await visit();
  const doc = (title) => db.prepare("SELECT id FROM documents WHERE patient_id=? AND title LIKE ?").get(pid, "%" + title + "%").id;
  const school = doc("School"),
    mother = doc("from Mom");
  await ask("What's next?");
  const note = await ask("What did school say about swimming?", [school]);
  assert.match(note.answer, /tired by 2 PM/);
  assert.ok(note.citations.length && note.citations.every((c) => c.document_id === school && c.verified));
  assert.match((await ask("Which page?", [school])).answer, /tired by 2 PM/);
  assert.match((await ask("What happened at swimming?", [mother])).answer, /couldn.t verify/);
  const fish = doc("Fish allergy");
  const allergy = await ask("What does the record say about fish allergy?", [fish]);
  assert.match(allergy.answer, /Timmy has a fish allergy/);
  assert.ok(allergy.citations.every((c) => c.document_id === fish));
  assert.doesNotMatch(allergy.answer, /kiwi/i);
  const combined = await ask("Summarize these records", [mother, school]);
  const history = async (ids) => (await send("assistant/conversation" + (ids ? "?documents=" + ids.join(",") : ""))).messages;
  assert.equal((await history([school, mother])).at(-1).id, combined.message_id);
  await send("assistant/reset", { document_ids: [school] });
  assert.equal((await history([school])).length, 0);
  assert.equal((await history([mother])).length, 2);
  assert.equal((await history()).length, 2);
  const urgent = await ask("He stopped breathing", [school]);
  assert.match(urgent.answer, /911/);
  assert.equal(urgent.citations.length, 0);
  db.prepare("UPDATE caregiver_patients SET permissions_json=? WHERE patient_id=? AND caregiver_id=?").run(
    '["schedule.read"]',
    pid,
    grandma,
  );
  assert.equal((await history()).length, 0);
  assert.doesNotMatch((await ask("What allergies does he have?")).answer, /fish|kiwi/i);
  assert.doesNotMatch((await ask("What's next?")).answer, /baclofen|5 mg/i);
});

for (const delegated of [true, false])
  test("confirmed art with routine grant " + delegated, async () => {
    const { db, pid, grandma, ask, tool } = await visit();
    if (!delegated) db.prepare("UPDATE caregiver_patients SET permissions_json=NULL WHERE caregiver_id=?").run(grandma);
    const park = (await ask("Ruth cancelled today")).alternatives.task_id;
    const options = await tool("find_alternatives", { task_id: park });
    assert.equal(options.can_confirm, delegated);
    const art = options.options.find((o) => o.kind === "home");
    const chosen = await tool("choose_alternative", { task_id: park, option_id: art.id, confirmed: art.confirm, confirm_change: true });
    assert.equal(chosen.proposal.status, delegated ? "applied" : "pending");
    assert.equal(db.prepare("SELECT status FROM tasks WHERE id=?").get(park).status, delegated ? "cancelled" : "scheduled");
    const { dispatchSettled, dispatchEvents } = await import("../../server/notifications/family-changes.js");
    await dispatchSettled();
    await dispatchEvents(db);
    // Demo visits get the same email and push alerts as any family. The sample family's own accounts use
    // reserved example addresses, which live email never sends to; here (no Gmail) they reach the mock outbox.
    const deliveries = db.prepare("SELECT channel, status FROM family_notification_deliveries WHERE patient_id=?").all(pid);
    assert.ok(deliveries.some((d) => d.channel === "email"), "the parent's email alert is queued");
    assert.ok(deliveries.every((d) => d.status !== "sent"), "nothing reaches a real inbox from the sample family");
    const update = await ask("Does Mom know?");
    assert.match(update.answer, /notification for Mom|queued/i);
    assert.match(update.answer, /can.t confirm she.s seen/i);
    const status = await ask("Did Mom approve art?");
    assert.match(status.answer, delegated ? /Grandma confirmed.*separate parent approval/i : /waiting for/i);
    assert.doesNotMatch(status.answer, /Yes\. Mom approved/i);
    const replay = await ask("Ruth cancelled today");
    assert.match(replay.answer, delegated ? /replaced with Make art at home/i : /waiting for review/i);
    assert.ok(!replay.alternatives);
    assert.equal(db.prepare("SELECT count(*) n FROM schedule_proposals WHERE patient_id=?").get(pid).n, 1);
  });

test("cancellation after the time window never offers a stale change", async () => {
  const { db, pid, ask } = await visit();
  db.prepare("UPDATE demo_visits SET started_at=? WHERE patient_id=?").run(new Date(Date.now() - 3 * 3600000).toISOString(), pid);
  const late = await ask("Ruth cancelled what do we do");
  assert.match(late.answer, /has passed/);
  assert.ok(!late.alternatives && !late.decision);
});

test("a selected calendar day is a hint and an explicit day takes priority", async () => {
  const { ask } = await visit();
  const page = { path: "/calendar?date=2026-12-04" };
  assert.match((await ask("What is on the schedule?", undefined, page)).answer, /tomorrow/);
  assert.match((await ask("What is on the schedule today?", undefined, page)).answer, /today/);
});
