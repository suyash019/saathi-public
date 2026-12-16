// F2: family members hear about schedule changes made by someone else (never their own).
import test from "node:test";
import assert from "node:assert/strict";
import { family, addTask, link, DAY } from "./_family.js";
import { updatePreferences } from "../../server/notifications/index.js";
import { setFamilyPrefs, recordScheduleChange, isMedicationLike } from "../../server/notifications/family-changes.js";
import { localNow, fromMinutes, toMinutes, newId } from "../../server/lib/util.js";
import { createPatient } from "../../server/routes/core.js";

test("Grandma moves a task: Mom and Dad get push + email + in-app; Grandma and the brother (default off) do not", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${DAY}T16:00:00Z`) });
  const f = await family();
  const r = await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  await f.settled(); // instant: no job tick, no clock change

  for (const parent of [f.mom, f.dad]) {
    const [mail] = f.emailTo(parent);
    assert.ok(mail, "parent got an email");
    assert.equal(mail.subject, "Timmy's schedule changed");
    assert.match(mail.text, /^Kamala \(Family caregiver\) changed Timmy's schedule:\n\n- moved Park with Ruth to [^\n]*5:15 PM\n/);
    assert.ok(mail.text.includes(`/children/${f.patientId}?tab=schedule&highlight=${f.park}`), mail.text);
    assert.equal(f.inApp(parent).length, 1);
  }
  assert.equal(f.pushTo("mom").length, 1);
  assert.equal(f.pushTo("dad").length, 1);
  const push = f.pushTo("mom")[0].payload;
  assert.equal(push.title, "Timmy's schedule changed");
  assert.match(push.body, /^Kamala \(Family caregiver\) moved Park with Ruth to 5:15 PM$/);
  assert.equal(push.url, `/children/${f.patientId}?tab=schedule&highlight=${f.park}`, "push links are same-origin paths");

  assert.equal(f.emailTo(f.grandma).length, 0);
  assert.equal(f.pushTo("grandma").length, 0);
  assert.equal(f.inApp(f.grandma).length, 0);
  assert.equal(f.emailTo(f.brother).length, 0, "siblings are off by default");
  assert.equal(f.pushTo("brother").length, 0);
  assert.equal(f.inApp(f.brother).length, 0);

  // Running again sends nothing new (checkpoint + dedupe).
  await f.runJob(4 * 60_000);
  assert.equal(f.emails.length, 2);
  assert.equal(f.pushes.length, 2);
  const n = f.inApp(f.mom)[0];
  const channels = JSON.parse(n.channels_json);
  assert.deepEqual(Object.keys(channels).sort(), ["email", "in_app", "push"]);
  assert.equal(channels.email.status, "mocked", "email runs in mock mode in tests");
  assert.equal(channels.push.status, "sent");
});

test("the person who made the change is never notified, even when opted in", async () => {
  const f = await family();
  setFamilyPrefs(f.db, f.grandma, f.patientId, { schedule_changes: true, channels: ["push", "email"] });
  const r = await f.toolAs(f.mom, "update_task", { task_id: f.park, start_at: `${DAY}T15:30` });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  await f.settled();
  assert.equal(f.emailTo(f.mom).length, 0, "Mom made the change");
  assert.equal(f.inApp(f.mom).length, 0);
  assert.equal(f.pushTo("mom").length, 0);
  assert.match(f.pushTo("grandma")[0].payload.body, /^Anjali moved Park with Ruth/);
  assert.match(f.emailTo(f.grandma)[0].text, /^Anjali changed Timmy's schedule:/);
  assert.equal(f.inApp(f.grandma).length, 1);
  assert.equal(f.emailTo(f.dad).length, 1);
  assert.equal(f.pushTo("dad").length, 1);
});

test("the first change goes out at once; more changes within 60 s become ONE follow-up when the window ends", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${DAY}T16:00:00Z`) });
  const f = await family();
  const park2 = addTask(f.db, f.patientId, { title: "Bike ride", start: `${DAY}T11:00` });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(f.pushTo("mom").length, 1, "first change: immediate");
  assert.equal(f.emailTo(f.mom).length, 1);
  assert.match(f.pushTo("mom")[0].payload.body, /moved Park with Ruth to 5:15 PM$/);
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: park2, duration_minutes: 45 })).ok, true);
  assert.equal((await f.toolAs(f.grandma, "skip_task", { task_id: park2 })).ok, true);
  await f.settled();
  assert.equal(f.pushTo("mom").length, 1, "held inside the 60 s window");
  assert.equal(f.emailTo(f.mom).length, 1);
  const early = await f.runJob(30_000);
  assert.equal(early.created.length, 0, "window still open");
  assert.equal(f.pushes.length, 2);
  assert.equal(f.emails.length, 2);
  await f.runJob(61_000); // the window ended (the job's flush stands in for the timer)
  const mom = f.pushTo("mom");
  assert.equal(mom.length, 2, "exactly one follow-up");
  assert.match(mom[1].payload.body, /changed Bike ride to 45 min \(\+1 more\)$/);
  const mails = f.emailTo(f.mom);
  assert.equal(mails.length, 2, "exactly one follow-up email");
  assert.match(mails[1].text, /- changed Bike ride to 45 min\n- /);
  const n = f.inApp(f.mom);
  assert.equal(n.length, 2);
  assert.equal(n[1].body.split("\n").length, 2);
  // Nothing is sent twice.
  await f.runJob(5 * 60_000);
  assert.equal(f.pushTo("mom").length, 2);
  assert.equal(f.emailTo(f.mom).length, 2);
});

test("medicine tasks are anonymized in pushes, emails and in-app", async () => {
  const f = await family();
  const now = new Date().toISOString();
  const medId = newId();
  f.db.prepare("INSERT INTO medications(id, patient_id, name, dose, origin, created_at, updated_at) VALUES (?,?,?,?, 'manual', ?, ?)").run(medId, f.patientId, "Amoxicillin", "250 mg", now, now);
  const task = addTask(f.db, f.patientId, { title: "Amoxicillin 250 mg", category: "medication", start: `${DAY}T18:00`, duration: 5, linked_table: "medications", linked_id: medId, constraint: "hard" });
  const r = await f.toolAs(f.grandma, "update_task", { task_id: task, notes: "With dinner" });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  await f.settled();
  // A free-text change through recordScheduleChange that names the drug is anonymized too.
  recordScheduleChange({ db: f.db, patientId: f.patientId, actorCaregiverId: f.grandma, summary: "moved Amoxicillin 5 ml to 6:30 PM", taskIds: [] });
  await f.runJob();
  // Links carry random ids; only the words matter here.
  const noLinks = (s) => String(s).replace(/https?:\/\/[^\s"<]+/g, "");
  const texts = [
    ...f.emails.flatMap((m) => [m.subject, noLinks(m.text), noLinks(m.html)]),
    ...f.pushes.map((p) => `${p.payload.title} ${p.payload.body}`),
    ...f.inApp(f.mom).map((n) => `${n.title} ${n.body}`),
  ];
  assert.ok(f.emails.length >= 2 && f.pushes.length >= 2);
  for (const t of texts) {
    assert.doesNotMatch(t, /amoxicillin|250|\bmg\b|\bml\b|dinner/i, t);
  }
  assert.match(f.pushTo("mom")[0].payload.body, /a medicine reminder/);
  assert.match(f.emailTo(f.mom)[0].text, /a medicine reminder/);
  assert.equal(isMedicationLike({ title: "Give Amoxicillin" }, ["amoxicillin"]), true);
  assert.equal(isMedicationLike({ title: "Park with Ruth", category: "recreation" }, ["amoxicillin"]), false);
});

test("members whose access has expired are skipped", async () => {
  const f = await family();
  const cols = new Set(f.db.prepare("PRAGMA table_info(caregiver_patients)").all().map((c) => c.name));
  if (!cols.has("access_expires_at")) f.db.exec("ALTER TABLE caregiver_patients ADD COLUMN access_expires_at TEXT");
  f.db.prepare("UPDATE caregiver_patients SET access_expires_at = ? WHERE caregiver_id = ?").run(new Date(Date.now() - 3600_000).toISOString(), f.dad);
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(f.emailTo(f.dad).length, 0);
  assert.equal(f.inApp(f.dad).length, 0);
  assert.equal(f.pushTo("dad").length, 0);
  assert.equal(f.emailTo(f.mom).length, 1);
  assert.equal(f.pushTo("mom").length, 1);
});

test("quiet hours defer pushes and emails (in-app is immediate); afterwards one combined message goes out", async () => {
  const f = await family();
  const now = new Date(Date.now() + 3 * 60_000);
  const m = toMinutes(localNow("America/New_York", now).time);
  updatePreferences(f.db, f.mom, { quiet_hours: { enabled: true, start: fromMinutes(m - 60), end: fromMinutes(m + 60) } });
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(f.pushTo("mom").length, 0, "no push during quiet hours");
  assert.equal(f.emailTo(f.mom).length, 0, "no email during quiet hours");
  assert.equal(f.inApp(f.mom).length, 1, "in-app right away");
  assert.equal(f.pushTo("dad").length, 1, "Dad has no quiet hours");
  assert.equal(f.emailTo(f.dad).length, 1);
  const deferred = f.db.prepare("SELECT status, reason FROM family_notification_deliveries WHERE caregiver_id = ?").all(f.mom);
  assert.deepEqual([...new Set(deferred.map((d) => `${d.status}:${d.reason}`))], ["deferred:quiet_hours"]);

  // A second change, still in quiet hours (held for the follow-up, which is deferred too).
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, duration_minutes: 30 })).ok, true);
  await f.runJob(6 * 60_000);
  assert.equal(f.pushTo("mom").length, 0);
  assert.equal(f.emailTo(f.mom).length, 0);

  // Quiet hours end: one combined push and one combined email.
  updatePreferences(f.db, f.mom, { quiet_hours: { enabled: false } });
  await f.runJob(7 * 60_000);
  const pushes = f.pushTo("mom");
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].payload.body, "Kamala (Family caregiver) made 2 changes to Timmy's schedule while notifications were paused");
  const mails = f.emailTo(f.mom);
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /^Kamala \(Family caregiver\) made 2 changes to Timmy's schedule while notifications were paused:\n/);
});

test("changes by jobs, the system or without a person are ignored", async () => {
  const f = await family();
  const sys = await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` }, { actor: "system" });
  assert.equal(sys.ok, true, JSON.stringify(sys.error));
  f.db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, details_json, created_at) VALUES (?,?,?,?,?,?,?)").run(
    newId(), null, f.patientId, "job:schedule_refresh", "tool:generate_weekly_schedule", JSON.stringify({ input: {} }), new Date().toISOString(),
  );
  f.db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, details_json, created_at) VALUES (?,?,?,?,?,?,?)").run(
    newId(), f.grandma, f.patientId, "agent:monitor", "tool:update_task", JSON.stringify({ input: { task_id: f.park, start_at: `${DAY}T18:00` } }), new Date().toISOString(),
  );
  assert.equal(recordScheduleChange({ db: f.db, patientId: f.patientId, actorCaregiverId: null, summary: "regenerated" }).recorded, false);
  const out = await f.runJob();
  assert.equal(out.ingested, 0);
  assert.equal(f.emails.length + f.pushes.length, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'schedule_change'").get().n, 0);
});

test("a dead push subscription (410) is removed; other channels still deliver", async () => {
  const f = await family();
  f.deadEndpoints.add("https://push.example.test/mom");
  assert.equal((await f.toolAs(f.grandma, "update_task", { task_id: f.park, start_at: `${DAY}T17:15` })).ok, true);
  await f.settled();
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE caregiver_id = ?").get(f.mom).n, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM push_subscriptions WHERE caregiver_id = ?").get(f.dad).n, 1);
  const d = f.db.prepare("SELECT status, reason FROM family_notification_deliveries WHERE caregiver_id = ? AND channel = 'push'").get(f.mom);
  assert.equal(d.status, "failed");
  assert.equal(d.reason, "subscription_gone");
  assert.equal(f.emailTo(f.mom).length, 1, "email still delivered");
  assert.equal(f.inApp(f.mom).length, 1);
});

test("the link points to the child whose schedule changed, and only that child's members hear about it", async () => {
  const f = await family();
  const sister = createPatient(f.db, f.grandma, { display_name: "Meera Rao", preferred_name: "Meera" });
  link(f.db, f.dad, sister, "parent");
  const { grantScheduleWrite } = await import("./_family.js");
  grantScheduleWrite(f.db, f.grandma, sister);
  const task = addTask(f.db, sister, { title: "Swimming", start: `${DAY}T09:00` });
  const r = await f.toolAs(f.grandma, "update_task", { task_id: task, start_at: `${DAY}T10:00` }, { patientId: sister });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  await f.settled();
  assert.equal(f.emailTo(f.mom).length + f.pushTo("mom").length + f.inApp(f.mom).length, 0, "Mom is not in Meera's circle");
  const [p] = f.pushTo("dad");
  assert.equal(p.payload.title, "Meera's schedule changed");
  assert.match(p.payload.body, /^Kamala moved Swimming to /);
  assert.equal(p.payload.url, `/children/${sister}?tab=schedule&highlight=${task}`);
  const [m] = f.emailTo(f.dad);
  assert.match(m.text, /^Kamala changed Meera's schedule:/);
  assert.ok(m.text.includes(`/children/${sister}?tab=schedule&highlight=${task}`));
  assert.equal(f.inApp(f.dad)[0].patient_id, sister);
});

test("recordScheduleChange covers code paths that bypass tools; per-recipient hourly limit holds", async () => {
  const f = await family();
  for (let i = 0; i < 8; i++) {
    recordScheduleChange({ db: f.db, patientId: f.patientId, actorCaregiverId: f.grandma, summary: `moved Park with Ruth to ${i + 1}:00 PM`, taskIds: [f.park] });
    await f.settled();
    await f.runJob((i + 1) * 61_000); // each held change is flushed when its window ends
  }
  assert.equal(f.inApp(f.mom).length, 8, "in-app for every message");
  assert.equal(f.pushTo("mom").length, 6, "pushes capped per hour");
  assert.equal(f.emailTo(f.mom).length, 6, "emails capped per hour");
  for (const channel of ["push", "email"]) {
    const limited = f.db.prepare("SELECT COUNT(*) n FROM family_notification_deliveries WHERE caregiver_id = ? AND channel = ? AND reason = 'rate_limited'").get(f.mom, channel).n;
    assert.equal(limited, 2, channel);
  }
});
