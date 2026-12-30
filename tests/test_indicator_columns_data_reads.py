"""(2026-12-28) A TABLE COLUMN COMPUTES AN OUTPUT THAT READS UCT DATA.

Before: any output that read UCT data (a script's ``bar.data``, a formula's data read) was refused in every table and
in the board's My Indicators widget, in the nightly re-check's words ("... this check cannot pin to last night's
window"), though the alert lane computes the same output with the same value functions.

Now: a table of at most ``indicator_columns.DATA_READ_SYMBOLS`` symbols computes it; a larger one names it in a
column's own words; the nightly re-check is unchanged. The fixture is the chart's own parity fixture
(``unit8_server_families_parity.json``): the value a column shows is the value the chart draws on that bar.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import ast_data_supply as fds
from api.services import definition_recheck as dr
from api.services import indicator_columns as ic
from api.services import indicator_scan as isc

ROOT = Path(__file__).resolve().parents[1]
FIX = json.loads((ROOT / "tests" / "fixtures" / "ast" / "unit8_server_families_parity.json").read_text("utf-8"))
CASE = next(c for c in FIX["cases"] if c["tree"].get("value") == "US:ADR")
DID = "US:ADR"
USER = "u-data-cols"
ET = ZoneInfo("America/New_York")
CLOSE = {"type": "series", "name": "close"}
N = 19                                                   # bars read: the newest is 2026-11-27, where the feed has a value
BARS = [dict(b, t=int(b["t"].replace("-", ""))) for b in FIX["chart"][:N]]
LAST = date(2026, 11, 27)
NIGHT = datetime(2026, 11, 28, 3, 0, tzinfo=ET).timestamp()
WANT = CASE["expect"][N - 1]
#: the close of the last week that had FINISHED on the newest bar (Friday 2026-11-20): what a weekly read answers there
LAST_WEEK_CLOSE = next(b["c"] for b in BARS if b["t"] == 20261120)

FORMULA = {"schemaVersion": 1, "version": 1, "meta": {"name": "Advance decline", "semantics": 2},
           "compute": {"kind": "ast", "ast": {"type": "sym", "value": DID, "args": [CLOSE]}, "source": f"sym('{DID}', close)"},
           "placement": {"target": "pane"}, "plots": [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}
SRC = ("indicator({ data: ['%s'], outputs: { a: {}, own: {} }, "
       "compute(bar) { return { a: bar.data('%s'), own: bar.close } } })" % (DID, DID))
SCRIPT = {"schemaVersion": 1, "version": 1, "meta": {"name": "ADR program"},
          "compute": {"kind": "script", "source": SRC, "data": [DID]},
          "plots": [{"key": "a", "style": "line"}, {"key": "own", "style": "line"}], "inputs": []}
OTHER_TF = {**SCRIPT, "compute": {"kind": "script", "data": [DID], "timeframes": ["W"], "source": (
    "indicator({ data: ['%s'], timeframes: ['W'], outputs: { a: {} }, "
    "compute(bar) { return { a: bar.tf('W', 'close') } } })" % DID)},
    "plots": [{"key": "a", "style": "line"}]}


def _row(def_id, doc):
    return {"def_id": def_id, "user_id": USER, "version": 1, "definition": doc}


ROWS = {"u_aaaaaaaaaaa1": _row("u_aaaaaaaaaaa1", FORMULA), "u_aaaaaaaaaaa2": _row("u_aaaaaaaaaaa2", SCRIPT),
        "u_aaaaaaaaaaa3": _row("u_aaaaaaaaaaa3", OTHER_TF)}
F_KEY, S_KEY, S_OWN, TF_KEY = ("ind:u_aaaaaaaaaaa1.value", "ind:u_aaaaaaaaaaa2.a", "ind:u_aaaaaaaaaaa2.own",
                               "ind:u_aaaaaaaaaaa3.a")


class Reader:
    def __init__(self):
        self.asked = []

    def __call__(self, sym, tf, want):
        self.asked.append(sym)
        return list(BARS[-want:])


@pytest.fixture
def served(monkeypatch):
    monkeypatch.setenv(ic.FLAG, "1")
    feed = {"calls": 0, "bars": CASE["bars"]}

    def build(t, tf="D", n=0):
        feed["calls"] += 1
        return feed["bars"].get(t, {"ticker": t, "tf": tf, "bars": []})
    monkeypatch.setattr("api.services.breadth_symbols.build_breadth_bars", build)
    monkeypatch.setattr("api.services.market_indicators.series.build_bars", build)
    monkeypatch.setattr("api.services.pine_financial.read", lambda s, now=None: {"symbol": s, "state": "pending"})
    monkeypatch.setattr("api.services.pine_events.read", lambda s, now=None: {"symbol": s, "state": "pending"})
    fds.clear_cache()
    isc.cache_clear()
    yield feed
    fds.clear_cache()
    isc.cache_clear()


def _cells(keys, syms, now=NIGHT):
    out = ic.columns_for(USER, keys, syms, now=now, reader=Reader(), load=lambda _u, d: ROWS.get(d))
    return {k: out[k]["cells"] for k in keys}


def test_the_fixture_is_not_vacuous():
    assert isinstance(WANT, (int, float)) and WANT == 1.75
    assert BARS[-1]["t"] == int(LAST.strftime("%Y%m%d"))
    assert WANT != BARS[-1]["c"]                       # the data value is not the bar's own close


# ─── a small table computes it ─────────────────────────────────────────────────────────────────────────────────

def test_a_formula_that_reads_uct_data_shows_the_charts_value_on_the_newest_closed_bar(served):
    cell = _cells([F_KEY], ["AAPL"])[F_KEY]["AAPL"]
    assert cell["state"] == ic.STATE_VALUE
    assert cell["value"] == pytest.approx(WANT)
    assert cell["t"] == LAST.isoformat()


def test_a_script_that_reads_uct_data_shows_the_charts_value_and_its_other_outputs_still_compute(served):
    pytest.importorskip("quickjs")
    cells = _cells([S_KEY, S_OWN], ["AAPL"])
    assert cells[S_KEY]["AAPL"]["state"] == ic.STATE_VALUE
    assert cells[S_KEY]["AAPL"]["value"] == pytest.approx(WANT)
    assert cells[S_OWN]["AAPL"]["value"] == pytest.approx(BARS[-1]["c"])


def test_the_largest_small_table_still_computes_it(served):
    syms = [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS)]
    cells = _cells([F_KEY], syms)[F_KEY]
    assert len(cells) == ic.DATA_READ_SYMBOLS
    assert all(c["state"] == ic.STATE_VALUE and c["value"] == pytest.approx(WANT) for c in cells.values())


# ─── a larger table names it, in a column's words ──────────────────────────────────────────────────────────────

def test_one_symbol_more_and_it_is_named_never_a_value_and_never_the_nightly_checks_words(served):
    pytest.importorskip("quickjs")
    syms = [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS + 1)]
    cells = _cells([F_KEY, S_KEY, S_OWN], syms)
    for key in (F_KEY, S_KEY):
        for sym in syms:
            c = cells[key][sym]
            assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NOT_COMPUTABLE
            assert DID in c["why"]
            assert f"a table of more than {ic.DATA_READ_SYMBOLS} symbols" in c["why"]
            assert "last night" not in c["why"] and "this check" not in c["why"]
    assert served["calls"] == 0                         # and no feed was read for a row it refuses


def test_a_higher_timeframe_is_computed_in_a_small_table_too_and_the_data_beside_it_named_in_a_larger_one(served):
    # (2026-12-28, second change) the last finished week's close, as the chart draws it on that bar
    pytest.importorskip("quickjs")
    c = _cells([TF_KEY], ["AAPL"])[TF_KEY]["AAPL"]
    assert c == {"state": ic.STATE_VALUE, "value": pytest.approx(LAST_WEEK_CLOSE), "t": LAST.isoformat()}
    syms = [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS + 1)]
    for cell in _cells([TF_KEY], syms)[TF_KEY].values():
        # (2026-12-29) its own weeks are built from the row's bars in a table of any size, so the data it declares is
        # what a larger table names (`tests/test_indicator_columns_own_weeks.py`)
        assert cell["state"] == ic.STATE_REFUSED and DID in cell["why"] and "timeframe" not in cell["why"]
        assert f"a table of more than {ic.DATA_READ_SYMBOLS} symbols" in cell["why"]


# ─── the nightly re-check is unchanged, and the two never share an answer ──────────────────────────────────────

def test_CONTROL_the_nightly_recheck_still_names_a_data_read(served):
    for row, key in ((ROWS["u_aaaaaaaaaaa1"], "value"), (ROWS["u_aaaaaaaaaaa2"], "a")):
        try:
            cols, skipped = dr.compute_columns(row, list(BARS), "AAPL", "D", outputs=[key])
        except dr.NotComputable as exc:
            cols, skipped = {}, {key: exc.sentence}
        assert key not in cols
        assert DID in skipped[key] and "cannot pin to last night's window" in skipped[key]


def test_a_caller_that_left_data_off_never_reads_a_small_tables_cached_value(served):
    row = ROWS["u_aaaaaaaaaaa1"]
    on, _ = isc.columns_on(row, ["value"], "AAPL", list(BARS), data_reads=True, now=NIGHT)
    assert on["value"][-1] == pytest.approx(WANT)
    with pytest.raises(dr.NotComputable):
        isc.columns_on(row, ["value"], "AAPL", list(BARS))
    again, _ = isc.columns_on(row, ["value"], "AAPL", list(BARS), data_reads=True, now=NIGHT)
    assert again["value"][-1] == pytest.approx(WANT)


def test_a_data_column_is_held_for_the_ttl_and_read_again_after_it(served):
    row = ROWS["u_aaaaaaaaaaa1"]
    t0 = (int(NIGHT) // isc.DATA_READ_TTL_S) * isc.DATA_READ_TTL_S          # the start of a hold window
    isc.columns_on(row, ["value"], "AAPL", list(BARS), data_reads=True, now=t0)
    isc.columns_on(row, ["value"], "AAPL", list(BARS), data_reads=True, now=t0 + isc.DATA_READ_TTL_S - 1)
    assert isc.cache_stats()["misses"] == 1 and isc.cache_stats()["hits"] == 1
    isc.columns_on(row, ["value"], "AAPL", list(BARS), data_reads=True, now=t0 + isc.DATA_READ_TTL_S)
    assert isc.cache_stats()["misses"] == 2


def test_CONTROL_an_output_that_reads_only_its_own_bars_is_held_as_long_as_the_bars_hold(served):
    own = _row("u_aaaaaaaaaaa4", {**FORMULA, "compute": {"kind": "ast", "ast": CLOSE, "source": "close"}})
    assert isc.may_read_data(own["definition"]) is False
    assert isc.may_read_data(FORMULA) is True and isc.may_read_data(SCRIPT) is True
    isc.columns_on(own, ["value"], "AAPL", list(BARS), data_reads=True, now=NIGHT)
    isc.columns_on(own, ["value"], "AAPL", list(BARS), data_reads=True, now=NIGHT + 10 * isc.DATA_READ_TTL_S)
    assert isc.cache_stats() == {"entries": 1, "hits": 1, "misses": 1}


# ─── a scan over a small list, and a small table's condition column (2026-12-28) ──────────────────────────────

ABOVE = {"kind": "level", "condition": "above", "threshold": 1.5}        # WANT is 1.75
BELOW = {"kind": "level", "condition": "below", "threshold": 1.5}


def _run(row, output, rule, syms):
    return isc.run(row, output, rule, syms, now=NIGHT, reader=Reader(), pause=lambda _s: None)


def test_a_scan_over_a_small_list_judges_an_output_that_reads_uct_data(served):
    row = ROWS["u_aaaaaaaaaaa1"]
    hit = _run(row, "value", ABOVE, ["AAPL", "MSFT"])
    assert hit["hits"] == ["AAPL", "MSFT"]
    assert hit["results"]["AAPL"]["state"] == isc.HIT and hit["results"]["AAPL"]["value"] == pytest.approx(WANT)
    assert hit["coverage"]["answered"] == 2 and hit["coverage"]["refused"] == 0
    miss = _run(row, "value", BELOW, ["AAPL"])            # CONTROL: the rule is read, not every answer a hit
    assert miss["hits"] == [] and miss["results"]["AAPL"]["state"] == isc.MISS


def test_a_scan_over_a_larger_universe_still_names_it_on_every_symbol_and_reads_no_feed(served):
    syms = [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS + 1)]
    out = _run(ROWS["u_aaaaaaaaaaa1"], "value", ABOVE, syms)
    assert out["hits"] == []
    assert out["coverage"]["refused"] == len(syms) and out["coverage"]["answered"] == 0
    for sym in syms:
        r = out["results"][sym]
        assert r["state"] == isc.REFUSED and r["reason"] == isc.R_NOT_COMPUTABLE
        assert "UCT data" in r["why"] and DID in r["why"]
    assert served["calls"] == 0


def test_a_small_scan_judges_a_higher_timeframe_read_too(served):
    pytest.importorskip("quickjs")
    out = _run(ROWS["u_aaaaaaaaaaa3"], "a", ABOVE, ["AAPL"])
    r = out["results"]["AAPL"]
    assert r["state"] == isc.HIT and r["value"] == pytest.approx(LAST_WEEK_CLOSE)
    under = {"kind": "level", "condition": "above", "threshold": LAST_WEEK_CLOSE + 1}
    assert _run(ROWS["u_aaaaaaaaaaa3"], "a", under, ["AAPL"])["results"]["AAPL"]["state"] == isc.MISS


def _condition(syms, rule=ABOVE):
    cond = {"key": "cond:adr-up", "def_id": "u_aaaaaaaaaaa1", "output": "value", "test": rule}
    out = ic.columns_for(USER, [], syms, now=NIGHT, reader=Reader(), load=lambda _u, d: ROWS.get(d), conditions=[cond])
    return out["cond:adr-up"]


def test_a_small_tables_condition_column_judges_an_output_that_reads_uct_data(served):
    col = _condition(["AAPL"])
    assert "refused" not in col
    cell = col["cells"]["AAPL"]
    assert cell["state"] == ic.STATE_SIGNAL and cell["fired"] is True and cell["value"] == pytest.approx(WANT)
    assert _condition(["AAPL"], BELOW)["cells"]["AAPL"]["fired"] is False


def test_a_larger_tables_condition_column_still_names_it(served):
    syms = [f"S{i:02d}" for i in range(ic.DATA_READ_SYMBOLS + 1)]
    cells = _condition(syms)["cells"]
    assert len(cells) == len(syms)
    assert all(c["state"] == ic.STATE_REFUSED and DID in c["why"] for c in cells.values())


# ─── figures still being gathered (2026-12-28, seen on production) ────────────────────────────────────────────
#
# ⚰️ The owner's "UCT RS Rating" column (``sym('EV-FRR-D0', close)``) showed "no value on the newest closed bar" on the
# first look at a symbol and kept showing it for the 15-minute hold, though the figures landed seconds later: the lane
# answers nothing while a held copy is being fetched, the reason was dropped, and the blank was cached.

IV = "EV-FIV-D0"
IV_DOC = {"schemaVersion": 1, "version": 1, "meta": {"name": "ATM IV", "semantics": 2},
          "compute": {"kind": "ast", "ast": {"type": "sym", "value": IV, "args": [CLOSE]}, "source": f"sym('{IV}', close)"},
          "placement": {"target": "pane"}, "plots": [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}
IV_ROWS = {"u_aaaaaaaaaaa5": _row("u_aaaaaaaaaaa5", IV_DOC)}
IV_KEY = "ind:u_aaaaaaaaaaa5.value"


def _iv_cell(now=NIGHT):
    out = ic.columns_for(USER, [IV_KEY], ["AAPL"], now=now, reader=Reader(), load=lambda _u, d: IV_ROWS.get(d))
    return out[IV_KEY]["cells"]["AAPL"]


@pytest.fixture
def figures(served, monkeypatch):
    """``figures["doc"]``: the financial document the server holds for the symbol (None: still being gathered)."""
    held = {"doc": None, "asked": 0}

    def read(s, now=None):
        held["asked"] += 1
        return held["doc"] or {"symbol": s, "state": "pending"}
    monkeypatch.setattr("api.services.pine_financial.read", read)
    monkeypatch.setattr("api.services.pine_financial.stage", lambda: "admins")
    fds.clear_cache()
    return held


def _ready():
    days = [b["t"] for b in FIX["chart"][:N]]
    return {"symbol": "AAPL", "state": "ready", "familyState": "ok", "fields": {"UCT_ATM_IV:D": {
        "state": "ok", "knownFrom": days[0],
        "points": [{"knownFrom": d, "v": 40.0, "staleFrom": "2026-12-30"} for d in days]}}}


def test_figures_still_being_gathered_are_said_so_never_a_plain_no_value(figures):
    c = _iv_cell()
    assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NOT_COMPUTABLE
    assert fds.is_gathering(c["why"]) and "AAPL" in c["why"]
    assert "no value on the newest closed bar" not in c["why"]


def test_that_answer_is_not_held_the_next_look_shows_the_figure(figures):
    assert fds.is_gathering(_iv_cell()["why"])
    figures["doc"] = _ready()                            # the figures land
    fds.clear_cache()                                    # (the supply's own short hold of the pending document)
    c = _iv_cell(now=NIGHT + 5)                          # seconds later, far inside the 15-minute hold
    assert c == {"state": ic.STATE_VALUE, "value": pytest.approx(40.0), "t": LAST.isoformat()}


def test_nor_is_it_held_when_another_output_of_the_same_indicator_computed_beside_it(figures):
    # two outputs asked together: one reads the figures, one only its own bars. The second computes, so the lane
    # answers (it does not refuse the whole ask), and THAT answer is what must not be held
    two = {**IV_DOC, "compute": {"kind": "ast", "ast": IV_DOC["compute"]["ast"],
                                 "trees": {"value": IV_DOC["compute"]["ast"], "own": CLOSE}},
           "plots": [{"key": "value", "style": "line"}, {"key": "own", "style": "line"}]}
    rows = {"u_aaaaaaaaaaa7": _row("u_aaaaaaaaaaa7", two)}
    keys = ["ind:u_aaaaaaaaaaa7.value", "ind:u_aaaaaaaaaaa7.own"]

    def cells(now):
        out = ic.columns_for(USER, keys, ["AAPL"], now=now, reader=Reader(), load=lambda _u, d: rows.get(d))
        return [out[k]["cells"]["AAPL"] for k in keys]
    iv, own = cells(NIGHT)
    assert fds.is_gathering(iv["why"]) and own["value"] == pytest.approx(BARS[-1]["c"])
    figures["doc"] = _ready()
    fds.clear_cache()
    iv, own = cells(NIGHT + 5)
    assert iv == {"state": ic.STATE_VALUE, "value": pytest.approx(40.0), "t": LAST.isoformat()}


def test_CONTROL_a_figure_in_hand_is_held_for_the_ttl_as_before(figures):
    figures["doc"] = _ready()
    assert _iv_cell()["value"] == pytest.approx(40.0)
    asked = figures["asked"]
    figures["doc"] = None                                # the store would answer pending now: the held answer stands
    fds.clear_cache()
    assert _iv_cell(now=NIGHT + 5)["value"] == pytest.approx(40.0)
    assert figures["asked"] == asked


def test_CONTROL_a_blank_with_every_figure_in_hand_is_still_the_plain_no_value(figures):
    doc = _ready()
    doc["fields"]["UCT_ATM_IV:D"]["points"] = doc["fields"]["UCT_ATM_IV:D"]["points"][:3]
    for p in doc["fields"]["UCT_ATM_IV:D"]["points"]:
        p["staleFrom"] = "2026-11-06"                    # the last reading went stale long before the newest bar
    figures["doc"] = doc
    c = _iv_cell()
    assert c["state"] == ic.STATE_REFUSED and c["reason"] == ic.R_NO_VALUE


def test_a_scripts_number_on_figures_still_being_gathered_is_not_shown_either(figures):
    # ⚰️ JavaScript: null * 2 is 0. A script computed on a read that is not in hand answers a number, not a blank
    pytest.importorskip("quickjs")
    src = ("indicator({ data: ['%s'], outputs: { twice: {} }, compute(bar) { return { twice: bar.data('%s') * 2 } } })"
           % (IV, IV))
    doc = {"schemaVersion": 1, "version": 1, "meta": {"name": "IV twice"},
           "compute": {"kind": "script", "source": src, "data": [IV]}, "plots": [{"key": "twice", "style": "line"}],
           "inputs": []}
    rows = {"u_aaaaaaaaaaa6": _row("u_aaaaaaaaaaa6", doc)}

    def cell(now=NIGHT):
        out = ic.columns_for(USER, ["ind:u_aaaaaaaaaaa6.twice"], ["AAPL"], now=now, reader=Reader(),
                             load=lambda _u, d: rows.get(d))
        return out["ind:u_aaaaaaaaaaa6.twice"]["cells"]["AAPL"]
    c = cell()
    assert c["state"] == ic.STATE_REFUSED and fds.is_gathering(c["why"])
    figures["doc"] = _ready()
    fds.clear_cache()
    assert cell(now=NIGHT + 5) == {"state": ic.STATE_VALUE, "value": pytest.approx(80.0), "t": LAST.isoformat()}
