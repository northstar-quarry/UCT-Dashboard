"""Deterministic differentials, extended: the study's `find` + `event_study` / `forward` against the research engine
(market_intel.event_study.run, READ-ONLY) on MORE conditions than S3's one (`day_pct below -5`).

Same synthetic stores as S2b/S3 (tests.test_uct_agent_study_series `world`: an invented SPY path and invented breadth
sinusoids; no real market value). Covered: level above / below, cross_above / cross_below, episodes all, a breadth
condition with a price outcome, and the engine's `last` / `non_overlapping` / `entry` options on each. Every number
is asserted equal, never printed.
"""
from __future__ import annotations

import statistics

import pytest

from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study.ops import outcomes as OC

from tests.test_uct_agent_study_series import SPY_CLOSE, SPY_DAY, world  # noqa: F401  (the S2b fixture)

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

HORIZONS = [{"sessions": 5}, {"sessions": 21}, {"months": 1}, {"months": 3}]
OP_STUDY = {"below": "lt", "above": "gt", "cross_below": "cross_below", "cross_above": "cross_above"}
US_50 = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}
ENGINE_SERIES = {"price": {"kind": "technical", "symbol": "SPY", "indicator": "day_pct"},
                 "breadth": {"kind": "breadth", "universe": "us", "metric": "pct_above_50sma"}}
STUDY_SERIES = {"price": SPY_DAY, "breadth": US_50}

#: (name, series, engine op, threshold, extra options shared by both sides)
CASES = [
    ("price-above", "price", "above", 1.0, {"last": 25}),
    ("price-above-all", "price", "above", 1.0, {"episodes": "all", "last": 30}),
    ("price-cross-below", "price", "cross_below", -0.5, {"last": 20}),
    ("price-cross-above", "price", "cross_above", 0.5, {"last": 20, "entry": "next_close"}),
    ("price-cross-above-nonoverlap", "price", "cross_above", 0.5, {"last": 15, "non_overlapping": True}),
    ("price-below-all", "price", "below", -5, {"episodes": "all"}),
    ("breadth-below", "breadth", "below", 25, {}),
    ("breadth-cross-above", "breadth", "cross_above", 70, {"last": 20}),
    ("breadth-cross-below-next", "breadth", "cross_below", 30, {"entry": "next_close", "non_overlapping": True}),
]

FIND_KEYS = ("episodes",)                 # find's own arg; `last` goes to event_study (as the engine applies it) or,
                                          # for `forward` (which has no `last`), to find


def _engine(series, op, thr, extra):
    from api.services.market_intel import event_study
    if series == "breadth":
        # KNOWABILITY (2026-12-05): the study's DEFAULT entry for an event published after the close (UCT breadth) is the
        # next session's close; the engine is asked for it explicitly, so the study side pins the default
        extra = {"entry": "next_close", **extra}
    out = event_study.run({"condition": {"series": ENGINE_SERIES[series], "op": op, "threshold": thr},
                           "symbol": "SPY", "horizons": HORIZONS, "episodes": "first", **extra}, deadline_s=30)
    assert out["status"] == "ok", out.get("reason")
    return out


def _study(series, op, thr, extra, turn, outcome_op="event_study"):
    find_args = {"cond": {"s": "x", "op": OP_STUDY[op], "v": thr}, **{k: extra[k] for k in FIND_KEYS if k in extra}}
    out_args = {"horizons": HORIZONS, **{k: v for k, v in extra.items() if k not in FIND_KEYS}}
    if outcome_op == "forward" and "last" in out_args:
        find_args["last"] = out_args.pop("last")
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "find", "in": {"x": STUDY_SERIES[series]}, "args": find_args},
                              {"id": "n2", "op": outcome_op, "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": out_args}],
            "show": {"tables": ["$n2"]}}
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id=turn)
    assert all(n["status"] == "ok" for n in res["nodes"]), [(n["status"], n.get("code")) for n in res["nodes"]]
    return res


@pytest.mark.parametrize("name,series,op,thr,extra", CASES, ids=[c[0] for c in CASES])
def test_event_study_equals_the_engine(world, name, series, op, thr, extra):
    world.price_first = "2004-01-02"              # after the research era floor, so both read the same history
    eng = _engine(series, op, thr, extra)
    res = _study(series, op, thr, extra, f"t-dm-{name}")
    rows = res["tables"]["n2"].rows
    assert rows, "a differential over zero events proves nothing"
    assert [r["date"] for r in rows] == [e["event_date"] for e in eng["events"]]
    for r, e in zip(rows, eng["events"]):
        assert r["entry"] == e["entry_date"] and r["entry_close"] == pytest.approx(e["entry_close"])
        for h, x in zip(HORIZONS, e["returns"]):
            k = OC._code(h)
            assert r[f"outcome.{k}"] == x["outcome"]
            assert r[f"exit.{k}"] == x["exit_date"] or x["outcome"] == "incomplete"
            assert (r[f"ret.{k}"] is None) == (x["return"] is None)
            if x["return"] is not None:
                assert r[f"ret.{k}"] == pytest.approx(x["return"] * 100.0, abs=1e-9)
    c, ec = res["nodes"][1]["counts"], eng["counts"]
    assert (c["events_detected"], c["events_used"]) == (ec["events_detected"], ec["events_used"])
    for k in ("no_entry_price", "entry_after_price_history", "skipped_overlapping", "overlapping_events"):
        assert c[k] == ec[k], k
    meta = res["tables"]["n2"].meta
    for h, ph, eb, mh in zip(HORIZONS, eng["horizons"], eng["baseline"], meta["horizons"]):
        assert (mh["incomplete"], mh["missing"]) == (ph["incomplete"], ph["missing_price"])
        base = meta["baseline_values"][f"ret.{OC._code(h)}"]
        assert len(base) == eb["n"]
        if base:
            assert statistics.median(base) == pytest.approx(eb["median"] * 100.0, abs=1e-9)
    st = O.OPS["stats"].run({"t": res["tables"]["n2"]}, {"of": [f"ret.{OC._code(h)}" for h in HORIZONS]}, {})
    for row, ph in zip(st.table.rows, eng["horizons"]):
        assert row["n"] == ph["n"]
        if ph["n"]:
            assert row["hit"] == ph["positive"]
            assert row["median"] == pytest.approx(ph["median"] * 100.0, abs=1e-9)
            assert row["mean"] == pytest.approx(ph["mean"] * 100.0, abs=1e-9)
            assert row["best_date"] == ph["best"]["event_date"] and row["worst_date"] == ph["worst"]["event_date"]


FWD_CASES = [c for c in CASES if "entry" not in c[4] and "non_overlapping" not in c[4]]


@pytest.mark.parametrize("name,series,op,thr,extra", FWD_CASES, ids=[c[0] for c in FWD_CASES])
def test_forward_returns_equal_the_engine(world, name, series, op, thr, extra):
    """`forward` (its default entry: the event close, or the next close for a breadth event) gives the engine's
    per-event returns on every shared horizon."""
    world.price_first = "2004-01-02"
    eng = _engine(series, op, thr, extra)
    res = _study(series, op, thr, extra, f"t-fm-{name}", outcome_op="forward")
    rows = {r["date"]: r for r in res["tables"]["n2"].rows}
    assert eng["events"]
    for e in eng["events"]:
        for h, x in zip(HORIZONS, e["returns"]):
            got = rows[e["event_date"]][f"close.{OC._code(h)}"]
            assert (got is None) == (x["return"] is None), (e["event_date"], h)
            if got is not None:
                assert got == pytest.approx(x["return"] * 100.0, abs=1e-9)
