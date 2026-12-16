// "For Demonstration Purposes: Use Synthetic Data": a quiet bar fixed to the bottom of the first-run
// screen. It fills this account with its own fictional child (Timmy Miller, from the demo's documents),
// shows progress while the documents are read, then opens that child's Today. Removable in Settings.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { FlaskConical, Loader2 } from "lucide-react";
import { usePopulateDemoData } from "../lib/demo-data";

const STEPS = ["Adding the demo family’s documents…", "Reading them and citing each fact…", "Building today’s plan…"];

export default function DemoDataBanner() {
  const populate = usePopulateDemoData();
  const navigate = useNavigate();
  const step = useStep(populate.isPending);
  const start = () => {
    if (populate.isPending) return;
    populate.mutate(undefined, { onSuccess: () => navigate("/prepare", { replace: true }) });
  };
  return (
    <>
      {/* Keeps the end of the page clear of the fixed bar. */}
      <div aria-hidden className="h-16" />
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        <div className="mx-auto flex min-h-14 max-w-3xl flex-col items-center justify-center gap-1 px-3 py-1.5 sm:px-4 text-center" aria-live="polite">
          {populate.isPending ? (
            <p role="status" className="inline-flex items-center gap-2 text-sm text-muted">
              <Loader2 size={16} className="shrink-0 text-primary motion-safe:animate-spin" aria-hidden />
              <span>
                Setting up synthetic data. <span className="text-ink">{STEPS[step]}</span>
              </span>
            </p>
          ) : (
            <>
              <button
                type="button"
                onClick={start}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-[0.8rem] font-medium text-primary sm:gap-2 sm:px-3 sm:text-sm hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-primary"
              >
                <FlaskConical size={15} className="shrink-0" aria-hidden />
                For Demonstration Purposes: Use Synthetic Data
              </button>
              {populate.isError && (
                <p role="alert" className="text-xs text-danger">
                  {populate.error instanceof Error ? populate.error.message : "The demo data could not be set up."} Tap to try again.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

/** Steps through the stages while the server works (documents, facts, plan); stays on the last one. */
function useStep(active: boolean) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!active) {
      setStep(0);
      return;
    }
    const id = window.setInterval(() => setStep((s) => Math.min(s + 1, STEPS.length - 1)), 1400);
    return () => window.clearInterval(id);
  }, [active]);
  return step;
}
