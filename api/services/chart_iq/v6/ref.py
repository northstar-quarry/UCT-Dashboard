"""Chart IQ v6 area `ref`: reference lines (r19 B3, v6.20). Anchored VWAP (item 4) and weekly levels on the daily (item 13).

Not an independent area: it reads what the other areas found (the catalysts the pattern area names, the current base,
the drawn S/R levels), so compose calls `build(S, ctx, areas)` after the cross-area rules and before the plan. It has no
`find` (compose's area loop gives it nothing); its marks then ride the normal sensitivity ladder (BUDGET["sens"]["ref"]).

  AVWAP   at most two lines, each the ONE AVWAP authority (api.services.indicator_compute.compute_avwap_raw: cumulative
          typical price x volume from the anchor session, daily bars; never a second formula here):
            event   from the latest PEG / ER Gapper / HVE session in the window (pattern._events: the same catalysts the
                    pattern area names, memoised on the Series, so one reading);
            anchor  from the 52-week high while the close is 8%+ under it and not more than 5% over that line (a
                    correction: the line to reclaim, everyone who bought since the high is under water), else from the base's low (the lowest low since
                    the 52-week high, else of the last 63 sessions; "undercut low" when it took out a swing low of the
                    40 sessions before it and price closed back over that swing low). Read from price alone, so the
                    choice and the anchor move only when price does. A second line that says the same thing as the
                    first (same anchor, or within 0.25 ATR of it today) is not drawn.
          A split artefact never anchors one: compose reads only the sessions after a data break, and a suspect session
          (pattern._suspects: a split not adjusted, a bad print) is never the 52-week high or a catalyst.
  W       the weekly swing levels on the daily (TrendSpider's convention: dashed, tagged W, at most 2), from the ONE weekly
          resample authority (api.services.bars_fetch._resample_weekly_iso). A weekly swing high (low) is a COMPLETED
          week's high (low) over (under) the two weeks each side, with no completed weekly close through it since; the
          latest high and the latest low within W_REACH (latest, not nearest: the pick changes only when a week does),
          each labelled by the side of the close it sits on. The running week is never judged (a Friday
          bar completes it). The line is ANCHORED ON THE DAILY BAR THAT MADE THE WEEK'S EXTREME, never the weekly bar's
          date (the weekly bar is dated the calendar Friday: a holiday, or a day after the as-of in the running week;
          TrendSpider's documented bug snapped a daily anchor to the next weekly candle). A weekly level within
          max(W_MERGE_ATR ATR, 1%) of a default-level S/R level or the pivot JOINS it (detail.weekly + a hover
          sentence): never a second line at that price. A level-4/5 S/R extra at that price gives way to the W line
          instead (it is dropped from the extras): the extras never move what the default level draws.
  Plan    plan.py's "AVWAP reclaim" trigger candidate reads these marks (detail.kind "avwap").

Sensitivity (BUDGET["sens"]["ref"] = [1, 2, 3, 4, 4]): the event AVWAP first, the anchored AVWAP, then one weekly level
(the weekly swing high when there is one: it does not change as price wiggles), the other weekly level at level 4.
"""
from __future__ import annotations

import calendar
import datetime as _dt
import logging
from typing import Optional

from . import common as C
from . import contract as K

logger = logging.getLogger(__name__)

AREA = "ref"
EVENT_KINDS = {"PEG": "PEG", "ER Gapper": "ER Gapper", "HVE": "HVE"}       # never "ER gap down", never "EP"
HI_LOOK = 252                 # the 52-week high
HI_MIN_AGE = 5                # a high this recent is where price is: no line from it
HI_DD = 0.08                  # the high's line while the close is this far under the 52-week high (a correction: the line
                              # to reclaim); nearer the high, the base low's line (the support). Drawdown, not a cross of
                              # the line itself: it moves slowly, so the choice does not flip on a close or two (r19 B3
                              # rotation: choosing by "2 of 3 closes under the line" flickered on 3 of 200 charts)
HI_OVER = 0.05                # ... and the close is under that line or at most this far over it (a stock far over the
                              # high's line is past it: its base low's line is the one that matters)
SWING_LOOK = 63
UNDERCUT_LOOK = 40            # the base low "undercut" a swing low of the 40 sessions before it ...
UNDERCUT_GAP = 3              # ... at least 3 sessions earlier, and price closed back over that swing low
SAME_LINE_ATR = 0.25          # two AVWAPs this close today are one line
MIN_PTS = 2
PRI = {"event": 90, "anchor": 80, "w1": 70, "w2": 60}

W_LOOK_WEEKS = 104            # two years of weekly bars
W_F = 2                       # a weekly swing: over (under) the 2 weeks each side
W_REACH = 0.20                # a weekly level this far from the close is not drawn
W_MERGE_ATR = 0.5             # ... and this near a drawn S/R level / the pivot it joins it
W_MERGE_PCT = 0.01

ANCHOR_WORDS = {"peg": "PEG", "er": "ER Gapper", "hve": "HVE", "52w-high": "52w high", "undercut-low": "undercut low",
                "base-low": "base low"}
ANCHOR_HOVER = {"peg": "the PEG", "er": "the ER Gapper", "hve": "the HVE session", "52w-high": "the 52-week high",
                "undercut-low": "the undercut low", "base-low": "the base low"}
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

_AUTH: dict = {}


# ---- the two authorities (lazy: a heavy import, and the pod has both loaded already) ----------------------------------

def avwap_fn():
    """indicator_compute.compute_avwap_raw, or None when it cannot be imported (logged once)."""
    if "avwap" not in _AUTH:
        try:
            from api.services.indicator_compute import compute_avwap_raw as f
        except Exception:  # noqa: BLE001  no authority, no line: never a local formula
            logger.warning("chart_iq v6 ref: the AVWAP authority is not importable; no AVWAP lines")
            f = None
        _AUTH["avwap"] = f
    return _AUTH["avwap"]


def weekly_fn():
    """bars_fetch._resample_weekly_iso, or None when it cannot be imported (logged once)."""
    if "weekly" not in _AUTH:
        try:
            from api.services.bars_fetch import _resample_weekly_iso as f
        except Exception:  # noqa: BLE001
            logger.warning("chart_iq v6 ref: the weekly resample authority is not importable; no weekly levels")
            f = None
        _AUTH["weekly"] = f
    return _AUTH["weekly"]


# ---- helpers ----------------------------------------------------------------------------------------------------------

def _day(d: str, asof: str) -> str:
    s = "%s %d" % (_MONTHS[int(d[5:7]) - 1], int(d[8:10]))
    return s if d[:4] == asof[:4] else "%s, %s" % (s, d[:4])


def _epoch(d: str) -> int:
    return calendar.timegm(_dt.date.fromisoformat(d).timetuple())


def avwap_series(S, j0: int, k: int) -> Optional[list]:
    """The authority's AVWAP from session j0 through k (aligned to j0..k; None where it has no value), else None."""
    f = avwap_fn()
    if f is None or j0 > k:
        return None
    bars = [{"t": _epoch(S.t(j)), "h": S.h[j], "l": S.l[j], "c": S.c[j], "v": S.v[j]} for j in range(j0, k + 1)]
    try:
        vals = f(bars, _epoch(S.t(j0)))
    except Exception:  # noqa: BLE001
        logger.exception("chart_iq v6 ref: AVWAP authority failed")
        return None
    if not vals or vals[-1] is None:
        return None
    return list(vals)


def _suspects(S) -> set:
    try:
        from . import pattern as P
        return P._suspects(S)
    except Exception:  # noqa: BLE001
        return set()


def _events(S, ctx) -> list:
    try:
        from . import pattern as P
        return P._events(S, ctx)
    except Exception:  # noqa: BLE001
        logger.exception("chart_iq v6 ref: catalyst read failed")
        return []


# ---- AVWAP ------------------------------------------------------------------------------------------------------------

def event_anchor(S, ctx) -> Optional[tuple]:
    """(k, key) of the latest PEG / ER Gapper / HVE session in the window, at least one session before the as-of."""
    k = ctx.k
    best = None
    for e in _events(S, ctx):
        j = e.get("k")
        if e.get("kind") not in EVENT_KINDS or not isinstance(j, int) or j < ctx.w0 or j > k - 1:
            continue
        if best is None or j > best[0]:
            best = (j, {"PEG": "peg", "ER Gapper": "er", "HVE": "hve"}[e["kind"]])
    return best


def high_anchor(S, ctx) -> Optional[int]:
    """The 52-week high's session (the latest of equal highs), suspect sessions left out; None when it is too recent."""
    k = ctx.k
    sus = _suspects(S)
    look = [j for j in range(max(0, k - HI_LOOK + 1), k + 1) if j not in sus]
    if not look:
        return None
    j = max(look, key=lambda i: (S.h[i], i))
    return j if k - j >= HI_MIN_AGE else None


def low_anchor(S, ctx, j_hi: Optional[int]) -> Optional[tuple]:
    """(k, key): the base's low, read from price alone so it moves only when price makes a new low: the lowest low since
    the 52-week high (the correction the base is), else of the last SWING_LOOK sessions. It is an "undercut low" when it
    took out a swing low of the UNDERCUT_LOOK sessions before it and price has closed back over that swing low since."""
    k = ctx.k
    sus = _suspects(S)
    j0 = j_hi if j_hi is not None else max(0, k - SWING_LOOK + 1)
    look = [i for i in range(j0, k) if i not in sus]          # never today: a line needs two points
    if not look:
        return None
    j = min(look, key=lambda i: (S.l[i], -i))
    prior = [i for i in range(max(0, j - UNDERCUT_LOOK), max(0, j - UNDERCUT_GAP)) if i not in sus]
    if prior:
        lo = min(S.l[i] for i in prior)
        if S.l[j] < lo and any(S.c[i] > lo for i in range(j, k + 1)):
            return j, "undercut-low"
    return j, "base-low"


def _crossed(S, vals: list, j0: int, k: int) -> Optional[int]:
    """The latest session whose close crossed to today's side of the line (None: price never crossed it)."""
    side = S.c[k] >= vals[-1]
    for j in range(k, j0, -1):
        v, vp = vals[j - j0], vals[j - 1 - j0]
        if v is None or vp is None:
            break
        if (S.c[j] >= v) == side and (S.c[j - 1] >= vp) != side:
            return j
    return None


def avwap_mark(S, ctx, j0: int, key: str, vals: list, priority: int, slot: str) -> Optional[dict]:
    k = ctx.k
    pts = [(S.t(j0 + i), v) for i, v in enumerate(vals) if v is not None]
    if len(pts) < MIN_PTS:
        return None
    now = vals[-1]
    close = S.c[k]
    above = close >= now
    d0 = S.t(j0)
    dist = 100.0 * (close / now - 1) if now > 0 else 0.0
    cj = _crossed(S, vals, j0, k)
    text = "Volume-weighted average price of every session since %s of %s (daily bars). Price is %.1f%% %s it" % (
        ANCHOR_HOVER[key], _day(d0, ctx.asof), abs(dist), "over" if above else "under")
    text += (" (%s since %s)." % ("back over it" if above else "under it", _day(S.t(cj), ctx.asof))) if cj is not None         else "."
    title = "AVWAP from %s of %s" % (ANCHOR_HOVER[key], _day(d0, ctx.asof))
    return K.mark(AREA, "line", "support" if above else "resistance", "AVWAP %s" % ANCHOR_WORDS[key],
                  anchors=("avwap", d0), priority=priority, status="active",
                  hover_title=title[:K.HOVER_TITLE_MAX], hover_text=text[:K.HOVER_TEXT_MAX], pts=pts,
                  detail={"kind": "avwap", "slot": slot, "anchor": key, "anchor_d": d0, "now": C.rp(now),
                          "dist_pct": round(dist, 2), "crossed_d": S.t(cj) if cj is not None else None,
                          "basis": "daily"})


def _same_line(a: list, ja: int, b: list, jb: int, k: int, atr: float) -> bool:
    """Two AVWAPs that run within SAME_LINE_ATR of each other on average over the sessions both cover are one line (the
    mean over the overlap, not today's gap alone: that flipped the second line on and off day to day)."""
    j0 = max(ja, jb)
    xs = [abs(a[j - ja] - b[j - jb]) for j in range(j0, k + 1) if a[j - ja] is not None and b[j - jb] is not None]
    return bool(xs) and sum(xs) / len(xs) <= SAME_LINE_ATR * (atr or 1e-9)


def avwap_marks(S, ctx, areas: dict) -> list:
    """The event AVWAP and the anchored one (high or low), at most two, never two saying the same thing."""
    k = ctx.k
    if avwap_fn() is None:
        return []
    out = []
    ev = event_anchor(S, ctx)
    ev_vals = None
    if ev is not None:
        vals = avwap_series(S, ev[0], k)
        if vals is not None:
            m = avwap_mark(S, ctx, ev[0], ev[1], vals, PRI["event"], "event")
            if m is not None:
                out.append(m)
                ev_vals = vals
    j_hi = high_anchor(S, ctx)
    pick = None
    close = S.c[k]
    if j_hi is not None and S.h[j_hi] > 0 and close <= S.h[j_hi] * (1 - HI_DD):
        vh = avwap_series(S, j_hi, k)
        if vh is not None and close <= vh[-1] * (1 + HI_OVER):
            pick = (j_hi, "52w-high", vh)
    if pick is None:
        lo = low_anchor(S, ctx, j_hi)
        if lo is not None:
            vl = avwap_series(S, lo[0], k)
            if vl is not None:
                pick = (lo[0], lo[1], vl)
    if pick is not None and (ev is None or pick[0] != ev[0]):
        if ev_vals is None or not _same_line(ev_vals, ev[0], pick[2], pick[0], k, ctx.atr):
            m = avwap_mark(S, ctx, pick[0], pick[1], pick[2], PRI["anchor"], "anchor")
            if m is not None:
                out.append(m)
    return out


# ---- weekly levels ----------------------------------------------------------------------------------------------------

def _iso(d: str) -> tuple:
    return _dt.date.fromisoformat(d).isocalendar()[:2]


def weekly_levels(S, ctx) -> list:
    """Unbroken weekly swing levels near the close: [{kind: high|low, price, k (the daily bar of the extreme), week}]."""
    f = weekly_fn()
    if f is None:
        return []
    k = ctx.k
    j0 = max(0, k - 5 * (W_LOOK_WEEKS + 2 * W_F + 2))
    try:
        wk = f(S.bars[j0:k + 1], ctx.ticker)
    except Exception:  # noqa: BLE001
        logger.exception("chart_iq v6 ref: weekly resample failed for %s", ctx.ticker)
        return []
    if not wk:
        return []
    # the running week is never judged: a Friday as-of completes it
    if _iso(wk[-1]["t"]) == _iso(ctx.asof) and _dt.date.fromisoformat(ctx.asof).weekday() != 4:
        done = wk[:-1]
    else:
        done = wk
    if j0 > 0 and done and _iso(done[0]["t"]) == _iso(S.t(j0)) and _iso(S.t(j0 - 1)) == _iso(S.t(j0)):
        done = done[1:]                 # the first week is cut by the read: not a whole week
    by_week: dict = {}
    for j in range(j0, k + 1):
        by_week.setdefault(_iso(S.t(j)), []).append(j)
    close = S.c[k]
    n = len(done)
    out = []
    for i in range(W_F, n - W_F):
        w = done[i]
        days = by_week.get(_iso(w["t"]))
        if not days:
            continue
        for kind in ("high", "low"):
            x = [d["h" if kind == "high" else "l"] for d in done]
            p = x[i]
            if kind == "high":
                if not (p > max(x[i - W_F:i]) and p >= max(x[i + 1:i + W_F + 1])):
                    continue
                if any(d["c"] > p for d in done[i + 1:]):
                    continue
                jj = next((j for j in days if S.h[j] == p), max(days, key=lambda j: S.h[j]))
            else:
                if not (p < min(x[i - W_F:i]) and p <= min(x[i + 1:i + W_F + 1])):
                    continue
                if any(d["c"] < p for d in done[i + 1:]):
                    continue
                jj = next((j for j in days if S.l[j] == p), min(days, key=lambda j: S.l[j]))
            if abs(p / close - 1) > W_REACH:
                continue
            out.append({"kind": kind, "price": p, "k": jj, "week": w["t"]})
    return out


def _horizontals(areas: dict) -> list:
    out = []
    for m in areas.get("sr") or []:
        out.append(m)
    for m in areas.get("pattern") or []:
        if m.get("type") == "pivot":
            out.append(m)
    return out


def _near(m: dict, p: float, tol: float) -> bool:
    for key in ("price", "lo", "hi"):
        v = m.get(key)
        if isinstance(v, (int, float)) and abs(v - p) <= tol:
            return True
    lo, hi = m.get("lo"), m.get("hi")
    return isinstance(lo, (int, float)) and isinstance(hi, (int, float)) and lo <= p <= hi


def _append_hover(m: dict, text: str) -> None:
    hv = m.setdefault("hover", {})
    cur = hv.get("text") or ""
    new = (cur + " " + text).strip() if cur else text
    if len(new) <= K.HOVER_TEXT_MAX:
        hv["text"] = new


def weekly_marks(S, ctx, areas: dict, extras: Optional[dict] = None) -> tuple:
    """(base marks, extra marks): the LATEST unbroken weekly swing high and swing low (the high the base one), each a
    line on the side of the close it sits (W R over, W S under). Latest, not nearest, and broken only by a completed
    weekly close: the pick changes when a week completes, never because the daily close moved (r19 B3 rotation: the
    nearest level over the close switched on and off as price crossed it). A level a drawn S/R line or the pivot
    already holds joins it instead (in place)."""
    levels = weekly_levels(S, ctx)
    if not levels:
        return [], []
    close = S.c[ctx.k]
    tol = max(W_MERGE_ATR * (ctx.atr or 0.0), W_MERGE_PCT * close)
    hz = _horizontals(areas)
    picks = {}
    for kind in ("high", "low"):
        side = sorted((x for x in levels if x["kind"] == kind), key=lambda x: -x["k"])
        if not side:
            continue
        x = side[0]
        d = S.t(x["k"])
        host = next((m for m in hz if _near(m, x["price"], tol)), None)
        if host is not None:
            det = dict(host.get("detail") or {})
            if "weekly" not in det:
                det["weekly"] = {"kind": kind, "price": C.rp(x["price"]), "d": d, "week": x["week"]}
                host["detail"] = det
                _append_hover(host, "Also a weekly swing %s (%s)." % (kind, _day(d, ctx.asof)))
            continue
        picks[kind] = (x, d)
    if extras and extras.get("sr"):
        # a level-4/5 S/R extra on a drawn weekly level is that level: it gives way (in place)
        drawn = [x["price"] for x, _ in picks.values()]
        extras["sr"] = [m for m in extras["sr"] if not any(_near(m, q, tol) for q in drawn)]
    marks = []
    for kind, (x, d) in picks.items():
        p = x["price"]
        res = p > close
        label = "W %s %s" % ("R" if res else "S", C.px(p))
        week_of = _day(d, ctx.asof)
        text = "Weekly swing %s, made %s. No weekly close %s it since." % (
            kind, week_of, "over" if kind == "high" else "under")
        marks.append(K.mark(AREA, "level", "resistance" if res else "support", label, anchors=("w", d), price=p, d0=d,
                            priority=PRI["w1"], tag=True,
                            hover_title="Weekly %s %s" % ("resistance" if res else "support", C.px(p)),
                            hover_text=text[:K.HOVER_TEXT_MAX],
                            detail={"tf": "W", "kind": kind, "d": d, "week": x["week"],
                                    "dist_pct": round(100.0 * (p / close - 1), 2)}))
    if not marks:
        return [], []
    # the swing high is the base one when there is one (it does not change as price wiggles)
    marks.sort(key=lambda m: 0 if m["detail"]["kind"] == "high" else 1)
    base, extra = marks[:1], marks[1:]
    for m in extra:
        m["priority"] = PRI["w2"]
        m["sens"] = 4
    return base, extra


def build(S, ctx, areas: dict, extras: Optional[dict] = None) -> dict:
    """{"marks": [...], "extra": [...]} for the ref area. Pure but for the two authority imports; never raises."""
    marks, extra = [], []
    try:
        marks += avwap_marks(S, ctx, areas)
    except Exception:  # noqa: BLE001
        logger.exception("chart_iq v6 ref: AVWAP failed for %s %s", ctx.ticker, ctx.asof)
    try:
        b, e = weekly_marks(S, ctx, areas, extras)
        marks += b
        extra += e
    except Exception:  # noqa: BLE001
        logger.exception("chart_iq v6 ref: weekly levels failed for %s %s", ctx.ticker, ctx.asof)
    return {"marks": marks, "extra": extra}
