"""S3: outcome operators (backward, stats, event_study with per-event rows) on INVENTED fixtures.

* Correctness: GENERATED vectors against hand-computed answers on tiny synthetic series (closes 100, 101, ... on real
  NYSE sessions), including a horizon past the data end, missing sessions, ties, month-end clamps and empty inputs.
* Differential: the study's `forward` and `event_study` against market_intel.event_study.run on the same synthetic
  stores (S2b's world fixture), on shared horizons (sessions and months); event_study.py is used READ-ONLY here.
* D1 (the census covers ops/outcomes.py), D2 (a forged ref finds nothing), D3 (a `none` input taints every output),
  0 vendor / network calls, value-free logs.
* Mutants: each operator's key rules are mutated in a copy of the module's source; the vectors must catch each one.
No real market value appears here.
"""
from __future__ import annotations

import inspect
import math
import re
import socket
import statistics

import pytest

from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import policy, present
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.ops import outcomes as OC
from api.services.uct_agent.study.store import STORE

from tests.test_uct_agent_study_series import SPY_CLOSE, SPY_DAY, world  # noqa: F401  (the S2b fixture)

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

SRC_A = ("fixture", "public")
SRC_B = ("fixture", "private")


# ── tiny hand-computable fixtures ──────────────────────────────────────────────────────────────────────────────

def _sessions(first: str, last: str) -> list:
    return [d for d in T.calendar_through(last) if d >= first]


def _series(first="2024-01-02", last="2024-04-30", *, skip=(), source=SRC_A, value=None):
    """closes 100 + i on every NYSE session i (0-based) from `first`, except `skip` (a session missing from the store)."""
    cal = _sessions(first, last)
    rows = [{"date": d, "close": (value(i) if value else 100.0 + i)} for i, d in enumerate(cal) if d not in skip]
    return O.Table(type="series", columns=[{"key": "date", "type": "date"},
                                           {"key": "close", "type": "number", "unit": "usd", "source": source}],
                   rows=rows, sources=frozenset({source}),
                   meta={"datasets": {"price.daily": {"today": rows[-1]["date"], "first": rows[0]["date"],
                                                      "basis": "final", "behind": 0, "stale": False,
                                                      "today_et": rows[-1]["date"], "member_source": "UCT price history"}},
                         "member_sources": ["UCT price history"], "align": {"close": ("session", None)}, "notes": []})


def _stale_series(stop: str, today: str):
    """closes through `stop`, while the dataset's calendar ("today") runs to `today`: a store that stopped short."""
    t = _series(last=today)
    t.rows = [r for r in t.rows if r["date"] <= stop]
    return t


def _events(dates, *, source=SRC_A, first="2024-01-02", last="2024-04-30", extra=None):
    rows = [{"date": d, "run_len": 1, **((extra or {}).get(d, {}))} for d in dates]
    return O.Table(type="events", columns=[{"key": "date", "type": "date"}, {"key": "run_len", "type": "count", "source": source},
                                           {"key": "x", "type": "number", "source": source}],
                   rows=rows, ordered=True, sources=frozenset({source}),
                   meta={"datasets": {"cond": {"today": last, "first": first, "basis": "final", "behind": 0,
                                               "stale": False, "today_et": last, "member_source": "UCT breadth"}},
                         "member_sources": ["UCT breadth"], "notes": []})


CAL = _sessions("2024-01-02", "2024-04-30")
I = {d: i for i, d in enumerate(CAL)}


def _ret(a: str, b: str) -> float:
    """hand: close(b) / close(a) - 1, in percent, with close = 100 + session index."""
    return ((100.0 + I[b]) / (100.0 + I[a]) - 1.0) * 100.0


def _op(name, inputs, args, mod=None):
    spec = O.OPS[name]
    why = spec.check_args(args)
    assert why is None, why
    run = getattr(mod, {"backward": "_backward", "stats": "_stats", "event_study": "_event_study"}[name]) if mod \
        else spec.run
    return run(inputs, args, {})


def _t(rows, cols, *, sources=frozenset({SRC_A})):
    return O.Table(type="table", columns=cols, rows=rows, sources=sources, meta={})


NUMCOL = [{"key": "date", "type": "date"}, {"key": "r", "type": "percent", "source": SRC_A}]


# ── stats ──────────────────────────────────────────────────────────────────────────────────────────────────────

STATS_VECTORS = [
    # (values with dates, args, expected subset of the first row)
    ([("2024-01-02", -2.0), ("2024-01-03", 1.0), ("2024-01-04", 1.0), ("2024-01-05", 3.0), ("2024-01-08", None),
      ("2024-01-09", 5.0)], {"of": "r"},
     {"n": 5, "mean": 1.6, "median": 1.0, "min": -2.0, "max": 5.0, "q10": -0.8, "q90": 4.2, "hit": 4,
      "hit_rate": 80.0, "hit_low": 37.6, "hit_high": 96.4, "stdev": math.sqrt(6.8), "best_date": "2024-01-09",
      "worst_date": "2024-01-02", "unknown": 1, "small_sample": True}),
    # ties: the LATER date is best, the EARLIER worst; an even count's median is the midpoint
    ([("2024-01-02", 1.0), ("2024-01-03", 1.0), ("2024-01-04", 0.0), ("2024-01-05", 0.0)],
     {"of": "r", "quantiles": [0.25, 0.5, 0.75]},
     {"n": 4, "median": 0.5, "q25": 0.0, "q50": 0.5, "q75": 1.0, "best_date": "2024-01-03",
      "worst_date": "2024-01-04", "hit": 2}),
    # the threshold itself: exactly 0 is not "above 0" but is "at or above 0"
    ([("2024-01-02", 0.0), ("2024-01-03", 2.0)], {"of": "r", "hit": {"op": "gt", "v": 0}}, {"hit": 1, "hit_rate": 50.0}),
    ([("2024-01-02", 0.0), ("2024-01-03", 2.0)], {"of": "r", "hit": {"op": "gte", "v": 0}}, {"hit": 2, "hit_rate": 100.0}),
    # a value at a threshold in floating point (95 / 100 - 1) still counts (S2b's 8-decimal rule)
    ([("2024-01-02", (95.0 / 100.0 - 1.0) * 100.0)], {"of": "r", "hit": {"op": "lte", "v": -5}}, {"hit": 1}),
    # one value: no stdev; a single-row interval
    ([("2024-01-02", 4.0)], {"of": "r"}, {"n": 1, "stdev": None, "q10": 4.0, "q90": 4.0, "median": 4.0}),
    # every value unknown: n 0, no figure is invented
    ([("2024-01-02", None), ("2024-01-03", float("nan"))], {"of": "r"},
     {"n": 0, "mean": None, "median": None, "min": None, "hit_rate": None, "hit_low": None, "unknown": 2}),
]


def _check_stats(mod=None):
    for vals, args, want in STATS_VECTORS:
        t = _t([{"date": d, "r": v} for d, v in vals], NUMCOL)
        res = _op("stats", {"t": t}, args, mod)
        row = res.table.rows[0]
        for k, v in want.items():
            if isinstance(v, float):
                assert row[k] == pytest.approx(v, abs=1e-9), (vals, k, row[k], v)
            else:
                assert row[k] == v, (vals, k, row[k], v)


def test_stats_vectors_match_hand_computed_answers():
    _check_stats()


def test_stats_counts_for_the_member_and_no_invented_numbers():
    t = _t([{"date": f"2024-01-{d:02d}", "r": v} for d, v in [(2, 1.0), (3, -1.0), (4, None)]], NUMCOL)
    c = _op("stats", {"t": t}, {"of": "r"}).counts
    assert c["n"] == 2 and c["hit"] == 1 and c["median"] == "+0.00%" and c["hit_words"] == "above 0"
    assert "1 row(s) have no value" in c["unknown_note"] and "small_sample_note" in c
    empty = _op("stats", {"t": _t([{"date": "2024-01-02", "r": None}], NUMCOL)}, {"of": "r"}).counts
    assert empty["n"] == 0 and "median" not in empty and "hit_ci" not in empty


def test_stats_refuses_what_it_cannot_summarise():
    t = _t([{"date": "2024-01-02", "r": 1.0, "name": "x"}], NUMCOL + [{"key": "name", "type": "text"}])
    for args, code in [({"of": "nope"}, "unknown_column"), ({"of": "name"}, "not_numeric")]:
        with pytest.raises(O.OpRefused) as e:
            O.OPS["stats"].run({"t": t}, args, {})
        assert e.value.code == code
    big = _t([{"date": "2024-01-02", "r": 1.0}] * (OC.MAX_IN_ROWS + 1), NUMCOL)
    with pytest.raises(O.OpRefused) as e:
        O.OPS["stats"].run({"t": big}, {"of": "r"}, {})
    assert e.value.code == "too_many_rows"
    bad = [{}, {"of": []}, {"of": ["a"] * 2}, {"of": [f"c{i}" for i in range(7)]}, {"of": "r", "quantiles": [0.105]},
           {"of": "r", "quantiles": [0, 0.5]}, {"of": "r", "quantiles": [0.1] * 2}, {"of": "r", "hit": {"op": "eq", "v": 0}},
           {"of": "r", "baseline": 1}, {"of": "r", "extra": 1}]
    assert all(O.OPS["stats"].check_args(a) for a in bad)


# ── backward ───────────────────────────────────────────────────────────────────────────────────────────────────

def _back_vectors():
    out = []
    d = "2024-03-28"
    out.append((d, {"sessions": 5}, _ret(CAL[I[d] - 5], d)))
    out.append((d, {"days": 30}, _ret("2024-02-27", d)))           # 02-27 is on or before 02-27 (a session)
    out.append((d, {"months": 1}, _ret("2024-02-28", d)))
    out.append(("2024-04-01", {"days": 1}, _ret("2024-03-28", "2024-04-01")))   # 03-31 -> on or before: 03-28
    out.append(("2024-03-29" if "2024-03-29" in I else "2024-04-01", {"months": 1},
                _ret("2024-02-29" if "2024-03-29" in I else "2024-03-01", "2024-04-01")))
    out.append(("2024-01-05", {"sessions": 5}, None))               # before the history: counted
    out.append(("2024-01-31", {"months": 1}, None))                 # 12-31 is before the history
    out.append(("2024-04-30", {"months": 2}, _ret("2024-02-29", "2024-04-30")))  # 02-30 -> 02-29 (clamp, leap)
    return out


def _check_backward(mod=None):
    s = _series()
    for d, h, want in _back_vectors():
        res = _op("backward", {"s": s, "at": _events([d])}, {"horizons": [h]}, mod)
        got = res.table.rows[0][f"close.back_{OC._code(h)}"]
        if want is None:
            assert got is None and "before_history_note" in res.counts, (d, h)
        else:
            assert got == pytest.approx(want, abs=1e-9), (d, h, got, want)
    # a missing session (the start or the event) is missing, counted, never snapped
    gap = _series(skip={"2024-03-21"})
    res = _op("backward", {"s": gap, "at": _events(["2024-03-28", "2024-03-21"])}, {"horizons": [{"sessions": 5}]}, mod)
    assert [r["close.back_5s"] for r in res.table.rows] == [None, None]
    assert res.counts["n"] == 0 and "2 have no value" in res.counts["missing_note"]
    # change, not return
    res = _op("backward", {"s": s, "at": _events(["2024-03-28"])}, {"horizons": [{"sessions": 5}], "kind": "change"}, mod)
    assert res.table.rows[0]["close.back_5s"] == pytest.approx(5.0)
    # an event after the series' last session is counted, not measured
    res = _op("backward", {"s": _series(last="2024-03-28"), "at": _events(["2024-04-01"])}, {"horizons": [{"sessions": 1}]}, mod)
    assert res.table.rows[0]["close.back_1s"] is None and "after_note" in res.counts


def test_backward_vectors_match_hand_computed_answers():
    _check_backward()


def test_backward_args_are_bounded():
    bad = [{}, {"horizons": []}, {"horizons": [{"sessions": 0}]}, {"horizons": [{"months": 25}]},
           {"horizons": [{"weeks": 2}]}, {"horizons": [{"sessions": 5}, {"sessions": 5}]},
           {"horizons": [{"sessions": 1}] * 7}, {"horizons": [{"sessions": 1}], "kind": "level"},
           {"horizons": [{"sessions": 1}], "entry": "next_close"}]
    assert all(O.OPS["backward"].check_args(a) for a in bad)


# ── event_study (per-event rows) ───────────────────────────────────────────────────────────────────────────────

def _check_event_study(mod=None):
    s = _series()
    ev = _events(["2024-01-03", "2024-01-04", "2024-03-28", "2024-04-26", "2024-04-29"])
    res = _op("event_study", {"s": s, "at": ev}, {"horizons": [{"sessions": 2}, {"months": 1}]}, mod)
    rows = {r["date"]: r for r in res.table.rows}
    assert list(rows) == ["2024-01-03", "2024-01-04", "2024-03-28", "2024-04-26", "2024-04-29"]
    r = rows["2024-03-28"]
    assert r["entry"] == "2024-03-28" and r["entry_close"] == 100.0 + I["2024-03-28"]
    assert r["exit.2s"] == CAL[I["2024-03-28"] + 2] and r["outcome.2s"] == "ok"
    assert r["ret.2s"] == pytest.approx(_ret("2024-03-28", CAL[I["2024-03-28"] + 2]))
    assert r["exit.1m"] == "2024-04-29" and r["ret.1m"] == pytest.approx(_ret("2024-03-28", "2024-04-29"))
    # a horizon past the data end: incomplete, excluded, counted
    assert rows["2024-04-29"]["outcome.2s"] == "incomplete" and rows["2024-04-29"]["ret.2s"] is None
    assert rows["2024-04-26"]["outcome.1m"] == "incomplete"
    assert res.counts["n"] == 4 and "1 too recent" in res.counts["incomplete_note"]
    assert res.counts["events_used"] == 5 and res.counts["overlapping_events"] == 3
    # baseline: every session in the span where both are known, same horizon
    base = res.table.meta["baseline_values"]["ret.2s"]
    assert len(base) == len(CAL) - 2
    assert base[0] == pytest.approx(_ret(CAL[0], CAL[2]))
    # next_close entry
    nx = _op("event_study", {"s": s, "at": _events(["2024-03-28"])}, {"horizons": [{"sessions": 1}], "entry": "next_close"}, mod)
    assert nx.table.rows[0]["entry"] == "2024-04-01"
    assert nx.table.rows[0]["ret.1s"] == pytest.approx(_ret("2024-04-01", "2024-04-02"))
    # non-overlapping: an event inside the previous kept event's longest window is skipped and counted
    no = _op("event_study", {"s": s, "at": _events(["2024-03-01", "2024-03-05", "2024-03-15"])},
             {"horizons": [{"sessions": 5}], "non_overlapping": True}, mod)
    assert [r["date"] for r in no.table.rows] == ["2024-03-01", "2024-03-15"] and no.counts["skipped_overlapping"] == 1
    # the boundary: an entry ON the previous window's exit session overlaps (event_study: e <= open_until)
    edge = _op("event_study", {"s": s, "at": _events(["2024-03-01", CAL[I["2024-03-01"] + 5]])},
               {"horizons": [{"sessions": 5}], "non_overlapping": True}, mod)
    assert len(edge.table.rows) == 1
    # last: the most recent N USED events, by date only
    la = _op("event_study", {"s": s, "at": _events(["2024-02-01", "2024-03-01", "2024-04-01"])},
             {"horizons": [{"sessions": 1}], "last": 2}, mod)
    assert [r["date"] for r in la.table.rows] == ["2024-03-01", "2024-04-01"] and "1 earlier" in la.counts["last_note"]
    # a missing EXIT close is missing (never snapped); a missing ENTRY close is excluded and counted
    gap = _series(skip={"2024-04-01", "2024-03-15"})
    g = _op("event_study", {"s": gap, "at": _events(["2024-03-28", "2024-03-15"])}, {"horizons": [{"sessions": 1}]}, mod)
    assert [r["date"] for r in g.table.rows] == ["2024-03-28"]
    assert g.table.rows[0]["outcome.1s"] == "missing" and g.table.rows[0]["exit.1s"] == "2024-04-01"
    assert g.counts["no_entry_price"] == 1 and "excluded_note" in g.counts and "missing_note" in g.counts
    # an event before the price history, or after it
    late = _op("event_study", {"s": _series(first="2024-02-01"), "at": _events(["2024-01-10", "2024-05-01"])},
               {"horizons": [{"sessions": 1}]}, mod)
    # (2026-12-03: a date before the price history is `before_history`, no longer folded into `no_entry_price`)
    assert late.table.rows == [] and late.counts["before_history"] == 1 and late.counts["no_entry_price"] == 0
    assert late.counts["entry_after_price_history"] == 1
    # a STALE store (AUDIT S3): the price stops 5 sessions before its calendar ends; a window ending in that gap is
    # INCOMPLETE (counted, "too recent to measure"), never MISSING, and so is its baseline
    stale = _stale_series(stop="2024-04-23", today="2024-04-30")
    st = _op("event_study", {"s": stale, "at": _events(["2024-04-19", "2024-04-26"])}, {"horizons": [{"sessions": 3}]}, mod)
    assert [(r["date"], r["outcome.3s"], r["ret.3s"]) for r in st.table.rows] == [("2024-04-19", "incomplete", None)]
    assert st.counts["entry_after_price_history"] == 1 and "missing_note" not in st.counts
    assert st.counts["incomplete_note"] == "1 too recent to measure over 3 sessions"
    assert st.table.meta["horizons"][0] == {"key": "ret.3s", "label": "3 sessions", "incomplete": 1, "missing": 0}
    assert len(st.table.meta["baseline_values"]["ret.3s"]) == len(_sessions("2024-01-02", "2024-04-23")) - 3
    # the condition's own columns are carried to the member's rows
    carry = _op("event_study", {"s": s, "at": _events(["2024-03-28"], extra={"2024-03-28": {"x": 7.5}})},
                {"horizons": [{"sessions": 1}]}, mod)
    assert carry.table.rows[0]["x"] == 7.5 and carry.table.rows[0]["run_len"] == 1


def test_event_study_per_event_rows_match_hand_computed_answers():
    _check_event_study()


def test_event_study_baseline_feeds_stats_with_the_same_definitions():
    s = _series()
    res = O.OPS["event_study"].run({"s": s, "at": _events(["2024-03-01", "2024-03-28"])},
                                   {"horizons": [{"sessions": 2}]}, {})
    st = O.OPS["stats"].run({"t": res.table}, {"of": "ret.2s", "baseline": True}, {})
    groups = {r["group"]: r for r in st.table.rows}
    assert set(groups) == {"events", "baseline"} and groups["events"]["n"] == 2
    base = res.table.meta["baseline_values"]["ret.2s"]
    assert groups["baseline"]["n"] == len(base) and groups["baseline"]["median"] == pytest.approx(statistics.median(base))
    assert "baseline_median" in st.counts and "baseline_values" not in st.table.meta
    plain = O.OPS["stats"].run({"t": _t([{"date": "2024-01-02", "r": 1.0}], NUMCOL)}, {"of": "r", "baseline": True}, {})
    assert "carries no baseline" in plain.counts["baseline_note"]


def test_event_study_refuses_more_than_one_outcome_field_and_bad_args():
    s = _series()
    two = O.Table(type="series", columns=s.columns + [{"key": "open", "type": "number"}],
                  rows=[dict(r, open=r["close"]) for r in s.rows], sources=s.sources, meta=s.meta)
    with pytest.raises(O.OpRefused) as e:
        O.OPS["event_study"].run({"s": two, "at": _events(["2024-03-28"])}, {"horizons": [{"sessions": 1}]}, {})
    assert e.value.code == "one_outcome"
    bad = [{}, {"horizons": [{"sessions": 1}], "entry": "open"}, {"horizons": [{"sessions": 1}], "last": 61},
           {"horizons": [{"sessions": 1}], "last": True}, {"horizons": [{"sessions": 1}], "non_overlapping": "yes"},
           {"horizons": [{"sessions": 1}], "episodes": "all"}]
    assert all(O.OPS["event_study"].check_args(a) for a in bad)


# ── differential: forward and event_study against market_intel.event_study (read-only) ─────────────────────

HORIZONS = [{"sessions": 5}, {"sessions": 21}, {"months": 1}, {"months": 3}]


def _engine(world, **req):
    from api.services.market_intel import event_study
    out = event_study.run({"condition": {"series": {"kind": "technical", "symbol": "SPY", "indicator": "day_pct"},
                                         "op": "below", "threshold": -5}, "symbol": "SPY", "horizons": HORIZONS,
                           "episodes": "first", **req}, deadline_s=30)
    assert out["status"] == "ok", out
    return out


def _study(nodes, turn):
    plan = {"v": 1, "nodes": nodes, "show": {"tables": [f"$n{len(nodes)}"]}}
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id=turn)
    assert all(n["status"] == "ok" for n in res["nodes"]), res["nodes"]
    return norm, res


FIND = {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lt", "v": -5}}}


@pytest.mark.parametrize("extra", [{}, {"entry": "next_close"}, {"non_overlapping": True}, {"last": 5},
                                   {"entry": "next_close", "non_overlapping": True, "last": 3}])
def test_event_study_equals_the_engine_on_shared_horizons(world, extra):
    world.price_first = "2004-01-02"              # after the research era floor, so both read the same history
    eng = _engine(world, **extra)
    _n, res = _study([FIND, {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"},
                             "args": {"horizons": HORIZONS, **extra}}], f"t-diff-{len(extra)}")
    rows = res["tables"]["n2"].rows
    assert [r["date"] for r in rows] == [e["event_date"] for e in eng["events"]]
    for r, e in zip(rows, eng["events"]):
        assert r["entry"] == e["entry_date"] and r["entry_close"] == pytest.approx(e["entry_close"])
        for h, x in zip(HORIZONS, e["returns"]):
            k = OC._code(h)
            assert r[f"outcome.{k}"] == x["outcome"] and (r[f"exit.{k}"] == x["exit_date"] or x["outcome"] == "incomplete")
            assert (r[f"ret.{k}"] is None) == (x["return"] is None)
            if x["return"] is not None:
                assert r[f"ret.{k}"] == pytest.approx(x["return"] * 100.0, abs=1e-9)
    c = res["nodes"][1]["counts"]
    ec = eng["counts"]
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
    # stats over the per-event rows equals the engine's per-horizon figures
    st = O.OPS["stats"].run({"t": res["tables"]["n2"]}, {"of": [f"ret.{OC._code(h)}" for h in HORIZONS]}, {})
    for row, ph in zip(st.table.rows, eng["horizons"]):
        assert row["n"] == ph["n"]
        if ph["n"]:
            assert row["hit"] == ph["positive"]
            assert row["median"] == pytest.approx(ph["median"] * 100.0, abs=1e-9)
            assert row["mean"] == pytest.approx(ph["mean"] * 100.0, abs=1e-9)
            assert row["best_date"] == ph["best"]["event_date"] and row["worst_date"] == ph["worst"]["event_date"]


def test_s2b_forward_equals_the_engine_on_shared_horizons_including_months(world):
    world.price_first = "2004-01-02"
    eng = _engine(world)
    _n, res = _study([FIND, {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"},
                             "args": {"horizons": HORIZONS}}], "t-fwd-diff")
    rows = {r["date"]: r for r in res["tables"]["n2"].rows}
    for e in eng["events"]:
        for h, x in zip(HORIZONS, e["returns"]):
            got = rows[e["event_date"]][f"close.{OC._code(h)}"]
            assert (got is None) == (x["return"] is None), (e["event_date"], h)
            if got is not None:
                assert got == pytest.approx(x["return"] * 100.0, abs=1e-9)


def test_example_one_with_event_study_and_stats_end_to_end(world):
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY},
         "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "episodes": "first", "cooldown": "10S"}},
        {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"},
         "args": {"horizons": [{"months": 1}, {"sessions": 5}], "last": 5}},
        {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": ["ret.1m", "ret.5s"], "baseline": True}},
        {"id": "n4", "op": "backward", "in": {"s": SPY_CLOSE, "at": "$n2"}, "args": {"horizons": [{"months": 1}]}}],
        "show": {"tables": ["$n2", "$n3"], "summary": "event_study.v1"}}
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id="t-es1")
    assert [n["status"] for n in res["nodes"]] == ["ok"] * 4, res["nodes"]
    assert res["provider_calls"] == 0
    ans = present.for_member(res, norm, res["tables"])["answer"]
    text = "\n".join(ans["text"])
    assert "5 qualifying days are studied, entering at the event day's close" in text
    assert "1 month later, the price was higher" in text and "Over every session in the same span" in text
    assert not re.search(r"\{|\}", text) and ans["text"][-1].endswith("Descriptive, not predictive.")
    assert ans["tables"][0]["type"] == "events" and ans["tables"][0]["page"]["of"] == 5
    assert {"date", "entry", "exit.1m", "outcome.1m", "ret.1m"} <= {c["key"] for c in ans["tables"][0]["columns"]}
    assert [r["group"] for r in res["tables"]["n3"].rows] == ["events", "baseline", "events", "baseline"]
    # stats.v1 and backward_then_forward.v1 render with no gap
    for tid in ("stats.v1",):
        assert not re.search(r"\{|\}", "\n".join(present.summary(tid, res["nodes"], res["tables"])))


def test_templates_are_draft_and_every_new_placeholder_is_a_count_the_operator_sets():
    tm = present.templates()
    import json
    assert json.loads(present.TEMPLATES_PATH.read_text(encoding="utf-8"))["status"] == "draft-unsigned"
    known = {"event_study": {"events_used", "entry_words", "horizon", "positive", "n", "hit_ci", "median", "mean",
                             "baseline_positive_rate", "baseline_median", "incomplete_note", "missing_note",
                             "excluded_note", "overlap_note", "last_note", "small_sample_note"},
             "stats": {"of", "n", "median", "mean", "min", "max", "hit", "hit_words", "hit_ci", "baseline_median",
                       "baseline_hit_rate", "baseline_note", "unknown_note", "small_sample_note"},
             "backward": {"horizon", "positive", "n", "median", "before_history_note", "missing_note", "small_sample_note"}}
    src = inspect.getsource(OC)
    for tid in ("event_study.v1", "stats.v1", "backward_then_forward.v1"):
        for line in tm[tid]["lines"]:
            assert not re.search(r"\d", re.sub(r"\{[a-z_.0-9]+\}", "", line)), line    # no literal number
            for op, name in re.findall(r"\{([a-z_]+)(?:\.[1-9])?\.([a-z_]+)\}", line):
                if op in known:
                    assert name in known[op], (tid, name)
                    assert f'"{name}"' in src or f"{name}=" in src, name


# ── D1 / D2 / D3, vendor calls, logs ───────────────────────────────────────────────────────────────────────────

def test_d1_the_census_covers_the_outcome_operators():
    from tests.test_uct_agent_study_catalog import _census, _study_files
    files = _study_files()
    assert any(p.name == "outcomes.py" for p in files)
    p = next(p for p in files if p.name == "outcomes.py")
    assert _census(p, p.read_text(encoding="utf-8")) == []
    mutant = p.read_text(encoding="utf-8").replace("import math\n", "import math\nfrom api.services.uct_agent.turn import LOCAL_RESULT_NOTE\n", 1)
    assert _census(p, mutant)


def test_d2_another_user_cannot_read_an_event_study_handle(world):
    _n, res = _study([FIND, {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"},
                             "args": {"horizons": [{"sessions": 5}]}}], "t-d2")
    ref = res["nodes"][1]["handle"]["ref"]
    assert STORE.get(7, ref) is not None
    assert STORE.get(8, ref) is None and STORE.describe(8, ref) is None
    assert STORE.get(8, ref.replace("t-d2", "t-d2x")) is None
    assert STORE.describe(7, ref, for_model=True) == {"type": "events"}


def test_d3_a_none_input_taints_every_outcome(monkeypatch):
    monkeypatch.setitem(policy.AI_USE, SRC_A, "values")
    s_pub, s_priv = _series(), _series(source=SRC_B)
    ev_pub, ev_priv = _events(["2024-03-28"]), _events(["2024-03-28"], source=SRC_B)
    # all public: the level can rise (the switch works through these operators)
    es = O.OPS["event_study"].run({"s": s_pub, "at": ev_pub}, {"horizons": [{"sessions": 1}]}, {}).table
    assert X.model_level(es) == "values"
    assert X.model_level(O.OPS["stats"].run({"t": es}, {"of": "ret.1s"}, {}).table) == "values"
    assert X.model_level(O.OPS["backward"].run({"s": s_pub, "at": ev_pub}, {"horizons": [{"sessions": 1}]}, {}).table) == "values"
    # a `none` condition (the events) or a `none` price taints the result, though its shown columns are public
    for s, ev in ((s_pub, ev_priv), (s_priv, ev_pub)):
        es = O.OPS["event_study"].run({"s": s, "at": ev}, {"horizons": [{"sessions": 1}]}, {}).table
        assert X.model_level(es) == "none"
        assert X.model_level(O.OPS["stats"].run({"t": es}, {"of": "ret.1s"}, {}).table) == "none"
        bw = O.OPS["backward"].run({"s": s, "at": ev}, {"horizons": [{"sessions": 1}]}, {}).table
        assert X.model_level(bw) == "none"
    # stats of a `none` column from an otherwise public table is `none`
    mixed = _t([{"date": "2024-01-02", "r": 1.0, "secret": 2.0}],
               NUMCOL + [{"key": "secret", "type": "number", "source": SRC_B}], sources=frozenset({SRC_A}))
    assert X.model_level(O.OPS["stats"].run({"t": mixed}, {"of": "r"}, {}).table) == "values"
    assert X.model_level(O.OPS["stats"].run({"t": mixed}, {"of": "secret"}, {}).table) == "none"


def test_zero_vendor_or_network_calls_and_value_free_logs(world, monkeypatch, caplog):
    attempts = []
    monkeypatch.setattr(socket.socket, "connect", lambda *a, **k: attempts.append(1))
    monkeypatch.setattr(socket, "create_connection", lambda *a, **k: attempts.append(1))
    import logging
    caplog.set_level(logging.DEBUG)
    _n, res = _study([FIND, {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"},
                             "args": {"horizons": [{"months": 1}]}},
                      {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "ret.1m", "baseline": True}},
                      {"id": "n4", "op": "backward", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"sessions": 5}]}}],
                     "t-net")
    assert attempts == [] and res["provider_calls"] == 0
    for rec in caplog.records:
        if rec.name.startswith("uct_agent.study"):
            msg = rec.getMessage()
            assert re.fullmatch(r"uct_agent\.study op=[a-z_.]+ status=[a-z]+ ms=\d+", msg), msg


def test_deterministic_rows_and_digest(world):
    nodes = [FIND, {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"},
                    "args": {"horizons": [{"months": 3}, {"sessions": 21}]}},
             {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": ["ret.3m", "ret.21s"], "baseline": True}}]
    a = _study(nodes, "t-det-a")[1]
    b = _study(nodes, "t-det-b")[1]
    assert [n["handle"]["digest"] for n in a["nodes"]] == [n["handle"]["digest"] for n in b["nodes"]]


def test_an_empty_event_set_refuses_its_dependents_with_cause_empty(world):
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lt", "v": -50}}},
        {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"sessions": 5}]}},
        {"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "ret.5s"}},
        {"id": "n4", "op": "backward", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"sessions": 5}]}}],
        "show": {"tables": ["$n2"], "summary": "event_study.v1"}}
    norm, why = P.validate(plan)
    assert why is None
    res = X.run(norm, user_id=7, turn_id="t-empty")
    assert [(n["status"], n.get("code")) for n in res["nodes"]] == [
        ("ok", None), ("refused", "empty"), ("refused", "dependency"), ("refused", "empty")]
    text = present.for_member(res, norm, res["tables"])["answer"]["text"]
    assert text == ["Price return (split-adjusted, not dividend-adjusted). Descriptive, not predictive."]


def test_validator_types_and_hidden_columns(world):
    base = [FIND, {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"days": 5}]}}]
    # event_study takes events only (not a forward table); stats takes a table / events / series
    bad = {"v": 1, "nodes": base + [{"id": "n3", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n2"},
                                     "args": {"horizons": [{"sessions": 1}]}}], "show": {"tables": ["$n3"]}}
    assert P.validate(bad)[1]["code"] == "type_mismatch"
    ok = {"v": 1, "nodes": base + [{"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "close.5d"}}],
          "show": {"tables": ["$n3"]}}
    assert P.validate(ok)[1] is None
    rs = {"v": 1, "nodes": base + [{"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "rs_rank"}}],
          "show": {"tables": ["$n3"]}}
    assert P.validate(rs)[1]["code"] in ("hidden_field", "rs_pending")


# ── mutants: each operator's rules, mutated in a copy of the module, must be caught ─────────────────────────────

MUTANTS = [
    ("stats: no interpolation between order statistics", "lo] + (h - lo) * (", "lo] + 0 * (", _check_stats),
    ("stats: gt counts the threshold", '"gt": v > thr', '"gt": v >= thr', _check_stats),
    ("stats: population stdev", "statistics.stdev(vals)", "statistics.pstdev(vals)", _check_stats),
    ("stats: ties pick the earlier best", 'out["best_date"] = max(dated)[1]',
     'out["best_date"] = max(dated, key=lambda x: x[0])[1]', _check_stats),
    ("stats: unknown cells not counted", "unknown[k] = len(t.rows) - len(pairs)", "unknown[k] = 0", _check_stats),
    ("backward: off by one session", "j = idx[d] - v\n", "j = idx[d] - v + 1\n", _check_backward),
    ("backward: months go forward", "sc.add_months(date.fromisoformat(d), -v)", "sc.add_months(date.fromisoformat(d), v)",
     _check_backward),
    ("backward: start snaps forward", "return T.on_or_before(cal, target.isoformat())",
     "return T.first_on_or_after(cal, target.isoformat())", _check_backward),
    ("backward: before-history not counted", "before += first_cell", "pass", _check_backward),
    ("backward: a missing start is snapped", "val = _measure(kind, known[f].get(st), known[f].get(d))",
     "val = _measure(kind, known[f].get(st) or known[f].get(cal[max(0, idx[st] - 1)]), known[f].get(d))", _check_backward),
    ("event_study: incomplete called missing", 'return "incomplete", None, None', 'return "missing", None, None',
     _check_event_study),
    ("event_study: AUDIT S3 stale store (exit past the last stored close)", "if ex is None or ex > p_last:",
     "if ex is None:", _check_event_study),
    ("event_study: overlap boundary", "if open_until is not None and e <= open_until:",
     "if open_until is not None and e < open_until:", _check_event_study),
    ("event_study: last keeps the first", 'used = used[-a["last"]:]', 'used = used[: a["last"]]', _check_event_study),
    ("event_study: baseline ignores the span start", "span = [d for d in cal if ws <= d <= we]",
     "span = [d for d in cal if d <= we and d != cal[0]]", _check_event_study),
    ("event_study: next close skips a session", "j = idx[d] + 1\n", "j = idx[d] + 2\n", _check_event_study),
    ("event_study: missing entry kept", 'if price.get(e) is None or price[e] <= 0:\n            excluded["no_entry_price"] += 1\n            continue\n        window_end',
     'if False:\n            continue\n        window_end', _check_event_study),
]


def _mutant_module(src: str):
    body = src[: src.index("register_op(OpSpec(")]              # no registration: the mutant runs unregistered
    ns: dict = {"__name__": "outcomes_mutant"}
    exec(compile(body, "outcomes_mutant.py", "exec"), ns)  # noqa: S102 — a test mutant of our own module
    return type("M", (), {k: staticmethod(v) if callable(v) else v for k, v in ns.items() if k.startswith("_")})


@pytest.mark.parametrize("name,old,new,check", MUTANTS, ids=[m[0] for m in MUTANTS])
def test_each_mutant_is_caught(name, old, new, check):
    src = inspect.getsource(OC)
    assert src.count(old) == 1, name
    check(_mutant_module(src))                                  # the unmutated copy passes
    with pytest.raises((AssertionError, TypeError, KeyError, ValueError)):
        check(_mutant_module(src.replace(old, new)))


def test_ops_doc_lists_the_registered_outcome_operators():
    assert {"backward", "stats", "event_study"} <= set(O.OPS)
    assert O.OPS["event_study"].out_type == "events" and O.OPS["stats"].out_type == "table"


def test_the_store_byte_cap_counts_the_baseline_values_in_meta():
    from api.services.uct_agent.study.store import ResultStore
    s = _series()
    es = O.OPS["event_study"].run({"s": s, "at": _events(["2024-03-28"])}, {"horizons": [{"sessions": 1}]}, {}).table
    rows_only = len(__import__("json").dumps(es.rows, separators=(",", ":"), default=str))
    small = ResultStore(max_bytes=rows_only + 200)              # the rows fit; rows plus the baseline do not
    assert small.put(7, "t", "n1", es) is None
    no_base = O.OPS["event_study"].run({"s": s, "at": _events(["2024-03-28"])},
                                       {"horizons": [{"sessions": 1}], "baseline": False}, {}).table
    big = ResultStore(max_bytes=10 ** 7)
    assert big.put(7, "t", "a", no_base)
    before = big.nbytes()
    assert big.put(7, "t", "b", es)
    base_bytes = len(__import__("json").dumps(es.meta["baseline_values"], separators=(",", ":")))
    assert big.nbytes() - before >= rows_only + base_bytes                # the baseline's bytes are on the meter


def test_lineage_find_run_len_carries_the_condition_source(world, monkeypatch):
    """AUDIT S3: find's run_len inherits its condition's source, so a public find -> event_study can rise above none,
    and a `none` condition still taints it."""
    _n, res = _study([FIND, {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"},
                             "args": {"horizons": [{"sessions": 5}]}}], "t-lin-a")
    run_len = res["tables"]["n1"].column("run_len")
    assert tuple(run_len["source"]) == ("massive", "bars")
    assert all(n["handle"]["level"] == "none" for n in res["nodes"])            # beta: every source none
    monkeypatch.setitem(policy.AI_USE, ("massive", "bars"), "values")
    assert X.model_level(res["tables"]["n1"]) == "values"
    assert X.model_level(res["tables"]["n2"]) == "values"
    # a breadth condition (still none) on a public price: run_len takes the most restrictive source, and taints
    br = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}
    _n, res2 = _study([{"id": "n1", "op": "find", "in": {"x": br, "y": SPY_DAY},
                        "args": {"cond": {"all": [{"s": "x", "op": "lt", "v": 30}, {"s": "y", "op": "lt", "v": 0}]}}},
                       {"id": "n2", "op": "event_study", "in": {"s": SPY_CLOSE, "at": "$n1"},
                        "args": {"horizons": [{"sessions": 5}]}}], "t-lin-b")
    assert tuple(res2["tables"]["n1"].column("run_len")["source"]) == ("massive", "derived_analytics")
    assert X.model_level(res2["tables"]["n1"]) == "none" and X.model_level(res2["tables"]["n2"]) == "none"


# ── S2b forward on a stale store (AUDIT S3 follow-up) ──────────────────────────────────────────────────────────

def _check_forward_stale(mod=None):
    run = mod._forward if mod else O.OPS["forward"].run
    stale = _stale_series(stop="2024-04-23", today="2024-04-30")
    ev = _events(["2024-04-16", "2024-04-19", "2024-04-24"])     # the last: entry and exit both in the gap
    res = run({"s": stale, "at": ev}, {"horizons": [{"sessions": 3}], "baseline": True}, {})
    got = [(r["date"], r["close.3s"]) for r in res.table.rows]
    assert got[0] == ("2024-04-16", pytest.approx(_ret("2024-04-16", "2024-04-19")))
    assert got[1:] == [("2024-04-19", None), ("2024-04-24", None)]     # exit in the gap; entry in the gap
    assert res.counts["n"] == 1 and res.counts["incomplete_note"] == "2 too recent to measure"
    assert "missing_note" not in res.counts
    # a session missing INSIDE the history is still missing (not too recent)
    gap = _series(skip={"2024-04-19"})
    g = run({"s": gap, "at": _events(["2024-04-16"])}, {"horizons": [{"sessions": 3}]}, {})
    assert g.table.rows[0]["close.3s"] is None and "missing_note" in g.counts and "incomplete_note" not in g.counts


def test_forward_on_a_stale_store_is_incomplete_never_missing():
    _check_forward_stale()


def _series_ops_mutant(src: str):
    body = src[: src.index("register_op(OpSpec(")]
    ns: dict = {"__name__": "series_ops_mutant"}
    exec(compile(body, "series_ops_mutant.py", "exec"), ns)  # noqa: S102 — a test mutant of our own module
    return type("M", (), {k: staticmethod(v) if callable(v) else v for k, v in ns.items() if k.startswith("_")})


@pytest.mark.parametrize("old,new", [
    ("if ex is None or ex > last[f]:", "if ex is None:"),
    ('last = {f: max((d for d, v in known[f].items() if v is not None), default="") for f in fields}',
     'last = {f: info["today"] for f in fields}'),
], ids=["exit past the last stored close", "p_last is the dataset's today"])
def test_forward_stale_store_mutants_are_caught(old, new):
    from api.services.uct_agent.study.ops import series_ops
    src = inspect.getsource(series_ops)
    assert src.count(old) == 1
    _check_forward_stale(_series_ops_mutant(src))
    with pytest.raises((AssertionError, KeyError)):
        _check_forward_stale(_series_ops_mutant(src.replace(old, new)))
