// One message in the assistant conversation: user bubble, or an answer with citations,
// a collapsible tool trace, proposal cards and emergency styling.
import { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, Phone, Volume2, Wrench, XCircle } from "lucide-react";
import { Badge, Button, Citations, cx } from "../ui";
import Markdown from "./Markdown";
import AnswerCardSections, { DraftText } from "./AnswerCardSections";
import { ChoiceCards } from "../adapt";
import type { ChooseResult } from "../adapt";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSession, useCareMode } from "../../lib/session";
import type { AssistantDisplay, Brief, ConversationMessage, Decision, Escalate, Proposal } from "./types";
import { api, callTool, keys, newClientOpId } from "../../lib/api";

export type DecisionAction = (tool: string, taskIds: string[], reason?: string) => Promise<string>;

export function UserBubble({ m }: { m: ConversationMessage }) {
  return (
    <div className="flex justify-end">
      <div className={cx("max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3 py-2 text-sm text-white", m.pending && "opacity-80")}>
        {m.display?.mode === "voice" && <span className="sr-only">Spoken: </span>}
        {m.text}
      </div>
    </div>
  );
}

export function AnswerCard({ m, onDecide, onSpeak, onAction }: { m: ConversationMessage; onDecide: (id: string, approve: boolean) => Promise<void>; onSpeak?: (text: string) => void; onAction?: DecisionAction }) {
  const d = m.display ?? {};
  const emergency = d.emergency && !d.emergency.conditional;
  const credits = d.fallback_reason === "credit_limit" && !d.emergency;
  const phones = emergency ? [...m.text.matchAll(/\[([^\]]+)\]\((tel:[^)]+)\)/g)].slice(0, 2) : [];
  // Once something is chosen on the alternatives board, "Skip today / Someone else covers" is stale.
  const [altChosen, setAltChosen] = useState(() => readChosen(m.id));
  const markChosen = () => {
    setAltChosen(true);
    try {
      localStorage.setItem(`saathi.alt-chosen.${m.id}`, "1");
    } catch {
      /* storage unavailable: hidden for this view only */
    }
  };
  return (
    <div className="flex justify-start">
      <div className={cx("w-full max-w-[95%] rounded-2xl rounded-bl-md border px-3 py-2", emergency ? "border-danger bg-danger-soft" : "border-line bg-surface")}>
        {emergency && (
          <p className="mb-1 flex items-center gap-1.5 text-sm font-semibold text-danger">
            <AlertTriangle size={16} aria-hidden /> Emergency guidance
          </p>
        )}
        {d.notice && !emergency && <p role="status" className="mb-1 text-xs font-medium text-danger">{d.notice}</p>}
        {credits ? (
          <p role="status" className="text-sm font-semibold text-danger">{d.answer}</p>
        ) : d.brief && !emergency ? (
          <BriefView brief={d.proposals?.some(p => p.created_by === "agent:family_schedule") ? { ...d.brief, lines: [] } : d.brief} />
        ) : d.card ? (
          <AnswerCardSections card={d.card} />
        ) : (
          <Markdown text={m.text} />
        )}
        {d.brief?.agenda && d.details && !emergency && (
          <div className="mt-2 text-sm" aria-label="Daily agenda"><Markdown text={d.details} /></div>
        )}
        {d.brief && !emergency && d.card?.draft && (
          <div className="mt-2">
            <DraftText draft={d.card.draft} />
          </div>
        )}
        {(phones.length > 0 || (emergency && d.emergency?.level === "emergency")) && (
          <div className="mt-2 flex flex-wrap gap-2">
            <a href="tel:911" className="inline-flex items-center gap-1.5 rounded-lg bg-danger px-3 py-2 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger">
              <Phone size={15} aria-hidden /> Call 911
            </a>
            {phones.map((p) => (
              <a key={p[2]} href={p[2]} className="inline-flex items-center gap-1.5 rounded-lg border border-danger px-3 py-2 text-sm text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger">
                <Phone size={15} aria-hidden /> {p[1]}
              </a>
            ))}
          </div>
        )}
        {d.escalate && !emergency && <BreakGlass e={d.escalate} refusalId={m.id} />}
        {!d.brief && !d.card && (d.citations?.length ?? 0) > 0 && (
          <div className="mt-2 border-t border-line pt-1.5">
            <span className="mr-1 text-xs text-muted">Sources:</span>
            <Citations items={d.citations} />
          </div>
        )}
        {d.alternatives?.task_id && <AlternativesInline taskId={d.alternatives.task_id} title={d.alternatives.title} optionId={d.alternatives.option_id} byChild={d.alternatives.by_child} escortUnavailable={d.alternatives.escort_unavailable} choices={d.alternatives.choices} chosen={altChosen} onChosen={markChosen} />}
        {d.decision && d.decision.options.length > 0 && onAction && !altChosen && <DecisionButtons decision={d.decision} onAction={onAction} />}
        {(d.proposals?.length ?? 0) > 0 && (
          <div className="mt-2 space-y-2">
            {d.proposals!.map((p) => (
              <ProposalCard key={p.id} p={p} onDecide={onDecide} />
            ))}
          </div>
        )}
        {d.brief && !emergency && !credits && <WhyFold d={d} />}
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {d.emergency && <Badge tone="danger">Safety rule</Badge>}
          {onSpeak && (
            <button type="button" onClick={() => onSpeak(d.brief && !d.brief.agenda && !emergency ? briefPlain(d.brief) : m.text)} className="inline-flex items-center gap-1 rounded px-1 text-xs text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-primary" aria-label="Read this answer aloud">
              <Volume2 size={13} aria-hidden /> Listen
            </button>
          )}
        </div>
        {!(d.brief && !emergency) && (d.tool_trace?.length ?? 0) > 0 && <Trace items={d.tool_trace!} />}
      </div>
    </div>
  );
}

/** The words a brief says aloud: no markdown, no quote marks. */
export function briefPlain(b: Brief): string {
  return [b.lead, ...(b.lines ?? []), b.offer]
    .filter(Boolean)
    .join(" ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Line 1 is the answer; then at most two supporting lines and one offer. */
function BriefView({ brief }: { brief: Brief }) {
  return (
    <div className="space-y-1">
      <div className="text-[0.95rem] font-semibold leading-snug">
        <Markdown text={brief.lead} />
      </div>
      {brief.lines.length > 0 && (
        <div className="space-y-0.5 text-sm">
          {brief.label && <p className="text-xs font-semibold uppercase tracking-wide text-muted">{brief.label}</p>}
          {brief.lines.map((l, i) => (
            <Markdown key={i} text={l} />
          ))}
        </div>
      )}
      {brief.offer && <p className="text-sm font-medium text-primary">{brief.offer}</p>}
    </div>
  );
}

// Use this turn's saved provider, even after the server changes mode or a chat is reopened.
function replySource(d: Partial<AssistantDisplay>) {
  if (d.provider === "apple-local") return "On-device AI";
  if (d.provider === "api" || d.provider === "claude-code") return "Claude-assisted";
  if (d.provider !== "rules") return null;
  if (d.used_fallback && d.fallback_reason === "no_model") return "Offline reply";
  return d.used_fallback ? "Built-in fallback" : "Built-in reply";
}

/** "Why / sources", collapsed: the family's notes with links, the details, and how Saathi checked. */
function WhyFold({ d }: { d: Partial<AssistantDisplay> }) {
  const [open, setOpen] = useState(false);
  const source = d.notice ? null : replySource(d);
  const hasMore = Boolean(d.model || d.card || d.details || (d.citations?.length ?? 0) > 0 || (d.tool_trace?.length ?? 0) > 0);
  if (!hasMore && !source) return null;
  return (
    <div className="mt-2 border-t border-line pt-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        {hasMore && (
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex min-h-8 items-center gap-1 rounded px-1 text-xs font-medium text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-primary">
            <ChevronRight size={13} aria-hidden className={cx("motion-safe:transition-transform", open && "rotate-90")} />
            Why / sources
          </button>
        )}
        {source && <span className="text-xs text-muted">{source}</span>}
      </div>
      {open && (
        <div className="mt-1.5 space-y-2 pl-1 text-sm">
          {d.model && d.provider !== "rules" && <span className="text-xs text-muted">{d.model}</span>}
          {d.card ? <AnswerCardSections card={d.card} folded /> : d.details && !d.brief?.agenda ? <Markdown text={d.details} /> : null}
          {!d.card && (d.citations?.length ?? 0) > 0 && (
            <div>
              <span className="mr-1 text-xs text-muted">Sources:</span>
              <Citations items={d.citations!} />
            </div>
          )}
          {(d.tool_trace?.length ?? 0) > 0 && <Trace items={d.tool_trace!} label="How Saathi checked" />}
        </div>
      )}
    </div>
  );
}

/**
 * Under a medicine, allergy or safety-rule refusal: one tap to call a person. The refusal stays;
 * the phone does the calling. Pressing a button tells the server (audit log and an in-app note to
 * the parents) so the family can see that help was asked for.
 */
function BreakGlass({ e, refusalId }: { e: Escalate; refusalId: string }) {
  const { activePatient } = useSession();
  const [told, setTold] = useState(false);
  const record = (channel: "call" | "911", contact?: string) => {
    if (!activePatient) return;
    api(`/api/patients/${activePatient.id}/assistant/escalations`, { method: "POST", body: { kind: e.kind, channel, contact_name: contact, refusal_id: refusalId } })
      .then(() => setTold(true))
      .catch(() => {});
  };
  const btn = "inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
  return (
    <div className="mt-2 rounded-lg border border-line bg-primary-soft/40 p-2.5">
      {e.reach_note && (
        <p className="text-xs text-muted">
          {e.reach_note.from ? `${e.reach_note.from}, today: ` : ""}“{e.reach_note.text}”{e.reach_note.source ? ` (${e.reach_note.source})` : ""}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {e.contacts.map((c) => {
          const first = c.name.split(/\s+/)[0];
          return (
            <a key={c.tel} href={`tel:${c.tel}`} onClick={() => record("call", c.name)} className={cx(btn, "border-primary bg-surface text-primary")}>
              <Phone size={15} aria-hidden /> Call {first}{c.relationship ? ` (${c.relationship})` : ""}
            </a>
          );
        })}
        {e.show_911 && (
          <a href="tel:911" onClick={() => record("911")} className={cx(btn, "border-danger bg-danger text-white")}>
            <Phone size={15} aria-hidden /> Call 911
          </a>
        )}
      </div>
      {told && <p className="mt-1.5 text-xs text-muted">The family will see that you reached out.</p>}
    </div>
  );
}

function Trace({ items, label }: { items: { name: string; ok: boolean; summary: string }[]; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex items-center gap-1 rounded text-xs text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-primary">
        <ChevronRight size={13} aria-hidden className={cx("motion-safe:transition-transform", open && "rotate-90")} />
        <Wrench size={12} aria-hidden /> {label ?? `${items.length} step${items.length === 1 ? "" : "s"} checked`}
      </button>
      {open && (
        <ul className="mt-1 space-y-0.5 border-l border-line pl-3 text-xs text-muted">
          {items.map((t, i) => (
            <li key={i} className="flex gap-1.5">
              {t.ok ? <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-ok" aria-label="succeeded" /> : <XCircle size={12} className="mt-0.5 shrink-0 text-danger" aria-label="failed" />}
              <span>
                <code className="text-[11px]">{t.name}</code>: {t.summary}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function opLine(op: unknown): string {
  if (!op || typeof op !== "object") return String(op ?? "");
  const o = op as Record<string, unknown>;
  const kind = String(o.op ?? o.type ?? o.kind ?? "change");
  const when = typeof o.start_at === "string" ? o.start_at.replace("T", " ") : "";
  if (kind === "create" || kind === "add") return `Add ${String(o.title ?? "task")}${when ? ` at ${when}` : ""}`;
  if (kind === "move") return `Move${o.title ? ` ${String(o.title)}` : " task"}${when ? ` to ${when}` : ""}`;
  if (kind === "cancel") return `Cancel ${String(o.title ?? "task")}`;
  return `${kind}${when ? ` ${when}` : ""}`;
}

/** "One decision for you": each option is a single tap. Tools run as the caregiver, through the same
 *  validated tools as the schedule buttons; "Keep it" changes nothing. */
function DecisionButtons({ decision, onAction }: { decision: Decision; onAction: DecisionAction }) {
  const [state, setState] = useState<{ busy?: string; done?: string; error?: string }>({});
  if (state.done)
    return (
      <p role="status" className="mt-2 flex items-center gap-1.5 text-sm font-medium text-ok">
        <CheckCircle2 size={15} aria-hidden /> {state.done}
      </p>
    );
  return (
    <div className="mt-2 rounded-xl border border-accent/40 bg-accent-soft p-2.5 text-sm">
      <p className="font-medium">{decision.question}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {decision.options.map((o) => (
          <Button
            key={o.label}
            size="sm"
            variant={o.tool ? "primary" : "secondary"}
            disabled={Boolean(state.busy)}
            onClick={async () => {
              if (!o.tool) return setState({ done: `${o.label}: nothing changed.` });
              setState({ busy: o.label });
              try {
                setState({ done: await onAction(o.tool, o.task_ids, o.reason) });
              } catch (e) {
                setState({ error: e instanceof Error ? e.message : "That couldn't be saved. Nothing changed." });
              }
            }}
          >
            {state.busy === o.label ? "Saving…" : o.label}
          </Button>
        ))}
      </div>
      {state.error && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {state.error}
        </p>
      )}
    </div>
  );
}

export function ProposalCard({ p, onDecide }: { p: Proposal; onDecide: (id: string, approve: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const family = useCareMode() === "family";
  const status = p.status;
  const todayDraft = p.created_by === "agent:family_schedule";
  const lines = p.summary?.length ? p.summary : (p.operations ?? []).map(opLine);
  const blocking = p.validation?.blocking ?? [];
  const warnings = p.validation?.warnings ?? [];
  const act = async (approve: boolean) => {
    setBusy(approve ? "approve" : "reject");
    setError(null);
    try {
      await onDecide(p.id, approve);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the proposal.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="rounded-xl border border-primary/30 bg-primary-soft/50 p-2.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">
          Proposed schedule change
          {p.requested_by && <span className="block text-xs font-normal text-muted">Requested by {p.requested_by.name}{p.requested_by.role_label ? ` (${p.requested_by.role_label})` : ""}</span>}
        </span>
        {status !== "pending" && <Badge tone={status === "applied" ? "ok" : "neutral"}>{status === "applied" ? "Approved" : status}</Badge>}
      </div>
      {p.reason && !todayDraft && <p className="mt-0.5 text-xs text-muted">{p.reason}</p>}
      <ul className="mt-1 list-disc pl-5">
        {lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
      {[...blocking, ...warnings].length > 0 && (
        <ul className="mt-1 space-y-0.5 text-xs text-warn">
          {[...blocking, ...warnings].map((w, i) => (
            <li key={i} className="flex gap-1">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
              <span>{typeof w === "string" ? w : w.message ?? JSON.stringify(w)}</span>
            </li>
          ))}
        </ul>
      )}
      {status === "pending" && family && <p>Waiting for parent review</p>}
      {status === "pending" && !family && (
        <div className="mt-2 flex gap-2">
          <Button size="sm" onClick={() => act(true)} disabled={!!busy || blocking.length > 0}>
            {busy === "approve" ? "Approving…" : "Approve"}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => act(false)} disabled={!!busy}>
            {busy === "reject" ? "Rejecting…" : "Reject"}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** "Ruth can't come": the checked alternatives, with a full-screen picture choice for the child. */
function readChosen(id: string): boolean {
  try {
    return localStorage.getItem(`saathi.alt-chosen.${id}`) === "1";
  } catch {
    return false;
  }
}

type PictureChoice = NonNullable<NonNullable<AssistantDisplay["alternatives"]>["choices"]>[number];

function AlternativesInline({ taskId, title, optionId, byChild, escortUnavailable, choices, chosen, onChosen }: { taskId: string; title: string; optionId?: string; byChild?: boolean; escortUnavailable?: boolean; choices?: PictureChoice[]; chosen?: boolean; onChosen?: () => void }) {
  const { activePatient } = useSession();
  const [open, setOpen] = useState(Boolean(optionId));
  if (!activePatient) return null;
  return open ? (
    <ChoiceCards pid={activePatient.id} taskId={taskId} focusOption={optionId} byChild={byChild} escortUnavailable={escortUnavailable} reason={`${title} fell through`} className="mt-3" onClose={() => setOpen(false)} onProposed={() => onChosen?.()} />
  ) : (
    <div className="mt-3 space-y-2">
      {choices && choices.length === 2 && <PictureChoices pid={activePatient.id} taskId={taskId} title={title} choices={choices} chosen={chosen} onChosen={onChosen} />}
      <Button variant={choices?.length === 2 ? "secondary" : undefined} onClick={() => setOpen(true)}>{choices?.length === 2 ? "See every option" : "Show the choices"}</Button>
    </div>
  );
}

/**
 * Two big picture cards the child can point at. A tap is the child's choice: the server re-checks the
 * option, then a parent (or a helper with a saved grant) gets the plan updated at once; anyone else
 * sends it to a parent to approve. Nothing changes on the client's say-so.
 */
function PictureChoices({ pid, taskId, title, choices, chosen, onChosen }: { pid: string; taskId: string; title: string; choices: PictureChoice[]; chosen?: boolean; onChosen?: () => void }) {
  const qc = useQueryClient();
  // A tap records what the child pointed at; the adult confirms once before anything is saved.
  const [picked, setPicked] = useState<PictureChoice | null | undefined>(undefined);
  const save = useMutation({
    mutationFn: (c: PictureChoice) =>
      callTool<ChooseResult>(pid, "choose_alternative", { task_id: taskId, option_id: c.id, chosen_by: "person", confirm_change: true, reason: `${title} fell through` }, { clientOpId: newClientOpId() })
        .catch((e) => (c.kind === "venue" ? Promise.reject(e)
          // Without a saved grant the change goes to a parent instead.
          : callTool<ChooseResult>(pid, "choose_alternative", { task_id: taskId, option_id: c.id, chosen_by: "person", reason: `${title} fell through` }, { clientOpId: newClientOpId() }))),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.patient(pid) });
      onChosen?.();
    },
  });
  if (save.data) {
    const applied = save.data.proposal.status === "applied";
    return (
      <p role="status" className="flex items-center gap-2 rounded-lg bg-ok-soft px-3 py-2 text-sm">
        <span aria-hidden className="text-2xl">{picked?.emoji}</span>
        <span>{applied ? `Plan updated: ${save.data.option.title} instead of ${title}.` : `${save.data.option.title} was sent to a parent to approve. The plan stays the same until then.`}</span>
      </p>
    );
  }
  if (picked === null) return <p role="status" className="text-sm">Neither picked. The plan is unchanged.</p>;
  if (picked) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-3 text-sm">
        <span aria-hidden className="text-3xl">{picked.emoji}</span>
        <span className="font-medium">Picked: {picked.label} instead of {title}.</span>
        <Button disabled={save.isPending || chosen} onClick={() => save.mutate(picked)}>Update the plan</Button>
        <Button variant="secondary" disabled={save.isPending} onClick={() => setPicked(undefined)}>Change</Button>
        {save.error && <p role="alert" className="w-full text-danger">{save.error instanceof Error ? save.error.message : "That choice couldn’t be saved. Please try again."}</p>}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Picture choices" className="grid grid-cols-2 gap-3">
      {choices.map((c) => (
        <button key={c.id} type="button" disabled={chosen} onClick={() => setPicked(c)}
          className="flex flex-col items-center justify-center gap-2 rounded-2xl border-4 border-line bg-surface p-4 shadow-sm transition hover:border-primary focus-visible:border-primary disabled:opacity-60 motion-reduce:transition-none">
          <span aria-hidden className="text-6xl leading-none">{c.emoji}</span>
          <span className="text-lg font-semibold">{c.label}</span>
        </button>
      ))}
      <button type="button" disabled={chosen} onClick={() => setPicked(null)} className="col-span-2 rounded-xl border-2 border-line bg-surface p-2 font-semibold hover:border-primary">
        Neither
      </button>
    </div>
  );
}
