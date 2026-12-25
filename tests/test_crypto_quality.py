"""Crypto quality (2026-12-05): the top-150 list, its preload, search quality, the price cross-check,
the plan budget table and the admin health section.

Owner: "preload the TOP 150 coins". Every price and coin here is INVENTED; no test reaches a vendor
(`no_live_vendor`), and the CoinGecko key is the stand-in "placeholder".

Pinned:
  * the budget: ONE table keyed by plan (`basic` default, `analyst`), every row fits its month;
  * the top list: one `/coins/markets` call (1 REST credit), held on disk, read in the background
    only while the switch is on and a key is set; mapped to FMP pairs by symbol AND name; the
    unmatched recorded with why;
  * the preload: one job per step, biggest coin first, a fresh or viewed series skipped, the FMP
    headroom respected, DISK only (memory's cap untouched), a top-up reads only the days since the
    copy held, and a preloaded chart answers at once instead of "warming";
  * search: ranked by market value, logos from CoinGecko, a barely-trading pair CoinGecko does not
    know hidden (but still offered to its exact symbol), nothing hidden when a list is missing;
  * the price cross-check: "ok" / "diverged" in the bars and quote answers, one log line an hour;
  * health: every part present, no key in it.
"""
import json
import logging
import os

import pytest

from api import crypto_bars
from api.services import coingecko as cg
from api.services import crypto_live as cl
from api.services import crypto_markets as cm
from api.services import crypto_preload as cp
from tests.test_crypto_bars import (  # noqa: F401 - fixtures used by name
    ADMIN, MEMBER, _get, app, as_caller, no_live_vendor,
)
from tests.test_crypto_live import KEY, keyed, lagging_fmp, live_reset, rec  # noqa: F401
from tests.test_crypto_pairs_all import (  # noqa: F401 - fixtures used by name
    clock, deferred, fmp, fresh, inline, listed,
)


@pytest.fixture(autouse=True)
def quality_reset(monkeypatch, clock):
    cm._reset_for_tests()
    cp._reset_for_tests()
    monkeypatch.setattr(cm, "_now", clock)
    monkeypatch.setattr(cp, "_now", clock)
    spawned = []
    monkeypatch.setattr(cm, "_spawn", lambda fn, name: spawned.append((name, fn)))
    cm._spawned = spawned
    yield
    cm._reset_for_tests()
    cp._reset_for_tests()


def coin(rank, cid, sym, name, image=True, **extra):
    return {"id": cid, "symbol": sym, "name": name, "market_cap_rank": rank,
            "image": f"https://coin-images.example/{cid}.png" if image else None,
            "current_price": 10.0 * rank, "market_cap": 1e12 / rank, "total_volume": 1e9 / rank,
            "price_change_percentage_24h": 1.5, **extra}


MARKETS = [
    coin(1, "bitcoin", "btc", "Bitcoin"),
    coin(2, "ethereum", "eth", "Ethereum"),
    coin(3, "tether", "usdt", "Tether"),                            # FMP lists no USDTUSD here
    coin(5, "solana", "sol", "Solana"),
    coin(8, "dogecoin", "doge", "Dogecoin"),
    coin(20, "atm-other", "atm", "Some Other ATM"),                 # FMP's ATMUSD is another coin
    coin(30, "celo-dollar", "cusd", "Celo Dollar"),                 # CUSD is a site stock: the stock wins
    coin(160, "1inch", "1inch", "1inch"),                          # ranked, not preloaded (rank > 150)
] + [coin(200 + i, f"filler-{i}", f"f{i}", f"F{i}") for i in range(50)]


def markets(monkeypatch, rows=MARKETS):
    calls = []

    def fake(path, params, timeout=None):
        calls.append((path, dict(params)))
        return [dict(r) for r in rows]
    monkeypatch.setattr(cg, "_get_raw", fake)
    return calls


def top(monkeypatch, fmp):
    listed(fmp)
    markets(monkeypatch)
    assert cm.refresh_top() is True


# ── the budget table ───────────────────────────────────────────────────────────────────────

def test_every_plan_row_fits_its_month():
    assert set(cg.PLAN_BUDGETS) == {"basic", "analyst"}
    for name, row in cg.PLAN_BUDGETS.items():
        assert 31 * (row["rest_calls_per_day"] + row["stream_credits_per_day"]) <= row["monthly_credits"], name
        # the strip at its hold, the coin names list and the top list fit the REST ceiling
        assert 86400 / cg.QUOTE_TTL_S + cl.MAP_PAGES + cm.TOP_PAGES + 86400 // cm.RETRY_S * cm.TOP_PAGES <= row["rest_calls_per_day"], name
    assert cg.PLAN_BUDGETS["analyst"]["monthly_credits"] == 500_000


@pytest.mark.parametrize("raw,want", [(None, "basic"), ("", "basic"), ("analyst", "analyst"),
                                      ("ANALYST ", "analyst"), ("pro", "basic"), ("basic", "basic")])
def test_the_plan_is_one_variable_and_unknown_is_the_smaller_plan(monkeypatch, raw, want):
    if raw is None:
        monkeypatch.delenv("COINGECKO_PLAN", raising=False)
    else:
        monkeypatch.setenv("COINGECKO_PLAN", raw)
    assert cg.plan_name() == want


def test_the_caps_come_from_the_plan_row():
    row = cg.PLAN_BUDGETS[cg.PLAN]
    assert cg.DAILY_CALL_CAP == row["rest_calls_per_day"]
    assert cg.STREAM_DAILY_CREDIT_CAP == row["stream_credits_per_day"]
    assert cg.PLAN_MONTHLY_CREDITS == row["monthly_credits"]
    assert cg.budget()["plan"] == cg.PLAN


# ── the top list ───────────────────────────────────────────────────────────────────────────

def test_the_top_list_is_one_markets_call_and_one_rest_credit(monkeypatch, fmp, keyed):
    listed(fmp)
    calls = markets(monkeypatch)
    assert cm.refresh_top() is True
    assert calls == [("/coins/markets", {"vs_currency": "usd", "order": "market_cap_desc",
                                         "per_page": "250", "page": "1"})]
    assert cg.budget()["calls"] == 1


def test_the_rest_cap_bounds_the_top_list(monkeypatch, fmp, keyed):
    listed(fmp)
    calls = markets(monkeypatch)
    monkeypatch.setattr(cg, "DAILY_CALL_CAP", 0)
    assert cm.refresh_top() is False and calls == []
    assert cm._top["failed_at"] is not None


def test_coins_are_mapped_by_symbol_and_name_and_the_rest_recorded(monkeypatch, fmp, keyed):
    top(monkeypatch, fmp)
    assert cm.top_pairs() == ["BTCUSD", "ETHUSD", "SOLUSD", "DOGEUSD", "1INCHUSD"]
    assert cm.info("DOGEUSD") == {"rank": 8, "id": "dogecoin", "market_cap": 1e12 / 8, "volume_24h": 1e9 / 8,
                                  "change_24h_pct": 1.5, "image": "https://coin-images.example/dogecoin.png"}
    why = {u["symbol"]: u["why"] for u in cm.unmatched()}
    assert why["USDT"] == "no_fmp_pair" and why["ATM"] == "name_differs" and why["CUSD"] == "no_fmp_pair"
    assert "1INCH" not in why and "1INCH" not in [u["symbol"] for u in cm.unmatched(250)]
    # the 150 biggest MATCHED coins: 1INCH (rank 160) fills a place the unmatched coins left
    assert cm.ranks()["1INCHUSD"] == 160 and cm.top_pairs()[-1] == "1INCHUSD"
    assert cm.top_pairs(3) == ["BTCUSD", "ETHUSD", "SOLUSD"]


def test_a_short_or_failed_answer_keeps_the_held_list(monkeypatch, fmp, keyed):
    top(monkeypatch, fmp)
    markets(monkeypatch, MARKETS[:10])
    assert cm.refresh_top() is False
    assert cm.top_pairs()[0] == "BTCUSD"


def test_the_top_list_survives_a_restart_on_disk(monkeypatch, fmp, keyed):
    top(monkeypatch, fmp)
    cm._reset_for_tests()
    assert cm.top_pairs() == []
    cm.ensure()                                   # loads the disk copy; nothing is due
    assert cm.top_pairs() == ["BTCUSD", "ETHUSD", "SOLUSD", "DOGEUSD", "1INCHUSD"]
    assert [n for n, _f in cm._spawned] == ["crypto-markets-activity"]


def test_ensure_reads_in_the_background_only_with_a_key_and_the_switch(monkeypatch, fmp, keyed):
    calls = markets(monkeypatch)
    cm.ensure()
    assert calls == [] and sorted(n for n, _f in cm._spawned) == ["crypto-markets-activity", "crypto-markets-top"]
    cm._spawned.clear()
    cm._reset_for_tests()
    monkeypatch.delenv("COINGECKO_API_KEY")
    cm.ensure()
    assert cm._spawned == []
    monkeypatch.setenv("COINGECKO_API_KEY", KEY)
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "0")
    cm.ensure()
    assert cm._spawned == []


# ── the preload ────────────────────────────────────────────────────────────────────────────

def test_the_preload_walks_the_top_pairs_biggest_first_one_job_per_step(monkeypatch, fmp, keyed):
    top(monkeypatch, fmp)
    ran = []
    monkeypatch.setattr(cp, "run_job", lambda p, tf: ran.append((p, tf)) or "done")
    monkeypatch.setattr(cp, "_headroom_ok", lambda: True)
    monkeypatch.setattr(crypto_bars, "disk_saved_at", lambda p, tf: None)
    for _ in range(12):
        assert cp.step() == "done"
    five = ["BTCUSD", "ETHUSD", "SOLUSD", "DOGEUSD", "1INCHUSD"]
    assert ran == [(p, "D") for p in five] + [("BTCUSD", tf) for tf in cp.TFS[1:]] + [("ETHUSD", "1"), ("ETHUSD", "5")]
    st = cp.status()
    assert st["source"] == "coingecko" and st["pairs"] == 5 and st["jobs_in_cycle"] == 30
    assert st["position"] == 12 and st["done"] == 12


def test_a_fresh_or_viewed_series_is_skipped_and_a_full_pass_starts_the_next_cycle(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    ran = []
    monkeypatch.setattr(cp, "run_job", lambda p, tf: ran.append((p, tf)) or "done")
    monkeypatch.setattr(cp, "_headroom_ok", lambda: True)
    # "just stored", in a clock that has not passed the day's own cut-off since (`_day_final` reads the same clock)
    fresh_disk = {(p, "D") for p in cp.pairs()[0]} | {("BTCUSD", "1")}
    monkeypatch.setattr(crypto_bars, "disk_saved_at",
                        lambda p, tf: clock.now - 5 if (p, tf) in fresh_disk else None)
    crypto_bars._held[crypto_bars._ikey("BTCUSD", "5")] = {"saved_at": clock.now, "series": [{"t": 1}]}
    cp.step()
    cp.step()
    assert ran == [("BTCUSD", "15"), ("BTCUSD", "30")]
    jobs = [("BTCUSD", "D")]
    assert cp.step(jobs) == "idle"                # nothing due anywhere
    assert cp.status()["cycle"] == 1


def test_no_job_while_the_fmp_bucket_is_short(monkeypatch, fmp, keyed):
    top(monkeypatch, fmp)
    monkeypatch.setattr(cp, "run_job", lambda p, tf: pytest.fail("a job ran without headroom"))
    monkeypatch.setattr(crypto_bars, "disk_saved_at", lambda p, tf: None)
    from api.services import fmp_client
    monkeypatch.setattr(fmp_client, "tokens_available", lambda: 100.0)
    monkeypatch.setattr(fmp_client, "budget", lambda: {"ceiling": 500.0})
    assert cp.step() == "headroom" and cp.status()["deferred_headroom"] == 1


def test_without_a_top_list_the_hand_list_is_preloaded(monkeypatch, fmp):
    listed(fmp)
    ps, source = cp.pairs()
    assert source == "hand_list" and ps[:3] == ["BTCUSD", "ETHUSD", "SOLUSD"] and "DOGEUSD" in ps


def test_off_the_preload_does_nothing(monkeypatch, fmp):
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "0")
    monkeypatch.setattr(cp, "run_job", lambda p, tf: pytest.fail("ran while off"))
    assert cp.step() == "off"


def test_a_preloaded_chart_answers_at_once_from_disk_and_memory_is_untouched(fmp, deferred, keyed):
    listed(fmp)
    status, body = crypto_bars.serve_bars("SOLUSD", "5", 50)
    assert status == 503 and body["error"] == "warming"            # before: the cold build
    deferred.jobs.clear()
    crypto_bars._inflight.clear()
    lru = list(crypto_bars._intra_lru)
    assert crypto_bars.preload_intraday("DOGEUSD", "5") == "done"
    assert crypto_bars._ikey("DOGEUSD", "5") not in crypto_bars._held     # disk only
    assert crypto_bars._intra_lru == lru
    assert os.path.exists(os.path.join(crypto_bars._DISK_DIR, "DOGEUSD_5.json"))
    status, body = crypto_bars.serve_bars("DOGEUSD", "5", 50)
    assert status == 200 and len(body["bars"]) > 10 and body["refresh_state"] == "fresh"
    assert deferred.jobs == []                    # fresh: no vendor read was even started


def test_a_top_up_reads_only_the_days_since_the_copy_held(fmp, inline, clock):
    listed(fmp)
    assert crypto_bars.preload_intraday("DOGEUSD", "15") == "done"
    assert fmp.intraday_calls[-1] == ("DOGEUSD", "15min", None, None)      # nothing held: default depth
    clock.now += 900
    assert crypto_bars.preload_intraday("DOGEUSD", "15") == "done"
    sym, interval, frm, to = fmp.intraday_calls[-1]
    assert (sym, interval) == ("DOGEUSD", "15min") and frm == "2026-11-14" and to == "2026-11-14"


def test_a_preload_never_runs_beside_a_members_refresh(fmp, inline):
    listed(fmp)
    crypto_bars._inflight.add(crypto_bars._ikey("DOGEUSD", "5"))
    assert crypto_bars.preload_intraday("DOGEUSD", "5") == "busy" and fmp.intraday_calls == []


def test_a_held_series_in_memory_gets_the_preloaded_copy(fmp, inline, clock):
    listed(fmp)
    key = crypto_bars._ikey("DOGEUSD", "5")
    crypto_bars._held[key] = {"saved_at": clock.now - 3600, "series": []}
    assert crypto_bars.preload_intraday("DOGEUSD", "5") == "done"
    assert crypto_bars._held[key]["saved_at"] == clock.now and crypto_bars._held[key]["series"]


def test_the_daily_preload_writes_disk_only(monkeypatch, fmp, clock):
    listed(fmp)
    entry = {"saved_at": clock.now, "full_at": clock.now, "series": [{"t": 86400 * 20000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]}
    monkeypatch.setattr(crypto_bars, "_build", lambda pair, held, now: entry)
    assert crypto_bars.preload_daily("DOGEUSD") == "done"
    assert "DOGEUSD" not in crypto_bars._held
    assert crypto_bars._load_disk("DOGEUSD")["series"] == entry["series"]


def test_disk_saved_at_is_the_files_time(fmp, inline):
    listed(fmp)
    assert crypto_bars.disk_saved_at("DOGEUSD", "5") is None
    crypto_bars.preload_intraday("DOGEUSD", "5")
    path = os.path.join(crypto_bars._DISK_DIR, "DOGEUSD_5.json")
    os.utime(path, (1_000_000, 1_000_000))
    assert crypto_bars.disk_saved_at("DOGEUSD", "5") == 1_000_000


# ── search ─────────────────────────────────────────────────────────────────────────────────

def activity(monkeypatch, rows):
    from api.services import fmp_client
    fill = [{"symbol": f"FILL{i}USD", "price": 1.0, "volume": 1e6} for i in range(60)]
    from types import SimpleNamespace
    monkeypatch.setattr(fmp_client, "get_crypto_quotes_batch", lambda timeout=None: SimpleNamespace(value=rows + fill))
    assert cm.refresh_activity() is True


def coin_names(clock, by_symbol):
    cl._map.update({"by_symbol": by_symbol, "saved_at": clock.now, "loaded": True})


def test_search_is_ranked_by_market_value_with_logos(monkeypatch, fmp, keyed):
    top(monkeypatch, fmp)
    tickers = lambda q: [r["ticker"] for _t, r in crypto_bars.search_pairs(q)]   # noqa: E731
    # "1": 1INCH (CoinGecko rank 160) before any unranked pair
    assert tickers("eth") == ["ETHUSD", "ETHFIUSD"]
    rows = dict((r["ticker"], r) for _t, r in crypto_bars.search_pairs("do"))
    assert rows["DOGEUSD"]["logo"] == "https://coin-images.example/dogecoin.png"
    # BitTorrent (unranked) after Bitcoin (rank 1); a ranked pair beats the hand list order
    assert tickers("bit")[:2] == ["BTCUSD", "BTTUSD"]
    assert crypto_bars._rank("1INCHUSD", cm.ranks()) < crypto_bars._rank("BTTUSD", cm.ranks())
    assert "logo" not in dict((r["ticker"], r) for _t, r in crypto_bars.search_pairs("bit"))["BTTUSD"]


def test_without_a_top_list_search_keeps_the_old_order_and_no_logo(fmp):
    listed(fmp)
    first = crypto_bars.search_pairs("btc")[0]
    assert first == (0, {"ticker": "BTCUSD", "name": "Bitcoin", "type": "crypto", "exchange": "Crypto",
                         "entity_id": None, "crypto": True})


def test_a_barely_trading_pair_coingecko_does_not_know_is_hidden(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    coin_names(clock, {"BTC": [("bitcoin", "Bitcoin")], "BTT": [("bittorrent", "BitTorrent")]})
    activity(monkeypatch, [
        {"symbol": "ETHFIUSD", "price": 0.5, "volume": 900.0},       # $450 or 900 coins: negligible
        {"symbol": "BTTUSD", "price": 0.000001, "volume": 0.0},     # dead, but CoinGecko knows it
        {"symbol": "ATMUSD", "price": 2.0, "volume": 400.0},         # 400 coins x $2 = $800 ...
    ])
    hidden = cm.hidden_pairs()
    # ETHFI: unknown + negligible. ATM: 400 (as dollars) and $800 (as coins) both under $1,000.
    assert hidden == {"ETHFIUSD", "ATMUSD"}
    assert [r["ticker"] for _t, r in crypto_bars.search_pairs("eth")] == ["ETHUSD"]
    assert [r["ticker"] for _t, r in crypto_bars.search_pairs("ETHFIUSD")] == ["ETHFIUSD"]   # exact symbol
    assert crypto_bars.is_pair("ETHFIUSD")                                                  # still chartable
    assert cm.status()["hidden_from_search"] == 2


@pytest.mark.parametrize("row,want", [
    (None, True), ({"price": None, "volume": 1e9}, True), ({"price": 1.0, "volume": 0.0}, True),
    ({"price": 0.5, "volume": 999.0}, True), ({"price": 2.0, "volume": 999.0}, False),
    ({"price": 0.0001, "volume": 5000.0}, False), ({"price": 3.0, "volume": 1e7}, False),
])
def test_negligible_needs_both_readings_under_the_line(row, want):
    assert cm.negligible(row) is want


def test_nothing_is_hidden_while_a_list_is_missing(monkeypatch, fmp, keyed, clock):
    listed(fmp)
    activity(monkeypatch, [{"symbol": "ETHFIUSD", "price": 0.5, "volume": 1.0}])
    assert cm.hidden_pairs() == set()             # no coin names list yet
    cm._reset_for_tests()
    coin_names(clock, {"BTC": [("bitcoin", "Bitcoin")]})
    assert cm.hidden_pairs() == set()             # no activity list


def test_the_ticker_search_rows_carry_the_logo(monkeypatch, fmp, keyed):
    from tests.test_crypto_pairs_all import _search
    top(monkeypatch, fmp)
    got = _search(monkeypatch, "dogecoin", [])
    assert got[0]["ticker"] == "DOGEUSD" and got[0]["logo"].endswith("/dogecoin.png")


def test_a_search_with_no_pair_hit_never_reads_the_market_lists(monkeypatch, fmp):
    listed(fmp)
    monkeypatch.setattr(cm, "ensure", lambda: pytest.fail("market lists read for a stock search"))
    assert crypto_bars.search_pairs("AAPL") == [] and crypto_bars.search_pairs("nvda") == []


# ── the price cross-check ──────────────────────────────────────────────────────────────────

def test_price_check_says_ok_or_diverged_and_logs_once_an_hour(clock, caplog):
    caplog.set_level(logging.WARNING, logger="api.crypto_bars")
    assert crypto_bars.price_check("DOGEUSD", 100.0, 102.9, clock.now) == "ok"
    assert crypto_bars.price_check("DOGEUSD", 100.0, 103.5, clock.now) == "diverged"
    assert crypto_bars.price_check("DOGEUSD", 100.0, 96.0, clock.now + 60) == "diverged"
    assert crypto_bars.price_check("DOGEUSD", None, 96.0, clock.now) is None
    assert crypto_bars.price_check("DOGEUSD", 100.0, None, clock.now) is None
    lines = [r for r in caplog.records if "price check DOGEUSD" in r.getMessage()]
    assert len(lines) == 1
    assert crypto_bars.price_check("DOGEUSD", 100.0, 96.0, clock.now + 3700) == "diverged"
    assert len([r for r in caplog.records if "price check DOGEUSD" in r.getMessage()]) == 2
    assert crypto_bars.diverged_pairs(clock.now + 3700) == ["DOGEUSD"]
    assert crypto_bars.diverged_pairs(clock.now + 3700 + crypto_bars.DIVERGE_KEEP_S + 1) == []


def test_the_bars_answer_marks_a_diverged_pair_and_still_charts(fmp, inline, keyed, clock):
    listed(fmp)
    cur = lagging_fmp(fmp, clock)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    _, before = crypto_bars.serve_bars("BTCUSD", "1", 100)
    ref = before["bars"][-1]["c"]
    rec(ref * 1.01, cur + 5)
    clock.now = cur + 10
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert body["price_check"] == "ok" and body["price_divergence_pct"] == pytest.approx(1.0, abs=0.01)
    rec(ref * 1.05, cur + 15)                     # 5% off: diverged, yet within #3929's 10% fold limit
    clock.now = cur + 20
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert body["price_check"] == "diverged" and body["bars"][-1]["c"] == ref * 1.05
    _, daily = crypto_bars.serve_bars("BTCUSD", "1", 100, since=str(cur))
    assert daily["price_check"] == "diverged"


def test_no_live_price_no_check(fmp, inline, clock):
    listed(fmp)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert "price_check" not in body


def test_the_quote_carries_the_check(monkeypatch, fmp, inline, keyed, clock):
    monkeypatch.setattr(crypto_bars, "_fmp_quote", lambda p: {"symbol": p, "price": 100.0, "prev_close": 99.0,
                                                               "source": "FMP", "state": "fresh"})
    cl.record("bitcoin", 104.0, clock.now - 2, received=clock.now)
    q = crypto_bars.quote("BTCUSD")
    assert q["price_check"] == "diverged" and q["price"] == 104.0
    cl.record("bitcoin", 100.5, clock.now - 1, received=clock.now)
    assert crypto_bars.quote("BTCUSD")["price_check"] == "ok"
    cl.record("bitcoin", 150.0, clock.now, received=clock.now)       # past the fold limit: FMP's stays
    q = crypto_bars.quote("BTCUSD")
    assert q["price"] == 100.0 and q["price_check"] == "diverged"


# ── health ─────────────────────────────────────────────────────────────────────────────────

def test_the_health_section_has_every_part_and_no_secret(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    cl.record("bitcoin", 61000.0, clock.now - 3, received=clock.now - 2)
    crypto_bars.price_check("DOGEUSD", 100.0, 110.0, clock.now)
    h = crypto_bars.health()
    assert h["switch"] == "on"
    assert h["stream"]["connected"] is False and h["stream"]["last_update_age_s"] == 2.0
    assert h["coingecko"]["plan"] == cg.PLAN and h["coingecko"]["rest_calls_today"] == 1
    assert h["coingecko"]["rest_calls_cap"] == cg.DAILY_CALL_CAP
    assert h["coingecko"]["stream_credits_cap"] == cg.STREAM_DAILY_CREDIT_CAP
    assert h["fmp_pair_list"]["pairs"] > 5 and h["fmp_pair_list"]["age_s"] == 0
    assert h["markets"]["top_list_age_s"] == 0 and h["markets"]["top_matched"] == 5
    assert h["markets"]["top_unmatched_count"] == 3
    assert "progress_pct" in h["preload"]
    assert h["price_check"] == {"threshold_pct": 3.0, "diverged_count": 1, "diverged": ["DOGEUSD"]}
    text = json.dumps(h)
    assert KEY not in text and "x-cg-pro-api-key" not in text


def test_the_admin_route_carries_the_crypto_section(app, as_caller, monkeypatch, fmp, keyed):
    listed(fmp)
    from api.routers import admin_api_health as aah
    body = aah.api_health(user=ADMIN)
    assert set(body["crypto"]) >= {"switch", "stream", "coingecko", "fmp_pair_list", "markets",
                                   "preload", "price_check"}
    assert KEY not in json.dumps(body)


def test_a_broken_part_never_breaks_the_admin_route(monkeypatch):
    from api.routers import admin_api_health as aah
    monkeypatch.setattr(crypto_bars, "health", lambda: 1 / 0)
    assert aah.api_health(user=ADMIN)["crypto"] == {"error": "ZeroDivisionError"}


# ── two pages (2026-12-05: the 150th matched coin is ranked ~321) ─────────────────────────

def _paged(monkeypatch, pages):
    """`pages`: {page number: rows or an exception}. Returns the calls."""
    calls = []

    def fake(path, params, timeout=None):
        calls.append(int(params["page"]))
        got = pages[int(params["page"])]
        if isinstance(got, Exception):
            raise got
        return [dict(r) for r in got]
    monkeypatch.setattr(cg, "_get_raw", fake)
    return calls


FULL_PAGE_1 = MARKETS[:7] + [coin(300 + i, f"p1-{i}", f"pa{i}", f"PA{i}") for i in range(cm.PER_PAGE - 7)]


def test_a_full_first_page_reads_the_second_and_its_coins_count(monkeypatch, fmp, keyed):
    listed(fmp)
    page2 = [{**coin(1, "1inch", "1inch", "1inch"), "market_cap_rank": None}] + [
        {**coin(1, f"p2-{i}", f"pb{i}", f"PB{i}"), "market_cap_rank": None} for i in range(20)]
    calls = _paged(monkeypatch, {1: FULL_PAGE_1, 2: page2})
    assert cm.refresh_top() is True
    assert calls == [1, 2] and cg.budget()["calls"] == 2
    assert len(cm._top["rows"]) == cm.PER_PAGE + 21
    # a page-2 row with no rank of its own is ranked after page 1, never as #1
    assert cm.ranks()["1INCHUSD"] == cm.PER_PAGE + 1
    assert cm.top_pairs()[-1] == "1INCHUSD"


def test_a_failed_second_page_keeps_the_first(monkeypatch, fmp, keyed):
    listed(fmp)
    calls = _paged(monkeypatch, {1: FULL_PAGE_1, 2: RuntimeError("boom")})
    assert cm.refresh_top() is True
    assert calls == [1, 2] and len(cm._top["rows"]) == cm.PER_PAGE
    assert cm.top_pairs()[:2] == ["BTCUSD", "ETHUSD"]


def test_a_short_first_page_is_the_whole_list_and_costs_one_credit(monkeypatch, fmp, keyed):
    listed(fmp)
    calls = _paged(monkeypatch, {1: MARKETS, 2: AssertionError("page 2 must not be read")})
    assert cm.refresh_top() is True and calls == [1]
