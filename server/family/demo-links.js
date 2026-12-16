// Link real accounts into the fictional demo family at startup, from an operator-only setting.
//
//   DEMO_FAMILY_LINKS="parent@example.org=parent:Mom, carer@example.org=family_caregiver:Grandma"
//
// Each address gets a membership in Timmy's family (the family handover demo) with that role and
// relationship. If no account exists yet, one is created with no password; the person's first Google
// sign-in with that verified address then links to it (server/family/google-signin.js). The addresses
// live only in the host's environment, never in the repository. Idempotent: safe on every boot.
import { plain } from "../db/connection.js";
import { createCaregiver } from "../security/auth.js";
import { config } from "../config.js";
import { newId, nowIso } from "../lib/util.js";

const ROLES = new Set(["parent", "family_caregiver", "babysitter", "relative"]);
const DEFAULT_RELATIONSHIP = { parent: "Parent", family_caregiver: "Grandma", babysitter: "Babysitter", relative: "Relative" };
const MEDICATION_ROLE = { parent: "administer", family_caregiver: "assist", babysitter: "assist", relative: "reminder" };
const EMAIL = /^[^\s@,;=:]+@[^\s@,;=:]+\.[^\s@,;=:]+$/;

/** Parse "email=role:Relationship, email2=role" into entries; invalid entries are reported, not applied. */
export function parseDemoFamilyLinks(raw) {
  const entries = [];
  const errors = [];
  for (const part of String(raw || "").split(/[,;\n]/).map((s) => s.trim()).filter(Boolean)) {
    const [email, rest = "parent"] = part.split("=").map((s) => s.trim());
    const [role, ...rel] = rest.split(":").map((s) => s.trim());
    if (!EMAIL.test(email || "")) errors.push(`invalid email in "${mask(part)}"`);
    else if (!ROLES.has(role)) errors.push(`unknown role "${role}" for ${mask(email)} (use parent, family_caregiver, babysitter or relative)`);
    else entries.push({ email: email.toLowerCase(), role, relationship: (rel.join(":") || DEFAULT_RELATIONSHIP[role]).slice(0, 40) });
  }
  return { entries, errors };
}

/** The demo child: Timmy, whose family the family demo account (Grandma) belongs to. */
function demoChildId(db) {
  return plain(
    db
      .prepare(
        `SELECT p.id FROM patients p JOIN caregiver_patients cp ON cp.patient_id = p.id JOIN caregivers c ON c.id = cp.caregiver_id
         WHERE c.email = ? AND p.first_name = 'Timmy' AND p.archived_at IS NULL ORDER BY p.created_at LIMIT 1`,
      )
      .get(config.familyDemo.email),
  )?.id;
}

export function applyDemoFamilyLinks(db, raw = process.env.DEMO_FAMILY_LINKS, log = console.log) {
  const { entries, errors } = parseDemoFamilyLinks(raw);
  for (const e of errors) log(`DEMO_FAMILY_LINKS: skipped, ${e}`);
  if (!entries.length) return { linked: 0, errors };
  const patientId = demoChildId(db);
  if (!patientId) {
    log("DEMO_FAMILY_LINKS: the demo family (Timmy) is not seeded on this server; nothing linked");
    return { linked: 0, errors };
  }
  let linked = 0;
  for (const { email, role, relationship } of entries) {
    const caregiverId =
      plain(db.prepare("SELECT id FROM caregivers WHERE email = ?").get(email))?.id ??
      createCaregiver(db, { email, name: email.split("@")[0].slice(0, 60), password: null });
    const existing = db.prepare("SELECT role FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(caregiverId, patientId);
    if (existing) {
      db.prepare("UPDATE caregiver_patients SET role = ?, relationship = ?, medication_role = ?, access_expires_at = NULL WHERE caregiver_id = ? AND patient_id = ?").run(
        role, relationship, MEDICATION_ROLE[role], caregiverId, patientId,
      );
    } else {
      db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, medication_role, relationship, created_at) VALUES (?,?,?,?,?,?)").run(
        caregiverId, patientId, role, MEDICATION_ROLE[role], relationship, nowIso(),
      );
    }
    db.prepare(
      "INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, target_table, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run(newId(), caregiverId, patientId, "system", "demo_family_link", "caregiver_patients", caregiverId, JSON.stringify({ role, relationship }), nowIso());
    linked++;
    log(`DEMO_FAMILY_LINKS: ${mask(email)} linked to Timmy as ${relationship} (${role})`);
  }
  return { linked, errors, patientId };
}

const mask = (s) => String(s).replace(/^(.)[^@]*(@.*)?$/, (_m, a, d) => `${a}***${d ?? ""}`);
