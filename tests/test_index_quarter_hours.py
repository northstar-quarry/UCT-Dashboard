"""An index's 15 and 30 minute copies are made of its 5 minute one (`index_bars._sum_up`, 2027-01-02). Every price is made up.

The made-up Yahoo makes the candles of each timeframe from the same prices, each on its own, as late as the real one is.

  Q1  what is made is what Yahoo itself would have answered at that moment, number for number: all seven indices, the first and the
      last candle of a day, a half day, a long weekend, ^VIX's night and the holiday it trades on. ⛔ Without the live price every
      candle in it that is over is final
  Q2  ⛔ one 5 minute candle missing, wherever it is: of today nothing is made; an earlier day stays the stored copy's own, when that
      was read after the day had settled, and otherwise nothing is made either
  Q3  ⛔ nothing of a Yahoo that is later than it ever is, of an ETF in the index's place, or of a copy no newer than the one stored
  Q4  the warm pass keeps both current without one read more, and the next chart does not wait
  Q5  the two ends of a day: ⛔ the last candle is not made before its closing price is in, which comes later than any other price;
      ⛔ nothing is made of a copy that was read before Yahoo had the first one
"""
import datetime as dt
import functools
import random
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from api import index_bars
from api.services import fmp_client, index_live
from api.services.cache import cache

ET = ZoneInfo("America/New_York")
NAMES, TFS = tuple(index_bars.INDEX_MAP), ("5", "15", "30")
#: The 24th closes at 13:00, the 25th is a holiday, then a weekend. On 2026-11-26 the exchange is closed and ^VIX trades until 11:30.
D21, D22, D23, D24, D28 = (dt.date(2026, 12, d) for d in (21, 22, 23, 24, 28))
N25, N26, N27, N30 = (dt.date(2026, 11, d) for d in (25, 26, 27, 30))
SECONDS = {"5m": 300, "15m": 900, "30m": 1800}


def at(d, hm, s=0):
    return int(dt.datetime.combine(d, dt.time.fromisoformat(hm), ET).timestamp()) + s


@functools.lru_cache(maxsize=None)
def prices(sym, d):
    """One every 20 seconds of the day: (second, price, volume)."""
    rng, opens, closes = random.Random(f"{sym} {d}"), at(d, "09:30"), at(d, "13:00" if d in (D24, N27) else "16:00")
    if sym == "^VIX":
        opens, closes = at(d, "03:15"), at(d, "11:30") if d == N26 else closes + 900
    elif d == N26:
        return []
    cents, out = 500000, []
    for t in range(opens, closes, 20):
        cents += rng.randrange(-40, 41)
        out.append((t, cents / 100, rng.randrange(900)))
    if sym == "^VIX" and d in (D24, N26, N27):           # (the closing price: a candle of its own)
        out.append((closes + 1, cents / 100, 0))
    return out


def yahoo(sym, step, until, days, missing=()):
    """The candles of `step` seconds from the prices up to `until`."""
    rows = {}
    for d in days:
        for t, p, n in prices(sym, d):
            start = t - t % step
            if t > until or start in missing:
                continue
            if start not in rows:
                rows[start] = {"t": start, "o": p, "h": p, "l": p, "c": p, "v": 0}
            b = rows[start]
            b["h"], b["l"], b["c"], b["v"] = max(b["h"], p), min(b["l"], p), p, b["v"] + n
    return list(rows.values())


@pytest.fixture(autouse=True)
def v(monkeypatch, tmp_path):
    """Yahoo, an FMP that has nothing, an empty store, one clock (`v.now`) and a live price that comes (`v.live`).
    `v.bell`: how many seconds after the bell an index's closing price, 1.23 above its last other one, is in the last candle."""
    v = SimpleNamespace(now=0.0, days=(D21, D22, D23, D24, D28), missing=set(), late={"^RUT": 900, "^VIX": 900}, others=66, asked=[],
                        fmp=[], live=True, bell={})

    def fetch(sym, interval, period, divisor):
        v.asked.append((sym, interval))
        rows = yahoo(sym, SECONDS[interval], v.now - v.late.get(sym, v.others), v.days, v.missing if interval == "5m" else ())
        for d in v.days if sym in v.bell else ():
            bell = at(d, "13:00" if d in (D24, N27) else "16:00")
            for b in rows if v.now >= bell + v.bell[sym] else ():
                if b["t"] == bell - SECONDS[interval]:
                    b["c"] = prices(sym, d)[-1][1] + 1.23
                    b["h"] = max(b["h"], b["c"])
        return [{k: x if k in "tv" else x / divisor for k, x in b.items()} for b in rows]

    clock = SimpleNamespace(time=lambda: v.now, monotonic=lambda: v.now, sleep=lambda s: None)
    monkeypatch.setattr(index_bars, "time", clock)
    monkeypatch.setattr(index_bars, "_fetch_yf", fetch)
    monkeypatch.setattr(index_bars, "_proxy_ratio", lambda *a: None)
    monkeypatch.setattr(index_bars, "_DISK_DIR", str(tmp_path))
    monkeypatch.setattr(index_bars, "_not_summed", {})
    monkeypatch.setattr(index_live, "mode", lambda: "on")
    monkeypatch.setattr(index_live, "held", lambda sym: [sym])
    monkeypatch.setattr(index_live, "coming", lambda minutes, now: v.live and len(minutes) == 1 and now == v.now)
    monkeypatch.setattr(index_bars, "_live_to_now", lambda sym, tf, entry, now: (
        v.live and index_live.mode() == "on" and entry.get("proxy") is not True))
    monkeypatch.setattr(index_bars, "_refresh_failed_at", {})
    monkeypatch.setattr(index_bars, "_bg_pool", SimpleNamespace(submit=lambda job: job()))
    monkeypatch.setattr(index_bars, "_opening_asks", {})
    monkeypatch.setattr(index_bars, "REFRESH_WAIT_S", 30.0)          # (a slow machine is no slow vendor)
    monkeypatch.setattr(fmp_client, "get_index_intraday", lambda *a, **k: v.fmp.append(a) or SimpleNamespace(value=[]))
    forget()
    yield v
    forget()
    assert not index_bars._bg_inflight


def forget(names=NAMES, tfs=TFS):
    for name in names:
        for tf in tfs:
            cache.invalidate(f"idxbars_{name}_{tf}")


def copy_of(name, tf):
    """The stored copy: the same in memory and on the disk."""
    held, disk = cache.get(f"idxbars_{name}_{tf}"), index_bars._load_disk(name, tf)
    assert held == disk, (name, tf)
    return held


def own(name, tf):
    """What Yahoo's own answer would be right now: (series, the repair's record)."""
    info = {}
    return index_bars._fetch_full_series(name, tf, info), info.get("repair")


def put(name, tf, entry):
    index_bars._store(name, tf, entry["series"], entry["proxy"], entry.get("repair"), saved_at=entry["saved_at"])


# ── Q1 ──────────────────────────────────────────────
MOMENTS = [(D22, "08:00", 0), (D22, "09:30", 40), (D22, "09:31", 30), (D22, "09:34", 59), (D22, "09:35", 10), (D22, "09:44", 50),
           (D22, "09:45", 30), (D22, "09:46", 30), (D22, "10:00", 20), (D22, "12:07", 0), (D22, "15:45", 5), (D22, "15:59", 30),
           (D22, "16:00", 30), (D22, "16:01", 30), (D22, "16:16", 0), (D22, "16:20", 10), (D22, "16:31", 0), (D22, "20:00", 0),
           (D24, "03:16", 30), (D24, "09:29", 0), (D24, "12:59", 30), (D24, "13:00", 30), (D24, "13:20", 10), (D24, "13:31", 0),
           (D24, "18:00", 0), (dt.date(2026, 12, 26), "12:00", 0), (D28, "04:00", 0), (D28, "09:31", 30), (D28, "11:11", 11)]


@pytest.mark.parametrize("name", NAMES)
def test_Q1_it_is_what_yahoo_itself_would_have_answered(v, name):
    seen = set()
    for d, hm, s in MOMENTS:
        v.now = float(at(d, hm, s))
        index_bars._refresh(name, "5")
        n, bell = index_bars._sum_up(name), at(d, "13:00" if d == D24 else "16:00")
        waits = bell <= v.now < bell + (3000 if name == "VIX" else 1200)          # (Q5: for the closing price)
        assert n == 2 or waits, (d, hm, s, index_bars._not_summed)
        for tf in ("15", "30"):
            made, where = copy_of(name, tf), f"{name} {tf} at {d} {hm}:{s:02d}"
            if waits and made["saved_at"] < v.now:
                continue
            assert (made["series"], made.get("repair")) == own(name, tf), where
            assert made["saved_at"] == copy_of(name, "5")["saved_at"] and made["proxy"] is False, where
            last = made["series"][-1]
            seen.add(at(d, "09:30") <= last["t"] and v.now < last["t"] + 60 * int(tf))          # a candle still running
            seen.add((last["t"] - at(d, "00:00")) // 60)
    last = 13 * 60 if name == "VIX" else 12 * 60 + 45                             # (the half day's)
    assert {True, False, 9 * 60 + 30, last} <= seen, "the first and the last candle of a day were among them"


@pytest.mark.parametrize("name, sure", [("SPX", 0.7), ("DJX", 0.7), ("RUT", 0.15), ("VIX", 0.15)])
@pytest.mark.parametrize("why", ["switched off", "hidden", "it has stopped"])
def test_Q1_without_the_live_price_every_candle_that_is_over_is_final(v, monkeypatch, name, sure, why):
    """Yahoo may lack the end of one that has just ended. Then nothing is made, and a chart asks Yahoo as before."""
    v.live = why != "it has stopped"
    monkeypatch.setattr(index_live, "mode", lambda: {"switched off": "off", "hidden": "watch", "it has stopped": "on"}[why])
    sym, divisor = index_bars.INDEX_MAP[name]
    final = {tf: {b["t"]: {k: x if k in "tv" else x / divisor for k, x in b.items()} for b in yahoo(sym, 60 * int(tf), 1e12, v.days)}
             for tf in ("15", "30")}
    made = asked = 0
    for now in range(at(D24, "09:20"), at(D24, "13:50"), 131):
        v.now = float(now)
        index_bars._refresh(name, "5")
        before = {tf: copy_of(name, tf) for tf in ("15", "30")}
        index_bars._sum_up(name)
        for tf in ("15", "30"):
            asked, entry = asked + 1, copy_of(name, tf)
            if entry == before[tf]:
                continue
            made += 1
            assert entry["saved_at"] == v.now and entry["series"] == own(name, tf)[0]
            for b in entry["series"]:
                assert b == final[tf][b["t"]] or b["t"] + 60 * int(tf) > now, (tf, dt.datetime.fromtimestamp(now, ET))
    assert asked == 248 and sure * asked < made < asked, made


def test_Q1_a_holiday_vix_trades_on(v):
    """On the day itself nobody says when it ends: nothing is made, a chart asks Yahoo as before. From the next session on it counts,
    when it has no gap."""
    v.days = (N25, N26, N27, N30)
    for d, hm, made in ((N26, "10:00", 0), (N26, "15:00", 0), (N27, "10:02", 2), (N30, "12:00", 2)):
        v.now = float(at(d, hm))
        index_bars._refresh("VIX", "5")
        assert index_bars._sum_up("VIX") == made, (d, hm)
        if made:
            assert all(copy_of("VIX", tf)["series"] == own("VIX", tf)[0] for tf in ("15", "30")), (d, hm)
            assert any(at(N26, "00:00") <= b["t"] < at(N27, "00:00") for b in copy_of("VIX", "15")["series"])
    for v.missing in ({at(N26, "03:15")}, {at(N26, "07:40")}):
        v.now += 60
        index_bars._refresh("VIX", "5")
        assert index_bars._sum_up("VIX") == 0 and index_bars._not_summed["VIX_30"] == "2026-11-26 is not whole"


# ── Q2 ──────────────────────────────────────────────
def due(name, now):
    sym = index_bars.INDEX_MAP[name][0]
    return [b["t"] for b in yahoo(sym, 300, now - (900 if sym in ("^RUT", "^VIX") else 66), (D21, D22, D23))]


@pytest.mark.parametrize("name", ["SPX", "RUT", "VIX"])
def test_Q2_one_candle_missing_wherever_it_is(v, name):
    v.now = float(at(D23, "11:40"))
    for tf in ("15", "30"):
        index_bars._refresh(name, tf)                    # Yahoo's own copies: read after the 22nd had settled
    held = {tf: copy_of(name, tf) for tf in ("15", "30")}
    v.now = float(at(D23, "11:52"))
    now, candles, made = {tf: own(name, tf)[0] for tf in ("15", "30")}, due(name, v.now), 0
    for t in candles:
        for tf in ("15", "30"):
            put(name, tf, held[tf])
        v.missing = {t}
        index_bars._refresh(name, "5")
        n, made = index_bars._sum_up(name), made + 1
        for tf in ("15", "30"):
            if t < at(D23, "00:00"):
                assert n == 2 and copy_of(name, tf)["series"] == now[tf], (t, tf)
            else:
                assert n == 0 and copy_of(name, tf) == held[tf], (t, tf)
    assert made > 170


@pytest.mark.parametrize("name", ["SPX", "VIX"])
@pytest.mark.parametrize("gap", ["a candle", "its last candle", "the whole day"])
def test_Q2_a_day_neither_copy_has_whole(v, name, gap):
    """The 15 and 30 minute copies were read at 15:50, with a candle still running: they vouch for nothing of that day."""
    v.now = float(at(D22, "15:50"))
    for tf in ("15", "30"):
        index_bars._refresh(name, tf)
    held = {tf: copy_of(name, tf) for tf in ("15", "30")}
    of_the_day = [t for t in due(name, at(D23, "03:00")) if t >= at(D22, "00:00")]
    v.missing = {"a candle": {of_the_day[40]}, "its last candle": {of_the_day[-1]}, "the whole day": set(of_the_day)}[gap]
    v.now = float(at(D23, "11:52"))
    index_bars._refresh(name, "5")
    assert index_bars._sum_up(name) == 0 and {tf: copy_of(name, tf) for tf in ("15", "30")} == held
    assert "2026-12-22" in index_bars._not_summed[f"{name}_15"]
    v.now, v.missing = v.now + 300, set()
    index_bars._refresh(name, "5")
    assert index_bars._sum_up(name) == 2 and index_bars._not_summed[f"{name}_15"] is None


@pytest.mark.parametrize("what", ["a hole of its own", "the ETF's bars"])
def test_Q2_a_stored_copy_that_cannot_vouch_for_the_day_either(v, what):
    """Read after the day had settled, and yet: Yahoo had the same hole on 15 minutes, or an ETF stood in for the index."""
    v.now = float(at(D23, "11:40"))
    for tf in ("15", "30"):
        index_bars._refresh("RUT", tf)
        whole = copy_of("RUT", tf)
        put("RUT", tf, dict(whole, proxy=True) if what == "the ETF's bars" else
            dict(whole, series=[b for b in whole["series"] if b["t"] != at(D22, "13:00")]))
    held, v.now, v.missing = {tf: copy_of("RUT", tf) for tf in ("15", "30")}, v.now + 720, {at(D22, "13:05")}
    index_bars._refresh("RUT", "5")
    assert index_bars._sum_up("RUT") == 0 and {tf: copy_of("RUT", tf) for tf in ("15", "30")} == held


def test_Q2_a_first_day_that_the_edge_of_sixty_days_cuts_is_left_out(v):
    v.now = float(at(D23, "11:52"))
    v.missing = {t for t in due("RUT", v.now) if t < at(D21, "11:10")}
    index_bars._refresh("RUT", "5")
    assert index_bars._sum_up("RUT") == 2
    assert copy_of("RUT", "15")["series"] == [b for b in own("RUT", "15")[0] if b["t"] >= at(D22, "00:00")]
    v.days, v.missing = (D23,), {at(D23, "09:30")}
    index_bars._refresh("RUT", "5")
    assert index_bars._summed("RUT", "15", copy_of("RUT", "5"), {}) == ([], set(), "no day is whole")


def test_Q2_a_day_the_second_vendor_filled(v, monkeypatch):
    """Yahoo lacks a 5 minute candle of the 22nd and FMP has that day, a cent higher: the 5 minute copy takes FMP's day. The 15 minute
    one keeps its own, of Yahoo's; and one whose own 22nd was filled by FMP says so again."""
    def fmp(sym, interval, first, last, **k):
        rows = [b for b in yahoo(sym, 300, 1e12, (D22,)) if interval == "5min" and first <= "2026-12-22" <= last]
        return SimpleNamespace(value=[{"date": dt.datetime.fromtimestamp(b["t"], ET).strftime("%Y-%m-%d %H:%M:%S"), "volume": b["v"],
                                       **{k: b[k[0]] + 0.01 for k in ("open", "high", "low", "close")}} for b in rows])
    monkeypatch.setattr(fmp_client, "get_index_intraday", fmp)
    v.now = float(at(D23, "11:40"))
    for tf in ("15", "30"):
        index_bars._refresh("NDX", tf)
    filled = dict(copy_of("NDX", "15"), repair=dict(copy_of("NDX", "15")["repair"], repaired=[
        {"d": "2026-12-22", "src": "fmp", "buckets": 26, "whole_day": True}]))
    for before, said in ((copy_of("NDX", "15"), []), (filled, filled["repair"]["repaired"])):
        put("NDX", "15", before)
        v.now, v.missing = float(at(D23, "11:52")), {at(D22, "10:05")}
        index_bars._refresh("NDX", "5")
        assert [r["d"] for r in copy_of("NDX", "5")["repair"]["repaired"]] == ["2026-12-22"]
        assert index_bars._sum_up("NDX") >= 1
        assert copy_of("NDX", "15")["series"] == own("NDX", "15")[0] and copy_of("NDX", "15")["repair"]["repaired"] == said


def test_Q2_candles_that_do_not_stand_where_they_belong(v):
    v.now = float(at(D23, "11:52"))
    index_bars._refresh("DJX", "5")
    good = copy_of("DJX", "5")
    s = good["series"]
    for wrong in (s + [s[-1]], s[:-2] + [s[-1], s[-2]], s[:-3] + [dict(s[-3], t=s[-3]["t"] + 60)] + s[-2:]):
        assert index_bars._summed("DJX", "15", dict(good, series=wrong), {}) == ([], set(), "2026-12-23 is not whole")
    rows, kept, why = index_bars._summed("DJX", "15", dict(good, series=[dict(s[0], t=at(D21, "09:25")), *s]), {})
    assert (rows[0]["t"], kept, why) == (at(D22, "09:30"), set(), None), "the first day alone is left out"
    assert index_bars._summed("DJX", "15", dict(good, series=[]), {}) == ([], set(), "no candles")


# ── Q3 ──────────────────────────────────────────────
@pytest.mark.parametrize("name, late, hm", [("SPX", 400, "09:45"), ("SPX", 220, "09:33"), ("DJX", 3600 * 20, "12:00"), ("RUT", 1400, "10:25"),
                                            ("VIX", 1400, "10:25")])
def test_Q3_nothing_of_a_yahoo_later_than_it_ever_is(v, name, late, hm):
    sym = index_bars.INDEX_MAP[name][0]
    usual, v.now = v.late.get(sym, v.others), float(at(D23, hm, 30))
    for v.late[sym], made in ((late, 0), (usual, 2)):
        index_bars._refresh(name, "5")
        assert index_bars._sum_up(name) == made, (name, v.late[sym], index_bars._not_summed)
    v.late[sym] = late
    forget((name,), ("15", "30"))


def test_Q3_neither_an_etf_nor_an_older_copy_nor_one_being_read(v):
    v.now = float(at(D23, "11:52"))
    index_bars._refresh("RUT", "5")
    good = copy_of("RUT", "5")
    put("RUT", "5", dict(good, proxy=True))
    assert index_bars._sum_up("RUT") == 0 and index_bars._load_disk("RUT", "15") is None
    put("RUT", "5", good)
    with index_bars._bg_lock:
        index_bars._claim_locked("RUT_15")
    assert index_bars._sum_up("RUT") == 1 and index_bars._load_disk("RUT", "15") is None and "RUT_15" in index_bars._bg_inflight
    index_bars._release("RUT_15")
    assert index_bars._sum_up("RUT") == 1, "the 30 minute one is as new as this already"
    newer = dict(copy_of("RUT", "15"), saved_at=good["saved_at"] + 1)
    put("RUT", "15", newer)
    assert index_bars._sum_up("RUT") == 0 and copy_of("RUT", "15") == newer


def test_Q3_a_copy_is_claimed_only_when_there_is_something_to_store(v, monkeypatch):
    """A chart that asks while it is claimed waits for it."""
    v.now, v.missing = float(at(D23, "11:52")), {at(D23, "10:05")}
    index_bars._refresh("SPX", "5")
    monkeypatch.setattr(index_bars, "_claim_locked", lambda key: pytest.fail(f"{key} claimed for nothing"))
    assert index_bars._sum_up("SPX") == 0 and index_bars._not_summed["SPX_15"] == "2026-12-23 is not whole"


def test_Q3_of_the_same_copy_nothing_is_made_twice(v, monkeypatch):
    v.now = float(at(D23, "11:52"))
    index_bars._refresh("SPX", "5")
    assert index_bars._sum_up("SPX") == 2
    monkeypatch.setattr(index_bars, "_summed", lambda *a: pytest.fail("summed up for nothing"))
    assert index_bars._sum_up("SPX") == 0


def test_Q3_yahoos_own_stored_in_the_meantime_stays(v, monkeypatch):
    v.now = float(at(D23, "11:52"))
    index_bars._refresh("SPX", "5")
    real, v.now = index_bars._summed, v.now + 3

    def meanwhile(sym, tf, five, held):
        made = real(sym, tf, five, held)
        index_bars._refresh(sym, tf)                     # by a chart's request
        return made

    monkeypatch.setattr(index_bars, "_summed", meanwhile)
    assert index_bars._sum_up("SPX") == 0
    assert all(copy_of("SPX", tf)["saved_at"] == v.now for tf in ("15", "30"))


def test_Q3_what_goes_wrong_leaves_the_copy_and_frees_it(v, monkeypatch, caplog):
    v.now = float(at(D23, "11:52"))
    index_bars._refresh("NDX", "5")
    monkeypatch.setattr(index_bars, "_repaired_and_joined", lambda *a: 1 / 0)
    assert index_bars._sum_up("NDX") == 0 and index_bars._load_disk("NDX", "15") is None
    assert "ZeroDivisionError" in caplog.text and not index_bars._bg_inflight


# ── Q4 ──────────────────────────────────────────────
def test_Q4_the_warm_pass_asks_for_nothing_more_and_the_next_chart_does_not_wait(v, monkeypatch, caplog):
    caplog.set_level("INFO", logger="index_bars")
    v.now = float(at(D23, "11:46"))
    stats = index_bars.warm_indices(("5",))
    assert stats == {"fetched": 7, "fresh": 0, "failed": 0, "summed": 14} and "'summed': 14" in caplog.text
    assert {i for _, i in v.asked} == {"5m"} and len(v.asked) == 7 and v.fmp == []
    v.now += 200
    for name in NAMES:
        for tf in ("15", "30"):
            for memory in (True, False):                 # (this process, and one that reads the copy from the disk)
                if not memory:
                    forget((name,), (tf,))
                answer = index_bars.fetch_index_bars(name, tf, 5000)
                assert (answer["refresh_state"], answer["refreshed_at"]) == ("fresh", v.now - 200), (name, tf, memory)
    assert len(v.asked) == 7, "nobody waited for Yahoo"
    monkeypatch.setattr(index_bars, "_sum_up", lambda sym: 0)
    v.now = float(at(D23, "12:16"))
    index_bars.warm_indices(("5",))
    index_bars.fetch_index_bars("SPX", "15", 5000)
    assert v.asked[-1] == ("^GSPC", "15m"), "without the sums the first to open it does"


def test_Q4_a_copy_that_a_chart_has_read_counts_too(v, monkeypatch):
    v.now = float(at(D23, "11:46"))
    index_bars.warm_indices(("5",))
    v.now += 290
    index_bars._refresh("SPX", "5")                       # by a chart's request
    v.now += 14
    asked = len(v.asked)
    assert index_bars.warm_indices(("5",)) == {"fetched": 6, "fresh": 1, "failed": 0, "summed": 14} and len(v.asked) == asked + 6
    assert copy_of("SPX", "15")["saved_at"] == copy_of("SPX", "5")["saved_at"] == v.now - 14
    assert index_bars.warm_indices(("5",)) == {"fetched": 0, "fresh": 7, "failed": 0, "summed": 0}
    assert "summed" not in index_bars.warm_indices(("15",)), "web asks Yahoo for its 15 minutes, as before"


def test_Q4_a_refresh_behind_an_answer_brings_them_along_and_nobody_waits_for_them(v, monkeypatch):
    v.now = float(at(D23, "11:52"))
    real, held = index_bars._sum_up, []
    monkeypatch.setattr(index_bars, "_sum_up", lambda sym: held.append("SPX_5" in index_bars._bg_inflight) or real(sym))
    index_bars._kick_bg_refresh("SPX", "5")
    assert held == [False], "the 5 minute copy is free before the others are made"
    assert copy_of("SPX", "30")["saved_at"] == copy_of("SPX", "5")["saved_at"] == v.now
    index_bars._kick_bg_refresh("SPX", "15")
    assert len(held) == 1


# ── Q5 ──────────────────────────────────────────────
@pytest.mark.parametrize("live", [True, False])
@pytest.mark.parametrize("d, hm", [(D23, "16:00"), (D24, "13:00")])
@pytest.mark.parametrize("name, late", [("SPX", 360), ("NDX", 360), ("RUT", 1080)])
def test_Q5_the_last_candle_of_a_day_is_not_made_before_its_closing_price_is_in(v, name, late, d, hm, live):
    """Made any sooner it would look finished: until 20 minutes after the bell a chart asks Yahoo, as before."""
    bell, v.live, v.bell = at(d, hm), live, {index_bars.INDEX_MAP[name][0]: late}
    v.now = bell + 3600.0
    final = {tf: own(name, tf)[0][-1] for tf in ("15", "30")}
    assert final["15"]["t"] == bell - 900 and final["30"]["c"] == final["15"]["c"]
    v.now = bell - 1.0
    assert own(name, "15")[0][-1]["c"] != final["15"]["c"]
    first = {}
    for s in range(-400, 2400, 65):
        v.now = float(bell + s)
        index_bars._refresh(name, "5")
        index_bars._sum_up(name)
        for tf in ("15", "30"):
            entry = copy_of(name, tf) or {"series": [], "saved_at": 0}
            if entry["saved_at"] >= bell and entry["series"][-1]["t"] == final[tf]["t"]:
                assert entry["series"][-1] == final[tf], (s, tf)
                first.setdefault(tf, s)
    assert first == {"15": 1225, "30": 1225}


def test_Q5_nothing_is_made_of_a_copy_read_before_yahoo_had_the_first_candle(v):
    v.live = False
    for hm, s, made in (("09:29", 30, 2), ("09:30", 7, 0), ("09:30", 40, 0), ("09:31", 10, 2)):
        v.now = float(at(D23, hm, s))
        index_bars._refresh("SPX", "5")
        assert index_bars._sum_up("SPX") == made, (hm, s)
    assert [b["t"] for b in copy_of("SPX", "15")["series"]][-2:] == [at(D22, "15:45"), at(D23, "09:30")]


@pytest.mark.parametrize("name, early, hm", [("SPX", "09:30", "09:33"), ("RUT", "09:44", "09:48")])
def test_Q5_a_chart_opened_after_a_pass_that_came_too_early_has_todays_first_candle(v, name, early, hm):
    v.live = False
    for pass_at in ("09:25", early):
        v.now = float(at(D23, pass_at, 50))
        index_bars.warm_indices(("5",))
    v.now = float(at(D23, hm))
    for tf in TFS:
        assert index_bars.fetch_index_bars(name, tf, 5000)["bars"][-1]["t"] == at(D23, "09:30"), tf
