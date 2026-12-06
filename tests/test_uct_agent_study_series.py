"""S2b: series source operators (read / find / values_at / compare / forward), "today" per dataset, freshness labels,
and beta example 1 end to end on INVENTED fixtures:

  "How does today's breadth compare to a month ago, when SPY was down 5% in a day? When were the last five times
   that happened, and what happened over the following 30 days?"

Fixtures are synthetic: a deterministic SPY walk with planted −6% days, and a synthetic US breadth history. No real
market value appears here. The stores are patched at their own read functions (price_reads._load_bars,
breadth_reads.sealed_series), so the real adapters (series_adapters) run. D5: the freshness-honesty rules are GENERATED
as vectors over every series dataset (no substitution, stale labelled, range gaps stated, eras cut, developing bar
dropped, unavailable basis stated, slow store bounded).
"""
from __future__ import annotations

import json
import math
import re
import socket
import threading
import time
from datetime import datetime

import pytest

from api.services.market_intel import breadth_reads, price_reads
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import kinds as skinds
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import policy, present, series as S, today as T
from api.services.uct_agent.study.store import STORE

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import WaitSpyPool, study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

NOW = datetime(2026, 11, 25, 18, 0, tzinfo=T.ET)           # Wednesday, after the close
DROPS = ["2008-10-15", "2011-08-08", "2015-08-24", "2018-02-05", "2020-03-09", "2020-03-12", "2020-03-16",
         "2022-06-13", "2025-04-03", "2025-04-04", "2026-10-21"]
#: first day of each run, at least 10 sessions apart (2020-03-12 / -16 fall in 2020-03-09's cooldown; 2025-04-04 is
#: the second day of a run)
EPISODES_10S = ["2008-10-15", "2011-08-08", "2015-08-24", "2018-02-05", "2020-03-09", "2022-06-13", "2025-04-03",
                "2026-10-21"]
BREADTH = ["pct_above_50sma", "pct_above_200sma", "net_new_high_low", "adv_decline"]


def _cal(first="2003-01-02", last="2026-11-25"):
    cal = [d for d in T.calendar_through(last) if d >= first]
    if first < T.CAL_FIRST:                    # a deep fixture: weekdays before the shared calendar's coverage
        from datetime import date, timedelta
        d, early = date.fromisoformat(first), []
        while d.isoformat() < T.CAL_FIRST:
            if d.weekday() < 5:
                early.append(d.isoformat())
            d += timedelta(days=1)
        cal = early + cal
    return cal


def _spy_bars(first="2003-01-02", last="2026-11-25", drops=DROPS, moves=None, skip=()):
    out, c, drop, moves = [], 100.0, set(drops), moves or {}
    for i, d in enumerate(_cal(first, last)):
        move = moves.get(d, -6.0 if d in drop else 0.8 * math.sin(i * 0.7) + 0.3 * math.cos(i * 1.3))
        c *= 1 + move / 100.0
        if d not in skip:
            out.append({"t": d, "o": c, "h": c, "l": c, "c": c, "v": 1000})
    return out


def _breadth_rows(metric, first="2008-01-02", last="2026-11-24"):
    k = sum(map(ord, metric)) % 7
    return [(d, 50.0 + 30.0 * math.sin(i / 17.0 + k)) for i, d in enumerate(_cal(first, last))]


class World:
    def __init__(self):
        self.price_first, self.price_last, self.drops = "2003-01-02", "2026-11-25", DROPS
        self.breadth_first, self.breadth_last = "2008-01-02", "2026-11-24"
        self.breadth_refuse: set = set()
        self.moves: dict = {}
        self.skip: set = set()
        self.breadth_skip: set = set()
        self.breadth_delay = 0.0
        self.breadth_calls: list = []
        # a GATED store read (slow_store_bounded): the read starts, then waits for the test to open the gate, so whether
        # the study waited for it is a fact about WORK (the read still in flight), never about the wall clock
        self.gate = None
        self.read_started = threading.Event()
        self.read_finished = threading.Event()

    def wait_gate(self):
        if self.gate is None:
            return
        self.read_started.set()
        self.gate.wait(GATE_MAX_S)
        self.read_finished.set()


#: how long a gated read waits for its gate at most: an UNBOUNDED wait in the study then gets the finished read after
#: this long, so the test still fails on that mutant instead of hanging
GATE_MAX_S = 5.0


@pytest.fixture()
def world(monkeypatch):
    w = World()
    for name in (gw.DATA_ENV, gw.KINDS_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV, skinds.STUDY_ENV,
                 skinds.STUDY_USERS_ENV):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, f"bars.daily,{skinds.RUN_KIND}")       # price.daily inherits bars.daily
    monkeypatch.setattr(T, "now_et", lambda: NOW)
    monkeypatch.setattr(price_reads, "_load_bars",
                        lambda sym, max_bars=None: (_spy_bars(w.price_first, w.price_last, w.drops, w.moves, w.skip)
                                                    if sym == "SPY" else []))

    def sealed(universe, metric):
        w.breadth_calls.append(universe)
        w.wait_gate()
        if w.breadth_delay:
            time.sleep(w.breadth_delay)
        if universe in w.breadth_refuse:
            return {"status": "unavailable", "reason": "not_finalized", "detail": "breadth can't confirm finalized sessions"}
        rows = [r for r in _breadth_rows(metric, w.breadth_first, w.breadth_last) if r[0] not in w.breadth_skip]
        return {"status": "ok", "rows": rows, "coverage": {"authority": "fixture"}}
    monkeypatch.setattr(breadth_reads, "sealed_series", sealed)
    gw._reset_for_test(None)
    STORE.clear()
    yield w
    gw._reset_for_test(None)
    STORE.clear()


SPY_DAY = {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "day_pct"}
SPY_CLOSE = {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}
US_BREADTH = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": BREADTH}

EXAMPLE_1 = {"v": 1, "nodes": [
    {"id": "n1", "op": "find", "in": {"x": SPY_DAY},
     "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "window": {"around": "-1M", "tol": "7S"}, "episodes": "first",
              "select": "nearest(-1M)", "on_empty": "anchor"}},
    {"id": "n2", "op": "compare", "in": {"b": US_BREADTH}, "args": {"now": "today", "then": "$n1.selected", "pctile": True}},
    {"id": "n3", "op": "find", "in": {"x": SPY_DAY},
     "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "episodes": "first", "cooldown": "10S", "last": 5}},
    {"id": "n4", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n3"},
     "args": {"horizons": [{"days": 30}], "kind": "return", "entry": "event_close", "baseline": True}},
    {"id": "n5", "op": "forward", "in": {"s": US_BREADTH, "at": "$n3"}, "args": {"horizons": [{"days": 30}], "kind": "change"}},
    {"id": "n6", "op": "join", "in": {"a": "$n3", "b": "$n4", "c": "$n5"}, "args": {"on": "date"}}],
    "show": {"tables": ["$n2", "$n6"], "summary": "compare_then_events.v1"}}


def _run(plan, turn="t-ex1"):
    norm, why = P.validate(plan)
    assert why is None, why
    return norm, X.run(norm, user_id=7, turn_id=turn)


# ── beta example 1, end to end ──────────────────────────────────────────────────────────────────────────────

def test_example_one_end_to_end(world):
    norm, res = _run(EXAMPLE_1)
    st = {n["id"]: (n["status"], n.get("code")) for n in res["nodes"]}
    assert all(v == ("ok", None) for v in st.values()), st
    t = res["tables"]
    # n1: the −5% day nearest a month ago
    n1 = res["nodes"][0]["counts"]
    assert n1["anchor"] == "2026-10-23" and n1["selected"] == "2026-10-21" and n1["premise_met"] is True
    assert n1["selected_value"] == "-6.00%"
    # n2: today's breadth (its own today, one session behind) vs that date
    assert {r["field"] for r in t["n2"].rows} == set(BREADTH)
    assert {(r["now_date"], r["then_date"]) for r in t["n2"].rows} == {("2026-11-24", "2026-10-21")}
    assert all(r["change"] is not None and 0 <= r["now_pctile"] <= 100 for r in t["n2"].rows)
    # n3: the last five, first day of each run, ≥10 sessions apart
    assert [r["date"] for r in t["n3"].rows] == EPISODES_10S[-5:]
    assert [r["run_len"] for r in t["n3"].rows] == [1, 1, 1, 2, 1]
    # n4 / n5: 30 calendar days later; n6 joins on the event date
    assert res["nodes"][3]["counts"]["n"] == 5 and "baseline_median" in res["nodes"][3]["counts"]
    assert [r["date"] for r in t["n6"].rows] == EPISODES_10S[-5:]
    assert {"close.30d", "pct_above_50sma.30d", "adv_decline.30d"} <= set(t["n6"].keys())
    ans = present.for_member(res, norm, t)["answer"]
    assert ans["header"].startswith("Dates: today is 2026-11-25.")
    assert "UCT breadth: final · 2026-11-24, 1 session behind." in ans["header"]
    assert "UCT price history: final · 2026-11-25." in ans["header"]
    assert "Source: UCT breadth, UCT price history." in ans["header"]
    text = "\n".join(ans["text"])
    assert "nearest to 2026-10-23 was 2026-10-21 (-6.00%)" in text
    assert "Today (2026-11-24) compared with 2026-10-21: 4 measures" in text
    assert "The last 5 qualifying days (the first day of each run): " + ", ".join(EPISODES_10S[-5:]) in text
    assert "30 calendar days later, the price was higher" in text and "small sample" in text
    assert ans["text"][-1] == "Descriptive, not predictive." and not re.search(r"\{|\}", text)
    assert [x["id"] for x in ans["tables"]] == ["n2", "n6"]


def test_example_one_the_model_sees_only_handles(world, monkeypatch):
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, skinds.RUN_KIND)
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, "7")
    role = {"role": "admin"} if "role" in __import__("inspect").signature(gw.read).parameters else {}
    out = gw.read(skinds.RUN_KIND, EXAMPLE_1, user_id=7, turn_id="t-model", purpose="answer", **role)
    assert out["status"] == "ok" and out["isolated"] is True and out["data"]["isolated"] is True
    for n in out["data"]["nodes"]:
        ref = n["handle"]["ref"]
        assert STORE.describe(7, ref, for_model=True) == {"type": n["handle"]["type"]}    # IC-7: {type} only
        assert n["handle"]["level"] == "none"
    note = P.request_note(P.validate(EXAMPLE_1)[0])
    assert not re.search(r"\d", note) and "SPY" not in note
    assert policy.note_for_model("v2").startswith("[UCT showed the member")
    assert gw.read(skinds.RUN_KIND, EXAMPLE_1, user_id=7, turn_id="t-model2", purpose="research", **role)["status"] == "refused"


def test_example_one_when_the_premise_is_not_met(world):
    world.drops = [d for d in DROPS if d != "2026-10-21"]
    norm, res = _run(EXAMPLE_1, "t-nomatch")
    n1 = res["nodes"][0]
    assert n1["status"] == "ok" and n1["counts"]["premise_met"] is False and n1["counts"]["no_match_anchor"] == "2026-10-23"
    assert {r["then_date"] for r in res["tables"]["n2"].rows} == {"2026-10-23"}       # the anchor itself, stated
    text = present.for_member(res, norm, res["tables"])["answer"]["text"]
    assert any("the premise was not met" in x for x in text)
    assert not any("nearest to" in x for x in text)


def test_example_one_spends_no_network(world, monkeypatch):
    attempts = []
    monkeypatch.setattr(socket.socket, "connect", lambda *a, **k: attempts.append(1))
    monkeypatch.setattr(socket, "create_connection", lambda *a, **k: attempts.append(1))
    _n, res = _run(EXAMPLE_1, "t-net")
    assert attempts == [] and res["provider_calls"] == 0


def test_example_one_logs_are_value_free(world, caplog):
    caplog.set_level("INFO", logger="uct_agent.study")
    _run(EXAMPLE_1, "t-log")
    msgs = [r.getMessage() for r in caplog.records if r.name == "uct_agent.study"]
    assert msgs and all(re.fullmatch(r"uct_agent\.study op=[a-z_.]+ status=\w+ ms=\d+", m) for m in msgs)
    assert not any(x in " ".join(msgs) for x in ("SPY", "2026", "pct_above"))


# ── D5: generated freshness-honesty vectors (every series dataset × every §4.3 rule) ──────────────────────────

def _read_plan(ref, args=None):
    return {"v": 1, "nodes": [{"id": "n1", "op": "read", "in": {"s": ref}, "args": args or {}}],
            "show": {"tables": ["$n1"]}}


DATASETS = {
    "price.daily": {"ref": SPY_CLOSE, "last_attr": "price_last", "behind_ok": 0, "limit": T.MAX_BEHIND_SESSIONS["price.daily"]},
    "breadth.daily": {"ref": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"},
                      "last_attr": "breadth_last", "behind_ok": 1, "limit": T.MAX_BEHIND_SESSIONS["breadth.daily"]},
}


def _cot_ref():
    from api.services.market_intel import series_adapters as sa
    return {"ds": "cot.positioning", "key": {"market": sa.research_catalog()["cot"]["fields"]["market"][0],
                                             "group": "commercial"}, "field": "net"}


def _econ_ref():
    from api.services.market_intel import series_adapters as sa
    sym = sa.research_catalog()["econ"]["fields"]["symbol"][0]
    return {"ds": "econ.series", "key": {"symbol": sym}, "field": sym}


#: as_of series: (fresh last publication, stale last publication), against NOW = 2026-11-25
AS_OF = {"cot.positioning": {"ref": _cot_ref, "fresh": "2026-11-20", "stale": "2026-10-02", "kind": "cot.positioning"},
         "econ.series": {"ref": _econ_ref, "fresh": "2026-10-15", "stale": "2026-05-01", "kind": "econ.latest"}}


def _vectors():
    out = []
    for ds in AS_OF:
        for rule in ("stale_labelled", "fresh_not_labelled"):
            out.append(pytest.param(ds, rule, id=f"{ds}-{rule}"))
    for ds in DATASETS:
        for rule in ("stale_labelled", "fresh_not_labelled", "range_gap_stated", "basis_not_substituted",
                     "developing_bar_dropped", "slow_store_bounded"):
            out.append(pytest.param(ds, rule, id=f"{ds}-{rule}"))
    out.append(pytest.param("price.daily", "era_cut", id="price.daily-era_cut"))
    out.append(pytest.param("breadth.daily", "no_universe_substitution", id="breadth.daily-no_universe_substitution"))
    return out


@pytest.mark.parametrize("ds,rule", _vectors())
def test_freshness_honesty(world, monkeypatch, ds, rule):
    if ds in AS_OF:
        from api.services.market_intel import series_adapters as sa
        a = AS_OF[ds]
        monkeypatch.setenv(gw.KINDS_ENV, f"bars.daily,{skinds.RUN_KIND},{a['kind']}")
        monkeypatch.setenv("ECON_SERVING_SOURCE", "local")
        if gw.registry().get(a["kind"]).model_isolated:          # econ.latest: its own isolation entry too
            monkeypatch.setenv(gw.ISOLATED_ENV, "1")
            monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, a["kind"])
        last = a["fresh" if rule == "fresh_not_labelled" else "stale"]
        pubs = [x for x in _cal("2020-01-02", last)][::5]
        monkeypatch.setattr(sa, "load", lambda spec: {"status": "ok", "rows": [(x, 1.0 + i) for i, x in enumerate(pubs)],
                                                      "alignment": "as_of", "max_staleness_days": 400})
        _n, res = _run(_read_plan(a["ref"]()), f"t-{ds}-{rule}")
        info = res["tables"]["n1"].meta["datasets"][ds]
        assert info["stale"] is (rule == "stale_labelled") and (", stale" in T.label(info)) is (rule == "stale_labelled")
        assert (info["behind"] <= T.MAX_BEHIND_SESSIONS[ds]) is (rule == "fresh_not_labelled")
        return
    d = DATASETS[ds]
    if rule in ("stale_labelled", "fresh_not_labelled"):
        if rule == "stale_labelled":
            setattr(world, d["last_attr"], "2026-11-13")       # well past the dataset's limit
        _n, res = _run(_read_plan(d["ref"]), f"t-{ds}-{rule}")
        info = res["tables"]["n1"].meta["datasets"][ds]
        assert info["stale"] is (rule == "stale_labelled")
        assert (", stale" in T.label(info)) is (rule == "stale_labelled")
        if rule == "fresh_not_labelled":
            assert info["behind"] == d["behind_ok"] <= d["limit"]
    elif rule == "range_gap_stated":
        # a forward / compare reaching before this dataset's history is counted and stated, never filled
        # the event dates come from the OTHER dataset, and this dataset's history is made to start after them
        if ds == "price.daily":
            dates_from = {"x": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}}
            cond = {"s": "x", "op": "gt", "v": -1}
            world.price_first = "2009-01-02"
        else:
            dates_from, cond = {"x": SPY_DAY}, {"s": "x", "op": "lte", "v": -5}
            world.breadth_first = "2010-01-04"
        early = {"v": 1, "nodes": [
            {"id": "n1", "op": "find", "in": dates_from, "args": {"cond": cond, "first": 2}},
            {"id": "n2", "op": "values_at", "in": {"s": d["ref"], "at": "$n1"}, "args": {}}],
            "show": {"tables": ["$n2"]}}
        _n, res = _run(early, f"t-{ds}-{rule}")
        c = res["nodes"][1]["counts"]
        assert c["before_history"] >= 1
        assert any(r[d["ref"]["field"]] is None for r in res["tables"]["n2"].rows)
    elif rule == "basis_not_substituted":
        _n, res = _run(_read_plan(d["ref"], {"want": "current"}), f"t-{ds}-{rule}")
        n = res["nodes"][0]
        assert any("a live reading is not offered here; this is the final close of" in x for x in n["notes"])
        assert res["tables"]["n1"].meta["datasets"][ds]["basis"] == "final"
    elif rule == "developing_bar_dropped":
        monkeypatch.setattr(T, "now_et", lambda: datetime(2026, 11, 25, 11, 0, tzinfo=T.ET))   # mid-session
        _n, res = _run(_read_plan(d["ref"]), f"t-{ds}-{rule}")
        assert res["tables"]["n1"].rows[-1]["date"] <= "2026-11-24"
        if ds == "price.daily":
            assert any("session in progress is not used" in x for x in res["tables"]["n1"].meta["notes"])
    elif rule == "slow_store_bounded":
        # series.load waits for each field's pooled read at most LOAD_TIMEOUT_S (`fut.result(timeout=…)`), then answers
        # `warming`. Measured as WORK, not wall time (the old `elapsed < 0.25 s` could flake on loaded CI runners): the
        # store's read is GATED shut, so a bounded study answers `warming` while the read is still in flight; an
        # unbounded wait would sit until the gate times out (GATE_MAX_S) and answer with the finished read instead.
        monkeypatch.setattr(S, "LOAD_TIMEOUT_S", 0.05)
        pool = WaitSpyPool(S._pool)
        monkeypatch.setattr(S, "_pool", pool)
        world.gate = threading.Event()
        if ds != "breadth.daily":
            slow = price_reads._load_bars
            monkeypatch.setattr(price_reads, "_load_bars", lambda *a, **k: (world.wait_gate(), slow(*a, **k))[1])
        try:
            norm, why = P.validate(_read_plan(d["ref"]))
            res = X.run(norm, user_id=7, turn_id=f"t-{ds}-{rule}")
            assert (res["nodes"][0]["status"], res["nodes"][0]["code"]) == ("unavailable", "warming"), res["nodes"][0]
            # every field's wait HONOURS LOAD_TIMEOUT_S (read at call time): never no bound, never a fixed one (AUDIT-2 F3s)
            assert pool.waits and all(w == S.LOAD_TIMEOUT_S for w in pool.waits), pool.waits
            # the read WAS dispatched (however slowly the pool picked it up) and had NOT finished when the study answered
            assert world.read_started.wait(GATE_MAX_S)
            assert not world.read_finished.is_set()
        finally:
            world.gate.set()                                 # let the pooled read finish (no thread left waiting)
            world.read_finished.wait(GATE_MAX_S)
    elif rule == "era_cut":
        _n, res = _run(_read_plan(d["ref"]), f"t-{ds}-{rule}")
        assert res["tables"]["n1"].rows[0]["date"] >= T.ERA_FLOOR["price.daily"]
        assert any("is excluded from research" in x for x in res["tables"]["n1"].meta["notes"])
    elif rule == "no_universe_substitution":
        world.breadth_refuse = {"nyse"}
        ref = {"ds": "breadth.daily", "key": {"universe": "nyse"}, "field": "pct_above_50sma"}
        _n, res = _run(_read_plan(ref), f"t-{ds}-{rule}")
        n = res["nodes"][0]
        assert (n["status"], n["code"], n["outcome"]) == ("unavailable", "not_finalized", "unsupported")
        assert set(world.breadth_calls) == {"nyse"} and "n1" not in res["tables"]


def test_every_series_dataset_has_a_freshness_vector():
    from api.services.uct_agent.study import catalog
    covered = set(DATASETS) | set(AS_OF)
    queryable = {i for i in catalog.registry().ids() if catalog.registry().get(i).grain in ("series", "panel")
                 and catalog.registry().get(i).id in T.MAX_BEHIND_SESSIONS}
    assert queryable <= covered


# ── find / values_at / compare semantics ────────────────────────────────────────────────────────────────────

def _find(args, inputs=None, turn="t-f"):
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "find", "in": inputs or {"x": SPY_DAY}, "args": args}],
            "show": {"tables": ["$n1"]}}
    _n, res = _run(plan, turn)
    return res["nodes"][0], res["tables"].get("n1")


def test_find_episodes_cooldown_last_first(world):
    cond = {"s": "x", "op": "lte", "v": -5}
    _n, t = _find({"cond": cond, "episodes": "all"}, turn="t1")
    assert [r["date"] for r in t.rows] == DROPS
    _n, t = _find({"cond": cond, "episodes": "first"}, turn="t2")
    assert "2025-04-04" not in [r["date"] for r in t.rows] and "2020-03-12" in [r["date"] for r in t.rows]
    _n, t = _find({"cond": cond, "cooldown": "10S"}, turn="t3")
    assert [r["date"] for r in t.rows] == EPISODES_10S
    _n, t = _find({"cond": cond, "cooldown": "10S", "first": 2}, turn="t4")
    assert [r["date"] for r in t.rows] == EPISODES_10S[:2]


def test_find_and_or_not_across_two_series(world):
    inputs = {"x": SPY_DAY, "b": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}}
    both, t_and = _find({"cond": {"all": [{"s": "x", "op": "lte", "v": -5}, {"s": "b", "op": "gt", "v": 1000}]}}, inputs, "ta")
    assert both["status"] == "ok" and t_and.rows == []
    _n, t_or = _find({"cond": {"any": [{"s": "x", "op": "lte", "v": -5}, {"s": "b", "op": "gt", "v": 1000}]}}, inputs, "to")
    # the span is where BOTH are known: from the breadth start, so the 2003-2007 drops are out of it, and stated
    assert [r["date"] for r in t_or.rows] == [d for d in DROPS if d >= "2008-01-02" and d not in ("2025-04-04",)]
    assert _n["counts"]["span_from"] == "2008-01-02"
    _n, t_not = _find({"cond": {"not": {"s": "x", "op": "gt", "v": -5}}, "cooldown": "10S"}, {"x": SPY_DAY}, "tn")
    assert [r["date"] for r in t_not.rows] == EPISODES_10S


def test_an_unknown_session_never_qualifies_and_ends_a_run(world):
    world.skip = {"2025-04-03"}                     # the run's first session is missing from the store
    _n, t = _find({"cond": {"s": "x", "op": "lte", "v": -5}}, turn="th")
    dates = [r["date"] for r in t.rows]
    # the missing session never qualifies; the NEXT session's change would span two sessions, so it is unknown too
    # (AUDIT S2b: never a fake one-day move), and both are gaps
    assert "2025-04-03" not in dates and "2025-04-04" not in dates
    assert _n["counts"]["gaps"] >= 2
    assert any("missing from the stored history" in x for x in t.meta["notes"])


def test_audit_gap_day_two_small_drops_are_never_one_big_one(world):
    """AUDIT S2b D5: −3% on 03-11 and −3% on 03-12, 03-11 missing from the store: no −5.91% "one-day" drop."""
    world.moves = {"2024-03-11": -3.0, "2024-03-12": -3.0}
    world.skip = {"2024-03-11"}
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "find", "in": {"x": SPY_DAY},
                               "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "episodes": "all"}}],
            "show": {"tables": ["$n1"]}}
    norm, res = _run(plan, "t-gapday")
    dates = [r["date"] for r in res["tables"]["n1"].rows]
    assert "2024-03-12" not in dates and "2024-03-11" not in dates
    notes = present.for_member(res, norm, res["tables"])["answer"]["notes"]
    assert any("1 session(s) follow a session missing from the stored history" in x for x in notes)


def test_forward_entries_and_exits_on_a_gap_are_missing_and_noted(world):
    world.skip = {"2026-11-20"}                    # 2026-10-21 + 30 days lands on this missing session
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "last": 1}},
        {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"days": 30}]}}],
        "show": {"tables": ["$n2"]}}
    _n, res = _run(plan, "t-fgap")
    c = res["nodes"][1]["counts"]
    assert c["n"] == 0 and "missing from the stored history" in c["missing_note"]
    assert res["tables"]["n2"].rows[0]["close.30d"] is None


def test_compare_names_the_session_its_value_is_from(world):
    """AUDIT S2b item 2: breadth missing 10-22 and 10-23, then 10-23 -> then_date 10-21, plus a note."""
    world.breadth_skip = {"2026-10-22", "2026-10-23"}
    plan = {"v": 1, "nodes": [{"id": "n1", "op": "compare", "in": {"b": US_BREADTH},
                               "args": {"now": "today", "then": "2026-10-23"}}], "show": {"tables": ["$n1"]}}
    norm, res = _run(plan, "t-cmpdate")
    rows = res["tables"]["n1"].rows
    assert {(r["then_requested"], r["then_date"]) for r in rows} == {("2026-10-23", "2026-10-21")}
    assert res["nodes"][0]["notes"] == ["the value for 2026-10-23 is from 2026-10-21, the nearest earlier session with data"]
    assert "the value for 2026-10-23 is from 2026-10-21" in " ".join(present.for_member(res, norm, res["tables"])["answer"]["notes"])


def test_values_at_flags_dates_after_the_dataset_s_last_session(world):
    world.moves = {"2026-11-25": -6.0}             # an SPY event on 11-25; breadth is final only through 11-24
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "last": 1}},
        {"id": "n2", "op": "values_at", "in": {"s": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"},
                                               "at": "$n1"}, "args": {}}], "show": {"tables": ["$n2"]}}
    _n, res = _run(plan, "t-after")
    c = res["nodes"][1]["counts"]
    # KNOWABILITY (K1 / K3, 2026-12-05): breadth is published after the close, so the value read at an SPY event is the
    # one published BY its close: 11-24's, which breadth holds (the store's SPY ends 11-25, so nothing is past it)
    assert c["after_history"] == 0 and c["missing"] == 0 and c["read_before_close"] == ["UCT breadth"]
    assert res["tables"]["n2"].rows[0]["pct_above_50sma.date"] == "2026-11-24"


@pytest.mark.parametrize("op,qualifies", [("lte", True), ("lt", False), ("gte", True), ("gt", False), ("eq", True)])
def test_a_value_exactly_at_the_threshold(world, op, qualifies):
    """AUDIT S2b item 3: a −5.00% move built by construction (100 -> 95) sits exactly on the threshold."""
    world.drops = []
    world.moves = {"2024-06-03": -5.0}
    _n, t = _find({"cond": {"s": "x", "op": op, "v": -5}, "episodes": "all", "window": {"from": "2024-06-03", "to": "2024-06-03"}},
                  turn=f"t-eq-{op}")
    assert (t.rows != []) is qualifies, op
    from api.services.uct_agent.study import conditions as C
    assert C._level("lte", (95.0 / 100.0 - 1.0) * 100.0, -5) is True
    assert C._level("lt", -5.0 - 1e-6, -5) is True and C._level("lte", -5.0 + 1e-6, -5) is False


def test_a_deep_history_is_cut_at_the_era_floor_not_refused(world):
    """AUDIT S2b item 4: more stored rows than the cap before the 2003 cut, fewer after: cut and stated."""
    world.price_first = "1985-01-02"
    assert len(_spy_bars("1985-01-02")) > S.MAX_ROWS
    _n, res = _run(_read_plan(SPY_CLOSE), "t-deep")
    assert res["nodes"][0]["status"] == "ok"
    assert res["tables"]["n1"].rows[0]["date"] >= T.ERA_FLOOR["price.daily"]
    assert any("is excluded from research" in x for x in res["tables"]["n1"].meta["notes"])


def test_the_alignment_copy_matches_event_study_on_shared_vectors():
    """The copied alignment (AUDIT S2b item 5) is pinned to event_study's own on shared vectors (read-only use)."""
    from api.services.market_intel import event_study
    from api.services.uct_agent.study import conditions as C
    cal = list(T.calendar_through("2024-03-29"))[-40:]
    rows = [(cal[i], float(i)) for i in range(0, 40, 5)]
    for kind, stale in (("session", None), ("as_of", None), ("as_of", 6)):
        want = event_study._align({"rows": rows, "alignment": kind, "max_staleness_days": stale}, cal)
        assert C.align(rows, kind, stale, cal) == want, kind
    assert list(T.calendar_through("2024-03-29"))[-300:] == event_study._trading_days("2023-01-01", "2024-03-29")[-300:]


def test_crossings_need_the_previous_session_known(world):
    _n, t = _find({"cond": {"s": "x", "op": "cross_below", "v": -5}, "episodes": "all"}, turn="tc")
    assert [r["date"] for r in t.rows] == [d for d in DROPS if d != "2025-04-04"]


def test_values_at_snaps_on_or_before_within_max_gap(world):
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "cooldown": "10S"}},
        {"id": "n2", "op": "values_at", "in": {"s": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"},
                                               "at": "$n1"}, "args": {"max_gap": "2S"}}], "show": {"tables": ["$n2"]}}
    _n, res = _run(plan, "tv")
    rows = res["tables"]["n2"].rows
    # KNOWABILITY (K1 / K3, 2026-12-05): read at an SPY event, breadth is the value published by its close (the session before)
    assert rows[0]["date"] == "2008-10-15" and rows[0]["pct_above_50sma.date"] == "2008-10-14"
    last = rows[-1]                                  # 2026-10-21 is inside the breadth history
    assert last["pct_above_50sma"] is not None


def test_validator_rejects_bad_series_references(world, monkeypatch):
    def plan_with(ref, op="read", extra=None):
        node = {"id": "n1", "op": op, "in": {"s" if op == "read" else "x": ref}, "args": extra or {}}
        return {"v": 1, "nodes": [node], "show": {"tables": ["$n1"]}}
    bad = [
        {"ds": "nope.daily", "key": {}, "field": "x"},
        {"ds": "screener.snapshot", "key": {"symbol": "SPY"}, "field": "price"},
        {"ds": "breadth.daily", "key": {"universe": "uct"}, "field": "pct_above_50sma"},
        {"ds": "breadth.daily", "key": {"symbol": "SPY"}, "field": "pct_above_50sma"},
        {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "uct_exposure"},
        {"ds": "breadth.daily", "key": {"universe": "us"}, "field": BREADTH + ["pct_above_5sma"]},
        {"ds": "price.daily", "key": {"symbol": "$$$"}, "field": "close"},
        {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "rsi"},
        {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close", "params": {"n": 5}},
    ]
    for ref in bad:
        assert P.validate(plan_with(ref))[1] is not None, ref
    # find takes one field per input
    assert P.validate(plan_with(US_BREADTH, "find", {"cond": {"s": "x", "op": "gt", "v": 1}}))[1]["code"] == "bad_series"
    # price.daily inherits bars.daily's arming: unarmed, it is refused before anything runs
    monkeypatch.setenv(gw.KINDS_ENV, skinds.RUN_KIND)
    assert P.validate(plan_with(SPY_CLOSE))[1]["code"] == "bad_series"


def test_validator_counts_distinct_series_loads(world):
    fields = ["pct_above_5sma", "pct_above_10sma", "pct_above_20sma", "pct_above_40sma"]
    nodes = [{"id": f"n{i}", "op": "read", "in": {"s": {"ds": "breadth.daily", "key": {"universe": u}, "field": fields}}, "args": {}}
             for i, u in enumerate(("us", "nyse", "nasdaq"), start=1)]
    assert P.validate({"v": 1, "nodes": nodes, "show": {"tables": ["$n1"]}})[1]["code"] == "too_many_loads"
    same = [{**nodes[0], "id": f"n{i}"} for i in (1, 2, 3)]
    assert P.validate({"v": 1, "nodes": same, "show": {"tables": ["$n1"]}})[1] is None      # the same 4 loads, shared


def test_compare_then_must_reference_an_earlier_find(world):
    plan = json.loads(json.dumps(EXAMPLE_1))
    plan["nodes"][1]["args"]["then"] = "$n6.selected"
    assert P.validate(plan)[1]["code"] == "bad_ref"
    plan["nodes"][1]["args"]["then"] = "-1M"
    assert P.validate(plan)[1] is None
