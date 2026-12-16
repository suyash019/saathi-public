// Online/offline indicator in the top bar: last synced time for the active patient, queued
// offline actions, conflict notices, and a "sync now" button. It also drives offline syncing:
// prefetch the active patient's encrypted bundle and replay the queue when the connection returns.
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CloudOff, CloudUpload, RefreshCw, ShieldCheck, Wifi, X } from "lucide-react";
import { useSession } from "../../lib/session";
import { dismissNotice, startOfflineSync, syncNow, useOfflineState } from "../../lib/offline";
import { Button, cx } from "../ui";
import { timeAgo } from "../notifications/shared";

export default function OfflineStatus() {
  const { activePatient } = useSession();
  const s = useOfflineState();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const patientId = activePatient?.id ?? null;

  useEffect(() => {
    if (!patientId) return;
    return startOfflineSync(patientId, () => qc.invalidateQueries({ queryKey: ["patient", patientId, "offline-cache"] }));
  }, [patientId, qc]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!patientId) return null;
  const last = s.lastSynced[patientId];
  const queued = s.queue.length;
  const conflicts = s.notices.filter((n) => n.kind === "conflict" || n.kind === "failed" || n.kind === "lost").length;
  const label = !s.online ? "Offline" : s.syncing ? "Syncing" : queued ? `${queued} to send` : last ? `Saved ${timeAgo(last)}` : "Online";
  const Icon = !s.online ? CloudOff : queued ? CloudUpload : Wifi;

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Connection: ${label}${conflicts ? `, ${conflicts} item${conflicts === 1 ? "" : "s"} need attention` : ""}`}
        className={cx(
          "relative flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary",
          !s.online ? "text-warn" : queued ? "text-accent" : "text-muted",
        )}
      >
        <Icon size={18} aria-hidden className={cx(s.syncing && "motion-safe:animate-pulse")} />
        <span className="hidden sm:inline">{label}</span>
        {conflicts > 0 && <span aria-hidden className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-danger" />}
      </button>
      {open && (
        <div role="dialog" aria-label="Offline status" className="absolute right-0 z-50 mt-1 w-[min(92vw,22rem)] rounded-xl border border-line bg-surface p-3 text-sm shadow-lg">
          <p className="flex items-center gap-2 font-semibold">
            {s.online ? <Wifi size={16} className="text-ok" aria-hidden /> : <CloudOff size={16} className="text-warn" aria-hidden />}
            {s.online ? "Online" : "Offline: showing saved data"}
          </p>
          <dl className="mt-2 space-y-1 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-muted">Offline copy saved</dt>
              <dd>{last ? `${new Date(last).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : "not yet"}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted">Changes waiting to send</dt>
              <dd>{queued}</dd>
            </div>
          </dl>
          {queued > 0 && (
            <ul className="mt-2 space-y-1 rounded-lg bg-canvas p-2 text-xs">
              {s.queue.slice(0, 6).map((a) => (
                <li key={a.clientOpId}>
                  {a.label} <span className="text-muted">({timeAgo(a.queuedAt)})</span>
                </li>
              ))}
              {queued > 6 && <li className="text-muted">…and {queued - 6} more</li>}
            </ul>
          )}
          {s.notices.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {s.notices.map((n) => (
                <li key={n.id} className={cx("flex items-start gap-2 rounded-lg p-2 text-xs", n.kind === "sent" ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn")}>
                  <span className="flex-1">{n.message}</span>
                  <button onClick={() => dismissNotice(n.id)} aria-label="Dismiss" className="rounded p-0.5 hover:bg-surface/60">
                    <X size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {s.error && <p className="mt-2 text-xs text-danger">Offline copy unavailable, please check: {s.error}</p>}
          <p className="mt-2 flex items-start gap-1.5 text-xs text-muted">
            <ShieldCheck size={14} className="mt-0.5 shrink-0" aria-hidden />
            The offline copy is encrypted on this device and becomes unreadable after you sign out.
          </p>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <Link to="/settings#offline" onClick={() => setOpen(false)} className="text-xs font-medium text-primary hover:underline">
              Offline settings
            </Link>
            <Button
              size="sm"
              variant="secondary"
              disabled={!s.online || busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await syncNow(patientId);
                  await qc.invalidateQueries({ queryKey: ["patient", patientId] });
                } catch {
                  /* error shown from state */
                } finally {
                  setBusy(false);
                }
              }}
            >
              <RefreshCw size={14} className={cx(busy && "motion-safe:animate-spin")} /> Sync now
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
