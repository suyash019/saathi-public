// App admin API (/api/admin/*). Every route needs an admin (see server/admin/admin.js for how that is
// decided). Anyone else gets exactly the app's ordinary "not found" answer, so the area can't be found by
// probing. Admin is not a medical role: nothing here returns children's records.
import { z } from "zod";
import { badRequest } from "../lib/util.js";
import { ASSIGNABLE_ROLES } from "../family/permissions.js";
import {
  disableUser,
  enableUser,
  isAdmin,
  listAdminAudit,
  listOutstandingInvites,
  listUsers,
  removeMembership,
  revokeInviteAsAdmin,
  updateMembership,
} from "../admin/admin.js";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const userParams = z.object({ id }).strict();
const inviteParams = z.object({ id }).strict();
const membershipParams = z.object({ caregiverId: id, patientId: id }).strict();
const usersQuery = z.object({ q: z.string().max(200).optional() }).strict();
const auditQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).optional() }).strict();
const emptyBody = z.object({}).strict();
const disableBody = z.object({ reason: z.string().trim().min(3, "Give a reason (at least 3 characters)").max(500) }).strict();
const membershipPatch = z
  .object({
    role: z.enum(ASSIGNABLE_ROLES).optional(),
    access_expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine((p) => p.role !== undefined || p.access_expires_at !== undefined, { message: "Nothing to change" });

function parse(schema, value, what = "Invalid request") {
  const r = schema.safeParse(value ?? {});
  if (!r.success) throw badRequest(what, r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  return r.data;
}

export default async function adminRoutes(app) {
  const db = app.db;

  // Runs after the app-wide hook (session + CSRF), before the body is even parsed.
  app.addHook("onRequest", async (req, reply) => {
    if (!isAdmin(db, req.session)) {
      reply.callNotFound();
      return reply;
    }
    req.adminId = req.session.caregiver_id;
    reply.header("cache-control", "no-store");
  });

  app.get("/api/admin/users", async (req) => {
    const q = parse(usersQuery, req.query);
    return { users: listUsers(db, { adminId: req.adminId, q: q.q ?? "" }) };
  });

  app.post("/api/admin/users/:id/disable", async (req) => {
    const p = parse(userParams, req.params);
    const b = parse(disableBody, req.body, "A reason is required");
    return disableUser(db, { adminId: req.adminId, userId: p.id, reason: b.reason });
  });

  app.post("/api/admin/users/:id/enable", async (req) => {
    const p = parse(userParams, req.params);
    parse(emptyBody, req.body);
    return enableUser(db, { adminId: req.adminId, userId: p.id });
  });

  app.patch("/api/admin/memberships/:caregiverId/:patientId", async (req) => {
    const p = parse(membershipParams, req.params);
    const patch = parse(membershipPatch, req.body, "Invalid change");
    return { membership: updateMembership(db, { adminId: req.adminId, caregiverId: p.caregiverId, patientId: p.patientId, patch }) };
  });

  app.delete("/api/admin/memberships/:caregiverId/:patientId", async (req) => {
    const p = parse(membershipParams, req.params);
    return removeMembership(db, { adminId: req.adminId, caregiverId: p.caregiverId, patientId: p.patientId });
  });

  app.get("/api/admin/invites", async () => ({ invites: listOutstandingInvites(db) }));

  app.post("/api/admin/invites/:id/revoke", async (req) => {
    const p = parse(inviteParams, req.params);
    parse(emptyBody, req.body);
    return revokeInviteAsAdmin(db, { adminId: req.adminId, inviteId: p.id });
  });

  app.get("/api/admin/audit", async (req) => {
    const q = parse(auditQuery, req.query);
    return { entries: listAdminAudit(db, { limit: q.limit ?? 100 }) };
  });
}
