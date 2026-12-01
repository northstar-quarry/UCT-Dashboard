"""Owner-session item (1b), 2026-12-01: the chart's RS column reads answered on a web FOLLOWER when, and only when,
every ask is an answer ALREADY BUILT (rs_provider peek mode: memory, then the shared rs_store, the leader's own bounds).
A miss, a bars read, a non-RS definition or a refusal hands the WHOLE request to the leader: a follower never computes,
and never answers a partial or stale set."""
from __future__ import annotations

import asyncio
import json

import pytest
from starlette.responses import Response

from api.routers import signature as sig
from api.services import web_follower_proxy as wfp, web_roles
from api.services.cache import cache
from api.services.signature import registry_defs, rs_provider

BUILT = []
BARS = []
RUN = {"n": 0}                                               # a fresh cache key space per test


def _fake_rs(sym, tf, inputs):
    """An RS-family provider shaped like the real ones: `_rs_kept` first, then (a miss) bars + compute."""
    ck = f"t-rs{RUN['n']}:{sym}:{tf}"
    hit, _tier = rs_provider._rs_kept(ck, False)
    if hit:
        return hit
    sig._fetch_bars_for_tf(sym, tf, 10)                     # the compute's first step: a bars read
    BUILT.append(sym)
    env = {"columns": {"rsLine": [1.0]}, "times": [1700000000], "asOf": 1.0, "payload": {"built_for": sym}}
    cache.set(ck, env, ttl=600)
    return env


@pytest.fixture(autouse=True)
def lane(monkeypatch):
    BUILT.clear()
    BARS.clear()
    RUN["n"] += 1
    monkeypatch.setitem(registry_defs._PROVIDERS, "rsLine", _fake_rs)
    monkeypatch.setattr(sig, "_bars_rows_shared", lambda *a, **k: BARS.append(a) or [])
    monkeypatch.setattr(rs_provider.rs_store, "get", lambda ck, max_age=None: None)
    yield
    monkeypatch.setattr(web_roles, "_role", "solo")


def _single(sym, role):
    web_roles._role = role
    try:
        return asyncio.run(sig.server_columns_route(Response(), defId="rsLine", sym=sym, tf="D", inputs="", _user={}))
    finally:
        web_roles._role = "solo"


def _batch(sym, asks, role):
    web_roles._role = role
    try:
        return asyncio.run(sig.server_columns_batch_route(Response(), sym=sym, tf="D", asks=json.dumps(asks), _user={}))
    finally:
        web_roles._role = "solo"


def _body(r):
    return json.loads(r.body) if hasattr(r, "body") and not _handed(r) else r


def _handed(r):
    return isinstance(r, Response) and r.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


def test_a_built_answer_is_identical_on_the_follower():
    leader = _body(_single("AAA", "leader"))                # the leader builds it
    assert BUILT == ["AAA"]
    follower = _body(_single("AAA", "follower"))
    assert follower == leader and BUILT == ["AAA"]          # the follower answered it, built nothing


def test_a_miss_hands_off_and_the_follower_never_computes_or_reads_bars():
    out = _single("BBB", "follower")
    assert _handed(out)
    assert BUILT == [] and BARS == []


def test_a_batch_with_one_miss_hands_off_whole():
    _single("AAA", "leader")
    asks = [{"defId": "rsLine", "inputs": {}}, {"defId": "rsLine", "inputs": {"length": 10}}]
    # same symbol, a second ask the fake keys identically -> both hits; then a symbol with no build: a miss
    assert not _handed(_batch("AAA", asks[:1], "follower"))
    assert _handed(_batch("CCC", asks[:1], "follower"))
    assert BUILT == ["AAA"]


def test_a_non_rs_definition_is_the_leaders():
    _single("AAA", "leader")
    out = _batch("AAA", [{"defId": "rsLine", "inputs": {}}, {"defId": "uct-gex-walls", "inputs": {}}], "follower")
    assert _handed(out)
    assert _handed(asyncio.run(_gex_single()))


async def _gex_single():
    web_roles._role = "follower"
    try:
        return await sig.server_columns_route(Response(), defId="uct-gex-walls", sym="AAA", tf="D", inputs="", _user={})
    finally:
        web_roles._role = "solo"


def test_a_malformed_batch_is_the_leaders():
    for asks in ("not json", "[]", json.dumps([{"defId": "rsLine"}] * (sig.COLUMNS_BATCH_MAX_ASKS + 1))):
        web_roles._role = "follower"
        try:
            out = asyncio.run(sig.server_columns_batch_route(Response(), sym="AAA", tf="D", asks=asks, _user={}))
        finally:
            web_roles._role = "solo"
        assert _handed(out), asks


def test_peek_mode_is_scoped_to_the_call():
    with rs_provider.peek_only():
        assert rs_provider.in_peek()
    assert not rs_provider.in_peek()


def test_both_routes_are_follower_routes():
    assert "HIT-ONLY" in wfp.FOLLOWER_ROUTES["/api/signature/columns"]
    assert "ALL OR NOTHING" in wfp.FOLLOWER_ROUTES["/api/signature/columns-batch"]


# ── each guard on its own (two guards that cover each other must each be proved) ─────────────────────────────────

def test_the_kept_guard_alone_stops_a_compute_that_reads_no_bars(monkeypatch):
    def no_bars_provider(sym, tf, inputs):
        hit, _t = rs_provider._rs_kept(f"t-nobars{RUN['n']}:{sym}", False)
        if hit:
            return hit
        BUILT.append(sym)                                   # computes from something other than bars
        return {"columns": {"rsLine": [1.0]}, "times": [1700000000], "asOf": 1.0}
    monkeypatch.setitem(registry_defs._PROVIDERS, "rsLine", no_bars_provider)
    assert _handed(_single("DDD", "follower"))
    assert BUILT == []


def test_the_bars_guard_alone_stops_a_provider_that_skips_the_kept_read(monkeypatch):
    def unkept_provider(sym, tf, inputs):
        sig._fetch_bars_for_tf(sym, tf, 10)                 # straight to bars, no `_rs_kept` first
        BUILT.append(sym)
        return {"columns": {"rsLine": [1.0]}, "times": [1700000000], "asOf": 1.0}
    monkeypatch.setitem(registry_defs._PROVIDERS, "rsLine", unkept_provider)
    assert _handed(_single("EEE", "follower"))
    assert BUILT == [] and BARS == []
