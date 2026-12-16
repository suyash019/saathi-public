// Offline support.
//   GET /api/offline/key                          per-session AES-GCM key for the browser cache
//   GET /api/patients/:patientId/offline-bundle   essentials for working without a connection
// The bundle is access-checked like every patient read. The browser encrypts it with the session
// key (WebCrypto) before storing it in IndexedDB; the key lives only in memory on the client and
// is derived from the server-side session, so after sign-out the cached data cannot be decrypted.
import { createHmac, createHash } from "node:crypto";
import { config } from "../config.js";
import { assertPatientAccess } from "../security/auth.js";
import { plainAll } from "../db/connection.js";
import { addDays, localNow, newId, nowIso, parseJson, toJson } from "../lib/util.js";

const LIVE = "record_status IN ('active','needs_review','conflict')";
export const OFFLINE_DAYS = 7;

/** Essentials for offline use: today + next 7 days of schedule, medications, contacts, exercises, key facts. */
export function buildOfflineBundle(db, patient, { caregiverId, now = new Date() } = {}) {
  const pid = patient.id;
  const tz = patient.timezone || config.defaultTimezone;
  const today = localNow(tz, now).date;
  const end = addDays(today, OFFLINE_DAYS + 1);
  const all = (sql, ...args) => plainAll(db.prepare(sql).all(...args));

  const meds = all(
    `SELECT id, name, generic_name, strength, dose, form, route, frequency_text, sig, purpose, prn, prn_indication, prn_min_interval_hours,
            prn_max_doses_per_day, max_daily_dose, food_instructions, special_instructions, record_status
     FROM medications WHERE patient_id = ? AND ${LIVE} AND discontinued_date IS NULL ORDER BY prn, name`,
    pid,
  );
  const schedules = all(
    `SELECT medication_id, time_of_day, meal_anchor, anchor_offset_minutes, days_of_week_json, start_date, end_date, dose_text, notes
     FROM medication_schedules WHERE patient_id = ? AND documented = 1 ORDER BY time_of_day`,
    pid,
  );
  return {
    version: 1,
    generated_at: now.toISOString(),
    window: { start: today, end: addDays(today, OFFLINE_DAYS), timezone: tz },
    patient: {
      id: pid,
      display_name: patient.display_name,
      preferred_name: patient.preferred_name,
      dob: patient.dob,
      sex: patient.sex,
      pronouns: patient.pronouns,
      language: patient.language,
      phone: patient.phone,
      address: parseJson(patient.address_json),
      living_situation: patient.living_situation,
      code_status: patient.code_status,
      medication_role: patient.medication_role ?? null,
    },
    allergies: all(`SELECT id, substance, category, reaction, severity, record_status FROM allergies WHERE patient_id = ? AND ${LIVE} ORDER BY substance`, pid),
    dietary_restrictions: all(
      `SELECT id, kind, description, limit_value, limit_min, limit_unit, limit_period, record_status FROM dietary_restrictions WHERE patient_id = ? AND ${LIVE} ORDER BY kind`,
      pid,
    ),
    conditions: all(`SELECT id, name, clinical_status, record_status FROM conditions WHERE patient_id = ? AND ${LIVE} ORDER BY name`, pid),
    safety_precautions: all(`SELECT id, precaution, category, details, record_status FROM safety_precautions WHERE patient_id = ? AND ${LIVE}`, pid),
    emergency_contacts: all(
      `SELECT id, name, relationship, phone, alt_phone, email, is_healthcare_proxy, priority, record_status FROM emergency_contacts
       WHERE patient_id = ? AND ${LIVE} ORDER BY COALESCE(priority, 99), name`,
      pid,
    ),
    providers: all(`SELECT id, name, role, organization, phone, record_status FROM providers WHERE patient_id = ? AND ${LIVE} ORDER BY role, name`, pid),
    medications: meds.map((m) => ({
      ...m,
      prn: Boolean(m.prn),
      schedules: schedules
        .filter((s) => s.medication_id === m.id)
        .map(({ medication_id, days_of_week_json, ...s }) => ({ ...s, days_of_week: parseJson(days_of_week_json, null) })),
    })),
    exercises: all(
      `SELECT id, name, description, sets, reps, hold_seconds, duration_minutes, times_per_day, days_per_week, assistance, equipment, precautions, instructions, record_status
       FROM pt_exercises WHERE patient_id = ? AND ${LIVE} ORDER BY name`,
      pid,
    ),
    open_discrepancies: all(
      `SELECT id, entity_type, description, severity FROM discrepancies WHERE patient_id = ? AND status = 'open'
       ORDER BY CASE severity WHEN 'safety_critical' THEN 0 WHEN 'important' THEN 1 ELSE 2 END`,
      pid,
    ),
    schedule: all(
      `SELECT id, category, title, description, start_at, duration_minutes, constraint_type, status, linked_table, linked_id, instructions, version
       FROM tasks WHERE patient_id = ? AND start_at >= ? AND start_at < ? AND status != 'cancelled'
       AND (caregiver_id IS NULL OR caregiver_id = ?) ORDER BY start_at`,
      pid,
      `${today}T00:00`,
      `${end}T00:00`,
      caregiverId ?? null,
    ),
    note: "Saved for offline use. Disputed (conflict) records are not confirmed; check before acting. In an emergency call 911 first.",
  };
}

/** Per-session key: HMAC(session secret, session id). Stable for the session, gone after sign-out. */
export function offlineKeyFor(sessionId) {
  const key = createHmac("sha256", config.sessionSecret).update(`offline-cache-v1:${sessionId}`).digest();
  return { key: key.toString("base64"), key_id: createHash("sha256").update(key).digest("hex").slice(0, 16) };
}

export default async function offlineRoutes(app) {
  const db = app.db;

  app.get("/api/offline/key", async (req, reply) => {
    reply.header("cache-control", "no-store");
    return { ...offlineKeyFor(req.session.id), algorithm: "AES-GCM", caregiver_id: req.session.caregiver_id };
  });

  app.get("/api/patients/:patientId/offline-bundle", async (req, reply) => {
    const patient = assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    reply.header("cache-control", "no-store");
    db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, target_table, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)").run(
      newId(),
      req.session.caregiver_id,
      patient.id,
      "caregiver",
      "offline_bundle_download",
      "patients",
      patient.id,
      toJson({ days: OFFLINE_DAYS }),
      nowIso(),
    );
    return buildOfflineBundle(db, patient, { caregiverId: req.session.caregiver_id });
  });
}
