"""(2026-12-23) A JAVASCRIPT BUILD THAT READS UCT'S EXCHANGE COUNTS IS RUN BEFORE IT IS SHOWN, AND A READ NOT IN HAND IS NAMED.

`data: ['ADD']` is, on the chart, the formula `sym('ADD', close)` over the breadth door's rows (`pine_breadth.read`) under
the chart's key `USI~ADD`. The check sent it to the alert lane and was skipped (`declares-reads`), and the reply asked the
member to "check that it draws". `door_breadth_reads` reads the same rows and runs the same formula; a ported program's
open, high and low of a breadth series are supplied too; and when the rows are not in hand the line names the read.
Own fixtures only: the breadth door, the engine and the store are stand-ins; no network, no model.
"""
from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path

import pytest

from api.services import door_breadth_reads as dbr
from api.services import door_selfcheck_data as dsd
from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from api.services import pine_breadth
from api.services import script_server_lane as ssl

pytestmark = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")


def _days(n: int):
    out, d = [], date(2025, 3, 3)
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


DAYS = _days(260)
ROWS = [{"t": int(d.strftime("%Y%m%d")), "o": 50 + i * .1, "h": 51 + i * .1, "l": 49 + i * .1, "c": 50.5 + i * .1,
         "v": 1e6} for i, d in enumerate(DAYS)]
#: the breadth door's rows: net issues swinging between -1900 and +1900, one session missing
DOOR = [{"d": d.isoformat(), "o": 0, "h": 0, "l": 0, "c": ((i * 137) % 3800) - 1900}
        for i, d in enumerate(DAYS) if i != 100]
SRC = """indicator({ name: 'Net issues', pane: 'own', inputs: {}, data: ['ADD'], symbols: [], timeframes: [],
  outputs: { n: { type: 'histogram', label: 'Net issues', color: '#26a69a' },
             hot: { type: 'marker', label: 'Broad day', position: 'above', shape: 'circle', color: '#ff9800' } },
  compute(bar) { const x = bar.data('ADD'); if (x === null) return { n: null, hot: false }
    return { n: x, hot: x > 9000 } } })"""
CHART = {"sym": "AAPL", "tf": "D"}


def _engine(asked):
    def engine(request, **_kw):
        asked.append(request)
        by_t = {key: {b["t"]: {"open": b["o"], "high": b["h"], "low": b["l"], "close": b["c"]} for b in bars}
                for key, bars in (request.get("otherBars") or {}).items()}
        outs = request["envelope"]["ops"][0]["outputs"]
        cols = {}
        for o in outs:
            tree = o["tree"]
            key = next((k for k in by_t if k in (tree["value"], f"USI~{tree['value']}")), None)
            field = tree["args"][0]["name"]
            cols[o["key"]] = [(by_t[key].get(b["t"]) or {}).get(field) if key else None for b in request["bars"]]
        return {"ok": True, "columns": cols}
    return engine


@pytest.fixture(autouse=True)
def _no_financial_gathering(tmp_path, monkeypatch):
    """A check on a chart may ask for the chart symbol's financial document (`door_selfcheck_data.gathered`): here it is
    never gathered, and no copy outlives this file (a later file reading AAPL's filings must find only its own)."""
    from collections import OrderedDict
    from api.services import pine_financial
    monkeypatch.setenv("PINE_FINANCIAL_DIR", str(tmp_path / "pine_financial"))
    monkeypatch.setattr(pine_financial, "kick", lambda *_a, **_k: False)
    monkeypatch.setattr(pine_financial, "_MEM", OrderedDict())


@pytest.fixture
def held(monkeypatch):
    asked = []
    monkeypatch.delenv("DOOR_VERIFY_CHART_READS", raising=False)
    monkeypatch.delenv(dbr.ENV, raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", _engine(asked))
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(ROWS))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(ROWS))
    monkeypatch.setattr(dbr, "served", lambda: True)
    door = {"doc": {"state": "ready", "rows": DOOR}}
    monkeypatch.setattr(pine_breadth, "read", lambda spelling, now=None: dict(door["doc"], spelling=spelling))
    return asked, door


# ── the read is supplied as the chart reads it ───────────────────────────────────────────────────────────────────────
def test_THE_FINDING_a_net_issues_build_is_run_on_the_breadth_door_s_rows(held):
    asked, _door = held
    v = dsv.verify_js(SRC, "net issues as a histogram, mark broad days", CHART)
    assert v.ran and not v.skipped
    assert not v.facts.get("unread")
    assert dsd.unchecked_line(v, SRC) is None              # checked: no "could not test" line
    first = asked[0]
    assert list(first["otherBars"]) == ["USI~ADD"]
    assert first["envelope"]["ops"][0]["outputs"][0]["tree"] == {"type": "sym", "value": "ADD",
                                                                 "args": [{"type": "series", "name": "close"}]}
    assert "never-fires" in [f.code for f in v.findings]   # its marker never fires on these counts: the check ran


def test_CONTROL_the_value_the_script_reads_is_the_door_s_and_aligned_by_session(held):
    fires = SRC.replace("x > 9000", "x > 1500")
    v = dsv.verify_js(fires, "net issues as a histogram, mark broad days", CHART)
    assert v.ran and "never-fires" not in [f.code for f in v.findings]
    got = dbr.usi_columns(["ADD"], "AAPL", "D")(ROWS)["ADD"]
    want = {r["d"]: r["c"] for r in DOOR}
    assert got == [want.get(d.isoformat()) for d in DAYS] and got[100] is None


def test_CONTROL_switched_off_it_is_skipped_as_before(held, monkeypatch):
    monkeypatch.setenv(dbr.ENV, "off")
    v = dsv.verify_js(SRC, "x", CHART)
    assert not v.ran and v.skipped == "declares-reads"
    assert dsd.unchecked_line(v, SRC) == dsd.UNCHECKED_LINE


def test_which_reads_come_from_the_breadth_door(monkeypatch):
    monkeypatch.delenv(dbr.ENV, raising=False)
    assert dbr.usi_reads(["ADD", "ADVN.NY", "DECL.NQ", "NYSE:ADV", "EV-FRL-D0", "SPY", ""]) == ["ADD", "ADVN.NY", "DECL.NQ"]


# ── not in hand: named, in plain words ────────────────────────────────────────────────────────────────────────────────
def test_a_door_with_no_rows_is_said_by_the_read_s_name_never_check_that_it_draws(held, monkeypatch):
    _asked, door = held
    door["doc"] = {"state": "unavailable", "rows": []}
    v = dsv.verify_js(SRC, "x", CHART)
    assert not v.ran and v.skipped == "supply-missing"
    line = dsd.unchecked_line(v, SRC)
    assert line == dbr.NAMED_LINE.format(names="NYSE advancing less declining issues")
    assert "check that it draws" not in line and line.startswith("I couldn't test this one on")


def test_CONTROL_a_read_that_is_not_breadth_keeps_the_old_line(held):
    from api.services.door_self_verify import Verdict
    other = SRC.replace("'ADD'", "'EV-FRL-D0'")
    assert dsd.unchecked_line(Verdict(skipped="declares-reads"), other) == dsd.UNCHECKED_LINE
    both = SRC.replace("data: ['ADD']", "data: ['ADD', 'EV-FRL-D0']")
    assert dsd.unchecked_line(Verdict(skipped="supply-missing"), both) == dsd.UNCHECKED_LINE


def test_a_run_whose_breadth_came_back_empty_names_it(held):
    from api.services.door_self_verify import Verdict
    v = Verdict(ran=True, facts={"unread": ["ADVN.NY", "DECL.NY"]})
    src = SRC.replace("data: ['ADD']", "data: ['ADVN.NY', 'DECL.NY']")
    assert dsd.unchecked_line(v, src) == dbr.NAMED_LINE.format(names="NYSE advancing issues or NYSE declining issues")


def test_a_closed_breadth_door_supplies_nothing(monkeypatch):
    monkeypatch.setenv("PINE_BREADTH_SUPPLY_ENABLED", "off")
    monkeypatch.setattr(pine_breadth, "read", lambda *_a, **_k: {"state": "ready", "rows": DOOR})
    assert dbr.held_rows("ADD") == []
    monkeypatch.setenv("PINE_BREADTH_SUPPLY_ENABLED", "all")
    monkeypatch.setattr(pine_breadth, "licence_refusal", lambda: None)
    assert len(dbr.held_rows("ADD")) == len(DOOR)          # control: open, the rows are read


# ── a ported program reads every price of a breadth series ───────────────────────────────────────────────────────────
PORT = Path(__file__).resolve().parent / "fixtures" / "deepvue_breadth" / "nasdaq_prices.js"


def test_a_port_s_open_high_low_are_supplied_not_only_the_close(held, monkeypatch):
    asked, _door = held
    source = ssl.port_deepvue(PORT.read_text(encoding="utf-8"))["source"]
    ids = ["NASDAQ:ADV", "NASDAQ:DEC"]
    monkeypatch.setattr(dsv, "read_other", lambda key, tf, cap: [
        {"t": r["t"], "o": 900 + i, "h": 990 + i, "l": 880 + i, "c": 950 + i, "v": 0} for i, r in enumerate(ROWS)]
        if key in ids else [])
    got = dsv.js_supply(source, "AAPL", "D")(ROWS)["data_columns"]
    fields = dbr.port_fields(source, ids)
    assert fields and set(fields["NASDAQ:ADV"]) >= {"close", "open", "high", "low"}
    for did in ids:
        for f in fields[did]:
            key = ssl.data_field_key(did, f)
            assert key in got and all(x is not None for x in got[key]), key
    assert got["NASDAQ:ADV|high"][0] == 990 and got["NASDAQ:ADV"][0] == 950
    monkeypatch.setenv(dbr.ENV, "off")                     # control: switched off, the close alone, as before
    assert sorted(dsv.js_supply(source, "AAPL", "D")(ROWS)["data_columns"]) == sorted(ids)
