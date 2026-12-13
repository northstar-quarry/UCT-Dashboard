"""(2026-12-12) A script's marks and shaded bars are SIGNALS; an indicator's guides are LEVELS, never a plot to arm.

`tests/test_alert_chart_parity.py` holds the fires equal to the chart; these rail the pieces it rests on, each with a
control that passes the other way.
"""
from __future__ import annotations

import pytest

from api.services import alert_fired_log
from api.services import alert_user_series as aus
from api.services import user_definitions as ud
from tests._p0_legacy_rows import save_legacy

USER = "user-drawn"
JS = "u_0000000d0001"
RT = "u_0000000d0002"
FM = "u_0000000d0003"


def script_def() -> dict:
    return {
        "schemaVersion": 1, "id": JS, "version": 1, "meta": {"name": "Marks", "shortName": "M"},
        "compute": {"kind": "script", "fn": f"script:{JS}", "rev": 1, "data": [],
                    "source": "indicator({ outputs: { osc: { type: 'line' } }, compute(bar) { return { osc: 1 } } })"},
        "placement": {"target": "pane", "pane": {"height": 0.2}},
        "inputs": [],
        "plots": [
            {"key": "osc", "label": "osc", "style": "line", "barColor": True,
             "colorMode": "column:osc__color", "colorPacked": {}},
            {"key": "osc__color", "label": "osc colour", "style": "line", "hidden": True},
            {"key": "dot", "label": "dot", "style": "markers", "marker": {"shape": "circle", "position": "aboveBar"}},
            {"key": "shade", "label": "shade", "style": "line", "hidden": True},
            {"key": "lv", "label": "lv", "style": "hlines", "levels": [70, 30]},
        ],
        "paints": [{"kind": "bgcolor", "title": "shade", "colorMode": "column:shade", "colorPacked": {}}],
    }


def runtime_def() -> dict:
    return {"schemaVersion": 1, "id": RT, "version": 1,
            "meta": {"name": "Pine", "runtimeLanguage": "pine",
                     "runtimeOutputSignature": ["plot:0", "alertcondition:Buy", "plotshape:2"]},
            "compute": {"kind": "runtime", "source": "//@version=6\nindicator('x')\nplot(close)\n",
                        "outputs": {"value": 0, "buy": 1, "mark": 2}},
            "placement": {"target": "pane"}, "inputs": [],
            "plots": [{"key": "value", "style": "line"}, {"key": "buy", "style": "line"},
                      {"key": "mark", "style": "line"}]}


def test_a_script_marker_and_a_paint_are_drawn_signals_and_a_line_is_not():
    d = script_def()
    assert aus.drawn_signal(d, "dot") == aus.DRAWN_MARKS
    assert aus.drawn_signal(d, "shade") == aus.DRAWN_PAINT
    assert aus.drawn_signal(d, "osc") is None                       # CONTROL: a line is a number
    assert aus.colour_columns(d) == {"osc__color"}                  # a line's colour word, never the paint's


def test_a_pine_alertcondition_and_plotshape_are_events_read_off_the_stamp():
    d = runtime_def()
    assert aus.drawn_signal(d, "buy") == aus.DRAWN_MARKS
    assert aus.drawn_signal(d, "mark") == aus.DRAWN_MARKS
    assert aus.drawn_signal(d, "value") is None
    d["meta"].pop("runtimeOutputSignature")                          # an unstamped document: nothing guessed
    assert aus.drawn_signal(d, "buy") is None


def test_a_formula_keeps_its_own_typing():
    d = script_def()
    d["compute"] = {"kind": "ast", "ast": {"type": "series", "name": "close"}}
    assert aus.drawn_signal(d, "dot") is None


def test_the_signal_column_is_what_the_chart_draws():
    # a mark: a finite number above 0 (the bar's low, a 1, a 0.2), never null / 0 / a down arrow
    assert aus.signal_column(aus.DRAWN_MARKS, [None, 152.3, 0.2, 0, -1, float("nan")]) == [0, 1, 1, 0, 0, 0]
    # a shade: a packed colour word that is not fully transparent (0xTTBBGGRR, TT = 255 is invisible)
    opaque, invisible = 0x0000FF, 255 * 16777216 + 0x0000FF
    assert aus.signal_column(aus.DRAWN_PAINT, [opaque, invisible, None]) == [1, 0, 0]


def test_the_guide_levels_are_read_once_each_in_order():
    d = script_def()
    d["plots"].append({"key": "lv2", "style": "hlines", "levels": [30, 50]})
    assert aus.guide_levels(d) == [70, 30, 50]


@pytest.fixture
def defs_db(tmp_path, monkeypatch):
    path = tmp_path / "user_definitions.db"
    monkeypatch.setenv("USER_DEFINITIONS_DB_PATH", str(path))
    monkeypatch.setattr(ud, "_DB_PATH", str(path))
    ud._init_db()
    aus.forget()
    try:
        yield path
    finally:
        aus.forget()


def test_the_catalog_offers_signals_as_signals_levels_beside_lines_and_never_a_guide_or_a_colour(defs_db):
    save_legacy(USER, JS, script_def())
    [entry] = [e for e in aus.user_catalog(USER) if e["indicator"] == JS]
    plots = {p["value"].split(".", 1)[1]: p for p in entry["plots"]}
    assert "lv" not in plots, "a guide is refused when armed, so it is never offered"
    assert "osc__color" not in plots, "a line's colour word is not a value"
    assert plots["dot"]["output_type"] == "events" and "levels" not in plots["dot"]
    assert plots["shade"]["output_type"] == "events"
    assert plots["osc"]["output_type"] is None and plots["osc"]["levels"] == [70, 30]


def test_a_marker_fires_once_per_marked_bar_and_a_line_once_per_episode(defs_db):
    save_legacy(USER, JS, script_def())
    marker = {"user_id": USER, "indicator": f"{JS}.dot"}
    line = {"user_id": USER, "indicator": f"{JS}.osc"}
    assert aus.drawn_signal_of_alert(marker) == aus.DRAWN_MARKS
    assert aus.drawn_signal_of_alert(line) is None
    # the key `record_trigger` writes: per bar for a marker's "is true", one episode for a line "above"
    keys = {alert_fired_log.fire_key("above", t, 7, per_bar=True) for t in (1, 2)}
    assert len(keys) == 2
    assert len({alert_fired_log.fire_key("above", t, 7, per_bar=False) for t in (1, 2)}) == 1


def typed_script_def() -> dict:
    d = script_def()
    d["inputs"] = [
        {"key": "len", "type": "int", "default": 14}, {"key": "k", "type": "float", "default": 2.0},
        {"key": "fast", "type": "bool", "default": False},
        {"key": "avg", "type": "enum", "default": "SMA", "options": [["SMA", "SMA"], ["EMA", "EMA"]]},
        {"key": "hue", "type": "color", "default": "#26a69a"},
        {"key": "rth", "type": "session", "default": "0930-1600"},
        {"key": "note", "type": "string", "default": "x", "maxLength": 64},
        {"key": "vs", "type": "string", "default": "SPY", "pattern": "^[A-Z][A-Z0-9.]{0,6}$", "case": "upper",
         "scriptRead": "symbol"},
        {"key": "htf", "type": "enum", "default": "W", "options": [["D", "1 day"], ["W", "1 week"]], "scriptRead": "timeframe"},
    ]
    d["compute"]["symbols"] = ["QQQ"]
    return d


def test_every_setting_type_reaches_the_script_run():
    """Each type the member moved arrives AS ITSELF (before: only numbers, so the run used the author's defaults)."""
    d = typed_script_def()
    moved = {"len": 30, "k": 2.5, "fast": True, "avg": "EMA", "hue": "#ff0000", "rth": "0800-1700", "note": "y",
             "vs": "iwm", "htf": "D"}
    assert aus.script_inputs_for(d, moved) == {**moved, "vs": "IWM"}
    assert aus.script_inputs_for(d, {}) == {s["key"]: s["default"] for s in d["inputs"]}


def test_a_setting_value_of_the_wrong_type_keeps_the_default():
    d = typed_script_def()
    bad = {"len": 2.5, "fast": "yes", "avg": "WMA", "hue": "red", "rth": "9-4", "note": "z" * 65, "vs": "$$", "htf": "Q"}
    assert aus.script_inputs_for(d, bad) == {s["key"]: s["default"] for s in d["inputs"]}


def test_a_symbol_or_timeframe_setting_is_a_read_at_the_members_choice():
    from api.services import script_server_lane as ssl
    d = typed_script_def()
    at = aus.script_document_at(d, {"vs": "IWM", "htf": "D"})
    assert ssl.script_reads(at) == (["QQQ", "IWM"], ["D"])
    assert ssl.script_reads(aus.script_document_at(d, None)) == (["QQQ", "SPY"], ["W"])
    d["inputs"] = [s for s in d["inputs"] if "scriptRead" not in s]
    assert aus.script_document_at(d, {"vs": "IWM"}) is d            # CONTROL: no read setting, the document itself
