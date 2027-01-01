"""What the price server says on a day the exchange is shut.

`massive._detect_session()` was a clock without a calendar. On New Year's Day 2027, a Friday, it said pre-market from 4:00
and regular hours from 9:30. So the rows gave WEDNESDAY's close as the last regular session's and a change of 0.00% for
every stock (SPY 729.61, where Thursday had closed at 723.41, down 0.85%), and from 9:30 on Thursday evening's last trade
as the price. It asks the calendar now: a holiday reads like a weekend, the session that ran last, the whole day long.

Every reader of that clock is asked here on the same holiday twice: with the clock as it was ("before") and as it is
("now"). The first answer proves that the test can see the difference.
"""
import datetime as _datetime
import json
from zoneinfo import ZoneInfo

import pytest

# (The unused ones are loaded here on purpose, before any test sets the clock: a module first loaded under a test's clock
# keeps that clock for the rest of the run.)
from api.routers import discord_interactions, live_prices as lp
from api.services import app_push, breadth_symbols, scan_volume  # noqa: F401
from api.services import auth_db, community_marks, groups, massive, terminal_grammar
from api.services import price_alert_evaluator as ev
from api.services import watchlist_alert_service as wls
from api.services.cache import TTLCache
from api.services.screener import live_tier, snapshot_builder  # noqa: F401

ET = ZoneInfo("America/New_York")
_real_datetime = _datetime.datetime

NEW_YEARS_DAY = "2027-01-01"          # a Friday
MONDAY_AFTER = "2027-01-04"
#: The last trade of Thursday evening, 20:00 New York, in nanoseconds: what the vendor still had on the holiday.
LAST_TRADE_NS = 1_798_765_200_060_000_000


def _vendor(close, prev_close, last, *, o=None, h=None, low=None, v=1_000_000, t=LAST_TRADE_NS):
    """One ticker as the vendor answers it. On a holiday its day is still the session that ran last."""
    return {"day": {"o": o or close, "h": h or close, "l": low or close, "c": close, "v": v},
            "prevDay": {"c": prev_close, "v": v}, "lastTrade": {"p": last, "t": t}, "min": {},
            "todaysChange": round(last - prev_close, 4), "todaysChangePerc": round((last / prev_close - 1) * 100, 4)}


#: SPY as it stood on the morning of 2027-01-01 (read from the live site at 4:06 AM).
SPY = _vendor(723.41, 729.61, 722.47, o=728.30, h=729.18, low=718.71, v=65_499_534)


@pytest.fixture
def at(monkeypatch):
    """Sets New York's clock for everything asked here. (Most readers import `datetime` when they are called; the price
    rows hold a name of their own.)"""
    def set_to(day, clock):
        then = _real_datetime.fromisoformat(f"{day}T{clock}").replace(tzinfo=ET)

        class Frozen(_real_datetime):
            @classmethod
            def now(cls, tz=None):
                return then.astimezone(tz) if tz else then.replace(tzinfo=None)

        monkeypatch.setattr(_datetime, "datetime", Frozen)
        monkeypatch.setattr(lp, "datetime", Frozen)
        return then
    return set_to


@pytest.fixture
def vendor(monkeypatch):
    """The real client over an answer set by the test: {symbol: what the vendor says}. The caches start empty."""
    answer = {"SPY": SPY}
    monkeypatch.setenv("MASSIVE_API_KEY", "not-a-key")
    client = massive._MassiveRestClient()

    def batch(path, **_kw):
        asked = path.split("tickers=")[1].split("&")[0].split(",")
        return {"status": "OK", "tickers": [dict(json.loads(json.dumps(answer[s])), ticker=s) for s in asked if s in answer]}

    def get(url, **kw):
        if "tickers=" in url:
            return batch(url)
        return {"status": "OK", "ticker": dict(answer[url.split("/tickers/")[1].split("?")[0]])}

    monkeypatch.setattr(client, "_typed_get", batch)
    monkeypatch.setattr(client, "_get", get)
    monkeypatch.setattr(massive, "_get_client", lambda: client)
    monkeypatch.setattr(lp, "_get_client", lambda: client)
    monkeypatch.setattr(lp, "cache", TTLCache())
    monkeypatch.setattr(lp, "_session_closes", lambda: ({"SPY": 723.41}, {"SPY": 729.61}))
    monkeypatch.setattr(lp, "_warm_extended_volumes_async", lambda tickers: None)
    monkeypatch.setattr(lp, "_share_fetched", lambda rows: None)
    for memo in ("_EXT_LAST", "_EXT_LAST_FRESH", "_EXVOL_LAST", "_EXSESS_LAST"):
        monkeypatch.setattr(lp, memo, {})
    return answer


def _clock_without_a_calendar():
    """`_detect_session` as it was until 2027-01-01."""
    now = _datetime.datetime.now(ET)
    hour_min = now.hour * 100 + now.minute
    if now.weekday() >= 5 or hour_min < 400 or hour_min >= 1600:
        return "post_market"
    return "pre_market" if hour_min < 930 else "regular"


@pytest.fixture(params=["before", "now"])
def clock(request, monkeypatch):
    if request.param == "before":
        monkeypatch.setattr(massive, "_detect_session", _clock_without_a_calendar)
        monkeypatch.setattr(lp, "_detect_session", _clock_without_a_calendar)
    return request.param


def _row(sym="SPY"):
    """The row a page gets that asks now (past the seconds the last answer is kept)."""
    lp.cache.clear()
    return lp.get_live_prices(sym)[sym]


# ── the clock itself ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("day,clock_time,session", [
    (NEW_YEARS_DAY, "07:00", "post_market"), (NEW_YEARS_DAY, "12:00", "post_market"), (NEW_YEARS_DAY, "18:00", "post_market"),
    ("2027-01-18", "07:00", "post_market"), ("2027-01-18", "12:00", "post_market"),       # a holiday on a Monday
    # A half day is a session. ⚠️ Its close at 13:00 is not known here: until 16:00 it reads as regular, as it always has.
    ("2026-11-27", "12:59", "regular"), ("2026-11-27", "13:01", "regular"), ("2026-11-27", "17:00", "post_market"),
    (MONDAY_AFTER, "03:59", "post_market"), (MONDAY_AFTER, "04:00", "pre_market"), (MONDAY_AFTER, "09:29", "pre_market"),
    (MONDAY_AFTER, "09:30", "regular"), (MONDAY_AFTER, "15:59", "regular"), (MONDAY_AFTER, "16:00", "post_market"),
    ("2027-01-02", "12:00", "post_market"),                                               # a Saturday
])
def test_the_session_at(at, day, clock_time, session):
    at(day, clock_time)
    assert massive._detect_session() == session


def test_the_calendar_is_asked_without_loading_the_chart_module():
    """Small services take a snapshot too. The holidays come from the calendar's own file, never through `bars_fetch`
    (the chart module, a large import that also imports this one)."""
    import subprocess
    import sys
    # (Both: at a weekend the first one answers before it comes to the calendar.)
    code = ("import sys; from api.services import massive; massive._detect_session(); massive._today_et_is_a_trading_day(); "
            "print('api.services.bars_fetch' in sys.modules)")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert out.stdout.strip() == "False", out.stderr[-500:]


# ── a price row ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("clock_time,before", [
    ("07:00", {"market_session": "pre_market", "price": 723.41, "rth_close": 729.61, "ext_price": 722.47}),
    ("12:00", {"market_session": "regular", "price": 722.47, "rth_close": None, "ext_price": None}),
    ("18:00", {"market_session": "post_market", "price": 723.41, "rth_close": 723.41, "ext_price": 722.47}),
])
def test_a_row_says_one_thing_all_day(at, vendor, clock, clock_time, before):
    at(NEW_YEARS_DAY, clock_time)
    now = {"market_session": "post_market", "price": 723.41, "rth_close": 723.41, "ext_price": 722.47}
    row = _row()
    assert {k: row[k] for k in now} == (before if clock == "before" else now)
    if clock == "now":
        assert (row["change"], row["change_pct"], row["prev_close"]) == (-6.2, -0.8498, 729.61)
        assert row["ext_session"] == "post_market" and row["ext_fresh"] is True and row["overnight"] is False
        assert row["volume"] == row["rth_volume"] == 65_499_534


@pytest.mark.parametrize("clock_time", ["00:30", "04:06", "09:31", "12:00", "16:01", "20:10", "23:59"])
def test_a_day_the_vendor_has_already_emptied_reads_the_same_at_any_hour(at, vendor, clock_time):
    """On the first two holidays with overnight trading (2026-12-25, 2027-01-01) the vendor's day stood still. No Monday
    holiday has come yet. Should its day be empty by then, as it is every night from 21:00, Friday's close is still the
    price: it was put back at night only, and from 4:00 to 20:00 Friday evening's last trade was the price, its volume 0."""
    friday_1959 = int(_real_datetime(2027, 1, 15, 19, 59, tzinfo=ET).timestamp()) * 1_000_000_000
    vendor["SPY"] = {"day": {"o": 0, "h": 0, "l": 0, "c": 0, "v": 0}, "prevDay": {"c": 723.41, "v": 65_499_534},
                     "lastTrade": {"p": 722.47, "t": friday_1959}, "min": {}, "todaysChange": -0.94, "todaysChangePerc": -0.1299}
    at("2027-01-18", clock_time)
    row = _row()
    assert (row["price"], row["change"], row["change_pct"], row["rth_close"]) == (723.41, -6.2, -0.8498, 723.41)
    assert (row["volume"], row["ext_price"], row["ext_fresh"]) == (65_499_534, 722.47, True)
    if "04:00" <= clock_time < "20:00":
        assert row["overnight"] is False


def test_a_closed_day_is_asked_for_no_volume_of_its_own(at, vendor, monkeypatch):
    """There are no bars for such a day, and an empty answer is not kept: every new row asked the vendor again. (Sunday
    evening is asked for: its overnight trading belongs to Monday.)"""
    asked = []
    monkeypatch.setattr(lp, "_warm_extended_volumes_async", lambda tickers: asked.append((day, clock_time)))
    for day, clock_time in ((NEW_YEARS_DAY, "07:00"), (NEW_YEARS_DAY, "12:00"), (NEW_YEARS_DAY, "18:00"), ("2027-01-02", "12:00"),
                            ("2027-01-03", "20:30"), (MONDAY_AFTER, "08:00"), (MONDAY_AFTER, "17:00")):
        at(day, clock_time)
        _row()
    assert asked == [("2027-01-03", "20:30"), (MONDAY_AFTER, "08:00"), (MONDAY_AFTER, "17:00")]


@pytest.mark.parametrize("day,clock_time,began", [
    (NEW_YEARS_DAY, "07:00", "2026-12-31"), (NEW_YEARS_DAY, "18:00", "2026-12-31"),
    ("2027-01-18", "18:00", "2027-01-15"), ("2027-01-19", "02:00", "2027-01-15"),         # the Monday holiday and its night
    ("2027-01-19", "17:00", "2027-01-19"), ("2027-01-20", "02:00", "2027-01-19"),         # an ordinary evening and night
])
def test_the_after_hours_session_began_on_the_last_day_that_traded(day, clock_time, began):
    """A holiday has no evening of its own: from 16:00 on, the last trade of the evening before would have counted as old."""
    now = _real_datetime.fromisoformat(f"{day}T{clock_time}").replace(tzinfo=ET)
    assert lp._ext_session_start("post_market", now) == _real_datetime.fromisoformat(f"{began}T16:00").replace(tzinfo=ET).timestamp()


# ── price alerts: none twice, none lost ───────────────────────────────────────

@pytest.fixture
def sent(tmp_path, monkeypatch, vendor):
    """A member with alerts of their own. Returns what went out to them: [(alert id, price)]."""
    path = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(path))
    monkeypatch.setattr(auth_db, "_DB_PATH", str(path))
    auth_db.init_db()
    conn = auth_db.get_connection()
    conn.execute("INSERT INTO users (id, email, password_hash) VALUES (?,?,?)", ("u1", "u1@local.test", "x"))
    conn.commit()
    conn.close()
    out = []

    def deliver(alert, price, **_kw):
        out.append((alert["id"], price))
        return {"claimed": True, "channels": {}, "channels_ok": 1, "channels_failed": 0, "errors": {}}

    monkeypatch.setattr(wls, "_deliver_alert", deliver)
    monkeypatch.setattr(wls, "run_alert_check", wls._check_prices)           # (the same check, not on a thread of its own)
    return out


def _holiday_then_monday(at, vendor, sym, monday):
    """A page polls `sym` at 7:00, 12:00 and 18:00 on the holiday and on Monday a minute after the open."""
    for clock_time in ("07:00", "12:00", "18:00"):
        at(NEW_YEARS_DAY, clock_time)
        _row(sym)
    at(MONDAY_AFTER, "09:31")
    vendor[sym] = monday
    _row(sym)


def test_an_alert_waits_for_the_market_and_is_not_lost(at, vendor, sent, clock):
    """Only Thursday evening's last trade (722.47) stands below 723, and no alert is judged by an evening trade. Before, it
    went off at noon on a day without any trading. Now it goes off on Monday, at Monday's price."""
    a = wls.create_alert("u1", "SPY", 723.0, "below")
    _holiday_then_monday(at, vendor, "SPY", _vendor(722.90, 723.41, 722.90))
    assert sent == [(a["id"], 722.47 if clock == "before" else 722.90)]


def test_an_every_time_alert_goes_off_once_on_a_holiday(at, vendor, sent, clock):
    """The price never moved, only the word for the hour: 100.40 at the close, 99.50 as the evening's last trade. Before, the
    row gave one, then the other, then the first again, and the alert went off twice on a closed day."""
    vendor["HOLI"] = _vendor(100.40, 98.00, 99.50)
    wls.create_alert("u1", "HOLI", 100.0, "above", repeat=True)
    _holiday_then_monday(at, vendor, "HOLI", _vendor(100.60, 100.40, 100.60))
    assert [price for _, price in sent] == ([100.40, 100.40] if clock == "before" else [100.40])


def test_an_alert_the_close_had_already_passed_goes_off_once(at, vendor, sent, clock):
    a = wls.create_alert("u1", "SPY", 723.0, "above")
    _holiday_then_monday(at, vendor, "SPY", _vendor(725.00, 723.41, 725.00))
    assert sent == [(a["id"], 723.41)]


def test_a_days_move_is_the_sessions_and_not_the_evenings(at, vendor, sent, clock):
    """SPY closed 0.85% down and was 0.98% down in the evening. "Down 0.9%" is true of the evening only."""
    a = wls.create_alert("u1", "SPY", 0.9, "below", alert_type=wls.PCT_MOVE)
    _holiday_then_monday(at, vendor, "SPY", _vendor(716.00, 723.41, 716.00))
    assert sent == [(a["id"], 722.47 if clock == "before" else 716.00)]


def test_the_scheduled_check_asks_for_no_price_on_a_holiday(at, sent, clock, monkeypatch):
    """Nothing changes here: this loop has always asked the calendar itself."""
    monkeypatch.setenv(ev.FLAG, "1")
    ev._reset_for_tests()
    wls.create_alert("u1", "SPY", 723.0, "below")
    asked = []
    for day, clock_time in ((NEW_YEARS_DAY, "07:00"), (NEW_YEARS_DAY, "12:00"), (NEW_YEARS_DAY, "18:00"), (MONDAY_AFTER, "04:00")):
        at(day, clock_time)
        r = ev.run_cycle(lambda syms: asked.append((day, clock_time)) or {}, 1000.0)
        assert r["skipped"] == ("market_closed" if day == NEW_YEARS_DAY else None)
    assert asked == [(MONDAY_AFTER, "04:00")] and sent == []


def test_the_alert_comparison_reads_the_same_price_either_way(at, vendor, clock):
    """`price_level_projection` and `position_risk_projection` take `price` from this snapshot. It never asked the hour."""
    for clock_time in ("07:00", "12:00", "18:00"):
        at(NEW_YEARS_DAY, clock_time)
        assert massive._get_client().get_batch_rich_snapshots(["SPY"])["SPY"]["price"] == 723.41


# ── everyone else who asks what session it is ─────────────────────────────────

def test_a_ticker_named_in_the_room_is_marked_at_the_close(at, vendor, clock):
    at(NEW_YEARS_DAY, "12:00")
    assert community_marks.prices_now(["SPY"]) == {"SPY": 722.47 if clock == "before" else 723.41}


def test_a_ranked_group_says_after_hours(at, clock):
    at(NEW_YEARS_DAY, "12:00")
    assert groups._ranked_as_of() == ("regular" if clock == "before" else "post_market")


def test_the_screeners_live_sweep_stays_off(at, clock, monkeypatch):
    """Nothing changes here either: the sweep has asked the calendar itself since 2026-12-25. Its stop for a day on which
    nobody traded stays: a closure no calendar knows yet (a day of mourning) still reads as regular."""
    monkeypatch.setattr(live_tier, "enabled", lambda: True)
    monkeypatch.setattr(live_tier, "_drop_closed_day_rows", lambda: None)
    at(NEW_YEARS_DAY, "12:00")
    receipt = live_tier.run_sweep()
    assert receipt["skipped_reason"] == "not_regular_session"
    assert receipt["session"] == ("regular" if clock == "before" else "post_market")
    assert live_tier.closing_pass_due() is False
    assert live_tier._abort_reason(matched=100, traded=0) == "not_a_trading_session"


def test_the_terminals_move_is_the_sessions(at, vendor, clock):
    at(NEW_YEARS_DAY, "12:00")
    assert terminal_grammar._live_change("SPY")[0] == (-0.9786 if clock == "before" else -0.8498)


@pytest.mark.parametrize("clock_time,before", [("07:00", ("pre", 722.47)), ("12:00", None), ("18:00", ("post", 722.47))])
def test_discords_chart_calls_the_evening_trade_after_hours(at, vendor, clock, clock_time, before):
    at(NEW_YEARS_DAY, clock_time)
    assert discord_interactions.fetch_ext_quote("SPY") == (before if clock == "before" else ("post", 722.47))


def test_the_days_candle_keeps_its_close(at, vendor, clock):
    """(No page saw the wrong one: `todays_daily_bar`, its only reader, refuses a holiday.)"""
    at(NEW_YEARS_DAY, "12:00")
    assert massive._get_client().get_todays_daily_ohlcv("SPY")["c"] == (722.47 if clock == "before" else 723.41)
    assert massive.todays_daily_bar("SPY") is None


def test_the_extended_movers_say_after_hours(at, vendor, clock, monkeypatch):
    monkeypatch.setattr(massive, "cache", TTLCache())
    monkeypatch.setattr(massive._get_client(), "get_top_movers", lambda direction, limit: [])
    at(NEW_YEARS_DAY, "12:00")
    assert massive.get_extended_movers()["session"] == ("regular" if clock == "before" else "post_market")
