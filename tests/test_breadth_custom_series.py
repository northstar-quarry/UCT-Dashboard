"""(owner 2026-12-10, step 5) outside data in a custom column: {"series": TICKER} in a formula."""
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_series as bcs


@pytest.fixture(autouse=True)
def _fresh():
    bcs.reset_for_tests()
    yield
    bcs.reset_for_tests()


def test_names_a_formula_may_read():
    assert bcs.normalize("xlk") == "XLK" and bcs.normalize("$SPY") == "SPY" and bcs.normalize("BRK.B") == "BRK.B"
    for t in ("FRED:BAMLH0A0HYM2", "ECON:UST10Y", "CBOE:VIX3M", "COT:ES:LARGE", "AAII:BULLS", "CRYPTO:BTCUSD",
              "INDEX:SPX", "VOL:TRIN"):
        assert bcs.normalize(t) == t, t
    for bad in ("MY:THING", "SCR:BETA", "SECTOR:A50", "THEME:A20", "", "TOOLONGTICKER", 5, "DROP TABLE"):
        assert bcs.normalize(bad) is None, bad


def test_a_ratio_of_two_funds_over_their_own_history(monkeypatch):
    data = {"XLK": {"2007-01-03": 20.0, "2007-01-04": 21.0, "2026-12-09": 250.0},
            "SPY": {"2007-01-03": 100.0, "2007-01-04": 105.0, "2026-12-09": 0.0}}
    monkeypatch.setattr(bcs, "closes", lambda t: data[t])
    rule = bc.validate({"measure": "formula", "expr": {"div": [{"series": "xlk"}, {"series": "SPY"}]}})
    assert bc.formula_series(rule) == ["XLK", "SPY"] and bc.formula_refs(rule) == []
    pts = bc.formula_points(rule, [{"date": "2026-12-09", "vix": 15}], bcs.for_rule(rule))
    assert pts == [["2007-01-03", 0.2], ["2007-01-04", 0.2]]        # before the Monitor's first day; ÷0 is no value
    assert bc.readback(rule) == "Each session, XLK's daily close ÷ SPY's daily close, from the data series' daily closes."


def test_outside_data_mixed_with_a_monitor_column_runs_on_the_monitors_days(monkeypatch):
    monkeypatch.setattr(bcs, "closes", lambda t: {"2026-12-08": 4.0, "2026-12-09": 5.0, "2026-12-10": 6.0})
    rule = bc.validate({"measure": "formula", "expr": {"sub": [{"col": "vix"}, {"series": "ECON:UST10Y"}]},
                        "over": {"change": 1}})
    rows = [{"date": "2026-12-09", "vix": 20.0}, {"date": "2026-12-08", "vix": 18.0}]
    assert bc.formula_points(rule, rows, bcs.for_rule(rule)) == [["2026-12-08", 14.0], ["2026-12-09", 15.0]]
    assert "Monitor's columns and outside data" in bc.readback(rule)


@pytest.mark.parametrize("bad", [
    {"measure": "formula", "expr": {"series": "MY:SECRET"}},
    {"measure": "formula", "expr": {"series": "nope nope"}},
    {"measure": "formula", "expr": {"add": [{"add": [{"series": "A"}, {"series": "B"}]},
                                            {"add": [{"series": "C"}, {"add": [{"series": "D"}, {"series": "E"}]}]}]}},
])
def test_series_grammar_rejects(bad):
    with pytest.raises(bc.RuleError):
        bc.validate(bad)


def test_closes_reads_any_bar_shape_and_caches(monkeypatch):
    calls = []

    def fetch(t):
        calls.append(t)
        return {"bars": [{"t": "2026-12-08", "c": 1.5}, {"t": 1765400400, "c": 2.0}, {"t": "2026-12-07", "c": None},
                         {"t": "x", "c": 3}]}
    monkeypatch.setattr(bcs, "_fetch", fetch)
    got = bcs.closes("XLK")
    assert got["2026-12-08"] == 1.5 and len(got) == 2 and bcs.closes("XLK") is got and calls == ["XLK"]


def test_a_failing_source_is_no_value_not_an_error(monkeypatch):
    monkeypatch.setattr(bcs, "_fetch", lambda t: (_ for _ in ()).throw(RuntimeError("down")))
    assert bcs.closes("XLK") == {}
