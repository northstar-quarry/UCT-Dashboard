"""Chart IQ v6 context strip (ROADMAP item 3): the leadership facts a swing trader screens on before drawing a line, as
plain numbers under the read. Never a score, never a forecast, never a warning word.

    RS 94 · RS line new high before price · Group 12/197 · ER in 9d · ADR 4.1% · 6.2% over 20 EMA · $Vol 85M

HELD DATA ONLY (no vendor call on the request path). Each fact comes from ONE authority and is derived, never restated:
  * RS rating   the nightly IBD-style rating the chart's own RS pane prints (``screener.rs_history``, column ``ibd``),
                read point in time: the stored session on or before the as-of day, and only when it is fresh for that
                day (``RS_FRESH_DAYS``). Its digits are the table's, untouched.
  * RS line     ``relative_strength.compute_phase1_columns`` (the chart's RS pane, the screener and the alerts read the
                same columns): at a 52-week new high (rsNH), and "before price" (rsNHbeforePx).
  * Group       GRPS's held industry rank (``screener.store_columns.read_group_fields``, the Screener's Industry Group
                Rank column), for the LATEST session only: the held answer is not point in time, and its own session
                check withholds it when it is ahead of or too far behind the day asked.
  * ER clock    the next confirmed report date (``pipeline.earnings_calendar``) in calendar days and in sessions.
  * ADR / ATR%  ADR = mean (high / low - 1) over the last 20 sessions; ATR% = Wilder 14 ATR over the close (the same
                ``S.atr`` every v6 area reads). ATR% is carried as a number only; the member text shows ADR.
  * Stretch     distance of the close from the 10 / 20 EMA and the 50 SMA, in percent and in ATR, off the SAME Series
                the cycle area builds (``common.build``: ``S.e10``, ``S.e20``, ``S.s50``, ``S.atr``). Member text says
                "% over the 20 EMA" (BUILD-PLAN 1.4: ATR is internal; cycle.py words its stretch the same way and its
                ``_pct`` formats this one).
  * $ volume    mean close x volume over the last 50 sessions, and the last session's.

``build`` is pure (bars + the held inputs -> the dict); the ``read_*`` helpers are the held reads, each fail-soft
(None, never an exception). The pipeline attaches the result as ``payload["context"]`` (contract OPTIONAL key).
"""
from __future__ import annotations

import datetime as _dt
import logging
import threading
import time
from typing import Optional

from . import common as C

logger = logging.getLogger(__name__)

# ---- knobs ---------------------------------------------------------------------------------------------------------------
RS_LINE_MIN = 70          # sessions with a SPY close needed before the RS line says anything
ADR_N = 20                # ADR window (sessions)
DVOL_N = 50               # $ volume window (sessions)
RS_FRESH_DAYS = 7         # a stored RS rating older than this (calendar days) before the as-of day is not shown
GROUP_TTL_S = 900.0       # the whole-universe group read is kept this long per session (one read per 15 min, not per chart)
SEP = " · "


# ---- pure arithmetic ------------------------------------------------------------------------------------------------------

def rs_columns(bars: list, bench: Optional[dict] = None, spy_bars: Optional[list] = None) -> Optional[dict]:
    """THE RS line's columns (``relative_strength.compute_phase1_columns``: rsLine, rsNH, rsNHbeforePx, ...), aligned to
    `bars`. The benchmark is SPY's bars, or a {date: close} map. None without one or when the module is not installed."""
    if spy_bars is None and bench:
        spy_bars = [{"t": t, "c": c} for t, c in sorted(bench.items())]
    if not spy_bars or not bars:
        return None
    try:
        from api.services import relative_strength as RS
    except Exception:  # noqa: BLE001  the lab's engine copy carries only chart_iq
        return None
    return RS.compute_phase1_columns(bars, spy_bars)


def rs_line(bars: list, bench: Optional[dict] = None, spy_bars: Optional[list] = None,
            cols: Optional[dict] = None) -> Optional[dict]:
    """The RS line facts from the ONE RS authority (r19 B1: this replaced a v4 copy with its own 0.999 tolerance and
    63-bar lookback): at a 52-week new high (rsNH), and "before price" (rsNHbeforePx: an RS new high while price is
    not within 2% of its own). None with fewer than RS_LINE_MIN shared sessions or no benchmark."""
    if cols is None or len(cols.get("rsLine") or []) != len(bars):
        cols = rs_columns(bars, bench, spy_bars)       # r19 B2: the pipeline's columns when they align, else compute
    if not cols:
        return None
    v = [x for x in cols["rsLine"] if x is not None]
    if len(v) < RS_LINE_MIN:
        return None
    m1 = round(100.0 * (v[-1] / v[-22] - 1.0), 1) if len(v) > 21 else None
    return {"new_high": cols["rsNH"][-1] == 1.0, "leads_price": cols["rsNHbeforePx"][-1] == 1.0,
            "vs_spy_1m_pct": m1, "sessions": len(v)}


def adr_pct(S: C.Series, n: int = ADR_N) -> Optional[float]:
    """Average daily range in percent: mean of (high / low - 1) over the last n sessions (``common.adr_pct_at``, the
    one ADR the pinned / extreme guards and the fact row read)."""
    x = C.adr_pct_at(S.h, S.l, S.n - 1, n) if S.n else None
    return round(x, 2) if x is not None else None


def atr_pct(S: C.Series) -> Optional[float]:
    k = S.n - 1
    return round(100.0 * S.atr[k] / S.c[k], 2) if S.n and S.c[k] > 0 else None


def stretch(S: C.Series) -> dict:
    """Signed distance of the last close from the 10 / 20 EMA and the 50 SMA: percent of the average, and ATRs."""
    k = S.n - 1
    c, a = S.c[k], S.atr[k]
    out = {}
    for name, ser in (("ema10", S.e10), ("ema20", S.e20), ("sma50", S.s50)):
        m = ser[k] if ser else None
        if not m:
            out[name] = None
            continue
        out[name] = {"value": C.rp(m), "pct": round(100.0 * (c / m - 1.0), 2), "atr": round((c - m) / a, 2) if a else None}
    return out


def dollar_volume(S: C.Series, n: int = DVOL_N) -> Optional[dict]:
    xs = [S.c[k] * S.v[k] for k in range(max(0, S.n - n), S.n) if S.v[k] > 0]
    if not xs:
        return None
    k = S.n - 1
    return {"avg": round(sum(xs) / len(xs)), "last": round(S.c[k] * S.v[k]), "n": len(xs)}


def sessions_between(a: str, b: str) -> int:
    """Weekday sessions after day a up to and including day b (exchange holidays are not known here)."""
    d0, d1 = _dt.date.fromisoformat(a), _dt.date.fromisoformat(b)
    n, d = 0, d0
    while d < d1:
        d += _dt.timedelta(days=1)
        if d.weekday() < 5:
            n += 1
    return n


def earnings_clock(asof: str, nxt) -> Optional[dict]:
    """{date, timing, days, sessions} for the next report on or after `asof` (`nxt` a date string or a
    {date, timing} dict), None without one or when it is already behind `asof`."""
    if isinstance(nxt, dict):
        d, timing = nxt.get("date"), nxt.get("timing")
    else:
        d, timing = nxt, None
    if not (isinstance(d, str) and len(d) >= 10) or d[:10] < asof:
        return None
    d = d[:10]
    days = (_dt.date.fromisoformat(d) - _dt.date.fromisoformat(asof)).days
    return {"date": d, "timing": timing if timing in ("bmo", "amc") else None, "days": days,
            "sessions": sessions_between(asof, d)}


def money(x: float) -> str:
    x = float(x)
    for div, suf in ((1e9, "B"), (1e6, "M"), (1e3, "K")):
        if x >= div:
            v = x / div
            return "$%s%s" % (("%.1f" % v) if v < 10 else ("%d" % round(v)), suf)
    return "$%d" % round(x)


def _pct_text(x: float) -> str:
    from .cycle import _pct            # the cycle area's own percent format, so the strip and the read say it alike
    return _pct(1.0 + x / 100.0, 1.0)


def strip(ctx: dict) -> list:
    """[{key, text}] in reading order: only the facts that exist, each one plain words and digits, each passing the v6
    text guard (common.check). Nothing that is not there is shown as "n/a"."""
    items = []
    if isinstance(ctx.get("rs_rating"), dict) and ctx["rs_rating"].get("rating") is not None:
        items.append(("rs", "RS %d" % int(ctx["rs_rating"]["rating"])))
    rl = ctx.get("rs_line")
    if rl:
        if rl.get("leads_price"):
            items.append(("rs_line", "RS line new high before price"))
        elif rl.get("new_high"):
            items.append(("rs_line", "RS line new high"))
    g = ctx.get("group")
    if g and g.get("rank"):
        items.append(("group", "Group %d/%d" % (g["rank"], g["of"]) if g.get("of") else "Group #%d" % g["rank"]))
    er = ctx.get("earnings")
    if er:
        items.append(("earnings", "ER today" if er["days"] == 0 else "ER in %dd" % er["days"]))
    if ctx.get("adr_pct") is not None:
        items.append(("adr", "ADR %.1f%%" % ctx["adr_pct"]))
    st = (ctx.get("stretch") or {}).get("ema20")
    if st and st.get("pct") is not None:
        items.append(("stretch", "%s %s 20 EMA" % (_pct_text(abs(st["pct"])), "over" if st["pct"] >= 0 else "under")))
    dv = ctx.get("dollar_volume")
    if dv and dv.get("avg"):
        items.append(("dollar_volume", "$Vol %s" % money(dv["avg"])[1:]))
    out = []
    for key, text in items:
        probs = C.check(text)
        if probs:                       # a word the guard refuses never reaches a member; the fact stays in the data
            logger.warning("chart_iq v6 context: %s dropped: %s", key, probs)
            continue
        out.append({"key": key, "text": text})
    return out


def build(bars: list, ticker: str, asof: Optional[str] = None, *, bench: Optional[dict] = None,
          spy_bars: Optional[list] = None, rs_rating: Optional[dict] = None, group: Optional[dict] = None,
          earnings_next=None, rs_cols: Optional[dict] = None) -> Optional[dict]:
    """The context block for one chart as of one day. `bars` are the pipeline's daily bars (cleaned and cut at `asof`
    here, as compose does); the rest are the held reads (None = not held, the fact is left out). None when there
    are no bars."""
    raw = C.cut(C.clean(bars or []), asof)
    if not raw:
        return None
    S = C.build(raw)
    day = raw[-1]["t"]
    ctx = {
        "asof": day,
        "rs_rating": rs_rating if isinstance(rs_rating, dict) and rs_rating.get("rating") is not None else None,
        "rs_line": rs_line(raw, bench, spy_bars, cols=rs_cols) if ticker.upper() != "SPY" else None,
        "group": group if isinstance(group, dict) and group.get("rank") else None,
        "earnings": earnings_clock(day, earnings_next) if earnings_next else None,
        "adr_pct": adr_pct(S),
        "atr_pct": atr_pct(S),
        "stretch": stretch(S),
        "dollar_volume": dollar_volume(S),
    }
    ctx["items"] = strip(ctx)
    ctx["line"] = SEP.join(i["text"] for i in ctx["items"])
    return ctx


# ---- held reads (fail-soft; never a vendor call) -------------------------------------------------------------------------

def read_rs_rating(ticker: str, asof: str) -> Optional[dict]:
    """{rating, asof} from the nightly rating table: the stored session on or before `asof`, None when absent, unrated or
    older than RS_FRESH_DAYS before `asof`."""
    try:
        from api.services.screener import rs_history
        rows = rs_history.rating_series(ticker, upto=asof, limit=1)
    except Exception:  # noqa: BLE001  a missing table never takes the chart down
        return None
    if not rows:
        return None
    sess, rating = rows[-1]
    try:
        age = (_dt.date.fromisoformat(asof) - _dt.date.fromisoformat(str(sess)[:10])).days
    except ValueError:
        return None
    if rating is None or age < 0 or age > RS_FRESH_DAYS:
        return None
    return {"rating": int(rating), "asof": str(sess)[:10]}


_GROUP_LOCK = threading.Lock()
_GROUP_CACHE: dict = {}          # session -> (monotonic time, {TICKER: {group_rank, group_rank_of, group_rank_chg_4w}})


def _group_map(session: str) -> dict:
    now = time.monotonic()
    with _GROUP_LOCK:
        hit = _GROUP_CACHE.get(session)
        if hit and now - hit[0] < GROUP_TTL_S:
            return hit[1]
    from api.services import group_stats as GS
    from api.services.screener import store_columns as SC
    targets = list(GS._group_map().keys())
    got = SC.read_group_fields(targets, session=_dt.date.fromisoformat(session)) or {}
    with _GROUP_LOCK:
        _GROUP_CACHE.clear()
        _GROUP_CACHE[session] = (now, got)
    return got


def read_group(ticker: str, asof: str, latest: bool) -> Optional[dict]:
    """{rank, of, chg_4w} from GRPS's held industry rank, latest session only. None when not held / not ranked."""
    if not latest:
        return None
    try:
        m = _group_map(asof)
    except Exception:  # noqa: BLE001
        return None
    t = ticker.upper()
    row = m.get(t) or m.get(t.replace(".", "-")) or m.get(t.replace("-", "."))
    if not row or not isinstance(row.get("group_rank"), int):
        return None
    return {"rank": row["group_rank"], "of": row.get("group_rank_of"), "chg_4w": row.get("group_rank_chg_4w")}
