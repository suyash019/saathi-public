// The handed-over shift, first thing on the screen: "With Timmy until 7:30", what's next, what's fixed,
// today's notes from school and family, how he communicates, who's who, and the update the family
// gets back. Everything comes from get_shift / get_shift_summary (deterministic, cited).
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ChevronRight, Clock3, Copy, HeartHandshake, Lock, MessageCircle, Phone, FileText, ShieldAlert, Users } from "lucide-react";
import { callTool, keys, type Citation } from "../../lib/api";
import { Badge, Button, Citations, cx } from "../ui";
import { fmtDay, fmtTime, minutesBetween } from "./helpers";
import { SCHEDULE_REFRESH_MS } from "./hooks";

type Lite = { id: string; title: string; category: string; start_at: string; end_at: string; fixed: boolean; status: string; citations: Citation[] };
type Pref = { id: string; category: string; item: string; details: string | null; citations: Citation[] };
export type Shift = {
  date: string;
  now: string;
  window: { start: string; end: string } | null;
  person: { name: string };
  next: Lite[];
  fixed: Lite[];
  deadlines: { id: string; title: string; by: string; tight: boolean; duration_minutes: number; citations: Citation[] }[];
  needs_you: { approvals: number; not_done: Lite[]; clashes: string[] };
  notes: { id: string; from_who: string | null; item: string; citations: Citation[] }[];
  communication: Pref[];
  helps: Pref[];
  upsets: Pref[];
  people: { id: string; name: string; relationship: string | null; phone: string | null; depends: { task_id: string; title: string; start_at: string; quote: string }[] }[];
  safety: { id: string; precaution: string; citations: Citation[] }[];
};

export function useShift(pid: string, date: string) {
  return useQuery({
    queryKey: keys.patient(pid, "schedule", "shift", date),
    queryFn: () => callTool<Shift>(pid, "get_shift", { date }),
    refetchInterval: 60_000,
  });
}

export default function ShiftCard({ pid, date, onOpen }: { pid: string; date: string; onOpen: (taskId: string) => void }) {
  const q = useShift(pid, date);
  const s = q.data;
  if (!s) return null;
  const name = s.person.name;
  const current = s.next.filter((t) => t.start_at <= s.now);
  const later = s.next.filter((t) => t.start_at > s.now);
  const nextUp = later[0];
  const hasGuide = s.communication.length + s.helps.length + s.upsets.length > 0;
  return (
    <section aria-label={`Shift with ${name}`} className="overflow-hidden rounded-2xl border border-primary/30 bg-surface shadow-sm">
      <header className="flex flex-wrap items-baseline justify-between gap-2 bg-primary-soft px-4 py-3">
        <h2 className="text-xl font-semibold">{s.window ? `With ${name} until ${fmtTime(s.window.end)}` : `Today with ${name}`}</h2>
        {s.window && <span className="text-sm text-muted">Your shift: {fmtTime(s.window.start)}–{fmtTime(s.window.end)}</span>}
      </header>

      <div className="grid gap-4 p-4 lg:grid-cols-[1.2fr_1fr]">
        <div className="space-y-4">
          <div>
            {current.map((t) => (
              <p key={t.id} className="text-sm text-muted">
                Now: <span className="font-medium text-ink">{t.title}</span> until {fmtTime(t.end_at)}
              </p>
            ))}
            {nextUp ? (
              <button onClick={() => onOpen(nextUp.id)} className="mt-1 block w-full rounded-xl border border-line p-3 text-left hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted">Next</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-2 text-lg font-semibold">
                  <Clock3 size={18} aria-hidden /> {fmtTime(nextUp.start_at)} {nextUp.title}
                  {nextUp.fixed && <Badge tone="neutral">fixed time</Badge>}
                </span>
                {later.length > 1 && <span className="mt-1 block text-sm text-muted">Then: {later.slice(1).map((t) => `${fmtTime(t.start_at)} ${t.title}`).join(" · ")}</span>}
              </button>
            ) : (
              <p className="text-base font-medium">Nothing else is planned{s.window ? " in your shift" : " today"}.</p>
            )}
          </div>

          {(s.fixed.length > 0 || s.deadlines.length > 0) && (
            <div>
              <h3 className="text-sm font-semibold">Fixed today</h3>
              <ul className="mt-1 flex flex-wrap gap-2 text-sm">
                {s.fixed.map((t) => (
                  <li key={t.id}>
                    <button onClick={() => onOpen(t.id)} className={cx("min-h-10 rounded-lg border px-3 text-left focus-visible:outline-2 focus-visible:outline-primary", t.start_at < s.now ? "border-line text-muted" : "border-primary/40")}>
                      {fmtTime(t.start_at)} {t.title}
                    </button>
                  </li>
                ))}
                {s.deadlines.map((d) => (
                  <li key={d.id}>
                    <button onClick={() => onOpen(d.id)} className="min-h-10 rounded-lg border border-warn/50 bg-warn-soft px-3 text-left text-warn focus-visible:outline-2 focus-visible:outline-primary">
                      {d.by < s.now ? "Deadline passed" : "By"} {fmtTime(d.by)}: {d.title}
                      {d.tight && ` · Less than ${d.duration_minutes} min left`}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {s.notes.length > 0 && (
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                <MessageCircle size={16} aria-hidden /> Today, from school and family
              </h3>
              <ul className="mt-1 space-y-1.5 text-sm">
                {s.notes.map((n) => (
                  <li key={n.id} className="rounded-lg bg-canvas px-3 py-2">
                    {n.item} {n.from_who && <span className="text-xs text-muted">({n.from_who})</span>} <Citations items={n.citations} compact />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="space-y-4">
          {hasGuide && (
            <div className="rounded-xl border border-line p-3">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                <HeartHandshake size={16} aria-hidden /> How {name} communicates
              </h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                {s.communication.map((p) => (
                  <li key={p.id}>
                    {p.item} <Citations items={p.citations} compact />
                  </li>
                ))}
              </ul>
              {(s.helps.length > 0 || s.upsets.length > 0) && (
                <>
                  <h4 className="mt-2 text-sm font-semibold">If {name} is upset</h4>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
                    {[...s.helps, ...s.upsets].map((p) => (
                      <li key={p.id}>
                        {p.item} <Citations items={p.citations} compact />
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          {s.people.length > 0 && (
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                <Users size={16} aria-hidden /> Who's who
              </h3>
              <ul className="mt-1 space-y-1.5 text-sm">
                {s.people.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium">{p.name}</span>
                    {p.relationship && <span className="text-muted">{p.relationship}</span>}
                    {p.phone && (
                      <a href={`tel:${p.phone.replace(/[^\d+]/g, "")}`} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-line px-2 text-primary focus-visible:outline-2 focus-visible:outline-primary">
                        <Phone size={13} aria-hidden /> {p.phone}
                      </a>
                    )}
                    {p.depends.map((d) => (
                      <Badge key={d.task_id} tone="neutral">
                        {d.title} {fmtTime(d.start_at)}
                      </Badge>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {s.safety.length > 0 && (
            <p className="flex gap-2 rounded-lg bg-warn-soft p-2.5 text-sm text-warn">
              <ShieldAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
              <span>{s.safety.map((x) => x.precaution.replace(/[.\s]*$/, ".")).join(" ")}</span>
            </p>
          )}

          <FamilyUpdate pid={pid} date={date} />
        </div>
      </div>
    </section>
  );
}

const inMinutes = (from: string, to: string) => {
  const m = minutesBetween(from, to);
  if (m <= 0) return "now";
  if (m < 60) return `in ${m} min`;
  const h = Math.floor(m / 60);
  return `in ${h} h${m % 60 ? ` ${m % 60} min` : ""}`;
};

/**
 * Family version of the shift header, top of the Today page: where we are now, then the next fixed
 * thing (with its lock and source) and the nearest deadline. Same get_shift data as ShiftCard.
 */
export function ShiftNow({ pid, date, onOpen }: { pid: string; date: string; onOpen: (taskId: string) => void }) {
  const q = useShift(pid, date);
  const s = q.data;
  if (!s) return null;
  const name = s.person.name;
  const current = s.next.filter((t) => t.start_at <= s.now);
  const nextFixed = s.fixed.find((t) => t.start_at > s.now);
  const deadline = s.deadlines.find((d) => d.by >= s.now);
  const before = s.window && s.now < s.window.start;
  const after = s.window && s.now >= s.window.end;
  const notes = s.notes.length;
  return (
    <section aria-label={`This afternoon with ${name}`} className="space-y-3">
      <div>
        <p className="text-[0.95rem] font-medium text-muted">
          {fmtDay(date)} · {fmtTime(s.now)}
        </p>
        <h1 className="mt-0.5 text-[1.85rem] leading-tight font-semibold tracking-tight sm:text-[2.1rem]">
          {s.window ? (after ? `Your scheduled time with ${name} has ended` : before ? `With ${name} from ${fmtTime(s.window.start)}` : `With ${name} until ${fmtTime(s.window.end)}`) : `Today with ${name}`}
        </h1>
      </div>

      <div className="rounded-2xl border border-line bg-surface p-4 shadow-[0_1px_2px_#1d262310] sm:p-5">
        <p className="text-sm font-semibold uppercase tracking-wide text-muted">Right now</p>
        {current.length ? (
          current.map((t) => (
            <button key={t.id} onClick={() => onOpen(t.id)} className="mt-1 block w-full text-left focus-visible:outline-2 focus-visible:outline-primary">
              <span className="block text-[1.35rem] leading-snug font-semibold">{t.title}</span>
              <span className="text-[1.05rem] text-muted">until {fmtTime(t.end_at)}</span>
            </button>
          ))
        ) : (
          <p className="mt-1 text-[1.2rem] leading-snug font-medium">
            {after ? "Review open items in the update below." : s.next[0] ? `Free time until ${fmtTime(s.next[0].start_at)}` : "Nothing else is planned."}
          </p>
        )}

        {(nextFixed || deadline) && (
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            {nextFixed && (
              <button onClick={() => onOpen(nextFixed.id)} className="rounded-xl bg-primary-soft p-3 text-left focus-visible:outline-2 focus-visible:outline-primary">
                <span className="flex items-center gap-1.5 text-sm font-semibold text-primary">
                  <Lock size={14} aria-hidden /> Next fixed · {inMinutes(s.now, nextFixed.start_at)}
                </span>
                <span className="mt-0.5 block text-[1.1rem] leading-snug font-semibold text-ink">
                  {fmtTime(nextFixed.start_at)} {nextFixed.title}
                </span>
              </button>
            )}
            {deadline && (
              <button onClick={() => onOpen(deadline.id)} className="rounded-xl bg-warn-soft p-3 text-left focus-visible:outline-2 focus-visible:outline-primary">
                <span className="flex items-center gap-1.5 text-sm font-semibold text-warn">
                  <Clock3 size={14} aria-hidden /> Deadline · by {fmtTime(deadline.by)}
                </span>
                <span className="mt-0.5 block text-[1.1rem] leading-snug font-semibold text-ink">{deadline.title}</span>
                {deadline.tight && <span className="text-warn">Less than {deadline.duration_minutes} min left</span>}
              </button>
            )}
          </div>
        )}
        {(nextFixed || deadline) && (
          <div className="mt-2 flex flex-wrap gap-x-3 text-xs">
            <Citations items={[...(nextFixed?.citations ?? []), ...(deadline?.citations ?? [])].filter((c, i, a) => a.findIndex((x) => x.document_id === c.document_id && x.page === c.page) === i)} />
          </div>
        )}
      </div>

      {notes > 0 && (
        <Link to="/about#today" className="flex min-h-12 items-center gap-2 rounded-2xl border border-line bg-surface px-4 py-2.5 text-[1rem] hover:bg-primary-soft/40 focus-visible:outline-2 focus-visible:outline-primary">
          <MessageCircle size={18} className="shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="font-semibold">Today’s notes</span> <span className="text-muted">from {[...new Set(s.notes.map((n) => (/school/i.test(n.from_who ?? "") ? "school" : n.from_who || "family")))].join(" and ")} ({notes})</span>
          </span>
          <ChevronRight size={18} className="text-muted" aria-hidden />
        </Link>
      )}
    </section>
  );
}

/** The update the family gets back: built from what was recorded, ready to paste into a message. */
export function FamilyUpdate({ pid, date, initiallyOpen = false }: { pid: string; date: string; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <FileText size={15} /> Update for the family
      </Button>
    );
  return <OpenUpdate key={pid + date} pid={pid} date={date} close={() => setOpen(false)}/>;
}

function OpenUpdate({ pid, date, close }: { pid: string; date: string; close: () => void }) {
  const [copyState, setCopyState] = useState<{ text: string; status: "checking" | "copied" | "changed" | "failed" }>();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const q = useQuery({
    queryKey: keys.patient(pid, "schedule", "shift-summary", date),
    queryFn: () => callTool<{ text: string }>(pid, "get_shift_summary", { date }),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchInterval: SCHEDULE_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
  const checking = copyState?.status === "checking";
  const status = copyState?.text === q.data?.text ? copyState?.status : undefined;

  async function copy() {
    if (!q.data || checking) return;
    const text = q.data.text;
    setCopyState({ text, status: "checking" });
    // A parent may have decided in another tab since this preview was shown.
    const verify = q.refetch().then(fresh => {
      if (!active.current || fresh.isError || fresh.data?.text !== text) throw new Error("Update changed or unavailable");
      return new Blob([text], { type: "text/plain" });
    });
    // Safari needs the clipboard request during the click. Supply its data only after verification.
    try {
      if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined")
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": verify })]);
      else {
        await verify;
        await navigator.clipboard.writeText(text);
      }
      setCopyState({ text, status: "copied" });
    } catch {
      const verified = await verify.catch(() => null);
      setCopyState(verified ? { text, status: "failed" } : { text, status: "changed" });
    }
  }
  return (
    <div className="rounded-xl border border-line p-3">
      <h3 className="text-sm font-semibold">Update for the family</h3>
      <p className="text-xs text-muted">Shared records for today. Copying does not send a message.</p>
      {q.isError && <p role="alert" className="text-warn">Couldn’t refresh.{q.dataUpdatedAt ? ` Showing the last update from ${new Date(q.dataUpdatedAt).toLocaleTimeString()}.` : " Please retry."}</p>}
      {!q.isError && q.dataUpdatedAt > 0 && <p className="text-xs text-muted">Checked at {new Date(q.dataUpdatedAt).toLocaleTimeString()} (device time).</p>}
      {!q.isError && copyState?.status === "changed" && <p role="status">The update changed. Review it before copying again.</p>}
      {!q.isError && status === "failed" && <p role="alert">Couldn’t copy. Select the text below to copy it manually.</p>}
      <textarea readOnly aria-label="Update for the family" value={q.data?.text ?? (q.isError ? "Update unavailable" : "Preparing…")} rows={7} className="mt-2 w-full rounded-lg border border-line bg-canvas p-2 text-sm" />
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={!q.data || q.isError || q.isFetching || checking}
          onClick={copy}
        >
          <Copy size={14} /> {checking ? "Checking…" : status === "copied" ? "Copied" : "Copy"}
        </Button>
        <Button size="sm" variant="ghost" disabled={checking || q.isFetching} onClick={() => q.refetch()}>
          Refresh
        </Button>
        <Button size="sm" variant="ghost" onClick={close}>
          Close
        </Button>
      </div>
    </div>
  );
}
