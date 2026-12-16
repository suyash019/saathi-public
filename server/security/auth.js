// Passwords (scrypt), opaque session tokens (only their hash is stored),
// patient access checks, and AES-256-GCM encryption for files at rest.
import { scryptSync, randomBytes, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from "node:crypto";
import { config } from "../config.js";
import { newId, nowIso, forbidden, notFound, AppError } from "../lib/util.js";
import { plain } from "../db/connection.js";

// ---------------------------------------------------------------- passwords
export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString("base64")}$${hash.toString("base64")}`;
}
// Accounts created through Google sign-in have no password. This value never verifies.
export const NO_PASSWORD = "oauth-only$no-password";
export function verifyPassword(password, stored) {
  const [alg, N, r, p, salt, hash] = String(stored).split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = scryptSync(password, Buffer.from(salt, "base64"), expected.length, { N: +N, r: +r, p: +p });
  return timingSafeEqual(expected, actual);
}

// ---------------------------------------------------------------- sessions
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export const AUTH_METHODS = ["password", "google", "google_mock"];

/**
 * Start a session. `method` records how the person signed in ('password' | 'google' | 'google_mock');
 * Google sessions also record the identity used. Disabled accounts never get a session.
 */
export function createSession(db, caregiverId, { method = "password", identityId = null } = {}) {
  if (!AUTH_METHODS.includes(method)) throw new Error(`Unknown sign-in method: ${method}`);
  if (method !== "password" && !identityId) throw new Error("A Google session needs its identity");
  const cg = db.prepare("SELECT disabled_at FROM caregivers WHERE id = ?").get(caregiverId);
  if (!cg || cg.disabled_at) throw new AppError(403, "account_disabled", DISABLED_MESSAGE);
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expires = new Date(now.getTime() + config.sessionTtlHours * 3600_000);
  db.prepare(
    "INSERT INTO sessions(id, caregiver_id, created_at, expires_at, last_seen_at, auth_method, auth_identity_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(sha256(token), caregiverId, now.toISOString(), expires.toISOString(), now.toISOString(), method, method === "password" ? null : identityId);
  return { token, expiresAt: expires.toISOString() };
}

export const DISABLED_MESSAGE = "This account has been disabled. Contact the Saathi team if you think this is a mistake.";

export function readSession(db, token) {
  if (!token) return null;
  const row = plain(
    db
      .prepare(
        `SELECT s.id, s.caregiver_id, s.active_patient_id, s.created_at, s.expires_at, s.auth_method, s.auth_identity_id,
                c.email, c.name, c.timezone, c.phone, c.disabled_at
         FROM sessions s JOIN caregivers c ON c.id = s.caregiver_id WHERE s.id = ?`,
      )
      .get(sha256(token)),
  );
  if (!row) return null;
  // Expired, or the account was disabled: the session is gone.
  if (row.expires_at < nowIso() || row.disabled_at) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(row.id);
    return null;
  }
  delete row.disabled_at;
  db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(nowIso(), row.id);
  return row;
}

export function destroySession(db, token) {
  if (token) db.prepare("DELETE FROM sessions WHERE id = ?").run(sha256(token));
}

export function setActivePatient(db, token, patientId) {
  db.prepare("UPDATE sessions SET active_patient_id = ? WHERE id = ?").run(patientId, sha256(token));
}

// ---------------------------------------------------------------- caregivers
export function createCaregiver(db, { email, name, password, phone = null, timezone = config.defaultTimezone }) {
  const id = newId();
  db.prepare(
    "INSERT INTO caregivers(id, email, name, password_hash, phone, timezone, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(id, email, name, password == null ? NO_PASSWORD : hashPassword(password), phone, timezone, nowIso());
  return id;
}

export function authenticate(db, email, password) {
  const row = plain(db.prepare("SELECT id, password_hash, disabled_at FROM caregivers WHERE email = ?").get(email));
  if (!row) {
    hashPassword(password); // equalize timing
    return null;
  }
  if (!verifyPassword(password, row.password_hash)) return null;
  // Said only after a correct password, so it reveals nothing to someone guessing.
  if (row.disabled_at) throw new AppError(403, "account_disabled", DISABLED_MESSAGE);
  return row.id;
}

// ---------------------------------------------------------------- patient access
/** Throws unless the caregiver is linked to the patient. Returns the patient row. */
export function assertPatientAccess(db, caregiverId, patientId) {
  if (!caregiverId) throw forbidden("Not signed in");
  if (!patientId) throw notFound("Patient not found");
  const row = plain(
    db
      .prepare(
        `SELECT p.*, cp.medication_role, cp.role AS care_role, cp.relationship AS care_relationship,
                cp.permissions_json AS care_permissions_json, cp.access_expires_at FROM patients p
         JOIN caregiver_patients cp ON cp.patient_id = p.id
         WHERE p.id = ? AND cp.caregiver_id = ? AND p.archived_at IS NULL
           AND (cp.access_expires_at IS NULL OR cp.access_expires_at > ?)`,
      )
      .get(patientId, caregiverId, nowIso()),
  );
  // Same error whether the patient does not exist, belongs to someone else, or access has expired.
  if (!row) throw notFound("Patient not found");
  return row;
}

export function listCaregiverPatientIds(db, caregiverId) {
  return db
    .prepare(
      `SELECT p.id FROM patients p JOIN caregiver_patients cp ON cp.patient_id = p.id
       WHERE cp.caregiver_id = ? AND p.archived_at IS NULL AND (cp.access_expires_at IS NULL OR cp.access_expires_at > ?)`,
    )
    .all(caregiverId, nowIso())
    .map((r) => r.id);
}

// ---------------------------------------------------------------- encryption at rest
const key = () => {
  const k = Buffer.from(config.dataEncryptionKey, "base64");
  if (k.length !== 32) throw new Error("DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
  return k;
};
/** AES-256-GCM. Output = 'CGV1' magic + 12-byte IV + 16-byte tag + ciphertext. */
export function encryptBuffer(plainBuf) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  return Buffer.concat([Buffer.from("CGV1"), iv, cipher.getAuthTag(), ct]);
}
export function decryptBuffer(buf) {
  if (buf.subarray(0, 4).toString() !== "CGV1") throw new Error("Not an encrypted payload");
  const iv = buf.subarray(4, 16);
  const tag = buf.subarray(16, 32);
  const decipher = createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(32)), decipher.final()]);
}
export const encryptString = (s) => encryptBuffer(Buffer.from(s, "utf8")).toString("base64");
export const decryptString = (s) => decryptBuffer(Buffer.from(s, "base64")).toString("utf8");
