import { useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useSession } from "../../lib/session";
import { useOfflineState } from "../../lib/offline";
import { openAssistant } from "../assistant/AssistantWidget";
import { Button, cx } from "../ui";
import { type AppNotification, KindIcon, KIND_LABELS } from "./shared";
import { NOTIFICATION_KEYS } from "./shared";
import { bannerQueries, pickBanner } from "./pickBanner";

export default function NudgeBanner() {
  const { activePatient, me } = useSession();
  const { online } = useOfflineState();
  const qc = useQueryClient();
  const patientId = activePatient?.id;
  const list = useQuery({
    queryKey: [...NOTIFICATION_KEYS.all, "nudges", me?.caregiver.id, patientId],
    queryFn: async () => {
      const q = bannerQueries(patientId ?? "");
      const [esc, recent] = await Promise.all([api<{ notifications: AppNotification[] }>(q.escalations), api<{ notifications: AppNotification[] }>(q.recent)]);
      return { notifications: [...esc.notifications, ...recent.notifications] };
    },
    refetchInterval: online ? 30_000 : false,
    enabled: online && Boolean(patientId),
  });
  const markRead = useMutation({
    mutationFn: (id: string) => api(`/api/notifications/${id}/read`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: NOTIFICATION_KEYS.all }),
  });
  const n = pickBanner(list.data?.notifications);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const unavailable = !online || list.isError;
  if (!n) return unavailable ? (
    <p role="status" className="care-reminder mx-auto my-2 rounded-xl bg-amber-50 px-4 py-2 text-sm">
      Reminders are unavailable. Check today’s plan.
    </p>
  ) : null;
  const urgent = n.kind === "escalation" || n.severity === "urgent";
  const warning = n.severity === "warning";
  const expanded = urgent || expandedId === n.id;
  return (
    <section key={n.id} aria-label="Care reminder" role={urgent ? "alert" : "status"}
      className={cx("care-reminder mx-auto my-3 max-h-[34dvh] w-[calc(100%-2rem)] max-w-[760px] shrink-0 overflow-auto rounded-xl border py-1 pl-3 pr-1.5",
        urgent ? "border-danger bg-danger-soft" : warning ? "border-warn bg-amber-50" : "border-line bg-surface")}>
      <div className="flex items-center gap-2">
        <button type="button" className="flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left"
          aria-expanded={expanded} aria-disabled={urgent} onClick={() => !urgent && setExpandedId(expanded ? null : n.id)}>
          <span className={cx("grid size-9 shrink-0 place-items-center rounded-full", urgent || warning ? "bg-white/70" : "bg-mint")}>
            <KindIcon kind={n.kind} severity={urgent ? "urgent" : n.severity} size={19}/>
          </span>
          <span className="min-w-0 flex-1 py-1">
            <span className={cx("block text-xs font-semibold", urgent ? "text-danger" : warning ? "text-warn" : "text-forest")}>{KIND_LABELS[n.kind]}</span>
            <span className="block text-sm font-medium text-ink sm:text-[15px]">{n.title}</span>
          </span>
          {!urgent && <ChevronDown size={18} className={expanded ? "rotate-180" : ""} aria-hidden/>}
        </button>
        <button type="button" className="grid size-11 shrink-0 place-items-center rounded-full text-muted hover:bg-black/5 hover:text-ink"
          aria-label="Dismiss reminder" title="Mark notification as read" disabled={markRead.isPending} onClick={() => markRead.mutate(n.id)}>
          <X size={19} aria-hidden/>
        </button>
      </div>
      {unavailable && <p className="pb-2 text-sm">This reminder may be out of date. Check today’s plan.</p>}
      {expanded && <div className="pb-2 pr-3 sm:pl-12">
        {n.body && <p className="mb-2 text-sm">{n.body}</p>}
        <Button size="sm" variant="secondary" onClick={() => openAssistant(n.kind === "nudge" && /starts at/.test(n.title) ? "Anything I should know?" : `Tell me about: ${n.title}`)}>
          Ask Saathi about this
        </Button>
      </div>}
      {markRead.isError && markRead.variables === n.id && <p role="alert">Couldn’t dismiss this reminder. Please try again.</p>}
    </section>
  );
}
