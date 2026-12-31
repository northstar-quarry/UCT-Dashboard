# -*- coding: utf-8 -*-
"""(2026-12-30) A level a program reads is worked out because it reads it, and the options picture reaches ``bar.options()``."""
from __future__ import annotations

import threading
import time

import pytest

from api.services import alert_user_series as aus
from api.services import ast_data_supply, level_asks, pine_financial
from api.services import pine_financial_uct as pu
from api.services import script_js_conversation as js
from api.services import script_server_lane as ssl
from api.services.signature import gex_walls

STRIKES = [[90.0, 100.0, 900.0, 1e5, -5e6], [100.0, 700.0, 500.0, 2e6, -1e6], [110.0, 2000.0, 50.0, 9e6, -1e4]]
READING = {"levels": [{"kind": "callWall", "price": 110.0}, {"kind": "putWall", "price": 90.0}, {"kind": "zeroGamma", "price": 101.5}],
           "spot": 102.0, "asOf": 1_767_110_400.0, "strikes": STRIKES}


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.delenv(level_asks.ENV, raising=False)
    level_asks._running.clear(); level_asks._quiet.clear()
    yield
    level_asks._running.clear(); level_asks._quiet.clear()


@pytest.fixture
def server(monkeypatch):
    """What the server holds, and a build that takes as long as ``gate`` says."""
    held, built, gate = {}, [], threading.Event()

    def build(sym):
        built.append(sym)
        gate.wait(5)
        if sym != "THIN":
            held["gxw"] = READING
    monkeypatch.setattr(level_asks, "_held", lambda sym: dict(held))
    monkeypatch.setitem(level_asks.BUILDERS, "gex", build)
    return held, built, gate


def _settle():
    for _ in range(200):
        if not level_asks._running:
            return
        time.sleep(0.01)


def test_an_ask_starts_one_build_and_waits_for_it(server):
    held, built, gate = server
    assert level_asks.ask("spy", ["gex"]) is True
    assert level_asks.ask("SPY", ["gex"]) is True                    # still on its way: the same build, not another
    gate.set(); _settle()
    assert built == ["SPY"] and level_asks.ask("SPY", ["gex"]) is False
    assert built == ["SPY"]


def test_one_that_came_back_with_nothing_is_left_alone_for_a_while(server):
    held, built, gate = server
    gate.set()
    level_asks.ask("THIN", ["gex"]); _settle()
    assert level_asks.ask("THIN", ["gex"]) is False and built == ["THIN"]
    level_asks._quiet[("THIN", "gex")] -= level_asks.QUIET_S + 1
    assert level_asks.ask("THIN", ["gex"]) is True


def test_a_build_that_never_ends_is_not_waited_for_for_ever(server):
    held, built, gate = server
    assert level_asks.ask("SPY", ["gex"]) is True
    level_asks._running[("SPY", "gex")] -= level_asks.GIVE_UP_S + 1
    assert level_asks.ask("SPY", ["gex"]) is False
    gate.set()


def test_control_the_switch_an_unknown_group_and_a_full_house_start_nothing(server, monkeypatch):
    held, built, gate = server
    assert level_asks.ask("SPY", []) is False and level_asks.groups_said("gex,rm -rf,posn") == {"gex", "posn"}
    monkeypatch.setattr(level_asks, "WAITING_MAX", 0)
    assert level_asks.ask("SPY", ["gex"]) is False
    monkeypatch.setenv(level_asks.ENV, "0")
    monkeypatch.setattr(level_asks, "WAITING_MAX", 60)
    assert level_asks.ask("SPY", ["gex"]) is False and built == []


def test_only_a_current_level_has_a_group_never_its_recorded_history():
    from api.services import pine_data_catalog as cat
    fields = cat.catalog()["families"]["financial"]["fields"] if hasattr(cat, "catalog") else ast_data_supply._catalog_fields()
    got = {k: level_asks.group_of_field(v) for k, v in fields.items() if level_asks.group_of_field(v)}
    # (2026-12-31) and the fields of `chart_pictures`, worked out the same way (tests/test_chart_pictures.py)
    current = {k for k, v in fields.items() if v.get("store") == "asked_pictures" or (v.get("current") is True and v.get("store") == "current_levels")}
    assert set(got) == current and got["UCT_GEX_CALL_WALL"] == got["UCT_OPTIONS_NOW"] == "gex" and got["UCT_MAX_PAIN"] == "posn"
    assert level_asks.group_of_field(fields["UCT_GEX_CALL_WALL_RECORDED"]) is None


def test_the_strikes_are_the_chains_own_near_the_price_and_busiest():
    rows = [{"strike": k, "callOI": k, "putOI": 1, "callGex": 5.0, "putGex": -2.0} for k in range(50, 160)]
    got = gex_walls.shape_strikes({"spot": 100.0, "strikes": rows + [{"strike": 101.5, "callOI": 0, "putOI": 0}]})
    assert len(got) == 31 and got[0][0] == 85.0 and got[-1] == [115.0, 115.0, 1.0, 5.0, -2.0]
    many = [{"strike": 100 + k / 10, "callOI": k, "putOI": 0} for k in range(1, 100)]
    top = gex_walls.shape_strikes({"spot": 100.0, "strikes": many})
    assert len(top) == gex_walls.STRIKES_MAX and top == sorted(top) and top[0][1] == 60.0
    assert gex_walls.shape_strikes({"error": "none"}) == gex_walls.shape_strikes({}) == gex_walls.shape_strikes(None) == []


def test_the_field_carries_the_whole_reading(monkeypatch):
    got = pu.current_fields("SPY", held={"gxw": READING}, now=READING["asOf"])["UCT_OPTIONS_NOW:D"]
    assert got["state"] == "ok" and got["points"][0]["v"] == 110.0 and got["now"]["strikes"] == STRIKES
    assert (got["now"]["callWall"], got["now"]["putWall"], got["now"]["zeroGamma"]) == (110.0, 90.0, 101.5)
    assert pu.current_fields("SPY", held={"gxw": None})["UCT_OPTIONS_NOW:D"]["state"] == "none"


SRC = """indicator({ pane: 'own', data: ['EV-FOS-D0'], outputs: { n: { type: 'line' }, wall: { type: 'line' }, top: { type: 'line' }, net: { type: 'line' } },
  compute(bar) { const o = bar.options(); if (!o) return { n: null, wall: null, top: null, net: null }
    return { n: o.strikes.length, wall: o.callWall, top: o.strikes[o.strikes.length - 1].strike, net: o.strikes[1].netGex } } })"""


def _bars(n):
    return [{"t": (1_700_000_000 + i * 300) * 1000, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0, "v": 1000.0} for i in range(n)]


def test_a_program_reads_it_on_the_newest_bar_only():
    now = pu.options_now({"gxw": READING})
    cols = {ssl.OPTIONS_READ: [None] * 50, ssl.OPTIONS_NOW_KEY: ssl.options_now_column(now, 50)}
    got = ssl.run(SRC, _bars(50), data_columns=cols, ticker="SPY")["columns"]
    assert [got[k][-1] for k in ("n", "wall", "top", "net")] == [3, 110.0, 110.0, 1e6]
    assert all(v is None for k in got for v in got[k][:-1])


def test_a_short_run_keeps_the_busiest_strikes():
    col = ssl.options_now_column(pu.options_now({"gxw": READING}), 17)
    assert col[17 - 6] == 2 and [col[17 - 7], col[17 - 12]] == [100.0, 110.0]
    assert ssl.options_now_column(None, 4) == [None] * 4 and ssl.options_now_column(READING, 0) == []


def test_an_alert_waits_for_the_reading_then_has_it(monkeypatch):
    doc = {"state": "ready", "fields": pu.current_fields("SPY", held={"gxw": READING})}
    monkeypatch.setattr(ast_data_supply, "financial_document", lambda sym: doc)
    monkeypatch.setattr(level_asks, "ask", lambda sym, groups: True)
    with pytest.raises(ssl.ScriptRefused) as e:
        aus._script_data_supply({ssl.OPTIONS_READ: None}, _bars(40), "5", "SPY")
    assert ast_data_supply.is_gathering(e.value.sentence)
    monkeypatch.setattr(level_asks, "ask", lambda sym, groups: False)
    got = aus._script_data_supply({ssl.OPTIONS_READ: None}, _bars(40), "5", "SPY")
    assert got[ssl.OPTIONS_READ][-1] == 110.0 and got[ssl.OPTIONS_NOW_KEY][-6] == 3


def test_an_alert_on_a_wall_uses_the_one_held_and_asks_only_for_one_it_lacks(monkeypatch):
    asked, held = [], {"gxw": READING}
    monkeypatch.setattr(level_asks, "ask", lambda sym, groups: asked.append((sym, tuple(groups))) or True)
    monkeypatch.setattr(ast_data_supply, "_cached", lambda key, build: build())
    monkeypatch.setattr(ast_data_supply, "financial_document",
                        lambda sym: {"state": "ready", "familyState": "ok", "symbol": sym,
                                     "fields": pu.current_fields(sym, held=held, now=READING["asOf"])})
    day = [{"t": "2025-12-30", "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0, "v": 1.0}]
    got = ast_data_supply.financial_series("EV-FGC-D0", day, "SPY")
    assert not (isinstance(got, tuple) and ast_data_supply.is_gathering(got[1])) and asked == []
    held.clear()
    got = ast_data_supply.financial_series("EV-FGC-D0", day, "SPY")
    assert ast_data_supply.is_gathering(got[1]) and asked == [("SPY", ("gex",))]
    ast_data_supply.financial_series("EV-FRR-D0", day, "SPY")
    assert len(asked) == 1                                             # a figure that is no current level asks for nothing


def test_the_writer_is_told_strikes_are_served():
    from api.services import capability_registry as cr
    text = cr.prompt_text("js")
    not_served = text[text.index("NOT SERVED by any lane"):].split("\n")[0]
    assert "EV-FOS-D0" in text and "one option contract's price or volume" in not_served
    assert "past days" in not_served and "chain by strike" not in not_served


def test_the_chart_is_told_to_wait_while_a_level_it_reads_is_worked_out(monkeypatch):
    from api.routers import pine_financial as route
    asked = []
    monkeypatch.setattr(route, "_admitted", lambda user: True)
    monkeypatch.setattr(pine_financial, "read", lambda sym, asked=(): {"state": "ready", "symbol": sym})
    monkeypatch.setattr(level_asks, "ask", lambda sym, groups: asked.append((sym, set(groups))) or True)
    assert route.get_pine_financial("SPY", user={}, levels="gex").status_code == 202 and asked == [("SPY", {"gex"})]
    assert route.get_pine_financial("SPY", user={}, levels="")["state"] == "ready" and len(asked) == 1


@pytest.mark.parametrize("ask", ["show gamma walls and zero gamma on my 5 minute chart", "open interest by strike as bars on the right",
                                 "plot the GEX profile", "mark the call wall and put wall", "which strikes have the most puts"])
def test_an_ask_about_strikes_is_handed_the_helper(ask):
    assert "options" in js.gated_tools(ask)


@pytest.mark.parametrize("ask", ["strike a line through the high", "call me when it breaks out", "give me options for the colour"])
def test_control_other_words_are_not(ask):
    assert "options" not in js.gated_tools(ask)


def test_the_taught_program_draws_on_the_check():
    import json
    from api.services import js_examples
    src = next(p["source"] for p in json.loads(js_examples.EXEMPLARS.read_text(encoding="utf-8"))["programs"] if p["id"] == "capability-options")
    bars = js._probe_bars()
    got = ssl.run(src, bars, data_columns=js._probe_data_columns([ssl.OPTIONS_READ], len(bars)), ticker="AAPL", raw_drawings=True)
    assert got["columns"]["callWall"][-1] == 1050 and "Call wall" in json.dumps(got["drawings_raw"])
