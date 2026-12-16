// Core routes: health, auth, patient profiles (Netflix-style switching), generic tool calls, system status.
import { z } from "zod";
import { SESSION_COOKIE, requestContext } from "../app.js";
import { config, integrationStatus } from "../config.js";
import { authenticate, createSession, destroySession, setActivePatient, assertPatientAccess } from "../security/auth.js";
import { executeTool, makeContext, allTools, toolJsonSchema } from "../tools/registry.js";
import { newId, nowIso, badRequest, AppError, toJson, clockOffsetMs, sampleClock, isValidTimeZone, visitClock } from "../lib/util.js";
import { plain, plainAll } from "../db/connection.js";
import { can, describeMembership } from "../family/permissions.js";
import { createVisit, demoEnabled, linkedRehearsal } from "../family/demo-visit.js";
import { visitStart } from "../family/visit-clock.js";
import { isAdmin } from "../admin/admin.js";
import { MODEL_TOOLS, takeToolModelCall } from "../llm/budget.js";
import { assertNotSharedDemo, isSharedDemoEmail } from "../family/shared-demo.js";
import { llmAvailable } from "../llm/provider.js";

/** Start a session and set the cookie (password login and Google sign-in share this). */
export function issueSession(reply, db, caregiverId, { method = "password", identityId = null } = {}) {
  const { token, expiresAt } = createSession(db, caregiverId, { method, identityId });
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    // Secure on https (the hosted app) or when SAATHI_COOKIE_SECURE=1; plain-http localhost keeps it off.
    secure: process.env.SAATHI_COOKIE_SECURE === "1" || (process.env.SAATHI_COOKIE_SECURE !== "0" && config.appBaseUrl.startsWith("https://")),
    expires: new Date(expiresAt),
  });
  return token;
}

// Per account across every address: higher than the per-address cap, so one person mistyping from a
// shared network doesn't lock the account, but unbounded guessing from rotating addresses does.
const accountLimiter = (() => {
  const WINDOW = 15 * 60_000;
  const MAX = Number(process.env.SAATHI_LOGIN_FAILURES_PER_ACCOUNT) || 20;
  const fails = new Map();
  const recent = (k) => (fails.get(k) ?? []).filter((t) => Date.now() - t < WINDOW);
  return {
    blocked: (k) => recent(k).length >= MAX,
    fail: (k) => {
      fails.set(k, [...recent(k), Date.now()]);
      if (fails.size > 10000) for (const [key] of fails) if (!recent(key).length) fails.delete(key);
    },
  };
})();

export const MAX_PROFILES_PER_ACCOUNT = Number(process.env.SAATHI_MAX_PROFILES) || 5;

const AVATAR_COLORS = ["#2f6f62", "#7a4fb5", "#b5562f", "#2f5fb5", "#a3366b", "#5b7a1f"];

// In-memory sign-in throttle: failed attempts per IP+email, and per email across all addresses, per 15
// minutes. The per-email count can't be dodged by spoofing X-Forwarded-For (red-team finding 7). It skips
// the shared demo accounts: their password is public anyway, and a lockout would only let anyone lock the
// team out of the demo.
// (Single-process MVP; a shared store is needed when running several server instances.)
const loginLimiter = (() => {
  const WINDOW = 15 * 60_000;
  const MAX = Number(process.env.SAATHI_LOGIN_FAILURES) || 5; // failed sign-ins per account+IP per 15 minutes
  const fails = new Map();
  const recent = (k) => (fails.get(k) ?? []).filter((t) => Date.now() - t < WINDOW);
  return {
    blocked: (k) => recent(k).length >= MAX,
    fail: (k) => fails.set(k, [...recent(k), Date.now()]),
    reset: (k) => fails.delete(k),
  };
})();

// New sample families (demo visits): a few per address per hour and a global daily cap. In memory, like
// loginLimiter (single process). Env: SAATHI_DEMO_VISITS_PER_IP_PER_HOUR, SAATHI_DEMO_VISITS_PER_DAY.
export function makeDemoVisitLimiter() {
  const HOUR = 3600_000;
  const byIp = new Map();
  let day = "";
  let today = 0;
  return {
    /** Returns 0 when allowed (and counts it), else seconds to wait. */
    take(ip, now = Date.now()) {
      const perIp = Number(process.env.SAATHI_DEMO_VISITS_PER_IP_PER_HOUR) || 6;
      const perDay = Number(process.env.SAATHI_DEMO_VISITS_PER_DAY) || 200;
      const d = new Date(now).toISOString().slice(0, 10);
      if (d !== day) (day = d), (today = 0);
      if (today >= perDay) return Math.ceil((Date.parse(`${d}T00:00:00Z`) + 24 * HOUR - now) / 1000);
      const recent = (byIp.get(ip) ?? []).filter((t) => now - t < HOUR);
      if (recent.length >= perIp) return Math.ceil((recent[0] + HOUR - now) / 1000);
      recent.push(now);
      byIp.set(ip, recent);
      if (byIp.size > 5000) for (const [k, v] of byIp) if (!v.some((t) => now - t < HOUR)) byIp.delete(k);
      today += 1;
      return 0;
    },
  };
}

export default async function coreRoutes(app) {
  const db = app.db;
  const demoVisitLimiter = makeDemoVisitLimiter();

  app.get("/api/health", async () => ({ ok: true }));

  // ------------------------------------------------------------ auth
  app.post("/api/auth/login", async (req, reply) => {
    if (req.body?.demo && demoEnabled()) {
      const profile = z.object({ demo: z.enum(["mom", "grandma"]), reset: z.boolean().optional() }).safeParse(req.body);
      if (!profile.success) throw badRequest("Choose a demo profile.");
      const { demo, reset } = profile.data;
      if (req.headers["x-requested-with"] !== "caregiver-app") throw badRequest("Use the demo profile selector.");
      let visit = req.demoVisit;
      if (linkedRehearsal()) {
        visit = db.prepare("SELECT * FROM demo_visits").get();
        if (!visit || reset) throw badRequest("Start another local visit to open a fresh day.");
      } else if (!visit || reset) {
        // Each new sample family costs disk and CPU and needs no sign-in (red-team finding 6).
        const limited = demoVisitLimiter.take(req.ip);
        if (limited) {
          reply.header("retry-after", String(limited));
          throw new AppError(429, "too_many_demo_visits", "Too many new sample families for now. Please try again later, or keep using the one you have.");
        }
        visit = await visitClock.run(visitStart - Date.now(), () => createVisit(db, createPatient));
      }
      const id = demo === "mom" ? visit.mom_id : visit.grandma_id;
      assertPatientAccess(db, id, visit.patient_id);
      const token = issueSession(reply, db, id);
      setActivePatient(db, token, visit.patient_id);
      if (req.sessionToken) destroySession(db, req.sessionToken);
      return { ok: true };
    }
    const body = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
    if (!body.success) throw badRequest("Email and password are required");
    const email = body.data.email.toLowerCase();
    const limitKey = `${req.ip}|${email}`;
    const emailKey = isSharedDemoEmail(email) ? null : `email|${email}`;
    if (loginLimiter.blocked(limitKey) || (emailKey && accountLimiter.blocked(emailKey)))
      throw new AppError(429, "too_many_attempts", "Too many sign-in attempts. Wait 15 minutes and try again.");
    const caregiverId = authenticate(db, body.data.email, body.data.password);
    if (!caregiverId) {
      loginLimiter.fail(limitKey);
      if (emailKey) accountLimiter.fail(emailKey);
      throw new AppError(401, "invalid_credentials", "Email or password is incorrect");
    }
    loginLimiter.reset(limitKey);
    issueSession(reply, db, caregiverId);
    return { ok: true };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    destroySession(db, req.sessionToken);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", async (req) => {
    const s = req.session;
    return {
      caregiver: { id: s.caregiver_id, email: s.email, name: s.name, timezone: s.timezone, phone: s.phone },
      private_demo: Boolean(req.demoVisit),
      linked_rehearsal: Boolean(req.demoVisit && linkedRehearsal()),
      active_patient_id: s.active_patient_id,
      // A labelled sample clock for demos (SAATHI_DEMO_NOW); 0 means the real time.
      clock: { offset_ms: clockOffsetMs(), sample: sampleClock() },
      // Computed on every request (ADMIN_EMAILS + live Google session); never a stored flag.
      is_admin: isAdmin(db, s),
    };
  });

  // ------------------------------------------------------------ patient profiles
  app.get("/api/patients", async (req) => {
    const list = plainAll(
      db
        .prepare(
          `SELECT p.id, p.display_name, p.preferred_name, p.dob, p.avatar_color, p.onboarding_status, p.timezone,
                  (p.synthetic_owner_id IS NOT NULL) AS synthetic_demo,
                  cp.role AS care_role, cp.medication_role, cp.relationship, cp.permissions_json, cp.access_expires_at,
                  (SELECT COUNT(*) FROM documents d WHERE d.patient_id = p.id) AS document_count,
                  (SELECT COUNT(*) FROM discrepancies x WHERE x.patient_id = p.id AND x.status = 'open') AS open_discrepancies
           FROM patients p JOIN caregiver_patients cp ON cp.patient_id = p.id
           WHERE cp.caregiver_id = ? AND p.archived_at IS NULL AND (cp.access_expires_at IS NULL OR cp.access_expires_at > ?)
           ORDER BY p.created_at`,
        )
        .all(req.session.caregiver_id, nowIso()),
    ).map(({ permissions_json, synthetic_demo, ...p }) => {
      const m = describeMembership({ role: p.care_role, permissions_json });
      // synthetic_demo: a private copy of the demo child made with "Use synthetic data" (labelled in the UI).
      return { ...p, synthetic_demo: Boolean(synthetic_demo), dob: m.permissions.includes("medical.read") ? p.dob : null, permissions: m.permissions, role_label: m.role_label };
    });
    return { patients: list, active_patient_id: req.session.active_patient_id };
  });

  app.post("/api/patients", async (req) => {
    const body = z
      .object({
        display_name: z.string().min(1).max(120),
        preferred_name: z.string().max(80).optional(),
        timezone: z.string().max(64).refine(isValidTimeZone, "Unknown timezone").optional(),
      })
      .safeParse(req.body);
    if (!body.success) {
      if (body.error.issues.some((i) => i.path[0] === "timezone")) throw badRequest("Unknown timezone");
      throw badRequest("A display name is required");
    }
    // Everyone who signs in to the shared demo sees its profile list, so it can't gain new children.
    assertNotSharedDemo(db, req.session.caregiver_id, "add child profiles");
    // Each account may add a handful of child profiles (red-team finding 2: unbounded profiles).
    const owned = db
      .prepare("SELECT COUNT(*) n FROM caregiver_patients cp JOIN patients p ON p.id = cp.patient_id WHERE cp.caregiver_id = ? AND cp.role = 'parent' AND p.archived_at IS NULL")
      .get(req.session.caregiver_id).n;
    if (owned >= MAX_PROFILES_PER_ACCOUNT) throw new AppError(429, "too_many_profiles", `An account can add up to ${MAX_PROFILES_PER_ACCOUNT} child profiles.`);
    const id = createPatient(db, req.session.caregiver_id, body.data);
    setActivePatient(db, req.sessionToken, id);
    return { patient: plain(db.prepare("SELECT * FROM patients WHERE id = ?").get(id)) };
  });

  app.get("/api/patients/:patientId", async (req) => {
    const p = assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    // Address, DOB, phone, MRN, payer, code status and measurements are medical details (red-team finding 5).
    if (!can(db, req.session.caregiver_id, p.id, "medical.read")) {
      const { id, display_name, preferred_name, first_name, avatar_color, onboarding_status, timezone, archived_at, created_at, updated_at } = p;
      return { patient: { id, display_name, preferred_name, first_name, avatar_color, onboarding_status, timezone, archived_at, created_at, updated_at } };
    }
    return { patient: p };
  });

  app.post("/api/patients/:patientId/activate", async (req) => {
    assertPatientAccess(db, req.session.caregiver_id, req.params.patientId);
    setActivePatient(db, req.sessionToken, req.params.patientId);
    return { ok: true, active_patient_id: req.params.patientId };
  });

  // ------------------------------------------------------------ generic tool invocation (UI)
  // The UI uses the same validated tools as the agents, as the caregiver actor.
  app.post("/api/patients/:patientId/tools/:name", async (req, reply) => {
    const clientOpId = req.headers["x-client-op-id"];
    const caregiverId = req.session.caregiver_id;
    const { patientId, name } = req.params;
    if (clientOpId) {
      // Claim the operation id before running the tool (one statement, so two tabs replaying the same
      // queued action can't both run it). The id is bound to this caregiver, patient and tool.
      const claim = db.prepare("INSERT OR IGNORE INTO client_operations(client_op_id, caregiver_id, patient_id, op, result_json, applied_at) VALUES (?,?,?,?,NULL,?)").run(clientOpId, caregiverId, patientId, name, nowIso());
      if (!claim.changes) {
        const prior = db.prepare("SELECT * FROM client_operations WHERE client_op_id = ?").get(clientOpId);
        if (!prior || prior.caregiver_id !== caregiverId || prior.patient_id !== patientId || prior.op !== name)
          return reply.status(409).send({ ok: false, error: { code: "op_id_reused", message: "This change id was already used for a different action. Nothing was changed." } });
        if (prior.result_json === null)
          return reply.status(503).send({ ok: false, error: { code: "in_progress", message: "This change is still being saved. It will be retried." } });
        return { ...JSON.parse(prior.result_json), replayed: true };
      }
    }
    // Model-backed tools have a per-person daily allowance (red-team finding 3).
    if (MODEL_TOOLS.has(name) && llmAvailable() && !takeToolModelCall(caregiverId)) {
      if (clientOpId) db.prepare("DELETE FROM client_operations WHERE client_op_id = ? AND caregiver_id = ? AND result_json IS NULL").run(clientOpId, caregiverId);
      return reply.status(429).send({ ok: false, error: { code: "daily_model_limit", message: "You've reached today's limit for AI meal help. Please try again tomorrow." } });
    }
    const ctx = makeContext(requestContext(req, patientId));
    const result = await executeTool(name, req.body ?? {}, ctx);
    if (!result.ok) {
      // Nothing was applied, so the same id may be retried.
      if (clientOpId) db.prepare("DELETE FROM client_operations WHERE client_op_id = ? AND caregiver_id = ? AND result_json IS NULL").run(clientOpId, caregiverId);
      const status = { unknown_tool: 404, tool_not_permitted: 403, permission_denied: 403, parent_approval_required: 403, not_yet: 409, overlap_confirm: 409, invalid_input: 400, not_found: 404, forbidden: 403, conflict: 409, bad_request: 400 }[result.error.code] ?? 422;
      return reply.status(status).send(result);
    }
    if (clientOpId) db.prepare("UPDATE client_operations SET result_json = ?, applied_at = ? WHERE client_op_id = ? AND caregiver_id = ?").run(toJson(result), nowIso(), clientOpId, caregiverId);
    return result;
  });

  app.get("/api/tools", async () => ({
    tools: allTools()
      .filter((t) => t.ui)
      .map((t) => ({ name: t.name, description: t.description, mutates: t.mutates, input_schema: toolJsonSchema(t) })),
  }));

  // ------------------------------------------------------------ system
  app.get("/api/system/status", async () => ({ integrations: integrationStatus(), version: "0.1.0", synthetic_data_only: true }));
}

export function createPatient(db, caregiverId, { display_name, preferred_name = null, timezone = config.defaultTimezone, first_name = null, last_name = null }) {
  const id = newId();
  const now = nowIso();
  const count = db.prepare("SELECT COUNT(*) n FROM caregiver_patients WHERE caregiver_id = ?").get(caregiverId).n;
  db.prepare(
    `INSERT INTO patients(id, display_name, preferred_name, first_name, last_name, timezone, avatar_color, onboarding_status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?, 'new', ?, ?)`,
  ).run(id, display_name, preferred_name, first_name, last_name, timezone, AVATAR_COLORS[count % AVATAR_COLORS.length], now, now);
  // Whoever adds a child is that child's parent (Saathi is only for parents and the people they invite).
  db.prepare("INSERT INTO caregiver_patients(caregiver_id, patient_id, role, created_at) VALUES (?,?, 'parent', ?)").run(caregiverId, id, now);
  return id;
}
