"""(2026-12-23, owner: every crypto chart under 100 ms) A coin's FIRST chart waits on no vendor and parses no file.

Measured on production the same day: a coin nobody was viewing answered from a file 10-30 minutes old, so its first
answer waited up to 0.9 s for FMP to fill the hole in front of the newest candle. Now the top coins' prices are recorded
all day (`crypto_recorder`), the candles since the copy are built from them, and the newest rows of every preloaded
series stay packed in memory.
"""
import json
import os
from types import SimpleNamespace

import pytest

from api import crypto_bars as cb
from api.services import crypto_fmp_live as fl
from api.services import crypto_live as cl
from api.services import crypto_preload as cp
from api.services import crypto_recorder as rec
from api.services import fmp_client as fc

DAY = 86400
#: 2026-11-17 15:00:30 UTC
NOW = 1794927630.0
PAIR = "SOLUSD"


class Clock:
    def __init__(self, now):
        self.now = now

    def __call__(self):
        return self.now


@pytest.fixture(autouse=True)
def clock(monkeypatch, tmp_path):
    from tests.market_intel_breadth_fixtures import install_loopback_only_guard
    refused = install_loopback_only_guard(monkeypatch)
    c = Clock(NOW)
    for m in (cb, fl, cl, cp, rec):
        monkeypatch.setattr(m, "_now", c)
        m._reset_for_tests()
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path / "c"))
    monkeypatch.setattr(cb, "_ensure_list", lambda: None)
    monkeypatch.setattr(cb, "is_pair", lambda s: True)
    monkeypatch.setattr(cb, "_live_watch", lambda pair: "FMP")
    monkeypatch.setattr(rec, "_dir", lambda: str(tmp_path / "ticks"))
    yield c
    for m in (cb, fl, cl, cp, rec):
        m._reset_for_tests()
    assert refused == []


@pytest.fixture
def jobs(monkeypatch):
    held = []
    monkeypatch.setattr(cb, "_pool", SimpleNamespace(submit=held.append))
    return held


def feed(monkeypatch, clock, price=100.0, per_read=0.01, volume=1000.0):
    """FMP's quotes: the price and the day's volume move with every read. `calls`: (pairs, short)."""
    calls = []

    def fake(pairs, *, short=False, timeout=None):
        calls.append((list(pairs), short))
        n = len(calls)
        base = {"price": price + n * per_read, "volume": volume + n, "change": 5.0}
        more = {} if short else {"timestamp": clock.now - 1, "open": 95.0, "dayHigh": 140.0, "dayLow": 90.0,
                                 "previousClose": 95.0, "changePercentage": 5.2}
        return SimpleNamespace(value=[{"symbol": p, **base, **more} for p in pairs])
    monkeypatch.setattr(fc, "get_crypto_quotes", fake)
    return calls


def record(clock, seconds, every=4.0, pairs=(PAIR,), full_every=30):
    """The recorder's reads for the last `seconds`, ending now."""
    end = clock.now
    clock.now = end - seconds
    n = 0
    while clock.now <= end:
        assert rec.read_once(list(pairs), full=n % full_every == 0)
        clock.now += every
        n += 1
    clock.now = end


def minutes(n, end, price=100.0, step=60):
    last = int(end) // step * step
    return [{"t": last - step * i, "o": price, "h": price, "l": price, "c": price, "v": 1.0} for i in range(n)][::-1]


def store(tf, saved_at, series):
    key = PAIR if tf == "D" else cb._ikey(PAIR, tf)
    cb._save_disk_key(key, {"saved_at": saved_at, "full_at": saved_at, "deep_at": saved_at, "series": series})
    return key


# ── the record ──────────────────────────────────────────────────────────────────────────────────────────────

def test_one_read_records_every_pair_and_is_a_short_one(monkeypatch, clock):
    calls = feed(monkeypatch, clock)
    assert rec.read_once(["SOLUSD", "ADAUSD"]) is True
    assert calls == [(["SOLUSD", "ADAUSD"], True)]
    for p in ("SOLUSD", "ADAUSD"):
        got = fl.latest(p)
        assert got["price"] == 100.01 and got["as_of"] == NOW - fl.SHORT_LAG_S
        assert got["change_pct"] == pytest.approx(100 * 5.0 / 95.01)
    assert rec.status()["day_bytes"] == rec.CALL_BYTES + 2 * rec.SHORT_ROW_BYTES


def test_a_pair_that_did_not_trade_keeps_its_last_time(monkeypatch, clock):
    feed(monkeypatch, clock)
    rec.read_once([PAIR])
    monkeypatch.setattr(fc, "get_crypto_quotes",
                        lambda pairs, **k: SimpleNamespace(value=[{"symbol": PAIR, "price": 100.01, "volume": 1001.0}]))
    clock.now += fl.STALE_TRADE_S + 60
    rec.read_once([PAIR])
    assert fl.latest(PAIR) is None                 # answered now, but it last traded over fifteen minutes ago


def test_covered_is_never_assumed(monkeypatch, clock):
    feed(monkeypatch, clock)
    assert rec.covered(PAIR, NOW - 60) is False
    record(clock, 600)
    assert rec.covered(PAIR, NOW - 500) is True
    assert rec.covered(PAIR, NOW - 700) is False           # before the record began
    assert rec.covered("ADAUSD", NOW - 500) is False       # another pair
    clock.now += rec.CURRENT_S + 5
    assert rec.covered(PAIR, NOW - 500) is False           # the record stopped


def test_a_hole_counts_only_for_a_bar_it_can_hide_in(monkeypatch, clock):
    feed(monkeypatch, clock)
    record(clock, 200)
    clock.now += 100
    record(clock, 0)
    assert rec.covered(PAIR, NOW - 100, 45) is False
    assert rec.covered(PAIR, NOW - 100, 240) is True
    assert rec.covered(PAIR, clock.now, 45) is True    # nothing since then is missing


def test_a_failed_read_records_nothing_and_says_only_the_type(monkeypatch, clock):
    def boom(pairs, **k):
        raise RuntimeError("https://vendor/?apikey=secret")
    monkeypatch.setattr(fc, "get_crypto_quotes", boom)
    assert rec.read_once([PAIR]) is False
    st = rec.status()
    assert st["failures"] == 1 and st["last_error"] == "RuntimeError" and "secret" not in json.dumps(st)


def test_the_days_bytes_end_the_reads(clock):
    rec._charge(rec.DAY_BYTES - 1, NOW)
    assert rec._budget_left(NOW) is True
    rec._charge(1, NOW)
    assert rec._budget_left(NOW) is False and rec._budget_left(NOW + DAY) is True


# ── a restart ───────────────────────────────────────────────────────────────────────────────────────────────

def test_a_restart_reads_the_record_back(monkeypatch, clock):
    feed(monkeypatch, clock)
    record(clock, 900)
    before, vol = fl.ticks(PAIR, 0), fl.volume_in(PAIR, NOW - 600, NOW - 60)
    assert len(before) > 200 and vol
    fl._reset_for_tests()
    rec._reset_for_tests()
    clock.now += 25                                        # the restart
    assert rec.replay() > 200
    assert fl.ticks(PAIR, 0) == pytest.approx(before, abs=0.01)
    assert fl.volume_in(PAIR, NOW - 600, NOW - 60) == vol
    assert fl.latest(PAIR) is None                         # a recorded past is not a live price
    assert rec.covered(PAIR, NOW - 600) is False           # nor a current record, until the next read lands
    rec.read_once([PAIR])
    assert rec.covered(PAIR, NOW - 600) is True


def test_only_the_last_hour_and_a_quarter_is_read_back(monkeypatch, clock):
    feed(monkeypatch, clock)
    half_past = NOW + 1800                                   # (the file of an hour and a quarter ago is still kept)
    clock.now = half_past - rec.REPLAY_S - 60
    rec.read_once([PAIR])
    clock.now = half_past
    rec.read_once([PAIR])
    assert len(os.listdir(rec._dir())) == 2
    fl._reset_for_tests()
    rec._reset_for_tests()
    assert rec.replay() == 1


def test_a_line_cut_short_by_the_restart_is_skipped(monkeypatch, clock):
    feed(monkeypatch, clock)
    record(clock, 60)
    name = os.path.join(rec._dir(), f"{rec._segment(NOW)}.jsonl")
    with open(name, "a", encoding="utf-8") as fh:
        fh.write('[1794927631.0,[["SOLUSD",17949')
    fl._reset_for_tests()
    rec._reset_for_tests()
    assert rec.replay() == 16


def test_the_journal_keeps_two_hours_of_files(monkeypatch, clock):
    feed(monkeypatch, clock)
    for _ in range(4):
        rec.read_once([PAIR])
        clock.now += rec.SEGMENT_S
    last = rec._segment(clock.now - rec.SEGMENT_S)
    assert sorted(os.listdir(rec._dir())) == [f"{last - 1}.jsonl", f"{last}.jsonl"]


def test_prices_seen_before_the_replay_stay_after_the_recorded_ones(clock):
    fl.record(PAIR, 200.0, NOW, received=NOW)
    fl.record_volume(PAIR, 50.0, NOW, NOW)
    fl.seed_ticks(PAIR, [(NOW - 10, 100.0, 5.0, NOW - 10), (NOW - 5, 101.0, 6.0, NOW - 5), (NOW + 1, 999.0, 7.0, NOW + 1)])
    assert fl.ticks(PAIR, 0) == [(NOW - 10, 100.0), (NOW - 5, 101.0), (NOW, 200.0)]
    assert fl.volume_in(PAIR, NOW - 9, NOW) == 1.0 and fl.volume_in(PAIR, NOW - 1) == 0.0


def test_the_minutes_before_a_restart_keep_their_volume(monkeypatch, clock):
    """The site restarts many times a day: 40 seconds without a read, then the candles from before it must still
    say what traded in them, and the first one after it must not be given what traded in between."""
    day = [1000.0]

    def answer(pairs, **k):
        day[0] += 10
        return type("R", (), {"value": [{"symbol": PAIR, "price": 100.0 + day[0] / 1e5, "volume": day[0]}]})()
    from api.services import fmp_client
    monkeypatch.setattr(fmp_client, "get_crypto_quotes", answer)
    for _ in range(30):
        rec.read_once([PAIR])
        clock.now += 4
    want = fl.volume_in(PAIR, NOW + 8, NOW + 68)
    fl._reset_for_tests()
    rec._reset_for_tests()
    clock.now += 40
    back, day[0] = clock.now, 9000.0
    rec.replay()
    rec.read_once([PAIR])
    clock.now += 4
    rec.read_once([PAIR])
    assert want == 150.0 and fl.volume_in(PAIR, NOW + 8, NOW + 68) == want
    assert fl.volume_in(PAIR, back - 10) == 10.0


# ── the first answer ────────────────────────────────────────────────────────────────────────────────────────

def test_a_recorded_coins_first_minute_chart_is_whole_and_waits_on_nobody(monkeypatch, clock, jobs):
    feed(monkeypatch, clock)
    record(clock, 1800)
    store("1", NOW - 1200, minutes(500, NOW - 1200 - 120))
    status, body = cb.serve_bars(PAIR, "1", 300)
    assert status == 200 and len(jobs) == 1                # the refresh runs behind it
    ts = [b["t"] for b in body["bars"]]
    assert len(ts) == 300 and ts[-1] == int(NOW) // 60 * 60
    assert all(b - a == 60 for a, b in zip(ts, ts[1:])), "a hole in the first chart"
    assert all(b["v"] > 0 for b in body["bars"][-10:-1])
    assert cb.catching_up(PAIR, "1") is False              # complete: the route does not wait


def test_a_record_that_began_after_the_copys_data_ended_does_not_cover_it(monkeypatch, clock, jobs):
    # stored 20 minutes ago, but FMP's bars were two minutes behind then: the record began in between
    feed(monkeypatch, clock)
    record(clock, 1210)
    store("1", NOW - 1200, minutes(500, NOW - 1200 - 120))
    cb.serve_bars(PAIR, "1", 300)
    assert cb.catching_up(PAIR, "1") is True


def test_without_the_record_the_first_answer_still_waits(monkeypatch, clock, jobs):
    feed(monkeypatch, clock)
    record(clock, 300)                                     # it began after the copy's data ended
    store("1", NOW - 1200, minutes(500, NOW - 1200 - 120))
    cb.serve_bars(PAIR, "1", 300)
    assert cb.catching_up(PAIR, "1") is True


def test_a_hole_makes_the_minute_chart_wait_and_not_the_five_minute_one(monkeypatch, clock, jobs):
    feed(monkeypatch, clock)
    clock.now -= 700
    record(clock, 1100)
    clock.now = NOW
    record(clock, 600)                                     # 100 s nobody recorded
    store("1", NOW - 1200, minutes(500, NOW - 1200 - 120))
    store("5", NOW - 1200, minutes(500, NOW - 1200 - 120, step=300))
    for tf in ("1", "5"):
        cb.serve_bars(PAIR, tf, 300)
    assert cb.catching_up(PAIR, "1") is True and cb.catching_up(PAIR, "5") is False


def test_the_bars_that_replace_the_recorded_ones_reach_the_open_chart(monkeypatch, clock):
    feed(monkeypatch, clock)
    record(clock, 3000)
    monkeypatch.setattr(cb, "_pool", SimpleNamespace(submit=lambda fn: None))
    store("1", NOW - 2400, minutes(500, NOW - 2400 - 120))
    status, body = cb.serve_bars(PAIR, "1", 300)
    newest = body["bars"][-1]["t"]
    real = {b["t"]: {**b, "c": 77.0, "l": 77.0} for b in minutes(300, NOW - 120)}
    monkeypatch.setattr(cb, "_read_intraday", lambda *a: real)
    cb._inflight.clear()
    assert cb._refresh_intraday(PAIR, "1") is True
    clock.now += 2
    status, body = cb.serve_bars(PAIR, "1", 300, since=newest)
    assert body["delta"] is True and body["bars"][0]["t"] <= NOW - 2400 - 60       # from where the old copy ended
    assert next(b for b in body["bars"] if b["t"] == int(NOW - 1200) // 60 * 60)["c"] == 77.0
    clock.now += cb.CAUGHT_UP_RESEND_S + 5
    status, body = cb.serve_bars(PAIR, "1", 300, since=newest)
    assert body["bars"][0]["t"] >= NOW - cb.LIVE_RESEND_S - 180                    # and then only the usual tail


def test_todays_candle_has_the_whole_days_range_from_a_quote_minutes_old(monkeypatch, clock, jobs):
    feed(monkeypatch, clock)
    today = int(NOW) // DAY * DAY
    record(clock, 180, full_every=1000)                    # one full quote, three minutes ago, then short ones
    store("D", today + 900, [{"t": today - DAY * i, "o": 80.0, "h": 81.0, "l": 79.0, "c": 80.0, "v": 1.0}
                             for i in range(300)][::-1][:-1])
    status, body = cb.serve_bars(PAIR, "D", 200)
    last = body["bars"][-1]
    assert last["t"] == "2026-11-17" and (last["o"], last["h"], last["l"]) == (95.0, 140.0, 90.0)
    assert last["c"] == fl.latest(PAIR)["price"]
    rec._reset_for_tests()                                 # not recorded: an old quote describes nothing
    assert cb._live_day(PAIR, [], NOW) is None


# ── packed rows ─────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("tf,rows,step", [("1", 5000, 60), ("60", 900, 3600), ("D", 3000, DAY), ("W", 3000, DAY)])
def test_a_first_page_parses_no_file_and_is_the_same_page(monkeypatch, clock, jobs, tf, rows, step):
    series = [{**b, "o": 1.5, "h": 3.25, "l": 0.000012, "c": 2.0 + i, "v": float(i)}
              for i, b in enumerate(minutes(rows, NOW - step, step=step))]
    store("D" if tf in ("D", "W") else tf, NOW - 5, series)
    monkeypatch.setattr(cb, "_live_watch", lambda pair: None)
    want = 960 if tf in ("1", "60") else 2000
    cb._packed.clear()
    os.remove(cb._packed_path(PAIR if tf in ("D", "W") else cb._ikey(PAIR, tf)))
    from_file = cb.serve_bars(PAIR, tf, want)
    cb._held.clear()
    cb._intra_lru.clear()
    monkeypatch.setattr(cb, "_read_disk_key", lambda key: pytest.fail("a file was parsed"))
    assert cb.serve_bars(PAIR, tf, want) == from_file
    assert from_file[0] == 200 and len(from_file[1]["bars"]) > 400


def test_a_longer_read_or_a_scroll_back_takes_the_file(monkeypatch, clock, jobs):
    store("1", NOW - 5, minutes(5000, NOW))
    assert len(cb._packed[cb._ikey(PAIR, "1")][1]) == 6 * cb.PACKED_ROWS
    for kw in ({"bars": 3000}, {"bars": 100, "to": "2026-11-16"}):
        cb._held.clear()
        cb._intra_lru.clear()
        status, body = cb.serve_bars(PAIR, "1", **kw)
        assert status == 200 and len(body["bars"]) == kw["bars"]
        assert len(cb._held[cb._ikey(PAIR, "1")]["series"]) == 5000


def test_a_refresh_repacks(monkeypatch, clock):
    key = store("1", NOW - 600, minutes(50, NOW - 600))
    cb._istore(key, {"saved_at": NOW, "series": minutes(50, NOW, price=7.0)})
    assert cb._unpack(key, 1)["series"][0]["c"] == 7.0 and cb._unpack(key, 1)["saved_at"] == NOW


def test_after_a_restart_the_files_are_packed_again(monkeypatch, clock):
    monkeypatch.setattr(cp, "pairs", lambda: ([PAIR], "coingecko"))
    monkeypatch.setattr(cp, "_sleep", lambda s: None)
    store("1", NOW, minutes(50, NOW))
    store("D", NOW, minutes(50, NOW, step=DAY))
    cb._packed.clear()
    assert cp.warm_packed() == 2 and set(cb._packed) == {PAIR, cb._ikey(PAIR, "1")}
    assert cp.warm_packed() == 0


# ── the packed file (a process that never met the coin) ─────────────────────────────────────────────────────

def a_new_process():
    cb._packed.clear()
    cb._held.clear()
    cb._intra_lru.clear()


@pytest.mark.parametrize("tf,rows,step", [("1", 5000, 60), ("60", 900, 3600), ("D", 3000, DAY), ("W", 3000, DAY)])
def test_a_new_process_draws_the_same_page_without_the_json(monkeypatch, clock, jobs, tf, rows, step):
    key = PAIR if tf in ("D", "W") else cb._ikey(PAIR, tf)
    series = [{**b, "o": 1.5, "h": 3.25, "l": 0.000012, "c": 2.0 + i, "v": float(i)}
              for i, b in enumerate(minutes(rows, NOW - step, step=step))]
    store("D" if tf in ("D", "W") else tf, NOW - 5, series)
    want, pack = 960 if tf in ("1", "60") else 2000, cb._packed_path(key)
    a_new_process()
    os.rename(pack, pack + ".away")
    from_json = cb.serve_bars(PAIR, tf, want)
    os.rename(pack + ".away", pack)
    a_new_process()
    monkeypatch.setattr(cb, "_read_disk_key", lambda key: pytest.fail("the whole file was parsed"))
    assert cb.serve_bars(PAIR, tf, want) == from_json
    assert from_json[0] == 200 and len(from_json[1]["bars"]) > 400


def test_a_packed_file_of_another_json_is_not_read(monkeypatch, clock, jobs):
    key = store("1", NOW - 600, minutes(50, NOW - 600))
    real = cb._save_packed_file
    monkeypatch.setattr(cb, "_save_packed_file", lambda *a: None)          # stopped between the two writes
    cb._save_disk_key(key, {"saved_at": NOW, "series": minutes(50, NOW, price=7.0)})
    os.utime(cb._key_path(key), ns=(1, 1))                                       # whichever way its time moved
    a_new_process()
    assert cb._newest_entry(PAIR, "1", 1)["series"][-1]["c"] == 7.0
    # and the next whole save puts the small file in charge again
    monkeypatch.setattr(cb, "_save_packed_file", real)
    cb._save_disk_key(key, {"saved_at": NOW, "series": minutes(50, NOW, price=8.0)})
    a_new_process()
    monkeypatch.setattr(cb, "_read_disk_key", lambda key: pytest.fail("the whole file was parsed"))
    assert cb._newest_entry(PAIR, "1", 1)["series"][-1]["c"] == 8.0


@pytest.mark.parametrize("harm", [
    lambda raw: b"",
    lambda raw: raw[:-8],                                   # a row cut short
    lambda raw: raw[:-3],                                   # half a number
    lambda raw: raw.replace(b"[1,", b"[2,", 1),             # another layout
    lambda raw: b"not json" + raw,
])
def test_a_damaged_packed_file_leaves_the_json_in_charge(monkeypatch, clock, jobs, harm):
    key = store("1", NOW, minutes(50, NOW, price=7.0))
    with open(cb._packed_path(key), "rb") as fh:
        raw = fh.read()
    with open(cb._packed_path(key), "wb") as fh:
        fh.write(harm(raw))
    a_new_process()
    assert cb._load_packed_file(key) is False
    assert len(cb._newest_entry(PAIR, "1", 50)["series"]) == 50 and cb._unpack(key, 1)["series"][0]["c"] == 7.0


def test_a_json_that_could_not_be_saved_gets_no_packed_file(monkeypatch, clock):
    key = store("1", NOW - 600, minutes(50, NOW - 600))
    monkeypatch.setattr(cb.json, "dumps", lambda *a, **k: (_ for _ in ()).throw(OSError("full")))
    monkeypatch.setattr(cb, "_save_packed_file", lambda *a: pytest.fail("ahead of the JSON"))
    cb._save_disk_key(key, {"saved_at": NOW, "series": minutes(50, NOW, price=7.0)})


def test_the_warm_up_writes_the_small_file_of_an_older_copy(monkeypatch, clock):
    monkeypatch.setattr(cp, "pairs", lambda: ([PAIR], "coingecko"))
    monkeypatch.setattr(cp, "_sleep", lambda s: None)
    key = store("1", NOW, minutes(50, NOW, price=7.0))
    os.remove(cb._packed_path(key))
    a_new_process()
    assert cp.warm_packed() == 1 and os.path.exists(cb._packed_path(key))
    a_new_process()
    read = []
    monkeypatch.setattr(cb, "_read_disk_key", read.append)
    assert cp.warm_packed() == 1 and key not in read and cb._unpack(key, 1)["series"][0]["c"] == 7.0


# ── what the preload still reads ────────────────────────────────────────────────────────────────────────────

def test_a_recorded_copy_is_topped_up_every_forty_minutes_and_one_with_a_hole_at_once(monkeypatch, clock):
    feed(monkeypatch, clock)
    age = {}
    monkeypatch.setattr(cb, "disk_saved_at", lambda p, tf: NOW - age["s"])
    due = lambda s, tf="1": (age.update(s=s), cp._due(PAIR, tf, NOW))[1]      # noqa: E731
    assert due(9 * 60) is False and due(11 * 60) is True                      # nothing recorded: every ten minutes
    record(clock, 3600)
    assert due(11 * 60) is False and due(39 * 60) is False and due(41 * 60) is True
    rec._holes.append((NOW - 700, NOW - 600))
    assert due(11 * 60) is True and due(4 * 60) is False                      # the hole is older than that copy
    assert due(11 * 60, "5") is False                                         # no 5-minute bar hides in 100 s


def test_yesterdays_bar_is_read_again_once_it_is_final(monkeypatch, clock):
    today = int(NOW) // DAY * DAY
    saved = {}
    monkeypatch.setattr(cb, "disk_saved_at", lambda p, tf: saved["at"])
    saved["at"] = today - 3600
    assert cp._due(PAIR, "D", today + 60) is False         # not final yet
    assert cp._due(PAIR, "D", today + cp.DAY_FINAL_AFTER_S) is True
    saved["at"] = today + cp.DAY_FINAL_AFTER_S + 5
    assert cp._due(PAIR, "D", today + 7200) is False


# ── the pace ────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_pace_is_a_second_and_steps_back_when_many_charts_ask(clock):
    assert cl.live_poll_ms() == 1000 and cl.live_poll_ms(daily=True) == 2000
    for _ in range(int(cl.LIVE_POLL_BUSY_PER_S * cl.LIVE_POLL_WINDOW_S * 1.5)):
        cl.live_poll_ms()
    clock.now += cl.LIVE_POLL_WINDOW_S
    assert cl.live_poll_ms() == cl.LIVE_POLL_BUSY_MS
    clock.now += cl.LIVE_POLL_WINDOW_S
    assert cl.live_poll_ms() == 1000


def test_a_quote_newer_than_the_feeds_last_price_stands(monkeypatch, clock):
    feed(monkeypatch, clock)
    rec.read_once([PAIR])
    clock.now += 5
    cb.accept_quote(PAIR, {"price": 111.0, "timestamp": clock.now, "previousClose": 95.0})
    assert cb.quote(PAIR)["price"] == 111.0


def test_the_header_shows_the_newest_price_between_two_full_quotes(monkeypatch, clock):
    feed(monkeypatch, clock, price=139.0, per_read=1.0)
    rec.read_once([PAIR], full=True)
    clock.now += 4
    rec.read_once([PAIR])
    clock.now += 4
    rec.read_once([PAIR])
    q = cb.quote(PAIR)
    assert q["price"] == 142.0 == fl.latest(PAIR)["price"] and q["state"] == "fresh" and q["live_poll_ms"] == 1000
    assert q["change_pct"] == pytest.approx(100 * 47.0 / 95.0) and q["change"] == 47.0
    assert q["day_high"] == 142.0 and q["day_low"] == 90.0 and q["source"] == "FMP" and "attribution" not in q


# ── the refresh stays cheap ─────────────────────────────────────────────────────────────────────────────────

def _slow_trim(series):
    """The guard in full: every bar judged. A neighbour's own impossible wick is no witness (its body is)."""
    def reach(n):
        top, low = max(n["o"], n["c"]), min(n["o"], n["c"])
        return (top if n["h"] >= top * cb.LONE_PRINT_X else n["h"]), (low if n["l"] * cb.LONE_PRINT_X <= low else n["l"])

    out = [dict(b) for b in series]
    for i in range(1, len(series) - 1):
        b, near = series[i], (reach(series[i - 1]), reach(series[i + 1]))
        hi = max(b["o"], b["c"], *(n[0] for n in near))
        lo = min(b["o"], b["c"], *(n[1] for n in near))
        if b["h"] >= hi * cb.LONE_PRINT_X:
            out[i]["h"] = hi
        if b["l"] * cb.LONE_PRINT_X <= lo:
            out[i]["l"] = lo
    return out


def test_the_quick_lone_print_check_trims_what_the_full_one_does():
    import random
    rnd = random.Random(7)
    trimmed = 0
    for _ in range(60):
        rows = []
        for i in range(40):
            o, c = rnd.uniform(1, 3), rnd.uniform(1, 3)
            up = rnd.choice((1.0, 1.0, 1.2, 9.0, 12.0, 60.0))
            down = rnd.choice((1.0, 1.0, 1.2, 9.0, 12.0, 60.0))
            rows.append({"t": 1000 + 60 * i, "o": o, "h": max(o, c) * up, "l": min(o, c) / down, "c": c, "v": 1.0})
        got = cb._trim_lone_prints(rows)
        assert got == _slow_trim(rows)
        trimmed += got != rows
    assert trimmed > 20                                     # the corpus really holds such wicks


def test_the_oldest_packed_bar_is_judged_against_its_neighbour():
    rows = minutes(cb.PACKED_ROWS + 5, NOW)
    rows[5] = {**rows[5], "h": rows[5]["c"] * 50}           # the oldest of the rows memory keeps
    cb._pack("BTCUSD@1", {"saved_at": NOW, "series": rows})
    got = cb._unpack("BTCUSD@1", cb.PACKED_ROWS)["series"]
    assert len(got) == cb.PACKED_ROWS and got[0]["t"] == rows[5]["t"]
    assert got[0]["h"] == max(rows[4]["h"], rows[6]["h"], rows[5]["o"], rows[5]["c"])


# ── which pairs are recorded ────────────────────────────────────────────────────────────────────────────────────

def run_loop(monkeypatch, clock, answers, turns):
    """The recorder's own loop for `turns` reads; `answers(i)` is the list its i-th ask gets. [(second, pairs, full)]."""
    asked, reads = [], []
    start = clock.now

    def pairs():
        asked.append(clock.now - start)
        return answers(len(asked) - 1), "test"

    def read_once(pairs, full=False):
        reads.append((clock.now - start, list(pairs), full))
        return True

    def wait(s):
        clock.now += s
        if len(reads) >= turns:
            rec._stop.set()
    monkeypatch.setattr(cp, "pairs", pairs)
    monkeypatch.setattr(rec, "read_once", read_once)
    monkeypatch.setattr(rec, "replay", lambda: 0)
    monkeypatch.setattr(fl, "active", lambda: True)
    monkeypatch.setattr(rec, "_stop", SimpleNamespace(is_set=lambda: bool(done), set=lambda: done.append(1), wait=wait,
                                                     clear=done_clear))
    done.clear()
    rec._loop()
    return asked, reads


done = []


def done_clear():
    done.clear()


TOP = [f"C{i}USD" for i in range(150)]


def test_a_list_that_is_still_loading_is_asked_for_again_soon(monkeypatch, clock):
    """Production, 2026-12-23: the first ask of a process got one pair, and it was kept for ten minutes."""
    asked, reads = run_loop(monkeypatch, clock, lambda i: ["BTCUSD"] if i < 2 else TOP, 20)
    assert reads[0][1] == ["BTCUSD"]
    first = next(r for r in reads if len(r[1]) == 150)
    assert first[0] <= 2 * rec.PAIRS_RETRY_S + rec.TICK_S and first[2] is True       # and its day is read at once
    assert len(asked) == 3                                 # the real list is kept for ten minutes


def test_after_a_restart_the_last_real_list_is_recorded_from_the_first_read(monkeypatch, clock):
    run_loop(monkeypatch, clock, lambda i: TOP, 1)
    asked, reads = run_loop(monkeypatch, clock, lambda i: ["BTCUSD"], 12)
    assert all(r[1] == TOP for r in reads) and len(asked) > 1
    newer = TOP[1:] + ["NEWUSD"]
    asked, reads = run_loop(monkeypatch, clock, lambda i: newer, 1)
    assert reads[0][1] == newer and rec._remembered() == newer
    with open(rec._pairs_path(), "w", encoding="utf-8") as fh:
        fh.write("[")                                      # unreadable: as if there were none
    assert run_loop(monkeypatch, clock, lambda i: ["BTCUSD"], 1)[1][0][1] == ["BTCUSD"]


def test_every_listed_coin_fits_the_days_bytes_and_a_restart():
    """(2026-12-23) The list is every coin on the board. A full list must fit the recorder's day, or its charts go slow at
    some hour of every day; and a copy at its oldest (its age when due plus a whole cycle) must still be inside what a new
    process reads back, or every restart sends the first charts to the vendor."""
    from api.services import crypto_markets, crypto_mirror
    n = crypto_markets.TOP_N
    assert n >= 201                                                        # the coins board that day
    short, full = 86400 / rec.TICK_S, 86400 / rec.FULL_EVERY_S
    day = (short + full) * rec.CALL_BYTES + n * (short * rec.SHORT_ROW_BYTES + full * rec.FULL_ROW_BYTES)
    assert day <= rec.DAY_BYTES
    cycle = 201 * (len(cp.TFS) - 1) * cp.TICK_S
    assert cp.INTRADAY_RECORDED_EVERY_S + cycle <= rec.REPLAY_S
    assert 2 * rec.TICK_S < crypto_mirror.CURRENT_S                        # one read missed: the followers still answer
