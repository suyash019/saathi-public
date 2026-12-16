"""Example generator: a tour of the docgen toolkit (skipped by build_all: name starts with "_").

Writes ONLY to tools/docgen/_scratch/example/ (gitignored). The content is placeholder
demo text for a placeholder patient; real packet generators take every patient fact from
the canonical profile via docgen.load_canonical().

Run:  tools/docgen/.venv/Scripts/python.exe tools/docgen/generators/_example.py
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # for verify_all

import docgen as dg  # noqa: E402
from reportlab.lib import colors  # noqa: E402

OUT = dg.SCRATCH_DIR / "example"
PACKET = OUT / "packet"
MANIFESTS = OUT / "manifest"
DATE = "2026-11-20"

CLINIC = dg.Letterhead(
    org="Example Demo Clinic (Synthetic)",
    department="Placeholder Department of Demonstrations",
    address_lines=["100 Placeholder Way, Suite 1", "Exampletown, MA 00000"],
    phone="617-555-0142", fax="617-555-0143", email="frontdesk@example.org",
    website="www.example.org", logo="cross", color="#1F4E79", accent="#6FA8DC",
)


def build_text_pdf() -> Path:
    path = dg.packet_path("example_visit_note.pdf", PACKET)
    doc = dg.DocBuilder(path, title="Demo Visit Note", author="Demo Clinician (synthetic)",
                        document_date=DATE, letterhead=CLINIC,
                        running_header="TEST PATIENT (DEMO)  |  MRN SYN-000000  |  DOB 01/01/1900",
                        footer_left="Form SYN-DEMO-01 (Rev. 11/2026)", watermark=True)
    doc.title_block("DEMO VISIT NOTE", subtitle="Toolkit demonstration - placeholder content only",
                    meta=[("Visit date", dg.fmt_date(DATE)), ("Clinician", "Demo Clinician, MD")])
    doc.heading("Patient", 1)
    doc.label_values([("Name", "Test Patient (Demo)"), ("MRN", "SYN-000000"),
                      ("Date of birth", "01/01/1900"), ("Phone", "617-555-0150"),
                      ("Address", "1 Placeholder Rd, Exampletown, MA 00000", 2)], columns=2)
    doc.spacer(6)
    doc.label_values([("Primary contact", "Demo Contact"), ("Relationship", "Placeholder"),
                      ("Contact phone", "617-555-0151")], columns=3, style="stacked")
    doc.heading("Placeholder list (table demo)", 1)
    doc.table([["DEMO-ITEM-A", "1 unit", "once daily", "placeholder row"],
               ["DEMO-ITEM-B", "2 units", "twice daily", "placeholder row"]],
              header=["Item", "Amount", "Frequency", "Note"], col_widths=[0.3, 0.15, 0.2, 0.35])
    doc.heading("Checklist", 2)
    doc.checkboxes(["Yes", "No"], prompt="Demo question answered?", selected=["Yes"])
    doc.checkboxes([("Option one", True), ("Option two", False), ("Option three", True)],
                   layout="vertical", prompt="Pick options:")
    doc.note("This note demonstrates the toolkit. It is not a clinical record.", title="Demo")
    doc.paragraph("Long paragraph to force a second page. " * 60)
    doc.heading("Signatures", 2)
    doc.signature([{"label": "Clinician signature", "signature": "Demo Clinician", "name": "Demo Clinician, MD",
                    "date": dg.fmt_date(DATE)},
                   {"label": "Reviewer signature", "signature": "D. Reviewer", "name": "Demo Reviewer, RN",
                    "date": dg.fmt_date(DATE), "as_image": False, "signature_font": "Handwriting"}])
    n = doc.build()
    print(f"built {path.name}: {n} pages")
    return path


def facts_for_demo() -> list[dict]:
    return [
        dg.fact("demo.patient.name", "patient", "Name Test Patient (Demo)", name="Test Patient (Demo)"),
        dg.fact("demo.item.a", "item", "DEMO-ITEM-A 1 unit once daily placeholder row",
                name="DEMO-ITEM-A", amount="1 unit", frequency="once daily"),
        dg.fact("demo.question", "answer", "Demo question answered? [X] Yes [ ] No", answer="Yes"),
    ]


def build_overlay_form() -> Path:
    """Make a small blank AcroForm (stand-in for a downloaded .gov form) and fill it."""
    blank = OUT / "forms" / "demo_blank_form.pdf"
    blank.parent.mkdir(parents=True, exist_ok=True)
    from reportlab.pdfgen import canvas
    c = canvas.Canvas(str(blank), pagesize=dg.LETTER, invariant=1)
    c.setFont("Helvetica-Bold", 14)
    c.drawString(72, 720, "DEMO BLANK FORM (stand-in for an official form)")
    c.setFont("Helvetica", 9)
    c.drawString(72, 680, "1. Patient name")
    c.acroForm.textfield(name="patient_name", x=160, y=672, width=250, height=18, borderWidth=1)
    c.drawString(72, 650, "2. Member ID")
    c.acroForm.textfield(name="member_id", x=160, y=642, width=150, height=18, borderWidth=1,
                         maxlen=10, fieldFlags="comb")
    c.drawString(72, 620, "3. Consent given")
    c.acroForm.checkbox(name="consent_yes", x=160, y=616, size=12, buttonStyle="cross")
    c.drawString(178, 620, "Yes")
    c.acroForm.checkbox(name="consent_no", x=210, y=616, size=12, buttonStyle="cross")
    c.drawString(228, 620, "No")
    c.drawString(72, 590, "4. Notes")
    c.acroForm.textfield(name="notes", x=160, y=540, width=300, height=60, borderWidth=1,
                         fieldFlags="multiline")
    c.showPage()
    c.save()
    fields = dg.form_fields(blank)
    print("blank form fields:", [(f["name"], f["type"], f["rect"]) for f in fields])
    hit = dg.find_text(blank, "Patient name")[0]
    out = dg.packet_path("example_filled_form.pdf", PACKET)
    n = dg.overlay_on_official_form(blank, {1: [
        {"field": "patient_name", "text": "Test Patient (Demo)"},
        {"field": "member_id", "text": "SYN0000001"},
        {"field": "consent_yes", "check": True},
        {"field": "notes", "text": "Placeholder note text that wraps inside the multiline field box. " * 2},
        {"x": hit["x0"], "y": hit["bottom"] + 20, "text": "Demo Clinic (Synthetic) - filled by overlay",
         "font": "Helvetica-Oblique", "size": 8},
        {"x": 160, "y": 500, "signature": "Test Patient", "h": 22},
    ]}, out, title="Demo filled form", author="Demo", document_date=DATE)
    print(f"overlay wrote {out.name}: {n} page(s)")
    return out


def build_photo() -> tuple[Path, str]:
    def draw(c, w, h):
        c.setFont("Helvetica-Bold", 9)
        c.drawString(8, h - 14, "DEMO PHARMACY (Synthetic)  617-555-0160")
        c.setLineWidth(0.6)
        c.line(8, h - 18, w - 8, h - 18)
        c.setFont("Helvetica-Bold", 11)
        c.drawString(8, h - 34, "TEST PATIENT (DEMO)")
        c.setFont("Helvetica", 9)
        c.drawString(8, h - 48, "DEMO-ITEM-A 1 unit")
        c.drawString(8, h - 60, "Use once daily as placeholder.")
        c.setFillColor(colors.HexColor("#B00020"))
        c.drawString(8, h - 74, "Rx SYN-0000001   Qty 30   Refills 0")

    img, text = dg.render_label(draw, 3.6, 1.6)
    path = PACKET / "example_label_photo.jpg"
    dg.photo_from_images([img], path, seed=7, curvature=0.35, background="wood")
    return path, text


def main() -> int:
    problems: list[str] = []

    pdf = build_text_pdf()
    dg.preview_png(pdf, OUT / "previews" / "visit_note_p1.png", dpi=70)
    _, p = dg.finalize("_example", path=pdf, title="Demo Visit Note", category="visit_note",
                       document_date=DATE, author="Demo Clinician, MD", facts=facts_for_demo(),
                       manifest_dir=MANIFESTS, canonical=False, raise_on_problems=False)
    problems += p

    scanned = PACKET / "example_visit_note_scanned.pdf"
    texts = dg.scanify(pdf, scanned, seed=11, dpi=150, document_date=DATE, title=scanned.stem)
    dg.preview_png(scanned, OUT / "previews" / "scanned_p1.png", dpi=70)
    _, p = dg.finalize("_example_scanned", path=scanned, title="Demo Visit Note (scan)", category="visit_note",
                       document_date=DATE, author="Demo Clinician, MD", facts=facts_for_demo(),
                       scanned=True, page_text=texts, manifest_dir=MANIFESTS, canonical=False,
                       raise_on_problems=False)
    problems += p
    assert not any(t.strip() for t in dg.extract_page_texts(scanned)), "scan has a text layer"

    fax = PACKET / "example_visit_note_fax.pdf"
    fax_texts = dg.scanify(pdf, fax, seed=11, style="fax", dpi=200, document_date=DATE)
    dg.preview_png(fax, OUT / "previews" / "fax_p1.png", dpi=70)
    _, p = dg.finalize("_example_fax", path=fax, title="Demo Visit Note (fax)", category="visit_note",
                       document_date=DATE, author="Demo Clinician, MD", facts=facts_for_demo()[:1],
                       scanned=True, page_text=fax_texts, manifest_dir=MANIFESTS, canonical=False,
                       raise_on_problems=False)
    problems += p

    filled = build_overlay_form()
    dg.preview_png(filled, OUT / "previews" / "filled_form_p1.png", dpi=80)
    _, p = dg.finalize("_example_form", path=filled, title="Demo filled form", category="form",
                       document_date=DATE, author="Demo",
                       facts=[dg.fact("demo.form.name", "patient", "Test Patient (Demo)"),
                              dg.fact("demo.form.member", "coverage", "S Y N 0 0 0 0 0 0 1")],
                       manifest_dir=MANIFESTS, canonical=False, raise_on_problems=False)
    problems += p

    photo, label_text = build_photo()
    _, p = dg.finalize("_example_photo", path=photo, title="Demo label photo", category="medication_label",
                       document_date=DATE, author="Demo Pharmacy (Synthetic)",
                       facts=[dg.fact("demo.label.item", "item", "DEMO-ITEM-A 1 unit")],
                       page_text=[label_text], manifest_dir=MANIFESTS, canonical=False,
                       raise_on_problems=False)
    problems += p

    # determinism: same seed -> identical bytes
    again = OUT / "scan_again.pdf"
    dg.scanify(pdf, again, seed=11, dpi=150, document_date=DATE, title=scanned.stem)
    same = again.read_bytes() == scanned.read_bytes()
    print("scanify deterministic:", same)
    if not same:
        problems.append("scanify is not deterministic")
    again.unlink()

    # the whole scratch packet must also pass the packet-level verifier
    import verify_all
    rep = verify_all.verify_all(MANIFESTS, PACKET)
    problems += rep["problems"]

    print("PROBLEMS:" if problems else "ALL EXAMPLE CHECKS PASSED", *problems, sep="\n  ")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
