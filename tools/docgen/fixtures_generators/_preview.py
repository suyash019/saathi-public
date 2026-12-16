"""Render pages of a fixture PDF to PNG under tools/docgen/_scratch/w7/previews (visual checks)."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import docgen as dg

out_dir = dg.SCRATCH_DIR / "w7" / "previews"
for arg in sys.argv[1:]:
    pdf, _, pages = arg.partition(":")
    n = len(dg._open_reader(pdf).pages)
    pages = [int(x) for x in pages.split(",")] if pages else range(1, n + 1)
    for p in pages:
        print(dg.preview_png(pdf, out_dir / f"{Path(pdf).stem}_p{p}.png", page=p, dpi=90))
