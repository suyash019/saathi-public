// Text embeddings for semantic document search.
// Providers (config.embeddings.provider): 'voyage' (Voyage AI REST API, VOYAGE_API_KEY),
// 'ollama' (POST {OLLAMA_BASE_URL}/api/embed), 'local' (deterministic hashing embedder, 384-d,
// development quality). If the configured provider fails, we fall back to 'local' and report it.
import { config } from "../config.js";

export const LOCAL_DIM = 384;
const FAILURE_BACKOFF_MS = 60_000;
const failedUntil = new Map(); // provider -> timestamp

// ---------------------------------------------------------------- local hashing embedder
const STOP = new Set("a an and are as at be by for from has have he her his i if in into is it its of on or our she so that the their them then there these they this to was we were what when where which who will with you your not no".split(" "));
// Small domain synonym map so lay terms meet clinical ones ("blood sugar" ~ "glucose").
const SYNONYMS = {
  sugar: "glucose", bg: "glucose", glucose: "glucose", bp: "pressure", hypertension: "pressure",
  meds: "medication", med: "medication", medicine: "medication", medicines: "medication", pill: "medication", pills: "medication", drug: "medication", drugs: "medication", rx: "medication",
  physio: "therapy", pt: "therapy", exercise: "therapy", exercises: "therapy",
  doctor: "physician", dr: "physician", md: "physician", appt: "appointment", visit: "appointment",
  allergic: "allergy", allergies: "allergy", nka: "allergy", nkda: "allergy",
  diet: "nutrition", meal: "nutrition", meals: "nutrition", food: "nutrition", carbs: "carbohydrate", carb: "carbohydrate", salt: "sodium",
  fall: "fall", falls: "fall", walker: "mobility", cane: "mobility", wheelchair: "mobility",
  phone: "contact", call: "contact", emergency: "emergency", daughter: "family", son: "family", wife: "family", husband: "family",
};

function stem(t) {
  if (t.length > 5 && t.endsWith("ing")) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith("ed")) return t.slice(0, -2);
  if (t.length > 4 && t.endsWith("es")) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

export function tokenize(text) {
  return (String(text).toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) || []).filter((t) => !STOP.has(t));
}

function fnv1a(s, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic feature-hashing embedding (unigrams, synonyms, bigrams, character trigrams). */
export function localEmbed(text, dim = LOCAL_DIM) {
  const v = new Float32Array(dim);
  const toks = tokenize(text).map(stem);
  const feats = new Map();
  const add = (f, w) => feats.set(f, (feats.get(f) || 0) + w);
  toks.forEach((t, i) => {
    add(`u:${t}`, 1);
    const syn = SYNONYMS[t];
    if (syn) add(`u:${stem(syn)}`, 0.8);
    if (i > 0) add(`b:${toks[i - 1]}_${t}`, 0.6);
    if (t.length >= 4) for (let j = 0; j + 3 <= t.length; j++) add(`c:${t.slice(j, j + 3)}`, 0.25);
  });
  for (const [f, w] of feats) {
    const h = fnv1a(f);
    const sign = fnv1a(f, 0x9747b28c) & 1 ? 1 : -1;
    v[h % dim] += sign * (1 + Math.log(w + 1)) * (w >= 1 ? 1 : w);
  }
  return normalize(v);
}

export function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

export function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

// ---------------------------------------------------------------- remote providers
async function voyageEmbed(texts, inputType) {
  if (!config.embeddings.voyageApiKey) throw new Error("VOYAGE_API_KEY is not set");
  const out = [];
  for (let i = 0; i < texts.length; i += 64) {
    const res = await fetch("https://api.voyageai.com/v1/embeddings", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.embeddings.voyageApiKey}` },
      body: JSON.stringify({ input: texts.slice(i, i + 64), model: config.embeddings.voyageModel, input_type: inputType }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Voyage embeddings HTTP ${res.status}`);
    const body = await res.json();
    const data = [...(body.data || [])].sort((a, b) => a.index - b.index);
    if (data.length !== Math.min(64, texts.length - i)) throw new Error("Voyage returned an unexpected number of embeddings");
    for (const d of data) out.push(normalize(Float32Array.from(d.embedding)));
  }
  return { model: config.embeddings.voyageModel, vectors: out };
}

async function ollamaEmbed(texts) {
  const base = config.embeddings.ollamaBaseUrl.replace(/\/$/, "");
  const out = [];
  for (let i = 0; i < texts.length; i += 32) {
    const res = await fetch(`${base}/api/embed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: config.embeddings.ollamaModel, input: texts.slice(i, i + 32) }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`Ollama embeddings HTTP ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body.embeddings) || body.embeddings.length !== Math.min(32, texts.length - i)) throw new Error("Ollama returned an unexpected embeddings payload");
    for (const e of body.embeddings) out.push(normalize(Float32Array.from(e)));
  }
  return { model: config.embeddings.ollamaModel, vectors: out };
}

/**
 * Embed texts with the configured provider, falling back to the local embedder on failure.
 * @param {string[]} texts
 * @param {{ inputType?: 'document'|'query', provider?: string }} [opts]
 * @returns {Promise<{ provider:string, model:string, dim:number, vectors:Float32Array[], fallback?: {from:string, error:string} }>}
 */
export async function embedTexts(texts, { inputType = "document", provider = config.embeddings.provider } = {}) {
  if (!texts.length) return { provider: "local", model: "hashing-v1", dim: LOCAL_DIM, vectors: [] };
  if (provider === "voyage" || provider === "ollama") {
    if ((failedUntil.get(provider) || 0) > Date.now()) {
      return { ...localResult(texts), fallback: { from: provider, error: "provider recently unavailable" } };
    }
    try {
      const r = provider === "voyage" ? await voyageEmbed(texts, inputType) : await ollamaEmbed(texts);
      const dim = r.vectors[0]?.length ?? 0;
      if (!dim) throw new Error("empty embedding");
      return { provider, model: r.model, dim, vectors: r.vectors };
    } catch (e) {
      failedUntil.set(provider, Date.now() + FAILURE_BACKOFF_MS);
      return { ...localResult(texts), fallback: { from: provider, error: e?.message || String(e) } };
    }
  }
  return localResult(texts);
}

function localResult(texts) {
  return { provider: "local", model: "hashing-v1", dim: LOCAL_DIM, vectors: texts.map((t) => localEmbed(t)) };
}

/** For tests: forget provider failures. */
export function resetEmbeddingHealth() {
  failedUntil.clear();
}
