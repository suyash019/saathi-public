// F2 email channel: nodemailer transport is faked (dependency injection); nothing leaves the machine.
import test from "node:test";
import assert from "node:assert/strict";
import { family, addTask, DAY } from "./_family.js";
import { config } from "../../server/config.js";
import { setFamilyPrefs, defaultFamilyPrefs, getFamilyPrefs, configureFamilyNotify } from "../../server/notifications/family-changes.js";
import { sendEmail, emailMode, transportOptions, maskEmail, resetEmailTransport, GOOGLE_TOKEN_URL, GMAIL_SEND_URL } from "../../server/integrations/email.js";
import { newId } from "../../server/lib/util.js";

// The test-send endpoint is a debug endpoint (off by default).
process.env.SAATHI_DEBUG_ENDPOINTS = "1";

// Tests never use real Gmail settings, even if the shell has them.
config.email = {};

function fakeTransport() {
  const mails = [];
  return { mails, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@test>`, rejected: [] }) };
}
const emailOf = (db, id) => db.prepare("SELECT email FROM caregivers WHERE id = ?").get(id).email;
/** The family fixture with extra dispatch doubles (used by instant dispatch and the job alike). */
async function famWith(deps) {
  const f = await family();
  configureFamilyNotify(f.db, deps);
  return f;
}

test("parents get an email at their account address (first change at once, the rest in one follow-up); actor, opted-out and default-off members do not", async () => {
  const t = fakeTransport();
  const f = await famWith({ emailTransport: t });
  // Dad opts out of email (keeps push).
  setFamilyPrefs(f.db, f.dad, f.patientId, { schedule_changes: true, channels: ["push"] });
  const bike = addTask(f.db, f.patientId, { title: "Bike ride", start: `${DAY}T11:00` });
  const bike2 = addTask(f.db, f.patientId, { title: "Bike ride 2", start: `${DAY}T12:00` });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(t.mails.length, 1, "the first change is emailed at once");
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: bike, duration_minutes: 45 })).ok, true);
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: bike2, duration_minutes: 30 })).ok, true);
  await f.settled();
  assert.equal(t.mails.length, 1, "held for the follow-up");
  await f.runJob(61_000);
  assert.equal(t.mails.length, 2, "one follow-up for both held changes");
  assert.match(t.mails[1].text, /- changed Bike ride to 45 min\n- changed Bike ride 2 to 30 min\n/);
  assert.equal(t.mails[1].to, emailOf(f.db, f.mom));

  const [mail] = t.mails;
  assert.equal(mail.to, emailOf(f.db, f.mom));
  assert.equal(mail.subject, "Timmy's schedule changed");
  assert.match(mail.text, /Kamala \(Family caregiver\) changed Timmy's schedule:/);
  assert.match(mail.text, /- moved Park with Ruth to [^\n]*5:15 PM\n/);
  assert.ok(mail.text.includes(`${config.appBaseUrl}/children/${f.patientId}?tab=schedule&highlight=${f.park}`));
  assert.ok(mail.text.includes(`You get these because email alerts are on for Timmy. Change this: ${config.appBaseUrl}/children/${f.patientId}?tab=family`));
  assert.match(mail.html, /<html lang="en">/);
  assert.match(mail.html, /<li>moved Park with Ruth to [^<]*5:15 PM<\/li>/);
  assert.ok(mail.html.includes(`?tab=schedule&amp;highlight=${f.park}`), "link attribute is escaped");

  // Running again sends nothing more (dedupe via deliveries).
  await f.runJob(4 * 60_000, { emailTransport: t });
  assert.equal(t.mails.length, 2);
  const rows = f.db.prepare("SELECT caregiver_id, status FROM family_notification_deliveries WHERE channel = 'email'").all();
  assert.deepEqual(rows.map((r) => `${r.caregiver_id === f.mom}:${r.status}`), ["true:sent", "true:sent"]);
  const outbox = f.db.prepare("SELECT to_address, provider, status FROM email_outbox").all();
  assert.deepEqual(outbox.map((r) => [r.to_address, r.provider, r.status]), [[emailOf(f.db, f.mom), "custom", "sent"], [emailOf(f.db, f.mom), "custom", "sent"]]);
  // Notification channels show the email status.
  const n = f.inApp(f.mom)[0];
  assert.equal(JSON.parse(n.channels_json).email.status, "sent");
});

test("the person who made the change never gets the email", async () => {
  const t = fakeTransport();
  const f = await famWith({ emailTransport: t });
  assert.equal((await f.toolAs(f.mom, "update_task", { task_id: f.park, start_at: `${DAY}T15:30` })).ok, true);
  await f.runJob(3 * 60_000, { emailTransport: t });
  assert.deepEqual(t.mails.map((m) => m.to), [emailOf(f.db, f.dad)]);
});

test("members whose access has expired get no email", async () => {
  const t = fakeTransport();
  const f = await famWith({ emailTransport: t });
  const cols = new Set(f.db.prepare("PRAGMA table_info(caregiver_patients)").all().map((c) => c.name));
  if (!cols.has("access_expires_at")) f.db.exec("ALTER TABLE caregiver_patients ADD COLUMN access_expires_at TEXT");
  f.db.prepare("UPDATE caregiver_patients SET access_expires_at = ? WHERE caregiver_id = ?").run(new Date(Date.now() - 3600_000).toISOString(), f.dad);
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.runJob(3 * 60_000, { emailTransport: t });
  assert.deepEqual(t.mails.map((m) => m.to), [emailOf(f.db, f.mom)]);
});

test("defaults: parents get email on with push; other roles stay off", () => {
  assert.deepEqual(defaultFamilyPrefs({ role: "parent" }).channels, ["push", "email"]);
  assert.deepEqual(defaultFamilyPrefs({ role: "primary_caregiver" }).channels, ["push", "email"]);
  assert.deepEqual(defaultFamilyPrefs({ role: "sibling" }).channels, []);
  assert.deepEqual(defaultFamilyPrefs({ role: "family_caregiver", relationship: "Grandma" }).channels, []);
});

test("medicine tasks are anonymised in emails (no drug names, doses or notes)", async () => {
  const t = fakeTransport();
  const f = await famWith({ emailTransport: t });
  const now = new Date().toISOString();
  const medId = newId();
  f.db.prepare("INSERT INTO medications(id, patient_id, name, dose, origin, created_at, updated_at) VALUES (?,?,?,?, 'manual', ?, ?)").run(medId, f.patientId, "Amoxicillin", "250 mg", now, now);
  const task = addTask(f.db, f.patientId, { title: "Amoxicillin 250 mg", category: "medication", start: `${DAY}T18:00`, duration: 5, linked_table: "medications", linked_id: medId, constraint: "hard" });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: task, notes: "With dinner, secret note" })).ok, true);
  await f.runJob(3 * 60_000, { emailTransport: t });
  assert.equal(t.mails.length, 2);
  for (const m of t.mails) {
    const schedule = `${config.appBaseUrl}/children/${f.patientId}?tab=schedule&highlight=${task}`;
    assert.ok(m.text.includes(schedule));
    assert.ok(m.html.includes(schedule.replace("&", "&amp;")));
    // A generated UUID can contain "250". Mask only the fixture IDs in their URL positions.
    const all = `${m.subject}\n${m.text}\n${m.html}`
      .replaceAll(`/children/${f.patientId}?`, "/children/:child?")
      .replaceAll(`highlight=${task}`, "highlight=:task");
    assert.match(m.text, /a medicine reminder/);
    assert.doesNotMatch(all, /amoxicillin|250|mg\b|dinner|secret/i);
  }
});

test("HTML escapes a malicious task title; plain text keeps it as text", async () => {
  const t = fakeTransport();
  const f = await famWith({ emailTransport: t });
  const evil = addTask(f.db, f.patientId, { title: `<img src=x onerror=alert(1)>`, start: `${DAY}T12:00` });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: evil, start_at: `${DAY}T13:00` })).ok, true);
  await f.runJob(3 * 60_000, { emailTransport: t });
  assert.ok(t.mails.length >= 1);
  for (const m of t.mails) {
    assert.ok(!m.html.includes("<img"), "no raw tag in HTML");
    assert.ok(m.html.includes("&lt;img src=x onerror=alert(1)&gt;"));
    assert.ok(m.text.includes("<img src=x onerror=alert(1)>"), "plain text is not HTML");
    const stored = f.db.prepare("SELECT body_html FROM email_outbox WHERE to_address = ?").get(m.to).body_html;
    assert.ok(!stored.includes("<img"));
  }
});

test("quiet hours defer the email; afterwards one combined email lists every change", async () => {
  const t = fakeTransport();
  const f = await famWith({ emailTransport: t });
  const { updatePreferences } = await import("../../server/notifications/index.js");
  setFamilyPrefs(f.db, f.dad, f.patientId, { schedule_changes: false, channels: [] });
  updatePreferences(f.db, f.mom, { quiet_hours: { enabled: true, start: "00:00", end: "23:59" } });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.runJob(3 * 60_000, { emailTransport: t });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, duration_minutes: 30 })).ok, true);
  await f.runJob(6 * 60_000, { emailTransport: t });
  assert.equal(t.mails.length, 0);
  updatePreferences(f.db, f.mom, { quiet_hours: { enabled: false } });
  await f.runJob(7 * 60_000, { emailTransport: t });
  assert.equal(t.mails.length, 1);
  assert.match(t.mails[0].text, /Kamala \(Family caregiver\) made 2 changes to Timmy's schedule while notifications were paused/);
  assert.match(t.mails[0].text, /- moved Park with Ruth/);
  assert.match(t.mails[0].text, /- changed Park with Ruth to 30 min/);
});

test("unconfigured email writes to the mock outbox; a broken transport is recorded, not thrown", async () => {
  const f = await family();
  assert.equal(emailMode(), "mock");
  assert.equal(transportOptions(), null);
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.runJob(3 * 60_000);
  const rows = f.db.prepare("SELECT to_address, provider, status, body_html FROM email_outbox ORDER BY to_address").all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.provider === "mock" && r.status === "mocked" && r.body_html.includes("Open the schedule")));
  assert.deepEqual(f.db.prepare("SELECT DISTINCT status FROM family_notification_deliveries WHERE channel = 'email'").all().map((r) => r.status), ["mocked"]);

  const broken = { sendMail: async () => { throw Object.assign(new Error("Invalid login"), { responseCode: 535 }); } };
  const r = await sendEmail({ db: f.db, caregiverId: f.mom, to: "mom@example.org", subject: "s", text: "t", transport: broken });
  assert.equal(r.status, "failed");
  assert.match(r.error, /535/);
  const bad = await sendEmail({ db: f.db, caregiverId: f.mom, to: "a@b.com\r\nBcc: x@y.com", subject: "s", text: "t", transport: fakeTransport() });
  assert.equal(bad.status, "failed", "header injection in the address is refused");
});

test("live settings select OAuth2 (Gmail API) when complete, else Gmail SMTP with the app password", () => {
  const oauth = { user: "s@gmail.com", oauthClientId: "id", oauthClientSecret: "sec", oauthRefreshToken: "rt" };
  assert.equal(emailMode(oauth), "gmail_oauth2");
  assert.equal(transportOptions(oauth), null, "OAuth2 never uses SMTP XOAUTH2");
  assert.equal(emailMode({ ...oauth, appPassword: "abcdabcdabcdabcd" }), "gmail_oauth2");
  assert.equal(emailMode({ user: "s@gmail.com", appPassword: "abcdabcdabcdabcd" }), "gmail_smtp");
  const smtp = transportOptions({ user: "s@gmail.com", appPassword: "abcdabcdabcdabcd" });
  assert.deepEqual([smtp.host, smtp.port, smtp.secure, smtp.auth.user], ["smtp.gmail.com", 465, true, "s@gmail.com"]);
  assert.equal(emailMode({ user: "s@gmail.com", oauthClientId: "id" }), "mock", "incomplete OAuth stays mock");
  assert.equal(emailMode({ oauthClientId: "id", oauthClientSecret: "sec", oauthRefreshToken: "rt" }), "mock", "no sender stays mock");
  assert.equal(maskEmail("jordan@gmail.com"), "j***@gmail.com");
});

// ---------------------------------------------------------------- Gmail API mode (faked fetch)
const OAUTH = { user: "saathi.sender@gmail.com", oauthClientId: "cid.apps.googleusercontent.com", oauthClientSecret: "client-secret-xyz", oauthRefreshToken: "1//refresh-abc" };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Fake Google: token endpoint + Gmail send. `plan` lists responses per call; default success. */
function fakeGoogle({ token = [], send = [] } = {}) {
  const calls = { token: [], send: [] };
  let n = 0;
  const fetchImpl = async (url, init) => {
    if (url === GOOGLE_TOKEN_URL) {
      const body = Object.fromEntries(new URLSearchParams(init.body));
      calls.token.push(body);
      return token.shift()?.() ?? json(200, { access_token: `at-${++n}`, expires_in: 3599, scope: "https://www.googleapis.com/auth/gmail.send", token_type: "Bearer" });
    }
    if (url === GMAIL_SEND_URL) {
      const auth = init.headers.authorization;
      const raw = JSON.parse(init.body).raw;
      calls.send.push({ auth, raw, decoded: Buffer.from(raw, "base64url").toString("utf8") });
      return send.shift()?.() ?? json(200, { id: `msg-${calls.send.length}`, threadId: "t1", labelIds: ["SENT"] });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetchImpl, calls };
}

async function withOAuth(fn) {
  const saved = config.email;
  config.email = { ...OAUTH };
  resetEmailTransport();
  try {
    return await fn();
  } finally {
    config.email = saved;
    resetEmailTransport();
  }
}

test("OAuth2 mode: refresh token -> access token (cached), RFC 822 message base64url-posted to the Gmail API", async () => {
  const f = await family();
  await withOAuth(async () => {
    const g = fakeGoogle();
    const r1 = await sendEmail({ db: f.db, caregiverId: f.mom, to: "anjali@gmail.com", subject: "Timmy's schedule changed", text: "plain body", html: "<p>html body</p>", fetchImpl: g.fetchImpl });
    assert.equal(r1.status, "sent", r1.error);
    assert.equal(r1.provider, "gmail_oauth2");
    assert.equal(r1.providerMessageId, "msg-1");
    assert.deepEqual(g.calls.token[0], { client_id: OAUTH.oauthClientId, client_secret: OAUTH.oauthClientSecret, refresh_token: OAUTH.oauthRefreshToken, grant_type: "refresh_token" });
    const sent = g.calls.send[0];
    assert.equal(sent.auth, "Bearer at-1");
    assert.match(sent.raw, /^[A-Za-z0-9_-]+$/, "base64url without padding");
    assert.match(sent.decoded, /^To: anjali@gmail\.com\r$/m);
    assert.match(sent.decoded, /^From: Saathi <saathi\.sender@gmail\.com>\r$/m);
    assert.match(sent.decoded, /^Subject: Timmy's schedule changed\r$/m);
    assert.match(sent.decoded, /multipart\/alternative/);
    // Second send reuses the cached access token.
    const r2 = await sendEmail({ db: f.db, caregiverId: f.mom, to: "anjali@gmail.com", subject: "s", text: "t", fetchImpl: g.fetchImpl });
    assert.equal(r2.status, "sent");
    assert.equal(g.calls.token.length, 1, "access token cached");
    assert.equal(g.calls.send[1].auth, "Bearer at-1");
    const rows = f.db.prepare("SELECT provider, status, provider_message_id FROM email_outbox ORDER BY rowid").all();
    assert.deepEqual(rows.map((r) => [r.provider, r.status, r.provider_message_id]), [["gmail_oauth2", "sent", "msg-1"], ["gmail_oauth2", "sent", "msg-2"]]);
  });
});

test("OAuth2 mode: a 401 refreshes the access token once and retries", async () => {
  const f = await family();
  await withOAuth(async () => {
    const g = fakeGoogle({ send: [() => json(401, { error: { code: 401, message: "Invalid Credentials", status: "UNAUTHENTICATED" } })] });
    const r = await sendEmail({ db: f.db, caregiverId: f.mom, to: "anjali@gmail.com", subject: "s", text: "t", fetchImpl: g.fetchImpl });
    assert.equal(r.status, "sent", r.error);
    assert.equal(g.calls.token.length, 2);
    assert.deepEqual(g.calls.send.map((c) => c.auth), ["Bearer at-1", "Bearer at-2"]);
    // Two 401s in a row: fail with a clear message, no third attempt.
    const g2 = fakeGoogle({ send: [() => json(401, {}), () => json(401, {})] });
    resetEmailTransport();
    const r2 = await sendEmail({ db: f.db, caregiverId: f.mom, to: "anjali@gmail.com", subject: "s", text: "t", fetchImpl: g2.fetchImpl });
    assert.equal(r2.status, "failed");
    assert.equal(g2.calls.send.length, 2);
    assert.match(r2.error, /access token rejected/);
  });
});

test("OAuth2 mode: invalid_grant and insufficient scope become clear, secret-free failures; the job keeps going", async () => {
  const f = await family();
  await withOAuth(async () => {
    const g = fakeGoogle({ token: [() => json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." })] });
    const r = await sendEmail({ db: f.db, caregiverId: f.mom, to: "anjali@gmail.com", subject: "s", text: "t", fetchImpl: g.fetchImpl });
    assert.equal(r.status, "failed");
    assert.match(r.error, /refresh token expired or revoked; regenerate it/);
    assert.equal(g.calls.send.length, 0);

    const g2 = fakeGoogle({
      send: [() => json(403, { error: { code: 403, message: "Request had insufficient authentication scopes.", status: "PERMISSION_DENIED", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } })],
    });
    const r2 = await sendEmail({ db: f.db, caregiverId: f.mom, to: "anjali@gmail.com", subject: "s", text: "t", fetchImpl: g2.fetchImpl });
    assert.equal(r2.status, "failed");
    assert.match(r2.error, /token lacks a Gmail send scope/);

    const stored = f.db.prepare("SELECT GROUP_CONCAT(error, ' | ') e FROM email_outbox").get().e;
    for (const secret of [OAUTH.oauthClientSecret, OAUTH.oauthRefreshToken, "at-1"]) assert.ok(!stored.includes(secret), `no ${secret} in stored errors`);

    // Through instant dispatch and the job's retries: deliveries end failed with the reason, nothing throws,
    // and no more than MAX_ATTEMPTS tries are made.
    const g3 = fakeGoogle({ token: Array.from({ length: 20 }, () => () => json(400, { error: "invalid_grant" })) });
    configureFamilyNotify(f.db, { fetchImpl: g3.fetchImpl });
    f.db.prepare("UPDATE caregivers SET email = ? WHERE id = ?").run("anjali.rao@gmail.com", f.mom);
    f.db.prepare("UPDATE caregivers SET email = ? WHERE id = ?").run("vikram.rao@gmail.com", f.dad);
    resetEmailTransport();
    assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
    await f.settled();
    for (const min of [2, 8, 20, 60]) await f.runJob(min * 60_000);
    const d = f.db.prepare("SELECT status, reason, attempts, next_attempt_at FROM family_notification_deliveries WHERE channel = 'email'").all();
    assert.equal(d.length, 2);
    assert.ok(d.every((x) => x.status === "failed" && /refresh token expired or revoked/.test(x.reason)));
    assert.deepEqual(d.map((x) => [x.attempts, x.next_attempt_at]), [[3, null], [3, null]], "three attempts, then give up");
    assert.equal(g3.calls.token.length, 6);
    assert.equal(f.pushTo("mom").length, 1, "other channels still delivered once");
    assert.equal(f.inApp(f.mom).length, 1);
  });
});

test("OAuth2 mode: seeded example.com addresses are skipped, not sent", async () => {
  const f = await family();
  await withOAuth(async () => {
    const g = fakeGoogle();
    const r = await sendEmail({ db: f.db, caregiverId: f.mom, to: "jordan.alvarez@example.com", subject: "s", text: "t", fetchImpl: g.fetchImpl });
    assert.equal(r.status, "skipped");
    assert.equal(g.calls.token.length + g.calls.send.length, 0);
  });
});

test("test-send emails only the signed-in member's own account address", async () => {
  const t = fakeTransport();
  const f = await famWith({ emailTransport: t });
  f.app.services.familyNotify = { pushSender: f.pushSender, emailTransport: t };
  const url = `/api/children/${f.patientId}/notification-prefs/test`;
  // Test sends are a parent-only debug tool, so the signed-in member is a parent here.
  f.db.prepare("UPDATE caregiver_patients SET role = 'parent' WHERE caregiver_id = ? AND patient_id = ?").run(f.grandma, f.patientId);
  let r = await f.request("POST", url, { channels: ["email"] });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().results.email.status, "sent");
  assert.deepEqual(t.mails.map((m) => m.to), [emailOf(f.db, f.grandma)]);
  assert.match(t.mails[0].subject, /^Saathi test: Timmy's schedule changed$/);
  // No way to name another address.
  r = await f.request("POST", url, { channels: ["email"], to: "victim@example.org" });
  assert.equal(r.statusCode, 400);
  assert.equal(t.mails.length, 1);
  assert.equal(f.pushes.length, 0, "only the email channel was asked for");
  // Hourly cap on test emails.
  for (let i = 0; i < 10; i++) await f.request("POST", url, { channels: ["email"] });
  assert.ok(t.mails.length <= 6, `capped (${t.mails.length})`);
});

test("prefs accept 'email' and report the masked account address", async () => {
  const f = await family();
  const url = `/api/children/${f.patientId}/notification-prefs`;
  let r = await f.request("GET", url);
  assert.equal(r.statusCode, 200, r.body);
  let body = r.json();
  assert.ok(body.channels_available.includes("email"));
  assert.equal(body.status.email.mode, "mock");
  assert.equal(body.status.email.live, false);
  assert.equal(body.status.email.address_masked, maskEmail(emailOf(f.db, f.grandma)));
  assert.ok(!JSON.stringify(body).includes(emailOf(f.db, f.grandma)), "full address not echoed");
  r = await f.request("PUT", url, { schedule_changes: true, channels: ["email"] });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().prefs.channels, ["email"]);
  assert.deepEqual(getFamilyPrefs(f.db, f.grandma, f.patientId).channels, ["email"]);
  r = await f.request("PUT", url, { schedule_changes: true, channels: ["email", "fax"] });
  assert.equal(r.statusCode, 400);
});
