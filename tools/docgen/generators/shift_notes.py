"""shift_notes: handwritten aide visit notes / family handover sheets, SCANNED (image-only PDF).

SYNTHETIC DEMONSTRATION RECORD - fictional patient - not for clinical use.

Four pre-printed Juniper Lane Home Care (Synthetic) "Aide Visit Note & Shift Handover" sheets
for the interim hourly visits on Mon 11/23, Tue 11/24, Wed 11/25 and Fri 11/27/2026 (no visit
on Thanksgiving, Thu 11/26). On each sheet:

* the daughter (Leah M. Park) writes a morning handover copied from her glucose/BP log
  (Segoe Print, dark ink),
* the hourly aide (Patrice Dumont, HHA) writes the visit notes (Ink Free, blue ink),
* Leah adds evening notes (blank on 11/27: the packet is dated 11/27 at the end of the visit).

Handwriting is drawn with handwriting TTFs so it is in the pre-scan text, then the PDF is
turned into an IMAGE-ONLY scan with docgen.scanify; the pre-scan text is the ground-truth
transcription (page_text). Every reading, time and value comes from
tools/docgen/canonical/maya.json (monitor.*.recent_readings, monitor.pain.recent,
monitor.bowel, pt_plan, appointments, history); the rest is routine narrative that changes no
canonical fact.
"""

from __future__ import annotations

import datetime as _dt
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
import _w6_common as w  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.utils import simpleSplit  # noqa: E402
from reportlab.pdfbase.pdfmetrics import stringWidth  # noqa: E402

DOC_ID = "shift_notes"
SEED = 20261127

PAGE_W, PAGE_H = 612.0, 792.0
LM, RM = 44.0, 568.0
LEAD = 15.6                      # ruled-line pitch

AIDE_INK = (0.10, 0.18, 0.55)    # blue ballpoint
FAM_INK = (0.12, 0.12, 0.16)     # black felt-tip
RULE = colors.Color(0.62, 0.72, 0.84)


def hhmm_day(iso: str) -> str:
    return _dt.date.fromisoformat(iso).strftime("%a")


def md(iso: str) -> str:
    d = _dt.date.fromisoformat(iso)
    return f"{d.month}/{d.day}"


# --------------------------------------------------------------------------------------
# canonical data -> per-day values
# --------------------------------------------------------------------------------------

def day_data(c: dict) -> dict:
    bg = w.by_id(c, "monitor.blood_glucose")["recent_readings"]
    bp = w.by_id(c, "monitor.blood_pressure")["recent_readings"]
    pain = w.by_id(c, "monitor.pain")["recent"]
    bowel = w.by_id(c, "monitor.bowel")
    out: dict[str, dict] = {}
    for r in bg:
        out.setdefault(r["date"], {}).setdefault("bg", {})[r["time"]] = r["value_mg_dl"]
    for r in bp:
        out.setdefault(r["date"], {})["bp"] = (r["time"], r["bp"], r["pulse"])
    for r in pain:
        out.setdefault(r["date"], {})["pain"] = r
    for d in out:
        out[d]["bm"] = d in bowel["recent_bowel_movements"]
    return out


def main() -> int:
    c = w.canon()
    pl = w.plan(c, DOC_ID)
    p, a = c["patient"], c["agency"]
    interim = a["interim_service"]
    days = day_data(c)
    gl = w.by_id(c, "monitor.blood_glucose")
    bpm = w.by_id(c, "monitor.blood_pressure")
    bowel = w.by_id(c, "monitor.bowel")
    oxy = w.by_id(c, "med.oxycodone")
    ptp = c["pt_plan"]
    pt_appt = w.by_id(c, "appt.pt_home_visits")
    postop = w.by_id(c, "appt.postop_2wk")
    postop_hist = w.by_id(c, "history.postop_2wk_visit")
    pa = w.by_id(c, "provider.ortho_pa_galloway")
    pt_name = w.by_id(c, "provider.pt_nwosu")["name"]
    rn = w.by_id(c, "provider.rn_carvalho")
    quad = w.by_id(c, "pt.quad_sets")
    heel = w.by_id(c, "pt.heel_slides")
    walk = w.by_id(c, "pt.walker_ambulation")
    oat = w.by_id(c, "food.oatmeal")
    soup = w.by_id(c, "food.lentil_soup")
    weight = w.by_id(c, "monitor.weight")
    cg = c["caregiver"]
    leah = w.by_id(c, "contact.leah_park")
    aide = interim["aide_name"]                       # "Patrice Dumont, HHA"
    aide_first = aide.split()[0]
    pt_first = pt_name.split()[0]                     # Rachel
    rn_first = rn["name"].split()[0]                  # Denise
    leah_first = leah["name"].split()[0]
    jordan = cg["name"]

    g_am, g_pm = gl["times"]                          # 07:15, 17:45
    bp_t = bpm["times"][0]                            # 07:20
    visit_from, visit_to = re.search(r"(\d\d:\d\d)-(\d\d:\d\d)", interim["schedule"]).groups()
    pt_from, pt_to = ptp["visit_time"].split("-")    # 10:30-11:30
    walk_t = walk["times"][0]                         # 12:00
    lunch_t = w.by_id(c, "diet.consistent_carb")["meal_times"]["lunch"]          # 12:30
    breakfast_t = w.by_id(c, "diet.consistent_carb")["meal_times"]["breakfast"]  # 08:00
    pm_ex = ptp["hep_schedule"]["afternoon"].split()[0]                    # 16:45
    am_ex = ptp["hep_schedule"]["morning"].split()[0]                      # 09:30
    m_wt = re.search(r"(\d+) lb on 2026-11-23", weight["baseline"])
    wt_1123 = m_wt.group(1)
    rom = re.search(r"range of motion (\d+-\d+) degrees", postop_hist["summary"]).group(1)
    asa_end = w.by_id(c, "med.aspirin")["end_date"]
    cs = ptp["current_status"]                       # 11/25 PT status
    flex = re.search(r"flexion (\d+) degrees", cs["knee_rom"]).group(1)
    feet = re.search(r"(\d+) feet", cs["ambulation"]).group(1)
    nurse_count = re.search(r"(\d+) tablets on (\d{4}-\d\d-\d\d)", oxy["on_hand"]["last_nurse_count"])
    assert nurse_count.group(2) == "2026-11-24"
    oxy_dose = oxy["dose"].split(" (")[0]            # 5 mg
    pt_next = ptp["remaining_visit_dates"][0]        # 2026-11-30
    pt_last = pt_appt["last_visit"]                  # 2026-12-18
    assert hhmm_day(postop["date"]) == "Mon" and postop["date"] == postop_hist["date"]
    assert postop["provider_fact_id"] == pa["fact_id"]

    def bg(d, t):
        return days[d]["bg"][t]

    def bp(d):
        return days[d]["bp"]

    def pn(d):
        return days[d]["pain"]

    def oxy_times(d):
        return pn(d)["oxycodone_doses"]

    D23, D24, D25, D26, D27 = (f"2026-11-{n}" for n in (23, 24, 25, 26, 27))
    assert oxy_times(D24) == [] and oxy_times(D26) == [] and oxy_times(D27) == []
    assert days[D24]["bm"] and days[D26]["bm"] and not days[D25]["bm"]
    assert bowel["last_bowel_movement"] == D26
    weekdays = {"Monday", "Wednesday", "Friday"}
    assert set(ptp["visit_days"]) == weekdays

    def bp_line(d):
        t, v, pulse = bp(d)
        return f"BP {t}: {v}, P {pulse}"

    def pt_visit_today(d):
        return _dt.date.fromisoformat(d).strftime("%A") in weekdays and d >= ptp["first_visit"]

    # ---------------------------------------------------------------- page content
    pages = []

    # Mon 11/23 ---------------------------------------------------------------------
    assert pt_visit_today(D23)
    pages.append(dict(
        date=D23, tasks={"Sponge bath", "Dressing", "Exercise reminder", "Walk w/ walker", "Ice / elevate",
                         "Meal prep", "Light housekeeping", "Laundry"},
        morning=[
            f"08:50  BG {g_am}: {bg(D23, g_am)}  -  {bp_line(D23)}  -  Wt {wt_1123} lb (Mon)",
            f"Breakfast {breakfast_t} - her usual {oat['item'].lower().replace(' with ', ' w/ ').replace(' and ', ' & ')}.",
            f"Post-op check w/ surgeon's PA at {postop['time']} today - I'm driving. Staples come out.",
        ],
        visit=[
            f"{visit_from} Arrived. Maya up in recliner, walker in reach, pendant on.",
            "Sponge bath at sink (seated). Helped w/ pants, socks + shoes (reacher, sock aid).",
            f"{pt_from}-{pt_to} PT visit ({pt_first}) - home exercise sheet updated today.",
            f"{pt_to} Iced R knee 20 min after PT, towel under pack. Skin OK after.",
            f"{walk_t} Walked w/ rolling walker 10 min, standby on her R side. Steady.",
            f"{lunch_t} Lunch: {soup['item'].lower().replace(' and ', ' & ').replace('vegetable', 'veg')} "
            f"(her recipe, no added salt) + water.",
            "Laundry (clothes + towels), dishes, counters, bed made. Walkways clear.",
            f"{visit_to} Left. {leah_first} taking Maya to {postop['time']} post-op appt.",
        ],
        evening=[
            f"21:00  Post-op visit {postop['time']} w/ {pa['name']}: staples out, Steri-Strips on.",
            f"Incision healing well - no redness or drainage. Knee ROM {rom}.",
            f"Continue aspirin thru {md(asa_end)} + home PT.",
            f"Oxycodone {oxy_dose} (1 tab) at {oxy_times(D23)[0]} before PM exercises.",
            f"{pm_ex} exercises - pain {pn(D23)['with_exercise']}/10 with exercise, {pn(D23)['rest']}/10 at rest. "
            f"Iced after.",
            f"BG {g_pm}: {bg(D23, g_pm)}.",
        ],
    ))

    # Tue 11/24 ---------------------------------------------------------------------
    assert not pt_visit_today(D24)
    pages.append(dict(
        date=D24, tasks={"Shower", "Dressing", "Exercise reminder", "Walk w/ walker", "Ice / elevate",
                         "Meal prep", "Light housekeeping"},
        morning=[
            f"08:55  BG {g_am}: {bg(D24, g_am)}  -  {bp_line(D24)}",
            "Slept OK - up once to the bathroom w/ walker.",
            f"Shower today please (Tues). {rn_first} (home health nurse) coming this AM.",
        ],
        visit=[
            f"{visit_from} Arrived. Shower on shower chair w/ handheld, her lavender soap.",
            "Hands-on help in/out, pendant on. Steri-Strips in place, incision dry.",
            f"{am_ex} Exercises: {quad['name'].lower()} {quad['sets']} x {quad['reps']}, hold {quad['hold_seconds']} sec"
            f"  -  {heel['name'].lower()} {heel['sets']} x {heel['reps']}, hold {heel['hold_seconds']} sec (strap).",
            f"+ rest of her sheet. Pain {pn(D24)['rest']}/10 before, {pn(D24)['with_exercise']}/10 after.",
            "Iced R knee 20 min after, leg up on pillows under calf + heel.",
            f"{rn_first} RN visit - pill organizer filled, oxycodone count {nurse_count.group(1)}.",
            f"{walk_t} Walk w/ walker 10 min, standby. {lunch_t} Lunch: roast chicken w/ rosemary + green beans.",
            "BM today (Maya reports).",
            f"{visit_to} Left - Maya resting in recliner, walker + phone in reach.",
        ],
        evening=[
            f"21:00  BG {g_pm}: {bg(D24, g_pm)}. No oxycodone today.",
            f"Pain {pn(D24)['rest']} rest / {pn(D24)['with_exercise']} exercise. Incision OK, calves OK.",
        ],
    ))

    # Wed 11/25 ---------------------------------------------------------------------
    assert pt_visit_today(D25)
    pages.append(dict(
        date=D25, tasks={"Sponge bath", "Dressing", "Exercise reminder", "Walk w/ walker", "Ice / elevate",
                         "Meal prep", "Light housekeeping"},
        morning=[
            f"08:50  BG {g_am}: {bg(D25, g_am)}  -  {bp_line(D25)}",
            f"PT at {pt_from} today. No oxycodone last night.",
        ],
        visit=[
            f"{visit_from} Arrived. Sponge bath at sink, helped dress lower body.",
            f"{pt_from}-{pt_to} PT ({pt_first}): knee bends to {flex}, walked {feet} ft w/ walker,",
            "3 front steps w/ rail - standby.",
            f"{pt_to} Iced R knee 20 min after PT.",
            "Cleaned bathroom, kitchen trash out, counters wiped.",
            f"{walk_t} Walk w/ walker 10 min, standby - hallway + kitchen.",
            f"{lunch_t} Lunch: leftover lentil soup + whole-grain toast. Plant time at the window.",
            f"{visit_to} Left.",
        ],
        evening=[
            f"21:00  BG {g_pm}: {bg(D25, g_pm)}. Pain {pn(D25)['rest']} rest / {pn(D25)['with_exercise']} exercise.",
            f"Oxycodone {oxy_dose} (1 tab) at {oxy_times(D25)[0]}.",
            "No BM today (BM yesterday).",
        ],
    ))

    # Fri 11/27 (covers Thanksgiving 11/26 in the morning handover) ---------------------
    assert pt_visit_today(D27)
    p26 = pn(D26)
    pages.append(dict(
        date=D27, tasks={"Shower", "Dressing", "Exercise reminder", "Walk w/ walker", "Ice / elevate",
                         "Meal prep", "Light housekeeping"},
        morning=[
            f"Thu {md(D26)} - Thanksgiving, no aide visit: BG {bg(D26, g_am)} / {bg(D26, g_pm)} (before supper),",
            f"BP {bp(D26)[1]} P {bp(D26)[2]}. BM yes. No oxycodone. Pain {p26['rest']} rest / {p26['with_exercise']} exercise.",
            f"Today:  BG {g_am}: {bg(D27, g_am)}  -  {bp_line(D27)}",
        ],
        visit=[
            f"{visit_from} Arrived. Shower on chair w/ handheld, hands-on in/out, pendant on.",
            f"{pt_from}-{pt_to} PT ({pt_first}). {pt_to} iced R knee 20 min after PT.",
            f"{walk_t} Walk w/ walker 10 min, standby. {lunch_t} Lunch: lentil soup - Maya helped chop veg, seated.",
            f"Pain {pn(D27)['rest']}/10 at rest, {pn(D27)['with_exercise']}/10 w/ exercise. "
            f"No oxycodone today (through {visit_to}).",
            f"Last BM Thu {md(bowel['last_bowel_movement'])} (per {leah_first}).",
            f"Last interim visit today (Mon-Fri {visit_from}-{visit_to} since {md(interim['start'])}). "
            f"No visit Thu {md(D26)} - Thanksgiving.",
            f"Next PT Mon {md(pt_next)} {pt_appt['time']} (Mon/Wed/Fri thru {md(pt_last)}).",
            f"{jordan} (live-in) starts Mon {md(cg['start_date'])} {cg['start_time']}. Good luck Maya!",
            f"{visit_to} Left.",
        ],
        evening=[],
    ))
    assert interim["end"] == D27 and _dt.date.fromisoformat(pt_next).strftime("%a") == "Mon"

    # ---------------------------------------------------------------- render
    lh = w.jlhc_letterhead(c, department="Hourly personal care - visit notes", tagline=None)
    src = dg.SCRATCH_DIR / "w6_shift_notes_source.pdf"
    author = f"{aide} ({a['name']}); family entries by {leah['name']}"
    cv = dg.open_canvas(src, title=pl["title"], author=author, document_date=pl["document_date"],
                        footer_left="JLHC Form VN-03 (Rev. 06/2026)   White: client binder   Yellow: office")
    f_aide, f_fam = dg.font("Handwriting"), dg.font("Print")
    reg, bold = dg.font("Arial"), dg.font("Arial-Bold")
    sig_aide = dg.handwriting_image("P. Dumont", font="Handwriting", px=64, color=(26, 46, 140), rotation=-2)
    sig_fam = dg.handwriting_image("L. Park", font="Print", px=60, color=(30, 30, 40), rotation=-1)

    def hand(x, y, s, who, size=None):
        cv.saveState()
        if who == "aide":
            cv.setFont(f_aide, size or 11.2)
            cv.setFillColor(colors.Color(*AIDE_INK))
        else:
            cv.setFont(f_fam, size or 9.0)
            cv.setFillColor(colors.Color(*FAM_INK))
        cv.drawString(x, y, s)
        cv.restoreState()

    def label(x, y, s, size=8.4, b=False):
        cv.saveState()
        cv.setFont(bold if b else reg, size)
        cv.setFillColor(colors.black)
        cv.drawString(x, y, s)
        cv.restoreState()
        return x + stringWidth(s, bold if b else reg, size)

    def field(x, y, lab, width, value=None, who="aide", size=None):
        lx = label(x, y, lab) + 3
        cv.saveState()
        cv.setStrokeColor(colors.Color(0.35, 0.35, 0.35))
        cv.setLineWidth(0.5)
        cv.line(lx, y - 2, lx + width, y - 2)
        cv.restoreState()
        if value:
            hand(lx + 3, y - 0.8, value, who, size)
        return lx + width

    def ruled_box(y_top, n, title, sub=None):
        """Box with a grey title strip and n ruled lines; returns (baselines, bottom)."""
        strip = 14.0
        h = strip + n * LEAD + 6
        cv.saveState()
        cv.setStrokeColor(colors.Color(0.3, 0.3, 0.3))
        cv.setLineWidth(0.8)
        cv.rect(LM, y_top - h, RM - LM, h, stroke=1, fill=0)
        cv.setFillColor(colors.Color(0.88, 0.92, 0.89))
        cv.rect(LM, y_top - strip, RM - LM, strip, stroke=0, fill=1)
        cv.line(LM, y_top - strip, RM, y_top - strip)
        cv.restoreState()
        label(LM + 5, y_top - 10, title, size=8.2, b=True)
        if sub:
            cv.saveState()
            cv.setFont(dg.font("Arial-Italic"), 7.2)
            cv.setFillColor(colors.Color(0.3, 0.3, 0.3))
            cv.drawRightString(RM - 5, y_top - 10, sub)
            cv.restoreState()
        baselines = []
        cv.saveState()
        cv.setStrokeColor(RULE)
        cv.setLineWidth(0.45)
        for i in range(n):
            yl = y_top - strip - (i + 1) * LEAD
            cv.line(LM + 4, yl, RM - 4, yl)
            baselines.append(yl + 2.6)
        cv.restoreState()
        return baselines, y_top - h

    def write_lines(baselines, entries, who):
        """Write entries on consecutive ruled lines; long entries wrap with an indent."""
        fnt, size = (f_aide, 11.2) if who == "aide" else (f_fam, 9.0)
        i = 0
        for k, e in enumerate(entries):
            parts = simpleSplit(e, fnt, size, RM - LM - 26)
            for j, part in enumerate(parts):
                if i >= len(baselines):
                    raise SystemExit(f"shift_notes: not enough ruled lines for {who} entries")
                jit = ((k * 7 + j * 3) % 5 - 2) * 0.9      # deterministic, small left-margin wobble
                hand(LM + 9 + (14 if j else 0) + jit, baselines[i], part, who, size)
                i += 1
        return i

    task_names = ["Shower", "Sponge bath", "Dressing", "Grooming", "Toileting assist", "Exercise reminder",
                  "Walk w/ walker", "Ice / elevate", "Meal prep", "Light housekeeping", "Laundry", "Errands"]

    for pg in pages:
        d = pg["date"]
        bottom = dg.draw_letterhead(cv, lh, PAGE_W, PAGE_H, top=26, left=LM, right=PAGE_W - RM)
        y = bottom - 14
        label(LM, y, "AIDE VISIT NOTE & SHIFT HANDOVER", size=13, b=True)
        cv.saveState()
        cv.setFont(reg, 7.5)
        cv.drawRightString(RM, y, "Write in ink. Times in 24-hour clock. Call the office with any change in condition.")
        cv.restoreState()
        y -= 22
        field(LM, y, "Client:", 150, p["full_name"])
        field(LM + 196, y, "DOB:", 74, p["dob_display"])
        field(LM + 318, y, "Client ID:", 116, a["client_id"])
        y -= 19
        field(LM, y, "Date:", 76, w.us(d))
        field(LM + 120, y, "Day:", 34, hhmm_day(d))
        field(LM + 196, y, "Time in:", 44, visit_from)
        field(LM + 318, y, "Time out:", 44, visit_to)
        y -= 19
        field(LM, y, "Aide:", 150, aide)
        x = label(LM + 196, y, "Service:") + 6
        for opt, on in (("Hourly", True), ("Live-in", False), ("Respite", False)):
            x = dg.draw_checkbox(cv, x, y, on, size=8.4, label=opt, font_name=reg, mark="check",
                                 mark_color=colors.Color(*AIDE_INK)) + 10
        y -= 12

        n_morning = 4 if len(pg["morning"]) <= 3 else 5
        bl, y = ruled_box(y, n_morning, "FAMILY / MORNING HANDOVER", "written by family or the previous caregiver")
        write_lines(bl, pg["morning"], "fam")

        # tasks
        y -= 8
        strip = 14.0
        rows = 3
        h = strip + rows * 15 + 6
        cv.saveState()
        cv.setStrokeColor(colors.Color(0.3, 0.3, 0.3))
        cv.setLineWidth(0.8)
        cv.rect(LM, y - h, RM - LM, h, stroke=1, fill=0)
        cv.setFillColor(colors.Color(0.88, 0.92, 0.89))
        cv.rect(LM, y - strip, RM - LM, strip, stroke=0, fill=1)
        cv.line(LM, y - strip, RM, y - strip)
        cv.restoreState()
        label(LM + 5, y - 10, "TASKS COMPLETED (check all that apply)", size=8.2, b=True)
        colw = (RM - LM - 12) / 4
        for i, t in enumerate(task_names):
            r_, c_ = divmod(i, 4)
            dg.draw_checkbox(cv, LM + 8 + c_ * colw, y - strip - 12 - r_ * 15, t in pg["tasks"], size=8.4,
                             label=t, font_name=reg, mark="check", mark_color=colors.Color(*AIDE_INK))
        y -= h + 8

        bl, y = ruled_box(y, 11, "VISIT NOTES / OBSERVATIONS (aide)", "time - what was done - how the client did")
        write_lines(bl, pg["visit"], "aide")
        y -= 8
        bl, y = ruled_box(y, 7, "EVENING NOTES / HANDOVER (family)", "readings after the visit, medicines, concerns")
        if pg["evening"]:
            write_lines(bl, pg["evening"], "fam")

        # signatures
        y -= 26
        label(LM, y, "Aide signature:")
        cv.setStrokeColor(colors.Color(0.35, 0.35, 0.35))
        cv.setLineWidth(0.5)
        cv.line(LM + 64, y - 2, LM + 210, y - 2)
        cv.drawImage(dg._image_reader(sig_aide), LM + 70, y - 3, width=72, height=72 * sig_aide.height / sig_aide.width,
                     mask="auto")
        label(LM + 232, y, "Client / family initials:")
        cv.line(LM + 324, y - 2, LM + 390, y - 2)
        if pg["evening"] or d == D27:
            cv.drawImage(dg._image_reader(sig_fam), LM + 330, y - 3, width=48,
                         height=48 * sig_fam.height / sig_fam.width, mask="auto")
        label(LM + 404, y, "Office review:")
        cv.line(LM + 462, y - 2, RM, y - 2)
        cv.showPage()
    cv.save()

    path = dg.packet_path(pl["filename"])
    texts = dg.scanify(src, path, seed=SEED, dpi=150, style="scan", max_rotation=1.2,
                       paper_tone=(240, 238, 230), noise=5.5, blur=0.5, jpeg_quality=68, speckles=45,
                       title=pl["title"], author=author, document_date=pl["document_date"])

    # ---------------------------------------------------------------- facts
    F = dg.fact
    soup_txt = soup["item"].lower().replace(" and ", " & ").replace("vegetable", "veg")
    oat_txt = oat["item"].lower().replace(" with ", " w/ ").replace(" and ", " & ")
    bg_doc = [{"date": dd, "time": t, "value_mg_dl": v}
              for dd in (D23, D24, D25, D26, D27) for t, v in sorted(days[dd]["bg"].items())]
    bp_doc = [{"date": dd, "time": bp(dd)[0], "bp": bp(dd)[1], "pulse": bp(dd)[2]}
              for dd in (D23, D24, D25, D26, D27)]
    pain_doc = [{"date": dd, "rest": pn(dd)["rest"], "with_exercise": pn(dd)["with_exercise"]}
                for dd in (D23, D24, D25, D26, D27)]
    facts = [
        F("patient.identity", "patient", f"Client: {p['full_name']} DOB: {p['dob_display']}", page=1,
          full_name=p["full_name"], dob=p["dob"], client_id=a["client_id"]),
        F("agency.interim_hourly_service", "agency",
          f"Last interim visit today (Mon-Fri {visit_from}-{visit_to} since {md(interim['start'])}). "
          f"No visit Thu {md(D26)} - Thanksgiving.", page=4,
          schedule=interim["schedule"], start=interim["start"], end=interim["end"], aide_name=aide,
          no_visit="2026-11-26 (Thanksgiving)"),
        F("monitor.blood_glucose", "monitoring", f"BG {g_am}: {bg(D23, g_am)}", page=1,
          type="Fingerstick blood glucose", times=gl["times"], readings=bg_doc, source="Leah's log"),
        F("monitor.blood_pressure", "monitoring", bp_line(D23), page=1,
          type="Home blood pressure", time=bp_t, readings=bp_doc),
        F("monitor.pain", "monitoring",
          f"pain {pn(D23)['with_exercise']}/10 with exercise, {pn(D23)['rest']}/10 at rest", page=1,
          scale="0-10", recent=pain_doc),
        F("monitor.bowel", "monitoring", f"Last BM Thu {md(bowel['last_bowel_movement'])} (per {leah_first}).",
          page=4, last_bowel_movement=bowel["last_bowel_movement"],
          bowel_movements_recorded=bowel["recent_bowel_movements"]),
        F("med.oxycodone", "medication",
          f"Oxycodone {oxy_dose} (1 tab) at {oxy_times(D23)[0]} before PM exercises.", page=1,
          name="Oxycodone", dose=oxy["dose"], prn=True,
          doses_recorded=[{"date": dd, "time": t} for dd in (D23, D24, D25, D26, D27) for t in oxy_times(dd)],
          tablets_counted={"date": "2026-11-24", "count": int(nurse_count.group(1)), "by": rn["name"]}),
        F("appt.pt_home_visits", "appointment",
          f"Next PT Mon {md(pt_next)} {pt_appt['time']} (Mon/Wed/Fri thru {md(pt_last)}).", page=4,
          type=pt_appt["type"], recurrence=pt_appt["recurrence"], time=pt_appt["time"], next_visit=pt_next,
          last_visit=pt_last, provider=pt_name),
        F("history.postop_2wk_visit", "history",
          f"Post-op visit {postop['time']} w/ {pa['name']}: staples out, Steri-Strips on. "
          f"Incision healing well - no redness or drainage. Knee ROM {rom}.", page=1,
          date=postop["date"], time=postop["time"], provider=pa["name"],
          outcome="Staples removed, Steri-Strips applied; incision healing well with no redness or drainage",
          knee_rom_degrees=rom, aspirin_through=asa_end),
        F("pt.icing", "pt", f"Iced R knee 20 min after PT, towel under pack.", page=1,
          duration_minutes=20, site="right knee", when="after exercise sessions and PT visits"),
        F("pt.quad_sets", "exercise",
          f"{quad['name'].lower()} {quad['sets']} x {quad['reps']}, hold {quad['hold_seconds']} sec", page=2,
          name=quad["name"], sets=quad["sets"], reps=quad["reps"], hold_seconds=quad["hold_seconds"],
          session=am_ex),
        F("pt.heel_slides", "exercise",
          f"{heel['name'].lower()} {heel['sets']} x {heel['reps']}, hold {heel['hold_seconds']} sec (strap)", page=2,
          name=heel["name"], sets=heel["sets"], reps=heel["reps"], hold_seconds=heel["hold_seconds"],
          equipment="Strap", session=am_ex),
        F("pt.walker_ambulation", "pt", f"{walk_t} Walked w/ rolling walker 10 min, standby on her R side.", page=1,
          time=walk_t, duration_minutes=10, device="Rolling walker", supervision="Standby"),
        F("food.oatmeal", "food_preference", f"her usual {oat_txt}", page=1,
          item=oat["item"], preference="like", meal="Breakfast"),
        F("food.lentil_soup", "food_preference", f"{soup_txt} (her recipe, no added salt)", page=1,
          item=soup["item"], preference="like", notes=soup["notes"]),
    ]
    dg.finalize(DOC_ID, path=path, title=pl["title"], category=pl["category"],
                document_date=pl["document_date"], author=author, facts=facts, scanned=True, page_text=texts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
