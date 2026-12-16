// Seed (or reset) the synthetic demo: the Miller family (Mom, Dad, Grandma, Ben) and Timmy's documents
// processed through the real onboarding pipeline, with the first two weeks of schedule.
// Saathi is only for parents and the family they invite; the old professional demo (Jordan with Maya and
// Harold) is no longer seeded. `--legacy-maya` still loads Maya/Harold's fixture packets for backend
// evaluation scripts (scripts/probe-assistant.js); Jordan is then Maya's parent, never a professional.
//
//   npm run seed                 # uses the configured LLM provider for extraction (real pipeline)
//   npm run seed -- --fixture    # replays recorded ground-truth extraction instead of calling a model (fast, offline)
//   npm run reset-demo           # deletes the local database, vectors and stored documents first
//   flags: --legacy-maya --no-second-patient --start=YYYY-MM-DD --days=14
import { existsSync, rmSync } from "node:fs";
import path from "node:path";

const args = new Map(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? true]; }));
if (args.has("fixture")) process.env.LLM_PROVIDER = "mock";
process.env.JOBS_ENABLED = "false";

const { config, ROOT } = await import("../server/config.js");

if (args.has("reset")) {
  for (const p of [config.databasePath, `${config.databasePath}-wal`, `${config.databasePath}-shm`, config.vectorDbPath, `${config.vectorDbPath}-wal`, `${config.vectorDbPath}-shm`, config.documentsDir]) {
    if (existsSync(p)) rmSync(p, { recursive: true, force: true });
  }
  console.log("Reset local demo data.");
}

const { getDb, plain } = await import("../server/db/connection.js");
const { createCaregiver } = await import("../server/security/auth.js");
const { createPatient } = await import("../server/routes/core.js");
const { loadTools } = await import("../server/tools/registry.js");
const { localNow, addDays, dayOfWeek } = await import("../server/lib/util.js");
// Timmy and the packet pipeline are shared with POST /api/demo-data (a private copy for one account).
const { ingestPacket, seedTimmy, SEEDED_FAMILY } = await import("../server/family/demo-data.js");

const db = getDb();
await loadTools();
console.log(`LLM provider for this seed: ${config.llm.provider} (${config.llm.providerReason})`);

// ---- optional legacy fixture account (backend evaluation only)
const legacy = args.has("legacy-maya");
let caregiverId = null;
if (legacy) {
  const caregiver = plain(db.prepare("SELECT id FROM caregivers WHERE email = ?").get(config.demo.email));
  caregiverId = caregiver?.id ?? createCaregiver(db, { email: config.demo.email, name: "Jordan Alvarez", password: config.demo.password });
  console.log(`Legacy fixture account: ${config.demo.email}`);
}

// `ownerId` is the caregiver who does this patient's care; their tasks are assigned to them. Jordan
// (the demo login) is linked to every patient so profile switching and isolation can be shown, but
// only Maya's tasks are Jordan's. Assigning Harold's tasks to Jordan too would put two homes' 8 AM
// medication passes on one person and fill both calendars with conflicts that are not real.
async function seedPatient({ display_name, preferred_name, first_name, last_name, packetDir, ownerId = caregiverId, shareWithDemo = true }) {
  let p = plain(
    db.prepare("SELECT p.id FROM patients p JOIN caregiver_patients cp ON cp.patient_id = p.id WHERE cp.caregiver_id = ? AND p.display_name = ?").get(ownerId, display_name),
  );
  const patientId = p?.id ?? createPatient(db, ownerId, { display_name, preferred_name, first_name, last_name });
  if (caregiverId && ownerId !== caregiverId && shareWithDemo)
    db.prepare("INSERT OR IGNORE INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?, 'parent', ?)").run(caregiverId, patientId, new Date(Date.now() + 1000).toISOString());
  await ingestPacket({ db, ownerId, patientId, packetDir, log: console.log, label: display_name });
  return patientId;
}

// With a sample clock (SAATHI_DEMO_NOW), build the whole demo day from midnight, so seeding at 4:05 PM
// (or on a later real date, e.g. a server that reseeds at boot) still has the 3:20 bus and the morning.
const demoDay = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(process.env.SAATHI_DEMO_NOW ?? "") ? process.env.SAATHI_DEMO_NOW.slice(0, 10) : null;
const today = demoDay ?? localNow(config.defaultTimezone).date;
const seedNow = demoDay ? `${demoDay}T00:00` : null;
const maya = !legacy ? null : await seedPatient({
  display_name: "Maya Ellison",
  preferred_name: "Maya",
  first_name: "Maya",
  last_name: "Ellison",
  packetDir: path.join(ROOT, "fixtures", "maya", "packet"),
});

if (legacy && !args.has("no-second-patient")) {
  // Harold's documents name his own home health aide (Patrice Dumont, Mon/Wed/Fri mornings).
  // A synthetic account with a random password stands in for her; it is not a demo login.
  const aideEmail = "patrice.dumont@example.com";
  const aideId =
    plain(db.prepare("SELECT id FROM caregivers WHERE email = ?").get(aideEmail))?.id ??
    createCaregiver(db, { email: aideEmail, name: "Patrice Dumont", password: (await import("node:crypto")).randomBytes(24).toString("base64url") });
  await seedPatient({
    ownerId: aideId,
    display_name: "Harold Bishop",
    preferred_name: "Harold",
    first_name: "Harold",
    last_name: "Bishop",
    packetDir: path.join(ROOT, "fixtures", "test-cases", "second_patient", "packet"),
  });
}

// ---- the family handover: Grandma looks after Timmy (9) on Thursday afternoons. Her own account sees
// only Timmy. Four documents a family already has.
let timmy = null;
if (!args.has("no-family")) {
  const gEmail = config.familyDemo.email;
  const grandmaId =
    plain(db.prepare("SELECT id FROM caregivers WHERE email = ?").get(gEmail))?.id ??
    createCaregiver(db, { email: gEmail, name: "Susan Miller", password: config.familyDemo.password });
  console.log(`Family demo: ${gEmail} (password in .env / .env.example)`);
  // An existing Timmy (re-seeding) is filled again; the pipeline skips documents it already has.
  const existing = plain(
    db.prepare("SELECT p.id FROM patients p JOIN caregiver_patients cp ON cp.patient_id = p.id WHERE cp.caregiver_id = ? AND p.display_name = 'Timmy Miller'").get(grandmaId),
  )?.id;
  ({ patientId: timmy } = await seedTimmy({
    db,
    ownerId: grandmaId, // a different family: the legacy fixture account never sees Timmy
    patientId: existing ?? null,
    startDate: today,
    days: Number(args.get("days") ?? 14),
    nowLocal: seedNow,
    log: console.log,
    beforeSchedule: (timmy) => linkFamily(timmy, grandmaId),
  }));
}

// Timmy's circle, each with a different role (server/family/permissions.js): Mom and Dad are parents
// (everything, including inviting people), Grandma is a family caregiver (sees the schedule and medical
// details, ticks off tasks, changes the schedule while on shift, writes notes), his brother Ben (15) sees the schedule only.
// Separate accounts with the public demo password; only the shared demo family has them.
function linkFamily(timmy, grandmaId) {
  // Grandma gives the 6 PM dose with dinner (the family's page says so); she is not a nurse.
  db.prepare("UPDATE caregiver_patients SET role = 'family_caregiver', medication_role = 'assist' WHERE caregiver_id = ? AND patient_id = ?").run(grandmaId, timmy);
  // Mom (Michelle) prepares the afternoon and reviews it afterwards. Linked after Grandma, so Grandma stays
  // the first-linked caregiver who owns the shift tasks. Same public demo password as Grandma.
  const momEmail = SEEDED_FAMILY.mom;
  const momId =
    plain(db.prepare("SELECT id FROM caregivers WHERE email = ?").get(momEmail))?.id ??
    createCaregiver(db, { email: momEmail, name: "Michelle Miller", password: config.familyDemo.password });
  db.prepare("INSERT OR IGNORE INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?, 'parent', ?)").run(momId, timmy, new Date(Date.now() + 1000).toISOString());
  console.log(`Family demo (parent): ${momEmail} (same password)`);
  db.prepare("UPDATE caregiver_patients SET relationship = 'Grandma' WHERE caregiver_id = ? AND patient_id = ?").run(grandmaId, timmy);
  db.prepare("UPDATE caregiver_patients SET relationship = 'Mom' WHERE caregiver_id = ? AND patient_id = ?").run(momId, timmy);
  if (config.host === "127.0.0.1" && process.env.SAATHI_LOCAL_VISIT && process.env.SAATHI_LINKED_VISIT === "1") {
    db.prepare("INSERT INTO demo_visits(patient_id, mom_id, grandma_id, started_at) VALUES(?,?,?,?)").run(timmy, momId, grandmaId, new Date().toISOString());
  }
  const member = (email, name, role, relationship, medicationRole = "reminder", offsetMs = 2000) => {
    const id = plain(db.prepare("SELECT id FROM caregivers WHERE email = ?").get(email))?.id ?? createCaregiver(db, { email, name, password: config.familyDemo.password });
    db.prepare("INSERT OR IGNORE INTO caregiver_patients(caregiver_id, patient_id, role, medication_role, relationship, invited_by, created_at) VALUES (?,?,?,?,?,?,?)").run(
      id, timmy, role, medicationRole, relationship, momId, new Date(Date.now() + offsetMs).toISOString(),
    );
    console.log(`Family demo (${relationship}, ${role}): ${email} (same password)`);
    return id;
  };
  member(SEEDED_FAMILY.dad, "John Miller", "parent", "Dad", "administer", 2000);
  member(SEEDED_FAMILY.brother, "Ben Miller", "relative", "Brother (15)", "reminder", 3000);
}

// ---- schedule (ingestion triggers this too; calling again is idempotent)
const start = typeof args.get("start") === "string" ? args.get("start") : today;
const days = Number(args.get("days") ?? 14);
if (caregiverId) try {
  const sched = await import("../server/scheduling/index.js");
  for (const row of db.prepare("SELECT patient_id FROM caregiver_patients WHERE caregiver_id = ?").all(caregiverId)) {
    await sched.deriveCareRequirements({ db, patientId: row.patient_id });
    // null = the patient's own caregiver (first linked), so Harold's tasks stay with his aide.
    const r = await sched.generateSchedule({ db, patientId: row.patient_id, caregiverId: null, startDate: start, days, nowLocal: seedNow });
    console.log(`  schedule ${row.patient_id.slice(0, 8)}: ${r.created ?? 0} tasks created, ${r.conflicts?.length ?? 0} conflicts`);
  }
} catch (e) {
  console.warn(`  Scheduling not available: ${e.message}`);
}

// ---- meal plan + grocery list for the week starting next Monday
if (maya) try {
  const meals = await import("../server/care/meals.js");
  const dow = dayOfWeek(today);
  const monday = addDays(today, ((8 - dow) % 7) || 7);
  const { mealPlanId } = await meals.generateMealPlan({ db, patientId: maya, weekStart: monday });
  console.log(`  meal plan for week of ${monday}: ${mealPlanId}`);
  if (meals.generateGroceryList) await meals.generateGroceryList({ db, patientId: maya, mealPlanId });
} catch (e) {
  console.warn(`  Meal planning not available: ${e.message}`);
}

const shown = maya ?? timmy;
if (maya) db.prepare("UPDATE sessions SET active_patient_id = ? WHERE caregiver_id = ?").run(maya, caregiverId);
const summary = (sql) => (shown ? db.prepare(sql).get(shown).n : 0);
if (shown) console.log(`\n${maya ? "Maya" : "Timmy"}'s records:`, {
  documents: summary("SELECT COUNT(*) n FROM documents WHERE patient_id = ?"),
  medications: summary("SELECT COUNT(*) n FROM medications WHERE patient_id = ?"),
  allergies: summary("SELECT COUNT(*) n FROM allergies WHERE patient_id = ?"),
  exercises: summary("SELECT COUNT(*) n FROM pt_exercises WHERE patient_id = ?"),
  appointments: summary("SELECT COUNT(*) n FROM appointments WHERE patient_id = ?"),
  tasks: summary("SELECT COUNT(*) n FROM tasks WHERE patient_id = ?"),
  open_discrepancies: summary("SELECT COUNT(*) n FROM discrepancies WHERE patient_id = ? AND status = 'open'"),
});
console.log("\nDone. Start the app with `npm start` (after `npm run build`) or `npm run dev`.");
process.exit(0);
