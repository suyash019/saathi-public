// Learn: proposed profile updates from a helper's notes, reviewed by a parent.
// list_profile_proposals is read-only (the assistant may show what's waiting). decide_profile_proposal is
// app-only (no agent can call it) and only a parent / primary caregiver may decide; a helper cannot
// approve their own suggestion.
import { z } from "zod";
import { defineTool } from "./registry.js";
import { plainAll, transaction } from "../db/connection.js";
import { AppError, badRequest, nowIso } from "../lib/util.js";
import { applyProfileProposal, isHelper } from "../assistant/log-processing.js";

function rows(db, patientId, status) {
  return plainAll(
    db
      .prepare(
        `SELECT pp.id, pp.kind, pp.summary, pp.quote, pp.status, pp.created_at, pp.decided_at, pp.decision_note, pp.citation_id,
                c.name AS proposed_by_name, d.name AS decided_by_name
         FROM profile_proposals pp
         LEFT JOIN caregivers c ON c.id = pp.proposed_by
         LEFT JOIN caregivers d ON d.id = pp.decided_by
         WHERE pp.patient_id = ? ${status ? "AND pp.status = ?" : ""}
         ORDER BY pp.status = 'pending' DESC, pp.created_at DESC LIMIT 50`,
      )
      .all(...(status ? [patientId, status] : [patientId])),
  );
}

defineTool({
  name: "list_profile_proposals",
  description:
    "Suggested updates to the child's profile that came from a helper's notes and are waiting for a parent to review (and recent decisions). Nothing here is an approved fact yet.",
  input: z.object({ status: z.enum(["pending", "approved", "rejected"]).optional() }),
  agents: ["assistant", "logs"],
  ui: true,
  handler: async (i, ctx) => ({
    can_decide: !isHelper(ctx.db, ctx.caregiverId, ctx.patientId),
    proposals: rows(ctx.db, ctx.patient.id, i.status ?? null),
  }),
});

defineTool({
  name: "decide_profile_proposal",
  description: "A parent approves or rejects a suggested profile update. App only.",
  input: z.object({
    proposal_id: z.string().min(1).max(100),
    decision: z.enum(["approve", "reject"]),
    note: z.string().max(500).optional(),
  }),
  mutates: true,
  agents: [],
  ui: true,
  handler: async (i, ctx) => {
    const { db, patient, caregiverId } = ctx;
    if (isHelper(db, caregiverId, patient.id)) throw new AppError(403, "parent_review_required", "Only a parent can approve or reject changes to the profile.");
    const p = db.prepare("SELECT * FROM profile_proposals WHERE id = ? AND patient_id = ?").get(i.proposal_id, patient.id);
    if (!p) throw badRequest("That suggestion wasn't found.");
    if (p.status !== "pending") return { status: p.status, already_decided: true };
    let applied = [];
    transaction(db, () => {
      if (i.decision === "approve") applied = applyProfileProposal(db, { patientId: patient.id, proposal: p });
      db.prepare("UPDATE profile_proposals SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?").run(
        i.decision === "approve" ? "approved" : "rejected",
        caregiverId,
        nowIso(),
        i.note ?? null,
        p.id,
      );
    });
    return {
      status: i.decision === "approve" ? "approved" : "rejected",
      summary: p.summary,
      applied: applied.map((a) => a.label).filter(Boolean),
    };
  },
});
