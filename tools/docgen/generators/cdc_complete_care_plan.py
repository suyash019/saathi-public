"""cdc_complete_care_plan: the OFFICIAL CDC "Complete Care Plan" form, filled by the daughter.

Blank form: tools/docgen/official_forms/Complete-Care-Plan-Form-5081.pdf, downloaded from
https://www.cdc.gov/caregiving/media/pdfs/Complete-Care-Plan-Form-5081.pdf (see SOURCES.md).
The download holds the 4-page Complete Care Plan (CS283907-A) plus the 1-page Daily Care
Plan (CS283907-B); this document keeps the 4-page Complete Care Plan.

Leah M. Park (daughter) filled it in by hand on 11/22/2026. Values are drawn INTO the page
content with a handwriting TrueType font (extractable text) by overlay; the AcroForm fields
are flattened and removed. Coordinates come from the blank form's printed table grid
(PDF points from the bottom-left corner).

Where the form runs out of room (10 medicines for 8 rows), the overflow is written in the
blank space on page 4 the way a family member would ("continued from page 2").

SYNTHETIC DEMONSTRATION RECORD - every fact comes from tools/docgen/canonical/maya.json.
"""

from __future__ import annotations

import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import docgen as dg  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402

import _w5_common as w  # noqa: E402

DOC_ID = "cdc_complete_care_plan"
CATEGORY = "care_plan"
BLANK = dg.OFFICIAL_FORMS_DIR / "Complete-Care-Plan-Form-5081.pdf"

HAND = "Handwriting"
INK = (0.10, 0.17, 0.55)       # blue ballpoint
RED = (0.66, 0.08, 0.10)       # red pen used for the allergy line

# Printed table grid of the blank form (PDF points). Columns are (x0, x1).
COLS4 = [(36.0, 170.6), (170.6, 305.3), (305.3, 439.9), (439.9, 574.6)]
ROW_H = 20.16


def printable_blank() -> Path:
    """Copy of the blank form without widgets that never print (the on-screen "Reset Form",
    "Email/Print/Save Form" push buttons have no Print flag), as a printed copy would look.
    Same file name, so the output's /SyntheticSourceForm still names the official blank."""
    from pypdf import PdfReader, PdfWriter
    from pypdf.generic import ArrayObject, NameObject

    out = dg.SCRATCH_DIR / "w5" / "printable_blank" / BLANK.name
    out.parent.mkdir(parents=True, exist_ok=True)
    reader = PdfReader(str(BLANK))
    writer = PdfWriter(clone_from=reader)
    for page in writer.pages:
        annots = page.get("/Annots")
        if not annots:
            continue
        keep = ArrayObject()
        for a in annots.get_object():
            o = a.get_object()
            if o.get("/Subtype") == "/Widget" and not int(o.get("/F", 0)) & 4:
                continue
            keep.append(a)
        page[NameObject("/Annots")] = keep
    with open(out, "wb") as fh:
        writer.write(fh)
    return out


def row_tops(first_top: float, n: int) -> list[float]:
    return [first_top - ROW_H * i for i in range(n)]


class Overlay:
    """Collects overlay items per page with a slight, deterministic hand jitter."""

    def __init__(self, seed: int = 5081):
        self.pages: dict[int, list] = {}
        self.rng = random.Random(seed)
        self.font = dg.font(HAND)

    def _jit(self, amount: float = 0.5) -> tuple[float, float]:
        return (self.rng.uniform(-amount, amount), self.rng.uniform(-amount * 0.6, amount * 0.6))

    def fit(self, text: str, size: float, max_w: float, min_size: float = 5.6) -> float:
        while pdfmetrics.stringWidth(text, self.font, size) > max_w:
            size -= 0.1
            if size < min_size:
                raise ValueError(f"text does not fit in {max_w:.0f}pt: {text!r}")
        return size

    def text(self, page: int, x: float, y: float, s: str, size: float = 8.5, max_w: float | None = None,
             color=INK) -> float:
        if max_w:
            size = self.fit(s, size, max_w)
        dx, dy = self._jit()
        self.pages.setdefault(page, []).append(
            {"x": x, "y": y, "text": s, "size": size, "font": HAND, "color": color, "dx": dx, "dy": dy})
        return size

    def wrap(self, page: int, x: float, y: float, s: str, width: float, size: float = 8.5,
             leading: float | None = None, color=INK) -> float:
        """Wrapped paragraph; returns the baseline after the last line."""
        leading = leading or size * 1.32
        dx, dy = self._jit(0.4)
        self.pages.setdefault(page, []).append(
            {"x": x, "y": y, "wrap": s, "width": width, "size": size, "leading": leading, "font": HAND,
             "color": color, "dx": dx, "dy": dy})
        n = 0
        words, line = s.split(), ""
        for wd in words:
            t = (line + " " + wd).strip()
            if pdfmetrics.stringWidth(t, self.font, size) <= width or not line:
                line = t
            else:
                n += 1
                line = wd
        n += 1 if line else 0
        return y - n * leading

    def row(self, page: int, top: float, cols: list[tuple[float, float]], cells: list, size: float = 7.2,
            lead: float = 7.7, quote_cells: int | None = None) -> str:
        """Fill one table row. cells: str or [line1, line2]. All cells share baselines.
        Returns the text of line 1 across the row (what the extractor reads first), or across
        the first ``quote_cells`` cells."""
        cells = [[c] if isinstance(c, str) else list(c) for c in cells]
        two = any(len(c) > 1 for c in cells)
        base1 = top - (8.3 if two else 12.6)
        first: list[str] = []
        for (x0, x1), lines in zip(cols, cells):
            for i, ln in enumerate(lines):
                if not ln:
                    continue
                self.text(page, x0 + 3.0, base1 - i * lead, ln, size=size, max_w=(x1 - x0) - 5.5)
            if lines and lines[0]:
                first.append(lines[0])
        return " ".join(first[:quote_cells] if quote_cells else first)


def joined(cell) -> str:
    """A cell's text as written (its lines joined)."""
    return " ".join(cell) if isinstance(cell, list) else cell


def main() -> int:
    c = dg.load_canonical()
    F = w.index_facts(c)
    plan = w.plan_entry(c, DOC_ID)
    date = plan["document_date"]
    pt = c["patient"]
    path = dg.packet_path(plan["filename"])
    author = plan["author_person"]
    facts: list[dict] = []
    O = Overlay()

    def add(fid: str, quote: str, page: int, **fields):
        facts.append(w.fact(fid, quote, page=page, **fields))

    # =================================================================== page 1
    O.text(1, 50, 575.5, "Maya R.", 10.5)
    O.text(1, 324, 575.5, pt["last_name"], 10.5)
    add("patient.identity", f"Maya R. {pt['last_name']}", 1, full_name=pt["full_name"],
        first_name="Maya R.", last_name=pt["last_name"], dob=pt["dob"], age=pt["age"])
    O.text(1, 50, 521.5, pt["dob_display"], 10.5)
    O.text(1, 240, 521.5, str(pt["age"]), 10.5)
    ph = pt["phone"]
    O.text(1, 313, 521.5, f"{ph['home']} (home)   {ph['mobile']} (cell)", 9.5, max_w=250)
    add("patient.phone", f"{ph['home']} (home) {ph['mobile']} (cell)", 1, home=ph["home"], mobile=ph["mobile"],
        email=ph["email"])
    addr = pt["address"]
    O.text(1, 50, 467.5, addr["single_line"], 9.5, max_w=238)
    O.text(1, 313, 467.5, ph["email"], 9.5, max_w=250)
    add("patient.address", addr["single_line"], 1, street=addr["street"], city=addr["city"], state=addr["state"],
        zip=addr["zip"])

    # "About the person receiving care" box: x 36-576, y 257-394
    al = {a["fact_id"]: a for a in c["allergies"]}
    allergy_txt = ("ALLERGIES: " + al["allergy.peanut"]["summary_line"] + ". " + al["allergy.shellfish"]["summary_line"]
                   + ". " + al["allergy.penicillin"]["summary_line"] + ". Epinephrine auto-injector is in the red "
                   "pouch on the kitchen counter next to the refrigerator.")
    y = O.wrap(1, 42, 381, allergy_txt, width=526, size=8.6, leading=11.2, color=RED)
    for fid in ("allergy.peanut", "allergy.shellfish", "allergy.penicillin"):
        a = al[fid]
        add(fid, a["summary_line"], 1, allergen=a["allergen"], reaction=a["reaction"], severity=a["severity"])
    about = (
        "Please call me Maya. I am a retired school librarian and a widow - my husband Robert died in 2022. "
        "My daughter Leah lives in Durham, NC with her husband Daniel, and photos of my grandchildren cheer me up. "
        "Ruth Okafor next door has a spare key. I love my kitchen-window garden (African violets, a Christmas "
        "cactus and herbs) and I plan my spring vegetable garden with seed catalogs. I read mysteries and "
        "historical fiction, cook family recipes (I can help sitting down), and like classical music in the "
        "morning and the evening news after supper - not the TV on all day. My usual day: wake at 7:00 AM; "
        "breakfast at 8:00 AM at the kitchen table; lunch at 12:30 PM; rest in the recliner 2:30-4:00 PM with "
        "my right leg up; supper at 6:00 PM; lights out about 9:30 PM. Leah video-calls every Wednesday at "
        "7:00 PM. Explain before you help me and don't rush me - talk to me, not about me.")
    O.wrap(1, 42, y - 3, about, width=526, size=8.6, leading=11.2)
    R = {r["fact_id"]: r for r in c["routines"]}
    for fid, q in [("routine.wake", "wake at 7:00 AM"),
                   ("routine.breakfast", "breakfast at 8:00 AM at the kitchen table"),
                   ("routine.lunch", "lunch at 12:30 PM"),
                   ("routine.afternoon_rest", "rest in the recliner 2:30-4:00 PM with my right leg up"),
                   ("routine.supper", "supper at 6:00 PM"),
                   ("routine.bedtime", "lights out about 9:30 PM")]:
        r = R[fid]
        add(fid, q, 1, time=r["time"], end=r.get("end"), days=r["days"], as_written=q)

    # My Medical Conditions: rows top 198.0, 8 rows
    cond_rows = [
        ("condition.t2dm", [["Type 2 diabetes", "(since 2016)"], "Dr. Grace Lindqvist", "Metformin, glipizide",
                            ["Same carbs each meal;", "sugar check 7:15a + 5:45p"]],
         dict(provider="Dr. Grace Lindqvist", medicines=["metformin", "glipizide"])),
        ("condition.htn", ["High blood pressure", "Dr. Grace Lindqvist", "Lisinopril",
                           ["Low-salt (2,000 mg/day);", "BP every morning 7:20"]],
         dict(provider="Dr. Grace Lindqvist", medicines=["lisinopril"])),
        ("condition.oa", [["Osteoarthritis - left knee", "and both hands"], "Drs. Feldhaus + Lindqvist",
                          ["Acetaminophen", "(scheduled)"], ["Pacing myself; kitchen", "tools with big handles"]],
         dict(provider="Drs. Feldhaus + Lindqvist", medicines=["acetaminophen"])),
        ("condition.tka_aftercare", [["Right knee replacement", "11/10/2026 - recovering"],
                                     ["Dr. Marcus Feldhaus", "(orthopedics)"],
                                     ["Aspirin to 12/15 (clots);", "oxycodone if severe pain"],
                                     ["PT exercises, walker,", "ice and elevate"]],
         dict(provider="Dr. Marcus Feldhaus", medicines=["aspirin", "oxycodone"], surgery_date="2026-11-10")),
        ("condition.postop_anemia", [["Anemia after surgery", "(mild, getting better)"], "Dr. Grace Lindqvist",
                                     ["None - recheck blood", "count with 12/3 labs"], "No transfusion needed"],
         dict(provider="Dr. Grace Lindqvist", medicines=[], recheck="2026-12-03")),
        ("condition.vitd_insufficiency", [["Low vitamin D", "(history)"], "Dr. Grace Lindqvist",
                                          "Vitamin D3 1,000 units", "Daily supplement"],
         dict(provider="Dr. Grace Lindqvist", medicines=["vitamin D3 1,000 units"])),
    ]
    for top, (fid, cells, flds) in zip(row_tops(198.0, 8), cond_rows):
        q = O.row(1, top, COLS4, cells, quote_cells=2 if fid in ("condition.tka_aftercare",
                                                                "condition.postop_anemia") else 3)
        add(fid, q, 1, name=joined(cells[0]), healthcare_provider=joined(cells[1]),
            medicines_as_written=joined(cells[2]), things_that_help=joined(cells[3]), **flds)

    # =================================================================== page 2
    med_rows = [
        ("med.glipizide", ["Glipizide 5 mg tablet", ["30 min before breakfast;", "can cause low sugar"],
                           "2.5 mg (1/2 tablet)", "7:30 AM"], ["07:30"]),
        ("med.metformin", ["Metformin 500 mg tablet", "Take with food", "500 mg (1 tablet)",
                           ["8 AM and 6 PM", "(breakfast, supper)"]], ["08:00", "18:00"]),
        ("med.lisinopril", ["Lisinopril 10 mg tablet", ["After BP check; no salt", "substitutes w/ potassium"],
                            "10 mg (1 tablet)", "8 AM"], ["08:00"]),
        ("med.aspirin", ["Aspirin 81 mg EC tablet", ["With food; swallow whole.", "LAST dose 12/15 evening"],
                         "81 mg (1 tablet)", "8 AM and 6 PM"], ["08:00", "18:00"]),
        ("med.acetaminophen", ["Acetaminophen 500 mg tablet", ["No other acetaminophen;", "max 3,000 mg in 24 hrs"],
                               "1,000 mg (2 tablets)", "8 AM, 2 PM, 8 PM"], ["08:00", "14:00", "20:00"]),
        ("med.vitamin_d3", ["Vitamin D3 1,000 units tablet", "With breakfast", "1,000 units (1 tablet)", "8 AM"],
         ["08:00"]),
        ("med.simvastatin", ["Simvastatin 20 mg tablet", "No grapefruit juice", "20 mg (1 tablet)", "8 PM"],
         ["20:00"]),
        ("med.senna_docusate", ["Senna-docusate 8.6/50 mg", ["Full glass of water; skip", "if stools loose/watery"],
                                "2 tablets", "8 PM (bedtime)"], ["20:00"]),
    ]
    for top, (fid, cells, times) in zip(row_tops(658.1, 8), med_rows):
        q = O.row(2, top, COLS4, cells)
        m = F[fid]
        assert m["times"] == times, (fid, m["times"])
        add(fid, q, 2, name=joined(cells[0]), instruction=joined(cells[1]), dose=joined(cells[2]),
            when=joined(cells[3]), times=m["times"])
    O.text(2, 40, 489.9, "+ 2 more medicines (as needed / emergency only) - see page 4", 6.6)

    prov_rows = [
        ("provider.pcp_lindqvist", [["Grace Lindqvist, MD", "Pleasant Ridge Primary Care (Synthetic)"],
                                    ["Primary care", "(internal medicine)"],
                                    ["15 Brookmere St, Suite 200", "Arlington, MA 02474"],
                                    ["781-555-0120", "after hours 781-555-0122"]]),
        ("provider.ortho_feldhaus", [["Marcus T. Feldhaus, MD", "Wrenfield Orthopedics (Synthetic)"],
                                     ["Orthopedic surgeon", "(did my knee)"],
                                     ["5 Wrenfield Way, Suite 210", "Burlington, MA 01803"],
                                     ["781-555-0110", "after hours 781-555-0111"]]),
        ("provider.home_health_thistlewood", [["Thistlewood Home Health", "(Synthetic) - nurse + PT"],
                                              ["Home health (Medicare)", "nursing and PT at home"],
                                              ["400 Meadowmere Rd, Suite 5", "Woburn, MA 01801"],
                                              ["781-555-0130", "24-hr nurse 781-555-0131"]]),
        ("provider.dietitian_molloy", [["Teresa Molloy, MS, RD, LDN", "Wrenfield Nutrition (Synthetic)"],
                                       "Dietitian", ["1 Wrenfield Way, Bldg C", "Burlington, MA 01803"],
                                       "781-555-0140"]),
        ("provider.eye_farouk", [["Nadia Farouk, OD", "Clearwater Eye (Synthetic)"],
                                 ["Optometrist", "(diabetic eye exam)"],
                                 ["88 Tannery Brook Rd, Suite 4", "Arlington, MA 02474"], "781-555-0170"]),
        ("provider.pharmacy_cobblestone", [["Cobblestone Community", "Pharmacy (Synthetic)"], "Pharmacy",
                                           ["142 Larkhill Avenue", "Arlington, MA 02474"],
                                           ["781-555-0150", "refills 781-555-0152"]]),
    ]
    for top, (fid, cells) in zip(row_tops(429.8, 6), prov_rows):
        q = O.row(2, top, COLS4, cells)
        p = F[fid]
        assert p["phone"] in joined(cells[3]), fid
        add(fid, q, 2, name=joined(cells[0]), specialty=joined(cells[1]), address=joined(cells[2]),
            phone=p["phone"], phone_as_written=joined(cells[3]))

    pay = pt["payer"]
    ins_cols = [(36.0, 360.0), (360.0, 574.6)]
    ins = [
        [f"{pay['primary']} - Medicare # {pay['medicare_number']}", "on member card"],
        ["Medigap Plan G - Harborlight Mutual (Synthetic), member ID SYN-MG-770482", "on member card"],
        ["Part D - Harborlight Rx PDP (Synthetic), member ID SYN-RX-004821", "on member card"],
    ]
    assert "SYN-MG-770482" in pay["supplement"] and "SYN-RX-004821" in pay["part_d"]
    for top, cells in zip(row_tops(251.3, 3), ins):
        O.row(2, top, ins_cols, cells, size=7.6)
    add("patient.payer", f"{pay['primary']} - Medicare # {pay['medicare_number']}", 2,
        primary=pay["primary"], medicare_number=pay["medicare_number"],
        supplement="Medigap Plan G - Harborlight Mutual (Synthetic), member ID SYN-MG-770482",
        part_d="Harborlight Rx PDP (Synthetic), member ID SYN-RX-004821")

    hosp = F["provider.hospital_wrenfield"]
    q = O.row(2, 133.2, [(36.0, 231.0), (231.0, 419.8), (419.8, 574.6)],
              [hosp["name"], hosp["address"], hosp["phone"]], size=7.6)
    add("provider.hospital_wrenfield", q, 2, name=hosp["name"], address=hosp["address"], phone=hosp["phone"],
        preferred=True)

    # =================================================================== page 3
    cg, rel, cm = c["caregiver"], c["caregiver"]["weekend_relief"], F["provider.care_manager_bellamy"]
    cr_cols = [(36.0, 231.0), (231.0, 428.4), (428.4, 574.6)]
    cr_rows = [
        [["Live-in caregiver from 11/30 (Mon 7 AM", "to Sat 7 AM): personal care, meals, driving"],
         [f"{cg['name']}, HHA", "Juniper Lane Home Care (Synthetic)"], cg["phone"]],
        [["Weekend relief caregiver (Sat 7 AM to", "Mon 7 AM), starting 12/5"],
         [f"{rel['name']}, {rel['credentials']}", "Juniper Lane Home Care (Synthetic)"], rel["phone"]],
        [["Care manager (RN) - questions,", "schedule changes, problems"],
         [cm["name"], "Juniper Lane Home Care (Synthetic)"], [cm["phone"], "after hours 781-555-0161"]],
        [["Medical alert pendant (24/7)"], ["BrightLine Alert (Synthetic)", "account SYN-BLA-30482"],
         "800-555-0188"],
    ]
    quotes3 = [O.row(3, top, cr_cols, cells) for top, cells in zip(row_tops(658.1, 4), cr_rows)]
    add("provider.care_manager_bellamy", quotes3[2], 3, name=cm["name"], organization=cm["organization"],
        phone=cm["phone"], after_hours="781-555-0161")

    # Advanced Care Planning: hand X on the blank lines of the three topics discussed
    for cx, cy in ((57.0, 509.5), (58.0, 445.5), (58.0, 356.5)):   # centres of the printed boxes
        O.text(3, cx - 3.0, cy - 3.4, "X", 10.5)
    hcp = c["advance_directives"]["health_care_proxy"]
    molst = c["advance_directives"]["molst"]
    dpoa = c["advance_directives"]["durable_power_of_attorney"]
    O.text(3, 247, 502.5, "MA Health Care Proxy signed 11/11/2026 (at Wrenfield, after surgery)", 7.6, max_w=322)
    O.text(3, 172, 439.5, hcp["summary_line"], 7.6, max_w=398)
    add("advance.health_care_proxy", hcp["summary_line"], 3, agent=hcp["agent"], agent_phone="919-555-0143",
        alternate_agent=hcp["alternate_agent"], executed_date=hcp["executed_date"], form="MA Health Care Proxy")
    molst_q = "Mass. MOLST signed 10/27/2026 with Dr. Lindqvist"
    O.text(3, 316, 340.5, molst_q + " - see page 4", 7.6, max_w=254)
    add("advance.molst", molst_q, 3, form="Mass. MOLST", date_signed=molst["date_signed"],
        clinician="Dr. Lindqvist", location="original on the refrigerator door")
    O.text(3, 232, 231.5, "- original in the red folder, top drawer of the living-room desk", 7.6, max_w=338)
    dpoa_q = "financial durable POA (3/15/2021): Leah M. Park"
    O.text(3, 166, 204.5, f"- also a {dpoa_q} - money matters only", 7.6, max_w=404)
    add("advance.durable_poa", dpoa_q, 3, agent=dpoa["agent"], executed_date=dpoa["executed_date"],
        scope="financial (money matters only)")
    O.text(3, 350, 177.5, "- MOLST original is on the refrigerator door", 7.6, max_w=222)

    # Plans for follow-up: blank space under the printed prompt (y 70 -> 22)
    appts = [
        ("appt.fasting_labs", "Thu 12/3 7:30 AM - fasting labs, Wrenfield lab, 15 Brookmere St Suite 120",
         "Thu 12/3 7:30 AM - fasting labs, Wrenfield lab, 15 Brookmere St Suite 120. Water only after 9:30 PM on 12/2. "
         "No glipizide or metformin until after the draw - bring them + breakfast.",
         dict(date="2026-12-03", time="07:30", fast_start="2026-12-02 21:30",
              hold_until_after_draw=["glipizide", "metformin"])),
        ("appt.pcp_followup", "Tue 12/8 1:30 PM (arrive 1:15) - Dr. Lindqvist follow-up",
         "Tue 12/8 1:30 PM (arrive 1:15) - Dr. Lindqvist follow-up: lab results, sugar + BP log, medicine review.",
         dict(date="2026-12-08", time="13:30", arrive_by="13:15", provider="Grace Lindqvist, MD")),
        ("appt.ortho_6wk", "Mon 12/21 10:15 AM (arrive 9:55 for X-rays) - Dr. Feldhaus 6-week knee check",
         "Mon 12/21 10:15 AM (arrive 9:55 for X-rays) - Dr. Feldhaus 6-week knee check, Wrenfield Orthopedics.",
         dict(date="2026-12-21", time="10:15", arrive_by="09:55", provider="Marcus T. Feldhaus, MD")),
    ]
    yy = 69.0
    O.text(3, 40, yy, "On the kitchen calendar:", 7.8)
    yy -= 9.6
    for fid, quote, line, flds in appts:
        assert line.startswith(quote), quote
        yy = O.wrap(3, 40, yy, line, width=530, size=7.3, leading=8.9)
        a = F[fid]
        add(fid, quote, 3, type=a["type"], location=a["location"], as_written=line, **flds)
    O.text(3, 40, yy, "Home PT Mon/Wed/Fri 10:30 through 12/18; home health nurse every Tuesday 10:30.", 7.3)

    # =================================================================== page 4
    leah, ruth, dan = F["contact.leah_park"], F["contact.ruth_okafor"], F["contact.daniel_park"]
    ec_cols = [(36.0, 194.4), (194.4, 281.5), (281.5, 409.0), (409.0, 574.6)]
    ec_rows = [
        ("contact.leah_park", [leah["name"], "Daughter (proxy)", [f"{leah['phone_mobile']} cell", f"{leah['phone_work']} work"],
                               "2218 Hollis Ridge Dr, Durham, NC 27705"]),
        ("contact.ruth_okafor", [ruth["name"], "Neighbor (key)", [f"{ruth['phone_mobile']} cell", f"{ruth['phone_home']} home"],
                                 "51 Quillfeather Lane (next door)"]),
        ("contact.daniel_park", [dan["name"], "Son-in-law", f"{dan['phone_mobile']} cell",
                                 "2218 Hollis Ridge Dr, Durham, NC 27705"]),
        (None, ["Juniper Lane on-call", "Home care agency", "781-555-0161", "1185 Harrowgate Ave, Lexington, MA"]),
    ]
    assert leah["address"].startswith("2218 Hollis Ridge Drive, Durham, NC 27705")
    for top, (fid, cells) in zip(row_tops(658.1, 4), ec_rows):
        q = O.row(4, top, ec_cols, cells)
        if fid:
            ct = F[fid]
            assert ct["phone_mobile"] in joined(cells[2]), fid
            add(fid, q, 4, name=joined(cells[0]), relation=joined(cells[1]), phone_mobile=ct["phone_mobile"],
                phone_as_written=joined(cells[2]), address=joined(cells[3]))

    cp_cols = [(87.8, 249.4), (249.4, 386.6), (386.6, 574.6)]
    copies = [
        ["Grace Lindqvist, MD", "781-555-0120", "15 Brookmere St, Suite 200, Arlington, MA 02474"],
        ["Leah M. Park (daughter)", "919-555-0143", "2218 Hollis Ridge Drive, Durham, NC 27705"],
        ["Ruth Okafor (neighbor)", "781-555-0127", "51 Quillfeather Lane, Arlington, MA"],
        ["Monique Bellamy, RN - Juniper Lane", "781-555-0162", "1185 Harrowgate Ave, Suite 3, Lexington, MA 02421"],
    ]
    for top, cells in zip(row_tops(455.0, 4), copies):
        O.row(4, top, cp_cols, cells, size=7.4)

    ox, ep, code = F["med.oxycodone"], F["med.epinephrine"], F["patient.code_status"]
    y = 350.0
    O.text(4, 40, y, "Notes (Leah, 11/22/2026)", 10)
    y -= 15
    O.text(4, 40, y, "More medicines - continued from page 2 (as needed / emergency only):", 8.6)
    y -= 11.5
    ox_q = f"Oxycodone 5 mg tablet - {ox['dose']} only for severe knee pain"
    y = O.wrap(4, 50, y, ox_q + " not relieved by acetaminophen; at least 6 hours apart, no more than 3 in "
               "24 hours. Kept in the locked medication box. No alcohol or sleep aids.", width=518, size=8.4,
               leading=10.8)
    add("med.oxycodone", ox_q, 4, name="Oxycodone 5 mg tablet", dose=ox["dose"], prn=True, min_interval_hours=6,
        max_doses_per_day=3)
    y -= 2
    ep_q = f"Epinephrine 0.3 mg auto-injector - {ep['dose']} into the outer thigh"
    y = O.wrap(4, 50, y, ep_q + " for anaphylaxis (peanuts, shellfish), then call 911; a 2nd one after 5 minutes "
               "if not better. Red pouch on the kitchen counter next to the refrigerator - it goes to every "
               "appointment.", width=518, size=8.4, leading=10.8)
    add("med.epinephrine", ep_q, 4, name="Epinephrine 0.3 mg auto-injector", dose=ep["dose"], prn=True,
        route="into the outer thigh", indication="anaphylaxis (peanuts, shellfish)", repeat_after_minutes=5)
    y -= 6
    code_q = "Code status: Full Code - attempt CPR, intubate and ventilate, transfer to hospital"
    y = O.wrap(4, 40, y, code_q + " (MOLST 10/27/2026). The MOLST original is on the refrigerator door.",
               width=528, size=8.6, leading=11)
    add("patient.code_status", code_q, 4, value=code["value"], molst_signed="2026-10-27")
    y -= 6
    O.text(4, 40, y, "When to call (from her discharge papers and the nurse):", 8.6)
    y -= 11.5
    calls = [
        "Blood sugar below 70: 15-15 rule (4 oz juice or 4 glucose tablets, recheck in 15 minutes) and call the "
        "home health nurse. Below 54, confused or can't swallow safely: 911.",
        "Temperature 101.0 F or higher, chills, or the incision redder, warmer, swollen, draining or opening: call "
        "Dr. Feldhaus's office the same day (after hours 781-555-0111).",
        "New calf pain, swelling, redness or warmth: call the surgeon's office the same day. Sudden shortness of "
        "breath, chest pain or coughing up blood: 911.",
        "Bleeding on aspirin (nosebleed that won't stop in 10 minutes, blood in urine, black stools, unusual "
        "bruising): call the surgeon's office. Heavy bleeding: 911.",
        "BP top number 160+ or bottom 100+ on a recheck, or top number below 100 or dizzy: call the nurse or "
        "Dr. Lindqvist the same day. Top 180+ or bottom 110+ with chest pain, short of breath, bad headache or "
        "weakness: 911.",
        "No bowel movement in 3 days: call the home health nurse (24-hr line 781-555-0131).",
    ]
    for line in calls:
        y = O.wrap(4, 50, y, "- " + line, width=518, size=8.2, leading=10.4)
        y -= 1.5
    y -= 8
    O.text(4, 40, y, "Filled out with Mom by Leah M. Park (daughter), 11/22/2026", 8.6)
    sig = dg.handwriting_image("Leah M. Park", font="Script", px=64, color=(26, 43, 140))
    O.pages[4].append({"x": 330, "y": y - 6, "w": 120, "h": 24, "image": sig})

    # =================================================================== build
    dg.overlay_on_official_form(printable_blank(), O.pages, path, keep_pages=[1, 2, 3, 4], title=plan["title"],
                                author=f"{author} - family caregiver", document_date=date)
    w.check_assigned(facts, plan["facts"], DOC_ID)
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=CATEGORY, document_date=date,
                author=f"{author} - family caregiver", facts=facts, official_form=plan["official_form"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
