// USDA FoodData Central lookups for rough nutrient estimates (carbohydrate, sodium, energy per 100 g).
// Only a generic food name is sent; never patient data. Results are cached for 30 days.
// Without USDA_FDC_API_KEY this returns null and callers use the built-in reference table.
// A failed lookup returns { status: 'unavailable' } and callers must say the estimate is unavailable.
import { config } from "../config.js";
import { normalizeText, parseJson, toJson } from "../lib/util.js";

const SEARCH_URL = "https://api.nal.usda.gov/fdc/v1/foods/search";
const TTL_DAYS = 30;
export const USDA_SOURCE = "USDA FoodData Central";

// Nutrient numbers (legacy SR numbering used in search results).
const NUTRIENTS = { "205": "carbohydrate_g", "307": "sodium_mg", "208": "energy_kcal" };

export function usdaConfigured() {
  return Boolean(config.usdaApiKey);
}

/**
 * @returns {Promise<null | {status:'ok', source:string, description:string, fdc_id:number, data_type:string, per_100g:{carbohydrate_g:number|null, sodium_mg:number|null, energy_kcal:number|null}, cached:boolean} | {status:'unavailable', message:string}>}
 */
export async function lookupFoodNutrients({ db, food, apiKey = config.usdaApiKey, fetchImpl = globalThis.fetch, now = new Date() }) {
  if (!apiKey) return null;
  const q = normalizeText(food).replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!q) return null;
  const row = db.prepare("SELECT results_json, expires_at FROM care_external_cache WHERE provider = 'usda_fdc' AND query_key = ?").get(q);
  if (row && row.expires_at > now.toISOString()) return { ...parseJson(row.results_json, {}), cached: true };
  try {
    const params = new URLSearchParams({ api_key: apiKey, query: q, pageSize: "3", dataType: "Survey (FNDDS),SR Legacy,Foundation" });
    const res = await fetchImpl(`${SEARCH_URL}?${params}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`USDA HTTP ${res.status}`);
    const data = await res.json();
    const f = data.foods?.[0];
    if (!f) {
      const none = { status: "ok", source: USDA_SOURCE, description: null, fdc_id: null, data_type: null, per_100g: null };
      store(db, q, none, now);
      return { ...none, cached: false };
    }
    const per = { carbohydrate_g: null, sodium_mg: null, energy_kcal: null };
    for (const n of f.foodNutrients ?? []) {
      const key = NUTRIENTS[String(n.nutrientNumber)];
      if (key && typeof n.value === "number") per[key] = n.value;
    }
    const out = { status: "ok", source: USDA_SOURCE, description: f.description, fdc_id: f.fdcId, data_type: f.dataType, per_100g: per };
    store(db, q, out, now);
    return { ...out, cached: false };
  } catch {
    return { status: "unavailable", message: "USDA FoodData Central is unavailable right now; the estimate could not be checked." };
  }
}

function store(db, key, payload, now) {
  const expires = new Date(now.getTime() + TTL_DAYS * 86400_000).toISOString();
  db.prepare(
    `INSERT INTO care_external_cache(provider, query_key, results_json, fetched_at, expires_at) VALUES ('usda_fdc', ?, ?, ?, ?)
     ON CONFLICT(provider, query_key) DO UPDATE SET results_json = excluded.results_json, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
  ).run(key, toJson(payload), now.toISOString(), expires);
}
