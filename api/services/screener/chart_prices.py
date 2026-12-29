"""The prices of the chart's server, where this pod's store holds others (2026-12-29).

The website's `bars.db` is one of three copies of the stored daily history. bars-api, which answers for the chart, has the
rebuilt histories in place (`bars_rebuild`); ours holds the old prices of some stocks on another scale: a spin-off taken as
a split, an old receipt ratio, a split since. On a day in 2007 at least 64 of 1,375 stocks stood at another price than on
their chart, in 2012 48 of 1,634, in 2020 20 of 2,500. InterContinental Hotels stood at $1,421 in 2012 for $35.80, and a
past-day scan said that Cresud had risen 22,930% since. The all-time high came from the same rows, and from no more than
the newest 5,000: of 116 such stocks 38 stood more than 2 points from the chart's distance to it, of 150 others 4.

Each night web's jobs process asks the chart's server for whole daily series (`tonight` says whose), sets each beside the
stored closes, and keeps in one file the days that differ and the highest price. Two readers:

  * `over`: a past day's closes (`asof_scan._closes`: the price shown, the returns, a market value's share count);
  * `high`: today's distance from the all-time high (`technicals.ath_fields`).

⛔ Nothing is written to bars.db. A kept close stands in for the stored one it was compared with and for no other: once
the store holds another close for that day (a repair, a split), the store is right. A day the store does not hold stays
empty: of 12,000 past-day rows looked at none was.
"""
from __future__ import annotations

import gzip
import json
import logging
import math
import os
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Callable, NamedTuple, Optional
from zoneinfo import ZoneInfo

import numpy as np

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
JOB = "screener_chart_prices"
FILE = "screener_chart_prices.npz"
#: After the night's splits (`split_read_scale`, from 01:00) and before the Screener is built (03:00), New York time.
NIGHT = ((1, 30), (2, 55))
#: Until the first pass is through, the evening before will do: the market is closed and its last day stored.
EVENING = (20, 30)
#: Of the stocks that did not differ, how many are asked again a night: each comes round in nine or ten.
PART = 1200
#: A close this far from the chart's is another one, and two within SAME are one.
OFF, SAME = 0.005, 1e-6
#: The highs of the last days are the build's own bars, which it reads after this.
OWN_DAYS = 7
#: Every web process holds the file: with more days than this (60 MB) something else is wrong, and it is not written.
MOST_DAYS = 3_000_000
LOOK_S, RETRY_S, PAUSE_S, TIMEOUT_S, BREAKER, SAVE_EVERY = 120.0, 1800.0, 0.05, 20.0, 10, 500
#: The whole daily chart, behind every member's request (`warm=1`); `_ask` adds the day.
ASKED = "tf=D&bars=20000&warm=1"


class Kept(NamedTuple):
    """One stock as the chart had it on the night of `asked`: its highest price up to the session `upto` and the close of
    that session, and the sessions on which the store `held` another close than the chart's."""
    asked: int
    high: float = math.nan
    upto: int = 0
    last: float = math.nan
    day: np.ndarray = np.empty(0, dtype=np.int32)
    held: np.ndarray = np.empty(0)
    close: np.ndarray = np.empty(0)


# ── the file ────────────────────────────────────────────────────────────────────

def _path() -> Path:
    return Path(os.environ.get("DATA_DIR", "/data")) / FILE


def _save(kept: dict, night: int) -> None:
    names = sorted(kept)
    rows = [kept[t] for t in names]
    at = np.cumsum([0, *(len(r.day) for r in rows)])
    if at[-1] > MOST_DAYS:
        raise ValueError(f"{at[-1]:,} days differ from the chart's")
    path = _path()
    tmp = path.with_suffix(".tmp")
    with open(tmp, "wb") as f:
        np.savez(f, night=np.int32(night), ticker=np.array(names, dtype=str),
                 asked=np.array([r.asked for r in rows], dtype=np.int32), high=np.array([r.high for r in rows], dtype=float),
                 upto=np.array([r.upto for r in rows], dtype=np.int32), last=np.array([r.last for r in rows], dtype=float),
                 at=at, day=np.concatenate([Kept(0).day, *(r.day for r in rows)]),
                 held=np.concatenate([Kept(0).held, *(r.held for r in rows)]),
                 close=np.concatenate([Kept(0).close, *(r.close for r in rows)]))
    os.replace(tmp, path)
    _file["stamp"] = None      # (two files of one size within a tick of the clock look the same)


_file: dict = {"next": 0.0, "stamp": None, "got": None}


def _read(now: bool = False) -> Optional[dict]:
    """The file as last written (looked at once in LOOK_S), its arrays by name and `place` = {ticker: its row}. None:
    nothing kept. One that cannot be read leaves what was read before."""
    if not now and time.monotonic() < _file["next"]:
        return _file["got"]
    _file["next"] = time.monotonic() + LOOK_S
    path = _path()
    try:
        st = path.stat()
    except OSError:
        _file.update(stamp=None, got=None)
        return None
    stamp = (str(path), st.st_mtime_ns, st.st_size)
    if stamp != _file["stamp"]:
        try:
            with np.load(path, allow_pickle=False) as z:
                got = {k: z[k] for k in z.files}
            got["place"] = {t: i for i, t in enumerate(got["ticker"].tolist())}
            _file.update(stamp=stamp, got=got)
        except Exception as e:  # noqa: BLE001 - the store's own prices still read
            log.warning("[chart-prices] the file could not be read: %s: %s", type(e).__name__, e)
    return _file["got"]


def _kept() -> tuple:
    """({TICKER: Kept}, the night it was last whole) of the file."""
    got = _read(now=True)
    if not got:
        return {}, 0
    at = got["at"]
    return {t: Kept(int(got["asked"][i]), float(got["high"][i]), int(got["upto"][i]), float(got["last"][i]),
                    *(got[k][at[i]:at[i + 1]] for k in ("day", "held", "close")))
            for t, i in got["place"].items()}, int(got["night"])


# ── its two readers ─────────────────────────────────────────────────────────────

def over(closes: dict, tickers, sessions) -> None:
    """Put the chart's close into `closes` ({(TICKER, session): the stored close}) wherever the stored one is still the one
    that was found to differ. Never raises."""
    try:
        got = _read()
        if not got:
            return
        days = np.unique(np.array([int(s) for s in sessions], dtype=np.int32))
        for t in {str(t).upper() for t in tickers}:
            i = got["place"].get(t)
            if i is None:
                continue
            a, b = got["at"][i], got["at"][i + 1]
            if a == b:
                continue
            _, at, _ = np.intersect1d(got["day"][a:b], days, assume_unique=True, return_indices=True)
            for j in (a + at).tolist():
                key = (t, int(got["day"][j]))
                if key in closes and abs(closes[key] / got["held"][j] - 1.0) <= SAME:
                    closes[key] = float(got["close"][j])
    except Exception as e:  # noqa: BLE001 - a past day still has the store's prices
        log.warning("[chart-prices] the kept closes were not applied: %s: %s", type(e).__name__, e)


def high(ticker: str, bars: list) -> Optional[float]:
    """The highest price of the whole chart that ends in these daily bars. None where it is not known, or where the chart's
    close beside it is not ours of that day: a split since it was asked, or bars of another company."""
    try:
        got = _read()
        i = got["place"].get(str(ticker).upper()) if got else None
        if i is None:
            return None
        upto = int(got["upto"][i])
        newer = [b["h"] for b in bars if int(b["t"]) > upto]
        own = bars[len(bars) - len(newer) - 1] if len(newer) < len(bars) else None
        if own is None or int(own["t"]) != upto or abs(own["c"] / got["last"][i] - 1.0) > OFF:
            return None
        return max([float(got["high"][i]), *newer])
    except Exception as e:  # noqa: BLE001 - the bars' own high, as before
        log.warning("[chart-prices] no highest price for %s: %s: %s", ticker, type(e).__name__, e)
        return None


# ── the pass (web's jobs process) ───────────────────────────────────────────────

def _ask(ticker: str) -> Optional[list]:
    """[(session, high, close)] of the whole daily chart, oldest first; None: there is no chart of it. Raises when the
    server does not answer.

    ⛔ `to=` is answered from the rows the server has stored, and from nothing else. Without it the server downloads a stock
    again in full, from the vendor and from Yahoo, wherever it has not seen to its depth in six hours, and keeps every whole
    history in the memory the charts are served from: 11,000 of them on the first evening."""
    from api.bars_auth import bars_service_headers
    origin = os.environ.get("BARS_ORIGIN_URL", "").strip().rstrip("/")
    if not origin:
        raise RuntimeError("BARS_ORIGIN_URL is not set")
    url = f"{origin}/api/bars/{ticker}?{ASKED}&to={datetime.now(_ET):%Y-%m-%d}"
    req = urllib.request.Request(url, headers={**bars_service_headers(), "Accept-Encoding": "gzip"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:
            body = r.read()
            if r.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    return [(int(str(b["t"])[:10].replace("-", "")), float(b["h"]), float(b["c"]))
            for b in json.loads(body).get("bars") or [] if b.get("h") and b.get("c")]


def _stored(ticker: str) -> dict:
    """{session: close} as bars.db holds them, what `asof_scan._closes` reads."""
    from api.services import bars_sqlite
    from . import asof_scan
    raw = asof_scan._one_step(bars_sqlite._conn(), "SELECT json_group_array(json_array(ts, c)) FROM ohlcv WHERE ticker=? "
                              "AND tf='D' AND ts>=?", (ticker, asof_scan.EARLIEST_YMD))
    return {int(ts): float(c) for ts, c in (json.loads(raw) if raw else []) if c}


def _beside(chart: list, stored: dict, today) -> Kept:
    """What is kept of one stock: the chart's answer beside the stored closes. Its newest bar may still change."""
    until = _ymd(today - timedelta(days=OWN_DAYS))
    old = [b for b in chart if b[0] <= until]
    off = [(s, stored[s], c) for s, _h, c in chart[:-1] if s in stored and abs(c / stored[s] - 1.0) > OFF]
    top = (max(b[1] for b in old), old[-1][0], old[-1][2]) if old else ()
    return Kept(_ymd(today), *top)._replace(day=np.array([x[0] for x in off], dtype=np.int32),
                                            held=np.array([x[1] for x in off], dtype=float),
                                            close=np.array([x[2] for x in off], dtype=float))


def _listed() -> list:
    """Every ticker the Screener lists, the largest companies first."""
    import sqlite3
    from . import asof_scan, snapshot_db
    with sqlite3.connect(f"file:{snapshot_db.get_db_path()}?mode=ro", uri=True, timeout=30) as c:
        raw = asof_scan._one_step(c, "SELECT json_group_array(ticker) FROM (SELECT ticker FROM screener_rows "
                                     "ORDER BY market_cap DESC, ticker)")
    return [str(t).upper() for t in (json.loads(raw) if raw else [])]


def tonight(listed: list, kept: dict, split) -> list:
    """Who is asked for: the stocks known to differ and those with a split of late, every night; the ones never asked; and
    of the rest the PART whose turn it is."""
    held = [t for t in listed if t in kept]
    known = {t for t in held if len(kept[t].day) or t in split}
    rest = sorted((t for t in held if t not in known), key=lambda t: kept[t].asked)
    return [t for t in held if t in known] + [t for t in listed if t not in kept] + rest[:PART]


def _answers(ask: Callable) -> bool:
    """Does the chart's server answer at all?"""
    try:
        return bool(ask("SPY"))
    except Exception:  # noqa: BLE001
        return False


def _ymd(day) -> int:
    return int(day.strftime("%Y%m%d"))


def _build_day(now: datetime):
    """The day of the Screener's next build (03:00)."""
    return (now + timedelta(hours=21)).date() if now.hour >= 3 else now.date()


def run(until: float, now: Optional[datetime] = None, ask: Optional[Callable] = None) -> dict:
    """One pass, to `until` (epoch seconds). What was kept of a stock stands until the chart answers for it again."""
    from api.services import bars_corrections
    now = now or datetime.now(_ET)
    today, night = now.date(), _ymd(_build_day(now))
    listed = _listed()
    kept, before = _kept()
    kept = {t: kept[t] for t in listed if t in kept}
    todo = tonight(listed, kept, bars_corrections.split_scales())
    ended, answered, missed, streak = "done", 0, 0, []
    for t in todo:
        if time.time() >= until:
            ended = "out of time"
            break
        try:
            chart = (ask or _ask)(t)
            kept[t] = _beside(chart, _stored(t), today) if chart else kept.get(t, Kept(0))._replace(asked=_ymd(today))
            answered += 1
        except Exception as e:  # noqa: BLE001
            streak.append(t)
            if len(streak) < BREAKER:
                continue
            if not _answers(ask or _ask):
                ended = f"no answer ({type(e).__name__})"
                break
        for s in streak:            # it answers for others: these wait for their next turn
            kept[s] = kept.get(s, Kept(0))._replace(asked=_ymd(today))
        missed, streak = missed + len(streak), []
        if answered and answered % SAVE_EVERY == 0:
            _save(kept, before)
        time.sleep(PAUSE_S)
    if answered:
        _save(kept, night if ended == "done" else before)
    differ = [r for r in kept.values() if len(r.day)]
    out = {"ended": ended, "asked": len(todo), "answered": answered, "no_answer": missed + len(streak),
           "stocks": len(kept), "differ": len(differ), "days": sum(len(r.day) for r in differ)}
    log.info("[chart-prices] %s", out)
    return out


def due(now: datetime) -> Optional[float]:
    """Until when a pass that starts now may run (epoch seconds), or None: not now."""
    a, b = (now.replace(hour=h, minute=m, second=0, microsecond=0) for h, m in NIGHT)
    got = _read(now=True)
    if a <= now < b:
        return None if got and int(got["night"]) == _ymd(now) else b.timestamp()
    if not (got and got["night"]) and (now.hour, now.minute) >= EVENING:
        return (b + timedelta(days=1)).timestamp()
    return None


_started = False


def start() -> None:
    """The loop, once per process: in web's jobs process, or on the leader when it has the task (`jobs_split`)."""
    global _started
    if _started:
        return
    _started = True
    from api.services import bars_cpu_pin

    def _loop():
        while True:
            time.sleep(LOOK_S)
            try:
                until = due(datetime.now(_ET))
                if until and run(until)["ended"] != "done":
                    time.sleep(RETRY_S)
            except Exception as e:  # noqa: BLE001 - the loop outlives any one night
                log.warning("[chart-prices] the pass failed: %s: %s", type(e).__name__, e)
                time.sleep(RETRY_S)
    bars_cpu_pin.background_thread(_loop, "chart-prices").start()
