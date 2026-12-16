// /children: every child the signed-in person can access, with their own role for each.
import { Link } from "react-router";
import { ChevronRight } from "lucide-react";
import FamilyShell from "../components/family/FamilyShell";
import { Avatar } from "../components/Layout";
import { Badge, EmptyState, ErrorNote, Spinner } from "../components/ui";
import { ageFromDob, childName, untilLabel, useChildren } from "../lib/family";
import { useSession } from "../lib/session";

export default function ChildrenPage() {
  const q = useChildren();
  const { activePatient } = useSession();
  return (
    <FamilyShell back={activePatient ? { to: "/", label: "Back to today" } : undefined}>
      <h1 className="text-2xl font-semibold tracking-tight">Children you look after</h1>
      <p className="mt-1 text-muted">Each child's family decides what you can see and do.</p>
      <div className="mt-6">
        {q.isLoading ? (
          <Spinner label="Loading" />
        ) : q.isError ? (
          <ErrorNote error={q.error} />
        ) : !q.data?.children.length ? (
          <EmptyState title="No children yet">When a parent shares a QR code or link with you, scan it to join their child's circle.</EmptyState>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {q.data.children.map((c) => {
              const age = ageFromDob(c.dob);
              return (
                <li key={c.id}>
                  <Link
                    to={`/children/${c.id}`}
                    className="flex min-h-20 items-center gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <Avatar name={c.display_name} color={c.avatar_color} size={52} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-lg font-semibold">
                        {childName(c)}
                        {age !== null && <span className="font-normal text-muted">, {age}</span>}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-sm text-muted">
                        {c.me.relationship && <span>{c.me.relationship}</span>}
                        <Badge tone={c.me.role === "parent" ? "primary" : "neutral"}>{c.me.role_label}</Badge>
                        {c.me.access_expires_at && <span>{untilLabel(c.me.access_expires_at)}</span>}
                      </span>
                    </span>
                    <ChevronRight size={20} aria-hidden className="text-muted" />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </FamilyShell>
  );
}
