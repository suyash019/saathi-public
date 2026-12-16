// App-level administration: who is an admin, and what an admin may do.
//
// Who is an admin is computed on every request, never stored or taken from the client. All must hold:
//   1. live Google sign-in is configured on this server (GOOGLE_OAUTH_CLIENT_ID/SECRET);
//   2. the session was created by the live Google flow (sessions.auth_method = 'google'), not by a
//      password or the development test-account form ('google_mock'), and is younger than
//      ADMIN_SESSION_MAX_HOURS;
//   3. that session's identity is a provider 'google' identity of the same caregiver, whose email equals
//      the caregiver's email (case-insensitive) and was verified by Google at sign-in;
//   4. that email is listed in ADMIN_EMAILS;
//   5. the account is not disabled.
//
// What an admin may do: list accounts, disable / re-enable accounts (never their own or another admin's),
// change or remove memberships with the same last-parent protection as parents have, revoke invites, and
// read the admin audit trail. Admin is NOT a medical role: children's records, documents and tools stay
// governed by family membership (assertPatientAccess / permissions.js). Nothing here reads medical data.
import { config } from "../config.js";
import { plain, plainAll, transaction } from "../db/connection.js";
import { AppError, conflict, newId, notFound, nowIso, toJson } from "../lib/util.js";
import { NO_PASSWORD } from "../security/auth.js";
import { applyMemberRemoval, applyMemberUpdate, inviteStatus } from "../family/members.js";
import { describeMembership, isExpired } from "../family/permissions.js";

const lower = (s) => String(s ?? "").trim().toLowerCase();

/** Is this email listed in ADMIN_EMAILS? (case-insensitive; empty list = nobody) */
export function isAdminEmail(email) {
  const list = Array.isArray(config.adminEmails) ? config.adminEmails : [];
  const e = lower(email);
  return Boolean(e) && list.some((a) => lower(a) === e);
}

const liveGoogleConfigured = () => Boolean(config.google?.oauthClientId && config.google?.oauthClientSecret);

/** Admin check for a session from readSession(). Returns a boolean; never throws. */
export function isAdmin(db, session) {
  try {
    if (!session?.caregiver_id || session.auth_method !== "google" || !session.auth_identity_id) return false;
    if (!liveGoogleConfigured()) return false;
    const maxHours = Number(config.adminSessionMaxHours);
    if (!Number.isFinite(maxHours) || maxHours <= 0) return false;
    const created = Date.parse(session.created_at);
    if (!Number.isFinite(created) || Date.now() - created > maxHours * 3600_000) return false;
    // Fresh from the database: never trust anything cached on the request for these facts.
    const row = db
      .prepare(
        `SELECT c.email AS caregiver_email, c.disabled_at, i.email AS identity_email, i.email_verified_at
         FROM caregivers c JOIN oauth_identities i ON i.caregiver_id = c.id
         WHERE c.id = ? AND i.id = ? AND i.provider = 'google'`,
      )
      .get(session.caregiver_id, session.auth_identity_id);
    if (!row || row.disabled_at || !row.email_verified_at) return false;
    if (lower(row.caregiver_email) !== lower(row.identity_email)) return false;
    return isAdminEmail(row.caregiver_email);
  } catch {
    return false;
  }
}

function adminAudit(db, adminId, action, { patientId = null, targetTable = null, targetId = null, details = {} } = {}) {
  db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, target_table, target_id, details_json, created_at) VALUES (?,?,?,'admin',?,?,?,?,?)").run(
    newId(), adminId, patientId, action, targetTable, targetId, toJson(details), nowIso(),
  );
}

// ---------------------------------------------------------------- accounts
export function listUsers(db, { adminId, q = "" }) {
  const now = nowIso();
  const needle = lower(q);
  const users = plainAll(
    db
      .prepare(
        `SELECT c.id, c.name, c.email, c.created_at, c.password_hash, c.disabled_at, c.disabled_reason, c.disabled_by,
                d.name AS disabled_by_name,
                (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.caregiver_id = c.id) AS session_seen,
                (SELECT MAX(i.last_login_at) FROM oauth_identities i WHERE i.caregiver_id = c.id) AS oauth_seen
         FROM caregivers c LEFT JOIN caregivers d ON d.id = c.disabled_by
         ORDER BY c.created_at DESC LIMIT 1000`,
      )
      .all(),
  ).filter((u) => !needle || lower(u.name).includes(needle) || lower(u.email).includes(needle));
  const ids = new Set(users.map((u) => u.id));
  const providers = new Map();
  for (const r of plainAll(db.prepare("SELECT caregiver_id, provider FROM oauth_identities").all()))
    if (ids.has(r.caregiver_id)) providers.set(r.caregiver_id, [...new Set([...(providers.get(r.caregiver_id) ?? []), r.provider])]);
  const memberships = new Map();
  for (const r of plainAll(
    db
      .prepare(
        `SELECT cp.caregiver_id, cp.patient_id, cp.role, cp.relationship, cp.permissions_json, cp.access_expires_at, p.display_name
         FROM caregiver_patients cp JOIN patients p ON p.id = cp.patient_id WHERE p.archived_at IS NULL ORDER BY p.display_name`,
      )
      .all(),
  )) {
    if (!ids.has(r.caregiver_id)) continue;
    const m = describeMembership(r);
    const list = memberships.get(r.caregiver_id) ?? [];
    list.push({
      patient_id: r.patient_id,
      child_display_name: r.display_name,
      role: m.role,
      role_label: m.role_label,
      relationship: r.relationship ?? null,
      access_expires_at: r.access_expires_at ?? null,
      expired: isExpired(r, now),
      custom_permissions: r.permissions_json != null,
    });
    memberships.set(r.caregiver_id, list);
  }
  return users.map((u) => {
    const seen = [u.session_seen, u.oauth_seen].filter(Boolean).sort();
    const methods = [];
    if (u.password_hash && u.password_hash !== NO_PASSWORD) methods.push("password");
    for (const p of providers.get(u.id) ?? []) methods.push(p === "google" ? "google" : "google_test");
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      created_at: u.created_at,
      last_seen_at: seen.at(-1) ?? null,
      sign_in_methods: methods,
      disabled: u.disabled_at ? { at: u.disabled_at, reason: u.disabled_reason ?? null, by_name: u.disabled_by_name ?? null } : null,
      is_admin_account: isAdminEmail(u.email),
      is_you: u.id === adminId,
      memberships: memberships.get(u.id) ?? [],
    };
  });
}

function targetUser(db, id) {
  const u = plain(db.prepare("SELECT id, email, name, disabled_at FROM caregivers WHERE id = ?").get(id));
  if (!u) throw notFound("Account not found");
  return u;
}

export function disableUser(db, { adminId, userId, reason }) {
  return transaction(db, () => {
    const u = targetUser(db, userId);
    if (u.id === adminId) throw new AppError(409, "cannot_disable_self", "You can't disable your own account.");
    if (isAdminEmail(u.email)) throw new AppError(409, "cannot_disable_admin", "Admin accounts can't be disabled here. Remove the address from ADMIN_EMAILS first.");
    if (u.disabled_at) throw conflict("This account is already disabled.");
    const at = nowIso();
    db.prepare("UPDATE caregivers SET disabled_at = ?, disabled_by = ?, disabled_reason = ? WHERE id = ?").run(at, adminId, reason, u.id);
    // Signed out everywhere, now.
    const sessions = db.prepare("DELETE FROM sessions WHERE caregiver_id = ?").run(u.id).changes;
    // Invites they handed out can no longer bring anyone in.
    const invites = db.prepare("UPDATE family_invites SET revoked_at = ? WHERE created_by = ? AND revoked_at IS NULL AND uses < max_uses AND expires_at > ?").run(at, u.id, at).changes;
    adminAudit(db, adminId, "admin:user_disabled", { targetTable: "caregivers", targetId: u.id, details: { reason, sessions_ended: Number(sessions), invites_revoked: Number(invites) } });
    return { disabled: true, sessions_ended: Number(sessions), invites_revoked: Number(invites) };
  });
}

export function enableUser(db, { adminId, userId }) {
  return transaction(db, () => {
    const u = targetUser(db, userId);
    if (u.id === adminId) throw new AppError(409, "cannot_change_self", "You can't change your own account here.");
    if (!u.disabled_at) throw conflict("This account isn't disabled.");
    db.prepare("UPDATE caregivers SET disabled_at = NULL, disabled_by = NULL, disabled_reason = NULL WHERE id = ?").run(u.id);
    adminAudit(db, adminId, "admin:user_enabled", { targetTable: "caregivers", targetId: u.id, details: {} });
    return { enabled: true };
  });
}

// ---------------------------------------------------------------- memberships
function assertMembershipTarget(db, adminId, caregiverId, patientId) {
  // An admin can't use the admin role to change their own access to a child (e.g. promote themselves to
  // parent and gain medical access). Their own memberships are managed through the family pages.
  if (caregiverId === adminId) throw new AppError(409, "cannot_change_self", "Change your own access from the child's family page, not here.");
  targetUser(db, caregiverId);
  if (!db.prepare("SELECT 1 FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId)) throw notFound("Membership not found");
}

export function updateMembership(db, { adminId, caregiverId, patientId, patch }) {
  assertMembershipTarget(db, adminId, caregiverId, patientId);
  const row = applyMemberUpdate(db, { actorId: adminId, patientId, memberId: caregiverId, patch, auditActor: "admin", auditAction: "admin:membership_updated" });
  const m = describeMembership(row);
  return { caregiver_id: caregiverId, patient_id: patientId, role: m.role, role_label: m.role_label, relationship: row.relationship ?? null, access_expires_at: row.access_expires_at ?? null, expired: isExpired(row) };
}

export function removeMembership(db, { adminId, caregiverId, patientId }) {
  assertMembershipTarget(db, adminId, caregiverId, patientId);
  applyMemberRemoval(db, { actorId: adminId, patientId, memberId: caregiverId, auditActor: "admin", auditAction: "admin:membership_removed" });
  return { removed: true };
}

// ---------------------------------------------------------------- invites
export function listOutstandingInvites(db) {
  const now = nowIso();
  return plainAll(
    db
      .prepare(
        `SELECT i.id, i.patient_id, i.role, i.relationship, i.expires_at, i.max_uses, i.uses, i.access_hours, i.revoked_at, i.created_at,
                p.display_name AS child_display_name, c.name AS created_by_name, c.email AS created_by_email
         FROM family_invites i JOIN patients p ON p.id = i.patient_id LEFT JOIN caregivers c ON c.id = i.created_by
         WHERE i.revoked_at IS NULL AND i.uses < i.max_uses AND i.expires_at > ? AND p.archived_at IS NULL
         ORDER BY i.created_at DESC LIMIT 500`,
      )
      .all(now),
  ).map((i) => ({ ...i, role_label: describeMembership({ role: i.role }).role_label, status: inviteStatus(i, now) }));
}

export function revokeInviteAsAdmin(db, { adminId, inviteId }) {
  return transaction(db, () => {
    const inv = plain(db.prepare("SELECT id, patient_id, revoked_at FROM family_invites WHERE id = ?").get(inviteId));
    if (!inv) throw notFound("Invite not found");
    if (inv.revoked_at) throw conflict("This invite was already revoked.");
    db.prepare("UPDATE family_invites SET revoked_at = ? WHERE id = ?").run(nowIso(), inv.id);
    adminAudit(db, adminId, "admin:invite_revoked", { patientId: inv.patient_id, targetTable: "family_invites", targetId: inv.id });
    return { revoked: true };
  });
}

// ---------------------------------------------------------------- audit
export function listAdminAudit(db, { limit = 100 } = {}) {
  return plainAll(
    db
      .prepare(
        `SELECT a.id, a.action, a.target_table, a.target_id, a.details_json, a.created_at, a.caregiver_id AS admin_id,
                adm.name AS admin_name, adm.email AS admin_email,
                CASE WHEN a.target_table IN ('caregivers', 'caregiver_patients') THEN tc.name END AS target_name,
                p.display_name AS child_display_name
         FROM audit_log a LEFT JOIN caregivers adm ON adm.id = a.caregiver_id
         LEFT JOIN caregivers tc ON tc.id = a.target_id LEFT JOIN patients p ON p.id = a.patient_id
         WHERE a.actor = 'admin' ORDER BY a.created_at DESC, a.rowid DESC LIMIT ?`,
      )
      .all(limit),
  ).map(({ details_json, ...r }) => ({ ...r, details: details_json ? JSON.parse(details_json) : {} }));
}
