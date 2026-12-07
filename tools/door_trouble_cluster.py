"""Learning loop phase 1: the NIGHTLY CLUSTERING STUB.

Groups the PREVIOUS DAY's (UTC) Create Indicator trouble events by kind, gate and lane
(``api.services.indicator_demand.cluster_trouble``: the one grouping rule, not restated here) and writes the ranked
list to ``<out>/trouble_clusters_<day>.json`` and ``.md``. Ranked by distinct members, then rows.

Two sources, one at a time:
  --db PATH     the demand store itself (``indicator_demand.db``; default ``INDICATOR_DEMAND_DB_PATH``)
  --json PATH   a saved answer of ``GET /api/admin/indicator-demand/trouble?days=2`` (the admin door, for a store that
                lives on the production volume)

    python tools/door_trouble_cluster.py --json trouble.json --out C:/Users/Patrick/uct-sweep-tools/local-door/runs/nightly
    python tools/door_trouble_cluster.py --db C:/path/indicator_demand.db --day 2026-12-06

No fix is made here (phase 1 is capture and regression only). Not registered in Task Scheduler.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.services import indicator_demand as demand  # noqa: E402


def yesterday(now: Optional[datetime] = None) -> str:
    return ((now or datetime.now(timezone.utc)).date() - timedelta(days=1)).isoformat()


def rows_for(day: str, *, db: Optional[Path] = None, json_path: Optional[Path] = None) -> List[Dict[str, Any]]:
    if json_path is not None:
        doc = json.loads(Path(json_path).read_text(encoding="utf-8"))
        return [r for r in (doc.get("rows") or []) if r.get("day") == day]
    if db is not None:
        os.environ["INDICATOR_DEMAND_DB_PATH"] = str(db)
        demand._reset_for_tests()
    return demand.trouble_rows(day=day)


def markdown(day: str, clusters: List[Dict[str, Any]], total: int) -> str:
    lines = [f"# Create Indicator trouble clusters, {day}", "", f"{total} events in {len(clusters)} groups "
             "(kind / gate / lane), ranked by distinct members then rows.", ""]
    if not clusters:
        lines.append("No trouble events that day.")
    for c in clusters:
        codes = ", ".join(f"{k} {v}" for k, v in sorted(c["reason_codes"].items(), key=lambda kv: -kv[1])) or "none"
        lines += [f"{c['rank']}. **{c['kind']}** `{c['gate']}` lane {c['lane']}: {c['members']} members, "
                  f"{c['rows']} events, p50 {c['p50_ms']} ms; reasons: {codes}"]
        lines += [f"   - {e}" for e in c["examples"]]
    return "\n".join(lines) + "\n"


def write(out: Path, day: str, rows: List[Dict[str, Any]]) -> Path:
    clusters = demand.cluster_trouble(rows)
    out.mkdir(parents=True, exist_ok=True)
    path = out / f"trouble_clusters_{day}.json"
    for p, text in ((path, json.dumps({"day": day, "events": len(rows), "clusters": clusters}, indent=1)),
                    (path.with_suffix(".md"), markdown(day, clusters, len(rows)))):
        tmp = p.with_suffix(p.suffix + ".tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, p)
    return path


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    src = ap.add_mutually_exclusive_group()
    src.add_argument("--db", type=Path)
    src.add_argument("--json", dest="json_path", type=Path)
    ap.add_argument("--day", default=None, help="YYYY-MM-DD (default: yesterday, UTC)")
    ap.add_argument("--out", type=Path, default=Path("C:/Users/Patrick/uct-sweep-tools/local-door/runs/nightly"))
    a = ap.parse_args(argv)
    day = a.day or yesterday()
    rows = rows_for(day, db=a.db, json_path=a.json_path)
    path = write(a.out, day, rows)
    print(f"{len(rows)} events -> {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
