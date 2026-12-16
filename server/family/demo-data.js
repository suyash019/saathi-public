// The synthetic demo child, Timmy Miller (fictional), built from the family handover packet through the
// real onboarding pipeline: documents uploaded and processed (pages, citations, medications and other
// facts), care requirements derived, and a schedule generated from today. Two callers share it:
//
//   scripts/seed-demo.js   the shared demo family: Grandma (FAMILY_DEMO_EMAIL) owns Timmy and Mom, Dad and
//                          Ben are linked as separate accounts.
//   POST /api/demo-data    a private copy for one signed-in account, which becomes Timmy's only parent. The
//                          child is marked synthetic (patients.synthetic_owner_id) so the UI labels it and
//                          DELETE /api/demo-data can remove it. No other accounts are created or linked.
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { config, ROOT } from "../config.js";
import { plain, plainAll, transaction } from "../db/connection.js";
import { createPatient } from "../routes/core.js";
import { ingestFiles, processPendingDocuments } from "../ingestion/index.js";
import { deriveCareRequirements, generateSchedule } from "../scheduling/index.js";
import { deleteDocumentChunks } from "../vector/store.js";
import { AppError, localNow, newId, nowIso, toJson } from "../lib/util.js";

export const FAMILY_HANDOVER_PACKET = path.join(ROOT, "fixtures", "test-cases", "family_handover", "packet");
export const TIMMY = Object.freeze({ display_name: "Timmy Miller", preferred_name: "Timmy", first_name: "Timmy", last_name: "Miller" });
/** The seeded demo family's other logins (scripts/seed-demo.js); Grandma's is config.familyDemo.email. */
export const SEEDED_FAMILY = Object.freeze({
  mom: "anjali.rao@example.com",
  dad: "vikram.rao@example.com",
  brother: "dev.rao@example.com",
});

const MEDIA = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".txt": "text/plain",
};

/** The documents in a fixture packet folder, in name order. */
export function packetFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => MEDIA[path.extname(f).toLowerCase()])
    .sort()
    .map((f) => ({ filename: f, mediaType: MEDIA[path.extname(f).toLowerCase()], buffer: readFileSync(path.join(dir, f)) }));
}

/**
 * Upload a packet of synthetic documents for a child and wait until they are processed.
 * @param {{ db, ownerId:string, patientId:string, packetDir:string, mode?:'auto'|'model'|'fixture', log?:(m:string)=>void, label?:string }} p
 */
export async function ingestPacket({ db, ownerId, patientId, packetDir, mode, log = () => {}, label = "" }) {
  const files = packetFiles(packetDir);
  if (!files.length) {
    log(`  No documents found in ${packetDir}`);
    return { documents: 0, counts: {} };
  }
  const t0 = Date.now();
  const { documents } = await ingestFiles({ db, caregiverId: ownerId, patientId, files, mode, background: false });
  log(`  ${label}: uploaded ${documents.length} documents, processing...`);
  await processPendingDocuments({ db, patientId, mode });
  const counts = Object.fromEntries(db.prepare("SELECT status, COUNT(*) n FROM documents WHERE patient_id = ? GROUP BY status").all(patientId).map((r) => [r.status, r.n]));
  log(`  processed in ${Math.round((Date.now() - t0) / 1000)} s: ${JSON.stringify(counts)}`);
  return { documents: documents.length, counts };
}

/**
 * Timmy Miller from the family handover packet: documents, extracted facts, medications, and the
 * schedule from `startDate`. The owner's tasks are generated for them.
 * @param {object} p
 * @param {string} [p.patientId]   an existing Timmy to fill (re-seeding); created for the owner if absent
 * @param {(patientId:string)=>Promise<void>|void} [p.beforeSchedule]  e.g. link the rest of the family
 * @returns {Promise<{ patientId:string, schedule:object }>}
 */
export async function seedTimmy({ db, ownerId, patientId = null, mode, startDate, days = 14, nowLocal = null, beforeSchedule = null, log = () => {} }) {
  const id = patientId ?? createPatient(db, ownerId, { ...TIMMY });
  await ingestPacket({ db, ownerId, patientId: id, packetDir: FAMILY_HANDOVER_PACKET, mode, log, label: TIMMY.display_name });
  if (beforeSchedule) await beforeSchedule(id);
  await deriveCareRequirements({ db, patientId: id });
  const schedule = await generateSchedule({ db, patientId: id, caregiverId: ownerId, startDate, days, nowLocal });
  log(`  schedule ${id.slice(0, 8)} (Timmy): ${schedule.created ?? 0} tasks created, ${schedule.conflicts?.length ?? 0} conflicts`);
  return { patientId: id, schedule };
}

// ---------------------------------------------------------------- one account's private copy

/** The shared demo logins (seeded family, legacy fixture account, private demo visits) never get a copy. */
export function isSharedDemoAccount(db, caregiverId) {
  const row = plain(db.prepare("SELECT email FROM caregivers WHERE id = ?").get(caregiverId));
  if (!row) return true;
  const email = String(row.email).toLowerCase();
  const shared = [config.familyDemo.email, config.demo.email, ...Object.values(SEEDED_FAMILY)].map((e) => String(e).toLowerCase());
  if (shared.includes(email)) return true;
  return Boolean(db.prepare("SELECT 1 FROM demo_visits WHERE mom_id = ? OR grandma_id = ?").get(caregiverId, caregiverId));
}

/** This account's synthetic children (never anyone else's). */
export function syntheticChildren(db, caregiverId) {
  return plainAll(
    db.prepare("SELECT id, display_name, preferred_name, onboarding_status, created_at FROM patients WHERE synthetic_owner_id = ? ORDER BY created_at").all(caregiverId),
  );
}

const inFlight = new Map(); // caregiverId -> Promise (one build per account at a time)
const MAX_BUILDS = Math.max(1, Number(process.env.SAATHI_DEMO_DATA_MAX_BUILDS) || 2); // server-wide

function summary(db, patientId) {
  const n = (sql) => db.prepare(sql).get(patientId).n;
  return {
    documents: n("SELECT COUNT(*) n FROM documents WHERE patient_id = ?"),
    medications: n("SELECT COUNT(*) n FROM medications WHERE patient_id = ?"),
    tasks: n("SELECT COUNT(*) n FROM tasks WHERE patient_id = ?"),
  };
}

function audit(db, caregiverId, patientId, action, details) {
  db.prepare("INSERT INTO audit_log(id, caregiver_id, patient_id, actor, action, target_table, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)").run(
    newId(), caregiverId, patientId, "caregiver", action, "patients", patientId, toJson(details), nowIso(),
  );
}

/**
 * Give this account its own synthetic Timmy, or return the one it already has.
 * Extraction replays the packet's recorded ground truth (mode 'fixture'), so no model is called.
 * @returns {Promise<{ created:boolean, patient:{id:string, display_name:string}, counts:object }>}
 */
export async function populateDemoData(db, caregiverId, { mode = "fixture" } = {}) {
  if (isSharedDemoAccount(db, caregiverId)) throw new AppError(403, "shared_demo_account", "This shared demo account already shows the demo family.");
  const pending = inFlight.get(caregiverId);
  if (pending) return pending;
  const existing = syntheticChildren(db, caregiverId)[0];
  if (existing) return { created: false, patient: { id: existing.id, display_name: existing.display_name }, counts: summary(db, existing.id) };
  if (inFlight.size >= MAX_BUILDS) throw new AppError(503, "busy", "Saathi is setting up other demo accounts right now. Please try again in a minute.");

  // Created and marked in one step, before anything is awaited: the unique index allows one per account.
  const patientId = transaction(db, () => {
    const id = createPatient(db, caregiverId, { ...TIMMY });
    db.prepare("UPDATE patients SET synthetic_owner_id = ? WHERE id = ?").run(caregiverId, id);
    return id;
  });
  const build = (async () => {
    try {
      const timezone = plain(db.prepare("SELECT timezone FROM patients WHERE id = ?").get(patientId)).timezone;
      await seedTimmy({ db, ownerId: caregiverId, patientId, mode, startDate: localNow(timezone).date, days: 14 });
      if (!db.prepare("SELECT 1 FROM documents WHERE patient_id = ? AND status = 'processed'").get(patientId)) throw new Error("no documents were processed");
      audit(db, caregiverId, patientId, "demo_data_populated", { source: "family_handover" });
      return { created: true, patient: { id: patientId, display_name: TIMMY.display_name }, counts: summary(db, patientId) };
    } catch (e) {
      // Half a demo is worse than none: remove it so the account is back where it started.
      removeChild(db, patientId);
      console.error("[demo-data] could not build the synthetic child", e?.message || e);
      throw new AppError(503, "demo_incomplete", "The synthetic demo data could not be prepared. Please try again.");
    } finally {
      inFlight.delete(caregiverId);
    }
  })();
  inFlight.set(caregiverId, build);
  return build;
}

/**
 * Remove this account's synthetic children and everything that hangs off them: documents and their
 * encrypted files and search chunks, facts, tasks, notifications, proposals, conversations, memberships
 * and invites (all cascade from patients). Real children are never touched.
 * @returns {{ removed:number }}
 */
export function resetDemoData(db, caregiverId) {
  if (inFlight.has(caregiverId)) throw new AppError(409, "in_progress", "The synthetic demo data is still being set up. Please try again in a moment.");
  const children = syntheticChildren(db, caregiverId);
  for (const c of children) {
    removeChild(db, c.id);
    audit(db, caregiverId, c.id, "demo_data_reset", { display_name: c.display_name });
  }
  return { removed: children.length };
}

function removeChild(db, patientId) {
  const docs = plainAll(db.prepare("SELECT id FROM documents WHERE patient_id = ?").all(patientId));
  for (const d of docs) {
    try {
      deleteDocumentChunks(d.id);
    } catch (e) {
      console.error("[demo-data] could not remove search chunks", e?.message || e);
    }
  }
  // Every patient table cascades from patients (foreign keys are on; server/db/connection.js).
  db.prepare("DELETE FROM patients WHERE id = ?").run(patientId);
  rmSync(path.join(config.documentsDir, patientId), { recursive: true, force: true });
}
