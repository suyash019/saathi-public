// Who did it, and in what role. Display names are free text a member types, so a babysitter could call
// themselves "Mom". Everything a family reads about a change (notifications, approval cards) therefore
// carries the role the server holds for that person on that child, and profile names that claim a
// title (parent, staff, clinician) the account doesn't have are refused.
import { ROLE_LABELS, canonicalRole } from "./permissions.js";

export const firstNameOf = (name) => String(name ?? "").trim().split(/\s+/)[0] || "Someone";

/** Roles shown as "Parent" (the profile's owner and backup are parents too). */
export const isParentRole = (role) => ROLE_LABELS[canonicalRole(role)] === "Parent" || canonicalRole(role) === "guardian";

const roleLabel = (role) => {
  const r = canonicalRole(role);
  return ROLE_LABELS[r] ?? (r ? r.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : null);
};

/**
 * { name, role, role_label } for a caregiver on one child, from the server's own membership row.
 * name is the first name only; role and role_label are null when the person is no longer a member.
 * Returns null when there is no such caregiver.
 */
export function memberAttribution(db, caregiverId, patientId) {
  if (!db || !caregiverId) return null;
  const person = db.prepare("SELECT name FROM caregivers WHERE id = ?").get(caregiverId);
  if (!person) return null;
  const row = patientId ? db.prepare("SELECT role FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId) : null;
  const role = row ? canonicalRole(row.role) : null;
  return { name: firstNameOf(person.name), role, role_label: row ? roleLabel(row.role) : null };
}

/** "Ruth (Babysitter)" for anyone who isn't a parent of this child; parents stay "Susan". */
export function actorLabel(db, caregiverId, patientId) {
  const a = memberAttribution(db, caregiverId, patientId);
  if (!a) return "Someone";
  if (!a.role || isParentRole(a.role)) return a.name;
  return `${a.name} (${a.role_label})`;
}

// ---------------------------------------------------------------- profile names
// Whole words, any case. "Dr." and "Dr" match; "Drew" and "Grandma" don't.
const RESERVED = /\b(?:saathi|admin|administrator|system|support|care\s*manager|doctor|dr|nurse)\b/i;
const PARENT_TITLES = /\b(?:mom|mum|mommy|mummy|mother|mama|dad|daddy|father|papa|parent)s?\b/i;

/** Fold look-alike forms (full-width letters, ligatures) and drop invisible characters before matching. */
const fold = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .replace(/[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Why a display name can't be used by this caregiver, or null when it's fine.
 * - Nobody may use staff or clinician titles (Saathi, admin, support, care manager, doctor, nurse...).
 * - Only someone who is a parent of at least one child may use a parent title (Mom, Dad, Parent...).
 * - Nobody may take the first name of another member of a child they share. Saving the profile with
 *   the same first name as before is not re-checked, so two people who already shared a first name
 *   can still update their phone or time zone.
 */
export function displayNameProblem(db, caregiverId, name) {
  const n = fold(name);
  if (!n) return "Please enter a name.";
  if (RESERVED.test(n)) return "That name is reserved. Please use your own name (for example, your first name).";
  const memberships = db.prepare("SELECT patient_id, role FROM caregiver_patients WHERE caregiver_id = ?").all(caregiverId);
  if (PARENT_TITLES.test(n) && !memberships.some((m) => isParentRole(m.role)))
    return "Names like Mom, Dad or Parent are only for a child's parents. Please use your own name.";
  const first = firstNameOf(n).toLocaleLowerCase();
  const current = db.prepare("SELECT name FROM caregivers WHERE id = ?").get(caregiverId)?.name;
  const patients = memberships.map((m) => m.patient_id);
  if (patients.length && firstNameOf(fold(current)).toLocaleLowerCase() !== first) {
    const others = db
      .prepare(
        `SELECT DISTINCT c.name FROM caregiver_patients cp JOIN caregivers c ON c.id = cp.caregiver_id
         WHERE cp.patient_id IN (${patients.map(() => "?").join(",")}) AND cp.caregiver_id != ?`,
      )
      .all(...patients, caregiverId);
    if (others.some((o) => firstNameOf(fold(o.name)).toLocaleLowerCase() === first))
      return "Someone in your family already uses that first name. Please use a different first name or a nickname so everyone can tell you apart.";
  }
  return null;
}
