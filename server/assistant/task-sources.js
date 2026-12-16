import { citationsFor } from "../lib/citations.js";

// Same lookup as the schedule view: the task, its care requirement and that requirement's source.
export function taskCites(c, t) {
  const req = t.requirement_id
    ? c.db
        .prepare("SELECT id, source_table, source_id FROM care_requirements WHERE id = ? AND patient_id = ?")
        .get(t.requirement_id, c.patientId)
    : null;
  const all = [
    ...citationsFor(c.db, "tasks", t.id),
    ...(req ? citationsFor(c.db, "care_requirements", req.id) : []),
    ...(req?.source_table && req.source_table !== "meal_slot" ? citationsFor(c.db, req.source_table, req.source_id) : []),
    ...(t.linked_table && t.linked_id && t.linked_table !== "meal_slot" ? citationsFor(c.db, t.linked_table, t.linked_id) : []),
  ];
  const seen = new Set();
  return all.filter((x) => !seen.has(x.citation_id) && seen.add(x.citation_id));
}
