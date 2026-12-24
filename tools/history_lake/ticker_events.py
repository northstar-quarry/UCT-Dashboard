"""Keep ref/ticker_events.jsonl current, a bounded slice a night, STAGED for review (2026-12-22; review of #6041 H2).

WHY. The lake's identity rules (identity.py) and the series-start table read the vendor's ticker events. The file was
fetched once, 2026-11-16 (D:/uct-history/tools/fetch_ticker_events.py, resumable, never refreshed), so a ticker listed
or handed to another company after that day was unseen: 205 lake symbols trading again after 150+ dark days had no
record at all on 2026-12-22 (ANS listed 2026-11-20, AVRX, BERK).

⛔ THE LIVE FILE IS NEVER REPLACED HERE. The lake's publish applies the events' own cuts and stitches with no switch, so
one record read tonight would change what members see tomorrow. A refresh writes a STAGED file beside it,
`ref/ticker_events.next.jsonl`, and `ref/ticker_events.next-diff.json`: every cut and stitch identity.plan would add,
drop or move against the live file, and every record the vendor downgraded. Only `promote` (a person, after reading the
diff) replaces the live file:

    python tools/history_lake/ticker_events.py promote --root D:/uct-history --yes

WHAT ONE REFRESH READS (at most `budget` vendor reads, default 600; /vX/reference/tickers/{t}/events, the fetcher's
endpoint and record format), in this order, over the staged file (else the live one):
  1. NEW     tickers trading now (bars in the lake's last 5 days) that the file has no record of;
  2. RERUN   tickers whose current run (identity.current_runs, from the bars) began after their record was fetched;
  3. OLDEST  the rest of today's tickers, the longest unread first (a full pass is ~20 nights at 600).
Each record read gets `fetched` (the day). A failed read keeps the old record. A DOWNGRADE (an `ok` record that comes back
`not_found`, or with no events, or noise: its newest event names another ticker) never replaces the old record: the
old one stays and the downgrade is listed in the diff (a META / FB cut must never vanish because a read went wrong).
Bounded in time too: `deadline` (epoch) and `max_failures` failed reads in a row stop the night.

OFF BY DEFAULT: LAKE_EVENTS_REFRESH=1 turns the staged refresh on (daily.py step 9); LAKE_EVENTS_REFRESH_MAX the budget.

    python tools/history_lake/ticker_events.py refresh --root D:/uct-history --env C:/Users/Patrick/uct-intelligence/.env
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import re
import shutil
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
MAX_FAILURES = 10
STAGED = "ticker_events.next.jsonl"
DIFF = "ticker_events.next-diff.json"
BASE = "https://api.massive.com"


def enabled(env=os.environ) -> bool:
    return str(env.get(ENV, "0")).strip() == "1"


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


def newest_read(path: Path) -> Optional[float]:
    """Epoch of the newest successful read in the file (the newest `fetched` of an `ok` record, New York midnight of
    that day); the file's mtime when no record carries a stamp (the 2026-11-16 fetch); None when there is no file.
    (Review of #6041 M3: a rewrite whose every read failed must not look fresh.)"""
    path = Path(path)
    if not path.exists():
        return None
    days = [str(r["fetched"]) for r in read_all(path).values()
            if r.get("status") == "ok" and isinstance(r.get("fetched"), str) and len(r["fetched"]) == 10]
    return float(identity.et_midnight(max(days))) if days else path.stat().st_mtime


def staged_waiting(root: Path) -> Optional[float]:
    """Epoch since which a staged change (ref/ticker_events.next.jsonl with a pending diff) has waited for `promote`;
    None when nothing waits."""
    ref = Path(root) / "ref"
    if not (ref / STAGED).exists():
        return None
    try:
        diff = json.loads((ref / DIFF).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    w = diff.get("waiting_since") if diff.get("pending") else None
    return float(w) if isinstance(w, (int, float)) else None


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


def vendor_events(key: str, tries: int = 3, timeout: int = 20, sleep: Callable[[float], None] = time.sleep,
                  urlopen: Callable = urllib.request.urlopen) -> Callable[[str], Optional[dict]]:
    """read(ticker) -> the fetcher's record ({"ticker", "status", "name", "composite_figi", "cik", "events"}),
    `not_found` on a 404; None on a failure (after `tries`; nothing about the URL or the key is printed)."""
    def read(tk: str) -> Optional[dict]:
        url = f"{BASE}/vX/reference/tickers/{urllib.parse.quote(tk, safe='')}/events?types=ticker_change"
        for attempt in range(tries):
            try:
                req = urllib.request.Request(url, headers={"Authorization": "Bearer " + key,
                                                           "User-Agent": "history-lake/1"})
                with urlopen(req, timeout=timeout) as r:
                    res = json.loads(r.read()).get("results") or {}
                return {"ticker": tk, "status": "ok", "name": res.get("name"),
                        "composite_figi": res.get("composite_figi"), "cik": res.get("cik"),
                        "events": [{"date": str(e.get("date"))[:10], "ticker": (e.get("ticker_change") or {}).get("ticker")}
                                   for e in (res.get("events") or []) if e.get("type") == "ticker_change"]}
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    return {"ticker": tk, "status": "not_found", "events": []}
                if attempt + 1 < tries:
                    sleep((5 if e.code == 429 else 1.5) * (attempt + 1))
            except Exception:  # noqa: BLE001 - retried, then the old record stands
                if attempt + 1 < tries:
                    sleep(1.5 * (attempt + 1))
        return None
    return read


def _usable(r: Optional[dict]) -> bool:
    """A record the lake reads a run from (identity.current_since)."""
    return bool(r) and r.get("status") == "ok" and identity.current_since(r) is not None


def merge(records: Dict[str, dict], todo: Iterable[str], read: Callable[[str], Optional[dict]], today: str, *,
          deadline: Optional[float] = None, max_failures: int = MAX_FAILURES,
          clock: Callable[[], float] = time.time) -> dict:
    """Read `todo` into `records` (in place). Returns counts and the downgrades kept out."""
    st = {"asked": 0, "new": 0, "changed": 0, "failed": 0, "downgrades": [], "stopped": None}
    row = 0
    for t in todo:
        if deadline is not None and clock() >= deadline:
            st["stopped"] = "time budget"
            break
        if row >= max_failures:
            st["stopped"] = f"{row} failed reads in a row"
            break
        st["asked"] += 1
        rec = read(t)
        if rec is None:
            st["failed"] += 1
            row += 1
            continue
        row = 0
        old = records.get(t)
        if _usable(old) and not _usable(rec):
            st["downgrades"].append({"ticker": t, "was": identity.current_since(old), "now": rec.get("status")})
            continue                                # the old record stands; a person decides
        st["new"] += old is None
        if old is not None and {k: v for k, v in old.items() if k != "fetched"} != rec:
            st["changed"] += 1
        records[t] = dict(rec, fetched=today)
    return st


def write_all(path: Path, records: Dict[str, dict]) -> None:
    path = Path(path)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        for t in sorted(records):
            f.write(json.dumps(records[t]) + "\n")
    os.replace(tmp, path)


def _usable_list(records: Dict[str, dict]) -> List[dict]:
    return [r for r in records.values() if r.get("status") == "ok" and isinstance(r.get("events"), list)]


def plan_diff(have: Iterable[str], live: Dict[str, dict], staged: Dict[str, dict]) -> dict:
    """What the events' own plan (identity.plan, always applied by the publish) would change between the two files:
    {"added": {sym: plan}, "removed": {sym: plan}, "changed": {sym: {"from": plan, "to": plan}}}."""
    have = set(have)
    a = identity.plan(_usable_list(live), have=have)
    b = identity.plan(_usable_list(staged), have=have)
    return {"added": {t: b[t] for t in sorted(set(b) - set(a))},
            "removed": {t: a[t] for t in sorted(set(a) - set(b))},
            "changed": {t: {"from": a[t], "to": b[t]} for t in sorted(set(a) & set(b)) if a[t] != b[t]}}


def refresh(root: Path, indexes: Dict[str, dict], read: Callable[[str], Optional[dict]], *, limit: int,
            today: Optional[str] = None, deadline: Optional[float] = None, max_failures: int = MAX_FAILURES,
            log: Callable[[str], None] = print, clock: Callable[[], float] = time.time) -> dict:
    """The staged refresh: reads into ref/ticker_events.next.jsonl (built on itself night after night), writes the plan
    diff against the live file, never touches the live file. Returns the summary (also in the diff file)."""
    ref = Path(root) / "ref"
    live_path, staged_path = ref / identity.EVENTS_FILE, ref / STAGED
    today = today or _dt.date.today().isoformat()
    live = read_all(live_path)
    try:
        prev = json.loads((ref / DIFF).read_text(encoding="utf-8")) if staged_path.exists() else {}
    except (OSError, ValueError):
        prev = {}
    records = read_all(staged_path) if staged_path.exists() else dict(live)
    file_day = (_dt.date.fromtimestamp(live_path.stat().st_mtime).isoformat() if live_path.exists() else "0000-00-00")
    todo = plan(records, trading_now(indexes), identity.current_runs(indexes, _usable_list(records)), limit, file_day)
    st = merge(records, todo, read, today, deadline=deadline, max_failures=max_failures, clock=clock)
    write_all(staged_path, records)
    diff = plan_diff(indexes.keys(), live, records)
    n = {k: len(v) for k, v in diff.items()}
    pending = bool(any(n.values()) or st["downgrades"])
    # since when a staged change has waited for a person (kept night after night until `promote`; re-review of #6041)
    waiting = (prev.get("waiting_since") if prev.get("pending") else None) or clock() if pending else None
    out = dict(st, plan_diff=n, staged=str(staged_path), at=today, pending=pending, waiting_since=waiting)
    tmp = ref / (DIFF + ".tmp")
    tmp.write_text(json.dumps(dict(out, diff=diff), indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, ref / DIFF)
    log(f"[lake-daily] ticker events STAGED: {st['asked']} read ({st['new']} new, {st['changed']} changed, "
        f"{st['failed']} failed, {len(st['downgrades'])} downgrades kept out"
        + (f", stopped: {st['stopped']}" if st["stopped"] else "") + f"); the events plan would add {n['added']}, "
        f"drop {n['removed']}, move {n['changed']} (review {ref / DIFF}, then `ticker_events.py promote --yes`)")
    return out


def promote(root: Path, yes: bool, log: Callable[[str], None] = print) -> int:
    """Replace the live events file with the staged one (a person, after reading the diff). Keeps the old file as
    ticker_events.prev.jsonl."""
    ref = Path(root) / "ref"
    staged = ref / STAGED
    if not staged.exists():
        log("nothing staged")
        return 1
    try:
        diff = json.loads((ref / DIFF).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        diff = {}
    log(f"staged {diff.get('at')}: plan diff {diff.get('plan_diff')}, {len(diff.get('downgrades') or [])} downgrades "
        "kept out (the live records stand for them)")
    if not yes:
        log("not promoted: pass --yes after reading " + str(ref / DIFF))
        return 2
    live = ref / identity.EVENTS_FILE
    if live.exists():
        shutil.copy2(live, ref / "ticker_events.prev.jsonl")
    tmp = ref / (identity.EVENTS_FILE + ".tmp")
    shutil.copy2(staged, tmp)
    os.replace(tmp, live)
    staged.unlink()
    log(f"promoted -> {live} (previous kept as ticker_events.prev.jsonl)")
    return 0


def key_from(env_file: Optional[Path], env=os.environ) -> str:
    if env.get("MASSIVE_API_KEY"):
        return env["MASSIVE_API_KEY"]
    if env_file is not None:
        for line in open(env_file, encoding="utf-8", errors="ignore"):
            m = re.match(r"^MASSIVE_API_KEY=(.*)$", line.strip())
            if m:
                return m.group(1).strip().strip('"').strip("'")
    raise RuntimeError("MASSIVE_API_KEY not found")


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("what", choices=("refresh", "promote"))
    ap.add_argument("--root", type=Path, default=Path("D:/uct-history"))
    ap.add_argument("--env", type=Path, help="refresh: the .env holding MASSIVE_API_KEY (or set it in the environment)")
    ap.add_argument("--max", type=int, default=None, help=f"refresh: vendor reads at most (default {BUDGET_ENV} or {BUDGET})")
    ap.add_argument("--yes", action="store_true", help="promote: replace the live file (after reading the diff)")
    a = ap.parse_args(argv)
    if a.what == "promote":
        return promote(a.root, a.yes)
    import series_coverage  # type: ignore  # noqa: E402 - script mode, the same folder
    indexes = series_coverage.read_indexes(a.root / "publish" / "v1" / "index")
    refresh(a.root, indexes, vendor_events(key_from(a.env)), limit=budget() if a.max is None else a.max)
    return 0


if __name__ == "__main__":
    sys.exit(main())
