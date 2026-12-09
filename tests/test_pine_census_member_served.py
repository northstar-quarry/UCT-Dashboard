"""The census PRODUCTION lane as production runs it (2026-12-09): `coverage_map.member_served`.

Synthetic rows only (no script text): the predicate reads door rows and an admission answer."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools", "pine_coverage"))
import coverage_map as CM  # noqa: E402

IND = {"features": set(), "orders": []}
STRAT_ORDERS = {"features": {"strategy-decl"}, "orders": ["strategy.entry"]}
ADMITTED = {"status": "capability", "missing": [], "historyOnly": False}


def host(clean):
    return {"clean": clean, "attached": clean, "steps": [{"lane": "host" if clean else None}]}


def rt(**over):
    st = {"lane": "runtime", "attached": True, "installed": True, "lossVerdict": "clean", "withheldPaints": 0,
          "withheldObjects": False, "refusals": [{"guard": "pine:state", "line": 8}]}
    st.update(over)
    return {"attached": True, "clean": False, "steps": [st]}


def test_host_clean_is_served_whatever_the_runtime_says():
    assert CM.member_served(host(True), rt(lossVerdict="partial"), IND, None, None) is True


def test_runtime_own_clean_and_admitted_is_served_despite_the_host_refusal_it_replaced():
    assert CM.member_served(host(False), rt(), IND, None, ADMITTED) is True


def test_not_admitted_killed_or_unknown_is_not_served():
    for adm in ({"status": "not-admitted", "missing": ["x"]}, {"status": "killed", "missing": []}, None):
        assert CM.member_served(host(False), rt(), IND, None, adm) is False, adm


def test_closed_bar_history_only_is_not_served_on_a_forming_chart():
    assert CM.member_served(host(False), rt(), IND, None, dict(ADMITTED, historyOnly=True)) is False


def test_runtime_result_must_itself_be_clean():
    for bad in (dict(lossVerdict="partial"), dict(withheldPaints=1), dict(withheldObjects=True),
                dict(installed=False), dict(lane="host"),
                dict(refusals=[{"guard": "runtime:conditional-history"}])):
        assert CM.member_served(host(False), rt(**bad), IND, None, ADMITTED) is False, bad


def test_an_order_placing_strategy_is_never_served_by_the_runtime_branch():
    assert CM.member_served(host(False), rt(), STRAT_ORDERS, None, ADMITTED) is False


def test_assemble_rewrites_production_rows_and_keeps_the_host_verdict(tmp_path):
    import json
    import census_full as CF
    src = tmp_path / "s.pine"
    src.write_text("//@version=5\nindicator('synthetic')\nvar float x = 0.0\nx := nz(x[1]) + close\nplot(x)\n",
                   encoding="utf-8")
    line = lambda r: json.dumps(r) + "\n"  # noqa: E731
    rows = {"a": line(host(False)), "b": line(host(True)), "c": line(host(False))}
    out = CF.member_served_rows(rows, {"a": rt(), "c": rt(lossVerdict="partial")},
                                {"a": str(src), "b": str(src), "c": str(src)})
    a, b, c = (json.loads(out[k]) for k in "abc")
    assert (a["clean"], a["cleanHostOnly"], a["servedBy"]) == (True, False, "runtime")
    assert (b["clean"], b["cleanHostOnly"], b["servedBy"]) == (True, True, "host")
    assert (c["clean"], c["cleanHostOnly"], c["servedBy"]) == (False, False, None)
