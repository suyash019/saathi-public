// App administration: accounts (disable / enable, memberships), outstanding invites, and the admin audit
// trail. Only reachable when the server says this session is an admin; the API answers 404 to anyone else,
// so hiding this screen is a convenience, not the protection. No medical data is shown here.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Search, ShieldCheck } from "lucide-react";
import FamilyShell from "../components/family/FamilyShell";
import { Badge, Button, Card, EmptyState, ErrorNote, Spinner, cx } from "../components/ui";
import { api } from "../lib/api";

type AdminMembership = {
  patient_id: string;
  child_display_name: string;
  role: string;
  role_label: string;
  relationship: string | null;
  access_expires_at: string | null;
  expired: boolean;
  custom_permissions: boolean;
};
type AdminUser = {
  id: string;
  name: string;
  email: string;
  created_at: string;
  last_seen_at: string | null;
  sign_in_methods: string[];
  disabled: { at: string; reason: string | null; by_name: string | null } | null;
  is_admin_account: boolean;
  is_you: boolean;
  memberships: AdminMembership[];
};
type AdminInvite = {
  id: string;
  child_display_name: string;
  role_label: string;
  relationship: string | null;
  expires_at: string;
  uses: number;
  max_uses: number;
  created_by_name: string | null;
  created_by_email: string | null;
  created_at: string;
};
type AuditEntry = {
  id: string;
  action: string;
  created_at: string;
  admin_name: string | null;
  admin_email: string | null;
  target_name: string | null;
  child_display_name: string | null;
  details: Record<string, unknown>;
};

const ROLES = [
  { role: "parent", label: "Parent" },
  { role: "family_caregiver", label: "Family caregiver" },
  { role: "babysitter", label: "Babysitter" },
  { role: "relative", label: "Family, view only" },
];
const METHOD_LABELS: Record<string, string> = { password: "Password", google: "Google", google_test: "Test Google (dev)" };
const ACTION_LABELS: Record<string, string> = {
  "admin:user_disabled": "Disabled account",
  "admin:user_enabled": "Re-enabled account",
  "admin:membership_updated": "Changed access",
  "admin:membership_removed": "Removed access",
  "admin:invite_revoked": "Revoked invite",
};

const adminKeys = { all: ["admin"] as const, users: ["admin", "users"] as const, invites: ["admin", "invites"] as const, audit: ["admin", "audit"] as const };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Never");
/** ISO -> value for <input type="datetime-local"> in the browser's time zone. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

type Tab = "users" | "invites" | "audit";

export default function AdminPage() {
  const [tab, setTab] = useState<Tab>("users");
  const tabs: { id: Tab; label: string }[] = [
    { id: "users", label: "Users" },
    { id: "invites", label: "Invites" },
    { id: "audit", label: "Audit log" },
  ];
  return (
    <FamilyShell back={{ to: "/", label: "Back to the app" }}>
      <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
        <ShieldCheck size={24} className="text-primary" aria-hidden /> Admin
      </h1>
      <p className="mt-1 text-sm text-muted">Accounts, access and invites. Children's records are not shown here; admin is not a medical role. Every change is logged.</p>
      <nav aria-label="Admin sections" className="mt-5 flex gap-1 rounded-xl border border-line bg-surface p-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cx(
              "min-h-11 flex-1 rounded-lg px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-primary",
              tab === t.id ? "bg-primary-soft text-primary" : "text-muted hover:bg-canvas",
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>
      <div className="mt-5">
        {tab === "users" && <UsersPanel />}
        {tab === "invites" && <InvitesPanel />}
        {tab === "audit" && <AuditPanel />}
      </div>
    </FamilyShell>
  );
}

// ---------------------------------------------------------------- confirm dialog
type ConfirmState = {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  needsReason?: boolean;
  onConfirm: (reason: string) => Promise<unknown>;
} | null;

function ConfirmDialog({ state, onClose }: { state: ConfirmState; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const reasonId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (state && !d.open) {
      setReason("");
      setError(null);
      d.showModal();
    } else if (!state && d.open) d.close();
  }, [state]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!state) return;
    setBusy(true);
    setError(null);
    try {
      await state.onConfirm(reason.trim());
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40"
    >
      {state && (
        <form onSubmit={submit} className="p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            {state.title}
          </h2>
          <div className="mt-2 text-sm text-muted">{state.body}</div>
          {state.needsReason && (
            <div className="mt-4">
              <label htmlFor={reasonId} className="block text-sm font-medium">
                Reason (kept in the audit log)
              </label>
              <textarea
                id={reasonId}
                required
                minLength={3}
                maxLength={500}
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-surface p-2 text-sm focus-visible:outline-2 focus-visible:outline-primary"
              />
            </div>
          )}
          {error != null && (
            <div className="mt-3">
              <ErrorNote error={error} />
            </div>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={state.danger ? "danger" : "primary"} disabled={busy || (state.needsReason && reason.trim().length < 3)}>
              {busy ? "Working…" : state.confirmLabel}
            </Button>
          </div>
        </form>
      )}
    </dialog>
  );
}

function useAdminAction() {
  const qc = useQueryClient();
  return async (path: string, opts: { method: string; body?: unknown }) => {
    const r = await api(path, opts);
    await qc.invalidateQueries({ queryKey: adminKeys.all });
    return r;
  };
}

// ---------------------------------------------------------------- users
function UsersPanel() {
  const q = useQuery({ queryKey: adminKeys.users, queryFn: () => api<{ users: AdminUser[] }>("/api/admin/users") });
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const act = useAdminAction();
  const searchId = useId();
  const users = useMemo(() => {
    const s = search.trim().toLowerCase();
    const all = q.data?.users ?? [];
    return s ? all.filter((u) => u.name.toLowerCase().includes(s) || u.email.toLowerCase().includes(s)) : all;
  }, [q.data, search]);

  const askDisable = (u: AdminUser) =>
    setConfirm({
      title: `Disable ${u.name}?`,
      body: (
        <>
          <strong className="text-ink">{u.email}</strong> will be signed out on every device right away, can't sign in with a password or Google, and the invites they shared stop working. Their family memberships stay so you can re-enable them later.
        </>
      ),
      confirmLabel: "Disable account",
      danger: true,
      needsReason: true,
      onConfirm: (reason) => act(`/api/admin/users/${encodeURIComponent(u.id)}/disable`, { method: "POST", body: { reason } }),
    });
  const askEnable = (u: AdminUser) =>
    setConfirm({
      title: `Re-enable ${u.name}?`,
      body: <>{u.email} will be able to sign in again with their existing access.</>,
      confirmLabel: "Re-enable",
      onConfirm: () => act(`/api/admin/users/${encodeURIComponent(u.id)}/enable`, { method: "POST", body: {} }),
    });

  return (
    <Card title="Users">
      <label htmlFor={searchId} className="sr-only">
        Search by name or email
      </label>
      <div className="relative mb-3">
        <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" aria-hidden />
        <input
          id={searchId}
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name or email"
          className="min-h-11 w-full rounded-lg border border-line bg-surface pr-3 pl-9 text-sm focus-visible:outline-2 focus-visible:outline-primary"
        />
      </div>
      {q.isLoading ? (
        <Spinner label="Loading accounts" />
      ) : q.isError ? (
        <ErrorNote error={q.error} />
      ) : !users.length ? (
        <EmptyState title={search ? "No matching accounts" : "No accounts yet"} />
      ) : (
        <div className="-mx-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Accounts. Use the expand buttons to see and change each person's access to children.</caption>
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium">
                  Person
                </th>
                <th scope="col" className="hidden px-2 py-2 font-medium sm:table-cell">
                  Sign-in
                </th>
                <th scope="col" className="hidden px-2 py-2 font-medium md:table-cell">
                  Last seen
                </th>
                <th scope="col" className="px-4 py-2 text-right font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const expanded = open === u.id;
                const detailsId = `admin-user-${u.id}`;
                return (
                  <UserRows
                    key={u.id}
                    u={u}
                    expanded={expanded}
                    detailsId={detailsId}
                    onToggle={() => setOpen(expanded ? null : u.id)}
                    onDisable={() => askDisable(u)}
                    onEnable={() => askEnable(u)}
                    setConfirm={setConfirm}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog state={confirm} onClose={() => setConfirm(null)} />
    </Card>
  );
}

function UserRows({
  u,
  expanded,
  detailsId,
  onToggle,
  onDisable,
  onEnable,
  setConfirm,
}: {
  u: AdminUser;
  expanded: boolean;
  detailsId: string;
  onToggle: () => void;
  onDisable: () => void;
  onEnable: () => void;
  setConfirm: (s: ConfirmState) => void;
}) {
  const protectedAccount = u.is_you || u.is_admin_account;
  return (
    <>
      <tr className={cx("border-b border-line align-top", u.disabled && "bg-canvas")}>
        <td className="px-4 py-3">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={detailsId}
            className="flex min-h-11 w-full items-start gap-1.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-primary"
          >
            {expanded ? <ChevronDown size={18} className="mt-0.5 shrink-0" aria-hidden /> : <ChevronRight size={18} className="mt-0.5 shrink-0" aria-hidden />}
            <span className="min-w-0">
              <span className="block font-medium break-words">
                {u.name}
                <span className="sr-only">, show access to children</span>
              </span>
              <span className="block text-muted break-all">{u.email}</span>
              <span className="mt-1 flex flex-wrap gap-1">
                {u.is_you && <Badge tone="primary">You</Badge>}
                {u.is_admin_account && <Badge tone="accent">Admin</Badge>}
                {u.disabled && <Badge tone="danger">Disabled</Badge>}
                <Badge>
                  {u.memberships.length} {u.memberships.length === 1 ? "child" : "children"}
                </Badge>
              </span>
            </span>
          </button>
        </td>
        <td className="hidden px-2 py-3 sm:table-cell">{u.sign_in_methods.map((m) => METHOD_LABELS[m] ?? m).join(", ") || "None"}</td>
        <td className="hidden px-2 py-3 whitespace-nowrap md:table-cell">{when(u.last_seen_at)}</td>
        <td className="px-4 py-3 text-right">
          {protectedAccount ? (
            <span className="text-xs text-muted">{u.is_you ? "Your account" : "Protected"}</span>
          ) : u.disabled ? (
            <Button size="sm" variant="secondary" onClick={onEnable}>
              Re-enable
            </Button>
          ) : (
            <Button size="sm" variant="danger" onClick={onDisable}>
              Disable
            </Button>
          )}
        </td>
      </tr>
      {expanded && (
        <tr id={detailsId} className="border-b border-line bg-canvas/60">
          <td colSpan={4} className="px-4 py-3">
            <dl className="mb-3 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
              <div>
                <dt className="inline text-muted">Joined: </dt>
                <dd className="inline">{when(u.created_at)}</dd>
              </div>
              <div className="md:hidden">
                <dt className="inline text-muted">Last seen: </dt>
                <dd className="inline">{when(u.last_seen_at)}</dd>
              </div>
              <div className="sm:hidden">
                <dt className="inline text-muted">Sign-in: </dt>
                <dd className="inline">{u.sign_in_methods.map((m) => METHOD_LABELS[m] ?? m).join(", ") || "None"}</dd>
              </div>
              {u.disabled && (
                <div className="sm:col-span-2">
                  <dt className="inline text-muted">Disabled: </dt>
                  <dd className="inline">
                    {when(u.disabled.at)}
                    {u.disabled.by_name ? ` by ${u.disabled.by_name}` : ""}
                    {u.disabled.reason ? `, “${u.disabled.reason}”` : ""}
                  </dd>
                </div>
              )}
            </dl>
            <h3 className="text-sm font-semibold">Access to children</h3>
            {!u.memberships.length ? (
              <p className="mt-1 text-sm text-muted">Not part of any child's family.</p>
            ) : u.is_you ? (
              <>
                <p className="mt-1 text-sm text-muted">Change your own access from each child's family page.</p>
                <ul className="mt-2 space-y-1 text-sm">
                  {u.memberships.map((m) => (
                    <li key={m.patient_id}>
                      {m.child_display_name}: {m.role_label}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <ul className="mt-2 space-y-2">
                {u.memberships.map((m) => (
                  <MembershipEditor key={m.patient_id} user={u} m={m} setConfirm={setConfirm} />
                ))}
              </ul>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

function MembershipEditor({ user, m, setConfirm }: { user: AdminUser; m: AdminMembership; setConfirm: (s: ConfirmState) => void }) {
  const [role, setRole] = useState(m.role);
  const [expires, setExpires] = useState(toLocalInput(m.access_expires_at));
  const roleId = useId();
  const expId = useId();
  const act = useAdminAction();
  const path = `/api/admin/memberships/${encodeURIComponent(user.id)}/${encodeURIComponent(m.patient_id)}`;
  const save = useMutation({
    mutationFn: () => {
      const body: { role?: string; access_expires_at?: string | null } = {};
      if (role !== m.role) body.role = role;
      const nextExp = expires ? new Date(expires).toISOString() : null;
      if (nextExp !== m.access_expires_at) body.access_expires_at = nextExp;
      return act(path, { method: "PATCH", body });
    },
  });
  const dirty = role !== m.role || (expires ? new Date(expires).toISOString() : null) !== m.access_expires_at;
  const roleKnown = ROLES.some((r) => r.role === m.role);
  return (
    <li className="rounded-xl border border-line bg-surface p-3">
      <p className="font-medium">
        {m.child_display_name}
        {m.relationship && <span className="font-normal text-muted"> ({m.relationship})</span>}
        {m.expired && (
          <span className="ml-2">
            <Badge tone="warn">Access ended</Badge>
          </span>
        )}
        {m.custom_permissions && (
          <span className="ml-2">
            <Badge>Custom permissions</Badge>
          </span>
        )}
      </p>
      <form
        className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) save.mutate();
        }}
      >
        <div>
          <label htmlFor={roleId} className="block text-xs font-medium text-muted">
            Role
          </label>
          <select id={roleId} value={role} onChange={(e) => setRole(e.target.value)} className="mt-0.5 min-h-11 w-full rounded-lg border border-line bg-surface px-2 text-sm focus-visible:outline-2 focus-visible:outline-primary">
            {!roleKnown && <option value={m.role}>{m.role_label}</option>}
            {ROLES.map((r) => (
              <option key={r.role} value={r.role}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={expId} className="block text-xs font-medium text-muted">
            Access ends (blank = no end)
          </label>
          <input
            id={expId}
            type="datetime-local"
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
            className="mt-0.5 min-h-11 w-full rounded-lg border border-line bg-surface px-2 text-sm focus-visible:outline-2 focus-visible:outline-primary"
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              setConfirm({
                title: `Remove ${user.name}'s access to ${m.child_display_name}?`,
                body: <>They will no longer see or do anything for {m.child_display_name}. A child's last parent can't be removed.</>,
                confirmLabel: "Remove access",
                danger: true,
                onConfirm: () => act(path, { method: "DELETE" }),
              })
            }
          >
            Remove
          </Button>
        </div>
      </form>
      {save.isError && (
        <div className="mt-2">
          <ErrorNote error={save.error} />
        </div>
      )}
      {save.isSuccess && !dirty && (
        <p role="status" className="mt-2 text-sm text-ok">
          Saved.
        </p>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- invites
function InvitesPanel() {
  const q = useQuery({ queryKey: adminKeys.invites, queryFn: () => api<{ invites: AdminInvite[] }>("/api/admin/invites") });
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const act = useAdminAction();
  return (
    <Card title="Outstanding invites">
      {q.isLoading ? (
        <Spinner label="Loading invites" />
      ) : q.isError ? (
        <ErrorNote error={q.error} />
      ) : !q.data?.invites.length ? (
        <EmptyState title="No outstanding invites" />
      ) : (
        <ul className="divide-y divide-line">
          {q.data.invites.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium">
                  {i.child_display_name}: {i.role_label}
                  {i.relationship && <span className="font-normal text-muted"> ({i.relationship})</span>}
                </p>
                <p className="text-muted">
                  From {i.created_by_name ?? "a former member"}
                  {i.created_by_email ? ` (${i.created_by_email})` : ""}. Used {i.uses} of {i.max_uses}. Expires {when(i.expires_at)}.
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setConfirm({
                    title: "Revoke this invite?",
                    body: <>The QR code or link for {i.child_display_name} stops working immediately. This can't be undone; the parent can make a new one.</>,
                    confirmLabel: "Revoke invite",
                    danger: true,
                    onConfirm: () => act(`/api/admin/invites/${encodeURIComponent(i.id)}/revoke`, { method: "POST", body: {} }),
                  })
                }
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog state={confirm} onClose={() => setConfirm(null)} />
    </Card>
  );
}

// ---------------------------------------------------------------- audit
function AuditPanel() {
  const q = useQuery({ queryKey: adminKeys.audit, queryFn: () => api<{ entries: AuditEntry[] }>("/api/admin/audit?limit=200") });
  return (
    <Card title="Admin audit log">
      {q.isLoading ? (
        <Spinner label="Loading audit log" />
      ) : q.isError ? (
        <ErrorNote error={q.error} />
      ) : !q.data?.entries.length ? (
        <EmptyState title="No admin actions yet" />
      ) : (
        <ol className="divide-y divide-line text-sm">
          {q.data.entries.map((e) => (
            <li key={e.id} className="py-3">
              <p>
                <span className="font-medium">{ACTION_LABELS[e.action] ?? e.action}</span>
                {e.target_name && <> · {e.target_name}</>}
                {e.child_display_name && <> · {e.child_display_name}</>}
              </p>
              <p className="text-muted">
                <time dateTime={e.created_at}>{when(e.created_at)}</time> by {e.admin_name ?? e.admin_email ?? "an admin"}
                {typeof e.details.reason === "string" && <>, reason: “{e.details.reason}”</>}
              </p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
