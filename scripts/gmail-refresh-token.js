// One-time local helper: get a Gmail OAuth2 refresh token for sending email alerts as GMAIL_SMTP_USER.
//
//   node scripts/gmail-refresh-token.js            (reads GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET from .env)
//   node scripts/gmail-refresh-token.js --port 53682
//
// It starts a loopback server on http://127.0.0.1:<port>/callback, prints a Google consent URL
// (scope https://www.googleapis.com/auth/gmail.send, access_type=offline, prompt=consent, PKCE S256),
// and after you approve in the browser, exchanges the code and prints the refresh token. Paste it into
// .env as GMAIL_OAUTH_REFRESH_TOKEN. The client secret is never printed.
//
// The app sends through the Gmail REST API (users.messages.send), which accepts this gmail.send-only token.
// (SMTP XOAUTH2 would need the full https://mail.google.com/ scope; the app does not use it.)
//
// Requirements and caveats:
//   - Enable the "Gmail API" for the OAuth client's Google Cloud project (APIs & Services > Library).
//   - The OAuth client must be of type "Desktop app" (loopback redirects on any port are allowed), or a
//     "Web application" client whose Authorized redirect URIs include exactly http://127.0.0.1:<port>/callback.
//   - Sign in as the sending Gmail account (GMAIL_SMTP_USER) on the consent screen.
//   - While the OAuth consent screen's publishing status is "Testing", Google expires refresh tokens after
//     7 days; add the sending account as a test user, and re-run this script (or publish the app).
//   - The App Password route (GMAIL_SMTP_USER + GMAIL_SMTP_APP_PASSWORD, needs 2-Step Verification on the
//     account; https://myaccount.google.com/apppasswords) avoids both the client setup and the 7-day expiry.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(ROOT, ".env");
if (existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (e) {
    console.warn(`Could not read .env: ${e.message}`);
  }
}

const SCOPE = "https://www.googleapis.com/auth/gmail.send";
const argPort = process.argv.indexOf("--port");
const port = argPort > -1 ? Number(process.argv[argPort + 1]) : 53682;
const clientId = process.env.GMAIL_OAUTH_CLIENT_ID;
const clientSecret = process.env.GMAIL_OAUTH_CLIENT_SECRET;
const loginHint = process.env.GMAIL_SMTP_USER || process.env.GMAIL_SENDER || process.env.GMAIL_SENDER_EMAIL || "";

if (!clientId || !clientSecret) {
  console.error("Set GMAIL_OAUTH_CLIENT_ID and GMAIL_OAUTH_CLIENT_SECRET in .env (or the environment) first.");
  process.exit(1);
}
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error("Use --port with a number between 1024 and 65535.");
  process.exit(1);
}

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const verifier = b64url(randomBytes(48));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(24));
const redirectUri = `http://127.0.0.1:${port}/callback`;

const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
authUrl.search = new URLSearchParams({
  client_id: clientId,
  redirect_uri: redirectUri,
  response_type: "code",
  scope: SCOPE,
  access_type: "offline",
  prompt: "consent",
  code_challenge: challenge,
  code_challenge_method: "S256",
  state,
  ...(loginHint ? { login_hint: loginHint } : {}),
}).toString();

const page = (res, status, text) => {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", redirectUri);
  if (url.pathname !== "/callback") return page(res, 404, "Not found");
  if (url.searchParams.get("state") !== state) return page(res, 400, "State mismatch. Start again.");
  const err = url.searchParams.get("error");
  if (err) {
    page(res, 400, `Google returned an error: ${err}. You can close this tab.`);
    console.error(`Google returned an error: ${err}`);
    return finish(1);
  }
  const code = url.searchParams.get("code");
  if (!code) return page(res, 400, "No code in the callback.");
  try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: verifier }).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      page(res, 400, "Token exchange failed. See the terminal. You can close this tab.");
      console.error(`Token exchange failed (${r.status}): ${data.error ?? ""} ${data.error_description ?? ""}`.trim());
      return finish(1);
    }
    if (!data.refresh_token) {
      page(res, 400, "Google did not return a refresh token. See the terminal.");
      console.error("No refresh_token returned. Remove the app's access at https://myaccount.google.com/permissions and run this again.");
      return finish(1);
    }
    const scopes = String(data.scope ?? "").split(" ");
    if (!scopes.includes(SCOPE)) console.warn(`Warning: the granted scopes do not include ${SCOPE}; sending may fail.`);
    page(res, 200, "Done. The refresh token is in the terminal. You can close this tab.");
    console.log("\nAdd this line to .env (keep it secret; do not commit it):\n");
    console.log(`GMAIL_OAUTH_REFRESH_TOKEN=${data.refresh_token}\n`);
    console.log("If the OAuth consent screen is in Testing mode, this token expires after 7 days.");
    return finish(0);
  } catch (e) {
    page(res, 500, "Token exchange failed. See the terminal.");
    console.error(`Token exchange failed: ${e?.message ?? e}`);
    return finish(1);
  }
});

function finish(code) {
  server.close();
  setTimeout(() => process.exit(code), 100).unref();
}

server.listen(port, "127.0.0.1", () => {
  console.log(`Listening on ${redirectUri}`);
  console.log("Open this URL in a browser, sign in as the sending Gmail account and allow \"Send email on your behalf\":\n");
  console.log(authUrl.toString());
  console.log("\nWaiting for Google to redirect back (Ctrl+C to cancel)...");
});
setTimeout(() => {
  console.error("Timed out after 10 minutes.");
  finish(1);
}, 10 * 60_000).unref();
