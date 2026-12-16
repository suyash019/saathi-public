// Built-in food reference data (synthetic, approximate). Used for:
//  - recognizing foods in short meal descriptions (mock/offline mode),
//  - rough per-serving nutrition estimates (carbohydrate g, sodium mg) labeled as estimates,
//  - grocery store categories,
//  - the dish dictionary that maps common dishes to likely ingredients with confidence levels.
// Values are typical home-style servings rounded from public nutrition references. They are
// estimates only and are always labeled with their source.
import { normalizeText } from "../lib/util.js";

export const REFERENCE_SOURCE = "Built-in reference table (approximate, typical serving)";

export const STORE_CATEGORIES = {
  produce: "Produce",
  meat_seafood: "Meat & seafood",
  dairy_eggs: "Dairy & eggs",
  bakery: "Bread & bakery",
  grains_pasta: "Grains, pasta & cereal",
  canned_jarred: "Canned & jarred",
  frozen: "Frozen",
  spices: "Spices & seasonings",
  oils_condiments: "Oils, vinegars & condiments",
  snacks: "Snacks & sweets",
  beverages: "Beverages",
  other: "Other",
};
export const CATEGORY_ORDER = Object.keys(STORE_CATEGORIES);

// name | category | carbs g | sodium mg | serving | flags
// flags: high_sodium, sugary, beverage, soup, protein:<poultry|beef|pork|fish|shellfish|lamb>
const FOOD_TABLE = `
lettuce|produce|2|10|2 cups|
romaine|produce|2|10|2 cups|
mixed greens|produce|2|20|2 cups|
spinach|produce|1|24|1 cup raw|
baby spinach|produce|1|24|1 cup raw|
kale|produce|1|15|1 cup raw|
arugula|produce|1|5|1 cup|
cabbage|produce|5|16|1 cup|
tomato|produce|5|6|1 medium|
cherry tomatoes|produce|3|4|1/2 cup|
cucumber|produce|2|1|1/2 cup|
carrot|produce|6|40|1/2 cup|
celery|produce|1|32|1 stalk|
onion|produce|4|2|1/4 cup|
red onion|produce|4|2|1/4 cup|
green onion|produce|1|2|2 tbsp|
scallion|produce|1|2|2 tbsp|
shallot|produce|2|1|1 tbsp|
garlic|produce|1|0|1 clove|
ginger|produce|1|1|1 tsp|
bell pepper|produce|4|3|1/2 cup|
jalapeno|produce|1|0|1 pepper|
broccoli|produce|6|30|1 cup|
cauliflower|produce|5|30|1 cup|
zucchini|produce|4|10|1 cup|
yellow squash|produce|4|2|1 cup|
butternut squash|produce|16|6|1 cup|
green beans|produce|8|6|1 cup|
asparagus|produce|4|2|6 spears|
brussels sprouts|produce|11|25|1 cup|
mushroom|produce|2|3|1/2 cup|
eggplant|produce|8|2|1 cup|
beet|produce|10|80|1/2 cup|
potato|produce|37|17|1 medium|
sweet potato|produce|24|70|1 medium|
corn|produce|15|0|1/2 cup|
peas|produce|11|4|1/2 cup|
avocado|produce|6|7|1/2 avocado|
apple|produce|25|2|1 medium|
banana|produce|27|1|1 medium|
orange|produce|15|0|1 medium|
grapefruit|produce|13|0|1/2 fruit|
strawberries|produce|11|1|1 cup|
blueberries|produce|21|1|1 cup|
raspberries|produce|15|1|1 cup|
berries|produce|15|1|1 cup|
grapes|produce|27|3|1 cup|
pear|produce|27|2|1 medium|
peach|produce|15|0|1 medium|
cantaloupe|produce|13|25|1 cup|
melon|produce|13|25|1 cup|
watermelon|produce|11|2|1 cup|
pineapple|produce|22|2|1 cup|
lemon|produce|1|0|1 tbsp juice|
lime|produce|1|0|1 tbsp juice|
basil|produce|0|0|1 tbsp|
parsley|produce|0|5|1 tbsp|
cilantro|produce|0|1|1 tbsp|
dill|produce|0|1|1 tbsp|
mint|produce|0|0|1 tbsp|
fresh herbs|produce|0|0|1 tbsp|
herbs|produce|0|0|1 tbsp|
okra|produce|7|8|1/2 cup|
kiwi|produce|10|2|1 fruit|
mango|produce|25|2|1 cup|
plum|produce|8|0|1 fruit|
cherries|produce|19|0|1 cup|
squash|produce|8|2|1 cup|
spaghetti squash|produce|7|17|1 cup cooked|
zucchini noodles|produce|4|10|1 cup|
cauliflower rice|produce|5|30|1 cup|
bean sprouts|produce|6|6|1 cup|
leek|produce|6|9|1/2 cup|
radish|produce|2|20|1/2 cup|
applesauce|canned_jarred|14|0|1/2 cup unsweetened|
unsweetened applesauce|canned_jarred|14|0|1/2 cup|
liver|meat_seafood|4|70|3 oz|
nutritional yeast|spices|3|5|2 tbsp|
coconut aminos|oils_condiments|1|270|1 tbsp|
evaporated skim milk|dairy_eggs|7|75|1/4 cup|
reduced-fat cheese|dairy_eggs|1|200|1 oz|
oat flour|grains_pasta|20|1|1/4 cup|
almond flour|grains_pasta|6|0|1/4 cup|
chickpea pasta|grains_pasta|32|40|2 oz dry|
saffron|spices|0|0|pinch|
garam masala|spices|1|1|1 tsp|
tamarind|canned_jarred|8|4|1 tbsp paste|
nori|other|1|10|1 sheet|
lemon juice|produce|1|0|1 tbsp|
lime juice|produce|1|0|1 tbsp|
chicken breast|meat_seafood|0|75|4 oz cooked|protein:poultry
chicken thigh|meat_seafood|0|90|4 oz cooked|protein:poultry
chicken|meat_seafood|0|80|4 oz cooked|protein:poultry
rotisserie chicken|meat_seafood|0|400|4 oz|protein:poultry
fried chicken|meat_seafood|12|700|2 pieces|protein:poultry,high_sodium
ground turkey|meat_seafood|0|80|4 oz cooked|protein:poultry
turkey breast|meat_seafood|0|60|4 oz cooked|protein:poultry
turkey|meat_seafood|0|70|4 oz cooked|protein:poultry
deli turkey|meat_seafood|2|700|3 oz|protein:poultry,high_sodium
deli meat|meat_seafood|2|800|3 oz|high_sodium
ground beef|meat_seafood|0|80|4 oz cooked|protein:beef
lean ground beef|meat_seafood|0|80|4 oz cooked|protein:beef
beef|meat_seafood|0|70|4 oz cooked|protein:beef
steak|meat_seafood|0|70|4 oz cooked|protein:beef
sirloin|meat_seafood|0|70|4 oz cooked|protein:beef
pork loin|meat_seafood|0|60|4 oz cooked|protein:pork
pork chop|meat_seafood|0|60|1 chop|protein:pork
pork|meat_seafood|0|65|4 oz cooked|protein:pork
bacon|meat_seafood|0|380|2 slices|protein:pork,high_sodium
ham|meat_seafood|1|1000|3 oz|protein:pork,high_sodium
sausage|meat_seafood|1|600|1 link|protein:pork,high_sodium
chorizo|meat_seafood|1|700|2 oz|protein:pork,high_sodium
pepperoni|meat_seafood|0|500|1 oz|protein:pork,high_sodium
salami|meat_seafood|0|600|1 oz|protein:pork,high_sodium
hot dog|meat_seafood|2|500|1 frank|high_sodium
lamb|meat_seafood|0|70|4 oz cooked|protein:lamb
salmon|meat_seafood|0|70|4 oz cooked|protein:fish
smoked salmon|meat_seafood|0|670|2 oz|protein:fish,high_sodium
cod|meat_seafood|0|80|4 oz cooked|protein:fish
tilapia|meat_seafood|0|60|4 oz cooked|protein:fish
halibut|meat_seafood|0|80|4 oz cooked|protein:fish
trout|meat_seafood|0|60|4 oz cooked|protein:fish
white fish|meat_seafood|0|80|4 oz cooked|protein:fish
fish|meat_seafood|0|80|4 oz cooked|protein:fish
tuna|canned_jarred|0|250|3 oz canned|protein:fish
canned tuna|canned_jarred|0|250|3 oz|protein:fish
sardines|canned_jarred|0|300|3 oz|protein:fish
shrimp|meat_seafood|0|190|3 oz|protein:shellfish
crab|meat_seafood|0|330|3 oz|protein:shellfish
lobster|meat_seafood|1|400|3 oz|protein:shellfish
scallops|meat_seafood|5|570|3 oz|protein:shellfish
clams|meat_seafood|4|100|3 oz|protein:shellfish
mussels|meat_seafood|6|320|3 oz|protein:shellfish
egg|dairy_eggs|0.5|70|1 large|
eggs|dairy_eggs|1|140|2 large|
egg whites|dairy_eggs|0|110|1/2 cup|
milk|dairy_eggs|12|105|1 cup|beverage
low-fat milk|dairy_eggs|12|105|1 cup|beverage
skim milk|dairy_eggs|12|105|1 cup|beverage
buttermilk|dairy_eggs|12|250|1 cup|
greek yogurt|dairy_eggs|6|60|3/4 cup plain|
plain yogurt|dairy_eggs|12|110|3/4 cup|
yogurt|dairy_eggs|20|90|3/4 cup|
cheddar cheese|dairy_eggs|0.4|180|1 oz|
cheese|dairy_eggs|0.5|180|1 oz|
mozzarella|dairy_eggs|1|175|1 oz|
parmesan cheese|dairy_eggs|0.5|150|2 tbsp|
parmesan|dairy_eggs|0.5|150|2 tbsp|
feta cheese|dairy_eggs|1|320|1 oz|
feta|dairy_eggs|1|320|1 oz|
cottage cheese|dairy_eggs|4|400|1/2 cup|
ricotta|dairy_eggs|4|120|1/2 cup|
cream cheese|dairy_eggs|1|90|1 oz|
butter|dairy_eggs|0|90|1 tbsp|
unsalted butter|dairy_eggs|0|2|1 tbsp|
heavy cream|dairy_eggs|1|10|2 tbsp|
cream|dairy_eggs|1|10|2 tbsp|
half and half|dairy_eggs|1|12|2 tbsp|
sour cream|dairy_eggs|1|10|2 tbsp|
bread|bakery|28|300|2 slices|
whole wheat bread|bakery|24|280|2 slices|
whole grain bread|bakery|24|280|2 slices|
toast|bakery|14|150|1 slice|
flour tortilla|bakery|25|400|1 (8 inch)|
whole wheat tortilla|bakery|20|350|1 (8 inch)|
corn tortilla|bakery|22|20|2 small|
tortilla|bakery|25|400|1 (8 inch)|
pita|bakery|33|320|1 pita|
whole wheat pita|bakery|30|300|1 pita|
bagel|bakery|50|450|1 bagel|
english muffin|bakery|26|230|1 muffin|
whole wheat english muffin|bakery|23|200|1 muffin|
hamburger bun|bakery|22|210|1 bun|
bun|bakery|22|210|1 bun|
dinner roll|bakery|14|150|1 roll|
croutons|bakery|5|90|1/4 cup|
crackers|snacks|10|150|5 crackers|
whole grain crackers|snacks|10|120|5 crackers|
white rice|grains_pasta|45|0|1 cup cooked|
brown rice|grains_pasta|45|10|1 cup cooked|
rice|grains_pasta|45|0|1 cup cooked|
quinoa|grains_pasta|39|13|1 cup cooked|
pasta|grains_pasta|43|1|1 cup cooked|
whole wheat pasta|grains_pasta|37|4|1 cup cooked|
spaghetti|grains_pasta|43|1|1 cup cooked|
penne|grains_pasta|43|1|1 cup cooked|
fettuccine|grains_pasta|43|1|1 cup cooked|
macaroni|grains_pasta|43|1|1 cup cooked|
egg noodles|grains_pasta|40|10|1 cup cooked|
rice noodles|grains_pasta|44|30|1 cup cooked|
noodles|grains_pasta|40|10|1 cup cooked|
couscous|grains_pasta|36|8|1 cup cooked|
barley|grains_pasta|44|5|1 cup cooked|
farro|grains_pasta|35|5|1 cup cooked|
oats|grains_pasta|27|10|1 cup cooked|
rolled oats|grains_pasta|27|10|1/2 cup dry|
oatmeal|grains_pasta|27|10|1 cup cooked|
steel-cut oats|grains_pasta|27|0|1/4 cup dry|
granola|grains_pasta|35|50|1/2 cup|sugary
cereal|grains_pasta|25|200|1 cup|
bran flakes|grains_pasta|24|200|3/4 cup|
black beans|canned_jarred|20|200|1/2 cup canned|
no-salt-added black beans|canned_jarred|20|15|1/2 cup|
chickpeas|canned_jarred|22|200|1/2 cup canned|
no-salt-added chickpeas|canned_jarred|22|15|1/2 cup|
kidney beans|canned_jarred|20|200|1/2 cup canned|
no-salt-added kidney beans|canned_jarred|20|15|1/2 cup|
pinto beans|canned_jarred|22|200|1/2 cup canned|
white beans|canned_jarred|20|200|1/2 cup canned|
cannellini beans|canned_jarred|20|200|1/2 cup canned|
beans|canned_jarred|20|200|1/2 cup|
lentils|grains_pasta|20|2|1/2 cup cooked|
tomato sauce|canned_jarred|9|640|1/2 cup|high_sodium
no-salt-added tomato sauce|canned_jarred|9|30|1/2 cup|
crushed tomatoes|canned_jarred|9|300|1/2 cup|
no-salt-added crushed tomatoes|canned_jarred|9|20|1/2 cup|
diced tomatoes|canned_jarred|6|300|1/2 cup|
no-salt-added diced tomatoes|canned_jarred|6|20|1/2 cup|
marinara sauce|canned_jarred|13|500|1/2 cup|high_sodium
chicken broth|canned_jarred|1|860|1 cup|high_sodium,soup
low-sodium chicken broth|canned_jarred|1|140|1 cup|soup
vegetable broth|canned_jarred|2|700|1 cup|high_sodium,soup
low-sodium vegetable broth|canned_jarred|2|140|1 cup|soup
beef broth|canned_jarred|1|800|1 cup|high_sodium,soup
bouillon|spices|1|900|1 cube|high_sodium
canned soup|canned_jarred|15|800|1 cup|high_sodium,soup
peanut butter|canned_jarred|7|140|2 tbsp|
almond butter|canned_jarred|6|0|2 tbsp|
sunflower seed butter|canned_jarred|7|60|2 tbsp|
jam|canned_jarred|13|5|1 tbsp|sugary
jelly|canned_jarred|13|5|1 tbsp|sugary
honey|canned_jarred|17|0|1 tbsp|sugary
maple syrup|canned_jarred|53|5|1/4 cup|sugary
syrup|canned_jarred|53|5|1/4 cup|sugary
sugar|other|12|0|1 tbsp|sugary
brown sugar|other|13|0|1 tbsp|sugary
salsa|canned_jarred|2|200|2 tbsp|
pickles|canned_jarred|1|300|1 spear|high_sodium
olives|canned_jarred|1|200|5 olives|high_sodium
capers|canned_jarred|0|200|1 tbsp|high_sodium
sauerkraut|canned_jarred|2|460|1/4 cup|high_sodium
kimchi|canned_jarred|2|500|1/2 cup|high_sodium
olive oil|oils_condiments|0|0|1 tbsp|
extra virgin olive oil|oils_condiments|0|0|1 tbsp|
canola oil|oils_condiments|0|0|1 tbsp|
vegetable oil|oils_condiments|0|0|1 tbsp|
sesame oil|oils_condiments|0|0|1 tsp|
peanut oil|oils_condiments|0|0|1 tbsp|
cooking spray|oils_condiments|0|0|1 spray|
vinegar|oils_condiments|0|0|1 tbsp|
balsamic vinegar|oils_condiments|3|4|1 tbsp|
red wine vinegar|oils_condiments|0|0|1 tbsp|
apple cider vinegar|oils_condiments|0|0|1 tbsp|
rice vinegar|oils_condiments|0|0|1 tbsp|
soy sauce|oils_condiments|1|900|1 tbsp|high_sodium
low-sodium soy sauce|oils_condiments|1|550|1 tbsp|high_sodium
teriyaki sauce|oils_condiments|3|600|1 tbsp|high_sodium
fish sauce|oils_condiments|1|1400|1 tbsp|high_sodium
oyster sauce|oils_condiments|4|500|1 tbsp|high_sodium
hoisin sauce|oils_condiments|7|260|1 tbsp|
ketchup|oils_condiments|5|150|1 tbsp|
mustard|oils_condiments|0|55|1 tsp|
dijon mustard|oils_condiments|0|120|1 tsp|
mayonnaise|oils_condiments|0|90|1 tbsp|
mayo|oils_condiments|0|90|1 tbsp|
ranch dressing|oils_condiments|2|270|2 tbsp|
italian dressing|oils_condiments|3|480|2 tbsp|
caesar dressing|oils_condiments|1|360|2 tbsp|
vinaigrette|oils_condiments|1|5|2 tbsp homemade|
oil and vinegar|oils_condiments|1|5|2 tbsp|
honey mustard dressing|oils_condiments|7|230|2 tbsp|
sesame ginger dressing|oils_condiments|6|400|2 tbsp|
thousand island dressing|oils_condiments|5|300|2 tbsp|
blue cheese dressing|oils_condiments|2|330|2 tbsp|
worcestershire sauce|oils_condiments|1|65|1 tsp|
hot sauce|oils_condiments|0|120|1 tsp|
bbq sauce|oils_condiments|15|330|2 tbsp|sugary
barbecue sauce|oils_condiments|15|330|2 tbsp|sugary
pesto|oils_condiments|2|200|2 tbsp|
gravy|canned_jarred|3|300|1/4 cup|
salt|spices|0|575|1/4 tsp|high_sodium
sea salt|spices|0|575|1/4 tsp|high_sodium
kosher salt|spices|0|480|1/4 tsp|high_sodium
garlic salt|spices|0|500|1/4 tsp|high_sodium
seasoning salt|spices|0|400|1/4 tsp|high_sodium
onion salt|spices|0|500|1/4 tsp|high_sodium
celery salt|spices|0|500|1/4 tsp|high_sodium
old bay|spices|0|350|1/2 tsp|high_sodium
taco seasoning|spices|4|400|2 tsp|high_sodium
salt substitute|spices|0|0|1/4 tsp|
lite salt|spices|0|290|1/4 tsp|
nu-salt|spices|0|0|1/4 tsp|
nosalt|spices|0|0|1/4 tsp|
potassium chloride|spices|0|0|1/4 tsp|
lo salt|spices|0|0|1/4 tsp|
black pepper|spices|0|0|1/4 tsp|
pepper|spices|0|0|1/4 tsp|
cumin|spices|0|0|1 tsp|
paprika|spices|0|0|1 tsp|
smoked paprika|spices|0|0|1 tsp|
oregano|spices|0|0|1 tsp|
dried oregano|spices|0|0|1 tsp|
thyme|spices|0|0|1 tsp|
rosemary|spices|0|0|1 tsp|
cinnamon|spices|1|0|1 tsp|
nutmeg|spices|0|0|1/4 tsp|
garlic powder|spices|1|0|1 tsp|
onion powder|spices|1|0|1 tsp|
chili powder|spices|1|25|1 tsp|
curry powder|spices|1|1|1 tsp|
turmeric|spices|1|1|1 tsp|
italian seasoning|spices|0|0|1 tsp|
bay leaf|spices|0|0|1 leaf|
red pepper flakes|spices|0|0|1/4 tsp|
cayenne|spices|0|0|1/4 tsp|
ground ginger|spices|0|0|1 tsp|
vanilla extract|spices|0|0|1 tsp|
herbes de provence|spices|0|0|1 tsp|
salt-free seasoning|spices|0|0|1 tsp|
cornstarch|other|7|0|1 tbsp|
flour|grains_pasta|23|0|1/4 cup|
whole wheat flour|grains_pasta|22|0|1/4 cup|
baking powder|other|1|480|1 tsp|
breadcrumbs|bakery|20|200|1/4 cup|
panko|bakery|16|100|1/2 cup|
tofu|other|2|10|1/2 cup|
firm tofu|other|2|10|1/2 cup|
tempeh|other|8|10|1/2 cup|
edamame|frozen|7|5|1/2 cup|
frozen peas|frozen|11|4|1/2 cup|
frozen berries|frozen|15|1|1 cup|
frozen spinach|frozen|2|60|1/2 cup|
frozen mixed vegetables|frozen|12|40|1/2 cup|
mixed vegetables|frozen|12|40|1/2 cup|
ice cream|frozen|16|50|1/2 cup|sugary
cookies|snacks|20|100|2 cookies|sugary
cookie|snacks|10|50|1 cookie|sugary
cake|snacks|50|300|1 slice|sugary
brownie|snacks|25|100|1 brownie|sugary
pie|snacks|45|300|1 slice|sugary
candy|snacks|25|20|1 oz|sugary
chocolate|snacks|17|10|1 oz|sugary
dark chocolate|snacks|13|5|1 oz|
potato chips|snacks|15|170|1 oz|high_sodium
chips|snacks|15|170|1 oz|high_sodium
tortilla chips|snacks|18|120|1 oz|
pretzels|snacks|23|350|1 oz|high_sodium
popcorn|snacks|18|2|3 cups air-popped|
almonds|snacks|6|0|1 oz|
walnuts|snacks|4|0|1 oz|
peanuts|snacks|5|5|1 oz|
mixed nuts|snacks|7|90|1 oz|
sunflower seeds|snacks|7|1|1 oz|
pumpkin seeds|snacks|4|5|1 oz|
chia seeds|snacks|12|5|1 oz|
flaxseed|snacks|4|5|1 tbsp|
hummus|snacks|8|230|1/4 cup|
raisins|snacks|22|3|2 tbsp|sugary
dried apricots|snacks|20|3|1/4 cup|
water|beverages|0|0|1 cup|beverage
sparkling water|beverages|0|10|1 cup|beverage
coffee|beverages|0|5|1 cup|beverage
decaf coffee|beverages|0|5|1 cup|beverage
tea|beverages|0|0|1 cup|beverage
herbal tea|beverages|0|0|1 cup|beverage
orange juice|beverages|26|2|1 cup|beverage,sugary
apple juice|beverages|28|10|1 cup|beverage,sugary
grapefruit juice|beverages|22|2|1 cup|beverage
juice|beverages|27|5|1 cup|beverage,sugary
soda|beverages|39|15|12 oz|beverage,sugary
cola|beverages|39|15|12 oz|beverage,sugary
diet soda|beverages|0|40|12 oz|beverage
lemonade|beverages|28|10|1 cup|beverage,sugary
wine|beverages|4|7|5 oz|beverage
beer|beverages|13|14|12 oz|beverage
almond milk|dairy_eggs|1|170|1 cup unsweetened|beverage
soy milk|dairy_eggs|4|90|1 cup unsweetened|beverage
oat milk|dairy_eggs|16|100|1 cup|beverage
coconut milk|canned_jarred|2|10|1/4 cup|
coconut water|beverages|9|250|1 cup|beverage
`;

export const FOODS = FOOD_TABLE.trim()
  .split("\n")
  .map((line) => {
    const [name, category, carbs, sodium, serving, flags] = line.split("|");
    const fl = (flags ?? "").split(",").filter(Boolean);
    return {
      name,
      category,
      est: { carbohydrate_g: Number(carbs), sodium_mg: Number(sodium), serving },
      flags: fl,
      protein: fl.find((f) => f.startsWith("protein:"))?.slice(8) ?? null,
    };
  });
const FOOD_BY_NAME = new Map(FOODS.map((f) => [f.name, f]));
const FOODS_LONGEST_FIRST = [...FOODS].sort((a, b) => b.name.length - a.name.length);

const LOW_SODIUM_MODIFIER = /\b(low[- ]sodium|reduced[- ]sodium|no[- ]salt[- ]added|unsalted|salt[- ]free|sodium[- ]free|no added salt)\b/;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = new Map();
export function hasPhrase(text, phrase) {
  if (!wordRe.has(phrase)) wordRe.set(phrase, new RegExp(`(^|[^\\p{L}])${escapeRe(phrase)}(e?s)?([^\\p{L}]|$)`, "u"));
  return wordRe.get(phrase).test(text);
}

/** Best food-table match for an ingredient name (longest phrase contained), or null. */
export function findFood(name) {
  const t = normalizeText(name);
  if (FOOD_BY_NAME.has(t)) return FOOD_BY_NAME.get(t);
  for (const f of FOODS_LONGEST_FIRST) if (hasPhrase(t, f.name)) return f;
  return null;
}

/** Flags for an ingredient (high_sodium cleared by low-sodium modifiers). */
export function foodFlags(name) {
  const f = findFood(name);
  const flags = new Set(f?.flags ?? []);
  if (LOW_SODIUM_MODIFIER.test(normalizeText(name)) && !/soy sauce/.test(normalizeText(name))) flags.delete("high_sodium");
  return flags;
}

// ---------------------------------------------------------------- store categories

const CATEGORY_RULES = [
  [/\bfrozen\b/, "frozen"],
  [/\b(canned|can of|jarred)\b/, "canned_jarred"],
  [/\b(dried|ground|powder|seasoning|flakes|extract|salt|peppercorn)\b/, "spices"],
  [/\b(black pepper|white pepper)\b/, "spices"],
  [/\b(oil|vinegar|sauce|dressing|mustard|mayonnaise|mayo|ketchup)\b/, "oils_condiments"],
];

export function storeCategory(name, given = null) {
  if (given && STORE_CATEGORIES[given]) return given;
  const full = normalizeText(name);
  // "no-salt-added beans" are canned goods, not a seasoning.
  const t = full.replace(LOW_SODIUM_MODIFIER, " ").replace(/\s+/g, " ").trim();
  for (const [re, cat] of CATEGORY_RULES) if (re.test(t)) return cat;
  const f = findFood(full);
  if (f) return f.category;
  return "other";
}

// ---------------------------------------------------------------- units (grocery consolidation)

const MASS = { g: 1, gram: 1, grams: 1, kg: 1000, kilogram: 1000, kilograms: 1000, oz: 28.3495, ounce: 28.3495, ounces: 28.3495, lb: 453.592, lbs: 453.592, pound: 453.592, pounds: 453.592 };
const VOLUME = {
  ml: 1,
  milliliter: 1,
  milliliters: 1,
  l: 1000,
  liter: 1000,
  liters: 1000,
  tsp: 4.92892,
  teaspoon: 4.92892,
  teaspoons: 4.92892,
  tbsp: 14.7868,
  tablespoon: 14.7868,
  tablespoons: 14.7868,
  cup: 236.588,
  cups: 236.588,
  "fl oz": 29.5735,
  "fluid ounce": 29.5735,
  "fluid ounces": 29.5735,
  pint: 473.176,
  pints: 473.176,
  quart: 946.353,
  quarts: 946.353,
};
const COUNT_ALIASES = {
  "": "each",
  each: "each",
  whole: "each",
  large: "each",
  medium: "each",
  small: "each",
  piece: "each",
  pieces: "each",
  item: "each",
  items: "each",
  clove: "clove",
  cloves: "clove",
  slice: "slice",
  slices: "slice",
  can: "can",
  cans: "can",
  bunch: "bunch",
  bunches: "bunch",
  head: "head",
  heads: "head",
  stalk: "stalk",
  stalks: "stalk",
  sprig: "sprig",
  sprigs: "sprig",
  package: "package",
  packages: "package",
  pkg: "package",
  bag: "bag",
  bags: "bag",
  jar: "jar",
  jars: "jar",
  bottle: "bottle",
  bottles: "bottle",
  fillet: "fillet",
  fillets: "fillet",
  pinch: "pinch",
  dash: "dash",
  loaf: "loaf",
  container: "container",
  containers: "container",
  carton: "carton",
  dozen: "dozen",
};

/** Classify a unit: { family: 'mass'|'volume'|'count', base: number|null, unit: string }. */
export function unitInfo(unit) {
  const u = normalizeText(unit ?? "").replace(/\.$/, "");
  if (MASS[u] != null) return { family: "mass", factor: MASS[u], unit: u, us: ["oz", "ounce", "ounces", "lb", "lbs", "pound", "pounds"].includes(u) };
  if (VOLUME[u] != null) return { family: "volume", factor: VOLUME[u], unit: u, us: !["ml", "milliliter", "milliliters", "l", "liter", "liters"].includes(u) };
  const c = COUNT_ALIASES[u] ?? u;
  return { family: `count:${c}`, factor: 1, unit: c };
}

const round = (n, step) => Math.round(n / step) * step;

/** Present a merged base quantity in a friendly unit. */
export function presentQuantity(family, base, preferUs) {
  if (family === "mass") {
    if (preferUs) {
      const oz = base / MASS.oz;
      return oz >= 16 ? { quantity: round(oz / 16, 0.25), unit: "lb" } : { quantity: round(oz, 0.5) || 0.5, unit: "oz" };
    }
    return base >= 1000 ? { quantity: round(base / 1000, 0.05), unit: "kg" } : { quantity: round(base, 5) || 5, unit: "g" };
  }
  if (family === "volume") {
    if (!preferUs) return base >= 1000 ? { quantity: round(base / 1000, 0.05), unit: "l" } : { quantity: round(base, 5) || 5, unit: "ml" };
    if (base >= VOLUME.cup / 4 - 0.5) return { quantity: round(base / VOLUME.cup, 0.25), unit: "cup" };
    if (base >= VOLUME.tbsp - 0.1) return { quantity: round(base / VOLUME.tbsp, 0.5), unit: "tbsp" };
    return { quantity: round(base / VOLUME.tsp, 0.25) || 0.25, unit: "tsp" };
  }
  return { quantity: Math.round(base * 100) / 100, unit: family.slice(6) === "each" ? null : family.slice(6) };
}

const PREP_WORDS =
  /\b(fresh|freshly|chopped|diced|minced|sliced|grated|shredded|finely|roughly|thinly|peeled|cubed|halved|quartered|trimmed|rinsed|drained|divided|optional|to taste|large|medium|small|ripe|boneless|skinless|organic|plain|lean|extra|cooked|uncooked|raw|cold|warm|softened|melted|packed|heaping|level)\b/g;
const KEEP_PLURAL = new Set(["hummus", "couscous", "asparagus", "molasses", "swiss", "brussels", "oats", "greens", "lentils", "chickpeas", "peas", "beans", "grits", "herbes", "series", "tortilla chips", "chips", "flakes"]);

/** Display form of an ingredient name: lowercase without prep words or notes (plural kept). */
export function ingredientDisplayName(name) {
  return (
    normalizeText(name)
      .replace(/\(.*?\)/g, " ")
      .split(",")[0]
      .replace(PREP_WORDS, " ")
      .replace(/\s+/g, " ")
      .trim() || normalizeText(name)
  );
}

/** Normalize an ingredient name for merging: lowercase, drop prep words and notes, simple singular. */
export function ingredientKey(name) {
  let t = normalizeText(name)
    .replace(/\(.*?\)/g, " ")
    .split(",")[0]
    .replace(PREP_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = t.split(" ");
  const last = words.at(-1) ?? "";
  if (!KEEP_PLURAL.has(last) && !KEEP_PLURAL.has(t)) {
    let s = last;
    if (/ies$/.test(s)) s = s.replace(/ies$/, "y");
    else if (/(tomato|potato)es$/.test(s)) s = s.replace(/es$/, "");
    else if (/(ch|sh|x|ss)es$/.test(s)) s = s.replace(/es$/, "");
    else if (/[^su]s$/.test(s)) s = s.replace(/s$/, "");
    words[words.length - 1] = s;
    t = words.join(" ");
  }
  return t || normalizeText(name);
}

// ---------------------------------------------------------------- dish dictionary (mock / offline mode)

// Unknown details that matter for some patients. The checker asks only when the patient's
// documented allergies, diet limits or medication-food rules make the answer material.
const U = {
  dressing: {
    id: "dressing",
    question: "Which salad dressing will be used?",
    options: [
      { label: "Oil and vinegar", add: ["oil and vinegar"] },
      { label: "Ranch", add: ["ranch dressing"] },
      { label: "Caesar", add: ["caesar dressing"] },
      { label: "Italian", add: ["italian dressing"] },
      { label: "Sesame-ginger or Asian-style", add: ["sesame ginger dressing"] },
      { label: "Honey mustard", add: ["honey mustard dressing"] },
      { label: "No dressing", add: [] },
    ],
    possible_groups: ["milk", "egg", "fish", "soy", "sesame", "peanut", "tree_nut", "wheat"],
    affects: ["sodium", "carbohydrate"],
  },
  paella_seafood: {
    id: "seafood",
    question: "Does this paella include seafood (shrimp, prawns, mussels, clams or squid)?",
    options: [
      { label: "Yes, it has seafood", add: ["shrimp", "mussels", "clams"] },
      { label: "No seafood (chicken, chorizo or vegetables only)", remove_groups: ["crustacean_shellfish", "mollusk", "fish"] },
      { label: "Not sure", add: [] },
    ],
    possible_groups: ["crustacean_shellfish", "mollusk", "fish"],
    affects: [],
  },
  stirfry_sauce: {
    id: "sauce",
    question: "Which sauce is used in the stir-fry?",
    options: [
      { label: "Soy sauce", add: ["soy sauce"] },
      { label: "Low-sodium soy sauce", add: ["low-sodium soy sauce"] },
      { label: "Teriyaki", add: ["teriyaki sauce"] },
      { label: "Oyster sauce", add: ["oyster sauce"] },
      { label: "Peanut sauce", add: ["peanut sauce"] },
      { label: "Garlic and ginger only, no sauce", remove_groups: ["soy", "wheat", "mollusk", "peanut"] },
    ],
    possible_groups: ["soy", "wheat", "mollusk", "peanut", "sesame", "fish"],
    affects: ["sodium"],
  },
  protein: {
    id: "protein",
    question: "Which protein is in it?",
    options: [
      { label: "Chicken", add: ["chicken"], remove_groups: ["crustacean_shellfish"] },
      { label: "Shrimp", add: ["shrimp"] },
      { label: "Tofu", add: ["tofu"], remove_groups: ["crustacean_shellfish"] },
      { label: "Beef", add: ["beef"], remove_groups: ["crustacean_shellfish"] },
    ],
    possible_groups: ["crustacean_shellfish", "soy", "fish"],
    affects: [],
  },
  oatmeal: {
    id: "oatmeal_additions",
    question: "Is the oatmeal made with milk or water, and is anything added?",
    options: [
      { label: "Water, nothing added", add: [] },
      { label: "Milk", add: ["milk"] },
      { label: "With nuts or peanut butter", add: ["mixed nuts", "peanut butter"] },
      { label: "With brown sugar or syrup", add: ["brown sugar"] },
    ],
    possible_groups: ["milk"],
    affects: [],
  },
  curry: {
    id: "curry_style",
    question: "What kind of curry is it?",
    options: [
      { label: "Thai red or green curry", add: ["thai curry", "fish sauce", "coconut milk"] },
      { label: "Indian-style curry (e.g. tikka masala, korma)", add: ["cream", "yogurt"] },
      { label: "Homemade with curry powder only", remove_groups: ["crustacean_shellfish", "fish"] },
    ],
    possible_groups: ["crustacean_shellfish", "fish", "milk", "tree_nut", "peanut"],
    affects: ["sodium"],
  },
  sushi: {
    id: "sushi_fillings",
    question: "Which sushi rolls or fillings?",
    options: [
      { label: "Salmon or tuna", add: ["salmon", "tuna"] },
      { label: "California roll (imitation crab)", add: ["imitation crab", "avocado", "cucumber"] },
      { label: "Shrimp tempura", add: ["shrimp", "flour", "egg"] },
      { label: "Vegetable only", add: ["cucumber", "avocado"], remove_groups: ["fish", "crustacean_shellfish"] },
    ],
    possible_groups: ["fish", "crustacean_shellfish", "sesame", "egg", "soy"],
    affects: ["sodium"],
  },
  smoothie: {
    id: "smoothie_ingredients",
    question: "What goes into the smoothie?",
    options: [
      { label: "Fruit and water or ice only", add: ["berries", "banana"] },
      { label: "Fruit with milk or yogurt", add: ["berries", "banana", "greek yogurt"] },
      { label: "With peanut butter or nut butter", add: ["banana", "peanut butter"] },
    ],
    possible_groups: ["milk", "peanut", "tree_nut", "soy"],
    affects: ["carbohydrate"],
  },
  soup: {
    id: "soup_type",
    question: "What kind of soup is it, and is it homemade or canned?",
    options: [
      { label: "Homemade with low-sodium broth", add: ["low-sodium chicken broth"] },
      { label: "Canned or restaurant soup", add: ["canned soup"] },
      { label: "Cream-based soup", add: ["cream"] },
      { label: "Seafood soup or chowder", add: ["clams", "shrimp"] },
    ],
    possible_groups: ["milk", "crustacean_shellfish", "mollusk", "wheat"],
    affects: ["sodium"],
  },
  sandwich: {
    id: "sandwich_filling",
    question: "What is in the sandwich (filling, spread and bread)?",
    options: [
      { label: "Turkey or chicken with lettuce and tomato", add: ["deli turkey", "lettuce", "tomato"] },
      { label: "Tuna or egg salad", add: ["tuna", "mayonnaise"] },
      { label: "Peanut butter", add: ["peanut butter"] },
      { label: "Cheese", add: ["cheese"] },
    ],
    possible_groups: ["peanut", "egg", "fish", "milk", "sesame"],
    affects: ["sodium", "carbohydrate"],
  },
  dessert: {
    id: "dessert_type",
    question: "What kind of dessert is it, and is it homemade or store-bought?",
    options: [
      { label: "Fresh fruit", add: ["berries"] },
      { label: "Cake, cookies or brownies", add: ["cake"] },
      { label: "Ice cream", add: ["ice cream"] },
    ],
    possible_groups: ["peanut", "tree_nut", "milk", "egg", "wheat"],
    affects: ["carbohydrate"],
  },
};
export const UNKNOWN_TEMPLATES = U;

// Ingredient lists: comma-separated; suffix "~" = common, "?" = possible, default = standard part of the dish.
const dish = (keys, title, ingredients, carbs, sodium, serving, unknowns = [], kind = "main") => ({
  keys,
  title,
  ingredients: ingredients.split(",").map((s) => {
    const t = s.trim();
    const level = t.endsWith("?") ? "possible" : t.endsWith("~") ? "common" : "standard";
    return { name: t.replace(/[?~]$/, "").trim(), level };
  }),
  est: carbs == null ? null : { carbohydrate_g: carbs, sodium_mg: sodium, serving },
  unknowns: unknowns.map((u) => U[u]),
  kind,
});

export const DISHES = [
  dish(["chicken alfredo", "fettuccine alfredo", "alfredo pasta", "pasta alfredo", "alfredo"], "Chicken Alfredo", "chicken breast, fettuccine pasta, heavy cream, butter, parmesan cheese, garlic, salt~, black pepper~", 70, 1000, "about 2 cups"),
  dish(["side salad", "garden salad", "green salad", "house salad", "salad"], "Side salad", "lettuce, tomato~, cucumber~, carrot~, croutons?", 7, 40, "1.5 cups, without dressing", ["dressing"], "side"),
  dish(["caesar salad"], "Caesar salad", "romaine, caesar dressing, croutons, parmesan cheese", 12, 800, "2 cups with dressing", [], "side"),
  dish(["greek salad"], "Greek salad", "lettuce, tomato, cucumber, red onion, feta cheese, olives, olive oil, red wine vinegar", 10, 700, "2 cups", [], "side"),
  dish(["chicken satay", "beef satay", "satay"], "Satay", "chicken, peanut sauce, soy sauce~, coconut milk~, curry powder, lime, brown sugar~, fish sauce?", 20, 1100, "4 skewers with sauce"),
  dish(["pad thai"], "Pad thai", "rice noodles, peanuts, egg, fish sauce, tamarind, sugar, bean sprouts, green onion, shrimp~, tofu?, chicken?", 90, 1800, "about 2 cups", ["protein"]),
  dish(["seafood paella", "paella marinera", "shrimp paella"], "Seafood paella", "rice, shrimp, mussels, clams, squid~, saffron, olive oil, chicken broth, peas~, bell pepper~", 65, 1100, "about 2 cups"),
  dish(["paella"], "Paella", "rice, saffron, olive oil, chicken broth, chicken~, chorizo~, shrimp~, mussels~, clams?, peas~, bell pepper~", 65, 1100, "about 2 cups", ["paella_seafood"]),
  dish(["spaghetti bolognese", "spaghetti and meat sauce", "spaghetti with meat sauce", "bolognese"], "Spaghetti bolognese", "spaghetti, ground beef, tomato sauce, onion, garlic, carrot~, celery~, olive oil, parmesan cheese~", 75, 900, "2 cups"),
  dish(["spaghetti and meatballs", "meatballs"], "Spaghetti and meatballs", "spaghetti, ground beef, breadcrumbs, egg~, parmesan cheese~, marinara sauce, garlic", 80, 1200, "2 cups"),
  dish(["pesto pasta", "pasta with pesto", "pasta pesto"], "Pesto pasta", "pasta, pesto, parmesan cheese, garlic, olive oil", 70, 700, "2 cups"),
  dish(["carbonara"], "Pasta carbonara", "spaghetti, egg, parmesan cheese, bacon, black pepper", 70, 1100, "2 cups"),
  dish(["mac and cheese", "macaroni and cheese"], "Macaroni and cheese", "macaroni, cheddar cheese, milk, butter, flour", 50, 900, "1.5 cups"),
  dish(["lasagna", "lasagne"], "Lasagna", "lasagna noodles, ricotta, mozzarella, parmesan cheese, ground beef~, marinara sauce, egg~", 45, 1100, "1 piece"),
  dish(["pizza"], "Pizza", "pizza crust, mozzarella, tomato sauce, pepperoni~", 70, 1300, "2 slices"),
  dish(["cheeseburger"], "Cheeseburger", "hamburger bun, ground beef, cheese, lettuce~, tomato~, ketchup~, mustard~, sesame seeds?", 35, 1100, "1 burger"),
  dish(["hamburger", "burger"], "Hamburger", "hamburger bun, ground beef, lettuce~, tomato~, ketchup~, mustard~, cheese?, sesame seeds?", 35, 900, "1 burger"),
  dish(["veggie burger"], "Veggie burger", "veggie burger, hamburger bun, lettuce~, tomato~, soy?", 40, 900, "1 burger"),
  dish(["hot dog"], "Hot dog", "hot dog, bun, mustard~, ketchup~", 25, 1000, "1 hot dog"),
  dish(["grilled cheese"], "Grilled cheese sandwich", "bread, cheddar cheese, butter", 30, 900, "1 sandwich"),
  dish(["tuna salad sandwich", "tuna sandwich", "tuna melt"], "Tuna sandwich", "bread, tuna, mayonnaise, celery~", 30, 800, "1 sandwich"),
  dish(["egg salad sandwich", "egg salad"], "Egg salad sandwich", "bread, egg, mayonnaise, mustard~", 30, 700, "1 sandwich"),
  dish(["turkey sandwich"], "Turkey sandwich", "bread, deli turkey, lettuce~, tomato~, mayonnaise~, mustard?", 30, 1200, "1 sandwich"),
  dish(["ham sandwich", "ham and cheese"], "Ham sandwich", "bread, ham, cheese~, mustard~, mayonnaise?", 30, 1400, "1 sandwich"),
  dish(["blt"], "BLT sandwich", "bread, bacon, lettuce, tomato, mayonnaise", 30, 1000, "1 sandwich"),
  dish(["chicken salad sandwich", "chicken salad"], "Chicken salad", "chicken, mayonnaise, celery~, bread?", 25, 700, "1 sandwich or 1 cup"),
  dish(["peanut butter and jelly", "pb&j", "pbj", "peanut butter sandwich"], "Peanut butter and jelly", "bread, peanut butter, jelly~", 50, 450, "1 sandwich"),
  dish(["peanut butter toast"], "Peanut butter toast", "bread, peanut butter", 30, 400, "1 slice"),
  dish(["sandwich"], "Sandwich", "bread", 28, 300, "1 sandwich (filling unknown)", ["sandwich"]),
  dish(["avocado toast"], "Avocado toast", "bread, avocado, lemon~, salt~", 20, 350, "1 slice"),
  dish(["oatmeal", "porridge"], "Oatmeal", "oats, cinnamon?, brown sugar?", 27, 10, "1 cup cooked, plain", ["oatmeal"], "breakfast"),
  dish(["scrambled eggs", "scrambled egg"], "Scrambled eggs", "egg, butter~, milk~, salt~", 2, 350, "2 eggs", [], "breakfast"),
  dish(["omelet", "omelette"], "Omelet", "egg, butter~, cheese~, bell pepper?, onion?, mushroom?", 3, 500, "2-egg omelet", [], "breakfast"),
  dish(["pancakes", "pancake"], "Pancakes", "flour, egg, milk, butter, baking powder, maple syrup~", 75, 800, "3 pancakes with syrup", [], "breakfast"),
  dish(["waffles", "waffle"], "Waffles", "flour, egg, milk, butter, maple syrup~", 70, 700, "2 waffles with syrup", [], "breakfast"),
  dish(["french toast"], "French toast", "bread, egg, milk, butter, cinnamon~, maple syrup~", 60, 600, "2 slices with syrup", [], "breakfast"),
  dish(["yogurt parfait", "parfait"], "Yogurt parfait", "greek yogurt, granola, berries, honey~", 45, 100, "1 cup", [], "breakfast"),
  dish(["cereal"], "Cereal with milk", "cereal, milk", 37, 300, "1 cup with milk", [], "breakfast"),
  dish(["bagel with cream cheese", "bagel"], "Bagel", "bagel, cream cheese~", 52, 550, "1 bagel", [], "breakfast"),
  dish(["smoothie"], "Smoothie", "fruit", 35, 50, "12 oz", ["smoothie"], "breakfast"),
  dish(["chicken stir fry", "stir fry", "stir-fry", "stirfry"], "Stir-fry", "chicken~, broccoli, bell pepper, garlic, ginger, vegetable oil, soy sauce~, cornstarch~, sesame oil?", 20, 1000, "2 cups without rice", ["stirfry_sauce"]),
  dish(["fried rice"], "Fried rice", "rice, egg, soy sauce, peas~, carrot~, green onion, vegetable oil, sesame oil~, shrimp?", 70, 1200, "1.5 cups"),
  dish(["teriyaki chicken", "chicken teriyaki", "teriyaki"], "Teriyaki chicken", "chicken, teriyaki sauce, rice~, sesame seeds?", 60, 1500, "1 plate with rice"),
  dish(["sushi"], "Sushi", "rice, nori, rice vinegar, sugar, soy sauce~, fish~, sesame seeds?, imitation crab?", 60, 1100, "8 pieces", ["sushi"]),
  dish(["chicken curry", "curry"], "Curry", "onion, garlic, ginger, curry powder, tomato~, coconut milk~, chicken~, rice~", 50, 1000, "1.5 cups with rice", ["curry"]),
  dish(["tikka masala"], "Tikka masala", "chicken, yogurt, cream, tomato sauce, onion, garlic, ginger, garam masala, rice~", 50, 1200, "1.5 cups with rice"),
  dish(["korma"], "Korma", "chicken~, cream, yogurt, onion, cashews~, almonds?, rice~", 50, 900, "1.5 cups with rice"),
  dish(["fish and chips"], "Fish and chips", "cod, flour, egg~, beer~, potato, vegetable oil, tartar sauce~, salt~", 90, 1000, "1 plate"),
  dish(["fish tacos"], "Fish tacos", "white fish, tortilla, cabbage, sour cream~, lime, salsa~", 45, 800, "2 tacos"),
  dish(["tacos", "taco"], "Tacos", "tortilla, ground beef~, cheese~, lettuce, tomato, sour cream~, salsa~, taco seasoning~", 40, 900, "2 tacos"),
  dish(["burrito"], "Burrito", "flour tortilla, rice, beans, cheese~, ground beef~, salsa~, sour cream~", 75, 1400, "1 burrito"),
  dish(["quesadilla"], "Quesadilla", "flour tortilla, cheese, chicken~", 40, 1000, "1 quesadilla"),
  dish(["chili"], "Chili", "ground beef~, beans, tomato sauce, onion, chili powder, cheese?, sour cream?", 35, 1000, "1.5 cups"),
  dish(["chicken noodle soup"], "Chicken noodle soup", "chicken, egg noodles, carrot, celery, onion, chicken broth", 20, 1100, "1.5 cups", [], "soup"),
  dish(["minestrone"], "Minestrone soup", "beans, pasta, diced tomatoes, carrot, celery, zucchini~, vegetable broth, parmesan cheese?", 30, 900, "1.5 cups", [], "soup"),
  dish(["clam chowder", "chowder"], "Clam chowder", "clams, potato, cream, milk, butter, onion, bacon~, flour~", 30, 1100, "1.5 cups", [], "soup"),
  dish(["tomato soup"], "Tomato soup", "tomato, cream~, butter~, onion, vegetable broth", 25, 900, "1.5 cups", [], "soup"),
  dish(["soup"], "Soup", "broth", 15, 800, "1.5 cups (type unknown)", ["soup"], "soup"),
  dish(["shrimp scampi", "scampi"], "Shrimp scampi", "shrimp, butter, garlic, white wine~, pasta~, lemon, parsley", 45, 900, "1.5 cups"),
  dish(["crab cakes", "crab cake"], "Crab cakes", "crab, breadcrumbs, mayonnaise, egg, mustard~, old bay~", 15, 900, "2 cakes"),
  dish(["shrimp cocktail"], "Shrimp cocktail", "shrimp, cocktail sauce", 10, 800, "6 shrimp"),
  dish(["gumbo"], "Gumbo", "sausage~, chicken~, shrimp~, crab?, okra, rice, flour, celery, bell pepper, onion", 40, 1300, "1.5 cups"),
  dish(["jambalaya"], "Jambalaya", "rice, sausage, chicken~, shrimp~, tomato, celery, bell pepper, onion", 50, 1300, "1.5 cups"),
  dish(["baked salmon", "grilled salmon", "salmon fillet", "salmon"], "Salmon", "salmon, olive oil, lemon~, garlic~, dill?", 0, 150, "4 oz fillet"),
  dish(["grilled chicken", "baked chicken", "roast chicken", "roasted chicken"], "Chicken", "chicken, olive oil~, herbs~, salt~", 0, 400, "4 oz"),
  dish(["fried chicken"], "Fried chicken", "chicken, flour, egg~, buttermilk~, vegetable oil, salt", 12, 700, "2 pieces"),
  dish(["chicken parmesan", "chicken parm"], "Chicken parmesan", "chicken, breadcrumbs, egg, parmesan cheese, mozzarella, marinara sauce, pasta~", 60, 1400, "1 plate with pasta"),
  dish(["meatloaf"], "Meatloaf", "ground beef, breadcrumbs, egg, ketchup, onion, worcestershire sauce~", 20, 900, "1 slice"),
  dish(["beef stew", "pot roast"], "Beef stew", "beef, potato, carrot, onion, celery, beef broth, flour~, worcestershire sauce~", 30, 1000, "1.5 cups"),
  dish(["pork chop", "pork chops"], "Pork chop", "pork chop, olive oil~, salt~", 0, 400, "1 chop"),
  dish(["steak"], "Steak", "steak, butter~, salt~, black pepper~", 0, 400, "6 oz"),
  dish(["mashed potatoes", "mashed potato"], "Mashed potatoes", "potato, butter, milk, salt~", 35, 400, "1 cup", [], "side"),
  dish(["baked potato"], "Baked potato", "potato, butter~, sour cream~", 37, 20, "1 medium", [], "side"),
  dish(["french fries", "fries"], "French fries", "potato, vegetable oil, salt", 45, 400, "medium serving", [], "side"),
  dish(["coleslaw"], "Coleslaw", "cabbage, carrot, mayonnaise, sugar~, vinegar", 12, 300, "1/2 cup", [], "side"),
  dish(["potato salad"], "Potato salad", "potato, mayonnaise, egg~, celery~, mustard~", 28, 600, "1 cup", [], "side"),
  dish(["hummus"], "Hummus", "chickpeas, tahini, olive oil, lemon, garlic", 8, 230, "1/4 cup", [], "side"),
  dish(["falafel"], "Falafel", "chickpeas, onion, parsley, flour~, vegetable oil, tahini~, pita~", 45, 900, "4 pieces with pita"),
  dish(["quiche"], "Quiche", "egg, cream, cheese, pie crust, bacon?, spinach?", 25, 700, "1 slice", [], "breakfast"),
  dish(["dessert"], "Dessert", "sugar", 40, 150, "1 serving (type unknown)", ["dessert"], "dessert"),
  dish(["apple pie"], "Apple pie", "apple, pie crust, sugar, butter, cinnamon", 45, 300, "1 slice", [], "dessert"),
  dish(["cheesecake"], "Cheesecake", "cream cheese, sugar, egg, graham cracker crust, butter", 35, 350, "1 slice", [], "dessert"),
  dish(["fruit salad"], "Fruit salad", "berries, melon, grapes~, pineapple~", 25, 10, "1 cup", [], "side"),
  dish(["trail mix"], "Trail mix", "mixed nuts, raisins, peanuts~, chocolate~, sunflower seeds?", 25, 50, "1/4 cup", [], "snack"),
  dish(["granola bar", "energy bar", "protein bar"], "Granola or energy bar", "oats, honey~, nuts~, peanuts?, chocolate?, soy?", 25, 100, "1 bar", [], "snack"),
];
const DISH_KEYS = DISHES.flatMap((d) => d.keys.map((k) => ({ key: k, dish: d }))).sort((a, b) => b.key.length - a.key.length);

export function findDishes(text) {
  let t = ` ${normalizeText(text)} `;
  const found = [];
  for (const { key, dish } of DISH_KEYS) {
    if (hasPhrase(t, key) && !found.some((f) => f.dish === dish)) {
      found.push({ key, dish });
      t = t.replace(new RegExp(`(^|[^\\p{L}])${escapeRe(key)}(e?s)?(?=[^\\p{L}]|$)`, "u"), "$1 ");
    }
  }
  return { found, rest: t.trim() };
}

/** Exact or near-exact dish lookup for a component name (for nutrition estimates in model mode). */
export function lookupDish(name) {
  const t = normalizeText(name);
  for (const { key, dish } of DISH_KEYS) if (t === key) return dish;
  for (const { key, dish } of DISH_KEYS) if (hasPhrase(t, key)) return dish;
  return null;
}

// Words that carry no ingredient meaning in a short meal description.
export const FILLER_WORDS = new Set(
  "a an the and or with without of on over in into for to from some side sides bowl plate cup cups glass mug slice slices piece pieces serving servings small large medium little bit half whole homemade home made leftover leftovers fresh grilled baked roasted steamed fried sauteed sautéed boiled poached broiled toasted mashed stewed braised raw cooked hot cold warm iced plain light mixed chopped sliced diced topped served dinner lunch breakfast snack meal tonight today later my her his their our tasty simple quick easy style made some lots extra few couple two one three".split(
    " ",
  ),
);
