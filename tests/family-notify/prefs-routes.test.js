// F2 routes: a member reads and changes only their own schedule-change settings, for children they can access.
import test from "node:test";
import assert from "node:assert/strict";
import { family } from "./_family.js";
import { otherCaregiver } from "../helpers.js";
import { deliverPending, getFamilyPrefs, setFamilyPrefs } from "../../server/notifications/family-changes.js";
import { getPreferences } from "../../server/notifications/index.js";
import { migrate } from "../../server/db/connection.js";
import { DAY } from "./_family.js";

test("GET/PUT notification-prefs touch only the signed-in member's own prefs", async () => {
  const f = await family();
  const url = `/api/children/${f.patientId}/notification-prefs`;
  let r = await f.request("GET", url);
  assert.equal(r.statusCode, 200, r.body);
  let body = r.json();
  assert.equal(body.patient.name, "Timmy");
  assert.equal(body.prefs.schedule_changes, false, "family_caregiver (grandparent) defaults to off");
  assert.equal(body.prefs.source, "default");
  assert.deepEqual(body.channels_available, ["push", "email"]);
  assert.deepEqual(Object.keys(body.status).sort(), ["email", "push"]);

  const momBefore = getFamilyPrefs(f.db, f.mom, f.patientId);
  r = await f.request("PUT", url, { schedule_changes: true, channels: ["push", "email"] });
  assert.equal(r.statusCode, 200, r.body);
  body = r.json();
  assert.deepEqual(body.prefs.channels, ["push", "email"]);
  assert.equal(body.prefs.source, "saved");
  assert.deepEqual(getFamilyPrefs(f.db, f.mom, f.patientId), momBefore, "Mom's prefs unchanged");
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM family_notification_prefs").get().n, 1);

  // No way to name another member: unknown fields are refused.
  r = await f.request("PUT", url, { schedule_changes: false, channels: [], caregiver_id: f.mom });
  assert.equal(r.statusCode, 400);
  // There is no phone number field any more.
  r = await f.request("PUT", url, { schedule_changes: true, channels: ["push"], phone: "+15550009999" });
  assert.equal(r.statusCode, 400);
  assert.deepEqual(getFamilyPrefs(f.db, f.grandma, f.patientId).channels, ["push", "email"], "nothing saved");
});

test("text messages are gone: a saved 'sms' channel is dropped when read, saving it is refused, migration 770 strips it", async () => {
  const f = await family();
  const url = `/api/children/${f.patientId}/notification-prefs`;
  // Rows saved while texting existed.
  const save = f.db.prepare("INSERT INTO family_notification_prefs(caregiver_id, patient_id, schedule_changes, channels_json, updated_at) VALUES (?,?,1,?,?)");
  save.run(f.grandma, f.patientId, JSON.stringify(["sms", "push"]), new Date().toISOString());
  save.run(f.dad, f.patientId, JSON.stringify(["sms", "email"]), new Date().toISOString());
  const oldPrefs = { sms_enabled: true, sms_number: "+15550009999", sms_detail: "minimal", sms_max_per_hour: 4, quiet_hours: { enabled: false, start: "21:30", end: "07:00", allow_urgent: true }, kinds: { medication_reminder: { in_app: true, sms: true } } };
  f.db.prepare("INSERT OR REPLACE INTO notification_preferences(caregiver_id, prefs_json, updated_at) VALUES (?,?,?)").run(f.mom, JSON.stringify(oldPrefs), new Date().toISOString());

  // Read back without it (the function, the route, and the caregiver preferences).
  assert.deepEqual(getFamilyPrefs(f.db, f.grandma, f.patientId).channels, ["push"]);
  let r = await f.request("GET", url);
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().prefs.channels, ["push"]);
  assert.doesNotMatch(r.body, /sms/i);
  const momPrefs = getPreferences(f.db, f.mom);
  assert.doesNotMatch(JSON.stringify(momPrefs), /sms|allow_urgent/);
  assert.deepEqual(momPrefs.quiet_hours, { enabled: false, start: "21:30", end: "07:00" }, "the rest of the saved choice is kept");

  // Saving it is refused (route and function); nothing changes.
  r = await f.request("PUT", url, { schedule_changes: true, channels: ["sms", "push"] });
  assert.equal(r.statusCode, 400);
  assert.throws(() => setFamilyPrefs(f.db, f.grandma, f.patientId, { schedule_changes: true, channels: ["sms"] }), /Invalid notification settings/);
  assert.equal(f.db.prepare("SELECT channels_json FROM family_notification_prefs WHERE caregiver_id = ?").get(f.grandma).channels_json, '["sms","push"]');

  // Dispatch uses only the channels that still exist: Dad gets email and in-app, no push.
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(f.emailTo(f.dad).length, 1);
  assert.equal(f.inApp(f.dad).length, 1);
  assert.equal(f.pushTo("dad").length, 0);
  assert.deepEqual(f.db.prepare("SELECT DISTINCT channel FROM family_notification_deliveries ORDER BY channel").all().map((d) => d.channel), ["email", "push"]);

  // A text still waiting from before (pending, and one due for a retry): copies of Dad's email row.
  const waiting = f.db.prepare("INSERT INTO family_notification_deliveries(id, batch_id, notification_id, caregiver_id, patient_id, channel, status, body, path, attempts, next_attempt_at, created_at, updated_at) SELECT ?, batch_id, notification_id, caregiver_id, patient_id, 'sms', ?, body, path, ?, ?, created_at, updated_at FROM family_notification_deliveries WHERE caregiver_id = ? AND channel = 'email'");
  waiting.run("old-sms-pending", "pending", 0, null, f.dad);
  f.db.prepare("UPDATE family_notification_deliveries SET batch_id = batch_id || '-retry' WHERE id = 'old-sms-pending'").run();
  waiting.run("old-sms-retry", "failed", 1, "2000-01-01T00:00:00.000Z", f.dad);

  // Migration 770 strips it from the stored rows (run again here over the old rows).
  f.db.prepare("DELETE FROM schema_migrations WHERE name = '770_remove_sms.sql'").run();
  migrate(f.db);
  for (const id of ["old-sms-pending", "old-sms-retry"]) {
    const d = f.db.prepare("SELECT status, reason, next_attempt_at FROM family_notification_deliveries WHERE id = ?").get(id);
    assert.deepEqual({ ...d }, { status: "skipped", reason: "channel_removed", next_attempt_at: null }, id);
  }
  const pushesBefore = f.pushes.length;
  await deliverPending(f.db, new Date(), { pushSender: async () => assert.fail("an old text must not go out as a push") });
  assert.equal(f.pushes.length, pushesBefore);
  const stored = (cg) => f.db.prepare("SELECT channels_json FROM family_notification_prefs WHERE caregiver_id = ?").get(cg).channels_json;
  assert.equal(stored(f.grandma), '["push"]');
  assert.equal(stored(f.dad), '["email"]');
  const momStored = JSON.parse(f.db.prepare("SELECT prefs_json FROM notification_preferences WHERE caregiver_id = ?").get(f.mom).prefs_json);
  assert.deepEqual(momStored, { quiet_hours: { enabled: false, start: "21:30", end: "07:00" }, kinds: { medication_reminder: { in_app: true } } });
});

test("notification-prefs routes require access to the child", async () => {
  const f = await family();
  const stranger = otherCaregiver(f.db);
  for (const [method, path, payload] of [
    ["GET", `/api/children/${stranger.patientId}/notification-prefs`],
    ["PUT", `/api/children/${stranger.patientId}/notification-prefs`, { schedule_changes: true, channels: [] }],
    ["POST", `/api/children/${stranger.patientId}/notification-prefs/test`, { channels: ["push"] }],
  ]) {
    const r = await f.request(method, path, payload);
    assert.equal(r.statusCode, 404, `${method} ${path}`);
  }
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM family_notification_prefs").get().n, 0);
  const anon = await f.app.inject({ method: "GET", url: `/api/children/${f.patientId}/notification-prefs` });
  assert.equal(anon.statusCode, 401);
});

test("send me a test goes only to the signed-in member; push subscribe/unsubscribe", async () => {
  const f = await family();
  f.app.services.familyNotify = { pushSender: f.pushSender };
  // Test endpoints are off by default and parent-only (item 2); this test turns them on, as a parent.
  process.env.SAATHI_DEBUG_ENDPOINTS = "1";
  f.db.prepare("UPDATE caregiver_patients SET role = 'parent' WHERE caregiver_id = ? AND patient_id = ?").run(f.caregiverId, f.patientId);
  let r = await f.request("POST", `/api/children/${f.patientId}/notification-prefs/test`, { channels: ["push", "email"] });
  delete process.env.SAATHI_DEBUG_ENDPOINTS;
  assert.equal(r.statusCode, 200, r.body);
  const { results } = r.json();
  assert.deepEqual(Object.keys(results).sort(), ["email", "push"]);
  assert.equal(results.email.status, "mocked");
  assert.equal(results.push.status, "sent");
  assert.deepEqual(f.emails.map((m) => m.caregiverId), [f.grandma]);
  assert.deepEqual(f.pushes.map((p) => p.endpoint), ["https://push.example.test/grandma"]);

  r = await f.request("GET", "/api/push/config");
  assert.equal(r.statusCode, 200);
  assert.ok(r.json().public_key.length > 40);
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/new-device", keys: { p256dh: "BPfakeP256dhKeyForTestsOnly0000", auth: "fakeAuthKey0000" } };
  r = await f.request("POST", "/api/push/subscribe", sub);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(f.db.prepare("SELECT caregiver_id FROM push_subscriptions WHERE endpoint = ?").get(sub.endpoint).caregiver_id, f.grandma);
  r = await f.request("POST", "/api/push/subscribe", { ...sub, endpoint: "http://insecure.example.test/x" });
  assert.equal(r.statusCode, 400);
  // Only real push services: anything else would let the server be pointed at any host (finding 11).
  for (const endpoint of ["https://push.example.test/x", "https://169.254.169.254/latest", "https://fcm.googleapis.com.evil.example/x", "https://user@fcm.googleapis.com/x"]) {
    r = await f.request("POST", "/api/push/subscribe", { ...sub, endpoint });
    assert.equal(r.statusCode, 400, endpoint);
  }
  for (const endpoint of ["https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-par02p.notify.windows.com/w/?token=x", "https://web.push.apple.com/abc"]) {
    r = await f.request("POST", "/api/push/subscribe", { ...sub, endpoint });
    assert.equal(r.statusCode, 200, endpoint);
  }
  // Deleting someone else's endpoint does nothing.
  r = await f.request("DELETE", "/api/push/subscribe", { endpoint: "https://push.example.test/mom" });
  assert.equal(r.json().removed, 0);
  r = await f.request("DELETE", "/api/push/subscribe", { endpoint: sub.endpoint });
  assert.equal(r.json().removed, 1);
});
