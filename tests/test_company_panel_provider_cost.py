"""Provider-call-count guards for the Company Panel.

These are COST tests. They assert how many times a provider is called, not what
comes back — a regression here does not break a feature, it quietly multiplies
the bill. Each one encodes a duplicate-call bug found by tracing a real user
journey on 7 Sep 2026.

Traced cold cost for one previously-unseen symbol, all five tabs:
    before   ~20 provider calls (FMP 13, Finnhub 7)
    after    ~11 provider calls
9 of the 20 were the same request repeated.
"""

from __future__ import annotations

import types
from collections import Counter

import pytest


class _Result:
    """Minimal stand-in for fmp_client's ProviderResult envelope."""

    def __init__(self, value):
        self.value = value
        self.degraded = None
        self.freshness = "fresh"
        self.licensing_class = "test"
        self.provenance = types.SimpleNamespace(
            vendor="fmp", source_activity="test", fetched_at="2026-09-07T00:00:00Z",
            source_observed_at="2026-09-07T00:00:00Z", tie_break=None)


@pytest.fixture(autouse=True)
def _clear_cache():
    from api.services.cache import cache
    try:
        cache.clear()
    except Exception:
        for attr in ("_data", "_store", "_cache"):
            d = getattr(cache, attr, None)
            if isinstance(d, dict):
                d.clear()
    yield


class TestEarningsHistoryFetchedOncePerSymbol:
    """`get_year_earnings` is cached per (ticker, YEAR), but both provider legs
    fetched the SAME full symbol history and filtered it to one year — so
    building four years made four identical provider calls per leg."""

    def test_fmp_earnings_history_fetched_once_for_many_years(self, monkeypatch):
        from api.services import earnings_estimates as ee
        from api.services import fmp_client

        calls = Counter()

        def fake_get_earnings(ticker, limit=None, **k):
            calls[ticker] += 1
            return _Result([{
                "date": "2026-06-24", "epsActual": 1.2, "epsEstimated": 1.1,
                "revenueActual": 1e10, "revenueEstimated": 9.8e9,
            }])

        monkeypatch.setattr(fmp_client, "get_earnings", fake_get_earnings)
        monkeypatch.setattr(ee, "_fh_get", lambda *a, **k: None)
        monkeypatch.setattr(ee, "_year_earnings_from_yf", lambda *a, **k: [])

        for year in (2026, 2025, 2024, 2023):
            ee.get_year_earnings("TESTA", year)

        assert calls["TESTA"] == 1, (
            f"FMP earnings history fetched {calls['TESTA']}x for one symbol "
            f"across 4 years; the rows are a superset and must be fetched once")

    def test_finnhub_earnings_history_fetched_once_for_many_years(self, monkeypatch):
        from api.services import earnings_estimates as ee
        from api.services import fmp_client

        fh_calls = Counter()

        def fake_fh(path, params=None, **k):
            fh_calls[path] += 1
            return [{"period": "2026-06-30", "actual": 1.2, "estimate": 1.1}]

        # FMP returns nothing so the Finnhub gap-fill leg always runs.
        monkeypatch.setattr(fmp_client, "get_earnings",
                            lambda *a, **k: _Result([]))
        monkeypatch.setattr(ee, "_fh_get", fake_fh)
        monkeypatch.setattr(ee, "_year_earnings_from_yf", lambda *a, **k: [])

        for year in (2026, 2025, 2024, 2023):
            ee.get_year_earnings("TESTB", year)

        assert fh_calls["/stock/earnings"] == 1, (
            f"Finnhub earnings history fetched {fh_calls['/stock/earnings']}x "
            f"for one symbol across 4 years")

    def test_a_failed_fetch_stays_retryable(self, monkeypatch):
        """A None/failure must NOT be memoized, or a transient outage would
        pin an empty answer for the whole TTL."""
        from api.services import earnings_estimates as ee
        from api.services import fmp_client

        calls = Counter()

        def failing(ticker, limit=None, **k):
            calls[ticker] += 1
            raise RuntimeError("provider down")

        monkeypatch.setattr(fmp_client, "get_earnings", failing)
        monkeypatch.setattr(ee, "_fh_get", lambda *a, **k: None)
        monkeypatch.setattr(ee, "_year_earnings_from_yf", lambda *a, **k: [])

        ee._year_earnings_from_fmp("TESTC", 2026)
        ee._year_earnings_from_fmp("TESTC", 2025)
        assert calls["TESTC"] == 2, "a failure must stay retryable, not be cached"


class TestThirteenFQuarterProbe:
    """13F filings lag ~45 days, so the newest candidate quarters reliably
    return nothing. The scan burned 3-4 provider calls PER SYMBOL rediscovering
    which quarter is filed — a fact identical for every symbol in the market."""

    @staticmethod
    def _vendor(monkeypatch, held):
        """`held(symbol, (year, quarter))` says whether the vendor has that summary; returns the calls made."""
        from api.services import fmp_client
        calls: list[tuple] = []

        def fake_summary(symbol, year=None, quarter=None, **k):
            calls.append((symbol, (year, quarter)))
            return _Result([{"investorsHolding": 100, "numberOf13Fshares": 5}] if held(symbol, (year, quarter)) else [])
        monkeypatch.setattr(fmp_client, "get_institutional_ownership_summary", fake_summary)
        monkeypatch.setattr(fmp_client, "get_institutional_ownership_holders", lambda *a, **k: _Result([]))
        return calls

    def test_a_symbol_costs_one_summary_call(self, monkeypatch):
        from api.services.research import ownership as own
        newest = own._recent_quarters()[0]
        calls = self._vendor(monkeypatch, lambda _s, _q: True)
        for s in ("AAA", "BBB", "CCC"):
            assert own._thirteen_f(s)["quarter"] == f"{newest[0]}Q{newest[1]}"
        assert calls == [(s, newest) for s in ("AAA", "BBB", "CCC")]

    def test_one_symbol_with_old_data_never_moves_the_others_back(self, monkeypatch):
        """2026-12-24: opening BNY put every stock read after it on a quarter a year old, for hours."""
        from api.services.research import ownership as own
        quarters = own._recent_quarters()
        self._vendor(monkeypatch, lambda s, q: q == quarters[3] if s == "OLD" else True)
        assert own._thirteen_f("OLD") is None, "a year-old record under a reused ticker is not this company's"
        assert own._thirteen_f("NEW")["quarter"] == f"{quarters[0][0]}Q{quarters[0][1]}"

    def test_the_quarter_before_answers_while_the_vendor_is_still_loading(self, monkeypatch):
        from api.services.research import ownership as own
        quarters = own._recent_quarters()
        calls = self._vendor(monkeypatch, lambda _s, q: q == quarters[1])
        assert own._thirteen_f("AAA")["quarter"] == f"{quarters[1][0]}Q{quarters[1][1]}"
        assert len(calls) == 2
        assert own._thirteen_f("BBB") is not None and len(calls) == 4
