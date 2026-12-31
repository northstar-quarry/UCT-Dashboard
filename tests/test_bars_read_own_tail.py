"""A read sees the tail it derived itself (`bars_sqlite.own_tails`, `bars_fetch._own_derived_tail`, 2026-12-30).

The newest rows of a 15m / 30m / 60m series are rebuilt from the live 5m by the read that wants them. That read used to
see them only once the leader had WRITTEN them: a follower handed the whole request over, and it stood in the leader's
one process for the write. Now a request on bars-api lays those rows over its own reads and answers; the write follows.

What these tests hold: the answer is the answer the write would have given, byte for byte (`_after_the_write` below is
the way before the change) but for its label, which names how new those rows are; nothing is written, cached or seen by
anybody else; whatever only the write can say, and whatever is no plain store read, goes the old way.
"""
import json
import random
import re
import threading
import time
from datetime import datetime, timedelta

import pytest

from api.services import bar_contract, bars_fetch, bars_sqlite
from api.services import bars_api_roles as roles
from tests.test_bars_live_derived_15 import (  # noqa: F401 - `env` is a fixture
    _ET, _FrozenTime, _rows, _seed, _ts, env)

VIEWS = (("15", "eth"), ("15", "rth"), ("30", "eth"), ("30", "rth"), ("60", "eth"), ("60", "rth"), ("60", ""))


@pytest.fixture
def live(env, monkeypatch):
    """`env` (a store, a frozen clock, the stream's proof), every clock an answer reads frozen with it, a series held whole
    (its depth is not the question here), and the writes and kicks a read asks for collected instead of run."""
    from api.routers import bars as rb
    sq, calls, clock, proof = env
    monkeypatch.setattr(bar_contract, "_time", _FrozenTime(clock, bar_contract._time))
    monkeypatch.setattr(rb, "_tail_retry_after_s", lambda: 3)
    monkeypatch.setattr(bars_fetch, "_history_complete", lambda *a: True)
    monkeypatch.setattr(bars_fetch, "_inflight", roles.LeaderOnlyDict(what="single-flight fetch"))
    monkeypatch.setattr(roles, "_send_async", lambda item: out.sent.append(item))
    monkeypatch.setattr(bars_sqlite, "_flusher_started", True)                   # proofs wait in memory: no thread of its own
    monkeypatch.setattr(roles, "_own_thread", threading.current_thread())        # (nor one that looks behind the answers)
    roles._deferred.clear()

    class L:
        pass
    out = L()
    out.sq, out.calls, out.clock, out.proof, out.sent, out.jobs = sq, calls, clock, proof, [], []

    def job(key, fn, deadline, sem=None, slot_wait=0.0, started=None):
        bars_fetch._inflight[key] = None                       # (a follower may not claim it, as in the real one)
        del bars_fetch._inflight[key]
        if deadline == 0.0:                                    # a write behind its answer: kept for the test to run
            out.jobs.append((key, fn))
            return False
        fn()                                                   # the old way: the read waits for its write
        return True
    monkeypatch.setattr(bars_fetch, "_bounded_job", job)

    def at(*hm, day=11, proven=True):
        clock.instant = datetime(2026, 11, day, *hm, tzinfo=_ET)
        if proven:
            proof["proof"] = int(clock.instant.timestamp()) // 60 * 60
    out.at = at
    yield out
    roles._role = "solo"


def _answer(tf, session, bars=30, since=""):
    """One HTTP answer: (status, body, max-age, retry-after)."""
    from api.routers import bars as rb
    bars_fetch.cache.clear()
    r = rb.serve_bars_http("SPY", tf, bars, since, "", 0, session)
    return r.status_code, r.body, r.headers.get("cache-control"), r.headers.get("retry-after")


def _own(tf, session, bars=30, since="", role="follower"):
    """(the answer in the block, did it carry a tail of its own). None for an answer: a follower handed it over."""
    roles._role = role
    try:
        with bars_sqlite.own_tails() as laid:
            got = _answer(tf, session, bars, since)
            return got, bool(laid)
    except roles.LeaderOnly:
        return None, False
    finally:
        roles._role = "solo"


_after_the_write = _answer                       # outside the block a read waits for its write: the way before the change


def _bars(answer):
    return json.loads(answer[1])["bars"]


def _split(answer):
    """(the answer with the numbers taken out of its label, its label: `series_rev`, which the forming candle repeats)."""
    status, body, *headers = answer
    got = json.loads(body)
    label = got["series_rev"]
    assert not got["developing"] or got["developing"]["rev"] == label
    return (status, re.sub(rb'"(series_rev|rev)":\d+', rb'"\1":0', body), *headers), label


def _rev(sq, tf):
    return sq._conn().execute("SELECT rev FROM series_meta WHERE ticker='SPY' AND tf=?", (tf,)).fetchone()[0]


def _source(tf, session):
    """The stored series an answer is read from (the all-hours 1h is built from the 15m)."""
    return "15" if (tf, session) == ("60", "eth") else tf


def _settled(sq, tfs=("5", "15", "30", "60"), to=(2026, 11, 10, 20, 0)):
    """The evening's settle has marked everything up to `to` as final: from there on a change is a change of history."""
    for tf in tfs:
        sq.record_sealed("SPY", tf, _ts(*to), _ts(2026, 11, 9, 4, 0), _ts(*to) + 7200)


def _dump(sq):
    c = sq._conn()
    return (c.execute("SELECT * FROM ohlcv ORDER BY ticker, tf, ts").fetchall(),
            c.execute("SELECT * FROM series_meta ORDER BY ticker, tf").fetchall())


class _Copy:
    """The store as it stands, to go back to (the old way writes; the next question wants the same store again)."""

    def __init__(self, sq):
        self.sq, self.was, self.mark, self.queued = sq, _dump(sq), self._writes(sq), self._queued(sq)

    @staticmethod
    def _writes(sq):
        """Moves with every write to the store: this connection's, and any other's."""
        c = sq._conn()
        return c.total_changes, c.execute("PRAGMA data_version").fetchone()[0]

    @staticmethod
    def _queued(sq):
        """The proofs and seals that wait in memory for their write; an answer carries them already."""
        return dict(sq._pending_verified), {k: list(v) for k, v in sq._pending_seals.items()}

    def untouched(self):
        return self._queued(self.sq) == self.queued and (
            self._writes(self.sq) == self.mark or _dump(self.sq) == self.was)      # (a connection opened anew counts from 0)

    def back(self):
        if self.untouched():
            return
        c = self.sq._conn()
        for table, rows in zip(("ohlcv", "series_meta"), self.was):
            c.execute(f"DELETE FROM {table}")
            if rows:
                c.executemany(f"INSERT INTO {table} VALUES({','.join('?' * len(rows[0]))})", rows)
        c.commit()
        for queue, was in zip((self.sq._pending_verified, self.sq._pending_seals), self.queued):
            queue.clear()
            queue.update({k: list(v) if isinstance(v, list) else v for k, v in was.items()})
        assert _dump(self.sq) == self.was
        self.mark = self._writes(self.sq)


def _same_as_the_write(live, tf, session, bars=30, since="", role="follower"):
    """The answer in the block equals the one that waits for its write, and wrote nothing. -> it carried its own tail.
    Its label: with a tail of its own the newest of the series it was made from, else what the stored series was at."""
    store = _Copy(live.sq)
    made_from = max(_rev(live.sq, x) for x in ("5", "15", _source(tf, session)))
    stood_at = _rev(live.sq, _source(tf, session))
    got, held = _own(tf, session, bars, since, role)
    now_at = _rev(live.sq, _source(tf, session))
    assert store.untouched() or (role != "follower" and not held), "an own tail writes nothing"
    store.back()
    want = _after_the_write(tf, session, bars, since)
    store.back()
    if got is not None:
        (got, label), (want, label_before) = _split(got), _split(want)
        assert got == want, (live.clock.instant.isoformat(), tf, session, bars, since, role, held)
        assert label_before == stood_at and label == (made_from if held else now_at), (tf, session, role, held)
    return held


# ── the answer is the one the write would have given ──────────────────────────────────────────────────────────────

class _Feed:
    """The live 5m of one name as the stream writes it: buckets that open, grow and close; some never print."""

    def __init__(self, live, seed, thin):
        self.live, self.rnd, self.thin = live, random.Random(seed), thin
        self.now, self.px, self.last = live.clock.instant, 10.0, None

    def go(self, minutes):
        r = self.rnd
        end = self.now + timedelta(minutes=minutes)
        rows, t = [], int(self.now.timestamp()) // 300 * 300
        while t <= int(end.timestamp()):
            open_one = self.last is not None and self.last["t"] == t
            if 4 <= datetime.fromtimestamp(t, _ET).hour < 20 and (open_one or r.random() >= self.thin):
                b = self.last if open_one else {"t": t, "o": self.px, "h": self.px, "l": self.px, "c": self.px, "v": 0}
                for _ in range(r.randint(1, 4)):
                    self.px = round(max(1.0, self.px + r.choice((-0.03, -0.01, 0.0, 0.01, 0.02))), 4)
                    b = {**b, "h": max(b["h"], self.px), "l": min(b["l"], self.px), "c": self.px,
                         "v": b["v"] + r.randint(1, 900)}
                self.last = b
                rows.append(b)
            t += 300
        self.now = self.live.clock.instant = end
        if rows:
            self.live.sq.put_bars("SPY", "5", rows)
        self.live.proof["proof"] = int(end.timestamp()) // 60 * 60


@pytest.mark.parametrize("seed,thin,without_night", [(1, 0.0, True), (2, 0.0, False), (3, 0.35, True), (4, 0.6, True)])
def test_every_answer_is_the_answer_of_the_write(live, monkeypatch, seed, thin, without_night):
    """Days of one name (busy, thin, very thin) read at random moments in every timeframe and session, whole and `since=`,
    by a follower and by the leader: the answer with a tail of its own equals the one that waited for its write (status,
    body, headers), and the store is untouched by it."""
    monkeypatch.setattr(bars_fetch, "_READ_WITHOUT_NIGHT", without_night)
    _seed(live.sq, live.proof, five_end=(9, 40))
    _settled(live.sq)
    feed, rnd = _Feed(live, seed, thin), random.Random(100 + seed)
    own = asked = 0
    for _ in range(24):
        feed.go(rnd.choice((0, 1, 2, 4, 7, 13, 31, 64)))
        if rnd.random() < 0.25:                      # the vendor's own copy of a candle: more shares, or fewer
            tf = rnd.choice(("15", "30", "60"))
            r = live.sq.get_bars("SPY", tf, 3)[rnd.choice((0, 1, -1))]
            live.sq.put_bars("SPY", tf, [dict(t=r[0], o=r[1], h=r[2], l=r[3], c=r[4],
                                              v=max(1, r[5] + rnd.choice((-300, 500, 9000))))])
        newest = live.sq.get_last_ts("SPY", "5")
        for tf, session in rnd.sample(VIEWS, 4):
            since = rnd.choice(("", str(newest - rnd.choice((900, 1800, 4000, 90000)))))
            own += _same_as_the_write(live, tf, session, rnd.choice((8, 30, 60)), since,
                                      rnd.choice(("follower", "leader")))
            asked += 1
        if rnd.random() < 0.5:                       # ... and somebody's write lands before the next look
            _after_the_write(*rnd.choice(VIEWS))
    assert live.calls == [], "no provider was asked"
    assert own > asked * 0.4, (own, asked)
    final = json.loads(_own("60", "eth", 60)[0][1])["complete_through"]
    assert final == _ts(2026, 11, 10, 20, 0), "yesterday is final, and nothing of today"


def _half_day(live):
    """The Friday after Thanksgiving 2026: the regular session ends at 13:00, the extended one at 17:00."""
    days = [b for d in ((2026, 11, 23), (2026, 11, 24), (2026, 11, 25)) for b in _rows(*d, 5)]
    live.sq.put_bars("SPY", "5", days)
    live.sq.put_bars("SPY", "15", bars_fetch._resample_derived("15", days))
    for tf in ("30", "60"):
        live.sq.put_bars("SPY", tf, bars_fetch._resample_derived(tf, bars_fetch._resample_derived("15", days)))


#: (the moment, the last 5m bucket the stream has written, the day)
MOMENTS = {
    "the first print of the regular session": ((9, 30, 10), (9, 35), 11),
    "a quarter closed, the next has not printed": ((9, 45, 20), (9, 45), 11),
    "an hour closed (all hours), the next has not printed": ((10, 0, 20), (10, 0), 11),
    "an hour closed (regular), the next has not printed": ((10, 30, 5), (10, 30), 11),
    "the first print of a new hour": ((10, 30, 40), (10, 35), 11),
    "before the open": ((8, 2, 30), (8, 5), 11),
    "the last half hour": ((15, 47, 0), (15, 50), 11),
    "after the close": ((16, 21, 0), (16, 25), 11),
    "the end of the day": ((19, 59, 30), (20, 0), 11),
    "a half day, an hour closed before the open": ((5, 1, 14), (5, 5), 27),
    "a half day in its session": ((11, 12, 0), (11, 15), 27),
    "a half day, its last regular candle": ((12, 59, 50), (13, 0), 27),
    "a half day after its close": ((13, 20, 0), (13, 25), 27),
}


@pytest.mark.parametrize("moment", MOMENTS)
def test_at_the_moments_where_candles_begin_and_end(live, moment):
    """A follower answers every timeframe itself, with the forming candle, exactly as after the write; and the write that
    follows it changes nothing in what the next reader gets."""
    now, five_to, day = MOMENTS[moment]
    if day == 27:
        _half_day(live)
    else:
        _seed(live.sq, live.proof, five_end=(4, 5))
        _settled(live.sq)
    live.sq.put_bars("SPY", "5", _rows(2026, 11, day, 5, end=five_to, seed=3))
    live.at(*now, day=day)
    for tf, session in VIEWS:
        for since in ("", str(_ts(2026, 11, day, 4, 10))):
            assert _same_as_the_write(live, tf, session, 30, since), (tf, session, since)
    got, _ = _own("60", "eth", 12)
    assert _bars(got)[-1]["t"] == _ts(2026, 11, day, five_to[0] if five_to[1] else five_to[0] - 1, 0)
    assert live.calls == []


def test_a_base_with_a_hole_goes_to_the_leader(live, monkeypatch):
    """The stream has written 9:40 but not 9:35, and no proof says that nothing printed there: the derivation stops at the
    hole, the series is not current, and only the leader may ask the provider."""
    monkeypatch.setattr(bars_fetch, "_paginate_massive_aggs", lambda *a: [])
    _seed(live.sq, live.proof, five_end=(9, 35))
    live.sq.put_bars("SPY", "5", [b for b in _rows(2026, 11, 11, 5, end=(10, 20)) if b["t"] >= _ts(2026, 11, 11, 9, 40)])
    live.at(10, 21)
    live.proof["proof"] = _ts(2026, 11, 11, 9, 36)
    for tf, session in VIEWS:
        got, own = _own(tf, session)
        assert got is None and not own, (tf, session)
        assert not _own(tf, session, role="leader")[1], (tf, session)


def test_the_forming_candle_is_of_one_moment(live, monkeypatch):
    """The stream writes the 5m again while the answer is being read: the answer is the one of the moment its tail was
    derived, whole, never half of each."""
    _seed(live.sq, live.proof)
    want = {v: _own(*v)[0] for v in VIEWS}
    real = bars_fetch.read_newest
    grown = {"t": _ts(2026, 11, 11, 9, 40), "o": 10.0, "h": 99.0, "l": 1.0, "c": 50.0, "v": 10 ** 7}

    def read(*a, **k):
        live.sq.put_bars("SPY", "5", [grown])
        return real(*a, **k)
    monkeypatch.setattr(bars_fetch, "read_newest", read)
    store = _Copy(live.sq)
    for v in VIEWS:
        roles._role = "leader"                         # (its own thread may write the 5m here; a follower's never does)
        with bars_sqlite.own_tails():
            assert _bars(_answer(*v)) == _bars(want[v]), v
        store.back()


@pytest.mark.parametrize("tf,session", VIEWS)
def test_never_fewer_candles_than_before(live, tf, session):
    """An answer had candles the store did not hold yet. The next ones have them too: before the write lands, and after it,
    though this process still holds an older copy in its memory cache."""
    from api.routers import bars as rb

    def ask():
        with bars_sqlite.own_tails() as laid:
            return json.loads(rb.serve_bars_http("SPY", tf, 30, "", "", 0, session).body)["bars"], bool(laid)
    _seed(live.sq, live.proof, five_end=(9, 40))
    _after_the_write(tf, session)
    old, own = ask()                                                     # nothing to derive: this one is cached
    assert not own and any(k.startswith("bars_SPY_") for k in bars_fetch.cache._store)
    live.sq.put_bars("SPY", "5", _rows(2026, 11, 11, 5, start=(9, 40), end=(10, 40), seed=5))
    live.at(10, 41)
    first, own = ask()
    assert own and first[-1]["t"] > old[-1]["t"]
    assert ask() == (first, True)
    key, write = live.jobs[-1]
    assert key == f"lderive_live_SPY_{'15' if session == 'eth' and tf == '60' else tf}"
    write()
    after, own = ask()
    assert not own and after[-len(first):] == first


# ── nobody else sees it ──────────────────────────────────────────────────────────────────────────────────────────

def test_an_own_tail_is_not_put_in_the_memory_cache_nor_answered_from_it(live):
    from api.routers import bars as rb
    _seed(live.sq, live.proof)
    for tf, session in VIEWS:
        bars_fetch.cache.clear()
        got, own = _own(tf, session)
        assert own and not any(k.startswith("bars_SPY_") for k in bars_fetch.cache._store), (tf, session)
        src, n = ("15", rb._eth_src_rows("SPY", 30)) if (tf, session) == ("60", "eth") else (tf, 30)
        bars_fetch.cache.set(f"bars_SPY_{src}_{n}", {"ticker": "SPY", "tf": src, "bars": [{"t": 1, "c": 1}]}, ttl=60)
        with bars_sqlite.own_tails():
            assert rb.serve_bars_http("SPY", tf, 30, "", "", 0, session).body == got[1], (tf, session)


def _rebuilt(tf, base):
    return bars_fetch._resample_derived(tf, base)


@pytest.mark.parametrize("tf", ("15", "60"))
def test_every_reader_of_the_end_reads_as_after_the_write(live, tf):
    """`get_last_ts`, `get_bars`, `get_bars_without_night`, `get_bars_since` and `get_bars_before` with a tail laid give
    exactly what they give once `put_bars` has written it (values and their types), for any number of rows and any key."""
    sq, rnd = live.sq, random.Random(7)
    base = [b for d in ((2026, 11, 9), (2026, 11, 10)) for b in _rows(*d, 15, start=(0, 0), end=(23, 59))]
    for turn in range(20):
        name = f"T{turn}"
        rows = _rebuilt(tf, base)
        cut, over = len(rows) - rnd.randint(1, 9), 3 if turn % 4 > 1 else rnd.randint(0, 3)
        stored, tail = rows[:cut], [{**b, "v": b["v"] + 7} for b in rows[cut - over:]]
        if turn > 15:
            tail = [{**b, "v": b["v"] + 7} for b in rows[cut - 8:cut - turn + 14]]   # it ends below the newest stored row
        if turn % 4 == 2:
            del stored[-2]                                               # the tail fills a hole
        if turn % 4 == 3:
            del tail[1]                                                  # a stored row stands between two of the tail's
        if turn:
            sq.put_bars(name, tf, stored)
        for b, close in zip(tail[-2:], (10, 10.123449)):                 # whole numbers, and more digits than a price has
            b.update(o=11, h=12, l=9, c=close)
        laid = sq.tail_as_stored(name, tf, tail)
        keys = [0, rows[0]["t"], rows[cut - 3]["t"], tail[0]["t"] - 1, tail[0]["t"], tail[-1]["t"], tail[-1]["t"] + 9]

        def reads():
            return ([sq.get_last_ts(name, tf)] + [f(name, tf, n) for f in (sq.get_bars, sq.get_bars_without_night)
                                                  for n in (-1, 0, 1, 2, 5, len(tail), len(tail) + 1, 40, 9999)]
                    + [sq.get_bars_since(name, tf, k) for k in keys]
                    + [sq.get_bars_before(name, tf, n, k) for n in (1, 3, 50) for k in keys])
        before = reads()
        with sq.own_tails():
            sq.lay_tail(name.lower(), tf, laid)
            got = reads()
        assert reads() == before
        sq.put_bars(name, tf, tail)
        want = reads()
        assert got == want, turn
        assert repr(got) == repr(want), "the same types too: a price is a float, a volume a whole number"
        assert sq.tail_as_stored(name, tf, tail) == [], "what is stored already is no tail"


def _revs(live, **at):
    """Every series' `rev` set by hand: the label of an answer is one of these numbers."""
    for tf, rev in at.items():
        live.sq._conn().execute("UPDATE series_meta SET rev=? WHERE ticker='SPY' AND tf=?", (rev, tf[2:]))
    live.sq._conn().commit()


@pytest.mark.parametrize("newest", ("5", "15", "asked"))
@pytest.mark.parametrize("tf,session", VIEWS)
def test_an_answer_names_how_new_its_candles_are(live, tf, session, newest):
    """The page puts a server's closed candle and the stream's in order by the answer's `series_rev`. A tail made from the
    5m is as new as the 5m; the series it belongs to still carries the `rev` of its last write, minutes ago perhaps."""
    _seed(live.sq, live.proof)
    src, base = _source(tf, session), 1_700_000_000_000 + 10 ** 11
    at = {"tf5": base, "tf15": base, "tf30": base, "tf60": base}
    at[f"tf{src if newest == 'asked' else newest}"] = base + 777
    _revs(live, **at)
    got, own = _own(tf, session)
    assert own and _split(got)[1] == base + 777
    _revs(live, **{**at, "tf5": base + 5, "tf15": base + 5, "tf30": base + 5, "tf60": base + 5, "tf1": base + 999})
    assert _split(_own(tf, session)[0])[1] == base + 5
    other = {"15": "tf30", "30": "tf60", "60": "tf30"}[src]                       # a series it was not made from
    _revs(live, **{other: base + 888})
    assert _split(_own(tf, session)[0])[1] == base + 5
    assert _split(_after_the_write(tf, session))[1] == base + 5, "outside the block: as before"


@pytest.mark.parametrize("tf,session", VIEWS)
def test_a_label_is_never_newer_than_the_candles_under_it(live, monkeypatch, tf, session):
    """A write of the 5m that lands while the tail is being made may be missing in it: the label is the one from before."""
    _seed(live.sq, live.proof)
    base = 1_700_000_000_000 + 10 ** 11
    _revs(live, tf5=base + 9, tf15=base, tf30=base, tf60=base)
    real = bars_fetch._local_derived_tail

    def derived(*a, **k):
        got = real(*a, **k)
        _revs(live, tf5=base + 50)
        return got
    monkeypatch.setattr(bars_fetch, "_local_derived_tail", derived)
    got, own = _own(tf, session)
    assert own and _split(got)[1] == base + 9


@pytest.mark.parametrize("tf,session", VIEWS)
def test_a_write_of_the_asked_series_between_the_marks_and_the_tail(live, monkeypatch, tf, session):
    """The route reads the asked series' number before the tail is made. A write in between (the leader's, of an answer a
    moment ago) is in the candles this answer reads: the label names it."""
    _seed(live.sq, live.proof)
    base = 1_700_000_000_000 + 10 ** 11
    _revs(live, tf5=base, tf15=base, tf30=base, tf60=base)
    real, once = bars_fetch._own_derived_tail, []

    def tail(*a):
        if not once:
            once.append(_revs(live, **{"tf" + _source(tf, session): base + 777}))
        return real(*a)
    monkeypatch.setattr(bars_fetch, "_own_derived_tail", tail)
    got, own = _own(tf, session)
    assert once and own and _split(got)[1] == base + 777


@pytest.mark.parametrize("writes", (True, False))
def test_the_label_of_an_answer_that_waited_for_its_write(live, monkeypatch, writes):
    """The old way in the leader: labelled as the store is once the wait is over, so an answer after one with a tail of its
    own never calls itself older; and when the write came to nothing, not a millisecond newer than the stored rows."""
    _seed(live.sq, live.proof)
    first, own = _own("30", "eth")
    assert own
    monkeypatch.setattr(bars_fetch, "_own_derived_tail", lambda *a: None)
    stood_at = _rev(live.sq, "30")
    if not writes:
        monkeypatch.setattr(bars_fetch, "_local_tail_repair", lambda *a: None)
        _revs(live, tf5=stood_at + 5000, tf15=stood_at + 5000)
    got, own = _own("30", "eth", role="leader")
    assert not own and _split(got)[1] == _rev(live.sq, "30")
    assert (_split(got)[1] >= _split(first)[1]) if writes else (_split(got)[1] == stood_at)


def test_the_label_of_a_tail_given_up_goes_with_it(live):
    sq = live.sq
    sq.put_bars("SPY", "15", _rows(2026, 11, 10, 15))
    at = _rev(sq, "15")
    sq.rows_as_of("SPY", "15", at + 5)
    assert sq.read_as_of("SPY", "15") == 0, "outside a block nothing is said"
    with sq.own_tails():
        sq.rows_as_of("spy", "15", at + 5)
        assert (sq.read_as_of("SPY", "15"), sq.read_as_of("SPY", "30"), sq.read_as_of("QQQ", "15")) == (at + 5, 0, 0)
        with sq.own_tails():
            assert sq.read_as_of("SPY", "15") == 0
        assert sq.read_as_of("SPY", "15") == at + 5
        sq.no_own_tails()
        assert sq.read_as_of("SPY", "15") == 0
        sq.rows_as_of("SPY", "15")
        assert sq.read_as_of("SPY", "15") == at, "the stored series' own"
    assert sq.read_as_of("SPY", "15") == 0 and sq.newest_rev("NOPE", ("5", "15")) == 0


def test_the_contract_takes_the_newer_of_the_two_numbers(live):
    """The series' own number (a floor of the whole store included) and what this read said of its rows, whichever is newer;
    of the series the answer is read from."""
    def label(tf, session, rev):
        return bar_contract.compute("SPY", tf, session, [], meta={"rev": rev})["series_rev"]
    with bars_sqlite.own_tails():
        bars_sqlite.rows_as_of("SPY", "15", 500)
        assert (label("15", "eth", 400), label("15", "eth", 600)) == (500, 600)
        assert (label("60", "eth", 400), label("60", "rth", 400), label("30", "eth", 400)) == (500, 400, 400)
    assert label("15", "eth", 400) == 400


def test_a_tail_lives_in_its_block_and_its_thread(live):
    sq = live.sq
    sq.put_bars("SPY", "15", _rows(2026, 11, 10, 15))
    last = sq.get_last_ts("SPY", "15")
    row = (last + 900, 1.0, 2.0, 0.5, 1.5, 9)
    seen = []
    with sq.own_tails() as outer:
        sq.lay_tail("SPY", "15", [row])
        assert outer == {("SPY", "15"): [row]} and sq.get_last_ts("spy", "15") == row[0]
        assert sq.get_last_ts("SPY", "30") is None and sq.get_last_ts("QQQ", "15") is None
        t = threading.Thread(target=lambda: seen.append((sq.get_last_ts("SPY", "15"), sq.own_tails_open())))
        t.start()
        t.join()
        with sq.own_tails() as inner:
            assert sq.get_last_ts("SPY", "15") == last and not inner
        assert sq.get_last_ts("SPY", "15") == row[0]
        sq.no_own_tails()
        assert sq.get_last_ts("SPY", "15") == last and not sq.own_tails_open() and outer == {}
    assert seen == [(last, False)]
    with pytest.raises(ValueError):
        with sq.own_tails():
            sq.lay_tail("SPY", "15", [row])
            raise ValueError
    assert sq.get_last_ts("SPY", "15") == last and not sq.own_tails_open()


# ── what only the write can say, and what is no plain read, goes the old way ─────────────────────────────────────

def _forming(live, tf="60"):
    """(the 15m rows of today, the tail of `tf`) with everything written, at 10:41."""
    _seed(live.sq, live.proof, five_end=(9, 40))
    live.sq.put_bars("SPY", "5", _rows(2026, 11, 11, 5, start=(9, 40), end=(10, 40), seed=5))
    live.at(10, 41)
    _after_the_write("60", "rth")
    _after_the_write("30", "rth")


def _grow(live, *hm, v=10 ** 6):
    live.sq.put_bars("SPY", "5", [{"t": _ts(2026, 11, 11, *hm), "o": 10.0, "h": 10.4, "l": 9.6, "c": 10.2, "v": v}])


@pytest.mark.parametrize("case", ("refused", "moved", "another writer", "history", "older candle", "more shares"))
def test_what_only_the_write_can_say(live, monkeypatch, case):
    """A follower hands these over, the leader takes the old way, and both show what the store holds after the write."""
    views = VIEWS
    _forming(live)
    if case == "refused":                                                # a price no session can print
        _grow(live, 10, 35)
        monkeypatch.setattr(bars_sqlite, "_writable_bars", lambda t, tf, bars: (bars[:-1], [(bars[-1], ["why"])]))
    elif case == "moved":
        _grow(live, 10, 35)
        monkeypatch.setattr(bars_sqlite, "_grid_rows", lambda t, tf, bars, date_tf: (bars[:-1], bars[-1:]))
    elif case == "another writer":
        _grow(live, 10, 35)
        monkeypatch.setenv("ONE_WRITER_YIELD", "1")
    elif case == "history":                                              # a late print in a candle a client holds as final
        end = _ts(2026, 11, 11, 10, 45)
        for tf in ("5", "15", "30", "60"):
            live.sq.record_sealed("SPY", tf, end, _ts(2026, 11, 9, 4, 0), end)
        _grow(live, 10, 30)
    elif case == "older candle":                                         # the 15m stand at 10:15, the 1h already at 10:30
        views = (("60", "rth"), ("30", "rth"))
        live.sq._conn().execute("DELETE FROM ohlcv WHERE tf='15' AND ts>?", (_ts(2026, 11, 11, 10, 15),))
        live.sq._conn().commit()
        _grow(live, 10, 20)
    elif case == "more shares":                                          # a closed 1h with more shares than its quarters
        views = (("60", "rth"),)
        live.sq._conn().execute("DELETE FROM ohlcv WHERE tf='60' AND ts>?", (_ts(2026, 11, 11, 9, 30),))
        live.sq._conn().execute("UPDATE ohlcv SET v=v*3 WHERE tf='60' AND ts=?", (_ts(2026, 11, 11, 9, 30),))
        live.sq._conn().commit()
        _grow(live, 10, 35)
    for tf, session in views:
        store = _Copy(live.sq)
        got, own = _own(tf, session)
        assert got is None and not own and store.untouched() and not live.jobs, (tf, session)
        got, own = _own(tf, session, role="leader")
        written = _rev(live.sq, _source(tf, session))
        store.back()
        (got, label), (want, before) = _split(got), _split(_after_the_write(tf, session))
        assert not own and got == want, (tf, session)
        assert label == written >= before, "labelled as the store is after the write"
        store.back()


@pytest.mark.parametrize("tf,session", [v for v in VIEWS if v[0] != "15" and v != ("60", "eth")])
def test_a_half_hour_over_no_stored_quarters_goes_the_old_way(live, tf, session):
    """No 15m stored at all (a series fetched on its own): there is nothing to build it on."""
    _forming(live)
    live.sq._conn().execute("DELETE FROM ohlcv WHERE tf='15'")
    live.sq._conn().commit()
    _grow(live, 10, 35)
    store = _Copy(live.sq)
    assert _own(tf, session) == (None, False) and store.untouched() and not live.jobs and not live.sent
    assert not _own(tf, session, role="leader")[1]


def test_a_forming_candle_with_more_shares_than_its_quarters_stays_as_it_is(live):
    """The vendor counted more of the forming 1h than the stream. The write leaves it; a follower need not ask for that."""
    _forming(live)
    live.sq._conn().execute("UPDATE ohlcv SET v=v*3 WHERE tf='60' AND ts=?", (_ts(2026, 11, 11, 10, 30),))
    live.sq._conn().commit()
    _grow(live, 10, 35, v=200)
    assert _same_as_the_write(live, "60", "rth") and _bars(_own("60", "rth")[0])[-1]["t"] == _ts(2026, 11, 11, 10, 30)


def test_a_tail_that_cannot_be_read_is_the_write_s_business(live, monkeypatch):
    _seed(live.sq, live.proof)
    want = _split(_after_the_write("30", "eth"))[0]
    live.sq._conn().execute("DELETE FROM ohlcv WHERE ticker='SPY' AND tf<>'5' AND ts>=?", (_ts(2026, 11, 11, 9, 15),))
    live.sq._conn().commit()

    def broken(*a):
        raise bars_sqlite.sqlite3.OperationalError("disk I/O error")
    monkeypatch.setattr(bars_sqlite, "tail_as_stored", broken)
    assert _own("30", "eth") == (None, False)
    got, own = _own("30", "eth", role="leader")
    assert not own and _split(got)[0] == want


def test_a_follower_answers_a_short_series_itself_and_the_leader_fetches_its_depth(live, monkeypatch):
    """Fewer stored rows than asked: the follower answers with its own tail and asks the leader to replay the request (that
    fetches the depth). In the leader, whose own read starts that fetch from the store, it goes the old way."""
    monkeypatch.setattr(bars_fetch, "_history_complete", lambda *a: False)
    _seed(live.sq, live.proof)
    roles.set_current_request("/api/bars/SPY?tf=15&bars=400")
    store = _Copy(live.sq)
    try:
        got, own = _own("15", "eth", 400)
    finally:
        roles.set_current_request(None)
    assert own and store.untouched()
    assert _bars(got)[-1]["t"] == _ts(2026, 11, 11, 9, 30)
    assert ("BG", "/api/bars/SPY?tf=15&bars=400") in live.sent and ("KICK", "derive", ["SPY", "15"]) in live.sent
    started = []
    monkeypatch.setattr(bars_fetch, "_bg_delta_sem", type("Full", (), {"acquire": lambda s, **k: started.append(1)})())
    got, own = _own("15", "eth", 400, role="leader")
    assert started and not own and not store.untouched(), "the leader wrote the tail first, as before"
    assert _bars(got)[-1]["t"] == _ts(2026, 11, 11, 9, 30)


@pytest.mark.parametrize("since,bars", ((False, 30), (True, 30), (False, 400)))
def test_a_proof_lost_during_the_read_sends_it_the_old_way(live, monkeypatch, since, bars):
    """Laid, and then the 5m is no longer current: a repair starts at the newest STORED candle, so nothing goes on with
    the laid one, nor where the stored series is shorter than the ask and its depth is fetched."""
    _seed(live.sq, live.proof)
    if bars == 400:
        monkeypatch.setattr(bars_fetch, "_history_complete", lambda *a: False)
    real, asked = bars_fetch._needs_fresh, []

    def once(last, tf, t=None):
        asked.append(last)
        return True if len(asked) == 1 else real(last, tf, t)
    monkeypatch.setattr(bars_fetch, "_needs_fresh", once)
    since = str(_ts(2026, 11, 10, 15, 0)) if since else ""
    store, forming = _Copy(live.sq), _ts(2026, 11, 11, 9, 30)
    assert _own("15", "eth", bars, since) == (None, False) and asked == [forming] and store.untouched()
    del asked[:]
    got, own = _own("15", "eth", bars, since, role="leader")
    assert not own and _bars(got)[-1]["t"] == forming == live.sq.get_last_ts("SPY", "15"), "written first, then read"


# ── the write follows ────────────────────────────────────────────────────────────────────────────────────────────

def _route(tf, session, role):
    """The route's own step (`bars_api_main._served_here_or_by_leader`) in a process of `role`."""
    import api.bars_api_main as bam
    from api.routers import bars as rb
    bars_fetch.cache.clear()
    roles._role = role
    try:
        return bam._served_here_or_by_leader(
            "/api/bars/SPY", {"tf": tf, "session": session},
            lambda: rb.serve_bars_http("SPY", tf, 30, "", "", 0, session))
    finally:
        roles._role = "solo"


def test_the_leader_answers_while_somebody_else_writes(live):
    """The store's write lock is held for as long as you like: the answer is there, with the forming candle."""
    _seed(live.sq, live.proof)
    held, done, got = threading.Event(), threading.Event(), []

    def writer():
        with bars_sqlite._WRITE_LOCK:
            held.set()
            done.wait(30)
    t = threading.Thread(target=writer)
    t.start()
    held.wait(10)
    reader = threading.Thread(target=lambda: got.append(_route("60", "eth", "leader")))
    reader.start()
    reader.join(10)
    stuck = reader.is_alive()
    done.set()
    t.join()
    reader.join()
    assert not stuck and got[0].headers["X-Bars-Tail"] == "own"
    assert json.loads(got[0].body)["bars"][-1]["t"] == _ts(2026, 11, 11, 9, 0)
    assert [k for k, _ in live.jobs] == ["lderive_live_SPY_15"]


@pytest.mark.parametrize("tf", ("15", "30", "60"))
def test_the_leader_writes_what_a_follower_answered_with(live, tf):
    _seed(live.sq, live.proof)
    store = _Copy(live.sq)
    r = _route(tf, "rth", "follower")
    assert r.headers["X-Bars-Tail"] == "own" and "X-Bars-Served-By" not in r.headers and store.untouched()
    assert live.sent == [("KICK", "derive", ["SPY", tf])]
    _, kind, args = live.sent[0]
    roles._KICKS[kind](*args)                                            # in the leader
    key, write = live.jobs.pop()
    assert key == f"lderive_live_SPY_{tf}" and store.untouched()
    write()
    assert [b["t"] for b in json.loads(r.body)["bars"]] == [x[0] for x in bars_fetch.read_newest("SPY", tf, 30)]
    assert live.sq.get_bars("SPY", tf, 1)[0][4] == json.loads(r.body)["bars"][-1]["c"]
    assert bars_fetch._stored_verified_through("SPY", tf) == live.proof["proof"], "and its proof with it"


def test_a_kick_for_what_the_leader_cannot_derive_does_nothing(live, monkeypatch):
    _seed(live.sq, live.proof)
    monkeypatch.setattr(bars_fetch, "_live_base_proof", lambda t: live.proof["proof"])       # (NOPE's 5m is live, nothing stored)
    for t, tf in (("SPY", "5"), ("SPY", "D"), ("SPY", "x"), ("NOPE", "15")):
        bars_fetch.write_live_tail(t, tf)
    live.proof["proof"] = None
    bars_fetch.write_live_tail("SPY", "15")
    assert not live.jobs


def test_no_more_than_so_many_tails_are_written_at_once(env, monkeypatch):
    """The fifth finds no slot and starts nothing: its rows were in the answer, and the next read asks again."""
    go, running = threading.Event(), []
    monkeypatch.setattr(bars_fetch, "_local_tail_repair", lambda t, tf, last: running.append(t) or go.wait(20))
    for k in range(bars_fetch.TAIL_WRITE_SLOTS + 2):
        bars_fetch._write_tail_behind(f"T{k}", "15", 1)
    try:
        for _ in range(200):
            if len(running) == bars_fetch.TAIL_WRITE_SLOTS:
                break
            go.wait(0.02)
        assert len(running) == bars_fetch.TAIL_WRITE_SLOTS == len(bars_fetch._inflight)
    finally:
        go.set()
    for _ in range(200):
        if not bars_fetch._inflight:
            break
        threading.Event().wait(0.02)
    assert not bars_fetch._inflight
    bars_fetch._write_tail_behind("T9", "15", 1)                         # the slots are free again
    threading.Event().wait(0.1)
    assert running[-1] == "T9"


def test_the_header_is_only_on_an_answer_with_a_tail_of_its_own(live):
    _seed(live.sq, live.proof)
    assert _route("30", "rth", "leader").headers["X-Bars-Tail"] == "own"
    for _, write in live.jobs:
        write()
    for tf in ("30", "5"):
        assert "X-Bars-Tail" not in _route(tf, "rth", "leader").headers, tf


def test_the_switch_is_the_way_back(live, monkeypatch):
    """BARS_READ_OWN_TAIL=0: a follower hands the read over as before, and says for what."""
    import api.bars_api_main as bam
    _seed(live.sq, live.proof)
    monkeypatch.setattr(roles, "proxy_to_leader", lambda path, spent: (200, [("X-Bars-Serve", "sqlite")], b"{}"))
    monkeypatch.setattr(roles, "_own_tally", {})
    assert _route("60", "eth", "follower").headers.get("X-Bars-Tail") == "own" and roles._own_tally == {"answers": 1}
    monkeypatch.setattr(bam, "_READ_OWN_TAIL", False)
    for role, by in (("follower", "leader"), ("leader", None)):
        r = _route("60", "eth", role)
        assert "X-Bars-Tail" not in r.headers and r.headers.get("X-Bars-Served-By") == by
        assert r.headers.get("X-Bars-Leader-For") == ("single-flight fetch: lderive" if by else None)
    assert roles._own_tally == {"answers": 1, "to the leader: single-flight fetch: lderive": 1}


@pytest.mark.parametrize("value,on", (("", True), ("1", True), ("0", False), (" 0 ", False)))
def test_the_switch_is_read_at_the_start(value, on):
    import os
    import subprocess
    import sys
    env = {**os.environ, "BARS_READ_OWN_TAIL": value, "BARS_OWN_TAIL_CHECK": value}
    out = subprocess.run([sys.executable, "-c", "import api.bars_api_main as m, api.services.bars_api_roles as r;"
                                                "print(m._READ_OWN_TAIL, r.OWN_TAIL_CHECK)"],
                         env=env, capture_output=True, text=True, timeout=120)
    assert out.stdout.split()[-2:] == [str(on)] * 2, out.stderr[-500:]


@pytest.mark.parametrize("read,look", ((True, True), (True, False), (False, True)))
def test_the_start_says_the_name_and_the_value_of_both_switches(monkeypatch, caplog, read, look):
    import asyncio
    import api.bars_api_main as bam
    from api.services import bars_boot_warm, bars_cpu_pin, trade_conditions
    monkeypatch.setattr(bam, "_tune_interpreter", lambda: None)
    monkeypatch.setattr(bam, "_watch_collections", lambda role: None, raising=False)      # (#6915: the test process keeps its own collections)
    monkeypatch.setattr(trade_conditions, "start_background_load", lambda: None)
    monkeypatch.setattr(bars_cpu_pin, "claim_serving", lambda *a, **k: None)
    monkeypatch.setattr(bars_cpu_pin, "settle_role", lambda role: None)
    monkeypatch.setattr(roles, "elect", lambda *a, **k: "follower")
    monkeypatch.setattr(roles, "start_follower_services", lambda *a: None)
    monkeypatch.setattr(bars_boot_warm, "start", lambda *a, **k: None)
    monkeypatch.setattr(bam, "_READ_OWN_TAIL", read)
    monkeypatch.setattr(roles, "OWN_TAIL_CHECK", look)

    async def start():
        async with bam._lifespan(None):
            pass
    with caplog.at_level("INFO"):
        asyncio.run(start())
    line = [r.getMessage() for r in caplog.records if "BARS_READ_OWN_TAIL" in r.getMessage()]
    assert len(line) == 1 and line[0].startswith("[bars-api] follower: ")
    assert f"BARS_READ_OWN_TAIL={int(read)} " in line[0] and f"BARS_OWN_TAIL_CHECK={int(look)} " in line[0]


# ── the look behind the answer ───────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def looks(live, monkeypatch):
    """The look's own clock, and no thread of its own."""
    monkeypatch.setattr(roles, "OWN_TAIL_CHECK", True)
    monkeypatch.setattr(roles, "_own_thread", threading.current_thread())
    monkeypatch.setattr(roles, "_own_looks", [])
    monkeypatch.setattr(roles, "_own_tally", {})
    monkeypatch.setattr(roles, "_own_now", lambda: live.clock.instant.timestamp())

    def line(after):
        roles._own_tail_turn(live.clock.instant.timestamp() + after)
        text = roles._own_tail_line()
        return text and json.loads(text.removeprefix("[own-tail] "))
    return line


def _written(live):
    for _, write in live.jobs[-1:]:
        write()


def test_the_look_finds_the_same_candles_once_they_are_written(live, looks):
    _seed(live.sq, live.proof)
    live.at(9, 47)
    live.sq.put_bars("SPY", "5", _rows(2026, 11, 11, 5, end=(9, 50), seed=2))
    _route("15", "eth", "leader")
    assert looks(5) == {"answers": 1}, "not yet"
    _written(live)
    assert looks(6) == {"closed same": 23, "newest same": 1}, "4:00 to 9:30, and the forming 9:45"
    assert looks(600) is None


def test_a_late_write_is_looked_at_again_and_a_different_candle_is_named(live, looks):
    _seed(live.sq, live.proof)
    live.at(9, 58)
    live.sq.put_bars("SPY", "5", _rows(2026, 11, 11, 5, end=(10, 0), seed=2))
    _route("15", "eth", "leader")
    first = looks(6)
    assert first["answers"] == 1 and "closed differ" not in first and "closed missing" not in first, "written late, perhaps"
    _written(live)
    c = live.sq._conn()
    c.execute("UPDATE ohlcv SET c=c+0.01 WHERE ticker='SPY' AND tf='15' AND ts=?", (_ts(2026, 11, 11, 9, 15),))
    c.execute("DELETE FROM ohlcv WHERE ticker='SPY' AND tf='15' AND ts=?", (_ts(2026, 11, 11, 9, 30),))
    c.commit()
    assert looks(50) is None, "not before its time"
    got = looks(60)
    cases = {(x[0], x[1], x[2][0]): (x[2], x[3]) for x in got.pop("cases")}
    assert got == {"closed same": 21, "closed differ": 1, "closed missing": 1}
    here, there = cases[("SPY", "15", _ts(2026, 11, 11, 9, 15))]
    assert here[1:4] == there[1:4] and round(there[4] - here[4], 4) == 0.01
    assert cases[("SPY", "15", _ts(2026, 11, 11, 9, 30))][1] == []


def test_the_line_counts_what_went_to_the_leader_and_names_only_a_few(live, looks, caplog):
    for what in ("provider fetch", "single-flight fetch", "provider fetch"):
        roles.note_handed_over(what)
    row = (_ts(2026, 11, 10, 10, 0), 1.0, 1.0, 1.0, 1.0, 1)
    for k in range(9):
        roles._look_at_own_tail((f"T{k}", "15"), [row], live.clock.instant.timestamp(), True)
    with caplog.at_level("INFO"):
        got = looks(0)
    assert got["to the leader: provider fetch"] == 2 and got["to the leader: single-flight fetch"] == 1
    assert got["closed missing"] == 9 and len(got["cases"]) == roles.OWN_TAIL_CASES
    assert [r.levelname for r in caplog.records if "[own-tail]" in r.getMessage()] == ["WARNING"]


def test_so_many_looks_a_second_and_the_rest_is_counted(live, looks, monkeypatch):
    """A busy minute does not get twice the reads. A second look goes first, and waits for its turn: something differed."""
    seen = []
    monkeypatch.setattr(roles, "_look_at_own_tail", lambda series, rows, answered, again: seen.append((*series, again)) or [])
    row, now = (_ts(2026, 11, 10, 10, 0), 1.0, 1.0, 1.0, 1.0, 1), live.clock.instant.timestamp()
    for k in range(5):
        roles.note_own_tail({(f"T{k}", "15"): [row]})
    assert looks(6) == {"answers": 5, "not looked at": 3}
    assert seen == [("T0", "15", False), ("T1", "15", False)] and not roles._own_looks
    del seen[:]
    store = roles._own_store()
    roles._own_note([(now, ("NEW", "15"), [row], now, False, store)]
                    + [(now, (f"D{k}", "15"), [row], now, True, store) for k in range(3)])
    assert looks(0) == {"not looked at": 1}
    assert looks(0) is None and looks(0) is None
    assert seen == [("D0", "15", True), ("D1", "15", True), ("D2", "15", True)]
    monkeypatch.setattr(roles, "OWN_TAIL_WAITING", 1)
    for k in range(3):
        roles.note_own_tail({(f"W{k}", "15"): [row], (f"W{k}", "60"): [row]})
    assert len(roles._own_looks) == 2 and looks(0) == {"answers": 3, "not looked at": 4}


def test_a_candle_that_closed_a_moment_ago_may_still_change(live, looks):
    """Its last trades arrive for a while after the bell: a store that holds more of it by the time of the look is no
    difference. One that closed longer ago is looked at again."""
    _forming(live)
    row = live.sq.get_bars("SPY", "15", 3)[0]                             # 10:00, over at 10:15
    fewer = (*row[:5], row[5] - 1)
    live.at(10, 16, 29)                                                   # 89 seconds later
    roles.note_own_tail({("SPY", "15"): [fewer]})
    assert looks(6) == {"answers": 1, "newest moved on": 1} and looks(600) is None
    live.at(10, 16, 31)
    roles.note_own_tail({("SPY", "15"): [fewer]})
    assert looks(6) == {"answers": 1} and looks(51)["closed differ"] == 1


def test_a_store_being_replaced_is_not_looked_at(live, looks, monkeypatch):
    def swap(*a, **k):
        raise roles.LeaderOnly("store swap in progress")
    monkeypatch.setattr(roles, "follower_read_scope", swap)
    roles.note_own_tail({("SPY", "15"): [(1, 1.0, 1.0, 1.0, 1.0, 1)]})
    assert looks(6) == {"answers": 1} and looks(600) is None


def test_a_store_replaced_since_the_answer_is_not_looked_at(live, looks, monkeypatch):
    """Not at the first look, and not at the second one. (Nor does a look meet the store of the test after its own.)"""
    _forming(live)
    row = live.sq.get_bars("SPY", "15", 5)[0]
    other, read, real = (*row[:5], row[5] - 1), [], live.sq.get_bars_since
    monkeypatch.setattr(live.sq, "get_bars_since", lambda *a, **k: read.append(a) or real(*a, **k))
    roles.note_own_tail({("SPY", "15"): [other]})
    live.sq.bump_db_epoch()
    assert looks(6) == {"answers": 1, "not looked at": 1} and not read
    roles.note_own_tail({("SPY", "15"): [other]})
    assert looks(6) == {"answers": 1} and len(read) == 1 and len(roles._own_looks) == 1, "it differs: once more later"
    monkeypatch.setattr(live.sq, "_DB_PATH", live.sq._DB_PATH + ".other")
    assert looks(51) == {"not looked at": 1} and len(read) == 1 and not roles._own_looks


def test_the_look_can_be_switched_off(live, looks, monkeypatch):
    monkeypatch.setattr(roles, "OWN_TAIL_CHECK", False)
    roles.note_own_tail({("SPY", "15"): [(1, 1.0, 1.0, 1.0, 1.0, 1)]})
    roles.note_handed_over("x")
    assert looks(600) is None


OWN_THREAD = "bars-api-own-tail"


@pytest.fixture
def by_itself(live, monkeypatch):
    """The look on its own thread, due at once and with a line at every turn. One that an earlier test started finds nothing
    waiting at its next turn, and is gone before this test begins."""
    for name, value in (("OWN_TAIL_CHECK", True), ("_own_thread", None), ("_own_looks", []), ("_own_tally", {}),
                        ("OWN_TAIL_LOOK_S", 0.0), ("OWN_TAIL_LINE_S", 0.0)):
        monkeypatch.setattr(roles, name, value)
    for t in threading.enumerate():
        if t.name == OWN_THREAD:
            t.join(10)
            assert not t.is_alive(), "nothing waits, and it is still there"
    _seed(live.sq, live.proof)
    return live.sq.get_bars("SPY", "15", 5)[0]


def test_a_clock_another_test_puts_in_never_reaches_the_look(by_itself, monkeypatch, caplog):
    """(2026-12-30, a run of twenty changes: the test of the pre-open pass puts its own in time.sleep, and the thread an
    earlier test had started took its Stop and moved its clock.) And it is gone after its last line."""
    met, sleep, now = [], time.sleep, time.time

    def ours():
        return threading.current_thread().name == OWN_THREAD

    def theirs(seconds):
        if not ours():
            return sleep(seconds)
        met.append(seconds)
        raise RuntimeError("another test's clock")
    with caplog.at_level("INFO"), monkeypatch.context() as clock:
        clock.setattr(time, "sleep", theirs)
        clock.setattr(time, "time", lambda: 0.0 if ours() else now())
        roles.note_own_tail({("SPY", "15"): [by_itself]})
        t = roles._own_thread
        assert t.name == OWN_THREAD
        t.join(15)
    assert met == [] and not t.is_alive(), "on that clock it waits for a time that never comes"
    assert roles._own_thread is None
    said = [r.getMessage() for r in caplog.records if "[own-tail]" in r.getMessage()]
    assert said == ['[own-tail] {"answers": 1, "closed same": 1}']


def test_the_thread_ends_when_nothing_waits_and_the_next_answer_starts_another(by_itself, monkeypatch):
    now, go, paused, lines, line = [1.8e9], threading.Semaphore(0), threading.Semaphore(0), [], roles._own_tail_line

    class Pause:
        @staticmethod
        def wait(_s):
            paused.release()
            assert go.acquire(timeout=30)

    def turn(t, after=0):
        assert paused.acquire(timeout=15)
        now[0] += after
        go.release()
        while t.is_alive() and not paused.acquire(timeout=0.02):
            pass
        if t.is_alive():
            paused.release()
        return t.is_alive()
    monkeypatch.setattr(roles, "_own_now", lambda: now[0])
    monkeypatch.setattr(roles, "_own_pause", Pause)
    monkeypatch.setattr(roles, "OWN_TAIL_LINE_S", 60.0)
    monkeypatch.setattr(roles, "_own_tail_line", lambda: lines.append(line()))
    roles.note_own_tail({("SPY", "15"): [(*by_itself[:5], by_itself[5] + 1)]})
    t = roles._own_thread
    assert turn(t, 50) and len(roles._own_looks) == 1 and lines == [], "the store holds another candle: once more, in 45 s"
    assert turn(t, 11) and lines == ['[own-tail] {"answers": 1}'], "the minute's line, and the second look still waits"
    assert turn(t, 35) and not roles._own_looks and len(lines) == 1, "looked at again, and what it found is not said yet"
    assert not turn(t, 26) and '"closed differ": 1' in lines[1] and roles._own_thread is None
    monkeypatch.setattr(roles, "_own_thread", t)                          # (or one that died)
    roles.note_handed_over("x")
    again = roles._own_thread
    assert again is not t and again.is_alive() and not turn(again, 61) and lines[2] == '[own-tail] {"to the leader: x": 1}'


def test_the_look_runs_by_itself(by_itself, monkeypatch):
    """Its thread starts with the first such answer, and one failing turn does not end it."""
    lines, turns, seen = [], [], threading.Event()
    real = roles._own_tail_turn

    def turn(now):
        turns.append(now)
        if len(turns) == 1:
            raise OSError("once")
        real(now)
    monkeypatch.setattr(roles, "_own_tail_turn", turn)
    monkeypatch.setattr(roles, "_own_tail_line", lambda: lines.append(dict(roles._own_tally)) or (
        seen.set() if "closed missing" in roles._own_tally or "closed same" in roles._own_tally else None))
    roles.note_own_tail({("SPY", "15"): [by_itself]})
    assert seen.wait(15) and lines[-1]["closed same"] == 1
