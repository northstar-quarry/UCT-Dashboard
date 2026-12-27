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

r19 B4 (v6.21), context chips from the existing authorities (never recomputed here):
  * RS line     (item 5) the latest RS line 52-week high (``relative_strength.last_rs_high`` over the same columns: the
                blue dot, and whether it came before price) while it is RS_RECENT sessions old or newer, dated; else the
                divergence: price closed at its 52-week high (the authority's ``pxNH``) while the RS line sat RS_DIV_PCT+
                under its own 52-week high, for RS_DIV_SESSIONS sessions after that day, unless the RS line makes a new
                high since. Both read the authority's columns and lookback; nothing here defines an RS line.
  * Market      (item 7) ``breadth_monitor.get_history`` (the Breadth Monitor's rows: ``is_ftd``, the O'Neil
                follow-through day, and ``qqq_dist_days`` / ``spy_dist_days``, the Morning Wire's distribution count) and
                the held regime label (``voice_regime_held.held_regime`` + ``voice_regime_classifier.label_of``; latest
                session only, never computed here). Power trend: the stock's own is drawn by v6/concepts.py (owner 12/09 reversed the 2026-04-17 direction).
  * Group       (item 12) GRPS's held answer (``group_stats.held_answer``): the industry's name, its rank change over 4
                weekly points (``read_group_fields``' own ``group_rank_chg_4w``) and its breadth shares (over the 50- and
                200-day, within 5% of the 52-week high). Leaders setting up: the group's members on the nightly
                "at a trigger" list (``state.scan``, the Tonight list's own read) with an RS rating of LEADER_RS+.
  Each is read once per session per MARKET_TTL_S / GROUP_TTL_S (module caches), never per chart. A fact that is not
  held is left out (no empty chip); one older than the chart by more than STALE_SESSIONS says its date.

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
# r19 B4 (v6.21)
RS_RECENT = 5             # an RS line 52-week high this many sessions back (or fewer) still reads, with its date
RS_DIV_PCT = 3.0          # price at its 52-week high while the RS line is this far (%) under its own 52-week high ...
RS_DIV_SESSIONS = 10      # ... reads for this many sessions after that day (unless the RS line makes a new high since)
MARKET_SESSIONS = 90      # breadth rows read (the Monitor's own default window: one shared 5-minute cache entry); an FTD in them is said
MARKET_TTL_S = 900.0      # the market read is kept this long per day asked (one read per 15 min, not per chart)
STALE_SESSIONS = 1        # a held market / group / leaders read more sessions behind the chart than this says its date
LEADER_RS = 80            # a group member with an RS rating this high is a leader
LEADERS_MAX = 3           # at most this many leaders are named
TITLE_MAX = 160           # an item's hover sentence (contract.HOVER_TEXT_MAX)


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


def _off_high(rs: list, k: int, lookback: int) -> Optional[float]:
    """How far (%) the RS line at session k sits under its own high of the `lookback` sessions ending at k (the
    authority's lookback, its own values). None without a value at k."""
    if k < 0 or rs[k] is None:
        return None
    hi = max((x for x in rs[max(0, k - lookback + 1):k + 1] if x is not None), default=None)
    return round(100.0 * (1.0 - rs[k] / hi), 1) if hi else None


def rs_line(bars: list, bench: Optional[dict] = None, spy_bars: Optional[list] = None,
            cols: Optional[dict] = None) -> Optional[dict]:
    """The RS line facts from the ONE RS authority (r19 B1: this replaced a v4 copy with its own 0.999 tolerance and
    63-bar lookback): at a 52-week new high (rsNH), and "before price" (rsNHbeforePx: an RS new high while price is
    not within 2% of its own). None with fewer than RS_LINE_MIN shared sessions or no benchmark.
    r19 B4: `last_high` (the latest rsNH: the blue dot, its date, before price or with it, sessions ago, read by the
    authority's own ``last_rs_high``), `off_high_pct` (the line under its 52-week high now) and `divergence` (price at
    its 52-week high, the line RS_DIV_PCT+ under its own, in the last RS_DIV_SESSIONS sessions, no RS new high since)."""
    if cols is None or len(cols.get("rsLine") or []) != len(bars):
        cols = rs_columns(bars, bench, spy_bars)       # r19 B2: the pipeline's columns when they align, else compute
    if not cols:
        return None
    v = [x for x in cols["rsLine"] if x is not None]
    if len(v) < RS_LINE_MIN:
        return None
    m1 = round(100.0 * (v[-1] / v[-22] - 1.0), 1) if len(v) > 21 else None
    out = {"new_high": cols["rsNH"][-1] == 1.0, "leads_price": cols["rsNHbeforePx"][-1] == 1.0,
           "vs_spy_1m_pct": m1, "sessions": len(v), "last_high": None, "off_high_pct": None, "divergence": None}
    try:
        from api.services import relative_strength as RS
    except Exception:  # noqa: BLE001  columns handed in without the module (never in the product): the B1 facts only
        return out
    rs, n, L = cols["rsLine"], len(bars), RS.DEFAULT_LOOKBACK
    lh = RS.last_rs_high(cols, [b["t"] for b in bars])
    if lh:
        out["last_high"] = {"d": lh["time"], "before_price": bool(lh["beforePrice"]), "ago": lh["barsAgo"]}
    out["off_high_pct"] = _off_high(rs, n - 1, L)
    nh, px = cols.get("rsNH") or [], cols.get("pxNH") or []
    last_nh = lh["index"] if lh else -1
    for k in range(n - 1, max(-1, n - 1 - RS_DIV_SESSIONS), -1):
        if k <= last_nh:
            break                                       # the RS line made a new high since: no divergence
        if k < len(px) and px[k] == 1.0 and nh[k] != 1.0:
            off = _off_high(rs, k, L)
            if off is not None and off >= RS_DIV_PCT:
                out["divergence"] = {"d": bars[k]["t"], "rs_off_pct": off, "ago": n - 1 - k}
                break
    return out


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
    unit = (lambda k: 1.0) if C.COIN.get() else (lambda k: S.c[k])      # a coin's volume is in dollars already
    xs = [unit(k) * S.v[k] for k in range(max(0, S.n - n), S.n) if S.v[k] > 0]
    if not xs:
        return None
    k = S.n - 1
    return {"avg": round(sum(xs) / len(xs)), "last": round(unit(k) * S.v[k]), "n": len(xs)}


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


def _stale_suffix(held: Optional[str], day: Optional[str]) -> str:
    """" (as of 12/4)" when a held read is more than STALE_SESSIONS sessions behind the chart's day, else ""."""
    if not (isinstance(held, str) and isinstance(day, str)) or held >= day:
        return ""
    return " (as of %s)" % C.md(held, ref=day) if sessions_between(held, day) > STALE_SESSIONS else ""


def _rs_line_item(rl: dict, day: str) -> Optional[tuple]:
    """(text, title, dot) for the RS line, or None: the latest 52-week high while RS_RECENT sessions old or newer (the
    blue dot), else the divergence."""
    lh = rl.get("last_high")
    if lh and lh.get("ago") is not None and lh["ago"] <= RS_RECENT:
        base = "RS line new high before price" if lh.get("before_price") else "RS line new high"
        when = "" if lh["ago"] == 0 else " " + C.md(lh["d"], ref=day)
        title = ("The RS line (close over SPY's close) made a 52-week high %s, %s." %
                 ("today" if lh["ago"] == 0 else "on " + C.md(lh["d"], ref=day),
                  "before price reached its own" if lh.get("before_price") else "with price at its high"))
        return base + when, title, True
    if lh is None and rl.get("leads_price"):          # B1 shape (no last_high: module absent)
        return "RS line new high before price", "", True
    if lh is None and rl.get("new_high"):
        return "RS line new high", "", True
    dv = rl.get("divergence")
    if dv:
        dd = C.md(dv["d"], ref=day)
        return ("Price high %s, RS line %.1f%% under" % (dd, dv["rs_off_pct"]),
                "Price closed at a 52-week high %s while the RS line was %.1f%% under its own 52-week high." %
                (dd, dv["rs_off_pct"]), False)
    return None


def _market_item(mk: dict, day: str) -> Optional[tuple]:
    parts = []
    if mk.get("regime"):
        parts.append(mk["regime"])
    ftd = mk.get("ftd")
    if ftd:
        parts.append("FTD %s" % C.md(ftd["d"], ref=day))
    dd = mk.get("dist_days") or {}
    q = dd.get("nasdaq") if dd.get("nasdaq") is not None else dd.get("sp500")
    if q is not None:
        parts.append("%d dist. day%s" % (q, "" if q == 1 else "s"))
    if not parts:
        return None
    t = []
    if ftd:
        t.append("Follow-through day %s." % C.md(ftd["d"], ref=day))
    if dd.get("nasdaq") is not None or dd.get("sp500") is not None:
        t.append("Distribution days on the count: %s." % ", ".join(
            "%s %d" % (nm, dd[k]) for k, nm in (("nasdaq", "Nasdaq 100"), ("sp500", "S&P 500")) if dd.get(k) is not None))
    if mk.get("asof"):
        t.append("Breadth Monitor, %s." % C.md(mk["asof"], ref=day))
    return "Market: " + ", ".join(parts) + _stale_suffix(mk.get("asof"), day), " ".join(t), False


def _group_item(g: dict, day: str) -> tuple:
    text = "Group %d/%d" % (g["rank"], g["of"]) if g.get("of") else "Group #%d" % g["rank"]
    ch = g.get("chg_4w")
    if isinstance(ch, int) and ch:
        text += ", %s %d in 4w" % ("up" if ch > 0 else "down", abs(ch))
    text += _stale_suffix(g.get("asof"), day)
    t = []
    if g.get("name"):
        t.append("%s: industry rank %d%s." % (g["name"], g["rank"], " of %d" % g["of"] if g.get("of") else ""))
    br = g.get("breadth") or {}
    shares = [(k, w) for k, w in (("above50", "over the 50-day"), ("above200", "over the 200-day"),
                                   ("near_high", "within 5% of the 52-week high")) if br.get(k) is not None]
    if shares:
        t.append("Members " + ", ".join("%d%% %s" % (round(br[k]), w) for k, w in shares) + ".")
    return text, " ".join(t), False


def _leaders_item(ld: dict, day: str) -> Optional[tuple]:
    names = [x["ticker"] for x in ld.get("names") or []]
    if not names:
        return None
    text = "Leaders setting up: " + ", ".join(names) + _stale_suffix(ld.get("asof"), day)
    title = ("Group members with an RS rating of %d+ just under a Chart IQ trigger: %s." %
             (LEADER_RS, ", ".join("%s RS %d" % (x["ticker"], x["rs"]) for x in ld["names"])))
    return text, title, False


def strip(ctx: dict) -> list:
    """[{key, text, title?, dot?}] in reading order: only the facts that exist, each one plain words and digits, each
    passing the v6 text guard (common.check). Nothing that is not there is shown as "n/a". `title` is the item's hover
    sentence (<= TITLE_MAX), `dot` marks the RS line's blue dot (r19 B4)."""
    day = ctx.get("asof") or ""
    items = []
    if isinstance(ctx.get("rs_rating"), dict) and ctx["rs_rating"].get("rating") is not None:
        items.append(("rs", "RS %d" % int(ctx["rs_rating"]["rating"]), "", False))
    rl = ctx.get("rs_line")
    if rl:
        it = _rs_line_item(rl, day)
        if it:
            items.append(("rs_line",) + it)
    g = ctx.get("group")
    if g and g.get("rank"):
        items.append(("group",) + _group_item(g, day))
    ld = ctx.get("leaders")
    if ld:
        it = _leaders_item(ld, day)
        if it:
            items.append(("leaders",) + it)
    mk = ctx.get("market")
    if mk:
        it = _market_item(mk, day)
        if it:
            items.append(("market",) + it)
    er = ctx.get("earnings")
    if er:
        items.append(("earnings", "ER today" if er["days"] == 0 else "ER in %dd" % er["days"], "", False))
    if ctx.get("adr_pct") is not None:
        items.append(("adr", "ADR %.1f%%" % ctx["adr_pct"], "", False))
    st = (ctx.get("stretch") or {}).get("ema20")
    if st and st.get("pct") is not None:
        items.append(("stretch", "%s %s 20 EMA" % (_pct_text(abs(st["pct"])), "over" if st["pct"] >= 0 else "under"),
                      "", False))
    dv = ctx.get("dollar_volume")
    if dv and dv.get("avg"):
        items.append(("dollar_volume", "$Vol %s" % money(dv["avg"])[1:], "", False))
    out = []
    for key, text, title, dot in items:
        probs = C.check(text)
        if probs:                       # a word the guard refuses never reaches a member; the fact stays in the data
            logger.warning("chart_iq v6 context: %s dropped: %s", key, probs)
            continue
        it = {"key": key, "text": text}
        if title and len(title) <= TITLE_MAX and not C.check(title):
            it["title"] = title
        if dot:
            it["dot"] = True
        out.append(it)
    return out


def finish(ctx: dict) -> dict:
    """(Re)build the strip items and the line from the facts in `ctx`, in place."""
    ctx["items"] = strip(ctx)
    ctx["line"] = SEP.join(i["text"] for i in ctx["items"])
    return ctx


def build(bars: list, ticker: str, asof: Optional[str] = None, *, bench: Optional[dict] = None,
          spy_bars: Optional[list] = None, rs_rating: Optional[dict] = None, group: Optional[dict] = None,
          earnings_next=None, rs_cols: Optional[dict] = None, market: Optional[dict] = None,
          leaders: Optional[dict] = None) -> Optional[dict]:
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
        "market": market if isinstance(market, dict) else None,                                   # r19 B4
        "leaders": leaders if isinstance(leaders, dict) and leaders.get("names") else None,       # r19 B4
    }
    return finish(ctx)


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
    """{rank, of, chg_4w, name?, asof?, breadth?} from GRPS's held industry rank, latest session only. None when not held
    / not ranked. r19 B4: the industry's name, the answer's session and its breadth shares (``_group_detail``)."""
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
    out = {"rank": row["group_rank"], "of": row.get("group_rank_of"), "chg_4w": row.get("group_rank_chg_4w")}
    try:
        det = _group_detail()
    except Exception:  # noqa: BLE001  the rank alone stands
        det = None
    if det:
        name = det["of_ticker"].get(t) or det["of_ticker"].get(t.replace(".", "-")) or det["of_ticker"].get(
            t.replace("-", "."))
        blk = det["blocks"].get(name) if name else None
        if blk is not None:
            out.update(name=name, asof=det["session"], breadth=blk)
    return out


_DETAIL_CACHE: dict = {}         # "d" -> (monotonic time, {session, blocks, of_ticker, members}); r19 B4


def _cached(store: dict, key, ttl: float, make):
    now = time.monotonic()
    with _GROUP_LOCK:
        hit = store.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    val = make()
    with _GROUP_LOCK:
        if len(store) > 8:
            store.clear()
        store[key] = (now, val)
    return val


def _group_detail() -> Optional[dict]:
    """GRPS's held answer reduced to what the chips say, once per GROUP_TTL_S: {session, blocks: {industry: {above50,
    above200, near_high}}, of_ticker: {TICKER: industry}, members: {industry: [TICKER, ...]}}. None when not held."""
    def make():
        from api.services import group_stats as GS
        from api.services.screener import store_columns as SC
        ans, how = GS.held_answer()
        if how != "held" or not isinstance(ans, dict):
            return None
        blocks = {}
        for name, blk in ((ans.get("kinds") or {}).get(SC.GROUP_KIND) or {}).items():
            br = (blk or {}).get("breadth") or {}
            blocks[name] = {k: ((br.get(k) or {}).get("now") or {}).get("share")
                            for k in ("above50", "above200", "near_high")}
        of_ticker, members = {}, {}
        for tick, g in (GS._group_map() or {}).items():
            name = GS._clean((g or {}).get(SC.GROUP_KIND)) if isinstance(g, dict) else None
            if name:
                of_ticker[str(tick).upper()] = name
                members.setdefault(name, []).append(str(tick).upper())
        return {"session": str(ans.get("session") or "")[:10] or None, "blocks": blocks, "of_ticker": of_ticker,
                "members": members}
    return _cached(_DETAIL_CACHE, "d", GROUP_TTL_S, make)


# ---- r19 B4: market direction (item 7) -------------------------------------------------------------------------------

def market_from_rows(rows, asof: str, regime: Optional[str] = None) -> Optional[dict]:
    """Pure: the market chip's facts from Breadth Monitor rows (any order) on or before `asof`: the newest row's
    distribution counts (``qqq_dist_days`` -> nasdaq, ``spy_dist_days`` -> sp500), the newest follow-through day
    (``is_ftd``) among them with its age in rows, and the held regime label. None when none of it is there."""
    rs = sorted((r for r in rows or () if isinstance(r, dict) and isinstance(r.get("date"), str)
                 and r["date"][:10] <= asof), key=lambda r: r["date"])
    dd_row = next((r for r in reversed(rs) if isinstance(r.get("qqq_dist_days"), (int, float))
                   or isinstance(r.get("spy_dist_days"), (int, float))), None)
    ftd_i = next((i for i in range(len(rs) - 1, -1, -1) if rs[i].get("is_ftd") is True), None)
    if dd_row is None and ftd_i is None and not regime:
        return None

    def _n(x):
        return int(x) if isinstance(x, (int, float)) and not isinstance(x, bool) and x == x else None
    out = {"asof": (dd_row or rs[-1])["date"][:10] if rs else None, "regime": regime or None,
           "dist_days": {"nasdaq": _n(dd_row.get("qqq_dist_days")), "sp500": _n(dd_row.get("spy_dist_days"))}
           if dd_row else None,
           "ftd": {"d": rs[ftd_i]["date"][:10], "ago": len(rs) - 1 - ftd_i} if ftd_i is not None else None}
    return out


_MARKET_CACHE: dict = {}


def _held_regime_label() -> Optional[str]:
    """The regime label the classifier last stored (``voice_regime_held``: never computes, never asks a vendor), in
    the classifier's own words (``label_of``). None when nothing is held or it is the unknown sentinel."""
    try:
        from api.services import voice_regime_held as VH
        from api.services import voice_regime_classifier as VR
        got = VH.held_regime()
        if not got:
            return None
        lab = VR.label_of((got[0] or {}).get("regime"))
        return None if lab == VR.REGIME_UNKNOWN_LABEL else lab
    except Exception:  # noqa: BLE001
        return None


def read_market(asof: str, latest: bool) -> Optional[dict]:
    """The market chip's facts as of `asof` (point in time: the Breadth Monitor's window ending there; the regime label
    only for the latest session, the classifier holds no history). Cached MARKET_TTL_S per (day, latest). Fail-soft."""
    def make():
        try:
            from api.services import breadth_monitor as BM
            rows = BM.get_history(MARKET_SESSIONS, end=None if latest else asof)
        except Exception:  # noqa: BLE001  not held here: no chip
            rows = []
        return market_from_rows(rows, asof, regime=_held_regime_label() if latest else None)
    try:
        return _cached(_MARKET_CACHE, (asof, bool(latest)), MARKET_TTL_S, make)
    except Exception:  # noqa: BLE001
        return None


# ---- r19 B4: leaders in the group setting up (item 12) ---------------------------------------------------------------

_LEADERS_CACHE: dict = {}


def _at_trigger_rows() -> list:
    """The nightly "at a trigger" list (``state.scan``, the Tonight list's read, its own distance), once per
    GROUP_TTL_S. [] when no pack is installed."""
    def make():
        from api.services.chart_iq import daily as D
        from api.services.chart_iq import state as ST
        return ST.scan(at_trigger=True, max_dist_atr=D.MAX_DIST_ATR) or []
    return _cached(_LEADERS_CACHE, "rows", GROUP_TTL_S, make)


def leaders_from(rows: list, members, ticker: str, rating=None) -> Optional[dict]:
    """Pure: the group's leaders on the at-a-trigger rows: members other than `ticker` with an RS rating of LEADER_RS+
    (the row's own, else `rating(ticker, asof)`), highest rating first, at most LEADERS_MAX. None when there are none."""
    want = {str(x).upper() for x in members or ()}
    me = ticker.upper()
    picks = []
    for r in rows or ():
        t = str(r.get("ticker") or "").upper()
        if t == me or t not in want:
            continue
        rs = r.get("rs_rating")
        if rs is None and rating is not None:
            rs = (rating(t, r.get("asof")) or {}).get("rating")
        if isinstance(rs, (int, float)) and rs >= LEADER_RS:
            picks.append({"ticker": t, "rs": int(rs), "asof": r.get("asof")})
    if not picks:
        return None
    picks.sort(key=lambda x: (-x["rs"], x["ticker"]))
    return {"asof": max(p["asof"] for p in picks if p["asof"]) if any(p["asof"] for p in picks) else None,
            "names": [{"ticker": p["ticker"], "rs": p["rs"]} for p in picks[:LEADERS_MAX]], "n": len(picks)}


def read_leaders(ticker: str, group: Optional[dict], latest: bool) -> Optional[dict]:
    if not latest or not group or not group.get("name"):
        return None
    try:
        det = _group_detail()
        members = (det or {}).get("members", {}).get(group["name"])
        if not members:
            return None
        return leaders_from(_at_trigger_rows(), members, ticker, rating=read_rs_rating)
    except Exception:  # noqa: BLE001
        return None


def rehold(ctx: Optional[dict], ticker: str, latest: bool) -> Optional[dict]:
    """A copy of a context block with the market, group and leaders read again from what THIS server holds (the
    nightly pack is built on another machine, which holds none of them), and the strip rebuilt. Never raises."""
    if not isinstance(ctx, dict) or not ctx.get("asof"):
        return ctx
    try:
        out = dict(ctx)
        day = out["asof"]
        g = read_group(ticker, day, latest)
        out["group"] = g
        out["leaders"] = read_leaders(ticker, g, latest)
        out["market"] = read_market(day, latest)
        return finish(out)
    except Exception:  # noqa: BLE001
        logger.exception("chart_iq v6 context rehold failed for %s", ticker)
        return ctx
