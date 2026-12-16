"""assignment_sheet: Juniper Lane Home Care (Synthetic) weekly Caregiver Assignment Sheet.

Landscape agency task sheet for the first live-in week (Mon 11/30/2026 - Sun 12/06/2026):
caregiver assignment, allergy/diet alert, a task-by-day matrix (Mon-Sun) with allotted
minutes in 15-minute units and daily/weekly totals, the duty/break/sleep budget from the
service agreement, medication reminder times, visits and appointments, specific
instructions, contacts and sign-off.

Allotted minutes are derived only from canonical data: minutes per occurrence
(recurring_care_requirements[].duration_minutes) x occurrences that day, rounded up to the
next 15-minute unit. Homemaking tasks have no canonical duration, so they are marked on
their days but not timed (reported as a proposed canonical addition).

SYNTHETIC DEMONSTRATION RECORD - every fact comes from tools/docgen/canonical/maya.json.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402

import _w5_common as w  # noqa: E402

DOC_ID = "assignment_sheet"
CATEGORY = "caregiver_schedule"

WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]
DAYS = w.DAYS  # Monday..Sunday, aligned with WEEK
D3 = [d[:3] for d in DAYS]


def unit15(minutes: int) -> int:
    """Round a minute count up to the next 15-minute unit (0 stays 0)."""
    return int(math.ceil(minutes / 15.0) * 15) if minutes else 0


def main() -> int:
    c = dg.load_canonical()
    F = w.index_facts(c)
    plan = w.plan_entry(c, DOC_ID)
    date = plan["document_date"]
    pt = c["patient"]
    cg = c["caregiver"]
    rel = cg["weekend_relief"]
    ag = c["agency"]
    cm = F["provider.care_manager_bellamy"]
    path = dg.packet_path(plan["filename"])
    author = f"{plan['author_person']} - {plan['author_org']}"
    title = plan["title"]
    facts: list[dict] = []

    def add(fid: str, quote: str, **fields):
        facts.append(w.fact(fid, quote, **fields))

    doc = dg.DocBuilder(
        path, title=title, author=author, document_date=date,
        subject="Weekly caregiver assignment and task sheet (synthetic demonstration)",
        pagesize=(792, 612), margins=(36, 36, 40, 50),
        letterhead=w.juniper_letterhead(c),
        running_header=(f"ELLISON, MAYA R.  |  Client ID {ag['client_id']}  |  Assignment week Mon "
                        f"{w.us(WEEK[0])} - Sun {w.us(WEEK[-1])}"),
        footer_left="JLHC Form CS-115 Caregiver Assignment Sheet (Rev. 06/2026)  |  Keep in the client binder",
        base_font="Calibri", font_size=8.5)
    W = doc.width
    fb, fbb = dg.font("Calibri"), dg.font("Calibri-Bold")

    doc.title_block(
        "CAREGIVER ASSIGNMENT SHEET",
        subtitle=(f"Live-in assignment - week of Monday {w.us(WEEK[0])} through Sunday {w.us(WEEK[-1])}. "
                  "Task times and allotted minutes per day; caregiver initials each task in the daily care log."),
        meta=[("Prepared", w.us(date)), ("Effective", f"{w.us(cg['start_date'])} {cg['start_time']}"),
              ("Prepared by", "M. Bellamy, RN"), ("Supersedes", "Interim hourly schedule")])

    # ------------------------------------------------------------------ client and assignment
    addr = pt["address"]
    doc.label_values([
        ("Client", f"{pt['full_name']} - preferred name {pt['preferred_name']}"),
        ("DOB / Client ID", f"{pt['dob_display']} (age {pt['age']})  |  {ag['client_id']}"),
    ], columns=2, label_width=72)
    doc.label_values([
        ("Address", f"{addr['single_line']} ({addr['cross_street_for_ems'][0].lower()}{addr['cross_street_for_ems'][1:]})"),
    ], columns=1, label_width=72)
    add("patient.identity", f"{pt['full_name']} - preferred name {pt['preferred_name']}",
        full_name=pt["full_name"], preferred_name=pt["preferred_name"], dob=pt["dob"], age=pt["age"],
        client_id=ag["client_id"])
    add("patient.address", addr["single_line"], street=addr["street"], city=addr["city"], state=addr["state"],
        zip=addr["zip"], cross_street=addr["cross_street_for_ems"])

    doc.spacer(4)
    rows = [
        [f"Mon {w.us(WEEK[0])} 07:00 to Sat {w.us(WEEK[5])} 07:00", f"{cg['name']} ({cg['pronouns']}), HHA",
         cg["phone"], "Live-in caregiver (primary); on duty Mon-Fri, sleeps in Mon-Fri nights"],
        [f"Sat {w.us(WEEK[5])} 07:00 to Mon 12/07/2026 07:00", f"{rel['name']}, {rel['credentials']}",
         rel["phone"], "Weekend relief live-in; same daily schedule"],
        ["Supervision and questions", f"{cm['name']}, Care Manager", cm["phone"],
         f"After hours: agency on-call {ag['after_hours_on_call']}"],
    ]
    hdr = ["Coverage", "Caregiver", "Phone", "Role"]
    doc.table(rows, header=hdr, font_size=8, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))
    add("caregiver.profile", f"{cg['name']} ({cg['pronouns']}), HHA {cg['phone']}",
        name=cg["name"], role=cg["role"], phone=cg["phone"], credentials="HHA", start_date=cg["start_date"],
        start_time=cg["start_time"], coverage="Mon 2026-11-30 07:00 to Sat 2026-12-05 07:00")
    add("caregiver.weekend_relief", f"{rel['name']}, {rel['credentials']} {rel['phone']}",
        name=rel["name"], credentials=rel["credentials"], phone=rel["phone"],
        coverage="Sat 2026-12-05 07:00 to Mon 2026-12-07 07:00", start_date="2026-12-05")

    # ------------------------------------------------------------------ alert
    pea, shf = F["allergy.peanut"], F["allergy.shellfish"]
    d_cc, d_na, d_pf, d_sf = (F[k] for k in ("diet.consistent_carb", "diet.sodium_2000", "diet.peanut_free",
                                             "diet.shellfish_free"))
    doc.note(
        f"<b>ALLERGIES:</b> {dg.esc(pea['summary_line'])}.<br/>"
        f"<b>ALLERGIES:</b> {dg.esc(shf['summary_line'])}.<br/>"
        "Epinephrine auto-injector: red zippered pouch on the kitchen counter next to the refrigerator - it goes to "
        "every appointment and outing. <b>Penicillin</b> allergy also on file.<br/>"
        "<b>DIET:</b> consistent carbohydrate, sodium no more than 2,000 mg a day, peanut-free and shellfish-free "
        "(details in the instructions below).", title="ALERTS", tone="warning")
    add("allergy.peanut", pea["summary_line"], allergen=pea["allergen"], reaction=pea["reaction"],
        severity=pea["severity"])
    add("allergy.shellfish", shf["summary_line"], allergen=shf["allergen"], reaction=shf["reaction"],
        severity=shf["severity"])

    # ------------------------------------------------------------------ task matrix
    doc.heading("A. Weekly Task Matrix - allotted minutes per day (15-minute units)", 1)
    doc.paragraph(
        "Each cell shows the minutes allotted for that task on that day (minutes per occurrence x occurrences that "
        "day, rounded up to the next 15-minute unit). \"x\" = scheduled that day, done within on-duty time and not "
        "separately timed. Times are 24-hour.", style="small")

    def per_day(fid: str) -> list[int]:
        """Raw minutes per day (Mon..Sun) from canonical duration and day rules."""
        rec = F[fid]
        dur = rec.get("duration_minutes") or 0
        out = []
        for day in DAYS:
            n = 0
            if fid == "care.exercise_assistance":
                # pt.hep_schedule: morning session Tue/Thu/Sat/Sun (PT visit replaces it Mon/Wed/Fri) + 16:45 daily
                n = 2 if day in ("Tuesday", "Thursday", "Saturday", "Sunday") else 1
            elif fid == "care.icing_elevation":
                # after each exercise session or PT visit (two a day); 14:30 elevation is part of rest set-up
                n = 2
            elif "Daily" in rec["days"] or day in rec["days"]:
                n = max(1, len(rec["times"]))
                if fid in ("care.pendant_check", "care.breakfast_prep", "care.lunch_prep", "care.supper_prep"):
                    n = 1  # one task per day (meal times are prepare / serve, not two occurrences)
            out.append(dur * n)
        return out

    timed_rows = [
        ("PERSONAL CARE", [
            ("care.morning_assist", "Morning get-up assist (standby)", "07:00"),
            ("care.dressing", "Lower-body dressing / undressing", "07:30, 20:15"),
            ("care.bathing", "Shower on shower chair (hands-on)", "08:45 Tue, Fri"),
            ("care.evening_routine", "Evening routine, incision and calf check", "20:15-21:00"),
        ]),
        ("HEALTH REMINDERS AND RECORDS", [
            ("care.glucose_checks", "Blood glucose - remind and record", "07:15, 17:45"),
            ("care.bp_check", "Blood pressure - remind and record", "07:20"),
            ("care.weight", "Weekly weight", "07:25 Mon"),
            ("care.medication_reminders", "Medication reminders (organizer)", "07:30, 08:00, 14:00, 18:00, 20:00"),
            ("care.organizer_check", "Organizer filled and box locked", "11:30 Tue"),
            ("care.pendant_check", "Pendant worn (monthly test 1st Mon)", "07:00"),
            ("care.bowel_tracking", "Bowel movement record", "as they occur"),
            ("care.hydration", "Fluids 6-8 cups - note daily total", "meals, medicines, exercise"),
        ]),
        ("MEALS", [
            ("care.breakfast_prep", "Breakfast - prepare / serve", "07:40 / 08:00"),
            ("care.lunch_prep", "Lunch - prepare / serve", "12:15 / 12:30"),
            ("care.supper_prep", "Supper - start / serve (Maya helps)", "17:15 / 18:00"),
            ("care.snacks", "Snacks (15-20 g carbohydrate)", "16:30, 20:00"),
        ]),
        ("MOBILITY AND EXERCISE", [
            ("care.exercise_assistance", "Home exercise session(s)", "09:30 Tu/Th/Sa/Su; 16:45"),
            ("care.icing_elevation", "Ice and elevate right knee", "after sessions / PT"),
            ("care.mobility_walks", "Practice walks with walker", "12:00, 13:15, 19:00"),
        ]),
        ("COMPANIONSHIP", [
            ("care.companionship", "Companionship and recreation", "13:30-14:15"),
            ("care.video_call_setup", "Tablet set-up for Leah's call", "18:55 Wed"),
        ]),
        ("HOMEMAKING (scheduled; not separately timed except groceries)", [
            ("task.laundry", "Laundry (basement - caregiver only)", "09:00 Mon, Thu"),
            ("task.housekeeping", "Light housekeeping; bathroom; vacuum", "daily; Wed 11:30; Fri 13:00"),
            ("task.grocery_shopping", "Grocery shopping (Ruth visits Maya)", "10:30-11:30 Thu"),
            ("task.pharmacy_refills", "Pharmacy refills / pick-up", "Thu with groceries"),
            ("task.trash_recycling", "Trash and recycling to curb", "19:45 Wed; bins back Thu"),
            ("task.plant_watering", "Water plants (Maya directs)", "13:00 Mon, Thu"),
            ("task.mail", "Bring in the mail", "daily"),
            ("task.supplies", "Supplies check", "Fri"),
        ]),
        ("TRANSPORTATION AND DOCUMENTATION", [
            ("care.appointment_escort", "Drive / escort to appointments", "Thu 12/03 leave 07:05"),
            ("care.documentation", "Daily care log completed", "by 21:00"),
        ]),
    ]
    untimed_days = {
        "care.bowel_tracking": DAYS, "care.hydration": DAYS,
        "task.laundry": ["Monday", "Thursday"], "task.housekeeping": DAYS,
        "task.pharmacy_refills": ["Thursday"], "task.trash_recycling": ["Wednesday", "Thursday"],
        "task.plant_watering": ["Monday", "Thursday"], "task.mail": DAYS, "task.supplies": ["Friday"],
        "care.appointment_escort": ["Thursday"],
    }
    # grocery shopping is timed from its canonical window (10:30-11:30 = 60 minutes)
    groc = F["task.grocery_shopping"]
    gh, gm = (int(x) for x in groc["time"].split(":"))
    eh, em = (int(x) for x in groc["end"].split(":"))
    groc_min = (eh * 60 + em) - (gh * 60 + gm)

    hdr = ["Task", "Time(s)", "Min. each"] + [f"{D3[i]}<br/>{dg.fmt_date(WEEK[i], '%m/%d')}" for i in range(7)] + ["Week"]
    rows, extra, flat = [], [], []
    day_tot = [0] * 7
    matrix_quotes: dict[str, tuple[str, dict]] = {}
    for gname, items in timed_rows:
        r_i = len(rows) + 1
        extra += [("SPAN", (0, r_i), (-1, r_i)), ("BACKGROUND", (0, r_i), (-1, r_i), colors.HexColor("#DCE8E1"))]
        rows.append([f"<b>{dg.esc(gname)}</b>"] + [""] * 10)
        for fid, label, times in items:
            if fid in untimed_days:
                cells = ["x" if DAYS[i] in untimed_days[fid] else "" for i in range(7)]
                each, week = "-", "-"
                mins = None
            else:
                if fid == "task.grocery_shopping":
                    raw = [groc_min if d in groc["days"] else 0 for d in DAYS]
                    each_v = groc_min
                else:
                    raw = per_day(fid)
                    each_v = F[fid]["duration_minutes"]
                mins = [unit15(m) for m in raw]
                cells = [str(m) if m else "" for m in mins]
                each = str(each_v)
                week = f"{sum(mins):,}"
                for i in range(7):
                    day_tot[i] += mins[i]
            row = [label, times, each] + cells + [week]
            rows.append(row)
            flat.append(row)
            q = " ".join(x for x in row if x)
            fields = {"task": label, "times": times}
            if mins is not None:
                fields.update(minutes_per_occurrence=int(each), allotted_minutes_by_day=dict(zip(D3, mins)),
                              weekly_minutes=sum(mins))
            else:
                fields.update(days_scheduled=[D3[DAYS.index(d)] for d in untimed_days[fid]], timed=False)
            matrix_quotes[fid] = (q, fields)

    # totals and duty budget (service agreement: on duty 07:00-21:00, unpaid break 14:30-16:30)
    dh, brk, slp = cg["duty_hours"], cg["breaks"], cg["sleep"]
    span = (int(dh["end"][:2]) * 60 + int(dh["end"][3:])) - (int(dh["start"][:2]) * 60 + int(dh["start"][3:]))
    brk_min = (int(brk["daily_break_end"][:2]) * 60 + int(brk["daily_break_end"][3:])) - \
              (int(brk["daily_break_start"][:2]) * 60 + int(brk["daily_break_start"][3:]))
    paid = span - brk_min
    assert paid == dh["paid_hours_per_day"] * 60, (paid, dh["paid_hours_per_day"])
    tot_rows = [
        ["<b>Timed task minutes (total)</b>", "", ""] + [f"<b>{t}</b>" for t in day_tot] + [f"<b>{sum(day_tot):,}</b>"],
        ["Caregiver on duty", f"{dh['start']}-{dh['end']}", ""] + ["JA"] * 5 + ["CM"] * 2 + [""],
        ["On-duty span", f"{dh['start']}-{dh['end']}", ""] + [str(span)] * 7 + [f"{span * 7:,}"],
        ["Caregiver break (off duty, unpaid)", f"{brk['daily_break_start']}-{brk['daily_break_end']}", ""]
        + [str(brk_min)] * 7 + [f"{brk_min * 7:,}"],
        ["Paid on-duty minutes", "", ""] + [str(paid)] * 7 + [f"{paid * 7:,}"],
        ["Remaining on-duty minutes*", "", ""] + [str(paid - t) for t in day_tot] + [f"{paid * 7 - sum(day_tot):,}"],
        ["Night availability (bedside chime)", f"{slp['start']}-{slp['end']}", ""] + ["x"] * 7 + ["-"],
    ]
    r0 = len(rows) + 1
    extra += [("LINEABOVE", (0, r0), (-1, r0), 1.2, colors.HexColor("#2E5E4E")),
              ("BACKGROUND", (0, r0), (-1, r0), colors.HexColor("#F1E9D2")),
              ("BACKGROUND", (0, r0 + 1), (-1, r0 + 6), colors.HexColor("#F6F8F7"))]
    rows += tot_rows
    flat += [[x.replace("<b>", "").replace("</b>", "") for x in r] for r in tot_rows]
    col_w = w.fit_col_widths(flat, None, W, fb, 7.6, fbb, flex=(0,), pad=9)
    # day columns equal width
    dayw = max(max(col_w[3:10]), 42)
    col_w[3:10] = [dayw] * 7
    col_w[2] = max(col_w[2], 34)
    col_w[10] = max(col_w[10], 36)
    col_w[0] = W - sum(col_w[1:])
    doc.table(rows, header=hdr, font_size=7.6, zebra=False, extra_style=extra, col_widths=col_w,
              align=["left", "left", "center"] + ["center"] * 7 + ["center"])
    doc.paragraph(
        "* Remaining on-duty minutes cover homemaking, supervision and standby for walking and transfers, escort "
        "and travel time, and companionship beyond the scheduled block. JA = Jordan Alvarez; CM = Celia Marchetti. "
        "On appointment days the caregiver break starts after returning home.", style="tiny")

    for fid in [f for _, items in timed_rows for f, _, _ in items if f.startswith("care.")]:
        q, fields = matrix_quotes[fid]
        rec = F[fid]
        fields.update(canonical_days=rec["days"], canonical_times=rec["times"])
        add(fid, q, **fields)
    brk_q = " ".join(x for x in tot_rows[3] if x)
    add("care.caregiver_break", brk_q, task="Caregiver break", start=brk["daily_break_start"],
        end=brk["daily_break_end"], minutes_per_day=brk_min, weekly_minutes=brk_min * 7, paid=False)
    night_q = " ".join(x for x in tot_rows[6] if x)
    add("care.night_availability", night_q, task="Night availability", start=slp["start"], end=slp["end"],
        days=DAYS)

    # ------------------------------------------------------------------ duty schedule
    doc.heading("B. Caregiver Hours, Breaks and Off-Duty Time (per the client service agreement of "
                f"{w.us(ag['service_terms']['agreement_date'])})", 1)
    doc.bullets([
        dh["summary"] + ".",
        brk["summary"] + ". " + brk["coverage"],
        slp["summary"] + ". " + slp["night_calls"],
        cg["days_off"]["summary"] + f"; {rel['name']} covers the weekend.",
        "Weekend relief: " + rel["schedule"].replace("2026-12-05", w.us("2026-12-05")) + ".",
        "Hand-off: " + rel["bridge_shift"].replace("2026-11-29", w.us("2026-11-29")).replace(
            "2026-11-30", w.us("2026-11-30")) + ".",
        brk["meals"] + ".",
    ], style="small")
    add("caregiver.duty_hours", dh["summary"], days=dh["days"], start=dh["start"], end=dh["end"],
        paid_hours_per_day=dh["paid_hours_per_day"])
    add("caregiver.break", brk["summary"], daily_break_start=brk["daily_break_start"],
        daily_break_end=brk["daily_break_end"])
    add("caregiver.sleep", slp["summary"], start=slp["start"], end=slp["end"], hours=slp["hours"])
    add("caregiver.days_off", cg["days_off"]["summary"], days=cg["days_off"]["days"])

    # ------------------------------------------------------------------ medication reminders
    doc.heading("C. Medication Reminder Times (Maya takes her own medicines from the weekly organizer)", 1)
    doc.paragraph("Remind, watch and initial the reminder record. Do not fill the organizer, split tablets or change "
                  "doses. Report a missed or refused dose to the care manager the same day.", style="small")
    order = ["med.glipizide", "med.metformin", "med.aspirin", "med.acetaminophen", "med.lisinopril",
             "med.vitamin_d3", "med.simvastatin", "med.senna_docusate", "med.oxycodone", "med.epinephrine"]
    short = {"med.vitamin_d3": "Vitamin D3 1,000 units tablet", "med.senna_docusate": "Senna-docusate 8.6/50 mg tablet",
             "med.aspirin": "Aspirin 81 mg EC tablet"}
    notes = {
        "med.glipizide": "30 minutes before breakfast; breakfast within 30 minutes. Thu 12/03: hold until after the blood draw.",
        "med.metformin": "With breakfast and supper. Thu 12/03: hold until after the blood draw, then with breakfast.",
        "med.aspirin": "With food; swallow whole. Last dose: evening of 12/15/2026.",
        "med.acetaminophen": "No other acetaminophen products; 3,000 mg limit in 24 hours.",
        "med.lisinopril": "After the 07:20 blood pressure check.",
        "med.vitamin_d3": "With breakfast.",
        "med.simvastatin": "Evening. No grapefruit juice.",
        "med.senna_docusate": "Full glass of water. Hold if stools are loose or watery.",
        "med.oxycodone": "As needed, severe pain: 6 hours apart, max 3 in 24 hours. Locked box; log time and pain score.",
        "med.epinephrine": "Emergency only: anaphylaxis - outer thigh, then call 911.",
    }
    rows = []
    for fid in order:
        m = F[fid]
        when = ", ".join(m["times"]) if m["times"] else ("as needed" if m["prn"] and fid != "med.epinephrine" else "emergency")
        nm = short.get(fid, m["name"])
        rows.append([nm, m["dose"], when, notes[fid]])
        add(fid, f"{nm} {m['dose']} {when}", name=m["name"], dose=m["dose"], times=m["times"], prn=m["prn"],
            frequency=m["frequency"])
    hdr = ["Medicine", "Dose", "Reminder time(s)", "Notes for the caregiver"]
    doc.table(rows, header=hdr, font_size=8, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))

    # ------------------------------------------------------------------ visits and appointments
    doc.heading("D. Visits and Appointments", 1)
    appt_rows = [
        ("appt.pt_home_visits", "Mon, Wed, Fri", "10:30", "Hallway clear; walker and cold pack ready"),
        ("appt.hh_nurse_weekly", "Tuesdays", "10:30", "Log, bottles, organizer, box key ready"),
        ("appt.fasting_labs", w.dow_us("2026-12-03"), "07:30", "Drive; leave home by 07:05"),
        ("appt.pcp_followup", w.dow_us("2026-12-08"), "13:30", "Drive; break after return"),
        ("appt.care_manager_visit", w.dow_us("2026-12-10"), "13:30", "At home; log and binder ready"),
        ("appt.dietitian_followup", w.dow_us("2026-12-16"), "13:30", "Tablet set-up at 13:25"),
        ("appt.eye_exam", w.dow_us("2026-12-17"), "13:00", "Drive; bring sunglasses"),
        ("appt.ortho_6wk", w.dow_us("2026-12-21"), "10:15", "Drive; arrive 09:55 for X-rays"),
    ]
    rows = []
    for fid, d, t, role in appt_rows:
        a = F[fid]
        assert a["time"] == t, (fid, a["time"], t)
        s = a["summary_line"]
        rows.append([d, t, role, s])
        add(fid, s, type=a["type"], date=a.get("date"), dates=a.get("dates"), time=a["time"],
            location=a["location"], caregiver_role=role)
    hdr = ["Date", "Time", "Caregiver role", "Visit / appointment"]
    doc.table(rows, header=hdr, font_size=8, col_widths=w.fit_col_widths(rows, hdr, W, fb, 8, fbb, pad=10))

    # ------------------------------------------------------------------ specific instructions
    doc.heading("E. Specific Instructions", 1)
    lab = F["appt.fasting_labs"]
    groc_t = F["task.grocery_shopping"]
    instr = [
        ("Glucose", "monitor.blood_glucose", F["monitor.blood_glucose"]["summary_line"],
         " Maya does the fingerstick; you remind and write the result in the log. Below 70 mg/dL: 15-15 rule and call the nurse."),
        ("Blood pressure", "monitor.blood_pressure", F["monitor.blood_pressure"]["summary_line"],
         " Automatic cuff; she sits quietly for 5 minutes first."),
        ("Exercise", "pt.hep_schedule", F["pt.hep_schedule"]["summary_line"],
         " " + F["pt.hep_schedule"]["caregiver_role"] + "."),
        ("Icing", "pt.icing", F["pt.icing"]["summary_line"], ""),
        ("Walking", "pt.walker_ambulation", F["pt.walker_ambulation"]["summary_line"],
         " Wednesday evening walk at 19:35 after the video call."),
        ("Knee precautions", "pt.precautions", F["pt.precautions"]["summary_line"], ""),
        ("Carbohydrate", "diet.consistent_carb", F["diet.consistent_carb"]["summary_line"],
         " Meals 08:00, 12:30, 18:00; snacks 16:30 and 20:00. Do not skip breakfast after glipizide."),
        ("Sodium", "diet.sodium_2000", F["diet.sodium_2000"]["summary_line"], " No salt shaker at the table."),
        ("Peanut-free", "diet.peanut_free", F["diet.peanut_free"]["summary_line"],
         " Read every label; no peanut products in the house."),
        ("Shellfish-free", "diet.shellfish_free", F["diet.shellfish_free"]["summary_line"], ""),
        ("Afternoon rest", "routine.afternoon_rest", F["routine.afternoon_rest"]["summary_line"],
         " Set her up before your break: water, cordless phone, walker within reach, pendant on."),
        ("Video call", "routine.daughter_video_call", F["routine.daughter_video_call"]["summary_line"], ""),
        ("Bedtime", "routine.bedtime", F["routine.bedtime"]["summary_line"],
         " Bedside: walker, phones, pendant, chime button, glasses, water, reading lamp."),
        ("Laundry", "task.laundry", F["task.laundry"]["summary_line"], " " + F["task.laundry"]["details"]),
        ("Housekeeping", "task.housekeeping", F["task.housekeeping"]["summary_line"],
         " " + F["task.housekeeping"]["details"]),
        ("Groceries", "task.grocery_shopping", groc_t["summary_line"], " " + groc_t["details"]),
        ("Pharmacy", "task.pharmacy_refills", F["task.pharmacy_refills"]["summary_line"],
         " This week: request acetaminophen and senna-docusate by noon Thursday 12/03 for Friday 12/04 delivery."),
        ("Trash", "task.trash_recycling", F["task.trash_recycling"]["summary_line"], ""),
        ("Plants", "task.plant_watering", F["task.plant_watering"]["summary_line"],
         " " + F["task.plant_watering"]["details"]),
        ("Mail", "task.mail", F["task.mail"]["summary_line"], ""),
        ("Supplies", "task.supplies", F["task.supplies"]["summary_line"], ""),
        ("Lab day Thu 12/03", None, lab["summary_line"], " Timeline: " + lab["lab_day_timeline"] + "."),
    ]
    rows = []
    for area, fid, line, more in instr:
        rows.append([f"<b>{dg.esc(area)}</b>", dg.esc(line + more)])
        if fid:
            rec = F[fid]
            fields = {k: v for k, v in rec.items() if k in ("times", "time", "end", "days", "target", "frequency",
                                                             "limit_mg_per_day", "meal_carb_g_min", "meal_carb_g_max",
                                                             "snack_carb_g_min", "snack_carb_g_max", "sessions_per_day",
                                                             "morning", "afternoon")}
            fields["instruction"] = line
            add(fid, line, **fields)
    doc.table(rows, header=["Area", "Instruction"], font_size=8, col_widths=[92, W - 92], zebra=True)

    # ------------------------------------------------------------------ contacts
    doc.heading("F. Who to Call", 1)
    leah, ruth = F["contact.leah_park"], F["contact.ruth_okafor"]
    rows = [
        ["Emergency", "911", "Then the agency on-call line and Leah. Full Code; MOLST on the refrigerator door."],
        [f"{cm['name']}", cm["phone"], "RN care manager - first call for non-emergency concerns, missed doses, falls"],
        [f"{ag['name']}", f"{ag['phone']} / {ag['after_hours_on_call']}",
         f"Office {ag['office_hours'].split(';')[0]}; on-call line 24 hours a day"],
        [f"{leah['name']}", leah["phone_mobile"], "Daughter; health care proxy agent - any time for emergencies"],
        [f"{ruth['name']}", ruth["phone_mobile"], "Neighbor at 51 Quillfeather Lane; spare key; within 5 minutes"],
    ]
    doc.table(rows, header=["Name", "Phone", "When to call"], font_size=8,
              col_widths=w.fit_col_widths(rows, ["Name", "Phone", "When to call"], W, fb, 8, fbb, pad=10))
    add("provider.care_manager_bellamy", f"{cm['name']} {cm['phone']}", name=cm["name"], phone=cm["phone"],
        role="RN care manager")
    add("agency.juniper_lane", f"{ag['name']} {ag['phone']} / {ag['after_hours_on_call']}", name=ag["name"],
        phone=ag["phone"], after_hours_on_call=ag["after_hours_on_call"])
    add("contact.leah_park", f"{leah['name']} {leah['phone_mobile']} Daughter; health care proxy agent",
        name=leah["name"], relationship=leah["relationship"], phone_mobile=leah["phone_mobile"])
    add("contact.ruth_okafor", f"{ruth['name']} {ruth['phone_mobile']} Neighbor at 51 Quillfeather Lane",
        name=ruth["name"], relationship=ruth["relationship"], phone_mobile=ruth["phone_mobile"])

    # ------------------------------------------------------------------ sign-off
    with doc.keep_together():
        doc.heading("G. Assignment Review and Acknowledgment", 1)
        doc.paragraph("I have reviewed this assignment sheet, the plan of care and the client's preferences profile. "
                      "I will perform only the tasks listed and will report changes in condition to the RN care manager.",
                      style="small")
        doc.signature([
            {"label": "Prepared by (RN care manager)", "signature": "Monique Bellamy RN",
             "name": "Monique Bellamy, RN", "date": w.us(date)},
            {"label": "Live-in caregiver", "name": f"{cg['name']}, HHA", "date": None},
            {"label": "Weekend relief caregiver", "name": f"{rel['name']}, {rel['credentials']}", "date": None},
        ], columns=3)

    doc.build()
    w.check_assigned(facts, plan["facts"], DOC_ID)
    dg.finalize(DOC_ID, path=path, title=title, category=CATEGORY, document_date=date, author=author, facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
