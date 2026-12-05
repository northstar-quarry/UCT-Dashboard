"""KNOWABILITY for values read AT events (2026-12-05, the knowability audit's K1 and K3).

Events whose own data are known AT the close (price) that read a series published AFTER the close (UCT breadth) must
read the value published BY the event's close: the previous session's. Otherwise a filter or a split by that value
picks events with a number nobody had at the event's close, and the outcome enters at that very close.

  * values_at / backward at such events read the session BEFORE each event (the `.date` column names it);
  * breadth events reading breadth keep the event session (both published together, the outcome enters next close);
  * join keeps every input's datasets, so a breadth column joined onto price events also moves the entry rule;
  * the answer states the rule (appended to the session line, like #3933's after-close sentence).

Invented data only (the thrust suite's breadth world and the series suite's SPY)."""
from __future__ import annotations

import pytest

from tests.test_uct_agent_study_thrust import (SPY, _research, _run, tw)  # noqa: F401
from tests.test_uct_agent_study_baseline import US50
from tests.test_uct_agent_study_series import world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
from api.services.uct_agent.study import present
from api.services.uct_agent.study import today as T
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

PRICE = {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"}
DROP = {"id": "n1", "op": "find", "in": {"x": PRICE}, "args": {"cond": {"s": "x", "op": "lte", "v": -1}, "episodes": "all"}}
FWD5 = {"horizons": [{"sessions": 5}], "kind": "return"}


def _node(res, nid):
    return next(n for n in res["nodes"] if n["id"] == nid)


def _go(nodes, show):
    norm, res = _run({"v": 1, "nodes": nodes, "show": {"tables": show, "summary": "tables.v1"}})
    bad = [n for n in res["nodes"] if n["status"] != "ok"]
    assert not bad, bad
    return norm, res


def _prev(d):
    cal = T.calendar_through(d)
    return cal[cal.index(T.on_or_before(cal, d)) - 1]


def test_k1_a_breadth_filter_joined_onto_price_events_reads_the_value_published_by_the_events_close(tw):
    _n, res = _go([DROP,
                   {"id": "n2", "op": "values_at", "in": {"s": US50, "at": "$n1"}, "args": {}},
                   {"id": "n3", "op": "join", "in": {"a": "$n1", "b": "$n2"}, "args": {"on": "date"}},
                   {"id": "n4", "op": "filter", "in": {"t": "$n3"}, "args": {"where": {"s": "pct_above_50sma", "op": "lt", "v": 60}}},
                   {"id": "n5", "op": "forward", "in": {"s": SPY, "at": "$n4"}, "args": FWD5}], ["$n5"])
    kept = [r for r in res["tables"]["n4"].rows if r.get("pct_above_50sma.date")]
    assert kept and all(r["pct_above_50sma.date"] < r["date"] for r in kept)
    assert all(r["pct_above_50sma.date"] == _prev(r["date"]) for r in kept)        # the session before, nothing older
    assert "breadth.daily" in (res["tables"]["n3"].meta.get("datasets") or {})       # join keeps every input's datasets
    rows = [r for r in res["tables"]["n5"].rows if r.get("entry")]
    assert rows and all(r["entry"] > r["date"] for r in rows)


def test_k1b_without_the_join_the_same_filter_still_enters_at_the_next_close(tw):
    _n, res = _go([DROP,
                   {"id": "n2", "op": "values_at", "in": {"s": US50, "at": "$n1"}, "args": {}},
                   {"id": "n4", "op": "filter", "in": {"t": "$n2"}, "args": {"where": {"s": "pct_above_50sma", "op": "lt", "v": 60}}},
                   {"id": "n5", "op": "forward", "in": {"s": SPY, "at": "$n4"}, "args": FWD5}], ["$n5"])
    rows = [r for r in res["tables"]["n5"].rows if r.get("entry")]
    assert rows and all(r["entry"] > r["date"] for r in rows)


def test_k3_a_regime_split_of_price_events_uses_the_regime_known_at_the_entry_close(tw):
    _n, res = _go([DROP,
                   {"id": "n2", "op": "forward", "in": {"s": SPY, "at": "$n1"}, "args": FWD5},
                   {"id": "n3", "op": "values_at", "in": {"s": US50, "at": "$n1"}, "args": {}},
                   {"id": "n4", "op": "join", "in": {"a": "$n2", "b": "$n3"}, "args": {"on": "date"}},
                   {"id": "n5", "op": "stats", "in": {"t": "$n4"},
                    "args": {"of": "close.5s", "split": {"s": "pct_above_50sma", "op": "lt", "v": 50}}}], ["$n5"])
    rows = [r for r in res["tables"]["n4"].rows if r.get("entry") and r.get("pct_above_50sma.date")]
    assert rows and all(r["pct_above_50sma.date"] < r["entry"] for r in rows)


def test_breadth_events_reading_breadth_keep_the_event_session(tw):
    _n, res = _go([{"id": "n1", "op": "find", "in": {"b": US50}, "args": {"cond": {"s": "b", "op": "lt", "v": 40}, "episodes": "all"}},
                   {"id": "n2", "op": "values_at", "in": {"s": US50, "at": "$n1"}, "args": {}}], ["$n2"])
    rows = [r for r in res["tables"]["n2"].rows if r.get("pct_above_50sma.date")]
    assert rows and all(r["pct_above_50sma.date"] == r["date"] for r in rows)
    assert "read_before_close" not in _node(res, "n2")["counts"]


def test_price_read_at_price_events_keeps_the_event_session(tw):
    _n, res = _go([DROP, {"id": "n2", "op": "values_at", "in": {"s": SPY, "at": "$n1"}, "args": {}}], ["$n2"])
    rows = [r for r in res["tables"]["n2"].rows if r.get("close.date")]
    assert rows and all(r["close.date"] == r["date"] for r in rows)


def test_backward_of_breadth_at_price_events_ends_at_the_session_before(tw):
    _n, res = _go([DROP,
                   {"id": "n2", "op": "backward", "in": {"s": US50, "at": "$n1"},
                    "args": {"horizons": [{"sessions": 5}], "kind": "change"}},
                   {"id": "n3", "op": "values_at", "in": {"s": US50, "at": "$n1"}, "args": {}}], ["$n2"])
    from tests.test_uct_agent_study_thrust import _read
    b = {r["date"]: r["pct_above_50sma"] for r in _read(US50).rows if r.get("pct_above_50sma") is not None}
    cal = list(T.calendar_through(max(b)))
    got = {r["date"]: r["pct_above_50sma.back_5s"] for r in res["tables"]["n2"].rows}
    checked = 0
    for d, v in got.items():
        if v is None or d not in cal:
            continue
        i = cal.index(d)
        assert v == pytest.approx(b[cal[i - 1]] - b[cal[i - 6]]), d          # ends at the session before the event
        checked += 1
    assert checked > 0
    assert _node(res, "n2")["counts"]["read_before_close"] == _node(res, "n3")["counts"]["read_before_close"]


def test_the_answer_states_the_rule(tw):
    norm, res = _go([DROP,
                     {"id": "n2", "op": "forward", "in": {"s": SPY, "at": "$n1"}, "args": FWD5},
                     {"id": "n3", "op": "values_at", "in": {"s": US50, "at": "$n1"}, "args": {}},
                     {"id": "n4", "op": "join", "in": {"a": "$n2", "b": "$n3"}, "args": {"on": "date"}},
                     {"id": "n5", "op": "stats", "in": {"t": "$n4"},
                      "args": {"of": "close.5s", "split": {"s": "pct_above_50sma", "op": "lt", "v": 50}}}], ["$n5"])
    assert _node(res, "n3")["counts"]["read_before_close"] == ["UCT breadth"]
    text = " ".join(_research(norm, res)["alignment"])
    assert present.ALIGN_READ_BY_CLOSE.format(src="UCT breadth").strip() in text
