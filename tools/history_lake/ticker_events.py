"""Keep ref/ticker_events.jsonl current, a bounded slice a night (2026-12-22).

WHY. The lake's identity rules (identity.py) and the series-start table read the vendor's ticker events. The file was
fetched once, 2026-11-16 (D:/uct-history/tools/fetch_ticker_events.py, resumable, never refreshed), so a ticker listed
or handed to another company after that day was unseen: 205 lake symbols trading again after 150+ dark days had no
record at all on 2026-12-22 (ANS listed 2026-11-20, AVRX, BERK).

WHAT ONE REFRESH READS (at most `budget` vendor reads, default 600; /vX/reference/tickers/{t}/events, the fetcher's
endpoint and record format), in this order:
  1. NEW     tickers trading now (bars in the lake's last 5 days) that the file has no record of;
  2. RERUN   tickers whose current run (identity.current_runs, from the bars) began after their record was fetched:
             a reassignment the record cannot know of yet;
  3. OLDEST  the rest of today's tickers, the longest unread first (a full pass is ~20 nights at 600).
Each record read gets `fetched` (the day). A failed read keeps the old record (and is asked again next night); a 404
is written as `not_found`, as the fetcher does. The file is rewritten whole, sorted, to a temp file then os.replace:
an interrupted refresh leaves yesterday's file.

Off with LAKE_EVENTS_REFRESH=0 (daily.py reads it); LAKE_EVENTS_REFRESH_MAX sets the budget.

    python tools/history_lake/ticker_events.py --root D:/uct-history --env C:/Users/Patrick/uct-intelligence/.env
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional

HERE = Path(__file__).resolve().parent
if __package__ in (None, ""):
    sys.path.insert(0, str(HERE))
    import identity  # type: ignore[no-redef]
else:
    from . import identity

ENV = "LAKE_EVENTS_REFRESH"
BUDGET_ENV = "LAKE_EVENTS_REFRESH_MAX"
BUDGET = 600
TRADING_DAYS = 5
BASE = "https://api.massive.com"


def enabled(env=os.environ) -> bool:
    return str(env.get(ENV, "1")).strip() != "0"


def budget(env=os.environ) -> int:
    try:
        return max(0, int(env.get(BUDGET_ENV, BUDGET)))
    except (TypeError, ValueError):
        return BUDGET


def read_all(path: Path) -> Dict[str, dict]:
    """{ticker: record} of every line (any status), the last line of a ticker winning (the fetcher appends)."""
    out: Dict[str, dict] = {}
    try:
        f = open(path, encoding="utf-8")
    except OSError:
        return out
    with f:
        for line in f:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if isinstance(r, dict) and isinstance(r.get("ticker"), str):
                out[r["ticker"]] = r
    return out


def trading_now(indexes: Dict[str, dict], days: int = TRADING_DAYS) -> List[str]:
    """The symbols whose own bars reach the last `days` calendar days before the lake's newest bar."""
    last = {t: s[-1][1] for t, d in indexes.items() if (s := identity._own_spans(d))}
    newest = max(last.values(), default=0)
    return sorted(t for t, v in last.items() if v >= newest - days * 86400)


def plan(records: Dict[str, dict], today_tickers: Iterable[str], runs: Dict[str, dict], limit: int,
         file_day: str) -> List[str]:
    """The tickers to read, in order, at most `limit` (pure). `file_day`: the day a record with no `fetched` was read
    (the file's own date)."""
    today_tickers = sorted(set(today_tickers))
    new = [t for t in today_tickers if t not in records]
    fetched = {t: str(r.get("fetched") or file_day) for t, r in records.items()}
    rerun = sorted((t for t, r in runs.items() if t in records and identity.et_day_of(r["first"]) > fetched[t]),
                   key=lambda t: (fetched[t], t))
    seen = set(new) | set(rerun)
    oldest = sorted((t for t in today_tickers if t in records and t not in seen), key=lambda t: (fetched[t], t))
    return (new + rerun + oldest)[:max(0, limit)]


def vendor_events(key: str) -> Callable[[str], Optional[dict]]:
    """read(ticker) -> the fetcher's record ({"ticker", "status", "name", "composite_figi", "cik", "events"}),
    `not_found` on a 404; None on a failure (after 4 tries; nothing about the URL or the key is printed)."""
    def read(tk: str) -> Optional[dict]:
        url = f"{BASE}/vX/reference/tickers/{urllib.parse.quote(tk, safe='')}/events?types=ticker_change"
        for attempt in range(4):
            try:
                req = urllib.request.Request(url, headers={"Authorization": "Bearer " + key,
                                                           "User-Agent": "history-lake/1"})
                with urllib.request.urlopen(req, timeout=30) as r:
                    res = json.loads(r.read()).get("results") or {}
                return {"ticker": tk, "status": "ok", "name": res.get("name"),
                        "composite_figi": res.get("composite_figi"), "cik": res.get("cik"),
                        "events": [{"date": str(e.get("date"))[:10], "ticker": (e.get("ticker_change") or {}).get("ticker")}
                                   for e in (res.get("events") or []) if e.get("type") == "ticker_change"]}
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    return {"ticker": tk, "status": "not_found", "events": []}
                time.sleep((5 if e.code == 429 else 1.5) * (attempt + 1))
            except Exception:  # noqa: BLE001 - retried, then the old record stands
                time.sleep(1.5 * (attempt + 1))
        return None
    return read


def refresh(path: Path, todo: Iterable[str], read: Callable[[str], Optional[dict]], today: str) -> dict:
    """Read `todo`, merge into the file, rewrite it whole (temp + os.replace). Returns counts."""
    path = Path(path)
    records = read_all(path)
    st = {"asked": 0, "new": 0, "changed": 0, "failed": 0}
    for t in todo:
        st["asked"] += 1
        rec = read(t)
        if rec is None:
            st["failed"] += 1
            continue
        old = records.get(t)
        st["new"] += old is None
        if old is not None and {k: v for k, v in old.items() if k != "fetched"} != rec:
            st["changed"] += 1
        records[t] = dict(rec, fetched=today)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        for t in sorted(records):
            f.write(json.dumps(records[t]) + "\n")
    os.replace(tmp, path)
    return st


def key_from(env_file: Optional[Path], env=os.environ) -> str:
    if env.get("MASSIVE_API_KEY"):
        return env["MASSIVE_API_KEY"]
    if env_file is not None:
        for line in open(env_file, encoding="utf-8", errors="ignore"):
            m = re.match(r"^MASSIVE_API_KEY=(.*)$", line.strip())
            if m:
                return m.group(1).strip().strip('"').strip("'")
    raise RuntimeError("MASSIVE_API_KEY not found")


def run(root: Path, indexes: Dict[str, dict], read: Callable[[str], Optional[dict]], *, limit: int,
        today: Optional[str] = None, log: Callable[[str], None] = print) -> dict:
    path = Path(root) / "ref" / identity.EVENTS_FILE
    today = today or _dt.date.today().isoformat()
    records = read_all(path)
    file_day = (_dt.date.fromtimestamp(path.stat().st_mtime).isoformat() if path.exists() else "0000-00-00")
    usable = [r for r in records.values() if r.get("status") == "ok" and isinstance(r.get("events"), list)]
    todo = plan(records, trading_now(indexes), identity.current_runs(indexes, usable), limit, file_day)
    st = refresh(path, todo, read, today)
    log(f"[lake-daily] ticker events: {st['asked']} read ({st['new']} new, {st['changed']} changed, "
        f"{st['failed']} failed), {len(records) + st['new']} records")
    return st


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", type=Path, default=Path("D:/uct-history"))
    ap.add_argument("--env", type=Path, help="the .env holding MASSIVE_API_KEY (or set it in the environment)")
    ap.add_argument("--max", type=int, default=None, help=f"vendor reads at most (default {BUDGET_ENV} or {BUDGET})")
    a = ap.parse_args(argv)
    import series_coverage  # type: ignore  # noqa: E402 - script mode, the same folder
    indexes = series_coverage.read_indexes(a.root / "publish" / "v1" / "index")
    run(a.root, indexes, vendor_events(key_from(a.env)), limit=budget() if a.max is None else a.max)
    return 0


if __name__ == "__main__":
    sys.exit(main())
