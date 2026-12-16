# Scheduling architecture

> The scheduler in this MVP is a deliberately simple, deterministic, explainable **baseline**
> (greedy, phase-ordered). It is designed to be replaced by an optimization model (MILP or CP-SAT)
> without touching persistence, tools, validation or the UI. This document states the assumptions,
> the current algorithm, the constraint representation, a precise mathematical formulation of the
> problem, and the exact extension points.

Implementation: `server/scheduling/**`, `server/tools/scheduling.js`,
migration `server/db/migrations/200_scheduling.sql`, UI `web/src/pages/SchedulePage.tsx` and
`web/src/components/schedule/**`, tests `tests/scheduling/**`.

---

## 1. What the scheduler must guarantee (safety rules that shape the design)

The scheduler checks the following constraints before applying changes.

1. **Clinical timing only from documentation.** Medication and treatment times come from documented
   fields (`medication_schedules.time_of_day`, documented meal anchors and offsets, documented
   appointment times, documented exercise times). If timing is not documented, **no task is created**;
   a "timing not documented" warning is shown instead.
2. **Hard tasks never move.** No generator run, overrun handler, proposal or agent moves a hard
   (documented-time) or medication task. Conflicts between hard tasks are reported, never resolved by
   moving them.
3. **No dose advice.** Medication tasks are completed only through `record_medication_status`
   (care module). They are never skipped, carried forward or rescheduled by the schedule, and no text
   implies a missed dose should be taken later.
4. **Disputed records are not acted on.** Medications whose `record_status` is `conflict` or
   `needs_review` produce visible tasks with status `blocked` ("clarify before giving").
5. **Deterministic validation owns every write.** The model (LLM) only translates requests into
   structured operations; `server/scheduling/validate.js` decides what is allowed.

---

## 2. Module map

```
structured records (medications, medication_schedules, pt_exercises, appointments, preferences,
caregiver_availability, document-origin care_requirements)
        │  requirements.js  deriveCareRequirements()      (idempotent upsert, de-duplication, classification)
        ▼
care_requirements  (task templates: recurrence, timing, constraint type/basis, dependencies)
        │  model.js  expandRequirements()  +  availability.js  buildCalendar()
        ▼
SchedulingProblem { tasks (to place), fixed (immovable + other patients' busy time), calendar, notBefore }
        │  engine.js  Scheduler.propose(problem)  ── GreedyBaselineScheduler (replaceable)
        ▼
placements  ──► generate.js  writes tasks (idempotent by (requirement_id, occurrence_key)), cancels
        │                    orphans, attaches appointment-prep warnings, writes the weekly snapshot
        ▼
tasks  ◄── operations.js  update/create/complete/missed/carry-forward/skip, proposals, overruns
        │                  (all simulated + validated with validate.js before writing)
        ▼
views.js  get_schedule view, overdue tasks, daily/weekly summaries   ──► tools/scheduling.js ──► UI / agents
```

| File | Responsibility |
|---|---|
| `categories.js` | Task categories, colors (match `--color-cat-*`), clinical flag, default durations/priorities, default meal times |
| `time.js` | Wall-clock arithmetic in "absolute minutes", interval set operations |
| `model.js` | `Requirement` and `SchedTask` typedefs, row ⇄ object conversion, recurrence expansion, overlap exemptions (`canOverlap`), duration estimation |
| `availability.js` | `caregiver_availability` → calendar (duty, breaks, sleep, off), protected intervals |
| `requirements.js` | `deriveCareRequirements`, `classifyRequirement` (R1–R6), `dedupeDocumentRequirements` (D1–D2), `prepEffects` |
| `engine.js` | `Scheduler` interface, `GreedyBaselineScheduler`, `planOverrunShifts`, `findFreeSlots`, `getScheduler`/`setScheduler` |
| `validate.js` | Pure validation (`validateTasks`, `dependencySatisfied`, `partitionViolations`) |
| `generate.js` | `generateSchedule` orchestration and snapshots |
| `operations.js` | All mutating operations and the authorization model |
| `store.js` | Database access (load requirements/tasks/external busy time/calendar, insert/update) |
| `views.js` | `buildScheduleView`, `findOverdueTasks`, `getScheduleRange`, `buildDailySummary`, `buildWeeklySummary` |
| `index.js` | Public API (contract functions + re-exports) and `validateSchedule` |

Public contract (`docs/architecture/contracts.md`): `deriveCareRequirements({db, patientId})`,
`generateSchedule({db, patientId, caregiverId, startDate, days})`,
`validateSchedule({db, patientId, caregiverId, tasks})`,
`findOverdueTasks({db, patientId, nowLocal, graceMinutes})`, `getScheduleRange({db, patientId, start, end})`.

---

## 3. Assumptions

* **Time.** All times are the patient's local wall clock (`YYYY-MM-DDTHH:MM`). Internally they are
  integer minutes; DST is ignored (every day has 1440 minutes). Placement granularity Δ = 5 minutes.
* **One caregiver per schedule run.** `generateSchedule` schedules one patient for one caregiver.
  Other patients of the same caregiver are **fixed busy time** (sequential, not joint optimization).
* **Attention.** A task with `requires_attention = 1` occupies the caregiver fully. Two attention tasks
  of the same caregiver may not overlap, except: a task and its anchor ("with breakfast"),
  medication reminders of the same patient with each other (one med pass), and a medication reminder
  with a meal of the same patient (documented food instructions are checked separately).
* **Availability.** Duty hours from `caregiver_availability` (`duty`, minus `off`). With no duty rows
  the caregiver is *assumed* on duty 07:00–21:00 and every view says so. Breaks and sleep are
  protected; hard clinical tasks inside them stay and raise a warning.
* **Durations.** Documented when available; otherwise estimated and labelled `estimated`
  (see §8). The caregiver can correct an estimate for one task or for all future occurrences.
* **Meals.** Meal times come from routine preferences. A default meal time (08:00 / 12:30 / 18:00) is
  created only when a medication is documented relative to that meal, and is labelled as a default.
* **Weekly floating tasks.** "Weekly" with no documented day: one occurrence per ISO week; the
  scheduler picks the day.
* **Days of week for exercises.** "N days a week" without documented days is spread evenly
  (Mon/Wed/Fri for 3) and labelled as such.

---

## 4. Constraint representation

### 4.1 Requirement (task template) — `care_requirements`

Core columns (001) plus the 200 migration:

| Field | Meaning |
|---|---|
| `recurrence_json` | `{freq: daily\|weekly\|once\|as_needed, days?, times_per_day?, times?, windows?, spread?, date?, start?, until?}` |
| `fixed_time` | documented clock time (`HH:MM`) |
| `preferred_window_json` | `{start, end, target?}` where the task *should* be (soft) |
| `allowed_window_json` | documented window the task *must* be in (hard) |
| `constraint_type` | `hard` \| `soft` \| `flexible` \| `as_needed` |
| `constraint_basis` | human-readable reason, e.g. "Documented time 08:00, with breakfast" |
| `timing_status` | `documented` \| `preference` \| `derived` \| `default` \| `not_documented` \| `as_needed` |
| `dependencies_json` | anchors, e.g. `{kind:'anchor', requirement_id:<breakfast>, mode:'offset', offset_minutes:-30, tolerance_minutes:5}` |
| `blocked_reason` | tasks are generated `blocked` (disputed record) |
| `derivation_key`, `source_table`, `source_id` | idempotent upsert key and provenance (`medsched:<id>`, `ex:<id>`, `appt:<id>`, `meal:<slot>`, `break:<id>`, …) |
| `priority` | 1 = highest; `requires_attention`, `can_reschedule`, `can_skip` |

Dependency modes (`model.js`): `offset` (start = anchor.start + δ), `within` (during the anchor),
`before` (ends by anchor start; no interval documented), `after` (starts after anchor end).
`tolerance_minutes` is a validation rounding tolerance, **not** a clinical window; the generator uses
zero tolerance.

### 4.2 Task instance — `SchedTask` (`model.js`)

`key, id, requirement_id, occurrence_key, patient_id, caregiver_id, category, title, date, start,
duration, duration_source, fixed_start, target, preferred_window, allowed_window, constraint_type,
constraint_basis, priority, requires_attention, can_reschedule, can_skip, dependencies,
linked_table/linked_id, origin, status, locked, edited, warnings`.

Identity: `(requirement_id, occurrence_key)` is UNIQUE (`'2026-12-01#2'`, weekly floating
`'W2026-11-30#1'`). Stored tasks keep `fixed_start` (documented start) so validation can detect a
moved hard task without consulting requirements.

### 4.3 Hardness comes from documentation, not category

| Source | Constraint |
|---|---|
| Medication with documented clock time | hard, fixed |
| Medication with documented meal anchor (+ offset) | hard, relative (dependency on the meal task) |
| Medication "at bedtime" with a documented bedtime | hard, fixed at bedtime + offset |
| Medication PRN | `as_needed`, never scheduled |
| Medication without documented timing | no tasks, `timing_status = not_documented` |
| Medication `conflict` / `needs_review` | tasks `blocked` ("clarify before giving") |
| Ended (`end_date`) / discontinued | recurrence `until`; future generated tasks cancelled |
| PT exercise, documented clock times | hard |
| PT exercise, "morning/afternoon/evening/bedtime" | soft windows |
| PT exercise, N×/day only | soft, spread across the duty day (`derived`) |
| PT exercise, no frequency | no tasks (`not_documented`) |
| Appointment | hard, one-off; prep instructions shown; prep that affects meals/medications adds warnings to those tasks (nothing is moved or skipped) |
| Meal from routine preference | soft, ±30 min |
| Break from the service agreement | hard; other breaks soft |
| Document-origin task | kept; classified by R1–R6 (below) |

Document-origin classification (`classifyRequirement`, `normalizeSplitRequirements`):
R1 as-needed recurrence → `as_needed`; R2 `hard` without any documented time → clinical: no tasks
(`not_documented`), non-clinical: soft/flexible; R3 `soft` without a time → flexible; R4 `flexible`
with a documented time → soft; R5 missing duration → category default (`estimated`); R6 N rows (one
per documented time) that each say "N times a day" → one occurrence per row.

Document-origin de-duplication (`dedupeDocumentRequirements`): several documents describing the
same item are merged when category and recurrence match and D1 the normalized titles are equal and
the times are equal, or D2 one title is a word-prefix of the other and the times are equal or one is
missing. The most specific row is kept; others are deactivated with a note; citations are merged.

---

## 5. Current algorithm: `GreedyBaselineScheduler` (`engine.js`)

```
propose(problem):
  busy ← index of fixed tasks (completed/locked/edited/past/manual tasks of this patient,
                                active attention tasks of the caregiver's other patients)
  protected ← sleep ∪ breaks (break tasks where they are placed; availability rows otherwise)
  feasible(t, s) ⇔ s ≥ notBefore
                  ∧ [s, s+p_t) ⊆ duty           (except breaks)
                  ∧ (t needs attention ⇒ no overlap with protected time
                                          ∧ ∀ b ∈ busy overlapping: canOverlap(t, b))
  Phase 1  hard tasks with a documented time        place at fixed_start (always; conflicts → validation)
  Phase 2  hard tasks with a documented window      nearest feasible start to window start; else window start
  Phase 3  soft caregiver breaks                    nearest feasible to target in window, widened ±120 min
  Phase 4  anchors of hard dependents (meals)       region ∩ {starts keeping FIXED dependents in relation}
                                                     nearest feasible to target such that every RELATIVE
                                                     dependent's slot is feasible too (2 passes: with and
                                                     without duty/protected checks for the dependents)
  Phase 5  hard relative tasks                      start = anchor.start + documented relation (exact)
  Phase 6  soft tasks                               nearest feasible to target inside preferred window;
                                                     else inside window widened by 120 min (warning);
                                                     else at target (conflict reported)
  Phase 7  flexible tasks                           worst-fit: the largest free attention gap that fits
                                                     (over the day, or the week for floating tasks);
                                                     else start of the largest too-short gap (least overlap)
  return placements, unplaced (with reasons), warnings
```

Ordering and tie-breaking (deterministic; identical input ⇒ identical schedule):
Phase 1 by (fixed_start, priority, key); Phase 2 by (window start, priority, key); Phase 3/4 by
(target, priority, key); Phase 5 by (date, priority, key); Phase 6 by (priority, window width,
target, key) — tighter windows first; Phase 7 by (priority, −duration, key) — longest first.
Candidate starts are scanned outward from the target in Δ steps, earlier first on ties; gaps on ties
by earliest start.

Complexity: O(n · W/Δ · b) where W is the window length and b the busy intervals per day bucket;
a 14-day, ~150-task schedule takes milliseconds.

Generation (`generate.js`): expand requirements → match existing tasks by occurrence → movable =
generated, untouched, future; everything else fixed → `propose` → write inserts/updates in one
transaction → cancel orphans (generated future tasks no longer produced) → attach appointment-prep
warnings → validate the horizon → upsert one `schedule_snapshots` row per ISO week.

---

## 6. Validation (`validate.js`, pure)

| Code | Severity | Meaning |
|---|---|---|
| `attention_overlap` | error | attention tasks of one caregiver overlap; **one violation per cluster** of mutually overlapping tasks (pairs kept in `details.pairs`, `unavoidable` when both are documented-time tasks) |
| `cross_patient_overlap` | error | overlaps another patient's task of the same caregiver (only category/time/patient label are exposed) |
| `hard_time_changed` | error | hard task not at its documented time |
| `outside_allowed_window` / `outside_preferred_window` | error / warning | window violations |
| `outside_duty_hours` | warning | outside duty (or assumed duty) |
| `inside_break` / `inside_sleep` | error, warning for hard clinical tasks | protected caregiver time |
| `dependency_violation` / `dependency_missing` | error / warning | anchored task not in its documented relation / anchor not scheduled |
| `duplicate_occurrence` | error | same requirement and occurrence twice |
| `clinical_unauthorized` | error | clinical task changed without caregiver authorization |
| `blocked_task` | warning | task on hold until a record is clarified |
| `food_instruction` | warning | "empty stomach" medication overlaps a meal |

Blocking rule (`partitionViolations`): a change is refused when an **error** involves a task the
change touches (for overlap clusters: a non-unavoidable pair containing a changed task).
Pre-existing violations are reported, never blocking. Overlaps between two documented-time tasks
never block an unrelated edit (e.g. a duration correction).

---

## 7. Rescheduling, missed tasks, proposals

* **Overrun** (`handle_task_overrun` → `planOverrunShifts`): records `actual_end`; walks later
  same-day soft/flexible tasks in order; keeps each one if still feasible, otherwise moves it forward
  to the first feasible slot (inside its window, else inside duty hours with a note). Hard and
  medication tasks never move; overlaps with them are listed. The result is a **proposal**.
* **Missed** (`mark_task_missed`): ordinary tasks only (medication → `record_medication_status`).
  Nothing is carried forward automatically. `carry_forward_task` (on caregiver request) creates a
  new task in the next free slot for **non-clinical** tasks only.
* **Proposals** (`schedule_proposals`): operations `move | resize | create | cancel` are simulated
  and validated, stored with the validation result and the task versions; applying re-checks versions
  (stale ⇒ `expired`) and re-validates. Agents may apply only proposals they created whose every
  operation is a routine non-clinical move/resize/create with no blocking violation; cancellations
  and anything clinical need the caregiver in the app.
* **Summaries** (`get_schedule_summary`): counts, outstanding/missed/overdue, meals, appointments,
  concerns. Operational only; never written as caregiver logs.

---

## 8. Duration estimation

* Documented duration (exercise, appointment, document text) is used as is.
* PT exercise without one: `sets × reps × (hold + 4 s) + 60 s × (sets − 1) + 2 min`, rounded up to 5,
  minimum 5 (`estimateExerciseDuration`).
* Otherwise a category default (`categories.js`: medication 5, meal 30/45, therapy 20, appointment 60, …).
* Every estimate is labelled `duration_source = 'estimated'`; a caregiver correction is stored as
  `caregiver` on the task and, optionally, on the requirement (future occurrences).
* `tasks.actual_end` and `completed_at` are recorded to support learning durations later.

---

## 9. Mathematical formulation

### 9.1 Sets and indices

* $\mathcal{T} = \{0, 1, \dots, T-1\}$: time slots of length Δ (5 min) over the horizon.
* $C$: caregivers; $P$: patients; $J$: task occurrences to schedule (all patients of the caregivers
  in a joint model; one patient in the current sequential model).
* Partition of $J$: $H$ hard with documented start; $H^w$ hard with documented window;
  $R$ hard relative (anchored); $S$ soft; $F$ flexible; $B \subseteq S \cup H$ caregiver breaks.
* $J^{att} \subseteq J$: attention tasks. $E$: exempt pairs $(i,j)$ that may overlap (anchor pairs,
  med–med and med–meal of the same patient).
* $A \subseteq J \times J$: dependencies $(i \to j)$: task $i$ anchored to task $j$ with mode
  $m_{ij}$ and offset $\delta_{ij}$.
* $X_c$: fixed busy intervals of caregiver $c$ (other patients' tasks in the sequential model,
  completed/locked/edited tasks).

### 9.2 Parameters

* $p_j$: duration in slots. $c_j \in C$: assigned caregiver (fixed today; variable in §9.6).
* $[e_j, l_j]$: allowed window (hard), $[a_j, b_j]$: preferred window, $\tau_j$: preferred start.
* $\sigma_j$: documented start for $j \in H$.
* $U_c(t) \in \{0,1\}$: caregiver $c$ available at $t$ (duty minus off); $\Pi_c(t) \in \{0,1\}$:
  protected (break or sleep).
* $w_j$: priority weight (e.g. $w_j = 2^{5 - \text{priority}_j}$); $\alpha, \beta$: early/late
  deviation weights; $\gamma$: outside-preferred-window penalty; $M_j$: penalty for not scheduling
  a droppable task; $\kappa$: penalty for clinical tasks in protected time.

### 9.3 Time-indexed MILP

Decision variables: $x_{jt} \in \{0,1\}$ (task $j$ starts at slot $t$), $u_j \in \{0,1\}$ (task
$j$ not scheduled; allowed only for $j \in S \cup F$), $d^+_j, d^-_j \ge 0$ (late/early deviation),
$o_j \in \{0,1\}$ (outside preferred window), $\pi_j \ge 0$ (protected-time use of a hard task).
Start time $S_j = \sum_t t\,x_{jt}$.

$$
\min \; \sum_{j \in S \cup F} w_j\left(\alpha d^+_j + \beta d^-_j + \gamma o_j\right) + \sum_{j \in S \cup F} M_j u_j + \kappa \sum_{j \in H \cup R} \pi_j
$$

subject to

1. Assignment: $\sum_{t} x_{jt} + u_j = 1 \;\; \forall j$; $u_j = 0 \;\; \forall j \in H \cup H^w \cup R$.
2. Documented times: $x_{j\sigma_j} = 1 \;\; \forall j \in H$.
3. Hard windows: $x_{jt} = 0$ for $t < e_j$ or $t > l_j - p_j$.
4. Preferred window (soft): $a_j - M(1 - \ldots)$ linearised as
   $S_j \ge a_j - M o_j$, $S_j + p_j \le b_j + M o_j$.
5. Deviation: $d^+_j \ge S_j - \tau_j$, $d^-_j \ge \tau_j - S_j$.
6. Caregiver capacity (attention, non-exempt): for every caregiver $c$ and slot $t$,
   $$\sum_{j \in J^{att}: c_j = c} \;\; \sum_{s = t - p_j + 1}^{t} x_{js} \;\le\; U_c(t)\,(1 - \Pi_c(t)) - X_c(t) + \pi_{(\cdot)}$$
   where $X_c(t) \in \{0,1\}$ is fixed busy time. Exempt pairs $E$ are handled by building
   *aggregate* tasks (a med pass merged with its meal) or by replacing the capacity row with pairwise
   no-overlap constraints for non-exempt pairs: $x_{is} + x_{js'} \le 1$ for overlapping $(s, s')$.
   For hard tasks the protected-time term is relaxed by $\pi_j$ (penalised), reproducing "hard
   clinical tasks in breaks stay and raise a conflict".
7. Duty: $x_{jt} = 0$ if $[t, t + p_j)$ is not inside duty (non-break tasks).
8. Dependencies $(i \to j) \in A$:
   offset: $S_i = S_j + \delta_{ij}$;
   within: $S_j \le S_i \le S_j + p_j - p_i$;
   before: $S_i + p_i \le S_j$;
   after: $S_i \ge S_j + p_j$ (all with $u_j = 0$ whenever $i$ is hard).
9. Recurrence spacing (optional, exercises N×/day): $S_{j_{k+1}} - S_{j_k} \ge g_{\min}$ for consecutive
   occurrences of the same requirement.

Size: $|J| \cdot |\mathcal{T}_j|$ binaries where $\mathcal{T}_j$ is the window of $j$ (≈ 150 tasks ×
≤ 170 slots per day window ⇒ ≈ 25 k binaries per week); tractable with HiGHS/Gurobi in seconds, and
the greedy schedule is a feasible warm start whenever the greedy run reports no conflicts.

### 9.4 CP-SAT interval formulation (sketch)

```
for j in J:
  S_j ∈ [e_j, l_j - p_j] ∩ duty starts        (S_j = σ_j for hard fixed)
  present_j ∈ {0,1}  (1 for hard)
  I_j = OptionalInterval(S_j, p_j, S_j + p_j, present_j)
for caregiver c:
  NoOverlap( {I_j : j ∈ J_att, c_j = c, not merged by exemption}
             ∪ FixedIntervals(X_c) ∪ FixedIntervals(protected_c) [for non-hard tasks] )
  # exemptions: build "med pass" composite intervals, or add pairwise
  #   (end_i <= start_j) ∨ (end_j <= start_i) only for non-exempt pairs
for (i→j) ∈ A:  S_i == S_j + δ_ij   |  S_j <= S_i <= S_j + p_j - p_i  | ...
objective: minimize Σ w_j (α·max(0,S_j-τ_j) + β·max(0,τ_j-S_j)) + Σ M_j (1 - present_j) + ...
hints: greedy placements; time limit ~2 s; fall back to greedy on timeout/infeasible
```

Interval variables avoid the time-index blow-up and handle minute-level granularity; `AddNoOverlap`
with optional intervals expresses dropping flexible tasks naturally.

### 9.5 Cross-patient caregiver capacity

Today: sequential. Each patient is scheduled with the other patients' tasks of the same caregiver as
fixed busy time ($X_c$), which is order-dependent. Joint model: put all tasks of all patients served
by caregiver $c$ in one problem, sharing constraint 6 (or one `NoOverlap` per caregiver). Patient
isolation is unaffected: the optimizer runs server-side and tools only expose the active patient.

### 9.6 Extensions of the model

* Multiple caregivers / shifts: $y_{jc} \in \{0,1\}$ assignment with $\sum_c y_{jc} = 1$ and
  capacity per caregiver; skills/roles (e.g. `medication_role = administer`) as eligibility.
* Travel (errands, appointments): setup times between location-tagged tasks (TSP-like sequencing).
* Robustness: buffers after high-variance tasks, chance constraints $\Pr(S_i + \tilde p_i \le S_j) \ge 1-\epsilon$.

---

## 10. Objectives (current and intended)

Current greedy implicitly optimises lexicographically: (1) documented times exact, (2) breaks kept,
(3) meals near preference with medication relations exact, (4) higher-priority/tighter soft tasks
nearest to preference, (5) flexible tasks in the largest gaps (keeps the day loose). Intended explicit
objective: weighted preference deviation + priority-weighted dropping + caregiver-wellbeing terms
(break integrity, maximum continuous attention time, end-of-day slack) + stability (minimise changes
versus the previous published schedule when re-optimising).

---

## 11. Limitations of the baseline

* Greedy, myopic: an early placement can block a later, more important one; no backtracking.
* Sequential across patients (order-dependent); single caregiver per run.
* Over-subscribed days are not resolved by dropping low-priority work; tasks are placed with
  conflicts (least-overlap for flexible tasks) and the caregiver decides.
* Exercises are separate tasks (no automatic "session" grouping), so a large PT program produces many
  small tasks next to each other.
* De-duplication of document-origin items is lexical (titles), not semantic.
* DST ignored; 5-minute grid; no travel times; no stochastic durations; overrun handling is
  single-day forward shifting only.
* Weekly floating tasks are placed once per week; no "every N days" recurrence.

---

## 12. Extension points (replace these, keep the rest)

| To change | Replace / implement | Contract |
|---|---|---|
| Placement algorithm | a class with `name`, `propose(problem)`, `validate(problem, placements)`; register with `setScheduler()` in `server/scheduling/engine.js`, or pass `scheduler` to `generateSchedule()` | `SchedulingProblem` → `{placements:[{key,start}], unplaced, warnings, stats}` |
| Overrun policy | `planOverrunShifts()` in `engine.js` | returns `{operations, notes}` (proposal operations) |
| Free-slot search | `findFreeSlots()` in `engine.js` | used by `find_available_time_slots` and carry-forward |
| Feasibility/overlap semantics | `canOverlap()` in `model.js`, `protectedIntervals()` in `availability.js` | shared by engine and validator |
| Validation rules | `validateTasks()` in `validate.js` (pure); blocking in `partitionViolations()` | violations `{code, severity, message, task_keys, task_ids, details}` |
| Requirement derivation | `deriveCareRequirements()`, `classifyRequirement()`, `dedupeDocumentRequirements()` in `requirements.js` | idempotent by `derivation_key` |
| Recurrence expansion | `expandRequirements()` / `expandOnDate()` / `spreadAcrossDay()` in `model.js` | occurrence keys must stay stable for idempotency |
| Duration model | `estimateExerciseDuration()`, `defaultDuration()` in `model.js` | label estimates `estimated` |

A replacement scheduler must respect: hard tasks at `fixed_start`; relative hard tasks exactly at
their documented relation; never place before `problem.notBefore`; deterministic output for identical
input (idempotent regeneration). `tests/scheduling/*.test.js` are the acceptance suite.

---

## 13. Future optimization opportunities

1. **Rolling-horizon re-optimization.** Re-solve the remaining day/week on events (overrun, missed,
   new document, caregiver edit) with a stability term $\lambda \sum_j |S_j - S_j^{prev}|$ and frozen
   past/started tasks; publish only material changes as proposals.
2. **Stochastic durations.** Learn duration distributions per requirement from `actual_end`,
   `completed_at` and caregiver corrections (`duration_source = 'caregiver'`); schedule with
   quantile durations or chance constraints; add buffers before hard tasks.
3. **Learning preferences from logs.** Inverse optimization on caregiver edits (moves are revealed
   preferences) to fit $\tau_j$, windows and weights; patient routines from caregiver logs
   (`preferences.origin = 'caregiver_log'`).
4. **Fairness and caregiver wellbeing.** Protect break integrity, cap continuous attention time,
   balance load across days and across caregivers, honour rest after night tasks.
5. **Joint multi-patient / multi-caregiver optimization** (§9.5–9.6) and shift design.
6. **Task batching.** Group exercises into sessions and medication reminders into med passes as
   composite intervals.
7. **Evaluation harness.** `schedule_snapshots` keeps the planned week; compare planned vs actual
   (completion rate, conflicts, deviations) to benchmark algorithms on synthetic patients.

---

## 14. Tests

`tests/scheduling/generation.test.js`, `validation.test.js`, `operations.test.js`,
`dedup.test.js` (mock LLM, in-memory DB, synthetic Maya-like records from `_fixtures.js`): weekly
generation and idempotency, documented times never moved, meal anchors, PRN/undocumented timing, ended
and discontinued courses, blocked medications, appointment prep warnings, protected breaks,
caregiver-edited tasks kept, overlaps (clustered) and cross-patient conflicts, update validation,
overruns, overdue detection, missed/carry-forward rules, proposal authorization, tool permissions,
summaries, and de-duplication of document-described items.
