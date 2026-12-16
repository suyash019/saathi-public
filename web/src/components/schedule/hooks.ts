// Data hooks for the schedule. Every key starts with keys.patient(pid, 'schedule', ...) so switching
// patients never shows another patient's schedule.
import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { callTool, keys, newClientOpId, ApiError } from "../../lib/api";
import type { ScheduleView, Notice } from "./types";
import { appNow, errorItems } from "./helpers";

export function useAppClock() {
  const [clock, setClock] = useState(appNow);
  useEffect(() => {
    const id = window.setInterval(() => setClock(appNow()), 30_000);
    return () => clearInterval(id);
  }, []);
  return clock;
}

/** How often a visible schedule (Today checklist, child Schedule tab, calendar) refetches. */
export const SCHEDULE_REFRESH_MS = 15_000;

/**
 * A schedule range. Refetches every SCHEDULE_REFRESH_MS while the browser tab is visible (paused when it
 * is hidden) and on window focus, so check-offs by other family members show up quickly.
 */
export function useScheduleRange(pid: string, start: string | null, end: string | null) {
  return useQuery({
    queryKey: keys.patient(pid, "schedule", "range", start, end),
    queryFn: () => callTool<ScheduleView>(pid, "get_schedule", { start_date: start, end_date: end }),
    enabled: Boolean(start && end),
    placeholderData: (prev) => prev,
    staleTime: SCHEDULE_REFRESH_MS - 1_000,
    refetchInterval: SCHEDULE_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
}

/** Only an eligible overlap gets a second submission. Other conflicts stay blocked. */
export async function withOverlapConfirmation<T>(save: (confirmation: { confirm_overlap?: true }) => Promise<T>) {
  try {
    return await save({});
  } catch (e) {
    if (!(e instanceof ApiError && e.code === "overlap_confirm")) throw e;
    if (!window.confirm(e.message)) return null;
    return save({ confirm_overlap: true });
  }
}

/** Call a schedule tool; refresh schedule data afterwards; report errors (with violations) as a notice. */
export function useScheduleAction(pid: string, onNotice: (n: Notice | null) => void) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: ({ name, input }: { name: string; input: Record<string, unknown> }) => callTool<any>(pid, name, input, { clientOpId: newClientOpId() }),
    onSettled: async (_d, _e, vars) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.patient(pid, "schedule") }),
        qc.invalidateQueries({ queryKey: ["notifications", "nudges"] }),
      ]);
      if (vars.name === "record_medication_status") await qc.invalidateQueries({ queryKey: keys.patient(pid, "medications") });
    },
  });
  const run = useCallback(
    async <T = any,>(name: string, input: Record<string, unknown>, opts: { quiet?: boolean } = {}): Promise<T | null> => {
      try {
        try {
          return await withOverlapConfirmation<T>(confirmation => m.mutateAsync({ name, input: { ...input, ...confirmation } }));
        } catch (e) {
          if (e instanceof ApiError && e.code === "not_yet" && /done early/.test(e.message) && window.confirm(`${e.message.replace(/ If it really.*$/, "")}\n\nMark it done early anyway?`))
            return (await m.mutateAsync({ name, input: { ...input, early: true } })) as T;
          throw e;
        }
      } catch (e) {
        if (!opts.quiet) {
          const items = errorItems(e);
          onNotice({
            tone: "danger",
            title: e instanceof ApiError ? e.message : "That change could not be saved. Please check and try again.",
            items: items.length ? items : undefined,
          });
        }
        throw e;
      }
    },
    [m, onNotice],
  );
  return { run, pending: m.isPending };
}
