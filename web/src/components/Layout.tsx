// App shell, shaped by the signed-in person's link to the active child:
// family (Grandma) and parent (Mom) get role-specific destinations, a calm header with an avatar menu,
// and a bottom tab bar on phones.
// The page outlet and the assistant widget are shared.
import { lazy, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { CalendarDays, ChevronDown, FileText, HeartHandshake, LogOut, NotebookPen, Phone, Settings, ShieldCheck, Sun, Users, type LucideIcon } from "lucide-react";
import { useCareMode, useSession } from "../lib/session";
import { firstName, WORDS, type CareMode } from "../lib/words";
import { cx, SyntheticBanner, SyntheticTag } from "./ui";
import { has, type Permission } from "../lib/family";
import { CompanionMark, SaathiHome, SaathiLogo } from "./Brand";
import AssistantWidget, { openAssistant } from "./assistant/AssistantWidget";
import { AssistantContext, useConversation } from "./assistant/useAssistant";
import NudgeBanner from "./notifications/NudgeBanner";
import "./parent/parent.css";
import "./parent/circle.css";

import OfflineStatus from "./offline/OfflineStatus";

const TodayBackdrop = lazy(() => import("./parent/ParentHome"));

type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean };

/** Shown only when the server says this session is an admin (the API enforces it regardless). */
const ADMIN_NAV: NavItem = { to: "/admin", label: "Admin", icon: ShieldCheck, end: true };

type Perms = { permissions?: string[] | null } | null | undefined;
/** Items shown only with a permission (the server enforces the same; this just avoids dead ends). */
const allowed = (perms: Perms, need?: Permission) => !need || !perms?.permissions || has(perms, need);

/** The places a family member goes, filtered by what they may do. The child's own name labels "About". */
export function familyNav(mode: CareMode, name: string, perms?: Perms, childId?: string): NavItem[] {
  const about = { to: "/about", label: WORDS.aboutLabel(name), icon: HeartHandshake, need: "medical.read" as Permission };
  const family = { to: mode === "parent" ? "/family" : childId ? `/children/${childId}?tab=family` : "/children", label: "Family", icon: Users, end: true };
  const items =
    mode === "parent"
      ? [
          { to: "/prepare", label: "Today", icon: Sun, end: true },
          { to: "/calendar", label: "Calendar", icon: CalendarDays, need: "schedule.read" as Permission },
          { to: "/documents", label: "Records", icon: FileText, need: "medical.read" as Permission },
          family,
        ]
      : [
          { to: "/", label: "Today", icon: Sun, end: true, need: "schedule.read" as Permission },
          { ...about, label: "Shared with me" },
          { to: "/notes", label: "Visit update", icon: NotebookPen, end: true, need: "notes.write" as Permission },
          { ...about, to: "/contacts", label: "Contacts", icon: Phone },
        ];
  return items.filter((i) => allowed(perms, (i as { need?: Permission }).need));
}

export default function Layout() {
  const mode = useCareMode();
  const { activePatient, me } = useSession();
  if (!activePatient || !me) return null;
  return (
    <ProfileChat key={me.caregiver.id + "/" + activePatient.id} patientId={activePatient.id}>
      <FamilyLayout mode={mode} />
    </ProfileChat>
  );
}

function ProfileChat({ patientId, children }: { patientId: string; children: React.ReactNode }) {
  const chat = useConversation(patientId);
  return <AssistantContext.Provider value={chat}>{children}</AssistantContext.Provider>;
}

function FamilyLayout({ mode }: { mode: CareMode }) {
  const { activePatient, me } = useSession();
  const name = activePatient ? firstName(activePatient) : "";
  const path = useLocation().pathname;
  const panel = mode === "parent" && ["/calendar", "/documents", "/family"].includes(path);
  const visit = mode === "family" && path === "/";
  const secondary = mode === "family" && ["/about", "/contacts", "/notes", "/documents"].includes(path);
  const home = panel || visit || (mode === "parent" && path === "/prepare");
  const navigate = useNavigate();
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panel) return;
    sheet.current?.focus();
    sheet.current?.scrollTo(0, 0);
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector('dialog[open], [role="dialog"], .assistant-launcher[aria-expanded=true]')) navigate("/prepare");
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [panel, path, navigate]);
  const items = familyNav(mode, name, activePatient as Perms, activePatient?.id);
  return (
    <div className="family-shell flex h-full flex-col" data-shell="family" data-visit-page={secondary || undefined} data-parent-home={home || undefined}>
      <SyntheticBanner />
      <header inert={panel} className="border-b border-line bg-surface">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-3 px-4">
          <SaathiHome />
          {activePatient?.synthetic_demo && <SyntheticTag />}
          <nav aria-label="Main" className="ml-6 hidden h-full items-stretch gap-1 lg:flex">
            {[...items, ...(me?.is_admin ? [ADMIN_NAV] : [])].map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  cx(
                    "inline-flex items-center gap-2 border-b-[3px] px-3 text-[0.95rem] font-medium focus-visible:outline-2 focus-visible:outline-primary",
                    isActive ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink",
                  )
                }
              >
                <Icon size={18} aria-hidden />
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1">
            {secondary && path !== "/documents" && <button className="p-2" aria-label={`Ask Saathi about ${name}`} onClick={() => openAssistant()}><CompanionMark className="w-10"/></button>}
            <OfflineStatus />
            <AccountMenu mode={mode} />
          </div>
        </div>
      </header>
      {!panel && <NudgeBanner />}
      <main className="family-main min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 pt-5 pb-28 sm:pt-7 lg:pb-16">
          {panel ? <>
            <div inert className="sheet-back" aria-hidden="true"><TodayBackdrop/></div>
            <div className="family-sheet" ref={sheet} tabIndex={-1} key={path}><NudgeBanner /><Outlet /></div>
          </> : <Outlet />}
        </div>
      </main>
      <nav inert={panel} aria-label="Main" className="family-tabbar fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 backdrop-blur lg:hidden">
        <ul className="mx-auto grid max-w-md" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
          {items.map(({ to, label, icon: Icon, end }) => (
            <li key={to}>
              <NavLink
                to={to}
                end={end}
                className={({ isActive }) =>
                  cx("flex min-h-16 flex-col items-center justify-center gap-0.5 px-1 pt-1.5 text-[0.8rem] font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary", isActive ? "text-primary" : "text-muted")
                }
              >
                {({ isActive }) => (
                  <>
                    <span className={cx("grid h-8 w-14 place-items-center rounded-full", isActive && "bg-primary-soft")}>
                      <Icon size={21} aria-hidden />
                    </span>
                    <span className="max-w-full text-center leading-tight">{label}</span>
                  </>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <AssistantWidget />
    </div>
  );
}

/** Avatar menu for family roles: who is signed in, who they are looking after, settings, sign out. */
function AccountMenu({ mode }: { mode: CareMode }) {
  const { me, activePatient, patients, logout } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const who = me?.caregiver.name ?? "";
  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} aria-label={`Account: ${who}`} className="flex items-center gap-2 rounded-full p-1 pr-2 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary">
        <Avatar name={who || "?"} color={mode === "parent" ? "#304e45" : "#43586a"} size={34} />
        <span className="hidden max-w-32 truncate text-sm font-semibold lg:block">{who.split(/\s+/)[0]}</span>
        <ChevronDown size={16} className="text-muted" aria-hidden />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-50 mt-2 w-72 rounded-2xl border border-line bg-surface p-2 shadow-lg">
          <div className="px-3 pt-2 pb-3">
            <p className="font-semibold">{who}</p>
            {activePatient && (
              <p className="text-sm text-muted">
                {mode === "parent" ? `${firstName(activePatient)}’s parent` : `Looking after ${firstName(activePatient)}`}
              </p>
            )}
          </div>
          <hr className="mb-1 border-line" />
          {me?.is_admin && (
            <button role="menuitem" onClick={() => go("/admin")} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left hover:bg-canvas">
              <ShieldCheck size={17} aria-hidden /> Admin
            </button>
          )}
          <button role="menuitem" onClick={() => go("/settings")} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left hover:bg-canvas">
            <Settings size={17} aria-hidden /> Settings
          </button>
          <button role="menuitem" onClick={() => go("/documents")} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left hover:bg-canvas">
            <FileText size={17} aria-hidden /> Documents
          </button>
          {patients.length > 1 && (
            <button role="menuitem" onClick={() => go("/profiles")} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left hover:bg-canvas">
              <Users size={17} aria-hidden /> {WORDS.switchProfile}
            </button>
          )}
          <button role="menuitem" onClick={logout} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-muted hover:bg-canvas">
            <LogOut size={17} aria-hidden /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

export function Avatar({ name, color, size = 28 }: { name: string; color?: string | null; size?: number }) {
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <span aria-hidden className="inline-grid shrink-0 place-items-center rounded-full font-semibold text-white" style={{ background: color || "var(--color-primary)", width: size, height: size, fontSize: size * 0.4 }}>
      {initials}
    </span>
  );
}
