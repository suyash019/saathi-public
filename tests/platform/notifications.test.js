import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, otherCaregiver } from "../helpers.js";
import { notify, updatePreferences, getPreferences, isQuietHours, listNotifications } from "../../server/notifications/index.js";
import { nyTime } from "./fixtures.js";

test("notify stores one notification per dedupe key (per caregiver)", async () => {
  const { db, caregiverId, patientId } = await setup();
  const a = await notify({ db, caregiverId, patientId, kind: "general", title: "Hello", dedupeKey: "same-event" });
  const b = await notify({ db, caregiverId, patientId, kind: "general", title: "Hello again", dedupeKey: "same-event" });
  assert.equal(a.created, true);
  assert.deepEqual(Object.keys(a).sort(), ["created", "notification"], "in-app only: no other channel result");
  assert.deepEqual(a.notification.channels, { in_app: true });
  assert.equal(b.created, false);
  assert.equal(b.reason, "duplicate");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications").get().n, 1);

  // Another caregiver can receive the same event; keys are namespaced by caregiver.
  const other = otherCaregiver(db);
  const c = await notify({ db, caregiverId: other.caregiverId, patientId: other.patientId, kind: "general", title: "Hello", dedupeKey: "same-event" });
  assert.equal(c.created, true);
  // ...and never sees the first caregiver's notifications.
  assert.equal(listNotifications(db, other.caregiverId).length, 1);
});

test("quiet hours never hold back the in-app notification; windows may cross midnight", async () => {
  const { db, caregiverId, patientId } = await setup();
  updatePreferences(db, caregiverId, { quiet_hours: { enabled: true, start: "21:00", end: "07:00" } });
  const night = nyTime("2026-12-01T23:30");
  const r = await notify({ db, caregiverId, patientId, kind: "overdue_task", title: "Not marked done", dedupeKey: "q1", now: night });
  assert.equal(r.created, true);
  const u = await notify({ db, caregiverId, patientId, kind: "overdue_task", title: "Urgent", severity: "urgent", dedupeKey: "q2", now: night });
  assert.equal(u.created, true);
  assert.equal(listNotifications(db, caregiverId).length, 2);

  assert.equal(isQuietHours(getPreferences(db, caregiverId), "23:30"), true);
  assert.equal(isQuietHours(getPreferences(db, caregiverId), "06:59"), true);
  assert.equal(isQuietHours(getPreferences(db, caregiverId), "07:00"), false);
  assert.equal(isQuietHours(getPreferences(db, caregiverId), "20:59"), false);
});

test("per-kind in-app switches are respected (urgent is always stored)", async () => {
  const { db, caregiverId, patientId } = await setup();
  const now = nyTime("2026-12-01T12:00");
  const refill = await notify({ db, caregiverId, patientId, kind: "refill_needed", title: "Refill", dedupeKey: "rf", now });
  assert.equal(refill.created, true);

  // A kind switched off in-app is not stored (unless urgent).
  updatePreferences(db, caregiverId, { kinds: { schedule_conflict: { in_app: false } } });
  const off = await notify({ db, caregiverId, patientId, kind: "schedule_conflict", title: "Conflict", dedupeKey: "c1", now });
  assert.equal(off.created, false);
  assert.equal(off.reason, "disabled_by_preferences");
  const urgent = await notify({ db, caregiverId, patientId, kind: "schedule_conflict", title: "Conflict now", severity: "urgent", dedupeKey: "c2", now });
  assert.equal(urgent.created, true);
});

test("preferences are validated server-side and update through the caregiver-only tool", async () => {
  const { db, caregiverId, tool, request, patientId } = await setup();
  assert.throws(() => updatePreferences(db, caregiverId, { quiet_hours: { start: "25:00" } }), /Invalid notification preferences/);
  assert.throws(() => updatePreferences(db, caregiverId, { fax_enabled: true }), /Invalid notification preferences/, "unknown settings are refused");

  // Agents may read but never change notification settings.
  const agentWrite = await tool("update_notification_preferences", { lead_times: { medication: 20 } }, { actor: "agent:assistant" });
  assert.equal(agentWrite.error.code, "tool_not_permitted");
  const ok = await tool("update_notification_preferences", { lead_times: { medication: 20 } });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.preferences.lead_times.medication, 20);
  assert.equal(ok.data.preferences.lead_times.appointment, 60);
  const agentRead = await tool("get_notification_preferences", {}, { actor: "agent:monitor" });
  assert.equal(agentRead.ok, true);
  assert.deepEqual(Object.keys(agentRead.data.preferences).sort(), ["briefings", "kinds", "lead_times", "overdue_grace_minutes", "quiet_hours"]);
  assert.equal(agentRead.data.preferences.lead_times.medication, 20);

  const viaRoute = await request("PUT", "/api/notifications/preferences", { quiet_hours: { start: "22:00" } });
  assert.equal(viaRoute.statusCode, 200);
  assert.equal(viaRoute.json().preferences.quiet_hours.start, "22:00");

  // Bell summary and mark-read through routes.
  await notify({ db, caregiverId, patientId, kind: "general", title: "One", dedupeKey: "b1" });
  await notify({ db, caregiverId, patientId, kind: "general", title: "Two", dedupeKey: "b2" });
  const summary = (await request("GET", "/api/notifications/summary")).json();
  assert.equal(summary.unread_count, 2);
  const read = await request("POST", `/api/notifications/${summary.latest[0].id}/read`);
  assert.equal(read.json().unread_count, 1);
  const all = await request("POST", "/api/notifications/read-all", {});
  assert.equal(all.json().unread_count, 0);
});
