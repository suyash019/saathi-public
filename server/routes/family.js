// Family access routes: "Continue with Google" sign-in, the child's circle (members), QR hand-off invites.
import { z } from "zod";
import { AppError, badRequest } from "../lib/util.js";
import { setActivePatient } from "../security/auth.js";
import { issueSession } from "./core.js";
import {
  googleSignInMode,
  mockSignInAllowed,
  mockStateValid,
  startGoogleSignIn,
  completeGoogleSignIn,
  completeMockSignIn,
  OAUTH_BINDING_COOKIE,
} from "../family/google-signin.js";
import { config } from "../config.js";

/** httpOnly, SameSite=Lax (sent on Google's top-level redirect back), scoped to the sign-in routes. */
const bindingCookieOptions = (extra = {}) => ({
  path: "/api/auth/google",
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.SAATHI_COOKIE_SECURE === "1" || (process.env.SAATHI_COOKIE_SECURE !== "0" && config.appBaseUrl.startsWith("https://")),
  ...extra,
});
import { acceptInvite, createInvite, getChild, listChildren, listInvites, listMembers, previewInvite, removeMember, revokeInvite, updateMember } from "../family/members.js";

// In-memory limiter for the public invite preview (single-process MVP).
function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    return recent.length > max;
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** A plain page for the development-only test Google account. */
function mockPage(state, error) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Test Google account (development)</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f6f5f1;color:#1f2933}main{max-width:26rem;margin:2rem auto;padding:1.5rem;background:#fff;border:1px solid #ddd;border-radius:1rem}
.tag{display:inline-block;background:#fff4d6;color:#7a5200;border-radius:999px;padding:.15rem .6rem;font-size:.85rem;font-weight:600}label{display:block;margin-top:1rem;font-weight:600}
input{width:100%;box-sizing:border-box;padding:.65rem;border:1px solid #bbb;border-radius:.5rem;font:inherit}button{margin-top:1.25rem;width:100%;padding:.75rem;border:0;border-radius:.6rem;background:#2f6f62;color:#fff;font:inherit;font-weight:600}
input:focus-visible,button:focus-visible{outline:3px solid #2f6f62;outline-offset:2px}.err{color:#a3262b}</style></head><body><main>
<span class="tag">Development only</span><h1>Test Google account</h1>
<p>Google sign-in isn't configured on this server (no GOOGLE_OAUTH_CLIENT_ID / SECRET), so this form stands in for Google. Nothing is sent to Google. Use a fictional <code>@example.com</code> address.</p>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/api/auth/google/mock"><input type="hidden" name="state" value="${esc(state)}">
<label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="off" placeholder="someone@example.com">
<label for="name">Name</label><input id="name" name="name" type="text" maxlength="120" autocomplete="off" placeholder="Sam Babysitter">
<button type="submit">Continue with test Google account</button></form></main></body></html>`;
}

export default async function familyRoutes(app) {
  const db = app.db;
  const fetchImpl = () => app.services?.fetch ?? globalThis.fetch;
  const previewLimited = limiter(30, 5 * 60_000);

  // The test-account form posts urlencoded data (scoped to this plugin).
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 4096 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body)));
  });

  // ------------------------------------------------------------ Google sign-in
  app.get("/api/auth/google/config", async () => ({ mode: googleSignInMode(), available: googleSignInMode() === "live" || mockSignInAllowed() }));

  app.get("/api/auth/google/start", async (req, reply) => {
    try {
      const { url, binding } = startGoogleSignIn(db, { returnTo: req.query?.returnTo });
      reply.setCookie(OAUTH_BINDING_COOKIE, binding, bindingCookieOptions({ maxAge: 600 }));
      return reply.redirect(url, 302);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      return reply.redirect(`/login?google=error&reason=${encodeURIComponent(e.code)}`, 302);
    }
  });

  app.get("/api/auth/google/callback", async (req, reply) => {
    const q = req.query ?? {};
    if (q.error) return reply.redirect(`/login?google=error&reason=${encodeURIComponent(String(q.error).slice(0, 40))}`, 302);
    try {
      const binding = req.cookies?.[OAUTH_BINDING_COOKIE];
      const r = await completeGoogleSignIn(db, { state: q.state, code: q.code, binding, fetchImpl: fetchImpl() });
      issueSession(reply, db, r.caregiverId, { method: r.method, identityId: r.identityId });
      return reply.redirect(r.returnTo, 302);
    } catch (e) {
      const code = e instanceof AppError ? e.code : "oauth_failed";
      if (!(e instanceof AppError)) req.log.error(e);
      return reply.redirect(`/login?google=error&reason=${encodeURIComponent(code)}`, 302);
    }
  });

  app.get("/api/auth/google/mock", async (req, reply) => {
    if (googleSignInMode() !== "mock" || !mockSignInAllowed()) throw new AppError(404, "not_found", "Not found");
    const state = String(req.query?.state ?? "");
    if (!mockStateValid(db, state)) return reply.redirect("/login?google=error&reason=invalid_state", 302);
    return reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(mockPage(state));
  });

  app.post("/api/auth/google/mock", async (req, reply) => {
    const b = req.body ?? {};
    try {
      const binding = req.cookies?.[OAUTH_BINDING_COOKIE];
      const r = completeMockSignIn(db, { state: b.state, email: b.email, name: b.name, binding });
      issueSession(reply, db, r.caregiverId, { method: r.method, identityId: r.identityId });
      return reply.redirect(r.returnTo, 302);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      if (e.code === "mock_disabled") throw e;
      return reply.redirect(`/login?google=error&reason=${encodeURIComponent(e.code)}`, 302);
    }
  });

  // ------------------------------------------------------------ children and members
  app.get("/api/children", async (req) => ({ children: listChildren(db, req.session.caregiver_id) }));

  app.get("/api/children/:patientId", async (req) => ({ child: getChild(db, req.session.caregiver_id, req.params.patientId) }));

  app.get("/api/children/:patientId/members", async (req) => listMembers(db, req.session.caregiver_id, req.params.patientId));

  const memberPatch = z
    .object({
      role: z.string().max(40).optional(),
      relationship: z.string().max(60).nullable().optional(),
      permissions: z.array(z.string().max(40)).max(20).nullable().optional(),
      access_expires_at: z.string().max(40).nullable().optional(),
      medication_role: z.enum(["reminder", "assist", "administer"]).optional(),
    })
    .strict();

  app.patch("/api/children/:patientId/members/:caregiverId", async (req) => {
    const body = memberPatch.safeParse(req.body ?? {});
    if (!body.success) throw badRequest("Invalid change", body.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    return { member: updateMember(db, { actorId: req.session.caregiver_id, patientId: req.params.patientId, memberId: req.params.caregiverId, patch: body.data }) };
  });

  app.delete("/api/children/:patientId/members/:caregiverId", async (req) =>
    removeMember(db, { actorId: req.session.caregiver_id, patientId: req.params.patientId, memberId: req.params.caregiverId }),
  );

  // ------------------------------------------------------------ QR hand-off invites
  const inviteBody = z
    .object({
      role: z.string().max(40).optional(),
      relationship: z.string().max(60).nullable().optional(),
      expires_in_hours: z.number().positive().max(168).optional(),
      max_uses: z.number().int().min(1).max(10).optional(),
      access_hours: z.number().int().min(1).max(24 * 90).nullable().optional(),
    })
    .strict();

  app.post("/api/children/:patientId/invites", async (req) => {
    const body = inviteBody.safeParse(req.body ?? {});
    if (!body.success) throw badRequest("Invalid invite", body.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    const b = body.data;
    return createInvite(db, {
      actorId: req.session.caregiver_id,
      patientId: req.params.patientId,
      role: b.role ?? "babysitter",
      relationship: b.relationship ?? null,
      expiresInHours: b.expires_in_hours ?? 12,
      maxUses: b.max_uses ?? 1,
      accessHours: b.access_hours ?? null,
    });
  });

  app.get("/api/children/:patientId/invites", async (req) => ({ invites: listInvites(db, { actorId: req.session.caregiver_id, patientId: req.params.patientId }) }));

  app.post("/api/children/:patientId/invites/:inviteId/revoke", async (req) =>
    revokeInvite(db, { actorId: req.session.caregiver_id, patientId: req.params.patientId, inviteId: req.params.inviteId }),
  );

  // Public: who invited you to look after whom, in what role, until when. No medical data.
  app.get("/api/invites/:token", async (req, reply) => {
    if (previewLimited(req.ip)) {
      reply.header("retry-after", "300");
      throw new AppError(429, "too_many_requests", "Too many tries. Wait a few minutes and scan the code again.");
    }
    reply.header("cache-control", "no-store");
    return previewInvite(db, req.params.token);
  });

  app.post("/api/invites/:token/accept", async (req) => {
    const r = acceptInvite(db, { token: req.params.token, caregiverId: req.session.caregiver_id });
    setActivePatient(db, req.sessionToken, r.patientId);
    return { redirect: r.redirect, patient_id: r.patientId, already_member: r.already_member, access_expires_at: r.access_expires_at ?? null };
  });
}
