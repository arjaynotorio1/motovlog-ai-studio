"""Review/clean disposable test-run session data. Default is dry-run manifest only."""
from __future__ import annotations
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.test_cleanup import cleanup_test_run, write_manifest  # noqa: E402


def main() -> int:
    default_root = Path(__file__).resolve().parents[1] / "data" / "test-run"
    ap = argparse.ArgumentParser(description="Safely clean disposable pytest test-run session directories")
    ap.add_argument("--root", default=str(default_root))
    ap.add_argument("--delete", action="store_true", help="actually delete verified disposable session directories")
    ap.add_argument("--keep-latest", type=int, default=0)
    ap.add_argument("--manifest", default=None, help="write JSON manifest to this path")
    args = ap.parse_args()
    report = cleanup_test_run(args.root, delete=args.delete, keep_latest=args.keep_latest)
    if args.manifest:
        write_manifest(report, args.manifest)
        report_out = {k: v for k, v in report.items() if k != "entries"}
        report_out["manifest"] = str(Path(args.manifest).resolve())
        print(json.dumps(report_out, indent=2))
    else:
        print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
