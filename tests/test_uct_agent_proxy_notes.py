"""RESEARCH QUALITY (owner bar 2026-12-03; notes C:/w/pl-notes/RESEARCH-QUALITY-1207.md): a research read OUTSIDE
study.run that studies a DECLARED stand-in (catalog.PROXIES: SPY for the S&P 500, ...) carries the catalog's fixed
sentence as `proxy`, so the panel can say it. Gateway level, synthetic envelopes only (no store read, no value)."""
from __future__ import annotations

import pytest

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import catalog, present

SPY_LINE = "Using SPY (S&P 500 ETF) as the S&P 500 stand-in."


def _fake(name, status="ok"):
    def fn(params, ctx):  # noqa: ARG001
        if status != "ok":
            return env.unavailable(name, params, "test", "no data")
        return env.make_envelope(name, params, status="ok", freshness="historical", as_of="2026-10-30T20:00:00Z",
                                 source="test", data={"rows": []})
    return fn


KINDS = ("history.eventStudy", "seasonality.stock", "bars.daily", "study.run")


@pytest.fixture(autouse=True)
def _gw(monkeypatch):
    reg = gw.Registry()
    for k in KINDS:
        reg.register(gw.Kind(name=k, fn=_fake(k), freshness="historical"))
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, ",".join(reg.names()))
    monkeypatch.delenv(gw.PROXY_NOTES_ENV, raising=False)
    gw._reset_for_test(reg)
    yield
    gw._reset_for_test(None)


def _read(kind, symbol, turn="t1"):
    return gw.read(kind, {"symbol": symbol}, user_id=1, turn_id=turn)


def test_off_by_default_and_unless_exactly_1(monkeypatch):
    for v in (None, "", "true", "on", " 1"):
        if v is None:
            monkeypatch.delenv(gw.PROXY_NOTES_ENV, raising=False)
        else:
            monkeypatch.setenv(gw.PROXY_NOTES_ENV, v)
        out = _read("history.eventStudy", "SPY", turn=f"t-{v}")
        assert "proxy" not in out, v
        assert set(out) == set(env._REQUIRED), v          # the envelope is exactly as before


def test_on_a_declared_stand_in_carries_the_catalog_sentence(monkeypatch):
    monkeypatch.setenv(gw.PROXY_NOTES_ENV, "1")
    for kind in catalog.PROXY_DISCLOSED_KINDS:
        assert _read(kind, "SPY")["proxy"] == SPY_LINE
    assert _read("history.eventStudy", "spy")["proxy"] == SPY_LINE                       # normalised like the loader
    assert _read("seasonality.stock", "QQQ")["proxy"] == "Using QQQ (Nasdaq-100 ETF) as the Nasdaq-100 stand-in."


def test_on_no_sentence_for_other_symbols_kinds_or_failed_reads(monkeypatch):
    monkeypatch.setenv(gw.PROXY_NOTES_ENV, "1")
    assert "proxy" not in _read("history.eventStudy", "NVDA")
    assert "proxy" not in _read("bars.daily", "SPY")          # plain quotes / ranges: no claimed substitution
    assert "proxy" not in _read("study.run", "SPY")           # its own answer says it (present.proxy_lines)
    assert "proxy" not in gw.read("history.eventStudy", {"symbols": ["SPY"]}, user_id=1, turn_id="t9")


def test_on_a_failed_read_of_a_declared_kind_carries_none(monkeypatch):
    monkeypatch.setenv(gw.PROXY_NOTES_ENV, "1")
    reg = gw.Registry()
    for k in catalog.PROXY_DISCLOSED_KINDS:
        reg.register(gw.Kind(name=k, fn=_fake(k, "unavailable"), freshness="historical"))
    monkeypatch.setenv(gw.KINDS_ENV, ",".join(reg.names()))
    gw._reset_for_test(reg)
    for k in catalog.PROXY_DISCLOSED_KINDS:
        out = _read(k, "SPY")
        assert out["status"] == "unavailable" and "proxy" not in out     # nothing was read: nothing stood in


def test_one_wording_for_study_answers_and_reads():
    plan = {"nodes": [{"id": "n1", "op": "read", "in": {"s": {"ds": "price.daily", "key": {"symbol": "SPY"}, "field": "close"}}}]}
    assert present.proxy_lines(plan) == [SPY_LINE]
    for (ds, name, value), p in catalog.PROXIES.items():
        assert catalog.proxy_sentence({**p, "symbol": value}) == f"Using {value} ({p['what']}) as the {p['stands_for']} stand-in."


def test_the_sentence_is_catalog_wording_only_never_a_value(monkeypatch):
    """The sentence is built from the catalog's declaration alone: whatever the read returned (prices, returns, dates),
    it is one of the catalog's fixed sentences, and the same with or without values in the data."""
    monkeypatch.setenv(gw.PROXY_NOTES_ENV, "1")
    allowed = {catalog.proxy_sentence({**p, "symbol": v}) for (_ds, _n, v), p in catalog.PROXIES.items()}
    reg = gw.Registry()

    def valued(params, ctx):  # noqa: ARG001
        return env.make_envelope("history.eventStudy", params, status="ok", freshness="historical",
                                 as_of="2026-10-30T20:00:00Z", source="test",
                                 data={"close": 123.45, "return": 0.0678, "study": {"text": "median +9.87%"}})
    reg.register(gw.Kind(name="history.eventStudy", fn=valued, freshness="historical"))
    monkeypatch.setenv(gw.KINDS_ENV, "history.eventStudy")
    gw._reset_for_test(reg)
    for (_ds, _n, sym), _p in catalog.PROXIES.items():
        s = _read("history.eventStudy", sym, turn=f"v-{sym}")["proxy"]
        assert s in allowed
        assert not any(v in s for v in ("123.45", "0.0678", "9.87", "2026"))


def test_declared_kinds_are_real_kinds():
    gw._reset_for_test(None)
    assert set(catalog.PROXY_DISCLOSED_KINDS) <= set(gw.registry().names())
