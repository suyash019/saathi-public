"""pt_home_exercise_program: Home health PT home exercise program (HEP) after right TKA.

SYNTHETIC demonstration record for a fictional patient. Every patient fact comes from the
canonical profile (tools/docgen/canonical/maya.json). The exercise illustrations are simple
vector line drawings (no text), in the style of printed HEP handouts.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.platypus import KeepTogether, Paragraph, Table, TableStyle  # noqa: E402

DOC_ID = "pt_home_exercise_program"
CATEGORY = "therapy_plan"

INK = colors.HexColor("#2B2B2B")
GHOST = colors.HexColor("#A9B4B0")
GREEN = colors.HexColor("#2E5E4E")
LEG = colors.HexColor("#C0392B")      # operated (right) leg highlighted
BED = colors.HexColor("#D9DEDC")


# --------------------------------------------------------------------------------------
# small helpers
# --------------------------------------------------------------------------------------

def t12(hhmm: str) -> str:
    """'16:45' -> '4:45 PM'."""
    h, m = (int(x) for x in hhmm.split(":"))
    suffix = "AM" if h < 12 else "PM"
    h12 = h % 12 or 12
    return f"{h12}:{m:02d} {suffix}"


def times12(text: str) -> str:
    """Convert every HH:MM (24-hour) in display text to the 12-hour clock."""
    import re
    return re.sub(r"\b([01]\d|2[0-3]):([0-5]\d)\b", lambda m: t12(m.group(0)), text)


def us(iso: str) -> str:
    return dg.fmt_date(iso, "us")


def plan_entry(canon: dict) -> dict:
    return next(d for d in canon["documents"] if d["doc_id"] == DOC_ID)


def by_id(items, fid):
    return next(x for x in items if x["fact_id"] == fid)


# --------------------------------------------------------------------------------------
# vector exercise illustrations (no text, so they never pollute extraction)
# --------------------------------------------------------------------------------------

THIGH = 22.0
SHANK = 22.0


def _poly(c, pts, color=INK, width=2.3, dash=None):
    c.saveState()
    c.setStrokeColor(color)
    c.setLineWidth(width)
    c.setLineCap(1)
    c.setLineJoin(1)
    if dash:
        c.setDash(*dash)
    p = c.beginPath()
    p.moveTo(*pts[0])
    for pt in pts[1:]:
        p.lineTo(*pt)
    c.drawPath(p, stroke=1, fill=0)
    c.restoreState()


def _head(c, x, y, r=6.2, color=INK):
    c.saveState()
    c.setStrokeColor(color)
    c.setFillColor(colors.white)
    c.setLineWidth(2.0)
    c.circle(x, y, r, stroke=1, fill=1)
    c.restoreState()


def _arrow(c, x1, y1, x2, y2, color=GREEN, width=1.4, head=4.5):
    c.saveState()
    c.setStrokeColor(color)
    c.setFillColor(color)
    c.setLineWidth(width)
    c.setLineCap(1)
    c.line(x1, y1, x2, y2)
    a = math.atan2(y2 - y1, x2 - x1)
    p = c.beginPath()
    p.moveTo(x2, y2)
    p.lineTo(x2 - head * math.cos(a - 0.45), y2 - head * math.sin(a - 0.45))
    p.lineTo(x2 - head * math.cos(a + 0.45), y2 - head * math.sin(a + 0.45))
    p.close()
    c.drawPath(p, stroke=0, fill=1)
    c.restoreState()


def _curved_arrow(c, p0, p1, p2, color=GREEN, width=1.3, head=4.2, both=False):
    """Quadratic-looking curve from p0 to p2 bending toward p1, arrowhead at p2."""
    c.saveState()
    c.setStrokeColor(color)
    c.setFillColor(color)
    c.setLineWidth(width)
    c.setLineCap(1)
    p = c.beginPath()
    p.moveTo(*p0)
    c1 = (p0[0] + 2 / 3 * (p1[0] - p0[0]), p0[1] + 2 / 3 * (p1[1] - p0[1]))
    c2 = (p2[0] + 2 / 3 * (p1[0] - p2[0]), p2[1] + 2 / 3 * (p1[1] - p2[1]))
    p.curveTo(c1[0], c1[1], c2[0], c2[1], p2[0], p2[1])
    c.drawPath(p, stroke=1, fill=0)

    def tip(end, ctrl):
        a = math.atan2(end[1] - ctrl[1], end[0] - ctrl[0])
        q = c.beginPath()
        q.moveTo(*end)
        q.lineTo(end[0] - head * math.cos(a - 0.45), end[1] - head * math.sin(a - 0.45))
        q.lineTo(end[0] - head * math.cos(a + 0.45), end[1] - head * math.sin(a + 0.45))
        q.close()
        c.drawPath(q, stroke=0, fill=1)

    tip(p2, c2)
    if both:
        tip(p0, c1)
    c.restoreState()


def _knee_between(hip, ankle, up=True, l1=THIGH, l2=SHANK):
    """Knee position for a two-segment leg from hip to ankle (bent upward when up=True)."""
    dx, dy = ankle[0] - hip[0], ankle[1] - hip[1]
    d = math.hypot(dx, dy)
    d = min(d, l1 + l2 - 0.01)
    a = (l1 * l1 - l2 * l2 + d * d) / (2 * d)
    h = math.sqrt(max(l1 * l1 - a * a, 0.0))
    mx, my = hip[0] + a * dx / d, hip[1] + a * dy / d
    nx, ny = -dy / d, dx / d
    if (ny < 0) == up:
        nx, ny = -nx, -ny
    return (mx + h * nx, my + h * ny)


def _bed(c, w):
    c.saveState()
    c.setFillColor(BED)
    c.roundRect(6, 9, w - 12, 6, 2, stroke=0, fill=1)
    c.restoreState()


def _supine_trunk(c):
    """Head, trunk and arm of a person lying on the back (head left), hip at (60, 20)."""
    c.saveState()
    c.setFillColor(colors.HexColor("#E3E8E6"))
    c.roundRect(7, 15, 20, 5, 2.5, stroke=0, fill=1)       # pillow under the head
    c.restoreState()
    _poly(c, [(23, 20.5), (60, 20)])                  # trunk
    _poly(c, [(27, 20.5), (40, 17.5), (52, 17)], width=1.9)  # arm resting at side
    _head(c, 16, 22)


def _foot(c, ankle, angle_deg, color, length=7.0, width=2.3, dash=None):
    a = math.radians(angle_deg)
    _poly(c, [ankle, (ankle[0] + length * math.cos(a), ankle[1] + length * math.sin(a))],
          color=color, width=width, dash=dash)


def fig_ankle_pumps(c, w, h):
    _bed(c, w)
    _supine_trunk(c)
    hip, knee, ankle = (60, 20), (82, 19.5), (104, 19)
    _poly(c, [hip, knee, ankle], color=GHOST)                   # left leg behind
    _poly(c, [hip, knee, ankle], color=LEG)
    _foot(c, ankle, 80, LEG)                                    # toes up
    _foot(c, ankle, 20, GHOST, dash=(2, 2))                     # toes pointed
    _curved_arrow(c, (114, 22), (119, 30), (112, 33), both=True)


def fig_quad_sets(c, w, h):
    _bed(c, w)
    _supine_trunk(c)
    hip, knee, ankle = (60, 20), (82, 19.5), (104, 19)
    _poly(c, [hip, knee, ankle], color=GHOST)
    _poly(c, [hip, knee, ankle], color=LEG)
    _foot(c, ankle, 85, LEG)
    _arrow(c, 82, 38, 82, 24)                                   # press knee down
    for dx in (-12, -7):
        _poly(c, [(82 + dx, 24), (82 + dx + 2.5, 27)], color=GREEN, width=1.1)


def fig_glute_sets(c, w, h):
    _bed(c, w)
    _supine_trunk(c)
    hip, knee, ankle = (60, 20), (82, 19.5), (104, 19)
    _poly(c, [hip, knee, ankle], color=GHOST)
    _poly(c, [hip, knee, ankle], color=INK)
    _foot(c, ankle, 85, INK)
    c.saveState()
    c.setStrokeColor(LEG)
    c.setLineWidth(1.3)
    c.circle(58, 21, 7, stroke=1, fill=0)
    c.restoreState()
    _arrow(c, 44, 30, 52, 25)
    _arrow(c, 72, 30, 64, 25)


def fig_heel_slides(c, w, h):
    _bed(c, w)
    _supine_trunk(c)
    hip = (60, 20)
    _poly(c, [hip, (82, 19.5), (104, 19)], color=GHOST, dash=(2, 2))   # start position
    ankle = (87, 19)
    knee = _knee_between(hip, ankle, up=True)
    _poly(c, [hip, knee, ankle], color=LEG)
    _foot(c, ankle, 60, LEG)
    # strap from foot to hand
    _poly(c, [(ankle[0] + 3, ankle[1] + 5), (66, 31), (52, 18)], color=colors.HexColor("#8A6D3B"), width=1.0)
    _arrow(c, 106, 12, 86, 12)                                  # heel slides toward buttock


def fig_short_arc_quads(c, w, h):
    _bed(c, w)
    _supine_trunk(c)
    c.saveState()
    c.setFillColor(colors.HexColor("#E8D9B5"))
    c.setStrokeColor(colors.HexColor("#8A6D3B"))
    c.setLineWidth(0.9)
    c.circle(81, 21.5, 6.2, stroke=1, fill=1)                   # towel roll under knee
    c.restoreState()
    hip = (60, 20)
    knee = (81.5, 28)
    ang = math.atan2(knee[1] - hip[1], knee[0] - hip[0])
    straight = (knee[0] + SHANK * math.cos(ang), knee[1] + SHANK * math.sin(ang))
    _poly(c, [hip, knee, (101, 17)], color=GHOST, dash=(2, 2))  # heel resting on bed
    _poly(c, [hip, knee, straight], color=LEG)
    _foot(c, straight, 90, LEG)
    _curved_arrow(c, (104, 19), (110, 25), (106, 34))


def fig_straight_leg_raises(c, w, h):
    _bed(c, w)
    _supine_trunk(c)
    hip = (60, 20)
    l_ankle = (84, 17)
    l_knee = _knee_between(hip, l_ankle, up=True)
    _poly(c, [hip, l_knee, l_ankle], color=INK)                 # left knee bent, foot flat
    _foot(c, l_ankle, 0, INK, length=6)
    _poly(c, [hip, (82, 19.5), (104, 19)], color=GHOST, dash=(2, 2))
    a = math.radians(22)
    knee = (hip[0] + THIGH * math.cos(a), hip[1] + THIGH * math.sin(a))
    ankle = (hip[0] + (THIGH + SHANK) * math.cos(a), hip[1] + (THIGH + SHANK) * math.sin(a))
    _poly(c, [hip, knee, ankle], color=LEG)
    _foot(c, ankle, 105, LEG)
    _curved_arrow(c, (108, 22), (114, 30), (106, 40))


def fig_seated_knee_bends(c, w, h):
    floor = 10
    c.saveState()
    c.setStrokeColor(BED)
    c.setLineWidth(3)
    c.line(6, floor, w - 6, floor)
    c.setStrokeColor(colors.HexColor("#7D8A86"))
    c.setLineWidth(2.0)
    c.line(20, 36, 56, 36)          # seat
    c.line(20, 36, 18, 72)          # back
    c.line(22, 36, 22, floor)       # back leg
    c.line(54, 36, 54, floor)       # front leg
    c.line(22, 52, 48, 52)          # armrest
    c.line(48, 52, 48, 36)
    c.restoreState()
    hip, shoulder = (28, 40), (29, 64)
    _poly(c, [hip, shoulder])
    _head(c, 30, 72)
    _poly(c, [(29, 62), (36, 53), (44, 53)], width=1.9)         # forearm on armrest
    knee = (51, 41)
    _poly(c, [hip, knee], color=LEG)
    _poly(c, [knee, (55, floor + 9)], color=GHOST, dash=(2, 2))  # start position
    _foot(c, (55, floor + 9), 0, GHOST, length=6, dash=(2, 2))
    end = (42, floor + 10)
    _poly(c, [knee, end], color=LEG)
    _foot(c, end, 10, LEG, length=6)
    _arrow(c, 64, floor + 4, 46, floor + 4)                     # slide the foot back


def fig_heel_prop(c, w, h):
    _bed(c, w)
    _supine_trunk(c)
    c.saveState()
    c.setFillColor(colors.HexColor("#E8D9B5"))
    c.setStrokeColor(colors.HexColor("#8A6D3B"))
    c.setLineWidth(0.9)
    c.circle(103, 21.5, 6.2, stroke=1, fill=1)                  # roll under the heel only
    c.restoreState()
    hip, ankle = (60, 20), (103, 28.5)
    knee = (81.5, 24.0)
    _poly(c, [hip, knee, ankle], color=LEG)
    _foot(c, ankle, 85, LEG)
    _arrow(c, 81.5, 42, 81.5, 28)                               # let the knee relax down
    c.saveState()
    c.setStrokeColor(GREEN)
    c.setLineWidth(0.8)
    c.setDash(1.5, 2)
    c.line(81.5, 16, 81.5, 22)                                   # nothing under the knee
    c.restoreState()


BBOX = {"pt.seated_knee_flexion": (4, 6, 122, 80)}
DEFAULT_BBOX = (4, 6, 122, 44)

FIGURES = {
    "pt.ankle_pumps": fig_ankle_pumps,
    "pt.quad_sets": fig_quad_sets,
    "pt.glute_sets": fig_glute_sets,
    "pt.heel_slides": fig_heel_slides,
    "pt.short_arc_quads": fig_short_arc_quads,
    "pt.straight_leg_raises": fig_straight_leg_raises,
    "pt.seated_knee_flexion": fig_seated_knee_bends,
    "pt.heel_prop": fig_heel_prop,
}


# --------------------------------------------------------------------------------------
# document
# --------------------------------------------------------------------------------------

def exercise_card(doc: dg.DocBuilder, n: int, ex: dict, doc_date: str) -> tuple[Table, str]:
    fig_w, fig_h = 146.0, 80.0
    right_w = doc.width - fig_w - 2

    def draw(c, w, h, fn=FIGURES[ex["fact_id"]], bbox=BBOX.get(ex["fact_id"], DEFAULT_BBOX)):
        c.saveState()
        c.setFillColor(colors.HexColor("#F5F8F7"))
        c.setStrokeColor(colors.HexColor("#C9D3CF"))
        c.setLineWidth(0.6)
        c.roundRect(2, 2, w - 4, h - 4, 4, stroke=1, fill=1)
        c.restoreState()
        x0, y0, x1, y1 = bbox
        sc = min((w - 12) / (x1 - x0), (h - 12) / (y1 - y0))
        c.saveState()
        c.translate((w - sc * (x1 - x0)) / 2 - sc * x0, (h - sc * (y1 - y0)) / 2 - sc * y0)
        c.scale(sc, sc)
        fn(c, 128.0, 84.0)          # figures are drawn in a fixed 128 x 84 coordinate box
        c.restoreState()

    title_st = doc.style("bold", fontSize=10.5, leading=13, spaceAfter=1, textColor=GREEN)
    dose_st = doc.style("bold", fontSize=9.5, leading=12, spaceAfter=3)
    body_st = doc.style("cell", fontSize=8.4, leading=10.4)
    small_st = doc.style("cell", fontSize=7.6, leading=9.4, textColor=colors.HexColor("#444444"))

    if ex["start_date"] == doc_date:
        started = f"{ex['category'].capitalize()}  |  NEW - added {us(ex['start_date'])}"
    else:
        started = f"{ex['category'].capitalize()}  |  Started {us(ex['start_date'])}"
    dose_line = ex["instruction_line"]
    hold = f"{ex['hold_seconds']} sec" if ex.get("hold_seconds") else "--"
    cells = [["Sets", str(ex["sets"]), "Reps", str(ex["reps"])]]
    if ex.get("duration_minutes"):
        cells[0] += ["Duration", f"{ex['duration_minutes']} min"]
    else:
        cells[0] += ["Hold", hold]
    cells[0] += ["Times a day", str(ex["times_per_day"])]
    lab = doc.style("cell", fontSize=7.4, leading=9, textColor=colors.HexColor("#555555"))
    val = doc.style("bold", fontSize=8.6, leading=10)
    dose_tbl = Table([[Paragraph(dg.esc(v), lab if i % 2 == 0 else val) for i, v in enumerate(cells[0])]],
                     colWidths=[34, 30, 32, 30, 46 if ex.get("duration_minutes") else 32,
                                44 if ex.get("duration_minutes") else 40, 58, 22],
                     hAlign="LEFT")
    dose_tbl.setStyle(TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.5, colors.HexColor("#9DB3AA")),
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#EEF4F1")),
        ("LEFTPADDING", (0, 0), (-1, -1), 3), ("RIGHTPADDING", (0, 0), (-1, -1), 2),
        ("TOPPADDING", (0, 0), (-1, -1), 1.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]))

    def lv(label, text):
        return Paragraph(f"<b>{dg.esc(label)}:</b> {dg.esc(text)}", body_st)

    right = [
        Paragraph(dg.esc(f"{n}. {ex['name']}"), title_st),
        Paragraph(dg.esc(started), small_st),
        Paragraph(dg.esc(dose_line), dose_st),
        dose_tbl,
        Paragraph("", doc.style("cell", fontSize=3, leading=3)),
        lv("Position", ex["position"]),
        lv("How to", ex["instructions"]),
        lv("When", times12(ex["schedule"])),
        lv("Equipment", ex["equipment"] or "None"),
    ]
    if ex.get("precautions"):
        right.append(Paragraph(f"<b>Caution:</b> {dg.esc(ex['precautions'])}",
                               doc.style("cell", fontSize=8.4, leading=10.4, textColor=colors.HexColor("#9B1C1C"))))
    right.append(lv("Assistance", "Standby supervision by caregiver"))
    card = Table([[dg.drawing_flowable(fig_w, fig_h, draw), right]], colWidths=[fig_w + 6, right_w - 4])
    card.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BOX", (0, 0), (-1, -1), 0.7, colors.HexColor("#9DB3AA")),
        ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    return card, dose_line


def main() -> int:
    canon = dg.load_canonical()
    plan = plan_entry(canon)
    pt = canon["pt_plan"]
    exercises = canon["pt_exercises"]
    patient = canon["patient"]
    providers = canon["providers"]
    therapist = by_id(providers, pt["therapist_fact_id"])
    agency = by_id(providers, pt["agency_fact_id"])
    surgeon = by_id(providers, "provider.ortho_feldhaus")
    appt = by_id(canon["appointments"], "appt.pt_home_visits")
    goals = {g["fact_id"]: g for g in canon["care_goals"]}
    pain = by_id(canon["monitoring"], "monitor.pain")
    safety = {s["fact_id"]: s for s in canon["safety_precautions"]}
    tka = by_id(canon["conditions"], "condition.tka_aftercare")
    surgery = by_id(canon["medical_history"], "history.right_tka")
    hh_episode = by_id(canon["medical_history"], "history.home_health_episode")

    doc_date = plan["document_date"]           # 2026-11-23 (HEP updated)
    assert doc_date == pt["hep_updated"]
    filename = plan["filename"]
    path = dg.packet_path(filename)
    author = plan["author_person"]

    parts = agency["address"].split(", ")
    addr1, addr2 = ", ".join(parts[:2]), ", ".join(parts[2:])
    lh = dg.Letterhead(
        org=agency["name"],
        department="Rehabilitation Services - Physical Therapy",
        tagline="Medicare-certified home health agency",
        address_lines=[addr1, addr2],
        phone=agency["phone"], fax=agency["fax"], website="www.example.org",
        logo="leaf", color="#2E5E4E", accent="#8DBFA8")
    hh_no = patient["other_identifiers"]["home_health_record_no"]
    running = f"ELLISON, MAYA R.  |  DOB {patient['dob_display']}  |  HH Record {hh_no}  |  Home Exercise Program"
    doc = dg.DocBuilder(path, title=plan["title"], author=f"{author}, {agency['name']}",
                        subject="Home exercise program after right total knee arthroplasty (synthetic)",
                        document_date=doc_date, letterhead=lh, running_header=running,
                        footer_left="THH-PT-07 Home Exercise Program (Rev. 06/2026)", font_size=9.3)

    facts: list[dict] = []

    def F(fid, entity, quote, **fields):
        facts.append(dg.fact(fid, entity, quote, fields=fields))

    # ----- title and patient -----------------------------------------------------------
    doc.title_block("HOME EXERCISE PROGRAM (HEP)",
                    subtitle="Physical therapy after right total knee arthroplasty - updated program",
                    meta=[("Date issued", us(doc_date)), ("PT evaluation", us(pt["evaluation_date"])),
                          ("Therapist", therapist["name"]), ("Therapist phone", therapist["phone"])])
    name_line = (f"Patient: {patient['full_name']}  |  DOB: {patient['dob_display']}  |  Age: {patient['age']}"
                 f"  |  Sex: {patient['sex']}  |  HH Record: {hh_no}")
    doc.paragraph(name_line, "bold", fontSize=9.6)
    F("patient.identity", "patient", " ".join(name_line.split()),
      full_name=patient["full_name"], dob=patient["dob"], age=patient["age"],
      home_health_record_no=hh_no)
    doc.label_values([
        ("Diagnosis", f"{tka['name']} ({', '.join(tka['icd10'])})"),
        ("Surgery", f"{surgery['procedure']} on {us(surgery['date'])} - {surgeon['name']}"),
    ], columns=1, font_size=8.6, label_width=91)
    doc.label_values([
        ("Address", patient["address"]["single_line"]),
        ("Hospital MRN", patient["mrn"]),
        ("Certification", hh_episode["certification_period"].replace("2026-11-13", us("2026-11-13"))
         .replace("2027-01-11", us("2027-01-11"))),
        ("Physician", f"{surgeon['name']} (certifying)"),
    ], columns=2, font_size=8.6, label_width=91)

    # ----- plan --------------------------------------------------------------------------
    doc.heading("Your Physical Therapy Plan", 1)
    freq_line = (f"Plan of care: {pt['frequency_code']} - {pt['frequency']}, "
                 f"{t12(pt['visit_time'].split('-')[0]).replace(' AM', '')}-{t12(pt['visit_time'].split('-')[1])}, "
                 f"first visit {us(pt['first_visit'])}, last visit {us(pt['last_visit'])}.")
    doc.paragraph(freq_line)
    F("pt.plan", "physical_therapy_plan",
      f"{pt['frequency_code']} - {pt['frequency']}",
      frequency=pt["frequency"], frequency_code=pt["frequency_code"], visit_days=pt["visit_days"],
      visit_time=pt["visit_time"], first_visit=pt["first_visit"], last_visit=pt["last_visit"],
      evaluation_date=pt["evaluation_date"], hep_updated=pt["hep_updated"])
    doc.paragraph("After home therapy: " + pt["after_home_pt"].replace("2026-12-21", us("2026-12-21")) + ".")

    wb_line = "Weight bearing: " + pt["weight_bearing"]["summary_line"]
    doc.paragraph(wb_line, "bold")
    F("pt.weight_bearing", "physical_therapy_precaution", pt["weight_bearing"]["summary_line"],
      status=pt["weight_bearing"]["status"], device="rolling walker", side="right")

    hs = pt["hep_schedule"]
    hep_line = ("Exercise sessions twice a day: 9:30 AM on Tuesday, Thursday, Saturday and Sunday "
                "(on Monday, Wednesday and Friday the 10:30 AM PT visit replaces the morning session) "
                "and 4:45 PM every day.")
    assert t12("09:30") in hep_line and t12(hs["afternoon"].split()[0]) in hep_line
    doc.paragraph(hep_line)
    F("pt.hep_schedule", "exercise_schedule",
      "Exercise sessions twice a day: 9:30 AM on Tuesday, Thursday, Saturday and Sunday",
      sessions_per_day=hs["sessions_per_day"], morning=hs["morning"], afternoon=hs["afternoon"])
    doc.paragraph("Caregiver role during sessions: " + hs["caregiver_role"] + ".", "small")

    # ----- day at a glance -----------------------------------------------------------------
    walk = pt["walker_ambulation"]
    ankle = by_id(exercises, "pt.ankle_pumps")
    rows = [
        ["9:30 AM", "Tue, Thu, Sat, Sun", "Morning exercise session (exercises 1-8), then ice and elevate"],
        ["10:30-11:30 AM", "Mon, Wed, Fri", "Home PT visit (replaces the morning session), then ice and elevate"],
        [f"{t12(walk['times'][0])} and {t12(walk['times'][1])}", "Every day", "Walk with the rolling walker 5-10 minutes"],
        ["2:30 PM", "Every day", "Afternoon rest: elevate the right leg; heel prop 10 minutes"],
        ["4:45 PM", "Every day", "Afternoon exercise session (exercises 1-8), then ice and elevate"],
        [t12(walk["times"][2]), "Every day", "Walk with the rolling walker 5-10 minutes"],
        ["About 8:45 PM", "Every day", "Ankle pumps at bedtime (1 set of 20)"],
    ]
    assert "20:45" in ankle["schedule"] and ankle["reps"] == 20
    doc.heading("Your Day at a Glance", 2)
    doc.table(rows, header=["Time", "Days", "Activity"], col_widths=[0.2, 0.2, 0.6], font_size=8.6)

    # ----- goals ---------------------------------------------------------------------------
    doc.heading("Therapy Goals", 2)
    goal_rows = []
    for gid in pt["goals_fact_ids"]:
        g = goals[gid]
        goal_rows.append([g["goal"], us(g["target_date"])])
    doc.table(goal_rows, header=["Goal", "Target date"], col_widths=[0.82, 0.18], font_size=8.6)
    for gid in pt["goals_fact_ids"]:
        g = goals[gid]
        F(gid, "care_goal", f"{g['goal']} {us(g['target_date'])}", goal=g["goal"],
          target_date=g["target_date"], domain=g["domain"])

    doc.heading("Fall Prevention", 2)
    fr = safety["safety.fall_risk"]
    doc.paragraph(fr["summary_line"], "bold")
    doc.paragraph("If she falls: " + fr["measures"][-1].split(": ", 1)[1] + ".", "small")
    F("safety.fall_risk", "safety_precaution", fr["summary_line"], risk_level="High",
      measures=fr["measures"])

    # ----- exercises -------------------------------------------------------------------------
    doc.page_break()
    doc.heading("Your Exercises", 1)
    doc.paragraph("Move slowly and smoothly, breathe normally and do not hold your breath. Some discomfort "
                  "is expected; sharp pain is not. Lying exercises are done on the bed; seated exercises in a "
                  "firm chair with armrests. The right (operated) leg is shown in red. Caregiver, for every "
                  "exercise: " + ankle["caregiver_role"][0].lower() + ankle["caregiver_role"][1:] + ".", "small")
    for i, ex in enumerate(exercises, start=1):
        card, dose = exercise_card(doc, i, ex, doc_date)
        doc.add(KeepTogether([card]))
        doc.spacer(5)
        fields = {"name": ex["name"], "sets": ex["sets"], "reps": ex["reps"],
                  "hold_seconds": ex["hold_seconds"], "duration_minutes": ex["duration_minutes"],
                  "times_per_day": ex["times_per_day"], "equipment": ex["equipment"],
                  "position": ex["position"], "schedule": ex["schedule"], "start_date": ex["start_date"],
                  "assistance": "Standby supervision"}
        F(ex["fact_id"], "exercise", dose, **fields)

    # ----- walking, ice, elevation, precautions ------------------------------------------
    doc.page_break()
    doc.heading("Walking, Ice and Elevation", 1)
    walk_line = ("Walk with the rolling walker for 5-10 minutes 3 times a day "
                 f"({t12(walk['times'][0])}, {t12(walk['times'][1])} and {t12(walk['times'][2])}) "
                 "with standby supervision, and get up to walk at least every 1-2 hours while awake.")
    doc.paragraph("<b>Walking program.</b> " + dg.esc(walk_line) + " Caregiver: " + dg.esc(walk["details"][0].lower() + walk["details"][1:]))
    F("pt.walker_ambulation", "exercise", walk_line, times=walk["times"], duration_minutes="5-10",
      times_per_day=3, device="rolling walker", supervision="standby",
      frequency_while_awake="at least every 1-2 hours")
    ice = pt["icing"]
    doc.paragraph("<b>Ice.</b> " + dg.esc(ice["summary_line"]) + " " + dg.esc(ice["details"]))
    F("pt.icing", "therapy_instruction", ice["summary_line"], duration_minutes=20,
      when="after each exercise session and PT visit, and as needed for pain or swelling")
    elev = pt["elevation"]
    elev_details = elev["details"].replace("(14:30)", "(2:30 PM)")
    doc.paragraph("<b>Elevation.</b> " + dg.esc(elev["summary_line"]) + " " + dg.esc(elev_details))
    F("pt.elevation", "therapy_instruction", elev["summary_line"], times_per_day=3, duration_minutes=20,
      support="pillows under the calf and heel, never under the knee")

    doc.heading("Knee Precautions", 2)
    prec = pt["precautions"]
    doc.note(prec["summary_line"], title="Until your surgeon tells you otherwise", tone="warning")
    F("pt.precautions", "physical_therapy_precaution", prec["summary_line"], items=prec["items"])
    doc.bullets(prec["items"], style="small")

    doc.heading("Stairs", 2)
    st = pt["stairs"]
    doc.paragraph(st["summary_line"] + " " + st["details"])
    doc.paragraph("Remember: up with the good (left) leg, down with the operated (right) leg.", "italic")
    F("pt.stairs", "physical_therapy_precaution", st["summary_line"],
      entry="front entry, 3 steps, handrail on the right going up", up_first="left leg",
      down_first="right leg", caregiver_position="one step below")

    doc.heading("Pain Scores", 2)
    pain_line = ("Ask pain score 0-10 before and after each exercise session and at bedtime; "
                 "goal 3 or less at rest, 5 or less with exercise.")
    assert pain_line == pain["summary_line"]
    doc.paragraph(pain_line + " Write the scores in the exercise log.")
    F("monitor.pain", "monitoring", pain_line, scale="0-10", frequency=pain["frequency"],
      target=pain["target"])

    # ----- when to stop and call ------------------------------------------------------------
    doc.cond_page_break(170)
    doc.heading("When to Stop and Call", 1)
    stop = ankle["stop_if"]
    doc.paragraph(f"<b>Stop exercising and rest</b> if you have {dg.esc(stop[0].lower() + stop[1:])}. "
                  "Tell your therapist at the next visit, or call sooner if it does not settle.")
    dvt = safety["safety.dvt_pe"]
    doc.paragraph("<b>Blood clot warning signs.</b> " + dg.esc(dvt["summary_line"]))
    F("safety.dvt_pe", "safety_precaution", dvt["summary_line"],
      call_surgeon_same_day="new calf pain, swelling, redness or warmth",
      call_911="sudden shortness of breath, chest pain or coughing up blood")
    thr = pain["report_thresholds"][0]
    doc.paragraph("<b>Pain.</b> " + dg.esc(thr["condition"]) + ": " + dg.esc(thr["action"][0].lower() + thr["action"][1:]))
    inc = safety["safety.incision_infection"]
    doc.paragraph("<b>Incision.</b> " + dg.esc(inc["summary_line"]))
    doc.paragraph("<b>Emergency:</b> call 911 for chest pain, sudden shortness of breath, or a fall with injury.")

    # ----- visit schedule -----------------------------------------------------------------
    kt = doc.keep_together()
    kt.__enter__()
    doc.heading("Physical Therapy Visit Schedule", 2)
    appt_line = (f"Home PT Monday, Wednesday and Friday at {t12(appt['time'])} "
                 f"through {us(appt['last_visit'])}.")
    vt0, vt1 = pt["visit_time"].split("-")
    doc.paragraph(appt_line + f" Each visit lasts about {appt['duration_minutes']} minutes "
                  f"({vt0}-{t12(vt1)}).")
    import datetime as _dt
    # full 5-week calendar from the plan of care (Mon/Wed/Fri, first visit to last visit)
    first, last = _dt.date.fromisoformat(pt["first_visit"]), _dt.date.fromisoformat(pt["last_visit"])
    cal, d = [], first
    while d <= last:
        if d.strftime("%A") in pt["visit_days"]:
            cal.append(d)
        d += _dt.timedelta(days=1)
    assert [x.isoformat() for x in cal if x.isoformat() >= appt["dates"][0]] == appt["dates"]
    weeks: dict = {}
    for dd in cal:
        weeks.setdefault(dd - _dt.timedelta(days=dd.weekday()), []).append(dd.strftime("%a ") + us(dd.isoformat()))
    sched_rows = [[f"Week {i}", *v] for i, (k, v) in enumerate(weeks.items(), start=1)]
    doc.table(sched_rows, header=["Week", "Monday", "Wednesday", "Friday"],
              col_widths=[0.16, 0.28, 0.28, 0.28], font_size=8.6)
    F("appt.pt_home_visits", "appointment", appt_line, recurrence=appt["recurrence"], time=appt["time"],
      duration_minutes=appt["duration_minutes"], dates=appt["dates"], last_visit=appt["last_visit"],
      location=appt["location"])
    prep = appt["prep"].replace("08:00", "8:00 AM")
    doc.paragraph("Before each visit: " + prep[0].lower() + prep[1:] + ".", "small")
    kt.__exit__(None, None, None)

    # ----- contacts and signatures ----------------------------------------------------------
    doc.heading("Questions? Call Us", 2)
    contacts = [
        ["Physical therapist", therapist["name"], therapist["phone"], therapist["email"]],
        ["Agency office", agency["name"], agency["phone"], "Fax " + agency["fax"]],
        ["24-hour nurse line", agency["name"], agency["after_hours"], "Nights and weekends"],
        ["Surgeon's office", surgeon["name"], surgeon["phone"], "After hours " + surgeon["after_hours"]],
    ]
    doc.table(contacts, header=["Contact", "Name", "Phone", "Other"], col_widths=[0.2, 0.35, 0.17, 0.28],
              font_size=8.4)
    F("provider.pt_nwosu", "provider",
      f"Physical therapist {therapist['name']} {therapist['phone']} {therapist['email']}",
      name=therapist["name"], role="Home health physical therapist", phone=therapist["phone"],
      email=therapist["email"], organization=therapist["organization"])
    F("provider.home_health_thistlewood", "provider",
      f"Agency office {agency['name']} {agency['phone']} Fax {agency['fax']}",
      name=agency["name"], phone=agency["phone"], fax=agency["fax"],
      after_hours=agency["after_hours"], address=agency["address"])

    with doc.keep_together():
        doc.spacer(4)
        doc.paragraph("Program reviewed with the patient and caregiver; copy left in the home folder.", "small")
        doc.signature([
            {"label": "Physical therapist signature", "signature": "Rachel Nwosu", "name": therapist["name"],
             "date": us(doc_date)},
            {"label": "Patient or caregiver signature", "signature": "Maya R. Ellison",
             "name": patient["full_name"], "date": us(doc_date)},
        ])

    doc.heading("Exercise and Pain Log", 2)
    doc.paragraph("Week of: ______________     Bring this log to each PT visit. Pain 0 = no pain, 10 = worst pain.",
                  "small")
    log_rows = []
    for day in ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"):
        log_rows.append([day, "AM / PT visit", "", "", "", "", ""])
        log_rows.append(["", "PM (4:45 PM)", "", "", "", "", ""])
    doc.table(log_rows, header=["Day", "Session", "Pain before", "Pain after", "All exercises done",
                                "Iced 20 min", "Initials"],
              col_widths=[0.08, 0.17, 0.13, 0.13, 0.19, 0.15, 0.15], font_size=7.8, zebra=False)

    pages = doc.build()

    dg.finalize(DOC_ID, path=path, title=plan["title"], category=CATEGORY, document_date=doc_date,
                author=author, facts=facts)
    print(f"{filename}: {pages} pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
