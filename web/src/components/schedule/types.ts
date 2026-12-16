// Shapes returned by the scheduling tools (server/scheduling/views.js, server/tools/scheduling.js).
import type { Citation } from "../../lib/api";

export type Category =
  | "medication"
  | "therapy"
  | "appointment"
  | "meal"
  | "personal_care"
  | "household"
  | "errand"
  | "monitoring"
  | "recreation"
  | "companionship"
  | "break"
  | "other";

export type TaskStatus = "scheduled" | "completed" | "missed" | "skipped" | "cancelled" | "carried_forward" | "blocked";
export type ConstraintType = "hard" | "soft" | "flexible" | "as_needed";
export type MedicationRole = "reminder" | "assist" | "administer";

export type Violation = {
  code: string;
  severity: "error" | "warning";
  message: string;
  task_ids?: string[];
  task_keys?: string[];
  details?: Record<string, unknown>;
};

export type TaskWarning = { code: string; message: string; related_task_id?: string; affected_task_ids?: string[] };

export type Dependency = { kind: "anchor"; requirement_id: string; occurrence_key?: string; anchor?: string; mode: "offset" | "within" | "before" | "after"; offset_minutes: number; basis?: string };

export type ScheduleTask = {
  id: string;
  title: string;
  category: Category;
  category_label: string;
  color?: string;
  start_at: string;
  end_at: string;
  actual_end: string | null;
  duration_minutes: number;
  duration_source: "documented" | "estimated" | "caregiver" | null;
  status: TaskStatus;
  status_reason: string | null;
  constraint_type: ConstraintType;
  constraint_basis: string | null;
  priority: number;
  requires_attention: boolean;
  can_reschedule: boolean;
  can_skip: boolean;
  locked: boolean;
  edited: boolean;
  clinical: boolean;
  medication: boolean;
  medication_id: string | null;
  medication_report?: { status: string; label: string; reporter: string | null; recorded_at: string };
  draggable: boolean;
  resizable: boolean;
  overdue: boolean;
  preferred_start: string | null;
  preferred_end: string | null;
  earliest_start: string | null;
  latest_end: string | null;
  deadline_at: string | null;
  deadline_tight: boolean;
  fixed_start: string | null;
  dependencies: Dependency[];
  linked_table: string | null;
  linked_id: string | null;
  requirement_id: string | null;
  occurrence_key: string | null;
  origin: string;
  description: string | null;
  instructions: string | null;
  notes: string | null;
  warnings: TaskWarning[];
  conflicts: { code: string; severity: "error" | "warning"; message: string }[];
  meal_plan: { id: string; title: string; notes: string | null }[];
  citations: Citation[];
  version: number;
  completed_at: string | null;
  carried_from_task_id: string | null;
  timing_note: string | null;
};

export type AvailabilityInterval = { kind: "duty" | "break" | "sleep" | "off"; start: string; end: string; assumed?: boolean; source?: string | null; hard?: boolean };

/** First name plus the role the server holds for this person on the child (role_label null if no longer a member). */
export type ProposalRequester = { name: string; role: string | null; role_label: string | null };

export type Proposal = {
  id: string;
  status: "pending" | "applied" | "rejected" | "expired" | "superseded";
  created_by: string;
  /** The person whose request this was, with their role on this child (null for system proposals). */
  requested_by?: ProposalRequester | null;
  reason: string | null;
  created_at: string;
  decided_at?: string | null;
  operations: { op: string; task_id?: string; start_at?: string; duration_minutes?: number; title?: string }[];
  summary: string[];
  validation: { ok: boolean; blocking: Violation[]; warnings: Violation[]; routine_non_clinical: boolean; requires_caregiver_approval: boolean };
  notes: { task_id?: string; kind: string; message: string }[];
};

export type ScheduleWarning = { code: string; message: string; requirement_id?: string; title?: string; category?: string; citations?: Citation[]; task_ids?: string[] };

export type ScheduleView = {
  range: { start: string; end: string };
  now: string;
  medication_role: MedicationRole;
  tasks: ScheduleTask[];
  conflicts: Violation[];
  warnings: ScheduleWarning[];
  availability: AvailabilityInterval[];
  pending_proposals: Proposal[];
  recent_changes?: Proposal[];
  as_needed: { requirement_id: string; title: string; category: string; instructions: string | null; constraint_basis: string | null }[];
};

export type Notice = {
  tone: "danger" | "warn" | "ok" | "info";
  title: string;
  items?: string[];
  action?: { label: string; run: () => void };
  secondary?: { label: string; run: () => void };
};
