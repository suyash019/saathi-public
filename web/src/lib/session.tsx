// Signed-in caregiver and the active patient profile (Netflix-style switching).
// Switching patients clears every patient-scoped cache entry so data never leaks across profiles.
import { createContext, useContext, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, keys, type Me, type PatientSummary, ApiError } from "./api";
import { clearOfflineData, keepOnlyPatient } from "./offline";
import { setClockOffset } from "../components/schedule/helpers";
import { careMode, type CareMode } from "./words";

type SessionValue = {
  me: Me | undefined;
  loading: boolean;
  patients: PatientSummary[];
  activePatient: PatientSummary | null;
  switchPatient: (id: string) => Promise<void>;
  logout: () => Promise<void>;
};

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const meQ = useQuery({
    queryKey: keys.me,
    queryFn: () => api<Me>("/api/auth/me"),
    retry: (n, e) => !(e instanceof ApiError && e.status === 401) && n < 2,
  });
  const patientsQ = useQuery({
    queryKey: keys.patients,
    queryFn: () => api<{ patients: PatientSummary[] }>("/api/patients"),
    enabled: !!meQ.data,
  });
  const switchM = useMutation({
    mutationFn: (id: string) => api(`/api/patients/${id}/activate`, { method: "POST" }),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: ["patient"] });
      await qc.invalidateQueries({ queryKey: keys.me });
    },
  });
  setClockOffset(meQ.data?.clock?.offset_ms ?? 0);
  const patients = patientsQ.data?.patients ?? [];
  const activeId = meQ.data?.active_patient_id ?? null;
  const value: SessionValue = {
    me: meQ.data,
    loading: meQ.isLoading || (!!meQ.data && patientsQ.isLoading),
    patients,
    activePatient: patients.find((p) => p.id === activeId) ?? null,
    switchPatient: async (id) => {
      await switchM.mutateAsync(id);
      // Only the active patient's encrypted offline copy is kept on the device.
      await keepOnlyPatient(id).catch(() => undefined);
    },
    logout: async () => {
      await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
      await clearOfflineData().catch(() => undefined);
      qc.clear();
      window.location.href = "/login";
    },
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const v = useContext(SessionContext);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

/** How the shell should look for the active child: parent, or a family member they invited. */
export function useCareMode(): CareMode {
  const { activePatient } = useSession();
  return careMode(activePatient);
}

/** The active patient; pages under the app layout can rely on it being set. */
export function useActivePatient(): PatientSummary {
  const { activePatient } = useSession();
  if (!activePatient) throw new Error("No active patient");
  return activePatient;
}
