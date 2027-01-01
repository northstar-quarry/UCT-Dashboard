"""VIX's hour is made from its half hours (api/index_bars.py `_vix_hours`, 2026-12-30).

Yahoo's 60m bars of ^VIX are the clock's hours (03:00, 04:00 ...), every other index's start at 09:30. A regular-hours chart leaves
out the 09:00 bar, which starts before the open, so VIX's 1h chart lacked the first half hour of every day.

  V1 a full day, a half day and a holiday: the hours from 09:30, each the two half hours of VIX's own 30m chart, the last one alone;
     the trades from the close on are in none of them
  V2 a day older than the half hours, and one the edge of their window cuts, keep the clock's hours: never both on one day
  V3 a day once made from half hours stays so when it leaves their window: day after day, over restarts, days without an answer from
     Yahoo, and answers that are cut or lack one of the two reads
  V4 no half hours answered: the stored copy stays, byte for byte, and says so; with nothing stored the clock's hours are served as before
  V5 a member's request waits for the half hours alone
  V6 a stored copy from before this is not answered: the first request reads again. Yahoo silent: that copy is still a chart
  V7 every other name and timeframe is Yahoo's own answer, asked once, and the extended 1h chart is made from the quarters
  V8 the answer's `cache_key` says that the rows are other ones than before, for this one series: a page that holds the older ones
     replaces them whole
"""
import datetime as dt
import json
import random
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from api import index_bars
from api.services import bar_contract, fmp_client
from api.services.cache import cache

ET = ZoneInfo("America/New_York")
OLD, CUT, MON, TUE, WED = (dt.date(2026, 10, 7), dt.date(2026, 10, 8), dt.date(2026, 12, 28), dt.date(2026, 12, 29),
                           dt.date(2026, 12, 30))
THANKSGIVING, HALF = dt.date(2026, 11, 26), dt.date(2026, 12, 24)
REGULAR = ["09:30", "10:30", "11:30", "12:30", "13:30", "14:30", "15:30"]


def at(d, hm):
    h, m = map(int, hm.split(":"))
    return int(dt.datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


def hm(t):
    return dt.datetime.fromtimestamp(t, ET).strftime("%H:%M")


def day_of(t):
    return dt.datetime.fromtimestamp(t, ET).date()


def bars(d, minutes, first="03:00", last="16:00"):
    """VIX of day `d` as Yahoo sends it at `minutes`: every bar from `first` to the one starting at `last`, each of its own prices."""
    out, t = [], at(d, first)
    while t <= at(d, last):
        i = (t - at(d, "00:00")) // 1800
        wave = (i * 7) % 11 / 10
        out.append({"t": t, "o": round(15 + wave, 2), "h": round(16.4 + wave, 2), "l": round(14.1 + wave / 2, 2),
                    "c": round(15.2 + wave, 2), "v": 0})
        t += minutes * 60
    return out


def clock_days(*days):
    return [b for d, *rest in days for b in bars(d, 60, *rest)]


def half_days(*days):
    return [b for d, *rest in days for b in bars(d, 30, *rest)]


def shape(series):
    assert all(a["t"] < b["t"] for a, b in zip(series, series[1:])), "in order, none twice"
    days = {}
    for b in series:
        days.setdefault(day_of(b["t"]), []).append(hm(b["t"]))
    return days


def regular(series, d, close="16:00"):
    """What a regular-hours chart draws of day `d` (app barTime.js `isRthBar`: 09:30 <= start < the day's close)."""
    return {hm(b["t"]): b for b in series if at(d, "09:30") <= b["t"] < at(d, close)}


@pytest.fixture(autouse=True)
def vendor(monkeypatch, tmp_path):
    """Yahoo as two lists a test fills, every ask noted; an empty store; the clock at `v.now`."""
    v = SimpleNamespace(asked=[], sent={"60m": [], "30m": []}, now=float(at(WED, "11:20")))

    def fetch(yahoo_sym, interval, period, divisor):
        v.asked.append((yahoo_sym, interval, period))
        return [dict(b) for b in v.sent.get(interval, [])]

    monkeypatch.setattr(index_bars, "_fetch_yf", fetch)
    monkeypatch.setattr(index_bars, "_proxy_ratio", lambda *a: pytest.fail("no ETF takes an index's place here"))
    monkeypatch.setattr(fmp_client, "get_index_intraday", lambda *a, **k: pytest.fail("no hole to ask the second vendor about"))
    monkeypatch.setattr(index_bars, "_DISK_DIR", str(tmp_path))
    monkeypatch.setattr(index_bars, "_refresh_failed_at", {})
    monkeypatch.setattr(index_bars, "_kick_bg_refresh", lambda sym, tf: v.asked.append(("later", sym, tf)))
    monkeypatch.setattr(index_bars, "time", SimpleNamespace(time=lambda: v.now, monotonic=lambda: v.now, sleep=lambda s: None))
    for tf in ("60", "1h"):
        cache.invalidate(f"idxbars_VIX_{tf}")
    yield v
    for tf in ("60", "1h"):
        cache.invalidate(f"idxbars_VIX_{tf}")


# ── V1 ──────────────────────────────────────────────────────────────
@pytest.mark.parametrize("d, last, close, hours", [
    (TUE, "16:00", "16:00", REGULAR),
    (HALF, "13:00", "13:00", REGULAR[:4]),
    (THANKSGIVING, "11:30", "16:00", REGULAR[:3]),          # (no session, and VIX runs to 11:30: its 30m chart draws it too)
])
def test_the_hours_start_at_the_open_and_are_the_half_hour_charts_own(vendor, d, last, close, hours):
    vendor.sent = {"60m": clock_days((d, "03:00", last[:2] + ":00")), "30m": half_days((d, "03:00", last))}
    series = index_bars._fetch_full_series("VIX", "60")
    got, half = regular(series, d, close), regular(vendor.sent["30m"], d, close)
    assert list(got) == hours
    for start, b in got.items():
        parts = [half[k] for k in half if at(d, start) <= half[k]["t"] < at(d, start) + 3600]
        assert b == {"t": at(d, start), "o": parts[0]["o"], "h": max(p["h"] for p in parts), "l": min(p["l"] for p in parts),
                     "c": parts[-1]["c"], "v": 0}, start
    assert [b["t"] for b in series] == sorted({b["t"] for b in series})
    if d == TUE:
        assert got["15:30"]["c"] == half["15:30"]["c"] != vendor.sent["30m"][-1]["c"], "the 16:00 to 16:15 trades are not in it"
        assert shape(series)[d] == [f"{h:02d}:00" for h in range(3, 10)] + REGULAR + ["16:00"]


# ── V2, V3 ──────────────────────────────────────────────────────────
def test_a_day_without_half_hours_keeps_the_clocks_and_no_day_has_both(vendor):
    vendor.sent = {"60m": clock_days((OLD,), (CUT,), (MON,), (TUE,), (WED, "03:00", "10:00")),
                   "30m": half_days((CUT, "11:30", "16:00"), (MON,), (TUE,), (WED, "03:00", "10:30"))}
    series = index_bars._fetch_full_series("VIX", "60")
    days = shape(series)
    clock = [f"{h:02d}:00" for h in range(3, 17)]
    assert days[OLD] == days[CUT] == clock
    assert [b for b in series if day_of(b["t"]) in (OLD, CUT)] == clock_days((OLD,), (CUT,)), "as Yahoo sent them"
    assert days[MON] == days[TUE] == clock[:7] + REGULAR + ["16:00"]
    assert days[WED] == clock[:7] + ["09:30", "10:30"]
    assert all(("10:00" in d) != ("09:30" in d) for d in days.values())


def test_before_the_open_today_is_the_clocks_hours_and_yesterday_from_the_open(vendor):
    vendor.now = float(at(WED, "08:10"))
    vendor.sent = {"60m": clock_days((TUE,), (WED, "03:00", "07:00")), "30m": half_days((TUE,), (WED, "03:00", "07:30"))}
    days = shape(index_bars._refresh("VIX", "60"))
    assert days[WED] == ["03:00", "04:00", "05:00", "06:00", "07:00"] and days[TUE][7:14] == REGULAR
    cache.invalidate("idxbars_VIX_60")
    vendor.asked = []
    index_bars.fetch_index_bars("VIX", "60", 5000)
    assert vendor.asked == [], "a restart now finds a copy made from the open, though its newest hours are the clock's"


@pytest.mark.parametrize("stored", ["09:00", "10:00"])
def test_a_stored_day_not_from_the_open_never_wins_over_a_newer_read(vendor, stored):
    """Yahoo has today's hours and none of its half hours: the stored copy of today, from before the open or on the clock's hours, is older."""
    vendor.sent = {"60m": clock_days((TUE,), (WED, "03:00", stored)), "30m": half_days((TUE,))}
    index_bars._refresh("VIX", "60")
    vendor.sent = {"60m": clock_days((MON,), (TUE,), (WED, "03:00", "11:00")), "30m": half_days((TUE,))}
    days = shape(index_bars._refresh("VIX", "60"))
    assert days[WED] == [f"{h:02d}:00" for h in range(3, 12)] and days[TUE][7:14] == REGULAR
    assert list(days) == [MON, TUE, WED], "a day the stored copy lacked is in its place"


def test_before_the_open_a_members_request_has_todays_newest_hours(vendor):
    vendor.now = float(at(WED, "06:20"))
    vendor.sent = {"60m": clock_days((TUE,), (WED, "03:00", "05:00")), "30m": half_days((TUE,), (WED, "03:00", "05:30"))}
    index_bars._refresh("VIX", "60")
    vendor.now, vendor.asked = float(at(WED, "08:20")), []
    vendor.sent = {"60m": [], "30m": half_days((TUE,), (WED, "03:00", "07:30"))}
    days = shape(index_bars.fetch_index_bars("VIX", "60", 5000)["bars"])
    assert (days[WED], vendor.asked) == (["03:00", "04:00", "05:00", "06:00", "07:00"], [("^VIX", "30m", "60d")])


def test_a_day_that_leaves_the_half_hours_window_stays_as_it_was_made(vendor):
    vendor.sent = {"60m": clock_days((OLD,), (MON,), (TUE,)), "30m": half_days((MON,), (TUE,))}
    first = index_bars._refresh("VIX", "60")
    vendor.sent = {"60m": clock_days((OLD,), (MON,), (TUE,), (WED,)), "30m": half_days((TUE,), (WED,))}
    vendor.now += 86400
    second = index_bars._refresh("VIX", "60")
    assert [b for b in second if day_of(b["t"]) != WED] == first
    assert shape(second)[WED][7:14] == REGULAR and "09:30" not in shape(second)[OLD]


def sessions(first, n):
    out, d = [], first
    while len(out) < n:
        if d.weekday() < 5 and d not in (dt.date(2026, 9, 7), dt.date(2026, 11, 26), dt.date(2026, 11, 27)):
            out.append(d)
        d += dt.timedelta(days=1)
    return out


@pytest.mark.parametrize("seed", range(4))
def test_the_window_moves_on_day_after_day_and_no_right_day_turns_back(vendor, seed):
    """60 sessions one after the other, Yahoo's half hours reaching 12 back. Every day several reads: a member's or the warm
    loop's, with a restart (memory gone, the disk stays), a silent day, a silent half, an answer cut at its edge in between."""
    r, days, window = random.Random(seed), sessions(dt.date(2026, 9, 14), 60), 12
    clock = [f"{h:02d}:00" for h in range(3, 17)]
    ever_right, seen = set(), {"silent": 0, "cut": 0, "restart": 0, "kept": 0}
    for i, today in enumerate(days[window:], window):
        silent = r.random() < 0.15
        seen["silent"] += silent
        for hour in sorted(r.sample(range(4, 24), 4)):
            vendor.now = float(at(today, f"{hour:02d}:{r.randrange(2, 60):02d}"))
            last, half, cut = min(16, hour - 1), days[i - window + 1:i], r.random() < 0.3
            seen["cut"] += cut
            vendor.sent = {
                "60m": [] if silent or r.random() < 0.1 else clock_days(*((d,) for d in days[:i]), (today, "03:00", f"{last:02d}:00")),
                "30m": [] if silent or r.random() < 0.1 else half_days(
                    (half[0], "11:30") if cut else (half[0],), *((d,) for d in half[1:]),
                    (today, "03:00", "16:00" if last == 16 else f"{last:02d}:30")),
            }
            if r.random() < 0.4:
                cache.invalidate("idxbars_VIX_60")                       # a restart: the disk stays
                seen["restart"] += 1
            if r.random() < 0.5:
                index_bars.fetch_index_bars("VIX", "60", 5000)
            else:
                index_bars._refresh("VIX", "60")
            held = shape((index_bars._load_disk("VIX", "60") or {}).get("series") or [])
            for d, rows in held.items():
                assert not {"10:00", "09:30"} <= set(rows), f"both kinds on {d}"
                if "09:30" in rows:
                    assert rows[7:14] == REGULAR[:len(rows[7:14])], d
                    ever_right.add(d)
                    seen["kept"] += d < half[0]
                assert d == today or ("09:30" in rows) == (d in ever_right), f"{d} turned back on {today}"
    vendor.sent = {"60m": clock_days(*((d,) for d in days)), "30m": half_days(*((d,) for d in days[-window:]))}
    whole = shape(index_bars._refresh("VIX", "60"))
    assert set(whole) >= set(days), "no day is lost"
    for d in days:
        assert whole[d] == (clock[:7] + REGULAR + ["16:00"] if d in ever_right | set(days[-window:]) else clock), d
    assert min(seen.values()) > 0, seen
    assert len(ever_right) >= 55, "NON-VACUITY: nearly five windows of days"


# ── V4 ──────────────────────────────────────────────────────────────
def test_no_half_hours_leaves_the_stored_copy_as_it_is(vendor, tmp_path):
    vendor.sent = {"60m": clock_days((MON,), (TUE,)), "30m": half_days((MON,), (TUE,))}
    held = index_bars._refresh("VIX", "60")
    file = (tmp_path / "VIX_60.json").read_bytes()
    vendor.sent = {"60m": clock_days((MON,), (TUE,), (WED,)), "30m": []}
    vendor.now += 4000
    assert index_bars._refresh("VIX", "60") == []
    assert (tmp_path / "VIX_60.json").read_bytes() == file
    out = index_bars.fetch_index_bars("VIX", "60", 5000)
    assert out["bars"] == held and out["refresh_state"] == "failed"


def test_no_half_hours_and_nothing_stored_is_the_clocks_hours_as_before(vendor):
    vendor.sent = {"60m": clock_days((MON,), (TUE,)), "30m": []}
    assert index_bars._refresh("VIX", "60") == vendor.sent["60m"]


# ── V5, V6 ──────────────────────────────────────────────────────────
def test_a_copy_from_before_this_is_not_answered_and_the_request_waits_for_one_read(vendor, tmp_path):
    old = clock_days((OLD,), (MON,), (TUE,), (WED, "03:00", "10:00"))
    index_bars._save_disk("VIX", "60", old, False)
    vendor.sent = {"60m": [], "30m": half_days((MON,), (TUE,), (WED, "03:00", "11:00"))}
    out = index_bars.fetch_index_bars("VIX", "60", 5000)
    days = shape(out["bars"])
    assert days[WED][7:] == REGULAR[:2] and days[TUE][7:14] == REGULAR and days[OLD] == [f"{h:02d}:00" for h in range(3, 17)]
    assert vendor.asked == [("^VIX", "30m", "60d")]
    assert out["refreshed_at"] == vendor.now and out["refresh_state"] == "fresh"
    assert index_bars.fetch_index_bars("VIX", "60", 5000)["bars"] == out["bars"] and len(vendor.asked) == 1, "...and once"
    assert json.loads((tmp_path / "VIX_60.json").read_text())["saved_at"] == vendor.now
    cache.invalidate("idxbars_VIX_60")
    assert index_bars.fetch_index_bars("VIX", "60", 5000)["bars"] == out["bars"] and len(vendor.asked) == 1, "from the disk too"


def test_no_other_stored_copy_is_looked_at(vendor):
    for sym, tf in (("SPX", "60"), ("VIX", "30")):
        index_bars._save_disk(sym, tf, clock_days((MON,), (TUE,)), False)
        assert index_bars._load_disk(sym, tf)["saved_at"] == vendor.now, (sym, tf)


def test_yahoo_silent_the_copy_from_before_is_still_a_chart(vendor):
    index_bars._save_disk("VIX", "60", clock_days((MON,), (TUE,), (WED, "03:00", "11:00")), False)
    out = index_bars.fetch_index_bars("VIX", "60", 5000)
    assert [hm(b["t"]) for b in out["bars"]][-2:] == ["10:00", "11:00"] and out["refresh_state"] == "failed"


def test_the_warm_loop_reads_both_and_a_first_request_with_nothing_stored_too(vendor):
    vendor.sent = {"60m": clock_days((OLD,), (TUE,)), "30m": half_days((TUE,))}
    index_bars.fetch_index_bars("VIX", "60", 5000)
    index_bars._refresh("VIX", "60")
    assert vendor.asked == [("^VIX", "60m", "730d"), ("^VIX", "30m", "60d")] * 2


# ── V7 ──────────────────────────────────────────────────────────────
@pytest.mark.parametrize("sym", sorted(index_bars.INDEX_MAP))
def test_every_other_name_and_timeframe_is_yahoos_own_answer(vendor, sym):
    yahoo_sym = index_bars.INDEX_MAP[sym][0]
    for tf in ("1", "5", "15", "30", "60"):
        if (sym, tf) == ("VIX", "60"):
            continue
        step, first, last = int(tf), "09:30", {"60": "15:30", "30": "15:30", "15": "15:45", "5": "15:55", "1": "15:59"}[tf]
        interval = index_bars.TF_MAP[tf]
        vendor.sent, vendor.asked = {interval: bars(MON, step, first, last) + bars(TUE, step, first, last)}, []
        assert index_bars._fetch_full_series(sym, tf) == vendor.sent[interval], (sym, tf)
        assert vendor.asked == [(yahoo_sym, interval, index_bars.PERIOD_MAP[interval])], (sym, tf)


def test_the_extended_hour_chart_is_made_from_the_quarters():
    assert (bar_contract.source_series("60", "eth"), bar_contract.source_series("60", "rth")) == ("15", "60")


# ── V8 ──────────────────────────────────────────────────────────────
def test_only_this_series_and_the_index_weeks_are_named_anew():
    names = [*index_bars.INDEX_MAP, "AAPL", "VIXY", "NASDAQ:NA"]
    keys = {(sym, tf, s): bar_contract.cache_key(sym, tf, s) for sym in names for tf in ("1", "5", "15", "30", "60", "D", "W", "M")
            for s in (None, "rth", "eth")}
    new = {k: v for k, v in keys.items() if v != f"b1:{k[0]}:{k[1]}:{bar_contract.grid_for(k[1], k[2])}"}
    weeks = {(sym, "W", s): f"b2:{sym}:W:plain" for sym in index_bars.INDEX_MAP if sym != "VIX" for s in (None, "rth", "eth")}
    assert new == {("VIX", "60", None): "b2:VIX:60:rth-tv", ("VIX", "60", "rth"): "b2:VIX:60:rth-tv", **weeks}   # (test_index_weeks.py)
    assert bar_contract.cache_key("vix", "60") == "b2:VIX:60:rth-tv"
