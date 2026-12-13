"""A dead company's registry record never answers "delisted" for a symbol that trades again.

MEASURED ON PRODUCTION 2026-12-08 (unauthenticated GETs of /api/bars/<SYM>): AGII, MAPS, NLST and SBDS answered
every intraday timeframe with `{"bars": [], "no_data": true, "reason": "delisted"}`, while tf=D (the SAME frozen
branch, `Server-Timing: bars;desc="delisted"`) served rows dated 2026-12-07/08 with real volume (NLST 2.5M, MAPS
1.8M). The registry still keys their dead records by the bare symbol (AGII 2018-05-07, NLST 2018-09-27, MAPS
2026-04-27, SBDS 2026-04-06); AGII is now the REX AI Growth & Income ETF, NLST is Netlist back on Nasdaq, and MAPS
and SBDS are not in the vendor's active reference list at all, so no list-based exclusion catches them.

THE RULE (`bars_fetch.delisted_serve_record`, one for every timeframe): the record answers only while the store
holds no TRADE (v > 0) for the symbol after both its last date and the start of a recent window. Genuinely dead
shapes stay dead: BK (registry 2026-05-21, trades to 2026-07-17, nothing since), ROKU/EA/GTLS (a zero-volume ghost
row after the halt).

Every serve case drives the REAL `serve_bars` handler against a REAL throwaway bars store; only the registry
lookup and the live inner path are planted.
"""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import orjson
import pytest
from fastapi.responses import ORJSONResponse

from api.routers import bars
from api.services import bars_fetch, bars_sqlite, delisted_registry

ET = ZoneInfo("America/New_York")


def _rec(sym, delisted, last=None):
    return {"ticker": sym, "provider_symbol": sym, "name": sym, "delisted_date": delisted,
            "first_date": "1990-01-01", "last_date": last or delisted, "bare_live": False}


#: The shipped registry's records (api/data/delisted_tickers_bulk.json / delisted_tickers.json, 2026-12-08).
RECORDS = {
    "AGII": _rec("AGII", "2018-05-07"),
    "NLST": _rec("NLST", "2018-09-27"),
    "MAPS": _rec("MAPS", "2026-04-27"),
    "SBDS": _rec("SBDS", "2026-04-06"),
    "BK": _rec("BK", "2026-05-21"),
    "ROKU": _rec("ROKU", "2026-11-06", "2026-11-09"),
    "EA": _rec("EA", "2026-08-05"),
    "GTLS": _rec("GTLS", "2026-07-17"),
}
TRADING_AGAIN = ["AGII", "MAPS", "NLST", "SBDS"]


def _day(sessions_ago: int) -> str:
    """The NYSE session `sessions_ago` sessions before today. A CALENDAR day here was red every weekend and
    holiday (Sun 2026-12-13): `put_bars` refuses a D row on a non-session date, so "yesterday" = Saturday planted
    nothing and the trade the test reads was never stored (and the zero-volume ghost rows tested nothing)."""
    from api.services import date_bar_keys as _dk
    d, n = datetime.now(ET).date(), 0
    while n < sessions_ago:
        d -= timedelta(days=1)
        n += _dk.is_session_date(d)
    return d.isoformat()


def _row(iso, v, c=10.0):
    return {"t": iso, "o": c, "h": c, "l": c, "c": c, "v": v}


@pytest.fixture(autouse=True)
def world(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    monkeypatch.setattr(delisted_registry, "resolve",
                        lambda s: dict(RECORDS[s.strip().upper()]) if (s or "").strip().upper() in RECORDS else None)
    import api.services.massive as _massive

    def _no_network(*a, **k):
        raise AssertionError("a test must not ask the provider")
    monkeypatch.setattr(_massive, "get_agg_bars", _no_network)
    bars_fetch._trading_again.clear()
    for s in RECORDS:
        bars_fetch.cache.delete_prefix(f"delisted_bars_{s}_")
    yield
    bars_fetch._trading_again.clear()
    for s in RECORDS:
        bars_fetch.cache.delete_prefix(f"delisted_bars_{s}_")
    bars_sqlite.bump_db_epoch()


@pytest.fixture
def live_inner(monkeypatch):
    seen = []

    def inner(t, tf, n):
        seen.append((t, tf))
        return ORJSONResponse(content={"ticker": t.upper(), "tf": tf, "bars": [
            {"t": 1764000000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]})
    monkeypatch.setattr(bars, "_get_bars_inner", inner)
    return seen


def _plant(sym, rows):
    bars_sqlite.put_bars(sym, "D", rows, date_tf=True)


def _body(r):
    return orjson.loads(r.body)


# ---- reused / relisted and trading: the normal path, every timeframe ----------------------------------------------

@pytest.mark.parametrize("sym", TRADING_AGAIN)
@pytest.mark.parametrize("tf", ["5", "60", "D"])
def test_a_symbol_trading_again_takes_the_live_path_not_the_delisted_answer(sym, tf, live_inner):
    last = RECORDS[sym]["last_date"]
    _plant(sym, [_row(last, 1000), _row(_day(4), 358064), _row(_day(1), 143)])
    r = bars.serve_bars(sym, tf=tf, bars=200, since="", to="")
    body = _body(r)
    assert live_inner == [(sym, tf)], f"{sym} tf={tf} trades again but went to the frozen branch: {body}"
    assert body.get("reason") != "delisted" and len(body["bars"]) == 1, body
    assert bars_fetch.delisted_serve_record(sym) is None


# ---- genuinely dead: the delisted answer, unchanged ----------------------------------------------------------------

def _assert_delisted_intraday(sym, live_inner):
    r = bars.serve_bars(sym, tf="5", bars=200, since="", to="")
    body = _body(r)
    assert live_inner == [], f"{sym} is dead but reached the live path"
    assert r.status_code == 200 and body["bars"] == [] and body.get("no_data") is True, body
    assert body.get("reason") == "delisted", body


def test_a_dead_symbol_with_NO_trade_after_its_last_date_stays_delisted(live_inner):
    _plant("GTLS", [_row("2026-07-14", 584495), _row("2026-07-15", 4653026)])
    _assert_delisted_intraday("GTLS", live_inner)


def test_a_zero_volume_ghost_row_after_the_halt_is_not_a_trade(live_inner):
    # ROKU's tape ends 2026-11-09 v=0; EA's 2026-08-10 v=0. Planted RECENT, so only the v>0 condition keeps them dead.
    _plant("ROKU", [_row("2026-11-06", 11521849), _row(_day(1), 0)])
    _plant("EA", [_row("2026-08-05", 1000), _row(_day(2), 0)])
    _assert_delisted_intraday("ROKU", live_inner)
    _assert_delisted_intraday("EA", live_inner)


def test_trades_after_an_early_registry_date_but_none_recent_stay_delisted(live_inner):
    # BK: registry 2026-05-21, real trades after it, the last 40 days ago (prod: 2026-07-17): dead, not trading again.
    _plant("BK", [_row("2026-05-20", 100), _row(_day(41), 2622878), _row(_day(40), 4855484)])
    _assert_delisted_intraday("BK", live_inner)


def test_the_dead_daily_answer_is_unchanged(monkeypatch, live_inner):
    _plant("GTLS", [_row("2026-07-14", 584495), _row("2026-07-15", 4653026)])
    monkeypatch.setattr(bars, "_augment_daily_with_today", lambda resp, t: resp)
    r = bars.serve_bars("GTLS", tf="D", bars=2000, since="", to="")
    assert live_inner == []
    assert 'desc="delisted' in (r.headers.get("Server-Timing") or "")
    assert [b["t"] for b in _body(r)["bars"]] == ["2026-07-14", "2026-07-15"]


# ---- cost: one store read per symbol per ET day; a fault is not evidence ------------------------------------------

def test_the_verdict_is_read_once_per_symbol_per_day(monkeypatch):
    calls = []
    real = bars_sqlite.has_daily_trade_after
    monkeypatch.setattr(bars_sqlite, "has_daily_trade_after", lambda t, ymd: calls.append((t, ymd)) or real(t, ymd))
    _plant("MAPS", [_row(_day(1), 1796788)])
    today = datetime.now(ET)
    for _ in range(3):
        assert bars_fetch.delisted_serve_record("MAPS", now=today) is None
        assert bars_fetch.delisted_serve_record("GTLS", now=today) is not None
    assert [t for t, _ in calls] == ["MAPS", "GTLS"], calls
    bars_fetch.delisted_serve_record("MAPS", now=today + timedelta(days=1))
    assert [t for t, _ in calls] == ["MAPS", "GTLS", "MAPS"], "a new ET day asks again"


def test_a_store_fault_keeps_the_registry_answer_and_caches_nothing(monkeypatch):
    def boom(t, ymd):
        raise RuntimeError("database is locked")
    monkeypatch.setattr(bars_sqlite, "has_daily_trade_after", boom)
    assert bars_fetch.delisted_serve_record("MAPS") == RECORDS["MAPS"]
    assert "MAPS" not in bars_fetch._trading_again


def test_a_live_symbol_without_a_record_never_reads_the_store(monkeypatch):
    monkeypatch.setattr(bars_sqlite, "has_daily_trade_after",
                        lambda t, ymd: (_ for _ in ()).throw(AssertionError("store read for an unregistered symbol")))
    assert bars_fetch.delisted_serve_record("AAPL") is None
