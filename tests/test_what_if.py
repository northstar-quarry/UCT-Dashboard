"""DROP (`api/services/what_if.py`): the slope and the past declines by hand-made prices; the paid route."""
from __future__ import annotations

import datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
from api.routers import what_if as route
from api.services import setup_history, what_if as W


def days(n, start=datetime.date(2030, 1, 1)):
    return [(start + datetime.timedelta(days=i)).isoformat() for i in range(n)]


def path(ds, change):
    out, p = {}, 100.0
    for i, d in enumerate(ds):
        p *= 1 + (change(i) if i else 0)
        out[d] = p
    return out


def zig(i):
    return 0.01 if i % 2 else -0.008


def test_the_slope_is_how_far_it_moves_for_the_market():
    ds = days(300)
    got = W.beta_of(path(ds, lambda i: 1.5 * zig(i)), path(ds, zig))
    assert got == {"beta": 1.5, "fit": 1.0, "days": W.BETA_SESSIONS}
    assert W.beta_of(path(ds, lambda i: -zig(i)), path(ds, zig))["beta"] == -1.0


def test_a_new_stock_has_no_slope_and_a_flat_one_has_zero():
    ds = days(300)
    assert W.beta_of(path(ds[-50:], zig), path(ds, zig)) == {"beta": None, "fit": None, "days": 49}
    assert W.beta_of(path(ds, lambda i: 0), path(ds, zig))["beta"] == 0.0


def test_a_past_decline_needs_both_ends():
    declines = [{"from": "2030-01-02", "to": "2030-01-04"}, {"from": "2029-01-02", "to": "2029-02-01"}]
    assert W.moves_of({"2030-01-02": 50.0, "2030-01-04": 40.0}, declines) == [-20.0, None]


@pytest.fixture
def world(monkeypatch):
    ds = days(300)
    store = {"SPY": path(ds, zig), "ZZA": path(ds, lambda i: 2 * zig(i)), "ZZB": {}, "ZZC": None}
    reads = []
    monkeypatch.setattr(W, "_closes", lambda s: reads.append(s) or store[s])
    monkeypatch.setattr(setup_history, "evening_key", lambda now: ds[-2])
    eps = [{"peak": {"date": ds[10]}, "trough": {"date": ds[20]}, "depth_pct": -12.0, "ongoing": False, "peak_at_history_start": False},
           {"peak": {"date": ds[0]}, "trough": {"date": ds[5]}, "depth_pct": -30.0, "ongoing": False, "peak_at_history_start": True}]
    market = {"status": "ok", "indexes": {setup_history.INDEX_KEY: {"state": "ok", "first": ds[0], "last": ds[-1], "episodes": eps}}}
    monkeypatch.setattr(setup_history, "_market", lambda wait: market)
    W._HELD.clear()
    return ds, reads, market


def test_one_answer_for_several_stocks_and_a_second_ask_reads_nothing(world):
    ds, reads, _ = world
    got = W.what_if(["ZZA", "ZZB", "ZZC"])
    assert got["declines"] == [{"from": ds[10], "to": ds[20], "pct": -12.0, "ongoing": False}]    # a cut-off peak is not a decline
    assert got["symbols"]["ZZA"]["beta"] == 2.0 and len(got["symbols"]["ZZA"]["moves"]) == 1
    assert got["symbols"]["ZZB"] == {"state": "not_held"} and got["symbols"]["ZZC"] == {"state": "failed"}
    reads.clear()
    W.what_if(["ZZA", "ZZB"])
    assert reads == []
    W.what_if(["ZZC"])                                                    # a failed read is tried again
    assert reads == ["ZZC"]


def test_without_the_decline_list_the_slope_still_answers(world, monkeypatch):
    monkeypatch.setattr(setup_history, "_market", lambda wait: {"status": "building"})
    got = W.what_if(["ZZA"])
    assert got["declines_state"] == "not_held" and got["symbols"]["ZZA"]["beta"] == 2.0 and got["symbols"]["ZZA"]["moves"] == []


def test_the_route_is_paid_and_bounded(world):
    app = FastAPI()
    app.include_router(route.router)
    c = TestClient(app)
    url = "/api/research/what-if?symbols="
    assert c.get(url + "ZZA").status_code == 401
    for plan, code in (("free", 402), ("pro", 200)):
        for dep in (get_current_user, get_current_user_with_plan):
            app.dependency_overrides[dep] = lambda p=plan: {"id": "u", "role": "member", "plan": p}
        assert c.get(url + "zza").status_code == code
    assert c.get(url + ",").status_code == 422
    assert c.get(url + ",".join(f"A{chr(65 + i // 26)}{chr(65 + i % 26)}" for i in range(41))).status_code == 422
