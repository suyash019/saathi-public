// Document categories (contract: docs/architecture/contracts.md) with display labels and a
// deterministic keyword classifier used when no model and no fixture manifest is available.
import { normalizeText } from "../lib/util.js";

export const CATEGORIES = [
  { id: "discharge_summary", label: "Discharge summary", keywords: ["discharge summary", "discharge instructions", "hospital discharge", "after visit summary", "discharged"] },
  { id: "home_health_certification", label: "Home health certification", keywords: ["home health certification", "plan of care and certification", "cms-485", "485", "certification period", "home health agency"] },
  { id: "appointment_notice", label: "Appointment notice", keywords: ["appointment", "your visit is scheduled", "appointment reminder", "please arrive", "check-in"] },
  { id: "medication_list", label: "Medication list", keywords: ["medication list", "current medications", "medication reconciliation", "med list", "list of medications"] },
  { id: "medication_administration_record", label: "Medication administration record", keywords: ["medication administration record", "mar", "administration record", "initials"] },
  { id: "pharmacy_label", label: "Pharmacy label", keywords: ["rx#", "rx ", "refills", "qty", "pharmacy", "dispensed", "take 1 tablet"] },
  { id: "physical_therapy_plan", label: "Physical therapy plan", keywords: ["physical therapy", "home exercise program", "exercise program", "therapist", "repetitions", "reps", "pt plan"] },
  { id: "nutrition_plan", label: "Nutrition plan", keywords: ["nutrition", "dietitian", "diet plan", "meal plan", "carbohydrate", "sodium", "grams of carbohydrate"] },
  { id: "home_safety_assessment", label: "Home safety assessment", keywords: ["home safety", "fall hazards", "grab bars", "home safety assessment", "throw rugs"] },
  { id: "intake_form", label: "Intake form", keywords: ["intake form", "client intake", "new client", "intake"] },
  { id: "needs_assessment", label: "Needs assessment", keywords: ["needs assessment", "care needs", "assessment of needs"] },
  { id: "functional_assessment", label: "Functional assessment", keywords: ["functional assessment", "activities of daily living", "adl", "iadl", "katz", "lawton", "mobility assessment"] },
  { id: "emergency_information", label: "Emergency information", keywords: ["emergency contact", "emergency information", "in case of emergency", "911", "emergency plan"] },
  { id: "plan_of_care", label: "Plan of care", keywords: ["plan of care", "care plan", "interventions", "goals of care"] },
  { id: "assignment_sheet", label: "Assignment sheet", keywords: ["assignment sheet", "aide assignment", "task assignment", "duties"] },
  { id: "preferences_profile", label: "Preferences profile", keywords: ["preferences", "likes", "dislikes", "about me", "routine", "personal profile"] },
  { id: "care_plan_general", label: "Care plan", keywords: ["care plan", "caregiver instructions"] },
  { id: "service_agreement", label: "Service agreement", keywords: ["service agreement", "client agreement", "hourly rate", "shift schedule", "duty hours", "live-in"] },
  { id: "consent_form", label: "Consent form", keywords: ["consent", "authorization", "i authorize", "hipaa authorization", "release of information"] },
  { id: "advance_directive", label: "Advance directive", keywords: ["advance directive", "health care proxy", "living will", "molst", "polst", "dnr", "do not resuscitate", "code status"] },
  { id: "shift_notes", label: "Shift notes", keywords: ["shift notes", "shift note", "shift report", "handoff"] },
  { id: "care_log", label: "Care log", keywords: ["care log", "daily log", "caregiver log"] },
  { id: "incident_report", label: "Incident report", keywords: ["incident report", "incident", "fall report", "witnessed"] },
  { id: "progress_note", label: "Progress note", keywords: ["progress note", "visit note", "subjective", "objective", "assessment and plan", "soap"] },
  { id: "care_passport", label: "All about me", keywords: ["all about me", "about me", "care passport", "how i communicate", "what helps me"] },
  { id: "school_note", label: "School note", keywords: ["home-school", "school note", "teacher", "classroom", "communication book"] },
  { id: "family_calendar", label: "Family calendar", keywords: ["family calendar", "this week", "calendar"] },
  { id: "family_update", label: "Family update", keywords: ["update from", "yesterday", "tonight", "text from"] },
  { id: "other", label: "Other", keywords: [] },
];

export const CATEGORY_IDS = CATEGORIES.map((c) => c.id);
const BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]));

export const categoryLabel = (id) => BY_ID.get(id)?.label ?? "Other";
export const isCategory = (id) => BY_ID.has(id);

// Map loose category names (e.g. from fixture manifests) onto the contract list.
const ALIASES = {
  medication_label: "pharmacy_label",
  rx_label: "pharmacy_label",
  prescription_label: "pharmacy_label",
  mar: "medication_administration_record",
  pt_plan: "physical_therapy_plan",
  home_exercise_program: "physical_therapy_plan",
  diet_plan: "nutrition_plan",
  care_plan: "care_plan_general",
  visit_note: "progress_note",
  clinic_note: "progress_note",
  assessment: "needs_assessment",
  agreement: "service_agreement",
  form: "other",
  intake: "intake_form",
  dental_intake: "intake_form",
  therapy_plan: "physical_therapy_plan",
  therapy_progress_note: "progress_note",
  nursing_visit_note: "progress_note",
  appointment_letter: "appointment_notice",
  hospital_discharge_summary: "discharge_summary",
  home_health_plan_of_care: "home_health_certification",
  agency_plan_of_care: "plan_of_care",
  safety_assessment: "home_safety_assessment",
  caregiver_schedule: "assignment_sheet",
  consent: "consent_form",
  preferences: "preferences_profile",
  handwritten_note: "other",
  family_correspondence: "other",
};

/** Normalize any category string to a contract category id. */
export function toCategory(value) {
  if (!value) return null;
  const k = String(value).trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (BY_ID.has(k)) return k;
  if (ALIASES[k]) return ALIASES[k];
  return "other";
}

/**
 * Deterministic keyword classifier: scores the filename (weighted) and the first pages of text.
 * Returns { category, confidence: 'low'|'medium', matched: string[] }.
 */
export function classifyByKeywords({ filename = "", text = "" }) {
  const name = normalizeText(String(filename).replace(/[_\-.]+/g, " "));
  const body = normalizeText(String(text).slice(0, 6000));
  let best = { id: "other", score: 0, matched: [] };
  for (const c of CATEGORIES) {
    let score = 0;
    const matched = [];
    for (const kw of c.keywords) {
      const re = new RegExp(`(^|[^a-z0-9])${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`);
      if (re.test(name)) {
        score += 3;
        matched.push(kw);
      }
      const hits = body.match(new RegExp(`(^|[^a-z0-9])${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[^a-z0-9]|$)`, "g"));
      if (hits) {
        score += Math.min(hits.length, 3) * (kw.includes(" ") ? 2 : 1);
        matched.push(kw);
      }
    }
    if (score > best.score) best = { id: c.id, score, matched: [...new Set(matched)] };
  }
  return { category: best.score >= 2 ? best.id : "other", confidence: best.score >= 5 ? "medium" : "low", matched: best.matched };
}
