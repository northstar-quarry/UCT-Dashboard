"""Print the members' chart-switch speed against the 60 ms goal, from a saved admin read.

The numbers come from every member's own page (app/src/lib/switchSpeed.js, sent by lib/perfBeacon.js) and are read
by GET /api/admin/perf/field-switches (api/services/perf_beacon.py `field_switch_speed`). This tool never logs in and
never calls the server: open that URL in a browser signed in as an admin, save the page as a .json file, then

    python tools/field_switch_speed.py field-switches.json            # per day, per trigger x tf x in-session, per device class
    python tools/field_switch_speed.py field-switches.json --by-type  # device classes split by trigger and board tf too
    python tools/field_switch_speed.py field-switches.json --day 2026-12-08

Plain ASCII output; standard library only.
"""
from __future__ import annotations

import argparse
import json
import sys
from typing import Any


def _pct(v: Any) -> str:
    return "-" if v is None else f"{v:.1f}%"


def _table(headers: list[str], rows: list[list[Any]]) -> list[str]:
    cells = [[str(h) for h in headers]] + [[str(c) for c in r] for r in rows]
    widths = [max(len(r[i]) for r in cells) for i in range(len(headers))]
    fmt = lambda r: "  ".join(c.ljust(w) if i == 0 else c.rjust(w) for i, (c, w) in enumerate(zip(r, widths)))  # noqa: E731
    return [fmt(cells[0]), "  ".join("-" * w for w in widths), *(fmt(r) for r in cells[1:])]


def _load(path: str) -> dict[str, Any]:
    with open(path, encoding="utf-8-sig") as fh:
        data = json.load(fh)
    if not isinstance(data, dict) or "cells" not in data or "by_day" not in data:
        raise SystemExit(f"{path}: not a saved GET /api/admin/perf/field-switches answer (no `cells`/`by_day`)")
    return data


def render(data: dict[str, Any], *, by_type: bool = False, day: str | None = None) -> str:
    keep = (lambda r: r.get("day") == day) if day else (lambda r: True)
    goal = data.get("goal_ms", 60)
    out = [f"Chart-switch speed from members' pages, last {data.get('days')} ET day(s). Goal: every switch under {goal} ms.",
           "Members only: pages marked as automated (the speed rig, the A/B testers) are in the last tables alone.",
           "A page from before 2026-12-08 sends no mark and counts as a member.", ""]

    counters = next((list(r.get("counters", {})) for r in data["by_day"]), [])
    rows = []
    for r in filter(keep, data["by_day"]):
        cl = r.get("by_client", {})
        rows.append([r["day"], r["switches"], _pct(r["under_60_pct"]), _pct(r["under_40_pct"]),
                     _pct(cl.get("browser", {}).get("under_60_pct")), _pct(cl.get("desktop", {}).get("under_60_pct")),
                     *(r.get("counters", {}).get(c, 0) for c in counters)])
    out += ["Per day (all triggers)"] + _table(
        ["day", "switches", f"<{goal}ms", "<40ms", f"browser<{goal}", f"desktop<{goal}", *counters], rows) + [""]

    rows = [[r["day"], r["trigger"], r["tf"], "yes" if r["rth"] else "no", r["switches"], _pct(r["under_60_pct"]),
             _pct(r["under_40_pct"]), r["switches"] - r["under_60"], r["reports"],
             f"{r['senders_at_least']}-{r['senders_at_most']}"] for r in filter(keep, data["cells"])]
    out += ["Per day x trigger x timeframe class x in-session"] + _table(
        ["day", "trigger", "tf", "rth", "switches", f"<{goal}ms", "<40ms", f"over {goal}", "reports", "senders"], rows) + [""]

    rows = [[r["day"], r["region"], r["suppressed"], "", "", "", ""] if "suppressed" in r else
            [r["day"], r["region"], r["switches"], _pct(r["under_60_pct"]), r["over_60"], r["reports"], r["senders"]]
            for r in filter(keep, data.get("by_region", []))]
    out += ["Per day x region (members; the country is never stored; a small region's day is suppressed)"] + (
        _table(["day", "region", "switches", f"<{goal}ms", f"over {goal}", "reports", "senders"], rows) if rows else ["none"]) + [""]

    env = data.get("env") or {}
    pooled: dict[tuple, list[int]] = {}
    for r in filter(keep, env.get("rows", [])):
        k = (r["day"], r["type"], r["tf"], r["dim"], r["class"]) if by_type else (r["day"], r["dim"], r["class"])
        acc = pooled.setdefault(k, [0, 0, 0, 0])
        acc[0] += r["samples"]; acc[1] += r["le_60"]; acc[2] += r["le_40"]; acc[3] += r["reports"]  # noqa: E702
    rows = [[*k, n, _pct(100 * g / n if n else None), _pct(100 * u / n if n else None), n - g, rep]
            for k, (n, g, u, rep) in sorted(pooled.items(), key=lambda kv: (kv[0][0], kv[0][1:]))]
    rows.sort(key=lambda r: r[0], reverse=True)
    head = ["day", "type", "board tf", "dim", "class"] if by_type else ["day", "dim", "class"]
    out += [f"Members by device class (interactions `content` samples, at or under {goal} ms)"] + _table(
        [*head, "samples", f"<={goal}ms", "<=40ms", f"over {goal}", "reports"], rows) + [""]

    rows = [[r["day"], r["switches"], _pct(r["under_60_pct"]), r["reports"]] for r in filter(keep, data.get("rig_by_day", []))]
    out += ["Automated-browser switches (excluded above)"] + (
        _table(["day", "switches", f"<{goal}ms", "reports"], rows) if rows else ["none"]) + [""]
    rows = [[r["day"], r["samples"], _pct(r["le_60_pct"])] for r in filter(keep, env.get("rig_by_day", []))]
    out += ["Automated-browser interaction samples (excluded above)"] + (
        _table(["day", "samples", f"<={goal}ms"], rows) if rows else ["none"])
    out += ["", "Not carried: connection class; region only per day (not per trigger). See `legend` in the saved file."]
    return "\n".join(out) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("path", help="the saved JSON of GET /api/admin/perf/field-switches")
    ap.add_argument("--by-type", action="store_true", help="split device classes by trigger type and board tf too")
    ap.add_argument("--day", help="only this ET day (YYYY-MM-DD)")
    args = ap.parse_args(argv)
    sys.stdout.write(render(_load(args.path), by_type=args.by_type, day=args.day))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
