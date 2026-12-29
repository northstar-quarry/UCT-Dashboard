"""A Screener board as a member shares it: what may leave with it, and what never does.

`api/services/screener_layout_gallery.py` keeps and lists shared boards (review first, reports, limits); this file is the
shape of one, `{"v": 2, "for": "wide" | "phone", "widgets": [...]}`, beside the older scan-board layout (v1). The client's
side of it is `app/src/pages/screener/workspace/sharedBoard.js`; the lists below are pinned to it by
`tests/test_screener_shared_boards.py`.

  * WHAT LEAVES: which widgets, where, on which color link, their tabs, and the settings named in `_OPTIONS`: how rows are
    drawn, which columns and figures, a widget's own colors and text size, a chart's timeframe, and of an options widget its
    ready-made filters, its order and the kind of stocks it is about.
  * WHAT NEVER DOES: a screen or its filters, option filters of a member's own, a part of a list, a stock, a past day, a formula, a name typed on a widget or a
    tab. They have no entry in `_OPTIONS`, and an option without an entry is left out here as it is by the client.
  * A board that is not one is REFUSED (`BoardRefused`, a sentence for the member). A setting this server cannot read (a
    column it does not have) is left out, so the widget shows what it shows by itself.
  * Widget types are the client's to know (`workspace_prefs.py` says why); one no page can draw is left out by the page.
"""
from __future__ import annotations

import re
from typing import Any, Callable

from api.services.screener import filters, match_days, option_widgets, snapshot_db
from api.services.screener.workspace_prefs import COLS, MAX_TABS, MAX_WIDGETS, ROWS

VERSION = 2
PLACES = ("wide", "phone")
ROW_STYLES = ("line", "compact", "two", "cards", "chips", "table", "charts")
SWITCHES = ("logos", "spark", "group", "seen", "hints", "roomy")
STATS = ("count", "avg", "median", "share", "max", "min", "sum")
DAY_SHOWS = ("found", "moves")
MAX_FIGURES = 6
MAX_COLUMNS = 30
WIDTHS = (44, 480)
#: The columns of a list in its own row style, and how wide one can be (lineColumns.js).
LINE_COLUMNS = ("ticker", "rs_rank", "chg_pct_1d", "price")
LINE_WIDTHS = (28, 240)
TEXT_SIZES = (10, 14)

S_UNREADABLE = "That board can't be read."
S_COUNT = f"A shared board needs between 1 and {MAX_WIDGETS} widgets."
S_WIDGET = "That board has a widget that can't be read."
S_BOX = "A widget is outside the board."
S_OVERLAP = "Two widgets overlap."


class BoardRefused(ValueError):
    """Not a board the client could have shared; the text is a sentence for the member."""


_TYPE = re.compile(r"[a-zA-Z][A-Za-z0-9]{1,30}")
_COLOR = re.compile(r"[A-HN]")
_HEX = re.compile(r"#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?")
_GRID = re.compile(r"[1-9]x[1-9]")
_TF = re.compile(r"[1-9][0-9]{0,3}|[1-9]?[DWM]")
_LEFT_OUT = object()


def _is_int(v: Any, lo: int, hi: int) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi


# ── a setting's value, or _LEFT_OUT ──

def _one_of(allowed) -> Callable:
    return lambda v: v if any(v == a and type(v) is type(a) for a in allowed) else _LEFT_OUT


def _text(pattern: re.Pattern) -> Callable:
    return lambda v: v if isinstance(v, str) and pattern.fullmatch(v) else _LEFT_OUT


def _whole(lo: int, hi: int) -> Callable:
    return lambda v: v if _is_int(v, lo, hi) else _LEFT_OUT


def _field(kind: str, *also: str) -> Callable:
    """A field members can pick, of one kind (`filters.field`), or one of the words in `also`."""
    def check(v: Any) -> Any:
        if not isinstance(v, str):
            return _LEFT_OUT
        return v if v in also or (filters.field(v) or {}).get("type") == kind else _LEFT_OUT
    return check


def _known_column(v: Any) -> bool:
    return isinstance(v, str) and (filters.field(v) is not None or v in snapshot_db.COLUMNS
                                   or any(v in view["columns"] for view in filters.VIEWS.values()))


def _columns(v: Any) -> Any:
    kept = list(dict.fromkeys(c for c in v if _known_column(c)))[:MAX_COLUMNS] if isinstance(v, list) else []
    return kept or _LEFT_OUT


def _widths(known: Callable, bounds: tuple[int, int]) -> Callable:
    def check(v: Any) -> Any:
        kept = {k: w for k, w in v.items() if known(k) and _is_int(w, *bounds)} if isinstance(v, dict) else {}
        return dict(list(kept.items())[:MAX_COLUMNS]) or _LEFT_OUT
    return check


def _measure(v: Any) -> dict | None:
    """`{stat, field}`: a count is of no field, a share of a yes/no one, the rest of a number."""
    if not isinstance(v, dict) or v.get("stat") not in STATS:
        return None
    if v["stat"] == "count":
        return {"stat": "count"}
    field = _field("bool" if v["stat"] == "share" else "range")(v.get("field"))
    return None if field is _LEFT_OUT else {"stat": v["stat"], "field": field}


def _figures(v: Any) -> Any:
    kept = [m for m in map(_measure, v) if m][:MAX_FIGURES] if isinstance(v, list) else []
    return kept or _LEFT_OUT


def _gradient(v: Any) -> Any:
    ends = {k: v.get(k) for k in ("top", "bottom")} if isinstance(v, dict) else {}
    return ends if ends and all(isinstance(c, str) and _HEX.fullmatch(c) for c in ends.values()) else _LEFT_OUT


def _sort(kind: str, *also: str) -> Callable:
    """The order of an options list: `{key, dir}`, by one of its own columns."""
    keys = (*option_widgets.SORTS[kind], *also)

    def check(v: Any) -> Any:
        ok = isinstance(v, dict) and v.get("key") in keys and v.get("dir") in ("asc", "desc")
        return {"key": v["key"], "dir": v["dir"]} if ok else _LEFT_OUT
    return check


def _of_options(kind: str, *also: str) -> dict[str, Callable]:
    return {"of": _one_of(option_widgets.SCOPES[kind][1:]), "sort": _sort(kind, *also)}


#: The ready-made filters of an options list (options/sets.json; `tests/test_screener_shared_boards.py` holds them equal).
OPTION_SETS = ("high_iv_short_premium", "cheap_far_otm_calls", "tight_spread_liquid", "near_the_money", "this_week", "protective_puts", "deep_calls")

_LOOK = {"bgMode": _one_of(("solid", "gradient")), "bg": _text(_HEX), "bgGradient": _gradient, "textColor": _text(_HEX),
         "upColor": _text(_HEX), "downColor": _text(_HEX), "fontSize": _whole(*TEXT_SIZES)}


def _pick(raw: Any, checks: dict[str, Callable]) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    out = {k: check(raw[k]) for k, check in checks.items() if k in raw}
    return {k: v for k, v in out.items() if v is not _LEFT_OUT}


#: The settings that travel, by widget type. The look of a widget (`settings`, `ownLook`) goes with every one of the
#: Screener's own (`screen...`). A type that is not here, every other Charts widget among them, travels without settings.
_OPTIONS: dict[str, dict[str, Callable]] = {
    "screenResults": {"rows": _one_of(ROW_STYLES), "cols": _columns, "grid": _text(_GRID),
                      # "setup" is the list's own words, a column of the table and none of the server's
                      "widths": _widths(lambda k: k == "setup" or _known_column(k), WIDTHS), "setup": _one_of((True,)),
                      "lineWidths": _widths(lambda k: k in LINE_COLUMNS, LINE_WIDTHS),
                      "nth": _whole(1, MAX_WIDGETS), **{k: _one_of((True,)) for k in SWITCHES}},
    "screenNumber": {"figures": _figures},
    "screenGroups": {"by": _field("enum")},
    "screenSpread": {"field": _field("range")},
    "screenPlot": {"x": _field("range"), "y": _field("range"), "size": _field("range")},
    "screenHeat": {"by": _field("enum", "none"), "size": _field("range", "none"), "tint": _field("range")},
    "screenDays": {"look": _one_of(match_days.LOOKS), "show": _one_of(DAY_SHOWS)},
    option_widgets.CONTRACTS: {**_of_options(option_widgets.CONTRACTS), "set": _one_of(OPTION_SETS)},
    option_widgets.VOLUME: {**_of_options(option_widgets.VOLUME), "floor": _one_of(option_widgets.FLOORS)},
    option_widgets.RANK: {**_of_options(option_widgets.RANK, "iv_rank", "iv", "open_interest", "underlying"), "end": _one_of(("low",)), "floor": _one_of(option_widgets.FLOORS)},
    option_widgets.INTEREST: {**_of_options(option_widgets.INTEREST), "by": _one_of(("contracts",)), "side": _one_of(("call", "put"))},
    "chart": {"tf": _text(_TF)},
}


def _options(kind: str, raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    out = _pick(raw, _OPTIONS.get(kind, {}))
    if kind == "screenGroups":
        out.update(_measure(raw) or {})
    if kind.startswith("screen"):
        look = _pick(raw.get("settings"), _LOOK)
        if look:
            out["settings"] = look
            if raw.get("ownLook") is True:
                out["ownLook"] = True
    return out


# ── the board ──

def _face(raw: Any) -> dict[str, Any]:
    """What a widget and a tab have in common: the type, the color link and the settings."""
    if not isinstance(raw, dict) or not isinstance(raw.get("type"), str) or not _TYPE.fullmatch(raw["type"]):
        raise BoardRefused(S_WIDGET)
    if not isinstance(raw.get("color"), str) or not _COLOR.fullmatch(raw["color"]):
        raise BoardRefused(S_WIDGET)
    opts = _options(raw["type"], raw.get("opts"))
    return {"type": raw["type"], "color": raw["color"], **({"opts": opts} if opts else {})}


def _overlaps(a: dict, b: dict) -> bool:
    return a["x"] < b["x"] + b["w"] and b["x"] < a["x"] + a["w"] and a["y"] < b["y"] + b["h"] and b["y"] < a["y"] + a["h"]


def is_shared_board(raw: Any) -> bool:
    return isinstance(raw, dict) and raw.get("v") == VERSION


def validate(raw: Any) -> dict[str, Any]:
    """The board as it is stored and handed to other members, or `BoardRefused`."""
    if not is_shared_board(raw) or raw.get("for") not in PLACES or not isinstance(raw.get("widgets"), list):
        raise BoardRefused(S_UNREADABLE)
    if not 1 <= len(raw["widgets"]) <= MAX_WIDGETS:
        raise BoardRefused(S_COUNT)
    out: list[dict[str, Any]] = []
    for w in raw["widgets"]:
        face = _face(w)
        if not (_is_int(w.get("w"), 1, COLS) and _is_int(w.get("h"), 1, ROWS)
                and _is_int(w.get("x"), 0, COLS - w["w"]) and _is_int(w.get("y"), 0, ROWS - w["h"])):
            raise BoardRefused(S_BOX)
        clean = {**face, "x": w["x"], "y": w["y"], "w": w["w"], "h": w["h"]}
        if any(_overlaps(o, clean) for o in out):
            raise BoardRefused(S_OVERLAP)
        tabs = w.get("tabs", [])
        if not isinstance(tabs, list) or len(tabs) > MAX_TABS:
            raise BoardRefused(S_WIDGET)
        if tabs:
            clean["tabs"] = [_face(t) for t in tabs]
        out.append(clean)
    return {"v": VERSION, "for": raw["for"], "widgets": out}
