"""mar_december: Pre-printed monthly Medication Administration Record for December 2026.

SYNTHETIC demonstration record for a fictional patient. Every patient fact is read from
canonical/maya.json. The form is a home-care "MAR / medication reminder record": the client
self-administers from a weekly organizer and the agency caregiver reminds, observes and
initials. Layout follows common paper MARs: client header with allergies and code status,
one block per medication (name, label directions, purpose, prescriber, notes) with one
row per scheduled time and day columns 1-31, a legend of codes, a PRN record, an
emergency-use record, an initials/signature key and a notes page. All administration
cells are EMPTY (blank form printed before the month starts). Aspirin rows are blocked
out after the 18:00 dose on 12/15; 12/3 fasting-lab cells are highlighted.
"""

from __future__ import annotations

import calendar
import datetime as dt
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))

import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.pagesizes import LETTER, landscape  # noqa: E402
from reportlab.lib.utils import simpleSplit  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402

DOC_ID = "mar_december"
YEAR, MONTH = 2026, 12

W, H = landscape(LETTER)          # 792 x 612
LM, RM = 24.0, 24.0
CW = W - LM - RM                  # 744
DESC_W = 212.0
HOUR_W = 30.0
NDAYS = calendar.monthrange(YEAR, MONTH)[1]
DAY_W = (CW - DESC_W - HOUR_W) / NDAYS
X_DESC = LM
X_HOUR = LM + DESC_W
X_DAY0 = X_HOUR + HOUR_W
GRID_BOTTOM_MIN = 100.0           # leave room for the legend + footer + banner

TEAL = colors.HexColor("#1D5C63")
TEAL_TINT = colors.HexColor("#E3EFF0")
RED = colors.HexColor("#9B1C1C")
GRID = colors.HexColor("#6B6B6B")
LIGHT = colors.HexColor("#B9B9B9")
FAST_FILL = colors.HexColor("#FFF2B3")
HATCH = colors.HexColor("#8A8A8A")

F = {}


def fonts() -> None:
    F["reg"] = dg.font("ArialNarrow", "Helvetica")
    F["bold"] = dg.font("ArialNarrow-Bold", "Helvetica-Bold")
    F["ital"] = dg.font("ArialNarrow-Italic", "Helvetica-Oblique")
    F["a"] = dg.font("Arial", "Helvetica")
    F["ab"] = dg.font("Arial-Bold", "Helvetica-Bold")


def sw(text: str, font: str, size: float) -> float:
    return pdfmetrics.stringWidth(text, font, size)


def us(iso: str | None) -> str:
    return dg.fmt_date(iso, "us") if iso else ""


def disp(text: str) -> str:
    return re.sub(r"\b(\d{4})-(\d{2})-(\d{2})\b", lambda mo: f"{mo.group(2)}/{mo.group(3)}/{mo.group(1)}", text)


def plan_entry(c: dict) -> dict:
    for d in c["documents"]:
        if d.get("doc_id") == DOC_ID:
            return d
    raise SystemExit(f"{DOC_ID}: not in the canonical document plan")


def by_id(items: list[dict]) -> dict[str, dict]:
    return {it["fact_id"]: it for it in items}


def first_sentence(text: str) -> str:
    m = re.match(r"(.+?\.)(\s|$)", text)
    return m.group(1) if m else text


# --------------------------------------------------------------------------------------
# medication / monitoring blocks
# --------------------------------------------------------------------------------------

class Block:
    """A row group of the MAR grid: description cell spanning one row per scheduled time."""

    def __init__(self, key: str, title: str, quoted: str, details: list[str], hours: list[str],
                 kind: str = "med", title_quoted: bool = True):
        self.key = key
        self.title = title
        self.quoted = quoted          # directions text (wrapped, kept free of other text)
        self.details = details
        self.hours = hours
        self.kind = kind
        self.title_quoted = title_quoted
        self.lines: list[tuple[str, str, float, float, colors.Color]] = []   # text, font, size, leading, color
        self.n_quoted = 0
        self.row_h: list[float] = []

    def layout(self) -> float:
        w = DESC_W - 7
        self.lines = []
        for t in simpleSplit(self.title, F["bold"], 7.6, w):
            self.lines.append((t, F["bold"], 7.6, 8.6, colors.black))
        for t in simpleSplit(self.quoted, F["reg"], 7.0, w):
            self.lines.append((t, F["reg"], 7.0, 8.0, colors.black))
        self.n_quoted = len(self.lines)
        for d in self.details:
            col = RED if d.startswith("!") else colors.HexColor("#333333")
            d = d.lstrip("!")
            fnt = F["bold"] if col == RED else F["ital"]
            for t in simpleSplit(d, fnt, 6.5, w):
                self.lines.append((t, fnt, 6.5, 7.4, col))
        pad = 3.0
        desc_h = pad * 2 + sum(ln[3] for ln in self.lines)
        quoted_h = pad + sum(ln[3] for ln in self.lines[:self.n_quoted]) + 2.5
        n = len(self.hours)
        min_row = 15.0
        total = max(desc_h, quoted_h + min_row * (n - 1), min_row * n)
        if n == 1:
            self.row_h = [total]
        elif total / n >= quoted_h:
            self.row_h = [total / n] * n
        else:
            rest = (total - quoted_h) / (n - 1)
            self.row_h = [quoted_h] + [rest] * (n - 1)
        return total

    @property
    def height(self) -> float:
        return sum(self.row_h)


def build_blocks(c: dict) -> list[Block]:
    meds = by_id(c["medications"])
    mon = by_id(c["monitoring"])
    prov = by_id(c["providers"])
    labs = by_id(c["appointments"])["appt.fasting_labs"]
    lab_day = dt.date.fromisoformat(labs["date"])

    def presc(m: dict) -> str:
        return prov[m["prescriber_fact_id"]]["name"]

    def med_block(fid: str, details: list[str], quote_full: bool = True) -> Block:
        m = meds[fid]
        sig = m["sig"] if quote_full else m["sig"]
        start = f"start {us(m['start_date'])}"
        if m["end_date"]:
            start += f", stop {us(m['end_date'])}"
        base = [f"For: {m['purpose']}. {presc(m)}; {start}."]
        hours = list(m["times"]) or ["PRN"]
        return Block(fid, m["name"], sig, base + details, hours)

    bg, bp = mon["monitor.blood_glucose"], mon["monitor.blood_pressure"]
    blocks: list[Block] = []
    blocks.append(Block(
        bg["fact_id"], "Blood glucose - fingerstick (Maya checks her own)", bg["summary_line"],
        ["Initial when checked; write the reading in the glucose and BP log (kitchen clipboard).",
         "!Below 70: 15-15 rule and call the home health nurse the same day. Below 54, confused, very drowsy "
         "or cannot swallow safely: call 911.",
         f"12/{lab_day.day}: check about 06:45 before leaving for the fasting lab (in place of 07:15)."],
        list(bg["times"]), kind="monitor"))
    blocks.append(Block(
        bp["fact_id"], "Blood pressure - automatic cuff", bp["summary_line"],
        [f"Target: {bp['target']}. Rest 5 minutes first; record BP and pulse in the log.",
         "!Call the nurse or PCP the same day if the top number is below 100 or she is dizzy when standing, "
         "or if the top number is 160 or higher or the bottom number 100 or higher on a recheck."],
        list(bp["times"]), kind="monitor"))
    gli, met = meds["med.glipizide"], meds["med.metformin"]
    blocks.append(med_block("med.glipizide", [
        first_sentence(gli["food_instructions"]) + " " + gli["food_instructions"].split(". ", 1)[1],
        f"!12/{lab_day.day} fasting labs: do NOT take before the {labs['time']} draw; take with breakfast right after.",
        "Auxiliary: " + "; ".join(gli["auxiliary_labels"]).lower().capitalize() + "."]))
    blocks.append(med_block("med.lisinopril", [
        "Blood pressure is checked at 07:20 before this dose.",
        "Do not use salt substitutes that contain potassium."]))
    blocks.append(med_block("med.metformin", [
        met["food_instructions"],
        f"!12/{lab_day.day} fasting labs: do NOT take before the {labs['time']} draw; take with breakfast right after."]))
    asp = meds["med.aspirin"]
    blocks.append(med_block("med.aspirin", [
        asp["food_instructions"],
        f"!LAST DOSE: evening (18:00) dose on Tuesday {us(asp['end_date'])}. Rows blocked out from 12/16.",
        "No ibuprofen, naproxen or other NSAIDs unless the surgeon approves."]))
    blocks.append(med_block("med.vitamin_d3", ["Over-the-counter supplement. " + meds["med.vitamin_d3"]["food_instructions"]]))
    apap = meds["med.acetaminophen"]
    blocks.append(med_block("med.acetaminophen", [
        f"!Limit {apap['max_daily_dose']}.",
        disp(apap["planned_review"]) + "."]))
    blocks.append(med_block("med.simvastatin", [meds["med.simvastatin"]["food_instructions"]]))
    sen = meds["med.senna_docusate"]
    blocks.append(med_block("med.senna_docusate", [
        sen["food_instructions"], sen["special_instructions"]]))
    oxy = meds["med.oxycodone"]
    blocks.append(Block(
        "med.oxycodone", oxy["name"] + "  (C-II, locked box)", first_sentence(oxy["sig"]),
        [oxy["sig"].split(". ", 1)[1],
         f"For: {oxy['purpose']}. {presc(oxy)}.",
         "PRN: initial the day's box for each dose and record time and pain score on the PRN record (page 3)."],
        ["PRN"]))
    epi = meds["med.epinephrine"]
    blocks.append(Block(
        "med.epinephrine", epi["name"] + "  (EMERGENCY)", first_sentence(epi["sig"]),
        [epi["sig"].split(". ", 1)[1],
         "Red pouch on the kitchen counter next to the refrigerator; goes with Maya to every appointment.",
         "Record any use on the emergency-use record (page 3)."],
        ["PRN"]))
    for b in blocks:
        b.layout()
    return blocks


# --------------------------------------------------------------------------------------
# drawing
# --------------------------------------------------------------------------------------

def draw_header(cv, ctx: dict, page_title: str) -> float:
    """Agency header, client strip, allergy strip. Returns the y below the header."""
    agency, pt = ctx["agency"], ctx["patient"]
    top = H - 22
    dg.draw_logo(cv, "leaf", LM, top - 22, 22, "#1D5C63", "#7FB7A4")
    cv.setFillColor(TEAL)
    cv.setFont(F["ab"], 11.5)
    cv.drawString(LM + 28, top - 9, agency["name"])
    cv.setFont(F["a"], 6.6)
    cv.setFillColor(colors.HexColor("#333333"))
    cv.drawString(LM + 28, top - 19, f"{agency['address']}  |  Office {agency['phone']}  |  "
                                    f"On-call 24/7 {agency['after_hours_on_call']}  |  Fax {agency['fax']}")
    cv.setFillColor(colors.black)
    cv.setFont(F["ab"], 13)
    cv.drawRightString(W - RM, top - 9, "MEDICATION ADMINISTRATION RECORD")
    cv.setFont(F["a"], 7.2)
    cv.drawRightString(W - RM, top - 19, page_title)

    # client strip ---------------------------------------------------------------------
    y0 = top - 28
    box_h = 36
    cv.setStrokeColor(GRID)
    cv.setLineWidth(0.7)
    cv.rect(LM, y0 - box_h, CW, box_h, stroke=1, fill=0)
    cv.setFillColor(TEAL_TINT)
    cv.rect(LM + 0.4, y0 - 12.4, CW - 0.8, 12, stroke=0, fill=1)

    def field(x: float, y: float, label: str, value: str, size: float = 7.3) -> float:
        cv.setFillColor(colors.HexColor("#444444"))
        cv.setFont(F["ab"], size - 0.8)
        cv.drawString(x, y, label)
        lx = x + sw(label, F["ab"], size - 0.8) + 4.5   # > x_tolerance, so the extractor keeps the space
        cv.setFillColor(colors.black)
        cv.setFont(F["a"], size)
        cv.drawString(lx, y, value)
        return lx + sw(value, F["a"], size)

    r1, r2, r3 = y0 - 9, y0 - 21.5, y0 - 32
    field(LM + 4, r1, "CLIENT:", pt["full_name"], 8)
    field(LM + 160, r1, "DOB:", f"{pt['dob_display']} (age {pt['age']})", 8)
    field(LM + 280, r1, "CLIENT ID:", pt["other_identifiers"]["agency_client_id"], 8)
    field(LM + 410, r1, "CODE STATUS:", pt["code_status"]["value"], 8)
    cv.setFont(F["ab"], 9.5)
    cv.setFillColor(TEAL)
    cv.drawRightString(W - RM - 5, r1 - 0.5, ctx["month_label"])
    pcp, ortho, pharm = ctx["pcp"], ctx["ortho"], ctx["pharmacy"]
    field(LM + 4, r2, "Primary care:", f"{pcp['name']} - {pcp['phone']}")
    field(LM + 206, r2, "Surgeon:", f"{ortho['name']} - {ortho['phone']}")
    field(LM + 410, r2, "Pharmacy:", f"{pharm['name']} - {pharm['phone']}")
    cg, relief, cm = ctx["caregiver"], ctx["relief"], ctx["care_manager"]
    field(LM + 4, r3, "Live-in caregiver:", f"{cg['name']} - {cg['phone']} (Mon 07:00 - Sat 07:00)")
    field(LM + 300, r3, "Weekend relief:", f"{relief['name']} - {relief['phone']}")
    field(LM + 500, r3, "Care manager:", f"{cm['name']} - {cm['phone']}")

    # allergy strip ---------------------------------------------------------------------
    ya = y0 - box_h - 3
    ah = 12.5
    cv.setFillColor(colors.HexColor("#FBE9E9"))
    cv.setStrokeColor(RED)
    cv.setLineWidth(1.1)
    cv.rect(LM, ya - ah, CW, ah, stroke=1, fill=1)
    cv.setFillColor(RED)
    cv.setFont(F["ab"], 7.6)
    cv.drawString(LM + 4, ya - 9, "ALLERGIES:")
    x = LM + 4 + sw("ALLERGIES:", F["ab"], 7.6) + 4
    cv.setFont(F["ab"], 7.4)
    txt = "   |   ".join(a["summary_line"] for a in ctx["allergies"])
    cv.drawString(x, ya - 9, txt)
    return ya - ah


def draw_role_strip(cv, y: float, ctx: dict) -> float:
    size = min(7.2, 7.2 * (CW - 6) / sw(ctx["role_line"], F["ital"], 7.2))   # shrink to fit the margins
    cv.setFont(F["ital"], size)
    cv.setFillColor(colors.HexColor("#222222"))
    cv.drawString(LM + 2, y - 9, ctx["role_line"])
    return y - 12


def day_dates() -> list[dt.date]:
    return [dt.date(YEAR, MONTH, d) for d in range(1, NDAYS + 1)]


def draw_grid_header(cv, y: float) -> float:
    """Column headings with day numbers and weekdays; returns y of the first body row."""
    h1, h2 = 11.0, 9.0
    cv.setFillColor(TEAL)
    cv.rect(LM, y - h1 - h2, CW, h1 + h2, stroke=0, fill=1)
    cv.setFillColor(colors.white)
    cv.setFont(F["ab"], 7.2)
    cv.drawString(X_DESC + 4, y - 8.5, "MEDICATION - STRENGTH - DIRECTIONS")
    cv.setFont(F["a"], 6.2)
    cv.drawString(X_DESC + 4, y - h1 - 6.8, "Purpose, prescriber and special notes")
    cv.setFont(F["ab"], 6.6)
    cv.drawCentredString(X_HOUR + HOUR_W / 2, y - 8.5, "HOUR")
    for i, d in enumerate(day_dates()):
        cx = X_DAY0 + DAY_W * (i + 0.5)
        cv.setFont(F["ab"], 7.2)
        cv.drawCentredString(cx, y - 8.5, str(d.day))
        cv.setFont(F["a"], 5.6)
        cv.drawCentredString(cx, y - h1 - 6.6, ["M", "Tu", "W", "Th", "F", "Sa", "Su"][d.weekday()])
    cv.setStrokeColor(colors.white)
    cv.setLineWidth(0.4)
    for i in range(NDAYS + 1):
        x = X_DAY0 + DAY_W * i
        cv.line(x, y, x, y - h1 - h2)
    cv.line(X_HOUR, y, X_HOUR, y - h1 - h2)
    return y - h1 - h2


def draw_block(cv, b: Block, y_top: float, blocks_ctx: dict) -> float:
    """Draw one block starting at y_top; returns the y of its bottom edge."""
    total = b.height
    y_bot = y_top - total
    # description text
    pad = 3.0
    base = y_top - pad
    baselines = []
    for (t, fnt, size, lead, col) in b.lines:
        base -= lead
        baselines.append(base + (lead - size) * 0.45)
    # weekend shading (body only, very light) and special cells first (under the grid lines)
    row_tops = []
    yy = y_top
    for rh in b.row_h:
        row_tops.append(yy)
        yy -= rh
    for i, d in enumerate(day_dates()):
        x = X_DAY0 + DAY_W * i
        if d.weekday() >= 5:
            cv.setFillColor(colors.HexColor("#F4F4F4"))
            cv.rect(x, y_bot, DAY_W, total, stroke=0, fill=1)
    fast_day = blocks_ctx["fast_day"]
    for r, hour in enumerate(b.hours):
        top, rh = row_tops[r], b.row_h[r]
        if (b.key, hour) in blocks_ctx["fast_cells"]:
            x = X_DAY0 + DAY_W * (fast_day - 1)
            cv.setFillColor(FAST_FILL)
            cv.rect(x, top - rh, DAY_W, rh, stroke=0, fill=1)
    # discontinued hatch
    disc = blocks_ctx["discontinued"].get(b.key)
    if disc:
        x0 = X_DAY0 + DAY_W * disc
        cv.saveState()
        p = cv.beginPath()
        p.rect(x0, y_bot, X_DAY0 + DAY_W * NDAYS - x0, total)
        cv.clipPath(p, stroke=0, fill=0)
        cv.setFillColor(colors.HexColor("#ECECEC"))
        cv.rect(x0, y_bot, X_DAY0 + DAY_W * NDAYS - x0, total, stroke=0, fill=1)
        cv.setStrokeColor(HATCH)
        cv.setLineWidth(0.5)
        span = X_DAY0 + DAY_W * NDAYS - x0
        k = -total
        while k < span:
            cv.line(x0 + k, y_bot, x0 + k + total, y_top)
            k += 6
        cv.restoreState()
    # grid lines
    cv.setStrokeColor(GRID)
    cv.setLineWidth(0.8)
    cv.rect(LM, y_bot, CW, total, stroke=1, fill=0)
    cv.setLineWidth(0.4)
    cv.line(X_HOUR, y_top, X_HOUR, y_bot)
    cv.setStrokeColor(LIGHT)
    for i in range(NDAYS + 1):
        x = X_DAY0 + DAY_W * i
        cv.line(x, y_top, x, y_bot)
    for r in range(1, len(b.hours)):
        cv.setStrokeColor(GRID)
        cv.line(X_HOUR, row_tops[r], LM + CW, row_tops[r])
    # description lines
    for (t, fnt, size, lead, col), bl in zip(b.lines, baselines):
        cv.setFont(fnt, size)
        cv.setFillColor(col)
        cv.drawString(X_DESC + 3.5, bl, t)
    # hour labels: snap to a description baseline at or after the last quoted line,
    # so pdfplumber never splices an hour into the middle of the quoted directions
    hour_bl = []
    for r, hour in enumerate(b.hours):
        top, rh = row_tops[r], b.row_h[r]
        bot = top - rh
        centre = (top + bot) / 2 - 2.5
        cands = [bl for k, bl in enumerate(baselines) if k >= b.n_quoted - 1 and bot + 2.5 < bl < top - 5]
        if cands:
            bl = min(cands, key=lambda v: abs(v - centre))
        else:
            bl = centre
            near = [v for v in baselines if abs(v - bl) < 4]
            if near:
                bl = near[0]
        hour_bl.append(bl)
        cv.setFont(F["ab"], 7.6 if hour != "PRN" else 7.0)
        cv.setFillColor(RED if hour == "PRN" else colors.black)
        cv.drawCentredString(X_HOUR + HOUR_W / 2, bl, hour)
    if disc:
        bl = hour_bl[-1]
        text = f"DISCONTINUED - course complete after the 18:00 dose on 12/{disc}"
        x0 = X_DAY0 + DAY_W * disc
        span = X_DAY0 + DAY_W * NDAYS - x0
        cv.setFillColor(colors.white)
        tw = sw(text, F["ab"], 7.0)
        cv.rect(x0 + span / 2 - tw / 2 - 3, bl - 2.5, tw + 6, 9.5, stroke=0, fill=1)
        cv.setFillColor(RED)
        cv.setFont(F["ab"], 7.0)
        cv.drawCentredString(x0 + span / 2, bl, text)
    return y_bot


def draw_legend(cv, y: float) -> None:
    """Codes legend under the grid (two lines, full width)."""
    cv.setStrokeColor(GRID)
    cv.setLineWidth(0.6)
    h = 30
    cv.rect(LM, y - h, CW, h, stroke=1, fill=0)
    cv.setFont(F["ab"], 7.0)
    cv.setFillColor(colors.black)
    cv.drawString(LM + 4, y - 9, "CODES:")
    cv.setFont(F["a"], 6.9)
    cv.drawString(LM + 36, y - 9,
                  "Initials = reminded, dose taken (observed)    R = Refused / declined    H = Held per written "
                  "instruction    A = Away (appointment, outing)    S = Asleep - reminder deferred    "
                  "N = Not available / organizer empty - call care manager")
    cv.drawString(LM + 36, y - 18.5,
                  "V = Vomited after dose    D = Discontinued    Circle initials for any dose not taken and explain "
                  "on the notes page.    Monitoring rows: initial and write the reading in the log.")
    cv.setFillColor(FAST_FILL)
    cv.rect(LM + 36, y - 28.2, 9, 6.5, stroke=1, fill=1)
    cv.setFillColor(colors.black)
    cv.drawString(LM + 49, y - 27.5,
                  "= 12/3 fasting lab day (see the important notes on page 3)    Hatched cells = discontinued    "
                  "Shaded columns = Saturday/Sunday (weekend relief caregiver)")


def table(cv, x: float, y: float, widths: list[float], header: list[str], rows: list[list[str]],
          row_h: float = 15.0, head_h: float = 12.0, size: float = 7.0) -> float:
    """Simple ruled table with a shaded header; returns y of the bottom."""
    total_w = sum(widths)
    cv.setFillColor(TEAL_TINT)
    cv.rect(x, y - head_h, total_w, head_h, stroke=0, fill=1)
    cv.setFillColor(colors.black)
    cv.setFont(F["ab"], size)
    cx = x
    for wcol, hd in zip(widths, header):
        cv.drawString(cx + 3, y - head_h + 3.5, hd)
        cx += wcol
    yy = y - head_h
    cv.setFont(F["a"], size)
    for r in rows:
        cx = x
        for wcol, val in zip(widths, r):
            if val:
                cv.drawString(cx + 3, yy - row_h + 4.5, val)
            cx += wcol
        yy -= row_h
    cv.setStrokeColor(GRID)
    cv.setLineWidth(0.5)
    cv.rect(x, yy, total_w, y - yy, stroke=1, fill=0)
    cv.line(x, y - head_h, x + total_w, y - head_h)
    for k in range(1, len(rows)):
        cv.setStrokeColor(LIGHT)
        cv.line(x, y - head_h - k * row_h, x + total_w, y - head_h - k * row_h)
    cx = x
    cv.setStrokeColor(LIGHT)
    for wcol in widths[:-1]:
        cx += wcol
        cv.line(cx, y, cx, yy)
    return yy


def section_title(cv, x: float, y: float, text: str, width: float = CW) -> float:
    cv.setFillColor(TEAL)
    cv.rect(x, y - 12, width, 12, stroke=0, fill=1)
    cv.setFillColor(colors.white)
    cv.setFont(F["ab"], 7.8)
    cv.drawString(x + 4, y - 8.8, text)
    return y - 12


# --------------------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------------------

def main() -> int:
    fonts()
    c = dg.load_canonical()
    plan = plan_entry(c)
    doc_date = plan["document_date"]
    pt = c["patient"]
    prov = by_id(c["providers"])
    meds = by_id(c["medications"])
    agency = c["agency"]
    cg = c["caregiver"]
    labs = by_id(c["appointments"])["appt.fasting_labs"]
    safety = by_id(c["safety_precautions"])
    terms = agency["service_terms"]
    month_label = dt.date(YEAR, MONTH, 1).strftime("%B %Y").upper()
    fast_day = dt.date.fromisoformat(labs["date"]).day
    asp_end = dt.date.fromisoformat(meds["med.aspirin"]["end_date"])

    ctx = {
        "agency": agency, "patient": pt, "pcp": prov["provider.pcp_lindqvist"],
        "ortho": prov["provider.ortho_feldhaus"], "pharmacy": prov["provider.pharmacy_cobblestone"],
        "caregiver": cg, "relief": cg["weekend_relief"], "care_manager": prov[cg["reports_to_fact_id"]],
        "allergies": c["allergies"], "month_label": f"MONTH: {month_label}",
        "role_line": (f"Caregiver role per service agreement of {us(terms['agreement_date'])}: medication "
                      f"reminders/assistance only. {pt['first_name']} self-administers from the weekly organizer filled by the "
                      "home health nurse; the caregiver reminds, observes and initials. Caregivers do not fill organizers, "
                      "change doses or perform fingersticks."),
    }
    blocks_ctx = {
        "fast_day": fast_day,
        "fast_cells": {("med.glipizide", "07:30"), ("med.metformin", "08:00"),
                       ("monitor.blood_glucose", "07:15")},
        "discontinued": {"med.aspirin": asp_end.day},
    }
    blocks = build_blocks(c)

    path = dg.packet_path(plan["filename"])
    author = f"{plan['author_person']}, {plan['author_org']}"
    cv = dg.open_canvas(path, title=plan["title"], author=author, document_date=doc_date,
                        pagesize=(W, H), banner="footer",
                        footer_left=f"Form JLHC-MAR-01 (Rev. 06/2026)  |  {pt['full_name']}  |  {month_label}  |  "
                                    f"Printed {us(doc_date)} by {plan['author_person']}")

    # ----- grid pages ------------------------------------------------------------------
    remaining = list(blocks)
    page = 0
    grid_pages = 0
    while remaining:
        page += 1
        grid_pages += 1
        y = draw_header(cv, ctx, f"Self-administration with caregiver reminders  -  grid page {grid_pages}")
        if page == 1:
            y = draw_role_strip(cv, y, ctx)
        y -= 3
        y = draw_grid_header(cv, y)
        while remaining and y - remaining[0].height >= GRID_BOTTOM_MIN:
            y = draw_block(cv, remaining.pop(0), y, blocks_ctx)
        if remaining and grid_pages > 3:
            raise SystemExit("MAR grid does not fit")
        draw_legend(cv, min(y - 4, GRID_BOTTOM_MIN - 6))
        cv.showPage()

    # ----- page: important notes + PRN record + emergency record ------------------------------
    y = draw_header(cv, ctx, "Important notes, PRN record and emergency-use record")
    y -= 5
    y = section_title(cv, LM, y, f"IMPORTANT NOTES FOR {month_label}")
    notes = [
        labs["summary_line"],
        f"12/{fast_day} morning: blood sugar check about 06:45 before leaving (in place of 07:15); leave home by "
        f"{labs['transport'].split('by ')[-1].rstrip(')')}; bring glipizide, metformin, breakfast and the epinephrine pouch.",
        f"Aspirin 81 mg: last dose is the evening (18:00) dose on Tuesday {us(meds['med.aspirin']['end_date'])}. "
        "Do not stop early without talking to the surgeon.",
        safety["safety.opioid"]["summary_line"],
        safety["safety.acetaminophen_limit"]["summary_line"],
        "Report any missed or refused dose to the care manager the same day. Call 911 first for any emergency.",
    ]
    yy = y - 3
    cv.setStrokeColor(GRID)
    for i, n in enumerate(notes):
        cv.setFillColor(colors.black)
        cv.setFont(F["ab"], 7.6)
        cv.drawString(LM + 4, yy - 8.5, f"{i + 1}.")
        yy = dg.draw_wrapped(cv, n, LM + 16, yy - 8.5, CW - 22, font_name=F["a"], size=7.6, leading=9.2) + 9.2 - 2.5
        yy -= 1.5
    cv.setLineWidth(0.6)
    cv.rect(LM, yy - 2, CW, y - yy + 2, stroke=1, fill=0)
    y = yy - 10

    oxy = meds["med.oxycodone"]
    y = section_title(cv, LM, y, f"PRN RECORD - {oxy['name'].upper()} (at least {oxy['prn_min_interval_hours']} hours "
                                 f"apart; no more than {oxy['prn_max_doses_per_day']} doses in 24 hours)")
    widths = [52, 48, 66, 186, 74, 80, 70, 70, 98]
    header = ["Date", "Time taken", "Pain before (0-10)", "Reason / activity", "Next dose not before",
              "Doses in last 24 h", "Pain 1 hr after", "Drowsy? Y/N", "Caregiver initials"]
    y = table(cv, LM, y, widths, header, [[""] * len(widths) for _ in range(9)], row_h=14.5)
    y -= 10
    epi = meds["med.epinephrine"]
    y = section_title(cv, LM, y, f"EMERGENCY-USE RECORD - {epi['name'].upper()} (call 911 right after using it)")
    widths = [60, 56, 250, 80, 90, 110, 98]
    header = ["Date", "Time given", "Symptoms / possible exposure", "Time 911 called", "2nd dose time",
              "Given by", "Initials"]
    y = table(cv, LM, y, widths, header, [[""] * len(widths) for _ in range(2)], row_h=14.5)
    cv.showPage()

    # ----- page: initials key, notes (back of MAR), preparation --------------------------------
    y = draw_header(cv, ctx, "Initials / signature key and medication notes")
    y -= 5
    y = section_title(cv, LM, y, "INITIALS / SIGNATURE KEY - everyone who initials this record signs here once")
    widths = [60, 210, 250, 224]
    header = ["Initials", "Printed name", "Title / role", "Signature"]
    cm = prov[cg["reports_to_fact_id"]]
    rows = [["", cg["name"], f"Live-in caregiver - {cg['credentials'].split(' (')[0]}, {agency['name']}", ""],
            ["", cg["weekend_relief"]["name"], f"Weekend relief caregiver ({cg['weekend_relief']['credentials']})", ""],
            ["", cm["name"], "RN care manager (reviews this record)", ""],
            ["", "", "", ""], ["", "", "", ""]]
    y = table(cv, LM, y, widths, header, rows, row_h=16)
    cv.setFont(F["a"], 7.2)
    cv.setFillColor(colors.black)
    cv.drawString(LM + 2, y - 10, f"Live-in caregiver: {cg['name']} - {cg['phone']} - {cg['credentials']}.")
    y -= 20
    y = section_title(cv, LM, y, "MEDICATION NOTES - explain every circled entry, refusal (R), hold (H) or other code")
    widths = [52, 44, 150, 40, 320, 60, 78]
    header = ["Date", "Time", "Medication", "Code", "Reason / what was done / who was notified", "Time notified",
              "Initials"]
    y = table(cv, LM, y, widths, header, [[""] * len(widths) for _ in range(11)], row_h=15)
    y -= 12
    cv.setFont(F["a"], 7.2)
    cv.setFillColor(colors.black)
    dg.draw_wrapped(cv, (f"Transcribed from the pharmacy medication profile of {us('2026-11-25')} "
                         f"({ctx['pharmacy']['name']}) and the prescribers' written instructions. Any change during the "
                         "month: draw a line through the old entry, write D and the date, and start a new row on the "
                         "next blank MAR page. The caregiver never changes a dose on their own."),
                    LM + 2, y, CW * 0.55, font_name=F["a"], size=7.2, leading=8.8)
    dg.draw_signature_line(cv, LM + CW * 0.6, y - 12, CW * 0.4, label="Prepared by (RN care manager)",
                           signature=cm["name"].split(",")[0], date_value=us(doc_date),
                           printed_name=f"{cm['name']}, Care Manager, {agency['name']}")
    cv.showPage()
    cv.save()

    # ----- facts --------------------------------------------------------------------------
    allergies = c["allergies"]
    facts = [
        dg.fact("patient.identity", "patient", f"CLIENT: {pt['full_name']} DOB: {pt['dob_display']} (age {pt['age']})",
                name=pt["full_name"], dob=pt["dob"], age=pt["age"],
                agency_client_id=pt["other_identifiers"]["agency_client_id"]),
        dg.fact("patient.code_status", "patient", f"CODE STATUS: {pt['code_status']['value']}",
                value=pt["code_status"]["value"]),
    ]
    for a in allergies:
        facts.append(dg.fact(a["fact_id"], "allergy", a["summary_line"], allergen=a["allergen"],
                             reaction=a["reaction"], severity=a["severity"]))
    for b in blocks:
        if b.kind == "med":
            m = meds[b.key]
            quote = f"{m['name']} {b.quoted}"
            if b.key in ("med.oxycodone", "med.epinephrine"):
                quote = f"{b.title} {b.quoted}"
            fields = {"name": m["name"], "dose": m["dose"], "route": m["route"], "frequency": m["frequency"],
                      "times": list(m["times"]), "prn": m["prn"], "directions": m["sig"],
                      "purpose": m["purpose"], "prescriber": prov[m["prescriber_fact_id"]]["name"],
                      "start_date": m["start_date"], "end_date": m["end_date"]}
            if m["fact_id"] == "med.aspirin":
                fields["last_dose"] = f"{m['end_date']} 18:00"
            if m["fact_id"] in ("med.glipizide", "med.metformin"):
                fields["held_on_lab_day"] = f"{labs['date']}: take after the {labs['time']} draw with breakfast"
            if m["prn"]:
                fields.update(prn_min_interval_hours=m["prn_min_interval_hours"],
                              prn_max_doses_per_day=m["prn_max_doses_per_day"], max_daily_dose=m["max_daily_dose"])
            facts.append(dg.fact(m["fact_id"], "medication", quote, fields=fields))
        else:
            mo = by_id(c["monitoring"])[b.key]
            facts.append(dg.fact(b.key, "monitoring", mo["summary_line"], type=mo["type"], frequency=mo["frequency"],
                                 times=list(mo["times"]), target=mo["target"]))
    facts.append(dg.fact("appt.fasting_labs", "appointment", labs["summary_line"], date=labs["date"],
                         time=labs["time"], type=labs["type"], fast_start=labs["fast_start"],
                         hold_until_after_draw=["glipizide", "metformin"]))
    for sid in ("safety.opioid", "safety.acetaminophen_limit"):
        facts.append(dg.fact(sid, "safety", safety[sid]["summary_line"], title=safety[sid]["title"]))
    pcp, ortho, pharm = ctx["pcp"], ctx["ortho"], ctx["pharmacy"]
    facts.append(dg.fact("provider.pcp_lindqvist", "provider", f"Primary care: {pcp['name']} - {pcp['phone']}",
                         name=pcp["name"], role="Primary care", phone=pcp["phone"]))
    facts.append(dg.fact("provider.ortho_feldhaus", "provider", f"Surgeon: {ortho['name']} - {ortho['phone']}",
                         name=ortho["name"], role="Surgeon", phone=ortho["phone"]))
    facts.append(dg.fact("provider.pharmacy_cobblestone", "provider", f"Pharmacy: {pharm['name']} - {pharm['phone']}",
                         name=pharm["name"], phone=pharm["phone"]))
    facts.append(dg.fact("caregiver.profile", "caregiver",
                         f"Live-in caregiver: {cg['name']} - {cg['phone']} - {cg['credentials']}.",
                         name=cg["name"], role=cg["role"], phone=cg["phone"], credentials=cg["credentials"],
                         scope="medication reminders/assistance; client self-administers"))
    assigned, have = set(plan["facts"]), {f["fact_id"] for f in facts}
    if assigned != have:
        raise SystemExit(f"{DOC_ID}: fact mismatch, missing {sorted(assigned - have)}, extra {sorted(have - assigned)}")
    dg.finalize(DOC_ID, path=path, title=plan["title"], category=plan["category"], document_date=doc_date,
                author=author, facts=facts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
