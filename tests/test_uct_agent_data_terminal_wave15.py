"""MD-1 kinds of terminal data wave 15 (`market.failsToDeliver`, `options.oiChangeMarket`, `peers.related`) and the two
widened kinds (`analyst.actions` over UPDG's dated store, `insider.market` with INS's side and window) — MD-1 §4.24.

No network and no real store: every held answer is put where its service keeps it BY the service where it has an offline
build (the FTD store through its own `market_list` over invented rows; the analyst store through `record_wire` /
`record_fmp_grades`; INS's held trades through `build_market_trades` over invented vendor pages), and as the hold keeps a
finished build elsewhere (the OIC market lists, the related-peers file). Every number, name and date is invented. Pinned per
kind: an ok read, `unavailable` (never "none") when nothing is held, the route's switch respected, a malformed request refused
before any read, THE BUDGET RULE (no read works a list out, prepares the options log, starts a thread, asks a vendor or falls
back to PEER's request-time peers, held or not) with the member path's own reader shown doing that work in the same state,
nothing created on disk by a read, the old requests answered as before, the register rows the isolation cites, and MD-1 §4.24
quoting every note.
"""
from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
from datetime import date
from pathlib import Path

import pytest

from api.services import analyst_history as AH, engine, ftd_dataset as FTD, ftd_dataset_held, groups, insider as INS
from api.services import insider_feed_held, related_peers as RP
from api.services.options_analytics import oi_market as OIM, oi_market_held
from api.services.uct_agent import turn as agent_turn
from api.services.uct_agent.marketdata import analyst_actions as aa
from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import ftd_market_read as fmr
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.marketdata import insider_market_read as imr
from api.services.uct_agent.marketdata import oi_market_read as omr
from api.services.uct_agent.marketdata import related_peers_read as rpr

REPO = Path(__file__).resolve().parents[1]
NEW = (fmr, omr, rpr)
KINDS = tuple(m.KIND for m in NEW)
ACTIONS = {"stock.ftdMarket", "stock.oiChangeMarket", "stock.relatedPeers"}
DOC = REPO / "docs/agent/program/contracts/MD-1-market-data.md"
REGISTER = REPO / "docs/terminal-research/09-security-licensing-cost/licensing-register.md"
PARAMS = {"market.failsToDeliver": {}, "options.oiChangeMarket": {}, "peers.related": {"symbol": "QZPE"}}
TODAY = date(2031, 6, 4)


def _forget():
    OIM.reset()
    t = FTD._market_thread
    if t is not None:
        t.join(10)
    with FTD._market_lock:
        FTD._market_held.clear()
        FTD._market_inflight = None
        FTD._market_failed = None
    with INS._held_lock:
        INS._held.clear()
        INS._held_building.update(key=None, started=None)
    RP._reset_for_tests()


@pytest.fixture(autouse=True)
def world(monkeypatch, tmp_path):
    every = KINDS + (aa.KIND, imr.KIND)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, ",".join(every))
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, ",".join(sorted(every)))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FTD_DB_PATH", str(tmp_path / "ftd" / "ftd.db"))
    monkeypatch.setenv("SCREENER_ANALYST_DB_PATH", str(tmp_path / "screener_analyst.db"))
    monkeypatch.setenv(FTD.ENABLED_ENV, "1")
    monkeypatch.setenv("OPTIONS_SCREENER_ENABLED", "1")
    monkeypatch.setattr(AH, "_today", lambda: TODAY)
    monkeypatch.setattr(engine, "_load_wire_data", lambda: None)
    monkeypatch.setattr(groups, "is_chartable", lambda s: s.startswith("QZ"))
    _forget()
    gw._reset_for_test(None)
    yield tmp_path
    _forget()
    gw._reset_for_test(None)


_turn = iter(range(100_000))


def _read(kind, params=None, purpose="answer"):
    p = dict(PARAMS.get(kind, {})) if params is None else dict(params)
    return gw.read(kind, p, user_id=1, turn_id=f"w15-{next(_turn)}", purpose=purpose)


def _conforms(out, kind):
    assert env.validate_envelope(out) == [], out
    assert out["kind"] == kind and out["provider_calls"] == 0
    if out["status"] in ("ok", "partial"):
        if out["as_of"] is None:
            assert "`as_of` is null" in " ".join(out["notes"])
        assert out["isolated"] is True and out["data"]["isolated"] is True
    else:
        assert out["data"] is None and out["notes"]


def _unavailable(out, kind, note):
    _conforms(out, kind)
    assert out["status"] == "unavailable" and out["notes"] == [note], out["notes"]


# ── invented worlds, each held by its own service ─────────────────────────────────────────────────────────────────
def _ingest_ftd():
    """An invented ingested file, through the store's own schema (the ingest's own tables)."""
    with FTD._conn() as c:
        c.execute("INSERT INTO ftd_file (name, url, fetched_at, state, rows, trailer_rows, first_date, last_date) "
                  "VALUES ('cnsfails203105b.zip', 'x', 1938000000, 'ok', 3, 3, '2031-05-16', '2031-05-30')")
        rows = [("2031-05-20", "C1", "QZFT", 1500000, "MADE-UP FAILS INC", 2.0), ("2031-05-30", "C1", "QZFT", 10, "MADE-UP FAILS INC", 2.0),
                ("2031-05-21", "C2", "QZFU", 900, None, None)]
        # one cusip per day: the key is (settle_date, cusip)
        c.executemany("INSERT INTO ftd (settle_date, cusip, symbol, quantity, description, price, file) VALUES (?, ?, ?, ?, ?, ?, 'cnsfails203105b.zip')", rows)
        c.commit()


def _built_ftd():
    """The FTD MARKET route asked once (it starts the ONE background build, master #3100), and that build finished."""
    FTD.market_list("shares")
    FTD._market_thread.join(10)
    assert FTD._market_held


def _hold_oic():
    row = {"symbol": "QZOI", "contracts": 10, "oi": 900, "prior_oi": 100, "change": 800, "change_pct": 800.0, "call_change": 1000, "put_change": -200}
    con = {"contract": "O:QZOI310620C00010000", "symbol": "QZOI", "expiration": "2031-06-20", "strike": 10.0, "type": "call", "oi": 900,
           "prior_oi": 100, "change": 800, "change_pct": 800.0, "volume": None}
    with OIM._lock:
        OIM._held = {"session": "2031-06-03", "prior_session": "2031-06-02", "skipped_sessions": [],
                     "stocks": {sd: [row] for sd in OIM.SIDES}, "contracts": {sd: [con] for sd in OIM.SIDES},
                     "matched": {"stocks": {sd: 40 for sd in OIM.SIDES}, "contracts": {sd: 60 for sd in OIM.SIDES}},
                     "underlyings": 4000, "compared": 900000, "new": {"contracts": 5, "oi": 50}, "gone": {"contracts": 3, "prior_oi": 30},
                     "volume_present": False, "volume_session": "2031-06-02", "built_at": 1938000000.0}


def _hold_peers(world, sym="QZPE", peers=("QZPA", "ZZNC", "QZPB", "QZPC"), at=None):
    path = Path(RP.disk_path())
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": RP.DISK_VERSION, "last_run": None,
                                "peers": {sym: {"at": at if at is not None else time.time() - 3600, "peers": list(peers)}}}), encoding="utf-8")
    RP._reset_for_tests()


def _hold_ins_sells(monkeypatch):
    from api.services import fmp_client

    class R:
        def __init__(self, v):
            self.value, self.degraded = v, None
    rows = [{"symbol": "QZIN", "reportingName": "Made-up Seller", "typeOfOwner": "officer", "transactionType": "S-Sale",
             "securitiesTransacted": 1000, "price": 50, "transactionDate": "2031-05-20", "filingDate": "2031-05-21",
             "acquisitionOrDisposition": "D"}]
    monkeypatch.setattr(fmp_client, "search_insider_sales", lambda page, limit, timeout=None: R(rows if page == 0 else []))
    monkeypatch.setattr(INS, "_market_symbol", lambda r: r.get("symbol"))
    out = INS.build_market_trades("sells", 30)
    assert out["status"] == "ok"
    return out


# ── registration, dark by default, isolation ──────────────────────────────────────────────────────────────────────
def test_the_three_kinds_are_registered_once_by_their_modules_and_all_three_are_isolated():
    r = gw.registry()
    fns = {fmr: fmr.read_ftd_market, omr: omr.read_oi_market, rpr: rpr.read_related_peers}
    for m, fn in fns.items():
        k = r.get(m.KIND)
        assert k is not None and k.owner == "terminal-data" and k.fn is fn and k.validate is m.validate, m.KIND
        assert k.model_isolated is True and k.freshness == "periodic", m.KIND
        assert "Shown to the member only" in k.description and "never the time of the read" in k.description, m.KIND
        assert "already" in k.description and "holds" in k.description, m.KIND
    assert [r.get(k).max_symbols for k in KINDS] == [0, 0, 1]
    assert ACTIONS <= set(agent_turn.LOCAL_ONLY_ACTIONS) and not ACTIONS & set(agent_turn.DATA_READ_ACTIONS)


def test_dark_unless_the_gateway_is_on_and_the_kind_is_named_and_dormant_until_armed_by_name(monkeypatch):
    ran = []
    for m in NEW:
        monkeypatch.setattr(m, "held_answer", lambda *a, _m=m: ran.append(_m) or None)
    monkeypatch.setenv(gw.KINDS_ENV, "quote,themes,stock.failsToDeliver,options.oiChange")
    for kind in KINDS:
        out = _read(kind)
        assert out["status"] == "refused" and gw.KINDS_ENV in out["notes"][0], kind
    monkeypatch.setenv(gw.KINDS_ENV, ",".join(KINDS))
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, "")
    for kind in KINDS:
        assert _read(kind)["status"] == "refused", kind
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, ",".join(KINDS))
    for kind in KINDS:
        for purpose in ("research", "scan"):
            assert _read(kind, purpose=purpose)["status"] == "refused", (kind, purpose)
    assert ran == []


@pytest.mark.parametrize("kind,bad", [
    ("market.failsToDeliver", {"rank": "volume"}), ("market.failsToDeliver", {"rows": 51}),
    ("options.oiChangeMarket", {"view": "strikes"}), ("options.oiChangeMarket", {"side": "both"}), ("options.oiChangeMarket", {"rows": 0}),
    ("peers.related", {"symbol": "not a ticker"}), ("peers.related", {"symbol": "QZPE", "rows": 21}),
    ("analyst.actions", {"date": "2031-02-30"}), ("analyst.actions", {"date": "yesterday"}), ("analyst.actions", {"rows": 501}),
    ("insider.market", {"side": "sales"}), ("insider.market", {"window": 14}), ("insider.market", {"window": True}),
])
def test_a_malformed_request_is_refused_before_any_read(monkeypatch, kind, bad):
    m = {aa.KIND: aa, imr.KIND: imr, **{x.KIND: x for x in NEW}}[kind]
    boom = lambda *a: (_ for _ in ()).throw(AssertionError("read"))   # noqa: E731
    monkeypatch.setattr(m, "held_answer", boom)
    if m is imr:
        monkeypatch.setattr(imr, "held_trades", boom)
    out = _read(kind, bad)
    assert out["status"] == "refused" and out["data"] is None, out


def test_the_bounds_and_names_are_the_services_own():
    assert fmr.RANKS == FTD.MARKET_RANKS and fmr.MAX_ROWS == FTD.MARKET_CAP
    assert omr.VIEWS == OIM.VIEWS and omr.SIDES == OIM.SIDES and omr.MAX_ROWS == OIM.MAX_ROWS
    assert rpr._SYMBOL.pattern == RP._SYMBOL.pattern
    assert imr.SIDES == INS.MARKET_SIDES and imr.WINDOWS == INS.MARKET_WINDOWS
    assert aa.MAX_ROWS <= AH.MAX_PER_LIST and aa.BUCKETS == tuple(AH.split([])["totals"])
    for fn in (ftd_dataset_held.held_market_list, oi_market_held.held_market, insider_feed_held.held_market_trades,
               *(m.held_answer for m in NEW), aa.held_answer, imr.held_trades):
        assert "READ ONLY" in fn.__doc__, fn.__qualname__


# ── market.failsToDeliver ──────────────────────────────────────────────────────────────────────────────────────────
def test_ftd_market_is_not_held_until_the_route_worked_the_list_out_then_reads_it_without_building(world, monkeypatch):
    _unavailable(_read(fmr.KIND), fmr.KIND, fmr.NOTE_NOT_HELD)                   # no store at all
    assert not Path(FTD.db_path()).exists()                                       # and the read created none
    _ingest_ftd()
    _unavailable(_read(fmr.KIND), fmr.KIND, fmr.NOTE_NOT_HELD)                   # ingested, list not worked out
    assert FTD._market_thread is None or not FTD._market_thread.is_alive()        # and the read started no build
    with FTD._market_lock:
        assert FTD._market_inflight is None
    _built_ftd()                                                                  # the FTD MARKET route's build, finished
    monkeypatch.setattr(FTD, "_market_build", lambda *a: (_ for _ in ()).throw(AssertionError("built")))
    monkeypatch.setattr(FTD, "_market_start", lambda *a: (_ for _ in ()).throw(AssertionError("started")))
    out = _read(fmr.KIND, {"rows": 1})
    _conforms(out, fmr.KIND)
    d = out["data"]
    assert out["status"] == "ok" and out["freshness"] == "historical" and out["as_of"] == "2031-05-30T04:00:00Z"
    assert [r["symbol"] for r in d["rows"]] == ["QZFT"] and d["rows"][0]["peak"]["quantity"] == 1500000
    assert d["total"] == 2 and d["cut"] is True and d["read_at"] is not None
    assert fmr.NOTE_CUT.format(total=2, shown=1) in out["notes"] and fmr.NOTE_LAG in out["notes"]
    v = _read(fmr.KIND, {"rank": "value"})
    assert [r["symbol"] for r in v["data"]["rows"]] == ["QZFT"]                  # QZFU has no price: no value, never 0
    assert fmr.NOTE_NO_PRICE.format(n=1) in v["notes"]


def test_ftd_market_respects_the_routes_switch_and_says_not_ingested(world, monkeypatch):
    monkeypatch.setenv(FTD.ENABLED_ENV, "0")
    _unavailable(_read(fmr.KIND), fmr.KIND, fmr.NOTE_SWITCHED_OFF)
    monkeypatch.setenv(FTD.ENABLED_ENV, "1")
    with FTD._conn():
        pass
    _unavailable(_read(fmr.KIND), fmr.KIND, fmr.NOTE_NOT_INGESTED)
    _ingest_ftd()
    newest = FTD._market_newest()
    with FTD._market_lock:
        FTD._market_failed = ((newest[0], newest[4]), time.monotonic(), "OperationalError")
    _unavailable(_read(fmr.KIND), fmr.KIND, fmr.NOTE_BUILD_FAILED.format(error="OperationalError"))


# ── options.oiChangeMarket ─────────────────────────────────────────────────────────────────────────────────────────
def test_oic_market_reads_the_held_lists_only_failed_and_not_held_are_said(world, monkeypatch):
    _unavailable(_read(omr.KIND), omr.KIND, omr.NOTE_NOT_HELD)
    with OIM._lock:
        OIM._failed = (("2031-06-03", "2031-06-02"), time.monotonic(), "OperationalError")
    _unavailable(_read(omr.KIND), omr.KIND, omr.NOTE_BUILD_FAILED.format(error="OperationalError"))
    _hold_oic()
    out = _read(omr.KIND, {"rows": 1})
    _conforms(out, omr.KIND)
    d = out["data"]
    assert out["status"] == "ok" and out["as_of"] == "2031-06-03T04:00:00Z" and d["session"] == "2031-06-03"
    assert d["rows"][0]["symbol"] == "QZOI" and d["matched"] == 40 and d["left_out"] == 39
    assert omr.NOTE_CUT.format(matched=40, what="stocks", shown=1) in out["notes"]
    c = _read(omr.KIND, {"view": "contracts", "side": "call"})
    assert c["data"]["rows"][0]["volume"] is None and omr.NOTE_NO_VOLUME in c["notes"]
    monkeypatch.setenv("OPTIONS_SCREENER_ENABLED", "0")
    _unavailable(_read(omr.KIND), omr.KIND, omr.NOTE_OFF)


# ── peers.related ──────────────────────────────────────────────────────────────────────────────────────────────────
def test_peers_read_the_held_licensed_list_only_cut_to_chartable_never_the_fallback(world, monkeypatch):
    monkeypatch.setattr(groups, "resolve_peers", lambda *a, **k: (_ for _ in ()).throw(AssertionError("fallback")))
    monkeypatch.setattr(RP, "_vendor_get", lambda *a: (_ for _ in ()).throw(AssertionError("vendor")))
    note = rpr.NOTE_NOT_HELD.format(symbol="QZPE", days=45, min=RP.MIN_PEERS)
    _unavailable(_read(rpr.KIND), rpr.KIND, note)
    _hold_peers(world)
    out = _read(rpr.KIND, {"symbol": "qzpe", "rows": 2})
    _conforms(out, rpr.KIND)
    assert out["status"] == "ok" and out["data"]["peers"] == ["QZPA", "QZPB"] and out["as_of"] == out["data"]["asked_at"]
    assert rpr.NOTE_CUT.format(total=3, shown=2) in out["notes"]
    _hold_peers(world, at=time.time() - 50 * 86400)                               # older than the serving age
    _unavailable(_read(rpr.KIND), rpr.KIND, note)


# ── analyst.actions over the dated store ───────────────────────────────────────────────────────────────────────────
def _wire(day, n_up=2):
    return {"date": day, "analyst_actions": [{"ticker": f"QZU{i}", "action": "Upgrade", "firm": f"Made-up Firm {i}",
                                               "from_rating": "Hold", "to_rating": "Buy", "price_target": "50"} for i in range(n_up)]}


def test_analyst_actions_latest_day_is_the_live_wire_and_no_store_is_created(world, monkeypatch):
    # AUDIT #3108 (d): the no-date default is the owner's switch; this pins the "full_day" alternative (#3108 as merged).
    # The default ("wire", the engine's list) is pinned in test_uct_agent_data_terminal_wave1.py.
    monkeypatch.setattr(aa, "NO_DATE_DEFAULT", "full_day")
    monkeypatch.setattr(engine, "_load_wire_data", lambda: _wire("2031-06-03"))
    monkeypatch.setattr(engine, "wire_freshness", lambda d: "fresh")
    out = _read(aa.KIND)
    _conforms(out, aa.KIND)
    assert out["status"] == "ok" and out["as_of"] == "2031-06-03T04:00:00Z" and out["stale"] is False
    assert [x["ticker"] for x in out["data"]["upgrades"]] == ["QZU0", "QZU1"] and out["data"]["upgrades"][0]["source"] == "wire"
    assert out["data"]["store_ok"] is False and aa.NOTE_STORE_DOWN in out["notes"]
    assert not Path(AH._db_path()).exists()                                       # the read created no store
    _unavailable(_read(aa.KIND, {"date": "2031-05-01"}), aa.KIND,
                 aa.NOTE_DAY_NOT_HELD.format(date="2031-05-01", days=AH.RETENTION_DAYS))


def test_analyst_actions_reads_a_dated_day_with_both_sources_named(world, monkeypatch):
    assert AH.record_wire(_wire("2031-06-01", 3)) > 0
    AH.record_fmp_grades("QZFM", [{"symbol": "QZFM", "date": "2031-06-01", "gradingCompany": "Made-up Grader", "previousGrade": "Hold",
                                   "newGrade": "Buy", "action": "upgrade"}])
    out = _read(aa.KIND, {"date": "2031-06-01", "side": "upgrades", "rows": 2})
    _conforms(out, aa.KIND)
    d = out["data"]
    assert out["status"] == "ok" and out["stale"] is False and d["latest"] is False and d["date"] == "2031-06-01"
    assert len(d["upgrades"]) == 2 and d["totals"]["upgrades"] >= 3 and d["cut"]["lists"] == ["upgrades"]
    assert aa.NOTE_DAY.format(date="2031-06-01") in out["notes"]
    assert aa.NOTE_CUT.format(lists="upgrades", limit=2) in out["notes"]
    full = _read(aa.KIND, {"date": "2031-06-01", "side": "upgrades"})["data"]["upgrades"]
    assert {x["source"] for x in full} >= {"wire"} and ("fmp" in {x["source"] for x in full}) is (d["sources"]["fmp"]["count"] > 0)
    assert any(n.startswith("sources: the morning wire's list") for n in _read(aa.KIND, {"date": "2031-06-01"})["notes"])


# ── insider.market with a side and a window ────────────────────────────────────────────────────────────────────────
def test_insider_side_and_window_read_the_held_build_never_start_one(world, monkeypatch):
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(INS, "_start_held_build", lambda key: (_ for _ in ()).throw(AssertionError("build")))
        mp.setattr(imr, "held_answer", lambda: ((None, "not_held"), (None, "not_held")))
        _unavailable(_read(imr.KIND, {"side": "sells", "window": 30}), imr.KIND,
                     imr.NOTE_TRADES_NOT_HELD.format(what="Sales", days=30, code="SELLS 30D"))
    _hold_ins_sells(monkeypatch)
    monkeypatch.setattr(INS, "_start_held_build", lambda key: (_ for _ in ()).throw(AssertionError("build")))
    monkeypatch.setattr(imr, "held_answer", lambda: ((None, "not_held"), (None, "not_held")))
    out = _read(imr.KIND, {"side": "sells", "window": 30})
    _conforms(out, imr.KIND)
    p = out["data"]["purchases"]
    assert out["status"] == "ok" and p["state"] == "held" and p["side"] == "sells" and p["window_days"] == 30
    assert p["rows"][0]["symbol"] == "QZIN" and p["rows"][0]["type"] == "sell" and p["built_at"]
    assert any(n.startswith("trades: the vendor's Form 4 filings over the last 30 days, open-market sales") for n in out["notes"])
    with INS._held_lock:
        INS._held[("both", 90)] = {"status": "failed", "side": "both", "window_days": 90, "rows": None, "built_at": time.time(), "reason": "made-up failure"}
    monkeypatch.setattr(imr, "held_answer", lambda: ((None, "not_held"), ({"clusters": [], "total": 0, "rules": {}, "coverage": {"complete": True}, "as_of": "2031-06-03"}, "held")))
    f = _read(imr.KIND, {"side": "both", "window": 90})
    assert f["status"] == "ok" and f["data"]["purchases"]["state"] == "failed"
    assert imr.NOTE_TRADES_FAILED.format(what="purchases and sales", days=90, why="made-up failure") in f["notes"]


# ── THE BUDGET RULE ────────────────────────────────────────────────────────────────────────────────────────────────
def test_no_read_of_this_wave_works_a_list_out_prepares_the_log_asks_a_vendor_or_starts_a_thread(world, monkeypatch):
    from api.services.options_analytics import oi_change as OIC
    reached, started = [], []
    real_start = threading.Thread.start
    forbid = {FTD: ("_market_build", "_market_build_bg", "_market_start", "market_list", "warm", "run_ingest", "_sec_get"), OIM: ("market_change", "_build_bg", "build"),
              OIC: ("_pair",), RP: ("_vendor_get", "build", "run_nightly"), groups: ("resolve_peers",),
              INS: ("_start_held_build", "get_market_insider_trades", "build_market_trades", "get_market_insider_buys")}
    _ingest_ftd()
    _built_ftd()
    _hold_oic()
    _hold_peers(world)
    with pytest.MonkeyPatch.context() as mp:
        for owner, names in forbid.items():
            for name in names:
                label = f"{owner.__name__}.{name}"
                mp.setattr(owner, name, lambda *a, _n=label, **k: reached.append(_n) or (_ for _ in ()).throw(AssertionError(_n)))
        mp.setattr(threading.Thread, "start", lambda self: started.append(self.name) or real_start(self))
        for kind in KINDS:
            out = _read(kind)
            _conforms(out, kind)
            assert out["status"] == "ok", (kind, out["notes"])
        assert _read(imr.KIND, {"side": "sells", "window": 7})["status"] in ("ok", "unavailable")
    assert reached == [] and started == []


def test_the_member_paths_own_readers_do_that_work_in_the_same_state_so_the_rail_can_fail(world, monkeypatch):
    _ingest_ftd()
    assert FTD.market_list("shares")["state"] == "computing"                      # the FTD MARKET route starts the build
    assert FTD._market_thread is not None
    FTD._market_thread.join(10)
    started = []
    monkeypatch.setattr(INS, "_start_held_build", lambda key: started.append(key) or True)
    INS.get_market_insider_trades("sells", 30)                                    # the INS route starts its build
    assert started == [("sells", 30)]
    from api.services.options_analytics import oi_change as OIC
    monkeypatch.setattr(OIC, "_pair", lambda store, ttl: {"status": "ok", "session": "2031-06-03", "prior_session": "2031-06-02",
                                                          "path": "x", "prior_path": "y", "skipped_sessions": []})
    monkeypatch.setattr(OIM, "_build_bg", lambda pair: None)
    OIM.market_change("stocks", "any")                                            # the OIC MARKET route starts its scan
    assert OIM.builds_started == 1


# ── the licensing record the isolation rests on ───────────────────────────────────────────────────────────────────
def test_the_licensing_register_rows_the_isolation_cites_say_what_the_adapters_say_they_say():
    register = REGISTER.read_text(encoding="utf-8")
    row = lambda r: next(ln for ln in register.splitlines() if ln.startswith(f"| {r} |"))      # noqa: E731
    assert row("T-07").startswith("| T-07 | Member display + external — reference data")
    assert row("T-14").startswith("| T-14 | AI processing — Massive numbers into Claude") and "| **LA** (was **R**; owner-authorized 2026-11-29, Option 2) |" in row("T-14")
    assert row("T-28").startswith("| T-28 | Member display — options chain + Greeks + IV") and "| **R** |" in row("T-28")
    assert row("T-83").startswith("| T-83 | All seven uses — SEC EDGAR filings") and "| **A** |" in row("T-83")
    assert row("T-104").startswith("| T-104 | Member display / storage — **which registered funds")
    cites = {fmr: ("T-83", "T-104"), omr: ("T-28", "T-14"), rpr: ("T-07", "T-14")}
    for m, cited in cites.items():
        doc = " ".join(m.__doc__.split())
        assert "licensing-register.md" in doc and "MODEL-ISOLATED (ADR-005; when in doubt, isolate)" in doc, m.__name__
        # licensing Option 2 (owner, 2026-11-29): a cited AI row says it is owner-authorized, and the kind stays isolated
        assert not re.search(r"\bT-(?:14|44|54)\b", doc) or "owner-authorized LA (2026-11-29); this kind stays isolated until its own per-source PR under ADR-005's amendment." in doc, m.__name__
        assert set(re.findall(r"[TN]-\d+", doc)) == set(cited), m.__name__
        assert "for a model provider" in doc and "Shown to the member only; the capabilit" in doc, m.__name__


# ── the contract (MD-1 v1.21 §4.24) ───────────────────────────────────────────────────────────────────────────────
def test_the_contract_doc_states_section_4_24_and_every_note_the_adapters_emit():
    doc = DOC.read_text(encoding="utf-8").replace("\r\n", "\n")
    head = ("### 4.24 Terminal data wave 15: `market.failsToDeliver`, `options.oiChangeMarket`, `peers.related`, and "
            "`analyst.actions` / `insider.market` widened (v1.21, terminal-data)")
    assert head in doc
    section = doc[doc.index(head):doc.index("## 8. Changing this contract")]
    for m in NEW:
        notes = {k: v for k, v in vars(m).items() if k.startswith("NOTE_")}
        assert notes, m.__name__
        for name, text in notes.items():
            assert text in section, f"{m.__name__} {name}"
        assert f"| `{m.KIND}` |" in section and f"`{m.SOURCE}`" in section, m.KIND
    for name in ("NOTE_DAY", "NOTE_DAY_NOT_HELD", "NOTE_SOURCES", "NOTE_FMP_GROWS", "NOTE_CUT", "NOTE_STORE_DOWN", "NOTE_BAD_DATE"):
        assert getattr(aa, name) in section, name
    for name in ("NOTE_TRADES", "NOTE_TRADES_SHORT", "NOTE_TRADES_FAILED", "NOTE_TRADES_NOT_HELD", "NOTE_TRADES_EMPTY"):
        assert getattr(imr, name) in section, name
    prose = " ".join(section.split())
    for s in ("UCT_AGENT_DATA_KINDS", "UCT_AGENT_ISOLATED_KINDS", "turn.LOCAL_ONLY_ACTIONS", "**Status: dark, not armed.**",
              "**No read of this section starts a build or a request.**", "`ftd_dataset_held.held_market_list`",
              "`oi_market_held.held_market`", "`insider_feed_held.held_market_trades`", "`analyst_history_held.held_view`",
              "PEER", "the builder's default", "byte for byte"):
        assert s in prose, s
    assert doc.index("### 4.23 Terminal data wave 14") < doc.index(head)
    title = re.match(r"# MD-1 — UCT market-data contract \(v1\.(\d+)\)", doc)
    assert title and int(title.group(1)) >= 21
    entry = next(line for line in doc.splitlines() if line.startswith("- **v1.21 addition (2026-11-28, terminal-data, data wave 15):**"))
    assert "owed by a person" in entry and "has not been sent" in entry and "not acknowledged by anyone" in entry
    assert "**Not armed:**" in entry and "Nothing in this entry or in §4.24 records an owner decision." in entry
    status = next(line for line in doc.splitlines() if line.startswith("- **Status:** v1."))
    owed = re.search(r"the §8\.1 notices for ([^;)]*?) are owed by a person and are not acknowledged", status)
    assert owed and "v1.21" in owed.group(1)
