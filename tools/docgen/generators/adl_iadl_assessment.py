"""adl_iadl_assessment: Katz Index of Independence in ADLs + Lawton-Brody IADL Scale (typed PDF).

Juniper Lane Home Care (Synthetic), 2026-11-17, Monique Bellamy, RN. Both instruments are
recreated in the agency's own layout (item structure and 1/0 scoring, criteria paraphrased)
with citation lines; they are not copies of the publishers' sheets. Item ratings, scores and
totals come from canonical functional_status (Katz 4/6, Lawton 3/8).
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import docgen as dg  # noqa: E402
import _w4_common as w4  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.platypus import Paragraph, Table, TableStyle  # noqa: E402

DOC_ID = "adl_iadl_assessment"

# Katz criteria (paraphrased): (independence = 1 point, dependence = 0 points)
KATZ_CRITERIA = {
    "Bathing": ("Bathes self completely, or needs help with only one part of the body such as the back, "
                "genital area or a disabled limb.",
                "Needs help bathing more than one part of the body, or help getting in or out of the tub or "
                "shower; or requires total bathing."),
    "Dressing": ("Gets clothes from closets and drawers and puts on clothes and outer garments, including "
                 "fasteners; may need help tying shoes.",
                 "Needs help with dressing self or needs to be completely dressed."),
    "Toileting": ("Goes to the toilet, gets on and off, arranges clothes and cleans genital area without help.",
                  "Needs help transferring to the toilet or cleaning self, or uses a bedpan or commode."),
    "Transferring": ("Moves in and out of bed or chair unassisted; mechanical transfer aids are acceptable.",
                     "Needs help moving from bed to chair or requires a complete transfer."),
    "Continence": ("Exercises complete self-control over urination and defecation.",
                   "Is partially or totally incontinent of bowel or bladder."),
    "Feeding": ("Gets food from plate into mouth without help; food may be prepared by another person.",
                "Needs partial or total help with feeding or requires parenteral feeding."),
}

# Lawton-Brody IADL options (paraphrased), each (text, points)
LAWTON_OPTIONS = {
    "Ability to use telephone": [
        ("Operates telephone on own initiative; looks up and dials numbers", 1),
        ("Dials a few well-known numbers", 1),
        ("Answers telephone but does not dial", 1),
        ("Does not use telephone at all", 0)],
    "Shopping": [
        ("Takes care of all shopping needs independently", 1),
        ("Shops independently for small purchases", 0),
        ("Needs to be accompanied on any shopping trip", 0),
        ("Completely unable to shop", 0)],
    "Food preparation": [
        ("Plans, prepares and serves adequate meals independently", 1),
        ("Prepares adequate meals if supplied with ingredients", 0),
        ("Heats and serves prepared meals, or prepares meals but does not maintain an adequate diet", 0),
        ("Needs to have meals prepared and served", 0)],
    "Housekeeping": [
        ("Maintains house alone or with occasional help (for example heavy-work domestic help)", 1),
        ("Performs light daily tasks such as dishwashing and bed making", 1),
        ("Performs light daily tasks but cannot maintain an acceptable level of cleanliness", 1),
        ("Needs help with all home maintenance tasks", 1),
        ("Does not participate in any housekeeping tasks", 0)],
    "Laundry": [
        ("Does personal laundry completely", 1),
        ("Launders small items such as socks and stockings", 1),
        ("All laundry must be done by others", 0)],
    "Mode of transportation": [
        ("Travels independently on public transportation or drives own car", 1),
        ("Arranges own travel via taxi but does not otherwise use public transportation", 1),
        ("Travels on public transportation when accompanied by another", 1),
        ("Travel limited to taxi or automobile with assistance of another", 0),
        ("Does not travel at all", 0)],
    "Responsibility for own medications": [
        ("Is responsible for taking medication in correct dosages at correct time", 1),
        ("Takes responsibility if medication is prepared in advance in separate dosage", 0),
        ("Is not capable of dispensing own medication", 0)],
    "Ability to handle finances": [
        ("Manages financial matters independently (budgets, writes checks, pays bills, goes to the bank); "
         "collects and keeps track of income", 1),
        ("Manages day-to-day purchases but needs help with banking and major purchases", 1),
        ("Incapable of handling money", 0)],
}


def check_para(doc, checked: bool, text: str, width: float, size: float = 8.0, bold: bool = False):
    """A vector checkbox followed by wrapping text, for use inside a table cell."""
    def draw(c, w, h):
        dg.draw_checkbox(c, 0.5, h - size * 0.95, checked, size=size, font_size=size)
    box = dg.drawing_flowable(12, size * 1.2, draw)
    st = doc.style("cell_bold" if bold else "cell", fontSize=size, leading=size * 1.22)
    para = Paragraph(dg.esc(text), st)
    t = Table([[box, para]], colWidths=[13, width - 13])
    t.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                           ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                           ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    return t


def main() -> int:
    c = dg.load_canonical()
    ix = w4.index(c)
    plan = next(x for x in c["documents"] if x["doc_id"] == DOC_ID)
    date = plan["document_date"]
    p = c["patient"]
    ag = c["agency"]
    fs = c["functional_status"]
    katz, lawton = fs["katz"], fs["lawton"]
    author = plan["author_person"]
    path = dg.packet_path(plan["filename"])

    doc = dg.DocBuilder(
        path, title="ADL/IADL Assessment - Katz Index and Lawton IADL Scale", author=f"{author}, {ag['name']}",
        subject="Functional assessment: Katz ADL index and Lawton-Brody IADL scale", document_date=date,
        letterhead=w4.agency_letterhead(c), running_header=w4.running_header(c),
        footer_left="JLHC Form FA-210  Functional Assessment ADL/IADL (Rev. 03/2026)",
        margins=(50, 50, 54, 60), font_size=9)
    W = doc.width
    facts: list[dict] = []
    F = facts.append

    doc.title_block("FUNCTIONAL ASSESSMENT", subtitle="Activities of Daily Living (Katz Index) and Instrumental "
                    "Activities of Daily Living (Lawton-Brody Scale)",
                    meta=[("Assessment date", w4.d(date)), ("Client ID", ag["client_id"]),
                          ("Setting", "Client home"), ("Assessor", author)])
    doc.label_values([
        ("Client", p["full_name"]), ("Date of birth", f"{p['dob_display']} ({p['age']})"),
        ("Assessment", "Initial (start of service)"), ("Primary diagnosis", "Aftercare, right TKA (11/10/2026)"),
    ], columns=2, label_width=84)
    doc.label_values([
        ("Information from", "Client interview and direct observation; daughter Leah M. Park for the level of "
                             "function before surgery"),
    ], columns=1, label_width=84)
    F(dg.fact("patient.identity", "patient", f"Client {p['full_name']} Date of birth {p['dob_display']} ({p['age']})",
              full_name=p["full_name"], dob=p["dob"], age=p["age"]))

    # ------------------------------------------------------------------ Katz
    w4.section(doc, "PART 1. KATZ INDEX OF INDEPENDENCE IN ACTIVITIES OF DAILY LIVING (ADL)", 200)
    doc.paragraph("Check the one description that applies to each activity. Independence (1 point) means the "
                  "activity is done with NO supervision, direction or personal assistance. Dependence (0 points) "
                  "means supervision, direction, personal assistance or total care is needed.", style="small")
    widths = [84, (W - 84 - 44) / 2, (W - 84 - 44) / 2, 44]
    rows = []
    for it in katz["items"]:
        ind, dep = KATZ_CRITERIA[it["item"]]
        indep = it["score"] == 1
        rows.append([f"<b>{it['item'].upper()}</b>",
                     check_para(doc, indep, ind, widths[1] - 8),
                     check_para(doc, not indep, dep, widths[2] - 8),
                     f"<b>{it['score']}</b>"])
    total = sum(it["score"] for it in katz["items"])
    assert total == katz["total"]
    rows.append(["", "", "<b>TOTAL POINTS (0-6)</b>", f"<b>{total}</b>"])
    doc.table(rows, header=["Activity", "Independence (1 point)", "Dependence (0 points)", "Points"],
              col_widths=widths, align=["left", "left", "left", "center"], zebra=False)
    doc.paragraph("Scoring: 6 = full function; 4 = moderate impairment; 2 or less = severe functional impairment.",
                  style="small")

    doc.heading("Katz score summary and observations", 3)
    sum_rows = []
    for it in katz["items"]:
        sum_rows.append([it["item"], str(it["score"]), it["level"], it["description"]])
        F(dg.fact(it["fact_id"], "functional_status", f"{it['item']} {it['score']} {it['level']} {it['description']}",
                  item=it["item"], score=it["score"], level=it["level"], description=it["description"]))
    doc.table(sum_rows, header=["Activity", "Points", "Rating", "Observation"], col_widths=[78, 40, 74, W - 192],
              align=["left", "center", "left", "left"])
    doc.spacer(3)
    doc.paragraph(f"<b>Result:</b> {dg.esc(katz['summary_line'])} Interpretation: "
                  f"{dg.esc(katz['interpretation'].lower())}.", markup=True)
    F(dg.fact("func.katz_total", "functional_status", katz["summary_line"], total=katz["total"], max=katz["max"],
              interpretation=katz["interpretation"]))
    doc.paragraph(f"Source: {katz['citation']}. Recreated in agency layout with paraphrased criteria.",
                  style="tiny")

    # ------------------------------------------------------------------ Lawton
    doc.page_break()
    doc.heading("PART 2. LAWTON-BRODY INSTRUMENTAL ACTIVITIES OF DAILY LIVING (IADL) SCALE", 1)
    doc.paragraph("Check the one description in each domain that best matches the client's current highest level "
                  "of functioning. Each domain scores 1 or 0; the summary score ranges from 0 (low function, "
                  "dependent) to 8 (high function, independent).", style="small")
    lrows: list[list] = []
    style_cmds: list[tuple] = []
    opt_w = W - 50
    for k, it in enumerate(lawton["items"]):
        letter = "ABCDEFGH"[k]
        opts = LAWTON_OPTIONS[it["item"]]
        hits = [o for o in opts if o[0].startswith(it["level"])]
        assert len(hits) == 1 and hits[0][1] == it["score"], (it["item"], it["level"])
        r0 = len(lrows) + 1  # +1 for the header row
        lrows.append([f"<b>{letter}. {it['item'].upper()}</b>", f"<b>Score: {it['score']}</b>"])
        style_cmds += [("BACKGROUND", (0, r0), (-1, r0), colors.HexColor("#E4EDE8")),
                       ("LINEABOVE", (0, r0), (-1, r0), 0.8, colors.HexColor("#2F5D50"))]
        for j, (text, pts) in enumerate(opts, start=1):
            lrows.append([check_para(doc, (text, pts) == hits[0], f"{j}. {text}", opt_w - 8), str(pts)])
    doc.table(lrows, header=["Domain / response", "Points"], col_widths=[opt_w, 50], align=["left", "center"],
              zebra=False, grid="horizontal", extra_style=style_cmds)

    doc.cond_page_break(220)
    doc.heading("Lawton score summary", 3)
    srows = []
    for it in lawton["items"]:
        srows.append([it["item"], str(it["score"]), it["level"]])
        F(dg.fact(it["fact_id"], "functional_status", f"{it['item']} {it['score']} {it['level']}",
                  item=it["item"], score=it["score"], level=it["level"], description=it["description"]))
    ltotal = sum(it["score"] for it in lawton["items"])
    assert ltotal == lawton["total"]
    srows.append(["<b>TOTAL SCORE (0-8)</b>", f"<b>{ltotal}</b>", f"Before surgery: {lawton['baseline_before_surgery']}"])
    w4.check_fit("lawton.domain", [it["item"] for it in lawton["items"]], 150, 8)
    doc.table(srows, header=["Domain", "Score", "Response selected"], col_widths=[150, 44, W - 194],
              align=["left", "center", "left"])
    doc.spacer(3)
    doc.paragraph("Assessor observations:", style="bold")
    w4.bullets(doc, [f"{it['item']}: {it['description']}." for it in lawton["items"]], style="small")
    doc.paragraph(f"<b>Result:</b> {dg.esc(lawton['summary_line'])}", markup=True)
    F(dg.fact("func.lawton_total", "functional_status", lawton["summary_line"], total=lawton["total"],
              max=lawton["max"], baseline_before_surgery=lawton["baseline_before_surgery"]))
    doc.paragraph(f"Source: {lawton['citation']}. Recreated in agency layout with paraphrased response wording.",
                  style="tiny")

    # ------------------------------------------------------------------ related findings / goals
    w4.section(doc, "PART 3. RELATED FINDINGS AND ADL GOALS", 200)
    mob, cog = fs["mobility"], fs["cognition"]
    doc.label_values([
        ("Mobility", mob["summary_line"]),
        ("Cognition", w4.us(cog["summary_line"])),
        ("Equipment", fs["dme"]["summary_line"].replace("Equipment: r", "R")),
    ], columns=1, label_width=84)
    F(dg.fact("func.mobility", "functional_status", mob["summary_line"], device=mob["device"],
              transfers=mob["transfers"], stairs=mob["stairs"], weight_bearing="as tolerated, right leg"))
    F(dg.fact("func.cognition", "functional_status", w4.us(cog["summary_line"]), status="Cognitively intact",
              mini_cog="5 of 5", mini_cog_date="2026-11-13"))

    goals = [ix["goal.dressing"], ix["goal.bathing"]]
    grow = []
    for g in goals:
        grow.append([g["goal"], w4.d(g["target_date"]), w4.us(g["baseline"]), w4.us(g["review"])])
    w4.check_fit("goal", [g["goal"] for g in goals], 258, 8)
    doc.spacer(4)
    doc.table(grow, header=["ADL goal", "Target date", "Baseline", "Review"], col_widths=[258, 54, 100, W - 412])
    for g, r in zip(goals, grow):
        F(dg.fact(g["fact_id"], "care_goal", f"{r[0]} {r[1]}", goal=g["goal"], target_date=g["target_date"],
                  baseline=g["baseline"]))
    doc.paragraph("Reassess both scales at the care manager visit on 12/10/2026 and when the client's condition "
                  "changes.", style="small")

    with doc.keep_together():
        doc.heading("ASSESSOR", 2)
        doc.signature([{"label": "RN Care Manager", "signature": "Monique Bellamy RN",
                        "name": f"{author}, Care Manager", "date": w4.d(date)}], columns=2)

    n = doc.build()
    print(f"built {path.name}: {n} pages")
    dg.finalize(DOC_ID, path=path, title=plan["title"], category="functional_assessment", document_date=date,
                author=f"{author}, {ag['name']}", facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
