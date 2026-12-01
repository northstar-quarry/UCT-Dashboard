"""⭐⭐ The script lane on the server (2026-11-29): the chart's own prelude in QuickJS, for alerts and scans."""
from __future__ import annotations

import pytest

from api.services import script_server_lane as ssl

CLOSES = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17]
BARS = [{"t": f"2026-01-{5 + i:02d}", "o": c - 0.5, "h": c + 1, "l": c - 1, "c": c, "v": 1000 + i} for i, c in enumerate(CLOSES)]


def test_the_prelude_is_the_charts_own_file_read_verbatim():
    text = ssl.prelude()
    assert "function indicator(def)" in text and "function __run(IN)" in text and "var __ta = {" in text
    assert "`" not in text                                   # the String.raw template's own body, nothing around it


def test_a_server_without_the_binding_refuses_by_name(monkeypatch):
    monkeypatch.setattr(ssl, "available", lambda: False)
    why = ssl.refusal_of({"compute": {"kind": "script", "source": "x"}})
    assert why is not None and why.guard == ssl.GUARD_UNAVAILABLE


def test_a_script_reading_uct_data_is_served_but_the_members_own_series_is_refused_by_name(monkeypatch):
    # ⭐⭐ (2026-12-01) UCT data is the formula lane's read on the server too (`alert_user_series._script_data_fns`)
    monkeypatch.setattr(ssl, "available", lambda: True)
    assert ssl.refusal_of({"compute": {"kind": "script", "source": "x", "data": ["EV-FRV-Q0"]}}) is None
    # ⛔ the member's own series is private: never read by alerts, scans or backtests
    why = ssl.refusal_of({"compute": {"kind": "script", "source": "x", "data": ["EV-FRV-Q0", "MY:OWN_ENTRIES"]}})
    assert why is not None and why.guard == ssl.GUARD_OWN_DATA and "MY:OWN_ENTRIES" in why.sentence
    assert "never read by alerts, scans or backtests" in why.sentence


@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


def test_the_server_computes_what_the_chart_computes_by_hand(qjs):
    r = ssl.run("indicator({ outputs: { s: {}, e: {}, x: { type: 'marker' } }, compute(bar) { "
                "return { s: bar.ta.sma('close', 3), e: bar.ta.ema('close', 4), x: bar.ta.crossover('close', 15.5) } } })", BARS)
    assert r["columns"]["s"][:5] == [None, None, 11, 12, 13]
    assert r["columns"]["e"][3] == 11.5                        # seeded by the first full SMA, as on the chart
    assert abs(r["columns"]["e"][4] - (0.4 * 14 + 0.6 * 11.5)) < 1e-9
    assert r["columns"]["x"][8] == 1 and r["columns"]["x"][5] == 0


def test_inputs_reach_the_script(qjs):
    r = ssl.run("indicator({ inputs: { n: { type: 'int', default: 2 } }, outputs: { s: {} }, "
                "compute(bar) { return { s: bar.ta.sma('close', bar.input.n) } } })", BARS, {"n": 4})
    assert r["columns"]["s"][3] == 11.5


def test_a_failing_and_an_endless_script_are_refused_by_name(qjs):
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run("indicator({ outputs: { a: {} }, compute(bar) { return { a: nope } } })", BARS)
    assert e.value.guard == ssl.GUARD_RUN and "nope" in e.value.sentence
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run("indicator({ outputs: { a: {} }, compute() { for (;;) {} } })", BARS)
    assert e.value.guard == ssl.GUARD_DEADLINE


def test_an_alert_arms_on_a_script_documents_plot_and_reads_its_newest_value(qjs):
    from api.services import alert_user_series as aus
    definition = {"compute": {"kind": "script", "source": "indicator({ outputs: { a: {} }, compute(bar) { return { a: bar.ta.sma('close', 2) } } })"},
                  "plots": [{"key": "a", "style": "line"}], "inputs": []}
    assert aus._gate_lane({"def_id": "u_a1a1a1a1a1a1", "definition": definition}) is definition
    fns, _note = aus._admit_script_definition({"def_id": "u_a1a1a1a1a1a1"}, "u_a1a1a1a1a1a1", definition, BARS, {})
    (address, fn), = fns
    assert address == "u_a1a1a1a1a1a1.a" and fn(BARS, {}) == 16.5
    assert fn.column(BARS, {})[:2] == [None, 10.5]


def test_the_server_reads_the_new_york_session_as_the_chart_does(qjs):
    """⭐⭐ (2026-11-29, hidden set H13) ``bar.session`` is the New York day, never the UTC date (jsLaneSession.test.js)."""
    from datetime import datetime, timezone
    ms = lambda *a: datetime(*a, tzinfo=timezone.utc).timestamp() * 1000
    bars = [{"t": ms(2026, 11, 27, 14, 30), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1},
            {"t": ms(2026, 11, 28, 0, 30), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1},
            {"t": ms(2026, 11, 30, 14, 30), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]
    r = ssl.run("indicator({ outputs: { m: {}, n: {}, d: {} }, compute(bar) { var s = bar.session; "
                "return { m: s.minute, n: s.isNew, d: Number(s.day.replace(/-/g, '')) } } })", bars)
    assert r["columns"]["m"] == [570, 1170, 570]
    assert r["columns"]["n"] == [1, 0, 1]
    assert r["columns"]["d"] == [20261127, 20261127, 20261130]
