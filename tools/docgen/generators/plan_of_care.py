"""plan_of_care: Juniper Lane Home Care (Synthetic) Individualized Plan of Care (typed PDF).

Private-duty (non-medical) agency plan of care written by the RN care manager after the
in-home assessment: client summary, diagnoses, allergies, authorized services with
assistance level and frequency, medication reminder responsibilities, monitoring and
reporting, diet, PT exercise assistance, routine and preferences, care objectives,
safety, appointments, caregiver schedule, contacts, reporting requirements, approvals.

SYNTHETIC DEMONSTRATION RECORD - every fact comes from tools/docgen/canonical/maya.json.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402

import _w5_common as w  # noqa: E402

DOC_ID = "plan_of_care"
CATEGORY = "care_plan"


def usd(s: str) -> str:
    """Reformat ISO dates inside canonical text as MM/DD/YYYY (formatting only)."""
    s = re.sub(r"\b(\d{4})-(\d{2})-(\d{2})\b", lambda m: f"{m.group(2)}/{m.group(3)}/{m.group(1)}", s)
    return re.sub(r"\b(\d{4})-(\d{2})\b(?![-/\d])", lambda m: f"{m.group(2)}/{m.group(1)}", s)


def main() -> int:
    c = dg.load_canonical()
    F = w.index_facts(c)
    plan = w.plan_entry(c, DOC_ID)
    date = plan["document_date"]
    pt = c["patient"]
    cg = c["caregiver"]
    ag = c["agency"]
    cm = F["provider.care_manager_bellamy"]
    path = dg.packet_path(plan["filename"])
    author = f"{plan['author_person']} - {plan['author_org']}"
    facts: list[dict] = []

    def add(fid: str, quote: str, **fields):
        facts.append(w.fact(fid, quote, **fields))

    doc = dg.DocBuilder(
        path, title=plan["title"], author=author, document_date=date,
        subject="Individualized plan of care - private-duty home care (synthetic demonstration)",
        letterhead=w.juniper_letterhead(c),
        running_header=f"ELLISON, MAYA R.  |  Client ID {ag['client_id']}  |  DOB {pt['dob_display']}  |  Plan of care effective 11/30/2026",
        footer_left="JLHC Form PC-200 (Rev. 06/2026)  |  Confidential client information",
        base_font="Calibri", font_size=9.5)
    _heading = doc.heading

    def heading(text, level=1):
        if level == 1:
            doc.cond_page_break(96)
        return _heading(text, level)

    doc.heading = heading
    fb = dg.font("Calibri")
    fbb = dg.font("Calibri-Bold")
    W = doc.width

    doc.title_block(
        "INDIVIDUALIZED PLAN OF CARE",
        subtitle="Private-duty home care: live-in personal care, homemaking and companionship (non-medical)",
        meta=[("Plan date", w.us(date)), ("Effective", "11/30/2026 07:00"),
              ("Plan type", "Initial live-in plan"), ("Client ID", ag["client_id"]),
              ("Next review", "12/10/2026 (RN visit)")])

    # ------------------------------------------------------------------ 1. client summary
    doc.heading("1. Client Summary", 1)
    living = (f"Owns and lives in a two-story Cape-style single-family home; lived alone and was fully "
              f"independent before surgery. Daughter Leah is staying with her from discharge (11/12/2026) "
              f"through 11/29/2026. From 11/30/2026 a live-in caregiver (Monday 07:00 to Saturday 07:00) and a "
              f"weekend relief caregiver (Saturday 07:00 to Monday 07:00). "
              f"{pt['living_situation']['sleeping_arrangement']}. Pets: none.")
    code = F["patient.code_status"]
    code_txt = f"{code['value']}: " + usd(code["detail"]).replace("Attempt CPR", "attempt CPR")
    hcp = F["advance.health_care_proxy"]
    pcp, ortho, hh, pharm = (F[k] for k in ("provider.pcp_lindqvist", "provider.ortho_feldhaus",
                                            "provider.home_health_thistlewood", "provider.pharmacy_cobblestone"))
    doc.label_values([
        ("Client", pt["full_name"]), ("Preferred name", pt["preferred_name"]),
        ("Date of birth", f"{pt['dob_display']} (age {pt['age']})"),
        ("Sex / language", f"{pt['sex']} / {pt['language']}; no interpreter"),
        ("Phone", f"Home {pt['phone']['home']}; mobile {pt['phone']['mobile']}"),
        ("Hospital MRN", f"{pt['mrn']} (Wrenfield)"),
    ], columns=2, label_width=78)
    cross = pt['address']['cross_street_for_ems']
    doc.label_values([
        ("Address", f"{pt['address']['single_line']} ({cross[0].lower() + cross[1:]})"),
        ("Code status", code_txt),
        ("Advance directives", f"{hcp['summary_line']} Original in the red folder, top drawer of the living-room desk."),
        ("Living situation", living),
    ], columns=1, label_width=78)
    doc.label_values([
        ("Primary care", f"{pcp['name']} - {pcp['phone']}"),
        ("Surgeon", f"{ortho['name']} - {ortho['phone']}"),
        ("Home health", f"{hh['name']} - {hh['phone']}"),
        ("Pharmacy", f"Cobblestone Community Pharmacy - {pharm['phone']}"),
        ("Funding", "Private pay (client)"),
        ("Assessment", "In-home, 11/17/2026, M. Bellamy, RN"),
    ], columns=2, label_width=78)
    add("patient.identity", f"{pt['full_name']} Preferred name {pt['preferred_name']} Date of birth {pt['dob_display']} (age {pt['age']})",
        full_name=pt["full_name"], preferred_name=pt["preferred_name"], dob=pt["dob"], age=pt["age"],
        sex=pt["sex"], client_id=ag["client_id"], mrn=pt["mrn"])
    add("patient.code_status", "Full Code: attempt CPR; intubation and ventilation acceptable; transfer to hospital",
        value=code["value"], molst_signed="2026-10-27")
    add("advance.health_care_proxy", hcp["summary_line"], agent=hcp["agent"], agent_phone="919-555-0143",
        alternate_agent=hcp["alternate_agent"], original_location=hcp["original_location"])
    add("patient.living_situation", "lived alone and was fully independent before surgery",
        lived_alone_before_surgery=True, home_type=pt["address"]["home_type"],
        daughter_stay="2026-11-12 to 2026-11-29", live_in_start="2026-11-30 07:00",
        sleeping_arrangement=pt["living_situation"]["sleeping_arrangement"])

    # ------------------------------------------------------------------ 2. diagnoses
    doc.heading("2. Diagnoses (from hospital discharge and primary care records)", 1)
    rows = []
    for cond in c["conditions"]:
        icd = cond["icd10"] if isinstance(cond["icd10"], str) else ", ".join(cond["icd10"])
        rows.append([cond["name"], icd, cond["status"], usd(cond["management"])])
        add(cond["fact_id"], f"{cond['name']} {icd} {cond['status']}", name=cond["name"], icd10=cond["icd10"],
            status=cond["status"], management=cond["management"])
    hdr = ["Diagnosis", "ICD-10", "Status", "Management / what the caregiver should know"]
    doc.table(rows, header=hdr, font_size=8,
              col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))

    # ------------------------------------------------------------------ 3. allergies
    doc.heading("3. Allergies", 1)
    lines = []
    for a in c["allergies"]:
        extra = (a.get("action_plan") or a.get("notes", "")).rstrip(".") + "."
        lines.append(f"<b>{dg.esc(a['summary_line'])}.</b> {dg.esc(usd(extra))}")
        add(a["fact_id"], a["summary_line"], allergen=a["allergen"], reaction=a["reaction"], severity=a["severity"])
    lines.append("No peanut or shellfish foods are brought into or eaten in the home by caregivers or visitors.")
    doc.note("<br/>".join(lines), title="ALLERGIES", tone="warning")

    # ------------------------------------------------------------------ 4. authorized services
    doc.heading("4. Authorized Services, Assistance Level and Frequency", 1)
    st = ag["service_terms"]
    doc.paragraph(
        f"Services authorized under the client service agreement of {w.us(st['agreement_date'])}: "
        f"{st['services'].lower()}. Assistance levels reflect the in-home assessment of 11/17/2026 "
        "(Katz ADL 4 of 6; Lawton IADL 3 of 8; Morse Fall Scale 50, high fall risk). The caregiver performs "
        "only the tasks listed here; any change requires approval by the RN care manager.", style="small")
    groups = [
        ("PERSONAL CARE (ADL)", [
            ("care.morning_assist", "Morning get-up: out of bed and to the bathroom", "Standby assist; walker within reach", "Daily", "07:00"),
            ("care.dressing", "Lower-body dressing and undressing", "Hands-on assist (reacher, sock aid)", "Daily", "07:30, 20:15"),
            ("care.bathing", "Shower on shower chair with handheld shower", "Hands-on assist in and out", "Tue, Fri", "08:45"),
            (None, "Sponge bath at the bathroom sink", "Set-up; help with back, legs, feet", "Other days", "07:30"),
            (None, "Toileting (raised toilet seat with arms)", "Independent with walker", "As needed", "-"),
            ("care.evening_routine", "Evening routine and bedside set-up", "Standby; set-up", "Daily", "20:15-21:00"),
        ]),
        ("MOBILITY AND EXERCISE", [
            ("care.mobility_walks", "Practice walks with the rolling walker", "Standby supervision", "Daily", "12:00, 13:15, 19:00"),
            ("care.exercise_assistance", "Home exercise program (Section 8)", "Set up, cue and count, stand by", "Daily", "09:30 (Tue, Thu, Sat, Sun); 16:45"),
            ("care.icing_elevation", "Icing and elevation, right knee", "Set up; check skin after", "Daily", "after sessions; 14:30"),
        ]),
        ("HEALTH-RELATED REMINDERS (Maya performs; caregiver reminds, observes and records)", [
            ("care.glucose_checks", "Fingerstick blood glucose (Maya does the test)", "Remind, observe, record", "Daily", "07:15, 17:45"),
            ("care.bp_check", "Blood pressure, automatic cuff, left arm", "Remind, record", "Daily", "07:20"),
            ("care.weight", "Weight on the bathroom scale", "Remind, record", "Monday", "07:25"),
            ("care.medication_reminders", "Medication reminders from the weekly organizer", "Reminder and observation only", "Daily", "07:30, 08:00, 14:00, 18:00, 20:00"),
            ("care.organizer_check", "Organizer filled; medication box locked", "Check after the nurse visit", "Tuesday", "11:30"),
            ("care.bowel_tracking", "Bowel movement record", "Record and report", "Daily", "as they occur"),
            ("care.hydration", "Fluids 6-8 cups (48-64 oz) a day", "Offer and record total", "Daily", "meals, medicines, exercise"),
            ("care.pendant_check", "Medical alert pendant worn; monthly test", "Check", "Daily; 1st Mon", "07:00"),
        ]),
        ("MEALS AND NUTRITION", [
            ("care.breakfast_prep", "Breakfast (45-60 g carbohydrate)", "Prepare and serve", "Daily", "07:40 prep; 08:00 serve"),
            ("care.lunch_prep", "Lunch (45-60 g carbohydrate)", "Prepare and serve", "Daily", "12:15 prep; 12:30 serve"),
            ("care.supper_prep", "Supper; Maya helps seated from about 17:30", "Prepare and serve", "Daily", "17:15 start; 18:00 serve"),
            ("care.snacks", "Snacks (15-20 g carbohydrate with protein)", "Prepare", "Daily", "16:30, 20:00"),
        ]),
        ("COMPANIONSHIP", [
            ("care.companionship", "Conversation, cards, reading, seed catalogs, recipes", "Engage", "Daily", "13:30-14:15"),
            ("care.video_call_setup", "Tablet set-up for Leah's video call", "Set up", "Wednesday", "18:55"),
        ]),
        ("HOMEMAKING (IADL)", [
            (None, "Laundry (basement; caregiver only)", "Done by caregiver", "Mon, Thu", "09:00"),
            (None, "Light housekeeping; bathroom; vacuum and dust", "Done by caregiver", "Daily; Wed; Fri", "Wed 11:30; Fri 13:00"),
            (None, "Grocery shopping from Maya's list", "Done by caregiver", "Thursday", "10:30-11:30"),
            (None, "Pharmacy refill requests and pick-up", "Done by caregiver", "Thursday", "with groceries"),
            (None, "Trash and recycling; mail; plant watering", "Done by caregiver", "See schedule", "Wed 19:45; Mon, Thu 13:00"),
        ]),
        ("TRANSPORTATION AND CAREGIVER DUTIES", [
            ("care.appointment_escort", "Drive and accompany to appointments (Section 12)", "Escort", "As scheduled", "per appointment"),
            ("care.documentation", "Daily care log; call care manager with concerns", "Caregiver", "Daily", "by 21:00"),
            ("care.caregiver_break", "Caregiver break while Maya rests in the recliner", "Off duty; phone on, within 15 min", "Daily", "14:30-16:30"),
            ("care.night_availability", "Night availability: bedside wireless chime", "Respond and log any night call", "Nightly", "22:00-06:00"),
        ]),
    ]
    hdr = ["Activity", "Assistance level", "Days", "Time(s)"]
    rows, extra, flat = [], [], []
    for gname, items in groups:
        extra += [("SPAN", (0, len(rows) + 1), (-1, len(rows) + 1)),
                  ("BACKGROUND", (0, len(rows) + 1), (-1, len(rows) + 1), colors.HexColor("#DCE8E1"))]
        rows.append([f"<b>{dg.esc(gname)}</b>", "", "", ""])
        for fid, act, lvl, days, times in items:
            rows.append([act, lvl, days, times])
            flat.append([act, lvl, days, times])
            if fid:
                rec = F[fid]
                add(fid, f"{act} {lvl} {days} {times}", task=rec["task"], assistance_level=lvl,
                    days=rec["days"], times=rec["times"], duration_minutes=rec["duration_minutes"])
    doc.table(rows, header=hdr, font_size=8, zebra=False, extra_style=extra,
              col_widths=w.fit_col_widths(flat, hdr, W, fb, 8, fbb, pad=10))

    # ------------------------------------------------------------------ 5. medications
    doc.heading("5. Medication Reminder Responsibilities", 1)
    doc.paragraph(
        "Scope: non-medical personal care, homemaking and companionship. The caregiver reminds, observes and "
        "records; Maya self-administers her medicines from the weekly AM/PM organizer filled by the home health "
        "nurse (Thistlewood Home Health, Tuesdays). The caregiver does not fill pill organizers, change doses or "
        "perform fingersticks; she may use the epinephrine auto-injector in an emergency per agency policy.",
        style="small")
    doc.paragraph(usd(F["care.medication_reminders"]["details"]), style="small")
    names = {"med.vitamin_d3": "Vitamin D3 1,000 units (25 mcg) tablet",
             "med.senna_docusate": "Senna-docusate 8.6 mg / 50 mg tablet",
             "med.oxycodone": "Oxycodone 5 mg tablet (C-II)"}
    order = ["med.glipizide", "med.metformin", "med.lisinopril", "med.aspirin", "med.acetaminophen",
             "med.vitamin_d3", "med.simvastatin", "med.senna_docusate", "med.oxycodone", "med.epinephrine"]
    notes = {
        "med.glipizide": "30 minutes before breakfast; breakfast must follow within 30 minutes. Can cause low blood sugar.",
        "med.metformin": "With breakfast and with supper.",
        "med.lisinopril": "After the 07:20 blood pressure check. No potassium salt substitutes.",
        "med.aspirin": "With food; swallow whole. Last dose is the evening dose on 12/15/2026.",
        "med.acetaminophen": "No other acetaminophen (APAP) products; no more than 3,000 mg in 24 hours.",
        "med.vitamin_d3": "With breakfast.",
        "med.simvastatin": "Evening. No grapefruit juice.",
        "med.senna_docusate": "With a full glass of water. Hold if stools are loose or watery.",
        "med.oxycodone": "Severe pain (7/10 or more) not relieved by acetaminophen: at least 6 hours apart, no more than 3 in 24 hours. Locked box; record time and pain score.",
        "med.epinephrine": "Anaphylaxis: outer thigh, then call 911; second dose after 5 minutes if not improving. Red pouch on the kitchen counter by the refrigerator.",
    }
    rows = []
    for fid in order:
        m = F[fid]
        when = ", ".join(m["times"]) if m["times"] else ("as needed" if fid == "med.oxycodone" else "emergency only")
        nm = names.get(fid, m["name"])
        rows.append([nm, m["dose"], when, notes[fid]])
        add(fid, f"{nm} {m['dose']} {when}", name=m["name"], dose=m["dose"], route=m["route"],
            frequency=m["frequency"], times=m["times"], prn=m["prn"])
    hdr = ["Medication", "Dose", "Time(s)", "Reminder notes"]
    doc.table(rows, header=hdr, font_size=8, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))

    # ------------------------------------------------------------------ 6. monitoring
    doc.heading("6. Monitoring: What the Caregiver Records and When to Report", 1)
    labels = {"monitor.blood_glucose": "Blood glucose", "monitor.blood_pressure": "Blood pressure",
              "monitor.pain": "Pain", "monitor.incision": "Incision", "monitor.dvt_signs": "Calves",
              "monitor.bowel": "Bowels", "monitor.weight": "Weight"}
    for mon in c["monitoring"]:
        fid = mon["fact_id"]
        if fid not in labels:
            continue
        s = usd(mon["summary_line"])
        reports = " ".join(f"{t['condition']} - {t['action']}" for t in mon.get("report_thresholds", []))
        doc.bullets([f"<b>{labels[fid]}.</b> {dg.esc(s)} <i>Report:</i> {dg.esc(usd(reports))}"], style="small")
        add(fid, s, type=mon["type"], frequency=mon["frequency"], times=mon.get("times"), target=mon.get("target"))
    doc.paragraph("Logs: glucose and blood pressure log on the clipboard in the kitchen (bring it to every "
                  "appointment); pain, bowel, fluids, medication reminders and night calls in the daily care log.",
                  style="small")

    # ------------------------------------------------------------------ 7. diet
    doc.heading("7. Diet (ordered by Dr. Lindqvist; planned with Teresa Molloy, RD)", 1)
    diet_ids = ["diet.consistent_carb", "diet.sodium_2000", "diet.no_potassium_salt_substitutes",
                "diet.no_grapefruit_juice", "diet.peanut_free", "diet.shellfish_free", "diet.allergen_cross_contact",
                "diet.fluids", "diet.protein", "diet.fiber", "diet.alcohol", "diet.texture"]
    for fid in diet_ids:
        d = F[fid]
        doc.bullets([d["summary_line"]], style="small")
        fields = {k: v for k, v in d.items() if k not in ("fact_id", "details", "summary_line")}
        add(fid, d["summary_line"], **fields)
    doc.paragraph("Meal times: breakfast 08:00, lunch 12:30, supper 18:00; snacks 16:30 and 20:00. "
                  "Maya likes to help prepare food seated at the kitchen table.", style="small")

    # ------------------------------------------------------------------ 8. PT
    doc.heading("8. Physical Therapy and Exercise Assistance", 1)
    pp = F["pt.plan"]
    doc.paragraph(f"Therapist: Rachel Nwosu, PT, DPT (Thistlewood Home Health), 781-555-0133. Home exercise "
                  f"program updated {w.us(pp['hep_updated'])}. {pp['hep_schedule']['caregiver_role']}.", style="small")
    for fid in ["pt.plan", "pt.weight_bearing", "pt.hep_schedule", "pt.walker_ambulation", "pt.icing",
                "pt.elevation", "pt.precautions", "pt.stairs"]:
        rec = F[fid]
        s = usd(rec["summary_line"])
        doc.bullets([s], style="small")
        add(fid, s, **{k: v for k, v in rec.items() if isinstance(v, (str, int, list)) and k not in ("fact_id", "summary_line", "details", "items", "goals_fact_ids", "remaining_visit_dates")})
    rows = []
    for ex in c["pt_exercises"]:
        nm, dose = ex["instruction_line"].split(": ", 1)
        dose = dose.rstrip(".")
        how = f"{ex['position']}. {ex['instructions']}"
        if ex.get("precautions"):
            how += f" {ex['precautions']}."
        rows.append([nm, dose, how])
        add(ex["fact_id"], f"{nm} {dose}", name=ex["name"], sets=ex["sets"], reps=ex["reps"],
            hold_seconds=ex["hold_seconds"], duration_minutes=ex["duration_minutes"], times_per_day=ex["times_per_day"])
    hdr = ["Exercise", "Prescription", "Position and how to do it"]
    doc.table(rows, header=hdr, font_size=8, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))
    doc.paragraph("Stop and record it if Maya has sharp or sudden pain, new calf pain, dizziness or shortness of breath.",
                  style="small")

    # ------------------------------------------------------------------ 9. routine and preferences
    doc.heading("9. Daily Routine and Personal Preferences", 1)
    rows = []
    for fid in ["routine.wake", "routine.breakfast", "routine.lunch", "routine.afternoon_rest", "routine.supper",
                "routine.daughter_video_call", "routine.bedtime"]:
        r = F[fid]
        t = r["time"] + (f"-{r['end']}" if r.get("end") else "")
        day = "Wednesday" if r["days"] == "Wednesday" else r["days"]
        rows.append([t, day, r["summary_line"] + (" " + r["details"] if r.get("details") else "")])
        add(fid, r["summary_line"], time=r["time"], end=r.get("end"), days=r["days"])
    hdr = ["Time", "Days", "Routine"]
    doc.table(rows, header=hdr, font_size=8, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))
    doc.spacer(3)
    for fid in ["pref.name", "pref.communication", "pref.bathing", "pref.clothing", "pref.comfort", "pref.distress"]:
        p = F[fid]
        doc.bullets([p["summary_line"]], style="small")
        add(fid, p["summary_line"], summary=p["summary_line"])
    doc.paragraph("Full preferences: see the Client Preferences Profile completed 11/17/2026.", style="tiny")

    # ------------------------------------------------------------------ 10. goals
    doc.heading("10. Care Objectives (Measurable Goals)", 1)
    owners = {"provider.pt_nwosu": "R. Nwosu, PT", "provider.care_manager_bellamy": "M. Bellamy, RN",
              "provider.pcp_lindqvist": "Dr. Lindqvist", "provider.ortho_feldhaus": "Dr. Feldhaus",
              "provider.rn_carvalho": "D. Carvalho, RN", "provider.dietitian_molloy": "T. Molloy, RD"}
    rows = []
    for g in c["care_goals"]:
        goal = usd(g["goal"])
        rows.append([g["domain"], w.us(g["target_date"]), owners[g["owner_fact_id"]], goal])
        add(g["fact_id"], goal, domain=g["domain"], goal=g["goal"], target_date=g["target_date"],
            owner_fact_id=g["owner_fact_id"])
    hdr = ["Area", "Target date", "Lead", "Goal"]
    doc.table(rows, header=hdr, font_size=8, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))
    doc.paragraph("Caregiver contribution: follow this plan daily, encourage Maya's independence (offer choices, let her do "
                  "what she can), and record progress and problems in the daily care log for the RN review.", style="small")

    # ------------------------------------------------------------------ 11. safety
    doc.heading("11. Safety Precautions", 1)
    for fid in ["safety.fall_risk", "safety.bleeding_aspirin", "safety.hypoglycemia", "safety.incision_infection",
                "safety.dvt_pe", "safety.opioid", "safety.anaphylaxis", "safety.acetaminophen_limit",
                "safety.infection_control"]:
        s = F[fid]
        line = usd(s["summary_line"])
        doc.bullets([f"<b>{dg.esc(usd(s['title']))}.</b> {dg.esc(line)}"], style="small")
        add(fid, line, title=s["title"], measures=s.get("measures"))
    em = F["safety.emergency_plan"]
    doc.note(dg.esc(em["summary_line"]) + "<br/>" + dg.esc(". ".join(em["measures"])) + ".",
             title="Emergency plan", tone="warning")
    add("safety.emergency_plan", em["summary_line"], summary=em["summary_line"])

    # ------------------------------------------------------------------ 12. appointments
    doc.heading("12. Scheduled Visits and Appointments", 1)
    when = {"appt.hh_nurse_weekly": ("Tuesdays", "10:30"), "appt.pt_home_visits": ("Mon, Wed, Fri", "10:30")}
    rows = []
    for fid in ["appt.pt_home_visits", "appt.hh_nurse_weekly", "appt.fasting_labs", "appt.pcp_followup",
                "appt.care_manager_visit", "appt.dietitian_followup", "appt.eye_exam", "appt.ortho_6wk"]:
        a = F[fid]
        dte, tm = when.get(fid, (w.dow_us(a.get("date", "2026-01-01")), a.get("time")))
        s = usd(a["summary_line"])
        rows.append([dte, tm, s])
        add(fid, s, type=a["type"], date=a.get("date"), dates=a.get("dates"), time=a["time"],
            location=a["location"])
    hdr = ["Date", "Time", "Visit"]
    doc.table(rows, header=hdr, font_size=8, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))
    doc.paragraph("Bring the glucose and blood pressure log, the medication list and the epinephrine pouch to every "
                  "appointment. On appointment days the caregiver break starts after returning home.", style="small")

    # ------------------------------------------------------------------ 13. caregiver
    doc.heading("13. Caregiver Assignment and Schedule", 1)
    rel = cg["weekend_relief"]
    doc.label_values([
        ("Live-in caregiver", f"{cg['name']} ({cg['pronouns']}) - {cg['phone']} - {cg['email']}", 2),
        ("Credentials", usd(cg["credentials"]).replace("Home Health Aide (HHA) certificate", "HHA certificate")
         + "; speaks English and Spanish", 2),
        ("Start", "Monday 11/30/2026 at 07:00 (orientation visit Saturday 11/28/2026, 14:00-15:30, with Leah Park and the RN care manager)", 2),
        ("Weekend relief", f"{rel['name']}, {rel['credentials']} - {rel['phone']} - from Saturday 12/05/2026", 2),
    ], columns=1, label_width=86)
    add("caregiver.profile", f"{cg['name']} ({cg['pronouns']}) - {cg['phone']}", name=cg["name"], role=cg["role"],
        phone=cg["phone"], email=cg["email"], start_date=cg["start_date"], start_time=cg["start_time"])
    for fid, key in [("caregiver.duty_hours", "duty_hours"), ("caregiver.break", "breaks"),
                     ("caregiver.sleep", "sleep"), ("caregiver.days_off", "days_off")]:
        rec = cg[key]
        doc.bullets([rec["summary"]], style="small")
        add(fid, rec["summary"], **{k: v for k, v in rec.items() if k in ("days", "start", "end", "daily_break_start",
                                                                       "daily_break_end", "hours", "paid_hours_per_day")})
    doc.bullets([usd(cg["breaks"]["coverage"]), usd(cg["sleep"]["night_calls"]),
                 "Weekend relief follows the same daily schedule (on duty 07:00-21:00, break 14:30-16:30, sleep 22:00-06:00)."],
                style="small")

    # ------------------------------------------------------------------ 14. contacts
    doc.heading("14. Contacts", 1)
    leah, ruth = F["contact.leah_park"], F["contact.ruth_okafor"]
    rows = [
        [leah["name"], "Daughter; health care proxy agent", leah["phone_mobile"], f"{leah['availability']}"],
        [ruth["name"], "Neighbor (51 Quillfeather Lane)", ruth["phone_mobile"], "Keeps a spare house key; can be at the house within 5 minutes; visits Thursdays 10:30-11:30"],
        [cm["name"], "RN care manager (Juniper Lane)", cm["phone"], "First call for non-emergency concerns"],
        [ag["name"], "Agency office / 24-hour on-call", f"{ag['phone']} / {ag['after_hours_on_call']}", f"Office {ag['office_hours'].split(';')[0]}"],
        ["Thistlewood Home Health", "24-hour nurse line", "781-555-0131", "Skilled nursing and PT questions"],
        ["BrightLine Alert (Synthetic)", "Medical alert monitoring", "800-555-0188", "Pendant monitoring center, 24/7"],
    ]
    hdr = ["Name", "Relationship / role", "Phone", "Notes"]
    doc.table(rows, header=hdr, font_size=8, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))
    add("contact.leah_park", f"{leah['name']} Daughter; health care proxy agent {leah['phone_mobile']}",
        name=leah["name"], relationship=leah["relationship"], phone_mobile=leah["phone_mobile"])
    add("contact.ruth_okafor", f"{ruth['name']} Neighbor (51 Quillfeather Lane) {ruth['phone_mobile']}",
        name=ruth["name"], relationship=ruth["relationship"], phone_mobile=ruth["phone_mobile"])
    add("provider.care_manager_bellamy", f"{cm['name']} RN care manager (Juniper Lane) {cm['phone']}",
        name=cm["name"], role="Agency RN care manager", phone=cm["phone"])
    add("agency.juniper_lane", f"{ag['name']} Agency office / 24-hour on-call {ag['phone']} / {ag['after_hours_on_call']}",
        name=ag["name"], phone=ag["phone"], after_hours_on_call=ag["after_hours_on_call"], address=ag["address"])

    # ------------------------------------------------------------------ 15. reporting
    doc.heading("15. Reporting Requirements", 1)
    doc.bullets([
        "Emergency: call 911 first, then the agency on-call line (781-555-0161) and Leah (919-555-0143).",
        "Call the RN care manager the same day for: any fall (do not lift Maya; call 911 if she is hurt or cannot get up safely); "
        "a missed or refused medication dose; glucose, blood pressure, pain, incision, calf or bowel findings that meet the "
        "report thresholds in Section 6; new confusion, poor appetite or any change in condition.",
        "Record every night call, oxycodone dose (time and pain score), bowel movement and the daily fluid total in the care log.",
        "The caregiver does not change medicines, doses, diet orders or exercises. Changes come only from Maya's clinicians and are "
        "added to this plan by the RN care manager.",
        f"Supervision: {usd(st['supervision'])}.",
    ], style="small")

    # ------------------------------------------------------------------ 16. approvals
    doc.heading("16. Review and Approvals", 1)
    doc.checkboxes([("Yes", True), ("No", False)], prompt="Client participated in developing this plan:", font_size=8.5)
    doc.checkboxes([("Client", True), ("Health care proxy agent (Leah M. Park)", True), ("Client binder in the home", True)],
                   prompt="Copy of plan given to:", font_size=8.5)
    with doc.keep_together():
        doc.signature([
            {"label": "RN care manager signature", "signature": "Monique Bellamy RN", "name": "Monique Bellamy, RN, Care Manager",
             "date": w.us(date)},
            {"label": "Client signature", "signature": "Maya R. Ellison", "name": "Maya R. Ellison", "date": w.us(date)},
            {"label": "Caregiver acknowledgment (at orientation)", "name": "Jordan Alvarez, HHA", "date": None},
            {"label": "Health care proxy agent (reviewed)", "signature": "Leah Park", "name": "Leah M. Park", "date": w.us(date)},
        ], columns=2)
    doc.paragraph("This plan is reviewed at the RN supervisory visit within 14 days of the live-in start, at least every "
                  "60 days, and whenever Maya's condition or orders change.", style="tiny")

    doc.build()
    w.check_assigned(facts, plan["facts"], DOC_ID)
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=CATEGORY, document_date=date,
                author=author, facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
