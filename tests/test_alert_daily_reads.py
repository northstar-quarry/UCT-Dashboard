"""(2026-12-12) AN ALERT ON AN INTRADAY CHART READS DAILY VALUES AS THE CHART DOES: "price crosses the prior day's high".

Until now such an alert could not be armed at all. Held here: the alert lane's columns ARE the chart's
(``tests/fixtures/ast/alert_daily_parity.json``, written by the chart), bar by bar and with the history ending at each bar;
the day in progress is never read; a stored day is trusted only when the provider was asked on a later day; and arming, firing
and "cannot be checked" each say the truth. No network: the store is a temporary one, the provider a fake.
"""
from __future__ import annotations

import datetime
import json
import math
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import alert_daily_supply as ads
from api.services import alert_user_series as aus
from api.services import ast_interpret as ai

FIX = json.loads((Path(__file__).parent / "fixtures" / "ast" / "alert_daily_parity.json").read_text("utf-8"))
BARS, DAILY, CASES = FIX["bars"], FIX["daily"], {c["id"]: c for c in FIX["cases"]}
ET = ZoneInfo("America/New_York")
DEF_ID = "u_a1b2c3d4e5f6"
HIGH = {"type": "tf", "value": "D", "args": [{"type": "series", "name": "high"}]}
CROSS = CASES["price crosses the prior day's high"]


def fn_of(case, **extra):
    if case.get("source"):
        pytest.importorskip("quickjs")
        doc = {"id": DEF_ID, "compute": {"kind": "script", "source": case["source"], "symbols": ["SPY"], "timeframes": ["D"]},
               "plots": [{"key": "v", "style": "line"}], "inputs": []}
        return aus._make_script_value_fn(DEF_ID, "v", doc)
    doc = {"id": DEF_ID, "name": "f", "version": 1, "meta": {"semantics": 2}, "plots": [{"key": "v", "style": "line"}],
           "inputs": [], "compute": {"kind": "ast", "fn": "f", "source": "f", "ast": case["tree"]}, **extra}
    return aus._make_value_fn(DEF_ID, "v", doc)


def column(fn, bars=BARS, tf="5"):
    return [None if v is None or math.isnan(v) else v for v in aus.call_series(fn.column, bars, {}, tf=tf, sym="AAPL")]


@pytest.fixture
def held(monkeypatch):
    """The daily rows in hand, each series asked for after its last finished day."""
    state = {"rows": {k: list(v) for k, v in DAILY.items()}, "asked": "2026-01-21"}
    monkeypatch.setattr(ads, "daily_rows", lambda t, depth: list(state["rows"].get(t, []))[-depth:])
    monkeypatch.setattr(ads, "asked_on", lambda t: state["asked"])
    return state


# ─── the chart's numbers ────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("case", FIX["cases"], ids=lambda c: c["id"])
def test_the_alerts_column_is_the_charts_bar_by_bar(case, held):
    got = column(fn_of(case))
    assert len(got) == len(case["expect"])
    for i, (a, b) in enumerate(zip(got, case["expect"])):
        assert (a is None) == (b is None) and (a is None or a == pytest.approx(b, rel=1e-12)), (i, a, b)


@pytest.mark.parametrize("case", FIX["cases"], ids=lambda c: c["id"])
def test_and_the_same_number_when_the_history_ends_at_that_bar(case, held):
    """What the alert computed AT each bar is what the chart shows there afterwards: no later day was ever read."""
    fn = fn_of(case)
    for i in range(14, len(BARS), 7 if not case.get("source") else 17):
        got = column(fn, BARS[:i + 1])[-1]
        want = case["expect"][i]
        assert (got is None) == (want is None) and (got is None or got == pytest.approx(want, rel=1e-12)), (i, got, want)


def test_the_day_in_progress_changes_nothing(held):
    before = column(fn_of(CROSS))
    held["rows"]["AAPL"][-1] = dict(held["rows"]["AAPL"][-1], h=5000.0, l=0.01, c=0.02)
    assert column(fn_of(CROSS)) == before
    held["rows"]["AAPL"] = held["rows"]["AAPL"][:-1]                # not stored at all yet, before the open
    assert column(fn_of(CROSS)) == before


# ─── a stored day is finished only when the provider was asked on a later day ────────────────────────────────────────
def test_a_day_stored_before_it_ended_is_never_taken_for_a_finished_one(held):
    fn = fn_of({"tree": HIGH})
    assert column(fn)[-1] == DAILY["AAPL"][-2]["h"]
    held["asked"] = "2026-01-20"                                     # the prior day itself was read while it was trading
    assert column(fn) == [None] * len(BARS)
    why = fn.withheld(BARS, {}, "5", "AAPL")
    assert ads.NOT_FINISHED in why and "has not yet confirmed AAPL's finished bar for 2026-01-20" in why
    held["asked"] = None
    assert column(fn) == [None] * len(BARS)


def test_a_missing_prior_day_is_never_replaced_by_an_older_one(held):
    """The chart's own bars show the 20th traded: a store that skips it has no prior day to show."""
    held["rows"]["AAPL"] = [r for r in DAILY["AAPL"] if r["t"] != "2026-01-20"]
    assert column(fn_of({"tree": HIGH}))[-1] is None


# ─── arming and "cannot be checked" ─────────────────────────────────────────────────────────────────────────────────
def test_it_is_offered_and_each_reason_it_cannot_be_checked_is_its_own(held):
    fn = fn_of(CROSS)
    assert aus.unsupplied_reads(CROSS["tree"], {}) == [] and fn.reads_daily == ()
    assert fn.withheld(BARS, {}, "5", "AAPL") is None
    on_days = fn.withheld(BARS, {}, "D", "AAPL")
    assert aus.DAILY_READ_ON_DAYS in on_days and "bars of a day or longer" in on_days
    assert column(fn, tf="D") == [None] * len(BARS)
    held["rows"]["AAPL"] = []
    assert "UCT holds no finished daily bars for AAPL just now" in fn.withheld(BARS, {}, "5", "AAPL")
    short = fn_of({"tree": {"type": "tf", "value": "D", "args": [
        {"type": "op", "name": ">", "args": [{"type": "series", "name": "close"},
                                              {"type": "call", "name": "sma", "args": [{"type": "series", "name": "close"},
                                                                                        {"type": "num", "value": 50}]}]}]}})
    held["rows"]["AAPL"] = DAILY["AAPL"]
    assert column(short) == [None] * len(BARS)                       # never a confident "no" over too little history
    assert "fewer than it reads" in short.withheld(BARS, {}, "5", "AAPL")


def test_days_are_counted_in_days_and_nothing_is_read_twice(held, monkeypatch):
    """A 9 day high needs nine DAYS, not nine of the alert's bars; a symbol read only inside a daily read is not loaded
    at the alert's own timeframe as well."""
    tree = {"type": "tf", "value": "D", "args": [{"type": "call", "name": "highest", "args": [
        {"type": "series", "name": "high"}, {"type": "num", "value": 9}]}]}
    assert column(fn_of({"tree": tree}), BARS[-4:])[-1] == max(r["h"] for r in DAILY["AAPL"][-10:-1])
    case = CASES["another symbol's prior close"]
    monkeypatch.setattr(aus, "_symbol_bars", lambda *a: pytest.fail("read %s at the alert's own timeframe" % (a,)))
    assert column(fn_of(case))[-1] == pytest.approx(case["expect"][-1])


def test_arming_takes_a_symbol_whose_day_is_not_confirmed_yet_and_the_first_check_waits(held):
    held["asked"] = None
    fn = fn_of(CROSS)
    with ads.arming():
        assert fn.withheld(BARS, {}, "5", "AAPL") is None            # held and computable: it can be armed
        held["rows"]["AAPL"] = []
        assert "holds no finished daily bars" in fn.withheld(BARS, {}, "5", "AAPL")
    held["rows"]["AAPL"] = DAILY["AAPL"]
    assert column(fn) == [None] * len(BARS) and ads.NOT_FINISHED in fn.withheld(BARS, {}, "5", "AAPL")


def test_a_script_with_no_daily_bars_to_read_is_stopped_by_name_never_run_on_a_hole(held):
    from api.services import script_server_lane as ssl
    case = FIX["cases"][-1]
    assert case["source"]
    fn = fn_of(case)
    assert fn.reads_daily == ("SPY",) and fn.withheld(BARS, {}, "5", "AAPL") is None
    held["rows"]["SPY"] = []
    with pytest.raises(ssl.ScriptRefused) as exc:
        column(fn)
    assert exc.value.guard == ads.NO_BARS and "SPY" in exc.value.sentence
    assert "SPY" in fn.withheld(BARS, {}, "5", "AAPL")


# ─── the whole alert: armed, quiet, fired, unchecked ────────────────────────────────────────────────────────────────
def at(iso, hour, minute=0):
    y, m, d = map(int, iso.split("-"))
    return datetime.datetime(y, m, d, hour, minute, tzinfo=ET).timestamp()


def test_it_fires_on_the_bar_that_crosses_and_on_no_other(held, monkeypatch):
    from api.services import indicator_alert_evaluator as ev
    fn = fn_of(CROSS)
    monkeypatch.setattr(ev, "_user_value_function", lambda alert, bars: fn)
    alert = {"id": 1, "user_id": "m", "sym": "AAPL", "tf": "5", "indicator": f"{DEF_ID}.v", "condition": "above",
             "threshold": 0.5, "params_json": None}
    fired, wanted = [], [i for i, v in enumerate(CROSS["expect"]) if v == 1.0 and i >= 12]
    for i in range(12, len(BARS)):
        _value, hit, _i = ev._evaluate_one_closed(alert, BARS[:i + 1], now_epoch=BARS[i]["t"] + 301)
        if hit:
            fired.append(i)
    assert fired == wanted and wanted
    held["asked"] = "2026-01-16"                                     # not confirmed: no value, so no firing either way
    assert ev._evaluate_one_closed(alert, BARS, now_epoch=BARS[-1]["t"] + 301)[:2] == (None, False)


def test_a_silent_alert_says_why(held, monkeypatch):
    from api.services import indicator_alert_evaluator as ev
    from api.services import indicator_alert_service as ias
    fn = fn_of(CROSS)
    monkeypatch.setattr(ev, "_user_value_function", lambda alert, bars: fn)
    monkeypatch.setattr(ias.time, "time", lambda: BARS[-1]["t"] + 301)
    alert = {"id": 1, "user_id": "m", "sym": "AAPL", "tf": "5", "indicator": f"{DEF_ID}.v", "params_json": None}
    assert ias._diagnose_user(alert, BARS) == (False, None)
    held["asked"] = None
    fault, said = ias._diagnose_user(alert, BARS)
    assert fault and said == ("Withheld: a daily value it reads is not in hand (daily-read:day-not-held) — UCT has not yet "
                              "confirmed AAPL's finished bar for 2026-01-20. This alert resumes when the value is computable.")


def test_arming_through_the_door_takes_it_on_minutes_and_refuses_it_on_days_by_its_own_reason(held, monkeypatch):
    fn = fn_of(CROSS)
    monkeypatch.setattr(aus, "admit_user_definition", lambda *a, **k: {"withheld": {}})
    monkeypatch.setitem(aus.USER_FUNCS, aus.scoped_key("m", f"{DEF_ID}.v"), fn)
    held["asked"] = None
    assert aus.arm_for_alert("m", f"{DEF_ID}.v", "AAPL", "5", bars=BARS) == {"withheld": {}}
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus.arm_for_alert("m", f"{DEF_ID}.v", "AAPL", "D", bars=BARS)
    assert exc.value.gate == "withheld" and "bars of a day or longer" in str(exc.value) and "every-bar" not in str(exc.value)


# ─── the refresher: the daily series armed alerts read are confirmed once each new day ───────────────────────────────
def test_the_refresher_asks_for_an_armed_alerts_daily_series_until_its_last_day_is_confirmed(monkeypatch):
    from api.services import bars_fetch, bars_sqlite
    fn = fn_of(CASES["another symbol's prior close"])
    monkeypatch.setitem(aus.USER_FUNCS, aus.scoped_key("m", f"{DEF_ID}.v"), fn)
    alerts = [{"user_id": "m", "indicator": f"{DEF_ID}.v", "sym": "AAPL", "tf": "5"}]
    newest, asked = {"AAPL": 20260120, "SPY": 20260120}, {}
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda t, tf: newest.get(t))
    monkeypatch.setattr(bars_fetch, "tail_verified_through", lambda t, tf: asked.get(t))
    now = at("2026-01-21", 4, 5)
    assert ads.stale_series(now, alerts) == ["AAPL", "SPY"]
    assert ads.stale_series(now, [dict(alerts[0], indicator="rsi")]) == []
    asked.update(AAPL=at("2026-01-20", 15), SPY=at("2026-01-21", 4, 1))
    assert ads.stale_series(now, alerts) == ["AAPL"]                 # read while the 20th was trading: asked again
    asked["AAPL"] = at("2026-01-21", 4, 2)
    assert ads.stale_series(now, alerts) == []
    newest["AAPL"] = 20260116                                        # the provider has not published the 20th yet
    assert ads.stale_series(now, alerts) == []
    assert ads.stale_series(now + 1801, alerts) == ["AAPL"]


def test_a_stored_daily_answer_is_stamped_with_the_instant_it_was_asked(monkeypatch):
    from api.services import alert_bars_freshness as abf
    from api.services import bars_fetch, bars_sqlite
    abf.reset_state()
    marked, answer = [], [{"t": "2026-01-20", "o": 1, "h": 2, "l": 1, "c": 2, "v": 3}]
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda t, tf: 20260120)
    monkeypatch.setattr(bars_sqlite, "put_bars", lambda *a, **k: 1)
    monkeypatch.setattr(abf, "_delta_for", lambda *a: answer)
    monkeypatch.setattr(bars_fetch, "_mark_tail_verified", lambda t, tf, when: marked.append((t, tf, when)))
    monkeypatch.setattr(bars_fetch, "_needs_fresh", lambda *a, **k: False)
    assert abf.refresh_one("AAPL", "D")["status"] == "already-fresh" and marked == []
    assert abf.refresh_one("AAPL", "D", force=True)["status"] == "refreshed"
    assert [m[:2] for m in marked] == [("AAPL", "D")]
    answer.clear()
    assert abf.refresh_one("AAPL", "D", force=True, backoff=0)["status"] == "empty" and len(marked) == 1


def test_the_depth_is_the_charts():
    assert ads.depth_for(BARS) == 600
    long = [{"t": at("2024-01-02", 10)}, {"t": at("2026-01-21", 10)}]
    assert ads.depth_for(long) == 1200 and ads.depth_for([]) == 600
