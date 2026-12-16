"""advance_directive: Massachusetts Health Care Proxy (official mass.gov form) + MOLST (recreated).

Pages 1-2: the blank Massachusetts Health Care Proxy form downloaded from mass.gov
(official_forms/MA-Health-Care-Proxy.pdf, see SOURCES.md), filled by OVERLAYING hand-printed
values into the page content: executed 2026-11-11 at the hospital, agent daughter Leah M. Park,
alternate son-in-law Daniel Park, witnessed by the inpatient social worker and an RN. The
copy is the one placed in the agency client binder on 2026-11-17 (green receipt stamp).
Pages 3-4: MOLST signed 2026-10-27 with Dr. Lindqvist, recreated in this packet's own layout
(item structure of the Massachusetts MOLST form, with a citation line; not the official form).
Every patient fact comes from tools/docgen/canonical/maya.json.
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
import _w6_common as w  # noqa: E402
from pypdf import PdfReader, PdfWriter  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402

DOC_ID = "advance_directive"
BLANK = dg.OFFICIAL_FORMS_DIR / "MA-Health-Care-Proxy.pdf"
SOURCE_URL = "https://www.mass.gov/doc/download-the-massachusetts-healthcare-proxy-form/download"
INK = (0.08, 0.16, 0.50)
INK_RGB = tuple(int(v * 255) for v in INK)
HAND = "Print"                      # Segoe Print: hand-printed, extractable
PINK = colors.HexColor("#FBE3EC")
PINK_DARK = colors.HexColor("#A3355F")
GREEN = colors.HexColor("#2F5D50")
L, R = 50.0, 562.0
RAISE = 8.5                         # hand-printed values sit just above the printed underscores
                                    # (>3 pt line gap keeps them apart from the underscores in extraction)


# ----------------------------------------------------------------------------------------
# Health care proxy overlay (official form, pages 1-2)
# ----------------------------------------------------------------------------------------

def hand(x, bottom, s, size=11.0, max_width=None):
    """A hand-printed value written on the underscore line whose glyph bottom is ``bottom``."""
    item = {"x": x, "y": bottom + RAISE, "text": s, "font": HAND, "size": size, "color": INK}
    if max_width:
        item["max_width"] = max_width
    return item


def sig_img(name, px=72):
    return dg.handwriting_image(name, font="Script", px=px, color=INK_RGB, rotation=-1.0)


def hospital_label(cn):
    """Patient ID label (addressograph sticker) as applied to forms executed on the unit."""
    p = cn["patient"]
    hosp = w.by_id(cn, "provider.hospital_wrenfield")
    ortho = w.by_id(cn, "provider.ortho_feldhaus")
    hx = cn["medical_history"]
    adm = next(h for h in hx if h["fact_id"] == "history.hospital_course")["admit_date"]
    surname = ortho["name"].split(",")[0].split()[-1].upper()
    first = ortho["name"].split(",")[0].split()[0].upper()
    lines = [
        (hosp["name"].upper(), "Helvetica-Bold", 6.3),
        (f"{p['last_name'].upper()}, {p['first_name'].upper()} {p['middle_initial']}    {p['sex'][0]}  {p['age']}Y", "Courier-Bold", 8.2),
        (f"MRN {p['mrn']}   DOB {p['dob_display']}", "Courier", 7.6),
        (f"ADM {w.us(adm)}   ATT {surname}, {first}", "Courier", 7.6),
    ]

    def draw(c, W, H):
        x0, y0, wd, ht = 382.0, 733.0, 200.0, 44.0
        c.saveState()
        c.setFillColor(colors.HexColor("#FDFDF8"))
        c.setStrokeColor(colors.HexColor("#BBBBBB"))
        c.setLineWidth(0.5)
        c.roundRect(x0, y0, wd, ht, 3, stroke=1, fill=1)
        c.setFillColor(colors.black)
        y = y0 + ht - 9.5
        for s, fnt, sz in lines:
            while pdfmetrics.stringWidth(s, fnt, sz) > wd - 10 and sz > 5:
                sz -= 0.2
            c.setFont(fnt, sz)
            c.drawString(x0 + 5, y, s)
            y -= 10.2
        c.restoreState()
    return draw


def strike_unused(c, W, H):
    """Diagonal line through the unused limitation lines (as people do on paper)."""
    c.saveState()
    c.setStrokeColorRGB(*INK)
    c.setLineWidth(0.9)
    c.line(150, 431, 520, 368)
    c.restoreState()


def received_stamp(cn):
    a = cn["agency"]

    def draw(c, W, H):
        c.saveState()
        c.translate(386, 54)
        c.rotate(2.5)
        c.setStrokeColor(GREEN)
        c.setFillColor(GREEN)
        c.setLineWidth(1.2)
        c.roundRect(0, 0, 160, 34, 5, stroke=1, fill=0)
        c.setFont("Helvetica-Bold", 8.2)
        c.drawCentredString(80, 23, "COPY RECEIVED  NOV 17 2026")
        c.setFont("Helvetica", 6.4)
        c.drawCentredString(80, 13.5, a["name"])
        c.drawCentredString(80, 5, f"Client binder  {a['client_id']}")
        c.restoreState()
    return draw


def proxy_overlays(cn):
    p = cn["patient"]
    hcp = cn["advance_directives"]["health_care_proxy"]
    leah = w.by_id(cn, "contact.leah_park")
    dan = w.by_id(cn, "contact.daniel_park")
    hosp = w.by_id(cn, "provider.hospital_wrenfield")
    l_street, l_city = leah["address"].split(", ", 1)
    d_street, d_city = dan["address"].split(", ", 1)
    ex = hcp["executed_date"]                       # 2026-11-11
    wit1, wit2 = hcp["witnesses"]
    month_day = dg.fmt_date(ex, "%B %d").replace(" 0", " ")
    assert hcp["limitations"] == "None"

    page1 = [
        hospital_label(cn),
        hand(150, 680, p["legal_name"]),
        hand(112, 664, f"{p['address']['street']}, {p['address']['city']}", max_width=222),
        hand(358, 664, p["address"]["county"]),
        hand(98, 612, f"{leah['name']} (daughter)", max_width=192),
        hand(356, 612, leah["phone_mobile"]),
        hand(102, 594, l_street, max_width=166),
        hand(356, 594, l_city),
        hand(98, 554, f"{dan['name']} (son-in-law)", max_width=192),
        hand(356, 554, dan["phone_mobile"]),
        hand(102, 536, d_street, max_width=166),
        hand(356, 536, d_city),
        hand(66, 440, f"{hcp['limitations']}."),
        strike_unused,
        hand(236, 175, month_day),
        hand(341, 175, ex[2:4]),
        {"x": 128, "y": 139 + 1.5, "w": 150, "h": 26, "image": sig_img(p["full_name"])},
    ]
    hosp_addr = f"{hosp['name']}, {hosp['address']}"
    page2 = [
        {"x": 118, "y": 557 + 1, "w": 140, "h": 24, "image": sig_img(wit1.split(",")[0])},
        hand(380, 557, wit1, size=10.5, max_width=162),
        hand(112, 535, hosp_addr, size=9.8, max_width=428),
        {"x": 118, "y": 497 + 1, "w": 140, "h": 24, "image": sig_img(wit2.split(",")[0])},
        hand(380, 497, wit2, size=10.5, max_width=162),
        hand(112, 475, hosp_addr, size=9.8, max_width=428),
        received_stamp(cn),
    ]
    return {1: page1, 2: page2}


# ----------------------------------------------------------------------------------------
# MOLST (pages 3-4), recreated layout
# ----------------------------------------------------------------------------------------

def text(c, x, y, s, size=9.0, fnt="Helvetica", color=colors.black, align="left"):
    c.setFont(fnt, size)
    c.setFillColor(color)
    if align == "center":
        c.drawCentredString(x, y, s)
    elif align == "right":
        c.drawRightString(x, y, s)
    else:
        c.drawString(x, y, s)


def hand_text(c, x, y, s, size=10.5, max_w=None):
    fn = dg.font(HAND)
    while max_w and size > 6.5 and pdfmetrics.stringWidth(s, fn, size) > max_w:
        size -= 0.25
    text(c, x, y, s, size, fn, colors.Color(*INK))


def rule(c, x, y, wdt, caption=None):
    c.setStrokeColor(colors.black)
    c.setLineWidth(0.5)
    c.line(x, y - 2.5, x + wdt, y - 2.5)
    if caption:
        text(c, x, y - 10.5, caption, 6.4, "Helvetica-Oblique", colors.HexColor("#333333"))


def sig(c, x, y, name, h=21.0, max_w=170.0):
    img = sig_img(name)
    wd = h * img.width / img.height
    if wd > max_w:
        wd, h = max_w, max_w * img.height / img.width
    c.drawImage(dg._image_reader(img), x, y - 4, width=wd, height=h, mask="auto")


def box(c, x, y, checked, label, size=8.6):
    return dg.draw_checkbox(c, x, y, checked, label=label, font_name="Helvetica", font_size=size,
                            mark="x", mark_color=colors.Color(*INK))


def band(c, y, letter, title, sub=None, h=15.0):
    c.setFillColor(PINK_DARK)
    c.rect(L, y - h, R - L, h, stroke=0, fill=1)
    c.setFillColor(colors.white)
    c.circle(L + 10, y - h / 2, 5.8, stroke=0, fill=1)
    text(c, L + 10, y - h / 2 - 3, letter, 8.4, "Helvetica-Bold", PINK_DARK, "center")
    text(c, L + 22, y - h + 4.4, title, 8.6, "Helvetica-Bold", colors.white)
    if sub:
        text(c, R - 6, y - h + 4.4, sub, 7.2, "Helvetica-Oblique", colors.white, "right")
    return y - h


def molst_head(c, cn, W, H, page_no):
    p = cn["patient"]
    c.setFillColor(PINK)
    c.rect(0, 0, W, H, stroke=0, fill=1)
    y = H - 46
    text(c, L, y, "MEDICAL ORDERS for LIFE-SUSTAINING TREATMENT (MOLST)", 13.2, "Helvetica-Bold", PINK_DARK)
    text(c, R, y, f"MOLST page {page_no} of 2", 8.4, "Helvetica-Bold", PINK_DARK, "right")
    y -= 11
    text(c, L, y, "Massachusetts  -  medical orders that travel with the patient across care settings  -  "
                  "recreated layout (synthetic)", 7.4, "Helvetica-Oblique", colors.HexColor("#5A2A3E"))
    # identification box
    top = y - 7
    c.setFillColor(colors.white)
    c.setStrokeColor(PINK_DARK)
    c.setLineWidth(0.9)
    c.rect(L, top - 26, R - L, 26, stroke=1, fill=1)
    c.line(L + 250, top - 26, L + 250, top)
    c.line(L + 370, top - 26, L + 370, top)
    lab = colors.HexColor("#5A2A3E")
    text(c, L + 4, top - 7.5, "Patient's Name (last, first, middle initial)", 6.2, "Helvetica", lab)
    text(c, L + 254, top - 7.5, "Date of Birth", 6.2, "Helvetica", lab)
    text(c, L + 374, top - 7.5, "Medical Record Number (optional)", 6.2, "Helvetica", lab)
    hand_text(c, L + 8, top - 21, f"{p['last_name']}, {p['first_name']} {p['middle_initial']}.", 10.5)
    hand_text(c, L + 258, top - 21, p["dob_display"], 10.5)
    return top - 26


def molst_page1(c, cn, W, H):
    p = cn["patient"]
    m = cn["advance_directives"]["molst"]
    pcp = w.by_id(cn, "provider.pcp_lindqvist")
    pg2 = m["page2"]
    sel_a, sel_b, sel_c = m["section_a"].lower(), m["section_b"].lower(), m["section_c"].lower()
    niv = pg2["non_invasive_ventilation"].lower()
    y = molst_head(c, cn, W, H, 1)
    y = dg.draw_wrapped(c, "This form contains medical orders for the patient named above. Follow these orders until a "
                           "clinician changes them. Sections A-C are valid orders only when Sections D and E are "
                           "complete. A section left blank places no limit on that treatment. The form does not "
                           "expire unless an expiration date is written in Section E. Federal privacy rules allow "
                           "this form to be shared with health care providers as needed for treatment.",
                        L, y - 12, R - L, "Helvetica", 7.6, 9.4)
    y = band(c, y - 2, "A", "CARDIOPULMONARY RESUSCITATION (CPR)", "Patient in cardiac or respiratory arrest")
    y -= 20
    x = box(c, L + 10, y, "do not" in sel_a, "Do Not Resuscitate")
    box(c, x + 40, y, sel_a.startswith("attempt"), "Attempt Resuscitation")
    y -= 16
    y = band(c, y, "B", "VENTILATION", "Patient in respiratory distress")
    y -= 20
    x = box(c, L + 10, y, "do not" in sel_b, "Do Not Intubate and Ventilate")
    box(c, x + 40, y, sel_b.startswith("intubate"), "Intubate and Ventilate")
    y -= 20
    x = box(c, L + 10, y, niv.startswith("no") or "do not" in niv, "Do Not Use Non-Invasive Ventilation (e.g. CPAP)")
    box(c, x + 22, y, niv.startswith("use"), "Use Non-Invasive Ventilation (e.g. CPAP)")
    y -= 16
    y = band(c, y, "C", "TRANSFER TO HOSPITAL")
    y -= 20
    x = box(c, L + 10, y, "no transfer" in sel_c, "No Transfer to Hospital (unless needed for comfort)")
    box(c, x + 40, y, sel_c.startswith("transfer"), "Transfer to Hospital")

    # D: patient signature
    y -= 20
    y = band(c, y, "D", "SIGNATURE OF PATIENT OR PERSON AUTHORIZED TO SIGN", "A-C valid only if D and E are complete")
    y -= 13
    y = dg.draw_wrapped(c, "Signature confirms that this form was completed after a discussion with the clinician and "
                           "reflects the signer's wishes at this time.", L + 6, y, R - L - 12, "Helvetica-Oblique", 7.4, 9)
    y -= 2
    text(c, L + 6, y, "Signed by:", 8, "Helvetica-Bold")
    x = box(c, L + 52, y, True, "Patient", 8)
    x = box(c, x + 14, y, False, "Health Care Agent", 8)
    x = box(c, x + 14, y, False, "Guardian", 8)
    box(c, x + 14, y, False, "Parent/Guardian of minor", 8)
    y -= 32
    rule(c, L + 6, y, 236, "Signature of patient or person authorized to sign")
    sig(c, L + 14, y, p["full_name"])
    rule(c, L + 254, y, 96, "Date")
    hand_text(c, L + 258, y, w.us(m["date_signed"]))
    rule(c, L + 362, y, R - L - 368, "Phone")
    hand_text(c, L + 366, y, p["phone"]["home"])
    y -= 30
    rule(c, L + 6, y, 236, "Printed name of signer")
    hand_text(c, L + 10, y, p["full_name"])
    rule(c, L + 254, y, R - L - 260, "If other than patient: legal authority (agent, guardian)")

    # E: clinician
    y -= 28
    y = band(c, y, "E", "CLINICIAN SIGNATURE", "Physician, nurse practitioner or physician assistant")
    y -= 13
    y = dg.draw_wrapped(c, "Signature confirms that these orders were discussed with the signer in Section D and reflect "
                           "the patient's medical condition and preferences.", L + 6, y, R - L - 12,
                        "Helvetica-Oblique", 7.4, 9)
    y -= 22
    rule(c, L + 6, y, 236, "Signature of clinician")
    sig(c, L + 14, y, pcp["name"].split(",")[0])
    rule(c, L + 254, y, 96, "Date")
    hand_text(c, L + 258, y, w.us(m["date_signed"]))
    rule(c, L + 362, y, R - L - 368, "Time")
    y -= 30
    rule(c, L + 6, y, 236, "Printed name of clinician")
    hand_text(c, L + 10, y, pcp["name"])
    rule(c, L + 254, y, 96, "Phone")
    hand_text(c, L + 258, y, pcp["phone"])
    rule(c, L + 362, y, R - L - 368, "Optional expiration date (if any)")
    y -= 24
    text(c, L + 6, y, "Clinician type:", 8, "Helvetica-Bold")
    x = box(c, L + 72, y, True, "Physician", 8)
    x = box(c, x + 14, y, False, "Nurse Practitioner", 8)
    box(c, x + 14, y, False, "Physician Assistant", 8)
    text(c, R - 6, y, pcp["organization"], 7.6, "Helvetica", align="right")

    y -= 26
    c.setStrokeColor(PINK_DARK)
    c.setLineWidth(1.0)
    c.setFillColor(colors.white)
    c.rect(L, y - 24, R - L, 24, stroke=1, fill=1)
    dg.draw_wrapped(c, "SEND THIS FORM WITH THE PATIENT AT ALL TIMES. Photocopies, faxes and electronic copies of a "
                       "signed MOLST are valid. Keep the original where emergency responders can find it.",
                    L + 6, y - 9, R - L - 12, "Helvetica-Bold", 7.2, 8.8)
    text(c, L, 52, "Recreated in this synthetic packet's own layout; item structure follows the Massachusetts MOLST "
                   "form (approved by the Massachusetts Department of Public Health). Not an official MOLST form.",
         5.9, "Helvetica-Oblique", colors.HexColor("#5A2A3E"))
    return y


def pref_row(c, y, title, opts, note=None):
    c.setStrokeColor(PINK_DARK)
    c.setLineWidth(0.4)
    c.line(L, y + 9, R, y + 9)
    text(c, L + 6, y - 2, title, 8.4, "Helvetica-Bold")
    x = L + 150
    yy = y - 2
    for label, checked in opts:
        wd = pdfmetrics.stringWidth(label, "Helvetica", 8) + 10
        if x + wd > R - 4:
            x = L + 150
            yy -= 13
        x = box(c, x, yy, checked, label, 8) + 12
    if note:
        yy -= 11
        text(c, L + 150, yy, note, 6.8, "Helvetica-Oblique", colors.HexColor("#5A2A3E"))
    return yy - 18


def molst_page2(c, cn, W, H):
    p = cn["patient"]
    m = cn["advance_directives"]["molst"]
    pg2 = m["page2"]
    pcp = w.by_id(cn, "provider.pcp_lindqvist")
    y = molst_head(c, cn, W, H, 2)
    y = band(c, y - 10, "F", "PATIENT PREFERENCES FOR OTHER MEDICALLY INDICATED TREATMENTS")
    y -= 12
    y = dg.draw_wrapped(c, "Mark one choice in each row after the clinician has discussed the benefits and burdens of the "
                           "treatment. Section F is valid only if Sections G and H are complete.",
                        L + 6, y, R - L - 12, "Helvetica-Oblique", 7.4, 9)
    y -= 10

    def ch(value, noun):
        v = value.lower()
        return [(f"No {noun}", v.startswith("no ") or v.startswith("do not")),
                (f"Use {noun}", v == f"use {noun}"),
                (f"Use {noun}, but short-term trial only", "short" in v),
                ("Undecided", False), ("Did not discuss", False)]

    niv = pg2["non_invasive_ventilation"].lower()
    y = pref_row(c, y, "Intubation and ventilation", [("Refer to Section B on page 1", True),
                                                       ("Undecided", False), ("Did not discuss", False)])
    y = pref_row(c, y, "Non-invasive ventilation", [("Use as marked in Section B on page 1", niv.startswith("use")),
                                                     ("Short-term trial only", False), ("Undecided", False),
                                                     ("Did not discuss", False)], note="for example CPAP")
    y = pref_row(c, y, "Dialysis", ch(pg2["dialysis"], "dialysis"))
    y = pref_row(c, y, "Artificial nutrition", ch(pg2["artificial_nutrition"], "artificial nutrition"),
                 note="for example a feeding tube")
    y = pref_row(c, y, "Artificial hydration", ch(pg2["artificial_hydration"], "artificial hydration"),
                 note="for example IV fluids")
    c.setStrokeColor(PINK_DARK)
    c.line(L, y + 9, R, y + 9)
    text(c, L + 6, y - 2, "Other treatment preferences specific to the patient's medical condition and care", 8.4,
         "Helvetica-Bold")
    for _ in range(2):
        y -= 18
        rule(c, L + 6, y, R - L - 12)
    y -= 18
    text(c, L + 6, y, "Statement of patient goals, values or priorities (optional)", 8.4, "Helvetica-Bold")
    for _ in range(2):
        y -= 18
        rule(c, L + 6, y, R - L - 12)

    y -= 16
    y = band(c, y, "G", "SIGNATURE OF PATIENT OR PERSON AUTHORIZED TO SIGN", "F valid only if G and H are complete")
    y -= 15
    text(c, L + 6, y, "Signed by:", 8, "Helvetica-Bold")
    x = box(c, L + 52, y, True, "Patient", 8)
    x = box(c, x + 14, y, False, "Health Care Agent", 8)
    x = box(c, x + 14, y, False, "Guardian", 8)
    box(c, x + 14, y, False, "Parent/Guardian of minor", 8)
    y -= 28
    rule(c, L + 6, y, 236, "Signature")
    sig(c, L + 14, y, p["full_name"])
    rule(c, L + 254, y, 96, "Date")
    hand_text(c, L + 258, y, w.us(m["date_signed"]))
    rule(c, L + 362, y, R - L - 368, "Printed name")
    hand_text(c, L + 366, y, p["full_name"], max_w=R - L - 376)

    y -= 24
    y = band(c, y, "H", "CLINICIAN SIGNATURE")
    y -= 28
    rule(c, L + 6, y, 236, "Signature of clinician")
    sig(c, L + 14, y, pcp["name"].split(",")[0])
    rule(c, L + 254, y, 96, "Date")
    hand_text(c, L + 258, y, w.us(m["date_signed"]))
    rule(c, L + 362, y, R - L - 368, "Printed name")
    hand_text(c, L + 366, y, pcp["name"], max_w=R - L - 376)

    # binder-copy note (the original hangs on the refrigerator door)
    assert "refrigerator door" in m["location"] and "client binder" in m["location"]
    y -= 40
    c.saveState()
    c.translate(L + 8, y)
    c.rotate(1.5)
    c.setStrokeColor(PINK_DARK)
    c.setLineWidth(1.4)
    c.rect(0, -6, 58, 22, stroke=1, fill=0)
    text(c, 29, 0, "COPY", 13, "Helvetica-Bold", PINK_DARK, "center")
    c.restoreState()
    hand_text(c, L + 80, y, "Binder copy - original MOLST is on the refrigerator door (clear plastic sleeve).", 9.6,
              max_w=R - L - 90)
    text(c, L, 52, "Recreated in this synthetic packet's own layout; item structure follows the Massachusetts MOLST "
                   "form (approved by the Massachusetts Department of Public Health). Not an official MOLST form.",
         5.9, "Helvetica-Oblique", colors.HexColor("#5A2A3E"))


# ----------------------------------------------------------------------------------------
# assemble + manifest
# ----------------------------------------------------------------------------------------

def main() -> int:
    cn = w.canon()
    pl = w.plan(cn, DOC_ID)
    p = cn["patient"]
    hcp = cn["advance_directives"]["health_care_proxy"]
    m = cn["advance_directives"]["molst"]
    leah = w.by_id(cn, "contact.leah_park")
    dan = w.by_id(cn, "contact.daniel_park")
    pcp = w.by_id(cn, "provider.pcp_lindqvist")
    date = pl["document_date"]               # 2026-11-11 (proxy execution)
    assert date == hcp["executed_date"]
    path = dg.packet_path(pl["filename"])
    author = f"{p['full_name']} (principal); MOLST clinician {pcp['name']}"
    scratch = dg.SCRATCH_DIR / "w6"
    scratch.mkdir(parents=True, exist_ok=True)

    # pages 1-2: official form with overlay
    hcp_pdf = scratch / "advance_directive_hcp.pdf"
    dg.overlay_on_official_form(BLANK, proxy_overlays(cn), hcp_pdf, banner=True, banner_position="top",
                                title=pl["title"], author=author, document_date=date)
    # pages 3-4: MOLST
    molst_pdf = scratch / "advance_directive_molst.pdf"
    c = dg.open_canvas(molst_pdf, title="MOLST (recreated layout)", author=author, document_date=m["date_signed"],
                       banner="footer", page_numbers=False)
    W, H = dg.LETTER
    molst_page1(c, cn, W, H)
    c.showPage()
    molst_page2(c, cn, W, H)
    c.showPage()
    c.save()

    # merge
    writer = PdfWriter()
    r1, r2 = PdfReader(str(hcp_pdf)), PdfReader(str(molst_pdf))
    for pg in list(r1.pages) + list(r2.pages):
        writer.add_page(pg)
    meta = {k: v for k, v in (r1.metadata or {}).items()}
    meta["/Subject"] = "Massachusetts health care proxy (2026-11-11) and MOLST (2026-10-27) - synthetic"
    writer.add_metadata(meta)
    with open(path, "wb") as fh:
        writer.write(fh)
    print(f"built {path.name}")

    F = dg.fact
    mdy = dg.fmt_date(hcp["executed_date"], "%B %d").replace(" 0", " ")
    facts = [
        F("patient.identity", "patient", f"MRN {p['mrn']} DOB {p['dob_display']}", page=1,
          name=p["full_name"], legal_name=p["legal_name"], dob=p["dob"], mrn=p["mrn"], sex=p["sex"]),
        F("patient.address", "patient", f"{p['address']['street']}, {p['address']['city']} {p['address']['county']}",
          page=1, street=p["address"]["street"], city=p["address"]["city"], county=p["address"]["county"],
          state="Massachusetts"),
        F("patient.code_status", "code_status", "[ ] Do Not Resuscitate [X] Attempt Resuscitation", page=3,
          value=p["code_status"]["value"], cpr=m["section_a"], ventilation=m["section_b"],
          transfer=m["section_c"], non_invasive_ventilation=m["page2"]["non_invasive_ventilation"],
          source=f"MOLST signed {m['date_signed']}"),
        F("advance.health_care_proxy", "advance_directive", f"{leah['name']} (daughter) {leah['phone_mobile']}", page=1,
          form=hcp["form"], agent=hcp["agent"], alternate_agent=hcp["alternate_agent"],
          executed_date=hcp["executed_date"], signed_date_as_written=f"{mdy}, 20{hcp['executed_date'][2:4]}",
          limitations=hcp["limitations"], witnesses=hcp["witnesses"]),
        F("advance.molst", "advance_directive",
          "[ ] No Transfer to Hospital (unless needed for comfort) [X] Transfer to Hospital", page=3,
          form=m["form"], date_signed=m["date_signed"], section_a=m["section_a"], section_b=m["section_b"],
          section_c=m["section_c"], page2=m["page2"], signed_by=m["signed_by"], clinician=pcp["name"],
          original_location="Refrigerator door (clear plastic sleeve); copy in the client binder"),
        F("contact.leah_park", "contact", f"{leah['name']} (daughter) {leah['phone_mobile']}", page=1,
          name=leah["name"], relationship="Daughter; health care agent", phone=leah["phone_mobile"],
          address=leah["address"]),
        F("contact.daniel_park", "contact", f"{dan['name']} (son-in-law) {dan['phone_mobile']}", page=1,
          name=dan["name"], relationship="Son-in-law; alternate health care agent", phone=dan["phone_mobile"],
          address=dan["address"]),
        F("provider.pcp_lindqvist", "provider", pcp["name"], page=3,
          name=pcp["name"], phone=pcp["phone"], organization=pcp["organization"], role="MOLST clinician (physician)"),
    ]
    dg.finalize(DOC_ID, path=path, title=pl["title"], category=pl["category"], document_date=date, author=author,
                facts=facts, official_form={"name": "Massachusetts Health Care Proxy form", "source_url": SOURCE_URL})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
