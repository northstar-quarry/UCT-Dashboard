"""BRK.B, BRK-B and BRK/B are one security. The SEC index spells a share class with a dash, so the dotted spelling
members type found no company and every fundamentals panel read "no data" for it (2026-12-23)."""
from __future__ import annotations

import json

import pytest

from api.services.fundamentals_pit import serving


@pytest.mark.parametrize("typed", ["BRK-B", "BRK.B", "brk.b", " BRK/B "])
def test_every_spelling_of_a_share_class_finds_the_company(typed, monkeypatch):
    v5 = serving.Source("v5", 5, "v5-x", {"tickers": {"BRK-B": 1067983, "NVDA": 1045810}, "companies": {}})
    monkeypatch.setattr(serving, "_mode", lambda: "r2")
    assert v5.cik_for(typed) == 1067983 and v5.cik_for("nvda") == 1045810 and v5.cik_for("BRK.C") is None
    monkeypatch.setattr(serving, "_read_key", lambda key: json.dumps({"tickers": {"BRK-B": 1067983}}).encode())
    monkeypatch.setattr(serving, "_cached", lambda key, load: load())
    assert serving.cik_for(typed) == 1067983
