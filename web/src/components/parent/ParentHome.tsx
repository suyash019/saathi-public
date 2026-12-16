import { useAppClock } from "../schedule/hooks";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useOfflineState } from "../../lib/offline";
import { NOTIFICATION_KEYS, type AppNotification } from "../notifications/shared";
import { Link, Navigate } from "react-router";
import { ArrowRight, FileText, HeartHandshake } from "lucide-react";
import { useActivePatient, useCareMode, useSession } from "../../lib/session";
import { firstName } from "../../lib/words";
import { untilLabel, useMembers } from "../../lib/family";
import { fmtTime, zonedNow } from "../schedule/helpers";
import { useShift, type Shift } from "../schedule/ShiftCard";
import { ErrorNote, Spinner } from "../ui";
import ParentAsk from "./ParentAsk";
import ParentPlan from "./ParentPlan";
import "./parent.css";

// Keep the existing entry URL and remount all drafts when the active child changes.
export default function ParentHome() {
  const patient = useActivePatient();
  const mode = useCareMode();
  if (mode !== "parent") return <Navigate to="/" replace />;
  return <Today key={patient.id} />;
}

function Today() {
  const patient = useActivePatient();
  const { me } = useSession();
  const clock = useAppClock();
  const now = zonedNow(patient.timezone, clock);
  const hour = Number(now.time.slice(0, 2));
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const parent = me?.caregiver.name.trim().split(/\s+/)[0];
  const shift = useShift(patient.id, now.date);
  const child = firstName(patient);
  return (
    <div className="parent-day">
      <header className="pd-greeting">
        <p className="pd-date">{child} · {clock.toLocaleDateString("en-US", { timeZone: patient.timezone, weekday: "long", month: "long", day: "numeric" })} · {fmtTime(now.local)}</p>
        <h1>{greeting}{parent && <>, <em>{parent}</em></>}.</h1>
      </header>
      <ParentAsk name={child} />
      <ParentPlan key={now.date} pid={patient.id} now={now} shift={shift.isError ? undefined : shift.data} family={<Circle pid={patient.id} child={child} />} />
      <ScheduleUpdates />
      <details className="pd-notes">
        <summary>Today’s notes</summary>
        {shift.isLoading ? <Spinner label="Loading today’s notes" /> : shift.isError ? <ErrorNote error={shift.error} /> :
          <Highlights notes={shift.data?.notes ?? []} child={child} />}
      </details>
    </div>
  );
}

function ScheduleUpdates() {
  const patient = useActivePatient();
  const { me } = useSession();
  const { online } = useOfflineState();
  const [open, setOpen] = useState(false);
  const updates = useQuery({
    queryKey: [...NOTIFICATION_KEYS.all, "schedule_change", me?.caregiver.id, patient.id],
    queryFn: () => api<{ notifications: AppNotification[] }>(
      `/api/notifications?kind=schedule_change&patient_id=${encodeURIComponent(patient.id)}&limit=10`,
    ),
    enabled: Boolean(me && open && online),
    refetchInterval: open && online ? 30_000 : false,
  });
  const items = updates.data?.notifications.filter(n => n.patient_id === patient.id && n.kind === "schedule_change") ?? [];
  return <details className="pd-notes" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Schedule updates</summary>
    {open && (!online || updates.isError ? <p role="status" className="pd-caption">Can’t check for updates right now. Try again when connected.</p>
      : updates.isPending ? <Spinner label="Checking schedule updates" />
      : !items.length ? <p className="pd-caption">No recent schedule updates for {firstName(patient)}.</p>
      : <ol aria-label="Recent schedule updates" className="pd-updates">
        {items.map(n => <li key={n.id}>
          <strong>{n.title}</strong>
          <time dateTime={n.created_at}>{new Date(n.created_at).toLocaleString("en-US", {
            timeZone: patient.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
          })}</time>
          {n.body && <p>{n.body}</p>}
        </li>)}
      </ol>)}
  </details>;
}

function Highlights({ notes, child }: { notes: Shift["notes"]; child: string }) {
  // Quote one observation per source. Never infer cause, mood or a care recommendation.
  const highlights = [...new Set(notes.map(n => n.from_who))].slice(0, 2)
    .map(source => notes.find(n => n.from_who === source)!);
  return <>
    <div className="pd-summary">
      {highlights.length ? <p>{highlights.map(n => (
        <span key={n.id}>{n.from_who || "Family"} wrote, “{n.item.trim()}” </span>
      ))}</p> : <p>No notes today.</p>}
    </div>
    <div className="pd-sources">
      {highlights.map(n => {
        const cite = n.citations.find(c => c.url);
        const label = /school/i.test(n.from_who || "") ? "School note" : n.from_who ? n.from_who + "’s note" : "Family note";
        return cite?.url && <Link key={n.id} to={cite.url} title={cite.document_title || cite.filename || undefined}>
          <FileText size={14} />{label}
        </Link>;
      })}
      <Link to="/about">About {child}<ArrowRight size={14} /></Link>
    </div>
  </>;
}

function Circle({ pid, child }: { pid: string; child: string }) {
  const { me } = useSession();
  const members = useMembers(pid);
  const others = members.data?.members.filter(m => !m.is_you && !m.expired) ?? [];
  const guest = others.find(m => m.role === "family_caregiver" || m.role === "babysitter");
  const who = guest?.relationship || guest?.name;
  return <section className="pd-card pd-circle">
    <div className="pd-heading"><span className="pd-tile mint"><HeartHandshake size={22} /></span><h2>{guest ? `${who}’s visit` : `${child}’s care circle`}</h2></div>
    {members.isLoading ? <Spinner label="Loading family" /> : members.isError ? <ErrorNote error={members.error} /> :
      guest ? <>
        <p>{guest.access_expires_at ? `Access ${untilLabel(guest.access_expires_at)}` : "Ongoing access"}</p>
        <Link className="pd-link" to={`/family?member=${guest.caregiver_id}&preview=1`}>{import.meta.env.VITE_FIXTURE_PREVIEW === "true" && !me?.private_demo && members.data?.can_manage ? `Preview ${who}’s view` : `Review ${who}’s access`} <ArrowRight size={16}/></Link>
      </> : <p>{others.length ? others.map(m => m.relationship || m.name).join(" · ") : "No other active members listed."}</p>}
    <Link className="pd-link" to="/family">Family &amp; access <ArrowRight size={16}/></Link>
    <Link className="pd-review" to="/review">Review the shared plan<ArrowRight size={17} /></Link>
  </section>;
}
