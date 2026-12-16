// "What's next" dashboard: the next three tasks, overdue items, today's meals, upcoming appointments,
// things that need attention (conflicts, blocked or undocumented items, open discrepancies) and
// schedule changes waiting for the caregiver's approval.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CalendarCheck2, CheckCircle2, Clock, Pill, Stethoscope, Utensils } from "lucide-react";
import { callTool, keys } from "../../lib/api";
import { useSession } from "../../lib/session";
import { has } from "../../lib/family";
import type { Notice, Proposal, ScheduleTask, ScheduleView } from "./types";
import { catColor, fmtDay, fmtTime, onAppClock, appNow, notCheckedOff } from "./helpers";
import { Badge, Button, Card, Citations, cx } from "../ui";

type Run = <T = any>(name: string, input: Record<string, unknown>, opts?: { quiet?: boolean }) => Promise<T | null>;

type Props = {
  pid: string;
  view: ScheduleView | undefined;
  today: string;
  nowLocal: string;
  run: Run;
  busy: boolean;
  onOpen: (taskId: string) => void;
  onMissed: (task: ScheduleTask, carry: boolean) => void;
  onNotice: (n: Notice | null) => void;
  hideNext?: boolean;
  shiftWindow?: { start: string; end: string } | null;
};

type Discrepancy = { id: string; description: string; severity: "safety_critical" | "important" | "minor" };

export default function TodayPanel({ pid, view, today, nowLocal, run, busy, onOpen, onMissed, onNotice, hideNext = false, shiftWindow = null }: Props) {
  // Discrepancies are medical records: members without medical.read (e.g. a sibling) don't load them.
  const { activePatient } = useSession();
  const perms = (activePatient as { permissions?: string[] | null } | null)?.permissions;
  const canMedical = !perms || has({ permissions: perms }, "medical.read");
  const disc = useQuery({
    enabled: canMedical,
    queryKey: keys.patient(pid, "schedule", "discrepancies"),
    queryFn: () => callTool<{ discrepancies: Discrepancy[] }>(pid, "get_open_discrepancies", {}),
    staleTime: 60_000,
  });
  const tasks = view?.tasks ?? [];
  const todays = tasks.filter((t) => t.start_at.startsWith(today));
  const next = tasks.filter((t) => t.status === "scheduled" && !t.overdue && t.category !== "break" && t.end_at > nowLocal).slice(0, 3);
  // During a handed-over shift, only what falls in the caregiver's own hours is theirs to mark done.
  // Tasks auto-marked missed ("not checked off") stay here with a Mark done action until someone fixes them.
  const inShift = (t: ScheduleTask) => !shiftWindow || (t.start_at >= shiftWindow.start && t.start_at < shiftWindow.end);
  const overdue = tasks.filter((t) => ((t.overdue && t.start_at <= nowLocal) || notCheckedOff(t)) && inShift(t));
  const meals = todays.filter((t) => t.category === "meal" && t.status !== "cancelled");
  const appts = tasks.filter((t) => t.category === "appointment" && (t.status === "scheduled" || t.status === "blocked") && t.end_at > nowLocal).slice(0, 4);
  const todayConflicts = (view?.conflicts ?? []).filter((c) => c.task_ids?.some((id) => todays.some((t) => t.id === id)));
  const notes = (view?.warnings ?? []).filter((w) => ["timing_not_documented", "blocked", "assumed_duty_hours", "default_meal_time", "frequency_not_documented"].includes(w.code));
  const uniqueNotes = notes.filter((w, i) => notes.findIndex((x) => x.message === w.message) === i).slice(0, 6);
  const proposals = view?.pending_proposals ?? [];
  const recent = view?.recent_changes ?? [];
  const discrepancies = disc.data?.discrepancies ?? [];
  const pendingCard = (
    <Card id="card-pending" title={<span className="inline-flex items-center gap-2"><CalendarCheck2 size={17} /> {proposals.length ? "Waiting for your approval" : "Changes"}</span>} className={proposals.length ? "md:col-span-2 xl:col-span-3 border-primary" : undefined}>
      {proposals.length ? (
        <ul className="space-y-3">
          {proposals.map((p) => (
            <ProposalItem key={p.id} p={p} run={run} busy={busy} onNotice={onNotice} onOpen={onOpen} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No schedule changes are waiting for you.</p>
      )}
      {recent.length > 0 && (
        <div className="mt-3 border-t border-line pt-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Saved today</p>
          <ul className="mt-1 space-y-1 text-sm">
            {recent.slice(0, 4).map((p) => (
              <li key={p.id} className="flex gap-2">
                <CheckCircle2 size={15} aria-hidden className={cx("mt-0.5 shrink-0", p.status === "applied" ? "text-ok" : "text-muted")} />
                <span>
                  <span className="font-medium">{p.status === "applied" ? "Approved" : "Turned down"}</span>
                  {p.decided_at ? ` at ${onAppClock(Date.parse(p.decided_at)).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}: {friendlySummary(p).join("; ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );

  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {proposals.length > 0 && pendingCard}
      {!hideNext && (
      <Card title={<span className="inline-flex items-center gap-2"><Clock size={17} /> What's next</span>} className="xl:col-span-1">
        {next.length ? (
          <ol className="space-y-2">
            {next.map((t, i) => (
              <TaskRow key={t.id} t={t} emphasize={i === 0} run={run} busy={busy} onOpen={onOpen} />
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted">Nothing else is scheduled for now.</p>
        )}
      </Card>
      )}

      <Card id="card-overdue" title={<span className="inline-flex items-center gap-2"><AlertTriangle size={17} /> Needs follow-up</span>}>
        {overdue.length ? (
          <ul className="space-y-2">
            {overdue.slice(0, 6).map((t) => (
              <li key={t.id} className={cx("flex flex-wrap items-center gap-2 text-sm", t.status === "missed" && "rounded-lg border border-dashed border-danger bg-danger-soft px-2 py-1")}>
                <button onClick={() => onOpen(t.id)} className="min-w-0 flex-1 truncate text-left font-medium hover:underline focus-visible:outline-2 focus-visible:outline-primary">
                  <span className="text-danger">{fmtTime(t.start_at)}</span> {t.title}
                </button>
                {t.status === "missed" && (
                  <Badge tone="danger">
                    <AlertTriangle size={12} aria-hidden /> {t.medication ? "Missed: no status recorded" : "Missed: not checked off"}
                  </Badge>
                )}
                {t.medication ? (
                  <Button size="sm" variant="secondary" onClick={() => onOpen(t.id)}>
                    <Pill size={14} /> {t.medication_report?.label ?? "Record"}
                  </Button>
                ) : t.status === "missed" ? (
                  <Button size="sm" disabled={busy} onClick={() => run("complete_task", { task_id: t.id }).catch(() => null)} aria-label={`Mark "${t.title}" done`}>
                    Mark done
                  </Button>
                ) : (
                  <>
                    <Button size="sm" disabled={busy} onClick={() => run("complete_task", { task_id: t.id }).catch(() => null)}>
                      Mark complete
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={async () => {
                        const r = await run<{ carry_forward_available: boolean }>("mark_task_missed", { task_id: t.id }).catch(() => null);
                        if (r) onMissed(t, r.carry_forward_available);
                      }}
                    >
                      Missed
                    </Button>
                  </>
                )}
              </li>
            ))}
            {overdue.length > 6 && <li className="text-xs text-muted">and {overdue.length - 6} more</li>}
          </ul>
        ) : (
          <p className="inline-flex items-center gap-1.5 text-sm text-ok">
            <CheckCircle2 size={15} /> Nothing overdue.
          </p>
        )}
      </Card>

      <Card title={<span className="inline-flex items-center gap-2"><Utensils size={17} /> Today's meals</span>}>
        {meals.length ? (
          <ul className="space-y-1.5 text-sm">
            {meals.map((m) => (
              <li key={m.id}>
                <button onClick={() => onOpen(m.id)} className="text-left hover:underline focus-visible:outline-2 focus-visible:outline-primary">
                  <span className="text-muted">{fmtTime(m.start_at)}</span> <span className="font-medium">{m.title}</span>
                  {m.meal_plan.length > 0 ? <span>: {m.meal_plan.map((x) => x.title).join(", ")}</span> : <span className="text-muted"> (no dish planned)</span>}
                </button>
                {m.warnings.some((w) => w.code === "appointment_prep") && (
                  <span className="ml-1">
                    <Badge tone="warn">check appointment prep</Badge>
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No meals on today's schedule.</p>
        )}
      </Card>

      <Card title={<span className="inline-flex items-center gap-2"><Stethoscope size={17} /> Appointments</span>}>
        {appts.length ? (
          <ul className="space-y-2 text-sm">
            {appts.map((a) => (
              <li key={a.id}>
                <button onClick={() => onOpen(a.id)} className="text-left font-medium hover:underline focus-visible:outline-2 focus-visible:outline-primary">
                  {fmtDay(a.start_at.slice(0, 10))}, {fmtTime(a.start_at)}: {a.title}
                </button>
                {a.status === "blocked" && <Badge tone="danger">details disputed</Badge>}
                {a.instructions && <p className="whitespace-pre-wrap text-xs text-muted">{a.instructions}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No appointments in the next week.</p>
        )}
      </Card>

      <Card id="card-attention" title={<span className="inline-flex items-center gap-2"><AlertTriangle size={17} /> Needs attention</span>}>
        <ul className="space-y-1.5 text-sm">
          {discrepancies.length > 0 && (
            <li className="rounded-lg bg-danger-soft p-2 text-danger">
              {discrepancies.length} open discrepanc{discrepancies.length === 1 ? "y" : "ies"} in the records
              {discrepancies.some((d) => d.severity === "safety_critical") ? " (safety-critical)" : ""}: {discrepancies.slice(0, 2).map((d) => d.description).join("; ")}
            </li>
          )}
          {todayConflicts.slice(0, 4).map((c, i) => (
            <li key={`c${i}`} className="rounded-lg bg-warn-soft p-2 text-warn">
              {c.message}
            </li>
          ))}
          {uniqueNotes.map((w, i) => (
            <li key={`w${i}`} className="text-muted">
              {w.message} {w.citations && w.citations.length > 0 && <Citations items={w.citations} compact />}
            </li>
          ))}
          {!discrepancies.length && !todayConflicts.length && !uniqueNotes.length && <li className="text-ok">No open issues for today.</li>}
          {canMedical && disc.isError && <li className="text-warn">Discrepancies are unavailable right now, please check the Overview page.</li>}
        </ul>
      </Card>

      {proposals.length === 0 && pendingCard}
    </div>
  );
}

function TaskRow({ t, emphasize, run, busy, onOpen }: { t: ScheduleTask; emphasize: boolean; run: Run; busy: boolean; onOpen: (id: string) => void }) {
  return (
    <li className={cx("flex items-start gap-2 rounded-lg p-2", emphasize && "bg-primary-soft")}>
      <span aria-hidden className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: catColor(t.category) }} />
      <button onClick={() => onOpen(t.id)} className="min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-primary">
        <span className={cx("block truncate", emphasize ? "font-semibold" : "font-medium")}>{t.title}</span>
        <span className="text-xs text-muted">
          {fmtTime(t.start_at)} · {t.duration_minutes} min{t.constraint_type === "hard" ? " · documented time" : ""}
          {t.status === "blocked" ? " · on hold" : ""}
        </span>
      </button>
      {t.medication ? (
        <Button size="sm" variant="secondary" onClick={() => onOpen(t.id)}>
          <Pill size={14} /> {t.medication_report?.label ?? "Record"}
        </Button>
      ) : (
        t.category !== "break" && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => run("complete_task", { task_id: t.id }).catch(() => null)}>
            Mark complete
          </Button>
        )
      )}
    </li>
  );
}

/** The proposal's lines without the bookkeeping ("Record that … ended at …" stays, moves read plainly). */
function friendlySummary(p: Proposal) {
  return p.summary.length ? p.summary : [p.reason || "Schedule change"];
}

export function ProposalItem({ p, run, busy, onNotice, onOpen }: { p: Proposal; run: Run; busy: boolean; onNotice: (n: Notice | null) => void; onOpen: (id: string) => void }) {
  const source = p.created_by === "caregiver" ? "A caregiver" : p.created_by.startsWith("agent:") ? "Saathi" : "Scheduler";
  // Who asked, with the role the server holds for them on this child, so a display name can't pass for a parent.
  const who = p.requested_by ? `${p.requested_by.name}${p.requested_by.role_label ? ` (${p.requested_by.role_label})` : ""}` : null;
  const byLine =
    who && p.created_by === "caregiver" ? `Requested by ${who}`
    : who && p.created_by.startsWith("agent:") ? `Suggested by Saathi · requested by ${who}`
    : `Suggested by ${source}`;
  const firstMoved = p.operations.find((o) => o.op === "move" && o.task_id)?.task_id ?? p.operations.find((o) => o.op !== "cancel" && o.task_id)?.task_id;
  const approve = async () => {
    const r = await run("apply_schedule_proposal", { proposal_id: p.id }).catch(() => null);
    if (!r) return;
    const at = appNow().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    onNotice({
      tone: "ok",
      title: `Saved at ${at}. Your schedule now shows:`,
      items: friendlySummary(p),
      ...(firstMoved ? { action: { label: "Show on calendar", run: () => onOpen(firstMoved) } } : {}),
    });
  };
  return (
    <li className="rounded-lg border border-line p-3 text-sm">
      <p className="font-medium">{p.reason || "Schedule change"}</p>
      <p className="text-xs text-muted">{byLine}</p>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
        {p.summary.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ul>
      {p.notes.map((n, i) => (
        <p key={i} className="mt-1 text-xs text-muted">
          {n.message}
        </p>
      ))}
      {[...p.validation.blocking, ...p.validation.warnings].slice(0, 3).map((v, i) => (
        <p key={`v${i}`} className={cx("mt-1 text-xs", v.severity === "error" ? "text-danger" : "text-warn")}>
          {v.message}
        </p>
      ))}
      <div className="mt-2 flex gap-2">
        <Button size="sm" disabled={busy || !p.validation.ok} onClick={approve}>
          Approve
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() =>
            run("reject_schedule_proposal", { proposal_id: p.id })
              .then((r) => r && onNotice({ tone: "info", title: "Turned down. Nothing on the schedule changed." }))
              .catch(() => null)
          }
        >
          Turn down
        </Button>
      </div>
    </li>
  );
}
