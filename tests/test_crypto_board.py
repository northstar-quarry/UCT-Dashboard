"""The Terminal's crypto market board (2026-12-05): `GET /api/crypto/markets` over
`api/services/crypto_board.py`.

Owner: "yes do both and get them live" (the preload to 150 and a crypto market board). Every coin
and price here is INVENTED; no test reaches a vendor (`no_live_vendor`).

Pinned:
  * the gate: the crypto switch's own (404 off, 401 signed out, 403 unpaid: `test_crypto_bars`'
    CRYPTO_ROUTES carries this route), 200 for a member;
  * the rows: every matched coin of the top list, biggest first, with CoinGecko's rank, name, logo,
    market value and volume, and FMP's price and the move since 00:00 UTC;
  * before FMP has answered: the top list's own price, `price_source` saying so, no move;
  * never a vendor wait on the request: the FMP read is started in the background, at most once a
    `HOLD_S`, never while one runs, not again within `RETRY_S` of a failure;
  * the percent: change / (price - change).
"""
from types import SimpleNamespace

import pytest

from api.services import crypto_board as cb
from api.services import crypto_markets as cm
from tests.test_crypto_bars import (  # noqa: F401 - fixtures used by name
    ADMIN, MEMBER, _get, app, as_caller, no_live_vendor,
)
from tests.test_crypto_live import KEY, keyed, lagging_fmp, live_reset, rec  # noqa: F401
from tests.test_crypto_pairs_all import clock, fmp, fresh  # noqa: F401
from tests.test_crypto_quality import coin, quality_reset, top  # noqa: F401


@pytest.fixture(autouse=True)
def board_reset(monkeypatch, clock):
    cb._reset_for_tests()
    monkeypatch.setattr(cb, "_now", clock)
    spawned = []
    monkeypatch.setattr(cb, "_spawn", lambda fn, name: spawned.append((name, fn)))
    cb._spawned_jobs = spawned
    yield
    cb._reset_for_tests()


def batch(monkeypatch, rows, fill=60):
    """FMP's quote of NAMED pairs (`fmp_client.get_crypto_quotes`), answered the way FMP answers it: a row for each
    asked pair it prices and nothing else. `calls`: one `{pairs, short, timeout}` per read. (`fill` is unused: it
    padded the whole-list batch the board read until 2026-12-07.)"""
    from api.services import fmp_client
    calls = []

    def fake(pairs, *, short=False, timeout=None):
        asked = [str(p).upper() for p in pairs]
        calls.append({"pairs": asked, "short": short, "timeout": timeout})
        return SimpleNamespace(value=[r for r in rows if str(r.get("symbol", "")).upper() in asked])
    monkeypatch.setattr(fmp_client, "get_crypto_quotes", fake)
    return calls


def run_spawned():
    jobs, cb._spawned_jobs[:] = list(cb._spawned_jobs), []
    for _name, fn in jobs:
        fn()
    return [n for n, _f in jobs]


def test_the_percent_is_the_move_since_the_utc_open():
    got = cb.parse_quotes([{"symbol": "btcusd", "price": 110.0, "change": 10.0},
                           {"symbol": "ETHUSD", "price": 90.0, "change": -10.0},
                           {"symbol": "DOGEUSD", "price": 5.0, "change": None},
                           {"symbol": "BADUSD", "price": 0, "change": 1},
                           {"symbol": "BTCEUR", "price": 1.0, "change": 0.0},
                           "junk", {"price": 3}])
    assert got == {"BTCUSD": {"price": 110.0, "change_pct": 10.0},
                   "ETHUSD": {"price": 90.0, "change_pct": -10.0},
                   "DOGEUSD": {"price": 5.0, "change_pct": None}}


def test_before_fmp_answers_the_board_shows_the_list_price_and_starts_one_read(monkeypatch, fmp, keyed):
    top(monkeypatch, fmp)
    calls = batch(monkeypatch, [])
    b = cb.board()
    # every matched coin of the list, past the preloaded 150 too (1INCH is rank 160)
    assert [r["pair"] for r in b["rows"]] == ["BTCUSD", "ETHUSD", "SOLUSD", "DOGEUSD", "1INCHUSD"]
    first = b["rows"][0]
    assert first == {"rank": 1, "pair": "BTCUSD", "symbol": "BTC", "name": "Bitcoin",
                     "image": "https://coin-images.example/bitcoin.png", "market_cap": 1e12,
                     "volume_24h": 1e9, "price": 10.0, "change_today_pct": None,
                     "price_source": "coingecko_list"}
    assert b["quotes_as_of"] is None and b["list_as_of"] is not None and b["count"] == 5
    assert calls == []                                    # nothing read on the request itself
    assert [n for n, _f in cb._spawned_jobs] == ["crypto-board-quotes"]
    cb.board()                                            # one read at a time
    assert len(cb._spawned_jobs) == 1


def test_after_fmp_answers_the_rows_carry_its_price_and_move(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    batch(monkeypatch, [{"symbol": "BTCUSD", "price": 44000.0, "change": -1000.0},
                        {"symbol": "DOGEUSD", "price": 0.05, "change": 0.0}])
    cb.board()
    assert run_spawned() == ["crypto-board-quotes"]
    rows = {r["pair"]: r for r in cb.board()["rows"]}
    assert rows["BTCUSD"]["price"] == 44000.0 and rows["BTCUSD"]["price_source"] == "fmp"
    assert rows["BTCUSD"]["change_today_pct"] == pytest.approx(-2.2222, abs=1e-4)
    assert rows["DOGEUSD"]["change_today_pct"] == 0.0
    assert rows["ETHUSD"]["price_source"] == "coingecko_list"     # FMP sent no ETHUSD
    assert cb.board()["quotes_as_of"] == clock.now


def test_a_held_batch_is_not_read_again_inside_its_hold(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    calls = batch(monkeypatch, [{"symbol": "BTCUSD", "price": 1.0, "change": 0.0}])
    cb.board()
    run_spawned()
    cb.board()
    assert cb._spawned_jobs == []
    clock.now += cb.HOLD_S + 1
    cb.board()
    assert [n for n, _f in cb._spawned_jobs] == ["crypto-board-quotes"]
    run_spawned()
    assert len(calls) == 2


def test_a_failed_read_keeps_the_held_batch_and_waits_before_trying_again(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    batch(monkeypatch, [{"symbol": "BTCUSD", "price": 2.0, "change": 1.0}])
    cb.board()
    run_spawned()
    clock.now += cb.HOLD_S + 1
    batch(monkeypatch, [], fill=0)                        # a stub answer: not the batch
    cb.board()
    run_spawned()
    assert cb.board()["rows"][0]["price"] == 2.0          # the held copy stays
    assert cb._spawned_jobs == []                         # inside RETRY_S: no new read
    clock.now += cb.RETRY_S + 1
    cb.board()
    assert len(cb._spawned_jobs) == 1


def test_a_board_opened_before_anything_else_loads_the_pair_list_itself(monkeypatch, fmp, keyed):
    """Seen on the local preview, 2026-12-08: the board matches each coin to its FMP pair but never asked for FMP's
    list of pairs. Opened first after a restart (before any chart, search or preload), it showed one coin."""
    from api import crypto_bars
    top(monkeypatch, fmp)                                 # both lists read once: the pair list is on disk now
    with crypto_bars._lock:                               # a new process: nothing has loaded it into memory
        crypto_bars._listed.clear()
        crypto_bars._list_state.update({"saved_at": None, "loaded": False, "failed_at": None, "inflight": False})
    batch(monkeypatch, [])
    assert [r["pair"] for r in cb.board()["rows"]] == ["BTCUSD", "ETHUSD", "SOLUSD", "DOGEUSD", "1INCHUSD"]


def test_without_a_top_list_the_board_is_empty_not_an_error(monkeypatch, fmp, keyed):
    batch(monkeypatch, [])
    b = cb.board()
    assert b["rows"] == [] and b["count"] == 0 and b["list_as_of"] is None


def test_the_route_answers_a_member_and_never_waits(app, as_caller, monkeypatch, fmp, keyed):
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    top(monkeypatch, fmp)
    calls = batch(monkeypatch, [])
    as_caller(MEMBER)
    r = _get(app, "/api/crypto/markets")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store, must-revalidate"
    body = r.json()
    assert body["rows"][0]["pair"] == "BTCUSD" and set(body["sources"]) == {"list", "price", "coingecko"}
    assert calls == []


def test_admin_mode_keeps_the_board_from_members(app, as_caller, monkeypatch, fmp, keyed):
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "admin")
    top(monkeypatch, fmp)
    batch(monkeypatch, [])
    as_caller(MEMBER)
    assert _get(app, "/api/crypto/markets").status_code == 404
    as_caller(ADMIN)
    assert _get(app, "/api/crypto/markets").status_code == 200


# ── (2026-12-07) the board reads ITS OWN pairs, never FMP's whole list ───────────────────────────────────────────
# Measured with the production key: `/stable/batch-crypto-quotes` answers 4,773 pairs in ~344 KB. Read every 10 s
# while a board is open that is ~3 GB a day against a plan that meters bandwidth (150 GB / 30 days; the account was
# cut off on 2026-11-13). The same prices for the board's own coins, as short rows, are ~15 KB.

def test_the_board_asks_for_its_own_pairs_in_short_rows_and_never_the_whole_list(monkeypatch, fmp, keyed):
    from api.services import fmp_client
    top(monkeypatch, fmp)
    calls = batch(monkeypatch, [{"symbol": "BTCUSD", "price": 44000.0, "change": -1000.0},
                                {"symbol": "ETHUSD", "price": 2000.0, "change": 100.0}])
    whole = []
    monkeypatch.setattr(fmp_client, "get_crypto_quotes_batch", lambda timeout=None: whole.append(1))
    cb.board()
    run_spawned()
    assert whole == []
    assert len(calls) == 1 and calls[0]["short"] is True
    assert calls[0]["pairs"] == ["BTCUSD", "ETHUSD", "SOLUSD", "DOGEUSD", "1INCHUSD"]      # the board's rows, in rank order
    assert {r["pair"]: r["price_source"] for r in cb.board()["rows"]}["BTCUSD"] == "fmp"


def test_each_board_read_is_counted_against_the_live_feeds_day(monkeypatch, fmp, keyed, clock):
    from api.services import crypto_fmp_live
    top(monkeypatch, fmp)
    batch(monkeypatch, [{"symbol": "BTCUSD", "price": 44000.0, "change": -1000.0},
                        {"symbol": "ETHUSD", "price": 2000.0, "change": 100.0}])
    charged = []
    monkeypatch.setattr(crypto_fmp_live, "charge", lambda nbytes, now=None: charged.append(nbytes))
    cb.board()
    run_spawned()
    assert charged == [cb.CALL_BYTES + 2 * cb.SHORT_ROW_BYTES]


def test_an_answer_pricing_almost_none_of_the_board_is_not_taken(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    monkeypatch.setattr(cb, "_board_pairs", lambda: [f"C{i}USD" for i in range(40)])
    batch(monkeypatch, [{"symbol": f"C{i}USD", "price": 1.0, "change": 0.0} for i in range(40)])
    assert cb.refresh() is True
    held = cb._held["quotes"]
    batch(monkeypatch, [{"symbol": f"C{i}USD", "price": 9.0, "change": 0.0} for i in range(9)])    # 9 of 40: under a quarter
    assert cb.refresh() is False and cb._held["quotes"] is held
    batch(monkeypatch, [{"symbol": f"C{i}USD", "price": 9.0, "change": 0.0} for i in range(10)])   # a quarter: taken
    assert cb.refresh() is True and cb._held["quotes"]["C0USD"]["price"] == 9.0


def test_before_the_top_list_is_held_nothing_is_asked_of_fmp(monkeypatch, fmp, keyed):
    calls = batch(monkeypatch, [{"symbol": "BTCUSD", "price": 1.0, "change": 0.0}])
    assert cb.refresh() is False and calls == []
