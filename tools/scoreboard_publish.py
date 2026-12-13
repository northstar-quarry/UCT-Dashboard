"""Publish the admin scoreboard (`/admin/scoreboard`) as one small JSON: `api/data/scoreboard.json`.

Plan item 7 ("Added 12-12 evening"): the 100-idea score per commit, the Create Indicator live check, the Pine census
coverage and the alert parity numbers, READ from what the eval, the live check, the census and the parity harness
already write. Nothing is measured here and no number is restated: each one is computed by the producer's own code
(the eval's `canary.py` is imported for its `unit_values` / `point` / `turn_stats`) or read off its own file.

    python tools/scoreboard_publish.py \\
        --canary   C:/.../frontier-2026-12-09/run-2948868/canary          # the eval (canary.py + arms/N100-*)
        --live     C:/.../golden-set/door-live-check/runs                  # the live check's run files
        --census   census11=C:/.../census11-2026-12-12/un@76268147c5 \\    # NAME=DIR[@commit]: an UNSEALED census
        --census   census13=C:/.../census12-2026-12-12/un-c13@998311762c \\
        --alerts   C:/.../alert-parity.json                                # ALERT_PARITY_OUT of tests/test_alert_chart_parity.py
        [--out api/data/scoreboard.json]

⛔⛔ THE REPO IS PUBLIC. The output carries COUNTS, PERCENTS, SECONDS, DOLLARS, COMMIT SHAS, DATES AND ARM NAMES ONLY:
never an idea's text, a grade's words, a script key or source, sealed material or member data. `sanitize()` enforces
that by an ALLOWLIST of keys and value shapes (a long or free-text string is refused, not trimmed), and the router
serves the file only to admins.
"""
from __future__ import annotations

import argparse
import glob
import importlib.util
import json
import os
import statistics
import sys
import time
from typing import Any, Optional

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ⭐ THE ONE ALLOWLIST is `api/services/scoreboard_schema.py` (the route re-checks the file with it). It is loaded BY
# PATH, not as `api.*`: it is pure (no store, no env, no data root), and an `api.*` import would make this tool one of
# the importers `tests/test_tools_pin_the_root.py` must sandbox, for a tool that reads only the files it is handed.
_spec = importlib.util.spec_from_file_location(
    "scoreboard_schema", os.path.join(_ROOT, "api", "services", "scoreboard_schema.py"))
_schema = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_schema)
SCHEMA, Refused, sanitize = _schema.SCHEMA, _schema.Refused, _schema.sanitize

DEFAULT_OUT = os.path.join(_ROOT, "api", "data", "scoreboard.json")

#: the eval's arm folders this board reads: the 100-idea arms
ARM_GLOB = "N100-*"

#: an assembled census row's causes that mean "not honestly servable" (the census's own `cmp.py` rule)
CENSUS_OUT = frozenset({"request:data-unservable", "pine:module", "pine:library-denied", "pine:no-output"})

# ─── the 100-idea eval ──────────────────────────────────────────────────────────────────────────────────────────────

def load_canary(canary_dir: str):
    """The eval's own `canary.py`, imported from its folder (its scoring is the one authority for these numbers)."""
    path = os.path.join(canary_dir, "canary.py")
    spec = importlib.util.spec_from_file_location("canary_eval", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"no canary.py at {path}")
    mod = importlib.util.module_from_spec(spec)
    sys.path.insert(0, canary_dir)
    try:
        spec.loader.exec_module(mod)
    finally:
        sys.path.remove(canary_dir)
    return mod


def _r(x: Any, nd: int = 1) -> Optional[float]:
    return None if x is None else round(float(x), nd)


def eval_rows(arms_dir: str, scorer) -> list:
    """One row per GRADED 100-idea arm, newest first. `scorer` is the eval's module (or a stand-in with the same three
    functions): `unit_values(arm)`, `point(units, measure)`, `turn_stats(arm)`."""
    rows = []
    for d in sorted(glob.glob(os.path.join(arms_dir, ARM_GLOB))):
        arm = os.path.basename(d)
        try:
            meta = json.load(open(os.path.join(d, "arm.json"), encoding="utf-8"))
        except (OSError, ValueError):
            continue
        units = scorer.unit_values(arm)
        if not units:
            continue                                        # driven, not graded: no score to show
        ts = scorer.turn_stats(arm) or {}
        rows.append({
            "arm": arm, "commit": str(meta.get("sha") or "")[:12] or None, "at": meta.get("t1") or meta.get("t0"),
            "ideas": len(units),
            "headline": _r(scorer.point(units, "success")), "strict": _r(scorer.point(units, "pass")),
            "mean": _r(scorer.point(units, "dims_mean")),
            "p50_s": _r(ts.get("adj_p50_s")), "p90_s": _r(ts.get("adj_p90_s")),
            "raw_p50_s": _r(ts.get("p50_s")), "raw_p90_s": _r(ts.get("p90_s")), "turns": ts.get("turns"),
        })
    return sorted(rows, key=lambda r: r["at"] or "", reverse=True)


def latest_per_commit(rows: list) -> list:
    """The newest arm of each commit (rows newest first)."""
    seen, out = set(), []
    for r in rows:
        if r["commit"] in seen:
            continue
        seen.add(r["commit"])
        out.append(r)
    return out


# ─── the Create Indicator live check ────────────────────────────────────────────────────────────────────────────────

def _truthy(v: Any) -> bool:
    return v is True or (isinstance(v, str) and v.strip().lower() == "true")


def live_rows(runs_dir: str) -> list:
    """One row per live-check run, newest first: how many asks passed, the middle and slowest time, the spend."""
    out = []
    for p in sorted(glob.glob(os.path.join(runs_dir, "*.json")), reverse=True):
        try:
            r = json.load(open(p, encoding="utf-8"))
        except (OSError, ValueError):
            continue
        asks = [x for x in r.get("rows") or [] if isinstance(x, dict)]
        secs = [float(x["seconds"]) for x in asks if _num(x.get("seconds"))]
        out.append({
            "commit": str(r.get("commit") or "")[:12] or None, "at": r.get("at"), "complete": bool(r.get("complete")),
            "passed": sum(1 for x in asks if _truthy(x.get("pass"))), "asks": len(asks),
            "p50_s": _r(statistics.median(secs)) if secs else None, "max_s": _r(max(secs)) if secs else None,
            "usd": _r(r.get("usd"), 2) if _num(r.get("usd")) else None,
        })
    return out


def _num(v: Any) -> bool:
    try:
        float(v)
        return not isinstance(v, bool)
    except (TypeError, ValueError):
        return False


# ─── the Pine census ────────────────────────────────────────────────────────────────────────────────────────────────

def _census_causes(r: dict) -> set:
    c = set()
    if r.get("stuck"):
        c.add(r["stuck"])
    for s in r.get("steps") or []:
        if s.get("guard"):
            c.add(s["guard"])
        for x in (s.get("refusals") or []) + (s.get("dropCauses") or []):
            if isinstance(x, dict):
                c |= {x[k] for k in ("guard", "cause") if isinstance(x.get(k), str)}
    return c


def census_row(name: str, folder: str, commit: Optional[str] = None) -> dict:
    """SERVED / honestly-servable over an UNSEALED, assembled census (`shard-*/prod/census.jsonl`), examples out: the
    census's own rule (`cmp.py`). Only the counts leave this function."""
    rows = {}
    for f in sorted(glob.glob(os.path.join(folder, "shard-*", "prod", "census.jsonl"))):
        for line in open(f, encoding="utf-8"):
            if line.strip():
                d = json.loads(line)
                rows[d["key"]] = d
    if not rows:
        raise SystemExit(f"{name}: no unsealed census rows under {folder} (shard-*/prod/census.jsonl)")
    scripts = [r for k, r in rows.items() if not str(k).startswith("example:")]
    servable = [r for r in scripts if r.get("clean") or not (_census_causes(r) & CENSUS_OUT)]
    served = sum(1 for r in servable if r.get("clean"))
    return {"name": name, "commit": commit, "scripts": len(scripts), "servable": len(servable), "served": served,
            "coverage": _r(100.0 * served / len(servable)) if servable else None}


# ─── alert parity ───────────────────────────────────────────────────────────────────────────────────────────────────

def alerts_block(path: str, at: Optional[str] = None, commit: Optional[str] = None) -> dict:
    """The parity harness's own summary (`tests/test_alert_chart_parity.py`, `ALERT_PARITY_OUT`): per kind/timeframe,
    options compared and exactly equal, chart fires, missed and extra fire bars."""
    d = json.load(open(path, encoding="utf-8"))
    summary = d.get("summary") or {}
    keep = ("options", "options_equal", "chart_fires", "missed", "extra")
    by = {k: {f: int(v.get(f) or 0) for f in keep} for k, v in summary.items() if isinstance(v, dict)}
    tot = {f: sum(v[f] for v in by.values()) for f in keep}
    return {"at": at or d.get("at"), "commit": commit or d.get("commit"), **tot,
            "unoffered": len(d.get("markers_not_offered_as_signals") or []), "by": by}


# ─── the board ──────────────────────────────────────────────────────────────────────────────────────────────────────

def build(*, canary_dir: Optional[str] = None, scorer=None, live_dir: Optional[str] = None,
          census: tuple = (), alerts_path: Optional[str] = None, alerts_commit: Optional[str] = None,
          now: Optional[str] = None) -> dict:
    doc = {"schema": SCHEMA, "published_at": now or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
           "eval": [], "live_check": [], "census": [], "alerts": {}}
    if canary_dir:
        doc["eval"] = latest_per_commit(eval_rows(os.path.join(canary_dir, "arms"), scorer or load_canary(canary_dir)))
    if live_dir:
        doc["live_check"] = live_rows(live_dir)
    doc["census"] = [census_row(*c) for c in census]
    if alerts_path:
        stamp = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(os.path.getmtime(alerts_path)))
        doc["alerts"] = alerts_block(alerts_path, at=stamp, commit=alerts_commit)
    return sanitize(doc)


def _census_arg(s: str) -> tuple:
    name, _, rest = s.partition("=")
    folder, _, commit = rest.partition("@")
    if not name or not folder:
        raise argparse.ArgumentTypeError("NAME=DIR[@commit]")
    return name, folder, commit or None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--canary", help="the eval's canary folder (canary.py and arms/)")
    ap.add_argument("--live", help="the live check's runs/ folder")
    ap.add_argument("--census", action="append", type=_census_arg, default=[], help="NAME=DIR[@commit], unsealed")
    ap.add_argument("--alerts", help="the parity harness's JSON (ALERT_PARITY_OUT)")
    ap.add_argument("--alerts-commit", help="the commit the parity harness ran on")
    ap.add_argument("--out", default=DEFAULT_OUT)
    a = ap.parse_args(argv)
    doc = build(canary_dir=a.canary, live_dir=a.live, census=tuple(a.census), alerts_path=a.alerts,
                alerts_commit=a.alerts_commit)
    tmp = a.out + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(doc, f, indent=1, sort_keys=True)
        f.write("\n")
    os.replace(tmp, a.out)
    print(f"wrote {a.out}: {len(doc['eval'])} commits, {len(doc['live_check'])} live runs, "
          f"{len(doc['census'])} censuses, alerts {'yes' if doc['alerts'] else 'no'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
