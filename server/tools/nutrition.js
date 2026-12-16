// Nutrition tools: meal compatibility checks, substitutions, weekly meal plans with conversational
// edits, and grocery lists. Deterministic checks (server/care/nutrition.js) decide every category;
// the model only proposes ingredients or recipes.
import { z } from "zod";
import { defineTool } from "./registry.js";
import { registerAgentInstructions } from "../llm/agents.js";
import { addDays, dayOfWeek } from "../lib/util.js";
import { checkMealCompatibility, recentMealChecks, suggestIngredientSubstitutions } from "../care/nutrition.js";
import { generateGroceryList, generateMealPlan, getGroceryList, getMealPlan, makeMealQuicker, replaceMeals, updateGroceryItem, updateMealPlanItem } from "../care/meals.js";

const READ = "*";
const EDITORS = ["nutrition", "assistant"];
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const meal = z.enum(["breakfast", "lunch", "dinner", "snack"]);
const CATEGORY_NOTE =
  "Result categories: confirmed_conflict, potential_conflict_verify, incomplete_information, preference_concern, no_conflicts_identified. Never call a meal safe; repeat the cross-contact note.";

/** Monday of the week containing `date` (or the next Monday when asked for the upcoming week). */
function mondayOf(date) {
  const dow = dayOfWeek(date);
  return addDays(date, dow === 0 ? -6 : 1 - dow);
}

defineTool({
  name: "check_meal_compatibility",
  description: `Check a described meal (e.g. "Chicken Alfredo with a side salad") against the patient's documented allergies, intolerances, diet limits, medication-food instructions and food preferences. Optional recipe text, label text or a photo (UI only). Returns a category, findings with reasons and citations, labeled nutrition estimates, and at most one follow-up question when an unknown ingredient matters; answer it by calling again with answers [{id, answer}]. ${CATEGORY_NOTE}`,
  input: z.object({
    description: z.string().min(2).max(500),
    meal: meal.optional(),
    recipe_text: z.string().max(8000).optional(),
    label_text: z.string().max(6000).optional(),
    image: z.object({ media_type: z.enum(["image/jpeg", "image/png", "image/webp", "image/gif"]), data_base64: z.string().max(1_400_000) }).optional(),
    answers: z.array(z.object({ id: z.string().max(60), answer: z.string().max(200) })).max(5).optional(),
  }),
  // Writes only a history row; marked non-mutating so a photo is never copied into the audit log.
  mutates: false,
  agents: ["nutrition", "assistant"],
  ui: true,
  handler: async (i, ctx) => {
    const r = await checkMealCompatibility({
      db: ctx.db,
      patientId: ctx.patient.id,
      caregiverId: ctx.caregiverId,
      description: i.description,
      meal: i.meal ?? null,
      context: { recipe_text: i.recipe_text, label_text: i.label_text, image: i.image },
      answers: i.answers ?? [],
      today: ctx.now().date,
    });
    ctx.audit("tool:check_meal_compatibility", { description: i.description, meal: i.meal ?? null, category: r.category, has_image: Boolean(i.image) });
    return r;
  },
});

defineTool({
  name: "get_meal_check_history",
  description: "Recent meal compatibility checks for this patient (description, category, summary).",
  input: z.object({ limit: z.number().int().min(1).max(50).optional() }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => ({ checks: recentMealChecks(ctx.db, ctx.patient.id, i.limit ?? 10) }),
});

defineTool({
  name: "suggest_ingredient_substitutions",
  description:
    "Suggest replacements for one ingredient (e.g. peanut oil, salt, heavy cream), each validated against the patient's documented allergies, medication-food instructions, diet limits and dislikes. Rejected candidates are listed with reasons. Not dietary advice.",
  input: z.object({ ingredient: z.string().min(2).max(80), reason: z.string().max(200).optional(), dish: z.string().max(120).optional() }),
  agents: ["nutrition", "assistant"],
  ui: true,
  handler: (i, ctx) => suggestIngredientSubstitutions({ db: ctx.db, patientId: ctx.patient.id, ingredient: i.ingredient, reason: i.reason ?? null, dish: i.dish ?? null, today: ctx.now().date }),
});

defineTool({
  name: "generate_meal_plan",
  description:
    "Create (or regenerate) the weekly meal plan: 7 days of breakfast, lunch and dinner, plus snacks when documented. Every recipe is checked deterministically and only recipes with no identified conflicts are saved. week_start defaults to the Monday of the current week.",
  input: z.object({ week_start: dateStr.optional() }),
  mutates: true,
  agents: EDITORS,
  ui: true,
  handler: async (i, ctx) => {
    const weekStart = i.week_start ?? mondayOf(ctx.now().date);
    const r = await generateMealPlan({ db: ctx.db, patientId: ctx.patient.id, weekStart, caregiverId: ctx.caregiverId, today: ctx.now().date });
    return { ...r, plan: getMealPlan(ctx.db, ctx.patient.id, { mealPlanId: r.mealPlanId, today: ctx.now().date }) };
  },
});

defineTool({
  name: "get_meal_plan",
  description:
    "The weekly meal plan (current week by default): each day's meals with recipe, ingredients, steps, prep time and check result, plus estimated daily totals only for nutrition targets documented in the care plan.",
  input: z.object({ week_start: dateStr.optional(), meal_plan_id: z.string().optional() }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => getMealPlan(ctx.db, ctx.patient.id, { mealPlanId: i.meal_plan_id ?? null, weekStart: i.week_start ?? null, today: ctx.now().date }),
});

defineTool({
  name: "replace_meals",
  description:
    'Replace planned meals that match criteria, e.g. "tired of chicken, replace two dinners" -> criteria {contains:["chicken"], meal:"dinner"}, count 2. Replacements are compatible library recipes that do not contain the excluded terms (plus any in avoid).',
  input: z.object({
    criteria: z.object({ contains: z.array(z.string().max(40)).max(5).optional(), meal: meal.optional(), dates: z.array(dateStr).max(7).optional() }),
    count: z.number().int().min(1).max(21),
    avoid: z.array(z.string().max(40)).max(5).optional(),
    week_start: dateStr.optional(),
  }),
  mutates: true,
  agents: EDITORS,
  ui: true,
  handler: (i, ctx) => replaceMeals(ctx.db, ctx.patient.id, { weekStart: i.week_start ?? null, today: ctx.now().date, criteria: i.criteria, count: i.count, avoid: i.avoid ?? [] }),
});

defineTool({
  name: "make_meal_quicker",
  description: "Swap one planned meal for a compatible recipe with a shorter preparation time (same protein when possible).",
  input: z.object({ date: dateStr, meal }),
  mutates: true,
  agents: EDITORS,
  ui: true,
  handler: (i, ctx) => makeMealQuicker(ctx.db, ctx.patient.id, { date: i.date, meal: i.meal, today: ctx.now().date }),
});

defineTool({
  name: "update_meal_plan_item",
  description:
    "Change one planned meal: pick another recipe (recipe_id), enter a custom dish with its ingredients (checked before saving), or edit notes. Confirmed conflicts are refused; possible conflicts need acknowledge_warnings after the caregiver verifies.",
  input: z.object({
    item_id: z.string().min(1),
    recipe_id: z.string().optional(),
    title: z.string().min(2).max(120).optional(),
    ingredients: z.array(z.string().min(1).max(80)).max(40).optional(),
    notes: z.string().max(500).nullable().optional(),
    acknowledge_warnings: z.boolean().optional(),
  }),
  mutates: true,
  agents: EDITORS,
  ui: true,
  handler: (i, ctx) =>
    updateMealPlanItem(ctx.db, ctx.patient.id, {
      itemId: i.item_id,
      recipeId: i.recipe_id ?? null,
      title: i.title ?? null,
      ingredients: i.ingredients ?? null,
      notes: i.notes,
      acknowledgeWarnings: Boolean(i.acknowledge_warnings),
      today: ctx.now().date,
    }),
});

defineTool({
  name: "generate_grocery_list",
  description: "Build or rebuild the grocery list from the meal plan for selected dates (default: the whole plan). Ingredients are merged by name and unit and grouped by store section; manual items and checked marks are kept.",
  input: z.object({ meal_plan_id: z.string().optional(), dates: z.array(dateStr).max(7).optional(), title: z.string().max(120).optional() }),
  mutates: true,
  agents: EDITORS,
  ui: true,
  handler: (i, ctx) => generateGroceryList({ db: ctx.db, patientId: ctx.patient.id, mealPlanId: i.meal_plan_id ?? null, dates: i.dates ?? null, title: i.title ?? null, today: ctx.now().date }),
});

defineTool({
  name: "get_grocery_list",
  description: "The current grocery list grouped by store section, with checked state.",
  input: z.object({ list_id: z.string().optional() }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => getGroceryList(ctx.db, ctx.patient.id, { listId: i.list_id ?? null }),
});

defineTool({
  name: "update_grocery_item",
  description: "Add an item to the grocery list, check or uncheck it, edit it, or remove it.",
  input: z.object({
    action: z.enum(["add", "check", "uncheck", "update", "remove"]),
    item_id: z.string().optional(),
    list_id: z.string().optional(),
    name: z.string().max(120).optional(),
    quantity: z.number().min(0).max(10000).nullable().optional(),
    unit: z.string().max(30).nullable().optional(),
    category: z.string().max(40).optional(),
  }),
  mutates: true,
  agents: EDITORS,
  ui: true,
  handler: (i, ctx) =>
    updateGroceryItem(ctx.db, ctx.patient.id, {
      action: i.action,
      itemId: i.item_id ?? null,
      listId: i.list_id ?? null,
      name: i.name ?? null,
      quantity: i.quantity ?? null,
      unit: i.unit ?? null,
      category: i.category ?? null,
    }),
});

registerAgentInstructions(
  "nutrition",
  `You are the nutrition and meal planning agent. You help the caregiver check meals, plan the week and shop, using the patient's documented allergies, diet orders, medication-food instructions and preferences.
Hard rules:
- Use check_meal_compatibility for any "can she eat X" question. Report its category and reasons with citations; never call a food "safe" and always mention that unlisted ingredients and cross-contact are possible.
- Allergies, diet orders and medication-food instructions come only from the records. Do not invent restrictions or relax documented ones, and do not analyse drug-food interactions beyond what is documented.
- Preferences (likes/dislikes) are not allergies; say which is which.
- If the check returns a follow-up question, ask the caregiver exactly that question, then call the tool again with their answer.
- Nutrition numbers are estimates with a stated source; say so. Only discuss nutrition targets that the care plan documents. Do not track what the patient actually ate.
- For plan edits use replace_meals (e.g. "tired of chicken, replace two dinners" -> criteria {contains:["chicken"], meal:"dinner"}, count 2), make_meal_quicker or update_meal_plan_item. Do not give medical or dietary advice; refer diet questions to the dietitian or care team.`,
);
