// Notification preferences: quiet hours, reminder lead times, briefing times and per-kind in-app
// switches. Validated again on the server.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { Button, Card, ErrorNote, Spinner } from "../ui";
import { Field, NumberInput, Toggle, inputCls } from "./fields";

export type Prefs = {
  quiet_hours: { enabled: boolean; start: string; end: string };
  lead_times: { medication: number; appointment: number; therapy: number };
  overdue_grace_minutes: number;
  briefings: { morning_enabled: boolean; morning_time: string; evening_enabled: boolean; evening_time: string; model_phrasing: boolean };
  kinds: Record<string, { in_app: boolean }>;
};
type PrefsResponse = { preferences: Prefs; kinds: Record<string, string> };

const PREFS_KEY = ["notification-preferences"] as const;

export default function NotificationPrefsCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: PREFS_KEY, queryFn: () => api<PrefsResponse>("/api/notifications/preferences") });
  const [draft, setDraft] = useState<Prefs | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (q.data && !draft) setDraft(q.data.preferences);
  }, [q.data, draft]);

  const save = useMutation({
    mutationFn: (p: Prefs) => api<{ preferences: Prefs }>("/api/notifications/preferences", { method: "PUT", body: p }),
    onSuccess: (r) => {
      qc.setQueryData(PREFS_KEY, (old: PrefsResponse | undefined) => (old ? { ...old, preferences: r.preferences } : old));
      setDraft(r.preferences);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    },
  });

  if (q.isLoading || !draft) return <Card title="Notifications">{q.isError ? <ErrorNote error={q.error} /> : <Spinner label="Loading" />}</Card>;
  const set = (patch: Partial<Prefs>) => setDraft({ ...draft, ...patch });
  const dirty = JSON.stringify(draft) !== JSON.stringify(q.data?.preferences);

  return (
    <Card title="Notifications">
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(draft);
        }}
      >
        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">Quiet hours</legend>
          <Toggle
            id="quiet-on"
            checked={draft.quiet_hours.enabled}
            onChange={(v) => set({ quiet_hours: { ...draft.quiet_hours, enabled: v } })}
            label="Hold push notifications and emails during quiet hours"
            hint="Notifications still appear in the app. Held alerts are sent together when quiet hours end."
          />
          <div className="flex flex-wrap gap-4">
            <Field id="quiet-start" label="From">
              <input id="quiet-start" type="time" value={draft.quiet_hours.start} onChange={(e) => set({ quiet_hours: { ...draft.quiet_hours, start: e.target.value } })} className={inputCls} disabled={!draft.quiet_hours.enabled} />
            </Field>
            <Field id="quiet-end" label="Until">
              <input id="quiet-end" type="time" value={draft.quiet_hours.end} onChange={(e) => set({ quiet_hours: { ...draft.quiet_hours, end: e.target.value } })} className={inputCls} disabled={!draft.quiet_hours.enabled} />
            </Field>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">Reminders</legend>
          <div className="flex flex-wrap gap-4">
            <Field id="lead-med" label="Medication reminder" hint="0 = off">
              <NumberInput id="lead-med" value={draft.lead_times.medication} min={0} max={240} onChange={(v) => set({ lead_times: { ...draft.lead_times, medication: v } })} suffix="min before" />
            </Field>
            <Field id="lead-appt" label="Appointment reminder" hint="0 = off">
              <NumberInput id="lead-appt" value={draft.lead_times.appointment} min={0} max={1440} onChange={(v) => set({ lead_times: { ...draft.lead_times, appointment: v } })} suffix="min before" />
            </Field>
            <Field id="lead-pt" label="Therapy reminder" hint="0 = off">
              <NumberInput id="lead-pt" value={draft.lead_times.therapy} min={0} max={240} onChange={(v) => set({ lead_times: { ...draft.lead_times, therapy: v } })} suffix="min before" />
            </Field>
            <Field id="grace" label="Flag tasks with no status after" hint="Never suggests giving a missed dose.">
              <NumberInput id="grace" value={draft.overdue_grace_minutes} min={5} max={240} onChange={(v) => set({ overdue_grace_minutes: v })} suffix="min" />
            </Field>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold">Daily briefings</legend>
          <div className="flex flex-wrap items-end gap-6">
            <div className="space-y-2">
              <Toggle id="brief-am" checked={draft.briefings.morning_enabled} onChange={(v) => set({ briefings: { ...draft.briefings, morning_enabled: v } })} label="Morning briefing" />
              <input aria-label="Morning briefing time" type="time" value={draft.briefings.morning_time} onChange={(e) => set({ briefings: { ...draft.briefings, morning_time: e.target.value } })} className={inputCls} />
            </div>
            <div className="space-y-2">
              <Toggle id="brief-pm" checked={draft.briefings.evening_enabled} onChange={(v) => set({ briefings: { ...draft.briefings, evening_enabled: v } })} label="End-of-day summary" />
              <input aria-label="End-of-day summary time" type="time" value={draft.briefings.evening_time} onChange={(e) => set({ briefings: { ...draft.briefings, evening_time: e.target.value } })} className={inputCls} />
            </div>
          </div>
          <Toggle
            id="brief-ai"
            checked={draft.briefings.model_phrasing}
            onChange={(v) => set({ briefings: { ...draft.briefings, model_phrasing: v } })}
            label="Let Claude phrase briefings more concisely"
            hint="Content always comes from the schedule; phrasing that adds a time not in the schedule is discarded. Uses the configured model twice a day."
          />
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-semibold">What to notify</legend>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[22rem] text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="py-1 font-medium">Kind</th>
                  <th className="w-20 py-1 text-center font-medium">In app</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {Object.entries(q.data?.kinds ?? {}).map(([k, label]) => {
                  const v = draft.kinds[k] ?? { in_app: true };
                  const setKind = (patch: Partial<{ in_app: boolean }>) => set({ kinds: { ...draft.kinds, [k]: { ...v, ...patch } } });
                  return (
                    <tr key={k}>
                      <td className="py-1.5">{label}</td>
                      <td className="text-center">
                        <input type="checkbox" aria-label={`${label}: in app`} checked={v.in_app} onChange={(e) => setKind({ in_app: e.target.checked })} className="h-4 w-4 accent-[var(--color-primary)]" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </fieldset>

        {save.isError && <ErrorNote error={save.error} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!dirty || save.isPending}>
            {save.isPending ? "Saving" : "Save notification settings"}
          </Button>
          {dirty && (
            <Button type="button" variant="ghost" onClick={() => setDraft(q.data?.preferences ?? null)}>
              Undo changes
            </Button>
          )}
          {saved && (
            <span role="status" className="text-sm text-ok">
              Saved
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}
