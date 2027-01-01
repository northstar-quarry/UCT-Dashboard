"""`door_after_hours`: a minute-chart table that is not drawn while the newest bar is outside regular hours."""
import datetime as dt

import pytest

from api.services import door_after_hours as ah
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

NY = dsv._ET
HEAD = ("indicator({ name: 'Volume today', pane: 'own', inputs: {}, outputs: { v: { type: 'line', label: 'Volume' } },\n  compute(bar) {\n"
        "    const st = bar.state, inside = bar.inSession('0930-1600')\n")
DRAW = "    if (bar.isLast) bar.table('t', null, [['Volume', String(st.v)]])\n"
GONE = HEAD + "    if (!inside) return { v: null }\n    st.v = (st.v ?? 0) + bar.volume\n" + DRAW + "    return { v: st.v }\n  } })"
KEPT = HEAD + "    if (inside) st.v = (st.v ?? 0) + bar.volume\n" + DRAW + "    return { v: inside ? st.v : null }\n  } })"


def bars(n=60, hh=10, mm=0):
    t0 = int(dt.datetime(2026, 12, 2, hh, mm, tzinfo=NY).timestamp())
    return [{"t": t0 + 300 * i, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.0 + i % 3, "v": 1000 + i} for i in range(n)]


def found(source, rows, tf="5"):
    run = lambda b: ssl.run(source, b, ticker="SPY")  # noqa: E731
    return ah.findings(source, tf, rows, run(rows).get("drawings"), run)


needs_engine = pytest.mark.skipif(not ssl.available(), reason="the script sandbox is not built here")


@needs_engine
def test_a_table_left_out_of_an_evening_bar_is_found():
    got = found(GONE, bars())
    assert [f.code for f in got] == [ah.CODE] and "bar.isLast" in got[0].detail
    assert dsv.member_sentence(got[0]) == ah.SAID


@needs_engine
def test_CONTROL_a_table_drawn_whatever_the_session_is_not():
    assert found(KEPT, bars()) == []


@needs_engine
def test_THE_CHECK_says_it(monkeypatch):
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: bars()[-cap:])
    codes = lambda s: [f.code for f in dsv.verify_js(s, "volume today in a table", {"sym": "SPY", "tf": "5"}).findings]  # noqa: E731
    assert ah.CODE in codes(GONE) and ah.CODE not in codes(KEPT)


def test_CONTROL_what_is_never_run_again(monkeypatch):
    def run(_bars):
        raise AssertionError("run")
    table = {"kinds": ["table"]}
    assert ah.findings(GONE, "D", bars(), table, run) == []                        # a daily chart has no evening
    assert ah.findings(GONE, "5", bars(), {"kinds": ["label"]}, run) == []          # no table to lose
    assert ah.findings(GONE, "5", bars(hh=17), table, run) == []                    # its newest bar is an evening bar already
    assert ah.findings("indicator({ compute(bar) { bar.table('t') } })", "5", bars(), table, run) == []
    monkeypatch.setenv(ah.ENV, "off")
    assert ah.findings(GONE, "5", bars(), table, run) == []


def test_a_run_that_fails_says_nothing():
    def run(_bars):
        raise RuntimeError("no")
    assert ah.findings(GONE, "5", bars(), {"kinds": ["table"]}, run) == []
