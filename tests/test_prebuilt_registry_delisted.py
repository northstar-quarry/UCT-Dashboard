"""No prebuilt list ever SERVES a name the bars endpoint answers as delisted, and a list keeps its id.

FOUND 2026-12-08: the committed seed `api/data/prebuilt_lists.json` held 24 registry-delisted rows
(21 names): ROKU in the S&P MidCap 400, EA in the Nasdaq 100, LC in the Russell 2000, and more. Every
intraday chart of one answers `no_data: delisted`.

ONE RULE (`watchlist_prebuilt.served_delisted` = `bars_fetch.delisted_serve_record`) for the load filter,
the build, `--prune` and these tests: a registry entity with no trade since is dropped, a reused ticker
that trades again (NLST, MAPS on 2026-12-08) is KEPT. The registry is the SHIPPED one; the bars store is
a throwaway file, so whether a registry name trades again is planted per test, never assumed.
"""
from __future__ import annotations

import importlib.util
import json
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite, delisted_registry
from api.services import watchlist_prebuilt as wp

ROOT = Path(__file__).resolve().parents[1]
SEED = ROOT / "api" / "data" / "prebuilt_lists.json"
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


def _trades_again(sym):
    """Plant a real trade on the last session before today: the store's evidence that a registry name trades again.

    ⛔ (2026-12-21, Lane R) Not "yesterday": on a Sunday or Monday that is a weekend day, `put_bars` refuses a daily
    bar keyed on a non-trading day, nothing was planted, and three tests here went red by the day of the week."""
    from api.services import session_calendar
    day = datetime.now(ET).date() - timedelta(days=1)
    while not session_calendar.is_trading_day(day):
        day -= timedelta(days=1)
    n = bars_sqlite.put_bars(sym, "D", [{"t": day.isoformat(), "o": 1, "h": 1, "l": 1, "c": 1, "v": 5000}],
                             date_tf=True)
    assert n == 1, f"the store refused the planted session {day}"
    bars_fetch._trading_again.clear()


def _served(monkeypatch, overlay):
    monkeypatch.setattr(wp, "_read_overlay", lambda: overlay)
    return {l["name"]: l["tickers"] for l in wp._load_lists()}


def _dead_members(lists):
    return {n: [t for t in ts if not wp._is_synthetic_ticker(t) and wp.served_delisted(t)]
            for n, ts in lists.items()}


def _generator():
    spec = importlib.util.spec_from_file_location("build_prebuilt_lists", ROOT / "tools" / "build_prebuilt_lists.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_the_shipped_registry_knows_the_names_this_guards():
    for sym in ("ROKU", "EA", "LC"):
        assert delisted_registry.resolve(sym) is not None, f"{sym}: the fixture premise moved"
        assert wp.served_delisted(sym), f"{sym}: no trade planted, so the rule must call it dead"


#: Registry names measured TRADING AGAIN on production 2026-12-08 (tests/test_bars_delisted_reused_ticker_trading.py).
#: A seed built against production may hold them; the fixture store gives them their recent trades.
TRADING_AGAIN = ("AGII", "MAPS", "NLST", "SBDS")


def test_the_committed_seed_as_served_holds_no_member_the_rule_calls_dead(monkeypatch):
    """Machine-independent: the fixture store, not whichever store built the seed, decides. A registry name
    the fixture gives trades to (NLST) is SERVED; one it cannot vouch for is dropped at load, never red here."""
    for sym in TRADING_AGAIN:
        assert delisted_registry.resolve(sym) is not None, f"{sym}: the fixture premise moved"
        _trades_again(sym)
    real = wp._load_committed_uncached
    # A seed built against production: NLST in the Russell 2000, as the build would keep it.
    monkeypatch.setattr(wp, "_load_committed_uncached", lambda: [
        {**l, "tickers": l["tickers"] + (["NLST"] if l["name"] == "Russell 2000" else [])} for l in real()])
    lists = _served(monkeypatch, {})
    assert sum(len(v) for v in lists.values()) > 3000          # the real seed was read
    assert "NLST" in lists["Russell 2000"], "a reused ticker that trades again was dropped"
    bad = {n: v for n, v in _dead_members(lists).items() if v}
    assert not bad, f"served members the bars endpoint answers as delisted: {bad}"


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
    _trades_again("LC")
    assert bars_fetch.delisted_serve_record("LC") is None and not wp.served_delisted("LC")
    served = _served(monkeypatch, {"index_constituents": {"russell 2000": ["LC", "AXTI", "ROKU"]}})
    assert served["Russell 2000"] == ["LC", "AXTI"]


def test_the_build_and_prune_use_the_same_rule_and_keep_a_reused_trading_ticker():
    _trades_again("LC")
    lists = [{"name": "Russell 2000", "tickers": ["LC", "AXTI", "ROKU", "EA"]}]
    _generator().drop_delisted(lists)
    assert lists[0]["tickers"] == ["LC", "AXTI"]


def test_every_day_ends_in_a_reseed_whatever_the_vendor_said(monkeypatch):
    from api.services import watchlist_prebuilt_refresh as wr
    calls, said = [], {"ok": True}
    monkeypatch.setattr(wr, "refresh_prebuilt_lists", lambda apply=True, rank=True: calls.append((apply, rank)) or said)
    monkeypatch.setattr(wp, "seed_prebuilt_watchlists", lambda: calls.append("reseed"))
    wr.run_scheduled_refresh(today=date(2026, 12, 8))
    wr.run_scheduled_refresh(today=date(2027, 1, 1))
    assert calls == [(True, False), (True, True)]              # the refresh re-seeds itself; the ranking on the first alone
    calls.clear()
    said["ok"] = False
    wr.run_scheduled_refresh(today=date(2026, 12, 8))
    wr.run_scheduled_refresh(today=date(2027, 1, 1))
    assert calls == [(True, False), "reseed", (True, True), "reseed"]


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


def test_a_duplicate_keeps_the_row_members_reference_and_its_description_updates_in_place(auth, monkeypatch):
    from api.services import auth_service
    from api.services import watchlist_service as wl
    admin, member = auth
    for _ in range(2):
        made = wl.create_watchlist(admin, "S&P MidCap 400", "old desc", is_public=True)
        wl.bulk_add_items(admin, made["id"], ["AAPL", "MSFT"])
        wl.update_watchlist(admin, made["id"], {"is_prebuilt": 1})
    # A member picked the row the old rule would NOT keep (it kept the first listed).
    pinned = [w["id"] for w in wl.list_prebuilt_watchlists(500)][1]
    auth_service.set_user_preference(member, "charts_workspace_layout",
                                     json.dumps({"widgets": [{"opts": {"watchKey": f"community:{pinned}"}}]}))
    monkeypatch.setattr(wp, "_load_lists", lambda: [
        {"name": "S&P MidCap 400", "desc": "new desc", "category": "UCT Index Components", "tickers": ["AAPL"]}])
    wp.seed_prebuilt_watchlists()
    [kept] = wl.list_prebuilt_watchlists(500)
    assert kept["id"] == pinned, "the duplicate a member pinned was deleted"
    assert [i["sym"] for i in kept["items"]] == ["AAPL"] and kept["description"] == "new desc"


def test_a_dated_sunday_scans_issue_keeps_its_id_through_a_roster_drift(auth, monkeypatch):
    from api.services import auth_service, watchlist_origin
    from api.services import watchlist_service as wl
    _admin, member = auth
    name = "Sunday Scans \u2014 August 16, 2026"
    spec = {"name": name, "desc": "issue", "category": "UCT Community", "tickers": ["INTC", "MU"],
            "issue_date": "2026-08-16"}
    monkeypatch.setattr(wp, "sunday_scans_specs", lambda: [dict(spec)])
    monkeypatch.setattr(wp, "_load_lists", lambda: [
        {"name": "Kept", "desc": "", "category": "UCT ETF Lists", "tickers": ["SPY"]}])
    wp.sync_sunday_scans()
    [before] = [w for w in wl.list_prebuilt_watchlists(500) if w["name"] == name]
    auth_service.set_user_preference(member, "charts_workspace_layout",
                                     json.dumps({"widgets": [{"opts": {"watchKey": f"community:{before['id']}"}}]}))
    monkeypatch.setenv(watchlist_origin.FLAG, "1")
    copy = watchlist_origin.save_from_list(member, before["id"], "link")

    spec["tickers"] = ["INTC", "MU", "ARM"]                    # the issue's roster was re-converted
    got = wp.sync_sunday_scans()

    [after] = [w for w in wl.list_prebuilt_watchlists(500) if w["name"] == name]
    assert after["id"] == before["id"], "the dated issue list was recreated: the member's pick opens empty"
    assert [i["sym"] for i in after["items"]] == ["INTC", "MU", "ARM"]
    assert got["status"] == "rebuilt" and got["rebuilt"] == 1 and got["pruned"] == 0
    [linked] = watchlist_origin.annotate(member, [wl.get_watchlist(copy["id"], member)])
    assert linked["origin"]["state"] == watchlist_origin.STATE_CURRENT, linked["origin"]
    assert sorted(i["sym"] for i in linked["items"]) == ["ARM", "INTC", "MU"]


def _two_rows(admin):
    from api.services import watchlist_service as wl
    for _ in range(2):
        made = wl.create_watchlist(admin, "S&P MidCap 400", "old desc", is_public=True)
        wl.bulk_add_items(admin, made["id"], ["AAPL", "ROKU"])
        wl.update_watchlist(admin, made["id"], {"is_prebuilt": 1})
    return [w["id"] for w in wl.list_prebuilt_watchlists(500)]


def _config(monkeypatch):
    monkeypatch.setattr(wp, "_load_lists", lambda: [
        {"name": "S&P MidCap 400", "desc": "new desc", "category": "UCT Index Components", "tickers": ["AAPL"]}])


def test_duplicates_members_reference_are_never_deleted_only_brought_in_line(auth, monkeypatch):
    from api.services import auth_service, watchlist_origin
    from api.services import watchlist_service as wl
    admin, member = auth
    ids = _two_rows(admin)
    auth_service.set_user_preference(member, "charts_workspace_layout",
                                     json.dumps({"widgets": [{"opts": {"watchKey": f"community:{ids[0]}"}}]}))
    monkeypatch.setenv(watchlist_origin.FLAG, "1")
    assert watchlist_origin.save_from_list(member, ids[1], "link")
    _config(monkeypatch)
    wp.seed_prebuilt_watchlists()
    rows = {w["id"]: w for w in wl.list_prebuilt_watchlists(500)}
    assert set(rows) == set(ids), "a prebuilt row a member refers to was deleted"
    for w in rows.values():
        assert [i["sym"] for i in w["items"]] == ["AAPL"] and w["description"] == "new desc"


def test_unreadable_references_delete_nothing(auth, monkeypatch):
    from api.services import auth_db
    from api.services import watchlist_service as wl
    admin, _member = auth
    ids = _two_rows(admin)
    real = auth_db.get_connection

    def broken():
        raise RuntimeError("auth.db busy")
    monkeypatch.setattr(auth_db, "get_connection", broken)
    assert wp._member_refs(ids) is None                        # unknown, never zero
    monkeypatch.setattr(auth_db, "get_connection", real)
    monkeypatch.setattr(wp, "_member_refs", lambda _ids: None)
    _config(monkeypatch)
    wp.seed_prebuilt_watchlists()
    rows = {w["id"]: w for w in wl.list_prebuilt_watchlists(500)}
    assert set(rows) == set(ids), "a prebuilt row was deleted while its references were unknown"
    assert all([i["sym"] for i in w["items"]] == ["AAPL"] for w in rows.values())


def test_an_unreferenced_duplicate_is_still_deleted(auth, monkeypatch):
    from api.services import watchlist_service as wl
    admin, _member = auth
    ids = _two_rows(admin)
    _config(monkeypatch)
    wp.seed_prebuilt_watchlists()
    assert [w["id"] for w in wl.list_prebuilt_watchlists(500)] == ids[:1]    # control: the delete is alive
