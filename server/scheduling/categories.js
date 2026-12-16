// Task categories (contract: docs/architecture/contracts.md "Task model").
// Colors match the CSS tokens in web/src/index.css (--color-cat-*). `errand` and `companionship`
// have no token yet; their colors here are the fallback the web client also uses.
//
// `clinical` marks categories whose timing/content comes from clinical documentation. Clinical
// tasks are never carried forward, never created by agents, and never changed by an agent
// without explicit caregiver approval. Hardness still comes from documentation, not category.

/** @typedef {'medication'|'therapy'|'appointment'|'meal'|'personal_care'|'household'|'errand'|'monitoring'|'recreation'|'companionship'|'break'|'other'} Category */

export const CATEGORIES = Object.freeze({
  medication: { label: "Medication", color: "#b3261e", token: "--color-cat-medication", clinical: true, defaultDuration: 5, defaultPriority: 1, attention: true },
  therapy: { label: "Therapy & exercises", color: "#6a4bb3", token: "--color-cat-therapy", clinical: true, defaultDuration: 20, defaultPriority: 2, attention: true },
  appointment: { label: "Appointment", color: "#1f5fa8", token: "--color-cat-appointment", clinical: true, defaultDuration: 60, defaultPriority: 1, attention: true },
  meal: { label: "Meal", color: "#c9773a", token: "--color-cat-meal", clinical: false, defaultDuration: 30, defaultPriority: 2, attention: true },
  personal_care: { label: "Personal care", color: "#2f7d6d", token: "--color-cat-personal-care", clinical: false, defaultDuration: 30, defaultPriority: 3, attention: true },
  household: { label: "Household", color: "#6b7280", token: "--color-cat-household", clinical: false, defaultDuration: 30, defaultPriority: 4, attention: true },
  errand: { label: "Errand", color: "#7c5e2a", token: "--color-cat-errand", clinical: false, defaultDuration: 60, defaultPriority: 4, attention: true },
  monitoring: { label: "Monitoring", color: "#a3366b", token: "--color-cat-monitoring", clinical: true, defaultDuration: 10, defaultPriority: 2, attention: true },
  recreation: { label: "Recreation", color: "#5b7a1f", token: "--color-cat-recreation", clinical: false, defaultDuration: 45, defaultPriority: 4, attention: true },
  companionship: { label: "Companionship", color: "#4d7c8a", token: "--color-cat-companionship", clinical: false, defaultDuration: 30, defaultPriority: 4, attention: true },
  break: { label: "Caregiver break", color: "#9ca3af", token: "--color-cat-break", clinical: false, defaultDuration: 60, defaultPriority: 2, attention: false },
  other: { label: "Other", color: "#475569", token: "--color-cat-other", clinical: false, defaultDuration: 30, defaultPriority: 5, attention: true },
});

export const CATEGORY_NAMES = /** @type {Category[]} */ (Object.keys(CATEGORIES));
export const CLINICAL_CATEGORIES = CATEGORY_NAMES.filter((c) => CATEGORIES[c].clinical);
/** Categories a caregiver or agent may create ad hoc (create_task). */
export const NON_CLINICAL_CATEGORIES = CATEGORY_NAMES.filter((c) => !CATEGORIES[c].clinical);

export const normalizeCategory = (c) => (CATEGORIES[c] ? c : "other");
export const categoryInfo = (c) => CATEGORIES[normalizeCategory(c)];

/** Meal slots used by meal tasks (linked_table = 'meal_slot', linked_id = slot). */
export const MEAL_SLOTS = ["breakfast", "lunch", "dinner", "snack"];
/** Default meal times when no routine is documented. Clearly labeled as defaults in the UI. */
export const DEFAULT_MEALS = {
  breakfast: { time: "08:00", duration: 30 },
  lunch: { time: "12:30", duration: 30 },
  dinner: { time: "18:00", duration: 45 },
};
