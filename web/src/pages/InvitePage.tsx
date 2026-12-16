// /invite/:token: the page a QR code opens. Shows who invited you to look after whom and in what role;
// sign in (Google, or email) and accept to land on the child's profile.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { HeartHandshake } from "lucide-react";
import FamilyShell from "../components/family/FamilyShell";
import GoogleButton from "../components/family/GoogleButton";
import { Button, ErrorNote, Spinner } from "../components/ui";
import { api, keys } from "../lib/api";
import { familyKeys, untilLabel, type InvitePreview } from "../lib/family";
import { useSession } from "../lib/session";

const ENDED: Record<string, string> = {
  expired: "This QR code has expired.",
  revoked: "This QR code was cancelled.",
  used: "This QR code has already been used.",
};

export default function InvitePage() {
  const { token = "" } = useParams();
  const { me, loading } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const preview = useQuery({ queryKey: ["invite", token], queryFn: () => api<InvitePreview>(`/api/invites/${encodeURIComponent(token)}`), retry: false });
  const accept = useMutation({
    mutationFn: () => api<{ redirect: string }>(`/api/invites/${encodeURIComponent(token)}/accept`, { method: "POST" }),
    onSuccess: async (r) => {
      qc.removeQueries({ queryKey: ["patient"] });
      await Promise.all([qc.invalidateQueries({ queryKey: keys.patients }), qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: familyKeys.children })]);
      navigate(r.redirect.startsWith("/children/") ? r.redirect : "/children", { replace: true });
    },
  });
  const here = `/invite/${token}`;
  const p = preview.data;
  return (
    <FamilyShell>
      <div className="mx-auto max-w-md">
        {preview.isLoading || loading ? (
          <Spinner label="Opening the invite" />
        ) : preview.isError ? (
          <Ended text="This invite link isn't valid." />
        ) : p && p.status !== "active" ? (
          <Ended text={ENDED[p.status]} />
        ) : p && p.status === "active" ? (
          <div className="rounded-2xl border border-line bg-surface p-5 shadow-sm sm:p-6">
            <span aria-hidden className="grid h-12 w-12 place-items-center rounded-full bg-primary-soft text-primary">
              <HeartHandshake size={24} />
            </span>
            <h1 className="mt-4 text-2xl font-semibold tracking-tight">
              {p.inviter_first_name} invited you to look after {p.child_first_name}
            </h1>
            <p className="mt-2 text-muted">
              as <strong className="font-medium text-ink">{p.relationship && p.relationship !== p.role_label ? `${p.relationship} (${p.role_label})` : p.role_label}</strong>
              {p.access_hours ? `, for ${p.access_hours} hours after you accept` : ""}.
            </p>
            <p className="mt-4 text-sm font-medium">You'll be able to</p>
            <ul className="mt-1 ml-5 list-disc space-y-0.5 text-sm text-muted">
              {p.can.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <p className="mt-4 text-xs text-muted">This code works once and expires {untilLabel(p.expires_at)}.</p>
            <div className="mt-5 space-y-3">
              {me ? (
                <>
                  <Button className="w-full" disabled={accept.isPending} onClick={() => accept.mutate()}>
                    {accept.isPending ? "Joining…" : `Accept and open ${p.child_first_name}’s profile`}
                  </Button>
                  <p className="text-center text-xs text-muted">Signed in as {me.caregiver.email}</p>
                </>
              ) : (
                <>
                  <GoogleButton returnTo={here} />
                  <Link
                    to={`/login?returnTo=${encodeURIComponent(here)}`}
                    className="flex min-h-11 items-center justify-center rounded-full text-sm font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    Sign in with email instead
                  </Link>
                </>
              )}
              {accept.isError && <ErrorNote error={accept.error} />}
            </div>
          </div>
        ) : null}
      </div>
    </FamilyShell>
  );
}

function Ended({ text }: { text: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-6 text-center">
      <h1 className="text-xl font-semibold">{text}</h1>
      <p className="mt-2 text-muted">Ask the parent for a new QR code.</p>
    </div>
  );
}
