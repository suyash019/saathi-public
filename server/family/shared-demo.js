// The shared, publicly documented demo accounts (the Miller family and Jordan Alvarez, seeded by
// scripts/seed-demo.js with FAMILY_DEMO_PASSWORD / DEMO_CAREGIVER_PASSWORD). Anyone who reads the README
// can sign in to them, and DEMO_FAMILY_LINKS links real people into the same family, so a session on one
// of these accounts may use the demo (schedule, chat, tasks, approvals) but may not change who is in the
// family, hand out invites, change account settings, or see real members' email addresses.
//
// Private per-visit sandboxes (server/family/demo-visit.js, *@example.invalid) are not shared and are
// not restricted here.
import { config } from "../config.js";
import { AppError } from "../lib/util.js";

export const DEFAULT_DEMO_PASSWORD = "synthetic-demo-only";

/** Seeded demo addresses (scripts/seed-demo.js) plus the configurable demo logins. */
export function sharedDemoEmails() {
  return new Set(
    [
      config.demo?.email,
      config.familyDemo?.email,
      "anjali.rao@example.com",
      "vikram.rao@example.com",
      "dev.rao@example.com",
      "patrice.dumont@example.com",
      "jordan.alvarez@example.com",
      "kamala.rao@example.com",
    ]
      .filter(Boolean)
      .map((e) => String(e).toLowerCase()),
  );
}

export const isSharedDemoEmail = (email) => Boolean(email) && sharedDemoEmails().has(String(email).toLowerCase());

export function isSharedDemoAccount(db, caregiverId) {
  if (!caregiverId) return false;
  const row = db.prepare("SELECT email FROM caregivers WHERE id = ?").get(caregiverId);
  return isSharedDemoEmail(row?.email);
}

export function assertNotSharedDemo(db, caregiverId, what = "change this") {
  if (isSharedDemoAccount(db, caregiverId))
    throw new AppError(403, "shared_demo_locked", `The shared demo account can't ${what}. Sign in with your own account to manage a family.`);
}

/** "carer@example.org" -> "c***@example.org" */
export const maskEmail = (email) => (email ? String(email).replace(/^(.)[^@]*(@.*)?$/, (_m, a, d) => `${a}***${d ?? ""}`) : email);

/** Startup warning when the documented demo password is still in use in production. */
export function warnOnDefaultDemoPassword(log = console.warn, env = process.env) {
  if (env.NODE_ENV !== "production") return false;
  const weak = [config.familyDemo?.password, config.demo?.password].some((p) => p === DEFAULT_DEMO_PASSWORD);
  if (weak)
    log(
      "WARNING: the shared demo accounts use the default, publicly documented password (FAMILY_DEMO_PASSWORD / DEMO_CAREGIVER_PASSWORD). " +
        "They are restricted (no member, invite or account changes), but set a private value for a public deployment.",
    );
  return weak;
}
