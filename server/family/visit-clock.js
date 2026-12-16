// The fictional handover is Thursday in New York. A visit's start is persisted
// in real time, so restarting a process never rewinds a returning family.
import { clockOffsetMs } from "../lib/util.js";

export const visitDay = "2026-12-03";
const localTime = process.env.SAATHI_LOCAL_VISIT ? process.env.SAATHI_DEMO_NOW?.slice(11, 16) : null;
export const visitStart = Date.parse(`${visitDay}T${localTime || "16:05"}:00-05:00`);
export const visitOffset = (visit) => visitStart - Date.parse(visit.started_at);

// Job runners supply a timestamp that already includes the process clock.
// Translate that exact instant once. This also respects an injected test clock.
export function visitNow(visit, now) {
  if (!visit.started_at) return now;
  return new Date(now.getTime() - clockOffsetMs() + visitOffset(visit));
}

export function visitFor(db, caregiverId) {
  return caregiverId && db.prepare("SELECT * FROM demo_visits WHERE mom_id=? OR grandma_id=?").get(caregiverId, caregiverId);
}

// A fresh start retires the previous demo's background work when its last
// visitor leaves. Ordinary families are independent of who is signed in.
export const activeVisitSql = `(v.patient_id IS NULL OR EXISTS (
  SELECT 1 FROM sessions s WHERE s.caregiver_id IN (v.mom_id, v.grandma_id)
  AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
))`;
