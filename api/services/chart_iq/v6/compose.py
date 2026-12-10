"""Chart IQ v6 composer (U7): run the six areas, cap each one, apply the cross-area rules, write the read line, validate.

BUILD-PLAN section 3 owns the rules; this file implements C1-C5, C8 and C12 (contract.py owns C10, the client C6/C7/C11).

  C1  one price, one tag: an S/R mark that says the pivot's price is absorbed into the pivot (its evidence goes in the
      pivot's hover): a level within 0.35 ATR of it; a band whose NEAR edge (support: top, resistance: bottom) is within
      0.5 ATR of it AND that either contains the pivot price or sits within 0.25 ATR of it. v7 (S/R seat 12/07): the v6
      rule (near edge within 0.5 ATR, nothing else) ate APP's R 431.10-447.53, a different and stronger zone just above
      Pivot 418.77. The S/R slot is not backfilled.
  C2  pattern vs trend: (a) a trend mark whose anchors lie inside a SHORT named pattern's span (<= C2_SHORT_DAYS, a
      flag or a short base) stays, and the pattern's box `yields_to` it (v8: the team draws the flag's lines; it was
      dropped until the v8 trend fix round);
      (b) a swing channel that starts before such a short named pattern and runs into it is reduced to its trend rail
      (`Uptrend line` / `Downtrend line`); (c) an unnamed `Base` box `yields_to` a channel covering most of its span (the
      box geometry hides while the channel is drawn; the base label and pivot tag stay). v7 (judge 12/07): a line inside
      a 29-week cup is the line a trader watches inside the base, not the cup's own drawing (TSLA went blank), and a
      primary channel keeps both rails (AAPL). (d) v8: trend's own flag / falling wedge (detail.shape, two hand rails)
      is never cut by (a)/(b) under a short named pattern; the pattern's box `yields_to` it (the team draws a flag as
      two lines, XHB 7/23).
  C3  the gap band owns the gap day: plain-gap candle marks (`Gap & go`, `Gap up`, `Gap down`) on a drawn gap's day
      `yield_to` it and their words go into the gap's hover. A pattern catalyst (PEG / ER Gapper / ER gap down / HVE)
      yields to the gap only when the gap itself prints the same event word (detail.tag_text); otherwise the catalyst
      marker keeps the word (an inferred report date is the pattern marker's, said so in its hover) and the gap keeps
      its zone. The user never sees "EP": v7 has no such word.
  C4  RETIRED in v7 (owner 12/07: "gaps should fully look like Deepvue"): every unfilled gap is drawn, behind the
      candles; an S/R band covering 60%+ of a gap only gets one hover sentence naming the gap.
  C5  label pile-ups: one label per bar in the order pattern name > setup/catalyst > gap > trend > cycle > candle; a candle and
      a cycle mark on one side within 3 bars are one turn (the cycle label wins; r17 S6: a pattern setup marker never
      takes a candle's label, both are drawn); a Base n' break on a pattern-breakout
      or gap bar loses its label. Encoded as `yields_to` (text-only for trend, cycle and candle), so a switch that turns
      the winner off gives the text back. The client repeats the bar rule over what it actually draws.
  C9  (v7 integrator, judge 12/07) no setup out of reach: a CURRENT unnamed range (`Base Nw` / `Consolidation Nw`)
      whose pivot sits more than 15% over the close, or that is 35%+ deep, is not a setup a trader acts on: its box
      and its pivot are dropped (TSLA 12/4: a 48-week, 40%-deep "Base" with the pivot 21% overhead covered the whole
      chart). Named patterns and past bases are untouched; the read line falls back to the cycle phase.
  C8  budget: per-area caps here (the payload never exceeds them); the global cap depends on which areas are switched
      on, so the client applies it. `select_view` is the reference of that client rule (tests and the lab gallery).
  C13 (v9, owner 12/08) key gaps: the ALL view draws only the gaps with detail.key (gap.py: the live gap(s) nearest
      the close, the whole gap within 1.5 daily ranges of it); this rule adds the gap the CURRENT setup sits on (a bull base whose low is
      inside a gap up or within 0.75 ATR of it; a bear one whose top meets a gap down), key_why "setup", keeping at
      most 3 keys (the farthest "near" key goes). The Gaps view alone draws the full Deepvue set (`gap_view_marks`).
  C14 (v11, judge 12/08 defect 3: redundant marks) hygiene, after C1: two same-side trend marks whose right-edge prices
      (today, or the break) agree within 1 ATR are one (the higher priority stays); a trend line that runs along a drawn
      S/R level or the pivot (within 1 ATR at its first anchor AND its right edge) is that level and goes; no S/R level
      within 0.25 ATR of the close that the last 15 bars made themselves (first test that recent, < 3 tests) unless
      sr.tag_structural calls it the hold / reclaim / breakout / base-floor level; two horizontals within
      0.5 ATR are one tag (the pivot, then a structural level, then the higher priority stays).
  C15 (v11, judge 12/08 defect 5) pattern hygiene: a pivot the close has left more than 3 ATR and 8% below is not
      drawn (the box and the read line keep it); an unnamed range box (Base / Consolidation) over 100 sessions long or
      30% deep is not drawn. pattern.shelf_top puts a bracket base's top at its shelf, not a 1-2 day spike.
  View (v9 display round, the judge's defects 4-5; the client and the lab follow these numbers): the default frame is
      the last DEFAULT_VIEW_BARS (126, ~6 months) sessions, widened to hold the current pattern (at most 200), with the
      whole loaded history pannable (`default_view_bars`); a trendline projection runs at most PROJ_MAX_BARS (10) past
      the last bar and stops at the price pane's edge; no at-mark text over the last EDGE_BARS (10) bars.
  Focus (roadmap item 1, 12/08; owner ruling D2: a selectable view, the default stays Full): `focus_marks` draws the
      current base + pivot, the plan's trigger, its structural stop level, the nearest S and R, and the unfilled gaps
      within 2 ATR; no trendline / candle / cycle ink (the client's now chip carries candle_now and cycle_now).
  Plan (roadmap item 2, owner ruling D1): `build_plan` runs v6/plan.py over the finished payload -> payload["plan"], the
      separate "chart's levels" card; it never adds a mark and a failure never takes the chart down.
  C12 read line: `<trend_state> · <pattern + state + pivot, else the cycle phase> · <nearest S/R by its near edge>`,
      at most 90 characters.

Area modules are imported defensively: a missing module, a module without find(), or a find() that raises gives that
area [] (logged). The cross-area pass never raises either: on a bug it logs and keeps the per-area result.
"""
from __future__ import annotations

import importlib
import logging
import re
import time
from typing import Optional

from . import ENGINE, UI_VERSION, VERSION
from . import common as C
from . import contract as K

logger = logging.getLogger(__name__)

_MODULES: dict = {}

PIVOT_ABSORB_ATR = 0.5       # C1: a band's near edge this close to the pivot ...
PIVOT_TOUCH_ATR = 0.25       # ... and containing it or this close to it; a LEVEL within PIVOT_LEVEL_ATR is the pivot
PIVOT_LEVEL_ATR = 0.35
GAP_UNDER_SR_SHARE = 0.60    # C4 (hover only in v7): share of the gap's height an S/R band must cover
BASE_UNDER_CHANNEL = 0.60    # C2c: share of the base's span the channel must cover
UNREACHABLE_PIVOT = 0.15     # C9: an unnamed range's pivot this far over the close (fraction) is out of reach ...
UNREACHABLE_DEPTH = 35.0     # ... or a range this deep (%) is not a base to act on
C2_SHORT_DAYS = 63           # C2a/b: a named pattern this short (9 weeks: a flag, a short base) owns the trend marks inside it
TREND_MAX_CHANNELS = 2       # C8: trend draws up to its cap, at most this many channels (trend.MAX_CHANNELS)
TURN_BARS = 3                # C5: one turn, one label
PLAIN_GAP_CANDLES = ("Gap & go", "Gap up", "Gap down")       # C3
CATALYSTS = ("PEG", "ER Gapper", "ER gap down", "HVE")         # C3: pattern catalyst markers (v7; never "EP")
UNNAMED_PREFIXES = ("Base ", "Consolidation ")                 # C2: a range without a pattern name
SHAPES = ("box", "bowl", "w")
LABEL_RANK = {"name": 0, "setup": 1, "gap": 2, "trend": 3, "cycle": 4, "candle": 5}    # C5 order
TEXT_YIELDERS = ("trend", "cycle", "candle")     # areas whose yields_to hides TEXT only (the client's semantics)
EDGE_BARS = 10               # C6 (client): no at-mark text over the last 10 bars (v9: was 5; right-edge collisions)
GUTTER_BARS = 8              # C6 (client): a gap this recent is labelled in the right gutter
SETUP_GAP_ATR = 0.75         # C13: a setup "sits on" a gap when its base low is inside the zone or this close to it
KEY_GAPS_MAX = 3             # C13: never more key gaps than gap.KEY_MAX
DEFAULT_VIEW_BARS = 126      # view: ~6 months in the default frame (traders post 3-6 months; the judge's defect 5)
VIEW_MAX_BARS = 200          # view: the frame widens to hold the current pattern, never past this
VIEW_PAD_BARS = 8            # view: sessions shown before the current pattern's first bar
SHORT_VIEW_BARS = 70         # r13 fix 11: a current flag / wedge of at most SHORT_PATTERN_BARS sessions is framed at about
SHORT_PATTERN_BARS = 20      # 60-80 sessions (it sat squeezed in the last 8% of a 126-bar frame)
SHORT_NAMES = ("Flag", "PEG flag", "High tight flag", "Pennant", "Falling wedge", "Bull flag")
PROJ_MAX_BARS = 10           # view: a trend projection's reach past the last bar (and never off the price pane; v11:
                             # was 15, the judge's defect 2 "projections fly off the chart")
DUP_LINE_ATR = 1.0           # C14a/b (v11): two same-side lines (a line and a level) this close at the right edge are one
ON_CLOSE_ATR = 0.25          # C14c (v11): no S/R level this near the close ...
ON_CLOSE_KEEP = ("holding", "reclaimed", "breakout", "base-floor")   # ... unless it is the structural hold level
ON_CLOSE_MIN_TESTS = 3       # ... or tested this many times (a level the chart keeps coming back to)
ON_CLOSE_NEW_BARS = 15       # ... and it is a level the last bars made (first test this recent; an old level price is back at stays)
LEVEL_DUP_ATR = 0.5          # C14d (v11): two horizontals (a level and the pivot, or two levels) this close are one tag
C14B_MODE = "level"          # C14b: a line at a level's price drops the LEVEL ("level"), the LINE ("line"), or nothing
STALE_PIVOT_ATR = 3.0        # C15a (v11): a pivot the close has left this far below (x ATR) ...
STALE_PIVOT_PCT = 0.08       # ... and this share of its price is not drawn as a line any more
GENERIC_BOX_BARS = 100       # C15b (v11): an unnamed range box longer than this (sessions) ...
GENERIC_BOX_DEPTH = 30.0     # ... or deeper than this (%) is not drawn
FOCUS_MAX = 4                # Focus (roadmap item 1): at most 4 items (the base + its pivot are one item) ...
FOCUS_AREAS = ("sr", "pattern", "gap", "trend", "ref")   # ... from these areas only: no candle or cycle ink in Focus
FOCUS_REF_ATR = 1.0          # r19 B4 (owner 12/09): Focus draws the one reference line (AVWAP or weekly level) nearest the
                             # close when it is within this many ATR; the AVWAP behind an "AVWAP reclaim" trigger always
FOCUS_TREND_MAX = 1          # r13 fix 1: Focus also draws the top-priority trendline (the traders' second most drawn object)
FOCUS_SUPPORT2_ATR = 1.5     # r13 fix 2: plus a second support (base floor / breakout shelf) this far from every drawn
FOCUS_SUPPORT2_DEPTH = 0.40  # horizontal and within this share of the close, a structural one first, else the nearest
FOCUS_DUP_ATR = LEVEL_DUP_ATR  # ... a nearest S/R this close to a drawn horizontal is that horizontal
FOCUS_GAP_ATR = 2.0          # ... plus the unfilled gaps within 2 ATR of the close ...
FOCUS_GAPS_MAX = 2           # ... at most this many, nearest first
VIEWS = ("full", "focus")    # the panel's Focus | Full control; "full" is the default (owner ruling D2)

# read-line words for the pattern state (pattern.py detail.state)
STATE_WORDS = {"forming": "forming", "buy zone": "in the buy zone", "retest": "retesting", "extended": "extended",
               "broke out": "broke out", "worked": "worked", "broke down": "broke down", "failed": "failed",
               "open": "broke out", "reclaimed": "reclaimed"}
KEEP_CASE = ("VCP", "H&S", "PEG", "IPO", "ER ")   # read line: names that keep their capitals


# ------------------------------------------------------------------------------------------------------------ areas

def area_module(area: str):
    """The area's module, or None when it is not written yet. A module that fails to IMPORT is logged and treated as
    absent (one area's bug never takes the chart down)."""
    if area not in _MODULES:
        try:
            _MODULES[area] = importlib.import_module("%s.%s" % (__package__, area))
        except ModuleNotFoundError as e:
            if e.name != "%s.%s" % (__package__, area):
                logger.exception("chart_iq v6: %s imports a missing module", area)
            _MODULES[area] = None
        except Exception:  # noqa: BLE001
            logger.exception("chart_iq v6: %s failed to import", area)
            _MODULES[area] = None
    return _MODULES[area]


def _normalise(res) -> dict:
    """find() may return the AreaResult dict or a bare list of marks."""
    if res is None:
        return {"marks": [], "note": None, "card": None, "now": None, "extra": []}
    if isinstance(res, list):
        return {"marks": res, "note": None, "card": None, "now": None, "extra": []}
    return {"marks": list(res.get("marks") or []), "note": res.get("note"), "card": res.get("card"), "now": res.get("now"),
            "extra": list(res.get("extra") or [])}


def run_area(area: str, S, ctx, y=None, debug: Optional[dict] = None) -> dict:
    """One area through find(), with yesterday's marks as `prev` when the module asks for them (USES_PREV = True)."""
    mod = area_module(area)
    find = getattr(mod, "find", None) if mod else None
    if find is None:
        return _normalise(None)
    if S.n < C.FLOORS.get(area, C.MIN_BARS):
        return _normalise(None)
    prev = None
    try:
        if y is not None and getattr(mod, "USES_PREV", False) and y[0].n >= C.FLOORS.get(area, C.MIN_BARS):
            prev = _normalise(find(y[0], y[1], None))["marks"]
        return _normalise(find(S, ctx, prev))
    except Exception as e:  # noqa: BLE001  one area never takes the chart down
        logger.exception("chart_iq v6: %s.find failed for %s %s", area, ctx.ticker, ctx.asof)
        if debug is not None:
            debug.setdefault("errors", []).append("%s: %s: %s" % (area, type(e).__name__, e))
        return _normalise(None)


def _valid(area: str, marks: list, asof: str, dates: set, debug: Optional[dict]) -> list:
    """Drop invalid marks (logged, and listed in debug)."""
    good = []
    for m in marks:
        probs = K.validate_mark(m, asof, dates)
        if isinstance(m, dict) and m.get("area") != area:
            probs.append("area %r under %s" % (m.get("area"), area))
        if probs:
            logger.warning("chart_iq v6: dropped invalid %s mark: %s", area, probs[:3])
            if debug is not None:
                debug.setdefault("dropped", []).extend(probs)
            continue
        good.append(m)
    return good


def _dedupe(areas: dict, debug: Optional[dict]) -> None:
    """One mark per id across the payload: the higher priority wins, then the earlier area / earlier position."""
    best = {}
    for ai, area in enumerate(C.AREAS):
        for i, m in enumerate(areas[area]):
            key = (-m["priority"], ai, i)
            if m["id"] not in best or key < best[m["id"]][0]:
                best[m["id"]] = (key, id(m))
    for area in C.AREAS:
        kept = [m for m in areas[area] if best[m["id"]][1] == id(m)]
        if debug is not None and len(kept) < len(areas[area]):
            debug.setdefault("dropped", []).append("%s: %d duplicate id(s)" % (area, len(areas[area]) - len(kept)))
        areas[area] = kept


def cap_area(area: str, marks: list, cap: int) -> list:
    """One area cut to `cap` by priority (highest kept, ties by the area's own order), returned in the area's own order.
    Trend (v7): the highest-priority marks up to the cap, at most TREND_MAX_CHANNELS channels (a primary channel and
    the current leg's line are drawn together; trend.py already keeps a channel and a line from saying the same thing).
    The client's capArea rule must match."""
    order = sorted(range(len(marks)), key=lambda i: (-marks[i]["priority"], i))
    if area == "trend":
        keep, n_ch = [], 0
        for i in order:
            if marks[i].get("type") == "channel":
                if n_ch >= TREND_MAX_CHANNELS:
                    continue
                n_ch += 1
            keep.append(i)
        keep = keep[:cap]
    else:
        keep = order[:cap]
    keep = set(keep)
    return [m for i, m in enumerate(marks) if i in keep]


def _cap(area: str, good: list, debug: Optional[dict]) -> list:
    out = cap_area(area, good, C.BUDGET["desktop"][area])
    if debug is not None and len(out) < len(good):
        debug.setdefault("capped", []).append("%s: %d -> %d" % (area, len(good), len(out)))
    return out


# ----------------------------------------------------------------------------------------------------------- geometry

def span(m: dict) -> tuple:
    """(first, last) date a mark is anchored on (pts, pts2, d0, d1)."""
    ds = [q["d"] for key in ("pts", "pts2") for q in (m.get(key) or [])]
    ds += [m[k] for k in ("d0", "d1") if m.get(k)]
    return (min(ds), max(ds)) if ds else (None, None)


def interval(m: dict) -> Optional[tuple]:
    """(lo, hi) of a horizontal mark (level, pivot, band); None otherwise."""
    if m.get("type") in ("level", "pivot") and m.get("price") is not None:
        return m["price"], m["price"]
    if m.get("type") == "band" and m.get("lo") is not None and m.get("hi") is not None:
        return m["lo"], m["hi"]
    return None


def near_price(m: dict) -> Optional[float]:
    """The price a horizontal mark is tagged and measured at: a level's price; a band's edge nearer the side it guards
    (support: the top, resistance: the bottom). Same rule as the client's nearPrice for an S/R band."""
    if m.get("type") == "band":
        return m["hi"] if m.get("role") == "support" else m["lo"]
    return m.get("price")


def _days_between(S, d_a: str, d_b: str) -> Optional[int]:
    idx = S.idx()
    if d_a in idx and d_b in idx:
        return abs(idx[d_a] - idx[d_b])
    return None


def _shape(areas: dict) -> Optional[dict]:
    return next((m for m in areas["pattern"] if m["type"] in SHAPES), None)


def _pivot(areas: dict) -> Optional[dict]:
    return next((m for m in areas["pattern"] if m["type"] == "pivot"), None)


def _named(shape: dict) -> bool:
    return not str(shape.get("label", "")).startswith(UNNAMED_PREFIXES)


def _shape_span(shape: dict) -> tuple:
    d = shape.get("detail") or {}
    a, b = span(shape)
    return d.get("start") or a, d.get("end") or b


def _box_corners(m: dict) -> dict:
    """A box drawn as a top rail (pts) and a bottom rail (pts2) becomes the contract's corner list: bottom-left,
    top-left, top-right, bottom-right (dates ascend; a sloped base stays a parallelogram). The client draws a box with
    2 points as the rectangle between them and with more as a polygon."""
    if m.get("type") != "box" or not m.get("pts2") or len(m.get("pts") or []) != 2 or len(m["pts2"]) != 2:
        return m
    (t0, t1), (b0, b1) = m["pts"], m["pts2"]
    if not (t0["d"] == b0["d"] and t1["d"] == b1["d"]):
        return m
    m = dict(m, pts=[b0, t0, t1, b1])
    m.pop("pts2")
    return m


def _add_yield(m: dict, target_id: str) -> bool:
    if target_id == m["id"] or target_id in m["yields_to"]:
        return False
    m["yields_to"] = m["yields_to"] + [target_id]
    return True


def _append_hover(m: dict, text: str) -> None:
    """Add a sentence to a mark's hover when it fits (160 chars) and passes the text guard."""
    cur = (m.get("hover") or {}).get("text") or ""
    new = (cur + " " + text).strip() if cur else text
    if len(new) <= K.HOVER_TEXT_MAX and not C.check(new):
        m["hover"] = dict(m["hover"], text=new)


# ------------------------------------------------------------------------------------------------------- cross-area

def c9_unreachable_range(areas: dict, ctx, log: list) -> None:
    shape = _shape(areas)
    if shape is None or _named(shape) or not (shape.get("detail") or {}).get("current", True):
        return
    d = shape.get("detail") or {}
    pv = _pivot(areas)
    piv = pv["price"] if pv is not None else d.get("pivot")
    far = bool(piv and ctx.close and piv > ctx.close * (1 + UNREACHABLE_PIVOT))
    deep = (d.get("depth_pct") or 0) >= UNREACHABLE_DEPTH
    if not (far or deep):
        return
    drop = {shape["id"]} | ({pv["id"]} if pv is not None else set())
    areas["pattern"] = [m for m in areas["pattern"] if m["id"] not in drop]
    log.append("C9 %s dropped (%s)" % (shape["label"], "pivot out of reach" if far else "too deep"))


def c1_pivot_absorbs_sr(areas: dict, ctx, log: list) -> None:
    pv = _pivot(areas)
    if pv is None or not ctx.atr:
        return
    tol = PIVOT_ABSORB_ATR * ctx.atr
    keep = []
    for m in areas["sr"]:
        iv = interval(m)
        if iv is None:
            keep.append(m)
            continue
        lo, hi = iv
        pp, a = pv["price"], ctx.atr
        if m["type"] == "band" and hi > lo:
            gap_ = abs(near_price(m) - pp)
            same = gap_ <= tol and (lo <= pp <= hi or gap_ <= PIVOT_TOUCH_ATR * a)
        else:
            same = abs(lo - pp) <= PIVOT_LEVEL_ATR * a
        if same:
            det = dict(pv.get("detail") or {})
            det.setdefault("absorbed", []).append({"id": m["id"], "label": m["label"], "role": m["role"],
                                                   "text": (m.get("hover") or {}).get("text", "")})
            pv["detail"] = det
            word = "Support" if m["role"] == "support" else "Resistance"
            zone = m["label"][2:]
            _append_hover(pv, "%s %s here too: %s" % (word, zone, (m.get("hover") or {}).get("text", "")))
            if zone not in (pv["hover"].get("text") or ""):          # the long form did not fit: the short one
                _append_hover(pv, "%s %s here too." % (word, zone))
            log.append("C1 %s absorbed into %s" % (m["label"], pv["label"]))
            continue
        keep.append(m)
    areas["sr"] = keep


def c2_pattern_vs_trend(areas: dict, ctx, log: list) -> None:
    shape = _shape(areas)
    if shape is None or not areas["trend"]:
        return
    s0, s1 = _shape_span(shape)
    if not s0 or not s1:
        return
    named = _named(shape)
    short = named and _days_between_dates(s0, s1) <= C2_SHORT_DAYS
    out = []
    for m in areas["trend"]:
        a0, a1 = span(m)
        end = m.get("ext_to") or m.get("d1") or ctx.asof
        primary = (m.get("detail") or {}).get("tier") == "primary"
        if short and m["type"] == "channel" and (m.get("detail") or {}).get("shape") in ("flag", "wedge"):
            # trend's own flag / falling wedge (two hand rails) IS the drawing of that short pattern: the team draws a
            # flag as two lines, not a box (v8 judge: XHB's lower rail was cut here). The box geometry yields to it.
            if _add_yield(shape, m["id"]):
                log.append("C2d %s box yields to %s" % (shape["label"], m["label"]))
            out.append(m)
            continue
        if short and a0 >= s0 and a1 <= s1 and m.get("status") != "broken" and not primary:
            # v8 (trend fix round): the team draws the flag's lines INSIDE the short pattern (TSLA 6/13 -> 6/17, PL,
            # ARKK, AMD...): dropping them cost trend 5 train / 4 test hits of 171 truth lines. The line stays and the
            # box geometry yields to it (label and pivot stay), as in C2c.
            if _add_yield(shape, m["id"]):
                log.append("C2a %s box yields to %s inside it" % (shape["label"], m["label"]))
            out.append(m)
            continue
        if short and m["type"] == "channel" and a0 < s0 and end >= s0 and not primary:
            m = _rail_only(m)
            log.append("C2b channel reduced to its %s under %s" % (m["label"], shape["label"]))
        elif not named and m["type"] == "channel":
            lo, hi = max(a0, s0), min(end, s1)
            n_base = _days_between_dates(s0, s1)
            n_cov = _days_between_dates(lo, hi) if lo <= hi else 0
            if n_base and n_cov / n_base >= BASE_UNDER_CHANNEL and _add_yield(shape, m["id"]):
                log.append("C2c %s box yields to %s" % (shape["label"], m["label"]))
        out.append(m)
    areas["trend"] = out


def _days_between_dates(a: str, b: str) -> int:
    import datetime as dt
    return (dt.date.fromisoformat(b) - dt.date.fromisoformat(a)).days


def _rail_only(m: dict) -> dict:
    """A channel reduced to the rail that defines its trend: a rising channel keeps its lower (support) rail, a falling
    one its upper (resistance) rail. Same id (it is the same mark, drawn smaller)."""
    d = m.get("detail") or {}
    up = d.get("trend") == "up" if d.get("trend") in ("up", "down") else m["label"] == "Rising channel"
    want = "support" if up else "resistance"
    if d.get("base") in ("support", "resistance"):
        rail = m["pts"] if d["base"] == want else m["pts2"]
    else:                                    # no base side given: the lower rail at the shared last date is support
        rail = m["pts"] if (m["pts"][-1]["p"] <= m["pts2"][-1]["p"]) == up else m["pts2"]
    label = "Uptrend line" if up else "Downtrend line"
    out = dict(m, type="line", role=want, label=label, pts=list(rail),
               hover=dict(m["hover"], title=("%s · %s" % (label, m["label"].lower()))[:K.HOVER_TITLE_MAX]),
               detail=dict(d, reduced_from=m["label"]))
    out.pop("pts2", None)
    return out


def _gap_word(g: dict) -> Optional[str]:
    d = g.get("detail") or {}
    return d.get("tag_text") if d.get("show_label") else None


def c3_gap_owns_gap_day(areas: dict, log: list) -> None:
    gaps = {m["d0"]: m for m in areas["gap"]}
    if not gaps:
        return
    for m in areas["pattern"]:
        g = gaps.get(m.get("d0"))
        if g is None or m["type"] != "marker" or m["label"] not in CATALYSTS:
            continue
        word = _gap_word(g)
        if word and (word == m["label"] or (m["label"] == "ER gap down" and word == "ER Gapper")):
            if _add_yield(m, g["id"]):
                log.append("C3 pattern %s yields to %s" % (m["label"], g["label"]))
        elif g["id"] in m["yields_to"]:
            # the gap does not print this word (an inferred report date): the catalyst marker keeps it
            m["yields_to"] = [t for t in m["yields_to"] if t != g["id"]]
            log.append("C3 pattern %s keeps its word (gap %s prints %s)" % (m["label"], g["label"], word or "none"))
    for m in areas["candle"]:
        g = gaps.get(m.get("d0"))
        if g is None or m["label"] not in PLAIN_GAP_CANDLES:
            continue
        if _add_yield(m, g["id"]):
            log.append("C3 candle %s yields to %s" % (m["label"], g["label"]))
        det = dict(g.get("detail") or {})
        if m["id"] not in det.get("yielded", []):
            det["yielded"] = det.get("yielded", []) + [m["id"]]
            g["detail"] = det
            _append_hover(g, "%s." % (m["hover"].get("title") or m["label"]))


def c4_gap_under_sr(areas: dict, log: list) -> None:
    for g in areas["gap"]:
        h = g["hi"] - g["lo"]
        if h <= 0:
            continue
        best, cov = None, 0.0
        for s in areas["sr"]:
            lo, hi = interval(s)
            ov = min(hi, g["hi"]) - max(lo, g["lo"])
            if ov > cov:
                best, cov = s, ov
        if best is not None and cov >= GAP_UNDER_SR_SHARE * h:
            # v7: the gap is still drawn (Deepvue draws every unfilled gap); the S/R hover names it
            g["detail"] = dict(g.get("detail") or {}, under=best["id"])
            title = (g.get("hover") or {}).get("title") or g["label"]
            if title.split(" · ")[0] not in ((best.get("hover") or {}).get("text") or ""):
                _append_hover(best, "%s sits in this zone." % title.split(" · ")[0])
                log.append("C4 %s noted in %s" % (g["label"], best["label"]))


def label_anchor(m: dict) -> Optional[tuple]:
    """(rank, date) of a mark's at-mark label, or None for a mark without one (tags, unlabelled)."""
    if m.get("tag") or not m.get("label"):
        return None
    a = m["area"]
    if a == "pattern" and m["type"] in SHAPES + ("line",) and m.get("pts"):
        return LABEL_RANK["name"], m["pts"][0]["d"]
    if a == "pattern" and m["type"] == "marker":
        return LABEL_RANK["setup"], m.get("d0")
    if a == "gap":
        return LABEL_RANK["gap"], m.get("d0")
    if a == "trend" and m.get("pts"):
        return LABEL_RANK["trend"], m["pts"][0]["d"]
    if a == "cycle":
        return LABEL_RANK["cycle"], m.get("d0")
    if a == "candle":
        return LABEL_RANK["candle"], m.get("d0")
    return None


def c5_labels(areas: dict, S, log: list) -> None:
    gap_days = {m["d0"]: m for m in areas["gap"]}
    breakout = {}
    for m in areas["pattern"]:
        if m["type"] == "marker" and m["label"] in ("Breakout", "Breakout retest"):
            breakout[m["d0"]] = m
        if m["type"] in SHAPES and (m.get("detail") or {}).get("breakout_d"):
            breakout.setdefault(m["detail"]["breakout_d"], m)
    # a Base n' break on a pattern-breakout or gap bar loses its label
    for m in areas["cycle"]:
        if m["label"] != "Base n' break":
            continue
        w = breakout.get(m["d0"]) or gap_days.get(m["d0"])
        if w is not None and _add_yield(m, w["id"]):
            log.append("C5 Base n' break %s yields to %s" % (m["d0"], w["label"]))
    # one turn, one label: a candle and a cycle mark on the same side within 3 bars
    for m in areas["candle"]:
        for c in areas["cycle"]:
            n = _days_between(S, m["d0"], c["d0"])
            if c.get("at") == m.get("at") and n is not None and n <= TURN_BARS and _add_yield(m, c["id"]):
                log.append("C5 candle %s %s yields to cycle %s" % (m["label"], m["d0"], c["label"]))
                break
    # one label per bar: on a bar carrying several labels the highest rank wins; a trend, cycle or candle label that
    # loses yields its TEXT to the winner (a gap or a pattern mark never yields here: their yield hides geometry)
    by_bar = {}
    for area in C.AREAS:
        for m in areas[area]:
            a = label_anchor(m)
            if a and a[1]:
                by_bar.setdefault(a[1], []).append((a[0], -m["priority"], m))
    for d, xs in by_bar.items():
        if len(xs) < 2:
            continue
        xs.sort(key=lambda x: (x[0], x[1]))
        win = xs[0][2]
        for _, _, m in xs[1:]:
            if m["area"] == "candle" and win["area"] == "pattern" and win.get("type") == "marker":
                continue                    # r17 S6: a setup marker never takes a candle's label: both are drawn
            if m["area"] in TEXT_YIELDERS and _add_yield(m, win["id"]):
                log.append("C5 %s %s yields its label to %s" % (m["area"], m["label"], win["label"]))


def plain(x):
    """A JSON-safe copy: numpy scalars (bool_, int64, float64) and tuples become builtins. An area that leaks a numpy
    value into `detail` must never turn the endpoint into a 500 (judge 12/07: trend's numpy bool on NVDA / CRWV)."""
    if isinstance(x, dict):
        return {str(k): plain(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [plain(v) for v in x]
    if x is None or isinstance(x, (str, bool, int, float)):
        if isinstance(x, float) and (x != x or x in (float("inf"), float("-inf"))):
            return None
        return x
    item = getattr(x, "item", None)
    if callable(item):
        return plain(item())
    return str(x)


def _prune_yields(areas: dict) -> None:
    ids = {m["id"] for a in C.AREAS for m in areas[a]}
    for a in C.AREAS:
        for m in areas[a]:
            m["yields_to"] = [t for t in m["yields_to"] if t in ids and t != m["id"]]


def _gap_label_owner(areas: dict, log: list) -> None:
    """R5's shared label 'Gaps M/D + M/D' names two bands drawn side by side. When the pair is no longer two drawn
    bands (one is missing from the payload, or one hides behind an S/R band under C4), each gap prints its own
    'Gap M/D' (R5 pairs only plain gaps, whose word is 'Gap')."""
    by_label = {}
    for m in areas["gap"]:
        if m["label"].startswith("Gaps "):
            by_label.setdefault(m["label"], []).append(m)
    for lab, ms in by_label.items():
        if len(ms) == 2 and not any(m["yields_to"] for m in ms):
            continue
        for m in ms:
            m["label"] = C.gap_label("Gap", m["d0"])
            m["detail"] = dict(m.get("detail") or {}, show_label=True, label_shared_with=None)
            log.append("R5 %s split: %s" % (lab, m["label"]))


def c13_key_gap_under_setup(areas: dict, ctx, log: list) -> None:
    """C13: the gap the current setup sits on is a key gap (drawn in the ALL view) even when it is not the nearest."""
    shape = _shape(areas)
    if not shape or not areas["gap"] or not ctx.atr:
        return
    d = shape.get("detail") or {}
    bull = shape.get("role") != "bear"
    edge = d.get("low") if bull else d.get("pivot")
    if not isinstance(edge, (int, float)):
        return
    end = d.get("end") or shape.get("d1") or ctx.asof
    best, best_d = None, None
    for g in areas["gap"]:
        gd = g.get("detail") or {}
        if gd.get("sliver") or (g["role"] == "support") != bull or (g.get("d0") or "") > end:
            continue
        dist = max(0.0, g["lo"] - edge, edge - g["hi"]) / ctx.atr
        if dist <= SETUP_GAP_ATR and (best is None or dist < best_d):
            best, best_d = g, dist
    if best is None:
        return
    if (best.get("detail") or {}).get("key"):
        best["detail"] = dict(best["detail"], key_why="setup")
        return
    best["detail"] = dict(best.get("detail") or {}, key=True, key_why="setup")
    keys = [g for g in areas["gap"] if (g.get("detail") or {}).get("key")]
    if len(keys) > KEY_GAPS_MAX:
        far = max((g for g in keys if g is not best), key=lambda g: (g["detail"].get("dist_atr") or 0.0))
        far["detail"] = dict(far["detail"], key=False, key_why=None)
    log.append("C13 %s is a key gap: the %s sits on it" % (best["id"], shape.get("label")))


def _line_at(m: dict, key: str, idx: dict, k: int):
    """f(i) for a trend mark's rail `key` ('pts' / 'pts2'), linear in bar index; None when an anchor is off the bars."""
    pts = m.get(key) or []
    if len(pts) < 2 or pts[0]["d"] not in idx or pts[-1]["d"] not in idx:
        return None
    i0, i1 = idx[pts[0]["d"]], idx[pts[-1]["d"]]
    if i0 == i1:
        return None
    p0, p1 = float(pts[0]["p"]), float(pts[-1]["p"])
    return lambda i: p0 + (p1 - p0) * (i - i0) / (i1 - i0)


def _side_of(m: dict) -> str:
    """The side a trend mark speaks for: its direction (a falling line and a rising one meeting at the apex of a
    pennant are two lines), flat lines by role."""
    d = m.get("detail") or {}
    if str(m.get("label") or "").startswith(("Resistance line", "Support line")):
        return "flat-" + str(m.get("role"))          # a range top / floor is not the downtrend line beside it
    if d.get("trend") in ("up", "down"):
        return d["trend"]
    lab = str(m.get("label") or "")
    return "up" if lab.startswith(("Uptrend", "Rising")) else "down" if lab.startswith(("Downtrend", "Falling"))         else str(m.get("role"))


def _right_edge(m: dict, idx: dict, k: int) -> int:
    """The bar a trend mark's right edge sits on: its break for a broken line, else today."""
    e = m.get("ext_to") or (m.get("detail") or {}).get("broken")
    return idx.get(e, k) if isinstance(e, str) else k


def c14_hygiene(areas: dict, S, ctx, log: list) -> None:
    """C14 (v11, judge 12/08 defect 3: redundant marks): (a) two trend marks whose right-edge prices agree within
    DUP_LINE_ATR say one thing: the lower priority goes; (b) a trend line that runs along a drawn S/R level (within
    DUP_LINE_ATR of it at both its first anchor and its right edge) is that level: the line goes (S/R owns a flat price);
    (c) no S/R level sits ON the close (within ON_CLOSE_ATR) unless it is the structural hold / reclaim / pressing /
    breakout level (sr.tag_structural)."""
    if not ctx.atr:
        return
    a = ctx.atr
    idx = {b["t"]: i for i, b in enumerate(S.bars)}
    k = ctx.k
    # (c) the level on the close
    keep = []
    for m in areas["sr"]:
        iv = interval(m)
        kind = (m.get("detail") or {}).get("structural")
        td = [t for t in (m.get("detail") or {}).get("tests") or [] if isinstance(t, str)]
        first = min((idx[t] for t in td if t in idx), default=idx.get(m.get("d0"), k))   # no tests listed: its d0
        # an OLD level price has come back to is the trader's level; the clutter is a level the
        # last few bars made themselves (first test within ON_CLOSE_NEW_BARS) with few tests
        fresh = k - first < ON_CLOSE_NEW_BARS
        if iv is not None and iv[0] - ON_CLOSE_ATR * a <= ctx.close <= iv[1] + ON_CLOSE_ATR * a \
                and kind not in ON_CLOSE_KEEP and len(td) < ON_CLOSE_MIN_TESTS and fresh:
            log.append("C14c %s on the close dropped" % m["label"])
            continue
        keep.append(m)
    # (d) two horizontals a hair apart (LEVEL_DUP_ATR, the pivot included): one tag; the pivot, then a structural
    # level, then the higher priority stays (a trigger, the pivot and a resistance stacked within a few cents)
    pv = _pivot(areas)
    held = [float(pv["price"])] if pv is not None and pv.get("price") is not None else []
    out = []
    for m in sorted(keep, key=lambda m: (not (m.get("detail") or {}).get("structural"), -m["priority"])):
        p = near_price(m)
        if p is not None and any(abs(p - q) <= LEVEL_DUP_ATR * a for q in held):
            log.append("C14d %s a hair from a drawn level" % m["label"])
            continue
        if p is not None:
            held.append(float(p))
        out.append(m)
    ids_ = {m["id"] for m in out}
    areas["sr"] = [m for m in keep if m["id"] in ids_]
    # (a) trend vs trend, (b) trend vs S/R
    levels = []
    for m in areas["sr"] + [p for p in areas["pattern"] if p.get("type") == "pivot"]:
        iv = interval(m)
        if iv is not None:
            levels.append((m, iv))
    kept, drop_sr = [], set()
    for m in sorted(areas["trend"], key=lambda m: -m["priority"]):
        rails = [f for f in (_line_at(m, "pts", idx, k), _line_at(m, "pts2", idx, k)) if f is not None]
        if not rails:
            kept.append(m)
            continue
        e = _right_edge(m, idx, k)
        i0 = idx.get((m.get("pts") or [{}])[0].get("d"), e)
        dup = None
        for y in kept:
            ry = [f for f in (_line_at(y, "pts", idx, k), _line_at(y, "pts2", idx, k)) if f is not None]
            ey = _right_edge(y, idx, k)
            if _side_of(y) == _side_of(m) and any(abs(f(e) - g(ey)) <= DUP_LINE_ATR * a for f in rails for g in ry):
                # r20 B6b: a level-5 line ending at a drawn line's price but starting elsewhere is another line (the
                # long line off the major high beside the flag line): it is that line only when its start agrees too
                if (m.get("detail") or {}).get("l5") and not any(abs(f(i0) - g(i0)) <= DUP_LINE_ATR * a
                                                                 for f in rails for g in ry):
                    continue
                dup = y
                break
        if dup is not None:
            log.append("C14a %s duplicates %s at the right edge" % (m["label"], dup["label"]))
            continue
        if m.get("type") == "line" and C14B_MODE != "off":
            f = rails[0]
            on = next((lv for lv, (lo, hi) in levels
                       if lo - DUP_LINE_ATR * a <= f(e) <= hi + DUP_LINE_ATR * a
                       and lo - DUP_LINE_ATR * a <= f(i0) <= hi + DUP_LINE_ATR * a), None)
            if on is not None and C14B_MODE == "line":
                log.append("C14b %s runs along %s" % (m["label"], on["label"]))
                continue
            if on is not None and on["area"] == "sr" and (on.get("detail") or {}).get("structural") is None:
                # the team drew the flat top / floor with the trendline tool: the line carries the price and the
                # second (unstructural) mark at that price goes
                drop_sr.add(on["id"])
                log.append("C14b %s at the price of %s: the level goes" % (on["label"], m["label"]))
        kept.append(m)
    ids = {m["id"] for m in kept}
    areas["trend"] = [m for m in areas["trend"] if m["id"] in ids]
    areas["sr"] = [m for m in areas["sr"] if m["id"] not in drop_sr]


def c15_pattern_hygiene(areas: dict, S, ctx, log: list) -> None:
    """C15 (v11, judge 12/08 defect 5: stale / mis-sized pattern marks): (a) a pivot price has run more than
    STALE_PIVOT_ATR ATR (and STALE_PIVOT_PCT) above is not a buy point any more: its line goes (the box and the read line
    keep it); (b) an UNNAMED range box (Base / Consolidation) longer than GENERIC_BOX_BARS sessions or deeper than
    GENERIC_BOX_DEPTH % says nothing a trader draws: the box goes (its pivot stays when it is in reach)."""
    if not ctx.atr:
        return
    drop = set()
    for m in areas["pattern"]:
        d = m.get("detail") or {}
        if m["type"] == "pivot" and m.get("price") is not None:
            over = ctx.close - float(m["price"])
            if over > STALE_PIVOT_ATR * ctx.atr and over > STALE_PIVOT_PCT * float(m["price"]):
                drop.add(m["id"])
                log.append("C15a %s left %.1f ATR under the close" % (m["label"], over / ctx.atr))
        elif m["type"] in SHAPES and not _named(m):
            s0, s1 = d.get("start"), d.get("end") or ctx.asof
            n = _days_between(S, s0, s1) if isinstance(s0, str) and isinstance(s1, str) else None
            if (n is not None and n > GENERIC_BOX_BARS) or (d.get("depth_pct") or 0) > GENERIC_BOX_DEPTH:
                drop.add(m["id"])
                log.append("C15b %s box dropped (%s sessions, %s%% deep)" % (m["label"], n, d.get("depth_pct")))
    areas["pattern"] = [m for m in areas["pattern"] if m["id"] not in drop]


RAIL_SAME_PCT = 0.005           # C17: a trend line's first anchor this close to a pattern rail's (same bar) is that rail
RAIL_SLOPE_TOL = 0.25           # ... and it is a CONFLICT when the two slopes differ by more than 25% of the rail's


def _slope(pts, idx) -> Optional[float]:
    if len(pts or []) < 2 or pts[0].get("d") not in idx or pts[-1].get("d") not in idx:
        return None
    i0, i1 = idx[pts[0]["d"]], idx[pts[-1]["d"]]
    return (float(pts[-1]["p"]) - float(pts[0]["p"])) / (i1 - i0) if i1 != i0 else None


def c17_line_on_pattern_rail(areas: dict, S, log: list) -> None:
    """C17 (r16 N8): a trend line drawn from the same anchor (same bar, price within 0.5%) as a rail of a pattern the
    chart draws, with a DIFFERENT slope, says the opposite of the pattern (the read says breakout, the line says still
    under it): the trend line goes and the pattern rail stays. A trend line that agrees with the rail stays (C2 lets
    the team's flag lines and the pattern share the drawing; dropping those lost the gate's trend truth)."""
    idx = S.idx()
    rails = []
    for m in areas.get("pattern") or []:
        for ln in (m.get("detail") or {}).get("lines") or []:
            if isinstance(ln, list) and len(ln) >= 2 and isinstance(ln[0], dict) and isinstance(ln[0].get("p"), (int, float)):
                rails.append((ln[0].get("d"), float(ln[0]["p"]), _slope(ln, idx)))
    if not rails:
        return
    keep = []
    for m in areas.get("trend") or []:
        pts = m.get("pts") or []
        q = pts[0] if pts else None
        sl = _slope(pts, idx)
        clash = q is not None and sl is not None and any(
            q.get("d") == d and p and abs(float(q["p"]) / p - 1) <= RAIL_SAME_PCT and rs is not None
            and abs(sl - rs) > RAIL_SLOPE_TOL * max(abs(rs), 1e-9) for d, p, rs in rails)
        if clash:
            log.append("C17 trend %s disagrees with a pattern rail from its anchor" % m["id"])
            continue
        keep.append(m)
    areas["trend"] = keep


# r20 C19 (audit 12/10: "Pullback 21 EMA" and "21 EMA pullback", "Oops reversal" and "Oops trigger" stacked on one bar):
# a Setups & signals marker whose idea another area already names on the same bar is not drawn again (the other
# area's mark carries the read and the scorer's word).
CONCEPT_SAID = {"ma_pullback": re.compile(r"pullback", re.I), "oops_trigger": re.compile(r"\boops\b", re.I),
                "slingshot_setup": re.compile(r"slingshot", re.I), "capitulation": re.compile(r"capitulation", re.I)}


def c19_concept_said_once(areas: dict, log: list) -> None:
    said = {}
    for a in C.AREAS:
        if a == "concepts":
            continue
        for m in areas.get(a) or []:
            if m.get("type") in ("marker", "pivot") and m.get("d0"):
                said.setdefault(m["d0"], []).append(str(m.get("label") or ""))
    keep = []
    for m in areas.get("concepts") or []:
        rx = CONCEPT_SAID.get((m.get("detail") or {}).get("kind"))
        if rx is not None and any(rx.search(lab) for lab in said.get(m.get("d0"), [])):
            log.append("C19 %s already said on %s" % (m["label"], m.get("d0")))
            continue
        keep.append(m)
    if "concepts" in areas:
        areas["concepts"] = keep
    # the same word drawn twice on one bar by pattern and candle ("Inside day" both): the pattern's mark stays
    pat = {(m.get("d0"), m.get("label")) for m in areas.get("pattern") or [] if m.get("type") in ("marker", "pivot")}
    kept = []
    for m in areas.get("candle") or []:
        if (m.get("d0"), m.get("label")) in pat:
            log.append("C19 candle %s already said by pattern on %s" % (m["label"], m.get("d0")))
            continue
        kept.append(m)
    areas["candle"] = kept


def cross_area(areas: dict, S, ctx, log: list) -> None:
    """C1-C5 in order, then yields_to pointing at a mark that is not in the payload is dropped."""
    for a in C.AREAS:
        areas[a] = [_box_corners(m) for m in areas[a]]
    c9_unreachable_range(areas, ctx, log)
    c1_pivot_absorbs_sr(areas, ctx, log)
    c14_hygiene(areas, S, ctx, log)
    c15_pattern_hygiene(areas, S, ctx, log)
    c17_line_on_pattern_rail(areas, S, log)
    c2_pattern_vs_trend(areas, ctx, log)
    c3_gap_owns_gap_day(areas, log)
    c4_gap_under_sr(areas, log)
    c13_key_gap_under_setup(areas, ctx, log)
    c19_concept_said_once(areas, log)
    c5_labels(areas, S, log)
    _prune_yields(areas)
    _gap_label_owner(areas, log)


# ------------------------------------------------------------------------------------------------ sensitivity (v6.13)
# Owner 12/08: every area has a level, Off and 1-5 (default 3). Every mark carries `sens`, the lowest level it shows at.
# Levels 1-3 rank the marks the engine already draws (3 = the pre-v6.13 read, unchanged: nothing is trimmed at 3);
# levels 4-5 are the weaker candidates an area returns under "extra" (a relaxed cap or threshold, never a made-up
# mark), run through the same cross-area rules as everything else. BUDGET["sens"] holds the per-area count ladders.

SENS_LADDER = C.BUDGET["sens"]


def _sens_for_rank(r: int, lad: list) -> int:
    """The level at which the r-th strongest unit of an area shows (0-based), by the area's ladder."""
    for lv in range(1, C.SENS_LEVELS + 1):
        if r < lad[lv - 1]:
            return lv
    return C.SENS_LEVELS


FAR_LEVEL = 0.5                 # r16: an S/R level this far from the close (share) is a level-4 mark


def stamp_base_sens(area: str, marks: list, close: Optional[float]) -> None:
    """`sens` 1-3 on the marks the area draws at the default level: ranked by priority (the area's own strength
    order), the current pattern's shape and pivot one unit at level 1, the key gaps 1-2 and every other gap 4-5 (the
    ALL view drew the key gaps only; the full Deepvue set is the top levels)."""
    if not marks:
        return
    lad = SENS_LADDER[area]
    if area == "gap" and any("key" in (m.get("detail") or {}) for m in marks):
        def gd(m):
            return _gap_dist(m, close) if close is not None and m.get("lo") is not None else 0.0
        keys = sorted((m for m in marks if (m.get("detail") or {}).get("key")), key=gd)
        for i, m in enumerate(keys):
            m["sens"] = min(C.SENS_DEFAULT, _sens_for_rank(i, lad))
        rest = sorted((m for m in marks if not (m.get("detail") or {}).get("key")),
                      key=lambda m: (bool((m.get("detail") or {}).get("sliver")), gd(m)))
        room = max(1, lad[3] - len(keys))
        for i, m in enumerate(rest):
            m["sens"] = 4 if i < room else 5
        return
    units = []
    taken = set()
    if area == "sr" and close:
        # r16: a level more than FAR_LEVEL from the close (an all-time high 148-495% over price) is context, not a
        # default-level line: it ships at level 4
        for m in marks:
            p = near_price(m)
            if p is not None and abs(p / close - 1) > FAR_LEVEL:
                m["sens"] = 4
                taken.add(id(m))
    if area == "pattern":
        shape = _shape({"pattern": marks})
        if shape is not None and (shape.get("detail") or {}).get("current", True):
            pv = _pivot({"pattern": marks})
            unit = [shape] + ([pv] if pv is not None else [])
            units.append(unit)
            taken = {id(m) for m in unit}
    order = sorted((i for i, m in enumerate(marks) if id(m) not in taken), key=lambda i: (-marks[i]["priority"], i))
    units += [[marks[i]] for i in order]
    for r, unit in enumerate(units):
        lv = min(C.SENS_DEFAULT, _sens_for_rank(r, lad))
        if area == "pattern" and lv == 1 and not any(m.get("type") in SHAPES + ("pivot",) and
                                                     (m.get("detail") or {}).get("current", True) for m in unit):
            lv = 2              # r16 N9: level 1 is the current pattern's; a past base or a marker starts at level 2
        for m in unit:
            m["sens"] = lv


def stamp_extra_sens(area: str, n_base: int, extras: list) -> list:
    """`sens` 4-5 on an area's extra candidates (the area's own hint first, then priority), within the ladder: level 4
    shows at most BUDGET["sens"][area][3] marks in all (at least one more than level 3), level 5 at most [4] (at least
    two more). Over that an extra is not shipped. Returns the kept extras, best first."""
    lad = SENS_LADDER[area]
    order = sorted(range(len(extras)), key=lambda i: (extras[i].get("sens") or 4, -extras[i]["priority"], i))
    out, n = [], n_base
    for j, i in enumerate(order):
        m = extras[i]
        want = 5 if (m.get("sens") or 4) >= 5 else 4
        if want == 4 and (n + 1 <= lad[3] or j == 0):
            m["sens"] = 4
        elif n + 1 <= max(lad[4], n_base + 2):
            m["sens"] = 5
        else:
            continue
        n += 1
        out.append(m)
    return out


def merge_extras(capped: dict, base: dict, extras_raw: dict, S, ctx, dates: set, debug: Optional[dict]) -> dict:
    """The extras that survive the cross-area rules beside the drawn marks: {area: [mark]} (sens not yet stamped; the
    area's hint is kept in `sens`). The pass runs over copies of the per-area capped marks plus the extras at priority
    0, so an extra never wins a rule against a drawn mark (C14 keeps the higher priority); the drawn marks themselves
    come from the default pass and are not touched here."""
    seen = {m["id"] for a in C.AREAS for m in capped[a]} | {m["id"] for a in C.AREAS for m in base[a]}
    ex = {}
    for a in C.AREAS:
        ex[a] = []
        for m in extras_raw.get(a) or []:
            if m["id"] in seen:
                continue
            seen.add(m["id"])
            ex[a].append(m)
    if not any(ex.values()):
        return {a: [] for a in C.AREAS}
    pri = {m["id"]: (m["priority"], m.get("sens")) for a in C.AREAS for m in ex[a]}
    trial = {a: [dict(m) for m in capped[a]] + [dict(m, priority=0) for m in ex[a]] for a in C.AREAS}
    try:
        cross_area(trial, S, ctx, [])
    except Exception as e:  # noqa: BLE001  the default read still ships without its extras
        logger.exception("chart_iq v6: extras pass failed for %s %s", ctx.ticker, ctx.asof)
        if debug is not None:
            debug.setdefault("errors", []).append("extras: %s: %s" % (type(e).__name__, e))
        return {a: [] for a in C.AREAS}
    out = {}
    for a in C.AREAS:
        kept = []
        for m in trial[a]:
            if m["id"] not in pri:
                continue
            p, hint = pri[m["id"]]
            m = dict(m, priority=p)
            m["sens"] = hint if hint in (4, 5) else 4
            if K.validate_mark(m, ctx.asof, dates):
                continue
            kept.append(m)
        out[a] = kept
    return out


# r13 fix 5 (history labels, ~7.4 per chart that no trader draws): at the default level a candle, cycle or pattern
# event marker shows only when it is from the last DECLUTTER_SESSIONS sessions and not older than the current base; the others
# move to levels 4-5 (never deleted: they are what the top levels are for). Exhaustion ext. and Inside day keep their
# area's own rules (the two families the ledger slice found well above their control); the plan's trigger mark stays.
DECLUTTER = True                # the switch (tests of the older composer rules isolate their own rule with it)
DECLUTTER_SESSIONS = 3
DECLUTTER_KEEP = ("Exhaustion ext.", "Inside day")
DECLUTTER_SENS4_SESSIONS = 20   # a demoted marker this recent shows at level 4, an older one at 5
DECLUTTER_CATALYST_SESSIONS = 40  # the latest catalyst (PEG / ER Gapper / ER gap down / HVE) this recent stays: the move's
                                  # cause, not history (one marker at most)


def _event_marker(m: dict) -> bool:
    return m["area"] in ("candle", "cycle") or (m["area"] == "pattern" and m.get("type") == "marker")


def declutter(areas: dict, dates: list, plan: Optional[dict] = None, keep: Optional[set] = None) -> dict:
    """Split the stale event markers out of `areas` (in place) -> {area: [mark with sens 4|5]} (fix 5 above). `keep`:
    ids that stay whatever their age (r15 H9: the window's biggest event)."""
    if not DECLUTTER:
        return {a: [] for a in C.AREAS}
    idx = {d: i for i, d in enumerate(dates)}
    k = len(dates) - 1
    shape = _shape({"pattern": [m for m in areas.get("pattern") or [] if (m.get("detail") or {}).get("current", True)
                                and m.get("type") in SHAPES]})
    start = (shape.get("detail") or {}).get("start") if shape is not None else None
    keep = set(keep or ()) | {((plan or {}).get("trigger") or {}).get("mark_id")}
    cats = [m for a in ("candle", "pattern") for m in areas.get(a) or [] if _event_marker(m) and m.get("label") in CATALYSTS
            and m.get("d0") in idx and k - idx[m["d0"]] <= DECLUTTER_CATALYST_SESSIONS]
    if cats:
        keep.add(max(cats, key=lambda m: (m["d0"], m["priority"]))["id"])
    out = {a: [] for a in C.AREAS}
    for a in ("candle", "cycle", "pattern"):
        kept = []
        for m in areas.get(a) or []:
            d0 = m.get("d0")
            if (not _event_marker(m) or m.get("label") in DECLUTTER_KEEP or m["id"] in keep or d0 not in idx
                    or (k - idx[d0] <= DECLUTTER_SESSIONS and not (isinstance(start, str) and d0 < start))):
                kept.append(m)
                continue
            out[a].append(dict(m, sens=4 if k - idx[d0] <= DECLUTTER_SENS4_SESSIONS else 5))
        areas[a] = kept
    return out


# r15 H9 (+ r16 R3): the window's biggest event always shows at the default level. The r13 declutter aged catalyst
# markers out and the gap band is a key only near the close, so a +23% gap on 20x volume could leave no mark at any
# level. The event: the largest open gap (by %) of the last EVENT_LOOK sessions that cleared EVENT_ATR of the prior
# bar's ATR on EVENT_VM x the 50-day volume. Its unfilled gap band becomes a key; else its catalyst marker is exempt from
# the age-out; else (a filled gap with no catalyst word) a dated "Gap up" / "Gap down" event marker is added.
EVENT_LOOK = 60
EVENT_ATR = 2.0
EVENT_VM = 3.0
EVENT_PRIORITY = 85             # under the current shape (95) and its pivot (92), over a setup (82) and past bases


def window_event(S) -> Optional[dict]:
    """{k, d, gap_pct, vm, up} for the biggest event of the last EVENT_LOOK sessions, else None. Pure."""
    best = None
    for k in range(max(1, S.n - EVENT_LOOK), S.n):
        pc = S.c[k - 1]
        vm = C.vol_mult(S, k)
        if pc <= 0 or vm is None or vm < EVENT_VM or abs(S.o[k] - pc) < EVENT_ATR * C.atr_prior(S, k):
            continue
        g = S.o[k] / pc - 1
        if best is None or abs(g) > abs(best["gap_pct"]) / 100:
            best = {"k": k, "d": S.t(k), "gap_pct": round(100 * g, 1), "vm": round(vm, 1), "up": g > 0}
    return best


def biggest_event(areas: dict, S, ctx) -> tuple:
    """H9 over the default-level marks (in place); returns (the ids declutter must keep, the pattern marks the added
    event marker pushed out of the area's budget: they ship at level 4)."""
    ev = window_event(S)
    if ev is None:
        return set(), []
    d = ev["d"]
    for g in areas.get("gap") or []:
        if g.get("d0") == d:
            det = dict(g.get("detail") or {})
            if not det.get("key"):
                det["key"], det["key_why"] = True, "event"
                g["detail"] = det
            return {g["id"]}, []
    mk = [m for m in areas.get("pattern") or [] if m.get("type") == "marker" and m.get("d0") == d]
    if mk:
        best = max(mk, key=lambda m: m["priority"])
        best["priority"] = max(best["priority"], EVENT_PRIORITY)
        return {best["id"]}, []
    k = ev["k"]
    fill = next((j for j in range(k + 1, S.n) if (S.c[j] <= S.c[k - 1] if ev["up"] else S.c[j] >= S.c[k - 1])), None)
    word = "Gap up" if ev["up"] else "Gap down"
    text = "Opened %+.1f%% on %.1fx the 50-day volume, the largest gap of the last %d sessions." % (
        ev["gap_pct"], ev["vm"], EVENT_LOOK)
    if fill is not None:
        text += " Filled by the %s close." % C.md(S.t(fill), ref=ctx.asof)
    m = K.mark("pattern", "marker", "bull" if ev["up"] else "bear", word, anchors=("event", d),
               priority=EVENT_PRIORITY, hover_title="%s %s · %+.1f%%" % (word, C.md(d, ref=ctx.asof), ev["gap_pct"]),
               hover_text=text[:K.HOVER_TEXT_MAX], d0=d, at="high" if ev["up"] else "low",
               detail={"kind": "event", "gap_pct": ev["gap_pct"], "vm": ev["vm"],
                       "filled": S.t(fill) if fill is not None else None})
    pat = list(areas.get("pattern") or [])
    bumped = []
    while len(pat) >= C.BUDGET["desktop"]["pattern"]:
        movable = [x for x in pat if x["type"] != "pivot" and not (x["type"] in SHAPES and
                                                                  (x.get("detail") or {}).get("current", True))]
        if not movable:
            return set(), []
        low = min(movable, key=lambda x: x["priority"])
        pat.remove(low)
        bumped.append(dict(low, sens=4))
    areas["pattern"] = pat + [m]
    return {m["id"]}, bumped


def apply_sens(areas: dict, extras: dict, close: Optional[float], demoted: Optional[dict] = None) -> dict:
    """The payload's areas: the default marks stamped 1-3 (gaps up to 5), then each area's extras stamped 4-5 behind
    them (the markers declutter() moved off the default level first, with their 4 / 5 hint; the ladder's level-5 ceiling
    still holds); yields_to pointing at a mark the payload does not ship is dropped."""
    out = {}
    for a in C.AREAS:
        base = [dict(m) for m in areas[a]]
        stamp_base_sens(a, base, close)
        # the demoted markers rank ahead of the area's own extras (they were drawn before), inside the same ladder
        pool = [dict(m) for m in (demoted or {}).get(a) or []] + [dict(m) for m in extras.get(a) or []]
        out[a] = base + stamp_extra_sens(a, len(base), pool)
    _prune_yields(out)
    return out


def levels_of(on) -> dict:
    """{area: level 0-5} from the switches: a dict of levels (True = the default level, False / 0 = off) or, as before
    v6.13, a list of the areas switched on (each at the default level)."""
    if isinstance(on, dict):
        out = {}
        for a in C.AREAS:
            v = on.get(a)
            if v is True:
                v = C.SENS_DEFAULT
            out[a] = max(0, min(C.SENS_LEVELS, v)) if isinstance(v, int) and not isinstance(v, bool) else 0
        return out
    on = set(on or ())
    return {a: (C.SENS_DEFAULT if a in on else 0) for a in C.AREAS}


GAP_SOLO_BOOST = 2     # C13 kept: the Gaps view ALONE reads two levels higher (at the default 3 it draws the full set)


def view_level(area: str, level: int, on) -> int:
    """The level an area's marks are filtered at in one view: its own, except the gaps when they are the only area on
    (C13: the Gaps view alone drew the full Deepvue set; at the default level it still does, and level 1 is the keys)."""
    if area == "gap" and set(on) == {"gap"}:
        return min(C.SENS_LEVELS, level + GAP_SOLO_BOOST)
    return level


def level_cap(budget: dict, area: str, level: int, phone: bool = False) -> int:
    """An area's per-view cap at a level: the budget up to the default level; above it the ladder (desktop), or the
    phone budget plus half the ladder's growth (phone, never past the desktop number). The client's levelCap."""
    dev = budget["phone" if phone else "desktop"]
    cap = dev[area]
    if level <= C.SENS_DEFAULT:
        return cap
    lad = (budget.get("sens") or C.BUDGET["sens"])[area]
    desk = max(budget["desktop"][area], lad[level - 1])
    if not phone:
        return desk
    return min(desk, cap + (lad[level - 1] - lad[C.SENS_DEFAULT - 1] + 1) // 2)


def global_cap_at(budget: dict, levels: dict, phone: bool = False) -> int:
    """The global cap of a view: the budget's, plus what each area above the default level adds to its own cap."""
    g = budget["phone" if phone else "desktop"]["global"]
    for a, lv in levels.items():
        if lv > C.SENS_DEFAULT:
            g += level_cap(budget, a, lv, phone) - level_cap(budget, a, C.SENS_DEFAULT, phone)
    return g


def default_areas(areas: dict) -> dict:
    """{area: marks} as the default level reads them for the plan-side consumers (Focus, the state row): every area cut
    to at_default, except the gaps, whose own rules (C13's key flag, Focus's 2 ATR reach) already pick among all of
    them, as before v6.13."""
    return {a: (list(ms or []) if a == "gap" else at_default(ms)) for a, ms in (areas or {}).items()}


def at_default(marks: list) -> list:
    """The marks shown at the default level (sens <= 3; a mark without `sens` counts as 3): what the plan card, the
    Focus view and the state row read."""
    return [m for m in marks or [] if isinstance(m, dict) and K.sens_of(m) <= C.SENS_DEFAULT]


# ------------------------------------------------------------------------------------------------------- read line

def _sr_words(m: dict, close: float) -> str:
    word = "support" if m["role"] == "support" else "resistance"
    lo, hi = interval(m)
    if m["type"] == "band" and lo <= close <= hi:
        return "at %s %s–%s" % (word, C.px(lo), C.px(hi))
    return "%s %s" % (word, C.px(near_price(m)))


def _pattern_words(shape: dict, pivot: Optional[dict]) -> str:
    d = shape.get("detail") or {}
    name = d.get("name") or shape["label"].rsplit(" ", 1)[0]
    if name == "Cup with handle":
        name = "Cup w/ handle"
    name = name if name.startswith(KEEP_CASE) else name[0].lower() + name[1:]
    state = STATE_WORDS.get(d.get("state"), d.get("state") or "")
    mid = ("%s %s" % (name, state)).strip()
    if pivot is not None:
        mid += ", pivot %s" % C.px(pivot["price"])
    return mid


PIN_DROP_KINDS = ("slingshot", "3wt")     # r17: the round's setup words are setups too (a pinned tape reads tight)


def c16_pinned(areas: dict, S, log: list) -> None:
    """r15 H5: on a pinned tape (common.pinned: a month of sub-0.6% days in a narrow range, a pending deal) the current
    pattern, its pivot and every setup marker are dropped: there is no setup to act on. History and levels stay."""
    if C.pinned(S.h, S.l) is None:
        return
    keep = []
    for m in areas.get("pattern") or []:
        d = m.get("detail") or {}
        if m["type"] == "pivot" or (m["type"] in SHAPES and d.get("current", True)) or                 (m["type"] == "marker" and d.get("trigger") is not None) or d.get("kind") in PIN_DROP_KINDS:
            log.append(("C16", "pinned: drop %s" % m["id"]))
            continue
        keep.append(m)
    areas["pattern"] = keep


def read_line(S, ctx, areas: dict, cycle_now: Optional[dict]) -> str:
    """C12: <trend_state> · <pattern + state + pivot, else the cycle phase> · <nearest S/R by its near edge>. The S/R
    slot measures every drawn S/R mark by its near edge (a close inside a zone is 'at' it). Slots drop from the right
    to fit 90 characters."""
    parts = [ctx.regime["label"]]
    shape, pivot = _shape(areas), _pivot(areas)
    pin = C.pinned(S.h, S.l)
    ext = ctx.regime.get("extreme")
    if pin is not None:            # r15 H5: a pinned tape has no setups and says so
        parts.append("pinned %d sessions: ADR %s%%, %s%% range; no setups" % (C.PIN_BARS, pin["adr"], pin["range"]))
    elif ext is not None:          # r15 H12: an extreme tape gets levels only
        parts.append("high volatility (%s): levels only, no plan" % ext["why"])
    elif shape is not None:
        parts.append(_pattern_words(shape, pivot))
    elif cycle_now and cycle_now.get("phase"):
        parts.append(cycle_now["phase"][0].lower() + cycle_now["phase"][1:])

    def dist(m):
        lo, hi = interval(m)
        return 0.0 if lo <= ctx.close <= hi else abs(near_price(m) - ctx.close)

    near = min(areas["sr"], key=dist, default=None)
    if near is not None:
        parts.append(_sr_words(near, ctx.close))
    line = " · ".join(parts)
    while len(line) > K.READ_LINE_MAX and len(parts) > 1:
        parts.pop()
        line = " · ".join(parts)
    return line[:K.READ_LINE_MAX]


# ------------------------------------------------------------------------------------------- the client's selection

def global_cap(marks: list, cap: int, close: Optional[float]) -> list:
    """C8 over the marks one view draws: over the cap, drop the oldest candle history -> the oldest cycle mark -> the
    farthest gap -> the second trend line -> the farthest S/R, then the rest by lowest priority. The current pattern
    (shape and pivot) and the nearest S/R per side are never dropped. Kept marks come back in input order.
    The reference for the client's globalCap (chartIqPlan.js); the two must agree."""
    if len(marks) <= cap:
        return list(marks)

    def dist(m):
        p = near_price(m)
        return 0.0 if p is None or close is None else abs(p - close)

    nearest = set()
    for role in ("support", "resistance"):
        side = [m for m in marks if m["area"] == "sr" and m["role"] == role]
        if side:
            nearest.add(min(side, key=dist)["id"])

    def protected(m):
        return m["id"] in nearest or (m["area"] == "pattern" and m["type"] != "marker")

    def is_now(m):
        d = m.get("detail") or {}
        if "now" in d:                       # v7 candle: LIVE history marks are pending too, but only the now candle
            return bool(d["now"])            # is protected (detail.now)
        return m.get("status") == "pending"

    trend = sorted([m for m in marks if m["area"] == "trend"], key=lambda m: -m["priority"])
    queue = (sorted([m for m in marks if m["area"] == "candle" and not is_now(m)], key=lambda m: m.get("d0") or "")
             + sorted([m for m in marks if m["area"] == "cycle"], key=lambda m: m.get("d0") or "")
             + sorted([m for m in marks if m["area"] == "gap"], key=lambda m: -dist(m))
             + list(reversed(trend[1:]))
             + sorted([m for m in marks if m["area"] == "sr"], key=lambda m: -dist(m)))
    queued = {m["id"] for m in queue}
    queue += sorted([m for m in marks if m["id"] not in queued], key=lambda m: m["priority"])
    drop, n = set(), len(marks)
    for m in queue:
        if n <= cap:
            break
        if protected(m) or m["id"] in drop:
            continue
        drop.add(m["id"])
        n -= 1
    return [m for m in marks if m["id"] not in drop]


def gap_view_marks(gaps: list, on) -> list:
    """C13 view rule: the Gaps view ALONE draws the full Deepvue set; any view with another area on (the ALL view) draws
    only the key gaps. A payload whose gaps carry no `key` field (an older engine) keeps them all."""
    if set(on) == {"gap"} or not any("key" in (m.get("detail") or {}) for m in gaps):
        return list(gaps)
    return [m for m in gaps if (m.get("detail") or {}).get("key")]


def default_view_bars(payload: dict) -> int:
    """The default frame (sessions shown at first; the rest of the loaded bars stay pannable): DEFAULT_VIEW_BARS, widened
    so the CURRENT pattern and VIEW_PAD_BARS before it fit, at most VIEW_MAX_BARS, never more than the bars there are.
    The reference for the client's defaultViewBars (chartIqPlan.js) and the lab's renders."""
    bars = payload.get("bars") or []
    n = len(bars)
    want = DEFAULT_VIEW_BARS
    idx = {b["t"]: i for i, b in enumerate(bars)}
    pats = [m for m in at_default((payload.get("areas") or {}).get("pattern") or [])
            if m.get("type") in SHAPES and (m.get("detail") or {}).get("current", True)
            and (m.get("detail") or {}).get("start") in idx]
    for m in pats:
        d = m.get("detail") or {}
        want = max(want, min(VIEW_MAX_BARS, n - idx[d["start"]] + VIEW_PAD_BARS))
    if len(pats) == 1:
        d = pats[0].get("detail") or {}
        if (d.get("name") in SHORT_NAMES or str(pats[0].get("label") or "").startswith(SHORT_NAMES))                 and n - idx[d["start"]] <= SHORT_PATTERN_BARS:
            want = SHORT_VIEW_BARS               # r13 fix 11: a short flag / wedge fills the frame's right third
    return max(1, min(n, want)) if n else DEFAULT_VIEW_BARS


def _yields(m: dict, visible) -> bool:
    """m yields to a visible mark. `visible` a set of ids, or (r15 H7) {id: sens}: then only to a mark at the same or a
    lower level than m, so raising a level never hides a mark a lower level shows (a base box hid at level 2 when the
    channel it yields to entered there; a catalyst marker when its gap entered at level 4)."""
    if isinstance(visible, dict):
        mine = K.sens_of(m)
        return any(t != m["id"] and t in visible and visible[t] <= mine for t in m.get("yields_to") or [])
    return any(t != m["id"] and t in visible for t in m.get("yields_to") or [])


def select_view(payload: dict, on=C.DEFAULT_AREAS, phone: bool = False, view: str = "full") -> list:
    """What one view draws: the areas switched on (v6.13: `on` may be {area: level 0-5}; a mark shows when its area's
    level >= its `sens`), each cut to its budget (level_cap), a catalyst marker that yields to a drawn gap hidden
    whole, the global cap, then yields_to resolved. Returns [(mark, text_hidden, geom_hidden)] in area order.
    view="focus": focus_marks() instead of the budget (the same yields_to resolution after it).
    The reference for the client's selectMarks (chartIqPlan.js)."""
    if view == "focus":
        chosen = focus_marks(payload, on)
        ids = {m["id"] for m in chosen}
        order = {a: i for i, a in enumerate(C.AREAS)}
        chosen.sort(key=lambda m: order[m["area"]])
        out = []
        for m in chosen:
            y = _yields(m, ids)
            geom = y and (m["area"] == "gap" or (m["area"] == "pattern" and m["type"] in SHAPES))
            out.append((m, y and not geom, geom))
        return out
    full_budget = payload["budget"]
    budget = full_budget["phone" if phone else "desktop"]
    lv = levels_of(on)
    on_set = {a for a in C.AREAS if lv[a]}
    chosen = []
    for area in C.AREAS:
        if lv[area]:
            every = list(payload["areas"].get(area) or [])     # an older payload has no `ref` area
            ms = [m for m in every if K.sens_of(m) <= view_level(area, lv[area], on_set)]
            if area == "gap" and not any("sens" in m for m in every):
                ms = gap_view_marks(ms, on_set)       # an older payload (no sens): the C13 view rule
            chosen += cap_area(area, ms, level_cap(full_budget, area, lv[area], phone))
    ids = {m["id"]: K.sens_of(m) for m in chosen}
    whole = [m for m in chosen if m["area"] == "pattern" and m["type"] == "marker" and _yields(m, ids)]
    chosen = [m for m in chosen if m not in whole]
    bars = payload.get("bars") or []
    close = bars[-1]["c"] if bars else None
    gcap = global_cap_at(full_budget, lv, phone)
    chosen = global_cap(chosen, gcap, close)
    ids = {m["id"]: K.sens_of(m) for m in chosen}
    for m in whole:
        if not _yields(m, ids) and len(chosen) < gcap:
            chosen.append(m)
            ids[m["id"]] = K.sens_of(m)
    order = {a: i for i, a in enumerate(C.AREAS)}
    chosen.sort(key=lambda m: order[m["area"]])
    out = []
    for m in chosen:
        y = _yields(m, ids)
        geom = y and (m["area"] == "gap" or (m["area"] == "pattern" and m["type"] in SHAPES))
        out.append((m, y and not geom, geom))
    return out


def view_labels(payload: dict, on=C.DEFAULT_AREAS, phone: bool = False, view: str = "full") -> list:
    """The at-mark labels one view writes (C5 one per bar, C6 edge/gutter zones): [(mark, date, zone)], rank order.
    The reference for the client's planLabels."""
    dates = [b["t"] for b in payload.get("bars") or []]
    idx = {d: i for i, d in enumerate(dates)}
    n = len(dates)
    sel = select_view(payload, on, phone, view)
    want = []
    for m, text_hidden, _ in sel:
        a = label_anchor(m)
        if a is None or text_hidden or a[1] not in idx:
            continue
        if m["area"] == "gap" and (m.get("detail") or {}).get("show_label") is False:
            continue
        if phone and a[0] != LABEL_RANK["name"]:
            continue
        want.append((a[0], -m["priority"], idx[a[1]], m))
    want.sort(key=lambda x: (x[0], x[1]))
    used, out, trend_texts = set(), [], set()
    for _, _, k, m in want:
        if m["area"] == "trend" and m["label"] in trend_texts:
            continue                       # v11: one trend label per text (the judge saw two "Downtrend line")
        gutter = m["area"] == "gap" and k >= n - GUTTER_BARS
        if not gutter:
            if k in used:
                continue
            used.add(k)
        if m["area"] == "trend":
            trend_texts.add(m["label"])
        out.append((m, dates[k], "gutter" if gutter else "edge" if k >= n - EDGE_BARS else "normal"))
    return out


# ----------------------------------------------------------------------------------------------------- focus view

def _wilder_atr(bars: list) -> float:
    return C.wilder_atr(bars)[-1] if bars else 0.0


def _payload_atr(payload: dict) -> float:
    pl = payload.get("plan") or {}
    a = pl.get("atr")
    if isinstance(a, (int, float)) and a > 0:
        return float(a)
    return _wilder_atr(payload.get("bars") or [])


def _gap_dist(m: dict, close: float) -> float:
    lo, hi = float(m["lo"]), float(m["hi"])
    return 0.0 if lo <= close <= hi else min(abs(close - lo), abs(close - hi))


def _ref_price(m: dict) -> Optional[float]:
    """r19 B4: where a reference line is today: an AVWAP's value on the last session (detail.now), a weekly level's
    price."""
    d = m.get("detail") or {}
    if d.get("kind") == "avwap":
        return d.get("now") if isinstance(d.get("now"), (int, float)) else None
    return m.get("price") if isinstance(m.get("price"), (int, float)) else None


def focus_marks(payload: dict, on=C.DEFAULT_AREAS) -> list:
    """The Focus view (roadmap item 1, owner ruling D2: selectable, default unchanged): at most FOCUS_MAX items, in
    this order, each only when its area is switched on and no item already drawn says the same price:
      1. the current pattern: its shape and its pivot / buy zone (one item);
      2. the trigger: plan.trigger.mark_id (the pivot, a setup marker or sr.trigger_level), else an S/R mark with
         detail.trigger;
      3. the structural stop level: the plan's structure stop mark, else the nearest support sr.tag_structural named;
      4. the nearest resistance, 5. the nearest support (by near edge; when the nearest one is already drawn, or within
         FOCUS_DUP_ATR of a drawn horizontal, it IS that horizontal and the slot is filled: no farther level comes in).
    Plus (r13), outside the FOCUS_MAX items: 6. the top-priority trendline (FOCUS_TREND_MAX); 7. a second support, the
    base floor / breakout shelf under the drawn ones: a support under the close, more than FOCUS_SUPPORT2_ATR from
    every drawn horizontal and within FOCUS_SUPPORT2_DEPTH of the close, a structural one (detail.structural) first,
    else the nearest. Plus the unfilled gaps within FOCUS_GAP_ATR of the close (at most FOCUS_GAPS_MAX, nearest first, no
    slivers). Candles and cycle get no ink here: candle_now / cycle_now go to the now chip. The reference for the
    client's focusMarks (chartIqPlan.js); the two must agree.
    r19 B4: the ref area joins Focus. The AVWAP behind an "AVWAP reclaim" trigger is the trigger item (2.); else the one
    reference line nearest the close within FOCUS_REF_ATR is drawn, outside the FOCUS_MAX items."""
    A = default_areas(payload.get("areas"))         # v6.13: the default level's marks (all the gaps, as before)
    # r15 H8: a level held over from yesterday (sr.hold_identity, detail.held) is Full-view continuity, not a Focus pick
    A["sr"] = [m for m in A.get("sr") or [] if not (m.get("detail") or {}).get("held")]
    on = {a for a, v in levels_of(on).items() if v} & set(FOCUS_AREAS)
    bars = payload.get("bars") or []
    if not bars:
        return []
    close = float(bars[-1]["c"])
    atr = _payload_atr(payload) or 1e-9
    plan = payload.get("plan") or {}
    pool = {m["id"]: m for a in C.AREAS if a in on for m in A.get(a) or []}
    items, used, prices = [], set(), []

    def dup(m):
        p = near_price(m)
        return p is not None and any(abs(p - q) <= FOCUS_DUP_ATR * atr for q in prices)

    def add(*ms):
        ms = [m for m in ms if m is not None and m["id"] not in used]
        if not ms:
            return
        items.append(ms)
        for m in ms:
            used.add(m["id"])
            if m["type"] in ("level", "band", "pivot"):
                prices.append(near_price(m))

    if "pattern" in on:
        shape = _shape({"pattern": [m for m in A.get("pattern") or [] if (m.get("detail") or {}).get("current", True)]})
        add(shape, _pivot(A) if shape is not None else None)
    tid = (plan.get("trigger") or {}).get("mark_id")
    trig = pool.get(tid) if tid else None
    if trig is None and not plan:
        trig = next((m for m in A.get("sr") or [] if "sr" in on and (m.get("detail") or {}).get("trigger")), None)
    add(trig)
    sid = next((s.get("mark_id") for s in plan.get("stops") or [] if s.get("kind") == "structure"), None)
    struct = pool.get(sid) if sid else None
    if struct is None and not plan and "sr" in on:
        sup = [m for m in A.get("sr") or [] if m["role"] == "support" and (m.get("detail") or {}).get("structural")
               and near_price(m) is not None and near_price(m) <= close]
        struct = max(sup, key=near_price, default=None)
    add(struct)
    if "sr" in on:
        for role in ("resistance", "support"):
            side = [m for m in A.get("sr") or [] if m["role"] == role and near_price(m) is not None]
            near = min(side, key=lambda m: 0.0 if interval(m)[0] <= close <= interval(m)[1] else abs(near_price(m) - close),
                       default=None)
            if near is not None and near["id"] not in used and not dup(near):
                add(near)                    # the nearest one already drawn, or at a drawn price, fills the slot
    marks = [m for it in items[:FOCUS_MAX] for m in it]
    if "trend" in on:
        tr = A.get("trend") or []
        best = None
        for m in tr:                                   # the first of the highest priority (the client's reduce)
            if best is None or (m.get("priority") or 0) > (best.get("priority") or 0):
                best = m
        if best is not None and FOCUS_TREND_MAX:
            marks.append(best)
    if "sr" in on:
        drawn = [near_price(m) for m in marks if m["type"] in ("level", "band", "pivot") and near_price(m) is not None]
        have = {m["id"] for m in marks}
        cand = [m for m in A.get("sr") or [] if m["role"] == "support" and m["id"] not in have
                and near_price(m) is not None and near_price(m) < close
                and (close - near_price(m)) / close <= FOCUS_SUPPORT2_DEPTH
                and all(abs(near_price(m) - q) > FOCUS_SUPPORT2_ATR * atr for q in drawn)]
        if cand:
            struct2 = [m for m in cand if (m.get("detail") or {}).get("structural")]
            marks.append(max(struct2 or cand, key=near_price))
    if "ref" in on and not any(m.get("area") == "ref" for m in marks):
        # r19 B4: the one reference line nearest the close, within FOCUS_REF_ATR (an AVWAP's price is today's value)
        near = [(abs(p - close), i, m) for i, m in enumerate(A.get("ref") or []) for p in (_ref_price(m),) if p is not None]
        best = min(near, default=None)
        if best is not None and best[0] <= FOCUS_REF_ATR * atr:
            marks.append(best[2])
    if "gap" in on:
        gaps = [m for m in A.get("gap") or [] if not (m.get("detail") or {}).get("sliver")
                and m.get("lo") is not None and _gap_dist(m, close) <= FOCUS_GAP_ATR * atr]
        marks += sorted(gaps, key=lambda m: _gap_dist(m, close))[:FOCUS_GAPS_MAX]
    return marks


# ---------------------------------------------------------------------------------------------------------- plan

def build_plan(payload: dict, debug: Optional[dict] = None) -> Optional[dict]:
    """v6/plan.py over the finished payload (roadmap item 2). Never takes the chart down: a bug logs and ships no plan;
    a plan that fails contract.validate_plan is dropped (logged)."""
    try:
        from . import plan as _plan
        pl = _plan.build(payload)
    except Exception as e:  # noqa: BLE001
        logger.exception("chart_iq v6: plan failed for %s %s", payload.get("ticker"), payload.get("asof"))
        if debug is not None:
            debug.setdefault("errors", []).append("plan: %s: %s" % (type(e).__name__, e))
        return None
    if pl is None:
        return None
    probs = K.validate_plan(pl)
    if probs:
        logger.warning("chart_iq v6: %s %s plan invalid: %s", payload.get("ticker"), payload.get("asof"), probs[:3])
        if debug is not None:
            debug.setdefault("dropped", []).extend("plan: %s" % x for x in probs)
        return None
    return pl


# ---------------------------------------------------------------------------------------------------------- payload

def build_ref(S, ctx, areas: dict, dates: set, debug: Optional[dict], extras_raw: Optional[dict] = None) -> list:
    """r19 B3: the reference lines (v6/ref.py) into areas["ref"] (in place, validated and capped; a weekly level a drawn
    S/R level holds joins it there instead). Returns the ref extras (level 4). Never raises: a failure ships no lines."""
    mod = area_module("ref")
    build = getattr(mod, "build", None) if mod is not None else None
    if build is None or S.n < C.FLOORS["ref"]:
        return []
    try:
        rb = build(S, ctx, areas, extras_raw)
        areas["ref"] = _cap("ref", _valid("ref", [plain(m) for m in rb.get("marks") or []], ctx.asof, dates, debug),
                            debug)
        extra = _valid("ref", [plain(m) for m in rb.get("extra") or []], ctx.asof, dates, debug)
        for m in areas["ref"]:
            m.pop("sens", None)
        return extra
    except Exception as e:  # noqa: BLE001  an extra: a bug ships the read without it
        logger.exception("chart_iq v6: ref failed for %s %s", ctx.ticker, ctx.asof)
        if debug is not None:
            debug.setdefault("errors", []).append("ref: %s: %s" % (type(e).__name__, e))
        return []


def _facts_sep() -> str:
    from . import facts as _facts
    return _facts.SEP


def _empty(ticker: str, bars: list, notice: Optional[str]) -> dict:
    last = bars[-1]["t"] if bars else None
    w = bars[-C.WINDOW:]
    return {"engine": ENGINE, "version": VERSION, "ui_version": UI_VERSION, "ticker": ticker, "asof": last,
            "window": [w[0]["t"], last] if w else [None, None], "bars": bars, "read_line": notice or "",
            "trend_state": {"label": "Sideways", "tone": "sideways"}, "cycle_now": None, "candle_now": None,
            "notes": [], "card": {}, "budget": C.BUDGET, "series": {"ema10": [], "ema20": []},
            "areas": {a: [] for a in C.AREAS}, "validated": False}


def analyze(ticker: str, asof: Optional[str] = None, bars: Optional[list] = None, debug: bool = False,
            opts: Optional[dict] = None) -> dict:
    """The v6 payload for one chart as of one day.

    bars=None reads bars.db through the engine's loader (latest session when asof is None). Given bars (a fixture or the
    pipeline's read), they are cleaned and cut at `asof`. `opts` reaches every area as ctx.opts (the gap area's
    confirmed earnings dates: {"earnings": [...]}). Returns {"error": ...} only when there are no bars at all."""
    t0 = time.time()
    ticker = ticker.upper().strip()
    if bars is not None:
        # a fixture or the pipeline's read: sessions in date order, one bar per session (the later one wins)
        byday = {}
        for b in bars:
            if isinstance(b, dict) and isinstance(b.get("t"), str):
                byday[b["t"]] = b
        bars = [byday[t] for t in sorted(byday)]
    raw = C.load_bars(ticker, asof) if bars is None else C.cut(C.clean(bars), asof)
    if not raw:
        return {"error": "%s: no daily bars%s" % (ticker, " as of %s" % asof if asof else "")}
    brk = C.data_break(raw)                   # H1: read only the sessions after a bad-data break in the window
    if brk is not None:
        raw = raw[brk["k"]:]
    if len(raw) < C.MIN_BARS:
        out = _empty(ticker, raw, brk["read"] if brk else C.SHORT_HISTORY_NOTICE)
        if brk:
            out["notice"] = brk["notice"]
        out["validated"] = True
        out["validated"] = not K.validate(out)
        return out
    dbg: Optional[dict] = {} if debug else None
    S = C.build(raw)
    ctx = C.make_ctx(S, ticker, opts=opts)
    y = C.yesterday(S, ctx)
    dates = {b["t"] for b in raw}

    results = {a: run_area(a, S, ctx, y, dbg) for a in C.AREAS}
    areas = {a: _valid(a, [plain(m) for m in results[a]["marks"]], ctx.asof, dates, dbg) for a in C.AREAS}
    for a in C.AREAS:                         # an area's own marks never arrive pre-stamped; compose owns `sens`
        for m in areas[a]:
            m.pop("sens", None)
    _dedupe(areas, dbg)
    areas = {a: _cap(a, areas[a], dbg) for a in C.AREAS}
    capped = areas
    extras_raw = {a: _valid(a, [plain(m) for m in results[a].get("extra") or []], ctx.asof, dates, dbg)
                  for a in C.AREAS}
    log: list = []
    try:
        trial = {a: [dict(m) for m in areas[a]] for a in C.AREAS}
        cross_area(trial, S, ctx, log)
        c16_pinned(trial, S, log)
        bad = [p for a in C.AREAS for m in trial[a] for p in K.validate_mark(m, ctx.asof, dates)]
        if bad:
            raise ValueError("cross-area pass produced invalid marks: %s" % bad[:3])
        areas = trial
    except Exception as e:  # noqa: BLE001  the per-area result still ships
        logger.exception("chart_iq v6: cross-area pass failed for %s %s", ticker, ctx.asof)
        if dbg is not None:
            dbg.setdefault("errors", []).append("compose: %s: %s" % (type(e).__name__, e))

    ref_extra = build_ref(S, ctx, areas, dates, dbg, extras_raw)   # r19 B3: AVWAP + weekly levels (read the finished areas)
    cyc_now = results["cycle"]["now"] if isinstance(results["cycle"]["now"], dict) else None
    can_now = results["candle"]["now"] if isinstance(results["candle"]["now"], dict) else None
    notes = []
    for a in C.AREAS:
        s = results[a]["note"]
        if isinstance(s, str) and s and s not in notes:
            notes.append(s)
    card = {}
    for a in C.AREAS:
        if isinstance(results[a]["card"], dict):
            card.update(plain(results[a]["card"]))
    cyc_now, can_now = plain(cyc_now), plain(can_now)

    w0 = ctx.w0
    payload = {
        "engine": ENGINE, "version": VERSION, "ui_version": UI_VERSION, "ticker": ticker, "asof": ctx.asof,
        "window": [S.t(w0), ctx.asof], "bars": raw, "read_line": read_line(S, ctx, areas, cyc_now),
        "trend_state": {"label": ctx.regime["label"], "tone": ctx.regime["tone"]},
        "cycle_now": cyc_now, "candle_now": can_now, "notes": notes, "card": card, "budget": C.BUDGET,
        "series": {"ema10": [C.rp(x) for x in S.e10[w0:]], "ema20": [C.rp(x) for x in S.e20[w0:]]},
        "areas": areas, "validated": True,
    }
    if asof and asof != ctx.asof:
        payload["requested"] = asof
    if brk is not None:
        payload["notice"] = brk["notice"]
        payload["read_line"] = brk["read"]
    try:                                    # r19 B1: the fact row (template, stage, tightness, history, ants)
        from . import facts as _facts
        payload["facts"] = _facts.build(S, ctx, broken=brk is not None)
    except Exception as e:  # noqa: BLE001  an extra: a bug ships the read without it
        logger.exception("chart_iq v6: facts failed for %s %s", ticker, ctx.asof)
        if dbg is not None:
            dbg.setdefault("errors", []).append("facts: %s: %s" % (type(e).__name__, e))
    pl = build_plan(payload, dbg)           # the plan reads the default level's marks only
    if pl is not None:
        payload["plan"] = pl
    extras = merge_extras(capped, areas, extras_raw, S, ctx, dates, dbg)
    extras["ref"] = ref_extra               # the ref area's own level-4 weekly level (it is built after the cross-area pass)
    ev_keep, ev_bumped = biggest_event(areas, S, ctx)
    demoted = declutter(areas, [b["t"] for b in raw], pl, keep=ev_keep)
    demoted["pattern"] = ev_bumped + demoted.get("pattern", [])
    payload["areas"] = apply_sens(areas, extras, ctx.close, demoted)
    try:                                    # r19 B2: the health marks (dated holding facts) into the cycle area
        from . import health as _health
        hb = _health.build(S, ctx, payload["areas"])
        good = [m for m in hb["marks"] if not K.validate_mark(m, ctx.asof, dates)]
        moved = hb.get("moved") or {}
        cyc = []
        for m in payload["areas"]["cycle"]:
            if m["id"] in moved:
                if moved[m["id"]] is None:
                    continue                # level-5 history pushed off by a health mark
                m = dict(m, sens=moved[m["id"]])
            cyc.append(m)
        payload["areas"]["cycle"] = cyc + good
        if moved:
            _prune_yields(payload["areas"])
        f = payload.get("facts")
        if isinstance(f, dict):
            f["health"] = hb["events"]
            if hb["item"]:
                items = [i for i in f.get("items") or [] if i.get("key") != "health"]
                at = next((i for i, x in enumerate(items) if x.get("key") == "tight"), len(items))
                items.insert(at, {"key": "health", "text": hb["item"]})
                f["items"] = items
                f["line"] = _facts_sep().join(i["text"] for i in items)
    except Exception as e:  # noqa: BLE001  an extra: a bug ships the read without it
        logger.exception("chart_iq v6: health failed for %s %s", ticker, ctx.asof)
        if dbg is not None:
            dbg.setdefault("errors", []).append("health: %s: %s" % (type(e).__name__, e))
    payload["built_s"] = round(time.time() - t0, 3)
    probs = K.validate(payload)
    if probs:
        payload["validated"] = False
        logger.warning("chart_iq v6: %s %s payload invalid: %s", ticker, ctx.asof, probs[:5])
        if dbg is not None:
            dbg["invalid"] = probs
    if dbg is not None:
        dbg["rules"] = log
        dbg["atr"] = round(ctx.atr, 4)
        payload["debug"] = dbg
    return payload
