"""⭐⭐ (2026-12-22, rig grades on three asks: "member sees none of the build's drawings on the chart") NOTHING IN VIEW IS SAID.

A build was delivered, its reply described what it draws, and the chart the member opened showed none of it:

* trendlines that are taken off when price breaks them, with none unbroken on the newest bar (the check called it "its
  lines draw nothing on any of these bars" and sent it to a repair: it counts the drawings ALIVE AFTER THE LAST BAR, and
  the script had drawn a line on 87 of the last 250 days);
* zone boxes carried to the newest bar at prices far from where the stock trades now;
* a ladder of levels drawn above the highest price on screen (the chart has since let such drawings join its price
  scale while the candles keep half the pane, `drawingAnchor.js`; what is further than that still stays off screen).

This module answers ONE question from a run the check already made, with no model call: of everything the build draws
(lines and histograms, marks and shading, labels, boxes, lines and paths), IS ANY OF IT ON THE PART OF THE CHART A MEMBER
SEES ON OPEN? When none is and something exists elsewhere, the reply opens with that fact (`lead`):

* ``off``: its drawings reach the newest bars at prices clearly off the candles there (their price range is said);
* ``old``: the newest thing it drew is further back than the chart first shows (its date is said);
* ``ended``: it drew during the run and none of it is left after the last bar (the day the last one came off is said).

One more, said as an ordinary line and never as "nothing": ``some`` of its drawings on the newest bars are off the prices
there while the rest is in view (a ladder whose upper rungs are out of reach): those are named by their prices.
Which prices are "on screen" is decided in ONE function, `price_band`.
A drawing is called off those prices only when it stands on the chart's own first view (`sure`); it is said as above,
below, or both sides, with two of its prices at most, each one a price it stands at there now (`SOME_LEVELS_MAX`).

⛔ THE FALSE ALARM COSTS MORE THAN THE MISS. Anything in the window, anything this cannot place (a table, a kind it does
not know, a run that reported no geometry) and the fact is None: nothing is said. The window is wider than the chart's
own first view and the price scale is given all the room a chart could give it (`VIEW_BARS_MIN`, `SCALE_INNER`,
`VIEW_PAD`), so "off the prices on screen" means off them on every chart. The sentence names the bars the run read ("On the last 1500 daily bars, ending 11 Dec,"), as the check's other
lines do: the member's chart may hold more history than the run.

``DOOR_NOTHING_IN_VIEW=off``: no recorder in the run, no fact, no sentence, and `drawings-none` as it was before.
JavaScript lane only: the chart engine's Pine facts (``{live, ops, lost}``) carry no positions."""
from __future__ import annotations

import contextvars
import json
import logging
import math
import os
import pathlib
from functools import lru_cache
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

ENV = "DOOR_NOTHING_IN_VIEW"
#: where a run's drawings stand, in its drawing facts (`script_server_lane.run`; `placed` there is the picture compare's)
STAND = "stand"
#: the fact's key in a verdict's facts (and so in the answer's ``verified``)
FACT = "view"
#: THE WINDOW: the newest bars a member sees on open. The chart's own count is `door_self_verify.FIRST_VIEW_BARS`
#: (`StockChart.DEFAULT_VISIBLE_BARS`; 126 on the workspace's daily chart) and the rig's 1600 px picture shows about 160
#: daily bars. This is deliberately MORE than either, never fewer than the chart's own: a thing in the wider window is
#: counted as seen, so nothing is called out of view that a slightly wider screen would show.
VIEW_BARS_MIN = 200
#: ⭐⭐ THE PRICES ON SCREEN (`price_band`). What a script written for this chart draws on the price chart JOINS the price
#: scale, the nearest to the candles first, while the candles keep at least this share of the pane
#: (`drawingAnchor.js::CANDLES_KEEP`, read by `tests/test_door_nothing_in_view.py` so the two cannot drift)...
CANDLES_KEEP = 0.5
#: ...of the part of the pane the scale's margins leave (the chart's `inner`). The door does not know a member's margins,
#: so it takes ALL of the pane: more room than any chart gives, so a drawing this calls off screen is off on every chart.
#: ⛔ THE KNOB: the rig's picture leaves about 0.8; lowering this toward it names more far levels and risks naming one
#: that a chart with slim margins does show.
SCALE_INNER = 1.0
#: ...and what the scale then holds is padded by this share of itself above and below, for the margins themselves
VIEW_PAD = 0.15
#: ⭐⭐ (2026-12-25, engine 155: "one level, drawn two ways, was on the scale one way and off it the other") A FLAT DRAWING
#: NEAR PRICE JOINS THE SCALE AS A PLOTTED LINE DOES, whatever that leaves the candles: within the chart's own
#: `nearPriceBands(candles).level` (`drawingAnchor.js`, THE ONE AUTHORITY there for what joins the scale). The door does not
#: restate that rule: `near_price_bands` runs the chart's own function in QuickJS, as the check runs the chart's prelude.
#: Stored facts it answers: a level 1.3% under the candles was said to be "below the prices on screen" beside a
#: chart that showed it. ``DOOR_IN_VIEW_LEVEL_BAND=off``: the candles' share alone decides, as before.
LEVEL_BAND_ENV = "DOOR_IN_VIEW_LEVEL_BAND"
DRAWING_ANCHOR_PATH = (pathlib.Path(__file__).resolve().parents[2] / "app" / "src" / "components" / "chart" / "engine"
                       / "drawingAnchor.js")
#: SOME OF IT OFF SCREEN is said only when the drawings off the prices are at least this share of the drawings on the
#: newest bars (one stray zone among forty is not worth a sentence), and their prices are named one by one up to this many
SOME_OFF_SHARE = 0.25
#: ...and a sentence quotes at most this many prices of the drawings: each one a price a drawing stands at NOW on the
#: bars on screen, or the two ends of what is off on one side. More than that and the side alone is said.
SOME_LEVELS_MAX = 2
#: ⭐⭐ (2026-12-22, rig drive of this change, ask N110: "its lines at 737.22 are above the prices on screen" beside a chart
#: whose two levels were 716.71 and 690.29) WHICH BARS ARE ON SCREEN FOR CERTAIN. The wide window above is generous for
#: "is it in view"; read the other way it named a level of YESTERDAY's session, whose line ended 8 bars inside the 200
#: and 192 bars before the newest: on no screen that opens on today. A drawing is called off the prices on screen only
#: when it stands on the chart's OWN first view (`door_self_verify.FIRST_VIEW_BARS`, 78 five-minute bars); one that
#: only reaches the bars between the two windows is neither named nor counted as seen at a price it is off. This is the
#: count for a timeframe the chart's table does not hold (the smallest it does).
SURE_BARS_MIN = 65
#: a line carried on to the right is followed this many bars past the newest one (the chart's own blank space there)
RIGHT_PAD_BARS = 50
#: past this many drawings the run's positions are not kept, and nothing is said (four kinds of `maxDrawings` 500)
PLACED_MAX = 2500
#: the drawings this can place; a table is on screen whatever the bars, and any other kind is not judged
PLACED_KINDS = ("label", "box", "line", "polyline")
#: a fill between two lines shows only where its lines do: it is neither placed nor a reason for silence
RIDES_ON_OTHERS = ("linefill",)
_WORDS = {"label": "label", "box": "box", "line": "line", "polyline": "path"}
_PLURALS = {"label": "labels", "box": "boxes", "line": "lines", "polyline": "paths"}

#: ⭐⭐ WHAT THE RUN DREW ALONG THE WAY. The sandbox hands back the drawings alive after the last bar and nothing of the ones
#: a script took off before it. This wraps the sandbox's own drawing calls (the prelude's global ``__draw``, read by ``bar``
#: when the run starts) and keeps, by kind, the last bar a drawing was written on and the last bar one was taken off.
#: It changes nothing a script can read and nothing the run returns.
RECORDER_JS = r"""
(function () {
  if (typeof __draw !== "object" || !__draw || globalThis.__uctDrew) return;
  var R = { wrote: {}, off: {}, made: {} };
  Object.defineProperty(globalThis, "__uctDrew", { value: R, enumerable: false });
  ["label", "box", "line", "polyline", "table"].forEach(function (k) {
    var f = __draw[k];
    if (typeof f !== "function") return;
    __draw[k] = function (id) {
      var key = typeof id === "number" ? String(id) : id, was = __objs.get(key);
      var r = f.apply(this, arguments); R.wrote[k] = __i;
      if (!was || was.kind !== k) R.made[k] = (R.made[k] || 0) + 1;
      return r;
    };
  });
  var rm = __draw.remove;
  if (typeof rm === "function") {
    __draw.remove = function (id) {
      var was = __objs.get(typeof id === "number" ? String(id) : id);
      var r = rm.apply(this, arguments);
      if (r && was && was.kind) R.off[was.kind] = __i;
      return r;
    };
  }
})();
"""


#: ⛔ ONLY THE DOOR'S CHECK KEEPS THIS RECORD. `script_server_lane.run` also serves alerts and scans, which read a script's
#: numbers and never its drawings: their runs are left exactly as they were. The check turns it on for its own runs
#: (`watch`, inside the context `door_self_verify._bounded` copies for each check, so it ends with that check).
_WATCH: "contextvars.ContextVar[bool]" = contextvars.ContextVar("door_in_view_watch", default=False)


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def watch() -> None:
    """This context's runs keep where their drawings stood (`record_in`, `recorded`, `placed`)."""
    _WATCH.set(True)


def watching() -> bool:
    return on() and _WATCH.get()


# ------------------------------------------------------------------------------------------- the run's own record

def record_in(ctx: Any) -> None:
    """Start the recorder in a sandbox whose prelude is loaded (`script_server_lane.run`). Never raises."""
    if not watching():
        return
    try:
        ctx.eval(RECORDER_JS)
    except Exception:                                  # noqa: BLE001 -- no record: nothing is said of it
        logger.debug("[in-view] the recorder did not start", exc_info=True)


def recorded(ctx: Any) -> Optional[Dict[str, Dict[str, int]]]:
    """``{"wrote": {kind: bar}, "off": {kind: bar}}`` after a run, or None (switched off, or no record). Never raises."""
    if not watching():
        return None
    try:
        got = json.loads(ctx.eval("JSON.stringify(typeof __uctDrew === 'object' ? __uctDrew : null)"))
        if not isinstance(got, dict):
            return None
        from api.services import door_in_view_repair   # (2026-12-23) how many it made: only for its check
        parts = ("wrote", "off") + (("made",) if door_in_view_repair.on() else ())
        return {part: {str(k): int(v) for k, v in (got.get(part) or {}).items() if isinstance(v, (int, float))}
                for part in parts}
    except Exception:                                  # noqa: BLE001
        return None


def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def placed(drawings: Any) -> Optional[List[Dict[str, Any]]]:
    """Where each drawing alive after the last bar stands: ``{"k": kind, "g": [x1, y1, x2, y2]}`` for a label (one
    point), a box (two corners) and a line, ``{"k": "polyline", "pts": [[x, y], ...]}`` for a path; ``"e"`` when it is
    carried on (left / right / both) and ``"p"`` when it stands on the price chart whatever pane the indicator is in.
    Any other kind is kept by its name alone (a table: always on screen). None when there are too many to keep
    (`PLACED_MAX`), switched off, or on any doubt. Never raises."""
    if not watching():
        return None
    try:
        rows = [d for d in (drawings or []) if isinstance(d, Mapping)]
        if len(rows) > PLACED_MAX:
            return None
        out: List[Dict[str, Any]] = []
        for d in rows:
            kind = str(d.get("kind"))
            if kind in RIDES_ON_OTHERS:
                continue
            p = d.get("props") if isinstance(d.get("props"), Mapping) else {}
            row: Dict[str, Any] = {"k": kind}
            if kind == "label":
                row["g"] = [_num(p.get("x")), _num(p.get("y")), _num(p.get("x")), _num(p.get("y"))]
            elif kind == "box":
                row["g"] = [_num(p.get("left")), _num(p.get("top")), _num(p.get("right")), _num(p.get("bottom"))]
            elif kind == "line":
                row["g"] = [_num(p.get("x1")), _num(p.get("y1")), _num(p.get("x2")), _num(p.get("y2"))]
            elif kind == "polyline":
                row["pts"] = [[_num(q.get("x")), _num(q.get("y"))] for q in (p.get("points") or [])
                              if isinstance(q, Mapping)]
            if p.get("extend") in ("left", "right", "both"):
                row["e"] = p["extend"]
            if p.get("force_overlay"):
                row["p"] = True
            out.append(row)
        return out
    except Exception:                                  # noqa: BLE001
        return None


def drew_before(drawings: Any) -> bool:
    """Did a run that ends with NO drawing on the chart draw one on an earlier bar (its own record, `RECORDER_JS`)? Such
    a script is not one whose drawings "draw nothing": it took them off (a line retired when price broke it). False when
    the run kept no record, so the check's finding stands as before. Never raises."""
    try:
        if not on() or not isinstance(drawings, Mapping):
            return False
        drew = drawings.get("drew")
        return isinstance(drew, Mapping) and any(k in PLACED_KINDS for k in (drew.get("wrote") or {}))
    except Exception:                                  # noqa: BLE001
        return False


# ------------------------------------------------------------------------------------------------------- the fact

def window(tf: Any) -> int:
    """How many of the newest bars count as "what the member sees on open" (`VIEW_BARS_MIN`, the chart's own first view
    where that is more: 390 one-minute bars)."""
    from api.services import door_self_verify as dsv
    return max(VIEW_BARS_MIN, int(dsv.FIRST_VIEW_BARS.get(str(tf).upper(), 0) or 0))


def sure(tf: Any) -> int:
    """How many of the newest bars are on screen FOR CERTAIN when the chart opens: its own first view, never more than
    `window`. Only a drawing standing on these is called off the prices on screen (`SURE_BARS_MIN`)."""
    from api.services import door_self_verify as dsv
    return min(window(tf), int(dsv.FIRST_VIEW_BARS.get(str(tf).upper(), 0) or SURE_BARS_MIN))


def _span_y(g: Sequence[Optional[float]], ext: Optional[str], first: int, last: int) -> Optional[Tuple[Any, Any]]:
    """The prices a LINE covers inside bars ``first``..``last`` (``(lo, hi)``), ``()`` when it does not reach them, None
    when its prices are not known (then it is counted as seen)."""
    x1, y1, x2, y2 = g
    if x1 is None or x2 is None:
        return None
    if x1 > x2:
        x1, y1, x2, y2 = x2, y2, x1, y1
    a = -math.inf if ext in ("left", "both") else x1
    b = math.inf if ext in ("right", "both") else x2
    a, b = max(a, first), min(b, last)
    if a > b:
        return ()
    if y1 is None or y2 is None:
        return None
    if x1 == x2:
        return None if ext else (min(y1, y2), max(y1, y2))
    slope = (y2 - y1) / (x2 - x1)
    ya, yb = y1 + slope * (a - x1), y1 + slope * (b - x1)
    return (min(ya, yb), max(ya, yb))


def _reach(row: Mapping[str, Any], first: int, last: int) -> Tuple[Optional[float], Optional[Tuple[Any, Any]]]:
    """``(newest bar it reaches, the prices it covers in the window)`` for one placed drawing. The second is ``()`` when
    it does not reach the window and None when its prices there are not known."""
    kind, ext = row.get("k"), row.get("e")
    if kind == "polyline":
        pts = [q for q in row.get("pts") or [] if q[0] is not None]
        if len(pts) < 2:
            return None, None
        spans = [_span_y([a[0], a[1], b[0], b[1]], None, first, last) for a, b in zip(pts, pts[1:])]
        if any(s is None for s in spans):
            return max(q[0] for q in pts), None
        got = [s for s in spans if s]
        return max(q[0] for q in pts), ((min(s[0] for s in got), max(s[1] for s in got)) if got else ())
    g = row.get("g") or [None] * 4
    if g[0] is None or g[2] is None:
        return None, None
    newest = math.inf if ext in ("right", "both") else max(g[0], g[2])
    if kind == "line":
        return newest, _span_y(g, ext, first, last)
    lo_x = -math.inf if ext in ("left", "both") else min(g[0], g[2])
    if newest < first or lo_x > last:
        return newest, ()
    if g[1] is None or g[3] is None:
        return newest, None
    return newest, (min(g[1], g[3]), max(g[1], g[3]))


def _day(bars: Sequence[Mapping[str, Any]], i: Any) -> Optional[str]:
    from api.services import door_self_verify as dsv
    if not isinstance(i, (int, float)) or not math.isfinite(i) or not bars:
        return None
    i = max(0, min(int(i), len(bars) - 1))
    return dsv._said_on(dsv.session_date(bars, i), bars)


def level_band_on() -> bool:
    return (os.environ.get(LEVEL_BAND_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


@lru_cache(maxsize=1)
def _anchor_source() -> str:
    return DRAWING_ANCHOR_PATH.read_text(encoding="utf-8")


def near_price_bands(low: float, high: float) -> Optional[Dict[str, Dict[str, float]]]:
    """The chart's own ``nearPriceBands({min: low, max: high})`` (`drawingAnchor.js`): ``{level, line, riding}``, each
    ``{min, max}``; None when the candles give no range or the chart's code cannot be run here. Never raises."""
    try:
        import quickjs
        ctx = quickjs.Context()
        ctx.set_memory_limit(16 * 1024 * 1024)
        ctx.set_time_limit(1)
        ctx.module(_anchor_source() + "\nglobalThis.__uctNearPriceBands = nearPriceBands;\n")
        got = json.loads(ctx.eval("JSON.stringify(__uctNearPriceBands(%s))" % json.dumps({"min": low, "max": high})))
        return got if isinstance(got, dict) else None
    except Exception:                                  # noqa: BLE001
        logger.debug("[in-view] the chart's nearPriceBands did not run", exc_info=True)
        return None


def _a_level(s: Sequence[Any]) -> bool:
    """Is this span one price all along it, and not a path (the chart judges a path whole, never by a flat stretch)?"""
    return s[0] == s[1] and (len(s) < 3 or s[2] != "polyline")


def price_band(view: Sequence[Mapping[str, Any]],
               spans: Sequence[Tuple[Any, ...]] = ()) -> Optional[Tuple[float, float, float, float]]:
    """⭐⭐ THE ONE PLACE THAT SAYS WHICH PRICES ARE ON SCREEN: ``(low, high, band_low, band_high)`` for the window's bars
    and the price spans (``(lo, hi)``) of the drawings over them. ``low`` / ``high`` are the candles' own range; a
    drawing wholly outside ``band_low`` .. ``band_high`` is off screen.

    THE RULE is the chart's (`drawingAnchor.js::drawingsRangeWithRoom`): the scale starts as the candles' range; the
    drawings are taken nearest to the candles first, and one joins the scale unless that would leave the candles less
    than `CANDLES_KEEP` of the pane, in which case it is left out WHOLE; a flat one inside the chart's own level band
    (`near_price_bands`) joins whatever it leaves them. A span is ``(lo, hi)`` or ``(lo, hi, kind)``. The band is what the scale then holds, padded by
    `VIEW_PAD` for its margins. Said conservatively (`SCALE_INNER`, a window wider than the screen's): when the chart's
    rule changes, this function and those constants are what change, and nothing else in this module. None when the
    bars give no range."""
    try:
        low, high = min(float(b["l"]) for b in view), max(float(b["h"]) for b in view)
        if not (math.isfinite(low) and math.isfinite(high) and high > low):
            return None
        span = high - low
        level = None
        if level_band_on():
            bands = near_price_bands(low, high)
            if not bands or not isinstance(bands.get("level"), Mapping):
                return None                            # the chart's rule could not be read: nothing is said
            level = (float(bands["level"]["min"]), float(bands["level"]["max"]))
        near = lambda s: max(0.0, s[0] - high, low - s[1])      # noqa: E731 -- from the candles to its nearest price
        far = lambda s: max(0.0, s[1] - high, low - s[0])       # noqa: E731 -- ...and to its furthest
        held_lo, held_hi = low, high
        for s in sorted(spans, key=lambda s: (near(s), far(s))):
            lo, hi = min(held_lo, s[0]), max(held_hi, s[1])
            grows = lo < held_lo or hi > held_hi
            if level is not None and _a_level(s) and level[0] <= s[0] <= level[1]:
                held_lo, held_hi = lo, hi              # a level near price joins as the chart joins it
                continue
            if not grows or span * SCALE_INNER / (hi - lo) >= CANDLES_KEEP:
                held_lo, held_hi = lo, hi
        pad = VIEW_PAD * (held_hi - held_lo)
        return low, high, held_lo - pad, held_hi + pad
    except Exception:                                  # noqa: BLE001
        return None


def fact(tf: Any, bars: Sequence[Mapping[str, Any]], meta: Any, columns: Any, drawings: Any) -> Optional[Dict[str, Any]]:
    """⭐⭐ NOTHING THIS BUILD DRAWS IS IN VIEW, and where it is: ``{"why": "off" | "old" | "ended", ...}`` for one run of a
    JavaScript build (its bars, meta, columns and drawing facts); or ``{"why": "some", ...}`` when the rest is in view
    and a real share of its drawings on the newest bars is off the prices there. None: all of it is in view, nothing was
    ever drawn (the check's own findings say that), or it cannot be told. Never raises."""
    try:
        if not on() or not isinstance(meta, Mapping) or not isinstance(drawings, Mapping) or len(bars) < 30:
            return None
        from api.services import door_self_verify as dsv
        n = len(bars)
        w = window(tf)
        first, last = max(0, n - w), n - 1
        if first == 0:
            return None                                # the run is no longer than the window: nothing is "further back"
        cols = columns if isinstance(columns, Mapping) else {}
        newest_out: Optional[Tuple[int, str]] = None    # the newest bar an output showed on, and what it is
        seen = False                                   # is a line, a mark or a drawing of its own in view?
        for key, spec in dsv._outputs(meta).items():
            kind = str(spec.get("type", "line"))
            if spec.get("hidden") or kind in dsv.UNDRAWN_TYPES or kind == "fill":
                continue                               # (a legend value is not drawn; a fill shows where its lines do)
            if kind in dsv.FIRING_TYPES + ("barcolor",):
                shown, word = dsv._fired(cols.get(key)), ("shading" if kind in ("background", "barcolor") else "mark")
            elif kind in dsv.LINE_TYPES + ("step",):
                col = list(cols.get(key) or [])
                shown, word = [i for i, v in enumerate(col) if _num(v) is not None], "line"
            else:
                return None                            # a fixed level, or a type this does not know: on screen, or not judged
            if shown and shown[-1] >= first:
                seen = True
            if shown and (newest_out is None or shown[-1] > newest_out[0]):
                newest_out = (shown[-1], word)
        count = drawings.get("count")
        if not isinstance(count, int) or isinstance(count, bool):
            return None
        base = {"bars": n, "tf": str(tf), "to": str(dsv.session_date(bars) or ""), "window": w}
        if count == 0:
            if seen:
                return None
            drew = drawings.get("drew")
            wrote = {k: v for k, v in ((drew or {}).get("wrote") or {}).items() if k in PLACED_KINDS} \
                if isinstance(drew, Mapping) else {}
            if wrote:
                off = (drew.get("off") or {})
                kinds = sorted(wrote, key=lambda k: -wrote[k])
                ended = max((off[k] for k in kinds if isinstance(off.get(k), int)), default=None)
                return {**base, "why": "ended", "kinds": kinds, "on": _day(bars, ended)}
            if newest_out is not None:
                return {**base, "why": "old", "word": newest_out[1], "on": _day(bars, newest_out[0])}
            return None                                # nothing was ever drawn: `drawings-none` / `pane-empty` say that
        rows = drawings.get(STAND)
        if not isinstance(rows, list) or not rows:
            return None
        on_price_pane = meta.get("pane") == "price"
        sure_first = max(first, n - sure(tf))          # the bars on screen for certain start here
        #: the drawings over the newest bars: kind, the prices each covers there, and the prices it covers on the bars
        #: on screen for certain (None: it does not stand on those)
        over: List[Tuple[str, float, float, Optional[Tuple[float, float]]]] = []
        newest_old: Optional[Tuple[float, str]] = None
        for row in rows:
            if not isinstance(row, Mapping) or row.get("k") not in PLACED_KINDS:
                return None                            # a table (on screen whatever the bars) or a kind not judged
            newest, span = _reach(row, first, last + RIGHT_PAD_BARS)
            if newest is None or span is None:
                return None                            # not placed for certain: counted as seen
            if span == ():
                if newest_old is None or newest > newest_old[0]:
                    newest_old = (newest, str(row["k"]))
                continue
            if not (on_price_pane or row.get("p")):
                return None                            # in the indicator's own pane, whose scale this does not know
            near = _reach(row, sure_first, last + RIGHT_PAD_BARS)[1]
            if near is None:
                return None
            over.append((str(row["k"]), span[0], span[1], (near[0], near[1]) if near else None))
        view = list(bars)[first:]
        # ⭐ the scale's room is shared by the drawings on screen, and which those are depends on how many bars the
        # screen holds: the band is read with every drawing over the wide window AND with only the ones on the bars on
        # screen for certain, and a drawing is off the prices only when it is outside BOTH
        band, band_sure = (price_band(view, [(o[1], o[2], o[0]) for o in over]),
                           price_band(view, [(o[1], o[2], o[0]) for o in over if o[3]]))
        if band is None or band_sure is None:
            return None
        low, high = band[0], band[1]
        band_lo, band_hi = min(band[2], band_sure[2]), max(band[3], band_sure[3])
        reaching = [o for o in over if not (o[2] >= band_lo and o[1] <= band_hi)]   # wholly off the prices on screen
        there = len(over) - len(reaching)                                            # ...and at them, or across their edge
        named = [o for o in reaching if o[3]]          # ...of those, the ones on the bars on screen for certain
        if reaching and not named:
            return None                                # off the prices, on bars no screen is sure to show: not said
        if named:
            # each is wholly above or wholly below (one across the edge is in view); its prices are the ones it covers
            # on the bars on screen, so a number said is a price a drawing stands at there now
            up = [o[3] for o in named if o[1] > band_hi]
            down = [o[3] for o in named if o[2] < band_lo]
            side = "both" if up and down else "above" if up else "below"
            ends = lambda part: [min(s[0] for s in part), max(s[1] for s in part)] if part else None   # noqa: E731
            lo, hi = min(s[0] for s in up + down), max(s[1] for s in up + down)
            off = {**base, "kinds": list(dict.fromkeys(o[0] for o in named)), "lo": lo, "hi": hi, "side": side,
                   "up": ends(up), "down": ends(down), "view_lo": low, "view_hi": high}
            # the prices to name one by one: only when every drawing named is flat and they stand at no more than
            # `SOME_LEVELS_MAX` prices in all
            flat = sorted({round(s[0], 6) for s in up + down}) if all(s[0] == s[1] for s in up + down) else []
            levels = flat if 0 < len(flat) <= SOME_LEVELS_MAX else []
            if not there and not seen:
                return {**off, "why": "off", "levels": levels}
            # ⭐⭐ SOME OF IT IS OFF THE PRICES ON SCREEN and the rest is in view (a ladder whose upper rungs are out of
            # reach): those are named, never "nothing". Only where they are a real share of what it draws on these bars
            if len(named) >= SOME_OFF_SHARE * len(over):
                return {**off, "why": "some", "levels": levels}
            return None
        if there or seen:
            return None
        if newest_old is not None:
            at, word = newest_old[0], _WORDS.get(newest_old[1], "drawing")
            if newest_out is not None and newest_out[0] > at:
                at, word = newest_out
            return {**base, "why": "old", "word": word, "on": _day(bars, at)}
        return None
    except Exception:                                  # noqa: BLE001 -- a fact that cannot be read is not said
        logger.debug("[in-view] no fact", exc_info=True)
        return None


def with_fact(facts: Any, tf: Any, bars: Sequence[Mapping[str, Any]], meta: Any, columns: Any, drawings: Any) -> Any:
    """``facts`` with this run's fact under `FACT`, and without one when the run has none (a longer run that found
    something in view takes the shorter run's fact away). Never raises."""
    try:
        out = {k: v for k, v in dict(facts).items() if k != FACT}
        got = fact(tf, bars, meta, columns, drawings)
        from api.services import door_in_view_repair   # (2026-12-23) how many it made, and how many are in view
        out = door_in_view_repair.with_check(out, tf, bars, meta, drawings)
        from api.services import door_short_line       # (2026-12-24) its only lines one-bar stubs
        out = door_short_line.with_fact(out, drawings)
        return {**out, FACT: got} if got else out
    except Exception:                                  # noqa: BLE001
        return facts


def unconfirmed(facts: Any) -> bool:
    """Does a run's fact say nothing is in view? Before that is said it is read again on the chart's longer history
    (`door_self_verify._verify_js`: a zone older than the check's year may still stand at today's prices). Never raises."""
    try:
        return on() and isinstance(facts, Mapping) and isinstance(facts.get(FACT), Mapping)
    except Exception:                                  # noqa: BLE001
        return False


# ------------------------------------------------------------------------------------------------------ the words

#: ⭐ THE ADVICE FITS THE CASE. Off the PRICES: the price scale is what a member moves, in the app's own words for it
#: (`ChartSettingsModal.jsx`: "drag the price scale to stretch it"). Further BACK: "scroll back on the chart".
PRICE_ADVICE = "so drag the price scale to see them"


def price(v: float) -> str:
    """A price as a member reads it: 1,234 / 399.3 / 0.0421."""
    if abs(v) >= 1000:
        return f"{v:,.0f}"
    if abs(v) >= 10:
        return f"{v:.2f}".rstrip("0").rstrip(".")
    return f"{v:.4g}"


def _listed(words: Sequence[str], joiner: str) -> str:
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + f" {joiner} " + words[-1]


def sentence(view: Any) -> Optional[str]:
    """The member's ONE sentence for a fact (`fact`), opening as the check's count lines do ("On the last N daily bars,
    ending 11 Dec,": `reply_claims.DOOR_LINE` knows it as UCT's own). None for no fact. Never raises."""
    try:
        if not isinstance(view, Mapping) or not view.get("why"):
            return None
        from api.services import door_self_verify as dsv
        head = dsv._checked_on(view)
        why = view["why"]
        if why in ("off", "some"):
            kinds = _listed([_PLURALS.get(k, "drawings") for k in view.get("kinds") or []] or ["drawings"], "and")
            n, side = view["window"], view.get("side")
            seen = f"{price(view['view_lo'])} to {price(view['view_hi'])}"
            up, down = view.get("up"), view.get("down")
            if side == "both":
                if not up or not down:
                    return None
                # two prices at most: one on each side, and only when each side stands at ONE price
                one_each = up[0] == up[1] and down[0] == down[1]
                if why == "off":
                    where = (f"its {kinds} are at {price(up[0])}, above the newest {n} bars' prices ({seen}), and at "
                             f"{price(down[0])}, below them" if one_each else
                             f"its {kinds} are above and below the newest {n} bars' prices ({seen})")
                    return f"{head}nothing this draws is at the prices on screen: {where}, {PRICE_ADVICE}."
                where = (f"its {kinds} at {price(up[0])} are above and at {price(down[0])} are below" if one_each else
                         f"some of its {kinds} are above and some are below")
                return f"{head}{where} the prices on screen (the newest {n} bars run {seen}), {PRICE_ADVICE}."
            if side not in ("above", "below"):
                return None
            part = up if side == "above" else down
            lo, hi = (part[0], part[1]) if part else (view["lo"], view["hi"])
            levels = [price(v) for v in (view.get("levels") or [])[:SOME_LEVELS_MAX]]
            at = (f"at {_listed(levels, 'and')}" if levels else f"at {price(lo)}" if price(lo) == price(hi)
                  else f"from {price(lo)} to {price(hi)}")
            if why == "off":
                return (f"{head}nothing this draws is at the prices on screen: its {kinds} run {at}, {side} the newest "
                        f"{n} bars' prices ({seen}), {PRICE_ADVICE}.")
            return (f"{head}its {kinds} {at} are {side} the prices on screen (the newest {n} bars run {seen}), "
                    f"{PRICE_ADVICE}.")
        if why == "old":
            if not view.get("on"):
                return None
            return (f"{head}nothing this draws is in the newest {view['window']} bars: its newest {view.get('word') or 'drawing'} "
                    f"is on {view['on']}, so scroll back on the chart to see it.")
        if why == "ended":
            kinds = [_WORDS.get(k, "drawing") for k in view.get("kinds") or []] or ["drawing"]
            ended = f": the last one ended on {view['on']}" if view.get("on") else ""
            return f"{head}this has no {_listed(kinds, 'or')} on the chart now{ended}."
        return None
    except Exception:                                  # noqa: BLE001
        return None


#: what the check's own line says where it already sends the member back for an older signal or drawing
ALREADY_SENT_BACK = "scroll back on the chart to see"


def lead(said: Any, verdict: Any, trace: Any = None) -> Any:
    """⭐⭐ THE REPLY OPENS WITH THE FACT: ``said`` with the run's nothing-in-view sentence first, before the description of
    what the build draws. ``said`` as it came when there is no such fact, when it already says it, or (for something
    further back) when the check's own line already sends the member back. Never raises, and makes no model call."""
    try:
        if not on() or not isinstance(said, str) or verdict is None or not getattr(verdict, "ran", False):
            return said
        # a build that drew nothing on ANY bar of the run and had no repair left: the check's own sentence, moved first
        # (its words are `door_self_verify.off_line`'s, unchanged), so the description does not come before it
        never = [f for f in getattr(verdict, "findings", None) or [] if f.code == "drawings-none" and not f.sessions]
        if never:
            from api.services import door_self_verify as dsv
            own = dsv.off_line(verdict.facts, never)
            if own and own in said and not said.startswith(own):
                if isinstance(trace, dict):
                    trace["nothing_in_view"] = "never"
                return f"{own} {' '.join(said.replace(own, '', 1).split())}".strip()
            return said
        view = (getattr(verdict, "facts", None) or {}).get(FACT)
        line = sentence(view)
        if not line or line in said:
            return said
        if view.get("why") == "old" and ALREADY_SENT_BACK in said:
            return said
        if view.get("why") == "some":                  # the rest is in view: one of UCT's lines, before the closing offer
            from api.services import reply_voice
            if isinstance(trace, dict):
                trace["some_off_view"] = True
            return reply_voice.with_line(said, line, 10_000)
        if isinstance(trace, dict):
            trace["nothing_in_view"] = view.get("why")
        return f"{line} {said}".strip()
    except Exception:                                  # noqa: BLE001
        return said
