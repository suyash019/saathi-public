"""Test case family_handover: the Miller family's calendar for the week of Nov 30 (fictional).

SYNTHETIC demonstration record. A printed shared family calendar, the kind on the fridge or in a
phone. Thursday is detailed because that is Grandma's afternoon; other days are one line each.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _fx_common as fx  # noqa: E402
import _family as fam  # noqa: E402
from _fx_common import dg  # noqa: E402

DOC_ID = "rao_family_calendar"
ORANGE, ORANGE_ACCENT = "#9A4A12", "#F1C49B"


def row_text(e: dict) -> str:
    if "window" in e or "time" not in e:
        return e["label"]
    when = fx.ampm(e["time"]) + (f"-{fx.ampm(e['end'])}" if e.get("end") else "")
    return f"{when} {e['label']}"


def main() -> int:
    c = fam.load()
    p = fam.plan(c, DOC_ID)
    cal = c["calendar"]
    day = c["meta"]["demo_day"]
    date = p["document_date"]
    path = fx.packet_path(fam.CASE_ID, p["filename"])
    lh = dg.Letterhead(org="Miller Family (Synthetic)", department="Family calendar",
                       address_lines=[c["patient"]["address"]["single_line"]], phone=c["contacts"][0]["phone"],
                       logo="leaf", color=ORANGE, accent=ORANGE_ACCENT, style="band")
    doc = dg.DocBuilder(path, title=p["title"], author=p["author_person"], document_date=date, letterhead=lh,
                        footer_left=f"Miller family calendar - week of {fx.us(cal['week_of'])}",
                        base_font="Helvetica", font_size=10.0, accent=ORANGE, margins=(54, 54, 50, 58))
    doc.title_block("FAMILY CALENDAR", subtitle=f"Week of Monday {fx.us(cal['week_of'])}", meta=[("Printed", fx.us(date))])
    doc.heading(f"Thursday {fx.us(day)}", 2)
    lines = {}
    for e in cal["thursday"]:
        text = row_text(e)
        lines[e["fact_id"]] = text
        doc.paragraph(dg.esc(text), style="body", spaceAfter=1)
        extra = e.get("instruction") or e.get("note")
        if extra:
            lines[e["fact_id"] + "#detail"] = extra
            doc.paragraph(dg.esc(extra), style="small", leftIndent=14, spaceAfter=3)
    doc.heading("Rest of the week", 2)
    for o in cal["other_days"]:
        doc.paragraph(dg.esc(o), style="body_tight", spaceAfter=1)
    pages = doc.build()

    fam.write_expected(c)
    facts = []
    for e in cal["thursday"]:
        fid, q = e["fact_id"], lines[e["fact_id"]]
        detail = e.get("instruction") or e.get("note")
        if e["entity"] == "caregiver_schedule":
            facts.append(dg.fact(fid, "caregiver_schedule", q, days=e["days"], start=e["start"], end=e["end"]))
        elif e["entity"] == "appointment":
            facts.append(dg.fact(fid, "appointment", q, title=e["label"], date=day, time=e["time"], duration_minutes=e["duration_minutes"],
                                 location=e["location"], **({"caregiver_role": detail} if detail else {})))
        elif e["entity"] == "routine":
            facts.append(dg.fact(fid, "routine", q, meal=fid.split(".")[1], time=e["time"]))
        else:
            fields = {"task": e["label"], "days": "Thursday"}
            if "window" in e:
                fields["times"] = e["window"]
            else:
                fields["times"] = e["time"]
                if e.get("end"):
                    fields["end"] = e["end"]
            if e.get("minutes"):
                fields["minutes_per_occurrence"] = e["minutes"]
            if detail:
                fields["instruction"] = detail
            facts.append(dg.fact(fid, "care_task", q, **fields))
    fam.finalize(c, DOC_ID, path, facts)
    print(f"{path.name}: {pages} page(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
