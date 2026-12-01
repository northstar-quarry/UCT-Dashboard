"""Research-to-execution (AUDIT-2 L3): the member page of a study table states its MODEL LEVEL and source lineage.

The browser keeps a shown result for later writes (app/src/agent/capabilities/studyResults.js); a watchlist entry made
from a `none` result is refused there, because it would persist where the model reads. The level is exec.model_level
(default-deny), value-free, and the lineage is the (vendor, data_class) keys only — never a value.
"""
from api.services.uct_agent.study import present
from api.services.uct_agent.study.ops import Table


def _t(sources, cols=None):
    cols = cols or [{"key": "symbol", "type": "text"}, {"key": "x", "type": "number", "source": next(iter(sources), None)}]
    return Table(type="table", columns=cols, rows=[{"symbol": "ZQA", "x": 1.5}], sources=frozenset(sources))


def test_fundamentals_only_result_is_values():
    p = present.page(_t({("fmp", "fundamentals")}), "n1", "rs:t:n1")
    assert p["model"] == "values"
    assert p["lineage"] == ["fmp/fundamentals"]


def test_bars_result_is_none_and_a_mix_takes_the_minimum():
    assert present.page(_t({("massive", "bars")}), "n1", "rs:t:n1")["model"] == "none"
    mixed = _t({("fmp", "fundamentals"), ("massive", "bars")})
    p = present.page(mixed, "n1", "rs:t:n1")
    assert p["model"] == "none"
    assert p["lineage"] == ["fmp/fundamentals", "massive/bars"]


def test_unstated_sources_default_deny():
    t = Table(type="table", columns=[{"key": "symbol", "type": "text"}, {"key": "x", "type": "number"}], rows=[{"symbol": "ZQA", "x": 1}])
    p = present.page(t, "n1", "rs:t:n1")
    assert p["model"] == "none"
    assert p["lineage"] == []


def test_the_level_fields_carry_no_value():
    p = present.page(_t({("fmp", "fundamentals")}), "n1", "rs:t:n1")
    assert "1.5" not in repr({k: p[k] for k in ("model", "lineage")})
