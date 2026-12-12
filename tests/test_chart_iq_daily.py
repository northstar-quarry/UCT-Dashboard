"""Chart IQ daily loop (api/services/chart_iq/daily.py + api/routers/chart_iq_daily.py): roadmap items 6 and 7.

Synthetic state rows only (the v6 contract's shape via tests/test_chart_iq_state.payload, made-up prices): no bars.db, no
auth.db, no network. Pins: the at-a-trigger list takes only pivot / key gap edge / structural S/R triggers within the ATR
reach (never a trendline), sorts by the stop's distance and never by a score, sizes at the member's risk % capped at 2%;
"what changed overnight" names the five transitions in plain words, holds a new base back until it persists 2 sessions,
caps the lines; the routes keep Chart IQ's gates and answer `held: false` when nothing is installed.
"""
from __future__ import annotations

import json
import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services.chart_iq import daily as D
from api.services.chart_iq import state as S
from tests.test_chart_iq_state import payload


def _conn(*payloads):
    c = sqlite3.connect(":memory:", check_same_thread=False)   # the routes read it from a worker thread
    S.write_rows(c, [S.row_from_payload(p) for p in payloads])
    c.commit()
    return c


def _row(**kw):
    return S.row_from_payload(payload(**kw))


# ------------------------------------------------------------------------------------------------------ candidates

def test_pivot_within_half_an_atr_is_a_candidate_and_one_farther_is_not():
    near = _row(close=100.0, trigger=101.0)            # 0.5 ATR (atr 2.0)
    far = _row(close=100.0, trigger=101.2)             # 0.6 ATR
    assert [c["kind"] for c in D.candidates(near)] == ["pivot"]
    assert [c for c in D.candidates(far) if c["kind"] == "pivot"] == []
    assert D.candidates(far, max_dist_atr=1.0)[0]["kind"] == "pivot"


def test_a_fired_or_missing_trigger_is_not_a_pivot_candidate():
    assert [c for c in D.candidates(_row(trig_state="fired")) if c["kind"] == "pivot"] == []
    assert [c for c in D.candidates(_row(trigger=None, pattern_id=None)) if c["kind"] == "pivot"] == []


def test_gap_edge_over_the_close_is_a_candidate_a_gap_under_it_is_not():
    over = _row(close=100.0, trigger=None, pattern_id=None, resistance=None, gap=(100.8, 103.0))
    under = _row(close=100.0, trigger=None, pattern_id=None, resistance=None, gap=(97.0, 99.0))
    c = D.candidates(over)
    assert [x["kind"] for x in c] == ["gap"] and c[0]["price"] == 100.8 and "low edge" in c[0]["label"]
    assert D.candidates(under) == []


def test_only_a_structural_resistance_is_an_sr_candidate():
    plain = _row(close=100.0, trigger=None, pattern_id=None, gap=None, resistance=100.6)
    assert D.candidates(plain) == []                   # the fixture's resistance carries no detail.structural
    p = payload(close=100.0, trigger=None, pattern_id=None, gap=None, resistance=100.6)
    p["areas"]["sr"][1]["detail"] = {"structural": "pressing"}
    c = D.candidates(S.row_from_payload(p))
    assert [x["kind"] for x in c] == ["sr"] and c[0]["label"] == "pressing level"


def test_no_trendline_kind_exists():
    assert "trend" not in D.ALL_KINDS and "trendline" not in D.ALL_KINDS
    p = payload(close=100.0, trigger=None, pattern_id=None, gap=None, resistance=None)
    p["areas"]["trend"] = [{"id": "trend:1", "area": "trend", "type": "line", "role": "resistance", "label": "Downtrend line",
                            "price": 100.4, "status": "active", "detail": {}}]
    assert D.candidates(S.row_from_payload(p), kinds=D.ALL_KINDS) == []


def test_setup_kind_is_opt_in():
    p = payload(close=100.0, trigger=101.0)
    p["plan"]["trigger"]["source"] = "setup"
    r = S.row_from_payload(p)
    assert [c for c in D.candidates(r) if c["kind"] == "setup"] == []
    assert D.candidates(r, kinds=D.ALL_KINDS)[0]["kind"] == "setup"


# ---------------------------------------------------------------------------------------------------- at_trigger list

def test_list_is_sorted_by_stop_tightness_not_by_any_score():
    c = _conn(payload("AAA", stop_pct=3.0, rs=99), payload("BBB", stop_pct=1.0, rs=10), payload("CCC", trigger=104.0),
              payload("EEE", trend="Downtrend", tone="down"))
    got = D.at_trigger(db=c)
    assert got["held"] and got["asof"] == "2026-11-30"
    tick = [r["ticker"] for r in got["rows"]]
    assert tick == ["BBB", "AAA"]                      # tighter stop first, whatever the RS; CCC too far; EEE downtrend
    assert got["rows"][0]["stop_pct"] < got["rows"][1]["stop_pct"]


def test_size_is_risk_over_stop_capped_and_risk_capped_at_two():
    c = _conn(payload("AAA", close=100.0, trigger=101.0, stop_pct=0.0))
    r = D.at_trigger(db=c, risk_pct=1.0)["rows"][0]
    # stop 100.00 under the 101.00 trigger: 0.99% -> 1% / 0.99% = 101% of the account, capped at 25
    assert r["stop_pct"] == pytest.approx(0.99, abs=0.01) and r["size_pct"] == 25.0 and r["size_capped"]
    c2 = _conn(payload("AAA", close=100.0, trigger=101.0, stop_pct=9.0))
    r2 = D.at_trigger(db=c2, risk_pct=1.0)["rows"][0]
    assert r2["size_pct"] == pytest.approx(100 * 1.0 / r2["stop_pct"], abs=0.1) and not r2["size_capped"]
    assert D.at_trigger(db=c2, risk_pct=5.0)["risk_pct"] == 2.0
    assert D.at_trigger(db=c2, risk_pct=-1)["risk_pct"] == 1.0


def test_rows_carry_heat_er_and_stretch_facts():
    p = payload("AAA")
    p["plan"]["atr_pct"] = 9.1
    p["context"]["stretch"] = {"ema20": {"value": 95.0, "pct": 5.26, "atr": 2.5}}
    r = D.at_trigger(db=_conn(p))["rows"][0]
    assert r["atr_pct"] == 9.1 and r["heat"] is True and r["er_days"] == 30
    assert r["stretch_pct"] == 5.26 and r["stretch_atr"] == 2.5 and r["rs_rating"] == 91


def test_tickers_restrict_the_list_and_an_empty_table_is_not_held():
    c = _conn(payload("AAA"), payload("BBB"))
    assert [r["ticker"] for r in D.at_trigger(db=c, tickers=["bbb"])["rows"]] == ["BBB"]
    empty = sqlite3.connect(":memory:")
    got = D.at_trigger(db=empty)
    assert got["held"] is False and got["rows"] == []


@pytest.mark.parametrize("word", ["odds", "probability", "win rate", "score", "confidence"])
def test_the_list_and_the_changes_carry_no_odds(word):
    c = _conn(payload("AAA", asof="2026-11-27", close=100.0), payload("AAA", asof="2026-11-30", close=102.0))
    blob = json.dumps([D.at_trigger(db=c), D.overnight(["AAA"], db=c)]).lower()
    assert word not in blob


# ------------------------------------------------------------------------------------------------ what changed (7)

def _three(ticker, z, a, b):
    return [payload(ticker, asof="2026-11-26", **z), payload(ticker, asof="2026-11-27", **a),
            payload(ticker, asof="2026-11-30", **b)]


def test_support_lost_and_pivot_crossed_in_plain_words():
    c = _conn(*_three("LOS", {}, dict(close=100.0, support=98.0), dict(close=97.0, support=95.0, trigger=None)),
              *_three("PIV", {}, dict(close=100.0, trigger=101.0), dict(close=102.0, trigger=101.0, trig_state="fired")))
    got = D.overnight(["LOS", "PIV"], db=c)
    texts = [l["text"] for l in got["lines"]]
    assert "LOS closed under 98.00 support" in texts
    assert "PIV closed over its Flat base pivot 101.00" in texts
    assert got["asof"] == "2026-11-30" and got["prev"] == "2026-11-27"


def test_new_pattern_needs_two_sessions():
    one_day = _three("ONE", dict(pattern_id=None, trigger=None), dict(pattern_id=None, trigger=None), {})
    two_days = _three("TWO", dict(pattern_id=None, trigger=None), {}, {})
    c = _conn(*one_day, *two_days)
    kinds = {(l["ticker"], l["kind"]) for l in D.overnight(["ONE", "TWO"], db=c, max_lines=20)["lines"]}
    assert ("TWO", "pattern_new") in kinds and ("ONE", "pattern_new") not in kinds


def test_new_pattern_is_never_claimed_with_only_two_sessions_held():
    c = _conn(payload("TWO", asof="2026-11-27", pattern_id=None, trigger=None), payload("TWO", asof="2026-11-30"))
    assert [l for l in D.overnight(["TWO"], db=c)["lines"] if l["kind"] == "pattern_new"] == []


def test_gap_tagged_and_trigger_armed():
    # TAG: closed over the 99.0-99.5 gap the session before (100.0), the newest bar (low 99.0) traded into it
    # ARM: the session before had its pivot 2 ATR away, now 0.5 ATR
    c = _conn(*_three("TAG", {}, dict(close=100.0, trigger=None, pattern_id=None), dict(close=100.0, trigger=None,
                                                                                         pattern_id=None)),
              *_three("ARM", {}, dict(close=100.0, trigger=104.0, gap=None), dict(close=100.0, trigger=101.0, gap=None)))
    lines = D.overnight(["TAG", "ARM"], db=c, max_lines=20)["lines"]
    kinds = {(l["ticker"], l["kind"]) for l in lines}
    assert ("TAG", "gap_tagged") in kinds and ("ARM", "trigger_armed") in kinds
    assert any(l["text"].startswith("ARM is within half an ATR of the Flat base pivot 101.00") for l in lines)


def test_no_change_is_no_line():
    c = _conn(*_three("SAM", {}, dict(close=100.0, trigger=101.0), dict(close=100.0, trigger=101.0)))
    assert [l for l in D.overnight(["SAM"], db=c)["lines"] if l["kind"] != "gap_tagged"] == []


def test_five_lines_by_default_positions_first_inside_a_kind():
    ps = []
    for t in ("AA", "BB", "CC", "DD", "EE", "FF", "GG"):
        ps += _three(t, {}, dict(close=100.0, support=98.0, gap=None), dict(close=97.0, support=95.0, trigger=None, gap=None))
    c = _conn(*ps)
    got = D.overnight(["AA", "BB", "CC", "DD", "EE", "FF", "GG"], held=["GG"], db=c)
    assert len(got["lines"]) == 5 and got["more"] >= 2
    assert got["lines"][0]["ticker"] == "GG" and got["lines"][0]["position"] is True


def test_cells_name_the_base_and_the_distance_to_its_trigger():
    c = _conn(payload("AAA", close=100.0, trigger=102.0))
    cell = D.cells(["aaa", "zzz"], db=c)
    assert set(cell) == {"AAA"} and cell["AAA"]["to_trigger_pct"] == 2.0 and cell["AAA"]["text"].startswith("Flat base")


# ------------------------------------------------------------------------------------------------------------ routes

ADMIN = {"id": "a1", "role": "admin", "plan": "pro"}
MEMBER = {"id": "m1", "role": "member", "plan": "pro"}


@pytest.fixture
def routes(monkeypatch):
    from api.middleware.auth_middleware import get_current_user_with_plan
    from api.routers import chart_iq as R
    from api.routers import chart_iq_daily as RD
    monkeypatch.delenv("CHART_IQ_ENABLED", raising=False)
    monkeypatch.delenv("CHART_IQ_MEMBERS_ENABLED", raising=False)
    monkeypatch.setattr(D, "_CACHE", {})
    conn = _conn(*_three("AAA", {}, dict(close=100.0, support=98.0), dict(close=97.0, support=95.0, trigger=None)),
                 payload("BBB", stop_pct=1.0))
    monkeypatch.setattr(S, "_open", lambda db: (conn, False))
    monkeypatch.setattr(D, "member_tickers", lambda uid: (("AAA",), ("BBB",)))
    monkeypatch.setattr(R, "is_paid_user", lambda u: True)

    def make(user):
        app = FastAPI()
        app.include_router(R.router)           # main.py's order: the ticker route first, the daily paths still reach RD
        app.include_router(RD.router)
        app.dependency_overrides[get_current_user_with_plan] = lambda: user
        return TestClient(app)
    return make


def test_routes_are_404_while_chart_iq_is_off_and_admin_only_without_members(routes, monkeypatch):
    for path in ("/api/chart-iq/daily/setups", "/api/chart-iq/daily/overnight", "/api/chart-iq/daily/cells?tickers=A"):
        assert routes(ADMIN).get(path).status_code == 404
    monkeypatch.setenv("CHART_IQ_ENABLED", "1")
    assert routes(ADMIN).get("/api/chart-iq/daily/setups").status_code == 200
    assert routes(MEMBER).get("/api/chart-iq/daily/setups").status_code == 404
    monkeypatch.setenv("CHART_IQ_MEMBERS_ENABLED", "1")
    assert routes(MEMBER).get("/api/chart-iq/daily/setups").status_code == 200


def test_setups_route_answers_the_list_at_the_members_risk(routes, monkeypatch):
    monkeypatch.setenv("CHART_IQ_ENABLED", "1")
    j = routes(ADMIN).get("/api/chart-iq/daily/setups?risk=0.5&kinds=pivot,trend").json()
    assert j["held"] and j["risk_pct"] == 0.5 and j["kinds"] == ["pivot"]
    assert [r["ticker"] for r in j["rows"]] == ["BBB"]
    assert routes(ADMIN).get("/api/chart-iq/daily/setups?risk=3").json()["risk_pct"] == 2.0
    mine = routes(ADMIN).get("/api/chart-iq/daily/setups?mine=1").json()
    assert {r["ticker"] for r in mine["rows"]} <= {"AAA", "BBB"}


def test_overnight_route_reads_the_members_names_and_caps_lines(routes, monkeypatch):
    monkeypatch.setenv("CHART_IQ_ENABLED", "1")
    j = routes(ADMIN).get("/api/chart-iq/daily/overnight").json()
    assert j["held"] and any(l["text"] == "AAA closed under 98.00 support" for l in j["lines"])
    assert routes(ADMIN).get("/api/chart-iq/daily/overnight?lines=50").status_code == 422
    asked = routes(ADMIN).get("/api/chart-iq/daily/overnight?tickers=bbb,;drop").json()
    assert asked["names"] == 1


def test_daily_paths_are_not_captured_by_the_ticker_route(routes, monkeypatch):
    monkeypatch.setenv("CHART_IQ_ENABLED", "1")
    from api.services.chart_iq import pipeline
    monkeypatch.setattr(pipeline, "analyze_v6", lambda *a, **k: pytest.fail("the engine ran for a daily path"))
    assert "rows" in routes(ADMIN).get("/api/chart-iq/daily/setups").json()


def test_nothing_installed_is_held_false(monkeypatch):
    monkeypatch.delenv("CHART_IQ_V6_PACK_ENABLED", raising=False)
    monkeypatch.setattr(D, "_CACHE", {})
    assert D.at_trigger()["held"] is False and D.overnight(["AAA"])["held"] is False and D.cells(["AAA"]) == {}


# ── the paid gate: its own function, the same answer as Chart IQ's for every viewer ──────────────────────────

@pytest.mark.parametrize("viewer", [
    {"id": "1", "role": "user", "plan": None},
    {"id": "1", "role": "user", "plan": "free"},
    {"id": "1", "role": "user", "plan": "pro", "subscription_status": "active"},
    {"id": "1", "role": "user", "plan": "pro", "status": "active"},
    {"id": "1", "role": "user", "plan": "pro", "status": "canceled"},
    {"id": "1", "role": "member", "plan": "lifetime", "status": "active"},
    {"id": "1", "role": "admin", "plan": None},
    {},
])
def test_the_daily_paid_gate_answers_every_viewer_as_chart_iqs_own_gate_does(viewer):
    from fastapi import HTTPException
    from api.routers import chart_iq, chart_iq_daily

    def answer(gate):
        try:
            return gate(dict(viewer)), None
        except HTTPException as exc:
            return None, (exc.status_code, exc.detail)

    (ours, refused), (theirs, their_refusal) = answer(chart_iq_daily.require_paid), answer(chart_iq.require_paid)
    assert ours == theirs and (refused is None) == (their_refusal is None)
    if refused:
        assert refused[0] == their_refusal[0] == 402 and refused[1] != their_refusal[1]


def test_the_parity_above_sees_both_a_refused_and_an_allowed_viewer():
    from api.middleware.auth_middleware import is_paid_user
    assert is_paid_user({"id": "1", "role": "admin", "plan": None}) and not is_paid_user({"id": "1", "role": "user", "plan": None})


def test_every_daily_route_is_behind_the_paid_gate():
    from api.routers import chart_iq_daily
    assert len(chart_iq_daily.router.routes) == 3
    for r in chart_iq_daily.router.routes:
        assert chart_iq_daily.require_paid in [d.call for d in r.dependant.dependencies], r.path
