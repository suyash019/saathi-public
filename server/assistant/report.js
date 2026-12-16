// Printable reports for a doctor or family member, and printable incident reports.
// Deterministic: compiled from documented records, caregiver logs and incident reports with
// their sources. No model-written text and no diagnosis.
import { plain, plainAll } from "../db/connection.js";
import { parseJson, localNow, addDays } from "../lib/util.js";
import { citationsFor } from "../lib/citations.js";
import * as R from "./records.js";
import { shapeLog } from "./log-processing.js";
import { formatLocal } from "./dates.js";

export const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const CATEGORY_LABEL = {
  preference_change: "Preference changes",
  patient_request: "Requests",
  conversation: "Conversations",
  household: "Household",
  scheduling_consideration: "Scheduling",
  general_note: "General notes",
  incident: "Incidents",
  health_observation: "Health observations",
};

function sourceList(cites) {
  if (!cites?.length) return `<span class="src missing">No source on file</span>`;
  return cites
    .slice(0, 3)
    .map((c) => {
      const label = c.document_id ? `${c.document_title || c.filename || "Document"}${c.page ? `, p. ${c.page}` : ""}` : "Caregiver log";
      return `<span class="src${c.verified ? "" : " unverified"}" title="${esc(c.quote)}">${esc(label)}${c.verified ? "" : " (unverified)"}</span>`;
    })
    .join(" ");
}

const statusNote = (r) => (r.record_status === "conflict" ? ` <strong class="warn">Disputed between sources</strong>` : r.record_status === "needs_review" ? ` <em class="warn">Source not verified</em>` : "");

function table(headers, rows) {
  if (!rows.length) return `<p class="none">None recorded.</p>`;
  return `<table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

const STYLE = `
  :root { color-scheme: light; }
  body { font: 14px/1.5 "Segoe UI", system-ui, -apple-system, sans-serif; color: #1d2623; margin: 32px auto; max-width: 860px; padding: 0 20px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 24px 0 8px; border-bottom: 1px solid #e2e0d8; padding-bottom: 4px; }
  .meta { color: #5d6b66; font-size: 13px; } .banner { background: #f8eadf; color: #8a4a1a; padding: 6px 10px; border-radius: 6px; font-size: 12px; margin: 12px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; } th, td { text-align: left; vertical-align: top; padding: 6px 8px; border-bottom: 1px solid #eee; }
  th { background: #f7f6f2; font-weight: 600; } .src { display: inline-block; font-size: 11px; color: #1f5f54; margin-right: 6px; } .src.unverified, .warn { color: #8a5a00; }
  .src.missing { color: #8a5a00; } .none { color: #5d6b66; font-style: italic; } blockquote { margin: 4px 0; padding-left: 10px; border-left: 3px solid #e2e0d8; }
  .entry { margin: 8px 0 12px; } .entry .when { font-size: 12px; color: #5d6b66; } .tag { font-size: 11px; background: #e3efeb; color: #1f5f54; border-radius: 10px; padding: 1px 8px; margin-left: 6px; }
  footer { margin-top: 32px; font-size: 12px; color: #5d6b66; border-top: 1px solid #e2e0d8; padding-top: 8px; }
  .print-hint { font-size: 12px; color: #5d6b66; }
  @media print { .print-hint { display: none; } body { margin: 0; } h2 { break-after: avoid; } tr, .entry { break-inside: avoid; } }
`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
}

/** Collect the data for a report (used for both the HTML and the tool's summary). */
export function reportData(db, patient, { audience, start, end }) {
  const tz = patient.timezone || "America/New_York";
  const now = localNow(tz);
  const meds = R.activeMedications(db, patient.id, now.date);
  const events = plainAll(
    db
      .prepare("SELECT medication_id, status, COUNT(*) AS n FROM medication_events WHERE patient_id = ? AND substr(scheduled_for,1,10) >= ? AND substr(scheduled_for,1,10) <= ? GROUP BY medication_id, status")
      .all(patient.id, start, end),
  );
  const fromIso = new Date(`${addDays(start, -1)}T00:00:00Z`).toISOString();
  const toIso = new Date(`${addDays(end, 2)}T00:00:00Z`).toISOString();
  const logs = plainAll(db.prepare("SELECT * FROM caregiver_logs WHERE patient_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at").all(patient.id, fromIso, toIso))
    .map((r) => shapeLog(db, r, tz))
    .filter((l) => l.local_datetime.slice(0, 10) >= start && l.local_datetime.slice(0, 10) <= end)
    .filter((l) => (audience === "doctor" ? l.category !== "household" : true));
  const incidents = plainAll(
    db.prepare("SELECT * FROM incident_reports WHERE patient_id = ? AND substr(occurred_at,1,10) >= ? AND substr(occurred_at,1,10) <= ? ORDER BY occurred_at").all(patient.id, start, end),
  );
  return {
    tz,
    now,
    conditions: R.conditions(db, patient.id),
    allergies: R.allergies(db, patient.id),
    diet: R.dietaryRestrictions(db, patient.id),
    meds,
    events,
    exercises: R.exercises(db, patient.id),
    appointments: R.appointmentsBetween(db, patient.id, `${start}T00:00`, `${addDays(end > now.date ? end : now.date, 30)}T23:59`),
    preferences: R.preferences(db, patient.id).filter((p) => p.origin === "caregiver_log" || audience === "family"),
    logs,
    incidents,
    discrepancies: R.openDiscrepancies(db, patient.id),
  };
}

export function renderPatientReport(db, patient, { audience, start, end, caregiverName }) {
  const d = reportData(db, patient, { audience, start, end });
  const name = patient.preferred_name || patient.first_name || patient.display_name;
  const age = patient.dob ? Math.floor((Date.now() - new Date(patient.dob).getTime()) / (365.2425 * 86400000)) : null;
  const doctor = audience === "doctor";
  const parts = [];
  parts.push(`<p class="print-hint">Use your browser's Print command (Ctrl+P / Cmd+P) to print or save as PDF.</p>`);
  parts.push(`<h1>${esc(doctor ? "Caregiver report for the care team" : "Family update")}: ${esc(patient.display_name)}</h1>`);
  parts.push(
    `<p class="meta">${[patient.dob ? `DOB ${esc(patient.dob)}${age != null ? ` (age ${age})` : ""}` : null, `Period ${esc(start)} to ${esc(end)}`, `Prepared ${esc(d.now.date)} ${esc(d.now.time)}${caregiverName ? ` by ${esc(caregiverName)} (caregiver)` : ""}`]
      .filter(Boolean)
      .join(" · ")}</p>`,
  );
  parts.push(`<div class="banner">Compiled automatically from documented records, caregiver logs and incident reports, with sources. It contains no diagnosis or clinical interpretation. Synthetic demonstration data.</div>`);

  if (doctor) {
    parts.push(`<h2>Conditions on record</h2>`, table(["Condition", "Notes", "Source"], d.conditions.map((c) => [esc(c.name) + statusNote(c), esc(c.notes ?? ""), sourceList(c.citations)])));
  }
  parts.push(`<h2>Allergies on record</h2>`, table(["Substance", "Reaction", "Source"], d.allergies.map((a) => [esc(a.substance) + statusNote(a), esc([a.reaction, a.severity].filter(Boolean).join(", ")), sourceList(a.citations)])));
  if (doctor) {
    parts.push(
      `<h2>Active medications and recorded doses this period</h2>`,
      table(
        ["Medication", "Directions (as documented)", "Recorded this period", "Source"],
        d.meds.map((m) => {
          const counts = d.events.filter((e) => e.medication_id === m.id).map((e) => `${e.n} ${e.status.replace("_", " ")}`);
          return [esc([m.name, m.strength].filter(Boolean).join(" ")) + statusNote(m), esc(m.sig ?? m.frequency_text ?? ""), esc(counts.join(", ") || "none recorded"), sourceList(m.citations)];
        }),
      ),
      `<h2>Dietary restrictions</h2>`,
      table(["Restriction", "Source"], d.diet.map((r) => [esc(r.description) + statusNote(r), sourceList(r.citations)])),
    );
  } else {
    parts.push(`<h2>Medications</h2>`, table(["Medication", "Purpose", "Source"], d.meds.map((m) => [esc(m.name) + statusNote(m), esc(m.purpose ?? ""), sourceList(m.citations)])));
  }
  parts.push(
    `<h2>Exercises in the therapy plan</h2>`,
    table(["Exercise", "Dose", "Source"], d.exercises.map((e) => [esc(e.name) + statusNote(e), esc([e.sets && `${e.sets} sets`, e.reps && `${e.reps} reps`, e.times_per_day && `${e.times_per_day}x/day`, e.duration_minutes && `${e.duration_minutes} min`].filter(Boolean).join(", ")), sourceList(e.citations)])),
    `<h2>Appointments</h2>`,
    table(["When", "Appointment", "Where", "Source"], d.appointments.map((a) => [esc(formatLocal(a.starts_at)), esc(a.title) + statusNote(a), esc(a.location ?? ""), sourceList(a.citations)])),
    `<h2>Incidents this period</h2>`,
    d.incidents.length
      ? d.incidents
          .map(
            (i) =>
              `<div class="entry"><div class="when">${esc(formatLocal(i.occurred_at))} · ${esc(i.type.replace("_", " "))}${i.status === "draft" ? ` <span class="tag">draft</span>` : ` <span class="tag">final</span>`}</div><blockquote>${esc(i.description)}</blockquote>${i.injuries ? `<div>Injuries: ${esc(i.injuries)}</div>` : ""}${i.actions_taken ? `<div>Actions taken: ${esc(i.actions_taken)}</div>` : ""}<span class="src">Source: incident report${i.source_log_id ? " / caregiver log" : ""}</span></div>`,
          )
          .join("")
      : `<p class="none">No incidents recorded.</p>`,
  );
  const byCat = new Map();
  for (const l of d.logs) {
    const k = l.category ?? "general_note";
    if (!byCat.has(k)) byCat.set(k, []);
    byCat.get(k).push(l);
  }
  parts.push(`<h2>Caregiver log (${d.logs.length} ${d.logs.length === 1 ? "entry" : "entries"}, verbatim)</h2>`);
  if (!d.logs.length) parts.push(`<p class="none">No log entries in this period.</p>`);
  const order = doctor
    ? ["health_observation", "incident", "preference_change", "patient_request", "scheduling_consideration", "conversation", "general_note"]
    : ["preference_change", "conversation", "patient_request", "scheduling_consideration", "health_observation", "incident", "household", "general_note"];
  for (const k of order) {
    const list = byCat.get(k);
    if (!list?.length) continue;
    parts.push(`<h3>${esc(CATEGORY_LABEL[k] ?? k)}</h3>`);
    for (const l of list)
      parts.push(
        `<div class="entry"><div class="when">${esc(formatLocal(l.local_datetime))}${l.input_mode === "voice" ? " · dictated" : ""}</div><blockquote>${esc(l.raw_text)}</blockquote>${l.extractions
          .filter((e) => e.action !== "none" && e.label)
          .map((e) => `<div class="meta">→ ${esc(e.label)}</div>`)
          .join("")}<span class="src">Source: caregiver log</span></div>`,
      );
  }
  if (d.preferences.length) {
    parts.push(
      `<h2>${doctor ? "Preferences updated from caregiver logs" : "Preferences"}</h2>`,
      table(["Category", "Preference", "Source"], d.preferences.map((p) => [esc(p.category.replace("_", " ")), esc([p.item, p.time_of_day].filter(Boolean).join(" ") + (p.details ? ` — ${p.details}` : "")), sourceList(p.citations)])),
    );
  }
  if (doctor) {
    parts.push(
      `<h2>Open questions for the care team (unresolved discrepancies)</h2>`,
      table(["Severity", "What needs clarifying", "Values on record"], d.discrepancies.map((x) => [esc(x.severity.replace("_", " ")), esc(x.description), esc(x.values.map((v) => `${v.value}${v.source ? ` [${v.source}]` : ""}`).join(" | "))])),
    );
  } else if (d.discrepancies.length) {
    parts.push(`<h2>Being clarified with the care team</h2><p>${d.discrepancies.length} item${d.discrepancies.length === 1 ? " is" : "s are"} being checked with the care team. Ask the caregiver or care manager for details.</p>`);
  }
  parts.push(`<footer>Prepared with Saathi from records on file for ${esc(name)}. Not a clinical assessment. Synthetic demonstration data; not for clinical use.</footer>`);
  const html = page(`${doctor ? "Care team report" : "Family update"} — ${patient.display_name}`, parts.join("\n"));
  const summary = {
    audience,
    period: { start, end },
    counts: { log_entries: d.logs.length, incidents: d.incidents.length, medications: d.meds.length, allergies: d.allergies.length, open_discrepancies: d.discrepancies.length, appointments: d.appointments.length },
  };
  return { html, summary };
}

export function renderIncidentReport(db, patient, incident, caregiverName) {
  const notified = parseJson(incident.notified_json, []) ?? [];
  const log = incident.source_log_id ? plain(db.prepare("SELECT * FROM caregiver_logs WHERE id = ? AND patient_id = ?").get(incident.source_log_id, patient.id)) : null;
  const row = (k, v) => `<tr><th style="width:180px">${esc(k)}</th><td>${v}</td></tr>`;
  const body = [
    `<p class="print-hint">Use your browser's Print command (Ctrl+P / Cmd+P) to print or save as PDF.</p>`,
    `<h1>Incident report${incident.status === "draft" ? " (DRAFT)" : ""}</h1>`,
    `<p class="meta">${esc(patient.display_name)}${patient.dob ? ` · DOB ${esc(patient.dob)}` : ""} · Report ${esc(incident.id.slice(0, 8))}</p>`,
    `<div class="banner">${incident.status === "draft" ? "Draft — not yet reviewed and finalized by the caregiver. " : ""}Factual record of what was observed. Synthetic demonstration data.</div>`,
    `<table><tbody>`,
    row("Occurred", esc(formatLocal(incident.occurred_at))),
    row("Type", esc(incident.type.replace("_", " "))),
    row("Location", esc(incident.location ?? "Not recorded")),
    row("What happened", esc(incident.description).replace(/\n/g, "<br>")),
    row("Injuries observed", esc(incident.injuries ?? "Not recorded")),
    row("Actions taken", esc(incident.actions_taken ?? "Not recorded")),
    row("Who was notified", notified.length ? notified.map((n) => esc([n.who, n.method, n.at].filter(Boolean).join(" · "))).join("<br>") : "Not recorded"),
    row("Reported by", esc(caregiverName ?? "Caregiver")),
    row("Status", esc(incident.status)),
    `</tbody></table>`,
    log ? `<h2>Original caregiver log entry</h2><blockquote>${esc(log.raw_text)}</blockquote><span class="src">Source: caregiver log, ${esc(log.created_at.slice(0, 16).replace("T", " "))} UTC</span>` : "",
    `<footer>Created ${esc(incident.created_at.slice(0, 10))}; last updated ${esc(incident.updated_at.slice(0, 16).replace("T", " "))} UTC. Not a clinical assessment.</footer>`,
  ].join("\n");
  return page(`Incident report — ${patient.display_name}`, body);
}

export { citationsFor };
