"""THE DAILY'S NO-TRADE PROOF FROM THE VENDOR'S OWN DAILY (2026-12-19, quiet-day D gaps).
One switch: FFSEED_DAILY_QUIET = "dry" (default: reads, counts, logs one line a night, keeps the record; no pack
changes) | "1" (the D pack uses the proof) | "0" (off: nothing read, nothing used).

WHY. The D pack (`ffseed.build_tf`) leaves out a symbol whose stored daily ends before the as-of session (`stale`)
unless it is proven QUIET, and the one proof (`ffseed_intraday.quiet_day`) is the intraday pass's: the 15m proven
complete for the as-of session and ending earlier, the daily's newest bar ON THAT SAME DAY. Measured on build
20261219T1041Z (as-of 2026-12-18) against the vendor's own adjusted daily (`/v2/aggs/ticker/{T}/range/1/day`, read only)
for the 97 symbols in the 15m pack whose served daily ends after the 15m and before 12-18:
  * 89: the stored daily's NEWEST bar is a session the vendor has NO daily bar of (58 of them on 2026-12-09, the day
    before Yahoo's tail fill stopped taking flat no-trade rows: `bars_fetch._fill_daily_tail_with_yf`; the rest Yahoo
    rows of odd-lot-only days). The 15m is right, the daily ends later, so "same day" can never hold;
  * 8: the vendor's daily has the day (extended-hours or odd-lot prints only), the 15m (regular hours) does not;
  * all 97: the vendor has NO daily bar after the stored daily's last day, through 12-18. So did 18 of the 25 with no
    15m at all (no intraday proof), and all 178 whose served daily ended early (the weekly audit's class).
None of them was behind: every one is a symbol that did not trade, which the pipeline could not prove, so its D copy
(and with it its W / M) was left out night after night and every switch to it waited on the network.

THE PROOF. For a symbol whose stored daily's newest session L is before the as-of session (within the intraday pass's
reach, `ffseed_intraday.reach_days`) and which the existing proof does not already make quiet: ONE read of the vendor's
adjusted daily from LOOKBACK_DAYS before L through the as-of session, proven (status OK, adjusted, one page, the count it
states). No bar after L: the vendor has no trade bar from L to the as-of session, and the daily rightly ends on L
(`proven`). Any bar after L: the daily is BEHIND (`behind`, named in the log); nothing is concluded and nothing written
(the serve path's own delta, or `ffseed_daily_catchup`, is the fill). A read that fails or is not proven: no proof.
⛔ NO TRADE IS NEVER INFERRED FROM OUR SILENCE: only from the vendor's proven answer, never from a missing or failed one.
⛔ Indices and Yahoo-only symbols (no vendor daily to ask) and non-session calendars (crypto) are never candidates.
⛔ The trades endpoint is NOT the test: measured, 38 of the 97 had prints after L (odd lots, condition 37; official
open/close reports, 15/16; Form T), none of which the vendor's daily counts. The daily answer is the authority the store's
daily comes from.

THE MARK (durable). <DATA_DIR>/ffseed_daily_quiet.json: {"asof", "mode", "marks": {SYM: {"last": L, "through": as-of,
"vendor_last": the vendor's newest bar on or before L, "phantom": the stored sessions in the read's window the vendor has
no bar of}}}. Written once a night, atomically; every pack child reads the same file. The D build uses a mark only when it
was proven for THAT as-of session (`through`) in mode "1", and only through the build's own rule: the daily it reads must
end on `last` (`last_ymd == q_ymd`), so a daily that changed since the read is `stale` as before (compare-and-set on the
day the proof was made for). `phantom` is named, never changed here: those rows are what the server serves, and the pack
holds the server's answer; their removal is another repair's.

WHEN / WHO. `ffseed._nightly`, after the night's passes, before the packs (the session's quiet gap the build runs in),
on the leader only (`bars_api_roles.role`: never a follower). Bounds: FFSEED_DAILY_QUIET_MAX reads (default 1500) and
FFSEED_DAILY_QUIET_S seconds (default 900), newest stored first; vendor calls paced by the settle's shared bucket
(`reseal_backfill._take`). NEVER RAISES: the packs are built whatever happened here.
COST: one vendor read per candidate per night (measured candidates: some hundreds); with "1", the proven symbols join
the D pack (their whole daily, ~12 KB each at the ext average).

BY HAND, on the worker (`python -m api.services.ffseed_daily_quiet report`): the last night's record.
"""
from __future__ import annotations

import json
import logging
import os
import sys
import time
from datetime import date, datetime, timedelta
from typing import Callable, Dict, Iterable, List, Optional, Tuple
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

ENV = "FFSEED_DAILY_QUIET"
MAX_ENV = "FFSEED_DAILY_QUIET_MAX"
DEADLINE_ENV = "FFSEED_DAILY_QUIET_S"
DEFAULT_MAX = 1500
DEFAULT_DEADLINE_S = 900.0
#: calendar days the read reaches before the stored last session: the vendor's newest bar there names the stored tail
#: rows it has no bar of (`phantom`)
LOOKBACK_DAYS = 14
_FILE = "ffseed_daily_quiet.json"


def mode() -> str:
    """"off" | "dry" | "on"."""
    v = os.environ.get(ENV, "dry").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "off" if v in ("0", "off", "false", "no") else "dry"


def _int_env(name: str, default: int) -> int:
    try:
        return max(0, int(os.environ.get(name, "") or default))
    except ValueError:
        return default


def _float_env(name: str, default: float) -> float:
    try:
        return max(0.0, float(os.environ.get(name, "") or default))
    except ValueError:
        return default


def _ymd(d: date) -> int:
    return int(d.strftime("%Y%m%d"))


def _date(ymd: int) -> date:
    y = int(ymd)
    return date(y // 10000, y // 100 % 100, y % 100)


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _FILE)


def askable(sym: str) -> bool:
    """Does the vendor's per-ticker daily answer for `sym` at all? Not for an index or a Yahoo-only symbol, nor for a
    symbol whose days are not the NYSE sessions (crypto)."""
    from api.services import bars_fetch
    from api.services.date_bar_keys import calendar_applies
    s = str(sym).upper()
    return bool(s) and calendar_applies(s) and s not in bars_fetch._YF_TICKERS and not bars_fetch._is_yf_only_symbol(s)


# ---- who is asked ---------------------------------------------------------------------------------------------

def candidates(symbols: Iterable[str], asof: date, *, last_ts: Callable[[str, str], Optional[int]],
               quiet: Callable[[str], Optional[date]], reach_days: int,
               ask: Callable[[str], bool] = askable) -> Tuple[List[Tuple[str, int]], Dict[str, int]]:
    """([(symbol, its stored daily's newest session)], NEWEST first then by name; the counts of the rest): a symbol whose
    stored daily ends before `asof`, no earlier than `reach_days` before it, that the existing proof (`quiet`) does not
    already make quiet on that very day. Counted: `current`, `none` (no stored daily), `old`, `proven` (the existing
    proof holds), `unaskable`, `unreadable`."""
    asof_ymd = _ymd(asof)
    oldest = _ymd(asof - timedelta(days=max(0, int(reach_days))))
    found: List[Tuple[int, str]] = []
    counts = {"current": 0, "none": 0, "old": 0, "proven": 0, "unaskable": 0, "unreadable": 0}
    for s in sorted({str(x).upper() for x in symbols if x}):
        try:
            last = last_ts(s, "D")
            if last is None:
                counts["none"] += 1
                continue
            last = int(last)
            if last >= asof_ymd:
                counts["current"] += 1
                continue
            if last < oldest:
                counts["old"] += 1
                continue
            if not ask(s):
                counts["unaskable"] += 1
                continue
            q = quiet(s)
            if q is not None and _ymd(q) == last:
                counts["proven"] += 1
                continue
        except Exception:  # noqa: BLE001 - any doubt: not asked, never proven
            counts["unreadable"] += 1
            continue
        found.append((last, s))
    found.sort(key=lambda x: (-x[0], x[1]))
    return [(s, last) for last, s in found], counts


# ---- the vendor, proven ---------------------------------------------------------------------------------------

def vendor_days(sym: str, frm: date, to: date) -> List[int]:
    """The sessions (YYYYMMDD, ascending) of the vendor's adjusted daily bars of `sym` from `frm` through `to`, or RAISES:
    not proven (a status other than OK, not adjusted, more than one page, or a count that is not the rows')."""
    from api.services import bars_fetch, reseal_backfill
    cli = bars_fetch._get_client()
    reseal_backfill._take()
    data = cli.get_rest_json(f"/v2/aggs/ticker/{bars_fetch.to_polygon_symbol(sym)}/range/1/day/{frm.isoformat()}/"
                             f"{to.isoformat()}?adjusted=true&sort=asc&limit=50000", timeout=20.0)
    rows = data.get("results") or []
    if data.get("status") != "OK" or data.get("adjusted") is not True or data.get("next_url") \
            or int(data.get("resultsCount") or 0) != len(rows):
        raise ValueError("not the vendor's whole answer")
    # a per-ticker daily bar is stamped at its session's start (ET midnight): +12 h is safely inside that ET day
    return sorted({int(datetime.fromtimestamp(int(r["t"]) / 1000 + 43200, _ET).strftime("%Y%m%d")) for r in rows})


def _stored_days(sym: str, lo: int) -> List[int]:
    from api.services import bars_sqlite
    return [int(r[0]) for r in bars_sqlite._conn().execute(
        "SELECT ts FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? ORDER BY ts", (str(sym).upper(), int(lo))).fetchall()]


# ---- the night ------------------------------------------------------------------------------------------------

def run(asof: date, symbols: Iterable[str], *, last_ts: Callable[[str, str], Optional[int]],
        quiet: Callable[[str], Optional[date]], read: Callable[[str, date, date], List[int]],
        stored_days: Callable[[str, int], List[int]], reach_days: int, how: str = "dry",
        max_reads: Optional[int] = None, deadline_s: Optional[float] = None,
        ask: Callable[[str], bool] = askable, clock: Callable[[], float] = time.monotonic) -> dict:
    """Ask the vendor about every candidate within the bounds; return the record (module doc) with the night's counts."""
    max_reads = _int_env(MAX_ENV, DEFAULT_MAX) if max_reads is None else max(0, int(max_reads))
    deadline_s = _float_env(DEADLINE_ENV, DEFAULT_DEADLINE_S) if deadline_s is None else float(deadline_s)
    asof_ymd = _ymd(asof)
    todo, skipped = candidates(symbols, asof, last_ts=last_ts, quiet=quiet, reach_days=reach_days, ask=ask)
    marks: Dict[str, dict] = {}
    n = {"candidates": len(todo), "read": 0, "proven": 0, "behind": 0, "failed": 0, "not_reached": 0, "phantom": 0}
    names: Dict[str, List[str]] = {"proven": [], "behind": [], "phantom": []}
    t0 = clock()
    for i, (s, last) in enumerate(todo):
        if n["read"] >= max_reads or clock() - t0 >= deadline_s:
            n["not_reached"] = len(todo) - i
            break
        n["read"] += 1
        lo = _date(last) - timedelta(days=LOOKBACK_DAYS)
        try:
            days = read(s, lo, asof)
        except Exception:  # noqa: BLE001 - not proven: nothing is concluded of this symbol tonight
            n["failed"] += 1
            continue
        if any(d > last for d in days):
            n["behind"] += 1
            names["behind"].append(s)
            continue
        have = set(days)
        vendor_last = max(days) if days else None
        try:
            phantom = [d for d in stored_days(s, _ymd(lo)) if d <= last and d not in have
                       and (vendor_last is None or d > vendor_last)]
        except Exception:  # noqa: BLE001 - naming only
            phantom = []
        marks[s] = {"last": last, "through": asof_ymd, "vendor_last": vendor_last, "phantom": phantom}
        n["proven"] += 1
        names["proven"].append(s)
        if phantom:
            n["phantom"] += 1
            names["phantom"].append(s)
    n["secs"] = round(clock() - t0, 1)
    return {"asof": asof_ymd, "mode": how, "marks": marks, "count": n, "skipped": skipped, "names": names}


def _save(rec: dict) -> None:
    path = _path()
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(rec, f, separators=(",", ":"))
    os.replace(tmp, path)


def _load() -> dict:
    try:
        with open(_path(), encoding="utf-8") as f:
            rec = json.load(f)
        return rec if isinstance(rec, dict) else {}
    except (OSError, ValueError):
        return {}


def before_build(asof: date, *, symbols: Optional[Iterable[str]] = None,
                 last_ts: Optional[Callable[[str, str], Optional[int]]] = None,
                 quiet: Optional[Callable[[str], Optional[date]]] = None,
                 read: Optional[Callable[[str, date, date], List[int]]] = None,
                 stored_days: Optional[Callable[[str, int], List[int]]] = None) -> Optional[dict]:
    """The worker's share before the night's packs are built (`ffseed._nightly`). Off: None. Never raises."""
    how = mode()
    if how == "off":
        return None
    try:
        from api.services import bars_api_roles, ffseed, ffseed_intraday
        if bars_api_roles.role() == "follower":          # (the leader's work: never raise `LeaderOnly` into the night)
            return None
        if symbols is None:
            symbols = ffseed.fill_universe()
        if last_ts is None:
            from api.services import bars_sqlite
            last_ts = bars_sqlite.get_last_ts
        rec = run(asof, symbols, last_ts=last_ts, quiet=quiet or ffseed_intraday.quiet_day(asof),
                  read=read or vendor_days, stored_days=stored_days or _stored_days,
                  reach_days=ffseed_intraday.reach_days(), how=how)
        _save(rec)
        n, nm = rec["count"], rec["names"]
        log.warning("[ffseed-dquiet] %s as-of %s: %d dailies end before it unproven, %d read: %d proven no trade since "
                    "(%d whose stored tail has sessions the vendor has no bar of), %d behind the vendor, %d failed, "
                    "%d not reached, in %.0f s; left alone %s; e.g. proven %s; behind %s; phantom %s", how, asof,
                    n["candidates"], n["read"], n["proven"], n["phantom"], n["behind"], n["failed"], n["not_reached"],
                    n["secs"], rec["skipped"], ",".join(nm["proven"][:10]), ",".join(nm["behind"][:10]),
                    ",".join(nm["phantom"][:10]))
        return rec
    except Exception as e:  # noqa: BLE001 - the packs are built whatever happened here
        log.warning("[ffseed-dquiet] the proof failed (the packs are built with the existing proof): %s",
                    type(e).__name__)
        return None


def extend(base: Callable[[str], Optional[date]], asof: date,
           rec: Optional[dict] = None) -> Callable[[str], Optional[date]]:
    """`base` (the D build's quiet proof), with the vendor's proof of this as-of session added in mode "1": a symbol with
    a mark proven through `asof` answers its mark's `last` day (the stored daily's newest session when the vendor was
    read: `base` answers the 15m's last day, which is not the daily's for every symbol this proof exists for); any
    other symbol answers `base`. Off, dry, or no record of this as-of session (by a night in mode "1"): `base` itself."""
    if mode() != "on":
        return base
    rec = _load() if rec is None else rec
    if int(rec.get("asof") or 0) != _ymd(asof) or rec.get("mode") != "on":
        return base
    marks = rec.get("marks") or {}               # every one proven through `asof`, its `last` before it (`run`)

    def day(sym: str) -> Optional[date]:
        m = marks.get(str(sym).upper())
        if m:
            return _date(int(m["last"]))
        return base(sym)

    return day


def _cli(argv) -> int:
    if argv[:1] == ["report"]:
        rec = _load()
        print(rec.get("asof"), rec.get("mode"), json.dumps(rec.get("count")), json.dumps(rec.get("skipped")))
        for s, m in sorted((rec.get("marks") or {}).items()):
            print(s, m["last"], "vendor", m.get("vendor_last"), "phantom", m.get("phantom") or "-")
        print("behind:", " ".join((rec.get("names") or {}).get("behind") or []))
        return 0
    print((__doc__ or "").split("BY HAND", 1)[-1])
    return 2


if __name__ == "__main__":
    raise SystemExit(_cli(sys.argv[1:]))
