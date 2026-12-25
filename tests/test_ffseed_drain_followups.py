"""THE HISTORY-ASK DRAIN'S FOLLOW-UPS (review of #6386, round 2; api/services/ffseed.py).

  R2-1 the SPAC-commons skip (`warm_can_prove`) needs a units / warrants sibling that listed WITH the common: a
       non-SPAC store 30 days after its listing is asked (a deep warm fills and proves it); a common with an `X.U` /
       `XU` sibling at its listing, or an `X.WS` / `XWS` sibling at its own first row, is skipped; an unrelated bare
       `XU` (another company, listed years apart) is no evidence; no metadata, no rows: asked
  R2-2 the drain waits for EVERY vendor pass, by one signal (`drain_paused`): the 1m pass, the 1m post-market catch-up,
       the extended packs' catch-up (`tick`) and the 1m depth top-up (`_rest`) each run inside `_vendor_pass()`; the
       drain neither starts nor asks while one runs, and a pass that raises still clears its mark
All data synthetic.
"""
from datetime import date, timedelta

import pytest

from api.services import bars_fetch, bars_sanitize, bars_sqlite as bs, ffseed
from tests.test_ffseed_wm import WED, _sessions_through, store  # noqa: F401 -- fixture


def _seed(sym, n=300):
    days = _sessions_through(WED, n)
    bs.put_bars(sym, "D", [{"t": d.isoformat(), "o": 10, "h": 10.2, "l": 9.9, "c": 10.1, "v": 1000 + i}
                           for i, d in enumerate(days)], date_tf=True)
    return days[0]


def _trading(day: date) -> date:
    while not bars_fetch._is_trading_day_ymd(day):
        day += timedelta(days=1)
    return day


def _one_row(sym, day: date):
    bs.put_bars(sym, "D", [{"t": day.isoformat(), "o": 10, "h": 10.1, "l": 9.9, "c": 10, "v": 500}], date_tf=True)
    assert bs.get_first_ts(sym, "D") == int(day.strftime("%Y%m%d")), "the sibling row must be stored (a session day)"


# ---- R2-1 ---------------------------------------------------------------------------------------------------------------
def test_R2_1_the_listing_lag_alone_is_not_a_spac(store, monkeypatch):  # noqa: F811
    meta = {}
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda s: meta.get(s))
    first = _seed("ORD")
    meta["ORD"] = {"ipo": (first - timedelta(days=30)).isoformat()}         # rows from the daily ingest, not the listing
    assert ffseed.warm_can_prove("ORD") is True, "a non-SPAC 30-day lag: a deep warm can prove it, so ASK"

    first = _seed("AEAQ")
    ipo = _trading(first - timedelta(days=53))
    meta["AEAQ"] = {"ipo": ipo.isoformat()}
    assert ffseed.warm_can_prove("AEAQ") is True, "no sibling yet: ask"
    _one_row("AEAQ.U", _trading(ipo + timedelta(days=1)))   # the units, on the listing
    assert ffseed.warm_can_prove("AEAQ") is False, "a SPAC common with its .U sibling: never asked"

    first = _seed("NSQ")                                                     # Nasdaq style: bare suffixes
    meta["NSQ"] = {"ipo": (first - timedelta(days=60)).isoformat()}
    _one_row("NSQWS", first)                                                 # the warrants list with the common
    assert ffseed.warm_can_prove("NSQ") is False, "warrants listed with the common: a SPAC"

    first = _seed("BBX")
    meta["BBX"] = {"ipo": (first - timedelta(days=40)).isoformat()}
    _one_row("BBXU", _trading(first - timedelta(days=900)))   # another company's ticker (BBU, ATTU)
    assert ffseed.warm_can_prove("BBX") is True, "a bare XU that did not list WITH the common is no evidence"

    _seed("NOMETA")
    _one_row("NOMETA.U", _trading(WED - timedelta(days=500)))
    assert ffseed.warm_can_prove("NOMETA") is True, "no metadata: ask"
    assert ffseed.warm_can_prove("NOROWS") is True, "no rows: ask"

    # the band's edges still hold with the sibling present
    for sym, lag, want in (("NEAR", 7, True), ("EDGE", 183, False), ("FAR", 184, True)):
        f = _seed(sym)
        meta[sym] = {"ipo": (f - timedelta(days=lag)).isoformat()}
        _one_row(sym + "WS", f)                                              # the warrants, with the common
        assert ffseed.warm_can_prove(sym) is want, sym


def test_R2_1_the_immediate_asks_reach_the_non_spac_name(store, monkeypatch):  # noqa: F811
    meta = {}
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda s: meta.get(s))
    monkeypatch.setenv("WORKER_ENABLED", "1")
    monkeypatch.setenv("FFSEED_ASK_HISTORY_DRAIN_S", "0")                  # the drain off: the skip is live anyway
    firsts = {}
    for sym in ("ORD", "SPAC"):
        firsts[sym] = _seed(sym)
        meta[sym] = {"ipo": (firsts[sym] - timedelta(days=30)).isoformat()}
    _one_row("SPAC.WS", firsts["SPAC"])
    kicked = []
    monkeypatch.setattr(bars_fetch, "history_warm_kick", lambda s, tf: kicked.append(s) or "started")
    assert ffseed.ask_history("D", {"unproven_names": ["ORD", "SPAC"]}) == 1 and kicked == ["ORD"]


# ---- R2-2 ---------------------------------------------------------------------------------------------------------------
@pytest.fixture
def quiet_tick(monkeypatch):
    """`tick` with no build, force or retry due: it reaches the passes; each pass is a recorder."""
    from api.services import data_sync, ffseed_intraday as intraday, ffseed_onemin as onemin
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "withdraw_npd_if_off", lambda: None)
    monkeypatch.setattr(ffseed, "forced_rebuild_due", lambda now: None)
    monkeypatch.setattr(ffseed, "should_build", lambda now: False)
    monkeypatch.setattr(ffseed, "gated_retry_due", lambda now: None)
    due = {"pass": None, "catchup": None, "eth": None}
    monkeypatch.setattr(onemin, "pass_due", lambda now: due["pass"])
    monkeypatch.setattr(onemin, "catchup_due", lambda now: due["catchup"])
    monkeypatch.setattr(intraday, "eth_catchup_due", lambda now: due["eth"])
    seen = {}

    def rec(name, raise_=False):
        def f(*a, **k):
            seen[name] = ffseed.drain_paused()
            if raise_:
                raise RuntimeError("a pass that fails")
        return f
    monkeypatch.setattr(onemin, "run_pass", rec("1m pass"))
    monkeypatch.setattr(onemin, "eth_catchup", rec("1m catch-up"))
    monkeypatch.setattr(intraday, "eth_catchup", rec("ext catch-up"))
    assert not ffseed.building() and not ffseed.drain_paused()
    return due, seen, rec, monkeypatch


@pytest.mark.parametrize("which,name", [("pass", "1m pass"), ("catchup", "1m catch-up"), ("eth", "ext catch-up")])
def test_R2_2_each_tick_pass_pauses_the_drain(quiet_tick, which, name):
    due, seen, _rec, _mp = quiet_tick
    due[which] = WED
    ffseed.tick(now=ffseed.datetime(2026, 11, 18, 23, 0, tzinfo=ffseed.ET))
    assert seen == {name: True}, f"the drain was not paused during the {name}"
    assert ffseed.drain_paused() is False, "the mark is cleared after the pass"


def test_R2_2_a_pass_that_raises_still_clears_the_mark(quiet_tick):
    due, seen, rec, mp = quiet_tick
    from api.services import ffseed_onemin as onemin
    mp.setattr(onemin, "run_pass", rec("1m pass", raise_=True))
    due["pass"] = WED
    ffseed.tick(now=ffseed.datetime(2026, 11, 18, 23, 0, tzinfo=ffseed.ET))
    assert seen == {"1m pass": True} and ffseed.drain_paused() is False


def test_R2_2_the_1m_depth_top_up_pauses_the_drain(monkeypatch):
    from api.services import ffseed_onemin_depth as depth_1m
    seen, slept = [], []

    def turn(seconds, now=None):
        seen.append(ffseed.drain_paused())
        return None
    monkeypatch.setattr(depth_1m, "rest_turn", turn)
    ffseed._rest(5.0, sleep=slept.append)
    assert seen == [True] and slept == [5.0] and ffseed.drain_paused() is False


def test_R2_2_the_drain_neither_starts_nor_asks_during_a_pass(monkeypatch):
    monkeypatch.setenv("FFSEED_ASK_HISTORY_DRAIN_S", "100")
    monkeypatch.setattr(ffseed, "wm_exceptions_enabled", lambda: False)
    monkeypatch.setitem(ffseed._ask_state, "thread", None)
    started = []
    monkeypatch.setattr(ffseed, "_start_drain", lambda: started.append(1) or None)
    with ffseed._ask_lock:
        ffseed._ask_q.clear()
        ffseed._ask_q.update(dict.fromkeys(["F"]))
    with ffseed._vendor_pass():
        assert ffseed.drain_paused() is True
        assert ffseed.drain_due(manifest=lambda: {"tfs": {"D": {}}}) is False and started == []
    assert ffseed.drain_due(manifest=lambda: {"tfs": {"D": {}}}) is True and started == [1], "CONTROL: after the pass"

    # an armed drain already running: it asks nothing while a pass runs
    clock = {"t": 0.0}
    held = ffseed._vendor_pass()
    held.__enter__()
    open_ = [True]
    kicks = []

    def sleep(dt):
        clock["t"] += dt
        if clock["t"] > 1000:
            raise RuntimeError("the drain ran past its deadline")       # fail fast, never hang
        if open_[0] and clock["t"] >= 3 * ffseed.ASK_DRAIN_POLL_S:
            held.__exit__(None, None, None)                              # the pass ends
            open_[0] = False
    monkeypatch.setattr(bars_fetch, "history_warm_kick", lambda s, tf: kicks.append((s, clock["t"])) or "started")
    try:
        assert ffseed._drain_asks(sleep=sleep, clock=lambda: clock["t"], running=lambda s: False) == 1
    finally:
        if open_[0]:
            held.__exit__(None, None, None)
    assert kicks == [("F", 3 * ffseed.ASK_DRAIN_POLL_S)], "the drain asked during the pass"
    assert ffseed.drain_paused() is False
