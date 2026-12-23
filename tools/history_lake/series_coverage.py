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
A miss the plan left as DOUBT (identity.py: the same name under other ids, the same ids with no share type, a short
gap the vendor dates no change at) carries its `why`: it is FLAGGED for review, never cut silently (review of #6041).
It also reports:
  cuts_run      a table day after the first bar of the symbol's current run (it would hide the current company's own
                rows: the BEZ shape the other way round); a new one alerts (the state's `known_cuts`);
  events_stale  the events need a person. Refresh OFF: the newest SUCCESSFUL read in the LIVE ref/ticker_events.jsonl
                (its records' `fetched`; the file's mtime only when no record carries one) is older than
                EVENTS_MAX_AGE_DAYS (7). Refresh ON (ticker_events.py stages, never writes the live file): a staged
                diff has waited more than 7 days for `promote` (the live file's age is then not counted).
                It alerts ONCE per episode (the state's `stale_for`), never every night (re-review of #6041).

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


def check(indexes: Dict[str, dict], table: dict, keep: Dict[str, dict], *, events_read_at: Optional[float],
          now: float, known: Iterable[str] = (), known_cuts: Iterable[str] = (),
          reasons: Optional[Dict[str, dict]] = None, refresh_on: bool = False,
          staged_since: Optional[float] = None) -> dict:
    """The report (pure: tests/test_history_lake_series_coverage.py). `reasons`: identity.plan's doubts."""
    reasons = reasons or {}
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
        if (day is not None and identity.et_midnight(day) > run_first + 86400
                and (keep.get(t) or {}).get("since") != day):    # a reviewed cut at the vendor's event day (CZR)
            cuts_run.append({"t": t, "table": day, "run_first": identity.et_day_of(run_first)})
        if long_gap is None:
            continue
        row = {"t": t, "last_before": identity.et_day_of(long_gap[0]), "back": identity.et_day_of(long_gap[1]),
               "dark_days": round((long_gap[1] - long_gap[0]) / 86400)}
        if day is not None and identity.et_midnight(day) > long_gap[0]:
            covered.append(t)
        elif t in keep and keep[t].get("verdict") != "cut":
            kept.append(t)
        else:
            if t in reasons:
                row["doubt"] = reasons[t].get("why")
            misses.append(row)
    known = set(known)
    new = [m for m in misses if m["t"] not in known]
    known_cuts = set(known_cuts)
    new_cuts = [c for c in cuts_run if c["t"] not in known_cuts]
    if refresh_on:
        age = None if staged_since is None else round((now - staged_since) / 86400, 1)
        stale = age is not None and age > EVENTS_MAX_AGE_DAYS
    else:
        age = None if events_read_at is None else round((now - events_read_at) / 86400, 1)
        stale = age is None or age > EVENTS_MAX_AGE_DAYS
    return {"at": round(now), "newest_bar": identity.et_day_of(newest) if newest else None,
            "long_dark_recent": len(covered) + len(kept) + len(misses), "covered": len(covered), "kept": len(kept),
            "misses": len(misses), "new_misses": new, "miss_symbols": [m["t"] for m in misses],
            "doubts": [m for m in misses if m.get("doubt")],
            "cuts_run": cuts_run, "new_cuts_run": new_cuts, "events_age_days": age, "events_stale": stale,
            "events_mode": "staged" if refresh_on else "live",
            "alert": bool(new or new_cuts or stale)}


def summary(rep: dict) -> str:
    bits = [f"series-start coverage {rep['newest_bar']}: {rep['long_dark_recent']} recent runs after "
            f"{LONG_DAYS}+ dark days, {rep['covered']} in the table, {rep['kept']} kept, {rep['misses']} missing"]
    if rep["new_misses"]:
        bits.append(f"NEW misses ({len(rep['new_misses'])}): "
                    + " ".join(m["t"] + ("(doubt)" if m.get("doubt") else "") for m in rep["new_misses"][:25]))
    if rep.get("doubts"):
        bits.append(f"{len(rep['doubts'])} left as DOUBT for review (same name, ids that cannot prove another company)")
    if rep["new_cuts_run"]:
        bits.append(f"table days inside a current run ({len(rep['new_cuts_run'])} new): "
                    + " ".join(f"{c['t']}@{c['table']}" for c in rep["new_cuts_run"][:10]))
    if rep["events_stale"] and rep.get("events_mode") == "staged":
        bits.append(f"a staged ticker-events change has waited {rep['events_age_days']} days for review (over "
                    f"{EVENTS_MAX_AGE_DAYS}): read ref/ticker_events.next-diff.json, then `ticker_events.py promote --yes`")
    elif rep["events_stale"]:
        bits.append(f"ticker_events.jsonl is {rep['events_age_days']} days old (over {EVENTS_MAX_AGE_DAYS})")
    if rep.get("stale_repeat"):
        bits[-1] += " (said before)"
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
        keep: Optional[Dict[str, dict]] = None, holders: Optional[Dict[str, dict]] = None,
        refresh_on: Optional[bool] = None) -> dict:
    """Check, write <root>/series-coverage.json, remember the misses, alert on new ones. Never raises on the alert.
    `holders` (identity.load_holders()): the plan's doubts are named on the misses (None: the shipped records)."""
    if __package__ in (None, ""):
        import ticker_events  # type: ignore[no-redef]
    else:
        from . import ticker_events
    root = Path(root)
    now = time.time() if now is None else now
    keep = identity.load_keep() if keep is None else keep
    events = root / "ref" / identity.EVENTS_FILE
    try:
        state = json.loads((root / STATE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        state = None
    doubts: Dict[str, dict] = {}
    try:
        records = identity.load_records(events) if events.exists() else []
        runs = identity.current_runs(indexes, records)
        identity.plan(records, have=indexes.keys(), holders=identity.load_holders() if holders is None else holders,
                      runs=runs, keep=keep, dark=identity.dark_symbols(indexes, records, runs=runs), doubts=doubts)
    except Exception as e:  # noqa: BLE001 - the misses are still counted; only their reasons are missing
        log(f"[lake-daily] coverage: doubts not computed ({type(e).__name__})")
    refresh_on = ticker_events.enabled() if refresh_on is None else refresh_on
    read_at, since = ticker_events.newest_read(events), ticker_events.staged_waiting(root)
    rep = check(indexes, table, keep, now=now, known=(state or {}).get("known") or (),
                known_cuts=(state or {}).get("known_cuts") or (), reasons=doubts,
                events_read_at=read_at, refresh_on=refresh_on, staged_since=since)
    # one alert per stale episode (the read it measured, or the staged change it waits on), never every night
    episode = (["staged", since] if refresh_on else ["live", read_at]) if rep["events_stale"] else None
    if episode is not None and (state or {}).get("stale_for") == episode:
        rep["stale_repeat"] = True
        rep["alert"] = bool(rep["new_misses"] or rep["new_cuts_run"])
    if state is None:
        # the first run: today's misses are the baseline (they are the audit's, already reported); only later ones alert
        rep["baseline_seeded"] = True
        rep["new_misses"], rep["new_cuts_run"] = [], []
        rep["alert"] = bool(rep["events_stale"])
    _write(root / REPORT, rep)
    _write(root / STATE, {"known": sorted(set((state or {}).get("known") or ()) | set(rep["miss_symbols"])),
                          "known_cuts": sorted(set((state or {}).get("known_cuts") or ())
                                               | {c["t"] for c in rep["cuts_run"]}),
                          "stale_for": episode, "at": round(now)})
    text = summary(rep)
    rep["line"] = text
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
