// Shapes returned by the find_alternatives / choose_alternative tools (server/tools/family.js).

export type AltCheck = { key: string; label: string; detail: string };

export type Transit = {
  station_id: string;
  station: string;
  source_url: string;
  status: "advisory" | "no-match" | "unavailable";
  mode: "live" | "recorded";
  checked_at: string | null;
  alerts: { id: string; header: string }[];
  message: string;
};

export type AltOption = {
  id: string;
  kind: "venue" | "home" | "rest";
  title: string;
  short_label: string;
  emoji: string;
  description: string;
  access: string | null;
  environment?: string | null;
  station_id?: string | null;
  leave_by: string | null;
  arrive_at: string | null;
  leave_venue_by: string | null;
  home_by: string | null;
  minutes_there: number;
  wait_minutes: number;
  travel: { outward_minutes: number; return_minutes: number; mapped_outward: number; mapped_return: number; last_mile_minutes: number; mode: string; source: { name: string; retrieved: string } } | null;
  checks: AltCheck[];
  confirm: string[];
  source: { title: string; url: string | null; hours_url: string | null; checked_on: string | null };
  fit: { score: number; reasons: string[] };
  transit: Transit | null;
};

export type AltExcluded = { id: string; title: string; short_label: string; check: string; reason: string; source: { title: string; url: string | null; checked_on: string | null } };

export type Basis = { table: string; id: string; quote: string };

export type Alternatives = {
  can_confirm?: boolean;
  /** A parent who approves schedule changes: their pick becomes the plan in one step. */
  can_apply?: boolean;
  escort_unavailable?: boolean;
  person: { name: string };
  replaces: { task_id: string; title: string; start_at: string; end_at: string; status: string } | null;
  window: { date: string; start: string; home_by: string; settle_minutes: number; reason: string | null; commitments: { id: string; title: string; category: string; start_at: string; fixed: boolean }[] };
  from: { landmark_id: string; label: string; last_mile_minutes: number; basis: string } | null;
  needs: {
    step_free: { required: boolean; basis: Basis[] };
    quiet: { preferred: boolean; basis: Basis[] };
    noise_triggers: string[];
    comfort: string[];
  };
  options: AltOption[];
  excluded: AltExcluded[];
  unknowns: string[];
  heads_up: string[];
  mbta: { status: "read" | "unavailable"; mode: "live" | "recorded"; checked_at: string | null; message: string };
  choice_prompt: { short: string; from_profile: { id: string; quote: string }[] };
  child_choices: string[];
};

export type ChooseResult = {
  proposal_id: string;
  proposal: { id: string; status: string; reason: string; summary: string[]; validation: { ok: boolean; requires_caregiver_approval: boolean; blocking: { message: string }[]; warnings: { message: string }[] } };
  option: { id: string; title: string; kind: string };
};
