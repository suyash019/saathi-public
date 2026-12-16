// Each public visit gets new identities and a new child. The active signed-in adult
// is the only way to resume/switch a visit. No client-supplied family identifiers.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { config, ROOT } from "../config.js";
import { createCaregiver } from "../security/auth.js";
import { newId, nowIso, AppError } from "../lib/util.js";
import { ingestFiles, processPendingDocuments } from "../ingestion/index.js";
import { registerFixtureManifest } from "../ingestion/fixture-replay.js";
import { deriveCareRequirements, generateSchedule } from "../scheduling/index.js";
import { ROLE_PRESETS } from "./permissions.js";
import { everydayNotes } from "./everyday-notes.js";
import { visitDay as DAY, visitFor } from "./visit-clock.js";

export const demoEnabled = () =>
  process.env.SAATHI_PRIVATE_DEMO === "1" ||
  (process.env.SAATHI_PRIVATE_DEMO == null && !!process.env.SAATHI_DEMO_NOW && process.env.NODE_ENV !== "test");
// Only the disposable loopback launcher links two browsers to one seeded family.
export const linkedRehearsal = () =>
  config.host === "127.0.0.1" && !!process.env.SAATHI_LOCAL_VISIT && process.env.SAATHI_LINKED_VISIT === "1";

// Generate the additional fictional source only for the film's demo family.
// The original four-document packet remains a useful independent comparison.
function familyNote() {
  const filename = "family-fish-allergy.txt";
  const quote = "Timmy has a fish allergy.";
  const page = "Family note · Fish allergy\nFictional demo record, Michelle Miller, December 3, 2026\n" + quote;
  const buffer = Buffer.from(page);
  registerFixtureManifest(createHash("sha256").update(buffer).digest("hex"), {
    document_id: "family_fish",
    filename,
    title: "Family note · Fish allergy",
    document_date: DAY,
    author: "Michelle Miller",
    category: "care_plan",
    pages: 1,
    page_text: [page],
    facts: [{ fact_id: "allergy.fish", entity: "allergy", page: 1, quote, fields: { allergen: "Fish" } }],
  });
  return { filename, mediaType: "text/plain", buffer };
}

export async function createVisit(db, createPatient) {
  const key = newId();
  const member = (role, name) => createCaregiver(db, { email: role + "." + key + "@example.invalid", name, password: null });
  const grandma = member("grandma", "Susan Miller");
  const mom = member("mom", "Michelle Miller");
  const patientId = createPatient(db, grandma, {
    display_name: "Timmy Miller",
    preferred_name: "Timmy",
    first_name: "Timmy",
    last_name: "Miller",
    timezone: "America/New_York",
  });
  db.prepare(
    "UPDATE caregiver_patients SET role='family_caregiver', relationship='Grandma', medication_role='assist', permissions_json=? WHERE patient_id=? AND caregiver_id=?",
  ).run(JSON.stringify([...ROLE_PRESETS.family_caregiver, "schedule.routine"]), patientId, grandma);
  const link = db.prepare(
    "INSERT INTO caregiver_patients(caregiver_id,patient_id,role,medication_role,relationship,created_at) VALUES(?,?,?,?,?,?)",
  );
  link.run(mom, patientId, "parent", "administer", "Mom", nowIso());
  link.run(member("dad", "John Miller"), patientId, "parent", "administer", "Dad", nowIso());
  link.run(member("brother", "Ben Miller"), patientId, "relative", "reminder", "Brother", nowIso());
  const packet = path.join(ROOT, "fixtures/test-cases/family_handover/packet");
  const files = readdirSync(packet)
    .filter((f) => f.endsWith(".pdf"))
    .map((filename) => ({
      filename,
      mediaType: "application/pdf",
      buffer: readFileSync(path.join(packet, filename)),
    }));
  files.push(familyNote(), ...everydayNotes());
  await ingestFiles({ db, caregiverId: grandma, patientId, files, background: false, mode: "fixture" });
  await processPendingDocuments({ db, patientId, mode: "fixture" });
  await deriveCareRequirements({ db, patientId });
  await generateSchedule({ db, patientId, caregiverId: grandma, startDate: DAY, days: 7, nowLocal: DAY + "T00:00" });
  if (
    !db.prepare("SELECT 1 FROM tasks WHERE patient_id=? AND title LIKE '%Park with Ruth%' AND start_at=?").get(patientId, DAY + "T17:00") ||
    !db.prepare("SELECT 1 FROM allergies WHERE patient_id=? AND lower(substance)='fish' AND record_status='active'").get(patientId)
  )
    throw new AppError(503, "demo_incomplete", "The sample day could not be prepared. Please try again.");
  // Loading the sample documents must not eat into the visit.
  db.prepare("INSERT INTO demo_visits(patient_id, mom_id, grandma_id, started_at) VALUES(?,?,?,?)").run(patientId, mom, grandma, nowIso());
  return visitFor(db, mom);
}
