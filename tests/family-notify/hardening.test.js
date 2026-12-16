// Hardening for F2 family schedule-change alerts: delivery state machine edge cases, access changes while
// a message waits, the sample clock, push subscription safety and payload limits, and email/log hygiene.
import test from "node:test";
import assert from "node:assert/strict";
import { family, addTask, DAY } from "./_family.js";
import { config } from "../../server/config.js";
import {
  setFamilyPrefs, configureFamilyNotify, familyScheduleChangesJob, channelStatus, dispatchSettled,
} from "../../server/notifications/family-changes.js";
import { updatePreferences } from "../../server/notifications/index.js";
import { visitClock } from "../../server/lib/util.js";

config.email = {}; // never real Gmail

const deliveries = (db, cg, channel) =>
  db.prepare("SELECT status, reason, attempts, next_attempt_at FROM family_notification_deliveries WHERE caregiver_id = ? AND channel = ? ORDER BY rowid").all(cg, channel);

test("a member who removed every channel still gets the in-app alert (and nothing else)", async () => {
  const f = await family();
  setFamilyPrefs(f.db, f.mom, f.patientId, { schedule_changes: true, channels: [] });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(f.inApp(f.mom).length, 1, "in-app only");
  assert.equal(f.pushTo("mom").length, 0);
  assert.equal(f.emailTo(f.mom).length, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM family_notification_deliveries WHERE caregiver_id = ?").get(f.mom).n, 0);
  // The follow-up after the grouping window is in-app too.
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, duration_minutes: 30 })).ok, true);
  await f.settled();
  await f.runJob(61_000);
  assert.equal(f.inApp(f.mom).length, 2);
  assert.equal(f.pushTo("mom").length, 0);
  // Turned off completely: nothing at all.
  setFamilyPrefs(f.db, f.dad, f.patientId, { schedule_changes: false, channels: [] });
  const before = f.inApp(f.dad).length;
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T18:15` })).ok, true);
  await f.runJob(10 * 60_000);
  assert.equal(f.inApp(f.dad).length, before);
});

test("a message deferred by quiet hours is not sent if the member lost access, was disabled or turned the channel off meanwhile", async () => {
  const f = await family();
  const cols = new Set(f.db.prepare("PRAGMA table_info(caregiver_patients)").all().map((c) => c.name));
  // Everyone is in quiet hours: all pushes and emails wait.
  for (const cg of [f.mom, f.dad, f.brother]) updatePreferences(f.db, cg, { quiet_hours: { enabled: true, start: "00:00", end: "23:59" } });
  setFamilyPrefs(f.db, f.brother, f.patientId, { schedule_changes: true, channels: ["push", "email"] });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(deliveries(f.db, f.dad, "push")[0].status, "deferred");
  // While the messages wait: the babysitter-style expiry passes for Dad, Mom turns email off, and the
  // brother's account is disabled.
  if (cols.has("access_expires_at")) f.db.prepare("UPDATE caregiver_patients SET access_expires_at = ? WHERE caregiver_id = ?").run(new Date(Date.now() - 1000).toISOString(), f.dad);
  else f.db.prepare("DELETE FROM caregiver_patients WHERE caregiver_id = ?").run(f.dad);
  setFamilyPrefs(f.db, f.mom, f.patientId, { schedule_changes: true, channels: ["push"] });
  f.db.prepare("UPDATE caregivers SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), f.brother);
  for (const cg of [f.mom, f.dad, f.brother]) updatePreferences(f.db, cg, { quiet_hours: { enabled: false } });
  await f.runJob(5 * 60_000);
  assert.equal(f.pushTo("dad").length, 0, "expired access: no push");
  assert.equal(f.emailTo(f.dad).length, 0, "expired access: no email");
  assert.equal(f.pushTo("brother").length, 0, "disabled account: no push");
  assert.equal(f.emailTo(f.brother).length, 0, "disabled account: no email");
  assert.equal(f.pushTo("mom").length, 1, "Mom still wants push");
  assert.equal(f.emailTo(f.mom).length, 0, "Mom turned email off");
  assert.equal(deliveries(f.db, f.dad, "push")[0].status, "skipped");
});

test("a disabled account gets no new alerts", async () => {
  const f = await family();
  f.db.prepare("UPDATE caregivers SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), f.dad);
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(f.inApp(f.dad).length, 0);
  assert.equal(f.pushTo("dad").length, 0);
  assert.equal(f.inApp(f.mom).length, 1);
});

test("with a sample clock, the instant path and the job agree on time: failed sends are retried and windows flush", async () => {
  const f = await family();
  const offset = -20 * 3600_000; // like SAATHI_DEMO_NOW set to yesterday afternoon
  let failOnce = true;
  configureFamilyNotify(f.db, {
    pushSender: async (sub, payload) => {
      if (failOnce && sub.endpoint.endsWith("/mom")) {
        failOnce = false;
        const e = new Error("Service Unavailable");
        e.statusCode = 503;
        throw e;
      }
      return f.pushSender(sub, payload);
    },
  });
  await visitClock.run(offset, async () => {
    assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
    await dispatchSettled();
    assert.equal(deliveries(f.db, f.mom, "push")[0].status, "failed");
    assert.equal(f.pushTo("dad").length, 1);
    // A second change inside the window is held for the follow-up.
    assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, duration_minutes: 30 })).ok, true);
    await dispatchSettled();
    assert.equal(f.pushTo("dad").length, 1);
    // The job runs on the sample clock (as server/index.js starts it).
    await familyScheduleChangesJob({ db: f.db, now: new Date(Date.now() + offset + 2 * 60_000) });
  });
  // Mom's failed push and her follow-up go out together as one message (the retry is due by then).
  assert.equal(f.pushTo("mom").length, 1, "Mom's failed push was retried");
  assert.deepEqual(deliveries(f.db, f.mom, "push").map((d) => d.status).sort(), ["sent", "skipped"]);
  assert.equal(f.pushTo("dad").length, 2, "Dad's follow-up went out");
});

test("a Google-created account has a usable email address for alerts", async () => {
  const f = await family();
  const { signInWithProfile } = await import("../../server/family/google-signin.js");
  const r = signInWithProfile(f.db, { provider: "google", profile: { sub: "g-123", email: "Priya.Rao+family@Gmail.com", email_verified: true, name: "Priya Rao" } });
  const st = channelStatus(f.db, r.caregiverId);
  assert.equal(st.email.has_address, true);
  assert.equal(st.email.address_masked, "p***@gmail.com");
  // Linking Google to an existing (seeded) account keeps that account's address.
  const linked = signInWithProfile(f.db, { provider: "google", profile: { sub: "g-456", email: f.email, email_verified: true, name: "Test" } });
  assert.equal(linked.caregiverId, f.caregiverId);
  assert.equal(channelStatus(f.db, f.caregiverId).email.has_address, true);
  // The settings route returns status.email for the signed-in member.
  const body = (await f.request("GET", `/api/children/${f.patientId}/notification-prefs`)).json();
  assert.equal(body.status.email.has_address, true);
});

// ---------------------------------------------------------------- safety
import { isPushEndpoint, saveSubscription, sendPushToCaregiver, pushPayload, defaultPushSender } from "../../server/integrations/webpush.js";
import { sendEmail, buildRawMessage, redactEmails } from "../../server/integrations/email.js";

test("push subscriptions must be https on a known push service (no SSRF), and are capped per member", async () => {
  const f = await family();
  for (const ok of [
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
    "https://web.push.apple.com/QGx",
  ]) assert.equal(isPushEndpoint(ok), true, ok);
  for (const bad of [
    "http://fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com.evil.example/x",
    "https://evilfcm.googleapis.com/x",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/admin",
    "https://user:pw@fcm.googleapis.com/x",
    "https://fcm.googleapis.com:8443/x",
    "https://example.com/push",
    "not a url",
  ]) assert.equal(isPushEndpoint(bad), false, bad);
  const keys = { p256dh: "BPfakeP256dhKeyForTestsOnly0000", auth: "fakeAuthKey0000" };
  let r = await f.request("POST", "/api/push/subscribe", { endpoint: "https://169.254.169.254/latest/meta-data", keys });
  assert.equal(r.statusCode, 400);
  r = await f.request("POST", "/api/push/subscribe", { endpoint: "https://internal.example.com/hook", keys });
  assert.equal(r.statusCode, 400);
  assert.throws(() => saveSubscription(f.db, f.mom, { endpoint: "https://10.0.0.5/x", keys }), /push service/);
  // Never more than 10 devices per member: the oldest go.
  for (let i = 0; i < 15; i++) saveSubscription(f.db, f.dad, { endpoint: `https://fcm.googleapis.com/fcm/send/dev-${i}`, keys });
  const left = f.db.prepare("SELECT endpoint FROM push_subscriptions WHERE caregiver_id = ?").all(f.dad).map((x) => x.endpoint);
  assert.equal(left.length, 10);
  assert.ok(left.includes("https://fcm.googleapis.com/fcm/send/dev-14"));
  assert.ok(!left.includes("https://push.example.test/dad"));
  // A row saved before the check is never contacted by the real sender; it is removed.
  const res = await sendPushToCaregiver({ db: f.db, caregiverId: f.mom, payload: { title: "t", body: "b", url: "/" }, sender: defaultPushSender });
  assert.equal(res.status, "failed");
  assert.equal(res.reason, "subscription_gone");
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE caregiver_id = ?").get(f.mom).n, 0);
});

test("push payloads stay under the 4 KB limit and only carry in-app links", async () => {
  const f = await family();
  f.db.prepare("UPDATE patients SET preferred_name = ? WHERE id = ?").run("T".repeat(5000), f.patientId);
  f.db.prepare("UPDATE caregivers SET name = ? WHERE id = ?").run("Ü".repeat(3000), f.grandma);
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, title: "ü".repeat(200) })).ok, true);
  await f.settled();
  const p = f.pushTo("mom")[0];
  assert.ok(p, "Mom got a push");
  assert.ok(Buffer.byteLength(JSON.stringify(p.payload)) < 3000, `payload ${Buffer.byteLength(JSON.stringify(p.payload))} bytes`);
  assert.equal(JSON.parse(pushPayload({ title: "x", body: "y", url: "https://evil.example/" })).url, "/");
  assert.equal(JSON.parse(pushPayload({ title: "x", body: "y", url: "//evil.example/" })).url, "/");
});

test("transient push service errors (429, 5xx) never drop a device; 410 does", async () => {
  const f = await family();
  let code = 503;
  const sender = async () => {
    const e = new Error("push service error");
    e.statusCode = code;
    throw e;
  };
  for (let i = 0; i < 8; i++) await sendPushToCaregiver({ db: f.db, caregiverId: f.mom, payload: { title: "t", body: "b", url: "/" }, sender });
  code = 429;
  for (let i = 0; i < 8; i++) await sendPushToCaregiver({ db: f.db, caregiverId: f.mom, payload: { title: "t", body: "b", url: "/" }, sender });
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE caregiver_id = ?").get(f.mom).n, 1, "still subscribed");
  code = 410;
  const r = await sendPushToCaregiver({ db: f.db, caregiverId: f.mom, payload: { title: "t", body: "b", url: "/" }, sender });
  assert.equal(r.reason, "subscription_gone");
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE caregiver_id = ?").get(f.mom).n, 0);
});

test("task titles and names cannot inject email headers or HTML", async () => {
  const f = await family();
  const mails = [];
  configureFamilyNotify(f.db, { emailTransport: { sendMail: async (m) => (mails.push(m), { messageId: "<1@test>", rejected: [] }) } });
  f.db.prepare("UPDATE patients SET preferred_name = ? WHERE id = ?").run("Timmy\r\nBcc: victim@example.org", f.patientId);
  f.db.prepare("UPDATE caregivers SET name = ? WHERE id = ?").run("Kamala\r\nX-Evil: 1", f.grandma);
  const evil = addTask(f.db, f.patientId, { title: "<img src=x>\r\nBcc: victim@example.org", start: `${DAY}T18:00` });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: evil, start_at: `${DAY}T18:30` })).ok, true);
  await f.settled();
  const m = mails.find((x) => x.to.startsWith("anjali"));
  assert.ok(m, "Mom got an email");
  assert.doesNotMatch(m.subject, /[\r\n]/);
  assert.doesNotMatch(m.html, /<img/);
  // Escaped, on one line, and (since the red-team fixes) with the domain defanged.
  assert.match(m.html, /&lt;img src=x&gt; Bcc: victim@example(?:\[\.\]|\.)org/);
  const raw = (await buildRawMessage({ from: "Saathi <a@b.example>", to: m.to, subject: m.subject, text: m.text, html: m.html })).toString();
  const headers = raw.split("\r\n\r\n")[0];
  assert.doesNotMatch(headers, /^Bcc:/im);
  assert.doesNotMatch(headers, /^X-Evil:/im);
  assert.match(headers, /^To: anjali/im);
});

test("email errors and logs never contain full addresses or tokens", async () => {
  const f = await family();
  const failing = { sendMail: async () => { throw Object.assign(new Error("550 5.1.1 <anjali.rao@gmail.com>: Recipient address rejected; Authorization: Bearer ya29.a0AfH6SMBsecret"), { responseCode: 550 }); } };
  const r = await sendEmail({ db: f.db, caregiverId: f.mom, to: "anjali.rao@gmail.com", subject: "s", text: "t", transport: failing });
  assert.equal(r.status, "failed");
  assert.doesNotMatch(r.error, /anjali\.rao@gmail\.com/);
  assert.match(r.error, /a\*\*\*@gmail\.com/);
  assert.doesNotMatch(r.error, /ya29|AfH6SMBsecret/);
  assert.equal(redactEmails("to bob.smith@school.k12.example.org now"), "to b***@school.k12.example.org now");
});

// ---------------------------------------------------------------- time zones, duplicates, lost sends
import { emitToolChange, deliverPending } from "../../server/notifications/family-changes.js";
import { localNow } from "../../server/lib/util.js";

test("a member in another time zone is told the time is the child's", async () => {
  const f = await family();
  f.db.prepare("UPDATE caregivers SET timezone = 'Europe/London' WHERE id = ?").run(f.dad);
  f.db.prepare("UPDATE patients SET timezone = 'America/New_York' WHERE id = ?").run(f.patientId);
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T16:15` })).ok, true);
  await f.settled();
  assert.match(f.pushTo("dad")[0].payload.body, /4:15 PM \(Timmy's time, E[SD]T\)$/);
  assert.match(f.emailTo(f.dad)[0].text, /4:15 PM \(Timmy's time, E[SD]T\)/);
  assert.doesNotMatch(f.pushTo("mom")[0].payload.body, /Timmy's time/, "same zone: no note");
});

test("'today' in a change is the child's day, not the actor's time zone", async () => {
  const f = await family();
  f.db.prepare("UPDATE patients SET timezone = 'America/New_York' WHERE id = ?").run(f.patientId);
  const now = new Date("2026-12-05T03:00:00Z"); // 10 PM Dec 4 in New York, noon Dec 5 in Tokyo
  const late = addTask(f.db, f.patientId, { title: "Bath time", start: "2026-12-04T21:00" });
  const ctx = { patientId: f.patientId, caregiverId: f.grandma, actor: "caregiver", now: () => localNow("Asia/Tokyo", now), services: {} };
  emitToolChange({ db: f.db, name: "update_task", input: { task_id: late, start_at: "2026-12-04T23:00" }, data: {}, ctx, now });
  await f.settled();
  const ev = f.db.prepare("SELECT changes_json FROM schedule_change_events ORDER BY rowid DESC LIMIT 1").get();
  assert.equal(JSON.parse(ev.changes_json)[0].text, "moved Bath time to 11:00 PM");
});

test("the instant path racing the job, and two job ticks at once, send each alert once", async () => {
  const f = await family();
  // Tool call and job tick in the same turn (no await between them).
  const call = f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` });
  const r = await call;
  assert.equal(r.ok, true);
  await Promise.all([f.runJob(0), f.runJob(0), f.settled()]);
  await f.settled();
  assert.equal(f.pushTo("mom").length, 1);
  assert.equal(f.pushTo("dad").length, 1);
  assert.equal(f.emailTo(f.mom).length, 1);
  assert.equal(f.inApp(f.mom).length, 1);
  // A change the instant path never saw (only the audit row): two concurrent ticks pick it up once.
  f.db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, details_json, created_at) VALUES (?,?,?,?,?,?,?)").run(
    "audit-only-1", f.grandma, f.patientId, "caregiver", "tool:update_task", JSON.stringify({ input: { task_id: f.park, duration_minutes: 45 } }), new Date().toISOString(),
  );
  await Promise.all([f.runJob(2 * 60_000), f.runJob(2 * 60_000)]);
  await f.settled();
  assert.equal(f.pushTo("mom").length, 2);
  assert.equal(f.emailTo(f.mom).length, 2);
  // Retrying a partial failure resends only the failed channel.
  const mails = f.emailTo(f.dad).length;
  f.deadEndpoints.clear();
  let fail = true;
  const flaky = async (sub, payload) => {
    if (fail && sub.endpoint.endsWith("/dad")) {
      fail = false;
      throw Object.assign(new Error("Bad Gateway"), { statusCode: 502 });
    }
    return f.pushSender(sub, payload);
  };
  configureFamilyNotify(f.db, { pushSender: flaky });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T18:15` })).ok, true);
  await f.settled();
  await f.runJob(10 * 60_000, { pushSender: flaky });
  await f.runJob(30 * 60_000, { pushSender: flaky });
  assert.equal(f.emailTo(f.dad).length, mails + 1, "the email that worked is not resent");
  assert.equal(f.pushTo("dad").length, 3, "the failed push went out once on retry");
});

test("a send interrupted by a crash is not resent, and the alert shows it failed", async () => {
  const f = await family();
  setFamilyPrefs(f.db, f.mom, f.patientId, { schedule_changes: true, channels: ["push"] }); // nothing else touches the alert
  updatePreferences(f.db, f.mom, { quiet_hours: { enabled: true, start: "00:00", end: "23:59" } });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  // Simulate a crash right after claiming: the row is 'sending' and the process died.
  f.db.prepare("UPDATE family_notification_deliveries SET status = 'sending', attempts = 1, updated_at = ? WHERE caregiver_id = ? AND channel = 'push'").run(new Date(Date.now() - 11 * 60_000).toISOString(), f.mom);
  updatePreferences(f.db, f.mom, { quiet_hours: { enabled: false } });
  await f.runJob(60_000);
  await f.runJob(20 * 60_000);
  assert.equal(f.pushTo("mom").length, 0, "at most once");
  const n = f.inApp(f.mom)[0];
  assert.equal(JSON.parse(n.channels_json).push.status, "failed");
  assert.equal(JSON.parse(n.channels_json).push.reason, "interrupted");
});

test("one member cannot flood another: at most 6 pushes and 6 emails per recipient per hour", async () => {
  const f = await family();
  for (let i = 1; i <= 15; i++) {
    assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, duration_minutes: 20 + i })).ok, true);
    await f.settled();
    await f.runJob(i * 61_000); // each change lands after the previous window closed
  }
  assert.ok(f.inApp(f.mom).length >= 10, "every change still shows in the app");
  assert.equal(f.pushTo("mom").length, 6);
  assert.equal(f.emailTo(f.mom).length, 6);
  const limited = f.db.prepare("SELECT COUNT(*) n FROM family_notification_deliveries WHERE caregiver_id = ? AND reason = 'rate_limited'").get(f.mom).n;
  assert.ok(limited > 0);
});

test("a change arriving after the window ended but before its follow-up went out joins that follow-up", async () => {
  const f = await family();
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, duration_minutes: 30 })).ok, true);
  await f.settled();
  assert.equal(f.pushTo("mom").length, 1, "second change held");
  // A third change recorded while the server was busy; the job picks it up after the window ended.
  f.db.prepare("INSERT INTO schedule_change_events(id, patient_id, actor_caregiver_id, source, audit_id, action, changes_json, occurred_at) VALUES (?,?,?,?,?,?,?,?)").run(
    "late-1", f.patientId, f.grandma, "direct", null, "direct", JSON.stringify([{ type: "moved", text: "renamed Park with Ruth", task_id: f.park }]), new Date(Date.now() + 61_000).toISOString(),
  );
  await f.runJob(62_000);
  assert.equal(f.pushTo("mom").length, 2, "one follow-up, not two back to back");
  assert.match(f.pushTo("mom")[1].payload.body, /\(\+1 more\)$/);
});

test("a retried send combined with a newer message does not claim notifications were paused", async () => {
  const f = await family();
  let fail = true;
  const flaky = async (sub, payload) => {
    if (fail && sub.endpoint.endsWith("/mom")) {
      fail = false;
      throw Object.assign(new Error("Service Unavailable"), { statusCode: 503 });
    }
    return f.pushSender(sub, payload);
  };
  configureFamilyNotify(f.db, { pushSender: flaky });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, duration_minutes: 30 })).ok, true);
  await f.settled();
  await f.runJob(2 * 60_000, { pushSender: flaky });
  const body = f.pushTo("mom").at(-1).payload.body;
  assert.equal(body, "Kamala (Family caregiver) made 2 changes to Timmy's schedule");
});

test("a database error for one recipient does not block the others' messages", async () => {
  const f = await family();
  for (const cg of [f.mom, f.dad]) updatePreferences(f.db, cg, { quiet_hours: { enabled: true, start: "00:00", end: "23:59" } });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  // Whoever is first in line fails when their message is claimed.
  const first = f.db.prepare("SELECT caregiver_id FROM family_notification_deliveries ORDER BY created_at, rowid LIMIT 1").get().caregiver_id;
  const other = first === f.mom ? f.dad : f.mom;
  f.db.exec(`CREATE TRIGGER fail_first BEFORE UPDATE OF status ON family_notification_deliveries WHEN NEW.status = 'sending' AND NEW.caregiver_id = '${first}' BEGIN SELECT RAISE(ABORT, 'database is locked'); END`);
  for (const cg of [f.mom, f.dad]) updatePreferences(f.db, cg, { quiet_hours: { enabled: false } });
  await f.runJob(60_000);
  assert.equal(f.pushTo(other === f.mom ? "mom" : "dad").length, 1);
  assert.equal(f.emailTo(other).length, 1);
  f.db.exec("DROP TRIGGER fail_first");
  await f.runJob(2 * 60_000);
  assert.equal(f.pushTo(first === f.mom ? "mom" : "dad").length, 1, "delivered on the next run");
});

test("a send that never finishes does not hang the job runner", async () => {
  const f = await family();
  let release;
  const gate = new Promise((r) => (release = r));
  configureFamilyNotify(f.db, { pushSender: async (sub, payload) => (await gate, f.pushSender(sub, payload)) });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await new Promise((r) => setTimeout(r, 50)); // the instant dispatch is now stuck in the sender
  const r = await Promise.race([f.runJob(6 * 60_000), new Promise((res) => setTimeout(() => res("hung"), 2000))]);
  assert.notEqual(r, "hung");
  assert.equal(r.stuck, true);
  release();
  await f.settled();
  assert.equal(f.pushTo("mom").length, 1);
});

test("the job's result (which callers may log) never carries a full email address", async () => {
  const f = await family();
  updatePreferences(f.db, f.mom, { quiet_hours: { enabled: true, start: "00:00", end: "23:59" } });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  updatePreferences(f.db, f.mom, { quiet_hours: { enabled: false } });
  const r = await f.runJob(60_000);
  const momEmail = f.db.prepare("SELECT email FROM caregivers WHERE id = ?").get(f.mom).email;
  assert.ok(r.deliveries.some((d) => d.channel === "email"));
  assert.ok(!JSON.stringify(r).includes(momEmail));
});

test("bad VAPID settings fail the send without deleting anyone's devices; a bare subject address is accepted", async () => {
  const { resetVapidKeys, vapidKeys } = await import("../../server/integrations/webpush.js");
  const f = await family();
  const saved = { ...process.env };
  try {
    process.env.VAPID_SUBJECT = "ops@saathi.example";
    resetVapidKeys();
    assert.equal(vapidKeys().subject, "mailto:ops@saathi.example");
    process.env.VAPID_PRIVATE_KEY = "not-a-key";
    resetVapidKeys();
    for (let i = 0; i < 7; i++) {
      const r = await sendPushToCaregiver({ db: f.db, caregiverId: f.mom, payload: { title: "t", body: "b", url: "/" }, sender: f.pushSender });
      assert.equal(r.status, "failed");
      assert.match(r.reason, /misconfigured/);
    }
    assert.equal(f.db.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE caregiver_id = ?").get(f.mom).n, 1);
  } finally {
    process.env.VAPID_SUBJECT = saved.VAPID_SUBJECT;
    process.env.VAPID_PRIVATE_KEY = saved.VAPID_PRIVATE_KEY;
    resetVapidKeys();
  }
});
