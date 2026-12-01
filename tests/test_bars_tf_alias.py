"""A bars request's tf resolves BEFORE any fetch (2026-11-30: `/api/bars/SPY?tf=1m` reached the cold path, took the
daily branch, failed `float - str` on every poll and answered 503 "warming" forever). Canonical values pass, an
unambiguous alias maps to its canonical value, and anything else, the ambiguous "1m" included, is a 400 with no fetch."""
import json

import pytest

import api.bars_api_main as bam
from api.routers import bars as bars_router
from api.services.bars_tf import CANONICAL, canonical_tf


@pytest.mark.parametrize("tf", CANONICAL)
def test_the_canonical_values_pass_unchanged(tf):
    assert canonical_tf(tf) == tf


@pytest.mark.parametrize("raw,want", [("5m", "5"), ("15M", "15"), ("30min", "30"), ("1h", "60"), ("60m", "60"),
                                      ("1min", "1"), ("1d", "D"), ("d", "D"), ("1W", "W"), ("1mo", "M"),
                                      (" 5 ", "5")])
def test_an_unambiguous_alias_maps_to_its_canonical_value(raw, want):
    assert canonical_tf(raw) == want


@pytest.mark.parametrize("raw", ["1m", "1M", "m", "240", "4h", "", "all", "2", None, 5])
def test_an_ambiguous_or_unknown_tf_names_nothing(raw):
    assert canonical_tf(raw) is None


@pytest.fixture
def impl_calls(monkeypatch):
    calls = []

    def fake_impl(ticker, tf, *a, **k):
        calls.append(tf)
        return {"ticker": ticker, "tf": tf, "bars": []}

    monkeypatch.setattr(bars_router, "_serve_bars_impl", fake_impl)
    return calls


def test_serve_bars_refuses_1m_with_a_400_and_never_reaches_the_serve(impl_calls):
    resp = bars_router.serve_bars("SPY", "1m", 200)
    assert resp.status_code == 400
    body = json.loads(resp.body)
    assert body["detail"] == "unsupported tf" and body["tf"] == "1m"
    assert resp.headers["cache-control"] == "no-store"
    assert impl_calls == []


def test_serve_bars_serves_an_alias_as_its_canonical_tf(impl_calls):
    out = bars_router.serve_bars("SPY", "5m", 200)
    assert impl_calls == ["5"] and out["tf"] == "5"


def _bars_route():
    app = bam._build_app()
    return next(r.endpoint for r in app.routes if getattr(r, "path", None) == "/api/bars/{ticker}")


def test_the_bars_api_route_answers_400_before_any_handoff(monkeypatch):
    seen = []
    monkeypatch.setattr(bam, "_served_here_or_by_leader", lambda path, q, fn: seen.append(q) or {"ok": 1})
    route = _bars_route()
    resp = route("SPY", tf="1m", bars=200)
    assert resp.status_code == 400
    assert seen == []


def test_the_bars_api_route_hands_off_the_canonical_tf(monkeypatch):
    seen = []
    monkeypatch.setattr(bam, "_served_here_or_by_leader", lambda path, q, fn: seen.append(q) or {"ok": 1})
    route = _bars_route()
    assert route("SPY", tf="1h", bars=200) == {"ok": 1}
    assert seen[0]["tf"] == "60"
