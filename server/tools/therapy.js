// Physical therapy tools: prescribed exercises with documented parameters and citations, PT visit
// info, and general YouTube tutorials (clearly separated from the patient-specific instructions).
import { z } from "zod";
import { defineTool } from "./registry.js";
import { registerAgentInstructions } from "../llm/agents.js";
import { badRequest } from "../lib/util.js";
import { exerciseShape, generalPrecautions, getExercise, listExercises, listPlans, ptProviders, ptVisits } from "../care/therapy.js";
import { searchExerciseTutorials } from "../integrations/youtube.js";

const READ = "*";
const TUTORIAL_DISCLAIMER = "General tutorials, not a substitute for the prescribed instructions. Follow the patient's documented exercise instructions and precautions; ask the physical therapist about any difference.";
const NOTE = "record_status conflict = sources disagree (do not rely on it; ask the therapist); needs_review = source not verified.";

defineTool({
  name: "get_prescribed_exercises",
  description: `The patient's prescribed home exercise program: each exercise with sets, reps, hold time, frequency, assistance, equipment, precautions and instructions as documented, the PT plan (therapist, visit frequency, precautions, goals), upcoming PT visits and therapy providers, all with citations. ${NOTE}`,
  input: z.object({}),
  agents: READ,
  ui: true,
  handler: (_, ctx) => {
    const { db, patient } = ctx;
    return {
      exercises: listExercises(db, patient.id),
      plans: listPlans(db, patient.id),
      pt_visits: ptVisits(db, patient.id, { fromDate: ctx.now().date }),
      providers: ptProviders(db, patient.id),
      general_precautions: generalPrecautions(db, patient.id),
      note: NOTE,
    };
  },
});

defineTool({
  name: "get_exercise_instructions",
  description: `Documented instructions for one prescribed exercise (patient-specific instructions, parameters, assistance, equipment, precautions, plan precautions) with citations. ${NOTE}`,
  input: z.object({ exercise_id: z.string().min(1) }),
  agents: READ,
  ui: true,
  handler: (i, ctx) => {
    const { db, patient } = ctx;
    const plans = new Map(listPlans(db, patient.id).map((p) => [p.id, p]));
    const e = exerciseShape(db, patient.id, getExercise(db, patient.id, i.exercise_id), plans);
    return {
      exercise: e,
      plan_precautions: e.plan?.precautions ?? [],
      general_precautions: generalPrecautions(db, patient.id),
      note: `${NOTE} Repeat instructions as documented; do not add exercises, change parameters or judge progress.`,
    };
  },
});

defineTool({
  name: "get_exercise_frequency",
  description: "How often each prescribed exercise is done (sets, reps, hold, times per day, days per week, sessions per week) and the PT visit frequency, as documented.",
  input: z.object({}),
  agents: READ,
  ui: true,
  handler: (_, ctx) => {
    const { db, patient } = ctx;
    return {
      exercises: listExercises(db, patient.id).map((e) => ({
        id: e.id,
        name: e.name,
        sets: e.sets,
        reps: e.reps,
        hold_seconds: e.hold_seconds,
        duration_minutes: e.duration_minutes,
        times_per_day: e.times_per_day,
        days_per_week: e.days_per_week,
        sessions_per_week: e.sessions_per_week,
        frequency_label: e.frequency_label,
        record_status: e.record_status,
        citations: e.citations,
      })),
      plans: listPlans(db, patient.id).map((p) => ({ id: p.id, therapist: p.therapist, visit_frequency: p.visit_frequency, start_date: p.start_date, end_date: p.end_date, citations: p.citations })),
    };
  },
});

defineTool({
  name: "search_exercise_tutorials",
  description: `Search YouTube for general tutorial videos for an exercise (query: "<exercise name> tutorial", top 5, cached 7 days). Only the generic exercise name is sent, never patient information. Results flag channels whose names suggest a healthcare source (heuristic). ${TUTORIAL_DISCLAIMER} Without a YouTube key the results are labeled placeholders.`,
  input: z.object({ exercise_name: z.string().min(2).max(120).optional(), exercise_id: z.string().optional() }),
  agents: READ,
  ui: true,
  handler: async (i, ctx) => {
    const { db, patient } = ctx;
    let name = i.exercise_name;
    if (i.exercise_id) name = getExercise(db, patient.id, i.exercise_id).name;
    if (!name) throw badRequest("Give exercise_name or exercise_id");
    // Never let patient identifiers reach YouTube.
    const blocked = [patient.first_name, patient.last_name, patient.preferred_name, ...String(patient.display_name ?? "").split(/\s+/)].filter(Boolean);
    const r = await searchExerciseTutorials({ db, exerciseName: name, blockedTerms: blocked, fetchImpl: ctx.services?.fetch ?? globalThis.fetch });
    return { ...r, disclaimer: TUTORIAL_DISCLAIMER };
  },
});

registerAgentInstructions(
  "therapy",
  `You are the physical therapy agent. You help the caregiver follow the patient's documented home exercise program.
Hard rules:
- Give the patient-specific instructions first, exactly as documented (sets, reps, hold, frequency, assistance, equipment, precautions), with the document and page.
- Tutorial videos are general information, not a substitute for the prescribed instructions; always say so and keep them separate from the patient's instructions.
- Never add, remove or modify exercises, change sets, reps or frequency, or judge progress. Do not track progress.
- If an exercise causes pain, dizziness, swelling, shortness of breath or a fall, tell the caregiver to stop and contact the physical therapist or clinician; for emergencies call 911.
- Records with record_status conflict are disputed: say so and suggest confirming with the therapist.
- Never send patient information to external services; tutorial searches use the exercise name only.`,
);
