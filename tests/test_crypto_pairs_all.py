"""Every FMP crypto pair, on every chart timeframe, searchable (2026-12-04, `api/crypto_bars.py`).

Owner: "does it work as charts on all timeframes in the charts widgets and searchable for all cryptos".
Every price here is INVENTED; no test reaches a vendor (`no_live_vendor`, shared with
tests/test_crypto_bars.py, fails the test on any network connection or Yahoo read).

What is pinned:
  * FMP's pair list: parsed to exact `XXXUSD` symbols, held on disk, read in the BACKGROUND only
    while the switch is on, a stub answer is no list; a listed symbol that is also a site ticker
    is NOT a pair (the stock wins);
  * matching stays exact: `BTC` is the fund, `BTC-USD` / `X:BTCUSD` / `BTCUSDT` are not pairs;
  * intraday: each chart timeframe asks FMP's matching interval, stamps are New York wall time
    converted with DST right (summer, winter, both 2026 change nights), every hour of every day
    (a Saturday bar is served), numeric `t` as a stock's intraday bar, the request never waits on
    the vendor, a refresh at most once a minute, `since=` deltas, `to=` scroll-back windows;
  * the symbol search: btc / bitcoin / BTCUSD / eth / solana / SOLUSD, the fund BTC first for "BTC";
  * the bars tier hands a pair-shaped symbol to web while it holds no list.
"""
import datetime as dt
import json
import os
from types import SimpleNamespace

import pytest

from api import crypto_bars
from api.services import fmp_client as fc
from tests.test_crypto_bars import (  # noqa: F401 - fixtures used by name
    ADMIN, MEMBER, Clock, Deferred, Inline, _get, _route, _tier_app, app, as_caller, no_live_vendor,
)

UTC = dt.timezone.utc
SAT = dt.datetime(2026, 11, 14, 17, 0, tzinfo=UTC).timestamp()      # Saturday 12:00 New York (EST)
LIST = [
    {"symbol": "BTCUSD", "name": "Bitcoin USD", "exchange": "CCC"},
    {"symbol": "ETHUSD", "name": "Ethereum USD", "exchange": "CCC"},
    {"symbol": "SOLUSD", "name": "Solana USD", "exchange": "CCC"},
    {"symbol": "DOGEUSD", "name": "Dogecoin USD", "exchange": "CCC"},
    {"symbol": "BTTUSD", "name": "BitTorrent USD", "exchange": "CCC"},
    {"symbol": "ETHFIUSD", "name": "ether.fi USD", "exchange": "CCC"},
    {"symbol": "1INCHUSD", "name": "1inch USD", "exchange": "CCC"},
    {"symbol": "CUSD", "name": "Celo Dollar USD", "exchange": "CCC"},       # collides (see `site`)
    {"symbol": "GUSD", "name": "Gemini Dollar USD", "exchange": "CCC"},     # collides through the index
    {"symbol": "ATMUSD", "name": "Atletico De Madrid Fan Token USD", "exchange": "CCC"},
    {"symbol": "BTCEUR", "name": "Bitcoin EUR", "exchange": "CCC"},         # not USD: not served
    {"symbol": "BTC-USD", "name": "x", "exchange": "CCC"},                  # not the shape
    {"symbol": None, "name": "broken"}, "garbage",
]


class FakeFmp:
    """The crypto list and intraday reads. `minutes` rows per answer, newest first, New York text."""
    def __init__(self, clock):
        self.clock = clock
        self.list_calls = 0
        self.list_value = LIST
        self.intraday_calls = []
        self.intraday_value = None      # a fixed answer when set

    def crypto_list(self, *, timeout=None):
        self.list_calls += 1
        return SimpleNamespace(value=self.list_value)

    def intraday(self, symbol, interval, frm=None, to=None, *, timeout=None):
        self.intraday_calls.append((symbol, interval, frm, to))
        if self.intraday_value is not None:
            return SimpleNamespace(value=self.intraday_value)
        step = {"1min": 60, "5min": 300, "15min": 900, "30min": 1800, "1hour": 3600}[interval]
        now_end = int(self.clock()) // step * step + step
        if frm and to:      # a window: every bar of the New York days `frm`..`to`
            z = crypto_bars._zone()
            first = int(dt.datetime.fromisoformat(frm).replace(tzinfo=z).timestamp())
            end = min(now_end, int(dt.datetime.fromisoformat(to).replace(tzinfo=z).timestamp()) + 86400)
            return SimpleNamespace(value=ny_rows(first, end, step))
        return SimpleNamespace(value=ny_rows(now_end - 40 * step, now_end, step))   # the default depth


def ny_rows(first, end, step):
    """Invented rows for every bar start in [first, end), NEWEST first, stamped in New York time."""
    z = crypto_bars._zone()
    out = []
    t = end - step
    while t >= first:
        i = t // step
        o = 100.0 + (i % 50)
        out.append({"date": dt.datetime.fromtimestamp(t, z).strftime("%Y-%m-%d %H:%M:%S"),
                    "open": o, "high": o + 2, "low": o - 1, "close": o + 1, "volume": 3.0})
        t -= step
    return out


@pytest.fixture(autouse=True)
def fresh(monkeypatch, tmp_path):
    crypto_bars._reset_for_tests()
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    monkeypatch.setattr(crypto_bars, "_DISK_DIR", str(tmp_path / "crypto_bars_cache"))
    # the site's tickers: CUSD is a listed stock here, GUSD is in the search index only
    monkeypatch.setattr(crypto_bars, "_site_static", frozenset({"AAPL", "BTC", "CUSD"}))
    from api.services import ticker_search_index as tsi
    monkeypatch.setattr(tsi, "contains", lambda s: str(s).upper() == "GUSD")
    yield
    crypto_bars._reset_for_tests()


@pytest.fixture
def clock(monkeypatch):
    c = Clock(SAT)
    monkeypatch.setattr(crypto_bars, "_now", c)
    return c


@pytest.fixture
def fmp(monkeypatch, clock):
    f = FakeFmp(clock)
    monkeypatch.setattr(fc, "get_crypto_list", f.crypto_list)
    monkeypatch.setattr(fc, "get_crypto_intraday", f.intraday)
    monkeypatch.setattr(fc, "get_crypto_history_eod_full",
                        lambda *a, **k: pytest.fail("no daily read in these tests"))
    return f


@pytest.fixture
def inline(monkeypatch):
    monkeypatch.setattr(crypto_bars, "_pool", Inline())


@pytest.fixture
def deferred(monkeypatch):
    d = Deferred()
    monkeypatch.setattr(crypto_bars, "_pool", d)
    return d


def listed(fmp):
    assert crypto_bars._refresh_list() is True


# ── 1. the list ──────────────────────────────────────────────────────────────────────────

def test_the_list_is_exact_usd_symbols_with_their_names(fmp):
    listed(fmp)
    assert set(crypto_bars._listed) == {"BTCUSD", "ETHUSD", "SOLUSD", "DOGEUSD", "BTTUSD", "ETHFIUSD",
                                        "1INCHUSD", "CUSD", "GUSD", "ATMUSD"}
    assert crypto_bars._listed["ETHUSD"] == {"name": "Ethereum", "base": "ETH", "quote": "USD"}
    assert crypto_bars._listed["ATMUSD"]["name"] == "Atletico De Madrid Fan Token"


def test_a_listed_symbol_that_is_a_site_ticker_is_not_a_pair_the_stock_wins(fmp):
    listed(fmp)
    assert crypto_bars.collisions() == ["CUSD", "GUSD"]
    for s in ("CUSD", "GUSD"):
        assert crypto_bars.is_pair(s) is False and crypto_bars.pair_info(s) is None
        assert crypto_bars.search_pairs(s) == []
    assert [p["symbol"] for p in crypto_bars.pairs_public() if p["symbol"] in ("CUSD", "GUSD")] == []


def test_the_static_site_tickers_are_the_cap_universe_and_the_etf_list(monkeypatch):
    monkeypatch.setattr(crypto_bars, "_site_static", None)
    got = crypto_bars._static_site_tickers()
    assert "AAPL" in got and "SPY" in got and len(got) > 1000
    assert not any(s.endswith("USD") and crypto_bars._PAIR_SHAPE.match(s) and s in ("BTCUSD", "ETHUSD")
                   for s in got)


def test_matching_stays_exact_btc_is_the_fund(fmp):
    listed(fmp)
    for yes in ("BTCUSD", "ethusd", " SOLUSD ", "1INCHUSD"):
        assert crypto_bars.is_pair(yes), yes
    for no in ("BTC", "ETH", "BTC-USD", "X:BTCUSD", "BTCUSDT", "BTCEUR", "XBTCUSD", "USD", "", None, 7):
        assert crypto_bars.is_pair(no) is False, no
    assert crypto_bars.pair_info("SOLUSD")["name"] == "Solana"
    assert crypto_bars.pair_info("BTCUSD")["name"] == "Bitcoin"          # the hand-kept row


def test_off_the_list_is_never_read_and_only_btcusd_is_a_pair(monkeypatch, fmp, deferred):
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "0")
    assert crypto_bars.is_pair("ETHUSD") is False
    assert crypto_bars.is_pair("BTCUSD") is True
    assert crypto_bars.search_pairs("eth") == []
    assert fmp.list_calls == 0 and deferred.jobs == []


def test_the_list_is_read_in_the_background_never_on_the_request(fmp, deferred):
    assert crypto_bars.is_pair("ETHUSD") is False          # not yet known: the stock path, no wait
    assert fmp.list_calls == 0 and len(deferred.jobs) == 1
    assert crypto_bars.is_pair("SOLUSD") is False and len(deferred.jobs) == 1   # one read at a time
    deferred.run()
    assert fmp.list_calls == 1 and crypto_bars.is_pair("ETHUSD") is True
    assert crypto_bars.is_pair("SOLUSD") and deferred.jobs == []                # fresh: not asked again


def test_the_list_is_read_again_after_a_day(fmp, clock, inline):
    crypto_bars.is_pair("ETHUSD")
    assert fmp.list_calls == 1
    clock.now += crypto_bars.LIST_TTL_S - 5
    crypto_bars.is_pair("ETHUSD")
    assert fmp.list_calls == 1
    clock.now += 10
    crypto_bars.is_pair("ETHUSD")
    assert fmp.list_calls == 2


def test_the_list_survives_a_restart_on_disk(fmp, inline):
    listed(fmp)
    path = os.path.join(crypto_bars._DISK_DIR, "_pairs_list.json")
    assert json.load(open(path, encoding="utf-8"))["pairs"]["SOLUSD"]["name"] == "Solana"
    crypto_bars._reset_for_tests()
    crypto_bars._site_static = frozenset({"CUSD"})
    fmp.list_value = []                                   # the vendor answers nothing after the restart
    assert crypto_bars.is_pair("SOLUSD") is True          # the disk copy serves
    assert fmp.list_calls == 1                            # it is fresh: no second read


@pytest.mark.parametrize("answer", [[], [{"symbol": "ETHUSD", "name": "Ethereum USD"}], {"Error": "x"}, None])
def test_a_stub_or_refused_list_is_no_list_and_the_held_one_stays(fmp, answer):
    listed(fmp)
    fmp.list_value = answer
    assert crypto_bars._refresh_list() is False
    assert crypto_bars.is_pair("SOLUSD") is True


# ── 2. New York wall time -> UTC ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("text,want", [
    ("2026-12-03 22:55:00", dt.datetime(2026, 12, 4, 3, 55, tzinfo=UTC)),    # EST: UTC-5 (the live check)
    ("2026-07-01 12:00:00", dt.datetime(2026, 7, 1, 16, 0, tzinfo=UTC)),     # EDT: UTC-4
    ("2026-03-08 01:00:00", dt.datetime(2026, 3, 8, 6, 0, tzinfo=UTC)),      # spring forward: before
    ("2026-03-08 03:00:00", dt.datetime(2026, 3, 8, 7, 0, tzinfo=UTC)),      # ...and after (one hour on)
])
def test_new_york_wall_time_is_converted_with_dst(text, want):
    assert crypto_bars.ny_wall_to_utc(text) == int(want.timestamp())


def test_the_fall_back_night_keeps_both_one_oclock_hours():
    # 2026-11-01: 01:00 EDT (05:00Z) and 01:00 EST (06:00Z) are both written "01:00"; newest first
    rows = [{"date": d, "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": 1} for d in
            ("2026-11-01 02:00:00", "2026-11-01 01:00:00", "2026-11-01 01:00:00", "2026-11-01 00:00:00")]
    got = crypto_bars._parse_intraday(rows, 3600)
    hours = [dt.datetime.fromtimestamp(t, UTC).hour for t in sorted(got)]
    assert hours == [4, 5, 6, 7]


def test_an_intraday_row_that_does_not_parse_or_is_off_grid_is_dropped():
    good = {"date": "2026-11-14 10:05:00", "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": None}
    rows = [good,
            {**good, "date": "2026-11-14 10:07:00"},                  # off the 5-minute grid
            {**good, "date": "nonsense"}, {**good, "open": 0}, {**good, "high": 0.1},
            {**good, "close": "x"}, {"date": "2026-11-14 10:10:00"}, None, 5]
    got = crypto_bars._parse_intraday(rows, 300)
    assert list(got) == [crypto_bars.ny_wall_to_utc("2026-11-14 10:05:00")]
    assert got[list(got)[0]]["v"] == 0.0


# ── 3. every timeframe ───────────────────────────────────────────────────────────────────

def test_the_intraday_table_is_the_charts_native_intraday_set():
    from api.services.bars_tf import CANONICAL
    assert tuple(crypto_bars.SERVED_TFS) == tuple(CANONICAL)
    assert {tf: v[0] for tf, v in crypto_bars.INTRADAY.items()} == {
        "1": "1min", "5": "5min", "15": "15min", "30": "30min", "60": "1hour"}
    assert all(v[1] == int(tf) * 60 for tf, v in crypto_bars.INTRADAY.items())


@pytest.mark.parametrize("tf,interval", [("1", "1min"), ("5", "5min"), ("15", "15min"), ("30", "30min"),
                                         ("60", "1hour")])
def test_each_timeframe_reads_its_fmp_interval_and_serves_numeric_bar_starts(fmp, inline, tf, interval):
    listed(fmp)
    status, body = crypto_bars.serve_bars("SOLUSD", tf, 1000)
    assert status == 200, body
    assert fmp.intraday_calls == [("SOLUSD", interval, None, None)]
    step = int(tf) * 60
    ts = [b["t"] for b in body["bars"]]
    assert ts and all(isinstance(t, int) and t % step == 0 for t in ts)
    assert ts == sorted(ts) and len(set(ts)) == len(ts)
    assert body["source"] == "FMP" and body["tf"] == tf and body["ticker"] == "SOLUSD"
    assert body["contract"] and body["grid"]


def test_a_saturday_intraday_bar_is_served_round_the_clock(fmp, inline, clock):
    listed(fmp)
    _, body = crypto_bars.serve_bars("ETHUSD", "60", 1000)
    days = {dt.datetime.fromtimestamp(b["t"], crypto_bars._zone()).strftime("%a") for b in body["bars"]}
    hours = {dt.datetime.fromtimestamp(b["t"], crypto_bars._zone()).hour for b in body["bars"]}
    assert "Sat" in days and "Fri" in days
    assert hours == set(range(24))                      # pre-dawn and late night too: no session clip
    newest = body["bars"][-1]
    assert newest["t"] <= clock.now < newest["t"] + 3600 and body["newest_bar_is_forming"] is True


def test_a_cold_intraday_request_never_waits_on_the_vendor(fmp, deferred):
    listed(fmp)
    status, body = crypto_bars.serve_bars("ETHUSD", "5", 100)
    assert (status, body["error"]) == (503, "warming")
    assert fmp.intraday_calls == [] and len(deferred.jobs) == 1
    status, _ = crypto_bars.serve_bars("ETHUSD", "5", 100)
    assert status == 503 and len(deferred.jobs) == 1                  # one build per pair+tf
    deferred.run()
    status, body = crypto_bars.serve_bars("ETHUSD", "5", 100)
    assert status == 200 and len(body["bars"]) == 40


def test_intraday_is_refreshed_at_most_once_per_ttl(fmp, inline, clock):
    # (2026-12-04) every 20 s while viewed (was once a minute): FMP's real bar replaces the live
    # provisional one sooner; still one job per pair+tf and only while someone asks
    assert crypto_bars.INTRADAY_TTL_S == 20
    listed(fmp)
    crypto_bars.serve_bars("ETHUSD", "1", 100)
    crypto_bars.serve_bars("ETHUSD", "1", 100)
    clock.now += crypto_bars.INTRADAY_TTL_S - 1
    crypto_bars.serve_bars("ETHUSD", "1", 100)
    assert len(fmp.intraday_calls) == 1
    clock.now += 2
    _, body = crypto_bars.serve_bars("ETHUSD", "1", 100)
    assert len(fmp.intraday_calls) == 2
    assert body["bars"][-1]["t"] <= clock.now                          # the newer bars were merged on


def test_since_is_a_delta_from_the_bar_named(fmp, inline):
    listed(fmp)
    _, full = crypto_bars.serve_bars("ETHUSD", "15", 1000)
    pivot = full["bars"][-3]["t"]
    for since in (pivot, pivot * 1000, str(pivot)):
        _, d = crypto_bars.serve_bars("ETHUSD", "15", 1000, since=since)
        assert d["delta"] is True and [b["t"] for b in d["bars"]] == [b["t"] for b in full["bars"][-3:]]


def test_to_reads_one_older_window_in_the_background_and_says_filling(fmp, deferred, clock):
    listed(fmp)
    crypto_bars.serve_bars("ETHUSD", "5", 100)
    deferred.run()
    _, first = crypto_bars.serve_bars("ETHUSD", "5", 2000)
    oldest = first["bars"][0]["t"]
    day = dt.datetime.fromtimestamp(oldest, crypto_bars._zone()).date().isoformat()
    _, win = crypto_bars.serve_bars("ETHUSD", "5", 2000, to=day)
    assert win.get("filling") is True and len(deferred.jobs) == 1     # one window read, in the background
    deferred.run()
    assert fmp.intraday_calls[-1][1:] == ("5min", (dt.date.fromisoformat(day) - dt.timedelta(days=10)).isoformat(), day)
    _, win = crypto_bars.serve_bars("ETHUSD", "5", 2000, to=day)
    assert win["bars"][0]["t"] < oldest                               # older bars are now there


def test_a_window_with_nothing_older_is_the_floor_and_is_not_asked_again(fmp, deferred):
    listed(fmp)
    crypto_bars.serve_bars("ETHUSD", "60", 100)
    deferred.run()
    _, first = crypto_bars.serve_bars("ETHUSD", "60", 5000)
    day = dt.datetime.fromtimestamp(first["bars"][0]["t"], crypto_bars._zone()).date().isoformat()
    fmp.intraday_value = []                                           # nothing before the oldest bar
    crypto_bars.serve_bars("ETHUSD", "60", 5000, to=day)
    deferred.run()
    calls = len(fmp.intraday_calls)
    _, again = crypto_bars.serve_bars("ETHUSD", "60", 5000, to=day)
    assert "filling" not in again and deferred.jobs == [] and len(fmp.intraday_calls) == calls


def test_an_intraday_series_survives_a_restart_on_disk(fmp, inline):
    listed(fmp)
    _, before = crypto_bars.serve_bars("SOLUSD", "30", 100)
    assert os.path.exists(os.path.join(crypto_bars._DISK_DIR, "SOLUSD_30.json"))
    calls = len(fmp.intraday_calls)
    crypto_bars._held.clear()
    crypto_bars._intra_lru.clear()
    _, after = crypto_bars.serve_bars("SOLUSD", "30", 100)
    assert after["bars"] == before["bars"] and len(fmp.intraday_calls) == calls


def test_memory_holds_a_bounded_number_of_intraday_series(fmp, inline):
    listed(fmp)
    for pair in ("ETHUSD", "SOLUSD", "DOGEUSD", "BTTUSD"):         # 20 series: more than the cap
        for tf in ("1", "5", "15", "30", "60"):
            crypto_bars.serve_bars(pair, tf, 10)
    held = [k for k in crypto_bars._held if "@" in k]
    assert len(held) == crypto_bars.INTRADAY_MEM_MAX


def test_a_failed_intraday_read_keeps_the_held_copy_and_says_so(fmp, inline, clock, monkeypatch):
    listed(fmp)
    _, ok = crypto_bars.serve_bars("ETHUSD", "5", 100)
    clock.now += 120
    monkeypatch.setattr(fc, "get_crypto_intraday", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("x")))
    _, body = crypto_bars.serve_bars("ETHUSD", "5", 100)
    assert body["refresh_state"] == "failed" and body["bars"][:5] == ok["bars"][:5]


# ── 4. the search ────────────────────────────────────────────────────────────────────────

def test_search_finds_a_pair_by_symbol_coin_and_name(fmp):
    listed(fmp)
    first = lambda q: crypto_bars.search_pairs(q)[0]          # noqa: E731
    assert first("btc") == (0, {"ticker": "BTCUSD", "name": "Bitcoin", "type": "crypto", "exchange": "Crypto",
                                "entity_id": None, "crypto": True})
    assert first("bitcoin")[1]["ticker"] == "BTCUSD" and first("bitcoin")[0] == 0
    assert first("BTCUSD")[1]["ticker"] == "BTCUSD"
    assert first("eth")[1]["ticker"] == "ETHUSD" and first("eth")[0] == 0
    assert first("solana")[1]["ticker"] == "SOLUSD" and first("SOLUSD")[1]["ticker"] == "SOLUSD"
    assert [r["ticker"] for _t, r in crypto_bars.search_pairs("eth")] == ["ETHUSD", "ETHFIUSD"]
    # "bit": Bitcoin (a top coin) ranks before BitTorrent
    assert [r["ticker"] for _t, r in crypto_bars.search_pairs("bit")][:2] == ["BTCUSD", "BTTUSD"]
    assert crypto_bars.search_pairs("b") == [] and crypto_bars.search_pairs("") == []
    assert crypto_bars.search_pairs("zzzz") == []


def _search(monkeypatch, q, live_rows):
    from api.routers import ticker_search as ts
    from api.services import ticker_search_index as tsi
    from api.services import web_roles
    monkeypatch.setattr(web_roles, "is_follower", lambda: False)
    monkeypatch.setattr(tsi, "ready", lambda: True)
    monkeypatch.setattr(tsi, "search", lambda *a, **k: [dict(r) for r in live_rows])
    from api.services import delisted_registry
    monkeypatch.setattr(delisted_registry, "search", lambda *a, **k: [])
    return ts.ticker_search(q=q, limit=20, type="", uct_session=None, response=None)["results"]


FUND = {"ticker": "BTC", "name": "Grayscale Bitcoin Mini Trust", "type": "etf", "exchange": "NYSE Arca",
        "entity_id": None}
IBIT = {"ticker": "IBIT", "name": "iShares Bitcoin Trust", "type": "etf", "exchange": "NASDAQ", "entity_id": None}


def test_the_ticker_search_offers_the_pair_and_btc_still_offers_the_fund_first(monkeypatch, fmp):
    listed(fmp)
    got = _search(monkeypatch, "BTC", [FUND, IBIT])
    assert [r["ticker"] for r in got][:3] == ["BTC", "BTCUSD", "IBIT"]
    assert got[1]["type"] == "crypto" and got[1]["name"] == "Bitcoin"
    got = _search(monkeypatch, "bitcoin", [IBIT, FUND])
    assert [r["ticker"] for r in got][:3] == ["BTCUSD", "IBIT", "BTC"]
    got = _search(monkeypatch, "solana", [])
    assert [r["ticker"] for r in got] == ["SOLUSD"]
    got = _search(monkeypatch, "eth", [])
    assert [r["ticker"] for r in got] == ["ETHUSD", "ETHFIUSD"]


@pytest.mark.parametrize("raw", ["0", "admin", None])
def test_the_ticker_search_has_no_crypto_rows_unless_the_switch_is_on_for_everyone(monkeypatch, fmp, raw):
    listed(fmp)
    if raw is None:
        monkeypatch.delenv("CRYPTO_BARS_ENABLED", raising=False)
    else:
        monkeypatch.setenv("CRYPTO_BARS_ENABLED", raw)
    assert [r["ticker"] for r in _search(monkeypatch, "BTC", [FUND, IBIT])] == ["BTC", "IBIT"]


# ── 5. the routes and the tier ───────────────────────────────────────────────────────────

def test_the_pairs_route_answers_one_symbol(app, as_caller, fmp):
    listed(fmp)
    as_caller(MEMBER)
    assert _get(app, "/api/crypto/pairs?symbol=solusd").json()["pairs"] == [
        {"symbol": "SOLUSD", "name": "Solana", "base": "SOL", "quote": "USD"}]
    for not_one in ("BTC", "CUSD", "NOPEUSD", "AAPL"):
        assert _get(app, f"/api/crypto/pairs?symbol={not_one}").json()["pairs"] == [], not_one
    every = _get(app, "/api/crypto/pairs").json()["pairs"]
    assert [p["symbol"] for p in every][:3] == ["BTCUSD", "ETHUSD", "SOLUSD"]
    assert "CUSD" not in {p["symbol"] for p in every}


def test_a_listed_pair_is_charted_through_the_bars_route_on_intraday(app, as_caller, fmp, inline):
    listed(fmp)
    as_caller(MEMBER)
    r = _get(app, "/api/bars/ETHUSD?tf=5m&bars=30")              # an alias, canonicalised by the route
    body = r.json()
    assert r.status_code == 200 and body["tf"] == "5" and len(body["bars"]) == 30
    assert r.headers["cache-control"] == "no-store, must-revalidate"
    h = _get(app, "/api/bars-history/ETHUSD?tf=5&bars=10").json()
    assert h["sealed"] is True and len(h["bars"]) == 10 and isinstance(h["last_sealed"], int)


def test_the_tier_hands_a_pair_shaped_symbol_to_web_while_it_holds_no_list(monkeypatch, fmp, deferred):
    bam, app, reached = _tier_app(monkeypatch)
    for t in ("ETHUSD", "solusd", "1INCHUSD"):
        assert _route(app, "/api/bars/{ticker}")(t, tf="5", bars=5, since="", to="", warm=0,
                                                 session="").status_code == 501, t
    for t in ("AAPL", "BTC", "CUSD", "GUSD", "BTC-USD", "X:BTCUSD", "BTCUSDT"):
        assert crypto_bars.handoff_candidate(t) is False, t
    listed(fmp)                                                  # holding the list: exact again
    assert crypto_bars.handoff_candidate("ETHUSD") is True
    assert crypto_bars.handoff_candidate("NOPEUSD") is False
    assert reached == []
