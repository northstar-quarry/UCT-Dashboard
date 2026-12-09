"""A board's filter bar reaches engine runs and drills as the `scope` viewer setting.

`run.SCOPE_FIELDS` maps each scope key to the field it narrows. The widget's own filters still
apply (the scope is ANDed on), a source without the field ignores that key and says so by leaving
it out of the echo, and a drill opens exactly the trades the scoped number was built from.
"""
from __future__ import annotations

from datetime import datetime, timezone

import pytest

from api.services.journal_two import notebook_widgets as nw
from api.services.journal_two.widget_engine import drill, plan as wplan, run
from tests.test_widget_sources import (  # noqa: F401 -- `conn` is a fixture used by name
    UID, add_trade, conn, raw_plan,
)

NOW = datetime(2026, 10, 24, 15, 30, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def _fresh_state(monkeypatch):
    monkeypatch.setattr(nw, "_POOL", nw.BoundedPool(nw.WIDGET_POOL_WORKERS, "nb-widget-scope-test",
                                                    reserve=nw.WIDGET_POOL_RESERVE))
    run._reset_state()
    yield
    run._reset_state()


def _plan(**kw):
    return raw_plan(range={"token": "last_30d"}, **kw)


def _go(p=None, settings=None):
    return run.run_plan(UID, p or _plan(), settings or {}, lane="run", now=NOW)


@pytest.fixture
def book(conn):
    """Five trades, each a different power of two, so any subset's total names the subset."""
    add_trade(conn, UID, day="2026-10-20", pnl=1, symbol="NVDA", side="Long", setup="Flag",
              mistakes=["chased"], emotions=["fomo"])
    add_trade(conn, UID, day="2026-10-20", pnl=2, symbol="NVDA", side="Short", setup="VCP")
    add_trade(conn, UID, day="2026-10-21", pnl=4, symbol="AMD", side="Long", setup="Flag",
              emotions=["calm"])
    add_trade(conn, UID, day="2026-10-21", pnl=8, symbol="AMD", side="Short", setup=None,
              mistakes=["oversized"])
    add_trade(conn, UID, day="2026-10-22", pnl=16, symbol="TSLA", side="Long", setup="VCP",
              mistakes=["chased", "oversized"])
    return conn


@pytest.mark.parametrize("scope, total", [
    ({}, 31),
    ({"symbol": "NVDA"}, 3),
    ({"symbol": ["nvda"]}, 3),                       # the symbol field is case-insensitive
    ({"sides": ["Short"]}, 10),
    ({"setups": ["Flag"]}, 5),
    ({"setups": ["Flag", "VCP"]}, 23),
    ({"mistakes": ["chased"]}, 17),
    ({"mistakes": ["chased", "oversized"]}, 25),     # any of
    ({"emotions": ["calm"]}, 4),
    ({"sides": ["Long"], "setups": ["Flag"]}, 5),    # keys are ANDed
    ({"sides": ["Long"], "mistakes": ["oversized"]}, 16),
    ({"symbol": "NVDA", "sides": ["Short"], "setups": ["VCP"]}, 2),
    ({"symbol": "MSFT"}, 0),
])
def test_each_scope_key_narrows_the_number(book, scope, total):
    out = _go(settings={"scope": scope})
    assert (out["value"]["v1"] or 0) == total


def test_the_scope_is_anded_onto_the_widgets_own_filters(book):
    p = _plan(filters=[{"field": "setup", "op": "in", "values": ["Flag"]}])
    assert _go(p)["value"]["v1"] == 5
    assert _go(p, {"scope": {"symbol": "AMD"}})["value"]["v1"] == 4
    assert (_go(p, {"scope": {"setups": ["VCP"]}})["value"]["v1"] or 0) == 0   # Flag AND VCP


def test_a_widget_at_the_filter_cap_still_takes_the_whole_scope(book):
    own = [{"field": "symbol", "op": "in", "values": ["NVDA", "AMD", "TSLA"]}] * wplan.MAX_FILTERS
    out = _go(_plan(filters=own), {"scope": {
        "symbol": "TSLA", "sides": ["Long"], "setups": ["VCP"], "mistakes": ["chased"],
        "emotions": ["fomo", "calm"]}})
    assert (out["value"]["v1"] or 0) == 0             # TSLA has no emotion tag
    with pytest.raises(wplan.PlanError):              # control: the widget's own cap still holds
        _go(_plan(filters=own + own[:1]))


def test_the_echo_carries_exactly_the_scope_that_was_applied(book):
    out = _go(settings={"scope": {"sides": ["Short"], "nonsense": ["x"], "setups": []}})
    assert out["scope"] == {"sides": ["Short"]}
    assert "scope" not in _go()
    assert "scope" not in _go(settings={"scope": {}})


def test_a_source_without_the_field_ignores_that_key_and_says_so(book):
    days = raw_plan(source="trading_days", measures=("avg_day_pnl",), range={"token": "last_30d"})
    plain = _go(days)
    scoped = _go(days, {"scope": {"sides": ["Short"], "mistakes": ["chased"]}})
    assert scoped["value"] == plain["value"]
    assert "scope" not in scoped


def test_scope_changes_the_cache_key(book):
    assert _go(settings={"scope": {"sides": ["Short"]}})["value"]["v1"] == 10
    assert _go(settings={"scope": {"sides": ["Long"]}})["value"]["v1"] == 21
    assert _go()["value"]["v1"] == 31


@pytest.mark.parametrize("scope", [
    "NVDA",
    ["NVDA"],
    {"sides": "Long"},
    {"sides": [1]},
    {"setups": ["x" * 201]},
    {"setups": [str(i) for i in range(51)]},
    {"symbol": {"a": 1}},
])
def test_scope_is_bounded(book, scope):
    with pytest.raises(wplan.PlanError):
        _go(settings={"scope": scope})


def test_a_drill_opens_exactly_the_scoped_trades(book):
    scope = {"scope": {"mistakes": ["chased"]}}
    assert _go(settings=scope)["value"]["v1"] == 17
    out = drill.drill(UID, _plan(), scope, {}, now=NOW)
    assert sorted(r["net"] for r in out["rows"]) == [1, 16]
    everything = drill.drill(UID, _plan(), {}, {}, now=NOW)
    assert len(everything["rows"]) == 5
