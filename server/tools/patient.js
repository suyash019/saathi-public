// Core patient-information tools. Read-only; every answer carries citations and record status.
import { z } from "zod";
import { defineTool } from "./registry.js";
import { plain, plainAll } from "../db/connection.js";
import { withCitations, citationsFor } from "../lib/citations.js";
import { parseJson, notFound, nowIso, badRequest } from "../lib/util.js";

const READ_AGENTS = "*";
const statusFilter = (includeInactive) =>
  includeInactive ? "" : "AND record_status IN ('active','needs_review','conflict')";

function rows(db, table, patientId, { includeInactive = false, order = "created_at" } = {}) {
  return withCitations(
    db,
    table,
    plainAll(db.prepare(`SELECT * FROM ${table} WHERE patient_id = ? ${statusFilter(includeInactive)} ORDER BY ${order}`).all(patientId)),
  );
}

const NOTE =
  "record_status meaning: active = verified and in force; needs_review = source not verified; conflict = contradicted by another source (do not act on it, tell the caregiver); inactive = ended.";

defineTool({
  name: "get_patient_profile",
  description:
    "Get the active patient's identity and essentials: name, preferred name, DOB/age, address, living situation, code status, plus counts of conditions, allergies, active medications and open discrepancies. Start here when you need basic context.",
  input: z.object({}),
  agents: READ_AGENTS,
  ui: true,
  handler: (_, { db, patient }) => {
    const count = (sql) => db.prepare(sql).get(patient.id).n;
    const age = patient.dob ? Math.floor((Date.now() - new Date(patient.dob).getTime()) / (365.2425 * 86400000)) : null;
    return {
      patient: {
        id: patient.id,
        display_name: patient.display_name,
        first_name: patient.first_name,
        last_name: patient.last_name,
        preferred_name: patient.preferred_name,
        dob: patient.dob,
        age,
        sex: patient.sex,
        pronouns: patient.pronouns,
        language: patient.language,
        address: parseJson(patient.address_json),
        phone: patient.phone,
        living_situation: patient.living_situation,
        code_status: patient.code_status,
        timezone: patient.timezone,
        onboarding_status: patient.onboarding_status,
      },
      counts: {
        conditions: count("SELECT COUNT(*) n FROM conditions WHERE patient_id = ? AND record_status != 'inactive'"),
        allergies: count("SELECT COUNT(*) n FROM allergies WHERE patient_id = ? AND record_status != 'inactive'"),
        active_medications: count("SELECT COUNT(*) n FROM medications WHERE patient_id = ? AND record_status IN ('active','needs_review','conflict') AND discontinued_date IS NULL"),
        open_discrepancies: count("SELECT COUNT(*) n FROM discrepancies WHERE patient_id = ? AND status = 'open'"),
        documents: count("SELECT COUNT(*) n FROM documents WHERE patient_id = ?"),
      },
    };
  },
});

defineTool({
  name: "get_patient_allergies",
  description: `List the patient's documented allergies (food, medication, environmental) with reactions, severity and citations. ${NOTE} An empty list means none are recorded, NOT that the patient has no allergies.`,
  input: z.object({ include_inactive: z.boolean().optional() }),
  agents: READ_AGENTS,
  ui: true,
  handler: (i, { db, patient }) => ({ allergies: rows(db, "allergies", patient.id, { includeInactive: i.include_inactive }), note: NOTE }),
});

defineTool({
  name: "get_dietary_restrictions",
  description: `List clinician-directed dietary restrictions (carbohydrate, sodium, fluid, texture, medication-related food restrictions) with limits and citations. ${NOTE}`,
  input: z.object({ include_inactive: z.boolean().optional() }),
  agents: READ_AGENTS,
  ui: true,
  handler: (i, { db, patient }) => ({ dietary_restrictions: rows(db, "dietary_restrictions", patient.id, { includeInactive: i.include_inactive }), note: NOTE }),
});

defineTool({
  name: "get_patient_preferences",
  description:
    "List personal preferences: routines and preferred times, food likes and dislikes, hygiene, social, entertainment, autonomy, communication, comfort and distress. Includes preferences learned from caregiver logs (origin = caregiver_log). Optionally filter by category.",
  input: z.object({
    category: z
      .enum(["food_like", "food_dislike", "routine", "hygiene", "social", "entertainment", "autonomy", "communication", "comfort", "distress", "culture", "sleep", "other"])
      .optional(),
  }),
  agents: READ_AGENTS,
  ui: true,
  handler: (i, { db, patient }) => {
    let r = rows(db, "preferences", patient.id);
    if (i.category) r = r.filter((p) => p.category === i.category);
    return { preferences: r };
  },
});

defineTool({
  name: "get_emergency_contacts",
  description: "List emergency contacts and family (name, relationship, phones, healthcare proxy flag) with citations.",
  input: z.object({}),
  agents: READ_AGENTS,
  ui: true,
  handler: (_, { db, patient }) => ({ emergency_contacts: rows(db, "emergency_contacts", patient.id, { order: "COALESCE(priority, 99), name" }) }),
});

defineTool({
  name: "get_healthcare_providers",
  description: "List the patient's healthcare providers and services (physicians, therapists, home health, pharmacy, agency) with phone numbers and citations.",
  input: z.object({}),
  agents: READ_AGENTS,
  ui: true,
  handler: (_, { db, patient }) => ({ providers: rows(db, "providers", patient.id, { order: "role, name" }) }),
});

defineTool({
  name: "get_medical_summary",
  description:
    "Get diagnosed conditions, relevant medical history, functional status (ADL/IADL levels, mobility, fall risk, cognition), care goals and safety precautions, each with citations.",
  input: z.object({ sections: z.array(z.enum(["conditions", "history", "functional_status", "care_goals", "safety_precautions"])).optional() }),
  agents: READ_AGENTS,
  ui: true,
  handler: (i, { db, patient }) => {
    const want = new Set(i.sections?.length ? i.sections : ["conditions", "history", "functional_status", "care_goals", "safety_precautions"]);
    const out = {};
    if (want.has("conditions")) out.conditions = rows(db, "conditions", patient.id);
    if (want.has("history")) out.medical_history = rows(db, "medical_history", patient.id, { order: "event_date" });
    if (want.has("functional_status")) out.functional_status = rows(db, "functional_status", patient.id, { order: "domain, item" });
    if (want.has("care_goals")) out.care_goals = rows(db, "care_goals", patient.id);
    if (want.has("safety_precautions")) out.safety_precautions = rows(db, "safety_precautions", patient.id);
    return out;
  },
});

defineTool({
  name: "get_open_discrepancies",
  description:
    "List unresolved discrepancies: places where documents (or caregiver logs) disagree, e.g. two different doses for one medication, or an allergy listed in one document and 'no known allergies' in another. Safety-critical discrepancies must be clarified by an appropriate person; never resolve them yourself.",
  input: z.object({ include_resolved: z.boolean().optional() }),
  agents: READ_AGENTS,
  ui: true,
  handler: (i, { db, patient }) => {
    const list = plainAll(
      db
        .prepare(`SELECT * FROM discrepancies WHERE patient_id = ? ${i.include_resolved ? "" : "AND status = 'open'"} ORDER BY CASE severity WHEN 'safety_critical' THEN 0 WHEN 'important' THEN 1 ELSE 2 END, created_at`)
        .all(patient.id),
    ).map((d) => {
      const values = parseJson(d.values_json, []).map((v) => ({
        ...v,
        citation: v.citation_id ? citationById(db, v.citation_id) : null,
      }));
      return { ...d, values_json: undefined, values };
    });
    return { discrepancies: list };
  },
});

function citationById(db, id) {
  const c = plain(
    db
      .prepare(
        `SELECT c.id AS citation_id, c.document_id, d.original_filename AS filename, c.page_number AS page, c.quote, c.verified
         FROM source_citations c LEFT JOIN documents d ON d.id = c.document_id WHERE c.id = ?`,
      )
      .get(id),
  );
  return c ? { ...c, verified: Boolean(c.verified), url: c.document_id ? `/documents/${c.document_id}${c.page ? `?page=${c.page}` : ""}` : null } : null;
}

// Only a person may close a discrepancy, after clarifying it with an appropriate source.
defineTool({
  name: "resolve_discrepancy",
  description: "Caregiver-only: record that a discrepancy was clarified by an appropriate person, with a note saying who confirmed what.",
  input: z.object({
    discrepancy_id: z.string(),
    resolution: z.enum(["resolved", "dismissed"]),
    note: z.string().min(5).max(2000),
  }),
  mutates: true,
  agents: [],
  ui: true,
  handler: (i, { db, patient, caregiverId }) => {
    const d = db.prepare("SELECT id, status FROM discrepancies WHERE id = ? AND patient_id = ?").get(i.discrepancy_id, patient.id);
    if (!d) throw notFound("Discrepancy not found");
    if (d.status !== "open") throw badRequest("Discrepancy is already closed");
    db.prepare("UPDATE discrepancies SET status = ?, resolution_note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?").run(
      i.resolution,
      i.note,
      caregiverId,
      nowIso(),
      i.discrepancy_id,
    );
    return { discrepancy_id: i.discrepancy_id, status: i.resolution };
  },
});

export { citationsFor };
