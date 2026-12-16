// Visible words. Code, routes and the schema say "patient"; people never see that word.
// A family hands over an afternoon with their child, so the copy uses the person's own name where we
// have it and plain family words ("the person you look after", "handover", "notes") where we don't.
import type { PatientSummary } from "./api";

/** Who the signed-in person is to the active profile, from caregiver_patients.role. */
export type CareMode = "family" | "parent";

/** Roles that get the family (caregiver) shell; see server/family/permissions.js. */
export const FAMILY_ROLES = new Set(["family_caregiver", "babysitter", "relative"]);

/** Saathi is only for parents and the people they invite: anything that isn't a family role is a parent
 *  (including legacy primary_caregiver / backup_caregiver rows). There is no third shell. */
export function careMode(p: Pick<PatientSummary, "care_role"> | null | undefined): CareMode {
  return p?.care_role && FAMILY_ROLES.has(p.care_role) ? "family" : "parent";
}

/** First name or preferred name: "Timmy". */
export const firstName = (p: { preferred_name?: string | null; first_name?: string | null; display_name: string }) =>
  p.preferred_name || p.first_name || p.display_name.split(/\s+/)[0];

export const WORDS = {
  /** Generic noun when no name is at hand. */
  person: "the person you look after",
  personShort: "person",
  profile: "profile",
  aboutLabel: (name: string) => `About ${name}`,
  overview: "Overview",
  switchProfile: "Switch profile",
  addPerson: "Add someone you look after",
  allPeople: "Everyone",
  nameLabel: "Their name",
  nameStep: "Who",
  notes: "Notes",
  handover: "Handover",
  /** "Back to Timmy's documents" etc. */
  possessive: (name: string) => `${name}’s`,
  otherProfileDoc: "This document belongs to another profile",
  otherProfileDocHint: "Switch to that profile to open it.",
  forThisPerson: (name?: string) => (name ? `for ${name}` : "for this person"),
  recordsOf: (name?: string) => (name ? `${name}’s records` : "their records"),
  roleRemindersOnly: (name?: string) => `You give reminders only${name ? ` for ${name}` : ""}; someone else gives the dose.`,
  timezoneHint: "Quiet hours follow your timezone; schedules follow the home’s.",
  profileDetails: "Profile details",
  uploadHint: "Upload the handover documents to build their records and schedule.",
  noPersonalInfoSent: "no personal information is sent",
} as const;
