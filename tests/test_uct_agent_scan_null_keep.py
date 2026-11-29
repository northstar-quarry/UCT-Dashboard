"""H-a — an Agent exclusion keeps the stocks whose earnings date is unknown, and says how many.

"Exclude stocks with earnings this week" reaches `screen.run` as `days_to_earnings gt 5`. Before the fix the flat
clause dropped every stock with no known date, silently. Real screener snapshot (tmp), the real gateway, the real
`query.run_scan` / `preview_count` / `coverage_for`; no model, no provider.
"""
from __future__ import annotations

import json
import math
import pathlib

import pytest

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway

_ROW = {"company": "Co", "sector": "Technology", "price": 50.0, "chg_pct_1d": 1.0, "vol_ratio": 1.0,
        "rsi14": 50, "market_cap": 5e9, "bars_asof": 20261030, "snapshot_date": "2026-10-31",
        "security_type": "Common Stock", "avg_dollar_vol_30d": 5e7}
# 10 report within 5 days (0..4 → excluded), 20 report later (10..29 → kept), 12 have no known date (kept, said)
SOON = [dict(_ROW, ticker=f"S{i:02d}", days_to_earnings=i, market_cap=9e9 + i) for i in range(5)] + \
       [dict(_ROW, ticker=f"R{i:02d}", days_to_earnings=i % 5, market_cap=8e9 + i) for i in range(5)]
LATER = [dict(_ROW, ticker=f"L{i:02d}", days_to_earnings=10 + i, market_cap=6e9 + i) for i in range(20)]
NODATE = [dict(_ROW, ticker=f"N{i:02d}", days_to_earnings=None, market_cap=7e9 + i) for i in range(12)]
# the boundary: reports in exactly 5 days. `gt 5` excludes it, `gte 5` keeps it (AUDIT: an off-by-one in the
# complement, gt → lt, must fail here)
EDGE = [dict(_ROW, ticker="E05", days_to_earnings=5, market_cap=5.5e9)]
EXCLUDE_WEEK = {"filters": [{"key": "days_to_earnings", "op": "gt", "min": 5}]}


@pytest.fixture
def snap(tmp_path, monkeypatch):
    from api.services.screener import snapshot_db
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    snapshot_db.init_db()
    snapshot_db.upsert_rows(SOON + LATER + NODATE + EDGE)
    monkeypatch.setenv("UCT_AGENT_DATA", "1")
    monkeypatch.setenv(gateway.KINDS_ENV, ",".join(gateway.registry().names()))
    monkeypatch.setenv("UCT_AGENT_SCAN", "1")
    gateway._reset_for_test()
    yield snapshot_db
    gateway._reset_for_test()


def _read(kind, params, turn):
    return gateway.read(kind, params, user_id="admin-1", turn_id=turn, purpose="scan")


def test_repro_exclusion_keeps_stocks_with_no_known_earnings_date_and_says_so(snap, monkeypatch):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    out = _read("screen.run", {"spec": EXCLUDE_WEEK, "limit": 50}, "hfa-1")
    assert env.validate_envelope(out) == []
    assert out["status"] in ("ok", "partial")
    syms = {r["symbol"] for r in out["data"]["rows"]}
    assert out["data"]["total_matches"] == 32                      # 20 later + 12 unknown, never 20
    assert {f"N{i:02d}" for i in range(12)} <= syms                # the unknowns are KEPT
    assert not syms & {r["ticker"] for r in SOON}                  # the known near-term reporters are excluded
    assert any("12 stocks with no known earnings date were kept" in n for n in out["notes"])
    # the unknowns are an answer here, not "could not be decided"
    assert out["coverage"]["not_computable"] == 0


def test_count_agrees_with_run(snap, monkeypatch):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    c = _read("screen.count", {"spec": EXCLUDE_WEEK}, "hfa-2")
    assert c["data"]["count"] == 32
    assert any("12 stocks with no known earnings date were kept" in n for n in c["notes"])


def test_order_is_the_screeners_own_over_kept_and_known_rows(snap, monkeypatch):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    out = _read("screen.run", {"spec": EXCLUDE_WEEK, "limit": 5}, "hfa-3")
    # market cap desc: the unknowns (7e9+) outrank the later reporters (6e9+); the SQL orders before the cap
    assert [r["symbol"] for r in out["data"]["rows"]] == ["N11", "N10", "N09", "N08", "N07"]


def test_with_grouped_criteria_off_the_dropped_unknowns_are_counted_and_said(snap, monkeypatch):
    monkeypatch.delenv("SCREENER_LOGIC_ENABLED", raising=False)
    out = _read("screen.run", {"spec": EXCLUDE_WEEK, "limit": 50}, "hfa-4")
    assert out["data"]["total_matches"] == 20
    assert any("12 stocks with no known earnings date were left out" in n for n in out["notes"])


@pytest.mark.parametrize("flt,total", [
    ({"key": "days_to_earnings", "op": "between", "min": 0, "max": 5}, 11),   # "reporting this week": inclusion
    ({"key": "days_to_earnings", "op": "gte", "min": 0}, 31),                  # "has an upcoming date": inclusion
    ({"key": "days_to_earnings", "op": "lt", "min": None, "max": 5}, 10),      # upper bound: inclusion
])
def test_inclusions_are_unchanged(snap, monkeypatch, flt, total):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    flt = {k: v for k, v in flt.items() if v is not None}
    out = _read("screen.run", {"spec": {"filters": [flt]}, "limit": 50}, f"hfa-inc-{flt['op']}")
    assert out["data"]["total_matches"] == total
    assert "unknown" not in out["data"]
    assert not any("no known earnings date" in n for n in out["notes"])


def test_an_existing_group_is_kept_and_anded(snap, monkeypatch):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    spec = {**EXCLUDE_WEEK, "logic": {"any": [{"key": "market_cap", "op": "gte", "min": 7e9}]}}
    out = _read("screen.run", {"spec": spec, "limit": 50}, "hfa-5")
    assert out["data"]["total_matches"] == 12                      # only the unknowns are >= 7e9 after the exclusion


def test_unit_plan_is_pure_and_leaves_other_filters_alone():
    from api.services.uct_agent.scan import unknowns
    spec = {"filters": [{"key": "price", "op": "gte", "min": 5}, {"key": "days_to_earnings", "op": "gte", "min": 8}]}
    run, p = unknowns.plan(spec, True)
    assert run["filters"] == [{"key": "price", "op": "gte", "min": 5}]
    assert run["logic"] == {"none": [{"key": "days_to_earnings", "op": "lt", "max": 8}]}
    assert spec["filters"][1]["key"] == "days_to_earnings"         # the input is not mutated
    same, p_off = unknowns.plan(spec, False)
    assert same is spec and p_off["mode"] == "dropped"
    assert unknowns.plan({"filters": [{"key": "price", "op": "gt", "min": 1}]}, True) == (
        {"filters": [{"key": "price", "op": "gt", "min": 1}]}, {})


# ── AUDIT follow-up: the boundary, the engine's tree limits, and one parity table for both paths ─────────────────

@pytest.mark.parametrize("op,total,edge_kept", [("gt", 32, False), ("gte", 33, True)])
def test_the_boundary_value_itself(snap, monkeypatch, op, total, edge_kept):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    spec = {"filters": [{"key": "days_to_earnings", "op": op, "min": 5}]}
    out = _read("screen.run", {"spec": spec, "limit": 50}, f"hfa-edge-{op}")
    assert out["data"]["total_matches"] == total
    assert ("E05" in {r["symbol"] for r in out["data"]["rows"]}) is edge_kept


def test_the_server_rewrites_gt_to_lte_and_runs_that_spec(snap, monkeypatch):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    from api.services.screener import query
    seen = []
    real = query.run_scan
    monkeypatch.setattr(query, "run_scan", lambda spec, **k: (seen.append(spec), real(spec, **k))[1])
    _read("screen.run", {"spec": EXCLUDE_WEEK, "limit": 5}, "hfa-shape")
    assert seen[0]["filters"] == []
    assert seen[0]["logic"] == {"none": [{"key": "days_to_earnings", "op": "lte", "max": 5}]}


_LEAF = {"key": "price", "op": "gt", "min": 1}
_GT7 = {"key": "days_to_earnings", "op": "gt", "min": 7}


@pytest.mark.parametrize("tree,mode", [
    ({"any": [{"all": [{"any": [_LEAF]}]}]}, "dropped"),          # depth 4 under a root any: no room for a level
    ({"all": [{"any": [{"all": [_LEAF]}]}]}, "kept"),             # depth 4 under a root all: appended, fits
    ({"all": [{"key": "price", "op": "gt", "min": i} for i in range(25)]}, "dropped"),   # 25 leaves: no room
])
def test_screens_at_the_engines_tree_limits_still_run(snap, monkeypatch, tree, mode):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    out = _read("screen.run", {"spec": {"filters": [_GT7], "logic": tree}, "limit": 50}, f"hfa-lim-{mode}-{len(str(tree))}")
    assert out["status"] in ("ok", "partial"), out["notes"]
    assert out["data"]["unknown"]["mode"] == mode
    if mode == "kept":
        assert out["data"]["total_matches"] == 32
        assert any("12 stocks with no known earnings date were kept" in n for n in out["notes"])
    else:
        assert out["data"]["total_matches"] == 20                       # exactly what master returned
        assert any("12 stocks with no known earnings date were left out" in n and "limit" in n for n in out["notes"])


PARITY = json.loads((pathlib.Path(__file__).resolve().parents[1] / "app/src/agent/__fixtures__/scanUnknownsParity.json")
                    .read_text(encoding="utf-8"))


def _inf(v):
    if isinstance(v, dict):
        return {k: _inf(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_inf(x) for x in v]
    return math.inf if v == "__inf__" else v


@pytest.mark.parametrize("case", PARITY["plans"], ids=[c["name"] for c in PARITY["plans"]])
def test_parity_plans(case):
    from api.services.screener import logic
    from api.services.uct_agent.scan import unknowns
    spec = _inf(case["spec"])
    run, p = unknowns.plan(spec, case["logic_on"], validate=logic.validate)
    if case["expect"] is None:
        assert p == {} and run is spec
        return
    assert p["mode"] == case["expect"]["mode"]
    if p["mode"] == "kept":
        assert run["filters"] == case["expect"]["filters"] and run["logic"] == case["expect"]["logic"]
    else:
        assert run is spec and p["why"] == case["expect"]["why"]


@pytest.mark.parametrize("case", PARITY["notes"], ids=[str(i) for i in range(len(PARITY["notes"]))])
def test_parity_notes(case):
    from api.services.uct_agent.scan import unknowns
    assert [n.rstrip(".") for n in unknowns.notes(case["plan"], case["counts"])] == case["expect"]
