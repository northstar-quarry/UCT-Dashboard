"""KNOWABILITY (research slice, 2026-12-05): no look-ahead when an event comes from data published AFTER the close.

A dataset declares when a session's value is known (catalog.DatasetSpec.known_after_close). UCT breadth for a session is
published after that session's close, so an outcome measured on a series known AT the close (UCT price history) can't
start at the event session's close: forward and event_study enter at the NEXT session's close by default, and an
explicit event_close is refused with the reason. Events from data known at the close (price), and outcomes on data
published after the close too (breadth measured on breadth), keep the event-day close. The research block says so,
inside the session-matching line (the card's line count never grows).

Invented data only (the thrust suite's breadth world and the series suite's SPY)."""
from __future__ import annotations

import math

import pytest
from tests._study_fixtures import refused_before_and_at_run

from api.services.uct_agent.study import catalog
from api.services.uct_agent.study import present
from api.services.uct_agent.study import today as T
from tests.test_uct_agent_study_thrust import (SPY, _read, _rec, _ref, _research, _run, tw)  # noqa: F401
from tests.test_uct_agent_study_series import world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

US50 = _ref(u="us", field="pct_above_50sma", n=None)
DIP = {"s": "b", "op": "cross_below", "v": 40}
H = 10


def _plan(op="forward", entry=None, ev=None, cond=None, outcome=None, h=H):
    args = {"horizons": [{"sessions": h}]}
    if op == "forward":
        args["kind"] = "return"
    if entry is not None:
        args["entry"] = entry
    ev = ev or {"b": US50}
    nodes = [{"id": "n1", "op": "find", "in": ev, "args": {"cond": cond or DIP, "episodes": "all"}},
             {"id": "n2", "op": op, "in": {"s": outcome or SPY, "at": "$n1"}, "args": args}]
    return {"v": 1, "nodes": nodes, "show": {"tables": ["$n1", "$n2"], "summary": "tables.v1"}}


def _closes():
    return {r["date"]: r["close"] for r in _read(SPY).rows if isinstance(r.get("close"), (int, float))}


def _next(d):
    cal = T.calendar_through(T.latest_completed_session())
    return cal[cal.index(d) + 1]


# ── the catalog declares it ──────────────────────────────────────────────────────────────────────────────────

def test_breadth_is_known_after_the_close_and_price_at_the_close():
    reg = catalog.registry()
    assert reg.get("breadth.daily").known_after_close is True
    assert reg.get("price.daily").known_after_close is False
    assert catalog.after_close_sources(["breadth.daily", "price.daily"]) == ["UCT breadth"]
    assert catalog.after_close_sources(["price.daily"]) == []


# ── forward ──────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_breadth_event_measured_on_spy_enters_at_the_next_close_by_default(tw):
    norm, res = _run(_plan())
    assert _rec(res, "n2")["status"] == "ok", _rec(res, "n2")
    t = res["tables"]["n2"]
    ev = [r["date"] for r in res["tables"]["n1"].rows]
    assert len(ev) >= 5
    px = _closes()
    cal = T.calendar_through(T.latest_completed_session())
    for r in t.rows:
        assert r["entry"] == _next(r["date"])
        e = r["entry"]
        j = cal.index(e) + H
        if r[f"close.{H}s"] is not None:
            assert math.isclose(r[f"close.{H}s"], (px[cal[j]] / px[e] - 1) * 100, rel_tol=1e-12)
    assert t.meta["entry_rule"] == {"after_close": ["UCT breadth"], "entry": "next_close"}


def test_an_explicit_event_close_on_a_breadth_event_is_refused_with_the_reason(tw):
    _res, rec = refused_before_and_at_run(_plan(entry="event_close"), "n2", "entry_after_close")   # SO-1
    assert rec["status"] == "refused" and rec["code"] == "entry_after_close", rec
    assert "UCT breadth is published after the close" in rec["detail"] and "next session's close" in rec["detail"]


def test_an_explicit_next_close_is_the_same_as_the_default(tw):
    _n1, a = _run(_plan())
    _n2, b = _run(_plan(entry="next_close"))
    assert a["tables"]["n2"].rows == b["tables"]["n2"].rows


def test_a_price_event_keeps_the_event_day_close(tw):
    p = _plan(ev={"x": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"}},
              cond={"s": "x", "op": "lte", "v": -1})
    _norm, res = _run(p)
    assert _rec(res, "n2")["status"] == "ok", _rec(res, "n2")
    rows = res["tables"]["n2"].rows
    assert rows and all(r["entry"] == r["date"] for r in rows)
    assert "entry_rule" not in res["tables"]["n2"].meta


def test_a_breadth_event_measured_on_breadth_keeps_the_event_day_close(tw):
    p = _plan(op="forward", outcome=US50)
    p["nodes"][1]["args"]["kind"] = "change"
    _norm, res = _run(p)
    assert _rec(res, "n2")["status"] == "ok", _rec(res, "n2")
    rows = res["tables"]["n2"].rows
    assert rows and all(r["entry"] == r["date"] for r in rows)


def test_an_event_reading_breadth_and_price_together_is_known_after_the_close(tw):
    p = _plan(ev={"b": US50, "x": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"}},
              cond={"all": [DIP, {"s": "x", "op": "lt", "v": 5}]})
    _norm, res = _run(p)
    rows = res["tables"]["n2"].rows
    assert rows and all(r["entry"] == _next(r["date"]) for r in rows)


# ── event_study ──────────────────────────────────────────────────────────────────────────────────────────────

def test_event_study_on_a_breadth_event_enters_at_the_next_close(tw):
    _norm, res = _run(_plan(op="event_study"))
    rec = _rec(res, "n2")
    assert rec["status"] == "ok", rec
    assert rec["counts"]["entry_words"] == "the next session's close"
    for r in res["tables"]["n2"].rows:
        if r.get("entry"):
            assert r["entry"] == _next(r["date"])


def test_event_study_refuses_an_explicit_event_close_on_a_breadth_event(tw):
    _res, rec = refused_before_and_at_run(_plan(op="event_study", entry="event_close"), "n2", "entry_after_close")
    assert rec["status"] == "refused" and rec["code"] == "entry_after_close", rec


# ── the answer says so, without a new line ───────────────────────────────────────────────────────────────────

def test_the_session_line_states_the_next_close_entry(tw):
    norm, res = _run(_plan())
    al = _research(norm, res)["alignment"]
    line = next(x for x in al if x.startswith(present.ALIGN_SESSION))
    assert line == present.ALIGN_SESSION + present.ALIGN_AFTER_CLOSE.format(src="UCT breadth")
    assert len(line) <= present.STUDY_MAX_FACT_CHARS
    assert len(al) == len(present.alignment_lines(norm))


def test_no_after_close_sentence_for_a_price_event(tw):
    p = _plan(ev={"x": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"}},
              cond={"s": "x", "op": "lte", "v": -1})
    p["nodes"].append({"id": "n9", "op": "read", "in": {"s": US50}, "args": {}})
    norm, res = _run(p)
    al = _research(norm, res)["alignment"]
    assert present.ALIGN_SESSION in al and not any("published after the close" in x for x in al)


def test_the_sentence_is_stated_when_only_the_stats_are_shown(tw):
    p = _plan()
    p["nodes"].append({"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": f"close.{H}s"}})
    p["show"] = {"tables": ["$n3"], "summary": "stats.v1"}
    norm, res = _run(p)
    al = _research(norm, res)["alignment"]
    assert present.ALIGN_SESSION + present.ALIGN_AFTER_CLOSE.format(src="UCT breadth") in al


def test_the_sentence_is_stated_for_an_event_study_when_only_its_stats_are_shown(tw):
    p = _plan(op="event_study")
    p["nodes"].append({"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": f"ret.{H}s"}})
    p["show"] = {"tables": ["$n3"], "summary": "stats.v1"}
    norm, res = _run(p)
    assert _rec(res, "n2")["counts"]["entry_after_close"] == ["UCT breadth"]
    al = _research(norm, res)["alignment"]
    assert present.ALIGN_SESSION + present.ALIGN_AFTER_CLOSE.format(src="UCT breadth") in al


def test_only_a_step_that_ran_states_the_sentence(tw):
    # the sentence describes what a step DID: a record that did not finish ok never states it, whatever it carries
    norm, res = _run(_plan())
    for n in res["nodes"]:
        if n["id"] == "n2":
            n["status"] = "refused"
    al = _research(norm, res)["alignment"]
    assert not any("published after the close" in x for x in al)


def test_the_longest_session_line_fits_the_card():
    src = max((s.member_source_name for s in map(catalog.registry().get, catalog.registry().ids())), key=len)
    assert len(present.ALIGN_SESSION + present.ALIGN_AFTER_CLOSE.format(src=src)) <= present.STUDY_MAX_FACT_CHARS
