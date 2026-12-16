"""Verify every manifest in fixtures/maya/manifest against its document in fixtures/maya/packet.

Usage (from anywhere; re-launches itself inside tools/docgen/.venv when needed):
    python tools/docgen/verify_all.py [--strict] [--json report.json] [--only DOC_ID ...]

Checks per manifest: see docgen.verify_manifest_detailed. Packet-level checks:
  * every packet file has a manifest and every manifest's file exists
  * document_id and filename are unique
  * if the canonical profile contains a document plan (a list of objects with "filename" and
    "doc_id"/"document_id"/"id"), each manifest's filename and category match its plan entry
    (title, document_date, media_type and scanned differences are warnings)
  * fact_ids exist in the canonical profile (when it has "fact_id" keys)
Exit status: 0 when there are no problems (warnings are printed but allowed unless --strict).
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENV = HERE / ".venv"


def venv_python() -> Path:
    win = VENV / "Scripts" / "python.exe"
    return win if win.exists() else VENV / "bin" / "python"


def ensure_venv() -> None:
    """Re-run this script with the toolkit virtualenv if we are not already inside it."""
    py = venv_python()
    if py.exists() and Path(sys.prefix).resolve() != VENV.resolve() and not os.environ.get("DOCGEN_NO_REEXEC"):
        env = dict(os.environ, DOCGEN_NO_REEXEC="1")
        sys.exit(subprocess.call([str(py), str(Path(sys.argv[0]).resolve()), *sys.argv[1:]], env=env))


ensure_venv()
sys.path.insert(0, str(HERE / "lib"))
import docgen as dg  # noqa: E402

IGNORED_PACKET_FILES = {".gitkeep", "README.md", "readme.md", ".DS_Store", "Thumbs.db", "desktop.ini"}


def document_plan_entries(canonical: object) -> dict[str, dict]:
    """Best-effort: find {doc_id: plan entry} in the canonical JSON without assuming its layout."""
    plan: dict[str, dict] = {}

    def walk(node: object) -> None:
        if isinstance(node, list):
            if node and all(isinstance(x, dict) and "filename" in x for x in node):
                for x in node:
                    did = x.get("doc_id") or x.get("document_id") or x.get("id")
                    if isinstance(did, str) and isinstance(x.get("filename"), str):
                        plan[did] = x
            for x in node:
                walk(x)
        elif isinstance(node, dict):
            for v in node.values():
                walk(v)

    walk(canonical)
    return plan


def document_plan(canonical: object) -> dict[str, str]:
    """Best-effort: find {doc_id: filename} in the canonical JSON without assuming its layout."""
    return {did: x["filename"] for did, x in document_plan_entries(canonical).items()}


def verify_all(manifest_dir: Path = dg.MANIFEST_DIR, packet_dir: Path = dg.PACKET_DIR,
               only: list[str] | None = None) -> dict:
    problems: list[str] = []
    warnings: list[str] = []
    canonical: dict | bool = False
    if dg.CANONICAL.exists():
        try:
            canonical = dg.load_canonical()
        except Exception as exc:  # noqa: BLE001
            problems.append(f"canonical: cannot parse {dg.CANONICAL} ({exc})")
    else:
        warnings.append(f"canonical: {dg.CANONICAL} not found; fact_id and plan checks skipped")

    manifests = sorted(manifest_dir.glob("*.json")) if manifest_dir.exists() else []
    if only:
        manifests = [m for m in manifests if m.stem in set(only)]
    results = {}
    by_file: dict[str, str] = {}
    quoted: set[str] = set()
    for mp in manifests:
        p, w = dg.verify_manifest_detailed(mp, packet_dir=packet_dir, canonical=canonical)
        problems += p
        warnings += w
        results[mp.stem] = {"problems": p, "warnings": w}
        try:
            m = json.loads(mp.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            continue
        fn = m.get("filename")
        if isinstance(fn, str):
            if fn in by_file:
                problems.append(f"{mp.stem}: filename {fn!r} is also used by {by_file[fn]}")
            by_file[fn] = mp.stem
        for f in m.get("facts") or []:
            if isinstance(f, dict) and isinstance(f.get("fact_id"), str):
                quoted.add(f["fact_id"])

    if not only:
        if packet_dir.exists():
            for f in sorted(packet_dir.iterdir()):
                if f.is_file() and f.name not in IGNORED_PACKET_FILES and f.name not in by_file:
                    problems.append(f"packet: {f.name} has no manifest")
        entries = document_plan_entries(canonical) if isinstance(canonical, dict) else {}
        plan = {did: x["filename"] for did, x in entries.items()}
        if plan:
            for mp in manifests:
                try:
                    m = json.loads(mp.read_text(encoding="utf-8"))
                except Exception:  # noqa: BLE001
                    continue
                did = m.get("document_id")
                if did in plan and plan[did] != m.get("filename"):
                    problems.append(f"{did}: filename {m.get('filename')!r} differs from the canonical plan ({plan[did]!r})")
                if did in plan:
                    entry = entries[did]
                    if "category" in entry and entry["category"] != m.get("category"):
                        problems.append(f"{did}: category {m.get('category')!r} differs from the canonical plan "
                                        f"({entry['category']!r})")
                    for key in ("title", "document_date", "media_type", "scanned"):
                        if key in entry and entry[key] != m.get(key):
                            warnings.append(f"{did}: {key} {m.get(key)!r} differs from the canonical plan "
                                            f"({entry[key]!r})")
                elif did not in plan:
                    warnings.append(f"{did}: not listed in the canonical document plan")
            have = {mp.stem for mp in manifests}
            for did in sorted(set(plan) - have):
                warnings.append(f"plan: {did} ({plan[did]}) has no manifest yet")

    known = dg.canonical_fact_ids(canonical) if isinstance(canonical, dict) else set()
    return {
        "manifests": len(manifests),
        "problems": problems,
        "warnings": warnings,
        "per_document": results,
        "canonical_fact_ids": len(known),
        "unquoted_fact_ids": sorted(known - quoted),
    }


def print_report(rep: dict) -> None:
    print(f"\nVerified {rep['manifests']} manifest(s)")
    for doc, r in sorted(rep["per_document"].items()):
        status = "FAIL" if r["problems"] else "ok"
        print(f"  [{status:4}] {doc}" + (f"  ({len(r['warnings'])} warning(s))" if r["warnings"] else ""))
    if rep["warnings"]:
        print(f"\nWarnings ({len(rep['warnings'])}):")
        for w in rep["warnings"]:
            print("  -", w)
    if rep["canonical_fact_ids"]:
        print(f"\nCanonical facts quoted by at least one document: "
              f"{rep['canonical_fact_ids'] - len(rep['unquoted_fact_ids'])}/{rep['canonical_fact_ids']}")
    if rep["problems"]:
        print(f"\nPROBLEMS ({len(rep['problems'])}):")
        for p in rep["problems"]:
            print("  x", p)
    else:
        print("\nNo problems found.")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--only", nargs="*", help="verify only these document ids")
    ap.add_argument("--strict", action="store_true", help="treat warnings as failures")
    ap.add_argument("--json", type=Path, help="also write the report as JSON to this path")
    ap.add_argument("--manifest-dir", type=Path, default=dg.MANIFEST_DIR)
    ap.add_argument("--packet-dir", type=Path, default=dg.PACKET_DIR)
    args = ap.parse_args(argv)
    rep = verify_all(args.manifest_dir, args.packet_dir, args.only)
    print_report(rep)
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        args.json.write_text(json.dumps(rep, indent=2), encoding="utf-8")
    failed = bool(rep["problems"]) or (args.strict and bool(rep["warnings"]))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
