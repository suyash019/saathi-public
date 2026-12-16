// "For Demonstration Purposes: Use Synthetic Data": fill this account with its own copy of the fictional
// demo child (POST /api/demo-data), or remove it again (DELETE). The server only ever touches the
// signed-in account's own synthetic child; real children are never changed.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, keys, type PatientSummary } from "./api";
import { clearOfflineData } from "./offline";

export type DemoDataStatus = { available: boolean; children: { id: string; display_name: string; preferred_name: string | null }[] };
type Populated = { created: boolean; patient: { id: string; display_name: string }; counts: { documents: number; medications: number; tasks: number } };

export const demoDataKey = ["demo-data"] as const;

export function useDemoDataStatus(enabled = true) {
  return useQuery({ queryKey: demoDataKey, queryFn: () => api<DemoDataStatus>("/api/demo-data"), enabled });
}

/** Build (or reopen) the synthetic child; the server makes it the active child for this session. */
export function usePopulateDemoData() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<Populated>("/api/demo-data", { method: "POST" }),
    onSuccess: async () => {
      sessionStorage.setItem("saathi.autoPicked", "1");
      qc.removeQueries({ queryKey: ["patient"] });
      await Promise.all([qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: keys.patients }), qc.invalidateQueries({ queryKey: demoDataKey })]);
    },
  });
}

/** Remove the synthetic child and everything in it, then refresh who this account looks after. */
export function useResetDemoData() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ removed: number }>("/api/demo-data", { method: "DELETE" }),
    onSuccess: async () => {
      sessionStorage.removeItem("saathi.autoPicked");
      qc.removeQueries({ queryKey: ["patient"] });
      await Promise.all([qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: demoDataKey })]);
      const left = await qc.fetchQuery({ queryKey: keys.patients, queryFn: () => api<{ patients: PatientSummary[] }>("/api/patients"), staleTime: 0 });
      // Nothing real left on this account: drop the device's offline copy of the demo child too.
      if (!left.patients.length) await clearOfflineData().catch(() => undefined);
    },
  });
}
