"""S2a: the study executor core, server result store, budgets (gateway.charge), the isolated `study.run` kind,
templates, and the null-aware table operators (rank / filter / exclude / top / join).

Source operators (read / find / scan.run) arrive in S2b / S5, so these tests register a TEST-ONLY source operator
(`t.load`, removed after each test) that serves invented fixture tables. No real data, no market value.
AUDIT conditions: D2 (store isolation), D3 (taint), D4 (budgets, 0 provider calls), H-a (exclude keeps unknowns),
H-b (rank over the full set, not a 50-row page), Q-A4 (gateway.charge), ADR-005 (isolated kind, value-free logs).
"""
from __future__ import annotations

import inspect
import json
import re
import socket

import pytest

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import kinds as skinds
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import policy, present, where as W
from api.services.uct_agent.study.store import ResultStore, STORE, parse_ref, ref_for

SRC_A = ("fixture", "public")       # invented sources for taint tests
SRC_B = ("fixture", "private")


def _table(rows, *, ordered=False, sources=frozenset({SRC_A}), cols=None, type_="table"):
    keys = cols or sorted({k for r in rows for k in r} | {"symbol"})
    columns = [{"key": k, "type": "number" if k != "symbol" else "text", "source": SRC_B if k == "secret" else SRC_A}
               for k in keys]
    return O.Table(type=type_, columns=columns, rows=[dict(r) for r in rows], ordered=ordered, sources=sources,
                   meta={"member_sources": ["UCT Screener"]})


FIXTURES: dict = {}


def _load(inputs, args, ctx):
    t = FIXTURES[args["name"]]
    return O.Result(O.Table(type=t.type, columns=list(t.columns), rows=[dict(r) for r in t.rows], ordered=t.ordered,
                            sources=t.sources, meta=dict(t.meta)))


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    for name in (gw.DATA_ENV, gw.SCAN_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV, gw.KINDS_ENV, skinds.STUDY_ENV,
                 skinds.STUDY_USERS_ENV, "UCT_AGENT_MEMBERS_ENABLED"):
        monkeypatch.delenv(name, raising=False)
    gw._reset_for_test(None)
    STORE.clear()
    O.register_op(O.OpSpec("t.load", {}, "table", _load, lambda a: None if isinstance(a.get("name"), str) else "name",
                           loads=lambda n: frozenset({"fixture." + str(n.get("args", {}).get("name"))})))
    O.register_op(O.OpSpec("t.scan", {}, "table", _load, lambda a: None, scan=True))
    FIXTURES.clear()
    FIXTURES["screen"] = _table([
        {"symbol": "AAA", "score": 3.0, "next_earnings_date": "2026-12-01", "secret": 1},
        {"symbol": "BBB", "score": 9.0, "next_earnings_date": None, "secret": 2},
        {"symbol": "CCC", "score": None, "next_earnings_date": "2027-01-15", "secret": 3},
        {"symbol": "DDD", "score": 7.0, "next_earnings_date": "2026-12-03", "secret": 4},
        {"symbol": "EEE", "score": 5.0, "next_earnings_date": "2027-02-01", "secret": 5},
    ])
    yield
    for k in ("t.load", "t.scan"):
        O.OPS.pop(k, None)
    gw._reset_for_test(None)
    STORE.clear()


def _plan(nodes, tables=None, summary="tables.v1"):
    return {"v": 1, "nodes": nodes, "show": {"tables": tables or [f"${nodes[-1]['id']}"], "summary": summary}}


def _ok(plan):
    norm, why = P.validate(plan)
    assert why is None, why
    return norm


WEEK = {"from": "2026-11-30", "to": "2026-12-04"}
EX2 = [{"id": "n1", "op": "t.load", "args": {"name": "screen"}},
       {"id": "n2", "op": "exclude", "in": {"t": "$n1"}, "args": {"where": {"s": "next_earnings_date", "op": "within", "v": WEEK}}},
       {"id": "n3", "op": "rank", "in": {"t": "$n2"}, "args": {"by": "score", "dir": "desc", "nulls": "last", "rankable_min": 0.5}},
       {"id": "n4", "op": "top", "in": {"t": "$n3"}, "args": {"n": 2}}]


# ── the validator (pure, before admission) ──────────────────────────────────────────────────────────────────

def test_a_valid_plan_normalises():
    norm = _ok(_plan(EX2, ["$n3", "$n4"], "rank_exclude_top.v1"))
    assert [n["op"] for n in norm["nodes"]] == ["t.load", "exclude", "rank", "top"]
    assert norm["show"] == {"tables": ["$n3", "$n4"], "summary": "rank_exclude_top.v1"}


BAD = {
    "version": {"v": 2, "nodes": EX2, "show": {"tables": ["$n4"]}},
    "extra key": {**_plan(EX2), "code": "x"},
    "too many nodes": _plan([{"id": f"n{i}", "op": "t.load", "args": {"name": "screen"}} for i in range(1, 14)]),
    "duplicate id": _plan([EX2[0], {**EX2[1], "id": "n1"}]),
    "bad id": _plan([{**EX2[0], "id": "x1"}]),
    "forward ref": _plan([EX2[0], {**EX2[1], "in": {"t": "$n3"}}]),
    "self ref": _plan([EX2[0], {**EX2[1], "in": {"t": "$n2"}}]),
    "unknown op": _plan([{"id": "n1", "op": "eval", "args": {}}]),
    "wrong inputs": _plan([EX2[0], {**EX2[2], "in": {"x": "$n1"}}]),
    "type mismatch": _plan(EX2 + [{"id": "n5", "op": "rank", "in": {"t": "$n4"}, "args": {"by": "symbol"}}]),
    "bad args": _plan([EX2[0], {"id": "n2", "op": "top", "in": {"t": "$n1"}, "args": {"n": 0}}]),
    "bad where": _plan([EX2[0], {"id": "n2", "op": "filter", "in": {"t": "$n1"}, "args": {"where": {"s": "score", "op": "regex", "v": ".*"}}}]),
    "too many scans": _plan([{"id": f"n{i}", "op": "t.scan", "args": {}} for i in (1, 2, 3)]),
    "too many loads": _plan([{"id": f"n{i}", "op": "t.load", "args": {"name": f"d{i}"}} for i in range(1, 10)]),
    "unknown template": _plan(EX2, summary="free_text.v9"),
    "template needs ops": _plan(EX2[:2], summary="rank_exclude_top.v1"),
    "show unknown step": _plan(EX2, ["$n9"]),
    "too big": _plan([{"id": "n1", "op": "t.load", "args": {"name": "x" * 9000}}]),
}


@pytest.mark.parametrize("case", list(BAD))
def test_malformed_plans_are_refused(case):
    norm, why = P.validate(BAD[case])
    assert norm is None and why and why["code"], case


def test_hidden_and_rs_fields_are_refused_before_anything_runs():
    from api.services.uct_agent.scan import hidden
    _n, why = P.validate(_plan([EX2[0], {"id": "n2", "op": "rank", "in": {"t": "$n1"}, "args": {"by": "rs_rank"}}]))
    assert why == {"code": "hidden_field", "detail": hidden.RATINGS_REFUSAL}
    assert policy.RS_SORT_FIELD is None
    # master #3142 hid rs_rating_ibd (EXTRA_RATINGS): it is refused as hidden, which wins over the RS-pending rule
    _n, why = P.validate(_plan([EX2[0], {"id": "n2", "op": "rank", "in": {"t": "$n1"}, "args": {"by": "rs_rating_ibd"}}]))
    assert why == {"code": "hidden_field", "detail": hidden.RATINGS_REFUSAL}
    _n, why = P.validate(_plan([EX2[0], {"id": "n2", "op": "rank", "in": {"t": "$n1"}, "args": {"by": "rs_rating_6m"}}]))
    assert why == {"code": "rs_pending", "detail": policy.RS_REFUSAL}
    _n, why = P.validate(_plan([EX2[0], {"id": "n2", "op": "filter", "in": {"t": "$n1"},
                                         "args": {"where": {"all": [{"s": "score", "op": "gt", "v": 1}, {"s": "rs_rating_3m", "op": "gt", "v": 80}]}}}]))
    assert why["code"] == "rs_pending"


def test_the_replay_note_is_value_free():
    plan = _plan([EX2[0], {"id": "n2", "op": "filter", "in": {"t": "$n1"}, "args": {"where": {"s": "score", "op": "gt", "v": 61.4}}}])
    note = P.request_note(_ok(plan))
    assert "61.4" not in note and "score" not in note and not re.search(r"\d", note)


# ── the null-aware operators ────────────────────────────────────────────────────────────────────────────────

def _run_op(op, t, args):
    spec = O.OPS[op]
    assert spec.check_args(args) is None
    return spec.run({"t": t}, args, {})


def test_kleene_logic_never_turns_unknown_into_false():
    r = {"a": None, "b": 2}
    assert W.evaluate({"s": "a", "op": "gt", "v": 1}, r) is None
    assert W.evaluate({"not": {"s": "a", "op": "gt", "v": 1}}, r) is None
    assert W.evaluate({"all": [{"s": "a", "op": "gt", "v": 1}, {"s": "b", "op": "gt", "v": 5}]}, r) is False
    assert W.evaluate({"any": [{"s": "a", "op": "gt", "v": 1}, {"s": "b", "op": "gt", "v": 1}]}, r) is True
    assert W.evaluate({"any": [{"s": "a", "op": "gt", "v": 1}, {"s": "b", "op": "gt", "v": 5}]}, r) is None
    assert W.evaluate({"s": "a", "op": "unknown"}, r) is True
    assert W.evaluate({"s": "b", "op": "gt", "v": 1}, {"b": float("nan")}) is None


def test_h_a_exclude_keeps_and_counts_the_unknown_dates():
    """AUDIT H-a: "exclude earnings this week" must keep a name with no known date, and say how many."""
    res = _run_op("exclude", FIXTURES["screen"], {"where": {"s": "next_earnings_date", "op": "within", "v": WEEK}})
    assert [r["symbol"] for r in res.table.rows] == ["BBB", "CCC", "EEE"]
    assert res.counts == {"excluded": 2, "kept": 2, "unknown": 1, "unknown_kept": 1, "unknown_dropped": 0}
    dropped = _run_op("exclude", FIXTURES["screen"], {"where": {"s": "next_earnings_date", "op": "within", "v": WEEK},
                                                      "unknown": "drop"})
    assert "BBB" not in [r["symbol"] for r in dropped.table.rows] and dropped.counts["unknown_dropped"] == 1


def test_filter_drops_unknowns_by_default_and_counts_them():
    res = _run_op("filter", FIXTURES["screen"], {"where": {"s": "score", "op": "gte", "v": 5}})
    assert [r["symbol"] for r in res.table.rows] == ["BBB", "DDD", "EEE"]
    assert res.counts["unknown_dropped"] == 1 and res.counts["matched"] == 3
    only = _run_op("filter", FIXTURES["screen"], {"where": {"s": "score", "op": "gte", "v": 5}, "unknown": "only"})
    assert [r["symbol"] for r in only.table.rows] == ["CCC"]


@pytest.mark.parametrize("nulls,order", [("last", ["BBB", "DDD", "EEE", "AAA", "CCC"]),
                                         ("first", ["CCC", "BBB", "DDD", "EEE", "AAA"]),
                                         ("drop", ["BBB", "DDD", "EEE", "AAA"])])
def test_rank_places_nulls_as_asked_and_counts_them(nulls, order):
    res = _run_op("rank", FIXTURES["screen"], {"by": "score", "nulls": nulls})
    assert [r["symbol"] for r in res.table.rows] == order
    assert res.table.ordered and res.counts["null"] == 1
    assert [r["rank"] for r in res.table.rows if r["symbol"] == "BBB"] == [1]


def test_rank_refuses_to_call_a_mostly_null_order_a_ranking():
    t = _table([{"symbol": f"S{i}", "score": (1.0 if i < 3 else None)} for i in range(10)])
    with pytest.raises(O.OpRefused) as e:
        _run_op("rank", t, {"by": "score"})
    assert e.value.code == "not_a_ranking"
    with pytest.raises(O.OpRefused):
        _run_op("rank", _table([{"symbol": "A", "score": "high"}]), {"by": "score"})


def test_rank_ties_keep_input_order_deterministically():
    t = _table([{"symbol": s, "score": 1.0} for s in ("Q", "A", "M")])
    assert [r["symbol"] for r in _run_op("rank", t, {"by": "score"}).table.rows] == ["Q", "A", "M"]


def test_h_b_rank_and_top_see_the_full_set_not_a_fifty_row_page():
    """AUDIT H-b: the top over 120 rows is the global top even when it sits past row 50."""
    rows = [{"symbol": f"S{i:03d}", "score": float(i % 50)} for i in range(120)]
    rows[110]["score"] = 1000.0
    ranked = _run_op("rank", _table(rows), {"by": "score"})
    top = O.OPS["top"].run({"t": ranked.table}, {"n": 1}, {})
    assert top.table.rows == [{"symbol": "S110"}]
    with pytest.raises(O.OpRefused) as e:
        _run_op("rank", _table([{"symbol": f"S{i}", "score": 1.0} for i in range(2001)]), {"by": "score"})
    assert e.value.cause == "limit"


def test_top_needs_a_ranked_table_and_says_when_short():
    with pytest.raises(O.OpRefused) as e:
        O.OPS["top"].run({"t": FIXTURES["screen"]}, {"n": 2}, {})
    assert e.value.code == "not_ranked"
    ranked = _run_op("rank", FIXTURES["screen"], {"by": "score"}).table
    short = O.OPS["top"].run({"t": ranked}, {"n": 9}, {})
    assert short.counts == {"requested": 9, "returned": 4, "unranked_skipped": 1}       # CCC has no score: not a top row
    assert short.notes == ["fewer rows than requested"] and short.table.type == "tickerList"


def test_join_keeps_the_left_spine_and_counts_missing_cells():
    a = _table([{"symbol": "A", "x": 1.0}, {"symbol": "B", "x": 2.0}])
    b = _table([{"symbol": "A", "x": 9.0, "y": 3.0}])
    res = O.OPS["join"].run({"a": a, "b": b}, {"on": "symbol"}, {})
    assert res.table.rows == [{"symbol": "A", "x": 1.0, "b.x": 9.0, "y": 3.0},
                              {"symbol": "B", "x": 2.0, "b.x": None, "y": None}]
    assert res.counts["unmatched_cells"] == 1
    with pytest.raises(O.OpRefused):
        O.OPS["join"].run({"a": a, "b": _table([{"symbol": "A"}, {"symbol": "A"}])}, {"on": "symbol"}, {})


def test_d3_a_sort_by_a_none_field_taints_the_result(monkeypatch):
    monkeypatch.setitem(policy.AI_USE, SRC_A, "values")
    t = FIXTURES["screen"]
    assert policy.min_level(t.sources) == "values"
    by_public = _run_op("rank", t, {"by": "score"}).table
    assert policy.min_level(by_public.sources) == "values"
    by_private = _run_op("rank", t, {"by": "secret"}).table           # `secret` comes from a `none` source
    assert policy.min_level(by_private.sources) == "none"
    filtered = _run_op("filter", t, {"where": {"s": "secret", "op": "gt", "v": 0}}).table
    assert policy.min_level(filtered.sources) == "none"
    assert policy.project_for_model("handle", {"type": "table", "rowCount": 5, "columns": ["symbol"]},
                                    level=policy.min_level(filtered.sources)) == {"type": "table"}


# ── the executor ────────────────────────────────────────────────────────────────────────────────────────────

def test_the_example_two_shape_runs_end_to_end_and_deterministically():
    norm = _ok(_plan(EX2, ["$n3", "$n4"], "rank_exclude_top.v1"))
    a = X.run(norm, user_id=7, turn_id="t-ex2")
    b = X.run(norm, user_id=7, turn_id="t-ex2b")
    assert [n["status"] for n in a["nodes"]] == ["ok"] * 4
    assert a["tables"]["n4"].rows == [{"symbol": "BBB"}, {"symbol": "EEE"}]
    assert [n["handle"]["digest"] for n in a["nodes"]] == [n["handle"]["digest"] for n in b["nodes"]]
    assert a["provider_calls"] == 0
    data = present.for_member(a, norm, a["tables"])
    assert data["answer"]["text"] == ["Excluded 2; kept 1 with no value for that field.",
                                      "Ranked by score; 1 without a value are listed last.",
                                      "Top 2: BBB, EEE."]
    assert data["answer"]["tables"][0]["page"] == {"rows": 3, "of": 3}
    assert data["answer"]["header"] == "Source: UCT Screener."


def test_a_line_with_a_missing_placeholder_is_dropped_not_printed_with_a_gap():
    norm = _ok(_plan(EX2[:3]))
    res = X.run(norm, user_id=7, turn_id="t-gap")
    text = present.for_member(res, norm, res["tables"])["answer"]["text"]
    assert text == ["Ranked by score; 1 without a value are listed last.", "Excluded 2; kept 1 with no value for that field."]
    assert not any("{" in x for x in text)


def test_an_empty_input_refuses_its_dependents_with_cause_empty():
    nodes = [EX2[0], {"id": "n2", "op": "filter", "in": {"t": "$n1"}, "args": {"where": {"s": "score", "op": "gt", "v": 99}}},
             {"id": "n3", "op": "rank", "in": {"t": "$n2"}, "args": {"by": "score"}},
             {"id": "n4", "op": "top", "in": {"t": "$n3"}, "args": {"n": 2}}]
    res = X.run(_ok(_plan(nodes)), user_id=7, turn_id="t-empty")
    assert [(n["status"], n.get("code")) for n in res["nodes"]] == [
        ("ok", None), ("ok", None), ("refused", "empty"), ("refused", "dependency")]
    assert res["nodes"][2]["outcome"] == "refused" and res["nodes"][2]["cause"] == "dependency"


def test_an_operator_refusal_carries_its_cause_and_stops_its_dependents():
    nodes = [EX2[0], {"id": "n2", "op": "top", "in": {"t": "$n1"}, "args": {"n": 2}},
             {"id": "n3", "op": "join", "in": {"a": "$n1", "b": "$n1"}, "args": {"on": "symbol"}}]
    res = X.run(_ok(_plan(nodes, ["$n1", "$n3"])), user_id=7, turn_id="t-refuse")
    assert res["nodes"][1]["code"] == "not_ranked" and res["nodes"][1]["cause"] == "rail"
    assert res["nodes"][2]["status"] == "ok"            # an independent step still runs


def test_node_and_plan_deadlines():
    # clock reads: plan start; then per step t0, after-run, log (a refused step reads t0 and log only)
    ticks = iter([0, 0, 0.1, 0.2, 0.2, 3.0, 3.1, 3.1, 7.0, 7.0, 7.0])
    res = X.run(_ok(_plan(EX2)), user_id=7, turn_id="t-dl", clock=lambda: next(ticks))
    assert [(n["status"], n.get("code")) for n in res["nodes"]] == [
        ("ok", None),                       # n1
        ("unavailable", "deadline"),        # n2 took 2.8 s > 2.5 s: its output is discarded
        ("refused", "dependency"),          # n3 depends on n2
        ("unavailable", "deadline")]        # n4 starts past the 6 s plan deadline
    assert res["nodes"][1]["outcome"] == "unsupported" and res["nodes"][1]["cause"] == "data-unavailable"


def test_a_third_concurrent_study_is_refused_as_busy():
    assert X._slots.acquire(blocking=False) and X._slots.acquire(blocking=False)
    try:
        assert X.run(_ok(_plan(EX2[:1])), user_id=7, turn_id="t-busy")["status"] == "busy"
    finally:
        X._slots.release()
        X._slots.release()


def test_scan_steps_are_charged_to_the_gateway_turn_and_refused_past_the_allowance():
    FIXTURES["s"] = FIXTURES["screen"]
    nodes = [{"id": "n1", "op": "t.scan", "args": {"name": "s"}}, {"id": "n2", "op": "t.scan", "args": {"name": "s"}}]
    assert gw.charge(7, "t-scan", scans=1)                  # e.g. a screen.* read already spent one this turn
    res = X.run(_ok(_plan(nodes, ["$n1"])), user_id=7, turn_id="t-scan")
    assert [(n["status"], n.get("code")) for n in res["nodes"]] == [("ok", None), ("refused", "scan_budget")]
    assert res["nodes"][1]["cause"] == "limit"
    # another user's turn with the same id is its own record
    res = X.run(_ok(_plan(nodes, ["$n1"])), user_id=8, turn_id="t-scan")
    assert [n["status"] for n in res["nodes"]] == ["ok", "ok"]


def test_gateway_charge_is_one_counter_shared_with_screen_reads(monkeypatch):
    assert gw.charge(1, "t-c", scans=0) and gw.charge(1, "t-c", scans=2)
    assert not gw.charge(1, "t-c", scans=1)
    for bad in (-1, True, 1.5, "1"):
        assert gw.charge(1, "t-d", scans=bad) is False
    assert gw.charge(1, "", scans=1) is False
    # a study scan counts against a later screen.* read in the same turn
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.SCAN_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, "screen.count")
    assert gw.charge(1, "t-e", scans=1)
    out = gw.read("screen.count", {"spec": {"filters": []}}, user_id=1, turn_id="t-e", purpose="scan")
    assert out["status"] == "refused" and "scan" in out["notes"][0]


def test_logs_are_value_free(caplog):
    caplog.set_level("INFO", logger="uct_agent.study")
    X.run(_ok(_plan(EX2, ["$n3", "$n4"], "rank_exclude_top.v1")), user_id=7, turn_id="t-log")
    msgs = [r.getMessage() for r in caplog.records if r.name == "uct_agent.study"]
    assert len(msgs) == 4
    assert all(re.fullmatch(r"uct_agent\.study op=[a-z_.]+ status=\w+ ms=\d+", m) for m in msgs), msgs
    assert not any(s in " ".join(msgs) for s in ("AAA", "BBB", "score", "2026"))


def test_zero_network_attempts(monkeypatch):
    attempts = []
    monkeypatch.setattr(socket.socket, "connect", lambda *a, **k: attempts.append(1))
    monkeypatch.setattr(socket, "create_connection", lambda *a, **k: attempts.append(1))
    X.run(_ok(_plan(EX2, ["$n3", "$n4"], "rank_exclude_top.v1")), user_id=7, turn_id="t-net")
    assert attempts == []


# ── the store (D2) ──────────────────────────────────────────────────────────────────────────────────────────

def test_the_store_is_keyed_by_user_so_a_forged_ref_finds_nothing():
    s = ResultStore()
    ref = s.put(7, "turn-1", "n1", FIXTURES["screen"])
    assert ref == ref_for("turn-1", "n1") and parse_ref(ref) == ("turn-1", "n1")
    assert s.get(7, ref) is FIXTURES["screen"]
    assert s.get(8, ref) is None and s.describe(8, ref) is None
    assert s.get(7, "rs:turn-1:n2") is None and s.get(7, "nope") is None


def test_the_store_projects_for_the_model_default_deny():
    s = ResultStore()
    ref = s.put(7, "t", "n1", FIXTURES["screen"])
    assert s.describe(7, ref) == {"type": "table", "rowCount": 5, "columns": FIXTURES["screen"].keys()}
    assert s.describe(7, ref, for_model=True) == {"type": "table"}


def test_the_store_expires_and_caps():
    now = [0.0]
    s = ResultStore(ttl_s=600, max_entries=3, max_bytes=10_000, clock=lambda: now[0])
    refs = [s.put(1, "t", f"n{i}", FIXTURES["screen"]) for i in range(1, 5)]
    assert len(s) == 3 and s.get(1, refs[0]) is None and s.get(1, refs[3]) is not None
    big = _table([{"symbol": "X" * 50, "score": float(i)} for i in range(400)])
    assert s.put(1, "t", "big", big) is None                     # alone over the byte cap: not kept
    now[0] = 601.0
    assert s.get(1, refs[3]) is None and len(s) == 0 and s.nbytes() == 0


# ── the kind: isolated, dormant, admin-only ─────────────────────────────────────────────────────────────────

def _arm(monkeypatch, isolated=True):
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, skinds.RUN_KIND)
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, "7")
    if isolated:
        monkeypatch.setenv(gw.ISOLATED_ENV, "1")
        monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, skinds.RUN_KIND)


#: the admin's role, once the gateway takes one (agent/pl/study-role-check); this file runs on either side of that change
_ROLE = {"role": "admin"} if "role" in inspect.signature(gw.read).parameters else {}


def _read(plan, user=7, turn="t-k", purpose="answer"):
    return gw.read(skinds.RUN_KIND, plan, user_id=user, turn_id=turn, purpose=purpose, **_ROLE)


def test_the_kind_is_registered_isolated_and_dormant():
    k = gw.registry().get(skinds.RUN_KIND)
    assert k.model_isolated is True and k.owner == "agent-lead"
    assert skinds.RUN_KIND not in gw.enabled_kinds()
    assert skinds.KIND_LICENSING[skinds.RUN_KIND]["class"] == "per_dataset"


@pytest.mark.parametrize("purpose", ["scan", "research"])
def test_armed_it_still_refuses_every_purpose_but_answer(monkeypatch, purpose):
    _arm(monkeypatch)
    assert _read(_plan(EX2[:1]), purpose=purpose)["status"] == "refused"


def test_without_its_isolation_entry_it_is_refused(monkeypatch):
    _arm(monkeypatch, isolated=False)
    assert _read(_plan(EX2[:1]))["status"] == "refused"


def test_a_refused_plan_spends_no_read(monkeypatch):
    _arm(monkeypatch)
    out = _read(BAD["forward ref"], turn="t-free")
    assert out["status"] == "refused"
    assert (7, "t-free") not in gw._turns


def test_armed_for_the_allowlisted_admin_it_answers_the_member_and_is_stamped(monkeypatch):
    _arm(monkeypatch)
    out = _read(_plan(EX2, ["$n3", "$n4"], "rank_exclude_top.v1"))
    assert out["status"] == "ok" and env.validate_envelope(out) == [] and out["isolated"] is True
    assert out["provider_calls"] == 0 and out["data"]["isolated"] is True
    assert all(n["isolated"] is True for n in out["data"]["nodes"])
    assert out["data"]["answer"]["text"][-1] == "Top 2: BBB, EEE."
    assert _read(_plan(EX2[:1]), user=8)["status"] == "refused"


def test_partial_and_unavailable_outcomes(monkeypatch):
    _arm(monkeypatch)
    partial = _read(_plan([EX2[0], {"id": "n2", "op": "top", "in": {"t": "$n1"}, "args": {"n": 2}}], ["$n1"]))
    assert partial["status"] == "partial"
    FIXTURES["empty"] = _table([])
    nothing = _read(_plan([{"id": "n1", "op": "t.load", "args": {"name": "nope"}}]), turn="t-u")
    assert nothing["status"] == "unavailable" and nothing["data"] is None


# ── AUDIT S2a CHANGES ───────────────────────────────────────────────────────────────────────────────────────

def test_top_takes_only_ranked_rows_and_says_it_returned_fewer():
    """AUDIT S2a item 1: 10 rows, 2 without a value, nulls last, top 10 -> the 8 ranked symbols and the note."""
    rows = [{"symbol": f"S{i}", "score": (None if i in (3, 7) else float(i))} for i in range(10)]
    ranked = _run_op("rank", _table(rows), {"by": "score", "nulls": "last"}).table
    top = O.OPS["top"].run({"t": ranked}, {"n": 10}, {})
    assert [r["symbol"] for r in top.table.rows] == ["S9", "S8", "S6", "S5", "S4", "S2", "S1", "S0"]
    assert top.counts == {"requested": 10, "returned": 8, "unranked_skipped": 2}
    assert top.notes == ["fewer rows than requested"]
    first = O.OPS["top"].run({"t": _run_op("rank", _table(rows), {"by": "score", "nulls": "first"}).table}, {"n": 3}, {})
    assert [r["symbol"] for r in first.table.rows] == ["S9", "S8", "S6"]          # nulls first are still not "top"


def test_the_kind_checks_the_role_it_is_handed(monkeypatch):
    """AUDIT S2a item 2 (after merging study-role-check): admin ok, member refused, on the kind's own ctx."""
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, "7")
    plan = _plan(EX2, ["$n3", "$n4"], "rank_exclude_top.v1")
    ok = skinds._run(plan, {"user_id": 7, "turn_id": "t", "role": "admin"})
    assert ok["status"] == "ok" and ok["data"]["answer"]["text"][-1] == "Top 2: BBB, EEE."
    for role in ("member", None, "Admin"):
        out = skinds._run(plan, {"user_id": 7, "turn_id": "t2", "role": role})
        assert out["status"] == "refused" and out["data"] is None


@pytest.mark.parametrize("nulls,words", [("last", "listed last"), ("first", "listed first"), ("drop", "left out")])
def test_the_rank_line_says_where_the_nulls_went(nulls, words):
    nodes = [EX2[0], EX2[1], {**EX2[2], "args": {**EX2[2]["args"], "nulls": nulls}}, EX2[3]]
    norm = _ok(_plan(nodes, ["$n3", "$n4"], "rank_exclude_top.v1"))
    res = X.run(norm, user_id=7, turn_id=f"t-nulls-{nulls}")
    assert f"Ranked by score; 1 without a value are {words}." in present.for_member(res, norm, res["tables"])["answer"]["text"]


def test_the_model_level_is_the_min_over_table_and_column_sources(monkeypatch):
    monkeypatch.setitem(policy.AI_USE, SRC_A, "values")
    monkeypatch.setitem(policy.AI_USE, SRC_B, "values")
    t = FIXTURES["screen"]
    assert X.model_level(t) == "values"
    t2 = O.Table(type="table", columns=t.columns + [{"key": "x", "type": "number", "source": ("fmp", "earnings")}],
                 rows=t.rows, sources=t.sources)
    assert X.model_level(t2) == "none"                       # one none column taints the whole result
    t3 = O.Table(type="table", columns=t.columns + [{"key": "y", "type": "number"}], rows=t.rows, sources=t.sources)
    assert X.model_level(t3) == "none"                       # a column with no stated source is none (default-deny)
    s = ResultStore()
    ref = s.put(7, "t", "n1", t2)
    assert s.describe(7, ref, for_model=True) == {"type": "table"}


def test_while_studies_are_off_no_caller_sees_validation_text(monkeypatch):
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, skinds.RUN_KIND)
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, skinds.RUN_KIND)
    out = _read(BAD["forward ref"])
    assert out["status"] == "refused" and out["notes"] == ["UCT Agent studies are not switched on for this account"]
    assert skinds.run_precheck(BAD["forward ref"]) == "UCT Agent studies are not switched on for this account"
