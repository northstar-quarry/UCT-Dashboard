"""A UCT house indicator as a column (`indicator_columns.house_column`), called as an alert on it is called.

CLAIMED, on bars built by hand and the real column functions:
  * an RS output is the symbol against its benchmark, for THAT symbol: the value is close / benchmark close;
  * an RS event is "yes" on a bar it happened and "no" on one it did not, never "no" for "not known";
  * a symbol measured against itself, and a benchmark with no bars, are each refused in words that say so;
  * the outputs that never hold a value on the newest daily bar are exactly `NEVER_ON_THE_NEWEST_DAY`, derived by
    computing every address; they are not offered, and one a member already has says why;
  * a table reads the benchmark once, however many symbols it has.
Mutation-proved: ci/mutants/house-columns.json.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import alert_rs_series as rs
from api.services import alert_series
from api.services import alert_user_series as aus
from api.services import indicator_alert_evaluator as ev
from api.services import indicator_columns as ic
from api.services.data_freshness import _is_session
from api.services.signature import registry_defs

ET = ZoneInfo("America/New_York")


def _sessions(n: int) -> list:
    out, d = [], date(2026, 12, 29)
    while len(out) < n:
        if _is_session(d):
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


DAYS = _sessions(420)
NIGHT = datetime(2026, 12, 30, 3, 0, tzinfo=ET).timestamp()


def _bars(closes) -> list:
    return [{"t": int(d.strftime("%Y%m%d")), "o": c, "h": c * 1.01, "l": c * 0.99, "c": c, "v": 1e6 + 1000 * (i % 7)}
            for i, (d, c) in enumerate(zip(DAYS, closes))]


def _wave(i: int) -> float:
    return 100.0 + 10.0 * ((i % 23) / 23.0) - 6.0 * ((i % 7) / 7.0)


FLAT = [200.0] * len(DAYS)
#: beats a flat benchmark by more on its last day than on any day before it
LEADER = [_wave(i) for i in range(len(DAYS) - 1)] + [150.0]
LAGGARD = [_wave(i) for i in range(len(DAYS) - 1)] + [80.0]


class Store:
    def __init__(self, **by_sym):
        self.by_sym = {s: _bars(c) for s, c in by_sym.items()}
        self.asked: list = []

    def __call__(self, sym, tf, want):
        self.asked.append(str(sym).upper())
        return list(self.by_sym.get(str(sym).upper(), [])[-int(want):])


@pytest.fixture(autouse=True)
def lit(monkeypatch):
    monkeypatch.setenv(ic.FLAG, "1")
    monkeypatch.setattr(registry_defs, "RS_V2_ENABLED", True)
    rs.clear_column_cache()


def _cells(key: str, syms: list, store: Store) -> dict:
    return ic.columns_for("u", [key], syms, now=NIGHT, reader=store)[key]["cells"]


def test_the_rs_line_is_each_symbol_against_its_benchmark():
    cells = _cells("ind:h:rs_line.value", ["LEAD", "LAG"], Store(LEAD=LEADER, LAG=LAGGARD, SPY=FLAT))
    assert cells["LEAD"]["state"] == ic.STATE_VALUE, cells
    assert cells["LAG"]["state"] == ic.STATE_VALUE, cells
    # the line may be scaled; the two symbols' ratio is their closes' ratio against one benchmark
    assert cells["LEAD"]["value"] / cells["LAG"]["value"] == pytest.approx(150.0 / 80.0, rel=1e-4)


def test_an_rs_new_high_is_yes_for_the_symbol_that_made_one_and_no_for_the_other():
    cells = _cells("ind:h:rs_line.newHigh", ["LEAD", "LAG"], Store(LEAD=LEADER, LAG=LAGGARD, SPY=FLAT))
    assert cells["LEAD"] == {"state": ic.STATE_SIGNAL, "fired": True, "t": "2026-12-29"}
    assert cells["LAG"] == {"state": ic.STATE_SIGNAL, "fired": False, "t": "2026-12-29"}


@pytest.mark.parametrize("address", ["rs_line.value", "rs_line.newHigh"])
def test_a_benchmark_that_is_the_symbol_or_has_no_bars_is_said_and_never_no(address):
    itself = _cells(f"ind:h:{address}", ["SPY"], Store(SPY=FLAT))["SPY"]
    assert (itself["state"], itself["reason"]) == (ic.STATE_REFUSED, ic.R_NO_VALUE)
    assert "SPY, which is this symbol itself" in itself["why"]
    missing = _cells(f"ind:h:{address}", ["LEAD"], Store(LEAD=LEADER))["LEAD"]
    assert (missing["state"], missing["reason"]) == (ic.STATE_REFUSED, ic.R_NO_VALUE)
    assert "holds no daily bars for SPY" in missing["why"]


def test_a_table_reads_the_benchmark_once():
    store = Store(LEAD=LEADER, LAG=LAGGARD, SPY=FLAT)
    _cells("ind:h:rs_line.value", ["LEAD", "LAG"], store)
    assert store.asked.count("SPY") == 1


def test_the_outputs_that_never_hold_a_newest_daily_value_are_exactly_the_ones_named():
    bars, never = _bars(LEADER), set()
    ratings = [{"session": d.isoformat(), "ibd": 50} for d in reversed(DAYS)]
    with rs.rs_pass(Store(SPY=FLAT), lambda _t, limit: ratings[:limit]):
        for address, plot in ic._house_plots().items():
            fn = alert_series.series_function(ev.resolve_address(address))
            col = list(aus.call_series(fn, bars, dict(plot["inputs"]), tf="D", sym="LEAD"))
            if not ic._finite(col[-1]):
                never.add(address)
    assert never == set(ic.NEVER_ON_THE_NEWEST_DAY)


def test_they_are_not_offered_and_a_column_already_there_says_why(monkeypatch):
    from api.services import user_definitions
    monkeypatch.setattr(user_definitions, "list_for_user", lambda _uid: [])
    offered = {c["key"] for c in ic.catalog_for("u")}
    assert "ind:h:close" in offered and "ind:h:rs_line.value" in offered
    for address, why in ic.NEVER_ON_THE_NEWEST_DAY.items():
        assert f"ind:h:{address}" not in offered
        cell = _cells(f"ind:h:{address}", ["LEAD"], Store(LEAD=LEADER))["LEAD"]
        assert cell["state"] == ic.STATE_REFUSED and cell["why"] == why
