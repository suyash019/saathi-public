// Shared fixture for family-handover tests: Timmy (9, fictional) from the family packet, with the
// signed-in test caregiver as a family helper. Set SAATHI_DEMO_NOW before importing this.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { setup } from "../helpers.js";
import { useTempDocumentsDir } from "../documents/doc-helpers.js";
import { ingestFiles, processPendingDocuments, setExtractorForTests } from "../../server/ingestion/index.js";
import { ROOT } from "../../server/config.js";
import { deriveCareRequirements, generateSchedule } from "../../server/scheduling/index.js";

useTempDocumentsDir();
setExtractorForTests(null);

const PACKET = path.join(ROOT, "fixtures", "test-cases", "family_handover", "packet");
const DAY = "2026-12-03";

export async function timmy({ role = "family_caregiver" } = {}) {
  const t = await setup();
  t.db.prepare("UPDATE patients SET display_name = 'Timmy Miller', preferred_name = 'Timmy', first_name = 'Timmy', timezone = 'America/New_York' WHERE id = ?").run(t.patientId);
  t.db.prepare("UPDATE caregiver_patients SET role = ? WHERE caregiver_id = ? AND patient_id = ?").run(role, t.caregiverId, t.patientId);
  const files = readdirSync(PACKET).filter((f) => f.endsWith(".pdf")).map((f) => ({ filename: f, mediaType: "application/pdf", buffer: readFileSync(path.join(PACKET, f)) }));
  await ingestFiles({ db: t.db, caregiverId: t.caregiverId, patientId: t.patientId, files, background: false });
  await processPendingDocuments({ db: t.db, patientId: t.patientId });
  deriveCareRequirements({ db: t.db, patientId: t.patientId });
  generateSchedule({ db: t.db, patientId: t.patientId, caregiverId: t.caregiverId, startDate: DAY, days: 2, nowLocal: `${DAY}T08:00` });
  const ask = async (text, headers = {}) => {
    const r = await t.request("POST", `/api/patients/${t.patientId}/assistant/messages`, { text, mode: "text", page: { path: "/" } }, headers);
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  return { ...t, ask };
}
