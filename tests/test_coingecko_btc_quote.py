"""CoinGecko as the FIRST Bitcoin quote source (2026-12-03, register T-110), with labelled fallbacks.

The chain on the dashboard strip (`/api/snapshot`'s `futures.BTC`): CoinGecko -> FMP (`crypto_bars.quote`) ->
Yahoo, each answer naming its `source`. With no `COINGECKO_API_KEY` the strip is exactly what it was: Yahoo only,
no `source` field, and CoinGecko and FMP are never asked. No network: every HTTP answer here is a fake.
"""
from __future__ import annotations

import logging

import pytest
import requests

from api import crypto_bars
from api.services import coingecko as cg
from api.services import massive
from api.services import provider_licensing_class as plc
from api.services.uct_agent.marketdata import asset_quotes, crypto_quote
from api.services.uct_agent.marketdata import envelope as env

KEY = "placeholder"  # a stand-in, never a real key

#: The shape a real Pro answer has (measured on production 2026-12-03).
GOOD = {"bitcoin": {"usd": 52156, "usd_24h_change": -11.9558, "last_updated_at": 1796356506},
        "ethereum": {"usd": 1591.76, "usd_24h_change": -4.1544, "last_updated_at": 1796356518}}


class _Resp:
    def __init__(self, status=200, body=None):
        self.status_code = status
        self._body = GOOD if body is None else body

    def json(self):
        return self._body


class _HTTP:
    """Fake `coingecko._session.get`: records every call; answers from `script` (a status, an exception, or a body)."""

    def __init__(self, *script):
        self.script = list(script) or [200]
        self.calls = []

    def __call__(self, url, params=None, headers=None, timeout=None):
        self.calls.append({"url": url, "params": dict(params or {}), "headers": dict(headers or {}), "timeout": timeout})
        step = self.script[min(len(self.calls) - 1, len(self.script) - 1)]
        if isinstance(step, BaseException) or (isinstance(step, type) and issubclass(step, BaseException)):
            raise step if isinstance(step, BaseException) else step()
        if isinstance(step, dict):
            return _Resp(200, step)
        return _Resp(step)


class _Clock:
    def __init__(self, t=1_796_356_520.0):
        self.t = t

    def __call__(self):
        return self.t


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv("COINGECKO_API_KEY", raising=False)
    cg._reset_for_tests()
    clock = _Clock()
    monkeypatch.setattr(cg, "_now", clock)
    yield clock
    cg._reset_for_tests()


@pytest.fixture
def http(monkeypatch):
    def install(*script):
        h = _HTTP(*script)
        monkeypatch.setattr(cg._session, "get", h)
        return h
    return install


@pytest.fixture
def fallbacks(monkeypatch):
    """Spies on the two fallbacks so a test can say which ran."""
    seen = {"fmp": 0, "yahoo": 0}
    fmp = {"answer": {"symbol": "BTCUSD", "price": 51000.0, "change_pct": -1.5, "state": "fresh", "source": "FMP"}}

    def fake_fmp(sym):
        seen["fmp"] += 1
        assert sym == "BTCUSD"
        a = fmp["answer"]
        if isinstance(a, Exception):
            raise a
        return a

    def fake_yahoo(ticker):
        seen["yahoo"] += 1
        return {"close": 50000.0, "vwap": 50000.0, "change_pct": -2.0}

    monkeypatch.setattr(crypto_bars, "quote", fake_fmp)
    monkeypatch.setattr(massive, "_yfinance_snapshot", fake_yahoo)
    seen["fmp_answer"] = fmp
    return seen


class _FakeClient:
    def get_single_ticker_snapshot(self, ticker):
        return {"close": 600.0, "change_pct": 0.5}


@pytest.fixture
def snapshot_env(monkeypatch):
    class _NoCache:
        def get(self, _k):
            return None
    monkeypatch.setattr(massive, "cache", _NoCache())
    monkeypatch.setattr(massive, "set_by_completeness", lambda *a, **k: None)
    monkeypatch.setattr(massive, "_get_client", lambda: _FakeClient())


# ── no key: exactly today's behaviour ────────────────────────────────────────────────────────────────────────────

def test_no_key_is_yahoo_only_unlabelled_and_asks_nobody_else(http, fallbacks, snapshot_env):
    h = http(200)
    snap, src = massive._btc_strip_snapshot()
    assert src is None and snap["close"] == 50000.0
    assert h.calls == [] and fallbacks["fmp"] == 0
    data = massive.get_snapshot()
    assert "source" not in data["futures"]["BTC"]
    assert data["futures"]["BTC"] == {"price": massive._fmt_price(50000.0), "chg": "-2.00%", "css": "neg"}
    assert cg.quote("btc") is None and h.calls == []


# ── key + a good answer: CoinGecko, labelled ─────────────────────────────────────────────────────────────────────

def test_key_and_a_good_answer_serves_coingecko_labelled(monkeypatch, http, fallbacks, snapshot_env):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    h = http(200)
    data = massive.get_snapshot()
    btc = data["futures"]["BTC"]
    assert btc["source"] == "CoinGecko"
    assert btc["price"] == massive._fmt_price(52156.0) and btc["chg"] == "-11.96%" and btc["css"] == "neg"
    assert fallbacks["fmp"] == 0 and fallbacks["yahoo"] == 1          # Yahoo still prices VIX, never BTC here
    (call,) = h.calls
    assert call["url"] == "https://pro-api.coingecko.com/api/v3/simple/price"
    assert call["headers"] == {"x-cg-pro-api-key": KEY}
    assert KEY not in call["url"] and KEY not in str(call["params"])
    assert call["params"]["ids"].split(",")[:2] == ["bitcoin", "ethereum"]
    assert call["params"]["include_24hr_change"] == "true" and call["params"]["include_last_updated_at"] == "true"


def test_the_provider_result_is_stamped_with_coingecko_provenance(monkeypatch, http):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    http(200)
    res = cg.get_simple_price(["bitcoin", "ethereum"])
    assert res.provenance.vendor == "coingecko" and res.licensing_class == "LA"
    assert res.provenance.source_observed_at == 1796356518.0
    q = cg.quote("eth")
    assert q["price"] == 1591.76 and q["source"] == "CoinGecko" and q["as_of"] == 1796356518.0


# ── CoinGecko fails: FMP, labelled; both fail: Yahoo, labelled ───────────────────────────────────────────────────

@pytest.mark.parametrize("failure", [429, 500, 401, requests.exceptions.Timeout, requests.exceptions.ConnectionError,
                                     {"bitcoin": {}}],
                         ids=["429", "500", "401", "timeout", "network", "no-price"])
def test_a_coingecko_failure_falls_to_fmp_labelled(monkeypatch, http, fallbacks, failure):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    http(failure)
    snap, src = massive._btc_strip_snapshot()
    assert src == "FMP" and snap["close"] == 51000.0 and snap["change_pct"] == -1.5
    assert fallbacks["fmp"] == 1 and fallbacks["yahoo"] == 0


@pytest.mark.parametrize("fmp_answer", [
    {"price": None, "state": "failed"},
    {"price": None, "state": "warming"},
    {"price": 49000.0, "state": "failed"},                  # a last price after a failed read is not served
    RuntimeError("fmp down"),
], ids=["failed", "warming", "failed-with-old-price", "raises"])
def test_both_failing_falls_to_yahoo_labelled(monkeypatch, http, fallbacks, snapshot_env, fmp_answer):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    http(503)
    fallbacks["fmp_answer"]["answer"] = fmp_answer
    snap, src = massive._btc_strip_snapshot()
    assert src == "Yahoo" and snap["close"] == 50000.0
    cg._reset_for_tests()
    assert massive.get_snapshot()["futures"]["BTC"]["source"] == "Yahoo"


def test_nothing_priced_is_the_empty_leg_with_no_label(monkeypatch, http, fallbacks, snapshot_env):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    http(503)
    fallbacks["fmp_answer"]["answer"] = {"price": None, "state": "failed"}
    monkeypatch.setattr(massive, "_yfinance_snapshot", lambda t: {})
    assert massive.get_snapshot()["futures"]["BTC"] == {"price": "—", "chg": "—", "css": ""}


# ── budget: the cache, one in flight, back-off, the daily cap ────────────────────────────────────────────────────

def test_a_second_read_inside_the_window_spends_no_call(monkeypatch, http, _clean):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    h = http(200)
    assert cg.quote("btc")["price"] == 52156.0
    _clean.t += cg.QUOTE_TTL_S - 1
    assert cg.quote("btc")["price"] == 52156.0 and cg.quote("eth")["price"] == 1591.76
    assert len(h.calls) == 1
    _clean.t += 2                                           # the window has passed
    cg.quote("btc")
    assert len(h.calls) == 2


def test_after_a_failure_nothing_is_asked_until_the_back_off_passes(monkeypatch, http, _clean):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    h = http(429, 200)
    assert cg.quote("btc") is None and len(h.calls) == 1
    _clean.t += cg.RATE_LIMITED_BACKOFF_S - 1
    assert cg.quote("btc") is None and len(h.calls) == 1
    _clean.t += 2
    assert cg.quote("btc")["price"] == 52156.0 and len(h.calls) == 2


def test_the_daily_cap_stops_calls(monkeypatch, http, _clean):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    monkeypatch.setattr(cg, "DAILY_CALL_CAP", 2)
    h = http(200)
    for _ in range(4):
        cg.quote("btc")
        _clean.t += cg.QUOTE_TTL_S + 1
    assert len(h.calls) == 2


def test_the_key_never_reaches_a_message_or_a_log(monkeypatch, http, caplog):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    for failure in (429, 401, 500, requests.exceptions.ConnectionError(f"boom https://x/?k={KEY}")):
        cg._reset_for_tests()
        http(failure)
        with caplog.at_level(logging.DEBUG):
            assert cg.quote("btc") is None
        with pytest.raises(cg._pe.ProviderError) as ei:
            cg._get_raw("/simple/price", {})
        assert KEY not in str(ei.value) and ei.value.__cause__ is None
    assert KEY not in caplog.text


# ── licensing ────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_display_row_and_the_ai_row_are_both_licensed():
    e = plc.entry_for("coingecko", "crypto")
    assert e.licensing_class == "LA" and e.register_row == "T-110" and "Data provided by CoinGecko" in e.note
    ai = plc.entry_for("coingecko", "ai_processing")
    assert ai.licensing_class == "LA" and ai.register_row == "T-111"   # ruled 2026-12-04 (owner delegation)
    assert cg.ATTRIBUTION == "Data provided by CoinGecko"


# ── the UCT Agent's crypto.quote ─────────────────────────────────────────────────────────────────────────────────

def test_the_agent_declines_while_ai_use_is_not_in_force(monkeypatch, http):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    monkeypatch.setitem(plc._TABLE, ("coingecko", "ai_processing"), plc.LicensingClassEntry("U", "test", "T-111"))
    h = http(200)
    out = crypto_quote.read_crypto_quote({"asset": "btc"}, {})
    assert out["status"] == "refused" and out["data"] is None and h.calls == []


def test_the_agent_serves_coingecko_once_the_ai_row_moves(monkeypatch, http):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    monkeypatch.setitem(plc._TABLE, ("coingecko", "ai_processing"), plc.LicensingClassEntry("LA", "test", "T-111"))
    h = http(200)
    out = crypto_quote.read_crypto_quote({"asset": "btc"}, {})
    assert env.validate_envelope(out) == []
    assert out["status"] == "ok" and out["source"] == "coingecko" and out["provider_calls"] == 1
    assert out["data"]["value"] == 52156.0 and out["data"]["change_pct"] == -11.9558 and out["data"]["unit"] == "USD"
    assert out["as_of"] == "2026-12-04T03:55:06Z" and out["freshness"] == "live"
    assert "coingecko" in out["notes"][0]
    eth = crypto_quote.read_crypto_quote({"asset": "eth"}, {})
    assert eth["data"]["value"] == 1591.76 and eth["provider_calls"] == 0 and len(h.calls) == 1
    sol = crypto_quote.read_crypto_quote({"asset": "sol"}, {})        # not in this answer: honest unavailable
    assert sol["status"] == "unavailable" and sol["data"] is None


def test_an_old_coingecko_time_is_served_delayed_with_its_age(monkeypatch, http, _clean):
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    monkeypatch.setitem(plc._TABLE, ("coingecko", "ai_processing"), plc.LicensingClassEntry("LA", "test", "T-111"))
    _clean.t = 1796356506 + 600
    http(200)
    out = crypto_quote.read_crypto_quote({"asset": "btc"}, {})
    assert out["freshness"] == "delayed" and out["delay_s"] == 600 and env.validate_envelope(out) == []


def test_the_agent_never_names_a_display_only_or_unlicensed_crypto_row():
    pairs = [(v, c) for v, c, _f in crypto_quote.SOURCES]
    assert ("fmp", "crypto") not in pairs and ("coingecko", "crypto") not in pairs
    assert pairs[0] == ("coingecko", "ai_processing")
    assert asset_quotes.licensed_source(crypto_quote.SOURCES) is not None   # T-111 in force since 2026-12-04
