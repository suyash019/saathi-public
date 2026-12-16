// "Notes & update" for the family member covering the afternoon: write what happened in your own
// words (typed or spoken), see today's notes, and copy the update for the family.
import { useActivePatient } from "../lib/session";
import { has } from "../lib/family";
import { firstName } from "../lib/words";
import LogComposer from "../components/logs/LogComposer";
import LogList from "../components/logs/LogList";
import { FamilyUpdate } from "../components/schedule/ShiftCard";
import { zonedNow } from "../components/schedule/helpers";
import { useAppClock } from "../components/schedule/hooks";
import { Suggestions } from "./ParentPages";

export default function FamilyNotesPage() {
  const patient = useActivePatient();
  const name = firstName(patient);
  const today = zonedNow(patient.timezone, useAppClock()).date;
  return (
    <div className="parent-day cc-shared">
      <header>
        <h1 className="text-[1.85rem] leading-tight font-semibold tracking-tight sm:text-[2.1rem]">Visit update</h1>
        <p className="mt-1 text-[1rem] text-muted">Write what happened with {name}, in your own words. Each note is kept exactly as written.</p>
      </header>
      {has(patient, "notes.write") && <LogComposer patientId={patient.id} name={name} />}
      {has(patient, "notes.write") && <Suggestions pid={patient.id} name={name} />}
      {has(patient, "schedule.read") && <section aria-label="Update for the family" className="rounded-2xl border border-line bg-surface p-4 sm:p-5">
        <h2 className="text-[1.15rem] font-semibold">Update for the family</h2>
        <p className="mt-0.5 mb-3 text-[0.95rem] text-muted">Built from what you marked done and wrote today. Nothing is added or guessed.</p>
        <FamilyUpdate pid={patient.id} date={today} initiallyOpen/>
      </section>}
      <details><summary>Earlier notes</summary><LogList patientId={patient.id} /></details>
    </div>
  );
}
