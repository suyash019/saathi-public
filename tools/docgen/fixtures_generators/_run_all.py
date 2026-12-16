"""Run every test-case fixture generator, then re-verify every test-case manifest.

Usage (re-launch inside the docgen venv):
    tools/docgen/.venv/Scripts/python.exe tools/docgen/fixtures_generators/_run_all.py [--verify-only]

SYNTHETIC demonstration fixtures only. Exit code 1 if any generator fails or any manifest
has problems.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import _fx_common as fx  # noqa: E402


def main(argv: list[str]) -> int:
    failed = []
    if "--verify-only" not in argv:
        for gen in sorted(HERE.glob("*.py")):
            if gen.name.startswith("_"):
                continue
            r = subprocess.run([sys.executable, str(gen)], capture_output=True, text=True)
            status = "ok" if r.returncode == 0 else "FAILED"
            print(f"[{status}] {gen.name}")
            if r.returncode:
                failed.append(gen.name)
                print(r.stdout[-2000:], r.stderr[-2000:])
    problems = 0
    for case in sorted(p for p in fx.TEST_CASES_DIR.iterdir() if p.is_dir()):
        for mp in sorted((case / "manifest").glob("*.json")):
            probs, warns = fx.verify_case_manifest(case.name, mp)
            m = json.loads(mp.read_text(encoding="utf-8"))
            print(f"{case.name}/{mp.stem}: {m['pages']} page(s), {len(m['facts'])} fact(s), "
                  f"{len(probs)} problem(s), {len(warns)} warning(s)")
            for p in probs:
                print("   PROBLEM", p)
            problems += len(probs)
    print(f"generators failed: {len(failed)}; manifest problems: {problems}")
    return 1 if failed or problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
