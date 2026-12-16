// Shared fixture for F2 family schedule-change notification tests (synthetic, fictional family).
// Grandma (Kamala, the signed-in test caregiver, role family_caregiver), Mom (Anjali, parent),
// Dad (Vikram, parent), brother (Dev, sibling) all linked to Timmy. Web push is replaced by a recording
// double (dependency injection) and email runs in mock mode (written to email_outbox, read back by the
// helpers below); nothing leaves the machine.
import * as webpush from "web-push";
const vapid = webpush.generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY ??= vapid.publicKey;
process.env.VAPID_PRIVATE_KEY ??= vapid.privateKey;
process.env.VAPID_SUBJECT ??= "mailto:test@example.com";

const { setup } = await import("../helpers.js");
const { config } = await import("../../server/config.js");
config.email = {}; // never real Gmail: emails go to the mock outbox
const { createCaregiver } = await import("../../server/security/auth.js");
const { updatePreferences } = await import("../../server/notifications/index.js");
const { familyScheduleChangesJob, configureFamilyNotify, dispatchSettled } = await import("../../server/notifications/family-changes.js");
const { newId } = await import("../../server/lib/util.js");

export const DAY = "2026-12-05";

export function link(db, caregiverId, patientId, role) {
  db.prepare("INSERT OR REPLACE INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?,?,?)").run(caregiverId, patientId, role, new Date().toISOString());
}

export function addTask(db, patientId, { title, category = "recreation", start = `${DAY}T16:00`, duration = 60, linked_table = null, linked_id = null, constraint = "flexible" }) {
  const id = newId();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO tasks(id, patient_id, category, title, start_at, duration_minutes, constraint_type, linked_table, linked_id, origin, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?, 'manual', ?, ?)`,
  ).run(id, patientId, category, title, start, duration, constraint, linked_table, linked_id, now, now);
  return id;
}

export function addPushSub(db, caregiverId, tag) {
  db.prepare("INSERT INTO push_subscriptions(id, caregiver_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)").run(
    newId(), caregiverId, `https://push.example.test/${tag}`, "BPfakeP256dhKeyForTestsOnly000000000000000000", "fakeAuthKey0000", new Date().toISOString(),
  );
}

export async function family() {
  const t = await setup();
  const { db } = t;
  const grandma = t.caregiverId;
  db.prepare("UPDATE caregivers SET name = 'Kamala Rao' WHERE id = ?").run(grandma);
  db.prepare("UPDATE patients SET display_name = 'Timmy Rao', preferred_name = 'Timmy', first_name = 'Timmy' WHERE id = ?").run(t.patientId);
  // Grandma looks after Timmy this week; a parent gave her permission to change the schedule (F1 override).
  db.prepare("UPDATE caregiver_patients SET role = 'family_caregiver' WHERE caregiver_id = ?").run(grandma);
  grantScheduleWrite(db, grandma, t.patientId);
  const mk = (name) => createCaregiver(db, { email: `${name.toLowerCase()}-${Math.random().toString(36).slice(2)}@example.com`, name: `${name} Rao`, password: "test-password-1" });
  const mom = mk("Anjali");
  const dad = mk("Vikram");
  const brother = mk("Dev");
  link(db, mom, t.patientId, "parent");
  link(db, dad, t.patientId, "parent");
  link(db, brother, t.patientId, "sibling");
  for (const cg of [grandma, mom, dad, brother]) updatePreferences(db, cg, { quiet_hours: { enabled: false } });
  addPushSub(db, mom, "mom");
  addPushSub(db, dad, "dad");
  addPushSub(db, brother, "brother");
  addPushSub(db, grandma, "grandma");
  const park = addTask(db, t.patientId, { title: "Park with Ruth" });

  const pushes = [];
  const deadEndpoints = new Set();
  const pushSender = async (subscription, payload) => {
    if (deadEndpoints.has(subscription.endpoint)) {
      const e = new Error("Gone");
      e.statusCode = 410;
      throw e;
    }
    pushes.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload) });
  };
  // Instant dispatch (after a tool call) uses the same doubles as the job.
  configureFamilyNotify(db, { pushSender });
  /** Wait until every dispatch scheduled by tool calls so far has finished (no clock changes). */
  const settled = () => dispatchSettled();
  const runJob = (offsetMs = 3 * 60_000, extra = {}) => familyScheduleChangesJob({ db, now: new Date(Date.now() + offsetMs), pushSender, ...extra });
  const toolAs = async (caregiverId, name, input, { patientId = t.patientId, actor = "caregiver" } = {}) => {
    const { makeContext, executeTool } = await import("../../server/tools/registry.js");
    return executeTool(name, input, makeContext({ db, caregiverId, patientId, actor, timezone: "America/New_York" }));
  };
  /** Emails delivered so far (mock outbox, or a test's transport), oldest first: { caregiverId, to, subject, text, html }. */
  const emailsSent = () =>
    db
      .prepare("SELECT caregiver_id AS caregiverId, to_address AS \"to\", subject, body_text AS text, body_html AS html FROM email_outbox WHERE status IN ('sent','mocked') ORDER BY rowid")
      .all();
  const emailTo = (cg) => emailsSent().filter((m) => m.caregiverId === cg);
  const pushTo = (tag) => pushes.filter((p) => p.endpoint.endsWith(`/${tag}`));
  const inApp = (cg) => db.prepare("SELECT * FROM notifications WHERE caregiver_id = ? AND kind = 'schedule_change'").all(cg);
  return {
    ...t, grandma, mom, dad, brother, park, pushes, deadEndpoints, pushSender, runJob, settled, toolAs, emailTo, pushTo, inApp,
    get emails() {
      return emailsSent();
    },
  };
}

/** Give a member schedule.write (permissions_json override, F1) if that column exists. */
export function grantScheduleWrite(db, caregiverId, patientId) {
  const cols = new Set(db.prepare("PRAGMA table_info(caregiver_patients)").all().map((c) => c.name));
  if (cols.has("permissions_json"))
    db.prepare("UPDATE caregiver_patients SET permissions_json = ? WHERE caregiver_id = ? AND patient_id = ?").run(JSON.stringify(["schedule.read", "schedule.write", "tasks.complete"]), caregiverId, patientId);
}
