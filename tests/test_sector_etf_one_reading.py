"""(2026-12-05, capability matrix value oracle finding 4) ``industry_map`` stores "Financial Services" while
``rs_benchmarks.SECTOR_ETF`` is keyed "Financial": every financial's SECTOR benchmark fell back to SPY. One reading
(``rs_benchmarks.sector_etf``) serves the benchmark, ``sector_etf_of`` and ``universe_pit.etf_of_sector``."""
from api.services import rs_benchmarks as rb
from api.services import universe_pit as up


def test_every_vendor_spelling_reaches_its_fund():
    for word, etf in [("Financial Services", "XLF"), ("Financial", "XLF"), ("Health Care", "XLV"),
                      ("Consumer Discretionary", "XLY"), ("Information Technology", "XLK"), ("Materials", "XLB")]:
        assert rb.sector_etf(word) == etf, word
        assert up.etf_of_sector(word) == etf, word


def test_unknown_or_empty_has_no_fund():
    assert rb.sector_etf("Nope") is None and rb.sector_etf("") is None and rb.sector_etf(None) is None


def test_benchmark_and_lookup_read_the_one_reading(monkeypatch):
    monkeypatch.setattr(rb, "_groups_for", lambda s: {"sector": "Financial Services", "industry": "Banks - Regional"})
    got = rb.sector_etf_of("JPM")
    assert got["etf"] == "XLF" and got["fallback"] is None
