"""appointment_letter: mailed appointment letter + orthopedic appointment card (SCANNED).

SYNTHETIC DEMONSTRATION RECORD - fictional patient - not for clinical use.

Page 1: letter from Pleasant Ridge Primary Care (Synthetic), dated 2026-11-19, listing the
fasting blood test, the PCP follow-up and the diabetic eye exam, with Dr. Lindqvist's
fasting instructions printed verbatim from appt.fasting_labs.prescriber_instructions.
The letter was mailed tri-folded, so faint fold creases cross the page.
Page 2: front and back of the Wrenfield Orthopedics appointment card for the 6-week visit,
laid on the scanner glass; the appointment details are filled in by hand (Ink Free text,
so they stay in the transcription).

The page is drawn as a normal PDF in _scratch and then turned into an IMAGE-ONLY scan with
docgen.scanify (slight skew, grey paper, noise, JPEG); the pre-scan text is the manifest's
ground-truth transcription. Every patient fact comes from tools/docgen/canonical/maya.json.
"""

from __future__ import annotations

import datetime as _dt
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))

import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.utils import simpleSplit  # noqa: E402
from reportlab.pdfbase.pdfmetrics import stringWidth  # noqa: E402

DOC_ID = "appointment_letter"
CATEGORY = "appointment_letter"
SEED = 20261119

PAGE_W, PAGE_H = 612.0, 792.0
L, R = 66.0, 546.0          # letter text column
INK = (0.08, 0.16, 0.50)    # blue ballpoint for the handwritten card entries


def by_id(items, fid):
    for it in items:
        if it.get("fact_id") == fid:
            return it
    raise KeyError(fid)


def long_date(iso: str) -> str:
    d = _dt.date.fromisoformat(iso)
    return f"{d:%A}, {d:%B} {d.day}, {d.year}"


def letter_date(iso: str) -> str:
    d = _dt.date.fromisoformat(iso)
    return f"{d:%B} {d.day}, {d.year}"


def time12(hhmm: str) -> str:
    h, m = (int(x) for x in hhmm.split(":"))
    return f"{h % 12 or 12}:{m:02d} {'AM' if h < 12 else 'PM'}"


def short_us(iso: str) -> str:
    d = _dt.date.fromisoformat(iso)
    return f"{d.month}/{d.day}/{d.year % 100:02d}"


# ------------------------------------------------------------------------------------------
# page 1: PCP letter
# ------------------------------------------------------------------------------------------

def draw_letter(c, cn: dict, plan: dict) -> None:
    pt_ = cn["patient"]
    provs = cn["providers"]
    appts = cn["appointments"]
    pcp = by_id(provs, "provider.pcp_lindqvist")
    lab = by_id(provs, "provider.lab_wrenfield")
    eye = by_id(provs, "provider.eye_farouk")
    fl = by_id(appts, "appt.fasting_labs")
    fu = by_id(appts, "appt.pcp_followup")
    ex = by_id(appts, "appt.eye_exam")

    reg, bold, ital = dg.font("Calibri"), dg.font("Calibri-Bold"), dg.font("Calibri-Italic")
    body, lead = 10.0, 12.6
    green = colors.HexColor("#2F5D50")

    # faint creases from the tri-fold (vector lines, drawn first so text sits on top)
    c.saveState()
    for yy in (PAGE_H * 2 / 3, PAGE_H / 3):
        c.setStrokeColor(colors.Color(0.80, 0.80, 0.80))
        c.setLineWidth(0.5)
        c.line(0, yy, PAGE_W, yy)
        c.setStrokeColor(colors.Color(0.93, 0.93, 0.93))
        c.setLineWidth(2.2)
        c.line(0, yy - 1.6, PAGE_W, yy - 1.6)
    c.restoreState()

    street, rest = pcp["address"].split(", Suite ")
    suite, city = rest.split(", ", 1)
    lh = dg.Letterhead(org=pcp["organization"], department="Internal Medicine  |  Primary Care",
                       address_lines=[f"{street}, Suite {suite}", city], phone=pcp["phone"], fax=pcp["fax"],
                       logo="leaf", color="#2F5D50", accent="#8DB9A6", style="classic", font=reg)
    y = dg.draw_letterhead(c, lh, PAGE_W, PAGE_H, top=36, left=L, right=PAGE_W - R) - 22

    def text(x, yy, s, f=reg, size=body, color=colors.black):
        c.saveState()
        c.setFont(f, size)
        c.setFillColor(color)
        c.drawString(x, yy, s)
        c.restoreState()

    def wrap(s, x, yy, width, f=reg, size=body, leading=lead):
        return dg.draw_wrapped(c, s, x, yy, width, font_name=f, size=size, leading=leading)

    text(L, y, letter_date(plan["document_date"]))
    y -= 30
    addr = pt_["address"]
    for s in (pt_["full_name"], addr["street"], f"{addr['city']}, {addr['state']} {addr['zip']}"):
        text(L, y, s)
        y -= lead
    y -= 12
    text(L, y, "RE: Your upcoming appointments and fasting blood test", f=bold)
    y -= lead
    text(L, y, f"Patient: {pt_['full_name']}  |  Date of birth: {pt_['dob_display']}  |  "
               f"Primary care physician: {pcp['name']}", size=9.2, color=colors.HexColor("#333333"))
    y -= 20
    text(L, y, f"Dear Ms. {pt_['last_name']},")
    y -= 17
    y = wrap("We hope your recovery from knee surgery is going well. The appointments below have been scheduled "
             "for you. Please keep this letter with your calendar and bring it with you to each visit.", L, y, R - L)
    y -= 8

    # section heading
    text(L, y, "YOUR UPCOMING APPOINTMENTS", f=bold, size=10.5, color=green)
    c.saveState()
    c.setStrokeColor(green)
    c.setLineWidth(0.8)
    c.line(L, y - 4, R, y - 4)
    c.restoreState()
    y -= 20

    def block(yy, lines):
        """Appointment block: a green bar at the left, then full-width lines (text, font)."""
        top = yy + 9
        for s, f in lines:
            yy = wrap(s, L + 11, yy, R - L - 11, f=f, size=9.6, leading=11.8)
        c.saveState()
        c.setFillColor(green)
        c.rect(L, yy + 8, 3, top - (yy + 8), stroke=0, fill=1)
        c.restoreState()
        return yy - 9

    tests = fl["tests"]
    low = [t if t.startswith("Hemoglobin A1c") else t[0].lower() + t[1:] for t in tests]
    low = [t[0].lower() + t[1:] if t.startswith("Hemoglobin") else t for t in low]
    tests_line = ", ".join(low[:-1]) + " and " + low[-1]
    lab_name, lab_site = lab["name"].split(" - ")
    y = block(y, [
        (f"{long_date(fl['date'])} at {time12(fl['time'])} - Fasting blood test (about "
         f"{fl['duration_minutes']} minutes)", bold),
        (f"{lab_name} - {lab_site}, {lab['address']} - {lab['phone']}", reg),
        (f"Tests ordered by Dr. {pcp['name'].split(',')[0].split()[-1]}: {tests_line}. Please read the fasting "
         "instructions below.", reg),
        ("Please bring your Medicare card and photo ID.", reg),
    ])
    pur = fu["purpose"].split("; ")
    y = block(y, [
        (f"{long_date(fu['date'])} at {time12(fu['time'])} (please arrive by {time12(fu['arrive_by'])}) - "
         f"Follow-up visit with {pcp['name']}", bold),
        (f"{pcp['organization']}, {pcp['address']} - {pcp['phone']}", reg),
        (f"{pur[0]}: we will review your fasting lab results, check your diabetes and blood pressure, and review "
         f"your medicines (about {fu['duration_minutes']} minutes).", reg),
        ("Please bring your glucose and blood pressure log, all medicine bottles including over-the-counter ones, "
         "your walker, your 2 PM acetaminophen dose and a list of questions.", reg),
    ])
    y = block(y, [
        (f"{long_date(ex['date'])} at {time12(ex['time'])} - Annual dilated diabetic eye exam with {eye['name']}",
         bold),
        (f"{eye['organization']}, {eye['address']} - {eye['phone']}", reg),
        ("Dr. Lindqvist has referred you for this exam, which takes about 90 minutes. Your pupils will be dilated "
         "and your vision will be blurry for 4-6 hours, so please arrange for someone to drive you.", reg),
        ("Please bring your current glasses, sunglasses and your 2 PM acetaminophen dose.", reg),
    ])

    # fasting instruction box (the prescriber's wording, verbatim)
    y -= 2
    instr = fl["prescriber_instructions"]
    size, leading = 9.8, 12.3
    lines = simpleSplit(instr, reg, size, R - L - 20)
    box_h = 16 + 14 + len(lines) * leading + 4
    c.saveState()
    c.setFillColor(colors.Color(0.95, 0.95, 0.95))
    c.setStrokeColor(colors.Color(0.25, 0.25, 0.25))
    c.setLineWidth(0.9)
    c.rect(L, y - box_h + 12, R - L, box_h, stroke=1, fill=1)
    c.restoreState()
    yy = y - 3
    text(L + 10, yy, "IMPORTANT - INSTRUCTIONS FOR YOUR FASTING BLOOD TEST", f=bold, size=10.2)
    yy -= 16
    c.saveState()
    c.setFont(reg, size)
    for ln in lines:
        c.drawString(L + 10, yy, ln)
        yy -= leading
    c.restoreState()
    y = y - box_h - 8

    y = wrap(f"If you need to cancel or reschedule an appointment, or if you have any questions, please call our "
             f"office at {pcp['phone']}. After hours, call {pcp['after_hours']} to reach the on-call clinician.",
             L, y, R - L)
    y -= 6
    text(L, y, "Sincerely,")
    sig = dg.handwriting_image("Grace Lindqvist", font="Script", px=72, color=(25, 35, 95), rotation=-2)
    sh = 24
    c.drawImage(dg._image_reader(sig), L - 2, y - 32, width=sh * sig.width / sig.height, height=sh, mask="auto")
    y -= 40
    text(L, y, pcp["name"], f=bold)
    y -= lead
    text(L, y, "Internal Medicine - Primary Care")
    if y < 60:
        raise SystemExit(f"letter runs into the footer (last baseline {y:.1f})")
    text(L, 38, "PRPC form APPT-01 (Rev. 05/2025)", f=ital, size=6.8, color=colors.HexColor("#666666"))


# ------------------------------------------------------------------------------------------
# page 2: orthopedic appointment card (front and back on the scanner glass)
# ------------------------------------------------------------------------------------------

def card_outline(c, x, y_top, w, h):
    c.saveState()
    c.setFillColor(colors.Color(0.80, 0.80, 0.80))
    c.roundRect(x + 2.2, y_top - h - 2.2, w, h, 6, stroke=0, fill=1)
    c.setFillColor(colors.white)
    c.setStrokeColor(colors.Color(0.45, 0.45, 0.45))
    c.setLineWidth(0.7)
    c.roundRect(x, y_top - h, w, h, 6, stroke=1, fill=1)
    c.restoreState()


def hand(c, x, baseline, s, size=12.5):
    c.saveState()
    c.setFont(dg.font("Handwriting"), size)
    c.setFillColor(colors.Color(*INK))
    c.drawString(x, baseline, s)
    c.restoreState()


def fill_line(c, x, baseline, label, width, value=None, size=8.2, hx=None):
    """Printed label + underline; optional handwritten value on the line. Returns end x."""
    reg = dg.font("Arial")
    c.saveState()
    c.setFont(reg, size)
    c.setFillColor(colors.black)
    c.drawString(x, baseline, label)
    lx = x + stringWidth(label, reg, size) + 3
    c.setStrokeColor(colors.Color(0.3, 0.3, 0.3))
    c.setLineWidth(0.5)
    c.line(lx, baseline - 2, lx + width, baseline - 2)
    c.restoreState()
    if value:
        # 11.5 pt Ink Free sitting 1.2 pt below the label baseline keeps the glyph tops within
        # pdfplumber's 3 pt line tolerance, so label and handwritten value read as one line
        hand(c, (hx if hx is not None else lx + 4), baseline - 1.2, value, size=11.5)
    return lx + width


def draw_card(c, cn: dict) -> None:
    pt_ = cn["patient"]
    provs = cn["providers"]
    a6 = by_id(cn["appointments"], "appt.ortho_6wk")
    ortho = by_id(provs, "provider.ortho_feldhaus")
    pa = by_id(provs, "provider.ortho_pa_galloway")
    reg, bold, ital = dg.font("Arial"), dg.font("Arial-Bold"), dg.font("Arial-Italic")
    navy = colors.HexColor("#123D6A")

    # ---------------- front -------------------------------------------------------------
    x0, top, w, h = 58.0, 742.0, 396.0, 214.0
    card_outline(c, x0, top, w, h)
    c.saveState()
    p = c.beginPath()
    p.roundRect(x0, top - h, w, h, 6)
    c.clipPath(p, stroke=0, fill=0)
    c.setFillColor(navy)
    c.rect(x0, top - 34, w, 34, stroke=0, fill=1)
    c.restoreState()
    dg.draw_logo(c, "shield", x0 + 10, top - 29, 24, "#FFFFFF", "#5B8FC7")
    c.saveState()
    c.setFillColor(colors.white)
    c.setFont(bold, 11.2)
    c.drawString(x0 + 42, top - 15, ortho["organization"])
    c.setFont(reg, 7.4)
    c.drawString(x0 + 42, top - 26, "Joint Replacement Service")
    c.restoreState()

    c.saveState()
    c.setFont(reg, 7.6)
    c.setFillColor(colors.HexColor("#222222"))
    c.drawString(x0 + 12, top - 47, f"{ortho['address']}  |  Tel {ortho['phone']}  |  Fax {ortho['fax']}")
    c.setFont(ital, 7.6)
    c.drawString(x0 + 12, top - 58, f"{ortho['name']}   |   {pa['name']}")
    c.setFont(bold, 10.5)
    c.setFillColor(navy)
    c.drawString(x0 + 12, top - 78, "APPOINTMENT REMINDER")
    c.setStrokeColor(navy)
    c.setLineWidth(0.6)
    c.line(x0 + 12, top - 82, x0 + w - 12, top - 82)
    c.restoreState()

    by = top - 102
    fill_line(c, x0 + 12, by, "Patient", 300, f"{pt_['first_name']} {pt_['last_name']}")
    by -= 22
    fill_line(c, x0 + 12, by, "has an appointment with", 220, f"Dr. {ortho['name'].split(',')[0].split()[-1]}")
    by -= 24
    xx = x0 + 12
    day = a6["day"][:3]
    for dname in ("Mon", "Tue", "Wed", "Thu", "Fri"):
        xx = dg.draw_checkbox(c, xx, by, dname == day, size=8.6, label=dname, font_name=reg, mark="check",
                              mark_color=colors.Color(*INK)) + 12
    by -= 24
    hh = time12(a6["time"])
    xx = fill_line(c, x0 + 12, by, "Date", 92, short_us(a6["date"]))
    xx = fill_line(c, xx + 12, by, "Time", 70, hh.split()[0])
    xx += 10
    for ap in ("AM", "PM"):
        xx = dg.draw_checkbox(c, xx, by, hh.endswith(ap), size=8.6, label=ap, font_name=reg, mark="check",
                              mark_color=colors.Color(*INK)) + 10
    c.saveState()
    c.setFont(reg, 7.0)
    c.setFillColor(colors.HexColor("#333333"))
    c.drawString(x0 + 12, top - h + 14,
                 f"If you are unable to keep this appointment, please call {ortho['phone']}.")
    c.restoreState()

    # ---------------- back --------------------------------------------------------------
    h = 238.0
    x1, top2 = 64.0, top - 214.0 - 34
    card_outline(c, x1, top2, w, h)
    c.saveState()
    c.setFont(bold, 10.2)
    c.setFillColor(navy)
    c.drawString(x1 + 14, top2 - 22, "BEFORE YOUR VISIT")
    c.setFont(reg, 7.6)
    c.setFillColor(colors.HexColor("#333333"))
    c.drawString(x1 + 14, top2 - 34, "Notes from our office:")
    c.restoreState()
    notes = [
        "6-week post-op check + knee X-rays",
        f"Arrive {time12(a6['arrive_by'])} for X-rays (20 min early)",
        "Wear shorts or loose pants",
        "Bring walker, med list, PT range-of-motion #s, questions",
        "Morning acetaminophen as usual",
    ]
    ny = top2 - 56
    c.saveState()
    c.setStrokeColor(colors.Color(0.55, 0.55, 0.55))
    c.setLineWidth(0.45)
    for k in range(6):
        c.line(x1 + 14, ny - 2 - k * 25, x1 + w - 14, ny - 2 - k * 25)
    c.restoreState()
    for k, s in enumerate(notes):
        hand(c, x1 + 18, ny + 0.5 - k * 25, s, size=12)
    c.saveState()
    c.setFont(reg, 7.0)
    c.setFillColor(colors.HexColor("#333333"))
    c.drawString(x1 + 14, top2 - h + 14,
                 f"Questions after hours: call {ortho['after_hours']}. For an emergency, call 911.")
    c.restoreState()


def main() -> int:
    cn = dg.load_canonical()
    plan = next(d for d in cn["documents"] if d["doc_id"] == DOC_ID)
    date = plan["document_date"]
    pt_ = cn["patient"]
    provs = cn["providers"]
    appts = cn["appointments"]
    pcp = by_id(provs, "provider.pcp_lindqvist")
    lab = by_id(provs, "provider.lab_wrenfield")
    eye = by_id(provs, "provider.eye_farouk")
    ortho = by_id(provs, "provider.ortho_feldhaus")
    fl = by_id(appts, "appt.fasting_labs")
    fu = by_id(appts, "appt.pcp_followup")
    ex = by_id(appts, "appt.eye_exam")
    a6 = by_id(appts, "appt.ortho_6wk")
    author = f"{pcp['name']}, {pcp['organization']}"

    src = dg.SCRATCH_DIR / "w1_appointment_letter_source.pdf"
    c = dg.open_canvas(src, title=plan["title"], author=author, document_date=date, page_numbers=False)
    draw_letter(c, cn, plan)
    c.showPage()
    draw_card(c, cn)
    c.showPage()
    c.save()

    path = dg.packet_path(plan["filename"])
    texts = dg.scanify(src, path, seed=SEED, dpi=150, style="scan", max_rotation=1.1,
                       paper_tone=(236, 235, 230), noise=6.0, blur=0.6, jpeg_quality=66, speckles=60,
                       title=plan["title"], author=author, document_date=date)

    addr = pt_["address"]
    pur = fu["purpose"]
    facts = [
        dg.fact("patient.identity", "patient", f"Patient: {pt_['full_name']} | Date of birth: {pt_['dob_display']}",
                page=1, full_name=pt_["full_name"], dob=pt_["dob"]),
        dg.fact("patient.address", "patient", f"{addr['street']} {addr['city']}, {addr['state']} {addr['zip']}",
                page=1, street=addr["street"], city=addr["city"], state=addr["state"], zip=addr["zip"]),
        dg.fact("appt.fasting_labs", "appointment",
                "Fasting blood test on Thursday, December 3, 2026 at 7:30 AM. Do not eat or drink anything except "
                "plain water after 9:30 PM on Wednesday, December 2.",
                page=1, date=fl["date"], day=fl["day"], time=fl["time"], duration_minutes=fl["duration_minutes"],
                location=fl["location"], tests=fl["tests"], fasting_required=True, fast_start=fl["fast_start"],
                allowed_while_fasting=fl["allowed_while_fasting"],
                hold_until_after_draw=["Glipizide", "Metformin"], bring=list(fl["bring"]),
                after_draw=fl["after_draw"], pre_draw_glucose_rule=fl["pre_draw_glucose_rule"],
                prescriber_instructions=fl["prescriber_instructions"], ordered_by=pcp["name"]),
        dg.fact("appt.pcp_followup", "appointment",
                f"{long_date(fu['date'])} at {time12(fu['time'])} (please arrive by {time12(fu['arrive_by'])}) - "
                f"Follow-up visit with {pcp['name']}",
                page=1, date=fu["date"], day=fu["day"], time=fu["time"], arrive_by=fu["arrive_by"],
                duration_minutes=fu["duration_minutes"], provider=pcp["name"], location=fu["location"],
                purpose=pur, bring=fu["prep"].replace("Bring ", "")),
        dg.fact("appt.eye_exam", "appointment",
                f"{long_date(ex['date'])} at {time12(ex['time'])} - Annual dilated diabetic eye exam with "
                f"{eye['name']}",
                page=1, date=ex["date"], day=ex["day"], time=ex["time"], duration_minutes=ex["duration_minutes"],
                provider=eye["name"], location=ex["location"], referred_by=pcp["name"],
                prep="Bring current glasses, sunglasses and the 2 PM acetaminophen dose; pupils dilated and vision "
                     "blurry for 4-6 hours; arrange a driver"),
        dg.fact("provider.pcp_lindqvist", "provider", f"Primary care physician: {pcp['name']}", page=1,
                name=pcp["name"], organization=pcp["organization"], address=pcp["address"], phone=pcp["phone"],
                fax=pcp["fax"], after_hours=pcp["after_hours"]),
        dg.fact("provider.lab_wrenfield", "provider",
                f"{lab['name'].split(' - ')[0]} - {lab['name'].split(' - ')[1]}, {lab['address']} - {lab['phone']}",
                page=1, name=lab["name"], address=lab["address"], phone=lab["phone"]),
        dg.fact("provider.eye_farouk", "provider", f"{eye['organization']}, {eye['address']} - {eye['phone']}",
                page=1, name=eye["name"], organization=eye["organization"], address=eye["address"],
                phone=eye["phone"]),
        dg.fact("provider.ortho_feldhaus", "provider", f"{ortho['name']} | Erin Galloway, PA-C", page=2,
                name=ortho["name"], organization=ortho["organization"], address=ortho["address"],
                phone=ortho["phone"], fax=ortho["fax"], after_hours=ortho["after_hours"]),
    ]
    page2 = dg.normalize(texts[1])
    t6, ap6 = time12(a6["time"]).split()
    marks = " ".join(f"[{'X' if ap == ap6 else ' '}] {ap}" for ap in ("AM", "PM"))
    q6 = f"[X] Mon [ ] Tue [ ] Wed [ ] Thu [ ] Fri Date {short_us(a6['date'])} Time {t6} {marks}"
    if dg.normalize(q6) not in page2:
        print("PAGE 2 TRANSCRIPTION:\n" + texts[1])
        raise SystemExit("6-week appointment line is not contiguous in the card transcription")
    facts.append(dg.fact("appt.ortho_6wk", "appointment", q6, page=2, date=a6["date"], day=a6["day"],
                         time=a6["time"], arrive_by=a6["arrive_by"], provider=ortho["name"],
                         location=a6["location"], purpose="6-week post-op check with knee X-rays",
                         prep=["Arrive 9:55 AM for X-rays (20 minutes early)", "Wear shorts or loose pants",
                               "Bring walker, medication list, PT range-of-motion numbers and questions",
                               "Morning acetaminophen as usual"]))

    dg.finalize(DOC_ID, path=path, title=plan["title"], category=CATEGORY, document_date=date, author=author,
                facts=facts, scanned=True, page_text=texts)
    out = dg.SCRATCH_DIR / "w1_previews"
    for p in (1, 2):
        dg.preview_png(path, out / f"{DOC_ID}_p{p}.png", page=p, dpi=100)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
