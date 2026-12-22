"""Nightly, read-only: does the series-start table cover every reused ticker the lake shows? (2026-12-22)

WHY. api/data/bars_series_start.json (series_start.py `table`) says where each reused symbol's intraday series starts.
On 2026-12-22 it covered about two-thirds of the symbols that trade again after a long dark stretch
(C:/uct-runs/builders/series-start-coverage-1222.md): the vendor's event date sat after the run's real first day (BEZ),
the events file was five weeks old, and nobody looked. This check looks every night, after the lake publish, and
changes nothing.

THE RULE IT CHECKS. Every lake symbol whose own bars reach the last RECENT_DAYS and whose newest stretch of LONG_DAYS
(150, identity.DARK_DAYS) or more with no bars lies behind it must be one of:
  covered  in the table, with a day after the last bar before that stretch (the earlier rows are not served);
  kept     in same_company_keep.json (identity.KEEP_FILE): a reviewed return of the SAME company, with its evidence.
Anything else is a MISS. A miss already seen (the state file's `known`) is reported in the count; a NEW one alerts.
It also reports:
  cuts_run      a table day after the first bar of the symbol's current run (it would hide the current company's own
                rows: the BEZ shape the other way round);
  events_stale  ref/ticker_events.jsonl older than EVENTS_MAX_AGE_DAYS (7): new listings and reassignments are unseen.

Off with LAKE_SERIES_COVERAGE=0 (daily.py reads it). Read-only: it writes only its report and its state beside the lake.

    python tools/history_lake/series_coverage.py --root D:/uct-history --table api/data/bars_series_start.json
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import sys
import time
import urllib.request
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional

HERE = Path(__file__).resolve().parent
if __package__ in (None, ""):
    sys.path.insert(0, str(HERE))
    import identity  # type: ignore[no-redef]
else:
    from . import identity

ENV = "LAKE_SERIES_COVERAGE"
LONG_DAYS = identity.DARK_DAYS
RECENT_DAYS = 30
EVENTS_MAX_AGE_DAYS = 7
REPORT = "series-coverage.json"
STATE = "series-coverage-state.json"
WEBHOOK_ENVS = ("SERIES_COVERAGE_WEBHOOK", "DISCORD_SYSTEM_ALERTS_WEBHOOK_URL")


def enabled(env=os.environ) -> bool:
    return str(env.get(ENV, "1")).strip() != "0"


def _spans(doc: dict) -> List[tuple]:
    """[(first, last)] of the symbol's own entries in its finest series, a published `from` / `until` applied (a cut
    the lake already made is not a gap to report)."""
    series = doc.get("series") or {}
    for s in identity._SPAN_SERIES:
        got = []
        for per, e in (series.get(s) or {}).items():
            if identity.STITCH_SEP in per:
                continue
            first, last = max(e["first"], e.get("from") or e["first"]), e["last"]
            if e.get("until"):
                last = min(last, e["until"] - 1)
            if first <= last:
                got.append((first, last))
        if got:
            return sorted(got)
    return []


def read_indexes(folder: Path) -> Dict[str, dict]:
    """{symbol: index document} of a published `v1/index` folder (series_start.read_indexes; ~10 s, 36,872 files)."""
    out = {}
    for e in os.scandir(folder):
        if e.name.endswith(".json"):
            try:
                doc = json.loads(Path(e.path).read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(doc.get("symbol"), str):
                out[doc["symbol"]] = doc
    return out


def table_days(doc: dict) -> Dict[str, str]:
    out = {}
    for day, syms in (doc.get("start") or {}).items():
        for t in str(syms).split():
            out[t] = day
    return out


def check(indexes: Dict[str, dict], table: dict, keep: Dict[str, dict], *, events_mtime: Optional[float],
          now: float, known: Iterable[str] = ()) -> dict:
    """The report (pure: tests/test_history_lake_series_coverage.py)."""
    starts = table_days(table)
    spans_of = {t: _spans(d) for t, d in indexes.items()}
    newest = max((s[-1][1] for s in spans_of.values() if s), default=0)
    floor = newest - RECENT_DAYS * 86400
    covered, kept, misses, cuts_run = [], [], [], []
    for t, spans in sorted(spans_of.items()):
        if not spans or spans[-1][1] < floor:
            continue
        long_gap, run_first, hi = None, spans[0][0], None
        for first, last in spans:
            if hi is not None and first - hi >= identity.RUN_GAP_DAYS * 86400:
                run_first = first
                if first - hi >= LONG_DAYS * 86400:
                    long_gap = (hi, first)
            hi = last if hi is None else max(hi, last)
        day = starts.get(t)
        if day is not None and identity.et_midnight(day) > run_first + 86400:
            cuts_run.append({"t": t, "table": day, "run_first": identity.et_day_of(run_first)})
        if long_gap is None:
            continue
        row = {"t": t, "last_before": identity.et_day_of(long_gap[0]), "back": identity.et_day_of(long_gap[1]),
               "dark_days": round((long_gap[1] - long_gap[0]) / 86400)}
        if day is not None and identity.et_midnight(day) > long_gap[0]:
            covered.append(t)
        elif t in keep:
            kept.append(t)
        else:
            misses.append(row)
    known = set(known)
    new = [m for m in misses if m["t"] not in known]
    age = None if events_mtime is None else round((now - events_mtime) / 86400, 1)
    stale = age is None or age > EVENTS_MAX_AGE_DAYS
    return {"at": round(now), "newest_bar": identity.et_day_of(newest) if newest else None,
            "long_dark_recent": len(covered) + len(kept) + len(misses), "covered": len(covered), "kept": len(kept),
            "misses": len(misses), "new_misses": new, "miss_symbols": [m["t"] for m in misses],
            "cuts_run": cuts_run, "events_age_days": age, "events_stale": stale,
            "alert": bool(new or cuts_run or stale)}


def summary(rep: dict) -> str:
    bits = [f"series-start coverage {rep['newest_bar']}: {rep['long_dark_recent']} recent runs after "
            f"{LONG_DAYS}+ dark days, {rep['covered']} in the table, {rep['kept']} kept, {rep['misses']} missing"]
    if rep["new_misses"]:
        bits.append(f"NEW misses ({len(rep['new_misses'])}): " + " ".join(m["t"] for m in rep["new_misses"][:25]))
    if rep["cuts_run"]:
        bits.append(f"table days inside a current run ({len(rep['cuts_run'])}): "
                    + " ".join(f"{c['t']}@{c['table']}" for c in rep["cuts_run"][:10]))
    if rep["events_stale"]:
        bits.append(f"ticker_events.jsonl is {rep['events_age_days']} days old (over {EVENTS_MAX_AGE_DAYS})")
    return "; ".join(bits)


def post(text: str, env=os.environ) -> bool:
    """Discord, when a webhook is set (SERIES_COVERAGE_WEBHOOK, else DISCORD_SYSTEM_ALERTS_WEBHOOK_URL). False: none."""
    hook = next((env.get(k) for k in WEBHOOK_ENVS if str(env.get(k) or "").startswith("https://")), None)
    if not hook:
        return False
    req = urllib.request.Request(hook, data=json.dumps({"content": text[:1900]}).encode(), method="POST",
                                 headers={"User-Agent": "history-lake/1", "Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=20).read()
    return True


def _write(path: Path, doc: dict) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def run(root: Path, indexes: Dict[str, dict], table: dict, *, now: Optional[float] = None,
        log: Callable[[str], None] = print, poster: Callable[[str], bool] = post,
        keep: Optional[Dict[str, dict]] = None) -> dict:
    """Check, write <root>/series-coverage.json, remember the misses, alert on new ones. Never raises on the alert."""
    root = Path(root)
    now = time.time() if now is None else now
    events = root / "ref" / identity.EVENTS_FILE
    try:
        state = json.loads((root / STATE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        state = None
    rep = check(indexes, table, identity.load_keep() if keep is None else keep, now=now, known=(state or {}).get("known") or (),
                events_mtime=events.stat().st_mtime if events.exists() else None)
    if state is None:
        # the first run: today's misses are the baseline (they are the audit's, already reported); only later ones alert
        rep["baseline_seeded"] = True
        rep["new_misses"] = []
        rep["alert"] = bool(rep["cuts_run"] or rep["events_stale"])
    _write(root / REPORT, rep)
    _write(root / STATE, {"known": sorted(set((state or {}).get("known") or ()) | set(rep["miss_symbols"])),
                          "at": round(now)})
    text = summary(rep)
    log(("[lake-daily] ALERT " if rep["alert"] else "[lake-daily] ") + text)
    if rep["alert"]:
        try:
            rep["posted"] = poster(text)
        except Exception as e:  # noqa: BLE001 - the report is on disk; the alert is best effort
            rep["posted"] = False
            log(f"[lake-daily] coverage alert not posted ({type(e).__name__})")
    return rep


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", type=Path, default=Path("D:/uct-history"))
    ap.add_argument("--index", type=Path, help="default: <root>/publish/v1/index")
    ap.add_argument("--table", type=Path, required=True, help="api/data/bars_series_start.json")
    ap.add_argument("--no-post", action="store_true")
    a = ap.parse_args(argv)
    indexes = read_indexes(a.index or a.root / "publish" / "v1" / "index")
    table = json.loads(a.table.read_text(encoding="utf-8"))
    rep = run(a.root, indexes, table, poster=(lambda _t: False) if a.no_post else post)
    return 0 if not rep["alert"] else 2


if __name__ == "__main__":
    sys.exit(main())
