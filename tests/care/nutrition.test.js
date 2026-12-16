import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { newId } from "../../server/lib/util.js";
import { checkMealCompatibility, suggestIngredientSubstitutions } from "../../server/care/nutrition.js";
import { consolidateIngredients, generateMealPlan, getMealPlan } from "../../server/care/meals.js";
import { patientMedicationFoodRules } from "../../server/care/allergens.js";

const NOW = new Date().toISOString();

function insert(db, table, row) {
  const full = { id: newId(), created_at: NOW, updated_at: NOW, ...row };
  const cols = Object.keys(full);
  db.prepare(`INSERT INTO ${table}(${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => full[c]));
  return full.id;
}

/** Synthetic profile modeled on Maya: peanut + shellfish allergies, consistent-carb and sodium limits, med-food rules. */
function mayaLike(db, patientId) {
  insert(db, "allergies", { patient_id: patientId, substance: "Peanuts", category: "food", reaction: "Anaphylaxis", severity: "Severe" });
  insert(db, "allergies", { patient_id: patientId, substance: "Shellfish", category: "food", reaction: "Hives and vomiting", severity: "Moderate" });
  insert(db, "allergies", { patient_id: patientId, substance: "Penicillin", category: "medication", reaction: "Hives" });
  insert(db, "dietary_restrictions", { patient_id: patientId, kind: "carbohydrate", description: "Carbohydrate: 45-60 grams at each meal and 15-20 grams at each of 2 snacks.", limit_min: 45, limit_value: 60, limit_unit: "g", limit_period: "meal" });
  insert(db, "dietary_restrictions", { patient_id: patientId, kind: "carbohydrate", description: "Snacks: 15-20 grams of carbohydrate.", limit_min: 15, limit_value: 20, limit_unit: "g", limit_period: "snack" });
  insert(db, "dietary_restrictions", { patient_id: patientId, kind: "sodium", description: "Sodium: no more than 2,000 mg per day.", limit_value: 2000, limit_unit: "mg", limit_period: "day" });
  insert(db, "dietary_restrictions", { patient_id: patientId, kind: "texture", description: "Regular texture with thin liquids; no chewing or swallowing problems." });
  const lisinopril = insert(db, "medications", { patient_id: patientId, name: "Lisinopril 10 mg tablet", food_instructions: "May be taken with or without food. Do not use salt substitutes that contain potassium.", record_status: "active" });
  insert(db, "medications", { patient_id: patientId, name: "Simvastatin 20 mg tablet", food_instructions: "Avoid grapefruit juice.", record_status: "active" });
  insert(db, "medications", { patient_id: patientId, name: "Senna-docusate", food_instructions: "Take with a full glass of water.", record_status: "active" });
  insert(db, "medications", { patient_id: patientId, name: "Calcium carbonate", food_instructions: "Take with milk or food.", record_status: "active" });
  insert(db, "dietary_restrictions", { patient_id: patientId, kind: "medication_food", description: "Do not use salt substitutes or lite salt that contain potassium chloride (lisinopril can raise potassium).", related_medication_id: lisinopril });
  insert(db, "preferences", { patient_id: patientId, category: "food_dislike", item: "Okra" });
  insert(db, "preferences", { patient_id: patientId, category: "food_dislike", item: "Very spicy food" });
  insert(db, "preferences", { patient_id: patientId, category: "food_like", item: "Roast chicken with rosemary" });
  insert(db, "preferences", { patient_id: patientId, category: "routine", item: "Afternoon snack", time_of_day: "16:30" });
  insert(db, "preferences", { patient_id: patientId, category: "routine", item: "Evening snack", time_of_day: "20:00" });
}

const check = (db, patientId, description, extra = {}) => checkMealCompatibility({ db, patientId, description, save: false, ...extra });
const finding = (r, kind, group) => r.findings.find((f) => f.kind === kind && (!group || f.allergen_group === group));

test("allergen detection: peanut in satay, shrimp in seafood paella, peanut oil as a derived ingredient", async () => {
  const { db, patientId } = await setup();
  mayaLike(db, patientId);
  const satay = await check(db, patientId, "Chicken satay");
  assert.equal(satay.category, "confirmed_conflict");
  assert.ok(finding(satay, "allergy", "peanut"));
  assert.equal(satay.analysis.mode, "dish_dictionary");
  assert.match(satay.analysis.fallback_reason, /No language model/);

  const paella = await check(db, patientId, "Seafood paella with shrimp");
  assert.equal(paella.category, "confirmed_conflict");
  const shrimp = finding(paella, "allergy", "crustacean_shellfish");
  assert.equal(shrimp.category, "confirmed_conflict");
  assert.equal(shrimp.ingredient, "shrimp");
  assert.ok(finding(paella, "allergy", "mollusk"), "mussels and clams are shellfish too");

  const oil = await check(db, patientId, "Vegetables stir-fried in peanut oil");
  const p = finding(oil, "allergy", "peanut");
  assert.equal(p.category, "confirmed_conflict");
  assert.match(p.detail, /derived from peanut/);

  // A plain paella may or may not contain seafood: verify, and ask the one question that matters.
  const plain = await check(db, patientId, "Paella");
  assert.equal(finding(plain, "allergy", "crustacean_shellfish").category, "potential_conflict_verify");
  assert.equal(plain.follow_up_question.id, "seafood");
  const answered = await check(db, patientId, "Paella", { answers: [{ id: "seafood", answer: "No seafood (chicken, chorizo or vegetables only)" }] });
  assert.equal(finding(answered, "allergy", "crustacean_shellfish"), undefined);
  assert.equal(answered.follow_up_question, null);
});

test("an allergy is a conflict, a dislike is only a preference concern; the result is never called safe", async () => {
  const { db, patientId } = await setup();
  mayaLike(db, patientId);
  const okra = await check(db, patientId, "Grilled chicken with okra and brown rice");
  assert.equal(okra.category, "preference_concern");
  const pref = finding(okra, "preference");
  assert.match(pref.title, /dislike: Okra/);
  assert.match(pref.detail, /not an allergy/);

  const ok = await check(db, patientId, "Grilled chicken with brown rice and broccoli");
  assert.equal(ok.category, "no_conflicts_identified");
  assert.ok(ok.notes.some((n) => /cross-contact/.test(n)));
  for (const r of [okra, ok]) assert.doesNotMatch(`${r.summary} ${r.category_label}`, /\bsafe\b/i);
  assert.equal(ok.estimates.carbohydrate.is_estimate, true);
  assert.match(ok.estimates.carbohydrate.source, /reference table/i);
  assert.equal(finding(ok, "texture"), undefined, "a regular-texture order does not block checks");
});

test("incomplete descriptions give incomplete_information and a focused follow-up question", async () => {
  const { db, patientId } = await setup();
  mayaLike(db, patientId);
  const vague = await check(db, patientId, "leftovers");
  assert.equal(vague.category, "incomplete_information");
  assert.ok(vague.follow_up_question);

  const alfredo = await check(db, patientId, "Chicken Alfredo with a side salad");
  assert.equal(alfredo.follow_up_question.id, "dressing");
  assert.match(alfredo.follow_up_question.why, /peanut/);
  assert.equal(alfredo.category, "potential_conflict_verify", "estimated carbohydrate exceeds the documented per-meal limit");
  assert.ok(alfredo.findings.some((f) => f.kind === "diet_limit" && /Carbohydrate may exceed/.test(f.title)));
  assert.ok(alfredo.estimates.carbohydrate.value > 60);
});

test("medication-food rules come from documented instructions: potassium salt substitutes and grapefruit are flagged", async () => {
  const { db, patientId } = await setup();
  mayaLike(db, patientId);
  const rules = patientMedicationFoodRules(db, patientId);
  const keys = rules.map((r) => r.key).sort();
  assert.ok(keys.includes("potassium_salt_substitute"));
  assert.ok(keys.includes("grapefruit"));
  assert.ok(!keys.includes("dairy_calcium"), "'take with milk' is an administration instruction, not a restriction");

  const salt = await check(db, patientId, "Scrambled eggs seasoned with lite salt");
  assert.equal(salt.category, "confirmed_conflict");
  const f = finding(salt, "medication_food");
  assert.match(f.title, /Potassium-containing salt substitutes/);
  assert.match(f.detail, /Do not use salt substitutes/);

  const gf = await check(db, patientId, "Grapefruit juice");
  assert.equal(finding(gf, "medication_food").category, "confirmed_conflict");
});

test("substitutions are validated by the same deterministic checks", async () => {
  const { db, patientId } = await setup();
  mayaLike(db, patientId);
  const salt = await suggestIngredientSubstitutions({ db, patientId, ingredient: "salt" });
  assert.equal(salt.mode, "built_in");
  assert.ok(salt.rejected.some((r) => r.name === "salt substitute" && r.category === "confirmed_conflict"));
  assert.ok(!salt.suggestions.some((s) => s.name === "salt substitute"));
  assert.ok(salt.suggestions.some((s) => s.name === "salt-free seasoning"));

  const pb = await suggestIngredientSubstitutions({ db, patientId, ingredient: "peanut butter" });
  assert.ok(pb.suggestions.some((s) => s.name === "sunflower seed butter"));
  const shrimp = await suggestIngredientSubstitutions({ db, patientId, ingredient: "shrimp" });
  assert.ok(shrimp.suggestions.length > 0);
  assert.ok(shrimp.suggestions.every((s) => !/shrimp|crab|lobster/.test(s.name)));
});

test("meal plans contain only recipes with no identified conflicts, including snacks when documented", async () => {
  const { db, patientId } = await setup();
  mayaLike(db, patientId);
  insert(db, "allergies", { patient_id: patientId, substance: "Fish", category: "food", reaction: "Hives" });
  const { mealPlanId } = await generateMealPlan({ db, patientId, weekStart: "2026-11-30" });
  const plan = getMealPlan(db, patientId, { mealPlanId });
  const items = plan.days.flatMap((d) => d.items);
  assert.equal(plan.plan.mode, "curated_library");
  assert.equal(items.filter((i) => i.meal === "dinner").length, 7);
  assert.equal(items.filter((i) => i.meal === "snack").length, 14, "two documented snacks a day");
  for (const it of items) {
    assert.equal(it.check.category, "no_conflicts_identified", `${it.title}: ${it.check.summary}`);
    const names = it.recipe.ingredients.map((i) => i.name).join(" ");
    assert.doesNotMatch(names, /peanut|shrimp|crab|salmon|cod|tuna/i);
  }
  assert.ok(plan.targets.some((t) => t.kind === "sodium" && t.period === "day"));
  assert.equal(plan.days[0].estimated_totals.sodium.is_estimate, true);
  assert.equal(plan.days[0].estimated_totals.protein, undefined, "no protein target documented, so no protein metric");

  // Regenerating the same week archives the previous plan.
  const second = await generateMealPlan({ db, patientId, weekStart: "2026-11-30" });
  assert.equal(db.prepare("SELECT status FROM meal_plans WHERE id = ?").get(mealPlanId).status, "archived");
  assert.notEqual(second.mealPlanId, mealPlanId);
});

test("conversational edits: replace chicken dinners, make a meal quicker, refuse a conflicting custom dish", async () => {
  const { db, patientId, tool } = await setup();
  mayaLike(db, patientId);
  const gen = await tool("generate_meal_plan", { week_start: "2026-11-30" });
  assert.equal(gen.ok, true, JSON.stringify(gen.error));
  const chickenDinners = gen.data.plan.days.flatMap((d) => d.items).filter((i) => i.meal === "dinner" && /chicken/i.test(`${i.title} ${i.recipe.ingredients.map((x) => x.name).join(" ")}`));
  const r = await tool("replace_meals", { criteria: { contains: ["chicken"], meal: "dinner" }, count: 2, week_start: "2026-11-30" });
  if (chickenDinners.length) {
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.equal(r.data.replaced.length, Math.min(2, chickenDinners.length));
    for (const rep of r.data.replaced) assert.doesNotMatch(rep.to, /chicken/i);
  } else assert.equal(r.ok, false);

  const before = (await tool("get_meal_plan", { week_start: "2026-11-30" })).data.days[2].items.find((i) => i.meal === "dinner");
  const quick = await tool("make_meal_quicker", { date: "2026-12-02", meal: "dinner" });
  if (quick.ok) assert.ok(quick.data.prep_after < quick.data.prep_before);
  else assert.match(quick.error.message, /quicker/);
  assert.ok(before);

  const item = gen.data.plan.days[0].items[0];
  const bad = await tool("update_meal_plan_item", { item_id: item.id, title: "Peanut butter toast", ingredients: ["whole grain bread", "peanut butter"] });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, "conflict");
  const good = await tool("update_meal_plan_item", { item_id: item.id, title: "Toast with ricotta", ingredients: ["whole grain bread", "ricotta", "pear"] });
  assert.equal(good.ok, true, JSON.stringify(good.error));
});

test("grocery lists merge ingredients by name and unit, group by store section, and keep manual items and checks", async () => {
  const merged = consolidateIngredients([
    { name: "olive oil", quantity: 1, unit: "tbsp" },
    { name: "Olive oil", quantity: 3, unit: "tsp" },
    { name: "garlic", quantity: 2, unit: "cloves" },
    { name: "garlic", quantity: 1, unit: "clove" },
    { name: "eggs", quantity: 2, unit: null },
    { name: "egg", quantity: 1, unit: "" },
    { name: "chicken breast", quantity: 8, unit: "oz" },
    { name: "chicken breast", quantity: 1, unit: "lb" },
    { name: "no-salt-added black beans", quantity: 1, unit: "can" },
  ]);
  const by = (n) => merged.find((m) => m.name.startsWith(n));
  assert.deepEqual([by("olive oil").quantity, by("olive oil").unit], [2, "tbsp"]);
  assert.deepEqual([by("garlic").quantity, by("garlic").unit], [3, "clove"]);
  assert.deepEqual([by("egg").quantity, by("egg").unit], [3, null]);
  assert.deepEqual([by("chicken breast").quantity, by("chicken breast").unit], [1.5, "lb"]);
  assert.equal(by("chicken breast").category, "meat_seafood");
  assert.equal(by("no-salt-added black beans").category, "canned_jarred");

  const { db, patientId, tool } = await setup();
  mayaLike(db, patientId);
  await tool("generate_meal_plan", { week_start: "2026-11-30" });
  const list = await tool("generate_grocery_list", { dates: ["2026-11-30", "2026-12-01"] });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  const allItems = list.data.groups.flatMap((g) => g.items);
  const names = allItems.map((i) => i.name);
  assert.equal(new Set(names.map((n) => n)).size, names.length, "no duplicate lines");
  assert.ok(list.data.groups.every((g, i, arr) => i === 0 || g.category !== arr[i - 1].category));
  const first = allItems[0];
  await tool("update_grocery_item", { action: "check", item_id: first.id });
  await tool("update_grocery_item", { action: "add", name: "paper towels" });
  const again = await tool("generate_grocery_list", { dates: ["2026-11-30", "2026-12-01"] });
  const all2 = again.data.groups.flatMap((g) => g.items);
  assert.ok(all2.some((i) => i.manual && i.name === "paper towels"));
  assert.ok(all2.find((i) => i.name === first.name && i.unit === first.unit).checked);
  const removed = await tool("update_grocery_item", { action: "remove", item_id: all2.find((i) => i.manual).id });
  assert.ok(!removed.data.groups.flatMap((g) => g.items).some((i) => i.manual));
});

test("meal checks are bound to the active patient and recorded in history", async () => {
  const { db, patientIds, tool } = await setup({ patients: 2 });
  mayaLike(db, patientIds[0]);
  const a = await tool("check_meal_compatibility", { description: "Chicken satay" }, { patientId: patientIds[0] });
  const b = await tool("check_meal_compatibility", { description: "Chicken satay" }, { patientId: patientIds[1] });
  assert.equal(a.data.category, "confirmed_conflict");
  assert.notEqual(b.data.category, "confirmed_conflict");
  assert.ok(b.data.notes.some((n) => /does not mean there are none/.test(n)));
  const hist = await tool("get_meal_check_history", {}, { patientId: patientIds[0] });
  assert.equal(hist.data.checks.length, 1);
});
