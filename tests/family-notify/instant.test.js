// Instant family schedule-change alerts: emit at write time, dispatch right after, per-type private
// preferences, follow-up grouping, retries and the audit-log safety net. Senders are doubles.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { family, addTask, DAY } from "./_family.js";
import { config } from "../../server/config.js";
// These tests check off tasks hours ahead of time; the too-early guard has its own tests.
process.env.SAATHI_EARLY_COMPLETE_MINUTES = "100000";
import {
  setFamilyPrefs, getFamilyPrefs, configureFamilyNotify, defaultFamilyPrefs, describeChange, DEFAULT_ON_TYPES, CHANGE_TYPES,
} from "../../server/notifications/family-changes.js";
import { newId } from "../../server/lib/util.js";

config.email = {}; // never real Gmail
const HERE = path.dirname(fileURLToPath(import.meta.url));

function fakeTransport() {
  const mails = [];
  return { mails, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@test>`, rejected: [] }) };
}

test("a tool call that moves a task reaches push and email fakes without any job tick or clock change", async (t) => {
  const f = await family();
  const mail = fakeTransport();
  const seen = { push: null, email: null };
  const start = performance.now();
  const pushSender = async (sub, payload) => {
    seen.push ??= performance.now() - start;
    return f.pushSender(sub, payload);
  };
  const emailTransport = { sendMail: async (m) => ((seen.email ??= performance.now() - start), mail.sendMail(m)) };
  configureFamilyNotify(f.db, { pushSender, emailTransport });

  const r = await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` });
  const toolMs = performance.now() - start;
  assert.equal(r.ok, true, JSON.stringify(r.error));
  await f.settled();

  assert.equal(f.pushTo("mom").length, 1);
  assert.equal(f.pushTo("dad").length, 1);
  assert.deepEqual(mail.mails.map((m) => m.subject), ["Timmy's schedule changed", "Timmy's schedule changed"]);
  const momEmail = f.db.prepare("SELECT email FROM caregivers WHERE id = ?").get(f.mom).email;
  assert.equal(mail.mails.filter((m) => m.to === momEmail).length, 1);
  assert.equal(f.inApp(f.mom).length, 1);
  assert.ok(seen.push !== null && seen.email !== null);
  t.diagnostic(`tool call ${toolMs.toFixed(1)} ms; first push ${seen.push.toFixed(1)} ms; first email ${seen.email.toFixed(1)} ms after the call started`);
  assert.ok(seen.push < 2000 && seen.email < 2000, "delivered within the same test, well under the old 60 s poll + 2 min batch");
});

test("type filtering: a member who only wants 'removed' gets nothing for a move, but does for a cancellation", async () => {
  const f = await family();
  setFamilyPrefs(f.db, f.mom, f.patientId, { schedule_changes: true, channels: ["email"], types: ["removed"] });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(f.emailTo(f.mom).length, 0, "Mom does not want moves");
  assert.equal(f.inApp(f.mom).length, 0);
  assert.equal(f.emailTo(f.dad).length, 1, "Dad (parent defaults) does");

  // A proposal with a cancellation: Dad hears about the proposal; Mom (removed only) does not.
  const p = await f.toolAs(f.grandma, "propose_schedule_changes", { request_summary: "Cancel the park today", operations: [{ op: "cancel", task_id: f.park }] });
  assert.equal(p.ok, true, JSON.stringify(p.error));
  await f.runJob(61_000); // Dad's follow-up window
  const suggested = f.inApp(f.dad).find((n) => n.title === "Kamala (Family caregiver) suggested a change to Timmy's schedule");
  assert.ok(suggested, JSON.stringify(f.inApp(f.dad).map((n) => n.title)));
  assert.equal(suggested.body, "• cancel Park with Ruth, waiting for approval");
  assert.match(f.emailTo(f.dad).at(-1).text, /\n- cancel Park with Ruth, waiting for approval\n/);
  assert.match(f.pushTo("dad").at(-1).payload.body, /cancel Park with Ruth, waiting for approval$/);
  assert.equal(f.emailTo(f.mom).length, 0);
  assert.equal(f.inApp(f.mom).length, 0);

  // A parent approves (only parents hold schedule.approve; Grandma can't approve her own suggestion).
  // The applied cancellation reaches Mom at once (her window was never opened).
  const own = await f.toolAs(f.grandma, "apply_schedule_proposal", { proposal_id: p.data.proposal_id });
  assert.equal(own.ok, false, "the suggester cannot approve");
  const ap = await f.toolAs(f.dad, "apply_schedule_proposal", { proposal_id: p.data.proposal_id });
  assert.equal(ap.ok, true, JSON.stringify(ap.error));
  await f.settled();
  assert.equal(f.emailTo(f.mom).length, 1);
  assert.match(f.emailTo(f.mom)[0].text, /^\w+ changed Timmy's schedule:\n\n- cancelled Park with Ruth\n/);
  assert.match(f.inApp(f.mom)[0].title, /^\w+ changed Timmy's schedule$/);
});

test("completed is off by default for parents; marking done reaches only those who opted in", async () => {
  const f = await family();
  assert.deepEqual(defaultFamilyPrefs({ role: "parent" }).types, DEFAULT_ON_TYPES);
  assert.ok(!DEFAULT_ON_TYPES.includes("completed"));
  assert.deepEqual(defaultFamilyPrefs({ role: "sibling" }).types, []);
  setFamilyPrefs(f.db, f.dad, f.patientId, { schedule_changes: true, channels: ["email"], types: [...CHANGE_TYPES] });
  // The fixture day is fixed (DAY) and may still be ahead of the real clock: allow marking it done that early.
  const earlyWindow = process.env.SAATHI_EARLY_COMPLETE_MINUTES;
  process.env.SAATHI_EARLY_COMPLETE_MINUTES = String(366 * 24 * 60);
  let done;
  try {
    done = await f.toolAs(f.grandma, "complete_task", { task_id: f.park });
  } finally {
    if (earlyWindow === undefined) delete process.env.SAATHI_EARLY_COMPLETE_MINUTES;
    else process.env.SAATHI_EARLY_COMPLETE_MINUTES = earlyWindow;
  }
  assert.equal(done.ok, true, JSON.stringify(done.error));
  await f.settled();
  assert.equal(f.emailTo(f.mom).length + f.pushTo("mom").length + f.inApp(f.mom).length, 0, "Mom: completed is off by default");
  assert.match(f.emailTo(f.dad)[0].text, /- marked Park with Ruth done/);
  assert.equal((await f.toolAs(f.grandma, "skip_task", { task_id: addTask(f.db, f.patientId, { title: "Reading", start: `${DAY}T19:00` }) })).ok, true);
  await f.settled();
  assert.equal(f.emailTo(f.mom).length, 1, "skipped is on by default");
  assert.match(f.emailTo(f.mom)[0].text, /- skipped Reading/);
  assert.match(f.pushTo("mom")[0].payload.body, /skipped Reading/);
});

test("a failed send does not fail the tool call; the job retries it with backoff and it is sent once", async () => {
  const f = await family();
  let calls = 0;
  const mail = fakeTransport();
  const flaky = {
    sendMail: async (m) => {
      calls++;
      if (calls === 1) throw new Error("mail server is down");
      return mail.sendMail(m);
    },
  };
  configureFamilyNotify(f.db, { emailTransport: flaky });
  setFamilyPrefs(f.db, f.dad, f.patientId, { schedule_changes: false, channels: [] });
  const r = await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` });
  assert.equal(r.ok, true, "the tool call succeeds regardless of delivery");
  await f.settled();
  let d = f.db.prepare("SELECT status, reason, attempts, next_attempt_at FROM family_notification_deliveries WHERE caregiver_id = ? AND channel = 'email'").get(f.mom);
  assert.equal(d.status, "failed");
  assert.match(d.reason, /mail server is down/);
  assert.equal(d.attempts, 1);
  assert.ok(d.next_attempt_at);
  assert.equal(f.pushTo("mom").length, 1, "other channels were not held back");
  await f.runJob(30_000);
  assert.equal(f.emailTo(f.mom).length, 0, "not before the backoff");
  await f.runJob(2 * 60_000);
  d = f.db.prepare("SELECT status, attempts FROM family_notification_deliveries WHERE caregiver_id = ? AND channel = 'email'").get(f.mom);
  assert.deepEqual([d.status, d.attempts], ["sent", 2]);
  await f.runJob(10 * 60_000);
  assert.equal(f.emailTo(f.mom).length, 1, "sent exactly once");
  assert.equal(mail.mails.length, 1);
  assert.equal(f.pushTo("mom").length, 1);
});

test("if dispatch itself fails, the event stays queued and the job dispatches it", async () => {
  const f = await family();
  let fail = true;
  configureFamilyNotify(f.db, {
    canRead: async () => {
      if (fail) throw new Error("permissions unavailable");
      return true;
    },
  });
  const r = await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` });
  assert.equal(r.ok, true);
  await f.settled();
  assert.equal(f.emails.length + f.pushes.length, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM schedule_change_events WHERE processed_at IS NULL").get().n, 1);
  fail = false;
  await f.runJob(10_000);
  assert.equal(f.emailTo(f.mom).length, 1);
  assert.equal(f.emailTo(f.dad).length, 1);
  assert.equal(f.pushTo("mom").length, 1);
  assert.equal(f.pushTo("dad").length, 1);
  await f.runJob(5 * 60_000);
  assert.equal(f.emails.length, 2, "nothing twice");
  assert.equal(f.pushes.length, 2, "nothing twice");
});

test("crash between write and emit: the job recovers the change from the audit log, once", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${DAY}T16:00:00Z`) });
  const f = await family();
  // The write and its audit row happened, but the process died before emitting (no executeTool emit).
  const { updateTask } = await import("../../server/scheduling/operations.js");
  const { makeContext } = await import("../../server/tools/registry.js");
  updateTask(f.db, { patientId: f.patientId, caregiverId: f.grandma, actor: "caregiver", taskId: f.park, startAt: `${DAY}T17:15` });
  const ctx = makeContext({ db: f.db, caregiverId: f.grandma, patientId: f.patientId, actor: "caregiver" });
  ctx.audit("tool:update_task", { input: { task_id: f.park, start_at: `${DAY}T17:15` } });
  await f.settled();
  assert.equal(f.emails.length + f.pushes.length, 0, "nothing was emitted");
  const out = await f.runJob(5_000);
  assert.equal(out.ingested, 1);
  assert.match(f.pushTo("mom")[0].payload.body, /moved Park with Ruth to 5:15 PM/);
  assert.match(f.emailTo(f.mom)[0].text, /- moved Park with Ruth to [^\n]*5:15 PM/);
  // A normal (emitted) change is not picked up a second time by the safety net.
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, duration_minutes: 30 })).ok, true);
  await f.settled();
  const again = await f.runJob(3 * 60_000);
  assert.equal(again.ingested, 0);
  await f.runJob(6 * 60_000);
  assert.equal(f.pushTo("mom").length, 2, "the recovered change and one follow-up; no duplicates");
  assert.equal(f.emailTo(f.mom).length, 2);
});

test("medicine changes stay anonymous in every type (done, missed, moved)", async () => {
  const f = await family();
  const now = new Date().toISOString();
  const medId = newId();
  f.db.prepare("INSERT INTO medications(id, patient_id, name, dose, origin, created_at, updated_at) VALUES (?,?,?,?, 'manual', ?, ?)").run(medId, f.patientId, "Amoxicillin", "250 mg", now, now);
  const task = addTask(f.db, f.patientId, { title: "Amoxicillin 250 mg", category: "medication", start: `${DAY}T18:00`, duration: 5, linked_table: "medications", linked_id: medId, constraint: "hard" });
  const describe = (action, input) => describeChange(f.db, { action, input, patientId: f.patientId, today: DAY });
  const taken = describe("tool:record_medication_status", { medication_id: medId, scheduled_for: `${DAY}T18:00`, status: "taken" });
  const missed = describe("tool:record_medication_status", { medication_id: medId, scheduled_for: `${DAY}T18:00`, status: "missed" });
  const refused = describe("tool:record_medication_status", { medication_id: medId, scheduled_for: `${DAY}T18:00`, status: "refused", note: "spat it out" });
  const moved = describe("tool:update_task", { task_id: task, duration_minutes: 10 });
  assert.deepEqual([taken[0].type, missed[0].type, refused[0].type, moved[0].type], ["completed", "missed", "missed", "moved"]);
  assert.equal(taken[0].task_id, task);
  for (const c of [taken, missed, refused, moved].flat()) assert.doesNotMatch(c.text, /amoxicillin|250|\bmg\b|spat/i, c.text);
  assert.equal(describe("tool:record_medication_status", { medication_id: medId, scheduled_for: `${DAY}T18:00`, status: "reminder_given" }), null);

  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: task, notes: "With dinner" })).ok, true);
  await f.settled();
  // Links carry random ids; only the words matter here.
  const noLinks = (s) => String(s).replace(/https?:\/\/[^\s"<]+/g, "");
  const sent = [...f.emails.flatMap((m) => [m.subject, noLinks(m.text), noLinks(m.html)]), ...f.pushes.map((p) => `${p.payload.title} ${p.payload.body}`)];
  assert.ok(sent.length > 0);
  for (const s of sent) assert.doesNotMatch(s, /amoxicillin|250|\bmg\b|dinner/i, s);
  assert.match(f.pushTo("mom")[0].payload.body, /a medicine reminder/);
});

test("preferences are private: no tool reads them, and each member's route returns only their own", async () => {
  const f = await family();
  const { loadTools, allTools, toolsForAgent } = await import("../../server/tools/registry.js");
  await loadTools();
  const words = (n) => n.toLowerCase().split("_");
  const offending = allTools().filter((t) => {
    const w = words(t.name);
    const aboutFamilyAlerts = w.includes("family") || w.includes("member") || w.includes("members") || (w.includes("schedule") && w.includes("change"));
    return aboutFamilyAlerts && /pref|alert|notif/i.test(`${t.name} ${t.description}`);
  });
  assert.deepEqual(offending.map((t) => t.name), [], "no tool exposes family alert preferences");
  // The only preference tools are the caller's own general notification settings: no way to name anyone else.
  const { toolJsonSchema } = await import("../../server/tools/registry.js");
  for (const agent of ["assistant", "scheduling", "monitor", "medication", "patient", "logs", "nutrition", "family"]) {
    for (const t of toolsForAgent(agent).filter((x) => /pref/i.test(x.name) && /notif|alert/i.test(x.name))) {
      assert.deepEqual(t.name.match(/^(get|update)_notification_preferences$/)?.[0], t.name, `${agent}: unexpected prefs tool ${t.name}`);
      const props = Object.keys(toolJsonSchema(t).properties ?? {});
      assert.ok(!props.some((p) => /caregiver|member|user|patient|child/i.test(p)), `${t.name} cannot target another person (${props})`);
    }
  }
  // No tool module reads the prefs table or helper at all.
  const toolsDir = path.join(HERE, "../../server/tools");
  for (const file of readdirSync(toolsDir).filter((x) => x.endsWith(".js"))) {
    const src = readFileSync(path.join(toolsDir, file), "utf8");
    assert.doesNotMatch(src, /family_notification_prefs|getFamilyPrefs|types_json/, file);
  }

  // Dad saves private choices; Grandma (the signed-in member) sees only hers, and cannot name Dad.
  setFamilyPrefs(f.db, f.dad, f.patientId, { schedule_changes: true, channels: ["push"], types: ["missed"] });
  const url = `/api/children/${f.patientId}/notification-prefs`;
  let r = await f.request("GET", url);
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.deepEqual(Object.keys(body.prefs).sort(), ["channels", "schedule_changes", "source", "types"]);
  assert.ok(!r.body.includes(f.dad) && !r.body.includes("\"missed\"]"), "nothing about Dad's settings");
  assert.deepEqual(body.types_available, CHANGE_TYPES);
  r = await f.request("GET", `${url}?caregiver_id=${f.dad}`);
  assert.deepEqual(r.json().prefs, body.prefs, "query parameters cannot select another member");
  r = await f.request("PUT", url, { schedule_changes: true, channels: ["email"], types: ["moved"], caregiver_id: f.dad });
  assert.equal(r.statusCode, 400, "strict input");
  r = await f.request("PUT", url, { schedule_changes: true, channels: ["email"], types: ["moved", "gossip"] });
  assert.equal(r.statusCode, 400, "unknown types refused");
  r = await f.request("PUT", url, { schedule_changes: true, channels: ["email"], types: ["moved", "missed"] });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().prefs.types, ["moved", "missed"]);
  assert.deepEqual(getFamilyPrefs(f.db, f.dad, f.patientId).types, ["missed"], "Dad's prefs untouched");
  // Leaving types out keeps the saved choice.
  r = await f.request("PUT", url, { schedule_changes: true, channels: ["email", "push"] });
  assert.deepEqual(r.json().prefs.types, ["moved", "missed"]);
});
