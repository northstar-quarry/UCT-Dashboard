"""(2026-12-07) Every viewed currency pair is live from FMP's own quote (`api/services/crypto_fmp_live.py`).

Owner: the crypto charts and pricing "still need a ton of improvement". Until today the live candle followed
CoinGecko's stream: about one price every 10 s, and the plan's day allowance carried one or two coins. Measured
with the production key the same day: FMP's quote of a pair is 1-2 s old by its own `timestamp`, changes on every
read, and ONE call prices every pair named. So FMP's quote is the first live source for every viewed pair, and
CoinGecko's stream is asked only while FMP's feed is not healthy.

Covered here:
  * on / off: no key, the switch off and an unarmed test start nothing;
  * one worker, one call per tick naming only the viewed pairs; list rows ride every third tick; idle pairs drop;
  * a tick is kept only when the price or its time moved; a pair that stopped trading is not live;
  * the day's bytes: counted, kept inside the day's budget by slowing the tick, a new count on a new UTC day;
  * a failed read backs off and turns the feed unhealthy, and CoinGecko's stream then carries the viewed coins;
  * the forming candle, the quote and today's day candle read the feed, and credit FMP (never CoinGecko) for it;
  * the FMP client call: the path, the named symbols, the cap.
"""
import os
from types import SimpleNamespace

import pytest

from api import crypto_bars
from api.services import coingecko as cg
from api.services import crypto_fmp_live as fl
from api.services import crypto_live as cl
from api.services import fmp_client as fc
from tests.test_crypto_bars import (  # noqa: F401 - fixtures used by name
    MEMBER, _get, app, as_caller, no_live_vendor,
)
from tests.test_crypto_live import STEP, keyed, lagging_fmp, live_reset  # noqa: F401
from tests.test_crypto_pairs_all import (  # noqa: F401 - fixtures used by name
    SAT, clock, fmp, fresh, inline, listed, ny_rows,
)

DAY = 86400


@pytest.fixture(autouse=True)
def feed(monkeypatch, clock):
    """The feed armed for a test: FMP "configured", the module's clock the test's, and the worker never started on
    a thread (`spawned` records the name; a test runs `_run(max_ticks=...)` itself)."""
    # its background read of the hours landed in the NEXT test (a different one failed each run)
    monkeypatch.setattr(crypto_bars, "_want_hours", lambda pair, now: None)
    fl._reset_for_tests()
    monkeypatch.setattr(fl, "_now", clock)
    monkeypatch.setattr(fl, "_TESTS_MAY_RUN", True)
    monkeypatch.setattr(fc, "is_configured", lambda: True)
    spawned = []
    monkeypatch.setattr(fl, "_spawn", lambda fn, name: spawned.append(name))
    fl._spawned = spawned
    yield
    fl._reset_for_tests()


def row(sym, price, ts, **more):
    return {"symbol": sym, "price": price, "timestamp": ts, **more}


#: which of the calls below asked for the short rows
calls_short = []


def quotes(monkeypatch, clock, answer, step_s=2.0):
    """FMP's named-pairs quote. `answer(pairs) -> rows` (or raises). Every call advances the clock `step_s` (a real
    tick), so the worker's minimum gap never sleeps. `calls`: the pairs of each call."""
    calls = []
    calls_short.clear()

    def fake(pairs, *, short=False, timeout=None):
        calls.append(list(pairs))
        calls_short.append(short)
        clock.now += step_s
        return SimpleNamespace(value=answer(list(pairs)))
    monkeypatch.setattr(fc, "get_crypto_quotes", fake)
    return calls


def single_reads(monkeypatch):
    """The ONE-pair quote read (`fmp_client.get_crypto_quote`, what a header or a row made before the feed).
    Recorded, never failed in place, and run where it is started (`crypto_bars._spawn`): on its real worker
    thread a failure would not fail the test and the record would race the assertion."""
    asked = []
    monkeypatch.setattr(crypto_bars, "_spawn", lambda fn: fn())

    def one(symbol, *, timeout=None):
        asked.append(symbol)
        return SimpleNamespace(value=[], provenance=SimpleNamespace(source_observed_at=None))
    monkeypatch.setattr(fc, "get_crypto_quote", one)
    return asked


def live_rows(clock, price=100.0):
    return lambda pairs: [row(p, price, clock.now - 1.0) for p in pairs]


# ── on / off ─────────────────────────────────────────────────────────────────────────────────────────────────────

def test_without_fmps_key_nothing_starts(monkeypatch):
    monkeypatch.setattr(fc, "is_configured", lambda: False)
    assert fl.active() is False and fl.watch("BTCUSD") is False and fl.watch_list(["BTCUSD"]) is False
    assert fl._spawned == [] and fl.status()["chart_pairs"] == 0


def test_the_switch_off_nothing_starts(monkeypatch):
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "0")
    assert fl.watch("BTCUSD") is False and fl._spawned == []


def test_a_test_that_did_not_arm_the_feed_cannot_start_it(monkeypatch):
    """The guard every OTHER test file relies on: with a key and the switch on, a test still starts no worker (it
    would call the vendor from a thread) unless it arms the feed itself."""
    monkeypatch.setattr(fl, "_TESTS_MAY_RUN", False)
    assert os.environ.get("PYTEST_CURRENT_TEST")
    assert fl.active() is False and fl.watch("BTCUSD") is False and fl._spawned == []


# ── viewing and the worker ───────────────────────────────────────────────────────────────────────────────────────

def test_a_view_starts_one_worker_and_a_second_view_starts_none():
    assert fl.watch("BTCUSD") is True
    assert fl.watch("BTCUSD") is True and fl.watch("ETHUSD") is True
    assert fl._spawned == ["crypto-fmp-live"]


def test_a_pair_first_viewed_wakes_the_running_worker_and_a_repeat_view_does_not():
    fl.watch("BTCUSD")                                     # starts the worker
    assert not fl._wake.is_set()
    fl.watch("BTCUSD")
    assert not fl._wake.is_set()                           # the same pair again: the next tick will do
    fl.watch("ETHUSD")
    assert fl._wake.is_set()                               # a new pair is read now, not in two seconds


def test_one_call_prices_every_viewed_pair_and_names_no_other(monkeypatch, clock, fmp):
    listed(fmp)
    calls = quotes(monkeypatch, clock, live_rows(clock, 123.0))
    fl.watch("BTCUSD")
    fl.watch("ETHUSD")
    fl._run(max_ticks=1)
    assert len(calls) == 1 and sorted(calls[0]) == ["BTCUSD", "ETHUSD"]
    for pair in ("BTCUSD", "ETHUSD"):
        got = fl.latest(pair)
        assert got["price"] == 123.0 and got["source"] == "FMP" and got["as_of"] == pytest.approx(clock.now - 1.0)
    assert fl.latest("SOLUSD") is None
    st = fl.status()
    assert st["polls"] == 1 and st["last_pairs"] == 2 and st["healthy"] is True and st["failures"] == 0


def test_list_rows_ride_every_fourth_tick_and_a_charted_pair_is_not_named_twice(monkeypatch, clock, fmp):
    listed(fmp)
    calls = quotes(monkeypatch, clock, live_rows(clock))
    monkeypatch.setattr(fl, "VIEW_IDLE_S", 1000)           # the clock moves with each read; nobody leaves here
    fl.watch("BTCUSD")
    fl.watch_list(["ETHUSD", "SOLUSD", "BTCUSD"])
    fl._run(max_ticks=21)
    every, one = ["BTCUSD", "ETHUSD", "SOLUSD"], ["BTCUSD"]
    assert [sorted(c) for c in calls] == [every, one, one, one] * 5 + [every]            # every 2 s
    assert [n + 1 for n, short in enumerate(calls_short) if not short] == [1, 11, 21]     # 11 is the chart's own full read
    assert (fl.LIST_EVERY, fl.LIST_FULL_EVERY, fl.FULL_EVERY, fl.TICK_S) == (4, 20, 10, 0.5)
    assert fl.LIST_FULL_EVERY * fl.TICK_S < crypto_bars.QUOTE_TTL_S                        # or each row asks for its own quote


def test_a_list_read_every_two_seconds_costs_no_more_than_it_did_every_five(clock):
    midnight = (int(clock.now) // DAY) * DAY
    before = 0.5 * fl.DAY_BYTES / DAY                      # bytes a tick the day has room for
    n = 400                                                # so many that the day's bytes set the pace
    old_per_tick = fl.CALL_BYTES + n * fl.ROW_BYTES / 10.0
    assert old_per_tick > before
    assert fl.TICK_S < fl.interval_s(0, n, midnight) <= 0.5 * old_per_tick / before


def test_a_chart_opened_between_two_full_reads_gets_the_full_rows_at_once(monkeypatch, clock, fmp):
    listed(fmp)

    def answer(pairs):
        if len(calls_short) == 2:
            fl.watch("ETHUSD")                             # opened while the second read is out
        return live_rows(clock)(pairs)
    quotes(monkeypatch, clock, answer)
    fl.watch("BTCUSD")
    fl._run(max_ticks=4)
    assert calls_short == [False, True, False, True]


def test_a_list_alone_is_read_only_on_its_own_ticks(monkeypatch, clock, fmp):
    listed(fmp)
    calls = quotes(monkeypatch, clock, live_rows(clock))
    assert fl.watch_list(["ETHUSD"]) is True and fl._spawned == ["crypto-fmp-live"]
    fl._run(max_ticks=21)
    assert calls == [["ETHUSD"]] * 6                      # ticks 1, 5, 9 ...: nothing is asked between
    assert calls_short == [False, True, True, True, True, False]


def test_a_pair_nobody_asks_about_is_dropped_and_the_worker_ends(monkeypatch, clock, fmp):
    listed(fmp)
    calls = quotes(monkeypatch, clock, live_rows(clock))
    fl.watch("BTCUSD")
    fl.watch_list(["ETHUSD"])
    fl._worker["thread"] = "running"
    clock.now += fl.VIEW_IDLE_S + 1                        # the chart closed; the list is still open
    fl.watch_list(["ETHUSD"])
    fl._run(max_ticks=1)
    assert calls == [["ETHUSD"]]
    clock.now += fl.LIST_IDLE_S + 1                        # the list closed too
    fl._worker["thread"] = "running"
    fl._run()                                              # no cap: it ends by itself, asking nothing
    assert len(calls) == 1 and fl.status()["worker"] is False
    assert fl.status()["chart_pairs"] == 0 and fl.status()["list_pairs"] == 0


def test_the_chart_pairs_are_capped_newest_first(monkeypatch, clock):
    monkeypatch.setattr(fl, "MAX_CHART_PAIRS", 3)
    for i in range(5):
        clock.now += 1
        fl.watch(f"C{i}USD")
    chart, _lst = fl._wanted(clock.now)
    assert chart == ["C4USD", "C3USD", "C2USD"]


# ── prices ───────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_tick_is_kept_only_when_the_price_or_its_time_moved(clock):
    t = clock.now
    assert fl.record("BTCUSD", 100.0, t - 5, received=t)
    assert fl.record("BTCUSD", 100.0, t - 5, received=t + 2)       # FMP repeated itself: no new tick
    assert fl.record("BTCUSD", 100.0, t - 1, received=t + 4)       # a newer trade at the same price
    assert fl.record("BTCUSD", 101.0, t - 1, received=t + 6)       # a new price FMP stamped the same second
    assert fl.ticks("BTCUSD", 0) == [(t - 5, 100.0), (t - 1, 100.0), (t - 1, 101.0)]
    assert fl.ticks("BTCUSD", t - 1) == [(t - 1, 100.0), (t - 1, 101.0)]
    assert fl.ticks("ETHUSD", 0) == []


def test_a_price_that_is_not_one_is_refused_and_a_bad_time_becomes_the_receive_time(clock):
    t = clock.now
    for bad in (None, 0, -1.0, "100", True, float("nan"), float("inf")):
        assert fl.record("BTCUSD", bad, t, received=t) is False
    assert fl.record("", 100.0, t, received=t) is False
    assert fl.latest("BTCUSD") is None and fl.ticks("BTCUSD", 0) == []
    assert fl.record("BTCUSD", 100.0, None, received=t)
    assert fl.record("ETHUSD", 100.0, t + 3600, received=t)        # a time from the future
    assert fl.latest("BTCUSD")["as_of"] == t and fl.latest("ETHUSD")["as_of"] == t


def test_a_time_that_runs_backwards_never_unsorts_the_ticks(clock):
    t = clock.now
    fl.record("BTCUSD", 100.0, t - 1, received=t)
    fl.record("BTCUSD", 101.0, t - 30, received=t + 2)             # FMP sent an older stamp with a new price
    times = [x for x, _p in fl.ticks("BTCUSD", 0)]
    assert times == sorted(times) and [p for _x, p in fl.ticks("BTCUSD", 0)] == [100.0, 101.0]


def test_ticks_are_trimmed_to_the_newest(monkeypatch, clock):
    monkeypatch.setattr(fl, "TICK_KEEP_MAX", 50)
    t = clock.now
    for i in range(120):
        fl.record("BTCUSD", 100.0 + i, t + i, received=t + i)
    kept = fl.ticks("BTCUSD", 0)
    assert len(kept) == 50 and kept[-1] == (t + 119, 219.0) and kept[0] == (t + 70, 170.0)


def test_a_price_is_live_for_twenty_seconds_after_it_was_received(clock):
    fl.record("BTCUSD", 100.0, clock.now - 1, received=clock.now)
    clock.now += fl.FRESH_S - 1
    assert fl.latest("BTCUSD") is not None
    clock.now += 2
    assert fl.latest("BTCUSD") is None


def test_a_pair_that_stopped_trading_is_not_live_however_lately_fmp_answered(clock):
    """Measured: FMP still answers a pair nobody trades; its `timestamp` is then months or years old. Its chart
    must not keep the 2 s cadence for a price that does not move, and it is not "connecting" either."""
    fl.watch("DEADUSD")
    fl.record("DEADUSD", 0.5, clock.now - 400 * DAY, received=clock.now)
    assert fl.latest("DEADUSD") is None
    assert fl.connecting("DEADUSD") is False
    # CONTROL: a pair that traded a minute ago is live
    fl.record("BTCUSD", 100.0, clock.now - 60, received=clock.now)
    assert fl.latest("BTCUSD")["price"] == 100.0
    assert fl.STALE_TRADE_S == 15 * 60


def test_a_pair_just_viewed_is_connecting_until_its_first_price(clock):
    assert fl.connecting("BTCUSD") is False                # nobody views it
    fl.watch("BTCUSD")
    assert fl.connecting("BTCUSD") is True
    clock.now += fl.CONNECT_GRACE_S + 1
    assert fl.connecting("BTCUSD") is False                # the first read never came: stop saying so
    fl.watch("ETHUSD")
    fl.record("ETHUSD", 5.0, clock.now, received=clock.now)
    assert fl.connecting("ETHUSD") is False                # it has a price


# ── the day's bytes ──────────────────────────────────────────────────────────────────────────────────────────────

def test_each_read_is_counted_by_its_rows(monkeypatch, clock, fmp):
    listed(fmp)
    quotes(monkeypatch, clock, live_rows(clock))
    fl.watch("BTCUSD")
    fl.watch("ETHUSD")
    fl._run(max_ticks=3)
    assert fl.day_bytes() == 3 * fl.CALL_BYTES + 2 * fl.ROW_BYTES + 4 * fl.SHORT_ROW_BYTES      # one full, two short
    assert fl.status()["day_bytes"] == fl.day_bytes() and fl.status()["day_bytes_budget"] == fl.DAY_BYTES


def test_the_tick_stays_at_half_a_second_while_the_day_has_room(clock):
    assert fl.TICK_S == 0.5
    assert fl.interval_s(5, 100, clock.now) == fl.TICK_S
    # the documented capacity: about 25 chart pairs around the clock at the full cadence
    midnight = (int(clock.now) // DAY) * DAY
    assert fl.interval_s(25, 0, midnight) == fl.TICK_S
    assert fl.TICK_S < fl.interval_s(36, 0, midnight) < 1.0      # as many as the one-second pace held: still faster than it


def test_the_tick_slows_so_the_day_ends_inside_its_budget(clock):
    midnight = (int(clock.now) // DAY) * DAY
    noon = midnight + DAY // 2
    fl.charge(fl.DAY_BYTES - 50 * 1024 * 1024, noon)       # 50 MB left with half the day to go
    wait = fl.interval_s(10, 0, noon)
    assert fl.TICK_S < wait < fl.MAX_TICK_S
    per_tick = fl.CALL_BYTES + 10 * (fl.ROW_BYTES + (fl.FULL_EVERY - 1) * fl.SHORT_ROW_BYTES) / fl.FULL_EVERY
    assert (DAY // 2) / wait * per_tick <= 50 * 1024 * 1024 * 1.001      # at this pace the rest of the day fits
    fl.charge(60 * 1024 * 1024, noon)                      # spent
    assert fl.interval_s(10, 0, noon) == fl.MAX_TICK_S


def test_a_new_utc_day_starts_a_new_count(clock):
    fl.charge(1000, clock.now)
    assert fl.day_bytes(clock.now) == 1000
    assert fl.day_bytes(clock.now + DAY) == 0
    fl.charge(5, clock.now + DAY)
    assert fl.day_bytes(clock.now + DAY) == 5


def test_the_count_survives_a_restart(monkeypatch, tmp_path, clock):
    path = str(tmp_path / "crypto_bars_cache" / "_fmp_live_budget.json")
    monkeypatch.setattr(fl, "_ledger_path", lambda: path)
    fl.charge(4321, clock.now)                             # the first charge of a process is saved at once
    assert os.path.exists(path)
    with fl._lock:
        fl._ledger.update({"day": None, "bytes": 0, "loaded": False, "saved_at": 0.0})     # a new process
    assert fl.day_bytes(clock.now) == 4321
    with fl._lock:
        fl._ledger.update({"day": None, "bytes": 0, "loaded": False, "saved_at": 0.0})
    assert fl.day_bytes(clock.now + DAY) == 0              # yesterday's file is not today's count


# ── failure, and the fallback to CoinGecko's stream ──────────────────────────────────────────────────────────────

def test_a_failed_read_is_counted_by_its_type_only_and_backs_off(monkeypatch, clock, caplog):
    def boom(pairs):
        raise RuntimeError("https://example.invalid/?apikey=SECRET")
    quotes(monkeypatch, clock, boom)
    fl.watch("BTCUSD")
    fl._run(max_ticks=2)
    st = fl.status()
    assert st["failures"] == 2 and st["last_error"] == "RuntimeError" and st["polls"] == 0
    assert st["interval_s"] >= 2 * fl.TICK_S and st["interval_s"] <= fl.MAX_TICK_S
    assert "SECRET" not in caplog.text and "SECRET" not in repr(st)
    assert fl.day_bytes() == 0                             # nothing was received


def test_an_answer_with_no_usable_row_is_a_failure(monkeypatch, clock):
    quotes(monkeypatch, clock, lambda pairs: [{"symbol": "BTCUSD", "price": None}, "junk", {"price": 3}])
    fl.watch("BTCUSD")
    fl._run(max_ticks=1)
    assert fl.status()["last_error"] == "NoRows" and fl.latest("BTCUSD") is None


def test_healthy_from_the_start_and_unhealthy_twenty_seconds_after_the_last_answer(monkeypatch, clock, fmp):
    listed(fmp)
    assert fl.healthy() is False                           # nothing runs
    fl.watch("BTCUSD")
    assert fl.healthy() is True                            # just started: give the first read its time
    clock.now += fl.HEALTHY_S + 1
    assert fl.healthy() is False                           # it never answered
    quotes(monkeypatch, clock, live_rows(clock))
    fl.watch("BTCUSD")
    fl._run(max_ticks=1)
    assert fl.healthy() is True
    clock.now += fl.HEALTHY_S + 1
    assert fl.healthy() is False


def test_a_worker_started_again_after_a_quiet_spell_is_healthy_before_its_first_answer(monkeypatch, clock, fmp, keyed):
    """Seen on the local preview, 2026-12-08: the worker ends when nobody views a pair, and its last answer is then
    old. The next view started it again but read "not healthy" until the first answer landed, so every coin opened
    after a quiet spell also opened CoinGecko's stream (three minutes of its day allowance, and CoinGecko's credit
    in the header for a few seconds)."""
    listed(fmp)
    quotes(monkeypatch, clock, live_rows(clock))
    fl.watch("BTCUSD")
    fl._run(max_ticks=1)                                   # FMP answered; then the worker ended
    assert fl._worker["thread"] is None
    clock.now += 600                                       # a quiet spell: nobody viewed a pair
    assert fl.healthy() is False                           # nothing runs
    asked = []
    monkeypatch.setattr(cl, "watch", lambda pair: asked.append(pair) or "bitcoin")
    assert crypto_bars._live_watch("BTCUSD") == "FMP"      # started again: its first read is on its way
    assert asked == [] and fl.healthy() is True
    clock.now += fl.START_GRACE_S + 1                      # running, and silent past the grace
    assert fl.healthy() is False
    assert crypto_bars._live_watch("BTCUSD") == "bitcoin" and asked == ["BTCUSD"]


def test_while_fmps_feed_is_healthy_coingeckos_stream_is_not_asked(monkeypatch, clock, fmp, keyed):
    """The stream's day allowance carries one or two coins: it is kept for the day FMP's feed is down."""
    listed(fmp)
    asked = []
    monkeypatch.setattr(cl, "watch", lambda pair: asked.append(pair) or "bitcoin")
    assert crypto_bars._live_watch("BTCUSD") == "FMP"
    assert asked == [] and fl._spawned == ["crypto-fmp-live"]
    clock.now += fl.HEALTHY_S + 1                          # FMP's feed has not answered
    assert crypto_bars._live_watch("BTCUSD") == "bitcoin"
    assert asked == ["BTCUSD"]


def test_with_fmps_feed_off_the_stream_is_asked_as_before(monkeypatch, fmp, keyed):
    listed(fmp)
    monkeypatch.setattr(fc, "is_configured", lambda: False)
    asked = []
    monkeypatch.setattr(cl, "watch", lambda pair: asked.append(pair) or "bitcoin")
    assert crypto_bars._live_watch("BTCUSD") == "bitcoin" and asked == ["BTCUSD"]


# ── what a chart and a header read ───────────────────────────────────────────────────────────────────────────────

def test_the_forming_bar_follows_fmps_own_quote_and_credits_fmp(fmp, inline, clock):
    listed(fmp)
    cur = lagging_fmp(fmp, clock)                          # FMP's newest BAR is two minutes old (its real lag)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    _, before = crypto_bars.serve_bars("BTCUSD", "1", 100)
    ref = before["bars"][-1]["c"]
    for price, at in ((ref + 0.5, cur - 2), (ref + 1.0, cur + 5), (ref + 3.0, cur + 15), (ref - 1.0, cur + 25),
                      (ref + 0.25, cur + 35)):
        assert fl.record("BTCUSD", price, at, received=at)
    clock.now = cur + 36
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    prev, last = body["bars"][-2], body["bars"][-1]
    assert prev["t"] == cur - STEP and prev["c"] == ref + 0.5
    assert last == {"t": cur, "o": ref + 0.5, "h": ref + 3.0, "l": ref - 1.0, "c": ref + 0.25, "v": 0.0}
    assert body["live_price"] == ref + 0.25 and body["live_as_of"] == cur + 35
    assert body["live_poll_ms"] == cl.LIVE_POLL_MS == 1000
    assert body["live_source"] == "FMP" and "live_attribution" not in body       # no CoinGecko credit is owed
    assert "price_check" not in body                       # FMP's price is not checked against FMP's price


def test_a_candle_coingeckos_stream_priced_keeps_coingeckos_credit(fmp, inline, clock, keyed):
    """The hand-over: FMP's feed went quiet and the stream priced the forming minute. The credit CoinGecko's plan
    requires travels with that candle."""
    listed(fmp)
    cur = lagging_fmp(fmp, clock)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    _, before = crypto_bars.serve_bars("BTCUSD", "1", 100)
    ref = before["bars"][-1]["c"]
    assert cl.record("bitcoin", ref + 1.0, cur + 5, received=cur + 5)
    clock.now = cur + 10
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert body["bars"][-1]["c"] == ref + 1.0
    assert body["live_source"] == "CoinGecko" and body["live_attribution"] == "Data provided by CoinGecko"
    assert cl.stream_priced("BTCUSD", cur) is True and cl.stream_priced("BTCUSD", cur + 6) is False
    assert cl.stream_priced("ETHUSD", 0) is False
    # FMP's feed answers again inside the same minute: the newest price is FMP's, and the candle still holds a
    # price the stream gave it, so the credit stays until that candle is settled
    assert fl.record("BTCUSD", ref + 2.0, cur + 12, received=cur + 12)
    clock.now = cur + 13
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert cl.latest("BTCUSD")["source"] == "FMP"
    assert body["live_price"] == ref + 2.0 and body["bars"][-1]["c"] == ref + 2.0
    assert body["live_source"] == "CoinGecko" and body["live_attribution"] == "Data provided by CoinGecko"


def test_the_two_sources_ticks_merge_in_time_order(fmp, clock, keyed):
    listed(fmp)
    t = clock.now
    fl.record("BTCUSD", 100.0, t - 9, received=t - 9)
    cl.record("bitcoin", 101.0, t - 6, received=t - 6)
    fl.record("BTCUSD", 102.0, t - 3, received=t - 3)
    assert cl.ticks("BTCUSD", t - 20) == [(t - 9, 100.0), (t - 6, 101.0), (t - 3, 102.0)]
    assert cl.latest("BTCUSD")["source"] == "FMP"          # FMP's own price first


def test_the_feeds_quote_is_the_header_quote_and_nothing_else_asks_fmp(monkeypatch, clock, fmp):
    listed(fmp)
    own = single_reads(monkeypatch)
    quotes(monkeypatch, clock, lambda pairs: [row(p, 47180.78, clock.now - 1.5, open=47401.7, dayHigh=47523.5,
                                                  dayLow=46555.2, previousClose=47401.7, change=-220.92,
                                                  changePercentage=-0.466, volume=2.0e9) for p in pairs])
    fl.watch("BTCUSD")
    fl._run(max_ticks=1)
    q = crypto_bars.quote("BTCUSD")
    assert q["price"] == 47180.78 and q["source"] == "FMP" and q["state"] == "fresh"
    assert q["as_of"] == pytest.approx(clock.now - 1.5) and q["open"] == 47401.7 and q["day_low"] == 46555.2
    assert "attribution" not in q                          # FMP's own price: no CoinGecko credit beside it
    assert own == []                                       # the header asked FMP nothing itself


def test_a_list_row_reads_the_feeds_quote_and_starts_no_read_of_its_own(monkeypatch, clock, fmp, inline):
    """A watchlist of twenty pairs started twenty single quote reads in the instant before the feed's ONE call
    answered for all of them. A row now waits for the feed (`inline`: a row's own read would run right here)."""
    listed(fmp)
    own = single_reads(monkeypatch)
    quotes(monkeypatch, clock, live_rows(clock, 2000.0))
    first = crypto_bars.list_quote("ETHUSD")               # the row marks its pair; the feed is healthy (just started)
    assert first["state"] == "warming" and own == []
    fl._run(max_ticks=1)
    q = crypto_bars.list_quote("ETHUSD")
    assert q["price"] == 2000.0 and q["source"] == "FMP" and own == []
    assert fl.status()["list_pairs"] == 1 and fl.status()["chart_pairs"] == 0      # a row is never a chart view


def test_a_row_the_feed_never_prices_reads_its_own_quote_after_a_grace(monkeypatch, clock, fmp, inline):
    listed(fmp)
    own = single_reads(monkeypatch)
    quotes(monkeypatch, clock, lambda pairs: [], step_s=0.0)       # FMP's batch does not answer for this pair
    crypto_bars.list_quote("ETHUSD")
    fl._run(max_ticks=1)
    clock.now += crypto_bars.LIST_FEED_GRACE_S - 1
    fl._status["last_ok_at"] = clock.now                   # the feed itself is healthy (it prices other pairs)
    crypto_bars.list_quote("ETHUSD")
    assert own == []                                       # inside the grace: still the feed's to deliver
    clock.now += 2
    fl._status["last_ok_at"] = clock.now
    crypto_bars.list_quote("ETHUSD")
    assert own == ["ETHUSD"]                               # CONTROL: past it the row asks for itself


def test_a_pair_new_to_a_list_is_priced_on_the_next_read_not_a_list_period_later(monkeypatch, clock, fmp):
    listed(fmp)
    calls = quotes(monkeypatch, clock, live_rows(clock))
    fl.watch("BTCUSD")
    fl.watch_list(["ETHUSD"])
    fl._run(max_ticks=2)                                   # tick 1 carries the list; tick 2 is the chart pair alone
    assert [sorted(c) for c in calls] == [["BTCUSD", "ETHUSD"], ["BTCUSD"]]
    fl._worker["thread"] = "running"
    fl._wake.clear()
    fl.watch_list(["ETHUSD", "SOLUSD"])                    # a row scrolled into view
    assert fl._wake.is_set()                               # the sleeping worker is woken for it
    fl._run(max_ticks=1)                                   # (a fresh loop: tick 1 always carries the list) ...
    fl._run(max_ticks=0)
    assert sorted(calls[-1]) == ["BTCUSD", "ETHUSD", "SOLUSD"]
    assert fl.listed_for("SOLUSD") is not None and fl.listed_for("BTCUSD") is None


def test_a_due_list_rides_a_tick_that_is_not_its_own(monkeypatch, clock, fmp):
    listed(fmp)
    calls = quotes(monkeypatch, clock, live_rows(clock))
    fl.watch("BTCUSD")

    def answer_then_list(pairs):
        if len(calls) == 2:                                # during tick 2 a list row appears
            fl.watch_list(["ETHUSD"])
        return [row(p, 100.0, clock.now - 1.0) for p in pairs]
    calls = quotes(monkeypatch, clock, answer_then_list)
    fl._run(max_ticks=3)
    assert [sorted(c) for c in calls] == [["BTCUSD"], ["BTCUSD"], ["BTCUSD", "ETHUSD"]]    # tick 3 is not 1 mod 3


def test_accept_quote_takes_only_a_served_pair_with_a_price(fmp, clock):
    listed(fmp)
    assert crypto_bars.accept_quote("BTCUSD", row("BTCUSD", 100.0, clock.now)) is True
    assert crypto_bars.accept_quote("BTCUSD", {"symbol": "BTCUSD", "price": 0}) is False
    assert crypto_bars.accept_quote("BTCUSD", None) is False
    assert crypto_bars.accept_quote("AAPL", row("AAPL", 100.0, clock.now)) is False       # a stock never lands here
    assert crypto_bars.accept_quote("CUSD", row("CUSD", 1.0, clock.now)) is False         # a site ticker has the symbol


# ── today's day candle ───────────────────────────────────────────────────────────────────────────────────────────

def _day_fixture(clock, fmp):
    """Mid-day UTC; FMP's newest END-OF-DAY row is yesterday's (measured: today's is absent for hours)."""
    listed(fmp)
    today = int(clock.now) // DAY * DAY
    series = [{"t": today - 2 * DAY, "o": 90.0, "h": 96.0, "l": 89.0, "c": 95.0, "v": 10.0},
              {"t": today - DAY, "o": 95.0, "h": 101.0, "l": 94.0, "c": 100.0, "v": 12.0}]
    return today, series


def _held(clock, **f):
    q = {"symbol": "BTCUSD", "price": 104.0, "timestamp": clock.now - 1, "open": 99.0, "dayHigh": 106.0, "dayLow": 97.0}
    q.update(f)
    assert crypto_bars.accept_quote("BTCUSD", q, clock.now)


def test_todays_candle_opens_at_the_days_own_open_with_the_whole_days_range(fmp, clock):
    today, series = _day_fixture(clock, fmp)
    _held(clock)
    assert crypto_bars._live_day("BTCUSD", series, clock.now) == {"o": 99.0, "h": 106.0, "l": 97.0, "c": 104.0}
    out, prov = crypto_bars._live_fold_daily("BTCUSD", series, clock.now)
    assert out[-1] == {"t": today, "o": 99.0, "h": 106.0, "l": 97.0, "c": 104.0, "v": 0.0} and prov == today
    assert out[:-1] == series                              # the settled days are untouched
    # CONTROL: without the quote the row opened at yesterday's close and knew only the prices seen since viewing
    out2, _ = cl.overlay_daily("BTCUSD", series, clock.now, DAY)
    assert out2 == series


def test_live_prices_past_the_quotes_range_still_stretch_the_candle(fmp, clock):
    today, series = _day_fixture(clock, fmp)
    _held(clock)
    fl.record("BTCUSD", 107.5, clock.now - 3, received=clock.now - 3)
    fl.record("BTCUSD", 105.0, clock.now - 1, received=clock.now - 1)
    out, _ = crypto_bars._live_fold_daily("BTCUSD", series, clock.now)
    assert out[-1] == {"t": today, "o": 99.0, "h": 107.5, "l": 97.0, "c": 105.0, "v": 0.0}


def test_once_fmp_has_started_todays_row_its_open_and_volume_stay(fmp, clock):
    today, series = _day_fixture(clock, fmp)
    series = series + [{"t": today, "o": 99.5, "h": 103.0, "l": 98.0, "c": 102.0, "v": 7.0}]
    _held(clock)
    out, _ = crypto_bars._live_fold_daily("BTCUSD", series, clock.now)
    assert out[-1] == {"t": today, "o": 99.5, "h": 106.0, "l": 97.0, "c": 104.0, "v": 7.0}


@pytest.mark.parametrize("why,fields", [
    ("the high is under the low", {"dayHigh": 96.0, "dayLow": 97.0}),
    ("the open is outside the range", {"open": 120.0}),
    ("a field is missing", {"dayLow": None}),
    ("a field is not positive", {"open": 0.0}),
    # (a day that holds together on its own: 94 <= 95 <= 106, so only the rolled-to-today guard can refuse it)
    ("the open is still yesterday's open: the quote has not rolled to today", {"open": 95.0, "dayLow": 94.0}),
])
def test_a_quote_whose_day_does_not_hold_together_is_not_used(fmp, clock, why, fields):
    _today, series = _day_fixture(clock, fmp)
    _held(clock, **fields)
    assert crypto_bars._live_day("BTCUSD", series, clock.now) is None, why


def test_an_old_quote_or_one_read_in_the_first_minutes_of_a_utc_day_is_not_used(fmp, clock):
    today, series = _day_fixture(clock, fmp)
    _held(clock)
    assert crypto_bars._live_day("BTCUSD", series, clock.now + crypto_bars.LIVE_DAY_MAX_AGE_S + 1) is None
    # 60 s into a new UTC day the quote's day fields may still be yesterday's
    clock.now = today + DAY + 60
    _held(clock)
    rolled = series + [{"t": today, "o": 100.0, "h": 107.0, "l": 96.0, "c": 104.0, "v": 9.0}]
    assert crypto_bars._live_day("BTCUSD", rolled, clock.now) is None
    clock.now = today + DAY + crypto_bars.DAY_ROLL_GRACE_S + 5
    _held(clock)
    assert crypto_bars._live_day("BTCUSD", rolled, clock.now) is not None


def test_a_days_range_far_from_the_live_price_is_refused_by_the_same_band(fmp, clock):
    today, series = _day_fixture(clock, fmp)
    out, prov = cl.overlay_daily("BTCUSD", series, clock.now, DAY, ref=100.0,
                                 day={"o": 99.0, "h": 900.0, "l": 97.0, "c": 104.0})     # a bad print in the high
    assert out == series and prov is None


# ── the health report and the client call ────────────────────────────────────────────────────────────────────────

def test_the_health_report_carries_the_feed_without_a_price_or_a_key(monkeypatch, clock, fmp):
    listed(fmp)
    quotes(monkeypatch, clock, live_rows(clock, 47180.78))
    fl.watch("BTCUSD")
    fl._run(max_ticks=1)
    got = crypto_bars.health()["fmp_live"]
    assert got["polls"] == 1 and got["healthy"] is True and got["chart_pairs"] == 1
    assert got["last_ok_age_s"] is not None and got["day_bytes"] > 0
    assert "47180" not in repr(got) and "BTCUSD" not in repr(got)


def test_the_client_names_the_pairs_once_each_and_picks_the_row_size(monkeypatch):
    seen = []

    def fetch(path, params, **kw):
        seen.append((path, params, kw.get("data_class"), kw.get("freshness")))
        return SimpleNamespace(value=[])
    monkeypatch.setattr(fc, "_fetch", fetch)
    fc.get_crypto_quotes(["btcusd", "ETHUSD", " BTCUSD ", "", None, "A,B"], timeout=4)
    fc.get_crypto_quotes(["SOLUSD"], short=True)
    assert seen == [("/stable/batch-quote", {"symbols": "BTCUSD,ETHUSD"}, "crypto", None),
                    ("/stable/batch-quote-short", {"symbols": "SOLUSD"}, "crypto", None)]


def test_the_client_caps_one_call_and_refuses_an_empty_one(monkeypatch):
    seen = []
    monkeypatch.setattr(fc, "_fetch", lambda path, params, **kw: seen.append(params) or SimpleNamespace(value=[]))
    fc.get_crypto_quotes([f"C{i}USD" for i in range(fc.CRYPTO_QUOTES_MAX_SYMBOLS + 50)])
    assert len(seen[0]["symbols"].split(",")) == fc.CRYPTO_QUOTES_MAX_SYMBOLS == 400
    with pytest.raises(Exception) as e:
        fc.get_crypto_quotes([])
    assert type(e.value).__name__ == "FMPNotFound" and len(seen) == 1
