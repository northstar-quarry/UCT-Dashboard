"""A week of an index carries its Monday (api/index_bars.py `_monday_weeks`, 2026-12-31).

⚰️ On the evening of 2026-12-31 the weekly charts of SPX, NDX, RUT, DJX, XSP and XND were dated on Sundays: asked for "10y", Yahoo cuts
the weeks from the first day of that range on when it is a January 1 (Sunday 2017-01-01). Asked from a start date on, it dates them on Mondays.

  W1 on that evening, the Monday after it, a leap day, a day after the clocks changed, and when the ten years begin on a Wednesday that is a
     January 1: every week under its Monday, once, with its own prices, ten years of them; the question names a Monday and no range
  W2 a week dated on the Saturday or Sunday before it gets its Monday; one cut on any other day is refused, and so is the answer; a last row alone on
     such a day is the running quote and is left to the day
  W3 ⛔ the first answer after the restart is Mondays under the new key, never Sundays under it: from the copy on disk (bars-api, web), from the memory
     web brings over a restart (`cache_snapshot`), and with nobody asked; an answer web hands on keeps the key it was made with
  W4 Yahoo cuts on another day all the same: the last good copy stays, and Monday's chart is that copy and the running week made from the day
  W5 the answer's `cache_key` names the six weekly series anew: a page that holds weeks under the older key replaces them whole
"""
import asyncio
import datetime as dt
import json
from types import SimpleNamespace

import orjson
import pandas as pd
import pytest

from api import index_bars
from api.routers import bars
from api.services import bar_contract, cache_snapshot, yf_util
from api.services.cache import TTLCache, cache
from tests.test_index_developing_bar import _Clock, _et, _fives, _utc_midnight

SIX = ("SPX", "NDX", "RUT", "DJX", "XSP", "XND")
EVE, MONDAY = dt.datetime(2026, 12, 31, 22, 30), dt.datetime(2027, 1, 4, 16, 0)      # UTC: that evening, and 11:00 in New York
DAY = dt.timedelta(days=1)


def price(d):
    """One session's prices: no two weeks alike."""
    n = d.toordinal()
    return {"o": 7000.0 + n % 97, "h": 7110.0 + n % 89, "l": 6890.0 - n % 83, "c": 7000.0 + n % 101, "v": 1000 + n % 7}


def weeks(first, last, cut):
    """The sessions (Monday to Friday) from `first` to `last` in blocks of seven days; `cut` is the first day of one of them."""
    blocks = {}
    for d in (first + n * DAY for n in range((last - first).days + 1)):
        if d.weekday() < 5:
            blocks.setdefault(cut + (d - cut) // (7 * DAY) * 7 * DAY, []).append(price(d))
    return [{"t": _utc_midnight(k.isoformat()), "o": p[0]["o"], "h": max(x["h"] for x in p), "l": min(x["l"] for x in p), "c": p[-1]["c"],
             "v": sum(x["v"] for x in p)} for k, p in blocks.items()]


def monday(d):
    return d - d.weekday() * DAY


@pytest.fixture
def yahoo(monkeypatch, tmp_path):
    """Yahoo as measured on 2026-12-31, every question noted; `y.cut`: the day it cuts its weeks on whatever is asked. An empty store."""
    y = SimpleNamespace(asked=[], cut=None, later=[])

    def pin(now):
        y.now = now.replace(tzinfo=dt.timezone.utc).timestamp()
        for m, name in ((index_bars, "time"), (bars, "_time"), (bar_contract, "_time")):
            monkeypatch.setattr(m, name, _Clock(y.now))
    y.pin = pin

    def download(sym, *, interval, period=None, start=None, **_kw):
        y.asked.append((sym, interval, period, start))
        if interval != "1wk":
            return None
        today = dt.datetime.fromtimestamp(y.now, dt.timezone.utc).date()
        if start:
            first, cut = dt.date.fromisoformat(start), monday(dt.date.fromisoformat(start))
        else:
            first = dt.date(today.year - int(period[:-1]), today.month, min(today.day, 28 if today.month == 2 else 31)) + DAY
            cut = first if (first.month, first.day) == (1, 1) else monday(first)
        rows = weeks(first, today, y.cut or cut)
        index = pd.DatetimeIndex([dt.datetime.fromtimestamp(b["t"], dt.timezone.utc).replace(tzinfo=None) for b in rows])
        return pd.DataFrame({k: [b[f] for b in rows] for k, f in (("Open", "o"), ("High", "h"), ("Low", "l"), ("Close", "c"), ("Volume", "v"))}, index=index)

    monkeypatch.setattr(yf_util, "download", download)
    monkeypatch.setattr(index_bars, "_DISK_DIR", str(tmp_path))
    monkeypatch.setattr(index_bars, "_refresh_failed_at", {})
    monkeypatch.setattr(index_bars, "_kick_bg_refresh", lambda sym, tf: y.later.append((sym, tf)))
    pin(EVE)
    keys = [f"idxbars_{sym}_{tf}" for sym in index_bars.INDEX_MAP for tf in ("D", "W", "5")]
    for k in keys:
        cache.invalidate(k)
    yield y
    for k in keys:
        cache.invalidate(k)


def dates(series):
    return [dt.datetime.fromtimestamp(b["t"], dt.timezone.utc).date() for b in series]


def serve(sym):
    return orjson.loads(bars.serve_bars(sym, tf="W", bars=600, since="", to="").body)


# ── W1 ──────────────────────────────────────────────────────────────
@pytest.mark.parametrize("now", [EVE, MONDAY, dt.datetime(2028, 2, 29, 21, 30), dt.datetime(2027, 3, 15, 15, 0), dt.datetime(2029, 12, 31, 22, 0)],
                         ids=lambda d: d.date().isoformat())
@pytest.mark.parametrize("sym", ["SPX", "DJX"])
def test_every_week_carries_its_monday(yahoo, sym, now):
    yahoo.pin(now)
    got, div = index_bars._fetch_full_series(sym, "W"), index_bars.INDEX_MAP[sym][1]
    (asked,), today = yahoo.asked, now.date()
    start = dt.date.fromisoformat(asked[3])
    assert asked[:3] == (index_bars.INDEX_MAP[sym][0], "1wk", None) and start.weekday() == 0
    assert 0 <= (today - start).days - 3652 < 8, "ten years, and the days to the Monday before"
    want = weeks(start, today, start)
    assert [d.weekday() for d in dates(got)] == [0] * len(want) and dates(got)[-1] == monday(today)
    assert got == [{"t": b["t"], **{k: b[k] / div for k in "ohlc"}, "v": b["v"]} for b in want]


def test_every_other_timeframe_is_asked_for_as_before(yahoo):
    others = [(i, p) for i, p in index_bars.PERIOD_MAP.items() if i != "1wk"]
    assert [index_bars._fetch_yf("^GSPC", i, p, 1.0) for i, p in others] == [[]] * len(others)
    assert yahoo.asked == [("^GSPC", i, p, None) for i, p in others] and ("1mo", "max") in others


# ── W2 ──────────────────────────────────────────────────────────────
@pytest.mark.parametrize("cut, ahead", [(dt.date(2016, 12, 26), 0), (dt.date(2016, 12, 25), 1), (dt.date(2016, 12, 24), 2)])
def test_a_week_dated_before_its_monday_gets_it(yahoo, cut, ahead):
    first, last = dt.date(2016, 12, 26), EVE.date()
    given, want = weeks(first, last, cut), weeks(first, last, first)
    assert [b["t"] + ahead * 86400 for b in given] == [b["t"] for b in want] and index_bars._monday_weeks(given) == want
    yahoo.cut = cut
    assert index_bars._fetch_yf("^GSPC", "1wk", "10y", 1.0) == want


@pytest.mark.parametrize("day", range(27, 31))                          # Tuesday to Friday
def test_weeks_cut_on_another_day_are_no_answer(yahoo, day):
    yahoo.cut = dt.date(2016, 12, day)
    assert index_bars._fetch_yf("^GSPC", "1wk", "10y", 1.0) == []
    assert index_bars._monday_weeks([]) == []


def test_the_running_quote_under_its_own_day_is_left_to_the_day():
    good = weeks(dt.date(2016, 12, 26), dt.date(2027, 1, 15), dt.date(2016, 12, 26))
    quote = dict(price(dt.date(2027, 1, 19)), t=_utc_midnight("2027-01-19"))          # the Tuesday after a holiday: the week's first session
    assert index_bars._monday_weeks(good + [quote]) == good
    assert index_bars._monday_weeks(good[:-1] + [quote, good[-1]]) == [], "only the last"


# ── W3, W4 ──────────────────────────────────────────────────────────
def store_days(now):
    """The daily up to the last session before `now`, and today's five-minute bars from the open on when there is a session."""
    last = dt.date(2026, 12, 31)
    days = [dict(price(d), t=_utc_midnight(d.isoformat())) for d in (last - n * DAY for n in range(40, -1, -1)) if d.weekday() < 5]
    index_bars._save_disk("SPX", "D", days, False, saved_at=now - 60)
    index_bars._save_disk("SPX", "5", _fives("2026-12-31", "09:30", "15:55") + (_fives("2027-01-04", "09:30", "10:50") if now > _et("2027-01-04T09:30:00") else []),
                          False, saved_at=now - 60)
    return days


@pytest.mark.parametrize("where", ["disk", "memory"])
@pytest.mark.parametrize("now, newest", [(EVE, "2026-12-28"), (MONDAY, "2027-01-04")], ids=["that evening", "Monday"])
def test_the_copy_held_from_that_evening_is_right_from_the_first_request_on(yahoo, tmp_path, now, newest, where):
    yahoo.pin(now)
    sundays = weeks(dt.date(2017, 1, 1), EVE.date(), dt.date(2017, 1, 1))
    assert dates(sundays)[-1] == dt.date(2026, 12, 27)
    sundays[-1]["c"] += 5.0                                             # (Yahoo's own close of the week, not the day's)
    saved_at = EVE.replace(tzinfo=dt.timezone.utc).timestamp() - 3600
    if where == "disk":
        index_bars._save_disk("SPX", "W", sundays, False, saved_at=saved_at)
    else:                                                               # the old process's memory, saved and restored as web does
        old, path = TTLCache(), str(tmp_path / "snapshot.json")
        old.set("idxbars_SPX_W", {"saved_at": saved_at, "series": sundays, "proxy": False}, ttl=86400)
        cache_snapshot.save(old, path)
        cache_snapshot.restore(cache, path)
        assert dates(cache.get("idxbars_SPX_W")["series"])[-1] == dt.date(2026, 12, 27), "the Sundays did come back"
    held = index_bars.held_index_bars("SPX", "W")
    assert {d.weekday() for d in dates(held)} == {0} and len(held) == len(sundays) == 522
    days, out = store_days(yahoo.now), serve("SPX")
    got = dates(out["bars"])
    assert out["cache_key"] == "b2:SPX:W:plain"
    assert all(b - a == 7 * DAY and b.weekday() == 0 for a, b in zip(got, got[1:])), "every week once, under its Monday"
    assert got[-1] == dt.date.fromisoformat(newest) and yahoo.asked == [], "and nobody was asked"
    if now == EVE:
        assert out["bars"][-1]["c"] == days[-1]["c"], "the week's close is the day's"
    else:
        five = _fives("2027-01-04", "09:30", "10:50")
        assert (out["bars"][-1]["o"], out["bars"][-1]["c"]) == (five[0]["o"], five[-1]["c"]), "the running week is made from the day"


def test_an_answer_handed_on_keeps_the_key_it_was_made_with(monkeypatch):
    """While one server still runs the older code, web hands on its Sundays: byte for byte, under the older key."""
    body = orjson.dumps({"ticker": "SPX", "tf": "W", "cache_key": "b1:SPX:W:plain", "bars": weeks(dt.date(2017, 1, 1), EVE.date(), dt.date(2017, 1, 1))})

    class Tier:
        async def get(self, url, params=None, headers=None):
            return SimpleNamespace(status_code=200, content=body, headers={"content-type": "application/json"})
    monkeypatch.setattr(bars, "_bars_proxy_client", Tier())
    assert asyncio.run(bars._proxy_bars_to_tier("SPX", "W", 600, "", "", 0, "http://tier")).body == body


def test_yahoo_cutting_on_another_day_leaves_the_last_good_copy_and_the_running_week(yahoo, tmp_path):
    good = index_bars._refresh("SPX", "W")
    stored = (tmp_path / "SPX_W.json").read_bytes()
    assert json.loads(stored)["series"] == good and dates(good)[-1] == dt.date(2026, 12, 28)
    yahoo.pin(MONDAY)
    yahoo.cut = dt.date(2017, 1, 4)                                     # a Wednesday
    store_days(yahoo.now)
    assert index_bars._refresh("SPX", "W") == [] and (tmp_path / "SPX_W.json").read_bytes() == stored
    out = serve("SPX")
    assert out["refresh_state"] == "failed"
    assert dates(out["bars"])[-2:] == [dt.date(2026, 12, 28), dt.date(2027, 1, 4)] and out["bars"][:-2] == good[-len(out["bars"]) + 1:-1]


# ── W5 ──────────────────────────────────────────────────────────────
def test_the_six_weekly_series_are_named_anew(yahoo):
    assert set(SIX) | {"VIX"} == set(index_bars.INDEX_MAP)
    assert {sym: bar_contract.cache_key(sym, "W") for sym in SIX} == {sym: f"b2:{sym}:W:plain" for sym in SIX}
    assert [bar_contract.cache_key(*k) for k in (("VIX", "W"), ("SPX", "D"), ("SPX", "M"), ("SPY", "W"))] == [
        "b1:VIX:W:plain", "b1:SPX:D:plain", "b1:SPX:M:plain", "b1:SPY:W:plain"]
    index_bars._refresh("SPX", "W")
    store_days(yahoo.now)
    assert serve("SPX")["cache_key"] == "b2:SPX:W:plain"
