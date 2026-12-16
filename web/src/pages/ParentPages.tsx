// Parent review and suggested profile updates.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lightbulb } from "lucide-react";
import { Button } from "../components/ui";
import { callTool, keys } from "../lib/api";
import { useActivePatient } from "../lib/session";
import { firstName } from "../lib/words";
import LogList from "../components/logs/LogList";
import { FamilyUpdate } from "../components/schedule/ShiftCard";
import { fmtDay, zonedNow } from "../components/schedule/helpers";
import { useAppClock } from "../components/schedule/hooks";

export function ReviewPage() {
  const patient = useActivePatient();
  const name = firstName(patient);
  const today = zonedNow(patient.timezone, useAppClock()).date;
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-[1.85rem] leading-tight font-semibold tracking-tight sm:text-[2.1rem]">How the afternoon went</h1>
        <p className="mt-1 text-[1.05rem] text-muted">
          {name} on {fmtDay(today)}: the current plan, reported outcomes and open questions.
        </p>
      </header>
      <Suggestions pid={patient.id} name={name} />
      <section aria-label="Update" className="rounded-2xl border border-line bg-surface p-4 sm:p-5">
        <FamilyUpdate pid={patient.id} date={today} initiallyOpen />
      </section>
      <LogList patientId={patient.id} />
    </div>
  );
}

type Suggestion = { id: string; kind: string; summary: string; quote: string | null; status: "pending" | "approved" | "rejected"; created_at: string; proposed_by_name: string | null; decided_by_name: string | null };

/** Learn: what the carer noticed becomes a suggestion. Nothing in the profile changes until a parent says yes. */
export function Suggestions({ pid, name }: { pid: string; name: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: keys.patient(pid, "profile-proposals"), queryFn: () => callTool<{ can_decide: boolean; proposals: Suggestion[] }>(pid, "list_profile_proposals", {}) });
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: "approve" | "reject" }) => callTool(pid, "decide_profile_proposal", { proposal_id: v.id, decision: v.decision }, { clientOpId: `decide-${v.id}-${v.decision}` }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.patient(pid, "profile-proposals") });
      qc.invalidateQueries({ queryKey: keys.patient(pid) });
    },
  });
  const items = q.data?.proposals ?? [];
  const pending = items.filter((p) => p.status === "pending");
  const decided = items.filter((p) => p.status !== "pending").slice(0, 3);
  if (!q.isLoading && items.length === 0) return null;
  return (
    <section aria-label="Suggested updates" className="rounded-2xl border border-primary/30 bg-primary-soft/40 p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[1.2rem] font-semibold">
        <Lightbulb size={19} aria-hidden className="text-primary" /> Saathi noticed {pending.length ? `${pending.length} thing${pending.length === 1 ? "" : "s"}` : "nothing new"} to add to {name}’s profile
      </h2>
      <p className="mt-1 text-[0.98rem] text-muted">From the carer’s notes. A parent reviews changes to {name}’s profile. One afternoon isn’t always a lasting preference.</p>
      <ul className="mt-3 space-y-3">
        {pending.map((p) => (
          <li key={p.id} className="rounded-xl border border-line bg-surface p-3 sm:p-4">
            <p className="text-[1.08rem] font-semibold">{p.summary}</p>
            {p.quote && <p className="mt-1 text-[0.98rem] text-muted">“{p.quote}”{p.proposed_by_name ? `: ${p.proposed_by_name}` : ""}</p>}
            {q.data?.can_decide ? (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button disabled={decide.isPending} onClick={() => decide.mutate({ id: p.id, decision: "approve" })}>Add to profile</Button>
                <Button variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ id: p.id, decision: "reject" })}>Just this once</Button>
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted">Waiting for a parent to review.</p>
            )}
          </li>
        ))}
        {decided.map((p) => (
          <li key={p.id} className="text-[0.95rem] text-muted">
            {p.status === "approved" ? "Added" : "Kept as a one-off"}: {p.summary}
            {p.decided_by_name ? ` (${p.decided_by_name})` : ""}
          </li>
        ))}
      </ul>
      {decide.isError && <p className="mt-2 text-sm text-danger">{(decide.error as Error).message}</p>}
    </section>
  );
}
