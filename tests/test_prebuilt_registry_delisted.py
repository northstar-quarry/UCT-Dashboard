"""No prebuilt list ever SERVES a name the bars endpoint answers as delisted.

FOUND 2026-12-08: the committed seed `api/data/prebuilt_lists.json` held 24 registry-delisted rows
(21 names): ROKU in the S&P MidCap 400, EA in the Nasdaq 100, LC in the Russell 2000, and more. Every
intraday chart of one answers `no_data: delisted`. The monthly overlay only prunes what stopped trading
before its last run, so a name delisted between refreshes (ROKU, 2026-11-06) is served until the next one.

THE RULE is the server's own (`bars_fetch.delisted_serve_record`), applied where the lists are loaded
(`watchlist_prebuilt._apply_overlay`): a registry entity with no trade since is dropped; a reused ticker
that trades again stays. The registry here is the SHIPPED one; the bars store is a throwaway file.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite, delisted_registry
from api.services import watchlist_prebuilt as wp

SEED = Path(__file__).resolve().parents[1] / "api" / "data" / "prebuilt_lists.json"
ET = ZoneInfo("America/New_York")


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    bars_fetch._trading_again.clear()
    wp.invalidate_prebuilt_config_cache()
    yield
    bars_fetch._trading_again.clear()
    wp.invalidate_prebuilt_config_cache()
    bars_sqlite.bump_db_epoch()


def _served(monkeypatch, overlay):
    monkeypatch.setattr(wp, "_read_overlay", lambda: overlay)
    return {l["name"]: l["tickers"] for l in wp._load_lists()}


def _dead_members(lists):
    return {n: [t for t in ts if not wp._is_synthetic_ticker(t) and delisted_registry.resolve(t)]
            for n, ts in lists.items()}


def test_the_shipped_registry_knows_the_names_this_guards():
    for sym in ("ROKU", "EA", "LC"):
        assert delisted_registry.resolve(sym) is not None, f"{sym}: the fixture premise moved"


def test_the_committed_seed_holds_no_registry_delisted_member():
    lists = {l["name"]: l["tickers"] for l in json.loads(SEED.read_text(encoding="utf-8"))}
    assert sum(len(v) for v in lists.values()) > 3000          # the seed was read
    bad = {n: v for n, v in _dead_members(lists).items() if v}
    assert not bad, f"registry-delisted members in the committed seed (run tools/build_prebuilt_lists.py --prune): {bad}"


def test_no_served_list_holds_a_registry_delisted_member_even_from_a_stale_overlay(monkeypatch):
    # An overlay written before the delistings: its index sets still name ROKU, EA and LC.
    served = _served(monkeypatch, {"index_constituents": {
        "s&p midcap 400": ["ROKU", "AAPL", "MSFT"],
        "nasdaq 100": ["EA", "NVDA"],
        "russell 2000": ["LC", "AXTI"],
    }})
    assert served["S&P MidCap 400"] == ["AAPL", "MSFT"]
    assert served["Nasdaq 100"] == ["NVDA"]
    assert served["Russell 2000"] == ["AXTI"]
    bad = {n: v for n, v in _dead_members(served).items() if v}
    assert not bad, f"registry-delisted members served: {bad}"


def test_a_reused_ticker_that_trades_again_stays_in_its_list(monkeypatch):
    # The server answers LC from the live path once the store shows a trade after its registry date
    # and inside the recent window; the list must agree with the chart.
    day = (datetime.now(ET).date() - timedelta(days=1)).isoformat()
    bars_sqlite.put_bars("LC", "D", [{"t": day, "o": 1, "h": 1, "l": 1, "c": 1, "v": 5000}], date_tf=True)
    assert bars_fetch.delisted_serve_record("LC") is None
    served = _served(monkeypatch, {"index_constituents": {"russell 2000": ["LC", "AXTI"]}})
    assert served["Russell 2000"] == ["LC", "AXTI"]


# ---- a membership change keeps the list's id (what members refer to) ---------------------------------------------

@pytest.fixture
def auth(tmp_path, monkeypatch):
    """A real auth.db in tmp: one admin (`ADMIN_EMAILS`) who owns the prebuilt lists, one member."""
    import uuid
    from api.services import auth_db
    from api.services.auth_service import create_user
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    auth_db.init_db()
    admin = f"admin_{uuid.uuid4().hex[:8]}@example.test"
    admin_id = create_user(admin, "pw-not-used")["id"]
    member_id = create_user(f"member_{uuid.uuid4().hex[:8]}@example.test", "pw-not-used")["id"]
    monkeypatch.setenv("ADMIN_EMAILS", admin)
    monkeypatch.setattr(wp, "sunday_scans_specs", lambda: [])
    return admin_id, member_id


def test_a_membership_change_keeps_the_id_a_member_refers_to(auth, monkeypatch):
    from api.services import watchlist_origin
    from api.services import watchlist_service as wl
    _admin, member = auth
    config = {"tickers": ["AAPL", "ROKU", "MSFT"]}
    monkeypatch.setattr(wp, "_load_lists", lambda: [
        {"name": "S&P MidCap 400", "desc": "d", "category": "UCT Index Components",
         "tickers": list(config["tickers"])}])
    wp.seed_prebuilt_watchlists()
    [before] = wl.list_prebuilt_watchlists(500)
    # What a member holds: a widget's pick (`community:<id>` in the saved layout) and a LINKED copy.
    monkeypatch.setenv(watchlist_origin.FLAG, "1")
    copy = watchlist_origin.save_from_list(member, before["id"], "link")
    assert copy and copy["origin"]["source_id"] == before["id"]

    config["tickers"] = ["AAPL", "MSFT"]                     # ROKU delisted: the monthly refresh / next boot
    wp.seed_prebuilt_watchlists()

    [after] = wl.list_prebuilt_watchlists(500)
    assert after["id"] == before["id"], "the prebuilt list was recreated: every member pick of it now opens empty"
    assert [i["sym"] for i in after["items"]] == ["AAPL", "MSFT"]
    assert wl.get_watchlist(before["id"]) is not None          # the widget's `community:<id>` still resolves
    [linked] = watchlist_origin.annotate(member, [wl.get_watchlist(copy["id"], member)])
    assert linked["origin"]["state"] == watchlist_origin.STATE_CURRENT, linked["origin"]
    assert sorted(i["sym"] for i in linked["items"]) == ["AAPL", "MSFT"]
