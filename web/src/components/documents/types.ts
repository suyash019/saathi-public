// Types and helpers for the document screens (server: server/routes/documents.js, server/ingestion/queries.js).
import { ApiError } from "../../lib/api";
import type { RecordStatus } from "../../lib/api";

export type DocWarning = { kind: string; severity: "info" | "warning"; message: string };
export type DocMatch = { page: number; snippet: string; url: string; score?: number };

export type DocumentItem = {
  id: string;
  filename: string;
  title: string | null;
  category: string | null;
  category_label: string | null;
  media_type: string;
  file_type: string;
  size_bytes: number;
  document_date: string | null;
  author: string | null;
  summary: string | null;
  page_count: number | null;
  is_scanned: boolean;
  status: "uploaded" | "processing" | "processed" | "failed";
  error: string | null;
  extraction_provider: string | null;
  extraction_label: string | null;
  batch_id: string | null;
  uploaded_at: string;
  processed_at: string | null;
  fact_count: number;
  warnings: DocWarning[];
  url: string;
  file_url: string;
  matches?: DocMatch[];
};

export type DocFact = {
  citation_id: string;
  page: number | null;
  quote: string;
  verified: boolean;
  url: string;
  type: string;
  type_label: string;
  id: string;
  text: string;
  record_status: RecordStatus;
  link: string;
};

export type DocDiscrepancy = { id: string; entity_type: string; field: string | null; description: string; severity: "safety_critical" | "important" | "minor"; values: { value: string; source?: string }[] };

export type DocumentDetail = DocumentItem & {
  patient_id: string;
  pages: { page_number: number; text_source: TextSource; has_text: boolean }[];
  facts: DocFact[];
  discrepancies: DocDiscrepancy[];
  processing_log: { at: string; step: string; [k: string]: unknown }[];
};

export type TextSource = "pdf_text" | "ocr_model" | "ocr_fixture" | "docx" | "plain" | "none";
export type PageText = { document_id: string; page_number: number; page_count: number | null; text: string; text_source: TextSource; url: string };

export type UploadedFile = { id: string | null; filename: string; status: "uploaded" | "duplicate" | "rejected"; duplicate_of?: string | null; error?: string };
export type UploadResult = { batch_id: string | null; documents: UploadedFile[] };

export type BatchItem = {
  filename: string;
  document_id: string | null;
  status: "uploaded" | "processing" | "processed" | "failed" | "duplicate" | "rejected" | "deleted";
  duplicate_of: string | null;
  error: string | null;
  category: string | null;
  category_label: string | null;
  title: string | null;
  document_date: string | null;
  is_scanned: boolean;
  extraction_provider: string | null;
  warnings: DocWarning[];
  url: string | null;
};
export type BatchStatus = {
  batch_id: string;
  status: "processing" | "complete";
  totals: { files: number; processed: number; failed: number; processing: number; duplicates: number; rejected: number };
  items: BatchItem[];
  onboarding_status: string;
  extracted?: Record<string, number>;
  discrepancies?: { id: string; entity_type: string; field: string | null; description: string; severity: DocDiscrepancy["severity"] }[];
  schedule?: { status: string; schedule?: { created: number | null; conflicts: number | null; start_date: string; days: number }; reason?: string; error?: string } | null;
};

export const CATEGORY_OPTIONS: { id: string; label: string }[] = [
  ["discharge_summary", "Discharge summary"],
  ["home_health_certification", "Home health certification"],
  ["appointment_notice", "Appointment notice"],
  ["medication_list", "Medication list"],
  ["medication_administration_record", "Medication administration record"],
  ["pharmacy_label", "Pharmacy label"],
  ["physical_therapy_plan", "Physical therapy plan"],
  ["nutrition_plan", "Nutrition plan"],
  ["home_safety_assessment", "Home safety assessment"],
  ["intake_form", "Intake form"],
  ["needs_assessment", "Needs assessment"],
  ["functional_assessment", "Functional assessment"],
  ["emergency_information", "Emergency information"],
  ["plan_of_care", "Plan of care"],
  ["assignment_sheet", "Assignment sheet"],
  ["preferences_profile", "Preferences profile"],
  ["care_plan_general", "Care plan"],
  ["service_agreement", "Service agreement"],
  ["consent_form", "Consent form"],
  ["advance_directive", "Advance directive"],
  ["shift_notes", "Shift notes"],
  ["care_log", "Care log"],
  ["incident_report", "Incident report"],
  ["progress_note", "Progress note"],
  ["other", "Other"],
].map(([id, label]) => ({ id, label }));

/** What each structured table is called in the results summary. */
export const FACT_TABLE_LABELS: Record<string, string> = {
  medications: "Medications",
  allergies: "Allergies",
  allergy_statements: "Allergy statements",
  dietary_restrictions: "Dietary restrictions",
  preferences: "Preferences and routines",
  conditions: "Conditions",
  medical_history: "Medical history",
  providers: "Providers",
  emergency_contacts: "Emergency contacts",
  pt_plans: "Therapy plan",
  pt_exercises: "Exercises",
  appointments: "Appointments",
  care_goals: "Care goals",
  safety_precautions: "Safety precautions",
  functional_status: "Functional status",
  care_requirements: "Recurring care tasks",
  caregiver_availability: "Caregiver schedule",
  patient_profile: "Profile details",
};

export const TEXT_SOURCE_LABEL: Record<TextSource, string> = {
  pdf_text: "Text layer of the PDF",
  ocr_model: "Read by AI (OCR)",
  ocr_fixture: "Transcription supplied with the synthetic fixture (no model)",
  docx: "Text of the Word file",
  plain: "Plain text",
  none: "No readable text",
};

export const ACCEPT = ".pdf,.docx,.png,.jpg,.jpeg,.webp,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/png,image/jpeg,image/webp,text/plain";
export const MAX_FILE_MB = 40;
const ALLOWED_EXT = new Set(["pdf", "docx", "png", "jpg", "jpeg", "webp", "txt"]);

export function clientCheck(file: File): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!ALLOWED_EXT.has(ext)) return "Unsupported type. Use PDF, Word (.docx), PNG, JPG, WEBP or plain text.";
  if (file.size > MAX_FILE_MB * 1024 * 1024) return `Larger than ${MAX_FILE_MB} MB.`;
  if (file.size === 0) return "The file is empty.";
  return null;
}

export const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export function fmtDate(d: string | null | undefined) {
  if (!d) return "Not stated";
  const date = new Date(d.length === 10 ? `${d}T12:00:00` : d);
  return Number.isNaN(date.getTime()) ? d : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/**
 * Upload with progress (fetch cannot report upload progress). Resolves with the server's batch result.
 * onProgress receives bytes sent and total bytes of the request.
 */
export function uploadDocuments(patientId: string, files: File[], onProgress: (loaded: number, total: number) => void): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    for (const f of files) fd.append("files", f, f.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/patients/${patientId}/documents`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("x-requested-with", "caregiver-app");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded, e.total);
    xhr.onload = () => {
      let body: any = null;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        body = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as UploadResult);
      else reject(new ApiError(xhr.status, body?.error?.code ?? "upload_failed", body?.error?.message ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "The upload failed. Check your connection and try again."));
    xhr.send(fd);
  });
}
