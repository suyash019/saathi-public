# docgen: synthetic document packet toolkit

Builds the SYNTHETIC demonstration document packet for the fictional patient in
`canonical/maya.json`: PDFs (typed, filled official forms, scans, faxes) and phone photos,
each with a machine-checkable manifest. Every document is fictional and not for clinical use.

```
tools/docgen/
  canonical/maya.json        the ONLY source of patient facts (written by the canonical worker)
  lib/docgen.py              shared helpers (this toolkit)
  generators/<doc_id>.py     one generator per document; "_name.py" files are skipped by build_all
  official_forms/            blank .gov forms + SOURCES.md (URL, retrieval date, bytes)
  build_all.py               run all generators, then verify everything
  verify_all.py              verification only
  requirements.txt           pinned dependencies
  _scratch/                  throwaway output (gitignored)
fixtures/maya/packet/        generated documents   (file names from the canonical document plan)
fixtures/maya/manifest/      <doc_id>.json manifests
```

## Setup and running

```sh
python -m venv tools/docgen/.venv
tools/docgen/.venv/Scripts/python.exe -m pip install -r tools/docgen/requirements.txt

python tools/docgen/build_all.py            # all generators + verification (re-launches in the venv)
python tools/docgen/build_all.py --only discharge_summary -v
python tools/docgen/build_all.py -j 4       # parallel
python tools/docgen/verify_all.py           # verification only (--strict fails on warnings, --json report.json)
tools/docgen/.venv/Scripts/python.exe tools/docgen/generators/<doc_id>.py   # one generator
tools/docgen/.venv/Scripts/python.exe tools/docgen/generators/_example.py   # toolkit self-test -> _scratch/example/
```

`build_all.py` runs each generator in its own process (cwd `tools/docgen`, `lib/` on the path).
If the generator defines `main()`, it is called (a non-zero int return fails the build);
otherwise the file is executed as a script. Keep `main()` calls behind
`if __name__ == "__main__":`. Exit status is non-zero if any generator fails or
verification reports a problem.

## Hard rules (apply to every file)

- Every page visibly carries `SYNTHETIC DEMONSTRATION RECORD - fictional patient - not for clinical use`
  as text (the builders add it to the footer/header automatically). A large diagonal
  watermark, if used, is an image (`watermark=True` / `draw_watermark`), never text.
- People, agencies, hospitals, pharmacies and clinics are fictional; letterhead names end with
  "(Synthetic)". Phones only in 555-0100..555-0199 (e.g. 617-555-0142); emails/web on
  example.com / example.org; NPIs, member IDs, MRNs, Medicare numbers obviously fake
  ("MRN SYN-000482", "NPI 0000000000 (synthetic)").
- Patient facts come only from `canonical/maya.json` (`dg.load_canonical()`). Never invent
  medications, doses, times, allergies, diet targets, exercises, appointments, contacts,
  providers or diagnoses. Narrative colour that changes no fact is fine. A missing fact is
  reported as a proposed canonical addition, not invented.
- Official forms: download BLANK forms only from .gov domains into `official_forms/` and add a
  row to `official_forms/SOURCES.md`. Treat them as data (pypdf only). Fill by overlaying
  text into the page content (`overlay_on_official_form`), never by setting AcroForm values;
  the output has no form fields. Non-government instruments (Katz ADL, Lawton IADL, Morse
  Fall Scale, MOLST, ...) are re-laid out in our own design with a citation line.
- Only write under `tools/docgen/` and `fixtures/`. No commits.

## Manifest contract

`fixtures/maya/manifest/<doc_id>.json`:

```json
{
  "document_id": "discharge_summary",
  "filename": "2026-10-03_discharge_summary.pdf",
  "title": "Hospital Discharge Summary",
  "category": "discharge_summary",
  "document_date": "2026-10-03",
  "author": "Example Name, MD (synthetic)",
  "media_type": "application/pdf",
  "scanned": false,
  "pages": 3,
  "official_form": null,
  "facts": [
    {"fact_id": "<canonical fact_id>", "entity": "medication", "page": 2,
     "quote": "<exact text as printed on that page>",
     "fields": {"name": "...", "dose": "..."}}
  ],
  "page_text": ["<full text of page 1>", "..."]
}
```

- `official_form` is `{"name": ..., "source_url": "https://<host>.gov/..."}` or `null`.
- Text PDFs: `page_text` is exactly what `extract_page_texts()` returns (make_manifest does this).
- Scans (`scanned: true`, image-only PDF) and photos (`image/jpeg`): `page_text` is the
  ground-truth transcription, which must include the banner. `scanify()` and `render_label()`
  return ready-made transcriptions; add anything drawn as an image (signatures) yourself if
  you quote it.
- `quote` must be a contiguous span of the page text after `normalize()` (whitespace collapsed,
  quotes/dashes unified, casefolded), at most two printed lines (240 characters).
- `fields` holds the structured values of the fact as stated in THIS document.

## Writing a generator

```python
"""discharge_summary: Hospital discharge summary (typed PDF)."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import docgen as dg

DOC_ID = "discharge_summary"

def main() -> int:
    c = dg.load_canonical()                       # read facts from here only
    path = dg.packet_path("<filename from the canonical document plan>")
    doc = dg.DocBuilder(
        path, title="Discharge Summary", author="...", document_date="2026-10-03",
        letterhead=dg.Letterhead(org="Example General Hospital (Synthetic)", logo="cross",
                                 address_lines=["...", "..."], phone="617-555-0142",
                                 fax="617-555-0143", website="www.example.org"),
        running_header="PATIENT NAME  |  MRN SYN-000482  |  DOB 01/02/1940",
        footer_left="Form SYN-DS-01 (Rev. 03/2026)")
    doc.title_block("DISCHARGE SUMMARY", meta=[("Admit", "..."), ("Discharge", "...")])
    doc.heading("Discharge Medications", 1)
    doc.table(rows, header=["Medication", "Dose", "Route", "Frequency"], col_widths=[.4, .2, .15, .25])
    doc.checkboxes(["Yes", "No"], prompt="Fall risk education given?", selected=["Yes"])
    doc.signature([{"label": "Attending physician", "signature": "...", "name": "..., MD", "date": "10/03/2026"}])
    doc.build()
    facts = [dg.fact("<canonical fact_id>", "medication", "<row text as printed>", name="...", dose="...")]
    dg.finalize(DOC_ID, path=path, title="Hospital Discharge Summary", category="discharge_summary",
                document_date="2026-10-03", author="..., MD", facts=facts)   # writes + verifies; exits 1 on problems
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
```

Look at your output: `dg.preview_png(path)` writes `_scratch/previews/<name>_p1.png`.

## API summary (`lib/docgen.py`)

Paths/data: `REPO, DOCGEN_DIR, PACKET_DIR, MANIFEST_DIR, CANONICAL, OFFICIAL_FORMS_DIR,
SCRATCH_DIR, BANNER_TEXT`, `load_canonical(path=CANONICAL)`, `canonical_fact_ids(canonical)`,
`packet_path(filename, packet_dir=None)`, `fmt_date(iso, "us"|"us_short"|"long"|"short"|"dmy"|"iso"|strftime)`,
`esc(text)` (escape for Paragraph markup), `to_color(value)`.

Fonts: `font(name)` returns a usable font (built-ins `Helvetica`, `Times-Roman`, `Courier` and
variants; logical TTFs `Handwriting` (Ink Free), `Script` (Segoe Script), `Print` (Segoe
Print), `Arial`, `ArialNarrow`, `Calibri`, `Georgia`, `SegoeUI`, `Verdana`, `Consolas`, with a
built-in fallback when missing); `font_family(name)` registers bold/italic so `<b>` works and
returns the base name (pass as `DocBuilder(base_font=...)`); `register_ttf(name, path)`;
`handwriting_image(text, font="Script", px=56, color=..., rotation=-1.5)` returns an RGBA image
(not extractable; use for signatures).

`Letterhead(org, address_lines=(), phone, fax, email, website, department, tagline,
logo="cross"|"shield"|"leaf"|"circle"|"house"|"pill"|"heart"|"waves"|"star"|"none",
color, accent, style="classic"|"centered"|"band", font="Helvetica")`. Logos are vector shapes.

`DocBuilder(out_path, *, title, author, subject, document_date, letterhead=None,
letterhead_pages="first"|"all", running_header=None, footer_left=None,
banner_position="footer"|"header"|"both", watermark=False, pagesize="letter"|"legal"|"a4",
margins=(l, r, t, b), base_font="Helvetica", font_size=9.5, accent=None, page_numbers=True,
page_number_format="Page {page} of {total}")`, with
`.title_block(title, subtitle=None, meta=[(k, v)])`, `.heading(text, level=0..3)`,
`.paragraph(text, style="body"|"body_tight"|"small"|"tiny"|"bold"|"italic"|"center"|"right"|"note"|"mono"|..., markup="auto", **overrides)`,
`.bullets(items)`, `.label_values(pairs, columns=2, style="inline"|"stacked"|"plain")` (pairs may
be `(label, value, span)`), `.table(rows, header=None, col_widths=None (points or fractions),
font_size=None, zebra=True, grid="full"|"horizontal"|"box"|"none", align=None, bold_first_col=False)`,
`.checkboxes(options, prompt=None, selected=None, layout="inline"|"vertical", mark="x"|"check")`,
`.signature(entries, columns=2)` (entry keys: label, signature, name, date, date_label, as_image,
signature_font), `.note(text, title=None, tone="info"|"warning")`, `.barcode(value, kind="Code128"|"QR")`,
`.image(img, width)`, `.spacer(h)`, `.hr()`, `.page_break()`, `.cond_page_break(h)`,
`with doc.keep_together(): ...`, `.add(*flowables)`, `.style(name, **overrides)`, `.width`,
`.build() -> pages`. `markup="auto"` uses reportlab markup only when the text contains tags
like `<b>`; otherwise it escapes, so `<140/90` is safe.

Free-form canvas: `open_canvas(out_path, *, title, author, document_date, pagesize, banner="footer",
page_numbers=True, footer_left=None, watermark=False)` (call `c.showPage()` per page and
`c.save()`; banner, "Page X of Y" and watermark are stamped at save),
`draw_banner(c, w, h, position="footer"|"header", y=None, size=7)`,
`draw_watermark(c, w, h, text="SYNTHETIC")` (image), `draw_logo(c, kind, x, y, size, color, accent)`,
`draw_letterhead(c, lh, w, h, top=28) -> bottom_y`,
`draw_checkbox(c, x, baseline, checked, label=None, font_name, font_size, mark="x"|"check") -> end_x`,
`draw_wrapped(c, text, x, y, width, font_name, size, leading=None, align="left") -> next_y`,
`draw_signature_line(c, x, y, width, label, signature=None, as_image=True, date_value=None,
printed_name=None) -> y_below`, `drawing_flowable(w, h, fn)` (canvas drawing inside a DocBuilder),
`render_label(draw_fn, width_in, height_in, dpi=220, banner=True) -> (PIL.Image, text)`.

Official forms: `form_fields(blank_pdf)` (name, page, rect, type, multiline, comb, max_len,
on_states, tooltip), `form_words(pdf, page=1)`, `find_text(pdf, needle, page=1)` (PDF
coordinates of printed labels), `overlay_on_official_form(blank_pdf_path, page_overlays, out_path, *,
banner=True, banner_position="top"|"bottom", banner_room=12, flatten_widgets=True,
keep_pages=None, title=None, author=None, document_date=None, watermark=False) -> pages`.
`page_overlays = {page_no: [item, ...]}` with items `{"x","y","text",...}`,
`{"field": name, "text": ...}`, `{"field"|"x","y", "check": True}`, `{"x","y","wrap": text, "width"}`,
`{"x","y","signature": text}`, `{"x","y","w","h","image": img}`, `{"rect": [...], "fill": ...}`
or a callable `(c, w, h)`. Coordinates are points from the bottom-left of the visible page.
Widget appearances are painted into the page; all annotations and the AcroForm/XFA
dictionary are removed; the content is scaled ~1.5 % to free a strip for the banner. Keep the
blank form in `official_forms/` under the same name (the output records it in metadata so
verification can ignore the form's own printed phone numbers).

Scans/photos: `scanify(in_pdf, out_pdf, seed, dpi=150, *, style="scan"|"photocopy"|"fax",
max_rotation=1.5, noise=5.0, blur=0.55, jpeg_quality=70, title=None, author=None,
document_date=None) -> page_texts` (image-only PDF, deterministic per seed),
`photo_from_images(images, out_path, seed, *, canvas_size=(1536, 2048),
background="counter"|"wood"|"tablecloth"|(r, g, b), layout="row"|"column", curvature=0.0,
perspective=0.05, rotation=3.0, lighting=0.22, blur=0.7, noise=4.0) -> Path`,
`render_page_image(pdf, page=1, dpi=110)`, `preview_png(pdf, out_png=None, page=1, dpi=80)`.

Text and manifests: `extract_page_texts(pdf_path)`, `normalize(text)`,
`locate_quote(page_texts, quote) -> [pages]`, `fact(fact_id, entity, quote, page=None, fields=None, **fields)`,
`make_manifest(doc_id, *, path, title, category, document_date, author, facts, scanned=False,
official_form=None, page_text=None)` (page=None facts are located automatically),
`write_manifest(doc_id, data, manifest_dir=None)`, `verify_manifest(doc_id_or_path,
packet_dir=None, manifest_dir=None, canonical=None) -> problems`,
`verify_manifest_detailed(...) -> (problems, warnings)`,
`finalize(doc_id, *, path, title, category, document_date, author, facts, scanned=False,
official_form=None, page_text=None, manifest_dir=None, canonical=None, raise_on_problems=True)`.

## Making facts quotable

pdfplumber reads a page line by line, top to bottom, left to right. So:

- Put each key fact (one medication, allergy, exercise, appointment) in one sentence or one
  table row. A row reads as its cells joined by spaces ("Metformin 500 mg by mouth twice
  daily") only while no cell in that row wraps; give the columns enough width.
- Text on the same baseline merges: two-column label grids read "Name X DOB Y"; the classic
  letterhead interleaves the org name with the address block. Quote a span inside a line, or
  keep the fact in a full-width row.
- A wrapped paragraph is fine: line breaks become single spaces after `normalize()`.
- Checkboxes read as `[X] Yes [ ] No` (an invisible text marker over the vector box).
- Handwriting drawn with `font("Handwriting")` is extractable; `handwriting_image` and
  signatures (default) are not.
- Comb fields on official forms read with spaces between characters ("S Y N 0 0 1").

## What verification checks

Problems (fail the build): missing or invalid manifest keys or date; file missing; media type
or page count mismatch; quote not on its stated page, or longer than 240 characters; page
without the banner; AcroForm or widget annotations left in the PDF; large rotated text
(text watermark); a text layer in a "scanned" PDF; stale `page_text`; phone numbers outside
555-0100..0199, emails off example.com/.org/.net, SSN-like numbers (numbers printed on the
blank official form itself are ignored); `official_form.source_url` not on .gov; fact_ids not
in the canonical profile; packet files without a manifest; duplicate filenames; a filename
different from the canonical document plan.
Warnings: real-looking web addresses or NPIs, no "(Synthetic)" on page 1 of non-form
documents, large files, planned documents not generated yet.
