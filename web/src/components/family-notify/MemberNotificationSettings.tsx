// "Tell me when someone else changes <child>'s schedule": the signed-in member's own setting for one
// child: which kinds of change (private, per type), push and email channels, a test send
// and the current channel status.
// Mounted by the child profile page (F1). Server: server/routes/push.js.
import { useEffect, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Mail, Send, Smartphone } from "lucide-react";
import { api, keys } from "../../lib/api";
import { Badge, Button, Card, ErrorNote, Spinner, cx } from "../ui";
import { Toggle } from "../settings/fields";

type Channel = "push" | "email";
type ChangeType = "moved" | "added" | "removed" | "skipped" | "missed" | "completed" | "proposal";
const CHANGE_TYPES: { type: ChangeType; label: string; hint: string }[] = [
  { type: "moved", label: "Moved or rescheduled", hint: "A new time or length (also renames and note edits)." },
  { type: "added", label: "Added", hint: "A new task on the schedule." },
  { type: "removed", label: "Removed or cancelled", hint: "A task taken off the schedule." },
  { type: "skipped", label: "Skipped", hint: "A task skipped for today." },
  { type: "missed", label: "Marked missed", hint: "A task or reminder that did not happen." },
  { type: "completed", label: "Completed", hint: "A task marked done. Off by default: it can be a lot." },
  { type: "proposal", label: "Changes waiting for approval", hint: "Someone suggested a change; nothing has moved yet." },
];
const DEFAULT_TYPES: ChangeType[] = ["moved", "added", "removed", "skipped", "missed", "proposal"];
type PrefsView = {
  patient: { id: string; name: string };
  prefs: { schedule_changes: boolean; channels: Channel[]; types?: ChangeType[]; source: "saved" | "default" };
  default_on: boolean;
  status: {
    push: { key_source: "env" | "dev"; subscriptions: number };
    email?: { mode: "gmail_smtp" | "gmail_oauth2" | "mock"; live: boolean; has_address: boolean; address_masked: string | null };
  };
};
type TestResult = { results: Partial<Record<Channel, { status: string; reason?: string; mock?: boolean; devices?: number; to_masked?: string }>> };
type Draft = { on: boolean; push: boolean; email: boolean; types: ChangeType[] };

const toDraft = (v: PrefsView): Draft => ({
  on: v.prefs.schedule_changes,
  push: v.prefs.channels.includes("push"),
  email: v.prefs.channels.includes("email"),
  // Nothing chosen yet (alerts off): turning them on starts from the usual set.
  types: v.prefs.types?.length ? v.prefs.types : DEFAULT_TYPES,
});
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const draftChannels = (d: Draft): Channel[] => (["push", "email"] as const).filter((c) => d[c]);

function pushSupport(): "supported" | "unsupported" {
  if (typeof window === "undefined") return "unsupported";
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window ? "supported" : "unsupported";
}
const permission = (): NotificationPermission | "unsupported" => (pushSupport() === "supported" ? Notification.permission : "unsupported");
const isIos = () => typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(navigator.userAgent);
const isStandalone = () =>
  typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Ask permission, subscribe this browser and register the subscription with the server. */
async function enablePushOnThisDevice(): Promise<void> {
  if (pushSupport() !== "supported") throw new Error("This browser does not support push notifications.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error(perm === "denied" ? "Notifications are blocked for this site. Allow them in the browser's site settings, then try again." : "Permission was not given.");
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error("The app's service worker is not running (it is only installed in the built app, not the dev server).")), 8000)),
  ]);
  const { public_key } = await api<{ public_key: string }>("/api/push/config");
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(public_key) });
  const json = sub.toJSON();
  await api("/api/push/subscribe", { method: "POST", body: { endpoint: json.endpoint, keys: json.keys, expirationTime: json.expirationTime ?? null } });
}

const describe = (s?: { status: string; reason?: string; mock?: boolean; devices?: number; to_masked?: string }) => {
  if (!s) return null;
  if (s.status === "mocked" || s.mock) return "saved to the mock outbox (nothing was sent)";
  if (s.status === "sent") return s.devices ? `sent to ${s.devices} device${s.devices === 1 ? "" : "s"}` : s.to_masked ? `sent to ${s.to_masked}` : "sent";
  const reasons: Record<string, string> = {
    no_address: "your account has no usable email address",
    no_subscription: "push is not turned on for any device yet",
    rate_limited: "hourly limit reached; try later",
    subscription_gone: "this device's push subscription expired; turn push on again",
  };
  return `${s.status === "skipped" ? "not sent" : "failed"}: ${reasons[s.reason ?? ""] ?? s.reason ?? "unknown reason"}`;
};

export default function MemberNotificationSettings({ patientId }: { patientId: string }) {
  const qc = useQueryClient();
  const uid = useId();
  const key = keys.patient(patientId, "family-notify-prefs");
  const q = useQuery({ queryKey: key, queryFn: () => api<PrefsView>(`/api/children/${patientId}/notification-prefs`) });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState(false);
  const [perm, setPerm] = useState(permission());

  useEffect(() => {
    if (q.data && !draft) setDraft(toDraft(q.data));
  }, [q.data, draft]);
  useEffect(() => setDraft(null), [patientId]);

  const save = useMutation({
    mutationFn: (d: Draft) =>
      api<PrefsView>(`/api/children/${patientId}/notification-prefs`, {
        method: "PUT",
        body: {
          schedule_changes: d.on,
          channels: draftChannels(d),
          types: d.types,
        },
      }),
    onSuccess: (r) => {
      qc.setQueryData(key, r);
      setDraft(toDraft(r));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    },
  });
  const enablePush = useMutation({
    mutationFn: enablePushOnThisDevice,
    onSettled: () => {
      setPerm(permission());
      qc.invalidateQueries({ queryKey: key });
    },
    onSuccess: () => setDraft((d) => (d ? { ...d, push: true } : d)),
  });
  const test = useMutation({
    mutationFn: () => api<TestResult>(`/api/children/${patientId}/notification-prefs/test`, { method: "POST", body: { channels: draft ? draftChannels(draft) : [] } }),
  });

  if (q.isLoading || !draft || !q.data) return <Card title="Schedule change alerts">{q.isError ? <ErrorNote error={q.error} /> : <Spinner label="Loading" />}</Card>;
  const child = q.data.patient.name;
  const st = q.data.status;
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const savedChannels = q.data.prefs.channels;
  const dirty =
    draft.on !== q.data.prefs.schedule_changes ||
    draft.push !== savedChannels.includes("push") ||
    draft.email !== savedChannels.includes("email") ||
    (draft.on && !sameSet(draft.types, q.data.prefs.types ?? []));
  const ios = isIos();
  const pushDevices = st.push.subscriptions;
  // No email status (an older server): don't claim the account has no address; saving checks it server-side.
  const email = st.email ?? { mode: "mock" as const, live: false, has_address: true, address_masked: null };
  const needsEmail = draft.on && draft.email && !email.has_address;
  const noTypes = draft.on && draft.types.length === 0;

  return (
    <Card
      title="Schedule change alerts"
      actions={
        <div className="flex flex-wrap gap-1">
          {pushSupport() === "unsupported" ? <Badge>Push: not supported here</Badge> : perm === "denied" ? <Badge tone="warn">Push: blocked</Badge> : pushDevices ? <Badge tone="ok">Push: on</Badge> : <Badge>Push: off</Badge>}
          {email.live ? <Badge tone="ok">Email: live</Badge> : <Badge>Email: mock outbox</Badge>}
        </div>
      }
    >
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!needsEmail && !noTypes) save.mutate(draft);
        }}
      >
        <Toggle
          id={`${uid}-on`}
          checked={draft.on}
          onChange={(v) => set({ on: v })}
          label={`Tell me when someone else changes ${child}'s schedule`}
          hint={`You are never told about your own changes. ${q.data.prefs.source === "default" ? (q.data.default_on ? "On by default for parents." : "Off by default for your role.") : ""}`}
        />
        <p id={`${uid}-private`} className="text-xs text-muted">
          These settings are private: only you can see or change them. Other family members and Ask Saathi can't see what you chose.
        </p>

        <fieldset className="space-y-2" disabled={!draft.on} aria-describedby={`${uid}-types-hint`}>
          <legend className="mb-1 text-sm font-semibold">Tell me about</legend>
          <p id={`${uid}-types-hint`} className="text-xs text-muted">
            The first change is sent right away; more changes within a minute come together in one follow-up.
          </p>
          <ul className={cx("grid gap-2 sm:grid-cols-2", draft.on ? "" : "opacity-60")}>
            {CHANGE_TYPES.map((c) => (
              <li key={c.type}>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={draft.types.includes(c.type)}
                    onChange={(e) => set({ types: e.target.checked ? [...draft.types, c.type] : draft.types.filter((t) => t !== c.type) })}
                    aria-describedby={`${uid}-type-${c.type}`}
                    className="mt-0.5 h-5 w-5 accent-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  />
                  <span>
                    <span className="font-medium">{c.label}</span>
                    <span id={`${uid}-type-${c.type}`} className="block text-xs text-muted">
                      {c.hint}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {noTypes && (
            <p role="alert" className="text-sm text-danger">
              Choose at least one kind of change, or turn alerts off.
            </p>
          )}
        </fieldset>

        <fieldset className="space-y-3" disabled={!draft.on}>
          <legend className="mb-1 text-sm font-semibold">How to tell me</legend>
          <p className="text-xs text-muted">The alert always appears in the app. Pushes and emails never include medicine names, doses or notes, and wait until your quiet hours end.</p>

          <div className={cx("space-y-2 rounded-lg border p-3", draft.on ? "border-line" : "border-line opacity-60")}>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={draft.push} onChange={(e) => set({ push: e.target.checked })} disabled={pushSupport() === "unsupported" && !draft.push} className="mt-0.5 h-5 w-5 accent-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" />
              <span>
                <span className="flex items-center gap-1 font-medium">
                  <BellRing size={16} aria-hidden /> Push notification
                </span>
                <span className="block text-xs text-muted">
                  {pushDevices ? `On for ${pushDevices} device${pushDevices === 1 ? "" : "s"}.` : "Not turned on for any device yet."}{" "}
                  {perm === "denied" && "Notifications are blocked for this site in this browser; allow them in the site settings."}
                  {pushSupport() === "unsupported" && "This browser can't receive push notifications."}
                </span>
              </span>
            </label>
            {pushSupport() === "supported" && perm !== "denied" && (
              <Button type="button" variant="secondary" size="sm" onClick={() => enablePush.mutate()} disabled={!draft.on || enablePush.isPending}>
                <Smartphone size={16} aria-hidden /> {enablePush.isPending ? "Turning on" : "Turn on push for this device"}
              </Button>
            )}
            {enablePush.isError && <ErrorNote error={enablePush.error} />}
            {enablePush.isSuccess && (
              <p role="status" className="text-sm text-ok">
                Push is on for this device. Save to keep the setting.
              </p>
            )}
            <p className={cx("rounded-lg bg-canvas p-2 text-xs", ios && !isStandalone() ? "text-ink" : "text-muted")}>
              On iPhone and iPad, push works only after you add Saathi to the Home Screen (Share, then Add to Home Screen) and open it from there.
            </p>
          </div>

          <div className={cx("space-y-2 rounded-lg border p-3", draft.on ? "border-line" : "border-line opacity-60")}>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.email}
                onChange={(e) => set({ email: e.target.checked })}
                aria-describedby={`${uid}-email-hint`}
                className="mt-0.5 h-5 w-5 accent-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              />
              <span>
                <span className="flex items-center gap-1 font-medium">
                  <Mail size={16} aria-hidden /> Email
                  {email.address_masked && <span className="font-normal text-muted">to {email.address_masked}</span>}
                </span>
                <span id={`${uid}-email-hint`} className="block text-xs text-muted">
                  Alerts go to the email address you signed in with.{" "}
                  {email.live ? "Sent through Gmail." : "Email is in mock mode: messages are saved to the outbox and not sent."}
                </span>
              </span>
            </label>
            {needsEmail && (
              <p role="alert" className="text-sm text-danger">
                Your account has no usable email address, so email alerts can't be sent.
              </p>
            )}
          </div>
        </fieldset>

        {save.isError && <ErrorNote error={save.error} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!dirty || save.isPending || needsEmail || noTypes}>
            {save.isPending ? "Saving" : "Save"}
          </Button>
          <Button type="button" variant="secondary" onClick={() => test.mutate()} disabled={dirty || !draft.on || draftChannels(draft).length === 0 || test.isPending}>
            <Send size={16} aria-hidden /> {test.isPending ? "Sending" : "Send me a test"}
          </Button>
          {saved && (
            <span role="status" className="text-sm text-ok">
              Saved
            </span>
          )}
        </div>
        {dirty && draft.on && <p className="text-xs text-muted">Save first, then send a test.</p>}
        {test.isError && <ErrorNote error={test.error} />}
        {test.data && (
          <ul role="status" className="space-y-1 text-sm">
            {test.data.results.push && <li>Push: {describe(test.data.results.push)}</li>}
            {test.data.results.email && <li>Email: {describe(test.data.results.email)}</li>}
          </ul>
        )}
      </form>
    </Card>
  );
}
