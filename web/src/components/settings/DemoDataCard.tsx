// Demo data: add the demo's synthetic child to this account, or reset it so the account is back at the
// start and the family can fill in their own information. Real children are never touched.
import { useNavigate } from "react-router";
import { FlaskConical, RotateCcw } from "lucide-react";
import { usePopulateDemoData, useResetDemoData, type DemoDataStatus } from "../../lib/demo-data";
import { Button, Card, ErrorNote, Spinner, SyntheticTag } from "../ui";

export const RESET_CONFIRM = "This removes the synthetic demo child and everything in it. Your own children stay.";

export default function DemoDataCard({ status }: { status: DemoDataStatus }) {
  const navigate = useNavigate();
  const populate = usePopulateDemoData();
  const reset = useResetDemoData();
  const child = status.children[0];
  const name = child ? child.preferred_name || child.display_name.split(/\s+/)[0] : null;
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <FlaskConical size={18} aria-hidden /> Demo data
        </span>
      }
    >
      <div className="space-y-3 text-sm">
        {child ? (
          <>
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{child.display_name}</span>
              <SyntheticTag />
            </p>
            <p className="text-muted">
              Synthetic demo data: a fictional child built from the demo family’s documents, with {name}’s records, medications and schedule. Reset it to go back to the start and fill in
              your own information. Your own children stay as they are.
            </p>
            {reset.isError && <ErrorNote error={reset.error} />}
            <Button
              variant="danger"
              disabled={reset.isPending}
              onClick={() => {
                if (!window.confirm(RESET_CONFIRM)) return;
                reset.mutate(undefined, { onSuccess: () => navigate("/profiles", { replace: true }) });
              }}
            >
              <RotateCcw size={16} aria-hidden /> {reset.isPending ? "Resetting…" : "Reset demo data"}
            </Button>
          </>
        ) : (
          <>
            <p className="text-muted">
              Explore Saathi with a fictional child: Timmy Miller, built from the demo family’s documents, with records, medications and a schedule from today. It sits alongside
              your own children, is labelled “Synthetic demo”, and you can reset it here at any time.
            </p>
            {populate.isError && <ErrorNote error={populate.error} />}
            {populate.isPending ? (
              <Spinner label="Setting up synthetic data: reading the documents and building today’s plan…" />
            ) : (
              <Button variant="secondary" onClick={() => populate.mutate(undefined, { onSuccess: () => navigate("/prepare") })}>
                <FlaskConical size={16} aria-hidden /> Use synthetic data
              </Button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
