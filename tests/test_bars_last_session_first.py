"""A page is never handed a copy that lacks the WHOLE last session before the provider was asked: in the evening as by day.

⛔ MEASURED ON PRODUCTION, Thursday 2026-12-31, 21:15 ET: of 30 thin names 5 answered the all-hours 1h chart with Wednesday's
candles as the newest ones (`sqlite`, `tail_status: unverified`), one of them in four answers over 2.5 minutes. By day, and from
04:00 ET on, such a copy is repaired before the answer (`_is_cold_stale_intraday`). After 20:00 ET `_needs_fresh` ended in
`return age > 30 * 3600`: a copy whose last candle is from Wednesday 16:00 counted as fresh until Thursday 22:00.

Rails (the whole route over a real small store, a fixed clock, a provider that counts what it is asked):
  R1  every intraday chart, both sessions: the first answer has Thursday; one ask; the next answer asks nobody
  R2  a chart prepared ahead (`warm=1`) and a page's "what is new since" the same
  R3  twelve people at once: one ask, and every one of them gets Thursday
  R4  the provider fails: twelve people at once ask once, then nobody for 120 s, then once more; another timeframe is its own
  R5  a name that did not trade on Thursday: asked once, `verified`, and never again that evening
  R6  an ask that outlives a request's wait is not repeated by those who come after it, and its rows still land
  C1  CONTROL: an in-process caller (sweeps, prewarms) keeps the 30 h gate
  C2  CONTROL: a copy that holds Thursday's session is not asked for by this rule
  C3  the switch (BARS_SESSION_COMPLETENESS=0) brings the old answer back
  C4  a follower process hands the request to the leader, it asks nobody itself
  C5  the notes are bounded
"""
from __future__ import annotations

import json
import re
import threading
import time as _real_time
import types
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.routers import bars as route
from api.services import bar_contract
from api.services import bars_api_roles as roles
from api.services import bars_fetch as bf
from api.services import bars_sqlite as bs

ET = ZoneInfo("America/New_York")
WED, THU = (2026, 12, 30), (2026, 12, 31)


def et(day, h, mi=0) -> int:
    return int(datetime(*day, h, mi, tzinfo=ET).timestamp())


EVENING, CLOSED = et(THU, 21, 15), et(THU, 20)


def rows(day, minutes):
    """A regular session's candles: 10 dollars on Wednesday, 12 on Thursday."""
    p = 10.0 if day == WED else 12.0
    return [{"t": t, "o": p, "h": p, "l": p, "c": p, "v": 100}
            for t in range(et(day, 9, 30), et(day, 16), minutes * 60)]


class Provider:
    """Answers Wednesday and Thursday; counts its asks; can be held, can fail, can know nothing of Thursday."""

    def __init__(self):
        self.asked, self.fails, self.days = [], False, (WED, THU)
        self.entered, self.gate = threading.Event(), threading.Event()
        self.gate.set()

    def __call__(self, client, url):
        minutes = int(re.search(r"/range/(\d+)/minute/", url)[1])
        self.asked.append(minutes)
        self.entered.set()
        assert self.gate.wait(20)
        if self.fails:
            raise RuntimeError("the provider does not answer")
        return [{**b, "t": b["t"] * 1000} for day in self.days for b in rows(day, minutes)]


@pytest.fixture
def evening(tmp_path, monkeypatch):
    """Thursday, 21:15 ET: THIN is stored through Wednesday's close in every intraday timeframe."""
    now = {"t": float(EVENING)}
    for mod, name in ((bf, "_time"), (bs, "time"), (bar_contract, "_time")):
        fake = types.SimpleNamespace(**{k: getattr(_real_time, k) for k in dir(_real_time) if not k.startswith("__")})
        fake.time = lambda: now["t"]
        monkeypatch.setattr(mod, name, fake)

    class _DT(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromtimestamp(now["t"], tz)

        @classmethod
        def utcnow(cls):
            return datetime.utcfromtimestamp(now["t"])
    monkeypatch.setattr(bf, "datetime", _DT)
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    for name in ("_ext_completeness_attempt", "_completeness_attempt", "_tail_verified", "_inflight"):
        monkeypatch.setattr(bf, name, {})
    monkeypatch.setattr(bf, "_tail_asks", {}, raising=False)
    monkeypatch.setattr(bf, "_history_complete", lambda *a: True)               # the depth is not the question here
    monkeypatch.setattr(bf, "market_published_through", lambda now=None: CLOSED)
    monkeypatch.setattr(bf, "_get_client", lambda: types.SimpleNamespace(_api_key="FAKE"))
    for name in ("BARS_LIVE_COVERAGE_ENABLED", "BARS_INTRADAY_ASYNC_HEAL", "BARS_SINCE_ASYNC_HEAL", "BARS_SESSION_COMPLETENESS"):
        monkeypatch.delenv(name, raising=False)
    provider = Provider()
    monkeypatch.setattr(bf, "_paginate_massive_aggs", provider)
    bs.bump_db_epoch()
    bs.init_db()
    bs.reset_meta_state_for_tests()
    bf.cache.clear()
    for tf in ("1", "5", "15", "30"):
        bs.put_bars("THIN", tf, rows(WED, int(tf)), date_tf=False)
    bs.put_bars("THIN", "60", rows(WED, 60), date_tf=False)
    yield types.SimpleNamespace(now=now, provider=provider)
    provider.gate.set()
    bf.set_request_interactive(False)
    bf.end_request_budget()
    bf.cache.clear()
    bs.reset_meta_state_for_tests()
    bs.bump_db_epoch()


def ask(tf="15", session="eth", warm=0, since="", keep=False):
    """One HTTP answer, past the memory copy: (the day of its newest candle, tail_status, Retry-After, its candles)."""
    if not keep:
        bf.cache.clear()
    r = route.serve_bars_http("THIN", tf, 20, since, "", warm, session)
    got = json.loads(r.body)
    newest = datetime.fromtimestamp(got["bars"][-1]["t"], ET) if got["bars"] else None
    day = newest and (newest.year, newest.month, newest.day)
    return day, got["tail_status"], r.headers.get("Retry-After"), got["bars"]


PROVEN = ("current", "verified")


@pytest.mark.parametrize("tf,session", [("1", "eth"), ("5", "eth"), ("15", "eth"), ("30", "eth"), ("60", "eth"),
                                        ("1", "rth"), ("5", "rth"), ("15", "rth"), ("30", "rth"), ("60", "rth")])
def test_R1_PROD_the_first_answer_has_the_last_session(evening, tf, session):
    day, status, retry, bars = ask(tf, session)
    assert (day, status in PROVEN, retry) == (THU, True, None)
    assert {b["c"] for b in bars if b["t"] > et(THU, 0)} == {12.0}
    assert len(evening.provider.asked) == 1
    evening.now["t"] += 900
    again = ask(tf, session)
    assert again[0] == THU and again[1] in PROVEN and len(evening.provider.asked) == 1


def test_R2_a_prepared_chart_and_an_ask_for_what_is_new(evening):
    assert ask("15", warm=1)[:3] == (THU, "verified", None) and evening.provider.asked == [15]
    day, status, _, bars = ask("5", since=str(et(WED, 15, 55)))
    assert (day, status) == (THU, "verified") and bars[0]["t"] == et(THU, 9, 30)
    assert evening.provider.asked == [15, 5]


def _at_once(evening, n=12, tf="15"):
    """`n` people open one chart while the first one's ask is still at the provider."""
    got, lock = [], threading.Lock()
    evening.provider.entered.clear()
    evening.provider.gate.clear()
    bf.cache.clear()

    def one():
        a = ask(tf, keep=True)
        with lock:
            got.append(a[:3])
    people = [threading.Thread(target=one) for _ in range(n)]
    people[0].start()
    assert evening.provider.entered.wait(10)
    for p in people[1:]:
        p.start()
    _real_time.sleep(0.5)                                   # they stand where the first one stands
    evening.provider.gate.set()
    for p in people:
        p.join(20)
    assert len(got) == n
    return got


def test_R3_twelve_people_at_once_share_one_ask(evening):
    assert set(_at_once(evening)) == {(THU, "verified", None)}
    assert evening.provider.asked == [15]


def test_R4_a_provider_that_fails_is_asked_once_in_two_minutes(evening):
    evening.provider.fails = True
    got = _at_once(evening)
    assert {(day, status) for day, status, _ in got} == {(WED, "unverified")} and all(retry for *_, retry in got)
    assert evening.provider.asked == [15]
    for later in (0, 1, 60, 118):
        evening.now["t"] = EVENING + later
        assert ask("15")[:2] == (WED, "unverified") and evening.provider.asked == [15], later
    assert ask("5")[:2] == (WED, "unverified") and evening.provider.asked == [15, 5]        # its own ask, its own pause
    evening.provider.fails = False
    evening.now["t"] = EVENING + 121
    assert ask("15")[:3] == (THU, "verified", None) and evening.provider.asked == [15, 5, 15]


def test_R5_a_name_that_did_not_trade_is_asked_once(evening):
    evening.provider.days = (WED,)
    for later in (0, 30, 121, 600, 1800):
        evening.now["t"] = EVENING + later
        assert ask("15")[:3] == (WED, "verified", None) and evening.provider.asked == [15], later


def test_R6_an_ask_that_outlives_the_wait_is_not_repeated(evening, monkeypatch):
    monkeypatch.setattr(bf, "_REQUEST_DEADLINE_SECONDS", 0.05)
    evening.provider.gate.clear()
    assert ask("15")[:2] == (WED, "unverified") and evening.provider.entered.wait(10) and evening.provider.asked == [15]
    for later in (3, 20, 100):
        evening.now["t"] = EVENING + later
        assert ask("15")[:2] == (WED, "unverified") and evening.provider.asked == [15], later
    evening.provider.gate.set()
    for _ in range(200):
        if ask("15")[0] == THU:
            break
        _real_time.sleep(0.05)
    assert ask("15")[:3] == (THU, "verified", None) and evening.provider.asked == [15]


@pytest.mark.parametrize("hour,minute", [(20, 0), (21, 15), (21, 44), (23, 59)])
def test_C1_CONTROL_an_in_process_caller_keeps_the_gate(evening, hour, minute):
    evening.now["t"] = float(et(THU, hour, minute))
    for last in (et(WED, 15, 45), et(WED, 19, 45)):
        assert bf._needs_fresh(last, "15", "THIN") is (evening.now["t"] - last > 30 * 3600)
        assert bf._needs_fresh(last, "15") is (evening.now["t"] - last > 30 * 3600)
        bf.start_request_budget()
        try:
            assert bf._needs_fresh(last, "15", "THIN") is True
            assert bf._needs_fresh(last, "15") is (evening.now["t"] - last > 30 * 3600)     # a caller that names no stock
        finally:
            bf.end_request_budget()


def test_C2_CONTROL_a_copy_with_the_last_session_is_not_asked_for(evening):
    bs.put_bars("THIN", "15", rows(THU, 15), date_tf=False)
    assert ask("15", warm=1)[0] == THU and evening.provider.asked == []


def test_C3_the_switch_brings_the_old_answer_back(evening, monkeypatch):
    monkeypatch.setenv("BARS_SESSION_COMPLETENESS", "0")
    day, status, retry, _ = ask("15")
    assert (day, status) == (WED, "unverified") and retry and evening.provider.asked == []


def test_C4_a_follower_hands_the_request_over(evening, monkeypatch):
    monkeypatch.setattr(bf, "_inflight", roles.LeaderOnlyDict(what="single-flight fetch"))
    monkeypatch.setattr(roles, "_role", "follower")
    with pytest.raises(roles.LeaderOnly):
        ask("15")
    assert evening.provider.asked == []


def test_C5_the_notes_are_bounded(evening, monkeypatch):
    monkeypatch.setattr(bf, "_COMPLETENESS_MAX_KEYS", 10)
    for i in range(40):
        bf._heal_intraday_tail(f"N{i}", "5", et(WED, 15, 55), tail_only=True)
    assert 0 < len(bf._tail_asks) <= 10 and all(running == 0 for _, running in bf._tail_asks.values())
