import test from "node:test";
import assert from "node:assert/strict";
import { migrate, openDatabase } from "../../server/db/connection.js";

test("the demo rename keeps the login and leaves other families and custom names alone", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  for (const id of ["demo", "other"]) {
    const email = id === "demo" ? "anjali.rao@example.com" : "other@example.com";
    db.prepare("INSERT INTO caregivers(id,email,name,password_hash,created_at) VALUES (?,?,'Anjali Rao','unused','now')").run(id, email);
    db.prepare("INSERT INTO patients(id,display_name,created_at,updated_at) VALUES (?,'Timmy Rao','now','now')").run(id);
    db.prepare("INSERT INTO caregiver_patients(caregiver_id,patient_id,role,created_at) VALUES (?,?,'parent','now')").run(id,id);
    db.prepare("INSERT INTO emergency_contacts(id,patient_id,name,relationship,phone,created_at,updated_at) VALUES (?,?,'Anjali Rao','Mom','617-555-0142','now','now')").run(id,id);
  }
  const upgrade = () => {
    db.exec("DELETE FROM schema_migrations WHERE name = '780_demo_parent_name.sql'");
    migrate(db);
  };
  upgrade();
  const names = () => db.prepare("SELECT c.email,c.name,e.name AS contact FROM caregivers c JOIN emergency_contacts e ON e.id=c.id ORDER BY c.id").all().map(Object.values);
  assert.deepEqual(names(), [
    ["anjali.rao@example.com", "Michelle Rao", "Michelle Rao"],
    ["other@example.com", "Anjali Rao", "Anjali Rao"],
  ]);
  db.exec("UPDATE caregivers SET name='Custom' WHERE id='demo'");
  upgrade();
  assert.equal(names()[0][1], "Custom");
});
