// Patient overview: one read that gathers every section of the overview screen, each fact with
// its record_status and citations. Disputed (conflict) facts are returned and labeled, never hidden
// or resolved. Missing sections stay empty; an empty list means "not recorded", not "none".
import { z } from "zod";
import { defineTool } from "./registry.js";
import { plain, plainAll } from "../db/connection.js";
import { withCitations } from "../lib/citations.js";
import { parseJson } from "../lib/util.js";

const LIVE = "record_status IN ('active','needs_review','conflict')";

function rows(db, table, patientId, order = "created_at", extra = "") {
  return withCitations(db, table, plainAll(db.prepare(`SELECT * FROM ${table} WHERE patient_id = ? AND ${LIVE} ${extra} ORDER BY ${order}`).all(patientId)));
}

function citationById(db, id) {
  const c = plain(
    db
      .prepare(
        `SELECT c.id AS citation_id, c.document_id, d.original_filename AS filename, d.title AS document_title, c.page_number AS page, c.quote, c.verified
         FROM source_citations c LEFT JOIN documents d ON d.id = c.document_id WHERE c.id = ?`,
      )
      .get(id),
  );
  return c ? { ...c, verified: Boolean(c.verified), url: c.document_id ? `/documents/${c.document_id}${c.page ? `?page=${c.page}` : ""}` : null } : null;
}

/** Build the overview for a patient row (already access-checked). */
export function buildPatientOverview(db, patient) {
  const pid = patient.id;
  const age = patient.dob ? Math.floor((Date.now() - new Date(patient.dob).getTime()) / (365.2425 * 86400000)) : null;
  const medications = rows(db, "medications", pid, "prn, name", "AND discontinued_date IS NULL").map((m) => ({
    id: m.id,
    name: m.name,
    generic_name: m.generic_name,
    brand_name: m.brand_name,
    strength: m.strength,
    dose: m.dose,
    form: m.form,
    route: m.route,
    frequency_text: m.frequency_text,
    sig: m.sig,
    purpose: m.purpose,
    prn: Boolean(m.prn),
    prn_indication: m.prn_indication,
    food_instructions: m.food_instructions,
    special_instructions: m.special_instructions,
    prescriber_name: m.prescriber_name,
    record_status: m.record_status,
    citations: m.citations,
  }));
  const plans = rows(db, "pt_plans", pid).map((p) => ({ ...p, precautions: parseJson(p.precautions_json, []), goals: parseJson(p.goals_json, []), precautions_json: undefined, goals_json: undefined }));
  const discrepancies = plainAll(
    db
      .prepare(
        `SELECT id, entity_type, entity_key, field, description, severity, values_json, created_at FROM discrepancies WHERE patient_id = ? AND status = 'open'
         ORDER BY CASE severity WHEN 'safety_critical' THEN 0 WHEN 'important' THEN 1 ELSE 2 END, created_at`,
      )
      .all(pid),
  ).map((d) => ({
    ...d,
    values_json: undefined,
    values: parseJson(d.values_json, []).map((v) => ({ ...v, citation: v.citation_id ? citationById(db, v.citation_id) : null })),
  }));
  return {
    patient: {
      id: patient.id,
      display_name: patient.display_name,
      preferred_name: patient.preferred_name,
      first_name: patient.first_name,
      last_name: patient.last_name,
      dob: patient.dob,
      age,
      sex: patient.sex,
      pronouns: patient.pronouns,
      language: patient.language,
      address: parseJson(patient.address_json),
      phone: patient.phone,
      living_situation: patient.living_situation,
      height: patient.height,
      weight: patient.weight,
      code_status: patient.code_status,
      timezone: patient.timezone,
      medication_role: patient.medication_role ?? null,
    },
    allergies: rows(db, "allergies", pid, "CASE severity WHEN 'severe' THEN 0 ELSE 1 END, substance"),
    dietary_restrictions: rows(db, "dietary_restrictions", pid, "kind, description"),
    conditions: rows(db, "conditions", pid),
    medical_history: rows(db, "medical_history", pid, "event_date DESC"),
    functional_status: rows(db, "functional_status", pid, "domain, item"),
    safety_precautions: rows(db, "safety_precautions", pid),
    medications,
    therapy: { plans, exercises: rows(db, "pt_exercises", pid, "name") },
    preferences: rows(db, "preferences", pid, "category, item"),
    care_goals: rows(db, "care_goals", pid),
    providers: rows(db, "providers", pid, "role, name"),
    emergency_contacts: rows(db, "emergency_contacts", pid, "COALESCE(priority, 99), name"),
    discrepancies,
    note: "record_status: active = verified and in force; needs_review = source not verified; conflict = sources disagree (do not act on it). An empty section means nothing is recorded, not that there is nothing to record.",
  };
}

defineTool({
  name: "get_patient_overview",
  description:
    "Get the whole patient overview in one call: identity, code status, allergies, dietary restrictions, conditions, history, functional limitations, safety precautions, current medications, physical therapy plan and exercises, preferences, care goals, providers, emergency contacts and open discrepancies, each with record_status and citations. Prefer narrower tools for single questions.",
  input: z.object({}),
  agents: ["assistant", "monitor"],
  ui: true,
  handler: (_, { db, patient }) => buildPatientOverview(db, patient),
});
