// /children/:patientId: one child's profile for whoever is looking after them. What appears follows the
// person's permissions; the server refuses anything else regardless.
import { useEffect, useRef, type KeyboardEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { CalendarDays, HeartPulse, Users } from "lucide-react";
import FamilyShell from "../components/family/FamilyShell";
import ChildSchedule from "../components/family/ChildSchedule";
import MedicalSection from "../components/family/MedicalSection";
import MembersSection from "../components/family/MembersSection";
import MemberNotificationSettings from "../components/family-notify/MemberNotificationSettings";
import { Avatar } from "../components/Layout";
import { ErrorNote, Spinner, cx } from "../components/ui";
import { ageFromDob, childName, has, untilLabel, useChild, type Child } from "../lib/family";
import { useSession } from "../lib/session";

type Tab = "schedule" | "medical" | "family";

export default function ChildProfilePage() {
  const { patientId = "" } = useParams();
  const q = useChild(patientId);
  const { activePatient, switchPatient } = useSession();
  const navigate = useNavigate();
  // Make this child the active profile, so "open today's view" and the shared pages show the same child.
  const switched = useRef<string | null>(null);
  useEffect(() => {
    if (!q.data || switched.current === patientId || activePatient?.id === patientId) return;
    switched.current = patientId;
    void switchPatient(patientId).catch(() => undefined);
  }, [q.data, patientId, activePatient?.id, switchPatient]);

  return (
    <FamilyShell back={{ to: "/children", label: "Children" }}>
      {q.isLoading ? <Spinner label="Loading" /> : q.isError ? <ErrorNote error={q.error} /> : q.data ? <Profile child={q.data.child} go={(p) => navigate(p)} /> : null}
    </FamilyShell>
  );
}

function Profile({ child, go }: { child: Child; go: (path: string) => void }) {
  const [params, setParams] = useSearchParams();
  const name = childName(child);
  const age = ageFromDob(child.dob);
  const tabs: { id: Tab; label: string; short: string; icon: typeof Users }[] = [
    ...(has(child.me, "schedule.read") ? [{ id: "schedule" as Tab, label: "Schedule", short: "Schedule", icon: CalendarDays }] : []),
    ...(has(child.me, "medical.read") ? [{ id: "medical" as Tab, label: "Medical & documents", short: "Medical", icon: HeartPulse }] : []),
    { id: "family", label: "Family & caregivers", short: "Family", icon: Users },
  ];
  const requested = params.get("tab") as Tab | null;
  const tab: Tab = tabs.some((t) => t.id === requested) ? requested! : tabs[0].id;
  const select = (t: Tab) => setParams((p) => { p.set("tab", t); return p; }, { replace: true });
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.id === tab);
    const next = e.key === "ArrowRight" ? tabs[(i + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(i - 1 + tabs.length) % tabs.length] : null;
    if (!next) return;
    e.preventDefault();
    select(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  };
  return (
    <>
      <header className="flex items-start gap-4">
        <Avatar name={child.display_name} color={child.avatar_color} size={64} />
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">
            {child.display_name}
            {age !== null && <span className="font-normal text-muted">, {age}</span>}
          </h1>
          <p className="mt-0.5 text-muted">
            You are {name}’s{" "}
            {child.me.relationship ? <strong className="font-medium text-ink">{child.me.relationship}</strong> : child.me.role_label}
            {child.me.relationship && child.me.relationship !== child.me.role_label ? ` · ${child.me.role_label}` : ""}
            {child.me.access_expires_at ? ` · access ${untilLabel(child.me.access_expires_at)}` : ""}
          </p>
        </div>
      </header>
      <details className="mt-3 rounded-xl border border-line bg-surface px-4 py-2 text-sm">
        <summary className="min-h-10 cursor-pointer py-2 font-medium focus-visible:outline-2 focus-visible:outline-primary">What you can do for {name}</summary>
        <ul className="mb-2 ml-5 list-disc space-y-0.5 text-muted">
          {child.me.can.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      </details>

      <div role="tablist" aria-label={`${name}’s profile`} onKeyDown={onKey} className="mt-5 flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map(({ id, label, short, icon: Icon }) => (
          <button
            key={id}
            id={`tab-${id}`}
            role="tab"
            type="button"
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => select(id)}
            className={cx(
              "inline-flex min-h-12 shrink-0 items-center gap-2 border-b-[3px] px-2.5 sm:px-3 text-[0.95rem] font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary",
              tab === id ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink",
            )}
          >
            <Icon size={18} aria-hidden /> <span className="sm:hidden">{short}</span>
            <span className="hidden sm:inline">{label}</span>
          </button>
        ))}
      </div>
      <section id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} className="pt-4">
        {tab === "schedule" && <ChildSchedule child={child} highlight={params.get("highlight")} onOpenFull={() => go("/")} />}
        {tab === "medical" && <MedicalSection child={child} go={go} />}
        {tab === "family" && (
          <div className="space-y-4">
            <MembersSection child={child} />
            <MemberNotificationSettings patientId={child.id} />
          </div>
        )}
      </section>
    </>
  );
}
