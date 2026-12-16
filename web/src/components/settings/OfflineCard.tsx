// Offline cache controls: what is saved, when, queued changes, and how to clear it.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CloudDownload, LogOut, ShieldCheck, Trash2 } from "lucide-react";
import { useActivePatient, useSession } from "../../lib/session";
import { clearOfflineData, replayQueue, syncNow, useOfflineState } from "../../lib/offline";
import { Button, Card, ErrorNote } from "../ui";

export default function OfflineCard() {
  const patient = useActivePatient();
  const { logout } = useSession();
  const s = useOfflineState();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const last = s.lastSynced[patient.id];

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      title={
        <span id="offline" className="flex items-center gap-2">
          <CloudDownload size={18} aria-hidden /> Offline use
        </span>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="text-muted">
          While you are signed in, the app keeps an offline copy of {patient.preferred_name || patient.display_name}'s essentials: today and the next 7 days of the schedule, medications and their documented instructions,
          prescribed exercises, emergency contacts, allergies, diet restrictions, conditions and code status. Task and medication updates you make offline are sent when the connection returns; if the record changed meanwhile, the server's version is kept and you are told.
        </p>
        <p className="flex items-start gap-2 rounded-lg bg-canvas p-2 text-xs text-muted">
          <ShieldCheck size={14} className="mt-0.5 shrink-0" aria-hidden />
          The copy is encrypted in this browser (AES-GCM) with a key that exists only while you are signed in; after sign-out it cannot be read and is deleted next time the app starts. Only the active patient's copy is kept.
        </p>
        <dl className="grid gap-1 sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted">Offline copy saved</dt>
            <dd>{last ? new Date(last).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Not yet"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Changes waiting to send</dt>
            <dd>{s.queue.length}</dd>
          </div>
        </dl>
        {s.error && <p className="text-xs text-danger">Offline copy unavailable, please check: {s.error}</p>}
        {error ? <ErrorNote error={error} /> : null}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={!s.online || busy !== null} onClick={() => run("save", () => syncNow(patient.id))}>
            <CloudDownload size={16} /> {busy === "save" ? "Saving" : "Save offline copy now"}
          </Button>
          <Button
            variant="ghost"
            disabled={busy !== null}
            onClick={() =>
              run("clear", async () => {
                if (s.queue.length && !window.confirm(`${s.queue.length} offline change(s) have not been sent yet and will be lost. Clear anyway?`)) return;
                await clearOfflineData();
                await qc.invalidateQueries({ queryKey: ["patient", patient.id, "offline-cache"] });
              })
            }
          >
            <Trash2 size={16} /> Clear offline data
          </Button>
          <Button
            variant="ghost"
            disabled={busy !== null}
            onClick={() =>
              run("logout", async () => {
                if (s.online) await replayQueue();
                await clearOfflineData();
                await logout();
              })
            }
          >
            <LogOut size={16} /> Sign out and clear offline data
          </Button>
        </div>
      </div>
    </Card>
  );
}
