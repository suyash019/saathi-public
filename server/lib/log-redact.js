// Log redaction: logs never carry message or note text, file contents, passwords, cookies, tokens or
// keys. Request logs keep only the method and the path (no query string, no body); console output from
// the server goes through redactText so a key or session cookie in an error message is masked.

const SECRET_KEYS = /^(?:cookie|set-cookie|authorization|x-api-key|password|token|secret|api_?key|text|note|notes|body|content|message|quote)$/i;
const PATTERNS = [
  [/\bsk-[A-Za-z0-9_-]{10,}/g, "[redacted-key]"], // Anthropic and similar API keys
  [/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "[redacted-token]"],
  [/\b(cg_session|cg_visit_[\w-]+)=[^;\s"']+/g, "$1=[redacted]"],
  [/(\/(?:api\/)?invites?\/)[A-Za-z0-9_-]{16,128}/g, "$1[redacted]"], // invite tokens in paths and links
  [/("?password"?\s*[:=]\s*)"[^"]*"/gi, '$1"[redacted]"'],
];

/** Path only, with invite tokens masked: /api/invites/<token>/accept -> /api/invites/[redacted]/accept (red-team finding 12). */
export const redactUrl = (url) => String(url ?? "").split("?")[0].replace(/(\/(?:api\/)?invites?\/)[^/]+/g, "$1[redacted]");

/** Mask keys, tokens and session cookies in a string. */
export function redactText(s) {
  let out = String(s);
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

/** Copy of a value with secret fields removed and secret-looking strings masked. */
export function redactForLog(value, depth = 0) {
  if (value == null || depth > 5) return value;
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((v) => redactForLog(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEYS.test(k) ? "[redacted]" : redactForLog(v, depth + 1);
    return out;
  }
  return value;
}

/** Fastify logger options: method and path only, headers that matter, nothing secret. */
export function loggerOptions(extra = {}) {
  return {
    level: "info",
    redact: { paths: ["req.headers.cookie", "req.headers.authorization", "req.headers['x-api-key']", "res.headers['set-cookie']"], censor: "[redacted]" },
    serializers: {
      // The path only: a query string can carry search text.
      req: (req) => ({ method: req.method, url: redactUrl(req.url), remoteAddress: req.ip }),
      res: (res) => ({ statusCode: res.statusCode }),
      err: (err) => ({ type: err?.name, code: err?.code, message: redactText(err?.message ?? "") }),
    },
    ...extra,
  };
}

let installed = false;
/** Route console.log/warn/error through redactText (server process only). */
export function installConsoleRedaction() {
  if (installed) return;
  installed = true;
  for (const k of ["log", "info", "warn", "error"]) {
    const orig = console[k].bind(console);
    console[k] = (...args) => orig(...args.map((a) => (typeof a === "string" ? redactText(a) : a instanceof Error ? redactText(a.stack ?? a.message) : a)));
  }
}
