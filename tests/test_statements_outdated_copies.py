"""Stored statements built before the filings were asked for what they lack are built again, once.

Live 2026-12-12 after #5043/#5044: CHRN and FBDT kept serving FMP's stored 1-2 quarter answer (fresh for
up to 14 days), and SWRD/GBC an SEC copy stored before the year end was read from the 10-Qs, so their
earnings records still had nothing to place.
"""
import pytest

import api.services.financial_statements as fs
from api.services import fundamentals_snapshot_store as store


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))
    fs.cache.clear() if hasattr(fs.cache, "clear") else None


def _p(source, n, **meta):
    q = [{"period": f"2026-0{m}-30", "values": {"revenue": 1.0}} for m in range(1, n + 1)]
    return {"ticker": "X", "income": {"annual": [], "quarterly": q}, "meta": {"source": source, **meta}}


def test_which_stored_copies_are_outdated():
    assert fs._outdated(_p(fs.SOURCE_LICENSED, 1), 7200)
    assert not fs._outdated(_p(fs.SOURCE_LICENSED, 1, filings_checked=True), 7200)
    assert not fs._outdated(_p(fs.SOURCE_LICENSED, fs.THIN_QUARTERS), 7200)
    assert fs._outdated(_p(fs.SOURCE_EDGAR, 4, fiscal_year_end=None), 7200)
    assert not fs._outdated(_p(fs.SOURCE_EDGAR, 4, fiscal_year_end=None, year_end_from_10q=None), 7200)
    assert not fs._outdated(_p(fs.SOURCE_EDGAR, 4, fiscal_year_end="12-31"), 7200)
    assert not fs._outdated(_p(fs.SOURCE_LICENSED, 1), 600)          # just built: not again yet


def test_an_outdated_copy_is_served_and_built_again_behind_it(monkeypatch):
    import time
    store.put(fs._KIND, "CHRN", _p(fs.SOURCE_LICENSED, 1), 14 * 86400, now=time.time() - 7200)
    again = []
    monkeypatch.setattr(fs, "_schedule_refresh", lambda s: again.append(s))
    out = fs.get_statements("CHRN")
    assert len(out["income"]["quarterly"]) == 1 and out["meta"].get("stale") and again == ["CHRN"]


def test_a_thin_answer_is_kept_a_day_not_two_weeks():
    from datetime import date
    p = _p(fs.SOURCE_LICENSED, 1)
    p["income"]["quarterly"][0]["period"] = date.today().isoformat()
    assert fs._store_ttl(p) == fs._DUE_TTL


def test_a_thin_answer_the_filings_cannot_add_to_is_marked_checked(monkeypatch):
    monkeypatch.setattr(fs, "_build_licensed", lambda s: (_p(fs.SOURCE_LICENSED, 2), "ok"))
    monkeypatch.setattr(fs, "_edgar_snapshot", lambda s: {"state": "none"})
    out, hold = fs._build_first("NEWCO")
    assert out["meta"]["filings_checked"] is True and hold == "keep"


def test_every_new_sec_copy_says_its_year_end_was_read():
    edgar = {"state": "ok", "cik": 1, "currency": "USD", "fetched_at": 0, "year_end_month": None,
             "annual": {"income": []}, "quarterly": {"income": [{"period_end": "2026-09-30", "values": {"revenue": 1.0}}]}}
    assert "year_end_from_10q" in fs._build_edgar("SWRD", edgar)["meta"]
