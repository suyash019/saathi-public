// A child's circle: who can see and do what, and QR hand-off invites.
//
// Rules (deterministic, server-side):
// - Changing anyone's membership or inviting needs members.manage (parents by default).
// - The last person who can manage members can't be removed, demoted, restricted or given an expiry,
//   so a child is never left without a parent. Anyone else may leave.
// - Invite tokens are random, stored only as sha256, expire (default 12 h), are single use by default
//   and can be revoked. The public preview shows first names, the role and the expiry, nothing medical.
import { createHash, randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { config } from "../config.js";
import { plain, plainAll, transaction } from "../db/connection.js";
import { AppError, badRequest, conflict, newId, notFound, nowIso, toJson } from "../lib/util.js";
import { assertPatientAccess } from "../security/auth.js";
import {
  ASSIGNABLE_ROLES,
  PERMISSIONS,
  ROLE_LABELS,
  canonicalRole,
  describeMembership,
  isExpired,
  membershipRow,
  normalizePermissions,
  permissionDeniedMessage,
  permissionsFor,
  permissionsForRow,
} from "./permissions.js";
import { assertNotSharedDemo, isSharedDemoAccount, isSharedDemoEmail, maskEmail } from "./shared-demo.js";

const sha256hex = (s) => createHash("sha256").update(String(s)).digest("hex");
const firstWord = (s) => String(s ?? "").trim().split(/\s+/)[0] || null;
const MEDICATION_ROLE = { parent: "administer" };

function audit(db, caregiverId, patientId, action, details, actor = "caregiver", target = null) {
  db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, target_table, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)").run(
    newId(), caregiverId, patientId, actor, action, target?.table ?? null, target?.id ?? null, toJson(details ?? {}), nowIso(),
  );
}

export function requirePermission(db, caregiverId, patientId, permission) {
  assertPatientAccess(db, caregiverId, patientId);
  if (!permissionsFor(db, caregiverId, patientId).includes(permission)) throw new AppError(403, "permission_denied", permissionDeniedMessage(permission), { permission });
}

/** Members who can manage the circle now (not expired). */
function managers(db, patientId) {
  const now = nowIso();
  return plainAll(db.prepare("SELECT * FROM caregiver_patients WHERE patient_id = ?").all(patientId)).filter((r) => !isExpired(r, now) && permissionsForRow(r).includes("members.manage"));
}

function assertNotLastManager(db, patientId, memberId, after) {
  const ms = managers(db, patientId);
  if (!ms.some((m) => m.caregiver_id === memberId)) return; // not a manager now: nothing to protect
  const stillManager = after && !after.access_expires_at && permissionsForRow(after).includes("members.manage");
  if (stillManager) return;
  if (ms.filter((m) => m.caregiver_id !== memberId).length === 0)
    throw new AppError(409, "last_parent", "A child always needs at least one parent who can manage the family. Add another parent first.");
}

// ---------------------------------------------------------------- children and members
/** Children the caregiver can access, with their own role and permissions for each. */
export function listChildren(db, caregiverId) {
  const now = nowIso();
  return plainAll(
    db
      .prepare(
        `SELECT p.id, p.display_name, p.preferred_name, p.first_name, p.dob, p.avatar_color, p.timezone, cp.role, cp.relationship, cp.permissions_json, cp.access_expires_at,
                (SELECT COUNT(*) FROM caregiver_patients x WHERE x.patient_id = p.id AND (x.access_expires_at IS NULL OR x.access_expires_at > ?)) AS member_count
         FROM patients p JOIN caregiver_patients cp ON cp.patient_id = p.id
         WHERE cp.caregiver_id = ? AND p.archived_at IS NULL AND (cp.access_expires_at IS NULL OR cp.access_expires_at > ?)
         ORDER BY p.created_at`,
      )
      .all(now, caregiverId, now),
  ).map((r) => childView(r));
}

function childView(r) {
  const m = describeMembership(r);
  return {
    id: r.id,
    display_name: r.display_name,
    preferred_name: r.preferred_name ?? null,
    first_name: r.first_name ?? null,
    dob: m.permissions.includes("medical.read") ? r.dob ?? null : null,
    avatar_color: r.avatar_color ?? null,
    timezone: r.timezone,
    member_count: r.member_count ?? null,
    me: m,
  };
}

export function getChild(db, caregiverId, patientId) {
  const p = assertPatientAccess(db, caregiverId, patientId);
  const row = membershipRow(db, caregiverId, patientId);
  return childView({ ...p, ...row, id: p.id, member_count: listMembers(db, caregiverId, patientId).members.filter((m) => !m.expired).length });
}

export function listMembers(db, caregiverId, patientId) {
  assertPatientAccess(db, caregiverId, patientId);
  // The shared demo accounts (publicly known password) can't manage the circle or see real members' addresses.
  const sharedDemo = isSharedDemoAccount(db, caregiverId);
  const canManage = !sharedDemo && permissionsFor(db, caregiverId, patientId).includes("members.manage");
  const now = nowIso();
  const rows = plainAll(
    db
      .prepare(
        `SELECT cp.*, c.name, c.email, inv.name AS invited_by_name FROM caregiver_patients cp
         JOIN caregivers c ON c.id = cp.caregiver_id LEFT JOIN caregivers inv ON inv.id = cp.invited_by
         WHERE cp.patient_id = ? ORDER BY cp.created_at, c.name`,
      )
      .all(patientId),
  );
  const mgrs = new Set(managers(db, patientId).map((m) => m.caregiver_id));
  return {
    can_manage: canManage,
    ...(sharedDemo ? { shared_demo: true } : {}),
    roles: ASSIGNABLE_ROLES.map((r) => ({ role: r, label: ROLE_LABELS[r] })),
    permissions: PERMISSIONS,
    members: rows
      .filter((r) => canManage || !isExpired(r, now))
      .map((r) => ({
        caregiver_id: r.caregiver_id,
        name: r.name,
        // Contact details are for the people who manage the circle.
        email:
          r.caregiver_id === caregiverId || canManage
            ? r.email
            : sharedDemo && permissionsFor(db, caregiverId, patientId).includes("members.manage")
              ? isSharedDemoEmail(r.email) ? r.email : maskEmail(r.email)
              : null,
        ...describeMembership(r),
        custom_permissions: r.permissions_json != null,
        medication_role: r.medication_role,
        expired: isExpired(r, now),
        is_you: r.caregiver_id === caregiverId,
        is_last_parent: mgrs.has(r.caregiver_id) && mgrs.size === 1,
        invited_by_name: r.invited_by_name ?? null,
        joined_at: r.created_at,
      })),
  };
}

/**
 * Change a member: role preset, relationship, permission override (array, or null to use the preset),
 * access expiry (ISO or null) and medication role. Needs members.manage.
 */
export function updateMember(db, { actorId, patientId, memberId, patch }) {
  requirePermission(db, actorId, patientId, "members.manage");
  assertNotSharedDemo(db, actorId, "change family members");
  return transaction(db, () => {
    applyMemberUpdate(db, { actorId, patientId, memberId, patch });
    return listMembers(db, actorId, patientId).members.find((m) => m.caregiver_id === memberId);
  });
}

/**
 * The membership change itself, with last-parent protection. Callers check who may make it:
 * updateMember (members.manage on this child) or the app admin API (server/admin/admin.js).
 * Returns the updated caregiver_patients row.
 */
export function applyMemberUpdate(db, { actorId, patientId, memberId, patch, auditActor = "caregiver", auditAction = "family:member_updated" }) {
  return transaction(db, () => {
    const row = membershipRow(db, memberId, patientId);
    if (!row) throw notFound("That person isn't part of this child's circle");
    const next = { ...row };
    if (patch.role !== undefined) {
      const role = canonicalRole(patch.role);
      if (!ASSIGNABLE_ROLES.includes(role)) throw badRequest(`Role must be one of ${ASSIGNABLE_ROLES.join(", ")}`);
      next.role = role;
      // A new preset replaces earlier custom permissions unless new ones are given too.
      if (patch.permissions === undefined) next.permissions_json = null;
    }
    if (patch.relationship !== undefined) next.relationship = patch.relationship ? String(patch.relationship).trim().slice(0, 60) : null;
    if (patch.permissions !== undefined) {
      if (patch.permissions === null) next.permissions_json = null;
      else {
        const bad = patch.permissions.filter((p) => !PERMISSIONS.includes(p));
        if (bad.length) throw badRequest(`Unknown permission: ${bad.join(", ")}`);
        next.permissions_json = toJson(normalizePermissions(patch.permissions));
      }
    }
    if (patch.access_expires_at !== undefined) {
      if (patch.access_expires_at === null) next.access_expires_at = null;
      else {
        const t = new Date(patch.access_expires_at);
        if (Number.isNaN(t.getTime())) throw badRequest("access_expires_at must be a date and time");
        next.access_expires_at = t.toISOString();
      }
    }
    if (patch.medication_role !== undefined) {
      if (!["reminder", "assist", "administer"].includes(patch.medication_role)) throw badRequest("medication_role must be reminder, assist or administer");
      next.medication_role = patch.medication_role;
    }
    assertNotLastManager(db, patientId, memberId, next);
    db.prepare("UPDATE caregiver_patients SET role = ?, relationship = ?, permissions_json = ?, access_expires_at = ?, medication_role = ? WHERE caregiver_id = ? AND patient_id = ?").run(
      next.role,
      next.relationship ?? null,
      next.permissions_json ?? null,
      next.access_expires_at ?? null,
      next.medication_role,
      memberId,
      patientId,
    );
    audit(db, actorId, patientId, auditAction, { member: memberId, patch }, auditActor, { table: "caregiver_patients", id: memberId });
    return membershipRow(db, memberId, patientId);
  });
}

/** Revoke someone's access (members.manage), or leave yourself. Never removes the last parent. */
export function removeMember(db, { actorId, patientId, memberId }) {
  const self = actorId === memberId;
  if (self) {
    // Leaving works even when access has already expired.
    if (!membershipRow(db, actorId, patientId)) throw notFound("Patient not found");
  } else requirePermission(db, actorId, patientId, "members.manage");
  assertNotSharedDemo(db, actorId, "remove family members");
  applyMemberRemoval(db, { actorId, patientId, memberId, auditAction: self ? "family:member_left" : "family:member_removed" });
  return { removed: true, left: self };
}

/** Remove a membership, never the last parent. Callers check who may do it (see applyMemberUpdate). */
export function applyMemberRemoval(db, { actorId, patientId, memberId, auditActor = "caregiver", auditAction = "family:member_removed" }) {
  return transaction(db, () => {
    const row = membershipRow(db, memberId, patientId);
    if (!row) throw notFound("That person isn't part of this child's circle");
    assertNotLastManager(db, patientId, memberId, null);
    db.prepare("DELETE FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").run(memberId, patientId);
    // Their open sessions must not keep this child as the active profile.
    db.prepare("UPDATE sessions SET active_patient_id = NULL WHERE caregiver_id = ? AND active_patient_id = ?").run(memberId, patientId);
    audit(db, actorId, patientId, auditAction, { member: memberId, role: row.role }, auditActor, { table: "caregiver_patients", id: memberId });
    return { removed: true };
  });
}

// ---------------------------------------------------------------- invites
export const inviteStatus = (inv, now = nowIso()) =>
  inv.revoked_at ? "revoked" : inv.uses >= inv.max_uses ? "used" : inv.expires_at <= now ? "expired" : "active";

export async function createInvite(db, { actorId, patientId, role = "babysitter", relationship = null, expiresInHours = 12, maxUses = 1, accessHours = null, now = new Date() }) {
  requirePermission(db, actorId, patientId, "members.manage");
  assertNotSharedDemo(db, actorId, "create invites");
  const r = canonicalRole(role);
  if (!ASSIGNABLE_ROLES.includes(r)) throw badRequest(`Role must be one of ${ASSIGNABLE_ROLES.join(", ")}`);
  const hours = Number(expiresInHours);
  if (!Number.isFinite(hours) || hours < 0.25 || hours > 168) throw badRequest("An invite can be valid for 15 minutes to 7 days");
  const uses = Number(maxUses);
  if (!Number.isInteger(uses) || uses < 1 || uses > 10) throw badRequest("An invite can be used 1 to 10 times");
  let access = null;
  if (accessHours !== null && accessHours !== undefined && accessHours !== "") {
    access = Number(accessHours);
    if (!Number.isInteger(access) || access < 1 || access > 24 * 90) throw badRequest("Access can last 1 hour to 90 days");
  }
  const token = randomBytes(24).toString("base64url");
  const id = newId();
  const expiresAt = new Date(now.getTime() + hours * 3600_000).toISOString();
  db.prepare(
    "INSERT INTO family_invites(id, token_hash, patient_id, created_by, role, relationship, expires_at, max_uses, uses, access_hours, revoked_at, created_at) VALUES (?,?,?,?,?,?,?,?,0,?,NULL,?)",
  ).run(id, sha256hex(token), patientId, actorId, r, relationship ? String(relationship).trim().slice(0, 60) : null, expiresAt, uses, access, now.toISOString());
  audit(db, actorId, patientId, "family:invite_created", { invite: id, role: r, expires_at: expiresAt, max_uses: uses, access_hours: access });
  const url = `${config.appBaseUrl.replace(/\/$/, "")}/invite/${token}`;
  const qr_svg = await QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 1 });
  return { id, url, qr_svg, expires_at: expiresAt, role: r, role_label: ROLE_LABELS[r], relationship: relationship || null, max_uses: uses, access_hours: access };
}

export function listInvites(db, { actorId, patientId }) {
  requirePermission(db, actorId, patientId, "members.manage");
  if (isSharedDemoAccount(db, actorId)) return [];
  const now = nowIso();
  return plainAll(db.prepare("SELECT i.*, c.name AS created_by_name FROM family_invites i LEFT JOIN caregivers c ON c.id = i.created_by WHERE i.patient_id = ? ORDER BY i.created_at DESC LIMIT 20").all(patientId)).map((i) => ({
    id: i.id,
    role: i.role,
    role_label: ROLE_LABELS[i.role] ?? i.role,
    relationship: i.relationship,
    expires_at: i.expires_at,
    max_uses: i.max_uses,
    uses: i.uses,
    access_hours: i.access_hours,
    created_by_name: i.created_by_name,
    created_at: i.created_at,
    status: inviteStatus(i, now),
  }));
}

export function revokeInvite(db, { actorId, patientId, inviteId }) {
  requirePermission(db, actorId, patientId, "members.manage");
  assertNotSharedDemo(db, actorId, "revoke invites");
  const r = db.prepare("UPDATE family_invites SET revoked_at = ? WHERE id = ? AND patient_id = ? AND revoked_at IS NULL").run(nowIso(), inviteId, patientId);
  if (!r.changes && !db.prepare("SELECT 1 FROM family_invites WHERE id = ? AND patient_id = ?").get(inviteId, patientId)) throw notFound("Invite not found");
  audit(db, actorId, patientId, "family:invite_revoked", { invite: inviteId });
  return { revoked: true };
}

function inviteByToken(db, token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
  return plain(db.prepare("SELECT * FROM family_invites WHERE token_hash = ?").get(sha256hex(token)));
}

/** Public, minimal preview. Names only while the invite can still be used. */
export function previewInvite(db, token) {
  const inv = inviteByToken(db, token);
  if (!inv) throw notFound("This invite link isn't valid. Ask for a new QR code.");
  const status = inviteStatus(inv);
  if (status !== "active") return { status };
  const p = plain(db.prepare("SELECT display_name, preferred_name, first_name FROM patients WHERE id = ? AND archived_at IS NULL").get(inv.patient_id));
  if (!p) return { status: "revoked" };
  const inviter = plain(db.prepare("SELECT name FROM caregivers WHERE id = ?").get(inv.created_by));
  return {
    status,
    child_first_name: p.preferred_name || p.first_name || firstWord(p.display_name),
    inviter_first_name: firstWord(inviter?.name) ?? "A parent",
    role: inv.role,
    role_label: ROLE_LABELS[inv.role] ?? inv.role,
    relationship: inv.relationship,
    expires_at: inv.expires_at,
    access_hours: inv.access_hours,
    can: describeMembership({ role: inv.role }).can,
  };
}

/** Accept (signed in). Single use; creates the membership; returns where to go. */
export function acceptInvite(db, { token, caregiverId, now = new Date() }) {
  const at = now.toISOString();
  return transaction(db, () => {
    const inv = inviteByToken(db, token);
    if (!inv) throw notFound("This invite link isn't valid. Ask for a new QR code.");
    const status = inviteStatus(inv, at);
    const existing = membershipRow(db, caregiverId, inv.patient_id);
    // Already in the circle with live access: nothing to accept, and the invite stays unused.
    if (existing && !isExpired(existing, at)) return { patientId: inv.patient_id, redirect: `/children/${inv.patient_id}`, already_member: true };
    if (status !== "active") {
      const msg = { revoked: "This invite was cancelled.", used: "This invite has already been used.", expired: "This invite has expired." }[status];
      throw new AppError(410, `invite_${status}`, `${msg} Ask for a new QR code.`);
    }
    const claimed = db.prepare("UPDATE family_invites SET uses = uses + 1 WHERE id = ? AND uses < max_uses AND revoked_at IS NULL AND expires_at > ?").run(inv.id, at);
    if (!claimed.changes) throw new AppError(410, "invite_used", "This invite has already been used. Ask for a new QR code.");
    const accessExpires = inv.access_hours ? new Date(now.getTime() + inv.access_hours * 3600_000).toISOString() : null;
    if (existing)
      db.prepare("UPDATE caregiver_patients SET role = ?, relationship = ?, permissions_json = NULL, access_expires_at = ?, invited_by = ?, medication_role = ? WHERE caregiver_id = ? AND patient_id = ?").run(
        inv.role,
        inv.relationship,
        accessExpires,
        inv.created_by,
        MEDICATION_ROLE[inv.role] ?? "reminder",
        caregiverId,
        inv.patient_id,
      );
    else
      db.prepare(
        "INSERT INTO caregiver_patients(caregiver_id, patient_id, role, medication_role, relationship, permissions_json, access_expires_at, invited_by, created_at) VALUES (?,?,?,?,?,NULL,?,?,?)",
      ).run(caregiverId, inv.patient_id, inv.role, MEDICATION_ROLE[inv.role] ?? "reminder", inv.relationship, accessExpires, inv.created_by, at);
    audit(db, caregiverId, inv.patient_id, "family:invite_accepted", { invite: inv.id, role: inv.role, access_expires_at: accessExpires });
    return { patientId: inv.patient_id, redirect: `/children/${inv.patient_id}`, already_member: false, access_expires_at: accessExpires };
  });
}
