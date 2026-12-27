"""(2026-12-12) THE DAILY BARS AN ALERT ON AN INTRADAY CHART READS: ``tf(high, 'D')``, the prior day's high.

A formula or a script on a chart below a day may read daily values; the chart computes each on the symbol's daily bars and
shows the last FINISHED day (``dailyReadSupply.js``). The evaluator has the chart's placement
(``ast_interpret.daily_read_placement``); this module hands it the bars, the chart's own rows (``bars_fetch``'s formatter
over the store) to the chart's own depth, and the proof the newest of them is finished.

* ⛔ TODAY'S STORED ROW IS NEVER HANDED OVER. Every stored row of the alert's own New York day, or later, is cut: the store
  keeps a day as it was last read, and a read of the last finished day never shows one.
* ⭐⭐ (2026-12-21) ...BUT A READ OF THE DAY THE BAR IS INSIDE READS TODAY AS IT FORMS (``forming=True``): a Deepvue program's
  own daily read and its weekly or monthly read (the period the bar is inside, measured on Deepvue's real chart) draw from
  the open on the chart, whose daily frame holds the forming day. ⚰️ Cut, every bar of today was placed on no row, so such
  an alert answered nothing all session ("close crosses weekly EMA 8" could never fire intraday while the chart drew
  481.63 from the open). ⛔⛔ EACH BAR READS THE DAY SO FAR THROUGH ITSELF, NEVER A LATER BAR (``running_rows``): built from
  the alert's OWN regular-session bars of the day up to and including that bar (13:00 on an NYSE early close). One row for
  the day, from every bar handed in, was look-ahead: the forming bar after the judged one moved the judged value and its
  ``prev``. Another symbol's day as it forms is not in hand (the alert holds only its own bars): refused by name. A read of
  the last finished day never sees it. (2026-12-22) The raw daily walk ends at each bar's own row too
  (``script_server_lane.daily_raw_walk``).
* ⛔ A STORED DAY IS FINISHED ONLY WHEN THE PROVIDER WAS ASKED ON A LATER DAY. The store keeps a day as it was last read: one
  read at 11:00 is keyed as the whole day, and the next morning its high would be taken for the prior day's. The answer's
  instant is the series' ``verified_through``; ``alert_bars_freshness`` asks once each new day for the series armed alerts
  read. Until then the value is unknown, by name, never yesterday's unfinished one.
"""
from __future__ import annotations

import contextvars
import datetime as _dt
import threading
import time
from contextlib import contextmanager
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from api.services import crypto_rows

#: the codes a daily read is withheld under
NO_BARS = "daily-read:no-daily-bars"
NOT_FINISHED = "daily-read:day-not-held"

#: ``useCalcFrames.js::FRAME_DEPTHS`` / ``FRAME_WARMUP``: the daily rows the chart loads beside its own bars
FRAME_DEPTHS = (300, 600, 1200, 2500, 5000, 10000)
FRAME_WARMUP = 400
#: how long a series the provider answered for, still without its last finished day, waits before it is asked again
ASK_AGAIN_S = 1800.0


def _seconds(t: Any) -> Optional[float]:
    if isinstance(t, bool) or not isinstance(t, (int, float)) or 19000101 <= t <= 21001231:
        return None
    return t / 1000.0 if t > 1e11 else float(t)


def day_of(t: Any) -> Optional[str]:
    """The New York day of a bar's time, ISO."""
    from api.services.ast_interpret import _et_date_of
    return _et_date_of(t)


def _depth_of(days: float) -> int:
    """The daily rows the chart loads beside bars that span ``days`` calendar days."""
    need = days * 5 / 7 + FRAME_WARMUP
    return next((d for d in FRAME_DEPTHS if d >= need), FRAME_DEPTHS[-1])


def depth_for(bars: Sequence[Mapping[str, Any]]) -> int:
    """``useCalcFrames.js::frameDepthFor('D', bars)``."""
    ends = [_seconds(b.get("t")) for b in (bars[0], bars[-1])] if bars else []
    days = (ends[1] - ends[0]) / 86400.0 if len(ends) == 2 and None not in ends and ends[1] > ends[0] else 0.0
    return _depth_of(days)


def daily_rows(ticker: str, depth: int) -> List[Dict[str, Any]]:
    """The chart's daily rows for ``ticker`` from the local store, oldest first. Never a fetch."""
    from api.services import bars_fetch, bars_sqlite
    return bars_fetch._fmt_sqlite_bars(bars_sqlite.get_bars(ticker, "D", int(depth)) or [], "D", ticker) or []


def asked_on(ticker: str) -> Optional[str]:
    """The New York day the provider last answered for this daily series with its rows stored, or None."""
    from api.services import bars_fetch
    at = bars_fetch.tail_verified_through(ticker, "D")
    return day_of(float(at)) if at else None


_ARMING = threading.local()


@contextmanager
def arming():
    """Inside: the newest stored day is taken without its proof. Arming an alert asks whether its daily bars are held and
    computable, and files no value; the proof is asked for armed alerts only (``stale_series``), so requiring it here would
    leave a symbol nobody alerts on yet unable to be armed at all. The first evaluation requires it."""
    before, _ARMING.on = getattr(_ARMING, "on", False), True
    try:
        yield
    finally:
        _ARMING.on = before


def is_arming() -> bool:
    return bool(getattr(_ARMING, "on", False))


#: the first of the alert's bars whose value is read this evaluation (`judging`); None: every bar's
_JUDGED: "contextvars.ContextVar[Optional[int]]" = contextvars.ContextVar("alert_judged_from", default=None)


@contextmanager
def judging(first: Optional[int]):
    """Inside: only the values of bars ``first`` and later are read, so a read of the day a bar is inside may be left
    uncomputed on the bars before them (``ast_interpret._interpret_daily_reads``)."""
    token = _JUDGED.set(first)
    try:
        yield
    finally:
        _JUDGED.reset(token)


def finished(ticker: str, day: str, depth: int) -> Tuple[List[Dict[str, Any]], Optional[Tuple[str, str]]]:
    """``(rows, None)``: the daily rows before ``day``, the newest proven finished; or ``([], (code, sentence))``."""
    rows = [r for r in daily_rows(ticker, depth) if (day_of(r.get("t")) or day) < day]
    if not rows:
        return [], (NO_BARS, "UCT holds no finished daily bars for %s just now" % ticker)
    newest, asked = day_of(rows[-1]["t"]), asked_on(ticker)
    if not getattr(_ARMING, "on", False) and (asked is None or asked <= newest):
        return [], (NOT_FINISHED, "UCT has not yet confirmed %s's finished bar for %s" % (ticker, newest))
    return rows, None


#: the regular session's open, New York minutes; it closes at 16:00, or at 13:00 on an NYSE early close (``_session_close``)
_OPEN = 9 * 60 + 30


def _session_close(day: str) -> int:
    """The New York minute ``day``'s regular session closes: 13:00 on an NYSE early close (``nyse_calendar``), else 16:00.
    ⚰️ A fixed 16:00 let a half day's post-market bars (2026-12-24 closes at 13:00) into the day's row."""
    from api.services.nyse_calendar import NYSE_EARLY_CLOSES_YYYYMMDD
    try:
        early = int(day.replace("-", "")) in NYSE_EARLY_CLOSES_YYYYMMDD
    except (AttributeError, ValueError):
        early = False
    return 13 * 60 if early else 16 * 60


def _num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and x == x and x not in (float("inf"), float("-inf"))


def running_rows(bars: Sequence[Mapping[str, Any]], day: Optional[str] = None) -> List[Optional[Dict[str, Any]]]:
    """⭐⭐⭐ (2026-12-21) ONE ROW PER BAR: ``day`` SO FAR, THROUGH THAT BAR AND NEVER A LATER ONE. For each of the alert's
    bars of ``day`` in its regular session: ``{t, o, h, l, c, v}`` built from that session's bars up to and including it
    (``o`` the first bar's with an open, ``h`` / ``l`` the running extremes, ``c`` its own close, ``v`` the running sum, None
    while no bar carries a volume); a bar after the close holds the whole session; a bar before the open, None. ``day``
    None: EVERY day the bars hold, each its own (a bar of yesterday reads yesterday so far through itself); else only
    ``day``'s, every other day's bar None. ⚰️ ONE ROW FOR THE DAY, built from every bar handed in, was LOOK-AHEAD: the evaluator hands the forming bar
    after the closed one, so the judged bar, its ``prev`` and every catch-up bar read the day's high, low and close as of
    the newest (unclosed) bar: a cross that never existed at the bar's close, or one fired twice as the line moved."""
    from zoneinfo import ZoneInfo
    ny = ZoneInfo("America/New_York")
    out: List[Optional[Dict[str, Any]]] = []
    row: Optional[Dict[str, Any]] = None
    on: Optional[str] = None
    for b in bars or []:
        sec = _seconds(b.get("t"))
        d = day_of(b.get("t")) if sec is not None else None
        if d is None or (day is not None and d != day):
            out.append(None)
            continue
        if d != on:
            on, row = d, None
        close = _session_close(d)
        at = _dt.datetime.fromtimestamp(sec, ny)
        minute = at.hour * 60 + at.minute
        if minute < _OPEN:
            out.append(None)
            continue
        if minute < close:
            o, h, lo, c, v = (b.get(k) for k in ("o", "h", "l", "c", "v"))
            row = dict(row) if row is not None else {"t": d, "o": None, "h": None, "l": None, "c": None, "v": None}
            if row["o"] is None and _num(o):
                row["o"] = o
            if _num(h):
                row["h"] = h if row["h"] is None else max(row["h"], h)
            if _num(lo):
                row["l"] = lo if row["l"] is None else min(row["l"], lo)
            if _num(c):
                row["c"] = c
            if _num(v):
                row["v"] = v if row["v"] is None else row["v"] + v
        out.append(dict(row) if row is not None else None)
    return out


def forming_row(bars: Sequence[Mapping[str, Any]], day: str) -> Optional[Dict[str, Any]]:
    """``day`` so far through the newest of ``bars`` (``running_rows``' last), or None before the open."""
    return next((r for r in reversed(running_rows(bars, day)) if r is not None), None)


def other_day_so_far(bars: Sequence[Mapping[str, Any]], held: Dict[str, Any], finished_rows: Sequence[Mapping[str, Any]],
                     official_newest, newest_day: str, tf: str) -> List[Optional[Dict[str, Any]]]:
    """⭐⭐ (2026-12-22) ANOTHER SYMBOL'S DAY SO FAR, one row per bar of the alert: ``running_rows`` over that symbol's OWN bars
    (``held``, ``alert_other_symbols.series``), cut at each alert bar: its last regular-session row of that day at or before the
    bar's time, never a later one. A bar it did not trade in keeps its last row of the day; before its first trade of the day,
    or before the open, None. The two exceptions of ``_day_so_far`` hold: after the close the stored row of the day once it is
    finished, and a day not held from its open has none (but its bar that ends at the close reads the finished row)."""
    from zoneinfo import ZoneInfo
    from api.services.indicator_alert_evaluator import bar_close_epoch
    ny = ZoneInfo("America/New_York")
    stored = {day_of(r.get("t")): r for r in finished_rows or []}
    if "rows" not in held:
        held["rows"] = running_rows(held["bars"])          # kept until the next answer: every alert on it reads the same
    theirs, rows = held["bars"], held["rows"]
    out: List[Optional[Dict[str, Any]]] = []
    j, row, official = 0, None, {}
    for b in bars:
        sec, d = _seconds(b.get("t")), day_of(b.get("t"))
        while j < len(theirs) and theirs[j]["t"] <= sec:
            row = rows[j]
            j += 1
        at = _dt.datetime.fromtimestamp(sec, ny)
        minute, close = at.hour * 60 + at.minute, _session_close(d)
        if minute < _OPEN:
            out.append(None)
            continue
        opened = at.replace(hour=_OPEN // 60, minute=_OPEN % 60, second=0, microsecond=0).timestamp()
        whole = held["since"] is not None and held["since"] <= opened
        mine = row if whole and row is not None and row["t"] == d else None
        if minute >= close or (not whole and (bar_close_epoch(b.get("t"), tf) or 0) >= opened + (close - _OPEN) * 60):
            if d not in official:
                official[d] = official_newest() if d == newest_day else stored.get(d)
            if official[d] is not None:
                mine = dict(official[d], t=d)
        out.append(mine)
    return out


def _day_start(t: Any) -> Optional[int]:
    """Unix seconds of midnight in New York on the day of ``t``."""
    from zoneinfo import ZoneInfo
    sec = _seconds(t)
    if sec is None:
        return None
    return int(_dt.datetime.fromtimestamp(sec, ZoneInfo("America/New_York")).replace(hour=0, minute=0, second=0,
                                                                                     microsecond=0).timestamp())


def _official_today(ticker: str, day: str, depth: int) -> Optional[Dict[str, Any]]:
    """The stored row of ``day`` once it is proven finished (the provider was asked on a later day), else None."""
    asked = asked_on(ticker)
    if asked is None or asked <= day:
        return None
    return next((dict(r) for r in reversed(daily_rows(ticker, depth)) if day_of(r.get("t")) == day), None)


def _day_so_far(bars: Sequence[Mapping[str, Any]], finished_rows: Sequence[Mapping[str, Any]], official_newest,
                newest_day: str) -> List[Optional[Dict[str, Any]]]:
    """``running_rows`` over EVERY day the bars hold (⛔⛔ 2026-12-21, review 2 of #5859: only the newest bar's day had them,
    so when the forming bar was a new day's, yesterday's bars, the judged one, its ``prev`` and every catch-up bar, read
    yesterday's WHOLE stored row), with two exceptions, both from the stored row of the day once it is finished:
    * a bar after the close reads it (the whole session, nothing after the bar);
    * a day the bars do not hold from its open (the window's first) has no day so far: its bars read None, but its bar
      that ends at the close reads the finished row (it is the day so far)."""
    from zoneinfo import ZoneInfo
    ny = ZoneInfo("America/New_York")
    rows = running_rows(bars)
    stored = {day_of(r.get("t")): r for r in finished_rows or []}
    minutes, days = [], []
    for b in bars or []:
        sec = _seconds(b.get("t"))
        at = _dt.datetime.fromtimestamp(sec, ny) if sec is not None else None
        minutes.append(at.hour * 60 + at.minute if at else None)
        days.append(day_of(b.get("t")) if sec is not None else None)
    asked: Dict[str, Optional[Dict[str, Any]]] = {}

    def official(d):
        if d not in asked:
            asked[d] = (official_newest() if d == newest_day else stored.get(d))
        return asked[d]
    seen_before = False
    j = 0
    n = len(rows)
    while j < n:
        d = days[j]
        k = j
        while k < n and days[k] == d:
            k += 1
        if d is None:
            j = k
            continue
        close = _session_close(d)
        rth = [x for x in range(j, k) if minutes[x] is not None and _OPEN <= minutes[x] < close]
        whole = bool(rth) and (seen_before or rth[0] > j or minutes[rth[0]] == _OPEN)
        for x in range(j, k):
            m = minutes[x]
            if m is not None and m >= close:
                off = official(d)
                rows[x] = dict(off, t=d) if off is not None else (rows[x] if whole else None)
            elif not whole and rows[x] is not None:
                spacing = (minutes[x] - minutes[x - 1]) if x > j and minutes[x - 1] is not None else None
                ends_at_close = x == rth[-1] and spacing is not None and minutes[x] + spacing >= close
                off = official(d) if ends_at_close and k < n else None
                rows[x] = dict(off, t=d) if off is not None else None
        seen_before = True
        j = k
    return rows


def frame_for(sym: str, others: Sequence[str], data_reads: Sequence[str], bars: Sequence[Mapping[str, Any]],
              forming: bool = False, forming_others: Sequence[str] = (), own_names: Sequence[str] = (),
              tf: Optional[str] = None):
    """``({"bars", "symbols", "newestFinal"[, "today"]}, None)`` for ``ast_interpret`` (``opts["frames"]["D"]``), or
    ``(None, (code, sentence))``. ``others``: the other symbols its daily reads name; ``data_reads``: the UCT data reads
    among them, placed on these daily bars as on a daily chart. One read not in hand and nothing is computed.
    ``bars`` is always the FINISHED days. ``forming``: a read of the day the bar is inside is among them, so ``today``
    is handed beside them: ``{"day", "rows": running_rows(...) (one per alert bar), "own": names}``, each of today's bars
    read on the finished days plus ITS OWN row (``ast_interpret.today_values``). After the close, the stored row once it
    is proven finished stands for the whole session. ``forming_others``: another symbol read that way, refused by name; with
    ``ALERT_OTHER_SYMBOLS_INTRADAY_ENABLED`` on, its own bars at the alert's timeframe ``tf`` (``alert_other_symbols``) are
    its ``today["others"]``, and a bar its feed is not proven through has no row at all.
    ``own_names``: the names the alert's own symbol is read under (a read naming it reads today too)."""
    from api.services import alert_other_symbols, ast_data_supply
    from api.services.alert_user_series import store_ticker
    supplied = bool(tf) and alert_other_symbols.enabled()
    day = day_of(bars[-1].get("t")) if bars else None
    if day is None:
        return None, (NO_BARS, "the alert's own bars carry no readable time")
    depth = depth_for(bars)
    for t in forming_others if supplied else ():
        # from the start of its first bar's day: that day so far is held from its open, wherever the alert's own bars begin
        alert_other_symbols.want(store_ticker(t), tf, _day_start(bars[0].get("t")))
    own, why = finished(store_ticker(sym), day, depth)
    if why:
        return None, why
    if supplied:
        why = next((w for w in (alert_other_symbols.refusal(store_ticker(t)) for t in forming_others) if w), None)
        if why:
            return None, why
    elif forming_others:
        return None, (NOT_FINISHED, "this indicator reads %s's day as it forms, built from that symbol's own bars of the day, "
                                    "and this alert holds only %s's" % (", ".join(sorted(forming_others)), sym))
    today: Optional[Dict[str, Any]] = None
    if forming or forming_others:
        rows = _day_so_far(bars, own, lambda: _official_today(store_ticker(sym), day, depth), day)
        today = {"day": day, "rows": rows, "own": [str(n).upper() for n in own_names if n]}
    symbols: Dict[str, list] = {}
    for t in others:
        symbols[t], why = finished(store_ticker(t), day, depth)
        if why:
            return None, why
    if today is not None and supplied:
        today["judged"], today["lean"] = _JUDGED.get(), True
        keys = {t: store_ticker(t) for t in forming_others}
        today["others"] = {t: other_day_so_far(bars, alert_other_symbols.series(k, tf), symbols.get(t) or [],
                                               lambda k=k: _official_today(k, day, depth), day, str(tf)) for t, k in keys.items()}
        cut = alert_other_symbols.unready_from(bars, tf, list(keys.values()))
        for col in (today["rows"], *today["others"].values()):
            col[cut:] = [None] * (len(bars) - cut)
    if data_reads:
        got, refused = ast_data_supply.supply(data_reads, own, tf="D", symbol=sym)
        if refused:
            return None, next(iter(refused.values()))
        symbols.update(got)
    frame: Dict[str, Any] = {"bars": own, "symbols": symbols, "newestFinal": True}
    if today is not None:
        frame["today"] = today
    return frame, None


def _today() -> str:
    """The New York day it is now, ISO."""
    return day_of(time.time())


def days_inside(ticker: str, bars: Sequence[Mapping[str, Any]], tf: str) -> Tuple[List[Dict[str, Any]], Optional[Tuple[str, str]]]:
    """⭐⭐ (2026-12-22, set x X051) THE DAYS INSIDE EACH BAR OF A WEEKLY OR MONTHLY ALERT, ``(rows, None)`` or ``([], (code,
    sentence))``: the chart's own daily rows, to the chart's depth, today's cut (an alert is judged on a finished week).
    ⛔ The newest finished week or month is never read short: its last session is in hand, or the provider was asked after it
    and had none (a halt). Until then the value is unknown, by name."""
    from api.services import ast_interpret as _lane
    from api.services.alert_user_series import store_ticker
    dated = [d for d in (_lane._iso_day(b.get("t")) for b in bars) if d]
    if not dated:
        return [], (NO_BARS, "the alert's own bars carry no readable date")
    today, key = _today(), store_ticker(ticker)
    span = (_dt.date.fromisoformat(dated[-1]) - _dt.date.fromisoformat(dated[0])).days
    rows, why = finished(key, today, _depth_of(span))
    if why or is_arming():
        return rows, why

    def after(iso: str) -> str:
        """The first day after the week or month ``iso`` is in."""
        d = _dt.date.fromisoformat(iso)
        return ((d.replace(day=1) + _dt.timedelta(days=32)).replace(day=1) if tf == "M"
                else d + _dt.timedelta(days=7 - d.weekday())).isoformat()
    # a week is over once its last session is (Saturday, or a holiday Friday), not only when the next one starts
    last = next((s for s in (last_session(after(d)) for d in reversed(dated)) if s < today), None)
    if last and day_of(rows[-1]["t"]) < last and (asked_on(key) or "") <= last:
        return [], (NOT_FINISHED, "UCT has not yet confirmed %s's daily bars through %s" % (key, last))
    return rows, None


def stale_series(now: float, alerts: Sequence[Mapping[str, Any]]) -> List[str]:
    """The tickers whose daily series an armed alert reads and whose last finished day the provider has not been asked
    about since it ended: what ``alert_bars_freshness`` asks for, once each new day."""
    from api.services import alert_user_series as aus
    from api.services import bars_fetch, bars_sqlite
    from api.services.ast_interpret import is_below_a_day
    wanted = set()
    for a in alerts or []:
        fn = aus.USER_FUNCS.get(aus.scoped_key(a.get("user_id"), str(a.get("indicator") or "")))
        reads = getattr(fn, "reads_daily", None)
        # (2026-12-22) a monthly read on a weekly alert is computed on the days too (`days_inside`)
        if reads is None and str(a.get("tf") or "").strip().upper() == "W":
            reads = getattr(fn, "reads_months", None)
        # and a week or month below a day (`alert_user_series._finished_periods_frame`)
        if reads is None and getattr(fn, "reads_periods", False) and is_below_a_day(a.get("tf")):
            reads = ()
        if reads is not None:
            wanted.update(aus.store_ticker(str(t or a.get("sym") or "").strip().upper()) for t in ("",) + tuple(reads))
    last = last_session(day_of(float(now)))
    out = []
    for t in sorted(w for w in wanted if w and not crypto_rows.pair_shaped(w)):      # (a coin's days: `crypto_bars`)
        newest, at = day_of(bars_sqlite.get_last_ts(t, "D")), bars_fetch.tail_verified_through(t, "D")
        if newest and at and newest >= last and day_of(float(at)) > last:
            continue
        # asked and still without it (a halt, a provider behind): again, but not every minute
        if not at or now - float(at) >= ASK_AGAIN_S:
            out.append(t)
    return out


def last_session(today: str) -> str:
    """The last market session before ``today`` (ISO)."""
    from api.services.bars_fetch import _is_trading_day_ymd
    d = _dt.date.fromisoformat(today) - _dt.timedelta(days=1)
    for _ in range(10):
        if _is_trading_day_ymd(d):
            break
        d -= _dt.timedelta(days=1)
    return d.isoformat()
