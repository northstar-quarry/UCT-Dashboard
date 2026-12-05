"""KNOWABILITY for find's `run_len` (2026-12-05, the knowability audit's K2).

`run_len` counts the sessions FROM the event on while its condition holds: every session after the event that it
counts was not known on the event's own session. It is a measure taken after the event, so it carries the after-event
declaration (ops.AFTER_EVENT), and the rules for such columns apply:
  * a filter / exclude on it states that the events were selected by what happened after them (#3934's caveat);
  * stats.split on it is refused (a split uses only what was known on each event's own session).
The condition's own columns (the value on the event session) stay usable.

Invented data only (the thrust suite's breadth world and the series suite's SPY)."""
from __future__ import annotations

import pytest

from tests.test_uct_agent_study_thrust import (SPY, _research, _run, tw)  # noqa: F401
from tests.test_uct_agent_study_baseline import US50
from tests.test_uct_agent_study_series import world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
from api.services.uct_agent.study import display as D
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

FIND = {"id": "n1", "op": "find", "in": {"b": US50}, "args": {"cond": {"s": "b", "op": "lt", "v": 40}, "episodes": "first"}}
FWD5 = {"horizons": [{"sessions": 5}], "kind": "return"}


def _node(res, nid):
    return next(n for n in res["nodes"] if n["id"] == nid)


def _plan(nodes, show, summary="tables.v1"):
    return {"v": 1, "nodes": nodes, "show": {"tables": show, "summary": summary}}


def test_run_len_is_declared_measured_after_the_event(tw):
    _n, res = _run(_plan([FIND], ["$n1"]))
    col = res["tables"]["n1"].column("run_len")
    assert col.get("after_event") is True
    # episodes "first": each event STARTS its run, so a run_len above 1 counts sessions after it (why it is after-event)
    assert max(r["run_len"] for r in res["tables"]["n1"].rows) > 1


def test_a_filter_on_run_len_states_the_selected_on_outcome_caveat(tw):
    norm, res = _run(_plan([FIND,
                            {"id": "n2", "op": "filter", "in": {"t": "$n1"}, "args": {"where": {"s": "run_len", "op": "gte", "v": 3}}},
                            {"id": "n3", "op": "forward", "in": {"s": SPY, "at": "$n2"}, "args": FWD5},
                            {"id": "n4", "op": "stats", "in": {"t": "$n3"}, "args": {"of": "close.5s"}}],
                           ["$n3", "$n4"], "stats.v1"))
    assert _node(res, "n2")["status"] == "ok" and _node(res, "n2")["counts"]["on_outcome"] == 1
    assert D.SELECTED_ON_OUTCOME in _research(norm, res)["caveats"]


def test_an_exclude_on_run_len_states_it_too(tw):
    _n, res = _run(_plan([FIND, {"id": "n2", "op": "exclude", "in": {"t": "$n1"},
                                 "args": {"where": {"s": "run_len", "op": "lt", "v": 3}}}], ["$n2"]))
    assert _node(res, "n2")["counts"]["on_outcome"] == 1


def test_a_split_on_run_len_is_refused(tw):
    _n, res = _run(_plan([FIND,
                          {"id": "n2", "op": "forward", "in": {"s": SPY, "at": "$n1"}, "args": FWD5},
                          {"id": "n3", "op": "join", "in": {"a": "$n2", "b": "$n1"}, "args": {"on": "date"}},
                          {"id": "n4", "op": "stats", "in": {"t": "$n3"},
                           "args": {"of": "close.5s", "split": {"s": "run_len", "op": "gte", "v": 3}}}],
                         ["$n4"], "stats.v1"))
    rec = _node(res, "n4")
    assert rec["status"] == "refused" and rec["code"] == "split_after_event", rec


def test_the_conditions_own_value_is_still_a_known_selector(tw):
    """Control: the value the condition read ON the event session is known there (no caveat)."""
    _n, res = _run(_plan([FIND, {"id": "n2", "op": "filter", "in": {"t": "$n1"},
                                 "args": {"where": {"s": "pct_above_50sma", "op": "lt", "v": 30}}}], ["$n2"]))
    assert _node(res, "n2")["status"] == "ok" and "on_outcome" not in _node(res, "n2")["counts"]
