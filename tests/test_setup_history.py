"""SETH, the held half and the routes (`api/services/setup_history.py`, `api/routers/setup_history.py`):
the weekly build (one stock's bars at a time, inside the quiet span, held in memory and on disk), the
one-stock read, and the two paid routes.

Every bar, symbol and episode here is INVENTED; no test reads a real store or calls a vendor.
"""
from __future__ import annotations

import gc
import inspect
import pathlib
import random
import weakref
from datetime import date, datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.routers import setup_history as route
from api.services import setup_history as S
from api.services import setup_history_calc as C
from api.services.market_intel import price_reads

ROOT = pathlib.Path(__file__).resolve().parents[1]
FREE_USER = {"id": "seh-free", "email": "free@example.test", "role": "member", "plan": "free"}
PAID_USER = {"id": "seh-paid", "email": "paid@example.test", "role": "member", "plan": "pro"}

def _et(y, m, d, hh=12, mm=0):
    from api.services.market_history import ET as _ET
    return datetime(y, m, d, hh, mm, tzinfo=_ET)


SATURDAY = _et(2031, 6, 7, 10)          # a Saturday: quiet all day
TUESDAY_NOON = _et(2031, 6, 10, 12)     # a weekday in the busy span
TUESDAY_NIGHT = _et(2031, 6, 10, 21)    # a weekday evening in the quiet span


def _weekdays(n, start=date(2029, 1, 1)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


DAYS = _weekdays(900)
KEY = DAYS[-1]


def _rows(seed, n=900):
    """`price_reads.daily_bars` rows `(day, open, high, low, close, volume)`, invented."""
    rng = random.Random(seed)
    out, c = [], 30.0
    for i, d in enumerate(DAYS[-n:]):
        g = rng.gauss(0, 0.006) + (rng.choice((-1, 1)) * 0.06 if i % 17 == 16 else 0.0)
        o = c * (1 + g)
        cl = max(o * (1 + rng.gauss(0.0006, 0.02)), 0.5)
        out.append((d, round(o, 4), round(max(o, cl) * 1.01, 4), round(min(o, cl) * 0.99, 4), round(cl, 4),
                    float(rng.randint(5, 60) * 1000)))
        c = cl
    return out


def _market(status="ok"):
    if status != "ok":
        return {"status": status}
    eps = [{"peak": {"date": DAYS[600], "close": 100.0}, "trough": {"date": DAYS[640], "close": 85.0}},
           {"peak": {"date": DAYS[300], "close": 90.0}, "trough": {"date": DAYS[360], "close": 70.0}}]
    return {"status": "ok", "built_at": "2031-06-06T00:20:00+00:00", "definition": {"text": "Invented definition."},
            "indexes": {"SPX": {"state": "ok", "first": DAYS[0], "last": KEY, "episodes": eps}}}


SYMS = ["QZSA", "QZSB", "QZSC"]


@pytest.fixture(autouse=True)
def _fresh(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr("api.index_bars._refresh", lambda sym, tf: [])        # never a vendor from a test
    S.reset_for_tests()
    monkeypatch.setattr(S, "_universe", lambda: list(SYMS))
    monkeypatch.setattr(S, "_market", lambda wait_s: _market())
    monkeypatch.setattr(S, "evening_key", lambda now: KEY)
    monkeypatch.setattr(S, "now_et", lambda: SATURDAY)
    monkeypatch.setattr(S, "HISTORY_YEARS", 2)
    yield
    S._STUDY.drain(10)
    S._STOCK.drain(10)
    S.reset_for_tests()


def _reader(seen=None):
    def read(sym, max_bars=None):
        if seen is not None:
            seen.append((sym, max_bars))
        if sym.endswith("X"):
            return {"status": "unavailable", "reason": "no_price_history", "symbol": sym}
        rows = _rows(SYMS.index(sym) + 1 if sym in SYMS else 9)
        return {"status": "ok", "symbol": sym, "bars": rows[-max_bars:] if max_bars else rows}
    return read


# ── the clock ──────────────────────────────────────────────────────────────────────────────────

def test_the_week_starts_on_saturday_new_york_time():
    assert S.week_key(_et(2031, 6, 7, 0, 1)) == "2031-06-07"     # Saturday
    assert S.week_key(_et(2031, 6, 8, 23)) == "2031-06-07"       # Sunday
    assert S.week_key(_et(2031, 6, 13, 21)) == "2031-06-07"      # the Friday after
    assert S.week_key(_et(2031, 6, 6, 23, 59)) == "2031-05-31"   # the Friday before


def test_the_window_and_the_bounded_read_cover_the_years_and_the_longest_warm_up():
    assert S.window_start("2031-06-06", 10) == "2021-06-06"
    assert S.read_sessions(10) == 10 * 262 + max(s.warmup for s in C.LIBRARY) + 20


# ── the build ──────────────────────────────────────────────────────────────────────────────────

def test_the_build_reads_every_stock_once_through_the_bounded_read_and_says_what_it_rests_on(monkeypatch):
    seen = []
    monkeypatch.setattr(S, "_read_bars", _reader(seen))
    pauses = []
    ans, note = S.build_study(symbols=SYMS + ["QZSX"], pause=pauses.append)
    assert [s for s, _m in seen] == SYMS + ["QZSX"]
    assert {m for _s, m in seen} == {S.read_sessions()}
    assert pauses == [S.YIELD_S] * 4                              # one sleep per stock, quiet span
    assert ans["status"] == "ok" and ans["built_for"] == "2031-06-07" and ans["session"] == KEY
    assert ans["universe"]["caveat"] == C.bt._SURVIVORSHIP and ans["universe"]["survivorship_bias"] is True
    assert ans["universe"]["symbols_read"] == 3 and ans["universe"]["symbols_not_held"] == 1
    assert ans["method"]["phase"] == S.HINDSIGHT and "hindsight" in ans["phases"]["hindsight"]
    assert ans["method"]["one_signal_per_run"] == S.ONE_PER_RUN and ans["method"]["fill"] == "next_bar_open"
    assert ans["window"]["from"] == S.window_start(KEY) and ans["window"]["years"] == 2
    assert [s["id"] for s in ans["setups"]] == [s.id for s in C.LIBRARY]
    for s in ans["setups"]:
        assert [g["phase"] for g in s["groups"]] == list(C.GROUPS)
        for g in s["groups"]:
            for h in ("5", "20", "60"):
                assert isinstance(g["horizons"][h]["n"], int)     # every number says what it rests on
    assert ans["dropped"] and all(d["why"] for d in ans["dropped"])
    assert "symbols=4" in note


def test_the_build_never_holds_two_stocks_bars_at_once(monkeypatch):
    """⛔ THE MEMORY RULE (the live web process sits near 2.8 GB): a stock's bars, as read and as handed
    to the evaluator, are let go before the next stock is read."""
    alive = []

    class Rows(list):
        pass

    class Bars(list):
        pass

    read = _reader()

    def tracked_read(sym, max_bars=None):
        gc.collect()
        still = [r for r in alive if r() is not None]
        assert not still, f"{len(still)} earlier stock(s) still held when {sym} was read"
        got = read(sym, max_bars)
        if got.get("bars"):
            got["bars"] = Rows(got["bars"])
            alive.append(weakref.ref(got["bars"]))
        return got

    real_dicts = S.bar_dicts

    def tracked_dicts(rows, key):
        out = Bars(real_dicts(rows, key))
        alive.append(weakref.ref(out))
        return out

    monkeypatch.setattr(S, "_read_bars", tracked_read)
    monkeypatch.setattr(S, "bar_dicts", tracked_dicts)
    ans, _note = S.build_study(symbols=SYMS * 3, pause=lambda s: None)
    assert ans["universe"]["symbols_read"] == 9
    assert len(alive) == 18                                     # both shapes were tracked for every stock


class _Killed(BaseException):
    """The process ending: nothing in the build may catch it."""


def _plain(ans):
    return {k: v for k, v in ans.items() if k not in ("built_at", "build")}


def _stop_after(monkeypatch, n):
    """A build that writes where it stands after every stock and is ended after the `n`th."""
    monkeypatch.setattr(S, "CHECKPOINT_S", 0.0)
    left = [n]

    def pause(_s):
        if left[0] == 0:
            raise _Killed()
        left[0] -= 1
    with pytest.raises(_Killed):
        S.build_study(symbols=SYMS, pause=pause)


def test_a_build_a_restart_ended_goes_on_and_gives_the_answer_an_unbroken_one_gives(monkeypatch, tmp_path):
    monkeypatch.setattr(S, "_read_bars", _reader())
    whole, _ = S.build_study(symbols=SYMS, pause=lambda s: None)
    assert whole["build"]["restarts"] == 0 and S.unfinished() is None
    _stop_after(monkeypatch, 2)
    assert S.unfinished() == pytest.approx(2 / 3)
    seen = []
    monkeypatch.setattr(S, "_read_bars", _reader(seen))
    # what the world looks like after the restart does not matter: the build keeps the one it began with
    monkeypatch.setattr(S, "evening_key", lambda now: DAYS[-5])
    monkeypatch.setattr(S, "_market", lambda wait_s: pytest.fail("asked for the declines again"))
    ans, note = S.build_study(symbols=["OTHER"], pause=lambda s: None)
    assert [s for s, _n in seen] == SYMS[2:]
    assert _plain(ans) == _plain(whole)
    assert ans["build"]["signals_stored"] == whole["build"]["signals_stored"] > 0
    assert ans["build"]["restarts"] == 1 and "restarts=1" in note
    assert S.unfinished() is None and not (tmp_path / "setup_history" / S.PARTIAL[1]).exists()


def test_a_checkpoint_of_another_week_library_or_engine_or_a_torn_one_is_not_used(monkeypatch, tmp_path):
    monkeypatch.setattr(S, "_read_bars", _reader())
    _stop_after(monkeypatch, 2)
    path = tmp_path / "setup_history" / S.PARTIAL[1]
    good = path.read_bytes()
    assert S.unfinished(SATURDAY + timedelta(days=7)) is None
    for name in ("library_version", "_engine"):
        with monkeypatch.context() as m:
            m.setattr(S, name, lambda: "another")
            assert S.unfinished() is None and S._load_partial(S.week_key(SATURDAY)) is None
    for bad in (good[:-9], good + b"x", b"{torn", b""):
        path.write_bytes(bad)
        assert S._load_partial(S.week_key(SATURDAY)) is None
    seen = []
    monkeypatch.setattr(S, "_read_bars", _reader(seen))
    S.build_study(symbols=SYMS, pause=lambda s: None)
    assert [s for s, _n in seen] == SYMS                          # begun again from the first stock


def test_a_build_that_has_read_less_never_overwrites_one_that_has_read_more(monkeypatch, tmp_path):
    monkeypatch.setattr(S, "_read_bars", _reader())
    _stop_after(monkeypatch, 2)
    head, study = S._load_partial(S.week_key(SATURDAY))
    S._save_partial({**head, "done": 1}, study)
    assert S.unfinished() == pytest.approx(2 / 3)


def test_a_checkpoint_that_cannot_be_written_never_stops_the_build(monkeypatch):
    monkeypatch.setattr(S, "_read_bars", _reader())
    monkeypatch.setattr(S, "CHECKPOINT_S", 0.0)
    monkeypatch.setattr(S.os, "replace", lambda *a: (_ for _ in ()).throw(OSError("full")))
    ans, _ = S.build_study(symbols=SYMS, pause=lambda s: None)
    assert ans["status"] == "ok" and S.unfinished() is None


def test_with_no_index_declines_held_the_build_stops_and_says_so(monkeypatch):
    monkeypatch.setattr(S, "_read_bars", _reader())
    monkeypatch.setattr(S, "_market", lambda wait_s: _market("computing"))
    with pytest.raises(S.held_build.Stop) as stop:
        S.build_study(symbols=SYMS, pause=lambda s: None)
    assert stop.value.state == "unavailable" and stop.value.reason == "index_not_held"


def test_a_build_that_runs_into_the_trading_day_sleeps_longer(monkeypatch):
    monkeypatch.setattr(S, "_read_bars", _reader())
    clock = iter([SATURDAY, TUESDAY_NOON, TUESDAY_NOON, TUESDAY_NOON, TUESDAY_NOON])
    monkeypatch.setattr(S, "now_et", lambda: next(clock))
    pauses = []
    S.build_study(symbols=SYMS, pause=pauses.append)
    assert pauses == [S.YIELD_BUSY_S] * 3


# ── held, weekly, never built on the request ──────────────────────────────────────────────────

@pytest.fixture
def r2(monkeypatch):
    return fake_r2(monkeypatch)


def fake_r2(monkeypatch):
    """R2 in a dict: `r2["data"]`, or `r2["down"] = True` for a store that cannot be read."""
    from api.services.screener import asof_archive as A
    held = {"data": None, "down": False, "reads": 0}
    def get(key):
        held["reads"] += 1
        return (None, False) if held["down"] else (held["data"], True)
    monkeypatch.setattr(A, "_r2_get_checked", get)
    monkeypatch.setattr(A, "_r2_put_retrying", lambda key, data, kind: held.update(data=data) or True)
    return held


def _publish(monkeypatch, r2, **over):
    monkeypatch.setattr(S, "_read_bars", _reader())
    ans, _note = S.build_study(symbols=SYMS, pause=lambda s: None)
    assert S.publish({**ans, **over})
    return {**ans, **over}


def _fetch():
    S.get_study()
    S._STUDY.drain(10)
    return S.get_study()


def hold_study(monkeypatch):
    """For other suites: the made-up study built, published as the worker does, and fetched as the website does. Their own
    `_read_bars` is put back."""
    reads = S._read_bars
    _publish(monkeypatch, fake_r2(monkeypatch))
    monkeypatch.setattr(S, "_read_bars", reads)
    return _fetch()


def test_the_website_never_builds_with_nothing_published_it_waits(monkeypatch, r2):
    monkeypatch.setattr(S, "build_study", lambda *a, **k: pytest.fail("the website built the study"))
    for t in (SATURDAY, TUESDAY_NOON):
        monkeypatch.setattr(S, "now_et", lambda t=t: t)
        assert _fetch() == {"status": "waiting", "detail": S.WAITING_DETAIL}
        S._STUDY.reset()
    r2["down"] = True
    assert _fetch()["status"] == "waiting"


def test_the_website_serves_what_the_worker_published_at_any_hour(monkeypatch, r2):
    built = _publish(monkeypatch, r2)
    monkeypatch.setattr(S, "now_et", lambda: TUESDAY_NOON)
    ans = _fetch()
    assert ans["status"] == "ok" and ans["refreshing"] is False and ans["setups"] == built["setups"]


def test_an_older_study_stands_until_a_newer_one_is_published(monkeypatch, r2):
    first = _publish(monkeypatch, r2, built_at="2031-06-07T12:00:00+00:00")
    clock = [1_000_000.0]
    monkeypatch.setattr(S.time, "time", lambda: clock[0])
    assert _fetch()["built_at"] == first["built_at"]
    monkeypatch.setattr(S, "now_et", lambda: _et(2031, 6, 14, 9))               # the next Saturday
    assert S.get_study()["refreshing"] is True
    reads = r2["reads"]
    S.get_study(); S._STUDY.drain(10)
    assert r2["reads"] == reads                                                # looked for once each FETCH_S
    clock[0] += S.FETCH_S + 1
    ans = _fetch()
    assert r2["reads"] == reads + 1 and ans["built_at"] == first["built_at"]    # nothing newer: the same one, said to be old
    r2["down"] = True
    clock[0] += S.FETCH_S + 1
    assert _fetch()["status"] == "ok"                                          # an unreadable store never costs the held one
    r2["down"] = False
    clock[0] += S.FETCH_S + 1
    _publish(monkeypatch, r2, built_at="2031-06-14T12:00:00+00:00", built_for="2031-06-14")
    ans = _fetch()
    assert ans["built_for"] == "2031-06-14" and ans["refreshing"] is False


def test_a_study_of_the_window_before_is_served_as_old_and_another_library_is_not(monkeypatch, r2):
    _publish(monkeypatch, r2)
    monkeypatch.setattr(S, "HISTORY_YEARS", 3)
    ans = _fetch()
    assert ans["status"] == "ok" and ans["window"]["years"] == 2 and ans["refreshing"] is True
    assert not S.published_is_current()                                         # so the worker builds the longer one
    S.reset_for_tests()
    monkeypatch.setattr(S, "library_version", lambda years=None: "another")
    assert S._valid_study(ans) is False


def test_the_study_survives_a_restart_from_disk(monkeypatch, r2, tmp_path):
    _publish(monkeypatch, r2)
    _fetch()
    assert (tmp_path / "setup_history" / "setup_history_v1.json").exists()
    S.reset_for_tests()
    r2["down"] = True
    assert S.get_study()["status"] == "ok"


# ── the worker ───────────────────────────────────────────────────────────────────────────────

def test_the_worker_builds_once_a_week_in_the_quiet_span(monkeypatch, r2):
    from api.services import setup_history_worker as W
    runs = []
    monkeypatch.setattr(W.subprocess, "run", lambda cmd, **k: runs.append(cmd) or W.subprocess.CompletedProcess(cmd, W.child(), stdout="x"))
    monkeypatch.setattr(S, "_read_bars", _reader())
    monkeypatch.setattr(S.time, "sleep", lambda s: None)
    assert W.run_once(TUESDAY_NOON) == "busy hours" and not runs
    assert W.run_once(SATURDAY) == "built" and len(runs) == 1
    assert S.published()["built_for"] == "2031-06-07" and S.unfinished() is None
    assert W.run_once(TUESDAY_NIGHT) == "current" and len(runs) == 1


def test_a_study_that_could_not_be_uploaded_keeps_its_checkpoint(monkeypatch, r2):
    from api.services import setup_history_worker as W
    from api.services.screener import asof_archive as A
    monkeypatch.setattr(S, "_read_bars", _reader())
    monkeypatch.setattr(A, "_r2_put_retrying", lambda *a: False)
    assert W.child() == 4 and S.unfinished() == 1.0
    monkeypatch.setattr(A, "_r2_put_retrying", lambda key, data, kind: r2.update(data=data) or True)
    monkeypatch.setattr(S, "_read_bars", lambda *a, **k: pytest.fail("a stock was read again"))
    assert W.child() == 0 and S.unfinished() is None and S.published_is_current()


def test_the_worker_waits_for_index_declines_that_reach_the_session(monkeypatch):
    from api.services import setup_history_worker as W
    old = _market(); old["indexes"]["SPX"]["last"] = DAYS[-30]
    answers = [old, old, _market()]
    monkeypatch.setattr(S, "_market", lambda wait_s: answers.pop(0))
    assert W._index_ready(sleep=lambda s: None) and answers == []
    monkeypatch.setattr(S, "_market", lambda wait_s: old)
    assert W._index_ready(wait_s=0.0, sleep=lambda s: None) is False


@pytest.mark.parametrize("held_to, asked", [("2031-05-02", 1), (None, 1), (KEY, 0)])
def test_the_worker_reads_the_index_closes_again_before_it_asks_for_the_declines(monkeypatch, held_to, asked):
    """2026-12-26: the worker's S&P 500 copy was a month old, so the study held no market phase after 11-27."""
    from datetime import datetime, timezone
    from api import index_bars
    from api.services import setup_history_worker as W
    bar = held_to and [{"t": int(datetime.fromisoformat(held_to).replace(tzinfo=timezone.utc).timestamp()), "c": 1.0}]
    did = []
    monkeypatch.setattr(S, "evening_key", lambda now: KEY)
    monkeypatch.setattr(index_bars, "held_index_bars", lambda sym, tf, bars: bar)
    monkeypatch.setattr(index_bars, "_refresh", lambda sym, tf: did.append((sym, tf)) or [])
    monkeypatch.setattr(S, "_market", lambda wait_s: did.append("declines") or _market())
    assert W._index_ready(sleep=lambda s: None)
    assert did == [("SPX", "D")] * asked + ["declines"]


def test_a_vendor_that_does_not_answer_leaves_the_held_closes(monkeypatch):
    from api import index_bars
    from api.services import setup_history_worker as W
    monkeypatch.setattr(index_bars, "held_index_bars", lambda *a, **k: None)
    monkeypatch.setattr(index_bars, "_refresh", lambda *a: (_ for _ in ()).throw(RuntimeError("down")))
    assert W._index_ready(sleep=lambda s: None)


# ── one stock ──────────────────────────────────────────────────────────────────────────────────

def test_one_stock_lists_its_signals_newest_first_and_attaches_the_universe_line(monkeypatch, r2):
    monkeypatch.setattr(S, "_read_bars", _reader())
    _publish(monkeypatch, r2)
    _fetch()
    ans = S.get_stock("QZSA")
    if ans["status"] == "computing":
        S._STOCK.drain(10)
        ans = S.get_stock("QZSA")
    assert ans["status"] == "ok" and ans["symbol"] == "QZSA" and ans["session"] == KEY
    rows = ans["signals"]
    assert rows and rows[0]["date"] >= rows[-1]["date"]
    assert ans["phases"]["state"] == "ok" and ans["phases"]["hindsight"] == S.HINDSIGHT
    u = ans["universe"]
    assert u["state"] == "ok" and u["note"] == C.bt._SURVIVORSHIP
    for r in rows:
        assert f"{r['setup']}|{r['phase'] or 'all'}" in u["lines"]


def test_one_stocks_list_is_cut_from_the_oldest_end_and_says_so(monkeypatch, r2):
    monkeypatch.setattr(S, "_read_bars", _reader())
    monkeypatch.setattr(S, "STOCK_MAX_ROWS", 3)
    ans = S.get_stock("QZSB")
    if ans["status"] == "computing":
        S._STOCK.drain(10)
        ans = S.get_stock("QZSB")
    assert ans["total"] > 3 and ans["shown"] == 3 and ans["cut"] == "oldest" and len(ans["signals"]) == 3
    newest = C.stock_signals(S.bar_dicts(_rows(2), KEY), S.phase_source(_market())["map"], DAYS[0], KEY)["signals"][:3]
    assert ans["signals"] == newest                                            # the newest three, never the oldest
    assert ans["universe"]["state"] in ("computing", "waiting")


def test_a_stock_with_no_prices_says_not_held_and_its_read_is_held_for_the_session(monkeypatch):
    seen = []
    monkeypatch.setattr(S, "_read_bars", _reader(seen))
    ans = S.get_stock("QZSX")
    if ans["status"] == "computing":
        S._STOCK.drain(10)
        ans = S.get_stock("QZSX")
    assert ans["status"] == "not_held" and "QZSX" in ans["detail"]
    S.get_stock("QZSX")
    assert [s for s, _m in seen] == ["QZSX"]
    assert seen[0][1] is None                                                  # one stock: its whole history


def test_with_no_study_yet_the_universe_line_waits_while_the_stock_answers(monkeypatch, r2):
    monkeypatch.setattr(S, "_read_bars", _reader())
    monkeypatch.setattr(S, "now_et", lambda: TUESDAY_NOON)
    ans = S.get_stock("QZSC", now=TUESDAY_NOON)
    if ans["status"] == "computing":
        S._STOCK.drain(10)
        ans = S.get_stock("QZSC", now=TUESDAY_NOON)
    assert ans["status"] == "ok" and ans["universe"]["state"] == "waiting"


# ── the bounded read ───────────────────────────────────────────────────────────────────────────

def test_daily_bars_reads_only_the_newest_rows_when_asked_and_all_by_default(monkeypatch):
    asked = []
    raw = [{"t": d, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0, "v": 5.0} for d in DAYS[:5]]
    monkeypatch.setattr(price_reads, "_load_bars", lambda s, n=price_reads.MAX_BARS: asked.append(n) or raw[-n:])
    assert len(price_reads.daily_bars("QZSA")["bars"]) == 5
    assert len(price_reads.daily_bars("QZSA", max_bars=2)["bars"]) == 2
    price_reads.daily_bars("QZSA", max_bars=10 ** 9)
    assert asked == [price_reads.MAX_BARS, 2, price_reads.MAX_BARS]


# ── the routes ─────────────────────────────────────────────────────────────────────────────────

def _client(user):
    app = FastAPI()
    app.include_router(route.router)
    if user is not None:
        app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    return TestClient(app, raise_server_exceptions=False)


def test_the_two_routes_are_paid_gets_and_a_refused_caller_never_reaches_the_service(monkeypatch):
    asked = []
    monkeypatch.setattr(S, "get_study", lambda: asked.append("study") or {"status": "ok"})
    monkeypatch.setattr(S, "get_stock", lambda sym: asked.append(sym) or {"status": "ok", "symbol": sym})
    assert sorted(r.path for r in route.router.routes) == ["/api/research/setup-history",
                                                           "/api/research/setup-history/{ticker}"]
    for r in route.router.routes:
        assert r.methods == {"GET"} and route.require_paid in {d.call for d in r.dependant.dependencies}
    assert route.require_paid.__module__ == "api.routers.setup_history"
    for path in ("/api/research/setup-history", "/api/research/setup-history/NVDA"):
        assert _client(None).get(path).status_code == 401
        refused = _client(FREE_USER).get(path)
        assert refused.status_code == 402 and refused.json() == {"detail": "How setups acted requires a paid plan"}
    assert asked == []
    assert _client(PAID_USER).get("/api/research/setup-history").json() == {"status": "ok"}
    assert _client(PAID_USER).get("/api/research/setup-history/nvda").json() == {"status": "ok", "symbol": "NVDA"}
    assert _client(PAID_USER).get("/api/research/setup-history/$$$").status_code == 400
    assert asked == ["study", "NVDA"]


def test_the_handlers_are_plain_defs_and_the_router_is_mounted():
    assert not inspect.iscoroutinefunction(route.get_setup_history)
    assert not inspect.iscoroutinefunction(route.get_setup_history_stock)
    main = (ROOT / "api" / "main.py").read_text(encoding="utf-8")
    assert "from api.routers import setup_history as setup_history_router" in main
    assert "app.include_router(setup_history_router.router)" in main
