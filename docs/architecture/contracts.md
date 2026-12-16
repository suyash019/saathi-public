# Module contracts

## Server conventions
- Node 24 ESM, plain JS with JSDoc. `node:sqlite` via `server/db/connection.js` (`openDatabase`, `getDb`, `transaction(db, syncFn)`, `plain`, `plainAll`). Rows from node:sqlite are null-prototype objects; spread them (`plain`) before returning.
- Schema: `server/db/migrations/001_core.sql` (read it fully). Add tables/columns only in your migration range; never edit another range or 001.
- Ids `newId()`; timestamps `nowIso()`; local times are wall-clock strings in the patient's timezone: dates `YYYY-MM-DD`, times `HH:MM`, datetimes `YYYY-MM-DDTHH:MM`. Use helpers in `server/lib/util.js` (`localNow`, `addDays`, `dayOfWeek`, `addMinutesLocal`, `diffMinutesLocal`, `toMinutes`, `fromMinutes`, `normalizeText`, `AppError`, `notFound`, `badRequest`, `conflict`).
- `record_status` on clinical facts: `active | needs_review | conflict | superseded | inactive`. Never act on `conflict` facts; show them as disputed.
- Citations: `server/lib/citations.js` (`createCitation`, `linkFact(db, table, id, citationId)`, `citationsFor`, `withCitations`, `verifyQuote`). Every patient-specific fact returned by a tool should carry `citations`.

## Tools (`server/tools/registry.js`)
- `defineTool({ name, description, input: z.object({...}), access: 'patient'|'caregiver', mutates, agents: [...]|'*', ui, handler(input, ctx) })`. Tool modules in `server/tools/*.js` are auto-loaded.
- Inputs never include a patient id; `ctx.patient`/`ctx.patientId` are bound and access-checked by `executeTool`. `ctx` = `{ db, caregiverId, patientId, patient, actor, timezone, now(), audit(), services }`.
- Handlers throw `AppError` for expected failures; return plain JSON-serializable data.
- The UI calls the same tools: `POST /api/patients/:patientId/tools/:name` (only tools with `ui: true`), optional `x-client-op-id` header for idempotency. Web helper: `callTool(patientId, name, input, { clientOpId })` in `web/src/lib/api.ts`.
- Agent names (who may call a tool): `assistant`, `documents`, `scheduling`, `medication`, `therapy`, `nutrition`, `logs`, `monitor`. The central `assistant` should get read tools broadly; state-changing clinical tools stay with their specialist plus explicit caregiver UI.
- Mutating tools must validate deterministically (time windows, allowed status transitions, documented constraints) before writing. A model can never bypass this by writing to the DB.

## LLM (`server/llm/provider.js`, `server/llm/agents.js`)
- `llmAvailable()`, `llmMode()` -> `'api' | 'claude-code' | 'mock'`.
- `runAgent(name, { db, caregiverId, patientId, timezone, user, history, onEvent })` runs a named agent with its allowed tools. Returns `{ text, toolCalls: [{name,input,ok,data,error}], provider, model, usage }`.
- `extractStructured({ system, content, schema, maxTokens })` -> `{ data }` validated by a zod schema (use `.nullable()` instead of `.optional()` for model-facing fields). `content` may be a string or Messages API content blocks (`{type:'text'}`, `{type:'image', source:{type:'base64', media_type, data}}`, `{type:'document', source:{type:'base64', media_type:'application/pdf', data}}`).
- `generateText({ system, user })`.
- In mock mode these throw `LlmUnavailableError`. Every feature must have a deterministic fallback path and say clearly in the UI when it is using it.
- `registerAgentInstructions(name, text)` lets a workstream set its agent's system prompt (call at module import time from your tools module). Keep prompts stable (prompt caching).
- Calls cost real money or Claude plan usage. Tests must run with `LLM_PROVIDER=mock` (tests/helpers.js sets it). Manual live checks: keep them few and small.

## Cross-module functions
- `server/ingestion/index.js`: `ingestFiles({ db, caregiverId, patientId, files: [{ filename, mediaType, buffer }], batchId? }) -> { batchId, documents: [{ id, status }] }` (returns after storing; processing continues in the background) and `processPendingDocuments({ db, patientId }) -> Promise` (awaitable, used by seed/tests). After a batch finishes, ingestion calls the scheduler’s `deriveCareRequirements` + `generateSchedule` if available.
- `server/vector/store.js`: `searchChunks({ db, patientId, query, k }) -> [{ document_id, page, text, score }]`.
- `server/scheduling/index.js`: `deriveCareRequirements({ db, patientId }) -> { created, updated }`, `generateSchedule({ db, patientId, caregiverId, startDate, days }) -> { created, conflicts }` (idempotent: never duplicates tasks; respects locked/completed tasks), `validateSchedule({ db, patientId, caregiverId, tasks }) -> { ok, violations }`, `findOverdueTasks({ db, patientId, nowLocal, graceMinutes }) -> tasks[]`, `getScheduleRange({ db, patientId, start, end }) -> tasks[]`.
- The scheduler also exports `proposeChanges(db, { patientId, caregiverId, actor, requestSummary, operations, notes? })` (operations: `move|resize|create|cancel`; stores a pending proposal, never writes tasks), `applyProposal`, `rejectProposal`, `handleOverrun`, `setScheduler()/getScheduler()` (swap the scheduling algorithm).
- `runAgent` passes `services.turn` (the caregiver's current message, page and consult depth) to tools; tests may replace `app.services.runAgent` / `extractStructured` with doubles.
- `server/care/medications.js`: `recordMedicationStatus({ db, patientId, caregiverId, medicationId, scheduledFor, status, note, taskId, clientOpId })` (also updates the linked task). Tool name for the UI/agents: `record_medication_status` with input `{ medication_id, scheduled_for, status, note?, task_id? }`.
- `server/care/meals.js`: `generateMealPlan({ db, patientId, weekStart }) -> { mealPlanId }`.
- `server/notifications/index.js`: `notify({ db, caregiverId, patientId, kind, title, body, severity, dedupeKey, related })` (dedupes; in-app only).

## Task model (scheduling)
- Task categories: `medication`, `therapy`, `appointment`, `meal`, `personal_care`, `household`, `errand`, `monitoring`, `recreation`, `companionship`, `break`, `other`. CSS color tokens `--color-cat-*` exist in `web/src/index.css`.
- Medication tasks: `linked_table='medications'`, `linked_id=<medication id>`; completion goes through `record_medication_status` (statuses: reminder_given, taken, assisted, administered, refused, missed, unavailable, held). Never offer "administered" unless `caregiver_patients.medication_role = 'administer'`.
- Meal tasks: `linked_table='meal_slot'`, `linked_id` in `breakfast|lunch|dinner|snack`; the schedule view joins `meal_plan_items` by date + meal to show the planned dish.
- Exercise tasks: `linked_table='pt_exercises'`; appointment tasks: `linked_table='appointments'`.
- Constraint types: `hard` (documented clock time or window, appointments, documented caregiver breaks), `soft` (preferred time), `flexible`, `as_needed`. Hardness comes from documentation, not category.

## Document categories (`server/ingestion/categories.js`)
`discharge_summary, home_health_certification, appointment_notice, medication_list, medication_administration_record, pharmacy_label, physical_therapy_plan, nutrition_plan, home_safety_assessment, intake_form, needs_assessment, functional_assessment, emergency_information, plan_of_care, assignment_sheet, preferences_profile, care_plan_general, service_agreement, consent_form, advance_directive, shift_notes, care_log, incident_report, progress_note, other`.

## Synthetic fixtures
`fixtures/maya/packet/*` (23 documents) with manifests `fixtures/maya/manifest/<doc_id>.json`:
`{ document_id, filename, title, category, document_date, author, media_type, scanned, pages, official_form, facts: [{ fact_id, entity, page, quote, fields }], page_text: [..] }`; canonical facts in `tools/docgen/canonical/maya.json`. Test cases in `fixtures/test-cases/<case>/` with `expected.json`.

## Web conventions
- React 19 + TS, React Router (`react-router`), TanStack Query, Tailwind v4 tokens from `index.css`, icons `lucide-react`, UI kit `web/src/components/ui.tsx` (`Button`, `Card`, `PageHeader`, `Badge`, `RecordStatusBadge`, `Citations`, `CitationLink`, `Spinner`, `EmptyState`, `ErrorNote`).
- `useActivePatient()` from `web/src/lib/session.tsx`. Query keys: `keys.patient(patient.id, '<area>', ...)` so switching patients never shows another patient's data.
- Desktop-first, responsive to 360 px wide; visible focus rings; respect `prefers-reduced-motion`; no uppercase micro-labels.
