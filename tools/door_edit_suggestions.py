"""Learning loop phase 2: the NIGHTLY DEFAULT-CHANGE SUGGESTIONS, for an admin to approve.

Reads the Create Indicator edit diffs of the last ``--days`` days (``indicator_demand.edit_events``: a build changed
right after it was made, in closed values only) and writes the changes enough members make
(``indicator_demand.aggregate_edits``, the one rule, not restated here) to ``<out>/edit_suggestions_<day>.json`` and
``.md``: "67% of members who changed the RSI width changed it from 1 to 2 (4 of 6)".

⛔ A REVIEW FILE, NOTHING ELSE. Every suggestion is ``status: proposed``. This tool changes no default, no registry
entry and no member's memory; an admin who agrees makes the change as a normal reviewed PR.

Two sources, one at a time:
  --db PATH     the demand store itself (``indicator_demand.db``; default ``INDICATOR_DEMAND_DB_PATH``)
  --json PATH   a saved answer of ``GET /api/admin/indicator-demand/edits?days=30`` (the admin door)

    python tools/door_edit_suggestions.py --json edits.json --out C:/Users/Patrick/uct-sweep-tools/local-door/runs/nightly
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.services import indicator_demand as demand  # noqa: E402


def rows_for(days: int, *, db: Optional[Path] = None, json_path: Optional[Path] = None) -> List[Dict[str, Any]]:
    if json_path is not None:
        return list(json.loads(Path(json_path).read_text(encoding="utf-8")).get("rows") or [])
    if db is not None:
        os.environ["INDICATOR_DEMAND_DB_PATH"] = str(db)
        demand._reset_for_tests()
    return demand.edit_rows(days)


def markdown(day: str, days: int, suggestions: List[Dict[str, Any]], total: int) -> str:
    lines = [f"# Create Indicator default-change suggestions, {day}", "",
             f"{total} edit diffs over the last {days} days. Each line is a PROPOSAL: nothing is applied. "
             "To approve one, change the default in a reviewed PR and note it here.", ""]
    if not suggestions:
        lines.append(f"No change was made by {demand.SUGGEST_MIN_MEMBERS}+ members.")
    for i, s in enumerate(suggestions, 1):
        lines.append(f"{i}. [ ] {s['says']}  (`{s['subject']}` / `{s['setting']}`: `{s['from']}` -> `{s['to']}`)")
    return "\n".join(lines) + "\n"


def write(out: Path, day: str, days: int, rows: List[Dict[str, Any]]) -> Path:
    suggestions = demand.aggregate_edits(rows)
    out.mkdir(parents=True, exist_ok=True)
    path = out / f"edit_suggestions_{day}.json"
    body = {"day": day, "days": days, "diffs": len(rows), "applied": False, "suggestions": suggestions}
    for p, text in ((path, json.dumps(body, indent=1)), (path.with_suffix(".md"), markdown(day, days, suggestions, len(rows)))):
        tmp = p.with_suffix(p.suffix + ".tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, p)
    return path


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    src = ap.add_mutually_exclusive_group()
    src.add_argument("--db", type=Path)
    src.add_argument("--json", dest="json_path", type=Path)
    ap.add_argument("--days", type=int, default=30)
    ap.add_argument("--out", type=Path, default=Path("C:/Users/Patrick/uct-sweep-tools/local-door/runs/nightly"))
    a = ap.parse_args(argv)
    day = datetime.now(timezone.utc).date().isoformat()
    rows = rows_for(a.days, db=a.db, json_path=a.json_path)
    path = write(a.out, day, a.days, rows)
    print(f"{len(rows)} diffs -> {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
