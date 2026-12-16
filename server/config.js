// Central configuration. Every external credential comes from the environment.
// A missing credential selects a clearly labeled mock or local fallback.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Load .env (Node 24 built-in) without overriding variables already set.
const envFile = path.join(ROOT, ".env");
if (existsSync(envFile) && !process.env.CAREGIVER_SKIP_DOTENV) {
  try {
    process.loadEnvFile(envFile);
  } catch (e) {
    console.warn(`Could not read .env: ${e.message}`);
  }
}

const env = (k, d = undefined) => {
  const v = process.env[k];
  return v === undefined || v === "" ? d : v;
};

const DATA_DIR = path.resolve(ROOT, env("DATA_DIR", ".data"));
mkdirSync(DATA_DIR, { recursive: true });

// Development secrets are generated once and kept in DATA_DIR/secrets.json (gitignored).
function devSecret(name, bytes = 32) {
  const file = path.join(DATA_DIR, "secrets.json");
  let secrets = {};
  if (existsSync(file)) secrets = JSON.parse(readFileSync(file, "utf8"));
  if (!secrets[name]) {
    secrets[name] = randomBytes(bytes).toString("base64");
    writeFileSync(file, JSON.stringify(secrets, null, 2), { mode: 0o600 });
  }
  return secrets[name];
}

function detectLlmProvider() {
  const requested = env("LLM_PROVIDER", "auto");
  if (requested === "api" && !env("ANTHROPIC_API_KEY")) return { provider: "mock", reason: "API selected without a server key" };
  if (requested === "claude-code" && env("NODE_ENV") === "production") return { provider: "mock", reason: "Local CLI disabled in production" };
  if (requested !== "auto") return { provider: requested, reason: `LLM_PROVIDER=${requested}` };
  if (env("ANTHROPIC_API_KEY")) return { provider: "api", reason: "ANTHROPIC_API_KEY is set" };
  return { provider: "mock", reason: "No server API key configured" };
}

const llm = detectLlmProvider();

/** "A@x.com, b@y.org" -> ["a@x.com", "b@y.org"]; anything that isn't an email address is dropped. */
export function parseEmailList(value) {
  return [...new Set(String(value ?? "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e) && e.length <= 200))];
}

export const config = {
  env: env("NODE_ENV", "development"),
  isTest: env("NODE_ENV") === "test",
  port: Number(env("PORT", 4177)),
  // Hosted platforms route to the container's public interface; locally stay on loopback.
  host: env("HOST", process.env.NODE_ENV === "production" || process.env.RAILWAY_ENVIRONMENT ? "0.0.0.0" : "127.0.0.1"),
  appBaseUrl: env("APP_BASE_URL", `http://localhost:${env("PORT", 4177)}`),
  dataDir: DATA_DIR,
  databasePath: path.resolve(ROOT, env("DATABASE_PATH", path.join(DATA_DIR, "app.db"))),
  vectorDbPath: path.resolve(ROOT, env("VECTOR_DB_PATH", path.join(DATA_DIR, "vectors.db"))),
  documentsDir: path.join(DATA_DIR, "documents"),
  sessionSecret: env("SESSION_SECRET") || devSecret("SESSION_SECRET"),
  dataEncryptionKey: env("DATA_ENCRYPTION_KEY") || devSecret("DATA_ENCRYPTION_KEY"),
  sessionTtlHours: Number(env("SESSION_TTL_HOURS", 24 * 14)),
  // App administrators: comma-separated emails, compared case-insensitively. Being listed is necessary but
  // not sufficient: the person must also be signed in with live Google sign-in as that verified address
  // (see server/admin/admin.js). Empty = nobody is an admin.
  adminEmails: parseEmailList(env("ADMIN_EMAILS", "")),
  // An admin session older than this (hours since Google sign-in) loses admin rights until signing in again.
  adminSessionMaxHours: Number(env("ADMIN_SESSION_MAX_HOURS", 12)),
  defaultTimezone: env("DEFAULT_TIMEZONE", "America/New_York"),

  llm: {
    provider: llm.provider, // 'api' | 'claude-code' | 'mock'
    providerReason: llm.reason,
    // An Anthropic-compatible gateway (e.g. MIT Parley) instead of api.anthropic.com. Never logged.
    baseUrl: env("ANTHROPIC_BASE_URL"),
    model: env("CLAUDE_MODEL", "claude-opus-5-5"),
    effort: env("CLAUDE_EFFORT", "medium"),
    // The family chat agent answers short questions from a few tools: low effort is faster and cheaper.
    familyEffort: env("FAMILY_AGENT_EFFORT", "low"),
    claudeCodeModel: env("CLAUDE_CODE_MODEL"), // undefined = the Claude Code CLI's default model
    maxAgentTurns: Number(env("AGENT_MAX_TURNS", 12)),
    ingestionConcurrency: Number(env("INGESTION_CONCURRENCY", 2)),
  },

  embeddings: {
    provider: env("EMBEDDINGS_PROVIDER", env("VOYAGE_API_KEY") ? "voyage" : "ollama"), // 'voyage' | 'ollama' | 'local'
    voyageApiKey: env("VOYAGE_API_KEY"),
    voyageModel: env("VOYAGE_EMBED_MODEL", "voyage-3.5"),
    ollamaBaseUrl: env("OLLAMA_BASE_URL", "http://127.0.0.1:11434"),
    ollamaModel: env("OLLAMA_EMBED_MODEL", "nomic-embed-text"),
  },

  google: {
    apiKey: env("GOOGLE_API_KEY"),
    oauthClientId: env("GOOGLE_OAUTH_CLIENT_ID"),
    oauthClientSecret: env("GOOGLE_OAUTH_CLIENT_SECRET"),
    // "Continue with Google" sign-in callback. Must be listed in the OAuth client's authorized redirect URIs.
    signInRedirectUri: env("GOOGLE_SIGNIN_REDIRECT_URI", `http://localhost:${env("PORT", 4177)}/api/auth/google/callback`),
  },
  speechProvider: env("SPEECH_PROVIDER", env("GOOGLE_API_KEY") ? "google" : "browser"), // 'google' | 'browser'

  // Email alerts through Gmail (server/integrations/email.js): OAuth2 + Gmail API when all three
  // GMAIL_OAUTH_* are set, else SMTP with an App Password; blank = mock outbox.
  email: {
    // GMAIL_SENDER / GMAIL_SENDER_EMAIL and GMAIL_REFRESH_TOKEN are accepted as aliases.
    user: env("GMAIL_SMTP_USER", env("GMAIL_SENDER", env("GMAIL_SENDER_EMAIL")))?.trim() || undefined,
    appPassword: env("GMAIL_SMTP_APP_PASSWORD") ? String(env("GMAIL_SMTP_APP_PASSWORD")).replace(/\s+/g, "") || undefined : undefined,
    oauthClientId: env("GMAIL_OAUTH_CLIENT_ID"),
    oauthClientSecret: env("GMAIL_OAUTH_CLIENT_SECRET"),
    oauthRefreshToken: env("GMAIL_OAUTH_REFRESH_TOKEN", env("GMAIL_REFRESH_TOKEN")),
    from: env("EMAIL_FROM") ? String(env("EMAIL_FROM")).replace(/[\r\n]+/g, " ").trim() : undefined,
  },

  usdaApiKey: env("USDA_FDC_API_KEY"),

  demo: {
    email: env("DEMO_CAREGIVER_EMAIL", "jordan.alvarez@example.com"),
    password: env("DEMO_CAREGIVER_PASSWORD", "synthetic-demo-only"),
  },
  // Family handover demo: Grandma's synthetic account (sees only Timmy).
  familyDemo: {
    email: env("FAMILY_DEMO_EMAIL", "kamala.rao@example.com"),
    password: env("FAMILY_DEMO_PASSWORD", "synthetic-demo-only"),
  },

  jobs: {
    enabled: env("JOBS_ENABLED", "true") === "true",
    tickSeconds: Number(env("JOBS_TICK_SECONDS", 60)),
  },
};

// Integration status for the Settings page and startup log. Never includes secrets.
export function integrationStatus() {
  const g = config.google;
  return {
    llm: { mode: config.llm.provider, live: config.llm.provider !== "mock", detail: config.llm.providerReason, model: config.llm.provider === "api" ? config.llm.model : config.llm.claudeCodeModel || "Claude Code default" },
    embeddings: { mode: config.embeddings.provider, live: config.embeddings.provider !== "local", detail: config.embeddings.provider === "local" ? "local hashing embedder (development quality)" : config.embeddings.provider },
    youtube: { mode: g.apiKey ? "live" : "mock", live: Boolean(g.apiKey) },
    speech: { mode: config.speechProvider, live: config.speechProvider === "google", detail: config.speechProvider === "browser" ? "browser speech APIs (development only; audio may go to the browser vendor)" : "Google Cloud Speech" },
    googleSignIn: { mode: g.oauthClientId && g.oauthClientSecret ? "live" : "mock", live: Boolean(g.oauthClientId && g.oauthClientSecret) },
    email: (() => {
      const e = config.email;
      // Same rule as emailMode() in server/integrations/email.js (not imported here to avoid a cycle).
      const oauth = Boolean(e.oauthClientId && e.oauthClientSecret && e.oauthRefreshToken);
      const live = Boolean(e.user && (oauth || e.appPassword));
      const mode = !live ? "mock" : oauth ? "gmail_oauth2" : "gmail_smtp";
      return { mode, live, from: live ? e.from || `Saathi <${e.user}>` : null, ...(!live && (e.user || e.appPassword || e.oauthClientId) ? { detail: "Gmail settings incomplete: set GMAIL_SMTP_USER (sender) plus all three GMAIL_OAUTH_* values, or GMAIL_SMTP_APP_PASSWORD" } : {}) };
    })(),
    nutritionData: { mode: config.usdaApiKey ? "usda" : "offline", live: Boolean(config.usdaApiKey) },
  };
}
