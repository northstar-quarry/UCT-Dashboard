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
  481.63 from the open). The forming day is built from the alert's OWN regular-session bars of the day up to the newest
  (open first, high max, low min, close last, volume summed: ``forming_row``). Another symbol's day as it forms is not in
  hand (the alert holds only its own bars): refused by name. A read of the last finished day never sees it.
* ⛔ A STORED DAY IS FINISHED ONLY WHEN THE PROVIDER WAS ASKED ON A LATER DAY. The store keeps a day as it was last read: one
  read at 11:00 is keyed as the whole day, and the next morning its high would be taken for the prior day's. The answer's
  instant is the series' ``verified_through``; ``alert_bars_freshness`` asks once each new day for the series armed alerts
  read. Until then the value is unknown, by name, never yesterday's unfinished one.
"""
from __future__ import annotations

import datetime as _dt
import threading
from contextlib import contextmanager
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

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


def depth_for(bars: Sequence[Mapping[str, Any]]) -> int:
    """``useCalcFrames.js::frameDepthFor('D', bars)``."""
    ends = [_seconds(b.get("t")) for b in (bars[0], bars[-1])] if bars else []
    days = (ends[1] - ends[0]) / 86400.0 if len(ends) == 2 and None not in ends and ends[1] > ends[0] else 0.0
    need = days * 5 / 7 + FRAME_WARMUP
    return next((d for d in FRAME_DEPTHS if d >= need), FRAME_DEPTHS[-1])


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


def finished(ticker: str, day: str, depth: int) -> Tuple[List[Dict[str, Any]], Optional[Tuple[str, str]]]:
    """``(rows, None)``: the daily rows before ``day``, the newest proven finished; or ``([], (code, sentence))``."""
    rows = [r for r in daily_rows(ticker, depth) if (day_of(r.get("t")) or day) < day]
    if not rows:
        return [], (NO_BARS, "UCT holds no finished daily bars for %s just now" % ticker)
    newest, asked = day_of(rows[-1]["t"]), asked_on(ticker)
    if not getattr(_ARMING, "on", False) and (asked is None or asked <= newest):
        return [], (NOT_FINISHED, "UCT has not yet confirmed %s's finished bar for %s" % (ticker, newest))
    return rows, None


#: the regular session, New York minutes: the day a daily bar is
_SESSION = (9 * 60 + 30, 16 * 60)


def forming_row(bars: Sequence[Mapping[str, Any]], day: str) -> Optional[Dict[str, Any]]:
    """The day ``day`` as it forms, from the alert's own intraday bars of its regular session up to the newest: ``{t, o, h,
    l, c, v}`` (``t`` the ISO day), or None when none is held yet (before the open)."""
    from zoneinfo import ZoneInfo
    ny = ZoneInfo("America/New_York")
    row: Optional[Dict[str, Any]] = None
    for b in bars or []:
        sec = _seconds(b.get("t"))
        if sec is None or day_of(b.get("t")) != day:
            continue
        at = _dt.datetime.fromtimestamp(sec, ny)
        if not (_SESSION[0] <= at.hour * 60 + at.minute < _SESSION[1]):
            continue
        o, h, lo, c, v = (b.get(k) for k in ("o", "h", "l", "c", "v"))
        num = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool) and x == x  # noqa: E731
        if row is None:
            row = {"t": day, "o": o if num(o) else None, "h": h if num(h) else None, "l": lo if num(lo) else None,
                   "c": c if num(c) else None, "v": v if num(v) else 0}
            continue
        if num(h):
            row["h"] = h if row["h"] is None else max(row["h"], h)
        if num(lo):
            row["l"] = lo if row["l"] is None else min(row["l"], lo)
        if num(c):
            row["c"] = c
        if num(v):
            row["v"] += v
    return row


def frame_for(sym: str, others: Sequence[str], data_reads: Sequence[str], bars: Sequence[Mapping[str, Any]],
              forming: bool = False, forming_others: Sequence[str] = ()):
    """``({"bars", "symbols", "newestFinal"}, None)`` for ``ast_interpret`` (``opts["frames"]["D"]``), or
    ``(None, (code, sentence))``. ``others``: the other symbols its daily reads name; ``data_reads``: the UCT data reads
    among them, placed on these daily bars as on a daily chart. One read not in hand and nothing is computed.
    ``forming``: a read of the day the bar is inside is among them, so the alert's own day as it forms is handed over too
    (``forming_row``; ``newestFinal`` is then False). ``forming_others``: another symbol read that way, refused by name."""
    from api.services import ast_data_supply
    from api.services.alert_user_series import store_ticker
    day = day_of(bars[-1].get("t")) if bars else None
    if day is None:
        return None, (NO_BARS, "the alert's own bars carry no readable time")
    depth = depth_for(bars)
    own, why = finished(store_ticker(sym), day, depth)
    if why:
        return None, why
    if forming_others:
        return None, (NOT_FINISHED, "this indicator reads %s's day as it forms, built from that symbol's own bars of the day, "
                                    "and this alert holds only %s's" % (", ".join(sorted(forming_others)), sym))
    today = forming_row(bars, day) if forming else None
    if today is not None:
        own = own + [today]
    symbols: Dict[str, list] = {}
    for t in others:
        symbols[t], why = finished(store_ticker(t), day, depth)
        if why:
            return None, why
    if data_reads:
        got, refused = ast_data_supply.supply(data_reads, own, tf="D", symbol=sym)
        if refused:
            return None, next(iter(refused.values()))
        symbols.update(got)
    return {"bars": own, "symbols": symbols, "newestFinal": today is None}, None


def stale_series(now: float, alerts: Sequence[Mapping[str, Any]]) -> List[str]:
    """The tickers whose daily series an armed alert reads and whose last finished day the provider has not been asked
    about since it ended: what ``alert_bars_freshness`` asks for, once each new day."""
    from api.services import alert_user_series as aus
    from api.services import bars_fetch, bars_sqlite
    wanted = set()
    for a in alerts or []:
        fn = aus.USER_FUNCS.get(aus.scoped_key(a.get("user_id"), str(a.get("indicator") or "")))
        reads = getattr(fn, "reads_daily", None)
        if reads is not None:
            wanted.update(aus.store_ticker(str(t or a.get("sym") or "").strip().upper()) for t in ("",) + tuple(reads))
    last = last_session(day_of(float(now)))
    out = []
    for t in sorted(w for w in wanted if w):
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
