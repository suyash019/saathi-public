// Push, not pull: Grandma hears about her shift without asking. Nudges come from stored data only (a
// recorded duty window, a documented deadline, the documented medicine directions), fire once, and
// never use a time the app merely suggested. Fictional family handover, Thursday 2026-12-03.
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
const { deriveCareRequirements, generateSchedule } = await import("../../server/scheduling/index.js");
const { handoverNudgesJob, upcomingRemindersJob } = await import("../../server/jobs/jobs.js");
const { clockOffsetMs, localNow } = await import("../../server/lib/util.js");
const { nyTime, MISSED_DOSE_ADVICE } = await import("../platform/fixtures.js");

useTempDocumentsDir();
setExtractorForTests(null);

const PACKET = path.join(ROOT, "fixtures", "test-cases", "family_handover", "packet");
const DAY = "2026-12-03";

async function family() {
  const t = await setup();
  t.db.prepare("UPDATE patients SET display_name = 'Timmy Miller', preferred_name = 'Timmy', first_name = 'Timmy', timezone = 'America/New_York' WHERE id = ?").run(t.patientId);
  const files = readdirSync(PACKET).filter((f) => f.endsWith(".pdf")).map((f) => ({ filename: f, mediaType: "application/pdf", buffer: readFileSync(path.join(PACKET, f)) }));
  await ingestFiles({ db: t.db, caregiverId: t.caregiverId, patientId: t.patientId, files, background: false });
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  deriveCareRequirements({ db: t.db, patientId: t.patientId });
  generateSchedule({ db: t.db, patientId: t.patientId, caregiverId: t.caregiverId, startDate: DAY, days: 1, nowLocal: `${DAY}T08:00` });
  return t;
}

test("a start-of-shift nudge and a deadline nudge fire once each, from stored data, with sources", async () => {
  const t = await family();

  assert.equal((await handoverNudgesJob({ db: t.db, now: nyTime(`${DAY}T13:00`) })).created.length, 0, "nothing two hours before the shift");

  const start = await handoverNudgesJob({ db: t.db, now: nyTime(`${DAY}T14:50`) });
  const shift = start.created.find((n) => /starts at/.test(n.title));
  assert.ok(shift, "the shift nudge fires 10 minutes before 3:00 PM");
  assert.equal(shift.kind, "nudge");
  assert.match(shift.title, /Your time with Timmy starts at 3:00 PM/);
  assert.match(shift.body, /3:20 PM School bus/);
  assert.match(shift.body, /notes about today/);
  assert.equal((await handoverNudgesJob({ db: t.db, now: nyTime(`${DAY}T14:55`) })).created.length, 0, "once per shift");

  // The pharmacy call has a documented deadline of 5:30 PM: one nudge in the hour before, quoting the plan.
  const pharmacy = t.db.prepare("SELECT id FROM tasks WHERE patient_id = ? AND title LIKE 'Call Maple Street Pharmacy%' AND start_at LIKE ?").get(t.patientId, `${DAY}%`);
  t.db.prepare("UPDATE tasks SET status = 'completed' WHERE id = ?").run(pharmacy.id);
  assert.equal((await handoverNudgesJob({ db: t.db, now: nyTime(`${DAY}T16:40`) })).created.length, 0, "a task marked done gets no deadline nudge");
  t.db.prepare("UPDATE tasks SET status = 'scheduled' WHERE id = ?").run(pharmacy.id);
  const due = await handoverNudgesJob({ db: t.db, now: nyTime(`${DAY}T16:40`) });
  assert.equal(due.created.length, 1);
  assert.match(due.created[0].title, /Must be done by 5:30 PM: Call Maple Street Pharmacy/);
  assert.match(due.created[0].body, /The plan says: "Call before 5:30 PM; they close at 5:30/);
  assert.match(due.created[0].body, /\(Miller Family Calendar/, "the quote carries its source");
  assert.equal((await handoverNudgesJob({ db: t.db, now: nyTime(`${DAY}T16:50`) })).created.length, 0, "once per deadline");

  // Only stored deadlines nudge: every deadline nudge points at a task that has latest_end.
  const nudges = t.db.prepare("SELECT related_id FROM notifications WHERE kind = 'nudge' AND related_table = 'tasks'").all();
  for (const n of nudges) assert.ok(t.db.prepare("SELECT latest_end FROM tasks WHERE id = ?").get(n.related_id).latest_end);
  // Nudges are in-app only.
  const channels = t.db.prepare("SELECT channels_json FROM notifications WHERE kind = 'nudge'").all();
  assert.ok(channels.length > 0);
  for (const n of channels) assert.deepEqual(JSON.parse(n.channels_json), { in_app: true });
});

test("the medication reminder quotes the documented directions and their source, never dose advice", async () => {
  const t = await family();
  const r = await upcomingRemindersJob({ db: t.db, now: nyTime(`${DAY}T17:50`) });
  const med = r.created.find((n) => n.kind === "medication_reminder");
  assert.ok(med, "the 6:00 PM dose gets a reminder 10 minutes before");
  assert.match(med.body, /from the documented instructions: "Baclofen 5 mg tablet: 1 tablet \(5 mg\)/);
  assert.match(med.body, /\(All About Me: Timmy, p\. 1\)/);
  assert.doesNotMatch(`${med.title} ${med.body}`, MISSED_DOSE_ADVICE);
});

test("jobs can follow the sample clock: the offset puts 'now' on the demo day", () => {
  const now = new Date(Date.now() + clockOffsetMs());
  assert.equal(localNow("America/New_York", now).date, DAY);
});

test("shared plan alerts respect parent permissions, stay in-app and retire when the task changes", async () => {
  const { createCaregiver } = await import("../../server/security/auth.js");
  const { listNotifications, updatePreferences } = await import("../../server/notifications/index.js");
  const { db, patientId, caregiverId } = await family();
  const addParent = (name, permissions) => {
    const id = createCaregiver(db, { name, email: name + "@example.com", password: "test-password-1" });
    db.prepare("INSERT INTO caregiver_patients(caregiver_id,patient_id,role,permissions_json,created_at) VALUES (?,?,'parent',?,?)")
      .run(id, patientId, permissions, new Date().toISOString());
    return id;
  };
  const parent = addParent("observer", null);
  const limited = addParent("limited", '["schedule.read"]');
  const muted = addParent("muted", null);
  updatePreferences(db, muted, { kinds: { medication_reminder: { in_app: false } } });
  const task = db.prepare("SELECT id FROM tasks WHERE patient_id = ? AND category = 'medication' LIMIT 1").get(patientId);
  db.prepare("UPDATE tasks SET caregiver_id = ?, start_at = ? WHERE id = ?")
    .run(caregiverId, DAY + "T16:25", task.id);
  await upcomingRemindersJob({ db, now: nyTime(DAY + "T16:15") });
  const alerts = (id, banner = true) => listNotifications(db, id, { patientId, banner, kind: "medication_reminder" });
  assert.equal(alerts(parent).length, 1);
  assert.match(alerts(parent)[0].body, /Another carer is assigned/);
  assert.doesNotMatch(alerts(parent)[0].body, /Record what happens/);
  assert.deepEqual(alerts(parent)[0].channels, { in_app: true });
  assert.equal(alerts(limited, false).length, 0);
  assert.equal(alerts(muted, false).length, 0);
  db.prepare("UPDATE tasks SET start_at = ? WHERE id = ?").run(DAY + "T16:26", task.id);
  assert.equal(alerts(parent).length, 0);
  assert.equal(alerts(parent, false).length, 1);
});
