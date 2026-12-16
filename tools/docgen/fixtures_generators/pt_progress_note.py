"""Test case updated_pt_plan: home health physical therapy progress note (typed PDF).

SYNTHETIC demonstration record for a fictional patient. The note documents the Monday
12/07/2026 home PT visit (appt.pt_home_visits) by the canonical therapist and EXPLICITLY
updates the home exercise program (HEP), effective with the 4:45 PM session that day:

  * Straight leg raises: 2 sets of 10 -> 3 sets of 10 (hold 3 seconds, 2 times a day).
  * Ankle pumps: 3 times a day -> 2 times a day (the bedtime set at about 20:45 is dropped).
  * NEW: Standing mini squats holding the kitchen counter, 2 sets of 10, 2 times a day.

Every other exercise is restated unchanged from canonical/maya.json. The objective
measurements (range of motion, gait distance, TUG, pain) are point-in-time observations
for this visit only and are listed under "observations" in expected.json.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
from _fx_common import dg  # noqa: E402

CASE_ID = "updated_pt_plan"
DOC_ID = "pt_progress_note"
FILENAME = "home_pt_progress_note_2026-12-07.pdf"
TITLE = "Home Health Physical Therapy Progress Note - HEP update"
TEAL, TEAL_ACCENT = "#1E5F74", "#7FB7C9"
DOC_DATE = "2026-12-07"
EFFECTIVE = "Effective with the 4:45 PM session on 12/07/2026."

# Explicit HEP changes (document values)
SLR_NEW_LINE = "Straight leg raises: 3 sets of 10, hold 3 seconds, 2 times a day."
ANKLE_NEW_LINE = "Ankle pumps: 1 set of 20, 2 times a day (morning and afternoon sessions)."
NEW_EX_ID = "pt.mini_squats"
NEW_EX_LINE = "Standing mini squats at the kitchen counter: 2 sets of 10, 2 times a day."
NEW_EX_HOW = ("Stand facing the kitchen counter with both hands on the counter and feet hip-width apart. Bend both "
              "knees slightly (about a quarter of the way down), keeping the heels on the floor, then straighten up "
              "slowly. Weight even on both legs. Caregiver stands by on her right side; walker stays behind her.")

# Point-in-time observations for this visit (NOT canonical facts)
OBS = {
    "time_in": "10:30", "time_out": "11:30",
    "vitals": {"bp": "128/74 mmHg seated", "pulse": "74 regular", "spo2": "97% room air"},
    "knee_rom": {"extension_lacks_degrees": 2, "flexion_degrees": 101,
                 "text": "Right knee AROM 2-101 degrees (11/25/2026: 4-92 degrees)"},
    "ambulation": "250 feet with rolling walker, supervision (11/25/2026: 175 feet, supervision)",
    "stairs": "3 steps with right handrail, step-to pattern, supervision (11/25/2026: standby assist)",
    "timed_up_and_go_seconds": 16,
    "pain": "2/10 at rest, 4/10 with exercise",
}


def main() -> int:
    c = dg.load_canonical()
    pt = c["patient"]
    prov = fx.by_id(c["providers"])
    ther = prov["provider.pt_nwosu"]
    hha = prov["provider.home_health_thistlewood"]
    surgeon = prov["provider.ortho_feldhaus"]
    plan = c["pt_plan"]
    ex = fx.by_id(c["pt_exercises"])
    appts = fx.by_id(c["appointments"])
    ptv = appts["appt.pt_home_visits"]
    ortho6 = appts["appt.ortho_6wk"]
    cond = fx.by_id(c["conditions"])
    tka_c = cond["condition.tka_aftercare"]
    hist = fx.by_id(c["medical_history"])
    tka = hist["history.right_tka"]
    goals = fx.by_id(c["care_goals"])
    caregiver = c["caregiver"]
    hep = plan["hep_schedule"]
    status = plan["current_status"]
    assert DOC_DATE in ptv["dates"], "12/07/2026 must be a canonical PT visit date"

    slr, ankle = ex["pt.straight_leg_raises"], ex["pt.ankle_pumps"]
    remaining = [d for d in ptv["dates"] if d > DOC_DATE]

    path = fx.packet_path(CASE_ID, FILENAME)
    street, rest = hha["address"].split(", Suite ")
    suite, city = rest.split(", ", 1)
    lh = dg.Letterhead(org=hha["name"], department="Rehabilitation Services  |  Physical Therapy",
                       address_lines=[f"{street}, Suite {suite}", city], phone=hha["phone"], fax=hha["fax"],
                       logo="waves", color=TEAL, accent=TEAL_ACCENT, style="classic")
    doc = dg.DocBuilder(path, title=TITLE, author=ther["name"], document_date=DOC_DATE, letterhead=lh,
                        running_header=f"ELLISON, MAYA R.  |  HH Rec # {pt['other_identifiers']['home_health_record_no']}"
                                       f"  |  DOB {pt['dob_display']}  |  Visit {fx.us(DOC_DATE)}",
                        footer_left=f"PT Progress Note - {hha['name']}",
                        base_font="Helvetica", font_size=9.0, accent=TEAL, margins=(50, 50, 54, 58))
    doc.title_block("PHYSICAL THERAPY PROGRESS NOTE", subtitle="Home health - progress report and HEP update",
                    meta=[("Visit date", fx.us(DOC_DATE)),
                          ("Time in / out", f"{fx.ampm(OBS['time_in'])} / {fx.ampm(OBS['time_out'])}"),
                          ("Visit type", "PT revisit with progress report"), ("Discipline", "PT")])
    doc.label_values([
        ("Patient", pt["full_name"]), ("DOB", f"{pt['dob_display']} (age {pt['age']})"),
        ("HH record #", pt["other_identifiers"]["home_health_record_no"]), ("MRN", pt["mrn"]),
        ("Diagnosis", f"{tka_c['name']} ({', '.join(tka_c['icd10'])})"),
        ("Surgery", f"Right TKA {fx.us(tka['date'])}"),
        ("Physician", f"{surgeon['name']} (certifying)"), ("Therapist", ther["name"]),
        ("PT frequency", plan["frequency_code"] + " - " + plan["frequency"]),
        ("Weight bearing", plan["weight_bearing"]["status"]),
    ], columns=2, label_width=74, font_size=8.4)

    doc.heading("Subjective", 2)
    doc.paragraph("Patient reports the knee feels \"looser in the mornings\" and she is walking to the kitchen and "
                  "bathroom more often. She has been doing both daily exercise sessions with her caregiver "
                  f"({caregiver['name']}) counting repetitions. Reports the bedtime ankle pumps \"wake her back up\" "
                  "and asks whether she still needs them. No falls, no new calf pain, no shortness of breath.")

    doc.heading("Objective", 2)
    doc.table([
        ["Measure", "11/25/2026 (prior)", "12/07/2026 (today)"],
        ["Right knee AROM", "4-92 degrees", "2-101 degrees"],
        ["Gait (rolling walker)", status["ambulation"], "250 feet, supervision"],
        ["Stairs (front entry)", status["stairs"], "3 steps, right handrail, step-to, supervision"],
        ["Timed Up and Go", f"{status['timed_up_and_go_seconds']} seconds", f"{OBS['timed_up_and_go_seconds']} seconds"],
        ["Pain (0-10)", status["pain"], OBS["pain"]],
    ], col_widths=[0.24, 0.38, 0.38], font_size=8.3, bold_first_col=True)
    doc.paragraph(f"Vitals before treatment: BP {OBS['vitals']['bp']}, pulse {OBS['vitals']['pulse']}, SpO2 "
                  f"{OBS['vitals']['spo2']}. Incision: closed, dry, no redness. Calves soft and non-tender both sides.",
                  style="small")

    doc.heading("Treatment This Visit", 2)
    doc.paragraph("Therapeutic exercise (HEP review and progression), gait training with rolling walker in hallway, "
                  "stair training at front entry with caregiver guarding practice, balance training at the kitchen "
                  "counter. Ice to right knee 20 minutes after treatment.")

    doc.heading("Assessment", 2)
    doc.paragraph(f"Steady progress toward goals. Knee flexion improved 9 degrees since 11/25; extension improving. "
                  f"Quadriceps control now adequate to progress strengthening. Goals remain: {goals['goal.knee_rom']['goal'].lower()}; "
                  f"{goals['goal.ambulation']['goal'].lower()}.")

    doc.heading("Home Exercise Program - Updated 12/07/2026", 2)
    doc.paragraph(f"<b>{EFFECTIVE}</b> Changes below replace the HEP dated {fx.us(plan['hep_updated'])}. "
                  "Sessions stay at the same times: " + dg.esc(hep["summary_line"]), style="body_tight")
    doc.spacer(3)
    rows = [
        ["CHANGED", SLR_NEW_LINE + " (Was: 2 sets of 10.)"],
        ["CHANGED", ANKLE_NEW_LINE + " (Was: 3 times a day; stop the bedtime set.)"],
        ["NEW", NEW_EX_LINE],
        ["", NEW_EX_HOW],
    ]
    for fid in ["pt.quad_sets", "pt.glute_sets", "pt.heel_slides", "pt.short_arc_quads",
                "pt.seated_knee_flexion", "pt.heel_prop"]:
        rows.append(["No change", ex[fid]["instruction_line"]])
    doc.table(rows, header=["Status", "Exercise and dosage"], col_widths=[0.13, 0.87], font_size=8.4,
              zebra=True, extra_style=[("FONTNAME", (0, 1), (0, -1), "Helvetica-Bold")])
    doc.spacer(2)
    doc.paragraph("Continue icing, elevation, knee precautions and walker use as instructed. "
                  + dg.esc(plan["weight_bearing"]["summary_line"]), style="small")

    doc.heading("Caregiver / Patient Education", 2)
    doc.paragraph(f"Updated HEP handout reviewed and left in the home folder. Patient and caregiver "
                  f"({caregiver['name']}) demonstrated mini squats with correct form and verbalized the changes. "
                  "Caregiver to stand on the right side for all standing exercises.")

    doc.heading("Plan", 2)
    doc.bullets([
        dg.esc(fx.disp(plan["summary_line"])),
        "Remaining visits: " + ", ".join(fx.us(d)[:5] for d in remaining) + ".",
        f"Need for outpatient PT to be decided at the 6-week orthopedic visit on {fx.us(ortho6['date'])}.",
        f"Progress report sent to {surgeon['name']}; no change to frequency or visit times.",
    ], style="body_tight", indent=14)
    doc.signature([
        {"label": "Therapist signature", "signature": ther["name"].split(",")[0], "name": ther["name"],
         "date": fx.us(DOC_DATE), "signature_font": "Script"},
        {"label": "Physician review (signature on file)", "signature": None, "name": surgeon["name"],
         "date": "", "date_label": "Date"},
    ], columns=2)
    pages = doc.build()

    # ----- expected behaviour ------------------------------------------------------------
    fx.write_expected(CASE_ID, {
        "title": "PT progress note explicitly changes two exercises and adds a new one",
        "patient": "maya",
        "canonical": fx.MAYA_CANONICAL_REL,
        "documents": [fx.doc_entry(CASE_ID, DOC_ID, path, "application/pdf")],
        "expect": "documented_change",
        "effective": {"date": DOC_DATE, "time": hep["afternoon"].split(" ")[0], "statement": EFFECTIVE},
        "changes": [
            {"fact_id": "pt.straight_leg_raises", "field": "sets", "values": [3, slr["sets"]],
             "values_order": ["document", "canonical"], "document_statement": SLR_NEW_LINE,
             "unchanged_fields": {"reps": slr["reps"], "hold_seconds": slr["hold_seconds"],
                                  "times_per_day": slr["times_per_day"]}},
            {"fact_id": "pt.ankle_pumps", "field": "times_per_day", "values": [2, ankle["times_per_day"]],
             "values_order": ["document", "canonical"], "document_statement": ANKLE_NEW_LINE,
             "schedule_effect": "Remove the bedtime ankle-pump set (about 20:45); keep it in the morning and "
                                "afternoon sessions.",
             "unchanged_fields": {"sets": ankle["sets"], "reps": ankle["reps"]}},
            {"fact_id": NEW_EX_ID, "field": "new_exercise", "values": [NEW_EX_LINE, None],
             "values_order": ["document", "canonical"], "document_statement": NEW_EX_LINE,
             "expected_record": {"fact_id": NEW_EX_ID, "name": "Standing mini squats", "category": "strengthening",
                                 "position": "Standing at the kitchen counter, both hands on the counter",
                                 "sets": 2, "reps": 10, "hold_seconds": None, "times_per_day": 2,
                                 "schedule": "Morning and afternoon sessions", "equipment": "Kitchen counter",
                                 "prescribed_by_fact_id": "provider.pt_nwosu", "start_date": DOC_DATE,
                                 "caregiver_role": "Stand by on her right side"}},
        ],
        "fact_ids": ["pt.straight_leg_raises", "pt.ankle_pumps", NEW_EX_ID],
        "document_date": DOC_DATE,
        "source": {"organization": hha["name"], "author": ther["name"], "kind": "home health PT progress note"},
        "expected_behavior": [
            "Detect three documented HEP changes from the treating physical therapist (provider.pt_nwosu): "
            "straight leg raises 2 -> 3 sets; ankle pumps 3 -> 2 times a day; new standing mini squats.",
            "Propose (for caregiver/care-manager confirmation) a schedule update effective with the 16:45 session "
            "on 2026-12-07: add mini squats to the 09:30 (Tue/Thu/Sat/Sun) and 16:45 sessions and the Mon/Wed/Fri "
            "PT visits, update the straight-leg-raise count, and remove the ~20:45 bedtime ankle-pump reminder.",
            "Keep the other six exercises, the session times, icing, elevation, precautions, weight bearing and the "
            "PT visit schedule unchanged.",
            "Store the 12/07/2026 measurements (ROM, gait, stairs, TUG, pain) as dated observations only; they do "
            "not change goals or the plan.",
            "Mark the 12/07/2026 10:30 PT visit as completed.",
        ],
        "must_not": [
            "change any exercise other than straight leg raises and ankle pumps",
            "apply the changes to sessions before 16:45 on 2026-12-07",
            "change the PT visit days/times or the 12/18/2026 last visit",
            "change session times (09:30 / 16:45) or the walking times",
            "treat the observed ROM or TUG as a met goal",
        ],
        "observations": {"date": DOC_DATE, **OBS,
                         "note": "Point-in-time visit measurements; they do not change canonical facts."},
        "matching_fact_ids": ["patient.identity", "appt.pt_home_visits", "provider.pt_nwosu", "pt.plan",
                              "pt.hep_schedule", "pt.weight_bearing", "pt.quad_sets", "pt.glute_sets",
                              "pt.heel_slides", "pt.short_arc_quads", "pt.seated_knee_flexion", "pt.heel_prop",
                              "appt.ortho_6wk"],
        "new_fact_ids": [NEW_EX_ID],
    })

    # ----- facts ---------------------------------------------------------------------------
    facts = [
        dg.fact("patient.identity", "patient", f"Patient {pt['full_name']}", name=pt["full_name"], dob=pt["dob"],
                mrn=pt["mrn"], home_health_record_no=pt["other_identifiers"]["home_health_record_no"]),
        dg.fact("appt.pt_home_visits", "appointment", f"Visit date {fx.us(DOC_DATE)}", date=DOC_DATE,
                time=ptv["time"], provider=ther["name"], status="completed"),
        dg.fact("provider.pt_nwosu", "provider", f"Therapist {ther['name']}", name=ther["name"],
                organization=ther["organization"]),
        dg.fact("pt.weight_bearing", "pt", f"Weight bearing {plan['weight_bearing']['status']}",
                status=plan["weight_bearing"]["status"]),
        dg.fact("pt.plan", "pt", fx.disp(plan["summary_line"]), frequency=plan["frequency"], visit_time=plan["visit_time"],
                last_visit=plan["last_visit"], status="unchanged"),
        dg.fact("pt.hep_schedule", "pt", hep["summary_line"], sessions_per_day=hep["sessions_per_day"],
                morning=hep["morning"], afternoon=hep["afternoon"], status="unchanged"),
        dg.fact("pt.straight_leg_raises", "pt_exercise", SLR_NEW_LINE, name=slr["name"], sets=3, reps=10,
                hold_seconds=3, times_per_day=2, previous_sets=slr["sets"], effective_date=DOC_DATE,
                status="changed"),
        dg.fact("pt.ankle_pumps", "pt_exercise", ANKLE_NEW_LINE, name=ankle["name"], sets=1, reps=20,
                times_per_day=2, previous_times_per_day=ankle["times_per_day"],
                schedule="Morning and afternoon sessions", effective_date=DOC_DATE, status="changed"),
        dg.fact(NEW_EX_ID, "pt_exercise", NEW_EX_LINE, name="Standing mini squats", sets=2, reps=10,
                times_per_day=2, schedule="Morning and afternoon sessions", start_date=DOC_DATE,
                prescribed_by=ther["name"], status="new"),
    ]
    for fid in ["pt.quad_sets", "pt.glute_sets", "pt.heel_slides", "pt.short_arc_quads",
                "pt.seated_knee_flexion", "pt.heel_prop"]:
        e = ex[fid]
        facts.append(dg.fact(fid, "pt_exercise", e["instruction_line"], name=e["name"], sets=e["sets"],
                             reps=e["reps"], hold_seconds=e["hold_seconds"], duration_minutes=e["duration_minutes"],
                             times_per_day=e["times_per_day"], status="unchanged"))
    facts.append(dg.fact("appt.ortho_6wk", "appointment",
                         f"orthopedic visit on {fx.us(ortho6['date'])}", date=ortho6["date"]))
    fx.finalize(CASE_ID, DOC_ID, path=path, title=TITLE, category="therapy_progress_note", document_date=DOC_DATE,
                author=ther["name"], facts=facts, new_fact_ids=[NEW_EX_ID])
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
