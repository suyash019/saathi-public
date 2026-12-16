// /profiles: where every signed-in person without an active child lands.
//  - No children yet: "Add your child" (name), then an optional first document, then the parent's Today.
//    A bar at the bottom offers the demo's synthetic data instead (components/DemoDataBanner.tsx).
//  - One child: open them straight away.
//  - Several: a simple picker in the family style.
// Whoever adds a child is that child's parent (server: createPatient writes role 'parent').
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import FamilyShell from "../components/family/FamilyShell";
import { Avatar } from "../components/Layout";
import { RecordForm } from "../components/parent/ParentActions";
import music from "../components/parent/child-music.svg";
import { Button, ErrorNote, SyntheticTag } from "../components/ui";
import DemoDataBanner from "../components/DemoDataBanner";
import { api, keys } from "../lib/api";
import { useSession } from "../lib/session";
import { careMode, firstName } from "../lib/words";
import "../components/parent/parent.css";
import "../components/parent/circle.css";

export default function WelcomePage() {
  const { patients, switchPatient, me } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const adding = params.get("add") === "1";
  const search = useLocation().state?.calendarSearch;
  const destination = typeof search === "string" && (!search || search.startsWith("?")) ? "/calendar" + search : "/";
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);

  // Someone who looks after one child shouldn't have to pick them every time they sign in.
  const auto = useRef(false);
  useEffect(() => {
    if (adding || created || auto.current || patients.length !== 1 || sessionStorage.getItem("saathi.autoPicked") === "1") return;
    auto.current = true;
    sessionStorage.setItem("saathi.autoPicked", "1");
    void switchPatient(patients[0].id).then(() => navigate(destination, { replace: true }));
  }, [adding, created, patients, switchPatient, navigate, destination]);

  const who = me?.caregiver.name.split(" ")[0];
  return (
    <FamilyShell>
      <div className="parent-day">
        {created ? (
          <FirstRecord child={created} onDone={() => navigate("/prepare", { replace: true })} />
        ) : adding || patients.length === 0 ? (
          <>
            <AddChild first={patients.length === 0} who={who} onCreated={setCreated} />
            {patients.length === 0 && <DemoDataBanner />}
          </>
        ) : (
          <>
            <section className="pd-welcome">
              <img src={music} alt="" />
              <div>
                <p className="pd-date">Welcome back{who ? `, ${who}` : ""}</p>
                <h1>Who are we planning for?</h1>
                <p>Each child has their own plan, records and family.</p>
              </div>
            </section>
            <ul className="grid gap-3 sm:grid-cols-2">
              {patients.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={async () => {
                      await switchPatient(p.id);
                      navigate(careMode(p) === "parent" && destination === "/" ? "/prepare" : destination);
                    }}
                    className="pd-card flex w-full items-center gap-3 text-left hover:border-primary"
                  >
                    <Avatar name={p.preferred_name || p.display_name} color={p.avatar_color} size={52} />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-lg font-semibold">{firstName(p)}</span>
                        {p.synthetic_demo && <SyntheticTag />}
                      </span>
                      <span className="text-sm text-muted">{careMode(p) === "parent" ? "Your child" : "You help look after them"}</span>
                    </span>
                    <ChevronRight size={20} aria-hidden className="text-muted" />
                  </button>
                </li>
              ))}
              <li>
                <Link to="/profiles?add=1" className="pd-card flex items-center gap-3 text-muted hover:border-primary">
                  <span className="grid h-[52px] w-[52px] place-items-center rounded-full border-2 border-dashed border-line"><Plus size={22} aria-hidden /></span>
                  <span className="font-semibold text-ink">Add a child</span>
                </Link>
              </li>
            </ul>
            {me?.is_admin && <Link className="pd-link" to="/admin">Open the admin area <ChevronRight size={15} /></Link>}
          </>
        )}
      </div>
    </FamilyShell>
  );
}

function AddChild({ first, who, onCreated }: { first: boolean; who?: string; onCreated: (c: { id: string; name: string }) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [preferred, setPreferred] = useState("");
  const create = useMutation({
    mutationFn: () =>
      api<{ patient: { id: string } }>("/api/patients", {
        method: "POST",
        body: { display_name: name.trim(), ...(preferred.trim() ? { preferred_name: preferred.trim() } : {}) },
      }),
    onSuccess: async (r) => {
      // The server makes the new child active for this session.
      sessionStorage.setItem("saathi.autoPicked", "1");
      qc.removeQueries({ queryKey: ["patient"] });
      await Promise.all([qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: keys.patients })]);
      onCreated({ id: r.patient.id, name: preferred.trim() || name.trim().split(/\s+/)[0] });
    },
  });
  return (
    <>
      <section className="pd-welcome">
        <img src={music} alt="" />
        <div>
          <p className="pd-date">{first ? `Welcome to Saathi${who ? `, ${who}` : ""}` : "Add a child"}</p>
          <h1>Add your child</h1>
          <p>Start with their name. You can add documents next, and invite family and caregivers from the Family page.</p>
        </div>
      </section>
      <section className="pd-card">
        <form
          className="pd-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (name.trim() && !create.isPending) create.mutate();
          }}
        >
          <label>
            Child’s full name
            <input required maxLength={120} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Timmy Miller" />
          </label>
          <label>
            What they like to be called (optional)
            <input maxLength={80} value={preferred} onChange={(e) => setPreferred(e.target.value)} placeholder="e.g. Timmy" />
          </label>
          <p>Use fictional details only: this is a demonstration with synthetic data.</p>
          {create.isError && <ErrorNote error={create.error} />}
          <Button type="submit" disabled={!name.trim() || create.isPending}>
            {create.isPending ? "Adding…" : "Add child"}
          </Button>
        </form>
      </section>
    </>
  );
}

function FirstRecord({ child, onDone }: { child: { id: string; name: string }; onDone: () => void }) {
  return (
    <>
      <section className="pd-welcome">
        <img src={music} alt="" />
        <div>
          <p className="pd-date">Optional</p>
          <h1>Add {child.name}’s first record</h1>
          <p>Upload a care plan, school report or doctor’s letter. Saathi reads it, cites it, and builds the plan from it. You can skip this and add records later.</p>
        </div>
      </section>
      <section className="pd-card">
        <RecordForm pid={child.id} name={child.name} kind="Health PDF" onOpen={onDone} />
      </section>
      <button type="button" className="cc-primary" onClick={onDone}>
        Go to {child.name}’s Today <ChevronRight size={16} aria-hidden />
      </button>
    </>
  );
}
