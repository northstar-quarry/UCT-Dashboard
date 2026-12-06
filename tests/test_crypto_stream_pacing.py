"""(2026-12-06) The CoinGecko stream is paced so the coins members look at stay live ALL day.

Each streamed coin costs one update about every 10 s (~8,640 a day) against the plan's daily ceiling (17,000 on
Basic). Unpaced, 25 viewed coins spent the day in about two hours and every pair fell back to FMP's two-minute bars
until 00:00 UTC. Now at most as many coins stream as the allowance LEFT can carry to the end of the UTC day, most
recently viewed first; the interval per coin is measured from the stream (default 10 s until 200 updates are seen).
"""
from api.services import coingecko as cg
from api.services import crypto_live as cl
from tests.test_crypto_live import CONFIRM, FakeConn, KEY, keyed, live_reset, upd  # noqa: F401
from tests.test_crypto_pairs_all import clock, fresh  # noqa: F401

DAY = 86400


def at(clock, seconds_into_day):
    clock.now = (int(clock.now) // DAY + 1) * DAY + seconds_into_day


def test_a_full_basic_day_streams_about_two_coins_from_midnight(monkeypatch, keyed, clock):
    at(clock, 0)
    assert cg.stream_allowance(clock.now) == 17_000
    assert cl.affordable_coins(clock.now) == 1                     # 17,000 / 8,640 per coin-day
    at(clock, 12 * 3600)                                           # noon, nothing spent
    assert cl.affordable_coins(clock.now) == 3                     # 17,000 / 4,320


def test_late_in_the_day_the_rest_of_the_allowance_streams_every_viewed_coin(keyed, clock):
    at(clock, DAY - 300)                                           # five minutes left, 17,000 updates left
    assert cl.affordable_coins(clock.now) == cl.MAX_COINS


def test_a_spent_day_streams_nothing(monkeypatch, keyed, clock):
    monkeypatch.setattr(cg, "stream_allowance", lambda now=None: 0)
    assert cl.affordable_coins(clock.now) == 0


def test_the_most_recently_viewed_coins_are_the_ones_streamed(monkeypatch, keyed, clock):
    at(clock, 12 * 3600)
    monkeypatch.setattr(cl, "affordable_coins", lambda now: 2)
    for pair in ("SOLUSD", "ETHUSD", "BTCUSD"):                     # BTC viewed last
        cl.watch(pair)
        clock.now += 1
    assert cl._wanted(clock.now) == ["bitcoin", "ethereum"]


def test_CONTROL_with_room_every_viewed_coin_streams(monkeypatch, keyed, clock):
    monkeypatch.setattr(cl, "affordable_coins", lambda now: cl.MAX_COINS)
    for pair in ("SOLUSD", "ETHUSD", "BTCUSD"):
        cl.watch(pair)
        clock.now += 1
    assert sorted(cl._wanted(clock.now)) == ["bitcoin", "ethereum", "solana"]


def test_the_interval_is_measured_from_the_stream(keyed, clock):
    assert cl.update_interval_s() == cl.UPDATE_INTERVAL_DEFAULT_S
    cl.watch("BTCUSD")
    # one coin subscribed, one update every 20 s of stream time, 210 updates
    script = [CONFIRM]
    t0 = clock.now
    for i in range(210):                                           # a member keeps viewing (the bars poll)
        script.append(lambda i=i: (cl.watch("BTCUSD"), upd("bitcoin", 50000.0 + i, t0 + 20 * (i + 2)))[1])
    conn = FakeConn(clock, script, step_s=20.0)
    try:
        cl._session(conn)
    except Exception:                                              # the script ends: the socket "breaks"
        pass
    assert 19.0 <= cl.update_interval_s() <= 21.0
    # a slower coin leaves room for more coins: at noon, 17,000 left minus what was spent
    at(clock, 12 * 3600)
    assert cl.affordable_coins(clock.now) >= 6


def test_status_reports_the_pacing(keyed, clock):
    s = cl.status()
    assert set(s["pacing"]) == {"affordable_coins", "update_interval_s"}
