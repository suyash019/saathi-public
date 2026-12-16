// Family roles and privileges. Deterministic code decides what each member of a child's circle may do;
// agents acting for a person inherit exactly that person's permissions (ctx.caregiverId).
//
// A membership (caregiver_patients row) has a role preset. permissions_json, when set, replaces the
// preset entirely. access_expires_at in the past means no access at all (see security/auth.js).
import { plain } from "../db/connection.js";
import { nowIso, parseJson } from "../lib/util.js";

export const PERMISSIONS = [
  "schedule.read",
  "schedule.write",
  "schedule.propose",
  "schedule.routine",
  "schedule.approve",
  "tasks.complete",
  "medical.read",
  "medical.write",
  "documents.upload",
  "notes.write",
  "members.manage",
];

/** Plain-language descriptions, shown to the member ("You can ..."). */
export const PERMISSION_LABELS = {
  "schedule.read": "See the schedule",
  "schedule.write": "Edit the schedule",
  "schedule.propose": "Suggest schedule changes for a parent to approve",
  "schedule.routine": "Manage routine activities during visits",
  "schedule.approve": "Approve or turn down suggested schedule changes, and skip or resize clinical and fixed-time tasks",
  "tasks.complete": "Tick off tasks and record doses",
  "medical.read": "See medications, allergies, medical details and documents",
  "medical.write": "Change medical records",
  "documents.upload": "Upload documents",
  "notes.write": "Write notes and updates",
  "members.manage": "Invite people and change who can do what",
};

// The caregiver on shift suggests changes; a parent (schedule.approve) decides. Routine changes require a separate saved grant.
const CARE = ["schedule.read", "schedule.propose", "tasks.complete", "medical.read", "notes.write"];

/** Role presets. primary_caregiver / backup_caregiver are legacy names for a parent (migration
 *  750_parent_only converts stored rows); they stay as parent aliases so old data never loses access. */
export const ROLE_PRESETS = {
  parent: [...PERMISSIONS],
  family_caregiver: CARE,
  babysitter: CARE,
  relative: ["schedule.read"],
  primary_caregiver: [...PERMISSIONS],
  backup_caregiver: [...PERMISSIONS],
};

export const ROLE_ALIASES = { grandparent: "family_caregiver", caregiver: "babysitter", viewer: "relative", sibling: "relative" };

/** Roles a parent can give through the members screen or an invite. */
export const ASSIGNABLE_ROLES = ["parent", "family_caregiver", "babysitter", "relative"];

export const ROLE_LABELS = {
  parent: "Parent",
  family_caregiver: "Family caregiver",
  babysitter: "Babysitter",
  relative: "Family, view only",
  primary_caregiver: "Parent",
  backup_caregiver: "Parent",
};

export const canonicalRole = (role) => {
  const r = String(role ?? "").trim().toLowerCase();
  return ROLE_ALIASES[r] ?? r;
};

/** Writing implies reading, and changing the schedule implies being able to suggest a change. */
const IMPLIES = { "schedule.routine": ["schedule.read", "schedule.propose"], "schedule.write": ["schedule.read", "schedule.propose"], "schedule.propose": ["schedule.read"], "medical.write": ["medical.read"] };

export function normalizePermissions(list) {
  const set = new Set();
  for (const p of list ?? []) {
    if (!PERMISSIONS.includes(p)) continue;
    set.add(p);
    for (const q of IMPLIES[p] ?? []) set.add(q);
  }
  return PERMISSIONS.filter((p) => set.has(p));
}

/** Effective permissions for a membership row ({ role, permissions_json }). Unknown roles get view-only. */
export function permissionsForRow(row) {
  if (!row) return [];
  const override = parseJson(row.permissions_json, null);
  // A parent always decides on schedule changes, even with a saved list from before schedule.approve existed.
  if (Array.isArray(override)) return normalizePermissions(canonicalRole(row.role) === "parent" ? [...override, "schedule.approve"] : override);
  return normalizePermissions(ROLE_PRESETS[canonicalRole(row.role)] ?? ROLE_PRESETS.relative);
}

export const isExpired = (row, now = nowIso()) => Boolean(row?.access_expires_at && row.access_expires_at <= now);

export function membershipRow(db, caregiverId, patientId) {
  if (!caregiverId || !patientId) return null;
  return plain(db.prepare("SELECT * FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId));
}

/** Effective permissions of a caregiver for a child ([] when not a member or access expired). */
export function permissionsFor(db, caregiverId, patientId) {
  const row = membershipRow(db, caregiverId, patientId);
  if (!row || isExpired(row)) return [];
  return permissionsForRow(row);
}

export function can(db, caregiverId, patientId, permission) {
  return permissionsFor(db, caregiverId, patientId).includes(permission);
}

// ---------------------------------------------------------------- tools
// Central tool -> permission mapping, so tool modules need no edits. A tool's own `permission` field
// (defineTool) wins. Unmapped tools keep the old behaviour (patient access only).
export const TOOL_PERMISSIONS = {
  // schedule reads
  get_schedule: "schedule.read",
  get_recurring_care_requirements: "schedule.read",
  get_scheduling_constraints: "schedule.read",
  get_caregiver_availability: "schedule.read",
  find_available_time_slots: "schedule.read",
  detect_schedule_conflicts: "schedule.read",
  get_schedule_summary: "schedule.read",
  get_shift: "schedule.read",
  get_shift_summary: "schedule.read",
  get_overdue_tasks: "schedule.read",
  find_alternatives: "schedule.read",
  get_meal_plan: "schedule.read",
  get_grocery_list: "schedule.read",
  // schedule writes
  create_task: "schedule.write",
  update_task: "schedule.write",
  carry_forward_task: "schedule.write",
  // approving is a parent's decision; anyone who can suggest may withdraw their own suggestion
  // (operations.js checks who made it).
  apply_schedule_proposal: "schedule.approve",
  reject_schedule_proposal: "schedule.propose",
  generate_weekly_schedule: "schedule.write",
  generate_meal_plan: "schedule.write",
  replace_meals: "schedule.write",
  make_meal_quicker: "schedule.write",
  update_meal_plan_item: "schedule.write",
  generate_grocery_list: "schedule.write",
  // proposals (nothing changes until someone with schedule.approve approves)
  propose_schedule_changes: "schedule.propose",
  choose_alternative: "schedule.propose",
  handle_task_overrun: "schedule.propose",
  plan_after_delay: "schedule.propose",
  // doing the day's tasks
  complete_task: "tasks.complete",
  uncomplete_task: "tasks.complete",
  mark_task_missed: "tasks.complete",
  skip_task: "schedule.propose",
  record_medication_status: "tasks.complete",
  record_prn_dose: "tasks.complete",
  update_grocery_item: "tasks.complete",
  // medical and document reads
  get_patient_profile: "medical.read",
  get_patient_allergies: "medical.read",
  get_dietary_restrictions: "medical.read",
  get_patient_preferences: "medical.read",
  get_emergency_contacts: "medical.read",
  get_healthcare_providers: "medical.read",
  get_medical_summary: "medical.read",
  get_open_discrepancies: "medical.read",
  get_patient_overview: "medical.read",
  get_active_medications: "medical.read",
  get_medication_schedule: "medical.read",
  get_medication_instructions: "medical.read",
  get_prn_status: "medical.read",
  get_remaining_medication_quantity: "medical.read",
  calculate_refill_requirement: "medical.read",
  list_discontinued_medications: "medical.read",
  get_medication_history: "medical.read",
  get_prescribed_exercises: "medical.read",
  get_exercise_instructions: "medical.read",
  get_exercise_frequency: "medical.read",
  search_exercise_tutorials: "medical.read",
  check_meal_compatibility: "medical.read",
  get_meal_check_history: "medical.read",
  suggest_ingredient_substitutions: "medical.read",
  list_documents: "medical.read",
  get_document_summary: "medical.read",
  get_source_document: "medical.read",
  search_patient_documents: "medical.read",
  get_ingestion_status: "medical.read",
  retrieve_caregiver_logs: "medical.read",
  get_incident_reports: "medical.read",
  list_profile_proposals: "medical.read",
  generate_patient_report: "medical.read",
  // Briefings list medicines, doses, refills, appointments and discrepancies (red-team finding 5).
  generate_daily_briefing: "medical.read",
  // record writes
  resolve_discrepancy: "medical.write",
  record_inventory_count: "medical.write",
  // notes and logs
  create_caregiver_log: "notes.write",
  create_incident_report: "notes.write",
  update_incident_report: "notes.write",
  finalize_incident_report: "notes.write",
  // Approving a helper's suggested profile change is a record write (parents only); the tool also keeps
  // its own parent-only check (parent_review_required).
  decide_profile_proposal: "medical.write",
};

/** The permission a tool needs, or null (old behaviour). */
export const toolPermission = (def) => def?.permission ?? TOOL_PERMISSIONS[def?.name] ?? null;

export function permissionDeniedMessage(permission) {
  const what = PERMISSION_LABELS[permission]?.toLowerCase() ?? permission;
  return `Your role doesn't include this (${what}). Ask a parent if you need it.`;
}

/** A short summary used by the web app. */
export function describeMembership(row) {
  const role = canonicalRole(row?.role);
  const permissions = permissionsForRow(row);
  return {
    role,
    role_label: ROLE_LABELS[role] ?? role,
    relationship: row?.relationship ?? null,
    access_expires_at: row?.access_expires_at ?? null,
    permissions,
    can: permissions.map((p) => PERMISSION_LABELS[p]),
  };
}
