import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setup } from "../helpers.js";
import { migrate } from "../../server/db/connection.js";
import { createCaregiver } from "../../server/security/auth.js";
import { createPatient } from "../../server/routes/core.js";
import { insertTask } from "./fixtures.js";

test("external calendar sync is unavailable and the in-app calendar still reads events", async (t) => {
  const { app, db, patientId, request } = await setup();
  t.after(() => app.close());
  const day = "2026-12-03";
  const task = insertTask(db, { patientId, title: "Afternoon art", start_at: day + "T16:30" });

  assert.ok(app.routeList.every(({ url }) => !url.startsWith("/api/integrations")));
  assert.equal((await request("POST", "/api/integrations/google/sync", { patient_id: patientId })).statusCode, 404);
  assert.equal((await app.inject("/api/auth/google/config")).statusCode, 200);
  const status = await request("GET", "/api/system/status");
  assert.equal(status.statusCode, 200);
  assert.ok(status.json().integrations.googleSignIn);
  assert.ok(!Object.hasOwn(status.json().integrations, "googleCalendar"));

  const schedule = await request("POST", "/api/patients/" + patientId + "/tools/get_schedule", { start_date: day, end_date: day });
  assert.equal(schedule.statusCode, 200, schedule.body);
  assert.ok(schedule.json().data.tasks.some((item) => item.id === task));
});

test("calendar cleanup removes stored sync state and keeps care tasks and sign-in state", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  // Apply the old migrations first so this exercises an upgrade with real pre-removal tables.
  db.exec("PRAGMA foreign_keys = ON; CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);");
  const removal = "790_remove_calendar_sync.sql";
  db.prepare("INSERT INTO schema_migrations VALUES (?, 'test')").run(removal);
  migrate(db);
  const caregiver = createCaregiver(db, { email: "calendar-fixture@example.com", name: "Calendar Fixture" });
  const patient = createPatient(db, caregiver, { display_name: "Test Child" });
  const task = insertTask(db, { patientId: patient, title: "Afternoon art", start_at: "2026-12-03T16:30" });
  const savedAccount = db.prepare(
    "INSERT INTO integration_accounts (id, caregiver_id, provider, tokens_encrypted, created_at, updated_at) VALUES (?,?,?,?,'test','test')",
  );
  savedAccount.run("old-calendar", caregiver, "google_calendar", "old-calendar-token");
  savedAccount.run("other-account", caregiver, "other", "other-token");
  const savedState = db.prepare(
    "INSERT INTO oauth_states (state_hash, caregiver_id, provider, code_verifier_encrypted, created_at, expires_at) VALUES (?,?,?,?,'test','test')",
  );
  savedState.run("old-calendar-state", caregiver, "google_calendar", "old-calendar-verifier");
  savedState.run("other-state", caregiver, "other", "other-verifier");
  db.exec("INSERT INTO oauth_login_states (state_hash, provider, code_verifier_encrypted, created_at, expires_at) VALUES ('sign-in-state', 'google', 'sign-in-verifier', 'test', 'test')");
  db.prepare("INSERT INTO calendar_sync_map (task_id, provider, external_id, synced_at) VALUES (?, 'calendar', 'old-event', 'test')").run(task);
  db.exec("INSERT INTO job_runs (job, scope_key, last_run_at, last_status) VALUES ('calendar_sync', 'global', 'test', 'ok'), ('runner', 'global', 'test', 'ok')");
  db.prepare("INSERT INTO notification_preferences (caregiver_id, prefs_json, updated_at) VALUES (?, ?, 'test')").run(
    caregiver, JSON.stringify({ kinds: { integration: { in_app: false }, general: { in_app: false } } }),
  );

  db.prepare("DELETE FROM schema_migrations WHERE name = ?").run(removal);
  migrate(db);
  migrate(db);

  assert.deepEqual(db.prepare("SELECT id FROM integration_accounts").all().map(({ id }) => id), ["other-account"]);
  assert.deepEqual(db.prepare("SELECT state_hash FROM oauth_states").all().map(({ state_hash }) => state_hash), ["other-state"]);
  assert.equal(db.prepare("SELECT state_hash FROM oauth_login_states").get().state_hash, "sign-in-state");
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'calendar_sync_map'").get(), undefined);
  assert.equal(db.prepare("SELECT id FROM tasks WHERE id = ?").get(task).id, task);
  assert.deepEqual(db.prepare("SELECT job FROM job_runs").all().map(({ job }) => job), ["runner"]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT prefs_json FROM notification_preferences WHERE caregiver_id = ?").get(caregiver).prefs_json), {
    kinds: { general: { in_app: false } },
  });
});
