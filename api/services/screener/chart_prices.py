"""THE CHART'S OWN DAILY BARS WHERE THE SCREENER'S STORE HOLDS OTHERS (2026-12-29).

The Screener reads web's bars.db. A chart reads bars-api, whose store has had its histories rebuilt and its days settled;
this copy has had neither, and two kinds of days are wrong in it:

  * on another scale. On 2012-06-15 InterContinental Hotels stood at $1,421.26 (its chart: $35.80) and Cresud was up 22,930%
    since; after Corteva split up in the fall of 2026 the Screener said -88% for the year, the chart -23%. The distance from
    the all-time high was wrong once more, because the nightly build reads only the newest 5,000 bars: of 116 such stocks 38
    stood more than 2 points from the chart's.
  * half finished: stored in the morning, when somebody opened the chart, and never again. One stock in ten held such a day of
    December 2026 (FedEx on the 7th: 4.5% off, with next to no volume), and its averages, RSI, daily range and usual volume
    were a little wrong from the day after.

A stock that is new in the Screener has two more. Its symbol may have been another company's, whose days the store still
holds in front of its own (Anthropic's first day follows a close of $55.48), or it traded under another symbol until this
month, and the store holds two weeks of it where the chart holds seven years. (Or the other way round: 29 days of Versa
Bancorp on the chart, five years in the store. Then the store has the last word on its highest price.)

The night after every session web's jobs process asks the chart's server for each stock's whole daily series, sets it beside
the stored bars, and keeps the days that differ, those the store lacks, the day it begins on where the store goes on before
it, and the highest price, in a small database of its own. Three readers:

  * `over`: a past day's closes (`asof_scan._closes`: the price shown, the returns, a market value's share count);
  * `on_chart`: the bars of the nightly build (`snapshot_builder._read_daily_bars`: returns, averages, ranges, volume) and of
    the price line in a row (`sparks`);
  * `high`: today's distance from the all-time high (`technicals.ath_fields`).

⛔ The chart is not always the right one: of two dozen stocks a reverse split or a spin-off is in ours and not in the chart.
Where the two come to lie on another scale one of them has left the price, in a day or over weeks; if it is the chart, nothing
of it from before is taken (`_since`).

⛔ Nothing is written to bars.db. A kept day stands in only while the store still holds the close it was compared with: once
the store is put right, the store is read. Without the database every reader does what it did before.
"""
from __future__ import annotations

import contextlib
import gzip
import json
import logging
import math
import os
import sqlite3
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
FILE = "screener_chart_prices.db"
#: After the night's splits (`split_read_scale`, from 01:00) and before the Screener is built (03:00), New York time. Not in
#: the evening: the chart's server settles the day from 20:30, and until midnight its speed for stocks nobody asked for is
#: measured, which a pass over every one of them would warm.
NIGHT = ((1, 30), (2, 55))
#: A close this far from the chart's is another one, and two within SAME are one. JUMP (a fifth, in logs) is another scale.
OFF, SAME, JUMP = 0.005, 1e-6, 0.18
#: On the way to another scale the two part by more than STILL a day. The BEFORE sessions until then they differ by less than
#: ALIKE a day (the median) if they are one company's: of 549 stocks (2026-12-30) by 0.0011 at most, two companies' by 0.007.
STILL, BEFORE, ALIKE = 0.02, 40, 0.003
#: In the last YEAR (days) a volume this far from the chart's is another one too: what the averages of volume and range read.
YEAR, OFF_VOLUME = 400, 0.02
#: In the place of the store's close beside a kept day: the store has none, or the chart begins here with another company.
LACKS, BEGINS = 0.0, -1.0
#: Two companies under one symbol stand further apart than this (days), or the price jumps between them.
APART = 5
#: A new share is traded for no more than so many sessions before its listing ("when issued"), and the chart leaves them out.
WHEN_ISSUED = 15
#: The highs of the last days are the build's own bars, which it reads after this.
OWN_DAYS = 7
#: With more days than this (200 MB) something else is wrong, and the pass ends.
MOST_DAYS = 3_000_000
LOOK_S, RETRY_S, PAUSE_S, TIMEOUT_S, BREAKER = 120.0, 1800.0, 0.05, 20.0, 5
#: An answer slower than this, or none, means that the chart's server has other work: it is left alone for a minute.
SLOW_S, REST_S = 5.0, 60.0
#: `warm=1`: a stock nobody has open waits behind every member's request.
ASKED = "tf=D&bars=20000&warm=1"

_TABLES = ("CREATE TABLE IF NOT EXISTS stocks (ticker TEXT PRIMARY KEY, asked INTEGER NOT NULL, since INTEGER NOT NULL DEFAULT 0, "
           "high REAL, upto INTEGER, last REAL) WITHOUT ROWID",
           "CREATE TABLE IF NOT EXISTS days (ticker TEXT NOT NULL, day INTEGER NOT NULL, held REAL NOT NULL, o REAL, h REAL, "
           "l REAL, c REAL NOT NULL, v REAL, PRIMARY KEY (ticker, day)) WITHOUT ROWID",
           "CREATE INDEX IF NOT EXISTS days_by_day ON days (day)")


class Kept(NamedTuple):
    """What is kept of one stock: the chart's highest price up to the session `upto` and its close of that session; the
    session `since` which the chart is taken (0: all of it); and of every day that differs the close the store `held` (or
    LACKS, BEGINS) and the chart's bar: (day, held, open, high, low, close, volume)."""
    high: Optional[float] = None
    upto: Optional[int] = None
    last: Optional[float] = None
    since: int = 0
    days: tuple = ()


# ── the database ────────────────────────────────────────────────────────────────

def _path() -> Path:
    return Path(os.environ.get("DATA_DIR", "/data")) / FILE


def _read(sql: str, *params):
    """The one value a query answers with (one sqlite step, as `asof_scan._one_step`), or None: nothing is kept yet."""
    path = _path()
    if not path.exists():
        return None
    with contextlib.closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)) as c:
        got = c.execute(sql, params).fetchone()
    return got[0] if got else None


def _write() -> sqlite3.Connection:
    c = sqlite3.connect(_path(), timeout=30)
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA synchronous=NORMAL")
    for table in _TABLES:
        c.execute(table)
    return c


def _keep(c: sqlite3.Connection, ticker: str, night: int, got: Optional[Kept]) -> int:
    """One stock's answer in the place of its last one, and how many more days are kept now. Without an answer (None) only
    that it was asked: what was known stands."""
    with c:
        if got is None:
            c.execute("INSERT INTO stocks (ticker, asked) VALUES (?, ?) ON CONFLICT (ticker) DO UPDATE SET asked=excluded.asked",
                      (ticker, night))
            return 0
        c.execute("INSERT OR REPLACE INTO stocks VALUES (?, ?, ?, ?, ?, ?)", (ticker, night, got.since, got.high, got.upto, got.last))
        gone = c.execute("DELETE FROM days WHERE ticker=?", (ticker,)).rowcount
        c.executemany("INSERT INTO days VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [(ticker, *d) for d in got.days])
        return len(got.days) - gone


# ── its three readers ─────────────────────────────────────────────────────────────

def over(closes: dict, sessions, tickers) -> None:
    """Put the chart's close into `closes` ({(TICKER, session): the stored close} of these `tickers`) wherever the stored one is
    still the one that was found to differ, or the store lacks it; and take out what the store has of a symbol from before its
    chart begins, where another company had it. Never raises.

    ⚰️ 2026-12-30: what the store lacks looked like a stock nobody had asked for, and those were answered for as well. A past
    day with a market value then failed on the first of them: nearly every day of the last year.
    ⚰️ 2026-12-31: 21st Century Fox at $43.66 in June 2018 was up by what Fox, which has its symbol since March 2019, had risen to."""
    try:
        asked = {str(t).upper() for t in tickers}
        got = _read("SELECT json_group_array(json_array(ticker, day, held, c)) FROM days WHERE day IN (SELECT value FROM "
                    "json_each(?))", json.dumps([int(s) for s in sessions]))
        for ticker, day, held, close in json.loads(got or "[]"):
            ours = closes.get((ticker, day))
            if ticker in asked and (held == BEGINS or (ours is None if held == LACKS else ours and abs(ours / held - 1.0) <= SAME)):
                closes[(ticker, day)] = close
        begins = json.loads(_read("SELECT json_group_object(ticker, day) FROM (SELECT ticker, max(day) AS day FROM days WHERE held=? AND "
                                  "ticker IN (SELECT value FROM json_each(?)) GROUP BY ticker)",        # by ticker: 2 ms for a few, where all kept days take 48
                                  BEGINS, json.dumps(sorted({ticker for ticker, _ in closes}))) or "{}")
        for key in [k for k in closes if k[1] < begins.get(k[0], 0)]:
            del closes[key]
    except Exception as e:  # noqa: BLE001 - a past day still has the store's prices
        log.warning("[chart-prices] the kept closes were not applied: %s: %s", type(e).__name__, e)


def kept_days(since: dict) -> dict:
    """{TICKER: {day: [held, open, high, low, close, volume]}} for `on_chart`: what is kept of each of these stocks
    ({TICKER: a session}) from that session on, all in one step. Never raises: stocks without it keep their stored bars."""
    try:
        got = _read("SELECT json_group_array(json_array(d.ticker, d.day, d.held, d.o, d.h, d.l, d.c, d.v)) FROM json_each(?) "
                    "AS j CROSS JOIN days AS d ON d.ticker = j.key AND d.day >= j.value", json.dumps(since))
    except Exception as e:  # noqa: BLE001 - the store's bars, as before
        log.warning("[chart-prices] %s keep their stored bars: %s: %s", ", ".join(list(since)[:5]), type(e).__name__, e)
        return {}
    out = {}
    for ticker, day, *bar in json.loads(got or "[]"):
        out.setdefault(ticker, {})[day] = bar
    return out


def on_chart(ticker: str, bars: list, days: Optional[dict] = None) -> list:
    """These stored daily bars ({t, o, h, l, c, v}, t as YYYYMMDD) with the chart's bar on every day found to differ and on
    those the store lacks, and none from before the day the chart begins on with another company. The bars as
    they are where nothing is kept (`days`: what is, where the caller has read it: `kept_days`). Never raises."""
    try:
        if days is None:
            days = kept_days({str(ticker).upper(): 0}).get(str(ticker).upper())
        if not days:
            return bars
        first = max((day for day, (held, *_) in days.items() if held == BEGINS), default=0)
        out = {day: {"t": day, **dict(zip("ohlcv", chart))} for day, (held, *chart) in days.items() if held <= LACKS}
        for bar in bars:
            day = int(bar["t"])
            held, *chart = days.get(day, (None,))
            if chart and held > LACKS and bar["c"] and abs(bar["c"] / held - 1.0) <= SAME:
                bar = {**bar, **dict(zip("ohlcv", chart))}
            if day >= first and held != BEGINS:
                out[day] = bar
        return [out[day] for day in sorted(out)]
    except Exception as e:  # noqa: BLE001 - the store's bars, as before
        log.warning("[chart-prices] %s keeps its stored bars: %s: %s", ticker, type(e).__name__, e)
        return bars


def rows_on_chart(ticker: str, rows: list, n: int, upto: int) -> list:
    """`on_chart` for the store's own rows, the newest `n` up to the session `upto` (oldest first: t, o, h, l, c, v), with the
    days the store lacks among them."""
    ticker = str(ticker).upper()
    days = kept_days({ticker: rows[0][0] if len(rows) >= n else 0}).get(ticker)
    if not days:
        return rows
    bars = on_chart(ticker, [dict(zip("tohlcv", row)) for row in rows], days)
    return [tuple(bar[c] for c in "tohlcv") for bar in bars if bar["t"] <= upto][-n:]


def high(ticker: str, bars: list) -> Optional[float]:
    """The highest price of the whole chart that ends in these daily bars. None where it is not known, or where the chart's
    close beside it is not ours of that day: a split since it was asked, or bars of another company."""
    try:
        got = _read("SELECT json_array(high, upto, last) FROM stocks WHERE ticker=? AND high>0", str(ticker).upper())
        if not got:
            return None
        top, upto, last = json.loads(got)
        newer = [b["h"] for b in bars if int(b["t"]) > upto]
        own = bars[len(bars) - len(newer) - 1] if len(newer) < len(bars) else None
        if own is None or int(own["t"]) != upto or abs(own["c"] / last - 1.0) > OFF:
            return None
        return max([top, *newer])
    except Exception as e:  # noqa: BLE001 - the bars' own high, as before
        log.warning("[chart-prices] no highest price for %s: %s: %s", ticker, type(e).__name__, e)
        return None


# ── the pass (web's jobs process) ───────────────────────────────────────────────

def _ask(ticker: str) -> Optional[list]:
    """[(session, open, high, low, close, volume)] of the whole daily chart, oldest first; None: there is no chart of it.
    Raises when the server does not answer.

    ⛔ `to=` is answered from the rows the server has stored, and from nothing else. Without it the server downloads a stock
    again in full, from the vendor and from Yahoo, wherever it has not seen to its depth in six hours, and keeps every whole
    history in the memory the charts are served from: 11,000 of them every night."""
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
    return [(int(str(b["t"])[:10].replace("-", "")), *(float(b[k]) for k in "ohlc"), float(b.get("v") or 0))
            for b in json.loads(body).get("bars") or [] if all(b.get(k) for k in "ohlc")]


def _stored(ticker: str) -> dict:
    """{session: (close, volume)} as bars.db holds them: the closes that `asof_scan._closes` reads."""
    from api.services import bars_sqlite
    from . import asof_scan
    raw = asof_scan._one_step(bars_sqlite._conn(), "SELECT json_group_array(json_array(ts, c, v)) FROM ohlcv WHERE ticker=? "
                              "AND tf='D' AND ts>=?", (ticker, asof_scan.EARLIEST_YMD))
    return {int(ts): (float(c), float(v or 0)) for ts, c, v in (json.loads(raw) if raw else []) if c}


def _since(day: np.ndarray, held: np.ndarray, close: np.ndarray, today: int) -> int:
    """The session since which the chart is taken: 0 all of it, `today` none.

    Where ours and the chart's come to lie on another scale (for good, not for a day or two) one of the two has left the
    price: ours, and the chart is right; the chart, and nothing of it from before is taken. It is the chart if it went
    further than ours, by a jump, over ALL the days on which they part: Darden's stored price climbed from a third of the
    chart's to the chart's within ten days of 2015, and on two of them the chart moved a little more.
    ⛔ Only where the two moved alike until then. If not, ours are the days of another company that had the symbol before
    (Coherent's until 2022), and how far each of them went says nothing."""
    if not len(day):
        return 0
    off = np.log(close / held)
    calm = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(off, 2, mode="edge"), 5), axis=1)
    if abs(calm[-1]) > JUMP:
        return today
    step, theirs, ours = (np.abs(np.diff(x)) for x in (off, np.log(close), np.log(held)))
    ways = np.flatnonzero(np.diff(np.r_[False, np.abs(np.diff(calm)) > STILL, False])).reshape(-1, 2)
    for a, b in ways[::-1].tolist():
        if abs(calm[b] - calm[a]) <= JUMP:
            continue
        first = max(a - 2, 0)                                            # (the median shows a step up to two days off)
        apart = first + np.flatnonzero(step[first:b + 2] > STILL)
        before = step[max(first - BEFORE, 0):first]
        if (theirs - ours)[apart].sum() > JUMP and len(before) and np.median(before) < ALIKE:
            return int(day[apart[theirs[apart] > ours[apart]][-1] + 1])
    return 0


def _begins(chart: list, stored: dict) -> Optional[int]:
    """The chart's first session where the store's days before it do not count: another company's (they stand apart, or the
    price jumps), or the few on which the share was traded before its listing. 0: the store has none before it. None: the
    chart only goes less far back, and goes on from them."""
    first = chart[0][0]
    before = [d for d in stored if d < first]
    if not before:
        return 0
    last, close = max(before), stored.get(first, (chart[0][4],))[0]
    apart = (datetime.strptime(str(first), "%Y%m%d") - datetime.strptime(str(last), "%Y%m%d")).days
    another = apart > APART or abs(math.log(close / stored[last][0])) > JUMP
    return first if another or len(before) <= WHEN_ISSUED else None


def _beside(chart: list, stored: dict, today) -> Kept:
    """What is kept of one stock: the chart's answer beside the stored bars. (Its newest day is over and settled: `due`.)

    ⚰️ 2026-12-31: of the days the store lacks only the last year's were kept. Treeline, which has its symbol since December,
    stood on every older past day at the $2.21 it traded for, its chart at $77.35, and with no return since."""
    from . import asof_scan
    both = np.array([(*b, *stored[b[0]]) for b in chart if b[0] in stored], dtype=float).reshape(-1, 8)
    day, close, volume, held, ours = both[:, 0].astype(int), *both[:, [4, 5, 6, 7]].T
    volume = both[:, 5] = np.where(volume > 0, volume, ours)          # (a day the chart has no volume of keeps ours)
    since = _since(day, held, close, _ymd(today))
    off = np.abs(close / held - 1.0) > OFF
    off |= (np.abs(ours - volume) > OFF_VOLUME * volume) & (day >= _ymd(today - timedelta(days=YEAR)))
    off &= day >= since
    days = {int(d[0]): (int(d[0]), d[6], *d[1:6]) for d in both[off].tolist()}
    old = [b for b in chart if b[0] <= _ymd(today - timedelta(days=OWN_DAYS))]
    first = 0 if since else _begins(chart, stored)
    held_from = max(since, asof_scan.EARLIEST_YMD) if stored else math.inf
    days.update({b[0]: (b[0], LACKS, *b[1:]) for b in old if b[0] >= held_from and b[0] not in stored})
    if first:
        days[first] = (first, BEGINS, *chart[0][1:])
    days = tuple(days.values())
    if since or not old or first is None:          # (None: its highest price may be from before the chart begins)
        return Kept(since=since, days=days)
    return Kept(max(b[2] for b in old), old[-1][0], old[-1][4], days=days)


def _listed() -> list:
    """Every ticker the Screener lists: those without a row first, which get theirs in this night's build, then the largest
    companies."""
    from . import asof_scan, screener_universe, snapshot_db
    with contextlib.closing(sqlite3.connect(f"file:{snapshot_db.get_db_path()}?mode=ro", uri=True, timeout=30)) as c:
        raw = asof_scan._one_step(c, "SELECT json_group_array(ticker) FROM (SELECT ticker FROM screener_rows "
                                     "ORDER BY market_cap DESC, ticker)")
    rows = [str(t).upper() for t in (json.loads(raw) if raw else [])]
    return rows and [*sorted(set(screener_universe.symbols()) - set(rows)), *rows]


def _answers(ask: Callable) -> bool:
    """Does the chart's server answer at all?"""
    try:
        return bool(ask("SPY"))
    except Exception:  # noqa: BLE001
        return False


def _ymd(day) -> int:
    return int(day.strftime("%Y%m%d"))


def run(until: float, now: Optional[datetime] = None, ask: Optional[Callable] = None) -> dict:
    """One pass, to `until` (epoch seconds), over every stock not asked for yet this night: who waited longest first, then the
    largest. What was kept of a stock stands until the chart answers for it again."""
    from . import screener_universe
    today, ask = (now or datetime.now(_ET)).date(), ask or _ask
    screener_universe.renew()                    # what has been listed since yesterday is asked for before it gets its row
    night, listed = _ymd(today), _listed()
    ended, answered, missed, streak = "done", 0, 0, []
    with contextlib.closing(_write()) as c:
        asked = dict(c.execute("SELECT ticker, asked FROM stocks"))
        for gone in asked.keys() - set(listed) if listed else ():
            with c:
                c.execute("DELETE FROM stocks WHERE ticker=?", (gone,))
                c.execute("DELETE FROM days WHERE ticker=?", (gone,))
        total = c.execute("SELECT count(*) FROM days").fetchone()[0]
        todo = sorted((t for t in listed if asked.get(t, 0) < night), key=lambda t: asked.get(t, 0))
        for t in todo:
            if time.time() >= until or total > MOST_DAYS:
                ended = "out of time" if total <= MOST_DAYS else "too many days"
                break
            began = time.monotonic()
            try:
                chart = ask(t)
                total += _keep(c, t, night, _beside(chart, _stored(t), today) if chart else None)
                answered += 1
                rest = REST_S if time.monotonic() - began > SLOW_S else PAUSE_S
            except Exception as e:  # noqa: BLE001
                rest = REST_S
                streak.append(t)
                if len(streak) < BREAKER:
                    time.sleep(rest)
                    continue
                if not _answers(ask):
                    ended = f"no answer ({type(e).__name__})"
                    break
            for s in streak:            # it answers for others: these wait for the next night
                _keep(c, s, night, None)
            missed, streak = missed + len(streak), []
            time.sleep(rest)
        if ended == "done" and listed:
            c.execute(f"PRAGMA user_version={night}")
        part = [t for t, in c.execute("SELECT ticker FROM stocks WHERE since>0 ORDER BY ticker")]
        new = [t for t, in c.execute("SELECT ticker FROM days WHERE held=? ORDER BY ticker", (BEGINS,))]
        out = {"ended": ended, "asked": len(todo), "answered": answered, "no_answer": missed + len(streak),
               "stocks": c.execute("SELECT count(*) FROM stocks").fetchone()[0],
               "differ": c.execute("SELECT count(DISTINCT ticker) FROM days").fetchone()[0], "days": total,
               "lacked": c.execute("SELECT count(*) FROM days WHERE held=?", (LACKS,)).fetchone()[0],
               "begin": len(new), "begin_such_as": new[:25],
               "not_from_the_start": len(part), "such_as": part[:25]}
    log.info("[chart-prices] %s", out)
    return out


def due(now: datetime) -> Optional[float]:
    """Until when a pass that starts now may run (epoch seconds), or None: not now, or this night's is through, or there was
    no session the day before (the chart holds nothing new, and its server is worked on at weekends)."""
    from api.services import session_calendar
    a, b = (now.replace(hour=h, minute=m, second=0, microsecond=0) for h, m in NIGHT)
    if not a <= now < b or not session_calendar.is_trading_day(now.date() - timedelta(days=1)):
        return None
    return None if _read("PRAGMA user_version") == _ymd(now) else b.timestamp()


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
