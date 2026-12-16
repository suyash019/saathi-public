// Test and debug endpoints (send a test push or email) are off unless SAATHI_DEBUG_ENDPOINTS=1, and then
// only a parent may use them. Off, they answer 404 as if they didn't exist.
import { AppError } from "./util.js";

export const debugEndpointsOn = () => process.env.SAATHI_DEBUG_ENDPOINTS === "1";

/** Throws unless debug endpoints are on and the caller is a parent (of this child, or of any child). */
export function requireDebugParent(db, caregiverId, patientId = null) {
  if (!debugEndpointsOn()) throw new AppError(404, "not_found", "Not found");
  const row = patientId
    ? db.prepare("SELECT role FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId)
    : db.prepare("SELECT role FROM caregiver_patients WHERE caregiver_id = ? AND role = 'parent' LIMIT 1").get(caregiverId);
  if (row?.role !== "parent") throw new AppError(403, "parent_only", "Only a parent can use test tools.");
}
