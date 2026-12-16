// Deterministic allergen knowledge base and medication-food rules.
//
// Allergen groups follow the FDA major food allergens (milk, egg, fish, crustacean shellfish,
// tree nuts, peanuts, wheat, soybeans, sesame) plus molluscan shellfish (not an FDA major allergen,
// so labels may not declare it) and gluten. Each group lists direct terms, derived ingredients and
// common hidden sources (dishes and sauces that usually or sometimes contain the allergen).
//
// Medication-food rules come ONLY from the patient's documented records (dietary_restrictions with
// kind 'medication_food', and the food/special instructions of active medications). The trigger
// table below only maps a documented phrase (e.g. "grapefruit", "potassium salt substitutes") to
// the food names that are that thing; it never adds a rule that is not documented.
import { plainAll } from "../db/connection.js";
import { citationsFor } from "../lib/citations.js";
import { normalizeText } from "../lib/util.js";

/** Confidence that an ingredient is present: stated > standard part of the dish > common > possible. */
export const LEVEL_RANK = { stated: 4, standard: 3, common: 2, possible: 1 };
export const weaker = (a, b) => (LEVEL_RANK[a] <= LEVEL_RANK[b] ? a : b);

const h = (term, level, note) => ({ term, level, note });

export const ALLERGEN_GROUPS = {
  peanut: {
    label: "Peanut",
    fda_major: true,
    terms: ["peanut", "peanuts", "groundnut", "groundnuts", "arachis", "monkey nut", "beer nuts", "goober", "mixed nuts", "peanut butter", "peanut sauce", "peanut oil", "peanut flour"],
    derived: ["peanut oil", "arachis oil", "peanut flour", "peanut protein", "hydrolyzed peanut protein", "peanut butter"],
    hidden: [
      h("satay", "standard", "Satay is traditionally served with peanut sauce."),
      h("pad thai", "standard", "Pad thai is usually made with or topped with peanuts."),
      h("kung pao", "standard", "Kung pao dishes are usually made with peanuts."),
      h("gado gado", "standard", "Gado gado is served with peanut sauce."),
      h("groundnut stew", "standard", "Groundnut stew is made with peanuts."),
      h("massaman", "common", "Massaman curry often contains peanuts."),
      h("mole", "common", "Some mole sauces contain peanuts."),
      h("trail mix", "common", "Trail mix often contains peanuts."),
      h("thai peanut", "standard", "Thai peanut dressing or sauce contains peanuts."),
      h("asian dressing", "possible", "Some Asian-style dressings contain peanuts."),
      h("sesame ginger dressing", "possible", "Some sesame-ginger dressings contain peanut."),
      h("pesto", "possible", "Some pesto recipes use peanuts or other nuts."),
      h("chili crisp", "possible", "Some chili crisp/chili oil products contain peanuts."),
      h("egg roll", "possible", "Some egg rolls contain peanuts or are fried in peanut oil."),
      h("spring roll", "possible", "Some spring rolls are served with peanut sauce."),
      h("granola", "possible", "Some granola contains peanuts or is made alongside them."),
      h("nougat", "possible", "Nougat sometimes contains peanuts."),
      h("energy bar", "possible", "Many energy and protein bars contain peanuts."),
      h("protein bar", "possible", "Many protein bars contain peanuts."),
      h("candy bar", "possible", "Many candy bars contain peanuts."),
      h("cookie", "possible", "Cookies may contain peanuts or be made alongside them."),
      h("brownie", "possible", "Brownies may contain nuts."),
      h("african stew", "common", "West African stews are often made with peanuts."),
    ],
    exclude: [],
  },
  tree_nut: {
    label: "Tree nuts",
    fda_major: true,
    terms: ["almond", "almonds", "cashew", "cashews", "walnut", "walnuts", "pecan", "pecans", "pistachio", "pistachios", "hazelnut", "hazelnuts", "filbert", "macadamia", "brazil nut", "pine nut", "pine nuts", "pignoli", "chestnut", "chestnuts", "praline", "marzipan", "nutella", "gianduja", "almond milk", "almond flour", "almond butter", "cashew butter", "nut butter", "mixed nuts", "nuts"],
    derived: ["almond milk", "almond flour", "almond extract", "walnut oil", "hazelnut spread", "nut butter", "almond butter"],
    hidden: [
      h("pesto", "standard", "Classic pesto contains pine nuts."),
      h("baklava", "standard", "Baklava is made with walnuts or pistachios."),
      h("marzipan", "standard", "Marzipan is made from almonds."),
      h("frangipane", "standard", "Frangipane is made from almonds."),
      h("korma", "common", "Korma often contains cashews or almonds."),
      h("biscotti", "common", "Biscotti often contain almonds."),
      h("granola", "common", "Granola often contains nuts."),
      h("trail mix", "standard", "Trail mix usually contains tree nuts."),
      h("amaretto", "possible", "Amaretto may be almond-flavored or almond-based."),
      h("mole", "possible", "Some mole sauces contain almonds."),
      h("nougat", "possible", "Nougat often contains nuts."),
      h("muesli", "common", "Muesli often contains nuts."),
      h("brownie", "possible", "Brownies may contain walnuts."),
      h("banana bread", "possible", "Banana bread may contain walnuts."),
      h("waldorf", "standard", "Waldorf salad contains walnuts."),
    ],
    exclude: ["nutmeg", "water chestnut", "water chestnuts", "butternut", "doughnut", "donut", "coconut", "nut-free", "nut free", "peanut", "peanuts", "beer nuts", "pine nut free"],
  },
  crustacean_shellfish: {
    label: "Crustacean shellfish",
    fda_major: true,
    terms: ["shrimp", "prawn", "prawns", "crab", "crabs", "lobster", "crayfish", "crawfish", "langoustine", "scampi", "krill", "shellfish", "shrimp paste", "dried shrimp", "crab meat"],
    derived: ["shrimp paste", "shrimp powder", "crab extract", "lobster stock", "shellfish stock", "seafood stock"],
    hidden: [
      h("seafood", "common", "Seafood dishes often include shellfish."),
      h("paella", "common", "Paella often contains shrimp or prawns."),
      h("gumbo", "common", "Gumbo often contains shrimp or crab."),
      h("jambalaya", "common", "Jambalaya often contains shrimp."),
      h("bouillabaisse", "standard", "Bouillabaisse usually contains shellfish."),
      h("cioppino", "standard", "Cioppino contains crab and shrimp."),
      h("seafood boil", "standard", "A seafood boil contains shellfish."),
      h("surimi", "common", "Surimi (imitation crab) is fish-based and often contains crab extract or flavoring."),
      h("imitation crab", "common", "Imitation crab is fish-based and often contains crab extract or flavoring."),
      h("xo sauce", "standard", "XO sauce is made with dried shrimp and scallops."),
      h("tom yum", "common", "Tom yum soup often contains shrimp."),
      h("laksa", "common", "Laksa often contains shrimp or shrimp paste."),
      h("bisque", "common", "Bisques are often lobster, crab or shrimp."),
      h("pad thai", "common", "Pad thai often contains shrimp or dried shrimp."),
      h("thai curry", "common", "Thai curry pastes often contain shrimp paste."),
      h("curry paste", "possible", "Thai-style curry pastes may contain shrimp paste."),
      h("fish sauce", "possible", "Some fish sauces contain shellfish."),
      h("kimchi", "possible", "Some kimchi contains salted shrimp."),
      h("sushi", "possible", "Sushi may contain shrimp or crab."),
      h("dumpling", "possible", "Some dumplings contain shrimp."),
      h("fried rice", "possible", "Fried rice may contain shrimp."),
      h("spring roll", "possible", "Some spring rolls contain shrimp."),
      h("old bay", "possible", "Often used on shellfish; check for shared preparation."),
    ],
    exclude: ["shrimp-free", "shellfish-free", "seafood-free"],
  },
  mollusk: {
    label: "Molluscan shellfish",
    fda_major: false,
    terms: ["clam", "clams", "mussel", "mussels", "oyster", "oysters", "scallop", "scallops", "squid", "calamari", "octopus", "snail", "escargot", "abalone", "cuttlefish", "conch", "whelk", "oyster sauce", "clam juice", "shellfish"],
    derived: ["oyster sauce", "clam juice", "clam broth"],
    hidden: [
      h("seafood", "common", "Seafood dishes often include mussels, clams or squid."),
      h("paella", "common", "Paella often contains mussels or clams."),
      h("chowder", "common", "Chowders are often made with clams."),
      h("cioppino", "standard", "Cioppino contains clams and mussels."),
      h("bouillabaisse", "standard", "Bouillabaisse usually contains mussels or clams."),
      h("vongole", "standard", "Vongole means clams."),
      h("xo sauce", "standard", "XO sauce contains dried scallops."),
      h("seafood boil", "common", "Seafood boils often include clams or mussels."),
      h("stir fry", "possible", "Some stir-fry sauces contain oyster sauce."),
      h("hoisin", "possible", "Some hoisin-style sauces contain oyster extract."),
    ],
    exclude: ["oyster mushroom", "oyster mushrooms", "oyster crackers", "shellfish-free", "seafood-free"],
    note: "Mollusks are shellfish, but US allergen labeling rules cover only crustacean shellfish, so labels may not declare them.",
  },
  fish: {
    label: "Fish",
    fda_major: true,
    terms: ["fish", "anchovy", "anchovies", "salmon", "tuna", "cod", "tilapia", "halibut", "trout", "sardine", "sardines", "mackerel", "haddock", "pollock", "catfish", "sea bass", "snapper", "swordfish", "flounder", "sole", "herring", "mahi", "perch", "pike", "whitefish", "bonito", "fish sauce", "nuoc mam", "fish stock", "caviar", "roe", "lox", "smoked salmon", "dashi"],
    derived: ["fish sauce", "fish stock", "anchovy paste", "fish oil", "bonito flakes", "dashi"],
    hidden: [
      h("worcestershire", "standard", "Most Worcestershire sauce contains anchovies (fish)."),
      h("caesar", "standard", "Caesar dressing is traditionally made with anchovies."),
      h("puttanesca", "standard", "Puttanesca sauce contains anchovies."),
      h("pad thai", "standard", "Pad thai is made with fish sauce."),
      h("tapenade", "common", "Tapenade often contains anchovies."),
      h("surimi", "standard", "Surimi (imitation crab) is made from fish."),
      h("imitation crab", "standard", "Imitation crab is made from fish."),
      h("bouillabaisse", "standard", "Bouillabaisse is a fish stew."),
      h("cioppino", "standard", "Cioppino contains fish."),
      h("thai curry", "common", "Thai curries are often seasoned with fish sauce."),
      h("green papaya salad", "standard", "Green papaya salad is dressed with fish sauce."),
      h("sushi", "common", "Sushi often contains raw or cooked fish."),
      h("kimchi", "possible", "Some kimchi contains fish sauce."),
      h("miso soup", "common", "Miso soup is usually made with fish-based dashi."),
      h("fish and chips", "standard", "Fish and chips contains fish."),
    ],
    exclude: ["fish-free", "shellfish", "fish sauce-free"],
  },
  milk: {
    label: "Milk",
    fda_major: true,
    terms: ["milk", "cream", "heavy cream", "whipping cream", "half and half", "butter", "buttermilk", "cheese", "parmesan", "cheddar", "mozzarella", "ricotta", "feta", "cottage cheese", "cream cheese", "gouda", "brie", "swiss cheese", "provolone", "monterey jack", "pecorino", "goat cheese", "yogurt", "yoghurt", "greek yogurt", "kefir", "ghee", "whey", "casein", "caseinate", "lactose", "sour cream", "ice cream", "custard", "paneer", "curd", "queso", "alfredo", "bechamel", "milk chocolate", "condensed milk", "evaporated milk", "creme fraiche"],
    derived: ["whey", "casein", "caseinate", "lactose", "ghee", "butterfat", "milk powder", "milk solids"],
    hidden: [
      h("alfredo", "standard", "Alfredo sauce is made with butter, cream and parmesan."),
      h("mac and cheese", "standard", "Macaroni and cheese contains milk and cheese."),
      h("pizza", "standard", "Pizza is usually topped with cheese."),
      h("lasagna", "standard", "Lasagna usually contains cheese."),
      h("quiche", "standard", "Quiche contains milk or cream and cheese."),
      h("gratin", "standard", "Gratins contain cream and cheese."),
      h("chowder", "standard", "Chowders are usually cream-based."),
      h("ranch", "standard", "Ranch dressing is made with buttermilk."),
      h("caesar", "standard", "Caesar dressing contains parmesan."),
      h("pesto", "standard", "Pesto usually contains parmesan."),
      h("tzatziki", "standard", "Tzatziki is made with yogurt."),
      h("pancake", "standard", "Pancakes are usually made with milk and butter."),
      h("waffle", "standard", "Waffles are usually made with milk and butter."),
      h("french toast", "standard", "French toast is made with milk."),
      h("mashed potato", "common", "Mashed potatoes usually contain butter and milk."),
      h("risotto", "common", "Risotto is usually finished with butter and parmesan."),
      h("korma", "common", "Korma often contains cream or yogurt."),
      h("creamy", "common", "Creamy sauces and soups usually contain dairy."),
      h("scrambled egg", "common", "Scrambled eggs are often made with milk or butter."),
      h("cake", "common", "Cakes usually contain milk or butter."),
      h("muffin", "common", "Muffins usually contain milk or butter."),
      h("chocolate", "common", "Milk chocolate contains milk."),
      h("smoothie", "possible", "Smoothies often contain milk or yogurt."),
    ],
    exclude: ["coconut milk", "almond milk", "oat milk", "soy milk", "rice milk", "cashew milk", "cocoa butter", "peanut butter", "apple butter", "nut butter", "almond butter", "sunflower seed butter", "seed butter", "cashew butter", "butternut", "butter beans", "buttercup squash", "cream of tartar", "dairy-free", "non-dairy", "vegan cheese", "coconut cream", "coconut yogurt", "ice cream bean", "milk thistle"],
  },
  egg: {
    label: "Egg",
    fda_major: true,
    terms: ["egg", "eggs", "egg white", "egg whites", "egg yolk", "albumin", "albumen", "mayonnaise", "mayo", "meringue", "aioli", "hollandaise", "custard", "eggnog", "frittata", "omelet", "omelette", "egg noodles", "egg salad"],
    derived: ["albumin", "lysozyme", "ovalbumin", "egg powder", "mayonnaise"],
    hidden: [
      h("quiche", "standard", "Quiche is made with eggs."),
      h("pancake", "standard", "Pancakes are usually made with eggs."),
      h("waffle", "standard", "Waffles are usually made with eggs."),
      h("french toast", "standard", "French toast is made with eggs."),
      h("carbonara", "standard", "Carbonara sauce is made with eggs."),
      h("fried rice", "standard", "Fried rice usually contains egg."),
      h("pad thai", "standard", "Pad thai usually contains egg."),
      h("tartar sauce", "standard", "Tartar sauce is mayonnaise-based (egg)."),
      h("caesar", "common", "Caesar dressing is often made with egg yolk."),
      h("ranch", "common", "Ranch dressing is often mayonnaise-based (egg)."),
      h("coleslaw", "common", "Coleslaw dressing is often mayonnaise-based (egg)."),
      h("potato salad", "common", "Potato salad is often made with mayonnaise and egg."),
      h("tuna salad", "common", "Tuna salad is usually made with mayonnaise (egg)."),
      h("chicken salad", "common", "Chicken salad is usually made with mayonnaise (egg)."),
      h("meatball", "common", "Meatballs are often bound with egg."),
      h("meatloaf", "common", "Meatloaf is usually bound with egg."),
      h("crab cake", "standard", "Crab cakes are bound with egg and mayonnaise."),
      h("breaded", "common", "Breaded foods often use an egg wash."),
      h("battered", "common", "Batter often contains egg."),
      h("fresh pasta", "common", "Fresh pasta is often made with eggs."),
      h("cake", "standard", "Cakes are usually made with eggs."),
      h("muffin", "standard", "Muffins are usually made with eggs."),
      h("cookie", "common", "Cookies are usually made with eggs."),
      h("brownie", "standard", "Brownies are usually made with eggs."),
      h("dumpling", "possible", "Some dumpling wrappers contain egg."),
    ],
    exclude: ["eggplant", "egg-free", "eggless", "egg free"],
  },
  wheat: {
    label: "Wheat",
    fda_major: true,
    terms: ["wheat", "flour", "all-purpose flour", "bread", "breadcrumbs", "bread crumbs", "panko", "pasta", "spaghetti", "fettuccine", "linguine", "penne", "macaroni", "rigatoni", "lasagna noodles", "egg noodles", "couscous", "bulgur", "semolina", "durum", "farro", "spelt", "seitan", "cracker", "crackers", "flour tortilla", "pita", "bagel", "croutons", "roux", "soy sauce", "bun", "roll", "english muffin", "biscuit", "pie crust", "wheat germ", "orzo", "udon", "ramen", "matzo"],
    derived: ["wheat starch", "hydrolyzed wheat protein", "wheat germ", "semolina", "farina", "graham"],
    hidden: [
      h("teriyaki", "standard", "Teriyaki sauce is usually made with wheat-containing soy sauce."),
      h("breaded", "standard", "Breaded foods use wheat flour or breadcrumbs."),
      h("battered", "standard", "Batter is usually made with wheat flour."),
      h("pizza", "standard", "Pizza crust is made with wheat flour."),
      h("lasagna", "standard", "Lasagna noodles are made with wheat."),
      h("pancake", "standard", "Pancakes are made with wheat flour."),
      h("waffle", "standard", "Waffles are made with wheat flour."),
      h("french toast", "standard", "French toast is made with bread."),
      h("sandwich", "standard", "Sandwich bread contains wheat."),
      h("burger", "common", "Burger buns contain wheat."),
      h("dumpling", "standard", "Dumpling wrappers are usually wheat-based."),
      h("gravy", "common", "Gravy is often thickened with wheat flour."),
      h("cake", "standard", "Cakes are made with wheat flour."),
      h("muffin", "standard", "Muffins are made with wheat flour."),
      h("cookie", "standard", "Cookies are usually made with wheat flour."),
      h("brownie", "standard", "Brownies are usually made with wheat flour."),
      h("pie", "common", "Pie crust is usually made with wheat flour."),
      h("stir fry", "common", "Stir-fry sauces often contain wheat-based soy sauce."),
      h("noodles", "common", "Many noodles are wheat-based (rice noodles are not)."),
      h("tortilla", "possible", "Flour tortillas contain wheat (corn tortillas do not)."),
      h("couscous", "standard", "Couscous is made from wheat."),
    ],
    exclude: ["buckwheat", "gluten-free", "wheat-free", "rice noodles", "corn tortilla", "corn tortillas", "rice paper", "cornbread mix free", "chickpea pasta", "rice pasta", "lentil pasta", "gluten free"],
  },
  gluten: {
    label: "Gluten (wheat, barley, rye)",
    fda_major: false,
    terms: ["gluten", "barley", "rye", "malt", "malt vinegar", "brewer's yeast", "beer", "triticale"],
    derived: ["malt extract", "malt flavoring", "barley malt"],
    hidden: [h("oats", "possible", "Oats are often cross-contacted with wheat unless labeled gluten-free.")],
    exclude: ["gluten-free", "gluten free", "maltodextrin"],
    includes: ["wheat"],
  },
  soy: {
    label: "Soy",
    fda_major: true,
    terms: ["soy", "soya", "soybean", "soybeans", "edamame", "tofu", "tempeh", "miso", "soy sauce", "tamari", "shoyu", "soy milk", "soy protein", "textured vegetable protein", "tvp", "soy lecithin", "natto", "soybean oil"],
    derived: ["soy lecithin", "soy protein isolate", "hydrolyzed soy protein", "soybean oil"],
    hidden: [
      h("teriyaki", "standard", "Teriyaki sauce is made with soy sauce."),
      h("hoisin", "standard", "Hoisin sauce contains soybeans."),
      h("ponzu", "standard", "Ponzu contains soy sauce."),
      h("fried rice", "standard", "Fried rice is usually seasoned with soy sauce."),
      h("stir fry", "common", "Stir-fries are usually seasoned with soy sauce."),
      h("asian dressing", "common", "Asian-style dressings usually contain soy sauce."),
      h("sesame ginger dressing", "common", "Sesame-ginger dressings usually contain soy sauce."),
      h("veggie burger", "common", "Many veggie burgers contain soy."),
      h("vegetable oil", "possible", "Vegetable oil is often soybean oil (highly refined soybean oil is exempt from allergen labeling)."),
      h("edamame", "standard", "Edamame are soybeans."),
    ],
    exclude: ["soy-free", "soy free"],
  },
  sesame: {
    label: "Sesame",
    fda_major: true,
    terms: ["sesame", "sesame oil", "sesame seeds", "tahini", "halva", "halvah", "gomasio", "benne"],
    derived: ["sesame oil", "tahini", "sesame flour"],
    hidden: [
      h("hummus", "standard", "Hummus is made with tahini (sesame)."),
      h("baba ganoush", "standard", "Baba ganoush is made with tahini (sesame)."),
      h("za'atar", "standard", "Za'atar contains sesame seeds."),
      h("zaatar", "standard", "Za'atar contains sesame seeds."),
      h("furikake", "common", "Furikake usually contains sesame seeds."),
      h("falafel", "common", "Falafel is often served with tahini sauce."),
      h("sesame ginger dressing", "standard", "Sesame-ginger dressing contains sesame."),
      h("asian dressing", "common", "Asian-style dressings often contain sesame oil."),
      h("stir fry", "possible", "Some stir-fries use sesame oil."),
      h("sushi", "possible", "Some sushi is topped with sesame seeds."),
      h("bagel", "possible", "Some bagels are topped with sesame seeds."),
      h("bun", "possible", "Some buns are topped with sesame seeds."),
      h("burger", "possible", "Burger buns are often topped with sesame seeds."),
    ],
    exclude: ["sesame-free"],
  },
};

export const GROUP_KEYS = Object.keys(ALLERGEN_GROUPS);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const termRe = (term) => new RegExp(`(^|[^\\p{L}])${escapeRe(term)}(e?s)?([^\\p{L}]|$)`, "u");
const reCache = new Map();
const re = (term) => {
  if (!reCache.has(term)) reCache.set(term, termRe(term));
  return reCache.get(term);
};

/** Does normalized text contain the term as a whole word/phrase (plural tolerant)? */
export function containsTerm(text, term) {
  return re(normalizeText(term)).test(text);
}

/** Text with excluded look-alike phrases removed (e.g. "coconut milk" for milk, "eggplant" for egg). */
function stripExcluded(text, group) {
  let t = text;
  for (const ex of group.exclude ?? []) {
    const n = normalizeText(ex);
    if (t.includes(n)) t = t.split(n).join(" ");
  }
  return t;
}

/** Map a documented allergy/restriction substance to allergen groups (or a custom term group). */
export function groupsForSubstance(substance) {
  const s = normalizeText(substance);
  const out = new Set();
  if (/peanut|groundnut|arachis/.test(s)) out.add("peanut");
  if (/tree ?nuts?|almond|cashew|walnut|pecan|pistachio|hazelnut|macadamia|brazil nut|pine nut/.test(s)) out.add("tree_nut");
  if (/^nuts?$|\bnut allerg|\ball nuts\b/.test(s)) {
    out.add("tree_nut");
    out.add("peanut");
  }
  if (/shellfish|seafood/.test(s)) {
    out.add("crustacean_shellfish");
    out.add("mollusk");
  }
  if (/shrimp|prawn|crab|lobster|crayfish|crawfish|crustacean/.test(s)) out.add("crustacean_shellfish");
  if (/clam|mussel|oyster|scallop|squid|calamari|octopus|mollus/.test(s)) out.add("mollusk");
  if (/\bfish\b|finfish|finned fish|salmon|tuna|\bcod\b|anchov|tilapia/.test(s.replace(/shellfish/g, " "))) out.add("fish");
  if (/\bmilk\b|dairy|lactose|casein|\bwhey\b|cow'?s milk/.test(s)) out.add("milk");
  if (/\beggs?\b/.test(s)) out.add("egg");
  if (/\bwheat\b/.test(s)) out.add("wheat");
  if (/gluten|celiac|coeliac/.test(s)) {
    out.add("gluten");
    out.add("wheat");
  }
  if (/\bsoy|soya|soybean/.test(s)) out.add("soy");
  if (/sesame|tahini/.test(s)) out.add("sesame");
  return [...out];
}

/** Custom group for a substance that is not one of the known groups (e.g. "strawberries"). */
function customGroup(substance) {
  const base = normalizeText(substance)
    .replace(/\(.*?\)/g, " ")
    .replace(/\b(allergy|allergic|intolerance|sensitivity|to|food|severe|mild)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const singular = base.replace(/ies$/, "y").replace(/(?<!s)s$/, "");
  const terms = [...new Set([base, singular].filter((t) => t.length >= 3))];
  return { label: substance, fda_major: false, terms, derived: [], hidden: [], exclude: [], custom: true };
}

/**
 * Find allergen hits for one ingredient.
 * @param {{name:string, confidence:string}} ingredient
 * @param {string} groupKey or a custom group object
 * @returns {null | {level:string, match:string, derived:boolean, hidden_note?:string}}
 */
export function ingredientHit(ingredient, group) {
  const text = stripExcluded(normalizeText(ingredient.name), group);
  if (!text.trim()) return null;
  const groups = [group, ...(group.includes ?? []).map((k) => ALLERGEN_GROUPS[k])];
  for (const g of groups) {
    // Longest matching term wins, so "peanut oil" is reported as a derived ingredient, not just "peanut".
    const match = [...g.terms, ...(g.derived ?? [])].filter((term) => re(normalizeText(term)).test(text)).sort((a, b) => b.length - a.length)[0];
    if (match) return { level: ingredient.confidence, match, derived: (g.derived ?? []).includes(match) };
  }
  for (const g of groups) {
    for (const hid of g.hidden ?? []) {
      if (re(normalizeText(hid.term)).test(text)) return { level: weaker(ingredient.confidence, hid.level), match: hid.term, hidden: true, hidden_note: hid.note };
    }
  }
  return null;
}

/** All allergen groups that an ingredient matches (used for substitutions and labels). */
export function groupsInIngredient(name) {
  const out = [];
  for (const [k, g] of Object.entries(ALLERGEN_GROUPS)) {
    const hit = ingredientHit({ name, confidence: "stated" }, g);
    if (hit) out.push({ group: k, ...hit });
  }
  return out;
}

// ---------------------------------------------------------------- patient profile

/**
 * Documented allergies/intolerances (food or other) and allergen-avoidance diet orders, mapped to groups.
 * Medication allergies are not food rules and are not used here.
 */
export function patientAllergenRules(db, patientId) {
  const allergies = plainAll(
    db
      .prepare("SELECT * FROM allergies WHERE patient_id = ? AND category IN ('food','other') AND record_status IN ('active','needs_review','conflict') ORDER BY created_at")
      .all(patientId),
  );
  const diet = plainAll(
    db
      .prepare("SELECT * FROM dietary_restrictions WHERE patient_id = ? AND kind = 'allergen_avoidance' AND record_status IN ('active','needs_review','conflict') ORDER BY created_at")
      .all(patientId),
  );
  const rules = [];
  for (const a of allergies) {
    const intolerance = /intoleran|sensitiv/.test(normalizeText(`${a.substance} ${a.reaction ?? ""} ${a.notes ?? ""}`));
    const keys = groupsForSubstance(a.substance);
    const groups = keys.length ? keys.map((k) => ({ key: k, group: ALLERGEN_GROUPS[k] })) : [{ key: `custom:${normalizeText(a.substance)}`, group: customGroup(a.substance) }];
    rules.push({
      source_table: "allergies",
      source_id: a.id,
      substance: a.substance,
      reaction: a.reaction,
      severity: a.severity,
      kind: intolerance ? "intolerance" : "allergy",
      record_status: a.record_status,
      groups,
      citations: citationsFor(db, "allergies", a.id),
    });
  }
  for (const d of diet) {
    const keys = groupsForSubstance(d.description);
    if (!keys.length) continue;
    rules.push({
      source_table: "dietary_restrictions",
      source_id: d.id,
      substance: d.description,
      reaction: null,
      severity: null,
      kind: "allergy",
      record_status: d.record_status,
      groups: keys.map((k) => ({ key: k, group: ALLERGEN_GROUPS[k] })),
      citations: citationsFor(db, "dietary_restrictions", d.id),
    });
  }
  return rules;
}

// ---------------------------------------------------------------- medication-food rules

/** Maps documented phrases to the foods they name. Each entry only activates when the patient's records mention it. */
export const MED_FOOD_TRIGGERS = [
  {
    key: "grapefruit",
    label: "Grapefruit",
    match: /grapefruit/,
    terms: ["grapefruit", "grapefruit juice"],
    hidden: [h("citrus juice blend", "possible", "Citrus juice blends may contain grapefruit.")],
  },
  {
    key: "potassium_salt_substitute",
    label: "Potassium-containing salt substitutes",
    match: /salt substitute|potassium chloride|potassium[- ]containing salt|potassium salt|salt replacer|lite salt/,
    terms: ["salt substitute", "potassium chloride", "lite salt", "light salt", "losalt", "lo salt", "nosalt", "nu-salt", "nu salt", "half salt", "salt alternative", "potassium salt", "morton lite salt"],
    hidden: [h("low sodium salt", "common", "'Low-sodium salt' products usually replace sodium with potassium chloride."), h("reduced sodium salt", "common", "'Reduced-sodium salt' products usually contain potassium chloride.")],
  },
  {
    key: "alcohol",
    label: "Alcohol",
    match: /alcohol|ethanol|alcoholic/,
    terms: ["alcohol", "wine", "beer", "vodka", "rum", "whiskey", "whisky", "bourbon", "gin", "tequila", "brandy", "liqueur", "sherry", "sake", "champagne", "prosecco", "hard cider", "cocktail", "cooking wine", "marsala", "mirin"],
    hidden: [h("vodka sauce", "standard", "Vodka sauce is made with vodka."), h("beer-battered", "standard", "Beer batter contains beer."), h("beer battered", "standard", "Beer batter contains beer."), h("tiramisu", "common", "Tiramisu usually contains liqueur or marsala."), h("rum cake", "standard", "Rum cake contains rum."), h("coq au vin", "standard", "Coq au vin is cooked in wine."), h("scampi", "common", "Scampi sauce is often made with white wine."), h("teriyaki", "possible", "Some teriyaki sauces contain mirin or sake.")],
    note: "Cooking reduces but does not reliably remove alcohol.",
  },
  {
    key: "vitamin_k",
    label: "Vitamin K-rich foods",
    match: /vitamin k|leafy green|green leafy/,
    terms: ["kale", "spinach", "collard greens", "swiss chard", "turnip greens", "mustard greens", "broccoli", "brussels sprouts", "parsley"],
    hidden: [],
    always_verify: true,
  },
  {
    key: "high_potassium",
    label: "High-potassium foods",
    match: /high[- ]potassium|potassium[- ]rich|foods? (high|rich) in potassium/,
    terms: ["banana", "potato", "sweet potato", "orange juice", "avocado", "spinach", "dried apricot", "cantaloupe", "coconut water", "tomato sauce"],
    hidden: [],
    always_verify: true,
  },
  {
    key: "dairy_calcium",
    label: "Dairy or calcium (timing)",
    match: /\bdairy\b|\bmilk\b|calcium|antacid/,
    terms: ["milk", "yogurt", "cheese", "calcium-fortified", "calcium supplement", "antacid"],
    hidden: [],
    always_verify: true,
    timing: true,
  },
  {
    key: "tyramine",
    label: "Tyramine-rich foods",
    match: /tyramine|aged cheese|cured meat/,
    terms: ["aged cheese", "parmesan", "aged cheddar", "blue cheese", "salami", "pepperoni", "soy sauce", "miso", "sauerkraut", "kimchi"],
    hidden: [],
    always_verify: true,
  },
  { key: "licorice", label: "Licorice", match: /licorice|liquorice/, terms: ["licorice", "liquorice"], hidden: [] },
  { key: "caffeine", label: "Caffeine", match: /caffeine|coffee/, terms: ["coffee", "espresso", "energy drink", "cola", "black tea", "green tea"], hidden: [], always_verify: true },
];

const AVOID_CUE = /\b(avoid|avoiding|do not|don't|dont|never|no|not with|without|must not|should not|stop)\b/;
const CAUTION_CUE = /\b(limit|restrict|caution|careful|interact|interaction|interacts|separate|apart|away from|hours (before|after)|consistent|moderate|minimi[sz]e|check with)\b/;

/**
 * Does documented text restrict the trigger food? Looks only at sentences that mention the
 * trigger, so "No fluid restriction. One cup of coffee at breakfast." is not a coffee rule.
 * @returns {'avoid'|'verify'|null}
 */
export function triggerCue(text, trig) {
  let found = null;
  for (const sentence of normalizeText(text).split(/[.;!?](?:\s+|$)|\n/)) {
    if (!trig.match.test(sentence)) continue;
    if (AVOID_CUE.test(sentence)) return "avoid";
    if (CAUTION_CUE.test(sentence)) found = "verify";
  }
  return found;
}

/**
 * Medication-food rules derived only from documented text: dietary_restrictions (kind
 * medication_food) and the food/special instructions of current medications.
 */
export function patientMedicationFoodRules(db, patientId, { today = null } = {}) {
  const sources = [];
  for (const d of plainAll(
    db
      .prepare(
        `SELECT r.*, m.name AS med_name FROM dietary_restrictions r LEFT JOIN medications m ON m.id = r.related_medication_id
         WHERE r.patient_id = ? AND r.kind = 'medication_food' AND r.record_status IN ('active','needs_review','conflict')`,
      )
      .all(patientId),
  )) {
    sources.push({ table: "dietary_restrictions", id: d.id, text: d.description, medication: d.med_name ?? null, medication_id: d.related_medication_id ?? null, record_status: d.record_status });
  }
  const meds = plainAll(
    db
      .prepare(
        `SELECT * FROM medications WHERE patient_id = ? AND record_status IN ('active','needs_review','conflict')
         AND (food_instructions IS NOT NULL OR special_instructions IS NOT NULL)`,
      )
      .all(patientId),
  ).filter((m) => !(today && ((m.discontinued_date && m.discontinued_date <= today) || (m.end_date && m.end_date < today))));
  for (const m of meds) {
    for (const field of ["food_instructions", "special_instructions"]) {
      if (m[field]) sources.push({ table: "medications", id: m.id, field, text: m[field], medication: m.name, medication_id: m.id, record_status: m.record_status });
    }
  }
  const rules = [];
  const seen = new Set();
  for (const src of sources) {
    for (const trig of MED_FOOD_TRIGGERS) {
      // e.g. "take with milk" is an administration instruction, not a restriction
      const cue = triggerCue(src.text, trig);
      if (!cue) continue;
      const avoid = cue === "avoid";
      const dedupe = `${trig.key}|${src.medication_id ?? src.id}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      rules.push({
        key: trig.key,
        label: trig.label,
        trigger: trig,
        strength: avoid && !trig.always_verify ? "avoid" : "verify",
        timing: Boolean(trig.timing),
        documented_text: src.text,
        medication: src.medication,
        medication_id: src.medication_id,
        source_table: src.table,
        source_id: src.id,
        record_status: src.record_status,
        citations: citationsFor(db, src.table, src.id),
      });
    }
  }
  return rules;
}

/** Hit for an ingredient against one medication-food rule. */
export function medicationFoodHit(ingredient, rule) {
  const text = normalizeText(ingredient.name);
  for (const term of rule.trigger.terms) if (re(normalizeText(term)).test(text)) return { level: ingredient.confidence, match: term };
  for (const hid of rule.trigger.hidden ?? []) if (re(normalizeText(hid.term)).test(text)) return { level: weaker(ingredient.confidence, hid.level), match: hid.term, hidden_note: hid.note };
  return null;
}

export const CROSS_CONTACT_NOTE =
  "This is not a safety guarantee. Restaurant and packaged foods can contain unlisted ingredients or be prepared alongside allergens (cross-contact). Check labels and ask how food was prepared.";
