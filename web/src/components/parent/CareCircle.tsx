import { useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, CalendarSync, Check, CheckCircle2, ChevronRight, Clock, Eye, Files, MessageCircle, NotebookPen, Phone, UserPlus, X } from "lucide-react";
import { api } from "../../lib/api";
import { familyKeys, has, untilLabel, useMembers, type Member } from "../../lib/family";
import { useActivePatient, useCareMode, useSession } from "../../lib/session";
import { firstName } from "../../lib/words";
import { EditMember, HandoffDialog } from "../family/MembersSection";
import { fmtTime, zonedNow } from "../schedule/helpers";
import { useScheduleRange } from "../schedule/hooks";
import { useShift } from "../schedule/ShiftCard";
import { ErrorNote, Spinner } from "../ui";
import { ParentDialog } from "./ParentActions";
import { group, groups, RecordLabel, title, toggleId, useLibrary } from "./library";
import type { DocumentItem } from "../documents/types";
import garden from "../../pages/family-garden.webp";

const demo = import.meta.env.VITE_FIXTURE_PREVIEW === "true";
const duration = (m: Member) => m.expired ? "Access ended" : m.access_expires_at ? untilLabel(m.access_expires_at) : "Ongoing access";
const displayName = (m: Member) => m.relationship || m.name.split(" ")[0];

export default function CareCircle() {
  const patient = useActivePatient();
  const mode = useCareMode();
  return mode === "parent" ? <Family key={patient.id} /> : <Navigate to="/" replace />;
}

function Family() {
  const { me } = useSession();
  const patient = useActivePatient();
  const pid = patient.id;
  const name = firstName(patient);
  const members = useMembers(pid);
  const [params, setParams] = useSearchParams();
  const [modal, setModal] = useState<"invite" | "edit" | "remove" | null>(null);
  const qc = useQueryClient();
  const delegate = useMutation({
    mutationFn: ({ member, enabled }: { member: Member; enabled: boolean }) =>
      api(`/api/children/${pid}/members/${member.caregiver_id}`, { method: "PATCH",
        body: { permissions: enabled ? [...member.permissions, "schedule.routine"] : member.permissions.filter(p => p !== "schedule.routine") } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: familyKeys.members(pid) }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/children/${pid}/members/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: familyKeys.members(pid) });
      setModal(null);
      setParams({}, { replace: true });
    },
  });
  const data = members.data;
  const others = (data?.members ?? []).filter(m => !m.is_you);
  const member = others.find(m => m.caregiver_id === params.get("member")) ??
    others.find(m => m.role === "family_caregiver" && !m.expired) ?? others[0];
  const close = () => setModal(null);
  return <div className="parent-day cc-shell">
    <header className="cc-heading">
      <h1>{name}’s care circle</h1>
      {data?.can_manage && <button className="cc-primary" onClick={() => setModal("invite")}><UserPlus size={18}/>Add caregiver</button>}
      <Link className="cc-close" aria-label="Back to Today" to="/prepare"><X size={20}/></Link>
    </header>
    {members.isLoading ? <Spinner label="Loading family"/> : members.isError ? <ErrorNote error={members.error}/> :
      !member ? <p className="p-6">Invite someone you trust to help care for {name}.</p> : <>
        <div className="cc-members">{others.map((m, i) => <button key={m.caregiver_id} aria-pressed={member === m}
          onClick={() => setParams({ member: m.caregiver_id }, { replace: true })}>
          <span className={`pd-tile ${["violet","peach","blue"][i % 3]}`}>{m.name[0]}</span>
          <span className="cc-copy"><strong>{m.name.split(" ")[0]} · {m.relationship || m.role_label}</strong><small>{duration(m)}</small></span>
          {member === m && <Check size={16}/>}
        </button>)}</div>
        <div className="cc-saved">
          <span><strong>Saved access</strong> · {member.expired ? "Access ended" : has(member, "medical.read") ? "All medical details and documents" : "No medical documents"}
            {!member.expired && has(member, "schedule.write") && " · Full schedule editing"}</span>
          {data?.can_manage && <button className="pd-link" onClick={() => { setParams({ member: member.caregiver_id }, { replace: true }); setModal("edit"); }}>Manage saved access <ChevronRight size={16}/></button>}
        </div>
        {data?.can_manage && !member.expired && member.role !== "parent" && has(member, "schedule.propose") && <div className="cc-saved">
          <label className="flex items-center gap-2"><input type="checkbox" className="size-5" disabled={delegate.isPending}
            checked={has(member, "schedule.routine")} onChange={e => delegate.mutate({ member, enabled: e.target.checked })}/>
            Manage routine activities during visits</label>
          <small>{has(member, "schedule.routine") ? `${displayName(member)} can confirm an activity swap or skip during the visit. Fixed commitments stay protected.` : "You’ll get a request before an activity changes."}</small>
          {delegate.error && <ErrorNote error={delegate.error}/>}
        </div>}
        {member.expired ? <p className="p-6">{displayName(member)}’s access has ended.</p> :
          demo && !me?.private_demo && data?.can_manage && member.role !== "parent" ?
            <Preview key={member.caregiver_id} member={member} show={params.has("preview")}/> :
            <div className="cc-info"><h2>What {displayName(member)} can do</h2>
              <ul>{member.can.map(item => <li key={item}>{item}</li>)}</ul>
              {has(member, "medical.read") ? <>
                <p>Access includes all records and future uploads. Choosing files for a question won’t change sharing.</p>
                {has(patient, "medical.read") && <SharedRecords pid={pid} who={displayName(member)}/>}
              </> : <p>No medical records are shared with {displayName(member)}.</p>}
            </div>}
      </>}
    <footer className="cc-foot">
      {data?.can_manage && member && !member.is_last_parent && <button className="text-danger" onClick={() => { remove.reset(); setModal("remove"); }}>End access</button>}
      <Link className="pd-link" to={`/children/${pid}?tab=family`}>Family settings</Link>
      <Link className="cc-primary ml-auto" to="/prepare">Done</Link>
    </footer>
    {data?.can_manage && modal === "invite" && <HandoffDialog pid={pid} childFirstName={name} inviterName={me?.caregiver.name ?? ""} roles={data.roles} onClose={close}/>}
    {data?.can_manage && member && modal === "edit" && <EditMember pid={pid} member={member} roles={data.roles} onClose={close}/>}
    {data?.can_manage && member && modal === "remove" && <ParentDialog title={`End ${member.name}’s access?`} close={close}>
      <p>They’ll lose access to {name}’s information. You can invite them back later.</p>
      {remove.isError && <ErrorNote error={remove.error}/>}
      <div className="cc-foot"><button onClick={close}>Cancel</button><button className="cc-primary" disabled={remove.isPending} onClick={() => remove.mutate(member.caregiver_id)}>Confirm removal</button></div>
    </ParentDialog>}
  </div>;
}

const see = [
  ["schedule", CalendarDays, "violet", "Visit schedule", "Activities and times during the visit"],
  ["guide", MessageCircle, "mint", "Communication & preferences", "How to understand and support your child"],
  ["contacts", Phone, "peach", "Family contacts", "Who to call and how to reach them"],
] as const;
const actions = [
  ["note", NotebookPen, "mint", "Leave a visit note", "Write an update for you"],
  ["suggest", CalendarSync, "violet", "Suggest schedule changes", "You decide whether to approve them"],
  ["approve", CheckCircle2, "violet", "Approve routine activity changes", "Only after checking coverage and asking your child"],
] as const;

function SharedRecords({ pid, who }: { pid: string; who: string }) {
  const library = useLibrary(pid, "", true);
  if (library.isLoading) return <Spinner label="Loading shared records"/>;
  if (library.isError) return <ErrorNote error={library.error}/>;
  const docs = library.data?.documents ?? [];
  return <>
    <h3>Records {who} can read</h3>
    {docs.map(doc => <p key={doc.id}>
      <Link className="pd-link" to={"/documents?" + new URLSearchParams({ selected: doc.id })}>
        Ask about {title(doc)} <ChevronRight size={15}/>
      </Link>
    </p>)}
    <Link to="/documents" className="pd-link">Open records to select more files</Link>
  </>;
}

// Only the disposable fixture build has this sandbox. Never send draft grants to the server.
function Preview({ member, show }: { member: Member; show: boolean }) {
  const patient = useActivePatient();
  const name = firstName(patient);
  const who = displayName(member);
  const now = zonedNow(patient.timezone);
  const shift = useShift(patient.id, now.date);
  const day = useScheduleRange(patient.id, now.date, now.date);
  const library = useLibrary(patient.id, "", has(patient, "medical.read"));
  const docs = library.isError ? [] : library.data?.documents ?? [];
  const [ids, select] = useState<string[]>([]);
  const [picking, pick] = useState(false);
  const [right, setRight] = useState(show);
  const [full, setFull] = useState(false);
  const [end, setEnd] = useState<string>();
  const [access, set] = useState({
    schedule: has(member, "schedule.read"), guide: has(member, "medical.read"), contacts: has(member, "medical.read"),
    note: has(member, "notes.write"), suggest: has(member, "schedule.propose"), approve: false,
  });
  const s = shift.isError ? undefined : shift.data;
  const cutoff = end ?? s?.window?.end.slice(11, 16) ?? "19:30";
  const until = cutoff && `${now.date}T${cutoff}`;
  const expired = !!until && until <= now.local;
  const shared = docs.filter(d => ids.includes(d.id));
  const deadlines = new Map(s?.deadlines.map(d => [d.id, d.by]));
  const schedule = (day.isError ? [] : day.data?.tasks ?? [])
    .filter(t => t.status === "scheduled" && t.category !== "break")
    .map(t => ({ id: t.id, title: t.title, at: deadlines.get(t.id) ?? t.start_at, by: deadlines.has(t.id) }))
    .filter(t => t.at >= now.local && (!until || t.at < until))
    .sort((a, b) => a.at.localeCompare(b.at));
  function switches(rows: typeof see | typeof actions) {
    return rows.map(([key, Icon, color, label, hint]) => <button role="switch" aria-checked={access[key]} aria-label={label} key={key}
      className="cc-row" disabled={(key === "suggest" && !access.schedule) || (key === "approve" && !access.suggest)}
      onClick={() => set(prev => {
        const next = { ...prev, [key]: !prev[key] };
        if (!next.schedule) next.suggest = false;
        if (!next.suggest) next.approve = false;
        return next;
      })}>
      <span className={`pd-tile ${color}`}><Icon size={18}/></span><span className="cc-copy"><strong>{label}</strong><small>{hint}</small></span><span className="cc-switch"/>
    </button>);
  }
  const example = <div className="cc-mini">
    <div className="pd-welcome"><img src={garden} alt=""/><strong>With {name}</strong><p>{expired ? "Visit ended" : until ? `Until ${fmtTime(until)} today` : "Today"}</p></div>
    {!expired && <>
      {access.schedule && <><h3>Up next</h3>{!s || day.isError ? <p>Schedule unavailable</p> : schedule.length ? schedule.map(t =>
        <div key={t.id} className="cc-row"><time>{t.by && "By "}{fmtTime(t.at)}</time><strong>{t.title}</strong></div>) : <p>No upcoming activities in this window.</p>}</>}
      {access.guide && <><h3>How {name} communicates</h3><p>{s?.communication[0]?.item ?? "No details available"}</p></>}
      {access.contacts && <><h3>Contacts</h3><p>{s?.people.map(p => p.name).join(", ") || "No contacts available"}</p></>}
      <h3>Shared records</h3>{shared.length ? shared.map(d => <p key={d.id}>{title(d)}</p>) : <p>No records selected</p>}
      {(access.note || access.suggest) && <><h3>During the visit</h3><p>{[access.note && "Leave a note", access.suggest && "Suggest a change", access.approve && "Approve a routine swap"].filter(Boolean).join(" · ")}</p></>}
    </>}
  </div>;
  return <>
    <p className="cc-warning">Fictional preview · Changes below don’t affect saved access. They reset when you leave or switch people.</p>
    <div className="cc-tabs"><button aria-pressed={!right} onClick={() => setRight(false)}>Access</button><button aria-pressed={right} onClick={() => setRight(true)}>Preview</button></div>
    <div className="cc-columns" data-right={right}>
      <div className="cc-controls">
        <label className="pd-between"><strong className="pd-heading"><Clock size={17}/>Access ends today</strong><input type="time" value={cutoff} onChange={e => setEnd(e.target.value)}/></label>
        <h3>What {who} can see</h3>
        {switches(see)}
        <button className="cc-row" onClick={() => pick(true)} disabled={library.isLoading || !docs.length}>
          <span className="pd-tile blue"><Files size={18}/></span><span className="cc-copy"><strong>Shared records</strong>
            <small>{!docs.length ? "No records available" : shared.length ? shared.map(title).join(", ") : "Choose individual documents"}</small></span>Edit <ChevronRight size={15}/>
        </button>
        {library.isError && <ErrorNote error={library.error}/>}
        <h3>What {who} can do</h3>{switches(actions)}
      </div>
      <aside className="cc-preview">
        <h3 className="pd-heading"><Eye size={17}/>{who}’s view</h3>
        {example}
        <button className="cc-secondary" onClick={() => setFull(true)}><Eye size={16}/>Open {who}’s visit preview</button>
      </aside>
    </div>
    {full && <ParentDialog title={`${who}’s visit · Fictional preview`} close={() => setFull(false)}>{example}</ParentDialog>}
    {picking && <RecordPicker docs={docs} ids={ids} who={who} close={() => pick(false)} apply={select}/>}
  </>;
}

function RecordPicker({ docs, ids, who, close, apply }: { docs: DocumentItem[]; ids: string[]; who: string; close: () => void; apply: (ids: string[]) => void }) {
  const [draft, set] = useState(ids);
  return <ParentDialog title="Choose shared records" close={close}>
    <p>In this fictional preview, {who} can read the full text of each selected file. Other files stay private. Future uploads stay unselected. Saved access won’t change.</p>
    <div className="cc-picker">{groups.map(kind => {
      const rows = docs.filter(d => group(d) === kind);
      return <div key={kind}><h3>{kind}</h3>{!rows.length && <p className="cc-caption">No records in this group.</p>}{rows.map(d =>
        <label key={d.id} className="cc-row"><input type="checkbox" checked={draft.includes(d.id)} onChange={() => set(toggleId(draft,d.id))}/><RecordLabel doc={d}/></label>)}</div>;
    })}</div>
    <div className="cc-foot"><button onClick={close}>Cancel</button><button className="cc-primary" onClick={() => { apply(draft); close(); }}>Use selected records</button></div>
  </ParentDialog>;
}
