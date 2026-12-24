"""THE DAILY HOLE REPAIR (2026-12-10): sessions a stored daily lacks between two it holds, found and filled at night.

WHY. On 08-31 and 09-01 the warm pass was widened to every ETF and stock, through a delta that asked the vendor for the
last ten days however old the newest stored bar was (`bars_fetch._delta_daily`, since fixed). Names untouched since May
or July got the bars from 08-21 on and nothing between: XLP's daily chart went from 05-04 to 08-21, EWY's from 07-29.
Their newest bar was then today's, so nothing ever looked back.

⛔ ADD ONLY. A stored day is never changed or removed (INSERT OR IGNORE). What is added comes from the vendor's own
adjusted bars of the whole market for that session (one read a SESSION, whatever the number of tickers), proven: status
OK, adjusted, every row it counts present, and a whole market's worth of them. Anything else is no answer, and nothing
is concluded from it.
⛔ ON ONE PRICE BASIS. On each side of the hole, of the up to NEIGHBOURS sessions we hold nearest it: one at least closed
where the vendor says it did, within AGREE, and none closed outside the vendor's range that day. So a hole with an
unapplied split on either side, or whose older side is another company's or another source's, is REFUSED BY NAME and left
for whoever owns that fault. (Inside the range but not at the close is a day we kept as it stood in mid-session: the last
one before a hole often is. It is listed, `unfinished`, and not changed.)
⛔ NO TRADE IS NEVER INFERRED FROM OUR SILENCE. A session is "the vendor has none" only where its proven answer lacks the
ticker, SETTLED_DAYS or more after it; only then is it not asked about again.

W and M: only the weeks and months a filled session is in, only of the tickers filled, from the filled daily; not the
one in progress, nor one an unfinished day is in. One the store lacks is added; one it holds is replaced by the overlay's
own write (`bars_fetch._wm_write`: only while the row is as it was read, logged in `wm_rewrite_undo`). They are written
BEFORE the daily: cut between, the hole is still there, and the next pass does all of it again.

THREE STORES, ONE READ. Each server repairs its own: bars-api's (what members are served), the worker's (what the packs
and the history behind a chart are built from) and web's (what answers when bars-api is slow: a hole left there would come
and go). Each says which it is (`start`), and the others start LATER and use the sessions read that day (R2,
`daily-holes/`), so all add the same bars; and a ticker bars-api's or the worker's list refused is left by the rest. Nothing is
written until those lists are the SAME DAY's: a missing one is not "nothing refused". bars-api, first, so writes on its
second try, once the worker's is there. Web looks only at the tickers bars-api's list names.
ALL OF A TICKER OR NONE: one hole refused, none of its holes is filled.

WHEN. Once a day, in the last SESSIONS sessions before today, inside WINDOWS: 05:00 to 08:45 ET, or 17:15 to 20:00 (clear
of the snapshot, the settle, the evening's packs and the re-heal's 04:30 pass); never while a base snapshot or packs are
being built, nor beside another repair. A first write belongs in the evening window: that night's packs then carry it.
COST: at most READS vendor reads a day for the two (about one a session of the window the first day, then a few), on the
settle's share of the budget.

WHO SEES IT WHEN. /api/bars at once (the edge keeps an answer 5 s); an open chart at its next poll (history_rev rose); the
history behind a daily chart after midnight ET (its URL names the last session); a device's copies at its next
answer (history_rev of D, W and M rose, `_moved`) or with the next night's packs; the browser's saved copies with their next daily update (`recent_fills`, barspack), or their first answer.

THE DAY BESIDE A HOLE is often one kept as it stood in mid-session (USO 2026-07-22: 132.60, 2.1 M shares; the vendor's
131.68 and 6.7 M): the last refresh before the hole. It has its own switch and its own list (`frozen_day`): replaced by
the vendor's row only where that row opens where ours does and holds all of ours inside it, on more volume, SETTLED_DAYS
or more after it, and where the hole itself was not refused. Days with no hole beside them are not looked at.

ONE SWITCH: BARS_DAILY_HOLES = "dry" (default: reads, counts, logs and lists; writes nothing) | "1" | "0".
BARS_DAILY_HOLES_ONLY = "XLP,EWY": only those; empty or unset = all.
BARS_DAILY_FROZEN = "dry" (default) | "1" | "0": the days beside a hole, where the one above runs at all.

BY HAND, on the pod (`python -m api.services.bars_daily_holes ...`):
  report               the last night's list: each ticker, what was (or would be) added, and what was refused
  undo ALL | SYM ...   take back everything it wrote, each row only while it is as written, and leave those tickers alone
"""
from __future__ import annotations

import gzip
import json
import logging
import os
import sys
import time
from array import array
from bisect import bisect_left
from datetime import datetime, timedelta, timezone
from typing import Callable, Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

SESSIONS = max(5, int(os.environ.get("BARS_DAILY_HOLES_SESSIONS", "200")))
READS = max(1, int(os.environ.get("BARS_DAILY_HOLES_READS", "260")))
NEIGHBOURS = 3
SAME = 0.0005                    # ...and the same price, to this much
FROZEN = "D*"                    # (daily_holes_log's name for a replaced day)
AGREE = 0.005                    # our close is the vendor's, to this much
BEGUN = "*"                      # (daily_holes_log's name for the beginning of a write)
NARROWER = 0.001                 # our day's range is the vendor's, to this much
SETTLED_DAYS = 4                 # the vendor's word on a session younger than this is asked for again
RETRY_DAYS = 7                   # a refused ticker is read again after this long
MARKET = 5000                    # a whole market's answer has at least this many tickers...
MARKET_SHARE = 0.9               # ...and this share of what the sessions around it have: a half day's, the other half
HALF_SHARE = 0.7                 # days', or, where fewer than five were read, this share of a full day's
BREAKER = 5
RETRY_S = 1800.0
ATTEMPTS = 6                     # a night's
#: minutes of the ET day: where a pass may run, and how much later than bars-api the others start
WINDOWS = ((5 * 60, 8 * 60 + 45), (17 * 60 + 15, 20 * 60))
LATER = {"bars-api": 0, "worker": 30, "web": 60}
#: whose refusals a server honours (web's own are nobody's: what members are served is bars-api's)
HEEDS = {"bars-api": ("worker",), "worker": ("bars-api",), "web": ("bars-api", "worker")}
#: which server this is, and "is a base snapshot being built here?" (`start`: the worker's module runs as __main__, so
#: neither can be found by looking for it)
_server: dict = {"name": "bars-api", "building": None}
_FILE, _LEFT_FILE = "bars_daily_holes.json", "bars_daily_holes_left.json"
_R2 = "daily-holes/"
_DDL = ("CREATE TABLE IF NOT EXISTS daily_holes_log (at_ms INTEGER NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
        "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v INTEGER, undone REAL, "
        "PRIMARY KEY (at_ms, ticker, tf, ts)) WITHOUT ROWID")
_status: dict = {"running": False, "ended": None}


def mode(name: str = "BARS_DAILY_HOLES") -> str:
    """"off" | "dry" | "on"."""
    v = os.environ.get(name, "dry").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "off" if v in ("0", "off", "false", "no") else "dry"


def only() -> set:
    return {s.strip().upper() for s in os.environ.get("BARS_DAILY_HOLES_ONLY", "").split(",") if s.strip()}


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


# ---- what is missing (the store alone) --------------------------------------------------------------------------

def calendar(now: datetime, n: Optional[int] = None) -> list:
    """The last `n` sessions before today (YYYYMMDD), oldest first."""
    from api.services import bars_fetch
    out, d = [], now.astimezone(_ET)
    while len(out) < (n or SESSIONS):
        d -= timedelta(days=1)
        if bars_fetch._is_trading_day_ymd(d):
            out.append(int(d.strftime("%Y%m%d")))
    return out[::-1]


def _held(sym: str, lo: int) -> list:
    from api.services import bars_sqlite
    return [int(r[0]) for r in bars_sqlite._conn().execute(
        "SELECT ts FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? ORDER BY ts", (sym, lo)).fetchall()]


def holes(held: Sequence[int], cal: Sequence[int]) -> list:
    """[(hole, before, after)]: each run of sessions missing between two stored ones, with up to NEIGHBOURS stored
    sessions on each side (nearest first)."""
    days = [d for d in held if bisect_left(cal, d) < len(cal) and cal[bisect_left(cal, d)] == d]
    out = []
    for i in range(1, len(days)):
        a, b = bisect_left(cal, days[i - 1]), bisect_left(cal, days[i])
        if b - a > 1:
            out.append((list(cal[a + 1:b]), days[max(0, i - NEIGHBOURS):i][::-1], days[i:i + NEIGHBOURS]))
    return out


def _lane():
    """One item of this job's work as a background-lane turn (`api/services/bg_lane.py`): on web it waits out the
    boot settle and keeps to the lane's duty share; elsewhere (bars-api, worker: the lane is never activated) and with
    `BARS_DAILY_HOLES_BG_LANE=0` it is a plain pass-through.

    ⚰️ WHY (lane Q, 2026-12-20): on web this loop started 300 s after boot outside the lane and took 64-87% of the
    leader's CPU from ~+300 s to ~+1000 s (cpu-probe: hot bars-daily-holes 67%, loop lag 811 ms), in the minutes
    members' tabs reconnect after a deploy."""
    from contextlib import nullcontext
    if os.environ.get("BARS_DAILY_HOLES_BG_LANE", "1").strip().lower() in ("0", "false", "no", "off"):
        return nullcontext()
    from api.services import bg_lane
    return bg_lane.turn("bars-daily-holes")


def find(cal: Sequence[int], lacks: dict, skip: Callable[[str], bool], pause: float = 0.002, of=None) -> dict:
    """{ticker: [(hole, before, after)]} of every stored daily (or only the tickers `of`), the sessions the vendor is
    known to lack left out."""
    from api.services import bars_sqlite
    from api.services.date_bar_keys import calendar_applies
    names, out = only(), {}
    none = {int(d): set(x["lacks"]) for d, x in lacks.items()}
    for sym in sorted(of) if of is not None else list(bars_sqlite.iter_tickers(bars_sqlite._conn())):
        if (names and sym not in names) or not calendar_applies(sym) or skip(sym):
            continue
        got = []
        with _lane():
            for hole, before, after in holes(_held(sym, cal[0]), cal):
                hole = [d for d in hole if sym not in none.get(d, ())]
                if hole:
                    got.append((hole, before, after))
        if got:
            out[sym] = got
        if pause:
            time.sleep(pause)
    return out


# ---- the vendor, proven -----------------------------------------------------------------------------------------

def shared_session(ymd: int, today: str) -> dict:
    """`read_session`, read from the vendor once a day for both servers: the first keeps it in R2 for the other. (An
    adjusted bar is the vendor's as of the day it was read: yesterday's copy is not used.)"""
    from api.services import data_sync
    key = f"{_R2}session-{ymd}.json.gz"
    try:
        kept = json.loads(gzip.decompress(data_sync.get_bytes(key) or b""))
        if kept["read"] == today and len(kept["bars"]) >= MARKET:
            return {s: tuple(b) for s, b in kept["bars"].items()}
    except Exception:  # noqa: BLE001 - none, another day's, or unreadable: the vendor's
        pass
    got = read_session(ymd)
    data_sync.put_bytes(key, gzip.compress(json.dumps({"read": today, "bars": got}).encode()), "application/gzip")
    return got


def read_session(ymd: int, take: bool = True) -> dict:
    """{ticker: (o, h, l, c, v)} of the whole market's adjusted daily bars of one session, or RAISES: not proven.
    `take` False: not paced by the settle's bucket (a request path's background read, `daily_tail_proof`)."""
    from api.services import bars_fetch as bf
    from api.services.bars_live_store import _settle_take
    from api.services.vendor_symbols import app_symbol
    bf._roles.leader_only("provider fetch")
    if take:
        _settle_take()
    client = bf._get_client()
    data = client._get(f"{bf._REST_BASE}/v2/aggs/grouped/locale/us/market/stocks/{_iso(ymd)}"
                       f"?adjusted=true&include_otc=true&apiKey={client._api_key}")
    rows = data.get("results") or []
    if data.get("status") != "OK" or data.get("adjusted") is not True or data.get("next_url") \
            or data.get("resultsCount") != len(rows) or len(rows) < MARKET:
        raise ValueError(f"{ymd}: not the whole market's answer ({len(rows)} rows)")
    out = {}
    noon = int(datetime(int(str(ymd)[:4]), int(str(ymd)[4:6]), int(str(ymd)[6:]), 12, tzinfo=timezone.utc).timestamp()) * 1000
    for r in rows:
        sym = app_symbol(r.get("T"))
        if sym is None:
            continue
        # ⛔ (2026-12-11, the first dry run: every session refused as "a bar of" the next day) the GROUPED answer stamps
        # its rows at the session's END (measured: past 00:00 UTC of the next day, i.e. 19:00 ET or later), unlike the
        # per-ticker daily bar, stamped at the day's start (`massive.agg_bar_session_date`), which `_massive_raw_to_iso`
        # reads in UTC. A grouped row's session is its stamp's NEW YORK date: the session's start, its close, its end
        # and 21:00 ET all fall on it. A row of any other session still refuses the whole answer.
        day = session_of_grouped_row(r)
        if day != _iso(ymd):
            raise ValueError(f"{ymd}: a bar of {day}")
        bar = bf._massive_raw_to_iso([{**r, "t": noon}], sym)          # dated by the session it was proven to be
        if len(bar) != 1:
            continue
        out[sym] = tuple(bar[0][k] for k in "ohlcv")
    return out


def session_of_grouped_row(r: dict) -> Optional[str]:
    """The New York date (YYYY-MM-DD) of a grouped-daily row's stamp `t` (unix ms), or None when it has none."""
    try:
        return datetime.fromtimestamp(int(r["t"]) / 1000, _ET).date().isoformat()
    except (KeyError, TypeError, ValueError, OSError, OverflowError):
        return None


# ---- one ticker -------------------------------------------------------------------------------------------------

def _rows(sym: str, days: Sequence[int]) -> dict:
    """{YYYYMMDD: the stored (o, h, l, c, v)} of `days`."""
    from api.services import bars_sqlite
    return {int(r[0]): tuple(r[1:6]) for r in bars_sqlite._conn().execute(
        f"SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf='D' AND ts IN ({','.join('?' * len(days))})",
        (sym, *days)).fetchall()}


class Market:
    """What the pass keeps of the sessions it read, for the tickers of `missing` ({session: {tickers lacking it}}): the
    bars of the missing ones, and every ticker's low, high and close (some MB: 24 bytes a ticker a session)."""

    def __init__(self, missing: dict):
        self.missing = missing
        self._ix = {s: i for i, s in enumerate(sorted({s for xs in missing.values() for s in xs}))}
        self._bars, self._day, self._n = {}, {}, {}

    def keep(self, ymd: int, market: dict) -> None:
        days = array("d", bytes(24 * len(self._ix)))
        for s, i in self._ix.items():
            if s in market:
                _o, h, l, c, _v = market[s]
                days[3 * i:3 * i + 3] = array("d", (l, h, c))
        self._day[ymd] = days
        self._n[ymd] = len(market)
        self._bars[ymd] = {s: market[s] for s in self.missing.get(ymd, ()) if s in market}

    def drop_short(self, usual: int) -> tuple[int, int]:
        """Forget the sessions whose answer holds under MARKET_SHARE of the usual count: the median of those read, or
        `usual` (the last pass's) where fewer than five were. Half days are judged apart (HALF_SHARE). (how many, the
        count to keep for the next pass)."""
        from api.services import bars_fetch
        half = {d for d in self._n if bars_fetch._session_close_minutes(d) < 16 * 60}

        def median(days):
            n = sorted(self._n[d] for d in days)
            return n[len(n) // 2] if n else 0
        full = set(self._n) - half
        mid = median(full) if len(full) >= 5 else usual or median(full)
        least = dict.fromkeys(full, MARKET_SHARE * mid)
        least.update(dict.fromkeys(half, MARKET_SHARE * median(half) if len(half) >= 5 else HALF_SHARE * mid))
        short = [d for d, k in self._n.items() if k < least[d]]
        for d in short:
            del self._day[d], self._bars[d], self._n[d]
        return len(short), mid

    def read(self, ymd: int) -> bool:
        return ymd in self._day

    def bar(self, ymd: int, sym: str) -> Optional[tuple]:
        return self._bars[ymd].get(sym)

    def day(self, ymd: int, sym: str) -> tuple:
        """(low, high, close); zeros: the vendor has none."""
        i = 3 * self._ix[sym]
        return tuple(self._day[ymd][i:i + 3])


def judge(sym: str, runs: list, market: Market) -> tuple:
    """({YYYYMMDD: bar to add}, {YYYYMMDD the vendor lacks}, [why a hole was refused], {YYYYMMDD: (ours, the vendor's) close
    of an unfinished neighbour: another close, or a narrower range}). A hole with a session (or a neighbour) that was not read is left for another night, and
    nothing is said of it."""
    from api.services import bars_rebuild
    add, none, refused, unfinished = {}, set(), [], {}
    if bars_rebuild.active(sym):
        return add, none, ["its daily is served rebuilt, not as stored"], unfinished
    for hole, before, after in runs:
        if not all(market.read(d) for d in (*hole, *before, *after)):
            continue
        got = {d: market.bar(d, sym) for d in hole}
        none.update(d for d, b in got.items() if b is None)
        got = {d: b for d, b in got.items() if b is not None and b[4] > 0}
        if not got:
            continue
        ours = _rows(sym, [*before, *after])
        why, apart = None, {}
        for side, days in (("before", before), ("after", after)):
            near = [(d, float(ours[d][3]), *market.day(d, sym)) for d in days if d in ours and market.day(d, sym)[2]]
            off = [x for x in near if abs(x[1] / x[4] - 1.0) > AGREE]
            part = [x for x in near if x in off or float(ours[x[0]][1]) < x[3] * (1 - NARROWER)
                    or float(ours[x[0]][2]) > x[2] * (1 + NARROWER)]
            out = [x for x in near if not x[2] * (1 - AGREE) <= x[1] <= x[3] * (1 + AGREE)]
            if not near:
                why = f"the vendor has no bar {side} it"
            elif out or len(off) == len(near):
                x = (out or off)[0]
                why = f"{_iso(x[0])} {side} it closed at {x[1]:g} here and {x[4]:g} at the vendor"
            if why:
                break
            apart.update({x[0]: (x[1], x[4]) for x in part})
        if why:
            refused.append(f"{_iso(hole[0])} to {_iso(hole[-1])}: {why}")
        else:
            add.update(got)
            unfinished.update(apart)
    return add, none, refused, unfinished


def frozen_day(ours: tuple, theirs: tuple) -> Optional[bool]:
    """Is our (o, h, l, c, v) the vendor's day as it stood in mid-session? False: it is the vendor's, whole. None: neither,
    and nothing is said of it."""
    o, h, l, c, v = (float(x or 0) for x in ours)
    o2, h2, l2, c2, v2 = (float(x or 0) for x in theirs)
    if min(o, h, l, c, o2, h2, l2, c2) <= 0:
        return None
    if all(abs(a / b - 1.0) <= SAME for a, b in ((o, o2), (h, h2), (l, l2), (c, c2))) and abs(v - v2) <= 0.02 * v2:
        return False
    return True if abs(o / o2 - 1.0) <= AGREE and h <= h2 * (1 + SAME) and l >= l2 * (1 - SAME) and v < v2 else None


def beside(found: dict, cal: Sequence[int]) -> dict:
    """{ticker: {the stored sessions right beside a hole}}: the holes found tonight, and the ones this job filled."""
    from api.services import bars_sqlite
    out = {s: {d for _h, b, a in runs for d in (b[0], a[0])} for s, runs in found.items()}
    try:
        rows = bars_sqlite._conn().execute("SELECT ticker, ts FROM daily_holes_log WHERE tf='D' AND undone IS NULL").fetchall()
    except Exception:  # noqa: BLE001 - no table: it never wrote
        rows = []
    filled: dict = {}
    for s, d in rows:
        filled.setdefault(s, set()).add(int(d))
    for s, days in filled.items():
        held = _held(s, cal[0])
        for i, d in enumerate(held):
            if d not in days and ((i and held[i - 1] in days) or (i + 1 < len(held) and held[i + 1] in days)):
                out.setdefault(s, set()).add(d)
    return out


def _thaw(sym: str, at_ms: int, days: dict) -> int:
    """Replace `days` ({YYYYMMDD: (our row, the vendor's)}): their weeks and months first (as `_write`), then the days, by
    compare-and-set, logged (`bars_fetch._wm_write`, the one such write of a dated row). How many days."""
    from api.services import bars_fetch as bf
    if _rows(sym, sorted(days)) != {d: x[0] for d, x in days.items()}:
        return 0                                         # no longer as they were judged
    _write_periods(sym, at_ms, period_plan(sym, {d: x[1] for d, x in days.items()}, over=True))
    _db(lambda c: c.executemany("INSERT OR REPLACE INTO daily_holes_log VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
                                [(at_ms, sym, FROZEN, d, *days[d][1]) for d in days]))             # named for `undo`
    n = bf._wm_write(sym, "D", [dict(zip("ohlcv", days[d][1]), t=_iso(d)) for d in sorted(days)],
                     [(d, *days[d][0]) for d in sorted(days)], at_ms)
    _moved(sym, _oldest(days))
    return n


def period_plan(sym: str, add: dict, leave: Sequence[int] = (), over: bool = False) -> dict:
    """{tf: ([periods to add], [(period, the stored row it replaces)])}: W and M of the filled sessions, from the daily
    WITH them (`over`: in place of the stored ones). Never the period in progress, nor one before the stored series
    begins, nor one holding a day of `leave`. READ-ONLY."""
    from api.services import bars_corrections, bars_fetch as bf
    # (review of #4712) the W / M rewritten from it are written back: the daily AS STORED, never a ledger correction
    # the store's read door would lay over it (it would be baked into those rows)
    with bars_corrections.raw_reads():
        rows = {int(r[0]): tuple(r) for r in bf.read_newest(sym, "D", 60000) or []}
    for d, b in add.items():
        rows[d] = (d, *b) if over or d not in rows else rows[d]
    served = bf._fmt_sqlite_bars([rows[k] for k in sorted(rows)], "D", sym)
    out = {}
    for tf, resample in (("W", bf._resample_weekly_iso), ("M", bf._resample_monthly_iso)):
        with bars_corrections.raw_reads():
            held = {int(r[0]): tuple(r) for r in bf.read_newest(sym, tf, 60000) or []}
        if not held or not served:
            continue
        keys = {bf._wm_key_of(tf, d) for d in add} - {bf._wm_key_of(tf, d) for d in leave}
        last = bf._wm_key_of(tf, int(served[-1]["t"].replace("-", "")))
        left = bf._wm_reverted_keys(sym, tf)
        new, changed = [], []
        for p in resample(served, sym):
            k = int(p["t"].replace("-", ""))
            if k not in keys or not min(held) < k < last or k in left:
                continue
            if k not in held:
                new.append(p)
            elif bf._wm_differs(held[k], p):
                changed.append((p, held[k]))
        if new or changed:
            out[tf] = (new, changed)
    return out


def _db(fn) -> None:
    """One transaction on this job's own log."""
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        try:
            c.execute(_DDL)
            fn(c)
            c.commit()
            bars_sqlite._committed(c)
        except BaseException:                            # an open transaction would hold the store's write lock
            c.rollback()
            bars_sqlite._rolled_back(c)
            raise


def _moved(sym: str, oldest: int) -> None:
    """Raise `history_rev` of the ticker's D, W and M, the ones it holds, whichever of them a write or an undo changed: a
    device keeps a copy of all three until an answer carries a newer one. It only ever rises."""
    from api.services import bars_sqlite
    bars_sqlite.bump_history_once({"hist": {(sym, tf): oldest for tf in ("D", "W", "M")
                                            if bars_sqlite.get_last_ts(sym, tf) is not None}})


def _write(sym: str, at_ms: int, add: dict, leave: Sequence[int] = ()) -> dict:
    """The weeks and months of what is to be added, then the days (logged first; a bar that landed meanwhile wins).
    {tf: rows}."""
    # first: cut short, `undo` still finds what weeks and months this rewrote
    _db(lambda c: c.execute("INSERT OR REPLACE INTO daily_holes_log VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)",
                            (at_ms, sym, BEGUN, min(add))))
    out = dict(_write_periods(sym, at_ms, period_plan(sym, add, leave)), D=len(add))
    _add(sym, at_ms, "D", [dict(zip("ohlcv", add[d]), t=_iso(d)) for d in sorted(add)])
    _moved(sym, _oldest(add))
    return out


def _add(sym: str, at_ms: int, tf: str, bars: list) -> None:
    """Log, then add (a bar that landed meanwhile wins). Logged AS STORED (`bars_sqlite.stored_image`, the grain): `undo`
    removes a row only while it equals the log."""
    from api.services import bars_sqlite
    _db(lambda c: c.executemany("INSERT OR REPLACE INTO daily_holes_log VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
                                [(at_ms, sym, tf, int(b["t"].replace("-", "")), *bars_sqlite.stored_image(b))
                                 for b in bars]))
    bars_sqlite.put_bars(sym, tf, bars, date_tf=True, on_conflict="ignore")


def _write_periods(sym: str, at_ms: int, plan: dict) -> dict:
    """What `period_plan` found, written. {tf: rows}."""
    from api.services import bars_fetch as bf
    for tf, (new, over) in plan.items():
        if new:
            _add(sym, at_ms, tf, new)
        if over:
            bf._wm_write(sym, tf, [p for p, _r in over], [r for _p, r in over], at_ms)
    return {tf: len(new) + len(over) for tf, (new, over) in plan.items()}


def _oldest(days) -> int:
    """The first day of the month of the oldest of `days`: nothing of D, W or M before it changed."""
    return min(days) // 100 * 100 + 1


def recent_fills(days: int = 30) -> dict:
    """{ticker: 'YYYY-MM-DD', the first session added to its daily in the last `days`}: what a saved copy of it may lack."""
    from api.services import bars_sqlite
    try:
        return {s: _iso(d) for s, d in bars_sqlite._conn().execute(
            "SELECT ticker, MIN(ts) FROM daily_holes_log WHERE tf IN ('D', 'D*') AND undone IS NULL AND at_ms>=? GROUP BY ticker",
            (int((time.time() - days * 86400) * 1000),)).fetchall()}
    except Exception:  # noqa: BLE001 - no table: it never wrote
        return {}


def undo(syms: Sequence[str] = ()) -> dict:
    """Leave the tickers (of `syms`, or all) alone from now on, a pass under way included, and take back what it wrote of
    them, each row only while it is still as written. {removed, kept, periods restored, tickers}."""
    from api.services import bars_fetch as bf, bars_sqlite
    want = {s.upper() for s in syms}
    by, runs, oldest = {}, set(), {}
    try:
        logged = bars_sqlite._conn().execute("SELECT at_ms, ticker, tf, ts, o, h, l, c, v FROM daily_holes_log WHERE undone IS "
                                             "NULL ORDER BY at_ms DESC").fetchall()
    except Exception:  # noqa: BLE001 - no table: it never wrote
        logged = []
    for at_ms, sym, tf, *r in logged:
        if not want or sym in want:
            runs.add((int(at_ms), sym))
            oldest[sym] = min(oldest.get(sym, 99999999), int(r[0]))
            if tf not in (BEGUN, FROZEN):
                by.setdefault((sym, tf), {})[int(r[0])] = tuple(r)
    out = {"removed": 0, "kept": 0, "restored": 0, "tickers": sorted({s for _a, s in runs})}
    _save(sorted({*_left(), *out["tickers"], *want}), _LEFT_FILE)            # first: a pass asks before each write
    for at_ms, sym in sorted(runs, reverse=True):
        for tf in ("D", "W", "M"):                       # (D: the frozen days)
            out["restored"] += bf.wm_undo(sym, tf, at_ms)["restored"]
        _db(lambda c, k=(time.time(), at_ms, sym, BEGUN, FROZEN): c.execute(
            "UPDATE daily_holes_log SET undone=? WHERE at_ms=? AND ticker=? AND tf IN (?, ?)", k))
    for (sym, tf), rows in sorted(by.items()):
        gone = bars_sqlite.delete_rows_if_unchanged(sym, tf, rows, before_commit=lambda c, keys, _s=sym, _t=tf: c.executemany(
            "UPDATE daily_holes_log SET undone=? WHERE ticker=? AND tf=? AND ts=?", [(time.time(), _s, _t, k) for k in keys]))
        out["removed"] += len(gone)
        out["kept"] += len(rows) - len(gone)
    for sym, d in sorted(oldest.items()):
        _moved(sym, _oldest([d]))
    _save(sorted({*_left(), *out["tickers"], *want}), _LEFT_FILE)
    return out


# ---- the servers' lists ------------------------------------------------------------------------------------

def _lists(today: str) -> tuple[dict, list]:
    """({server: its list}, [the servers whose list is missing, unreadable or another day's]), of the ones heeded here."""
    from api.services import data_sync
    got, missing = {}, []
    for name in HEEDS[_server["name"]]:
        try:
            x = json.loads(data_sync.get_bytes(f"{_R2}list-{name}.json") or b"")
            if x["day"] != today:
                raise ValueError(x["day"])
            got[name] = {"refused": set(x["refused"]), "added": set(x["added"])}
        except Exception:  # noqa: BLE001 - not there yet
            missing.append(name)
    return got, missing


def _publish(today: str, how: str, tickers: dict) -> None:
    from api.services import data_sync
    data_sync.put_bytes(f"{_R2}list-{_server['name']}.json", json.dumps({
        "day": today, "mode": how, "refused": sorted(s for s, t in tickers.items() if t.get("refused")),
        "added": {s: len(t["add"]) for s, t in sorted(tickers.items()) if t.get("add")}}).encode(), "application/json")


# ---- the night -------------------------------------------------------------------------------------------------

def _path(name: str = _FILE) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _load() -> dict:
    """{"night", "done", "attempts", "last_at", "sessions": {YYYYMMDD: {"lacks": [...]}}, "tickers": {SYM: {...}}, "market": n}"""
    try:
        with open(_path(), encoding="utf-8") as f:
            st = json.load(f)
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def _left() -> set:
    """The tickers an undo left alone (a file of its own: an undo writes it, a pass only reads it)."""
    try:
        with open(_path(_LEFT_FILE), encoding="utf-8") as f:
            return set(json.load(f))
    except (OSError, ValueError):
        return set()


def _save(st, name: str = _FILE) -> None:
    path = _path(name)
    try:
        with open(path + ".tmp", "w", encoding="utf-8") as f:
            json.dump(st, f)
        os.replace(path + ".tmp", path)
    except OSError as e:
        _log.warning("[daily-holes] the record could not be saved: %s", type(e).__name__)


def _building() -> bool:
    """A base snapshot (the worker's: `start`) or the device packs are being built here, or a base is being folded in."""
    if _server["building"] is not None and _server["building"]():
        return True
    ds = sys.modules.get("api.services.data_sync")
    if ds is not None and ds.folding():
        return True
    ff = sys.modules.get("api.services.ffseed")
    return ff is not None and ff._building.is_set()


def quiet(now: datetime) -> bool:
    from api.services import bars_live_store as bls, bars_night_fill, bars_vendor_check, split_auto
    d = now.astimezone(_ET)
    if not any(a + LATER[_server["name"]] <= d.hour * 60 + d.minute < b for a, b in WINDOWS):
        return False
    return not (_building() or bls._reheal_busy() or bls._reheal.get("running") or split_auto._status.get("running")
                or bars_night_fill._state.get("running") or bars_vendor_check._state.get("running"))


def _key(now: datetime) -> list:
    return [now.astimezone(_ET).date().isoformat(), mode(), mode("BARS_DAILY_FROZEN"), sorted(only())]


def due(now: datetime) -> bool:
    if mode() == "off" or not quiet(now):
        return False
    st = _load()
    key = _key(now)
    return st.get("night") != key or not (st.get("done") or st.get("attempts", 0) >= ATTEMPTS
                                          or time.time() - float(st.get("last_at") or 0) < RETRY_S)


def _frozen(sym: str, days: Sequence[int], market: Market, whole: dict, how: str, at_ms: int) -> Optional[dict]:
    """The days of `days` (beside a hole) kept in mid-session: listed, and replaced where `how` is "on". None: none. One
    that is the vendor's already goes to `whole` and is not asked about again."""
    ours = _rows(sym, days) if days else {}
    theirs = {d: market.bar(d, sym) for d in ours}
    found = {}
    for d, row in ours.items():
        x = frozen_day(row, theirs[d]) if theirs[d] else None
        if x is False:
            whole.setdefault(sym, []).append(d)
        elif x:
            found[d] = (row, theirs[d])
    if not found:
        return None
    t = {"mode": how, "days": [[_iso(d), list(found[d][0]), list(found[d][1])] for d in sorted(found)],
         "periods": {tf: [[p["t"], None, [p[k] for k in "ohlcv"]] for p in new]
                     + [[p["t"], list(r[1:6]), [p[k] for k in "ohlcv"]] for p, r in over]
                     for tf, (new, over) in period_plan(sym, {d: x[1] for d, x in found.items()}, over=True).items()}}
    if how == "on" and sym not in _left():
        t["wrote"] = _thaw(sym, at_ms, found)
    _log.info("[daily-frozen] %s", _frozen_line(sym, t))
    return t


def _frozen_line(sym: str, t: dict) -> str:
    return f"{sym} {'replaced' if t.get('wrote') else 'to replace'}: " + ", ".join(
        f"{d} {a[3]:g} / {a[4]:.0f} sh (vendor {b[3]:g} / {b[4]:.0f})" for d, a, b in t["days"]) + "".join(
        f" | {tf}: {len(p)} remade" for tf, p in t["periods"].items())


def run(now: Optional[datetime] = None, *, read=None, clock=None, pause: float = 0.002) -> dict:
    """One night's pass (or the rest of it)."""
    clock = clock or (lambda: datetime.now(_ET))
    now = now or clock()
    today = now.astimezone(_ET).date()
    how = mode()
    read = read or (lambda d: shared_session(d, today.isoformat()))
    st = _load()
    key = _key(now)
    st.update(night=key, done=False, last_at=time.time(), attempts=st.get("attempts", 0) + 1 if st.get("night") == key else 1)
    _save(st)
    _status.update(running=True, ended=None)
    cal = calendar(now)
    asked = st["sessions"] = {d: x for d, x in (st.get("sessions") or {}).items() if int(d) >= cal[0]}
    left, known = _left(), st.setdefault("tickers", {})
    cut = (today - timedelta(days=RETRY_DAYS)).isoformat()
    again = {s for s, t in known.items() if t.get("refused") and t["mode"] == how and t["day"] > cut}
    lists, wait = _lists(today.isoformat())
    there = {s for x in lists.values() for s in x["refused"]}
    if _server["name"] == "web":                         # what bars-api mends, and no more: nothing before it has
        mends = lists.get("bars-api", {}).get("added", set())
        found = find(cal, asked, lambda s: s in left or s in again, pause, mends) if mends else {}
    else:
        found = find(cal, asked, lambda s: s in left or s in again, pause)
    # the sessions to read: the holes', newest first, and those of the neighbours they are judged by
    need = sorted({d for runs in found.values() for hole, b, a in runs for d in (*hole, *b, *a)}, reverse=True)
    missing: dict = {}
    for s, runs in found.items():
        for hole, _b, _a in runs:
            for d in hole:
                missing.setdefault(d, set()).add(s)
    thaw = mode("BARS_DAILY_FROZEN")
    whole = st["whole"] = {s: ds for s, ds in (st.get("whole") or {}).items() if max(ds) >= cal[0]}
    cold = {}                                            # the days beside a hole, not yet known to be the vendor's
    if thaw != "off":
        cold = {s: {d for d in ds if cal[0] <= d and d not in whole.get(s, ())}
                for s, ds in beside(found, cal).items() if s not in _left()}
        for s, ds in cold.items():
            for d in ds:
                missing.setdefault(d, set()).add(s)
        need = sorted({*need, *(d for ds in cold.values() for d in ds)}, reverse=True)
    market, ended, errors, reads = Market(missing), "done", 0, 0
    for d in need:
        if reads >= READS:
            ended = "read cap"
            break
        if not quiet(clock()):
            ended = "out of time"
            break
        reads += 1
        try:
            market.keep(d, read(d))
        except Exception as e:  # noqa: BLE001 - not proven: nothing is concluded of that session tonight
            from api.services.log_redaction import redact
            _log.warning("[daily-holes] %s", redact(str(e)))
            errors += 1
            ended = "reads failed"
            if errors >= BREAKER:
                break
    short, usual = market.drop_short(int(st.get("market") or 0))
    if usual:
        st["market"] = usual
    if short:
        ended = "reads failed"
        _log.warning("[daily-holes] %d sessions answered with under %d%% of the usual tickers: not read", short,
                     100 * MARKET_SHARE)
    old = int((today - timedelta(days=SETTLED_DAYS)).strftime("%Y%m%d"))
    at_ms, n = int(time.time() * 1000), {"tickers": 0, "sessions": 0, "refused": 0, "failed": 0, "untraded": 0, "frozen": 0}
    for sym in sorted(found):
        if not quiet(clock()):
            ended = "out of time"
            break
        try:
            add, none, refused, unfinished = judge(sym, found[sym], market)
            if refused:
                add, unfinished = {}, {}                 # all of a ticker or none of it
            n["untraded"] += len(none)
            for d in none:
                if d <= old:
                    asked.setdefault(str(d), {"lacks": []})["lacks"].append(sym)
            if add and sym in there:
                known[sym] = {"day": today.isoformat(), "mode": how, "add": [], "refused": [], "waits": "the other server's"}
                _log.info("[daily-holes] %s REFUSED by the other server's store: left", sym)
                n["refused"] += 1
                continue
            if not (add or refused):
                continue
            t = {"day": today.isoformat(), "mode": how, "add": [], "refused": refused}
            if unfinished:
                t["unfinished"] = [[_iso(d), *unfinished[d]] for d in sorted(unfinished)]
            if add:
                t["add"] = [[_iso(d), *add[d]] for d in sorted(add)]
                t["periods"] = {tf: {"new": [p["t"] for p in new],
                                     "over": [[p["t"], list(r[1:6]), [p[k] for k in "ohlcv"]] for p, r in over]}
                                for tf, (new, over) in period_plan(sym, add, unfinished).items()}
                if how == "on" and not wait and sym not in _left():      # (an undo while this pass runs)
                    t["wrote"] = _write(sym, at_ms, add, unfinished)
                    t["at_ms"] = at_ms
                n["tickers"] += 1
                n["sessions"] += len(add)
            n["refused"] += bool(t["refused"])
            known[sym] = t
            _log.info("[daily-holes] %s", line(sym, t))
        except Exception as e:  # noqa: BLE001 - one ticker never ends the night
            n["failed"] += 1
            ended = "some failed" if ended == "done" else ended
            _log.warning("[daily-holes] %s: %s", sym, type(e).__name__)
    st["frozen"] = {}
    for sym in sorted(cold):
        if not quiet(clock()):
            ended = "out of time"
            break
        if known.get(sym, {}).get("refused") or known.get(sym, {}).get("waits"):
            continue                                     # its hole was refused: so is the day beside it
        try:
            t = _frozen(sym, sorted(d for d in cold[sym] if d <= old and market.read(d)), market, whole,
                        "dry" if wait and thaw == "on" else thaw, at_ms + 1)       # (its own undo step)
            if t:
                st["frozen"][sym] = t
                n["frozen"] += len(t["days"])
        except Exception as e:  # noqa: BLE001
            n["failed"] += 1
            ended = "some failed" if ended == "done" else ended
            _log.warning("[daily-frozen] %s: %s", sym, type(e).__name__)
    if wait and how == "on" and ended in ("done", "read cap"):
        ended = f"waiting for the list of {' and '.join(wait)}"
    st["tickers"] = {s: t for s, t in known.items() if t["mode"] == how and (t["day"] > cut or t.get("wrote"))}
    st["done"] = ended in ("done", "read cap")
    _save(st)
    _publish(today.isoformat(), how, st["tickers"])
    _status.update(running=False, ended=ended, reads=reads, found=len(found), **n)
    _log.warning("[daily-holes] %s %s: %d tickers with a hole in the last %d sessions; %d sessions %s in %d tickers, %d "
                 "tickers refused; %d the vendor has none of either; %d frozen days beside a hole (%s); %d reads%s", today, how, len(found), len(cal), n["sessions"],
                 "added" if how == "on" else "to add", n["tickers"], n["refused"], n["untraded"], n["frozen"],
                 thaw, reads,
                 "" if ended == "done" else f" ({ended})")
    return dict(n, ended=ended, reads=reads, found=len(found))


def line(sym: str, t: dict) -> str:
    parts = []
    if t.get("add"):
        a = t["add"]
        parts.append(f"{'added' if t.get('wrote') else 'to add'}: {len(a)} days, {a[0][0]} ({a[0][4]:g}) to {a[-1][0]} "
                     f"({a[-1][4]:g})")
    for tf, p in (t.get("periods") or {}).items():
        parts.append(f"{tf}: {len(p['new'])} added, {len(p['over'])} remade")
    if t.get("unfinished"):
        parts.append("unfinished: " + ", ".join(f"{d} {a:g} (vendor {b:g})" for d, a, b in t["unfinished"]))
    if t.get("waits"):
        parts.append("REFUSED by the other server's store")
    return f"{sym} " + " | ".join([*parts, *(f"REFUSED {x}" for x in t.get("refused") or ())])


def status() -> dict:
    return dict(_status, mode=mode(), only=sorted(only()), server=_server["name"])


def wanted(job, environ=None) -> bool:
    """Whether the loop runs `job` (`bars_daily_phantom` | `bars_daily_settle`: a module with ENV and mode()) on this
    server. On web a REPORT-ONLY pass runs only when its switch asks for it by name (`dry`), not by default.

    WHY (2026-12-24): web answers no chart from its own store (bars-api does), and nobody reads web's report; the pass
    took 42-53% of a core for about 24 minutes after every release inside its morning window, starting again from
    nothing at the next one. It is ONE turn of the background lane, so every other sweep waited behind it, and so did
    the perf beacon's housekeeping thread, which the shutdown then waited 2 s for on the event loop (11:29:40Z and
    11:43:31Z, 1.8 and 1.7 s). A pass that writes (`1`, `flat`, `undo`) runs on web as anywhere."""
    env = os.environ if environ is None else environ
    return _server["name"] != "web" or job.mode() != "dry" or bool((env.get(job.ENV) or "").strip())


def start(server: str = "bars-api", building: Optional[Callable[[], object]] = None) -> None:
    """The loop, on the process that writes this store: `server` is "bars-api", "worker" or "web"; `building()` is true
    while a base snapshot is being built here (the worker's). A follower never runs it."""
    from api.services import bars_api_roles, bars_cpu_pin
    LATER[server], HEEDS[server]                         # (a name it knows)
    _server.update(name=server, building=building)
    if bars_api_roles.role() == "follower":
        return

    def _loop():
        time.sleep(300)                                  # after the boot
        while True:
            try:
                now = datetime.now(_ET)
                if due(now):
                    run(now)
                # (2026-12-11) late-reported volume, by the same shared read (bars_late_volume; off: nothing)
                from api.services import bars_late_volume
                bars_late_volume.tick(now)
                # (2026-12-20) stored daily bars of sessions the vendor has none of (bars_daily_phantom; dry by default)
                from api.services import bars_daily_phantom
                if wanted(bars_daily_phantom):
                    with _lane():
                        bars_daily_phantom.tick(now)
                # (2026-12-20) every stored daily row of the last sessions settled to the vendor's grouped bar, so
                # every tier holds the same daily (bars_daily_settle; dry by default)
                from api.services import bars_daily_settle
                if wanted(bars_daily_settle):
                    with _lane():
                        bars_daily_settle.tick(now)
            except Exception as e:  # noqa: BLE001
                _status.update(running=False)
                _log.warning("[daily-holes] loop error: %s", type(e).__name__)
            time.sleep(60)
    bars_cpu_pin.background_thread(_loop, "bars-daily-holes").start()


def _cli(argv: Sequence[str]) -> int:
    cmd, syms = (argv[0], list(argv[1:])) if argv else ("", [])
    if cmd == "report":
        st = _load()
        print(st.get("night"), "done" if st.get("done") else "not done")
        print("\n".join(line(s, t) for s, t in sorted((st.get("tickers") or {}).items())))
        print("\n".join(["days beside a hole:"] + [_frozen_line(s, t) for s, t in sorted((st.get("frozen") or {}).items())]))
    elif cmd == "undo" and syms:
        print(json.dumps(undo(() if syms == ["ALL"] else syms), indent=1))
    else:
        print((__doc__ or "").split("BY HAND", 1)[-1])
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(_cli(sys.argv[1:]))
