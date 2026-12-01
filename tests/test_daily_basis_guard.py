"""The interim daily basis guard (api/services/daily_basis_guard.py): a quarantined ticker's stored D rows before its
vendor-proved junction are never served, in a cold process, whatever the metadata cache holds.

Every price here is SYNTHETIC except the quarantine's own anchors (one measured close per ticker, the guard's
compare-and-set key). No vendor rows are committed.
"""
import datetime

import pytest

from api.services import bar_contract
from api.services import bars_sanitize as bs
from api.services import daily_basis_guard as g


@pytest.fixture(autouse=True)
def _cold(monkeypatch):
    # A cold-meta path must never spawn a real FMP warm in tests, and every test starts with a COLD cache.
    monkeypatch.setattr(bs, "_warm_meta", lambda ticker: None)
    for sym in ("DHR", "QQQX"):
        bs._META_CACHE.invalidate(bs._META_KEY.format(sym))
    monkeypatch.setitem(g.QUARANTINE, "QQQX", ("2020-01-15", "2020-01-14", 7.5))


def _series(start, end, price):
    out, d = [], start
    while d <= end:
        if d.weekday() < 5:
            p = price(d)
            out.append({"t": d.isoformat(), "o": p, "h": p * 1.01, "l": p * 0.99, "c": p, "v": 1000})
        d += datetime.timedelta(days=1)
    return out


def _wrong_then_right(anchor_close=7.5):
    """QQQX: 2019 on a x0.15 basis (the stored defect), right from the junction 2020-01-15. The anchor day 2020-01-14
    holds `anchor_close`."""
    def price(d):
        if d.isoformat() == "2020-01-14":
            return anchor_close
        return 7.5 if d < datetime.date(2020, 1, 15) else 50.0
    return _series(datetime.date(2019, 1, 2), datetime.date(2020, 3, 31), price)


class TestCutDate:
    def test_listed_d_holding_the_anchor_is_cut_at_the_junction(self):
        assert g.cut_date("QQQX", _wrong_then_right(), "D") == "2020-01-15"

    def test_rewritten_store_is_not_cut(self):
        # the anchor day holds another value: the store was rewritten (or these are the vendor's rows)
        assert g.cut_date("QQQX", _wrong_then_right(anchor_close=49.8), "D") is None

    def test_window_without_the_anchor_but_below_the_junction_is_cut(self):
        bars = [b for b in _wrong_then_right() if b["t"] < "2019-06-01"]
        assert g.cut_date("QQQX", bars, "D") == "2020-01-15"

    def test_window_starting_at_the_junction_is_not_cut(self):
        bars = [b for b in _wrong_then_right() if b["t"] >= "2020-01-15"]
        assert g.cut_date("QQQX", bars, "D") is None

    @pytest.mark.parametrize("tf", ["W", "M", "5", "60"])
    def test_other_timeframes_never_cut(self, tf):
        assert g.cut_date("QQQX", _wrong_then_right(), tf) is None

    def test_unlisted_ticker_never_cut(self):
        assert g.cut_date("AAPL", _wrong_then_right(), "D") is None


class TestServed:
    """`sanitize_daily_bars` is the one chokepoint every D/W/M read passes (`_fmt_sqlite_bars`, the first-fetch path,
    `/api/bars-history`)."""

    def test_cold_cache_never_serves_a_row_below_the_junction(self):
        out = bs.sanitize_daily_bars("QQQX", _wrong_then_right(), "D")
        assert out and out[0]["t"] == "2020-01-15"
        assert all(b["c"] != 7.5 for b in out)

    def test_warm_cache_with_declared_splits_still_cut(self):
        bs._META_CACHE.set(bs._META_KEY.format("QQQX"), {"ipo": None, "splits": [("2020-01-10", 1.128)]}, ttl=60)
        out = bs.sanitize_daily_bars("QQQX", _wrong_then_right(), "D")
        assert out[0]["t"] == "2020-01-15"

    def test_sanitize_kill_switch_does_not_disable_the_guard(self, monkeypatch):
        monkeypatch.setattr(bs, "_ENABLED", False)
        out = bs.sanitize_daily_bars("QQQX", _wrong_then_right(), "D")
        assert out[0]["t"] == "2020-01-15"

    def test_rewritten_store_serves_the_whole_series(self):
        bars = _wrong_then_right(anchor_close=49.8)
        out = bs.sanitize_daily_bars("QQQX", [dict(b) for b in bars], "D")
        assert out[0]["t"] == bars[0]["t"]

    def test_weekly_untouched(self):
        weekly = [b for b in _wrong_then_right() if datetime.date.fromisoformat(b["t"]).weekday() == 4]
        out = bs.sanitize_daily_bars("QQQX", [dict(b) for b in weekly], "W")
        assert out[0]["t"] == weekly[0]["t"]


class TestQuarantineTable:
    def test_measured_entries_are_well_formed(self):
        for sym, (junction, anchor, close) in g.QUARANTINE.items():
            assert sym == sym.upper()
            assert datetime.date.fromisoformat(anchor) < datetime.date.fromisoformat(junction), sym
            assert close > 0, sym

    def test_the_four_proven_tickers_are_listed(self):
        # measured on bars-api 2026-12-01 against the vendor's split-only daily closes (the brief's table)
        assert {"DHR", "IP", "KMB", "ADP"} <= set(g.QUARANTINE)
        assert g.QUARANTINE["DHR"][0] == "2023-10-11"


class TestEpoch:
    def test_listed_daily_carries_the_epoch(self):
        assert g.history_epoch("QQQX", "D") == g.EPOCH
        assert g.history_epoch("QQQX", "W") == 0
        assert g.history_epoch("AAPL", "D") == 0

    def test_contract_history_rev_rises_by_the_epoch(self):
        meta = {"rev": 5, "history_rev": 1_000_000_000_000}
        listed = bar_contract.compute("QQQX", "D", None, [], meta=meta, store_rows=[], reconcile=False)
        other = bar_contract.compute("ZZZZ", "D", None, [], meta=meta, store_rows=[], reconcile=False)
        assert listed["history_rev"] - other["history_rev"] == g.EPOCH
