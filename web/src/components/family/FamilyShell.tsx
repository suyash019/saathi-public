// A light page frame for the family pages (children list, child profile, invite): logo, a way back to
// the day's view, and sign-out. Phone-first; the babysitter usually arrives here from a QR code.
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowLeft, LogOut } from "lucide-react";
import { SaathiHome } from "../Brand";
import { SyntheticBanner } from "../ui";
import { useSession } from "../../lib/session";

export default function FamilyShell({ children, back }: { children: ReactNode; back?: { to: string; label: string } }) {
  const { me, logout } = useSession();
  return (
    <div className="family-shell flex min-h-full flex-col" data-shell="family">
      <SyntheticBanner />
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-16 max-w-3xl items-center gap-2 px-4">
          {back ? (
            <Link to={back.to} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-primary hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary">
              <ArrowLeft size={18} aria-hidden /> {back.label}
            </Link>
          ) : <SaathiHome />}
          {me && (
            <button type="button" onClick={logout} className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm text-muted hover:bg-canvas focus-visible:outline-2 focus-visible:outline-primary">
              <LogOut size={16} aria-hidden /> <span className="hidden sm:inline">Sign out</span>
              <span className="sr-only sm:hidden">Sign out</span>
            </button>
          )}
        </div>
      </header>
      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-3xl px-4 pt-5 pb-16 sm:pt-7">{children}</div>
      </main>
    </div>
  );
}
