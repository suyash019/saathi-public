// Caregiver-level notification routes (the bell spans every patient the caregiver cares for),
// notification preferences, job health and the caregiver's own profile.
// Patient-scoped reads and actions are also available as tools (server/tools/notifications.js).
import { z } from "zod";
import { assertNotSharedDemo } from "../family/shared-demo.js";
import { displayNameProblem } from "../family/attribution.js";
import { assertPatientAccess } from "../security/auth.js";
import { listNotifications, unreadCount, markRead, getPreferences, updatePreferences, KINDS } from "../notifications/index.js";
import { jobStatus } from "../jobs/runner.js";
import { config } from "../config.js";
import { badRequest } from "../lib/util.js";

/** A contact phone number in international (E.164) format. */
const E164 = /^\+[1-9]\d{6,14}$/;

const ListQuery = z.object({
  banner: z.literal("1").optional(),
  unread: z.enum(["0", "1", "true", "false"]).optional(),
  kind: z.string().max(40).optional(),
  patient_id: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export default async function notificationRoutes(app) {
  const db = app.db;
  const cg = (req) => req.session.caregiver_id;

  app.get("/api/notifications", async (req) => {
    const q = ListQuery.safeParse(req.query ?? {});
    if (!q.success) throw badRequest("Invalid query");
    if (q.data.patient_id) assertPatientAccess(db, cg(req), q.data.patient_id);
    const opts = { banner: q.data.banner === "1", patientId: q.data.patient_id ?? null, unreadOnly: q.data.unread === "1" || q.data.unread === "true", kind: q.data.kind ?? null, limit: q.data.limit ?? 50 };
    return { notifications: listNotifications(db, cg(req), opts), unread_count: unreadCount(db, cg(req), { patientId: opts.patientId }) };
  });

  app.get("/api/notifications/summary", async (req) => ({
    unread_count: unreadCount(db, cg(req)),
    latest: listNotifications(db, cg(req), { limit: 8 }),
  }));

  app.post("/api/notifications/:id/read", async (req) => ({ marked_read: markRead(db, cg(req), { id: req.params.id }), unread_count: unreadCount(db, cg(req)) }));

  app.post("/api/notifications/read-all", async (req) => {
    const patientId = req.body?.patient_id ?? null;
    if (patientId) assertPatientAccess(db, cg(req), patientId);
    return { marked_read: markRead(db, cg(req), { all: true, patientId }), unread_count: unreadCount(db, cg(req)) };
  });

  app.get("/api/notifications/preferences", async (req) => ({
    preferences: getPreferences(db, cg(req)),
    kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.label])),
  }));

  app.put("/api/notifications/preferences", async (req) => ({ preferences: updatePreferences(db, cg(req), req.body ?? {}) }));

  app.get("/api/jobs/status", async () => ({ enabled: config.jobs.enabled, tick_seconds: config.jobs.tickSeconds, jobs: jobStatus(db) }));

  // The signed-in caregiver's own profile (name, phone, timezone).
  app.patch("/api/caregiver/profile", async (req) => {
    const body = z
      .object({
        name: z.string().trim().min(1).max(120).optional(),
        phone: z.string().regex(E164, "Use international format, e.g. +15551234567").nullable().optional(),
        timezone: z.string().max(64).optional(),
      })
      .strict()
      .safeParse(req.body ?? {});
    if (!body.success) throw badRequest("Invalid profile", body.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    const d = body.data;
    // The shared demo accounts' names appear in emails to the real members linked into the demo family.
    if (d.name !== undefined || d.phone !== undefined) assertNotSharedDemo(db, cg(req), "change its name or phone number");
    // Names are shown to the whole family: no staff or parent titles the account doesn't hold, and no
    // copy of another member's first name (server/family/attribution.js).
    if (d.name !== undefined) {
      const problem = displayNameProblem(db, cg(req), d.name);
      if (problem) throw badRequest(problem);
    }
    if (d.timezone) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: d.timezone });
      } catch {
        throw badRequest("Unknown timezone");
      }
    }
    const sets = [];
    const args = [];
    for (const k of ["name", "phone", "timezone"]) {
      if (d[k] !== undefined) {
        sets.push(`${k} = ?`);
        args.push(d[k]);
      }
    }
    if (sets.length) db.prepare(`UPDATE caregivers SET ${sets.join(", ")} WHERE id = ?`).run(...args, cg(req));
    const row = db.prepare("SELECT id, email, name, phone, timezone FROM caregivers WHERE id = ?").get(cg(req));
    return { caregiver: { ...row } };
  });
}
