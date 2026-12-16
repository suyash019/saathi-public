// "About Timmy": the family version of the overview, for whoever is looking after him. How he
// communicates, what helps, what upsets him, safety rules, food, the one documented medicine line,
// who to call, and today's notes from school and family. Every fact keeps its source link; nothing is
// summarised or inferred here.
import { useEffect, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { HeartHandshake, MessageCircle, Phone, Pill, ShieldAlert, Smile, Utensils, Frown, type LucideIcon } from "lucide-react";
import { callTool, keys, type Citation, type RecordStatus } from "../lib/api";
import { useActivePatient, useCareMode } from "../lib/session";
import { firstName, WORDS } from "../lib/words";
import { ErrorNote, RecordStatusBadge, Spinner, cx } from "../components/ui";
import { Sources, medLabel } from "../components/overview/parts";
import { useShift } from "../components/schedule/ShiftCard";
import { fmtDay, fmtTime, zonedNow } from "../components/schedule/helpers";
import type { Overview } from "../components/overview/types";

/** Notes about today that belong with food (loose tooth, what he ate at school). */
const FOOD_NOTE = /\b(tooth|teeth|food|fruit|crunchy|lunch|snack|ate|eat|dinner|chew)/i;

export default function AboutPage() {
  const patient = useActivePatient();
  const location = useLocation();
  const family = useCareMode() === "family";
  const today = zonedNow(patient.timezone).date;
  const q = useQuery({ queryKey: keys.patient(patient.id, "overview"), queryFn: () => callTool<Overview>(patient.id, "get_patient_overview") });
  const shift = useShift(patient.id, today);

  useEffect(() => {
    if (q.data && location.hash) window.setTimeout(() => document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: "start" }), 50);
  }, [q.data, location.hash]);

  const name = firstName(patient);
  if (q.isLoading) return <Spinner label={`Loading ${WORDS.aboutLabel(name)}`} />;
  if (!q.data) return <ErrorNote error={q.error ?? new Error("This page is unavailable, please check.")} />;

  const o = q.data;
  const p = o.patient;
  const prefs = (cat: string) => o.preferences.filter((x) => x.category === cat);
  const notes = shift.data?.notes ?? [];
  const foodNotes = notes.filter((n) => FOOD_NOTE.test(n.item));
  const dependsOn = new Map((shift.data?.people ?? []).map((x) => [x.id, x.depends] as const));
  const byWho = Object.entries(
    notes.reduce<Record<string, typeof notes>>((acc, n) => {
      (acc[n.from_who || "Family"] ??= []).push(n);
      return acc;
    }, {}),
  );
  const facts = [p.age != null && `Age ${p.age}`, p.pronouns, ...o.conditions.map((c) => c.name)].filter(Boolean).join(" · ");

  const contacts = (
      <Section id="call" icon={Phone} title="Who to call">
        <p className="mb-2 rounded-xl bg-danger-soft px-3 py-2 text-[0.95rem] font-medium text-danger">In an emergency, call 911 first.</p>
        <ul className="divide-y divide-line">
          {o.emergency_contacts.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-[1.05rem] font-semibold">
                  {c.name} {c.relationship && <span className="font-normal text-muted">· {c.relationship}</span>}
                </p>
                {(dependsOn.get(c.id) ?? []).map((d) => (
                  <p key={d.task_id} className="text-[0.95rem] text-ink">
                    Today: {d.title} at {fmtTime(d.start_at)}
                  </p>
                ))}
                <Sources items={c.citations} max={1} />
              </div>
              {c.phone && <Dial phone={c.phone} />}
            </li>
          ))}
        </ul>
        {o.providers.length > 0 && (
          <details className="mt-2 rounded-xl border border-line px-3 py-2">
            <summary className="min-h-10 cursor-pointer py-2 font-medium">Doctor, pharmacy and therapist</summary>
            <ul className="divide-y divide-line">
              {o.providers.map((pr) => (
                <li key={pr.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{pr.name}</p>
                    {pr.role && <p className="text-[0.95rem] text-muted">{pr.role}</p>}
                    <Sources items={pr.citations} max={1} />
                  </div>
                  {pr.phone && <Dial phone={pr.phone} />}
                </li>
              ))}
            </ul>
          </details>
        )}
      </Section>
  );
  if (family && location.pathname === "/contacts") return <div className="parent-day cc-shared"><h1>Contacts</h1>{contacts}</div>;
  return (
    <div className={family ? "parent-day cc-shared about-page" : "about-page space-y-6"}>
      <header>
        <h1 className="text-[1.85rem] leading-tight font-semibold tracking-tight sm:text-[2.1rem]">{family ? "Shared with me" : WORDS.aboutLabel(name)}</h1>
        {family && <div className="pd-sources">
          <Link to="#communicates">How {name} communicates</Link><Link to="#helps">What helps</Link>
          <Link to="#today">Today’s notes</Link><Link to="/documents">Available records</Link>
          <Link to={`/children/${patient.id}?tab=family`}>Family settings</Link>
        </div>}
        {facts && <p className="mt-1 text-[1rem] text-muted">{facts}</p>}
        <p className="mt-2 text-sm text-muted">From the family’s own papers. Tap a source to see the page it came from.</p>
      </header>

      {(o.safety_precautions.length > 0 || o.allergies.length > 0) && (
        <section aria-labelledby="safety-h" className="rounded-2xl border border-warn/40 bg-warn-soft/60 p-4 sm:p-5">
          <h2 id="safety-h" className="flex items-center gap-2 text-[1.2rem] font-semibold text-warn">
            <ShieldAlert size={20} aria-hidden /> Always
          </h2>
          <ul className="mt-2 space-y-2.5">
            {o.safety_precautions.map((s) => (
              <Fact key={s.id} status={s.record_status} citations={s.citations}>
                {s.precaution.replace(/[.\s]*$/, ".")}
              </Fact>
            ))}
            {o.allergies.map((a) => (
              <Fact key={a.id} status={a.record_status} citations={a.citations}>
                <strong>No {a.substance.toLowerCase()}</strong> (allergy{a.reaction ? `: ${a.reaction}` : ""}).
              </Fact>
            ))}
          </ul>
        </section>
      )}

      <Section id="communicates" icon={MessageCircle} title={`How ${name} communicates`}>
        <FactList items={prefs("communication")} empty="Nothing recorded yet." />
      </Section>

      <div className="grid gap-6 sm:grid-cols-2">
        <Section id="helps" icon={Smile} title="What helps">
          <FactList items={prefs("comfort")} empty="Nothing recorded yet." />
        </Section>
        <Section id="upsets" icon={Frown} title={`What upsets ${name}`}>
          <FactList items={prefs("distress")} empty="Nothing recorded yet." />
        </Section>
      </div>

      <Section id="food" icon={Utensils} title="Food">
        <ul className="space-y-2.5">
          {o.allergies.map((a) => (
            <Fact key={a.id} status={a.record_status} citations={a.citations}>
              <span className="font-semibold text-danger">Allergy: {a.substance}</span>
              {a.reaction && <span className="text-muted"> ({a.reaction})</span>}
            </Fact>
          ))}
          {o.dietary_restrictions.map((d) => (
            <Fact key={d.id} status={d.record_status} citations={d.citations}>
              {d.description}
            </Fact>
          ))}
          {prefs("food_like").map((f) => (
            <Fact key={f.id} status={f.record_status} citations={f.citations}>
              Likes: {f.item}
            </Fact>
          ))}
          {prefs("food_dislike").map((f) => (
            <Fact key={f.id} status={f.record_status} citations={f.citations}>
              Doesn’t like: {f.item}
            </Fact>
          ))}
          {foodNotes.map((n) => (
            <Fact key={n.id} status="active" citations={n.citations} tag="Today">
              {n.item}
            </Fact>
          ))}
        </ul>
      </Section>

      {o.medications.length > 0 && (
        <Section id="medicine" icon={Pill} title="Medicine">
          <ul className="space-y-2.5">
            {o.medications.map((m) => (
              <Fact key={m.id} status={m.record_status} citations={m.citations}>
                {/* One line, exactly as documented: the source's own words come first. */}
                {m.citations[0]?.quote ? m.citations[0].quote : [medLabel(m.name, m.strength), m.dose, m.frequency_text, m.food_instructions].filter(Boolean).join(", ")}
              </Fact>
            ))}
          </ul>
          <p className="mt-2 text-sm text-muted">Dose times come only from the family’s papers. The app never changes them or gives dose advice.</p>
        </Section>
      )}

      {contacts}

      <Section id="today" icon={HeartHandshake} title={`Today’s notes · ${fmtDay(today)}`}>
        {byWho.length ? (
          <div className="space-y-4">
            {byWho.map(([who, items]) => (
              <div key={who}>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-muted">From {who}</h3>
                <ul className="mt-1.5 space-y-2.5">
                  {items.map((n) => (
                    <Fact key={n.id} status="active" citations={n.citations}>
                      {n.item}
                    </Fact>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[1rem] text-muted">No notes for today yet.</p>
        )}
      </Section>
    </div>
  );
}

function Section({ id, icon: Icon, title, children }: { id: string; icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-4 rounded-2xl border border-line bg-surface p-4 sm:p-5">
      <h2 id={`${id}-h`} className="mb-2.5 flex items-center gap-2 text-[1.2rem] font-semibold">
        <Icon size={20} className="text-primary" aria-hidden /> {title}
      </h2>
      {children}
    </section>
  );
}

function Fact({ children, status, citations, tag }: { children: ReactNode; status: RecordStatus; citations?: Citation[]; tag?: string }) {
  return (
    <li className={cx("text-[1.05rem] leading-relaxed", status === "conflict" && "rounded-lg bg-danger-soft/60 px-2")}>
      {tag && <span className="mr-1.5 rounded-full bg-accent-soft px-2 py-0.5 align-[0.1em] text-xs font-semibold text-accent">{tag}</span>}
      {children} <RecordStatusBadge status={status} />
      <Sources items={citations} max={1} />
    </li>
  );
}

function FactList({ items, empty }: { items: { id: string; item: string; record_status: RecordStatus; citations: Citation[] }[]; empty: string }) {
  if (!items.length) return <p className="text-[1rem] text-muted">{empty}</p>;
  return (
    <ul className="space-y-2.5">
      {items.map((x) => (
        <Fact key={x.id} status={x.record_status} citations={x.citations}>
          {x.item}
        </Fact>
      ))}
    </ul>
  );
}

function Dial({ phone }: { phone: string }) {
  return (
    <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-line px-3 font-medium text-primary hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-primary">
      <Phone size={16} aria-hidden /> {phone}
    </a>
  );
}
