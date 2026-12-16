"""Run every packet generator, then verify every manifest.

Usage (from anywhere; re-launches itself inside tools/docgen/.venv when needed):
    python tools/docgen/build_all.py [--only NAME ...] [--jobs N] [--skip-verify] [--strict]

Generators are tools/docgen/generators/*.py; files whose names start with "_" are skipped.
Each generator runs in its own process (cwd = tools/docgen, lib/ on sys.path). If it
defines main(), main() is called (a non-zero int return means failure); otherwise the file
is simply executed as a script. Keep any top-level main() call behind
``if __name__ == "__main__":`` so it does not run twice.
Exit status is non-zero when a generator fails or verification finds problems.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
# importing verify_all re-launches this script inside tools/docgen/.venv when needed
import verify_all  # noqa: E402
from verify_all import venv_python  # noqa: E402

GENERATORS = HERE / "generators"
LIB = HERE / "lib"

RUNNER = r"""
import runpy, sys
lib, path = sys.argv[1], sys.argv[2]
sys.path.insert(0, lib)
g = runpy.run_path(path, run_name="__docgen_build__")
main = g.get("main")
if callable(main):
    rc = main()
    sys.exit(rc if isinstance(rc, int) else 0)
"""


def discover(only: list[str] | None = None) -> list[Path]:
    gens = sorted(p for p in GENERATORS.glob("*.py") if not p.name.startswith("_"))
    if only:
        wanted = set(only)
        gens = [p for p in gens if p.stem in wanted]
        missing = wanted - {p.stem for p in gens}
        if missing:
            print(f"unknown generator(s): {sorted(missing)}")
    return gens


def run_one(path: Path, timeout: int) -> dict:
    py = venv_python()
    exe = str(py) if py.exists() else sys.executable
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONHASHSEED="0", DOCGEN_NO_REEXEC="1")
    env["PYTHONPATH"] = os.pathsep.join([str(LIB), env.get("PYTHONPATH", "")]).rstrip(os.pathsep)
    t0 = time.time()
    try:
        proc = subprocess.run([exe, "-c", RUNNER, str(LIB), str(Path(path).resolve())], cwd=str(HERE), env=env,
                              capture_output=True, text=True, encoding="utf-8", errors="replace",
                              timeout=timeout)
        rc, out = proc.returncode, (proc.stdout or "") + (proc.stderr or "")
    except subprocess.TimeoutExpired as exc:
        rc, out = -1, f"TIMEOUT after {timeout}s\n{exc.stdout or ''}{exc.stderr or ''}"
    return {"name": path.stem, "rc": rc, "seconds": time.time() - t0, "output": out}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--only", nargs="*", help="run only these generators (file stems)")
    ap.add_argument("--jobs", "-j", type=int, default=1, help="generators to run in parallel")
    ap.add_argument("--timeout", type=int, default=900, help="seconds per generator")
    ap.add_argument("--skip-verify", action="store_true")
    ap.add_argument("--strict", action="store_true", help="treat verification warnings as failures")
    ap.add_argument("--list", action="store_true", help="list generators and exit")
    ap.add_argument("--verbose", "-v", action="store_true", help="print each generator's full output")
    args = ap.parse_args(argv)

    gens = discover(args.only)
    if args.list:
        for g in gens:
            print(g.stem)
        return 0
    print(f"Running {len(gens)} generator(s) from {GENERATORS}")
    with ThreadPoolExecutor(max_workers=max(1, args.jobs)) as ex:
        results = list(ex.map(lambda p: run_one(p, args.timeout), gens))
    failed = [r for r in results if r["rc"] != 0]
    for r in results:
        status = "ok" if r["rc"] == 0 else f"FAILED (rc={r['rc']})"
        print(f"  {r['name']:<40} {status:<16} {r['seconds']:6.1f}s")
        if args.verbose or r["rc"] != 0:
            tail = r["output"].strip().splitlines()
            shown = tail if args.verbose else tail[-25:]
            for line in shown:
                print("      " + line)

    verify_failed = False
    if not args.skip_verify:
        rep = verify_all.verify_all()  # always the whole packet: generators may share files
        verify_all.print_report(rep)
        verify_failed = bool(rep["problems"]) or (args.strict and bool(rep["warnings"]))

    if failed:
        print(f"\n{len(failed)} generator(s) failed: {', '.join(r['name'] for r in failed)}")
    return 1 if (failed or verify_failed) else 0


if __name__ == "__main__":
    sys.exit(main())
