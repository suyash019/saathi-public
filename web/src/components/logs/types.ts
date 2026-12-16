export type LogCategory =
  | "preference_change"
  | "patient_request"
  | "conversation"
  | "household"
  | "scheduling_consideration"
  | "general_note"
  | "incident"
  | "health_observation";

export const CATEGORY_LABELS: Record<LogCategory, string> = {
  preference_change: "Preference change",
  patient_request: "Request",
  conversation: "Conversation",
  household: "Household",
  scheduling_consideration: "Scheduling",
  general_note: "General note",
  incident: "Incident",
  health_observation: "Health observation",
};

export type LogExtraction = {
  id: string;
  target_table: string;
  target_id: string | null;
  action: "created" | "updated" | "flagged" | "proposed" | "none";
  label: string | null;
  details: Record<string, unknown> | null;
};

export type LogEntry = {
  id: string;
  created_at: string;
  local_datetime: string;
  raw_text: string;
  input_mode: "text" | "voice";
  category: LogCategory | null;
  status: "recorded" | "processed" | "needs_review" | "failed";
  summary: string | null;
  classified_by: "model" | "rules" | null;
  model_note: string | null;
  extractions: LogExtraction[];
  incident_report_id: string | null;
};

export type CreateLogResult = {
  log: LogEntry;
  category?: LogCategory;
  classified_by?: "model" | "rules";
  model_note?: string | null;
  actions: LogExtraction[];
  incident_report_id?: string | null;
  processing_error?: string;
  /** Present when the entry describes an emergency happening now: plain-text "call 911" guidance. */
  emergency?: { kind: string; label: string; message: string };
};

export const INCIDENT_TYPES = ["fall", "injury", "medication_error", "behavior", "wandering", "choking", "skin", "property", "other"] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];

export type Incident = {
  id: string;
  occurred_at: string;
  type: IncidentType;
  location: string | null;
  description: string;
  actions_taken: string | null;
  injuries: string | null;
  notified: { who: string; method?: string; at?: string }[];
  source_log_id: string | null;
  status: "draft" | "final";
  created_at: string;
  updated_at: string;
  print_url: string;
};

export const humanize = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** "2026-11-27T14:05" -> "Fri 27 Nov, 14:05" (local wall clock, no timezone conversion). */
export function formatLocal(local: string): string {
  if (!local) return "";
  const d = new Date(`${local.slice(0, 10)}T12:00:00Z`);
  const day = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return local.length > 10 ? `${day}, ${local.slice(11, 16)}` : day;
}
