// Family & caregivers on a child's profile: who is in the circle, their relationship and role; parents
// change roles, permissions and access windows, revoke access, and hand off with a QR code.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, LogOut, QrCode, Settings2, Trash2, X } from "lucide-react";
import { api, ApiError } from "../../lib/api";
import { useSession } from "../../lib/session";
import { childName, familyKeys, PERMISSION_LABELS, untilLabel, useMembers, type Child, type Invite, type Member, type Permission } from "../../lib/family";
import { Avatar } from "../Layout";
import { Badge, Button, Card, ErrorNote, Spinner, cx } from "../ui";

const ROLE_TONE: Record<string, "primary" | "accent" | "ok" | "neutral"> = { parent: "primary", family_caregiver: "accent", babysitter: "ok", relative: "neutral" };

export default function MembersSection({ child }: { child: Child }) {
  const pid = child.id;
  const q = useMembers(pid);
  const [editing, setEditing] = useState<Member | null>(null);
  const [handoff, setHandoff] = useState(false);
  const qc = useQueryClient();
  const { me } = useSession();
  const remove = useMutation({
    mutationFn: (m: Member) => api(`/api/children/${pid}/members/${m.caregiver_id}`, { method: "DELETE" }),
    onSuccess: async (_d, m) => {
      if (m.is_you) {
        window.location.href = "/children";
        return;
      }
      await qc.invalidateQueries({ queryKey: familyKeys.members(pid) });
    },
  });
  const name = childName(child);
  if (q.isLoading) return <Spinner label="Loading the family" />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const data = q.data!;
  return (
    <div className="space-y-4">
      <Card title={`${name}’s family & caregivers`}>
        {data.can_manage && (
          <Button className="mb-2 w-full sm:w-auto" onClick={() => setHandoff(true)}>
            <QrCode size={16} aria-hidden /> Hand off with a QR code
          </Button>
        )}
        <ul className="divide-y divide-line">
          {data.members.map((m) => (
            <li key={m.caregiver_id} className={cx("flex flex-wrap items-center gap-3 py-3", m.expired && "opacity-60")}>
              <Avatar name={m.name} color={m.role === "parent" ? "#7a4fb5" : m.role === "family_caregiver" ? "#b5562f" : undefined} size={40} />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {m.name}
                  {m.is_you && <span className="text-muted"> (you)</span>}
                </p>
                <p className="flex flex-wrap items-center gap-1.5 text-sm text-muted">
                  {m.relationship && <span>{m.relationship}</span>}
                  <Badge tone={ROLE_TONE[m.role] ?? "neutral"}>{m.role_label}</Badge>
                  {m.custom_permissions && <Badge tone="warn">Custom</Badge>}
                  {m.expired ? <Badge tone="danger">Access ended</Badge> : m.access_expires_at ? <span>{untilLabel(m.access_expires_at)}</span> : null}
                </p>
                {data.can_manage && m.email && <p className="truncate text-xs text-muted">{m.email}</p>}
              </div>
              <div className="flex gap-1">
                {data.can_manage && (
                  <Button size="sm" variant="ghost" onClick={() => setEditing(m)} aria-label={`Change what ${m.name} can do`}>
                    <Settings2 size={16} aria-hidden /> <span className="hidden sm:inline">Change</span>
                  </Button>
                )}
                {(data.can_manage || (m.is_you && !data.shared_demo)) && !m.is_last_parent && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={remove.isPending}
                    aria-label={m.is_you ? `Leave ${name}’s circle` : `Remove ${m.name}’s access`}
                    onClick={() => {
                      const msg = m.is_you ? `Leave ${name}’s circle? You won't see ${name}'s schedule any more.` : `Remove ${m.name}’s access to ${name}? They can be invited again later.`;
                      if (window.confirm(msg)) remove.mutate(m);
                    }}
                  >
                    {m.is_you ? <LogOut size={16} aria-hidden /> : <Trash2 size={16} aria-hidden />}
                    <span className="hidden sm:inline">{m.is_you ? "Leave" : "Remove"}</span>
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {remove.isError && <ErrorNote error={remove.error} />}
        {!data.can_manage && (
          <p className="mt-2 text-sm text-muted">
            {data.shared_demo
              ? "This is a shared demo account, so inviting people and changing who can do what are turned off. Sign in with your own account to manage a family."
              : "Parents decide who joins and what each person can do."}
          </p>
        )}
      </Card>
      {editing && <EditMember pid={pid} member={editing} roles={data.roles} onClose={() => setEditing(null)} />}
      {handoff && <HandoffDialog pid={pid} childFirstName={name} inviterName={me?.caregiver.name ?? ""} roles={data.roles} onClose={() => setHandoff(false)} />}
    </div>
  );
}

/** Accessible modal: focus moves in, Escape closes, focus returns to the opener. */
function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("select, input, button:not([data-close])")?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="dialog-title" className="max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-surface p-5 shadow-xl sm:max-w-lg sm:rounded-2xl">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 id="dialog-title" className="text-lg font-semibold">
            {title}
          </h2>
          <button type="button" data-close onClick={onClose} aria-label="Close" className="grid h-11 w-11 shrink-0 place-items-center rounded-full hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary">
            <X size={20} aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const field = "mt-1 block min-h-11 w-full rounded-lg border border-line bg-surface px-3";

export function EditMember({ pid, member, roles, onClose }: { pid: string; member: Member; roles: { role: string; label: string }[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [role, setRole] = useState(member.role);
  const [relationship, setRelationship] = useState(member.relationship ?? "");
  const [custom, setCustom] = useState(member.custom_permissions);
  const [perms, setPerms] = useState<Set<Permission>>(new Set(member.permissions));
  const [expires, setExpires] = useState(member.access_expires_at ? toLocalInput(member.access_expires_at) : "");
  const save = useMutation({
    mutationFn: () =>
      api(`/api/children/${pid}/members/${member.caregiver_id}`, {
        method: "PATCH",
        body: {
          ...(role !== member.role ? { role } : {}),
          relationship: relationship.trim() || null,
          permissions: custom ? [...perms] : null,
          access_expires_at: expires ? new Date(expires).toISOString() : null,
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: familyKeys.members(pid) });
      onClose();
    },
  });
  const toggle = (p: Permission) => setPerms((s) => {
    const n = new Set(s);
    if (n.has(p)) n.delete(p);
    else n.add(p);
    return n;
  });
  return (
    <Dialog title={`What ${member.name} can do`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label className="block text-sm font-medium">
          Role
          <select className={field} value={roles.some((r) => r.role === role) ? role : ""} onChange={(e) => { setRole(e.target.value); setCustom(false); }}>
            {!roles.some((r) => r.role === role) && <option value="">{member.role_label}</option>}
            {roles.map((r) => (
              <option key={r.role} value={r.role}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Relationship
          <input className={field} value={relationship} maxLength={60} onChange={(e) => setRelationship(e.target.value)} placeholder="Grandma, Dad, Babysitter…" />
        </label>
        <fieldset>
          <legend className="text-sm font-medium">Permissions</legend>
          <label className="mt-1 flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} className="h-5 w-5" /> Choose individually instead of the role's defaults
          </label>
          {custom && (
            <ul className="mt-1 space-y-1">
              {(Object.keys(PERMISSION_LABELS) as Permission[]).map((p) => (
                <li key={p}>
                  <label className="flex min-h-10 items-center gap-2 text-sm">
                    <input type="checkbox" checked={perms.has(p)} onChange={() => toggle(p)} className="h-5 w-5" /> {PERMISSION_LABELS[p]}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
        <label className="block text-sm font-medium">
          Access ends (optional)
          <input type="datetime-local" className={field} value={expires} onChange={(e) => setExpires(e.target.value)} />
          <span className="mt-1 block text-xs font-normal text-muted">Leave empty for no end. After this time they can't see anything about the child.</span>
        </label>
        {save.isError && <ErrorNote error={save.error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function useCountdown(iso: string | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!iso) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [iso]);
  if (!iso) return null;
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return "expired";
  const h = Math.floor(ms / 3600_000);
  const m = Math.floor((ms % 3600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return h ? `${h} h ${pad(m)} min` : `${m}:${pad(s)}`;
}

export function HandoffDialog({ pid, childFirstName, inviterName, roles, onClose }: { pid: string; childFirstName: string; inviterName: string; roles: { role: string; label: string }[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [role, setRole] = useState("babysitter");
  const [relationship, setRelationship] = useState("Babysitter");
  const [hours, setHours] = useState(12);
  const [accessHours, setAccessHours] = useState<string>("");
  const [invite, setInvite] = useState<Invite | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [copied, setCopied] = useState(false);
  const left = useCountdown(invite?.expires_at ?? null);
  const create = useMutation({
    mutationFn: () =>
      api<Invite>(`/api/children/${pid}/invites`, {
        method: "POST",
        body: { role, relationship: relationship.trim() || null, expires_in_hours: hours, access_hours: accessHours ? Number(accessHours) : null },
      }),
    onSuccess: (inv) => {
      setInvite(inv);
      setRevoked(false);
    },
  });
  const revoke = useMutation({
    mutationFn: () => api(`/api/children/${pid}/invites/${invite!.id}/revoke`, { method: "POST" }),
    onSuccess: async () => {
      setRevoked(true);
      await qc.invalidateQueries({ queryKey: familyKeys.members(pid) });
    },
  });
  const copy = async () => {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard may be blocked; the link is selectable */
    }
  };
  // Accepting the invite adds a member: refresh the list when the dialog closes.
  const close = () => {
    void qc.invalidateQueries({ queryKey: familyKeys.members(pid) });
    onClose();
  };
  return (
    <Dialog title={invite ? `Scan to look after ${childFirstName}` : `Hand off ${childFirstName}`} onClose={close}>
      {!invite ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <p className="text-sm text-muted">Make a QR code for someone to scan with their phone. They sign in with Google and get exactly the access you choose here.</p>
          <label className="block text-sm font-medium">
            Role
            <select className={field} value={role} onChange={(e) => { setRole(e.target.value); setRelationship(roles.find((r) => r.role === e.target.value)?.label === "Babysitter" ? "Babysitter" : ""); }}>
              {roles.map((r) => (
                <option key={r.role} value={r.role}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-medium">
            Relationship
            <input className={field} value={relationship} maxLength={60} onChange={(e) => setRelationship(e.target.value)} placeholder="Babysitter, Aunt Lisa, Grandpa…" />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium">
              Code works for
              <select className={field} value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                <option value={0.25}>15 minutes</option>
                <option value={1}>1 hour</option>
                <option value={12}>12 hours</option>
                <option value={24}>1 day</option>
                <option value={72}>3 days</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              Their access lasts
              <select className={field} value={accessHours} onChange={(e) => setAccessHours(e.target.value)}>
                <option value="">Until I remove it</option>
                <option value="4">4 hours</option>
                <option value="8">8 hours</option>
                <option value="24">1 day</option>
                <option value="168">1 week</option>
              </select>
            </label>
          </div>
          {create.isError && <ErrorNote error={create.error} />}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              <QrCode size={16} aria-hidden /> {create.isPending ? "Making the code…" : "Make QR code"}
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-4 text-center">
          {revoked || left === "expired" ? (
            <div className="rounded-xl bg-canvas p-6">
              <p className="font-medium">{revoked ? "This code was cancelled." : "This code has expired."}</p>
              <Button className="mt-3" variant="secondary" onClick={() => setInvite(null)}>
                Make a new code
              </Button>
            </div>
          ) : (
            <>
              <div
                className="mx-auto aspect-square w-full max-w-[18rem] rounded-xl border border-line bg-white p-3 [&_svg]:h-full [&_svg]:w-full"
                role="img"
                aria-label={`QR code inviting someone to look after ${childFirstName} as ${invite.role_label}`}
                // The SVG is generated by the server from our own invite URL (qrcode package), not user content.
                dangerouslySetInnerHTML={{ __html: invite.qr_svg }}
              />
              <p className="text-sm">
                {inviterName ? `${inviterName.split(" ")[0]} is inviting` : "Inviting"} a <strong>{invite.relationship || invite.role_label}</strong>
                {invite.relationship && invite.relationship !== invite.role_label ? ` (${invite.role_label})` : ""}
                {invite.access_hours ? `, with access for ${invite.access_hours} hours after they accept` : ""}.
              </p>
              <p className="text-sm text-muted" aria-live="off">
                Works once · expires in <span className="font-medium tabular-nums text-ink">{left}</span>
              </p>
            </>
          )}
          <div className="flex items-center gap-2 rounded-lg border border-line bg-canvas p-2 text-left">
            <input readOnly value={invite.url} aria-label="Invite link" onFocus={(e) => e.target.select()} className="min-h-10 min-w-0 flex-1 bg-transparent px-1 text-sm" />
            <Button size="sm" variant="secondary" onClick={copy} disabled={revoked}>
              {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />} {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <span className="sr-only" aria-live="polite">
            {copied ? "Link copied" : ""}
          </span>
          {revoke.isError && <ErrorNote error={revoke.error instanceof ApiError ? revoke.error : new Error("Could not cancel the code")} />}
          <div className="flex flex-wrap justify-center gap-2">
            {!revoked && left !== "expired" && (
              <Button variant="danger" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
                Cancel this code
              </Button>
            )}
            <Button variant="secondary" onClick={close}>
              Done
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
