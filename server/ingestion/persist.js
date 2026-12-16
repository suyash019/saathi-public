// Validated persistence of one document's extraction into the structured records.
//
// This is the only path from extraction output to the database. It never deletes records, never
// resolves discrepancies and never chooses a winner between conflicting sources:
//   * same identity + same values           -> add a citation to the existing record
//   * missing values on the existing record -> filled from the new source (and cited)
//   * differing safety-critical values      -> open discrepancy, both records marked 'conflict'
//   * a later-dated document that EXPLICITLY states a change/start/stop
//                                           -> record_changes basis 'explicit', change applied
//   * differences without explicit language -> discrepancy + record_changes basis 'inferred' (not applied)
//   * quote not found on the page           -> record_status 'needs_review'
import { createCitation, linkFact, verifyQuote } from "../lib/citations.js";
import { plain, plainAll } from "../db/connection.js";
import { newId, nowIso, toJson, parseJson } from "../lib/util.js";
import {
  norm,
  medicationKeys,
  primaryMedKey,
  nameKey,
  substanceKey,
  exerciseKey,
  textKey,
  dietKey,
  diffFields,
  displayValue,
  quantitySig,
  MED_COMPARE,
  ALLERGY_COMPARE,
  DIET_COMPARE,
  EXERCISE_COMPARE,
  CONTACT_COMPARE,
  PROVIDER_COMPARE,
  textCompatible,
  textMatches,
  sharesWord,
} from "./reconcile.js";
import { isExcludedCareTask } from "./fixture-map.js";

const LIVE = "record_status IN ('active','needs_review','conflict')";
const COLUMNS = new Map(); // table -> Set(column names)
// Notes that describe what happened (not standing orders): they corroborate or contradict existing
// records but never create new medications, exercises or recurring care requirements.
const OBSERVATIONAL = new Set(["shift_notes", "care_log", "incident_report"]);
const isNil = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);
const bool01 = (v) => (v ? 1 : 0);

const WORD_QTY = { one: 1, two: 2, three: 3, four: 4, half: 0.5, "one-half": 0.5, "one half": 0.5 };
const COUNT_UNIT = { tablet: "tablet", tab: "tablet", capsule: "capsule", cap: "capsule", pill: "tablet", puff: "puff", drop: "drop", patch: "patch", "auto-injector": "auto-injector", injector: "auto-injector", spray: "spray" };
/**
 * Units per administration only when the document states a count of dose units:
 * "500 mg (1 tablet)" -> 1 tablet, "2.5 mg (1/2 tablet)" -> 0.5, "half of a 5 mg tablet" -> 0.5, "2 tablets" -> 2.
 */
export function unitsFromDose(dose) {
  if (!dose) return { unitsPerDose: null, unit: null };
  const re = /(?<![\d,.])(\d+(?:\.\d+)?(?:\s*\/\s*\d+)?|one-half|one half|one|two|three|four|half)\s*(?:of\s+an?\s+(?:[\d.]+\s*(?:mg|mcg|g)\s+)?)?(tablet|tab|capsule|cap|pill|puff|drop|patch|auto-injector|injector|spray)s?\b/i;
  const m = re.exec(String(dose));
  if (!m) return { unitsPerDose: null, unit: null };
  const raw = m[1].toLowerCase();
  const n = WORD_QTY[raw] ?? (raw.includes("/") ? Number(raw.split("/")[0]) / Number(raw.split("/")[1]) : Number(raw));
  return { unitsPerDose: Number.isFinite(n) ? n : null, unit: COUNT_UNIT[m[2].toLowerCase()] ?? null };
}

export class Persister {
  constructor(db, { patientId, caregiverId, document }) {
    this.db = db;
    this.patientId = patientId;
    this.caregiverId = caregiverId;
    this.doc = document;
    this.docDate = document.document_date || null;
    this.extraction = null;
    this.pages = new Map(plainAll(db.prepare("SELECT page_number, text FROM document_pages WHERE document_id = ?").all(document.id)).map((p) => [p.page_number, p.text]));
    this.summary = { created: {}, cited: {}, filled: {}, discrepancies: 0, changes_applied: 0, changes_inferred: 0, unverified_quotes: 0, relocated_quotes: 0, skipped: [], schedule_regeneration: false };
    this.handled = new Set(); // entity ids already changed by an explicit statement in this document
    this.observational = OBSERVATIONAL.has(document.category);
  }

  bump(kind, table) {
    this.summary[kind][table] = (this.summary[kind][table] || 0) + 1;
  }

  // ------------------------------------------------------------ citations
  /** Verify the quote on its stated page; if absent there, find the page that has it. */
  cite(source) {
    const quote = String(source?.quote ?? "").trim();
    let page = Number.isInteger(source?.page) ? source.page : null;
    if (!quote) {
      this.summary.unverified_quotes++;
      return { id: createCitation(this.db, { patientId: this.patientId, documentId: this.doc.id, pageNumber: page, quote: "(no quote provided)", section: source?.section ?? null }).id, verified: false };
    }
    const onPage = page && this.pages.has(page) ? verifyQuote(this.pages.get(page), quote).verified : false;
    if (!onPage) {
      for (const [n, text] of this.pages) {
        if (n !== page && verifyQuote(text, quote).verified) {
          page = n;
          this.summary.relocated_quotes++;
          break;
        }
      }
    }
    if (page && !this.pages.has(page)) page = this.pages.size ? page : null;
    const c = createCitation(this.db, { patientId: this.patientId, documentId: this.doc.id, pageNumber: page, quote, section: source?.section ?? null });
    if (!c.verified) this.summary.unverified_quotes++;
    return c;
  }

  sourceLabel(c) {
    const r = this.db.prepare("SELECT page_number FROM source_citations WHERE id = ?").get(c.id);
    return `${this.doc.original_filename}${r?.page_number ? `, p. ${r.page_number}` : ""}`;
  }

  // ------------------------------------------------------------ generic row helpers
  columnsOf(table) {
    if (!COLUMNS.has(table)) COLUMNS.set(table, new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)));
    return COLUMNS.get(table);
  }

  insert(table, values, { status, citation } = {}) {
    const id = newId();
    const now = nowIso();
    const row = { id, patient_id: this.patientId, ...values, origin: "document", created_at: now, updated_at: now };
    if (status) row.record_status = status;
    const known = this.columnsOf(table);
    for (const k of Object.keys(row)) if (!known.has(k)) delete row[k]; // virtual fields (e.g. medication times)
    const cols = Object.keys(row);
    this.db.prepare(`INSERT INTO ${table}(${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => (row[c] === undefined ? null : row[c])));
    if (citation) linkFact(this.db, table, id, citation.id);
    this.bump("created", table);
    return { ...row };
  }

  update(table, id, values) {
    const cols = Object.keys(values);
    if (!cols.length) return;
    this.db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...cols.map((c) => values[c] ?? null), nowIso(), id);
  }

  setStatus(table, id, status) {
    this.db.prepare(`UPDATE ${table} SET record_status = ?, updated_at = ? WHERE id = ?`).run(status, nowIso(), id);
  }

  live(table) {
    return plainAll(this.db.prepare(`SELECT * FROM ${table} WHERE patient_id = ? AND ${LIVE}`).all(this.patientId));
  }

  /** Latest document_date among a fact's sources (null when none is dated). */
  latestSourceDate(table, id) {
    return (
      this.db
        .prepare(
          `SELECT MAX(d.document_date) AS d FROM fact_sources fs JOIN source_citations c ON c.id = fs.citation_id
           JOIN documents d ON d.id = c.document_id WHERE fs.fact_table = ? AND fs.fact_id = ?`,
        )
        .get(table, id)?.d ?? null
    );
  }

  /** Is this document dated on/after every source of the existing fact? */
  isLater(table, id) {
    if (!this.docDate) return false;
    const latest = this.latestSourceDate(table, id);
    return !latest || this.docDate >= latest;
  }

  /** Fill null columns of an existing row from incoming values (never overwrite). */
  fillNulls(table, row, values, columns) {
    const patch = {};
    for (const c of columns) if (isNil(row[c]) && !isNil(values[c])) patch[c] = values[c];
    if (Object.keys(patch).length) {
      this.update(table, row.id, patch);
      this.bump("filled", table);
    }
  }

  /** Link a citation without promoting the record's status (the source disagrees with it). */
  addCitationOnly(table, row, citation) {
    linkFact(this.db, `${table}.observations`, row.id, citation.id);
  }

  addCitation(table, row, citation) {
    linkFact(this.db, table, row.id, citation.id);
    this.bump("cited", table);
    // A verified source can lift an unverified (needs_review) record, never a conflict.
    if (row.record_status === "needs_review" && citation.verified) this.setStatus(table, row.id, "active");
  }

  // ------------------------------------------------------------ discrepancies and changes
  openDiscrepancy({ entityType, entityKey, entityId = null, field, description, severity, values }) {
    const existing = plain(
      this.db
        .prepare("SELECT * FROM discrepancies WHERE patient_id = ? AND entity_type = ? AND entity_key = ? AND COALESCE(field,'') = ? AND status = 'open'")
        .get(this.patientId, entityType, entityKey, field ?? ""),
    );
    if (existing) {
      const merged = parseJson(existing.values_json, []);
      for (const v of values) {
        if (!merged.some((m) => m.citation_id === v.citation_id || (m.record_id && m.record_id === v.record_id && m.value === v.value))) merged.push(v);
      }
      this.db.prepare("UPDATE discrepancies SET values_json = ? WHERE id = ?").run(toJson(merged), existing.id);
      return existing.id;
    }
    const id = newId();
    this.db
      .prepare("INSERT INTO discrepancies(id, patient_id, entity_type, entity_key, entity_id, field, description, severity, values_json, status, created_at) VALUES (?,?,?,?,?,?,?,?,?, 'open', ?)")
      .run(id, this.patientId, entityType, entityKey, entityId, field ?? null, description, severity, toJson(values), nowIso());
    this.summary.discrepancies++;
    return id;
  }

  recordChange({ entityType, entityId, changeType, basis, fieldChanges, applied }) {
    this.db
      .prepare("INSERT INTO record_changes(id, patient_id, document_id, entity_type, entity_id, change_type, basis, field_changes_json, applied, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(newId(), this.patientId, this.doc.id, entityType, entityId ?? null, changeType, basis, toJson(fieldChanges ?? null), bool01(applied), nowIso());
    if (basis === "explicit" && applied) this.summary.changes_applied++;
    if (basis === "inferred") this.summary.changes_inferred++;
  }

  /** Explicit change statements in this document for an entity (matched by identity keys). */
  explicitFor(entityType, keys) {
    const keySet = keys instanceof Set ? keys : new Set([keys].flat().filter(Boolean));
    return (this.extraction.explicit_changes || []).filter((c) => {
      if (c.entity_type !== entityType) return false;
      const ck = entityType === "medication" ? medicationKeys({ name: c.entity_name }) : new Set([textKey(c.entity_name), exerciseKey(c.entity_name)]);
      for (const k of ck) for (const kk of keySet) if (k && kk && (k === kk || kk.includes(k) || k.includes(kk))) return true;
      return false;
    });
  }

  // ------------------------------------------------------------ identity hints (fixture fact ids)
  /** Row id previously recorded for this identity hint (e.g. a manifest fact_id), if any. */
  keyed(table, key) {
    if (!key) return null;
    return this.db.prepare("SELECT fact_id FROM fact_identity WHERE patient_id = ? AND fact_table = ? AND fact_key = ?").get(this.patientId, table, key)?.fact_id ?? null;
  }
  remember(table, key, id) {
    if (!key || !id) return;
    this.db.prepare("INSERT OR REPLACE INTO fact_identity(patient_id, fact_key, fact_table, fact_id, created_at) VALUES (?,?,?,?,?)").run(this.patientId, key, table, id, nowIso());
  }

  // ------------------------------------------------------------ the generic reconcile step
  /**
   * Reconcile one incoming fact against existing records of the same identity.
   * @param {object} spec  { table, entityType, severity, compare, matches(row), values, columns, citation, entityKey, label, key?, afterInsert?, onSupersede? }
   * @returns {{ row: object, action: string }}
   */
  reconcile(spec) {
    const hinted = this.keyed(spec.table, spec.key);
    const candidates = this.live(spec.table).filter((r) => r.id === hinted || spec.matches(r));
    const out = this.reconcileWith(spec, candidates);
    // Keep the hint pointing at the current record (follows supersessions).
    if (out?.row?.id && !["historical", "skipped"].includes(out.action)) this.remember(spec.table, spec.key, out.row.id);
    return out;
  }

  reconcileWith(spec, candidates) {
    const { table, entityType, severity, compare, values, columns, citation, entityKey, label } = spec;
    const status = citation.verified ? "active" : "needs_review";

    if (!candidates.length && spec.createIfMissing === false) {
      this.summary.skipped.push({ section: table, label, reason: "observational note; no matching record to corroborate" });
      return { row: null, action: "skipped" };
    }
    if (!candidates.length) {
      // A later document may already have retired this fact; an older source is history, not a conflict.
      if (spec.retired) {
        const retired = plainAll(this.db.prepare(`SELECT * FROM ${table} WHERE patient_id = ? AND record_status IN ('superseded','inactive')`).all(this.patientId)).filter(spec.matches);
        const newer = retired.find((r) => this.docDate && (this.latestSourceDate(table, r.id) ?? "") > this.docDate);
        if (newer) {
          const row = this.insert(table, values, { status: "superseded", citation });
          return { row, action: "historical" };
        }
      }
      const row = this.insert(table, values, { status, citation });
      spec.afterInsert?.(row);
      const started = this.explicitFor(entityType, spec.keys ?? entityKey).filter((c) => ["started", "resumed"].includes(c.change_type));
      if (started.length) this.recordChange({ entityType, entityId: row.id, changeType: "added", basis: "explicit", fieldChanges: { statement: started[0].source?.quote ?? null }, applied: true });
      return { row, action: "created" };
    }

    // Prefer a candidate whose values agree with the incoming fact.
    const scored = candidates.map((r) => ({ r, diffs: diffFields(spec.rowForCompare ? spec.rowForCompare(r) : r, values, compare) }));
    const same = scored.find((s) => s.diffs.length === 0);
    if (same) {
      this.addCitation(table, same.r, citation);
      this.fillNulls(table, same.r, values, columns);
      spec.onSame?.(same.r);
      // Another candidate disagrees (an open conflict): this source supports one side of it.
      if (scored.some((s) => s.diffs.length) && same.r.record_status === "conflict") {
        const anyDiff = scored.find((s) => s.diffs.length);
        this.openDiscrepancy({
          entityType,
          entityKey,
          entityId: same.r.id,
          field: anyDiff.diffs.map((d) => d.field).join(","),
          description: `Sources disagree about ${label}.`,
          severity,
          values: [{ value: displayValue(anyDiff.diffs.map((d) => d.field), values), citation_id: citation.id, source: this.sourceLabel(citation), record_id: same.r.id, document_id: this.doc.id }],
        });
      }
      return { row: same.r, action: "cited" };
    }

    const base = scored.find((s) => s.r.record_status !== "conflict") ?? scored[0];
    const diffs = base.diffs;
    const fields = diffs.map((d) => d.field);
    if (this.observational) {
      // A note recording something different from the documented instructions: flag it for a
      // person, but a note is not an order, so records are neither replaced nor disputed.
      this.addCitationOnly(table, base.r, citation);
      this.openDiscrepancy({
        entityType,
        entityKey,
        entityId: base.r.id,
        field: fields.join(","),
        description: `A note records ${label} differently from the documented instructions (${fields.map((f) => f.replace(/_/g, " ")).join(", ")}). Check with the care manager.`,
        severity: "important",
        values: [
          { value: displayValue(fields, spec.rowForCompare ? spec.rowForCompare(base.r) : base.r), citation_id: null, source: "documented instructions", record_id: base.r.id },
          { value: displayValue(fields, values), citation_id: citation.id, source: this.sourceLabel(citation), document_id: this.doc.id },
        ],
      });
      return { row: base.r, action: "observation_differs" };
    }
    const explicit = this.explicitFor(entityType, spec.keys ?? entityKey).filter((c) => ["changed", "started", "resumed", "rescheduled"].includes(c.change_type));
    if (explicit.length && base.r.record_status !== "conflict" && this.isLater(table, base.r.id)) {
      // Documented change from a later document: supersede the old record.
      this.setStatus(table, base.r.id, "superseded");
      const row = this.insert(table, values, { status, citation });
      spec.afterInsert?.(row);
      this.handled.add(row.id);
      this.recordChange({
        entityType,
        entityId: row.id,
        changeType: "updated",
        basis: "explicit",
        fieldChanges: { superseded_id: base.r.id, fields: diffs.map((d) => ({ field: d.field, from: d.existing, to: d.incoming })), statement: explicit[0].source?.quote ?? null, effective_date: explicit[0].effective_date ?? null },
        applied: true,
      });
      this.summary.schedule_regeneration ||= Boolean(spec.scheduleRelevant);
      return { row, action: "superseded" };
    }

    // Existing record came from a LATER explicit change; this older source is history.
    const changedLater = this.db
      .prepare("SELECT 1 FROM record_changes WHERE entity_id = ? AND basis = 'explicit' AND applied = 1 LIMIT 1")
      .get(base.r.id);
    if (changedLater && this.docDate && (this.latestSourceDate(table, base.r.id) ?? "") > this.docDate) {
      const row = this.insert(table, values, { status: "superseded", citation });
      return { row, action: "historical" };
    }

    // Undocumented difference: never choose a winner.
    const row = this.insert(table, values, { status: "conflict", citation });
    spec.afterInsert?.(row);
    for (const s of scored) if (s.r.record_status !== "conflict") this.setStatus(table, s.r.id, "conflict");
    const existingCitation = this.db
      .prepare("SELECT fs.citation_id FROM fact_sources fs JOIN source_citations c ON c.id = fs.citation_id WHERE fs.fact_table = ? AND fs.fact_id = ? ORDER BY c.created_at LIMIT 1")
      .get(table, base.r.id)?.citation_id;
    this.openDiscrepancy({
      entityType,
      entityKey,
      entityId: base.r.id,
      field: fields.join(","),
      description: `Sources disagree about ${label} (${fields.map((f) => f.replace(/_/g, " ")).join(", ")}). Confirm with an appropriate person before acting.`,
      severity,
      values: [
        { value: displayValue(fields, spec.rowForCompare ? spec.rowForCompare(base.r) : base.r), citation_id: existingCitation ?? null, source: existingCitation ? this.labelForCitation(existingCitation) : "existing record", record_id: base.r.id },
        { value: displayValue(fields, values), citation_id: citation.id, source: this.sourceLabel(citation), record_id: row.id, document_id: this.doc.id },
      ],
    });
    this.recordChange({ entityType, entityId: base.r.id, changeType: "updated", basis: "inferred", fieldChanges: { fields: diffs.map((d) => ({ field: d.field, from: d.existing, to: d.incoming })), conflicting_record_id: row.id }, applied: false });
    return { row, action: "conflict" };
  }

  labelForCitation(citationId) {
    const r = this.db.prepare("SELECT c.page_number, d.original_filename FROM source_citations c LEFT JOIN documents d ON d.id = c.document_id WHERE c.id = ?").get(citationId);
    return r ? `${r.original_filename ?? "source"}${r.page_number ? `, p. ${r.page_number}` : ""}` : "source";
  }

  // ------------------------------------------------------------ run
  run(extraction) {
    this.extraction = extraction;
    const x = extraction;
    for (const d of x.demographics) this.demographic(d);
    if (x.advance_directive) this.advanceDirective(x.advance_directive);
    for (const c of x.conditions) this.simple("conditions", "condition", c, { name: c.name, icd10: c.icd10, clinical_status: c.clinical_status, onset_date: c.onset_date, notes: c.notes }, (r) => textMatches(r.name, c.name));
    for (const h of x.medical_history)
      this.simple("medical_history", "medical_history", h, { event: h.event, event_date: h.event_date, details: h.details }, (r) => textMatches(r.event, h.event) && (r.event_date ?? "") === (h.event_date ?? ""));
    for (const m of x.medications) this.medication(m);
    for (const a of x.allergies) this.allergy(a);
    for (const s of x.allergy_statements) this.allergyStatement(s);
    for (const d of x.dietary_restrictions) this.diet(d);
    for (const f of x.food_preferences)
      this.simple("preferences", "preference", f, { category: f.kind === "dislike" ? "food_dislike" : "food_like", item: f.item, details: f.details }, (r) => r.category === (f.kind === "dislike" ? "food_dislike" : "food_like") && textMatches(r.item, f.item));
    const planId = x.pt_plan ? this.ptPlan(x.pt_plan) : null;
    for (const e of x.exercises) this.exercise(e, planId);
    for (const f of x.functional_status) this.functional(f);
    for (const a of x.appointments) this.appointment(a);
    for (const c of x.emergency_contacts) this.contact(c);
    for (const p of x.providers) this.provider(p);
    for (const g of x.care_goals) this.simple("care_goals", "care_goal", g, { goal: g.goal, measure: g.measure, target: g.target, review_date: g.review_date }, (r) => textMatches(r.goal, g.goal));
    for (const s of x.safety_precautions)
      this.simple("safety_precautions", "safety_precaution", s, { precaution: s.precaution, category: s.category, details: s.details }, (r) => textMatches(r.precaution, s.precaution) && (r.category ?? "") === (s.category ?? ""));
    for (const p of x.preferences) this.preference(p);
    for (const n of x.handover_notes ?? [])
      this.simple("handover_notes", "handover_note", n, { note_date: n.note_date, from_who: n.from_who, item: n.item, details: n.details }, (r) => textMatches(r.item, n.item) && (r.note_date ?? "") === (n.note_date ?? ""));
    for (const t of x.care_tasks) this.careTask(t);
    for (const m of x.monitoring) this.monitoring(m);
    for (const s of x.caregiver_schedule) this.availability(s);
    this.applyStops();
    return this.summary;
  }

  /** Low-risk facts: identity match adds a citation and fills nulls; no conflicts. */
  simple(table, entityType, item, values, matches) {
    const citation = this.cite(item.source);
    const status = citation.verified ? "active" : "needs_review";
    const hinted = this.keyed(table, item._key);
    const existing = this.live(table).find((r) => r.id === hinted) ?? this.live(table).find(matches);
    if (existing) {
      this.addCitation(table, existing, citation);
      this.fillNulls(table, existing, values, Object.keys(values));
      this.remember(table, item._key, existing.id);
      return existing;
    }
    const row = this.insert(table, values, { status, citation });
    this.remember(table, item._key, row.id);
    return row;
  }

  // ------------------------------------------------------------ demographics and directives
  demographic(d) {
    const p = plain(this.db.prepare("SELECT * FROM patients WHERE id = ?").get(this.patientId));
    let col = d.field;
    let value = d.value;
    if (col === "full_name") {
      // Split an explicitly stated full name only when first/last are not stated separately.
      const stated = new Set(this.extraction.demographics.map((x) => x.field));
      const parts = String(value).replace(/,/g, " ").trim().split(/\s+/);
      const citation = this.cite(d.source);
      if (parts.length >= 2) {
        if (!stated.has("first_name")) this.fillPatient(p, "first_name", parts[0], citation, { compare: false });
        if (!stated.has("last_name")) this.fillPatient(p, "last_name", parts[parts.length - 1], citation, { compare: false });
      }
      linkFact(this.db, "patients.full_name", this.patientId, citation.id);
      return;
    }
    if (col === "address") value = toJson({ text: value });
    this.fillPatient(p, col === "address" ? "address_json" : col, value, this.cite(d.source));
  }

  fillPatient(p, col, value, citation, { compare = true } = {}) {
    const fact = `patients.${col.replace(/_json$/, "")}`;
    if (isNil(p[col])) {
      this.db.prepare(`UPDATE patients SET ${col} = ?, updated_at = ? WHERE id = ?`).run(value, nowIso(), this.patientId);
      p[col] = value;
      linkFact(this.db, fact, this.patientId, citation.id);
      this.bump("filled", "patients");
      return;
    }
    const a = col === "address_json" ? parseJson(p[col])?.text ?? p[col] : p[col];
    const b = col === "address_json" ? parseJson(value)?.text ?? value : value;
    // Only identity and safety fields are compared; descriptive fields (address wording, living
    // situation, payer for different services) just gain a citation.
    const compared = ["dob", "sex", "code_status", "first_name", "last_name"];
    if (!compare || !compared.includes(col) || norm(a) === norm(b) || (col !== "dob" && col !== "code_status" && textCompatible(a, b))) {
      linkFact(this.db, fact, this.patientId, citation.id);
      return;
    }
    const prior = this.db.prepare("SELECT citation_id FROM fact_sources WHERE fact_table = ? AND fact_id = ? LIMIT 1").get(fact, this.patientId)?.citation_id;
    this.openDiscrepancy({
      entityType: "demographics",
      entityKey: col.replace(/_json$/, ""),
      entityId: this.patientId,
      field: col.replace(/_json$/, ""),
      description: `Sources disagree about the patient's ${col.replace(/_json$/, "").replace(/_/g, " ")}.`,
      severity: col === "code_status" ? "safety_critical" : "important",
      values: [
        { value: String(a), citation_id: prior ?? null, source: prior ? this.labelForCitation(prior) : "patient profile" },
        { value: String(b), citation_id: citation.id, source: this.sourceLabel(citation), document_id: this.doc.id },
      ],
    });
    linkFact(this.db, `${fact}.disputed`, this.patientId, citation.id);
  }

  advanceDirective(a) {
    if (isNil(a.code_status)) return;
    const p = plain(this.db.prepare("SELECT * FROM patients WHERE id = ?").get(this.patientId));
    this.fillPatient(p, "code_status", a.code_status, this.cite(a.source));
  }

  // ------------------------------------------------------------ medications
  medValues(m) {
    const dose = m.dose ?? null;
    const { unitsPerDose, unit } = unitsFromDose(dose);
    return {
      name: m.name,
      generic_name: m.generic_name,
      brand_name: m.brand_name,
      strength: m.strength,
      dose,
      form: m.form,
      route: m.route,
      frequency_text: m.frequency_text,
      sig: m.sig,
      purpose: m.purpose,
      prescriber_name: m.prescriber,
      pharmacy_name: m.pharmacy,
      start_date: m.start_date,
      end_date: m.end_date,
      discontinued_date: m.discontinued_date,
      discontinued_reason: m.discontinued_reason,
      prn: bool01(m.prn),
      prn_indication: m.prn_indication,
      prn_min_interval_hours: m.prn_min_interval_hours,
      prn_max_doses_per_day: m.prn_max_doses_per_day,
      max_daily_dose: m.max_daily_dose,
      food_instructions: m.food_instructions,
      special_instructions: m.special_instructions,
      quantity_dispensed: m.quantity_dispensed,
      quantity_unit: m.quantity_unit ?? unit,
      units_per_dose: unitsPerDose,
      days_supply: m.days_supply,
      refills_remaining: m.refills_remaining,
      last_fill_date: m.last_fill_date,
    };
  }

  medTimes(medId) {
    return plainAll(this.db.prepare("SELECT time_of_day, meal_anchor, anchor_offset_minutes AS offset_minutes FROM medication_schedules WHERE medication_id = ? AND documented = 1").all(medId));
  }

  insertMedSchedules(medId, m) {
    const now = nowIso();
    for (const t of m.times || []) {
      if (!t.time_of_day && !t.meal_anchor) continue;
      this.db
        .prepare(
          "INSERT INTO medication_schedules(id, medication_id, patient_id, time_of_day, meal_anchor, anchor_offset_minutes, days_of_week_json, start_date, end_date, dose_text, documented, notes, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)",
        )
        .run(newId(), medId, this.patientId, t.time_of_day ?? null, t.meal_anchor ?? null, t.offset_minutes ?? null, t.days_of_week?.length ? toJson(t.days_of_week) : null, m.start_date ?? null, m.end_date ?? null, t.dose_text ?? m.dose ?? null, `documented in ${this.doc.original_filename}`, now);
    }
  }

  medication(m) {
    const keys = medicationKeys(m);
    const key = primaryMedKey(m);
    // An item that only restates the pre-change value of an explicit change is history, not current.
    const changes = this.explicitFor("medication", keys).filter((c) => c.change_type === "changed");
    if (changes.some((c) => c.old_value && [m.strength, m.dose, m.frequency_text].some((v) => v && quantitySig(v) === quantitySig(c.old_value)) && !(c.new_value && [m.strength, m.dose, m.frequency_text].some((v) => v && quantitySig(v) === quantitySig(c.new_value))))) {
      this.summary.skipped.push({ section: "medications", name: m.name, reason: "describes the value before a documented change" });
      return;
    }
    const citation = this.cite(m.source);
    const values = this.medValues(m);
    const isStopped = m.status === "discontinued" || !isNil(m.discontinued_date);
    const matches = (r) => [...medicationKeys(r)].some((k) => keys.has(k));

    if (isStopped) {
      const active = this.live("medications").filter(matches);
      if (active.length) {
        for (const r of active) this.discontinue(r, { date: m.discontinued_date || this.docDate, reason: m.discontinued_reason, citation, quote: m.source?.quote });
      } else {
        const row = this.insert("medications", values, { status: "inactive", citation });
        this.insertMedSchedules(row.id, m);
      }
      return;
    }

    this.reconcile({
      table: "medications",
      entityType: "medication",
      severity: "safety_critical",
      compare: MED_COMPARE,
      values: { ...values, times: m.times?.length ? m.times : null },
      columns: Object.keys(values),
      citation,
      key: m._key,
      entityKey: key,
      keys,
      label: `${m.name}`,
      matches,
      createIfMissing: !this.observational,
      retired: true,
      scheduleRelevant: true,
      rowForCompare: (r) => ({ ...r, times: this.medTimes(r.id) }),
      onSame: (r) => {
        // A later source documents the administration times the first one did not state.
        if (m.times?.length && !this.medTimes(r.id).length) {
          this.insertMedSchedules(r.id, m);
          this.summary.schedule_regeneration = true;
        }
      },
      afterInsert: (row) => {
        // `times` is virtual (medication_schedules); remove it from the inserted row object.
        this.insertMedSchedules(row.id, m);
        this.summary.schedule_regeneration = true;
      },
    });
  }

  discontinue(row, { date, reason, citation, quote }) {
    if (!this.isLater("medications", row.id) && this.latestSourceDate("medications", row.id)) {
      // The stop statement is older than the record's newest source: do not apply; flag it.
      this.recordChange({ entityType: "medication", entityId: row.id, changeType: "discontinued", basis: "explicit", fieldChanges: { statement: quote ?? null, note: "stop statement is older than the newest source" }, applied: false });
      return;
    }
    this.update("medications", row.id, { discontinued_date: date ?? null, discontinued_reason: reason ?? row.discontinued_reason ?? null, record_status: "inactive" });
    linkFact(this.db, "medications", row.id, citation.id);
    this.handled.add(row.id);
    this.recordChange({ entityType: "medication", entityId: row.id, changeType: "discontinued", basis: "explicit", fieldChanges: { discontinued_date: date ?? null, statement: quote ?? null }, applied: true });
    this.summary.schedule_regeneration = true;
  }

  /** Explicit stop/cancel statements without a matching item in this document. */
  applyStops() {
    for (const c of this.extraction.explicit_changes || []) {
      if (!["stopped", "cancelled", "held"].includes(c.change_type)) continue;
      if (c.entity_type === "medication") {
        const keys = medicationKeys({ name: c.entity_name });
        const rows = this.live("medications").filter((r) => [...medicationKeys(r)].some((k) => keys.has(k)) && !this.handled.has(r.id));
        const citation = this.cite(c.source);
        if (!rows.length) {
          this.recordChange({ entityType: "medication", entityId: null, changeType: "discontinued", basis: "explicit", fieldChanges: { entity_name: c.entity_name, statement: c.source?.quote ?? null, note: "no matching medication on record" }, applied: false });
          continue;
        }
        for (const r of rows) {
          if (c.change_type === "held") {
            this.setStatus("medications", r.id, "conflict");
            linkFact(this.db, "medications", r.id, citation.id);
            this.openDiscrepancy({
              entityType: "medication",
              entityKey: primaryMedKey(r),
              entityId: r.id,
              field: "status",
              description: `${r.name} is documented as on hold. Confirm with the prescriber before giving or skipping it.`,
              severity: "safety_critical",
              values: [{ value: "held", citation_id: citation.id, source: this.sourceLabel(citation), record_id: r.id, document_id: this.doc.id }],
            });
            this.recordChange({ entityType: "medication", entityId: r.id, changeType: "updated", basis: "explicit", fieldChanges: { status: "held", statement: c.source?.quote ?? null }, applied: false });
          } else {
            this.discontinue(r, { date: c.effective_date || this.docDate, reason: c.reason, citation, quote: c.source?.quote });
          }
        }
      } else if (c.entity_type === "appointment" && c.change_type === "cancelled") {
        const rows = this.live("appointments").filter((r) => textKey(r.title).includes(textKey(c.entity_name)) || textKey(c.entity_name).includes(textKey(r.title)));
        const citation = this.cite(c.source);
        for (const r of rows) {
          if (!this.isLater("appointments", r.id)) continue;
          this.update("appointments", r.id, { record_status: "inactive" });
          linkFact(this.db, "appointments", r.id, citation.id);
          this.recordChange({ entityType: "appointment", entityId: r.id, changeType: "discontinued", basis: "explicit", fieldChanges: { statement: c.source?.quote ?? null }, applied: true });
          this.summary.schedule_regeneration = true;
        }
      } else if (["exercise", "dietary_restriction", "care_task"].includes(c.entity_type) && c.change_type === "stopped") {
        const table = { exercise: "pt_exercises", dietary_restriction: "dietary_restrictions", care_task: null }[c.entity_type];
        if (!table) continue;
        const k = exerciseKey(c.entity_name);
        const rows = this.live(table).filter((r) => {
          const rk = exerciseKey(r.name ?? r.description ?? "");
          return rk && (rk === k || rk.includes(k) || k.includes(rk));
        });
        const citation = this.cite(c.source);
        for (const r of rows) {
          if (!this.isLater(table, r.id)) continue;
          this.update(table, r.id, { record_status: "inactive" });
          linkFact(this.db, table, r.id, citation.id);
          this.recordChange({ entityType: c.entity_type, entityId: r.id, changeType: "discontinued", basis: "explicit", fieldChanges: { statement: c.source?.quote ?? null }, applied: true });
          this.summary.schedule_regeneration = true;
        }
      }
    }
  }

  // ------------------------------------------------------------ allergies
  allergy(a) {
    const key = substanceKey(a.substance);
    const citation = this.cite(a.source);
    const values = { substance: a.substance, category: a.category, reaction: a.reaction, severity: a.severity, notes: a.notes };
    const { row } = this.reconcile({
      table: "allergies",
      entityType: "allergy",
      severity: "safety_critical",
      compare: ALLERGY_COMPARE,
      values,
      columns: Object.keys(values),
      citation,
      key: a._key,
      entityKey: key,
      label: `the ${a.substance} allergy`,
      matches: (r) => substanceKey(r.substance) === key,
    });
    if (row.category === "other" && a.category !== "other") this.update("allergies", row.id, { category: a.category });
    // An allergy contradicts any "no known allergies" statement of the same scope.
    const scope = a.category === "medication" ? ["no_known_allergies", "no_known_drug_allergies"] : a.category === "food" ? ["no_known_allergies", "no_known_food_allergies"] : ["no_known_allergies"];
    const statements = this.live("allergy_statements").filter((s) => scope.includes(s.statement));
    if (statements.length) this.nkaConflict(statements, [row], citation);
  }

  allergyStatement(s) {
    const citation = this.cite(s.source);
    const existing = this.live("allergy_statements").find((r) => r.statement === s.statement);
    let row;
    if (existing) {
      this.addCitation("allergy_statements", existing, citation);
      row = existing;
    } else {
      row = this.insert("allergy_statements", { statement: s.statement }, { status: citation.verified ? "active" : "needs_review", citation });
      // insert() adds origin, which allergy_statements lacks; handled by the column list below.
    }
    const allergies = this.live("allergies").filter((a) => (s.statement === "no_known_drug_allergies" ? a.category === "medication" : s.statement === "no_known_food_allergies" ? a.category === "food" : true));
    if (allergies.length) this.nkaConflict([row], allergies, citation);
  }

  nkaConflict(statements, allergies, citation) {
    for (const s of statements) this.setStatus("allergy_statements", s.id, "conflict");
    for (const a of allergies) this.setStatus("allergies", a.id, "conflict");
    const values = [];
    for (const s of statements) {
      const c = this.db.prepare("SELECT citation_id FROM fact_sources WHERE fact_table = 'allergy_statements' AND fact_id = ? LIMIT 1").get(s.id)?.citation_id;
      values.push({ value: s.statement.replace(/_/g, " "), citation_id: c ?? null, source: c ? this.labelForCitation(c) : "record", record_id: s.id });
    }
    for (const a of allergies) {
      const c = this.db.prepare("SELECT citation_id FROM fact_sources WHERE fact_table = 'allergies' AND fact_id = ? ORDER BY rowid DESC LIMIT 1").get(a.id)?.citation_id;
      values.push({ value: `allergy: ${a.substance}${a.reaction ? ` (${a.reaction})` : ""}`, citation_id: c ?? null, source: c ? this.labelForCitation(c) : "record", record_id: a.id });
    }
    this.openDiscrepancy({
      entityType: "allergy",
      entityKey: "allergy_status",
      field: "presence",
      description: "One source says the patient has no known allergies while another lists an allergy. Treat the allergy as possible and confirm with the prescriber or care manager.",
      severity: "safety_critical",
      values,
    });
  }

  // ------------------------------------------------------------ diet
  diet(d) {
    const key = dietKey(d);
    const citation = this.cite(d.source);
    let relatedId = null;
    if (d.related_medication) {
      const keys = medicationKeys({ name: d.related_medication });
      relatedId = this.live("medications").find((r) => [...medicationKeys(r)].some((k) => keys.has(k)))?.id ?? null;
    }
    const values = { kind: d.kind, description: d.description, limit_value: d.limit_value, limit_min: d.limit_min, limit_unit: d.limit_unit, limit_period: d.limit_period, related_medication_id: relatedId };
    this.reconcile({
      table: "dietary_restrictions",
      entityType: "dietary_restriction",
      severity: "safety_critical",
      compare: d.kind === "texture" ? { description: textCompatible } : DIET_COMPARE,
      values,
      columns: Object.keys(values),
      citation,
      key: d._key,
      entityKey: key,
      keys: new Set([textKey(d.description), d.kind]),
      label: `the ${d.kind.replace(/_/g, " ")} restriction`,
      matches: (r) =>
        r.kind === d.kind &&
        (["carbohydrate", "sodium", "fluid", "calorie", "protein", "texture"].includes(d.kind)
          ? dietKey({ ...r, related_medication: null }) === dietKey({ ...d, related_medication: null })
          : textMatches(r.description, d.description)),
      retired: true,
    });
  }

  // ------------------------------------------------------------ therapy
  ptPlan(p) {
    const citation = this.cite(p.source);
    const key = nameKey(p.therapist || p.organization || "pt");
    const values = { therapist: p.therapist, organization: p.organization, visit_frequency: p.visit_frequency, start_date: p.start_date, end_date: p.end_date, precautions_json: p.precautions?.length ? toJson(p.precautions) : null, goals_json: p.goals?.length ? toJson(p.goals) : null };
    const existing = this.live("pt_plans").find((r) => nameKey(r.therapist || r.organization || "pt") === key);
    if (existing) {
      this.addCitation("pt_plans", existing, citation);
      this.fillNulls("pt_plans", existing, values, Object.keys(values));
      const merge = (col, list) => {
        if (!list?.length) return;
        const cur = parseJson(existing[col], []);
        const merged = [...cur, ...list.filter((x) => !cur.some((c) => textKey(c) === textKey(x)))];
        if (merged.length !== cur.length) this.update("pt_plans", existing.id, { [col]: toJson(merged) });
      };
      merge("precautions_json", p.precautions);
      merge("goals_json", p.goals);
      return existing.id;
    }
    return this.insert("pt_plans", values, { status: citation.verified ? "active" : "needs_review", citation }).id;
  }

  exercise(e, planId) {
    const key = exerciseKey(e.name);
    const citation = this.cite(e.source);
    const values = {
      plan_id: planId,
      name: e.name,
      description: e.description,
      sets: e.sets,
      reps: e.reps,
      hold_seconds: e.hold_seconds,
      duration_minutes: e.duration_minutes,
      times_per_day: e.times_per_day,
      days_per_week: e.days_per_week,
      assistance: e.assistance,
      equipment: e.equipment,
      precautions: e.precautions,
      instructions: e.instructions,
    };
    this.reconcile({
      table: "pt_exercises",
      entityType: "exercise",
      severity: "safety_critical",
      compare: EXERCISE_COMPARE,
      values,
      columns: Object.keys(values),
      citation,
      key: e._key,
      entityKey: key,
      label: `the exercise "${e.name}"`,
      createIfMissing: !this.observational,
      matches: (r) => exerciseKey(r.name) === key,
      retired: true,
      scheduleRelevant: true,
      afterInsert: () => (this.summary.schedule_regeneration = true),
    });
  }

  functional(f) {
    const citation = this.cite(f.source);
    const values = { domain: f.domain, item: f.item, level: f.level, score: f.score, details: f.details };
    const hinted = this.keyed("functional_status", f._key);
    const existing = this.live("functional_status").filter((r) => r.id === hinted || (r.domain === f.domain && textKey(r.item) === textKey(f.item)));
    const same = existing.find((r) => textCompatible(r.level, f.level) && (r.score == null || f.score == null || Number(r.score) === Number(f.score)));
    if (same) {
      this.addCitation("functional_status", same, citation);
      this.remember("functional_status", f._key, same.id);
      this.fillNulls("functional_status", same, values, Object.keys(values));
      return;
    }
    const row = this.insert("functional_status", values, { status: citation.verified ? "active" : "needs_review", citation });
    this.remember("functional_status", f._key, row.id);
    if (existing.length) {
      // Assessments change over time; record a minor discrepancy, keep both rows readable.
      const prior = existing[0];
      const pc = this.db.prepare("SELECT citation_id FROM fact_sources WHERE fact_table = 'functional_status' AND fact_id = ? LIMIT 1").get(prior.id)?.citation_id;
      this.openDiscrepancy({
        entityType: "functional_status",
        entityKey: `${f.domain}:${textKey(f.item)}`,
        entityId: prior.id,
        field: "level",
        description: `Sources describe ${f.item} differently.`,
        severity: "minor",
        values: [
          { value: [prior.level, prior.score].filter((v) => v != null).join(" / "), citation_id: pc ?? null, source: pc ? this.labelForCitation(pc) : "record", record_id: prior.id },
          { value: [f.level, f.score].filter((v) => v != null).join(" / "), citation_id: citation.id, source: this.sourceLabel(citation), record_id: row.id, document_id: this.doc.id },
        ],
      });
      this.recordChange({ entityType: "functional_status", entityId: prior.id, changeType: "updated", basis: "inferred", fieldChanges: { level: { from: prior.level, to: f.level } }, applied: false });
    }
  }

  // ------------------------------------------------------------ appointments
  appointment(a) {
    const citation = this.cite(a.source);
    const startsAt = a.date && a.time ? `${a.date}T${a.time}` : null;
    const notes = [a.notes, !startsAt && a.date ? `Date documented: ${a.date}; time not stated.` : null].filter(Boolean).join(" ") || null;
    const values = { title: a.title, kind: a.kind, provider_name: a.provider_name, location: a.location, starts_at: startsAt, duration_minutes: a.duration_minutes, prep_instructions: a.prep_instructions, transport: a.transport, notes };
    const key = textKey(a.title);
    const live = this.live("appointments");
    // Same date and time = the same appointment (titles vary between documents).
    const hintedId = this.keyed("appointments", a._key);
    const sameSlot = (hintedId && live.find((r) => r.id === hintedId && (!startsAt || !r.starts_at || r.starts_at === startsAt))) || (startsAt ? live.find((r) => r.starts_at === startsAt) : live.find((r) => !r.starts_at && textMatches(r.title, a.title) && (r.notes ?? "").includes(a.date ?? "~")));
    if (sameSlot) {
      this.addCitation("appointments", sameSlot, citation);
      this.remember("appointments", a._key, sameSlot.id);
      this.fillNulls("appointments", sameSlot, values, Object.keys(values));
      return;
    }
    // A different date/time for what looks like the same one-off appointment is a discrepancy.
    // Recurring visits (several dates for one title in a document or on record) are not compared.
    const sameTitle = (r) => textKey(r.title) === key || (a.provider_name && r.provider_name && nameKey(a.provider_name) === nameKey(r.provider_name) && textMatches(r.title, a.title));
    const inThisDoc = (this.extraction.appointments || []).filter((x) => textKey(x.title) === key).length;
    const onRecord = live.filter(sameTitle);
    const near = startsAt && inThisDoc <= 1 && onRecord.length === 1
      ? onRecord.filter((r) => {
          if (!r.starts_at) return false;
          if (a.provider_name && r.provider_name && nameKey(a.provider_name) !== nameKey(r.provider_name)) return false;
          return Math.abs(new Date(`${r.starts_at.slice(0, 10)}T00:00:00Z`) - new Date(`${startsAt.slice(0, 10)}T00:00:00Z`)) <= 14 * 86400000;
        })
      : [];
    if (!near.length) {
      this.remember("appointments", a._key, this.insert("appointments", values, { status: citation.verified ? "active" : "needs_review", citation }).id);
      this.summary.schedule_regeneration = true;
      return;
    }
    this.reconcile({
      table: "appointments",
      entityType: "appointment",
      severity: "important",
      compare: { starts_at: (x, y) => x === y },
      values,
      columns: Object.keys(values),
      citation,
      key: a._key,
      entityKey: `${key}`,
      keys: new Set([key]),
      label: `the ${a.title} appointment`,
      matches: (r) => near.some((n) => n.id === r.id),
      scheduleRelevant: true,
    });
  }

  // ------------------------------------------------------------ people
  contact(c) {
    const key = nameKey(c.name);
    const citation = this.cite(c.source);
    const values = { name: c.name, relationship: c.relationship, phone: c.phone, alt_phone: c.alt_phone, email: c.email, location: c.location, is_healthcare_proxy: c.is_healthcare_proxy == null ? null : bool01(c.is_healthcare_proxy), priority: c.priority, notes: c.notes };
    this.reconcile({
      table: "emergency_contacts",
      entityType: "emergency_contact",
      severity: "important",
      compare: CONTACT_COMPARE,
      values: { ...values, is_healthcare_proxy: values.is_healthcare_proxy ?? 0 },
      columns: Object.keys(values).filter((k) => k !== "is_healthcare_proxy"),
      citation,
      key: c._key,
      entityKey: key,
      keys: new Set([key]),
      label: `the contact details for ${c.name}`,
      matches: (r) => nameKey(r.name) === key,
    });
    if (c.is_healthcare_proxy) this.db.prepare("UPDATE emergency_contacts SET is_healthcare_proxy = 1 WHERE patient_id = ? AND " + LIVE + " AND name = ?").run(this.patientId, c.name);
  }

  provider(p) {
    const key = nameKey(p.name);
    const citation = this.cite(p.source);
    const values = { name: p.name, role: p.role, organization: p.organization, phone: p.phone, fax: p.fax, email: p.email, address: p.address };
    this.reconcile({
      table: "providers",
      entityType: "provider",
      severity: "minor",
      compare: PROVIDER_COMPARE,
      values,
      columns: Object.keys(values),
      citation,
      key: p._key,
      entityKey: key,
      keys: new Set([key]),
      label: `the phone number for ${p.name}`,
      matches: (r) => nameKey(r.name) === key,
    });
  }

  preference(p) {
    const citation = this.cite(p.source);
    const values = { category: p.category, item: p.item, details: p.details, time_of_day: p.time_of_day };
    const hinted = this.keyed("preferences", p._key);
    const existing = this.live("preferences").find((r) => r.id === hinted) ?? this.live("preferences").find((r) => r.category === p.category && textKey(r.item) === textKey(p.item));
    if (!existing) {
      const row = this.insert("preferences", values, { status: citation.verified ? "active" : "needs_review", citation });
      this.remember("preferences", p._key, row.id);
      return row;
    }
    this.addCitation("preferences", existing, citation);
    if (existing.time_of_day && p.time_of_day && existing.time_of_day !== p.time_of_day) {
      const pc = this.db.prepare("SELECT citation_id FROM fact_sources WHERE fact_table = 'preferences' AND fact_id = ? LIMIT 1").get(existing.id)?.citation_id;
      this.openDiscrepancy({
        entityType: "preference",
        entityKey: `${p.category}:${textKey(p.item)}`,
        entityId: existing.id,
        field: "time_of_day",
        description: `Sources give different preferred times for ${p.item}.`,
        severity: "minor",
        values: [
          { value: existing.time_of_day, citation_id: pc ?? null, source: pc ? this.labelForCitation(pc) : "record", record_id: existing.id },
          { value: p.time_of_day, citation_id: citation.id, source: this.sourceLabel(citation), document_id: this.doc.id },
        ],
      });
    } else this.fillNulls("preferences", existing, values, Object.keys(values));
  }

  // ------------------------------------------------------------ care requirements (non-med, non-exercise, non-appointment, non-meal)
  requirement({ category, title, description, recurrence, durationMinutes, time, windowStart, windowEnd, instructions, citation, clinical, key = null }) {
    const hasWindow = windowStart && windowEnd;
    let constraint = "flexible";
    let basis = "no documented time";
    if (recurrence.freq === "as_needed") {
      constraint = "as_needed";
      basis = "documented as needed";
    } else if (time || hasWindow) {
      const what = time ? `documented time ${time}` : `documented window ${windowStart}-${windowEnd}`;
      if (clinical) [constraint, basis] = ["hard", `${what} (monitoring/clinical)`];
      else if (category === "personal_care") [constraint, basis] = ["soft", `${what} (preferred time for personal care)`];
      else [constraint, basis] = ["flexible", `${what} (non-clinical task)`];
    }
    if (!citation.verified) basis += "; source quote not verified";
    // Same requirement: same category and documented start time with a shared key word
    // ("Dressing assistance" ~ "Lower-body dressing / undressing" at 07:30), or matching titles.
    const start = time ?? windowStart ?? null;
    const startOf = (r) => r.fixed_time ?? parseJson(r.preferred_window_json)?.start ?? parseJson(r.allowed_window_json)?.start ?? null;
    const hinted = this.keyed("care_requirements", key);
    const existing =
      (hinted ? plainAll(this.db.prepare("SELECT * FROM care_requirements WHERE id = ? AND active = 1").all(hinted))[0] : null) ??
      plainAll(this.db.prepare("SELECT * FROM care_requirements WHERE patient_id = ? AND origin = 'document' AND active = 1 AND category = ?").all(this.patientId, category)).find((r) =>
        start ? startOf(r) === start && (sharesWord(r.title, title) || category === "monitoring") : !startOf(r) && textMatches(r.title, title),
      );
    if (existing) this.remember("care_requirements", key, existing.id);
    if (existing) {
      linkFact(this.db, "care_requirements", existing.id, citation.id);
      this.bump("cited", "care_requirements");
      return existing.id;
    }
    if (this.observational) {
      this.summary.skipped.push({ section: "care_requirements", title, reason: "observational note; no matching requirement" });
      return null;
    }
    const id = newId();
    const now = nowIso();
    const fixed = constraint === "hard" && time ? time : null;
    const preferred = constraint !== "hard" && (time || hasWindow) ? { start: time ?? windowStart, end: time ?? windowEnd } : null;
    // "Call the pharmacy before 5:30 (they close)": a documented deadline is a hard end even for a
    // flexible task, so a replan can move it but never past the deadline.
    const deadline = !clinical && constraint !== "hard" && hasWindow && /\b(?:before|by|no later than)\s+\d/i.test(`${title} ${description ?? ""} ${instructions ?? ""}`);
    if (deadline) basis = `${basis}; must be done by ${windowEnd} (documented)`;
    const allowed = (constraint === "hard" || deadline) && hasWindow ? { start: windowStart, end: windowEnd } : null;
    this.db
      .prepare(
        `INSERT INTO care_requirements(id, patient_id, category, title, description, recurrence_json, duration_minutes, duration_source, fixed_time,
           preferred_window_json, allowed_window_json, constraint_type, constraint_basis, priority, requires_attention, can_reschedule, can_skip,
           instructions, linked_table, linked_id, origin, active, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,NULL,NULL,'document',1,?,?)`,
      )
      .run(
        id,
        this.patientId,
        category,
        title,
        description ?? null,
        toJson(recurrence),
        durationMinutes ?? null,
        durationMinutes ? "documented" : null,
        fixed,
        toJson(preferred),
        toJson(allowed),
        constraint,
        basis,
        clinical ? 2 : category === "personal_care" ? 3 : 4,
        constraint === "hard" ? 0 : 1,
        clinical ? 0 : 1,
        instructions ?? null,
        now,
        now,
      );
    linkFact(this.db, "care_requirements", id, citation.id);
    this.remember("care_requirements", key, id);
    this.bump("created", "care_requirements");
    this.summary.schedule_regeneration = true;
    return id;
  }

  recurrenceFor(t) {
    const freq = t.frequency ?? (t.days_of_week?.length ? "weekly" : t.date ? "once" : t.time_of_day || t.window_start || t.times?.length ? "daily" : "as_needed");
    const r = { freq };
    if (t.days_of_week?.length) r.days = t.days_of_week;
    if (t.times_per_day) r.times_per_day = t.times_per_day;
    if (t.date) r.date = t.date;
    return r;
  }

  careTask(t) {
    if (isExcludedCareTask(t.title)) {
      // Medications, meals, exercises, appointments and caregiver breaks are scheduled from their own records.
      this.summary.skipped.push({ section: "care_tasks", title: t.title, reason: "scheduled from medication/meal/exercise/appointment records" });
      return;
    }
    const citation = this.cite(t.source);
    this.requirement({
      category: t.category,
      title: t.title,
      description: t.description,
      recurrence: this.recurrenceFor(t),
      durationMinutes: t.duration_minutes,
      time: t.time_of_day,
      windowStart: t.window_start,
      windowEnd: t.window_end,
      instructions: t.instructions,
      citation,
      clinical: t.category === "monitoring",
      key: t._key,
    });
  }

  monitoring(m) {
    const citation = this.cite(m.source);
    const instructions = [m.instructions, m.report_thresholds ? `Report: ${m.report_thresholds}` : null].filter(Boolean).join(" ") || null;
    const times = (m.times || []).filter((t) => /^\d{2}:\d{2}$/.test(t));
    const recurrence = this.recurrenceFor({ ...m, times });
    for (const time of times.length ? times : [null]) {
      this.requirement({ category: "monitoring", title: m.title, description: m.measure, recurrence, durationMinutes: null, time, instructions, citation, clinical: true, key: m._key ? `${m._key}#${time ?? ""}` : null });
    }
  }

  availability(s) {
    if (this.observational) return;
    if (!s.start_time || !s.end_time || !/^\d{2}:\d{2}$/.test(s.start_time) || !/^\d{2}:\d{2}$/.test(s.end_time)) {
      this.summary.skipped.push({ section: "caregiver_schedule", reason: "start or end time not documented as HH:MM" });
      return;
    }
    const caregiverId =
      this.caregiverId ||
      this.db.prepare("SELECT caregiver_id FROM caregiver_patients WHERE patient_id = ? ORDER BY created_at LIMIT 1").get(this.patientId)?.caregiver_id;
    if (!caregiverId) return;
    const citation = this.cite(s.source);
    const days = s.date ? [null] : s.days_of_week?.length ? s.days_of_week : [0, 1, 2, 3, 4, 5, 6];
    for (const day of days) {
      const existing = this.db
        .prepare("SELECT id FROM caregiver_availability WHERE caregiver_id = ? AND patient_id = ? AND kind = ? AND COALESCE(day_of_week,-1) = ? AND COALESCE(date,'') = ? AND start_time = ? AND end_time = ?")
        .get(caregiverId, this.patientId, s.kind, day ?? -1, s.date ?? "", s.start_time, s.end_time);
      const id = existing?.id ?? newId();
      if (!existing) {
        this.db
          .prepare("INSERT INTO caregiver_availability(id, caregiver_id, patient_id, kind, day_of_week, date, start_time, end_time, source, notes, created_at) VALUES (?,?,?,?,?,?,?,?, 'service_agreement', ?, ?)")
          .run(id, caregiverId, this.patientId, s.kind, day, s.date ?? null, s.start_time, s.end_time, s.notes ?? null, nowIso());
        this.bump("created", "caregiver_availability");
        this.summary.schedule_regeneration = true;
      }
      linkFact(this.db, "caregiver_availability", id, citation.id);
    }
  }
}

/** Persist one document's extraction. Synchronous; call inside transaction(). */
export function persistExtraction(db, { patientId, caregiverId, document, extraction }) {
  return new Persister(db, { patientId, caregiverId, document }).run(extraction);
}
