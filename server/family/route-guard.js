// Route-level family permissions for patient data served outside the tool registry (document files and
// pages, uploads, printable reports, the offline bundle). Registered once in app.js as a preHandler, so
// the route modules themselves need no changes. A person with no (or expired) access falls through to
// the route's own assertPatientAccess, which answers 404 exactly as before.
import { AppError } from "../lib/util.js";
import { membershipRow, isExpired, permissionsForRow, permissionDeniedMessage } from "./permissions.js";

/** [method, route pattern, permission, where the patient id comes from] */
export const ROUTE_PERMISSIONS = [
  ["POST", "/api/patients/:patientId/documents", "documents.upload", "patient"],
  ["GET", "/api/patients/:patientId/documents", "medical.read", "patient"],
  ["GET", "/api/patients/:patientId/documents/batches/:batchId", "medical.read", "patient"],
  ["GET", "/api/documents/:documentId", "medical.read", "document"],
  ["GET", "/api/documents/:documentId/file", "medical.read", "document"],
  ["GET", "/api/documents/:documentId/pages/:n", "medical.read", "document"],
  ["POST", "/api/documents/:documentId/reprocess", "documents.upload", "document"],
  ["DELETE", "/api/documents/:documentId", "medical.write", "document"],
  ["GET", "/api/patients/:patientId/offline-bundle", "medical.read", "patient"],
  ["GET", "/api/patients/:patientId/reports/:reportId", "medical.read", "patient"],
  ["GET", "/api/patients/:patientId/incident-reports/:incidentId/print", "medical.read", "patient"],
];

const INDEX = new Map(ROUTE_PERMISSIONS.map(([m, url, perm, from]) => [`${m} ${url}`, { perm, from }]));

export function familyRouteGuard(db) {
  return async function guard(req) {
    const rule = INDEX.get(`${req.method} ${req.routeOptions?.url}`);
    if (!rule || !req.session) return;
    const patientId =
      rule.from === "patient"
        ? req.params?.patientId
        : db.prepare("SELECT patient_id FROM documents WHERE id = ?").get(String(req.params?.documentId ?? ""))?.patient_id;
    if (!patientId) return; // the route answers 404
    const row = membershipRow(db, req.session.caregiver_id, patientId);
    if (!row || isExpired(row)) return; // the route's own access check answers 404
    if (!permissionsForRow(row).includes(rule.perm)) throw new AppError(403, "permission_denied", permissionDeniedMessage(rule.perm), { permission: rule.perm });
  };
}
