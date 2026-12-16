"""Test case family_handover: today's home-school note for Timmy Miller (fictional).

SYNTHETIC demonstration record. The teacher's daily note that comes home in the backpack: a short,
dated list about this day only. Saathi keeps these as notes for 2026-12-03, not as lasting facts.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
import _family as fam  # noqa: E402
from _fx_common import dg  # noqa: E402

DOC_ID = "timmy_school_note"
BLUE, BLUE_ACCENT = "#2B4C7E", "#A9BEDD"


def main() -> int:
    c = fam.load()
    p = fam.plan(c, DOC_ID)
    sn = c["school_note"]
    date = p["document_date"]
    path = fx.packet_path(fam.CASE_ID, p["filename"])
    lh = dg.Letterhead(org="Larch Hill Elementary (Synthetic)", department="Grade 3  |  Home-school note",
                       address_lines=["40 Larch Hill Road, Cambridge, MA 02139"], phone="617-555-0130",
                       logo="leaf", color=BLUE, accent=BLUE_ACCENT, style="classic")
    doc = dg.DocBuilder(path, title=p["title"], author=sn["teacher"], document_date=date, letterhead=lh,
                        footer_left=f"Home-school note - {c['patient']['full_name']} - {fx.us(date)}",
                        base_font="Helvetica", font_size=10.5, accent=BLUE, margins=(56, 56, 52, 60))
    doc.title_block("HOME-SCHOOL NOTE", subtitle="Comes home in the backpack every day",
                    meta=[("Date", f"Thursday {fx.us(date)}"), ("Student", c["patient"]["full_name"])])
    doc.heading("Today", 2)
    for it in sn["items"]:
        doc.paragraph(dg.esc(it["item"]), style="body", spaceAfter=4)
    doc.paragraph(dg.esc(f"From {sn['teacher']}"), style="small")
    pages = doc.build()

    fam.write_expected(c)
    facts = [dg.fact(it["fact_id"], "handover_note", it["item"], date=sn["date"], **{"from": sn["from"]}, item=it["item"]) for it in sn["items"]]
    fam.finalize(c, DOC_ID, path, facts)
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
