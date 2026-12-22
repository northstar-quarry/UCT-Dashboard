"""Symbols the search must not offer (L9 audit, 2026-12-19).

Production build 20261219T1041Z: 389 searchable symbols had no current daily bar. Against Massive's whole reference
and 20 sessions of grouped daily, 377 were LIVE vendor-marked listings (preferred series `ABRpD`, structured products
`FpC`, rights `AIIAr`) the app serves no bars for since 2026-11-18 (api/services/vendor_symbols.py), whose upper case
also overwrote two companies' rows (`BCpC` over Balchem's `BCPC`, `TpC` over Tutor Perini's `TPC`); the rest were
delisted. Rule 1 keeps vendor-marked listings out of the index. Rule 2 decides the dead set: delisted in tonight's whole
reference, active in no market, no index name, and no print in the last N sessions; it is hidden from suggestions only
with TICKER_SEARCH_HIDE_DEAD=1 (unset = dry), and a dead symbol typed exactly or saved still opens.
"""
from __future__ import annotations

import json
import logging
from datetime import date

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import ticker_search as ts
from api.services import ticker_search_index as tsi


# ── rule 1: vendor-marked listings never become index rows ──────────────────────────────────────────────────────────
LISTING = [
    {"ticker": "BCPC", "type": "CS", "name": "Balchem Corporation", "primary_exchange": "XNAS"},
    {"ticker": "BCpC", "type": "SP", "name": "Brunswick Corporation 6.500% Senior Notes", "primary_exchange": "XNYS"},
    {"ticker": "ABRpD", "type": "PFD", "name": "Arbor Realty Trust 6.375% Series D", "primary_exchange": "XNYS"},
    {"ticker": "AIIAr", "type": "RIGHT", "name": "AI Infrastructure Acquisition Corp. Rights", "primary_exchange": "XNAS"},
    {"ticker": "BRK.B", "type": "CS", "name": "Berkshire Hathaway Inc. Class B", "primary_exchange": "XNYS"},
    {"ticker": "UCFIW", "type": "WARRANT", "name": "UCF Warrant", "primary_exchange": "XNAS"},
]


@pytest.fixture
def listing(monkeypatch):
    from api.services import cap_universe, massive
    monkeypatch.setattr(massive, "list_reference_tickers",
                        lambda active=True, market="stocks", **k: [dict(r) for r in LISTING] if market == "stocks" else [])
    monkeypatch.setattr(cap_universe, "symbols", lambda: frozenset())


def test_a_vendor_marked_listing_is_no_index_row_and_never_overwrites_a_company(listing, monkeypatch):
    monkeypatch.delenv("TICKER_SEARCH_SKIP_VENDOR_MARKED", raising=False)
    rows = {r["sym"]: r for r in tsi._collect_rows()}
    assert "ABRPD" not in rows and "AIIAR" not in rows, "a preferred / right the app serves no bars for was offered"
    assert rows["BCPC"]["name"] == "Balchem Corporation" and rows["BCPC"]["mt"] == "CS", \
        "Brunswick's preferred (BCpC) overwrote Balchem's row (BCPC)"
    assert "BRK-B" in rows and "UCFIW" in rows, "an unmarked listing (class share, warrant) was dropped"


def test_the_switch_off_keeps_the_old_rows(listing, monkeypatch):
    monkeypatch.setenv("TICKER_SEARCH_SKIP_VENDOR_MARKED", "0")
    rows = {r["sym"]: r for r in tsi._collect_rows()}
    assert "ABRPD" in rows and "AIIAR" in rows


def test_the_build_logs_the_marked_count(listing, monkeypatch, caplog):
    monkeypatch.delenv("TICKER_SEARCH_SKIP_VENDOR_MARKED", raising=False)
    with caplog.at_level(logging.INFO, logger=tsi.logger.name):
        tsi._collect_rows()
    assert any("vendor-marked listings skipped: 3" in m for m in caplog.messages)


# ── rule 2: the dead set ─────────────────────────────────────────────────────────────────────────────────────────────
REF = {"indices": [("TYP", {})], "active": {"AAPL", "CPN", "OTCX"},
       "inactive": {"EQR", "CPN", "TYP", "OTCX", "BOW", "KVUE"}}
PRINTED = {"AAPL", "BOW"}
CANDS = {"AAPL", "EQR", "CPN", "TYP", "OTCX", "BOW", "KVUE", "SVA"}


def test_dead_is_delisted_active_nowhere_no_index_name_and_no_print():
    assert tsi.dead_symbols(CANDS, REF, PRINTED) == {"EQR", "KVUE"}


@pytest.mark.parametrize("sym, why", [
    ("CPN", "active in some market (CpN, a live preferred, upper-cases onto a delisted CPN)"),
    ("OTCX", "active in some market"),
    ("TYP", "an index name"),
    ("BOW", "printed in the window"),
    ("SVA", "the reference does not list it as delisted"),
    ("AAPL", "live"),
])
def test_each_condition_keeps_a_symbol(sym, why):
    assert sym not in tsi.dead_symbols(CANDS, REF, PRINTED), why


def test_an_unread_reference_or_print_window_decides_nothing():
    assert tsi.dead_symbols(CANDS, None, PRINTED) == set()
    assert tsi.dead_symbols(CANDS, REF, None) == set()


def test_recent_prints_reads_n_sessions_skipping_weekends_and_holidays_and_keys_like_the_index():
    asked = []
    # 12-16..12-14 answer nothing (a holiday or a failed read), 12-13/12-12 are a weekend
    feed = {"2026-12-18": {"BRK.B": {}, "AAPL": {}}, "2026-12-17": {"EQR": {}}, "2026-12-11": {"KVUE": {}},
            "2026-12-10": {"ZZZ": {}}}

    def fetch(day):
        asked.append(day)
        return feed.get(day, {})
    out = tsi.recent_prints(date(2026, 12, 19), 3, fetch=fetch)
    assert out == {"BRK-B", "AAPL", "EQR", "KVUE"}
    assert "2026-12-13" not in asked and "2026-12-12" not in asked, "a weekend was asked"
    assert "2026-12-10" not in asked, "read past the N sessions it needed"


def test_recent_prints_with_too_few_sessions_is_no_answer():
    assert tsi.recent_prints(date(2026, 12, 19), 3, fetch=lambda d: {"AAPL": {}} if d == "2026-12-18" else {}) is None


def test_decide_off_reads_nothing(monkeypatch):
    monkeypatch.setenv(tsi.DEAD_ENV, "0")
    monkeypatch.setattr(tsi, "fresh_reference", lambda: pytest.fail("off must not read the reference"))
    assert tsi._decide_dead(CANDS) == frozenset()


def test_decide_dry_logs_the_count_and_decides(monkeypatch, caplog):
    monkeypatch.delenv(tsi.DEAD_ENV, raising=False)
    with caplog.at_level(logging.INFO, logger=tsi.logger.name):
        dead = tsi._decide_dead(CANDS, today=date(2026, 12, 19), reference=REF, printed=PRINTED)
    assert dead == {"EQR", "KVUE"}
    assert any("dead symbols: 2 of 8" in m and "DRY" in m for m in caplog.messages)


def test_decide_a_failure_hides_nothing(monkeypatch):
    monkeypatch.setenv(tsi.DEAD_ENV, "1")

    def boom():
        raise RuntimeError("vendor down")
    monkeypatch.setattr(tsi, "fresh_reference", boom)
    assert tsi._decide_dead(CANDS) == frozenset()
    monkeypatch.setattr(tsi, "fresh_reference", lambda: None)
    assert tsi._decide_dead(CANDS) == frozenset()


# ── where the dead set applies ───────────────────────────────────────────────────────────────────────────────────────
def _row(sym, name="", typ="stock", mt="CS"):
    return {"sym": sym, "name": name, "name_lc": name.lower(), "type": typ, "exch": "NYSE", "entity_id": None, "mt": mt}


ROWS = [_row("EQR", "Equity Residential"), _row("EQH", "Equitable Holdings"), _row("EQIX", "Equinix"),
        _row("EQRX", "Equity ETF", "etf", "ETF"), _row("AAPL", "Apple Inc")]


@pytest.fixture
def built(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(tsi, "_SNAP_PATH", str(tmp_path / "ticker_search_index.json"))
    monkeypatch.setattr(tsi, "_INDEX", [])
    monkeypatch.setattr(tsi, "_BY_SYM", {})
    monkeypatch.setattr(tsi, "_LIQ", {})
    monkeypatch.setattr(tsi, "_DEAD", frozenset())
    monkeypatch.setattr(tsi, "_SNAP_RULES", False)
    monkeypatch.setattr(tsi, "_collect_rows", lambda: [dict(r) for r in ROWS])
    monkeypatch.setattr(tsi, "fresh_reference",
                        lambda: {"indices": [], "active": {"AAPL", "EQH", "EQIX"}, "inactive": {"EQR", "EQRX"}})
    monkeypatch.setattr(tsi, "recent_prints", lambda today, n: {"AAPL", "EQH", "EQIX"})
    monkeypatch.setattr(tsi, "_COMMON_CACHE", {"key": None, "body": None, "ready": False})
    monkeypatch.setattr(tsi, "_ETF_CACHE", {"key": None, "body": None, "ready": False})
    assert tsi.build_index() == len(ROWS)
    return tmp_path


def _syms(q):
    return [r["ticker"] for r in tsi.search(q, limit=25)]


def test_dry_offers_everything(built, monkeypatch):
    monkeypatch.delenv(tsi.DEAD_ENV, raising=False)
    assert tsi._DEAD == {"EQR", "EQRX"}
    assert "EQR" in _syms("EQ") and "EQRX" in _syms("EQ")
    assert [r[0] for r in tsi.etfs()["rows"]] == ["EQRX"]


def test_hide_drops_suggestions_but_an_exact_symbol_still_answers(built, monkeypatch):
    monkeypatch.setenv(tsi.DEAD_ENV, "1")
    assert _syms("EQ") == ["EQH", "EQIX"]
    assert "EQR" not in _syms("Equity"), "a name match suggested a dead symbol"
    assert _syms("EQR")[0] == "EQR", "a dead symbol typed exactly must still open (direct entry)"
    assert tsi.contains("EQR"), "the bars carry check must keep a dead symbol (saved layouts, watchlists)"


def test_hide_drops_the_keystroke_lists(built, monkeypatch):
    monkeypatch.setenv(tsi.DEAD_ENV, "1")
    cs = tsi.common_stocks()
    assert [r[0] for r in cs["rows"]] == ["AAPL", "EQH", "EQIX"] and "EQRX" not in cs["other"]
    assert tsi.etfs()["rows"] == []
    body, _ready = tsi.common_stocks_encoded()
    assert b"EQR\"" not in body
    monkeypatch.delenv(tsi.DEAD_ENV)
    body, _ready = tsi.common_stocks_encoded()
    assert b"\"EQR\"" in body, "the encoded list kept the hidden answer after the switch went dry"


def test_the_snapshot_carries_the_decision_to_a_follower(built, monkeypatch):
    doc = json.loads((built / "ticker_search_index.json").read_text(encoding="utf-8"))
    assert doc["dead"] == ["EQR", "EQRX"]
    monkeypatch.setattr(tsi, "_DEAD", frozenset())
    assert tsi._load_snapshot()
    assert tsi._DEAD == {"EQR", "EQRX"} and tsi._SNAP_RULES


def test_a_snapshot_from_before_the_rules_is_rebuilt(built, monkeypatch):
    p = built / "ticker_search_index.json"
    doc = json.loads(p.read_text(encoding="utf-8"))
    doc.pop("dead")
    p.write_text(json.dumps(doc), encoding="utf-8")
    calls = []
    monkeypatch.setattr(tsi, "build_index", lambda: calls.append(1) or 0)

    class _T:
        def __init__(self, target=None, **k):
            self.target = target

        def start(self):
            if getattr(self.target, "__name__", "") != "_liquidity_loop":
                try:
                    self.target()
                except _Stop:
                    pass

    class _Stop(Exception):
        pass

    def _sleep(_s):
        raise _Stop
    monkeypatch.setattr(tsi.threading, "Thread", _T)
    monkeypatch.setattr(tsi._cpu_pin, "bg", lambda f: f)
    monkeypatch.setattr(tsi.time, "sleep", _sleep)
    tsi.start_background_build()
    assert calls == [1], "a fresh snapshot without the dead decision was kept: its vendor-marked rows stay a day"
    assert tsi._DEAD == frozenset()


def test_the_offered_universe_drops_hidden_symbols_and_changes_version(built, monkeypatch):
    monkeypatch.setattr(ts, "_UNIVERSE", ["AAPL", "EQH", "EQR"])
    monkeypatch.setattr(ts, "_UNIVERSE_VERSION", None)
    monkeypatch.setattr(ts, "_OFFERED", {"hide": None, "syms": None, "v": None})
    app = FastAPI()
    app.include_router(ts.router)
    c = TestClient(app)
    monkeypatch.delenv(tsi.DEAD_ENV, raising=False)
    dry = c.get("/api/ticker-universe").json()
    assert dry["symbols"] == ["AAPL", "EQH", "EQR"]
    monkeypatch.setenv(tsi.DEAD_ENV, "1")
    hid = c.get("/api/ticker-universe").json()
    assert hid["symbols"] == ["AAPL", "EQH"] and len(hid["pop"]) == 2
    assert hid["v"] != dry["v"], "a changed list kept its version: a browser copy would keep the dead symbol"
    assert c.get("/api/ticker-search?q=AAPL&limit=1").headers.get("x-ticker-universe") == hid["v"]
    assert ts._UNIVERSE == ["AAPL", "EQH", "EQR"], "the bars route's carried list must keep a dead symbol"
