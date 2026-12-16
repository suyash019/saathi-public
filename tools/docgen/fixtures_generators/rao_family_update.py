"""Test case family_handover: last night's update from Mom for Thursday (fictional).

SYNTHETIC demonstration record. The message a parent writes the evening before a handover,
printed. Every item is about Thursday 2026-12-03 only.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
import _family as fam  # noqa: E402
from _fx_common import dg  # noqa: E402

DOC_ID = "rao_family_update"
PLUM, PLUM_ACCENT = "#5B3A6B", "#CDB7D9"


def main() -> int:
    c = fam.load()
    p = fam.plan(c, DOC_ID)
    up = c["family_update"]
    date = p["document_date"]
    path = fx.packet_path(fam.CASE_ID, p["filename"])
    lh = dg.Letterhead(org="Miller Family (Synthetic)", department="Message for Grandma",
                       address_lines=[c["patient"]["address"]["single_line"]], phone=c["contacts"][0]["phone"],
                       logo="leaf", color=PLUM, accent=PLUM_ACCENT, style="centered")
    doc = dg.DocBuilder(path, title=p["title"], author=p["author_person"], document_date=date, letterhead=lh,
                        footer_left=f"Update from Mom - written {fx.us(date)} for Thursday {fx.us(up['for_date'])}",
                        base_font="Helvetica", font_size=10.5, accent=PLUM, margins=(56, 56, 52, 60))
    doc.title_block("UPDATE FOR THURSDAY", subtitle="Written Wednesday night",
                    meta=[("Written", fx.us(date)), ("For", f"Thursday {fx.us(up['for_date'])}")])
    doc.paragraph("Hi Mom, a few things for tomorrow:", style="body", spaceAfter=6)
    for it in up["items"]:
        doc.paragraph(dg.esc(it["item"]), style="body", spaceAfter=4)
    first_name = p["author_person"].split()[0]
    doc.paragraph(dg.esc(f"Thank you! Love, {first_name}"), style="body")
    pages = doc.build()

    fam.write_expected(c)
    facts = [dg.fact(it["fact_id"], "handover_note", it["item"], date=up["for_date"], **{"from": up["from"]}, item=it["item"]) for it in up["items"]]
    fam.finalize(c, DOC_ID, path, facts)
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
