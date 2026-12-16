// Synthetic "Maya" records for assistant/log tests (fictional data only).
import { createCitation, linkFact } from "../../server/lib/citations.js";
import { localNow, addDays } from "../../server/lib/util.js";
import { makeContext, executeTool } from "../../server/tools/registry.js";

const PAGE = `MEDICATION LIST AND CARE SUMMARY
Levothyroxine 50 mcg tablet: Take 1 tablet by mouth every morning 30 minutes before breakfast.
Metformin 500 mg tablet: Take 1 tablet by mouth twice daily with breakfast and dinner.
Allergies: Penicillin (hives). Peanuts (swelling).
Emergency contact: Priya Shah (daughter) 555-0102.
Home exercise program: Sit-to-stand, 2 sets of 10 repetitions, twice daily.
Diet: consistent carbohydrate diet, 45-60 g carbohydrate per meal.
Breakfast is usually at 8:00 AM. Maya enjoys salmon.`;

export function seedMaya(db, patientId, caregiverId) {
  const now = new Date().toISOString();
  const tz = "America/New_York";
  const today = localNow(tz).date;
  db.prepare("UPDATE patients SET display_name = 'Maya Thompson', preferred_name = 'Maya', first_name = 'Maya', last_name = 'Thompson', pronouns = 'she/her', timezone = ? WHERE id = ?").run(tz, patientId);
  const docId = `doc-${patientId.slice(0, 8)}`;
  db.prepare(
    `INSERT INTO documents(id, patient_id, original_filename, media_type, size_bytes, sha256, storage_path, category, title, status, uploaded_at)
     VALUES (?,?,?,?,?,?,?,?,?, 'processed', ?)`,
  ).run(docId, patientId, "maya-med-list.pdf", "application/pdf", 100, `sha-${patientId}`, "x", "medication_list", "Medication List", now);
  db.prepare("INSERT INTO document_pages(id, document_id, patient_id, page_number, text, text_source) VALUES (?,?,?,?,?, 'plain')").run(`${docId}-p1`, docId, patientId, 2, PAGE);
  const cite = (table, id, quote) => linkFact(db, table, id, createCitation(db, { patientId, documentId: docId, pageNumber: 2, quote }).id);
  const ins = (sql, ...args) => db.prepare(sql).run(...args);

  ins(
    `INSERT INTO medications(id, patient_id, name, strength, dose, route, frequency_text, sig, purpose, start_date, created_at, updated_at)
     VALUES ('m-levo-${patientId}', ?, 'Levothyroxine', '50 mcg', '1 tablet', 'oral', 'daily', 'Take 1 tablet by mouth every morning 30 minutes before breakfast', 'thyroid', ?, ?, ?)`,
    patientId,
    addDays(today, -60),
    now,
    now,
  );
  ins(
    `INSERT INTO medication_schedules(id, medication_id, patient_id, meal_anchor, anchor_offset_minutes, documented, created_at) VALUES (?, ?, ?, 'breakfast', -30, 1, ?)`,
    `ms-levo-${patientId}`,
    `m-levo-${patientId}`,
    patientId,
    now,
  );
  cite("medications", `m-levo-${patientId}`, "Levothyroxine 50 mcg tablet: Take 1 tablet by mouth every morning 30 minutes before breakfast.");
  ins(
    `INSERT INTO medications(id, patient_id, name, strength, dose, route, frequency_text, sig, purpose, start_date, created_at, updated_at)
     VALUES ('m-met-${patientId}', ?, 'Metformin', '500 mg', '1 tablet', 'oral', 'twice daily', 'Take 1 tablet by mouth twice daily with breakfast and dinner', 'diabetes', ?, ?, ?)`,
    patientId,
    addDays(today, -60),
    now,
    now,
  );
  for (const meal of ["breakfast", "dinner"])
    ins(`INSERT INTO medication_schedules(id, medication_id, patient_id, meal_anchor, anchor_offset_minutes, documented, created_at) VALUES (?, ?, ?, ?, 0, 1, ?)`, `ms-met-${meal}-${patientId}`, `m-met-${patientId}`, patientId, meal, now);
  cite("medications", `m-met-${patientId}`, "Metformin 500 mg tablet: Take 1 tablet by mouth twice daily with breakfast and dinner.");

  ins("INSERT INTO allergies(id, patient_id, substance, category, reaction, created_at, updated_at) VALUES (?, ?, 'Penicillin', 'medication', 'hives', ?, ?)", `a-pen-${patientId}`, patientId, now, now);
  cite("allergies", `a-pen-${patientId}`, "Penicillin (hives)");
  ins("INSERT INTO allergies(id, patient_id, substance, category, reaction, created_at, updated_at) VALUES (?, ?, 'Peanuts', 'food', 'swelling', ?, ?)", `a-pea-${patientId}`, patientId, now, now);
  cite("allergies", `a-pea-${patientId}`, "Peanuts (swelling)");
  ins("INSERT INTO dietary_restrictions(id, patient_id, kind, description, created_at, updated_at) VALUES (?, ?, 'carbohydrate', 'Consistent carbohydrate diet, 45-60 g carbohydrate per meal', ?, ?)", `d-carb-${patientId}`, patientId, now, now);
  cite("dietary_restrictions", `d-carb-${patientId}`, "consistent carbohydrate diet, 45-60 g carbohydrate per meal");
  ins("INSERT INTO preferences(id, patient_id, category, item, details, time_of_day, created_at, updated_at) VALUES (?, ?, 'routine', 'Breakfast', 'Usually at 8:00 AM', '08:00', ?, ?)", `p-bf-${patientId}`, patientId, now, now);
  cite("preferences", `p-bf-${patientId}`, "Breakfast is usually at 8:00 AM.");
  ins("INSERT INTO preferences(id, patient_id, category, item, created_at, updated_at) VALUES (?, ?, 'food_like', 'salmon', ?, ?)", `p-salmon-${patientId}`, patientId, now, now);
  cite("preferences", `p-salmon-${patientId}`, "Maya enjoys salmon.");
  ins("INSERT INTO emergency_contacts(id, patient_id, name, relationship, phone, priority, created_at, updated_at) VALUES (?, ?, 'Priya Shah', 'Daughter', '555-0102', 1, ?, ?)", `c-priya-${patientId}`, patientId, now, now);
  cite("emergency_contacts", `c-priya-${patientId}`, "Priya Shah (daughter) 555-0102");
  ins("INSERT INTO pt_exercises(id, patient_id, name, sets, reps, times_per_day, created_at, updated_at) VALUES (?, ?, 'Sit-to-stand', 2, 10, 2, ?, ?)", `e-sts-${patientId}`, patientId, now, now);
  cite("pt_exercises", `e-sts-${patientId}`, "Sit-to-stand, 2 sets of 10 repetitions, twice daily.");
  ins("INSERT INTO appointments(id, patient_id, title, provider_name, location, starts_at, created_at, updated_at) VALUES (?, ?, 'Primary care follow-up', 'Dr. Alan Reyes', 'Riverside Clinic', ?, ?, ?)", `ap-${patientId}`, patientId, `${addDays(today, 5)}T10:30`, now, now);

  const task = (id, category, title, start, constraint = "flexible") =>
    ins(
      `INSERT INTO tasks(id, patient_id, caregiver_id, category, title, start_at, duration_minutes, constraint_type, status, origin, created_at, updated_at)
       VALUES (?,?,?,?,?,?,30,?, 'scheduled', 'manual', ?, ?)`,
      id,
      patientId,
      caregiverId,
      category,
      title,
      start,
      constraint,
      now,
      now,
    );
  task(`t-laundry-${patientId}`, "household", "Laundry", `${today}T10:00`);
  task(`t-pt-${patientId}`, "therapy", "Sit-to-stand exercises", `${today}T15:00`, "soft");
  return { docId, today, tz };
}

/**
 * A test double for runAgent: each agent follows a script of tool calls executed through the real
 * executeTool (so permissions and validation are enforced), then returns fixed text.
 */
export function scriptedRunAgent(script, calls = []) {
  return async (name, args) => {
    calls.push({ name, user: args.user, history: args.history, services: args.services });
    const step = script[name] ?? script.default ?? { text: "ok" };
    const ctx = makeContext({ db: args.db, caregiverId: args.caregiverId, patientId: args.patientId, actor: `agent:${name}`, timezone: args.timezone, services: args.services });
    const toolCalls = [];
    for (const c of step.calls ?? []) {
      const input = typeof c.input === "function" ? c.input(args) : c.input ?? {};
      args.onEvent?.({ type: "tool_call", name: c.name, input });
      const r = await executeTool(c.name, input, ctx);
      args.onEvent?.({ type: "tool_result", name: c.name, ok: r.ok });
      toolCalls.push({ name: c.name, input, ok: r.ok, data: r.ok ? r.data : undefined, error: r.ok ? undefined : r.error });
    }
    const text = typeof step.text === "function" ? step.text(toolCalls, args) : step.text ?? "ok";
    return { text, toolCalls, provider: "stub", model: "stub", usage: {} };
  };
}
