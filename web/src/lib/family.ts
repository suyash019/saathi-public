// Family access: who can do what for a child (server/family/permissions.js is the authority; the web
// only hides controls the server would refuse anyway).
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

export type Permission =
  | "schedule.read"
  | "schedule.write"
  | "schedule.routine"
  | "schedule.propose"
  | "tasks.complete"
  | "medical.read"
  | "medical.write"
  | "documents.upload"
  | "notes.write"
  | "members.manage";

export type Membership = {
  role: string;
  role_label: string;
  relationship: string | null;
  access_expires_at: string | null;
  permissions: Permission[];
  can: string[];
};

export type Child = {
  id: string;
  display_name: string;
  preferred_name: string | null;
  first_name: string | null;
  dob: string | null;
  avatar_color: string | null;
  timezone: string;
  member_count: number | null;
  me: Membership;
};

export type Member = Membership & {
  caregiver_id: string;
  name: string;
  email: string | null;
  custom_permissions: boolean;
  medication_role: "reminder" | "assist" | "administer";
  expired: boolean;
  is_you: boolean;
  is_last_parent: boolean;
  invited_by_name: string | null;
  joined_at: string;
};

export type MembersResponse = { can_manage: boolean; shared_demo?: boolean; roles: { role: string; label: string }[]; permissions: Permission[]; members: Member[] };

export type Invite = {
  id: string;
  url: string;
  qr_svg: string;
  expires_at: string;
  role: string;
  role_label: string;
  relationship: string | null;
  max_uses: number;
  access_hours: number | null;
};

export type InvitePreview =
  | { status: "expired" | "revoked" | "used" }
  | {
      status: "active";
      child_first_name: string;
      inviter_first_name: string;
      role: string;
      role_label: string;
      relationship: string | null;
      expires_at: string;
      access_hours: number | null;
      can: string[];
    };

export const PERMISSION_LABELS: Record<Permission, string> = {
  "schedule.read": "See the schedule",
  "schedule.write": "Edit the schedule",
  "schedule.routine": "Manage routine activities during visits",
  "schedule.propose": "Suggest schedule changes for a parent to approve",
  "tasks.complete": "Tick off tasks and record doses",
  "medical.read": "See medications, allergies, medical details and documents",
  "medical.write": "Change medical records",
  "documents.upload": "Upload documents",
  "notes.write": "Write notes and updates",
  "members.manage": "Invite people and change who can do what",
};

export const familyKeys = {
  children: ["family", "children"] as const,
  child: (pid: string) => ["patient", pid, "family", "child"] as const,
  members: (pid: string) => ["patient", pid, "family", "members"] as const,
};

export function useChildren() {
  return useQuery({ queryKey: familyKeys.children, queryFn: () => api<{ children: Child[] }>("/api/children") });
}

export function useChild(pid: string) {
  return useQuery({ queryKey: familyKeys.child(pid), queryFn: () => api<{ child: Child }>(`/api/children/${pid}`), retry: false });
}

export function useMembers(pid: string) {
  return useQuery({ queryKey: familyKeys.members(pid), queryFn: () => api<MembersResponse>(`/api/children/${pid}/members`) });
}

/** Permission check on a membership or a /api/patients summary (which carries `permissions`). */
export const has = (m: { permissions?: string[] | null } | null | undefined, p: Permission) => Boolean(m?.permissions?.includes(p));

export const childName = (c: { preferred_name?: string | null; first_name?: string | null; display_name: string }) =>
  c.preferred_name || c.first_name || c.display_name.split(/\s+/)[0];

/** "until 6:30 PM today" / "until Fri 6:30 PM". */
export function untilLabel(iso: string) {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return sameDay ? `until ${time} today` : `until ${d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}, ${time}`;
}

export const ageFromDob = (dob: string | null) => {
  if (!dob) return null;
  const b = new Date(`${dob}T00:00:00`);
  if (Number.isNaN(b.getTime())) return null;
  const n = new Date();
  let a = n.getFullYear() - b.getFullYear();
  if (n.getMonth() < b.getMonth() || (n.getMonth() === b.getMonth() && n.getDate() < b.getDate())) a--;
  return a >= 0 && a < 130 ? a : null;
};

/** Where "Continue with Google" starts (full-page navigation; the server validates returnTo). */
export const googleStartUrl = (returnTo: string) => `/api/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`;

export function useGoogleSignIn() {
  return useQuery({ queryKey: ["auth", "google-config"], queryFn: () => api<{ mode: "live" | "mock"; available: boolean }>("/api/auth/google/config"), staleTime: Infinity, retry: false });
}
