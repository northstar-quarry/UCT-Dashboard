"""LIKE FOR LIKE (2026-12-05, after #3933): an all-sessions baseline is measured the way the step's events are.

event_study's baseline enters each session the way its events enter (entry_of: the next session's close for events from
data published after the close, the session's own close otherwise). forward's baseline now does the same, so the events
row and the all-sessions row of one study are measured alike, and forward and event_study give the SAME baseline for
the same question. The span is labelled by the session the window was drawn for (as event_study's is).

Invented data only (the thrust suite's breadth world and the series suite's SPY)."""
from __future__ import annotations

import math

import pytest

from tests.test_uct_agent_study_thrust import (SPY, _run, tw)  # noqa: F401
from tests.test_uct_agent_study_baseline import _hand_baseline, _plan
from tests.test_uct_agent_study_series import world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

HS = (5, 20)
PRICE_EV = {"x": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"}}


def _both(price=False, dates=None):
    out = {}
    for op in ("forward", "event_study"):
        p = _plan(op=op, dates=dates)
        p["nodes"][1]["args"]["horizons"] = [{"sessions": h} for h in HS]
        if price:
            p["nodes"][0]["in"] = PRICE_EV
            p["nodes"][0]["args"]["cond"] = {"s": "x", "op": "lte", "v": -1}
        _norm, res = _run(p)
        rec = next(n for n in res["nodes"] if n["id"] == "n2")
        assert rec["status"] == "ok", rec
        out[op] = res["tables"]["n2"].meta
    return out


def _same(a, b):
    return len(a) == len(b) and all(math.isclose(x, y, rel_tol=1e-12, abs_tol=1e-12) for x, y in zip(a, b))


@pytest.mark.parametrize("price", [False, True], ids=["breadth-event", "price-event"])
def test_forward_and_event_study_give_the_same_baseline_for_the_same_question(tw, price):
    m = _both(price=price)
    for h in HS:
        f, e = f"close.{h}s", f"ret.{h}s"
        assert m["forward"]["baseline_span"][f] == m["event_study"]["baseline_span"][e], h
        assert _same(m["forward"]["baseline_values"][f], m["event_study"]["baseline_values"][e]), h


def test_the_same_inside_the_plans_dates(tw):
    m = _both(dates={"from": "2015", "to": "2019"})
    for h in HS:
        assert m["forward"]["baseline_span"][f"close.{h}s"] == m["event_study"]["baseline_span"][f"ret.{h}s"]
        assert _same(m["forward"]["baseline_values"][f"close.{h}s"], m["event_study"]["baseline_values"][f"ret.{h}s"])


def test_a_breadth_events_forward_baseline_enters_at_the_next_close(tw):
    m = _both()["forward"]
    for h in HS:
        want = _hand_baseline(h=h, off=1)
        assert m["baseline_span"][f"close.{h}s"] == {"from": min(want), "to": max(want)}
        assert _same(m["baseline_values"][f"close.{h}s"], [want[d] for d in sorted(want)])


def test_a_price_events_forward_baseline_keeps_each_sessions_own_close(tw):
    m = _both(price=True)["forward"]
    got = m["baseline_values"][f"close.{HS[0]}s"]
    own = _hand_baseline(h=HS[0], off=0)
    nxt = _hand_baseline(h=HS[0], off=1)
    assert not _same(got, [nxt[d] for d in sorted(nxt)])
    assert len(got) > 0 and m["baseline_span"][f"close.{HS[0]}s"]["to"] <= max(own)
