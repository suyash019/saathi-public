import { Link } from "react-router";
import { InfinityRibbon, useReducedMotion } from "./InfinityRibbon";

export function CompanionMark({ className = "" }: { className?: string }) {
  return <img src="/icon.svg" width="100" height="68" alt="" aria-hidden="true" className={`aspect-[100/68] object-cover ${className}`} />;
}

/** Only show this while the assistant request is pending. Labels come from the live stream. */
export function AssistantProgress({ label }: { label: string }) {
  return (
    <div className="saathi-progress" role="status">
      <InfinityRibbon thinking paused={useReducedMotion()} />
      <span>{label.replace(/(?:\.{3}|…)?$/, "…")}</span>
    </div>
  );
}

export function SaathiLogo({ inHeader = false }: { inHeader?: boolean }) {
  return (
    <span role="img" aria-label="Saathi" className={inHeader ? "saathi-logo saathi-logo-header" : "saathi-logo"}>
      <img src="/icon.svg" width="1000" height="1000" alt="" className="saathi-logo-mark" />
      <img src="/saathi-wordmark.svg" width="800" height="241" alt="" className="saathi-wordmark" />
    </span>
  );
}

export function SaathiHome() {
  const destination = import.meta.env.VITE_FIXTURE_PREVIEW === "true" ? "/login" : "/profiles";
  return <Link to={destination} className="flex items-center text-primary" aria-label="Saathi home" title="Choose a profile">
    <SaathiLogo inHeader />
  </Link>;
}
