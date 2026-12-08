"""Chart IQ v6 composer (U7): run the six areas, cap each one, apply the cross-area rules, write the read line, validate.

BUILD-PLAN section 3 owns the rules; this file implements C1-C5, C8 and C12 (contract.py owns C10, the client C6/C7/C11).

  C1  one price, one tag: an S/R level whose NEAR edge (support: top, resistance: bottom) is within 0.5 ATR of the
      pattern pivot is absorbed into the pivot (its evidence goes in the pivot's hover). The S/R slot is not backfilled.
  C2  pattern vs trend: (a) a trend mark whose anchors lie inside a NAMED pattern's span is dropped (the pattern owns
      it); (b) a channel that starts before a named pattern and runs into it is reduced to its trend rail
      (`Uptrend line` / `Downtrend line`); (c) an unnamed `Base` box `yields_to` a channel covering most of its span (the
      box geometry hides while the channel is drawn; the base label and pivot tag stay).
  C3  the gap band owns the gap day: the EP marker and plain-gap candle marks (`Gap & go`, `Gap up`, `Gap down`) on a
      drawn gap's day `yield_to` it, and their words go into the gap's hover.
  C4  a gap band that an S/R band or level covers for 60% or more of the GAP's height `yields_to` the S/R mark: one band
      is drawn, the gap keeps its left-end label and hover. (The plan says "of the smaller one"; measured on the 12, that
      hid ANF's 140-157 power gap behind a 4-point S/R band. The gap's own height is the measure that keeps the hole.)
  C5  label pile-ups: one label per bar in the order pattern name > setup/EP > gap > trend > cycle > candle; a candle and
      a cycle mark on one side within 3 bars are one turn (the cycle label wins); a Base n' break on a pattern-breakout
      or gap bar loses its label. Encoded as `yields_to` (text-only for trend, cycle and candle), so a switch that turns
      the winner off gives the text back. The client repeats the bar rule over what it actually draws.
  C8  budget: per-area caps here (the payload never exceeds them); the global cap depends on which areas are switched
      on, so the client applies it. `select_view` is the reference of that client rule (tests and the lab gallery).
  C12 read line: `<trend_state> · <pattern + state + pivot, else the cycle phase> · <nearest S/R by its near edge>`,
      at most 90 characters.

Area modules are imported defensively: a missing module, a module without find(), or a find() that raises gives that
area [] (logged). The cross-area pass never raises either: on a bug it logs and keeps the per-area result.
"""
from __future__ import annotations

import importlib
import logging
import time
from typing import Optional

from . import ENGINE, UI_VERSION, VERSION
from . import common as C
from . import contract as K

logger = logging.getLogger(__name__)

_MODULES: dict = {}

PIVOT_ABSORB_ATR = 0.5       # C1
GAP_UNDER_SR_SHARE = 0.60    # C4: share of the gap's height an S/R band must cover
BASE_UNDER_CHANNEL = 0.60    # C2c: share of the base's span the channel must cover
TURN_BARS = 3                # C5: one turn, one label
PLAIN_GAP_CANDLES = ("Gap & go", "Gap up", "Gap down")       # C3
SHAPES = ("box", "bowl", "w")
LABEL_RANK = {"name": 0, "setup": 1, "gap": 2, "trend": 3, "cycle": 4, "candle": 5}    # C5 order
TEXT_YIELDERS = ("trend", "cycle", "candle")     # areas whose yields_to hides TEXT only (the client's semantics)
EDGE_BARS = 5                # C6 (client): no at-mark text over the last 5 bars
GUTTER_BARS = 8              # C6 (client): a gap this recent is labelled in the right gutter

# read-line words for the pattern state (pattern.py detail.state)
STATE_WORDS = {"forming": "forming", "buy zone": "in the buy zone", "retest": "retesting", "extended": "extended",
               "broke out": "broke out", "worked": "worked"}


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
        return {"marks": [], "note": None, "card": None, "now": None}
    if isinstance(res, list):
        return {"marks": res, "note": None, "card": None, "now": None}
    return {"marks": list(res.get("marks") or []), "note": res.get("note"), "card": res.get("card"), "now": res.get("now")}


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
    Trend keeps 2 lines OR 1 channel: a channel is kept only when it is the area's highest-ranked mark (the client's
    capArea rule)."""
    order = sorted(range(len(marks)), key=lambda i: (-marks[i]["priority"], i))
    if area == "trend" and order and marks[order[0]]["type"] == "channel":
        keep = order[:min(1, cap)]
    elif area == "trend":
        keep = [i for i in order if marks[i]["type"] != "channel"][:cap]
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
    return not str(shape.get("label", "")).startswith("Base ")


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

def c1_pivot_absorbs_sr(areas: dict, ctx, log: list) -> None:
    pv = _pivot(areas)
    if pv is None or not ctx.atr:
        return
    tol = PIVOT_ABSORB_ATR * ctx.atr
    keep = []
    for m in areas["sr"]:
        p = near_price(m)
        if p is not None and abs(p - pv["price"]) <= tol:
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
    out = []
    for m in areas["trend"]:
        a0, a1 = span(m)
        end = m.get("ext_to") or m.get("d1") or ctx.asof
        if named and a0 >= s0 and a1 <= s1:
            log.append("C2a %s inside %s: dropped" % (m["label"], shape["label"]))
            continue
        if named and m["type"] == "channel" and a0 < s0 and end >= s0:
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


def c3_gap_owns_gap_day(areas: dict, log: list) -> None:
    gaps = {m["d0"]: m for m in areas["gap"]}
    if not gaps:
        return
    for area, test in (("pattern", lambda m: m["type"] == "marker" and m["label"] == "EP"),
                       ("candle", lambda m: m["label"] in PLAIN_GAP_CANDLES)):
        for m in areas[area]:
            g = gaps.get(m.get("d0"))
            if g is None or not test(m):
                continue
            if _add_yield(m, g["id"]):
                log.append("C3 %s %s yields to %s" % (area, m["label"], g["label"]))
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
            if _add_yield(g, best["id"]):
                log.append("C4 %s drawn as %s" % (g["label"], best["label"]))
                g["detail"] = dict(g.get("detail") or {}, under=best["id"])
                _append_hover(best, "%s sits in this zone." % g["hover"].get("title", g["label"]))


def label_anchor(m: dict) -> Optional[tuple]:
    """(rank, date) of a mark's at-mark label, or None for a mark without one (tags, unlabelled)."""
    if m.get("tag") or not m.get("label"):
        return None
    a = m["area"]
    if a == "pattern" and m["type"] in SHAPES and m.get("pts"):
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
            if m["area"] in TEXT_YIELDERS and _add_yield(m, win["id"]):
                log.append("C5 %s %s yields its label to %s" % (m["area"], m["label"], win["label"]))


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


def cross_area(areas: dict, S, ctx, log: list) -> None:
    """C1-C5 in order, then yields_to pointing at a mark that is not in the payload is dropped."""
    for a in C.AREAS:
        areas[a] = [_box_corners(m) for m in areas[a]]
    c1_pivot_absorbs_sr(areas, ctx, log)
    c2_pattern_vs_trend(areas, ctx, log)
    c3_gap_owns_gap_day(areas, log)
    c4_gap_under_sr(areas, log)
    c5_labels(areas, S, log)
    _prune_yields(areas)
    _gap_label_owner(areas, log)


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
    name = name if name.startswith("PEG") else name[0].lower() + name[1:]
    state = STATE_WORDS.get(d.get("state"), d.get("state") or "")
    mid = ("%s %s" % (name, state)).strip()
    if pivot is not None:
        mid += ", pivot %s" % C.px(pivot["price"])
    return mid


def read_line(S, ctx, areas: dict, cycle_now: Optional[dict]) -> str:
    """C12: <trend_state> · <pattern + state + pivot, else the cycle phase> · <nearest S/R by its near edge>. The S/R
    slot measures every drawn S/R mark by its near edge (a close inside a zone is 'at' it). Slots drop from the right
    to fit 90 characters."""
    parts = [ctx.regime["label"]]
    shape, pivot = _shape(areas), _pivot(areas)
    if shape is not None:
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
        return bool((m.get("detail") or {}).get("now")) or m.get("status") == "pending"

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


def _yields(m: dict, visible: set) -> bool:
    return any(t != m["id"] and t in visible for t in m.get("yields_to") or [])


def select_view(payload: dict, on=C.DEFAULT_AREAS, phone: bool = False) -> list:
    """What one view draws: the areas switched on, each cut to its budget, the EP that yields to a drawn gap hidden
    whole, the global cap, then yields_to resolved. Returns [(mark, text_hidden, geom_hidden)] in area order.
    The reference for the client's selectMarks (chartIqPlan.js)."""
    budget = payload["budget"]["phone" if phone else "desktop"]
    chosen = []
    for area in C.AREAS:
        if area in on:
            chosen += cap_area(area, list(payload["areas"][area]), budget[area])
    ids = {m["id"] for m in chosen}
    whole = [m for m in chosen if m["area"] == "pattern" and m["type"] == "marker" and _yields(m, ids)]
    chosen = [m for m in chosen if m not in whole]
    bars = payload.get("bars") or []
    close = bars[-1]["c"] if bars else None
    chosen = global_cap(chosen, budget["global"], close)
    ids = {m["id"] for m in chosen}
    for m in whole:
        if not _yields(m, ids) and len(chosen) < budget["global"]:
            chosen.append(m)
            ids.add(m["id"])
    order = {a: i for i, a in enumerate(C.AREAS)}
    chosen.sort(key=lambda m: order[m["area"]])
    out = []
    for m in chosen:
        y = _yields(m, ids)
        geom = y and (m["area"] == "gap" or (m["area"] == "pattern" and m["type"] in SHAPES))
        out.append((m, y and not geom, geom))
    return out


def view_labels(payload: dict, on=C.DEFAULT_AREAS, phone: bool = False) -> list:
    """The at-mark labels one view writes (C5 one per bar, C6 edge/gutter zones): [(mark, date, zone)], rank order.
    The reference for the client's planLabels."""
    dates = [b["t"] for b in payload.get("bars") or []]
    idx = {d: i for i, d in enumerate(dates)}
    n = len(dates)
    sel = select_view(payload, on, phone)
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
    used, out = set(), []
    for _, _, k, m in want:
        gutter = m["area"] == "gap" and k >= n - GUTTER_BARS
        if not gutter:
            if k in used:
                continue
            used.add(k)
        out.append((m, dates[k], "gutter" if gutter else "edge" if k >= n - EDGE_BARS else "normal"))
    return out


# ---------------------------------------------------------------------------------------------------------- payload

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
    raw = C.load_bars(ticker, asof) if bars is None else C.cut(C.clean(bars), asof)
    if not raw:
        return {"error": "%s: no daily bars%s" % (ticker, " as of %s" % asof if asof else "")}
    if len(raw) < C.MIN_BARS:
        out = _empty(ticker, raw, C.SHORT_HISTORY_NOTICE)
        out["validated"] = True
        out["validated"] = not K.validate(out)
        return out
    dbg: Optional[dict] = {} if debug else None
    S = C.build(raw)
    ctx = C.make_ctx(S, ticker, opts=opts)
    y = C.yesterday(S, ctx)
    dates = {b["t"] for b in raw}

    results = {a: run_area(a, S, ctx, y, dbg) for a in C.AREAS}
    areas = {a: _valid(a, results[a]["marks"], ctx.asof, dates, dbg) for a in C.AREAS}
    _dedupe(areas, dbg)
    areas = {a: _cap(a, areas[a], dbg) for a in C.AREAS}
    log: list = []
    try:
        trial = {a: [dict(m) for m in areas[a]] for a in C.AREAS}
        cross_area(trial, S, ctx, log)
        bad = [p for a in C.AREAS for m in trial[a] for p in K.validate_mark(m, ctx.asof, dates)]
        if bad:
            raise ValueError("cross-area pass produced invalid marks: %s" % bad[:3])
        areas = trial
    except Exception as e:  # noqa: BLE001  the per-area result still ships
        logger.exception("chart_iq v6: cross-area pass failed for %s %s", ticker, ctx.asof)
        if dbg is not None:
            dbg.setdefault("errors", []).append("compose: %s: %s" % (type(e).__name__, e))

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
            card.update(results[a]["card"])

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
