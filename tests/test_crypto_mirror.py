"""A coin's chart answered by a web FOLLOWER (api/services/crypto_mirror.py): the leader's own answer from what the leader
wrote to RAM and to its files, or no answer at all (the leader's). The two processes are played in one: the leader's half
runs, every store in memory is emptied, and the follower's half must build the same answer from the files alone."""
import json
import os

import pytest

from api import crypto_bars as cb
from api.services import crypto_fmp_live as fl
from api.services import crypto_live as cl
from api.services import crypto_mirror as cm
from api.services import crypto_recorder as rec
from api.services import fmp_client as fc
from api.services import web_follower_proxy as wfp
from api.services import web_roles

NOW = 1_800_000_000.0 + 7 * 3600 + 17
PAIR, OTHER = "BTCUSD", "ETHUSD"
DAY = 86400


class Clock:
    now = NOW

    def __call__(self):
        return self.now


@pytest.fixture
def clock(monkeypatch, tmp_path):
    c = Clock()
    c.now = NOW
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path / "crypto_bars_cache"))
    monkeypatch.setattr(cm, "_root", lambda: str(tmp_path / "ram"))
    monkeypatch.setattr(cb, "_ensure_list", lambda: None)
    monkeypatch.setattr(cb, "_is_site_ticker", lambda s: False)
    monkeypatch.setattr(fl, "active", lambda: True)
    monkeypatch.setattr(fl, "_spawn", lambda fn, name: None)
    monkeypatch.setattr(cl, "active", lambda: False)
    monkeypatch.setattr(cb, "_pool", type("P", (), {"submit": staticmethod(lambda job: None)})())
    for m in (cb, fl, cl, rec, cm):
        monkeypatch.setattr(m, "_now", c)
    forget()
    cb._listed.update({OTHER: {"name": "Ethereum", "base": "ETH", "quote": "USD"}})
    yield c
    forget()
    cb._listed.clear()


def forget():
    """Everything a process holds in memory about coins (a new process)."""
    listed = dict(cb._listed)
    for m in (cb, fl, cl, rec, cm):
        m._reset_for_tests()
    cb._listed.update(listed)


def role(monkeypatch, name):
    monkeypatch.setattr(web_roles, "_role", name)


def bars(n, end, step, price=100.0):
    first = int(end) // step * step - (n - 1) * step
    return [{"t": first + i * step, "o": price, "h": price + 1, "l": price - 1, "c": price, "v": 5.0} for i in range(n)]


def quotes_answer(price, at, volume=1000.0):
    row = lambda s, k: {"symbol": s, "price": price * k, "change": 1.0, "volume": volume, "timestamp": int(at) - 1,     # noqa: E731
                        "open": 99.0 * k, "dayHigh": 120.0 * k, "dayLow": 90.0 * k, "previousClose": 98.0 * k}
    return type("R", (), {"value": [row(PAIR, 1.0), row(OTHER, 0.1)]})()


def a_leader_that_ran(monkeypatch, clock, minutes=10, view=(PAIR,)):
    """The leader: five minutes of recording, its copies stored, then `minutes` more: the recorder every 4 s, the live feed
    on `view` every 2 s."""
    role(monkeypatch, "leader")
    start, stored, i = clock.now + 300, False, 0
    while clock.now < start + minutes * 60:
        if clock.now >= start and not stored:
            stored = True
            for p in (PAIR, OTHER):
                for tf, (_n, step, _c, _d) in cb.INTRADAY.items():
                    cb._istore(cb._ikey(p, tf), {"saved_at": start, "deep_at": start,
                                                 "series": bars(700, start - 120, step, 100.0 if p == PAIR else 10.0)})
                cb._save_disk(p, {"saved_at": start, "full_at": start, "series": bars(900, start, DAY)})
        px = 100.0 + (i % 7) * 0.1
        monkeypatch.setattr(fc, "get_crypto_quotes", lambda pairs, **k: quotes_answer(px, clock.now, 1000.0 + i))
        if i % 2 == 0:
            rec.read_once([PAIR, OTHER], full=i % 60 == 0)
        if view:
            fl._poll(list(view), clock.now, short=i % 6 != 0)
        clock.now += 2
        i += 1


def a_follower(monkeypatch):
    forget()
    role(monkeypatch, "follower")
    monkeypatch.setattr(fc, "get_crypto_quotes", lambda *a, **k: pytest.fail("a follower asked the vendor"))
    monkeypatch.setattr(fc, "get_crypto_intraday", lambda *a, **k: pytest.fail("a follower asked the vendor"))
    cm.sync()
    cm._state["ready"] = True


def strip(body):
    """An answer without what is about the asking process or the instant: the poll pace's count and the row's revision."""
    body = json.loads(json.dumps(body))
    body.pop("live_poll_ms", None)
    if body.get("developing"):
        body["developing"].pop("rev", None)
    return body


# ── the same answer ─────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("tf", ["1", "5", "15", "30", "60", "D", "W", "M"])
def test_the_follower_answers_what_the_leader_would(monkeypatch, clock, tf):
    a_leader_that_ran(monkeypatch, clock)
    since = str(int(clock.now) - 900) if tf in cb.INTRADAY else ""
    leader = [strip(cb.serve_bars(PAIR, tf, 600)[1]), strip(cb.serve_bars(PAIR, tf, 600, since)[1])]
    a_follower(monkeypatch)
    assert cm.bars_ok(PAIR, tf)
    mine = [strip(cb.serve_bars(PAIR, tf, 600)[1]), strip(cb.serve_bars(PAIR, tf, 600, since)[1])]
    assert mine == leader
    assert len(mine[0]["bars"]) > 25 and mine[0]["live_price"] == pytest.approx(leader[0]["live_price"])
    if tf in cb.INTRADAY:                                  # the ten minutes since the copy are really there
        assert mine[0]["bars"][-1]["t"] == int(clock.now) // cb.INTRADAY[tf][1] * cb.INTRADAY[tf][1]


def test_the_header_quote_is_the_leaders(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock)
    leader = cb.quote(PAIR)
    a_follower(monkeypatch)
    assert cm.quote_ok(PAIR) and cb.quote(PAIR) == leader and leader["state"] == "fresh"


def test_a_coin_nobody_views_is_answered_from_the_recorder(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock, view=())
    a_follower(monkeypatch)
    assert cm.bars_ok(OTHER, "1") is False                 # an hour read back says nothing about now
    rec._journal_append(clock.now, [(OTHER, clock.now - 1, 10.0, 1500.0)])
    assert cm.bars_ok(OTHER, "1")
    assert cm.quote_ok(OTHER) and cb.quote(OTHER)["price"] == pytest.approx(10.0, abs=0.1)      # the recorder's own
    got = cb.serve_bars(OTHER, "1", 100)[1]["bars"]
    assert [b["t"] for b in got[-10:]] == [int(clock.now) // 60 * 60 - 60 * i for i in range(9, -1, -1)]
    assert got[-1]["c"] == pytest.approx(10.0, abs=0.1)
    for _ in range(15):                                    # a minute on: the recording it hears of now counts too
        clock.now += 4
        rec._journal_append(clock.now, [(OTHER, clock.now - 1, 10.0, 1500.0)])
    assert cm.bars_ok(OTHER, "1")


def test_a_price_the_leader_just_wrote_is_in_the_next_answer(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock)
    a_follower(monkeypatch)
    assert cm.bars_ok(PAIR, "1")
    clock.now += 1
    role(monkeypatch, "leader")
    cm.publish(clock.now, [(PAIR, clock.now - 1, 104.5, 2000.0)])
    role(monkeypatch, "follower")
    assert cm.bars_ok(PAIR, "1") and cb.serve_bars(PAIR, "1", 5)[1]["bars"][-1]["c"] == 104.5


def test_a_file_the_leader_rewrote_is_read_again(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock)
    a_follower(monkeypatch)
    assert cm.bars_ok(PAIR, "5") and cb.serve_bars(PAIR, "5", 700)[1]["bars"][0]["c"] == 100.0
    path = cb._key_path(cb._ikey(PAIR, "5"))
    with open(path, encoding="utf-8") as fh:
        entry = json.load(fh)
    entry["series"] = bars(700, clock.now, 300, price=101.0)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({**entry, "saved_at": clock.now}, fh)
    os.utime(path, (1, 1))
    assert cm.bars_ok(PAIR, "5")
    got = cb.serve_bars(PAIR, "5", 700)[1]
    assert got["bars"][0]["c"] == 101.0 and got["refreshed_at"] == clock.now


def test_a_first_open_parses_no_whole_file(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock)
    role(monkeypatch, "leader")
    want = {tf: strip(cb.serve_bars(PAIR, tf, 600)[1]) for tf in cb.SERVED_TFS}
    a_follower(monkeypatch)
    monkeypatch.setattr(cb, "_read_disk_key", lambda key: pytest.fail("the whole file was parsed"))
    for tf in cb.SERVED_TFS:
        assert cm.bars_ok(PAIR, tf) and strip(cb.serve_bars(PAIR, tf, 600)[1]) == want[tf], tf


def _day(t):
    import datetime as dt
    return dt.datetime.fromtimestamp(t, cb._zone()).date().isoformat()


# Mutation proof (local): the `_holds_back` line of bars_ok dropped -> the short reads are answered here, red; the count
# against `bars` dropped from it -> red; `to` refused outright, as before -> red.
@pytest.mark.parametrize("tf", ["1", "5", "15", "30", "60", "D", "W", "M"])
def test_scrolling_back_over_rows_already_here_is_answered_here(monkeypatch, clock, tf):
    a_leader_that_ran(monkeypatch, clock)
    # a New York day's end in the middle of the copy (the 1-minute copy is 700 minutes long: the day before now)
    step = cb.INTRADAY[tf][1] if tf in cb.INTRADAY else DAY
    to = _day(clock.now - max(DAY, 300 * step)) if tf != "1" else _day(clock.now - 6 * 3600)
    leader = strip(cb.serve_bars(PAIR, tf, 40, "", to)[1])
    assert leader["bars"], "NON-VACUITY: the leader sends rows for this day"
    have = len(strip(cb.serve_bars(PAIR, tf, 100000, "", to)[1])["bars"])
    a_follower(monkeypatch)
    n = min(40, have)
    assert cm.bars_ok(PAIR, tf, to, n) is True
    mine = strip(cb.serve_bars(PAIR, tf, 40, "", to)[1])
    assert mine["bars"] == leader["bars"] and "live_price" not in mine
    if tf in cb.INTRADAY:
        assert cm.bars_ok(PAIR, tf, to, have + 1) is False      # one row more than is held: the leader reads deeper
        assert cm.bars_ok(PAIR, tf, "not a day", 5) is False


# ── or none ─────────────────────────────────────────────────────────────────────────────────────────────────

def test_every_doubt_is_the_leaders(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock)
    a_follower(monkeypatch)
    ok = lambda p=PAIR, tf="5", to="": cm.bars_ok(p, tf, to)      # noqa: E731
    assert ok() is True
    assert ok(to="2026-01-01") is False                    # a scroll-back past the oldest bar held starts a deeper read
    assert ok(tf="240") is False and ok(p="AAPL") is False and ok(p="NOPEUSD") is False
    os.remove(cb._key_path(cb._ikey(PAIR, "15")))
    assert ok(tf="15") is False                            # no copy
    cm._state["ready"] = False
    assert ok() is False
    cm._state["ready"] = True
    clock.now += cm.CURRENT_S + 5
    assert ok() is False and cm.quote_ok(PAIR) is False    # the leader stopped writing


def test_a_copy_with_a_hole_after_it_is_the_leaders(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock)
    a_follower(monkeypatch)
    rec._holes.append((clock.now - 300, clock.now - 200))
    assert cm.bars_ok(PAIR, "1") is False and cm.bars_ok(PAIR, "60") is True      # (no hour hides in 100 s)


def test_a_day_that_rolled_since_the_copy_is_the_leaders(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock)
    a_follower(monkeypatch)
    assert cm.bars_ok(PAIR, "D") is True
    with cb._lock:
        cb._quotes[PAIR] = {**cb._quotes[PAIR], "fetched_at": clock.now - cm.DAY_QUOTE_S - 1}
    assert cm.bars_ok(PAIR, "D") is False and cm.quote_ok(PAIR) is False
    with cb._lock:
        cb._quotes[PAIR] = {**cb._quotes[PAIR], "fetched_at": clock.now}
    real = cm._file_copy
    monkeypatch.setattr(cm, "_file_copy", lambda k: {**real(k), "saved_at": clock.now - DAY})
    assert cm.bars_ok(PAIR, "D") is False
    # ...even when the record covers all of it: yesterday's candle is FMP's to finish
    midnight = int(clock.now) // DAY * DAY + DAY
    monkeypatch.setattr(cm, "_file_copy", lambda k: {**real(k), "saved_at": midnight - 90})
    monkeypatch.setattr(cb, "_recorded_since", lambda *a: True)
    with cb._lock:
        cb._quotes[PAIR] = {**cb._quotes[PAIR], "fetched_at": midnight}
    assert cm._good(PAIR, "D", midnight - 1) is True
    assert cm._good(PAIR, "D", midnight + 30) is False and cm._good(PAIR, "60", midnight + 30) is True


def test_a_line_half_written_waits_for_its_end(monkeypatch, clock, tmp_path):
    a_leader_that_ran(monkeypatch, clock)
    a_follower(monkeypatch)
    path = cm._segment_path(clock.now)
    line = json.dumps([clock.now, [[PAIR, clock.now, 133.0, 1.0]], {}]) + "\n"
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(line[:20])
    assert cm.sync() == 0
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(line[20:])
    assert cm.sync() == 1 and fl.latest(PAIR)["price"] == 133.0


# ── a follower starts nothing, and the leader does it for its viewers ─────────────────────────────────────────

def test_a_follower_starts_nothing_and_the_leader_is_told(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock)
    a_follower(monkeypatch)
    monkeypatch.setattr(cb, "_pool", type("P", (), {"submit": staticmethod(lambda job: pytest.fail("a follower started a job"))})())
    monkeypatch.setattr(fl, "_spawn", lambda fn, name: pytest.fail("a follower started the feed"))
    assert cm.bars_ok(PAIR, "5")
    cb.serve_bars(PAIR, "5", 100)                          # the copy is ten minutes old: due
    cb.serve_bars(PAIR, "D", 100)
    cb.quote(PAIR)
    assert not cb._inflight and not fl._chart
    cm._write_wishes()
    os.utime(cm._wish_path(), (clock.now, clock.now))

    role(monkeypatch, "leader")
    jobs = []
    monkeypatch.setattr(cb, "_pool", type("P", (), {"submit": staticmethod(jobs.append)})())
    monkeypatch.setattr(fl, "_spawn", lambda fn, name: None)
    clock.now += 1
    assert cm.serve_wishes() == 3                          # one pair viewed, two copies due
    assert PAIR in fl._chart and cb._inflight == {cb._ikey(PAIR, "5"), PAIR} and len(jobs) == 2
    assert cm.serve_wishes() == 0                          # each once
    clock.now += cm.WANT_S + 1
    cm._done.clear()
    assert cm.take_wishes() == ([], [])                    # and not for ever


def test_an_older_quote_is_answered_at_once_and_the_leader_is_told(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock)
    a_follower(monkeypatch)
    with cb._lock:
        cb._quotes[PAIR] = {**cb._quotes[PAIR], "fetched_at": clock.now - cb.QUOTE_TTL_S - 60}
    monkeypatch.setattr(cb.threading, "Thread", lambda *a, **k: pytest.fail("a follower started a quote read"))
    monkeypatch.setattr(cb, "_pool", type("P", (), {"submit": staticmethod(lambda job: pytest.fail("a follower started a job"))})())
    cm._views.clear()
    assert cm.quote_ok(PAIR) and cb.quote(PAIR)["price"] == fl.latest(PAIR)["price"]
    assert PAIR in cm._views and not cb._quote_inflight


def test_a_copy_that_is_not_due_is_not_read_again(monkeypatch, clock):
    a_leader_that_ran(monkeypatch, clock, minutes=0.2)
    assert cb.refresh_if_due(cb._ikey(PAIR, "5")) is False and cb.refresh_if_due("AAPL") is False
    clock.now += cb.TTL_S + 1
    assert cb.refresh_if_due(cb._ikey(PAIR, "5")) is True and cb.refresh_if_due(PAIR) is True


def test_one_process_alone_writes_and_runs_nothing(monkeypatch, clock, tmp_path):
    role(monkeypatch, "solo")
    monkeypatch.setattr(fc, "get_crypto_quotes", lambda pairs, **k: quotes_answer(100.0, clock.now))
    fl._poll([PAIR], clock.now)
    rec.read_once([PAIR, OTHER], full=True)
    assert not os.path.exists(cm._root()) and cm.start() is False


def test_a_new_leader_begins_with_empty_files(monkeypatch, clock):
    role(monkeypatch, "leader")
    cm.publish(clock.now, [(PAIR, clock.now, 1.0, 1.0)])
    follower = cm._Tail(cm._segment_path(clock.now))
    assert len(follower.lines()) == 1
    started = []
    monkeypatch.setattr(cm.threading, "Thread", lambda **k: type("T", (), {"start": lambda self: started.append(k["name"])})())
    assert cm.start() is True and started == ["crypto-mirror"] and os.listdir(cm._root()) == []
    cm.publish(clock.now, [(PAIR, clock.now, 2.0, 1.0)])
    with open(cm._segment_path(clock.now), "a", encoding="utf-8") as fh:
        fh.truncate(20)                                    # (shorter than what was read)
        fh.write("\n")
    assert len(follower.lines()) == 1                      # read from its beginning


def test_the_ram_files_do_not_pile_up(monkeypatch, clock):
    role(monkeypatch, "leader")
    for _ in range(5):
        cm.publish(clock.now, [(PAIR, clock.now, 1.0, 1.0)])
        clock.now += cm.SEGMENT_S
    assert len(os.listdir(cm._root())) == 2


# ── the door ────────────────────────────────────────────────────────────────────────────────────────────────

def test_only_a_coins_path_is_tried_on_a_follower(monkeypatch):
    from api.main import app
    monkeypatch.setattr(web_roles, "maintenance_on", lambda: False)
    ok = lambda p, m="GET": wfp.follower_serves(app, m, p)        # noqa: E731
    assert ok("/api/bars/BTCUSD") and ok("/api/bars/pepeusd") and ok("/api/crypto/quote/BTCUSD")
    assert not ok("/api/bars/AAPL") and not ok("/api/bars/VIX") and not ok("/api/bars/USD") and not ok("/api/bars/BTC-USD")
    assert not ok("/api/bars/BTCUSD", "POST") and not ok("/api/crypto/markets")


def test_the_route_answers_a_coin_or_hands_it_over(monkeypatch, clock):
    import asyncio
    from api.routers import bars as br
    from api.routers import crypto as cr
    member = {"id": "m", "role": "member", "plan": "pro"}
    a_leader_that_ran(monkeypatch, clock)
    a_follower(monkeypatch)
    get = lambda t, **k: asyncio.run(br.get_bars(t, _access=member, **{"tf": "5", "bars": 50, "since": "", "to": "",     # noqa: E731
                                                                     "warm": 0, "session": "eth", "pit": 0, "rth_rows": 0, **k}))
    handed = lambda r: r.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"      # noqa: E731
    r = get(PAIR)
    assert r.status_code == 200 and not handed(r) and len(json.loads(r.body)["bars"]) == 50
    assert "no-store" in r.headers["cache-control"]
    assert handed(get(PAIR, to="2026-01-01")) and handed(get("NOPEUSD"))
    back = get(PAIR, to=_day(clock.now - DAY))             # 50 rows the copy holds
    assert not handed(back) and len(json.loads(back.body)["bars"]) == 50
    assert handed(get(PAIR, to=_day(clock.now - DAY), bars=5000))      # more than it holds: the route passes the count on
    h = asyncio.run(br._bars_history_on_follower(PAIR, None, member, "D", 60000, "", ""))
    assert not handed(h) and json.loads(h.body)["sealed"] is True
    assert not handed(cr.quote(PAIR, access=member)) and handed(cr.pairs(access=member, symbol=""))
    assert json.loads(cr.pairs(access=member, symbol=PAIR).body)["pairs"][0]["symbol"] == PAIR
    assert handed(cr.pairs(access=member, symbol="NOPEUSD"))
    clock.now += 60
    assert handed(get(PAIR)) and handed(cr.quote(PAIR, access=member))
    assert handed(asyncio.run(br._bars_history_on_follower(PAIR, None, member, "D", 60000, "", "")))
