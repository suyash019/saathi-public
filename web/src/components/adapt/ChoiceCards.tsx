// "Adapt": an outing fell through, so here is what still works. Two views of the same deterministic
// result from find_alternatives:
//   caregiver  options with the checks each passed, what to confirm (ticks), MBTA status with the time
//              it was checked, and "How Saathi checked": every venue considered and why it was dropped.
//   child      full-screen "Show Timmy": two big picture cards plus separate Neither and Rest buttons, with the profile's
//              own advice for offering a choice.
// A choice needs explicit confirmation with a saved grant or approval from a parent.
//
// Mount it anywhere with a patient id and the calendar item that fell through:
//   <ChoiceCards pid={pid} taskId="task.park_ruth" />
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, ExternalLink, Info, Maximize2, TrainFront, X } from "lucide-react";
import { useCareMode } from "../../lib/session";
import { callTool, keys, newClientOpId } from "../../lib/api";
import { Badge, Button, ErrorNote, Spinner, cx } from "../ui";
import { fmtTime } from "../schedule/helpers";
import type { AltOption, Alternatives, ChooseResult, Transit } from "./types";

export type ChoiceCardsProps = {
  pid: string;
  /** The calendar item that fell through: a task id, or a source key such as "task.park_ruth". */
  taskId: string;
  /** Why it fell through, in the caregiver's words ("Ruth can't come"). Saved with the proposal. */
  reason?: string;
  /** Open straight into the full-screen child view. */
  focusOption?: string;
  byChild?: boolean;
  startInChildView?: boolean;
  onProposed?: (r: ChooseResult) => void;
  onClose?: () => void;
  className?: string;
  /** The adult taking them can't come, so the child's picture choices are things to do at home. */
  escortUnavailable?: boolean;
};

export function useAlternatives(pid: string, taskId: string, escortUnavailable = false) {
  return useQuery({
    queryKey: keys.patient(pid, "alternatives", taskId, escortUnavailable ? "no-escort" : "escort"),
    queryFn: () => callTool<Alternatives>(pid, "find_alternatives", { task_id: taskId, ...(escortUnavailable ? { escort_unavailable: true } : {}) }),
    staleTime: 60_000,
  });
}

const checkedAt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "not available";

function TransitLine({ t }: { t: Transit }) {
  const tone = t.status === "advisory" ? "warn" : t.status === "unavailable" ? "danger" : "neutral";
  const label = t.status === "advisory" ? "Elevator or access advisory" : t.status === "unavailable" ? "Unavailable, please check" : "No advisory found";
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
      <TrainFront aria-hidden className="size-4" />
      <span>MBTA {t.station}:</span>
      <Badge tone={tone}>{label}</Badge>
      <span>
        {t.mode === "recorded" ? "recorded feed" : "live"}, checked {checkedAt(t.checked_at)}
      </span>
      <a className="underline" href={t.source_url} target="_blank" rel="noreferrer">
        mbta.com
      </a>
      {t.alerts.map((a) => (
        <p key={a.id} className="basis-full text-warn">
          {a.header}
        </p>
      ))}
    </div>
  );
}

function timesLine(o: AltOption, homeBy: string) {
  if (o.kind !== "venue") return `Stays home · about ${o.minutes_there} min until ${fmtTime(homeBy)}`;
  return `Leave ${fmtTime(o.leave_by)} · there ${fmtTime(o.arrive_at)}–${fmtTime(o.leave_venue_by)} (${o.minutes_there} min) · home ${fmtTime(o.home_by)}`;
}

function OptionCard({
  o,
  data,
  ticks,
  onTick,
  chosenByPerson,
  onChoose,
  busy,
}: {
  o: AltOption;
  data: Alternatives;
  ticks: Set<string>;
  onTick: (item: string) => void;
  chosenByPerson: boolean;
  onChoose: () => void;
  busy: boolean;
}) {
  const allTicked = o.confirm.every((c) => ticks.has(c));
  return (
    <li id={`alt-${o.id}`} className={cx("rounded-xl border bg-surface p-4", chosenByPerson ? "border-primary ring-2 ring-primary/40" : "border-line")}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="text-4xl leading-none">
          {o.emoji}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold">
            {o.title}
            {chosenByPerson && (
              <span className="ml-2 align-middle">
                <Badge tone="primary">{data.person.name} chose this</Badge>
              </span>
            )}
          </h3>
          <p className="text-sm text-muted">{timesLine(o, data.window.home_by)}</p>
          <p className="mt-1 text-sm">{o.description}</p>
        </div>
      </div>
      {o.checks.length > 0 && (
        <ul className="mt-3 space-y-1" aria-label="Checks passed">
          {o.checks.map((c) => (
            <li key={c.key} className="flex gap-2 text-sm">
              <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
              <span>
                <span className="font-medium">{c.label}.</span> {c.detail}
              </span>
            </li>
          ))}
        </ul>
      )}
      {o.transit && <TransitLine t={o.transit} />}
      {o.confirm.length > 0 && (
        <fieldset className="mt-3 rounded-lg bg-canvas p-3">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-muted">Before you go, confirm</legend>
          <ul className="space-y-1.5">
            {o.confirm.map((c) => (
              <li key={c}>
                <label className="flex cursor-pointer gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[var(--color-primary)]" checked={ticks.has(c)} onChange={() => onTick(c)} />
                  <span>
                    {c} <span className="sr-only">I've confirmed this</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted">{data.can_confirm || data.can_apply ? "Check each item before confirming the change." : "Unchecked items will be listed for the parent to review."}</p>
        </fieldset>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button onClick={onChoose} disabled={busy || ((data.can_confirm || data.can_apply) && !allTicked)}>
          {data.can_confirm || data.can_apply ? `Confirm ${o.short_label} instead` : `Suggest ${o.short_label}`}
        </Button>
        {o.kind === "venue" && !allTicked && <span className="text-xs text-muted">{o.confirm.length - o.confirm.filter((c) => ticks.has(c)).length} still to confirm</span>}
        {o.source.url && (
          <a className="inline-flex items-center gap-1 text-xs text-muted underline" href={o.source.url} target="_blank" rel="noreferrer">
            {o.source.title}
            {o.source.checked_on && `, checked ${o.source.checked_on}`}
            <ExternalLink aria-hidden className="size-3" />
          </a>
        )}
      </div>
    </li>
  );
}

function HowChecked({ data }: { data: Alternatives }) {
  const n = data.needs;
  return (
    <details className="group rounded-xl border border-line bg-surface p-4">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-semibold">
        <span className="inline-flex items-center gap-2">
          <Info aria-hidden className="size-4" /> How Saathi checked
        </span>
        <ChevronDown aria-hidden className="size-4 transition group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <div className="mt-3 space-y-4 text-sm">
        <section>
          <h4 className="font-medium">{data.person.name}'s needs, from the approved profile</h4>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>
              Step-free access: {n.step_free.required ? "required" : "not recorded as required"}
              {n.step_free.basis[0] && <span className="text-muted"> (“{n.step_free.basis[0].quote}”)</span>}
            </li>
            <li>
              Quiet: {n.quiet.preferred ? "preferred" : "no preference recorded"}
              {n.quiet.basis[0] && <span className="text-muted"> (“{n.quiet.basis[0].quote}”)</span>}
            </li>
            {n.noise_triggers.length > 0 && <li>Noise triggers: {n.noise_triggers.join(", ")}</li>}
          </ul>
        </section>
        <section>
          <h4 className="font-medium">Time and travel</h4>
          <p className="mt-1">
            From {fmtTime(data.window.start)}, home by {fmtTime(data.window.home_by)}. {data.window.reason}
          </p>
          {data.from && (
            <p className="mt-1 text-muted">
              Starting point: {data.from.label}. {data.from.basis}.
            </p>
          )}
        </section>
        <section>
          <h4 className="font-medium">Every place considered</h4>
          <ul className="mt-1 space-y-1.5">
            {data.options
              .filter((o) => o.kind === "venue")
              .map((o) => (
                <li key={o.id} className="flex gap-2">
                  <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-ok" />
                  <span>
                    <span className="font-medium">{o.title}</span>: offered; passed {o.checks.map((c) => c.label.toLowerCase()).join(", ")}.
                  </span>
                </li>
              ))}
            {data.excluded.map((x) => (
              <li key={x.id} className="flex gap-2">
                <X aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
                <span>
                  <span className="font-medium">{x.title}</span>: {x.reason}
                  {x.source.url && (
                    <>
                      {" "}
                      <a className="text-muted underline" href={x.source.url} target="_blank" rel="noreferrer">
                        source{x.source.checked_on ? `, checked ${x.source.checked_on}` : ""}
                      </a>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h4 className="font-medium">MBTA accessibility alerts</h4>
          <p className={cx("mt-1", data.mbta.status === "unavailable" && "text-danger")}>
            {data.mbta.message} {data.mbta.checked_at && <span className="text-muted">Checked {checkedAt(data.mbta.checked_at)}.</span>}
          </p>
        </section>
        {data.unknowns.length > 0 && (
          <section>
            <h4 className="font-medium">Not known</h4>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-muted">
              {data.unknowns.map((u) => (
                <li key={u}>{u}</li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </details>
  );
}

/** Full-screen picture choice for the young person: two big cards and a way to decline both. */
export function ShowChild({ data, onPick, onClose }: { data: Alternatives; onPick: (id: string | null) => void; onClose: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const pair = data.child_choices.map((id) => data.options.find((o) => o.id === id)).filter((o): o is AltOption => Boolean(o));
  const rest = data.options.find((o) => o.kind === "rest");
  return (
    <div role="dialog" aria-modal="true" aria-label={`Choices for ${data.person.name}`} className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-canvas p-4 sm:p-8">
      <div className="flex items-start justify-between gap-3">
        <p className="rounded-lg bg-primary-soft px-3 py-2 text-sm text-ink">
          <span className="font-semibold">{data.choice_prompt.short}</span>
          {data.choice_prompt.from_profile.length > 0 && <span className="block text-xs text-muted">From {data.person.name}'s profile</span>}
        </p>
        <Button variant="secondary" onClick={onClose} aria-label="Back to the caregiver view">
          <X aria-hidden className="size-4" /> Close
        </Button>
      </div>
      <div className="mt-4 grid flex-1 grid-cols-1 gap-4 sm:grid-cols-2">
        {pair.map((o, i) => (
          <button
            key={o.id}
            ref={i === 0 ? first : undefined}
            onClick={() => onPick(o.id)}
            className="flex flex-col items-center justify-center gap-4 rounded-3xl border-4 border-line bg-surface p-6 shadow-sm transition hover:border-primary focus-visible:border-primary motion-reduce:transition-none"
          >
            <span aria-hidden className="text-[7rem] leading-none sm:text-[10rem]">
              {o.emoji}
            </span>
            <span className="text-3xl font-semibold sm:text-4xl">{o.short_label}</span>
          </button>
        ))}
      </div>
      <button onClick={() => onPick(null)} className="mt-4 rounded-3xl border-4 border-line bg-surface p-4 text-2xl font-semibold hover:border-primary">
        Neither
      </button>
      {rest && !pair.some(option => option.id === rest.id) && (
        <button onClick={() => onPick(rest.id)} className="mt-4 flex items-center justify-center gap-4 rounded-3xl border-4 border-line bg-surface p-4 text-2xl font-semibold hover:border-primary focus-visible:border-primary">
          <span aria-hidden className="text-5xl">
            {rest.emoji}
          </span>
          Rest
        </button>
      )}
    </div>
  );
}

export function ChoiceCards({ pid, taskId, reason, focusOption, byChild, startInChildView = false, onProposed, onClose, className, escortUnavailable = false }: ChoiceCardsProps) {
  const family = useCareMode() === "family";
  const q = useAlternatives(pid, taskId, escortUnavailable);
  const qc = useQueryClient();
  const [childView, setChildView] = useState(startInChildView);
  const [picked, setPicked] = useState<string | null | undefined>(byChild ? focusOption : undefined);
  const [ticks, setTicks] = useState<Record<string, Set<string>>>({});
  const choose = useMutation({
    mutationFn: (v: { optionId: string; byPerson: boolean }) =>
      callTool<ChooseResult>(
        pid,
        "choose_alternative",
        { task_id: taskId, option_id: v.optionId, confirm_change: Boolean(q.data?.can_confirm || q.data?.can_apply), chosen_by: v.byPerson ? "person" : "caregiver", confirmed: [...(ticks[v.optionId] ?? [])], ...(reason ? { reason } : {}) },
        { clientOpId: newClientOpId() },
      ),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: keys.patient(pid) });
      onProposed?.(r);
    },
  });

  if (q.isLoading) return <Spinner label="Checking what still works…" />;
  if (q.error) return <ErrorNote error={q.error} />;
  const data = q.data;
  if (!data) return null;
  const name = data.person.name;
  const tick = (optionId: string) => (item: string) =>
    setTicks((prev) => {
      const next = new Set(prev[optionId] ?? []);
      if (next.has(item)) next.delete(item);
      else next.add(item);
      return { ...prev, [optionId]: next };
    });

  if (choose.data) {
    const p = choose.data.proposal;
    return (
      <section className={cx("rounded-xl border border-ok/40 bg-ok-soft p-4", className)} aria-live="polite">
        <h3 className="font-semibold">{p.status === "applied" ? "Plan updated" : family ? "Ready for parent review" : "Ready for your approval"} · {choose.data.option.title}</h3>
        <ul className="mt-2 list-disc pl-5 text-sm">
          {p.summary.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
        <p className="mt-2 text-sm">{p.status === "applied" ? "The new plan is on the family calendar." : family ? "The plan stays the same until a parent approves this on Today." : "Nothing has changed yet. Review it under Pending changes."}</p>
        {onClose && (
          <Button className="mt-3" variant="secondary" onClick={onClose}>
            Close preview
          </Button>
        )}
      </section>
    );
  }

  return (
    <section aria-label={`Alternatives for ${name}`} className={cx("space-y-3", className)}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{data.replaces ? `Instead of ${data.replaces.title}` : "What still works"}</h2>
          <p className="text-sm text-muted">
            {fmtTime(data.window.start)} until home by {fmtTime(data.window.home_by)}. {data.window.reason}
          </p>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => setChildView(true)}>
            <Maximize2 aria-hidden className="size-4" /> Show {name}
          </Button>
          {onClose && (
            <Button variant="ghost" onClick={onClose} aria-label="Close alternatives">
              <X aria-hidden className="size-4" />
            </Button>
          )}
        </div>
      </header>
      {picked === null && <p role="status">Neither selected. No replacement chosen. The calendar is unchanged.</p>}
      {data.heads_up.map((h) => (
        <p key={h} className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
          {h}
        </p>
      ))}
      {data.mbta.status === "unavailable" && <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{data.mbta.message}</p>}
      {choose.error && <ErrorNote error={choose.error} />}
      <ul className="space-y-3">
        {[...data.options].sort((a,b) => Number(b.id === focusOption) - Number(a.id === focusOption)).map((o) => (
          <OptionCard
            key={o.id}
            o={o}
            data={data}
            ticks={ticks[o.id] ?? new Set()}
            onTick={tick(o.id)}
            chosenByPerson={picked === o.id}
            busy={choose.isPending}
            onChoose={() => choose.mutate({ optionId: o.id, byPerson: picked === o.id })}
          />
        ))}
      </ul>
      <HowChecked data={data} />
      {childView && (
        <ShowChild
          data={data}
          onClose={() => setChildView(false)}
          onPick={(id) => {
            setPicked(id);
            setChildView(false);
            if (id === null) return;
            requestAnimationFrame(() => document.getElementById(`alt-${id}`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
          }}
        />
      )}
    </section>
  );
}

export default ChoiceCards;
