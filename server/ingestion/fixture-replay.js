// Deterministic extractor used when no model is available (and in tests).
//
// Synthetic fixture packets ship a manifest per document (fixtures/<packet>/manifest/<doc_id>.json):
//   { document_id, filename, title, category, document_date, author, media_type, scanned, pages,
//     official_form, facts: [{ fact_id, entity, page, quote, fields }], page_text: [...] }
// We index every manifest by the sha256 of the file it describes, so an uploaded file that is
// byte-identical to a fixture document can be "replayed": its ground-truth page text serves as OCR
// for scanned pages, and its facts are mapped into the extraction schema (schema.js).
// Field names follow the canonical profile (tools/docgen/canonical/maya.json); the mapper accepts
// common aliases so small naming differences do not lose facts.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";
import { toCategory } from "./categories.js";
import { coerceExtraction } from "./schema.js";
import { mapFact, parseDate, isNil } from "./fixture-map.js";

export const FIXTURES_DIR = path.join(ROOT, "fixtures");
const REINDEX_AFTER_MS = 30_000;

let index = null; // Map<sha256, { manifest, file, manifestPath }>
let indexedAt = 0;
const registered = new Map(); // test-registered manifests

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Tests (or tools) can register a manifest for a file's sha256 without touching fixtures/. */
export function registerFixtureManifest(fileSha256, manifest) {
  registered.set(fileSha256, { manifest, file: null, manifestPath: null });
}
export function clearRegisteredManifests() {
  registered.clear();
}

function walk(dir, out = []) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const looksLikeManifest = (m) => m && typeof m === "object" && typeof m.filename === "string" && Array.isArray(m.facts);

/** Find the document a manifest describes: same filename under the manifest's packet root. */
function resolveFile(manifestPath, filename, filesByName) {
  const rel = path.relative(FIXTURES_DIR, manifestPath).split(path.sep);
  // packet root = fixtures/<packet> or fixtures/test-cases/<case>
  const rootParts = rel[0] === "test-cases" ? rel.slice(0, 2) : rel.slice(0, 1);
  const root = path.join(FIXTURES_DIR, ...rootParts);
  const candidates = filesByName.get(filename) || [];
  return candidates.find((c) => c.startsWith(root + path.sep)) || candidates[0] || null;
}

/** (Re)build the sha256 -> manifest index from fixtures/**. Cheap enough to run on demand. */
export function buildIndex() {
  const next = new Map();
  if (existsSync(FIXTURES_DIR)) {
    const files = walk(FIXTURES_DIR);
    const filesByName = new Map();
    for (const f of files) {
      const name = path.basename(f);
      if (!filesByName.has(name)) filesByName.set(name, []);
      filesByName.get(name).push(f);
    }
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const inManifestDir = f.split(path.sep).includes("manifest");
      const inTestCases = f.includes(`${path.sep}test-cases${path.sep}`);
      if (!inManifestDir && !inTestCases) continue;
      let m;
      try {
        m = JSON.parse(readFileSync(f, "utf8"));
      } catch {
        continue;
      }
      const manifests = looksLikeManifest(m) ? [m] : Array.isArray(m?.documents) ? m.documents.filter(looksLikeManifest) : [];
      for (const man of manifests) {
        const file = resolveFile(f, man.filename, filesByName);
        if (!file) continue;
        try {
          next.set(sha256(readFileSync(file)), { manifest: man, file, manifestPath: f });
        } catch {
          /* file vanished while the generator runs */
        }
      }
    }
  }
  index = next;
  indexedAt = Date.now();
  return index;
}

/** Manifest for a file's sha256, or null. */
export function findManifest(fileSha256) {
  if (registered.has(fileSha256)) return registered.get(fileSha256).manifest;
  if (!index || (!index.has(fileSha256) && Date.now() - indexedAt > REINDEX_AFTER_MS)) buildIndex();
  return index.get(fileSha256)?.manifest ?? null;
}

/** Ground-truth transcription for page n (1-based) from a manifest, or null. */
export function manifestPageText(manifest, n) {
  const t = manifest?.page_text?.[n - 1];
  return typeof t === "string" ? t : null;
}

// Fact mapping lives in fixture-map.js.
export { mapFact, parseTime, parseDays } from "./fixture-map.js";

export function manifestToExtraction(manifest) {
  const raw = {
    document: {
      category: toCategory(manifest.category) ?? "other",
      title: manifest.title ?? null,
      document_date: parseDate(manifest.document_date),
      author: manifest.author ?? null,
      summary: manifest.summary ?? null,
    },
  };
  const unmapped = [];
  const skipped = [];
  for (const fact of manifest.facts || []) {
    const mapped = mapFact(fact);
    if (mapped.skipped) skipped.push(`${fact.fact_id ?? "?"}: ${mapped.skipped}`);
    else if (!mapped.length) unmapped.push(`${fact.fact_id ?? "?"} (${fact.entity})`);
    for (const { section, item } of mapped) {
      if (section === "pt_plan" || section === "advance_directive") {
        raw[section] = raw[section] ? mergeObj(raw[section], item) : item;
      } else {
        (raw[section] ??= []).push(item);
      }
    }
  }
  const { data, dropped } = coerceExtraction(raw);
  if (!data.document.summary) data.document.summary = fixtureSummary(manifest, data);
  return { data, unmapped, skipped, dropped };
}

function mergeObj(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (Array.isArray(out[k]) && Array.isArray(v)) out[k] = [...new Set([...out[k], ...v])];
    else if (isNil(out[k])) out[k] = v;
  }
  return out;
}

/** Deterministic 1-2 sentence summary built from counts (labelled; not model-written). */
function fixtureSummary(manifest, data) {
  const parts = [];
  const n = (k, label) => data[k]?.length && parts.push(`${data[k].length} ${label}${data[k].length === 1 ? "" : "s"}`);
  n("medications", "medication");
  n("allergies", "allergy record");
  n("dietary_restrictions", "dietary restriction");
  n("exercises", "exercise");
  n("appointments", "appointment");
  n("emergency_contacts", "contact");
  n("care_tasks", "care task");
  n("monitoring", "monitoring instruction");
  n("conditions", "condition");
  const who = manifest.author ? ` from ${manifest.author}` : "";
  return `${manifest.title || manifest.filename}${who}${manifest.document_date ? ` dated ${manifest.document_date}` : ""}.${parts.length ? ` Lists ${parts.join(", ")}.` : ""}`;
}

/** Statistics for diagnostics. */
export function fixtureIndexInfo() {
  if (!index) buildIndex();
  return { manifests: index.size + registered.size, dir: FIXTURES_DIR, exists: existsSync(FIXTURES_DIR) && statSync(FIXTURES_DIR).isDirectory() };
}
