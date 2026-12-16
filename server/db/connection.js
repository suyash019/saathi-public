// SQLite (node:sqlite) connection and migration runner.
// Migrations are applied in filename order from server/db/migrations/*.sql.
// Number ranges are reserved per area so parallel work does not collide:
//   001-099 core · 100-199 documents/ingestion/vector · 200-299 scheduling
//   300-399 medication/PT/nutrition · 400-499 assistant/logs · 500-599 notifications/integrations/offline
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

let shared = null;

export function openDatabase(file = config.databasePath) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");
  migrate(db);
  return db;
}

export function migrate(db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const applied = new Set(db.prepare("SELECT name FROM schema_migrations").all().map((r) => r.name));
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
    db.exec("BEGIN");
    try {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations(name, applied_at) VALUES (?, ?)").run(f, new Date().toISOString());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw new Error(`Migration ${f} failed: ${e.message}`);
    }
  }
}

/** The process-wide database (server). Tests open their own with openDatabase(':memory:'). */
export function getDb() {
  if (!shared) shared = openDatabase();
  return shared;
}
export function setDb(db) {
  shared = db;
}

/** Run fn inside a transaction (nested calls reuse the outer one via savepoints). */
let depth = 0;
export function transaction(db, fn) {
  const sp = `sp_${depth}`;
  db.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
  depth++;
  try {
    const result = fn();
    if (result && typeof result.then === "function") throw new Error("transaction() callbacks must be synchronous");
    depth--;
    db.exec(depth === 0 ? "COMMIT" : `RELEASE ${sp}`);
    return result;
  } catch (e) {
    depth--;
    db.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${sp}`);
    throw e;
  }
}

/** Convert node:sqlite null-prototype rows to plain objects. */
export const plain = (row) => (row ? { ...row } : row);
export const plainAll = (rows) => rows.map((r) => ({ ...r }));
