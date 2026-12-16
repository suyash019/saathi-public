// Shape of the get_patient_overview tool result (server/tools/overview.js).
import type { Citation, RecordStatus } from "../../lib/api";

export type Fact = { id: string; record_status: RecordStatus; citations: Citation[]; origin?: string };

export type Overview = {
  patient: {
    id: string;
    display_name: string;
    preferred_name: string | null;
    first_name: string | null;
    last_name: string | null;
    dob: string | null;
    age: number | null;
    sex: string | null;
    pronouns: string | null;
    language: string | null;
    address: { line1?: string; line2?: string; city?: string; state?: string; postal_code?: string; [k: string]: unknown } | string | null;
    phone: string | null;
    living_situation: string | null;
    height: string | null;
    weight: string | null;
    code_status: string | null;
    timezone: string;
    medication_role: "reminder" | "assist" | "administer" | null;
  };
  allergies: (Fact & { substance: string; category: string; reaction: string | null; severity: string | null; notes: string | null })[];
  dietary_restrictions: (Fact & { kind: string; description: string; limit_value: number | null; limit_min: number | null; limit_unit: string | null; limit_period: string | null })[];
  conditions: (Fact & { name: string; icd10: string | null; clinical_status: string | null; onset_date: string | null; notes: string | null })[];
  medical_history: (Fact & { event: string; event_date: string | null; details: string | null })[];
  functional_status: (Fact & { domain: string; item: string; level: string | null; score: number | null; details: string | null })[];
  safety_precautions: (Fact & { precaution: string; category: string | null; details: string | null })[];
  medications: (Fact & {
    name: string;
    generic_name: string | null;
    brand_name: string | null;
    strength: string | null;
    dose: string | null;
    form: string | null;
    route: string | null;
    frequency_text: string | null;
    sig: string | null;
    purpose: string | null;
    prn: boolean;
    prn_indication: string | null;
    food_instructions: string | null;
    special_instructions: string | null;
    prescriber_name: string | null;
  })[];
  therapy: {
    plans: (Fact & { therapist: string | null; organization: string | null; visit_frequency: string | null; start_date: string | null; end_date: string | null; precautions: unknown[]; goals: unknown[] })[];
    exercises: (Fact & { name: string; description: string | null; sets: number | null; reps: number | null; hold_seconds: number | null; duration_minutes: number | null; times_per_day: number | null; days_per_week: number | null; assistance: string | null; equipment: string | null; precautions: string | null })[];
  };
  preferences: (Fact & { category: string; item: string; details: string | null; time_of_day: string | null })[];
  care_goals: (Fact & { goal: string; measure: string | null; target: string | null; review_date: string | null; status: string })[];
  providers: (Fact & { name: string; role: string | null; organization: string | null; phone: string | null; fax: string | null; email: string | null; address: string | null })[];
  emergency_contacts: (Fact & { name: string; relationship: string | null; phone: string | null; alt_phone: string | null; email: string | null; location: string | null; is_healthcare_proxy: number; priority: number | null; notes: string | null })[];
  discrepancies: {
    id: string;
    entity_type: string;
    entity_key: string;
    field: string | null;
    description: string;
    severity: "safety_critical" | "important" | "minor";
    created_at: string;
    values: { value: unknown; source?: string; citation: Citation | null }[];
  }[];
  note: string;
};
