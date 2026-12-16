// Settings: caregiver profile, notifications, offline use, demo data (use or reset the synthetic child),
// and integration status (live vs mock, with setup hints).
import { useEffect } from "react";
import { useLocation } from "react-router";
import { PageHeader } from "../components/ui";
import ProfileCard from "../components/settings/ProfileCard";
import NotificationPrefsCard from "../components/settings/NotificationPrefsCard";
import OfflineCard from "../components/settings/OfflineCard";
import IntegrationsCard from "../components/settings/IntegrationsCard";
import DemoDataCard from "../components/settings/DemoDataCard";
import { useDemoDataStatus } from "../lib/demo-data";

const SECTIONS = [
  { id: "profile", label: "Profile" },
  { id: "notifications", label: "Notifications" },
  { id: "offline", label: "Offline" },
  { id: "demo-data", label: "Demo data" },
  { id: "integrations", label: "Integrations" },
];

export default function SettingsPage() {
  const location = useLocation();
  // Shared demo logins already show the demo family; the server offers them no copy of their own.
  const demo = useDemoDataStatus();
  const sections = SECTIONS.filter((s) => s.id !== "demo-data" || demo.data?.available);
  useEffect(() => {
    const id = location.hash.slice(1);
    if (id) window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "start" }), 100);
  }, [location.hash]);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader title="Settings" subtitle="Your profile, reminders, offline use and connected services." />
      <nav aria-label="Settings sections" className="flex flex-wrap gap-2">
        {sections.map((s) => (
          <a key={s.id} href={`#${s.id}`} className="rounded-full border border-line bg-surface px-3 py-1 text-sm hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-primary">
            {s.label}
          </a>
        ))}
      </nav>
      <section id="profile" className="scroll-mt-4">
        <ProfileCard />
      </section>
      <section id="notifications" className="scroll-mt-4">
        <NotificationPrefsCard />
      </section>
      <section className="scroll-mt-4">
        <OfflineCard />
      </section>
      {demo.data?.available && (
        <section id="demo-data" className="scroll-mt-4">
          <DemoDataCard status={demo.data} />
        </section>
      )}
      <section id="integrations" className="scroll-mt-4">
        <IntegrationsCard />
      </section>
    </div>
  );
}
