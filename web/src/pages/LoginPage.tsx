import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Eye, EyeOff } from "lucide-react";
import CareRibbon from "./CareRibbon";
import "./login.css";
import DemoVideo from "./DemoVideo";
import { SaathiLogo } from "../components/Brand";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import GoogleButton from "../components/family/GoogleButton";
import { useGoogleSignIn } from "../lib/family";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError, keys, type Me } from "../lib/api";
import { useSession } from "../lib/session";
import { careMode } from "../lib/words";
import { getOfflineState, initOffline } from "../lib/offline";
import { Button, ErrorNote, SyntheticBanner } from "../components/ui";

// Public visitors start a private sample day. The server owns the demo identities.
const PERSONAS = [
  { key: "mom", label: "Parent" },
  { key: "grandma", label: "Carer" },
] as const;

// Plain-language reasons for a failed Google sign-in (the server redirects here with ?google=error&reason=).
const GOOGLE_ERRORS: Record<string, string> = {
  email_not_verified: "Your Google account's email isn't verified yet. Verify it with Google, then try again.",
  invalid_state: "That sign-in took too long or was already used. Please try again.",
  access_denied: "Google sign-in was cancelled.",
  account_disabled: "This account has been disabled. Contact the Saathi team if you think this is a mistake.",
  google_signin_unavailable: "Google sign-in isn't set up on this server. Use your email and password.",
};

/** Only same-site paths; anything else goes to the profile picker. The server applies the same rule. */
const safePath = (v: unknown) => (typeof v === "string" && v.startsWith("/") && !v.startsWith("//") && !v.includes("\\") ? v : "/profiles");

export default function LoginPage() {
  const fixturePreview = import.meta.env.VITE_FIXTURE_PREVIEW === "true";
  const [params] = useSearchParams();
  const location = useLocation();
  const returnTo = safePath(params.get("returnTo") ?? (location.state as { from?: string } | null)?.from);
  const google = useGoogleSignIn();
  const googleError = params.get("google") === "error" ? GOOGLE_ERRORS[params.get("reason") ?? ""] ?? "Google sign-in didn't work. Please try again." : null;
  const [email, setEmail] = useState("");
  const [reveal, setReveal] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showSignIn, setShowSignIn] = useState(!fixturePreview || !!googleError);
  const entry = useRef<HTMLElement>(null);
  const qc = useQueryClient();
  const navigate = useNavigate();

  const { me, activePatient, patients, switchPatient, loading } = useSession();
  const switching = fixturePreview && Boolean(me);
  const currentDemo = me?.private_demo && activePatient ? (careMode(activePatient) === "parent" ? "mom" : "grandma") : null;

  // Keep the public landing visible until the signed-in family is ready.
  // A role change starts a fresh document to isolate offline data and chat caches.
  const handoff = fixturePreview && params.get("open") === "demo";
  const [opening, setOpening] = useState(handoff);
  const started = useRef(false);
  useEffect(() => {
    if (!opening || loading || started.current) return;
    if (!me) {
      setOpening(false);
      setError(new Error("Could not open this profile. Please try again."));
      if (handoff) navigate("/login", { replace: true });
      return;
    }
    started.current = true;
    if (patients.length !== 1) {
      navigate("/profiles", { replace: handoff });
      return;
    }
    const patient = patients[0];
    void switchPatient(patient.id).then(() => {
      try { sessionStorage.setItem("saathi.autoPicked", "1"); } catch { /* storage may be blocked */ }
      navigate(careMode(patient) === "parent" ? "/prepare" : "/", { replace: handoff });
    }).catch(err => {
      started.current = false;
      setOpening(false);
      setError(err);
    });
  }, [opening, loading, me, patients, switchPatient, navigate, handoff]);

  async function signIn(credentials: { email: string; password: string } | { demo: string; reset?: boolean }, who: string) {
    setBusy(who);
    setError(null);
    try {
      if (switching) {
        // Returning to the same demo does not require a new session. Confirm it
        // with the server first, since another tab may have changed accounts.
        if ("demo" in credentials && !credentials.reset && me && activePatient && currentDemo === credentials.demo && patients.length === 1) {
          const current = await api<Me>("/api/auth/me").catch(err => {
            if (err instanceof ApiError && err.status === 401) return null;
            throw err;
          });
          if (current?.caregiver.id === me.caregiver.id && current.active_patient_id === activePatient.id) {
            navigate(careMode(activePatient) === "parent" ? "/prepare" : "/");
            return;
          }
        }
        await initOffline();
        if (getOfflineState().queue.length) {
          setError(new Error("Go back to Today and sync your pending changes before switching profiles."));
          return;
        }
      }
      await api("/api/auth/login", { method: "POST", body: credentials });
      // A new person in this tab: let the profile picker auto-open their only profile again.
      try {
        sessionStorage.removeItem("saathi.autoPicked");
      } catch {
        /* storage may be blocked */
      }
      if (switching) {
        window.location.assign("/login?open=demo");
        return;
      }
      // Never show the previous account's profiles or records to the next person in this tab.
      qc.removeQueries({ queryKey: keys.patients });
      qc.removeQueries({ queryKey: ["patient"] });
      await qc.invalidateQueries({ queryKey: keys.me });
      if (returnTo === "/" || returnTo === "/profiles") setOpening(true);
      else navigate(returnTo);
    } catch (err) {
      setError(err instanceof ApiError ? err : new Error("Could not sign in"));
    } finally {
      setBusy(null);
    }
  }

  function switchView(signIn: boolean) {
    setShowSignIn(signIn);
    requestAnimationFrame(() => entry.current?.focus());
    setReveal(false);
    setPassword("");
    setError(null);
  }

  return (
    <div className="cover-shell flex min-h-full flex-col" inert={opening} aria-busy={opening || busy !== null}>
      <header className="cover-header">
        {fixturePreview && showSignIn
          ? <button aria-label="Saathi home" disabled={busy !== null} onClick={() => switchView(false)}><SaathiLogo inHeader /></button>
          : <SaathiLogo inHeader />}
        {!showSignIn && <button className="cover-sign-in" disabled={busy !== null} onClick={() => switchView(true)}>Sign in <ArrowRight size={17} aria-hidden /></button>}
      </header>
      <main className={showSignIn ? "care-cover cover-login" : "care-cover"}>
        {!showSignIn && <div className="cover-message">
          <h1 className="cover-title">The confidence to step away.<br/><em>The freedom to be you.</em></h1>
          <p>Ask Saathi about your child’s care, share updates and plan the day together.</p>
        </div>}
        <CareRibbon />
        <section className="cover-entry" aria-labelledby="entry-heading" ref={entry} tabIndex={-1}>
          {!showSignIn ? (
            <>
              <h2 id="entry-heading">Demo your profile</h2>
              <div className="cover-personas">
                {PERSONAS.map((p) => (
                  <button key={p.key} type="button" className="cover-persona" aria-busy={busy === p.key} disabled={loading || busy !== null} onClick={() => void signIn({ demo: p.key }, p.key)}>
                    <span aria-hidden className="cover-persona-avatar" data-persona={p.key} />
                    <span className="cover-persona-label min-w-0 flex-1">{p.label}</span>
                    <ArrowRight size={20} aria-hidden />
                  </button>
                ))}
              </div>
              <p className="mt-3 text-sm text-muted">
                {currentDemo ? "Switch roles to see the same family’s day." : "Fictional visit · Thursday, December 3"}
              </p>
              {currentDemo && !me?.linked_rehearsal && (
                <button type="button" className="pd-link mt-2" disabled={!!busy} onClick={() => {
                  if (window.confirm("Start again on Thursday at 4:05 PM? You’ll leave this demo and won’t be able to return to its changes.")) {
                    void signIn({ demo: currentDemo, reset: true }, "reset");
                  }
                }}>Start a fresh demo</button>
              )}
              <DemoVideo />
              {error ? <div className="mt-3"><ErrorNote error={error} /></div> : null}
            </>
          ) : (
            <>
              {fixturePreview && <button className="cover-back" type="button" disabled={busy !== null} onClick={() => switchView(false)}><ArrowLeft size={17} aria-hidden/>Back to profiles</button>}
              <h1 id="entry-heading">Welcome back</h1>

              {googleError && <p role="alert" className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{googleError}</p>}
              <GoogleButton returnTo={returnTo} />
              {google.data?.available && <p className="cover-divider">or sign in with email</p>}
              <form id="email-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void signIn({ email, password }, "email"); }}>
                <label htmlFor="email">Email</label>
                <input id="email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
                <label htmlFor="password">Password</label>
                <div className="cover-password">
                  <input id="password" type={reveal ? "text" : "password"} autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
                  <button type="button" aria-label={reveal ? "Hide password" : "Show password"} onClick={() => setReveal(!reveal)}>
                    {reveal ? <EyeOff size={18}/> : <Eye size={18}/>}
                  </button>
                </div>
                {error ? <ErrorNote error={error} /> : null}
                <Button type="submit" variant="primary" className="mt-1 w-full" disabled={busy !== null}>
                  {busy === "email" ? "Signing in…" : "Sign in"}
                </Button>
              </form>
              {!fixturePreview && <DemoVideo />}
            </>
          )}
        </section>
      </main>
      <footer className="cover-notice"><SyntheticBanner /></footer>
    </div>
  );
}
