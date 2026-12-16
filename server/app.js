// Fastify application: auth, CSRF guard, error mapping, route autoload, static web build.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { config, ROOT } from "./config.js";
import { getDb } from "./db/connection.js";
import { readSession } from "./security/auth.js";
import { visitFor, visitOffset } from "./family/visit-clock.js";
import { AppError, visitClock } from "./lib/util.js";
import { loadTools } from "./tools/registry.js";
import { familyRouteGuard } from "./family/route-guard.js";
import { uploadLimits } from "./ingestion/limits.js";
import { requestLimiter } from "./lib/request-limits.js";
import { loggerOptions, installConsoleRedaction } from "./lib/log-redact.js";
import { toWellFormedDeep } from "./lib/well-formed.js";

const ROUTES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "routes");
// Cookies span ports. Local fixture visits running side by side need distinct names.
export const SESSION_COOKIE = config.host === "127.0.0.1" && process.env.SAATHI_LOCAL_VISIT
  ? `cg_visit_${process.env.SAATHI_LOCAL_VISIT}` : "cg_session";
const PUBLIC_API = new Set([
  "/api/auth/login",
  "/api/health",
  // "Continue with Google" sign-in (state + PKCE protect the flow; the mock form posts without the header).
  "/api/auth/google/start",
  "/api/auth/google/callback",
  "/api/auth/google/mock",
  "/api/auth/google/config",
]);
// Public GET-only patterns: the minimal QR invite preview (child's and inviter's first names, role, expiry).
const PUBLIC_GET_PATTERNS = [/^\/api\/invites\/[A-Za-z0-9_-]{16,128}$/];
// Public reads (GET/HEAD) of fixed paths: the cover page's demo video, which has its own strict limits (routes/media.js).
const PUBLIC_READS = new Set(["/api/media/saathi-demo.mp4"]);
const isPublic = (method, urlPath) =>
  PUBLIC_API.has(urlPath) ||
  (method === "GET" && PUBLIC_GET_PATTERNS.some((re) => re.test(urlPath))) ||
  ((method === "GET" || method === "HEAD") && PUBLIC_READS.has(urlPath));

export async function buildApp({ db = getDb(), logger = !config.isTest, services = {} } = {}) {
  await loadTools();
  // Proxy trust is off unless TRUST_PROXY=1 (set it only behind a known proxy, e.g. Render's load
  // balancer). Off: req.ip is the connecting address and X-Forwarded-For is ignored. On: exactly one
  // hop, the immediate peer, is trusted, so req.ip is the address that proxy appended last and anything
  // a client puts earlier is ignored. (Fastify 5 treats a numeric trustProxy as "trust nothing", hence
  // the function.)
  // TRUST_PROXY is the number of proxy hops in front of the app: 1 behind one load balancer (Render),
  // 2 behind Vercel's rewrite plus Railway's edge. Only that many hops from the right are trusted.
  const proxyHops = Number(process.env.TRUST_PROXY || 0);
  const trustProxy = proxyHops > 0 ? (_address, hop) => hop < proxyHops : false;
  installConsoleRedaction();
  // Logs: method and path only, secrets redacted (server/lib/log-redact.js). Tests may pass { stream }.
  const loggerConfig = logger === true ? loggerOptions() : logger && typeof logger === "object" ? loggerOptions({ stream: logger.stream }) : false;
  const app = Fastify({ logger: loggerConfig, bodyLimit: Number(process.env.SAATHI_JSON_BODY_LIMIT_BYTES) || 1024 * 1024, trustProxy });
  app.decorate("db", db);
  app.decorate("services", services);
  await app.register(cookie, { secret: config.sessionSecret });
  // Upload limits come from the env (server/ingestion/limits.js); routes may tighten them per request.
  await app.register(multipart, { limits: { fileSize: uploadLimits().maxFileBytes, files: uploadLimits().maxFiles } });

  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/api/")) return;
    // CSRF: state-changing API calls must come from our frontend (custom header + SameSite cookie).
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers["x-requested-with"] !== "caregiver-app" && !PUBLIC_API.has(req.routeOptions?.url ?? req.url.split("?")[0])) {
      throw new AppError(403, "csrf", "Missing request header");
    }
    const token = req.cookies[SESSION_COOKIE];
    req.session = token ? readSession(db, token) : null;
    req.sessionToken = token;
    const urlPath = req.url.split("?")[0];
    if (!req.session && !isPublic(req.method, urlPath)) throw new AppError(401, "unauthenticated", "Please sign in");
  });
  // Scope the sample clock to this request, including streamed tool calls.
  app.addHook("preHandler", (req, _reply, done) => {
    const visit = visitFor(db, req.session?.caregiver_id);
    if (!visit) return done();
    req.demoVisit = visit;
    visitClock.run(visitOffset(visit), done);
  });
  // Every response: no sniffing, no framing (the document viewer route allows same-origin framing itself),
  // no referrer. CORS only for the configured frontend origin (SAATHI_FRONTEND_ORIGIN); none otherwise.
  app.addHook("onSend", async (req, reply, payload) => {
    if (!reply.getHeader("x-content-type-options")) reply.header("x-content-type-options", "nosniff");
    if (!reply.getHeader("x-frame-options")) reply.header("x-frame-options", "DENY");
    if (!reply.getHeader("referrer-policy")) reply.header("referrer-policy", "no-referrer");
    const origin = req.headers.origin;
    const allowed = process.env.SAATHI_FRONTEND_ORIGIN;
    reply.removeHeader("access-control-allow-origin");
    if (origin && allowed && origin === allowed) {
      reply.header("access-control-allow-origin", origin);
      reply.header("access-control-allow-credentials", "true");
      reply.header("vary", "Origin");
    }
    return payload;
  });
  // Lone UTF-16 surrogates in JSON bodies and query strings become U+FFFD before validation, storage or a model call.
  app.addHook("preValidation", async (req) => {
    if (req.body !== undefined && !Buffer.isBuffer(req.body) && !req.isMultipart?.()) req.body = toWellFormedDeep(req.body);
    if (req.query && typeof req.query === "object") req.query = toWellFormedDeep(req.query);
  });
  // Request limits per IP and per account, stricter for Ask Saathi, uploads and invites (server/lib/request-limits.js).
  app.addHook("onRequest", requestLimiter());
  // Family privileges for patient data routes outside the tool registry (documents, reports, offline bundle).
  app.addHook("preHandler", familyRouteGuard(db));

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    if (err.validation) return reply.status(400).send({ error: { code: "bad_request", message: err.message } });
    if (err.code === "FST_ERR_CTP_BODY_TOO_LARGE") return reply.status(413).send({ error: { code: "too_large", message: "That request is too large." } });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: { code: err.code || "bad_request", message: err.message } });
    req.log.error(err);
    return reply.status(500).send({ error: { code: "internal", message: "Something went wrong. Please try again." } });
  });

  // Every registered route, so a test can check that each one refuses strangers.
  const routeList = [];
  app.addHook("onRoute", (r) => routeList.push({ method: r.method, url: r.url }));
  app.decorate("routeList", routeList);

  // Every file in server/routes exports a default Fastify plugin.
  for (const f of readdirSync(ROUTES_DIR).filter((f) => f.endsWith(".js") && !f.startsWith("_")).sort()) {
    const mod = await import(pathToFileURL(path.join(ROUTES_DIR, f)).href);
    await app.register(mod.default);
  }

  const webDist = path.join(ROOT, "web", "dist");
  if (existsSync(webDist)) {
    // wildcard: true serves assets from a rebuild without restarting; misses fall through to the SPA handler.
    await app.register(fastifyStatic, { root: webDist, wildcard: true });
  }
  // One generic 404 for every miss, so a response never reveals which API routes exist (with or without a web build).
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api/") || !existsSync(webDist)) return reply.status(404).send({ error: { code: "not_found", message: "Not found" } });
    return reply.sendFile("index.html");
  });
  return app;
}

/** Helper for routes: tool context for the signed-in caregiver and a patient. */
export function requestContext(req, patientId, actor = "caregiver") {
  return {
    db: req.server.db,
    caregiverId: req.session?.caregiver_id,
    patientId,
    actor,
    timezone: req.session?.timezone,
    services: req.server.services,
  };
}
