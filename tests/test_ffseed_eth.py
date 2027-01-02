"""The extended-hours device packs (api/services/ffseed_eth.py): the server's own rows, only on proof, dark by default,
and never able to touch or delay the packs of the day."""
from __future__ import annotations

import hashlib
import json
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.routers import bars as route          # imported before any test patches what it imports
from api.services import ffseed, ffseed_eth as eth
from api.services import ffseed_format as fmt

ET = ZoneInfo("America/New_York")
ASOF = date(2026, 11, 18)
NOW = datetime(2026, 11, 19, 1, 31, tzinfo=ZoneInfo("UTC"))      # 20:31 ET: the extended session is over
YES = lambda sym, tf: True


@pytest.fixture(autouse=True)
def _depth(monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "600")
    # these fixtures' sessions (2026-10 / 11) are older than the default junk floor (2026-12-11): every test but THE JUNK
    # FLOOR's own runs with none, as the packs were built before it; those set theirs
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "0")


def _days(n):
    out, d = [], ASOF
    while len(out) < n:
        if ffseed.is_trading_day(d):
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


def _rows(step, n_days, *, last_min=20 * 60):
    """Every `step`-minute bucket 04:00-20:00 ET: (t, o, h, l, c, v), volume 100 a minute."""
    out = []
    for i, d in enumerate(_days(n_days)):
        end = last_min if d == ASOF else 20 * 60
        for m in range(240, end, step):
            t = int(datetime(d.year, d.month, d.day, m // 60, m % 60, tzinfo=ET).timestamp())
            p = round(50 + i + m / 1000, 4)
            out.append((t, p, round(p + 0.5, 4), round(p - 0.5, 4), round(p + 0.1, 4), 100 * step))
    return out


DAYS = {"1": 2, "5": 6, "15": 45, "30": 22}


def _store(**over):
    return {(s, tf): _rows(int(tf), n) for s in ("AAA",) for tf, n in DAYS.items()} | over


def _fake_read(table):
    def read(sym, tf, count):
        rows = [dict(zip("tohlcv", r)) for r in table.get((sym, tf), [])][-count:]
        return rows, len(rows)
    return read


@pytest.fixture
def served(monkeypatch):
    """A stand-in bars.db behind the REAL serve read and formatter (tests/test_ffseed.py `stored`)."""
    from api.services import bars_fetch, bars_live_store, bars_sanitize, bars_sqlite
    rows = _store()
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda t, tf, n: list(rows.get((t.upper(), tf), [])[-n:]))
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda t, tf: (rows.get((t.upper(), tf)) or [[None]])[-1][0])
    for name, val in (("_needs_fresh", False), ("_maybe_kick_deepfill", None), ("_live_derive_on_read", None),
                      ("_live_derived_proof", None), ("_history_complete", True)):
        monkeypatch.setattr(bars_fetch, name, lambda *a, _v=val, **k: _v)
    monkeypatch.setattr(bars_live_store, "covered", lambda *a, **k: False)
    monkeypatch.setattr(bars_sanitize, "_schedule_store_repair", lambda *a, **k: None)
    monkeypatch.setattr(bars_sanitize, "_meta_cached", lambda t: None)
    return rows


def _build(read, **kw):
    kw = {"symbols": ["AAA"], "complete": YES, "series_from": lambda *a: None, "floor": lambda tf: 1, "now": NOW, **kw}
    return eth.build(ASOF, read=read, **kw)


def _of(packs, tf, sym="AAA"):
    return fmt.read_served(packs[tf], sym)


# ---- the rows are the server's ---------------------------------------------------------------

def test_every_row_is_the_api_bars_answers_own_pre_and_post_market_included(served):
    from api.services import bars_fetch
    _m, packs = _build(ffseed.store_read)
    for tf in ("1", "5", "15", "30"):
        want = json.loads(bars_fetch._get_bars_inner("AAA", tf, 600).body)["bars"][-600:]
        got = _of(packs, tf)
        assert len(got) == 600, tf
        assert [{k: b[k] for k in "tohlcv"} for b in got] == [{k: float(b[k]) if k != "t" else b[k] for k in "tohlcv"} for b in want], tf
        assert sum(not ffseed.is_rth_bar(b["t"]) for b in got) > 100, f"{tf}: NON-VACUITY, the extended rows are there"


def test_the_extended_60m_is_the_routes_own_answer(served, monkeypatch):
    from api.services import bars_fetch
    _m, packs = _build(ffseed.store_read)

    def impl(ticker, tf, count, since="", to="", warm=0, session=None):
        assert (tf, session) == ("15", "eth")
        rows = json.loads(bars_fetch._get_bars_inner(ticker, "15", count).body)["bars"]
        return route.PayloadResponse(content={"bars": rows})
    monkeypatch.setattr(route, "_serve_bars_impl", impl)
    want = route._payload_of(route._serve_eth_hourly("AAA", 600, "", "", 0))["bars"]
    got = _of(packs, "60")
    assert len(want) > 250 and len(got) == 600
    assert [{k: b[k] for k in "tohlcv"} for b in got[-len(want):]] == [{k: b[k] for k in "tohlcv"} for b in want]


def test_a_first_hour_read_in_part_is_dropped():
    rows = [dict(zip("tohlcv", r)) for r in _rows(15, 1)]
    whole = eth.eth_hours(rows, False)
    assert len(whole) == 16
    assert eth.eth_hours(rows[2:], True) == whole[1:], "the 04:00 hour holds two of its four quarters"
    assert eth.eth_hours(rows, True) == whole, "...and one that starts on the hour is whole"


# ---- only on proof ----------------------------------------------------------------------------

def test_what_is_not_proven_complete_is_left_out():
    _m, packs = _build(_fake_read(_store()), complete=lambda s, tf: tf != "15")
    assert set(packs) == {"1", "5", "30"}, "no 15m: no 15m and no 60m, which is made of it"
    _m, packs = _build(_fake_read(_store()), complete=lambda s, tf: tf != "5")
    assert set(packs) == {"15", "30", "60"}, "no 5m: nothing to hold the 1m to"


def test_a_symbol_that_stops_before_the_as_of_session_is_left_out():
    t = _store()
    day = int(datetime(ASOF.year, ASOF.month, ASOF.day, tzinfo=ET).timestamp())
    t[("AAA", "30")] = [r for r in t[("AAA", "30")] if r[0] < day]
    assert "30" not in _build(_fake_read(t))[1]


def _before_asof(t):
    """`t` with no row of the as-of session: a ticker that did not trade that day."""
    day = int(datetime(ASOF.year, ASOF.month, ASOF.day, tzinfo=ET).timestamp())
    return {k: [r for r in rows if r[0] < day] for k, rows in t.items()}


PREV = _days(2)[0]          # the session before the as-of one: the quiet ticker's last trade


def test_a_ticker_proven_quiet_on_the_as_of_session_is_packed_as_the_main_build_packs_it(monkeypatch):
    """⭐ (2026-12-13, the night sweep: 75 extended charts the x60 pack held and the y60 did not) The main build packs a
    symbol the post-close pass proved QUIET (ffseed.build_tf: its rows rightly end on an earlier day); these packs left
    every such one out, so an extended chart of a thin name always waited for the server."""
    t = _before_asof(_store())
    assert not _build(_fake_read(t))[1], "NON-VACUITY: without the proof, nothing (as before)"
    m, packs = _build(_fake_read(t), quiet=lambda s: PREV)
    assert set(packs) == set(eth.ETH_TFS), "every timeframe, the 1m too (2026-12-29: THE 1m; held to the proven 5m)"
    assert m["counts"]["1m_quiet"] == 1
    for tf in packs:
        got = _of(packs, tf)
        assert got and ffseed.session_ymd_of(got[-1], tf) == int(PREV.strftime("%Y%m%d")), tf
    assert [b["t"] for b in _of(packs, "1")] == [r[0] for r in t[("AAA", "1")]][-600:], "its every minute"
    _m, packs = _build(_fake_read(t), thin=lambda s: True)
    assert set(packs) == set(eth.ETH_TFS), "A THIN DAY: the same"
    monkeypatch.setenv("FFSEED_ETH_1M_PARTS", "0")
    m, packs = _build(_fake_read(t), quiet=lambda s: PREV)
    assert set(packs) == {"5", "15", "30", "60"} and m["counts"]["1m_quiet"] == 0, "the way back: the 1m never"


def test_a_quiet_proof_that_does_not_cover_the_rows_packs_nothing():
    t = _before_asof(_store())
    older = _days(3)[0]
    assert not _build(_fake_read(t), quiet=lambda s: older)[1], "rows after the proven last trade: not quiet"
    assert not _build(_fake_read(t), quiet=lambda s: ASOF)[1], "a trade ON the as-of day is no quiet day"
    assert not _build(_fake_read(t), quiet=lambda s: None, thin=lambda s: False)[1]


# ---- served delisted: never packed ------------------------------------------------------------

def test_a_symbol_the_server_answers_delisted_is_in_no_pack_at_any_timeframe(monkeypatch):
    """⛔ (2026-12-14) QUIET let a delisted ticker's last stored rows in (MAXN: 1,000 rows ending 2026-04-30): the device
    painted them, `/api/bars` answered `no_data reason=delisted` and the chart emptied. The main build's own rule
    (`ffseed._served_delisted`) leaves such a symbol out of every pack here too, counted under `skipped.delisted`."""
    t = _store()
    for s in ("MAXN", "CSGS"):
        for tf in DAYS:
            t[(s, tf)] = t[("AAA", tf)]
    t.update({k: v for k, v in _before_asof(t).items() if k[0] == "MAXN"})   # MAXN: rows end before the as-of session
    syms = ["AAA", "MAXN", "CSGS"]
    asked = []

    def served(universe):
        asked.append(sorted(universe))
        return ["MAXN", "CSGS"]
    kw = {"symbols": syms, "quiet": lambda s: PREV, "served_delisted": served, "trades_after": lambda s: False}
    m, packs = _build(_fake_read(t), **kw)
    assert asked == [sorted(syms)], "the main build's rule, asked over this build's universe"
    assert set(packs) == set(eth.ETH_TFS)
    for tf in packs:
        assert sorted(fmt.read_trailer(packs[tf])["symbols"]) == ["AAA"], f"{tf}: no delisted symbol packed"
    assert m["skipped"] == {"delisted": 2}
    # NON-VACUITY: the same rows with the switch off pack both (MAXN by its quiet proof, CSGS at every timeframe)
    monkeypatch.setenv("FFSEED_UNPACK_DELISTED", "0")
    m, packs = _build(_fake_read(t), **kw)
    assert m["skipped"] == {"delisted": 0}
    assert all("CSGS" in fmt.read_trailer(packs[tf])["symbols"] for tf in eth.ETH_TFS)
    assert all("MAXN" in fmt.read_trailer(packs[tf])["symbols"] for tf in eth.ETH_TFS)
    monkeypatch.delenv("FFSEED_UNPACK_DELISTED")
    # its trading-again check holds (a reused ticker that trades in this store stays packed), and any doubt packs it
    m, packs = _build(_fake_read(t), **{**kw, "trades_after": lambda s: s == "CSGS"})
    assert sorted(fmt.read_trailer(packs["5"])["symbols"]) == ["AAA", "CSGS"] and m["skipped"] == {"delisted": 1}
    m, packs = _build(_fake_read(t), **{**kw, "served_delisted": lambda u: 1 / 0})
    assert m["skipped"] == {"delisted": 0} and "MAXN" in fmt.read_trailer(packs["5"])["symbols"]


def test_the_default_gate_brings_the_pass_own_quiet_proof(monkeypatch):
    from api.services import ffseed_intraday
    seen = {}

    def quiet_day(asof, complete=None, **_):
        seen["complete"] = complete
        return lambda s: PREV
    monkeypatch.setattr(ffseed_intraday, "known_complete", lambda asof: YES)
    monkeypatch.setattr(ffseed_intraday, "quiet_day", quiet_day)
    monkeypatch.setattr(ffseed_intraday, "thin_day", lambda asof: (lambda s: False))
    _m, packs = eth.build(ASOF, read=_fake_read(_before_asof(_store())), symbols=["AAA"], series_from=lambda *a: None,
                          floor=lambda tf: 1, now=NOW)
    assert set(packs) == set(eth.ETH_TFS) and seen["complete"] is YES, "the gate's own proof, read once"


@pytest.mark.parametrize("why, hurt", [
    ("a minute of the newest 5m missing", lambda rows: rows[:-3] + rows[-2:]),
    ("the post-market not read yet", lambda rows: rows[:-200]),
    ("a minute past the proven 5m's newest bucket", lambda rows: rows + [(rows[-1][0] + 60, *rows[-1][1:])]),
])
def test_a_1m_whose_newest_bucket_is_not_the_proven_5ms_is_left_out(why, hurt):
    t = _store()
    m, packs = _build(_fake_read(t))
    assert "1" in packs and m["counts"]["1m_short"] == 0, "NON-VACUITY"
    t[("AAA", "1")] = hurt(t[("AAA", "1")])
    m, packs = _build(_fake_read(t))
    assert "1" not in packs and m["counts"]["1m_short"] == 1, why
    assert (m["counts"]["1m_cut"], m["counts"]["1m_quiet"]) == (0, 0)


# ---- the 1m, as far back as it is proven (2026-12-29) -----------------------------------------

def _bucket(t):
    return t // 300 * 300


DAY = 192                   # the 5m buckets of one session (04:00 to 20:00 ET) in these rows


def _without(rows, *back):
    """`rows` (1m) with one minute missing in the 5m bucket `back` buckets before the newest, for each of `back`."""
    buckets = sorted({_bucket(r[0]) for r in rows})
    gone = {buckets[-1 - k] + 60 for k in back}
    assert gone <= {r[0] for r in rows}, "NON-VACUITY: those minutes are there"
    return [r for r in rows if r[0] not in gone]


def test_a_short_bucket_cuts_the_1m_there_instead_of_dropping_it(monkeypatch):
    """⭐ 472 symbols of the whole build of 2026-12-25 had no extended 1m for ONE short 5m bucket in up to twelve sessions."""
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "1800")
    t, asked = _store(), []
    t[("AAA", "1")] = _without(t[("AAA", "1")], DAY + 18, DAY + 40)
    m, packs = _build(_fake_read(t), series_from=lambda s, tf, n: asked.append(tf) or 12345)
    got = _of(packs, "1")
    newest_short = t[("AAA", "5")][-1 - DAY - 18][0]
    assert [b["t"] for b in got] == [r[0] for r in t[("AAA", "1")] if r[0] >= newest_short + 300], "after the NEWEST one"
    assert len(got) == 5 * (DAY + 18) and m["counts"]["1m_cut"] == 1 and m["counts"]["1m_short"] == 0
    assert "1" not in asked and "series_from" not in fmt.read_trailer(packs["1"]), "a cut copy claims nothing"
    monkeypatch.setenv("FFSEED_ETH_1M_PARTS", "0")
    m, packs = _build(_fake_read(t))
    assert "1" not in packs and m["counts"]["1m_short"] == 1, "the way back: whole or none"


def test_a_cut_1m_that_begins_in_the_as_of_session_is_no_copy(monkeypatch):
    """Until its morning run the history lake ends with the session before: the page could join nothing below such a copy."""
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "1800")
    # a short bucket in the as-of session, its first one (04:00), and the last one of the session before: what is left
    # begins at 18:30, at 04:05 and at 04:00 of the as-of session
    for back, first in ((18, (18, 30)), (DAY - 1, (4, 5)), (DAY, (4, 0))):
        t = _store()
        t[("AAA", "1")] = _without(t[("AAA", "1")], back)
        left = eth.minutes_proven(*([dict(zip("tohlcv", r)) for r in t[("AAA", tf)]] for tf in ("1", "5")))
        at = datetime.fromtimestamp(left[0]["t"], ET)
        assert (at.date(), at.hour, at.minute) == (ASOF, *first), "NON-VACUITY"
        m, packs = _build(_fake_read(t))
        assert set(packs) == {"5", "15", "30", "60"} and (m["counts"]["1m_short"], m["counts"]["1m_cut"]) == (1, 0), back
    # ...one bucket earlier, and what is left holds the last bucket of the session before: a copy
    t = _store()
    t[("AAA", "1")] = _without(t[("AAA", "1")], DAY + 1)
    m, packs = _build(_fake_read(t))
    assert len(_of(packs, "1")) == 5 * (DAY + 1) and (m["counts"]["1m_short"], m["counts"]["1m_cut"]) == (0, 1)


def test_a_whole_1m_may_begin_in_the_as_of_session(monkeypatch):
    """Nothing was cut from it: a symbol listed that day, whose copy is its series."""
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "1800")
    t = _store()
    t = {key: [r for r in rows if r[0] >= t[("AAA", "1")][-5 * DAY][0]] for key, rows in t.items()}
    m, packs = _build(_fake_read(t))
    assert len(_of(packs, "1")) == 5 * DAY and (m["counts"]["1m_short"], m["counts"]["1m_cut"]) == (0, 0)


def test_a_cut_1m_of_a_young_series_never_states_its_start(monkeypatch):
    """Every stored minute is read here (`raw < n`), so only the cut keeps the copy from naming its first row the series'."""
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "1800")
    t = _store()
    day = t[("AAA", "1")][-5 * DAY - 120:]
    t[("AAA", "1")] = day
    t[("AAA", "5")] = [r for r in t[("AAA", "5")] if r[0] >= day[0][0]]
    sf = lambda s, tf, n: {"1": day[0][0]}.get(tf)
    assert fmt.read_trailer(_build(_fake_read(t), series_from=sf)[1]["1"])["series_from"] == {"AAA": day[0][0]}, "NON-VACUITY"
    t[("AAA", "1")] = _without(day, DAY + 5)
    _m, packs = _build(_fake_read(t), series_from=sf)
    assert len(_of(packs, "1")) == 5 * (DAY + 5) and "series_from" not in fmt.read_trailer(packs["1"])


def test_minutes_older_than_the_proven_5m_reaches_are_not_in_the_copy(monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "1800")
    t = _store()
    first = t[("AAA", "5")][-DAY - 20][0]
    t[("AAA", "5")] = [r for r in t[("AAA", "5")] if r[0] >= first]
    _m, packs = _build(_fake_read(t))
    got = _of(packs, "1")
    assert got[0]["t"] == first and len(got) == 5 * (DAY + 20), "the 5m holds nothing older to prove them by"


def test_a_quiet_day_proves_no_1m_that_lacks_the_last_days_trades():
    """The 5m of a quiet symbol ends with its last trade: a 1m without that last bucket is short, however quiet the day."""
    t = _before_asof(_store())
    t[("AAA", "1")] = t[("AAA", "1")][:-5]
    m, packs = _build(_fake_read(t), quiet=lambda s: PREV)
    assert set(packs) == {"5", "15", "30", "60"} and m["counts"]["1m_short"] == 1 and m["counts"]["1m_quiet"] == 0


def test_a_quiet_1m_can_be_cut_too():
    """Inside its last session as well: that one is before the as-of session, and in the lake."""
    t = _before_asof(_store())
    t[("AAA", "1")] = _without(t[("AAA", "1")], 30)
    m, packs = _build(_fake_read(t), quiet=lambda s: PREV)
    assert len(_of(packs, "1")) == 150 and (m["counts"]["1m_quiet"], m["counts"]["1m_cut"]) == (1, 1)


def test_the_kept_part_is_minutes_whole_itself_and_a_whole_one_is_not_touched():
    ones = [dict(zip("tohlcv", r)) for r in _rows(1, 1)]
    fives = [dict(zip("tohlcv", r)) for r in _rows(5, 1)]
    assert eth.minutes_whole(ones, fives) and eth.minutes_proven(ones, fives) == ones
    for back in (1, 7, 100, 190):
        hurt = [dict(zip("tohlcv", r)) for r in _without(_rows(1, 1), back)]
        kept = eth.minutes_proven(hurt, fives)
        assert not eth.minutes_whole(hurt, fives) and len(kept) == 5 * back, back
        assert eth.minutes_whole(kept, fives), "what is kept holds every trade of the 5m from its first row on"
    assert eth.minutes_proven([], fives) == [] == eth.minutes_proven(ones, [])


def test_a_short_series_carries_the_servers_own_series_from():
    t = _store()
    for tf in ("5", "15", "30"):
        t[("AAA", tf)] = t[("AAA", tf)][-40:]
    _m, packs = _build(_fake_read(t), series_from=lambda sym, tf, n: t[(sym, tf)][0][0])
    tr = fmt.read_trailer(packs["5"])
    assert tr["series_from"] == {"AAA": t[("AAA", "5")][0][0]}
    assert fmt.read_trailer(packs["60"])["series_from"] == {"AAA": t[("AAA", "15")][0][0]}, "the 60m is the 15m's"


def test_the_extended_60m_states_the_15m_series_first_row_as_deep_as_the_route_asks_it():
    """⭐ (2026-12-13, the night sweep: ~64 slow extended 1h switches) A 15m series longer than the pack (so its 15m is full
    depth and needs no proof) is still a SHORT 60m: a quarter as many hours. That copy carried no `series_from`, so the
    device could not prove it whole (prefetch `_wholeSeries`) and the switch waited for the lake and a full ask."""
    from api.services import bars_fetch
    t, asked = _store() | {("AAA", "15"): _rows(15, 15)}, []     # 15 days of 64 quarters: 960 rows, the pack 600 deep

    def series_from(sym, tf, n):
        asked.append((sym, tf, n))
        return t[(sym, tf)][0][0]
    _m, packs = _build(_fake_read(t), series_from=series_from)
    assert len(_of(packs, "15")) == 600 and "series_from" not in fmt.read_trailer(packs["15"]), "NON-VACUITY: 15m full"
    hours = _of(packs, "60")
    assert 200 < len(hours) < 600, "a short 60m"
    first = t[("AAA", "15")][0][0]
    assert fmt.read_trailer(packs["60"])["series_from"] == {"AAA": first}
    assert hours[0]["t"] <= first, "the copy reaches back to it (the client's rule: bars[0].t <= series_from)"
    # asked of the STORED 15m series, as deep as /api/bars asks it for an ETH 60m answer of the pack's depth
    assert ("AAA", "15", bars_fetch.eth_src_count(600)) in asked and ("AAA", "60", 600) not in asked


def test_a_60m_cut_from_its_15m_states_nothing():
    """A 15m series as deep as the 15m read or deeper: the 60m is not proven every hour of it, so it claims nothing."""
    for t in (_store(), _store() | {("AAA", "15"): _rows(15, 45)[-2400:]}):     # 2,880 quarters; exactly the 2,400 read
        _m, packs = _build(_fake_read(t), series_from=lambda sym, tf, n, t=t: t[(sym, tf)][0][0])
        assert "60" in packs and "series_from" not in fmt.read_trailer(packs["60"])


# ---- bounded ------------------------------------------------------------------------------------

def test_the_deadline_stops_the_reads_and_what_was_built_stands(monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_DEADLINE_S", "10")
    t = _store()
    syms = ["AAA", "BBB", "CCC"]
    for s in syms:
        for tf in DAYS:
            t[(s, tf)] = t[("AAA", tf)]
    ticks = iter([0, 1, 5, 11, 11, 11, 11])
    m, packs = _build(_fake_read(t), symbols=syms, clock=lambda: next(ticks))
    assert m["counts"]["not_reached"] == 1
    assert sorted(fmt.read_trailer(packs["5"])["symbols"]) == ["AAA", "BBB"]


def test_the_default_floor_is_four_fifths_of_what_was_asked():
    t, syms = _store(), [f"S{i}" for i in range(10)]
    for s in syms[:8]:
        for tf in DAYS:
            t[(s, tf)] = t[("AAA", tf)]
    assert "5" in _build(_fake_read(t), symbols=syms, floor=None)[1]
    for tf in DAYS:
        del t[("S7", tf)]
    assert _build(_fake_read(t), symbols=syms, floor=None)[1] == {}


def test_the_most_traded_symbols_only(monkeypatch):
    from api.services import bars_sqlite
    monkeypatch.setattr(ffseed, "universe", lambda: ["AAA", "BBB", "CCC", "DDD"])
    asked = []
    monkeypatch.setattr(bars_sqlite, "avg_dollar_volume_bulk",
                        lambda *a: (asked.append(a), {"AAA": 1.0, "BBB": 9.0, "CCC": 5.0, "ZZZ": 99.0})[1])
    monkeypatch.setenv("FFSEED_ETH_SYMBOLS", "2")
    assert eth.universe(ASOF) == ["BBB", "CCC"], "the main universe's, most traded first"
    assert asked == [(20, 20261119, 20261004)]
    monkeypatch.setenv("FFSEED_ETH_SYMBOLS", "0")
    assert eth.universe(ASOF) == ["BBB", "CCC", "AAA", "DDD"], "all of them: the same order, those with no volume last"


def test_1500_symbols_and_any_other_number_by_the_variable_alone(monkeypatch):
    from api.services import bars_sqlite
    main = [f"S{i:04d}" for i in range(3600)]
    monkeypatch.setattr(ffseed, "universe", lambda: main)
    monkeypatch.setattr(bars_sqlite, "avg_dollar_volume_bulk", lambda *a: {s: 1.0 + i for i, s in enumerate(main)})
    monkeypatch.delenv("FFSEED_ETH_SYMBOLS", raising=False)
    assert eth.universe(ASOF) == main[::-1][:1500]
    for value, want in (("3500", 3500), ("600", 600), ("0", 3600), ("", 1500), ("many", 1500)):
        monkeypatch.setenv("FFSEED_ETH_SYMBOLS", value)
        assert len(eth.universe(ASOF)) == want, value


def test_dollar_volumes_that_cannot_be_read_never_cost_the_build_of_all(monkeypatch):
    from api.services import bars_sqlite
    monkeypatch.setattr(ffseed, "universe", lambda: ["AAA", "BBB"])
    monkeypatch.setattr(bars_sqlite, "avg_dollar_volume_bulk", lambda *a: 1 / 0)
    monkeypatch.setenv("FFSEED_ETH_SYMBOLS", "0")
    assert eth.universe(ASOF) == ["AAA", "BBB"], "an order only: every symbol, as before"
    monkeypatch.setenv("FFSEED_ETH_SYMBOLS", "1")
    with pytest.raises(ZeroDivisionError):
        eth.universe(ASOF)                                       # ONE of them: which one is not known


# ---- A CUT BUILD (2026-12-29): the least traded are left out, it says so, and it never replaces a fuller one ------------
# Build 20261229T0409Z read 2,458 of its tickers before the deadline, by letter: its packs ended at "PCB", without SPY,
# QQQ or TSLA, and only the count in the built line said anything.

TRADED = ["SPY", "TSLA", "AAPL", "XOM", "MSFT"]                 # the most traded first: neither by letter nor its reverse


def _traded(monkeypatch, order=TRADED):
    """The main universe is `order` by letter, its dollar volumes give `order`; every ticker's rows are AAA's."""
    from api.services import bars_sqlite
    monkeypatch.setattr(ffseed, "universe", lambda: sorted(order))
    monkeypatch.setattr(bars_sqlite, "avg_dollar_volume_bulk", lambda *a: {s: 1e6 - i for i, s in enumerate(order)})
    monkeypatch.setenv("FFSEED_ETH_SYMBOLS", "0")
    rows = _store()
    return {(s, tf): rows[("AAA", tf)] for s in order for tf in DAYS}


def _stops_after(read, of):
    """A clock under which `read` of `of` tickers are read before the deadline."""
    ticks = iter([0] + [1] * read + [10 ** 6] * (of - read))
    return lambda: next(ticks)


def _cut_lines(caplog):
    return [r.getMessage() for r in caplog.records if r.getMessage().startswith("ETH-PACKS-CUT ")]


def test_a_build_cut_at_any_point_holds_the_most_traded(monkeypatch):
    t = _traded(monkeypatch)
    for read in range(len(TRADED) + 1):
        m, packs = _build(_fake_read(t), symbols=None, clock=_stops_after(read, len(TRADED)))
        assert m["counts"]["not_reached"] == len(TRADED) - read
        assert set(packs) == (set(eth.ETH_TFS) if read else set())
        for tf in packs:
            assert set(fmt.read_trailer(packs[tf])["symbols"]) == set(TRADED[:read]), (tf, read)


def test_each_child_is_dealt_its_share_most_traded_first(monkeypatch):
    """The worker reads in children: stopped after as many tickers each, together they hold the most traded."""
    import os
    import pickle
    import subprocess
    from api.services import ffseed_parallel as par
    monkeypatch.setattr(par, "_hand_over", lambda work: None)
    dealt = {}

    class Child:
        returncode = 0

        def __init__(self, argv, **kw):
            work, i = argv[-2:]
            with open(os.path.join(work, f"task-{i}.pkl"), "rb") as f:
                dealt[int(i)] = pickle.load(f)[1]
            with open(os.path.join(work, f"out-{i}.pkl"), "wb") as f:
                pickle.dump({"tfs": {}, "count": {"not_reached": 0}}, f)

        def wait(self, t):
            return 0

        def poll(self):
            return 0
    monkeypatch.setattr(subprocess, "Popen", Child)
    order = [f"T{i}" for i in range(20)]
    eth._children(ASOF, order, 600, 10, 6)
    assert sorted(dealt) == list(range(6))
    for read in range(4):
        assert {s for part in dealt.values() for s in part[:read]} == set(order[:6 * read]), read


def test_with_no_cut_the_files_and_the_manifest_are_the_same_bytes_in_any_order(monkeypatch):
    t = _traded(monkeypatch)
    assert eth.universe(ASOF) == TRADED != sorted(TRADED), "NON-VACUITY: another order than by letter"
    m, packs = _build(_fake_read(t), symbols=None)
    by_letter, letter_packs = _build(_fake_read(t), symbols=sorted(TRADED))
    assert packs == letter_packs and set(packs) == set(eth.ETH_TFS)
    assert json.dumps(m, sort_keys=True) == json.dumps(by_letter, sort_keys=True) and "cut" not in m


def test_a_cut_build_says_so_in_one_line_and_in_its_manifest(monkeypatch, caplog):
    order = [f"T{i:02d}" for i in range(50)]
    t = _traded(monkeypatch, order)
    m, _ = _build(_fake_read(t), symbols=None, clock=_stops_after(49, 50))
    assert m["counts"]["not_reached"] == 1 and "cut" not in m and _cut_lines(caplog) == [], "2%: not over it"
    m, _ = _build(_fake_read(t), symbols=None, clock=_stops_after(48, 50))
    assert m["cut"] == {"not_read": 2, "of": 50}
    (line,) = _cut_lines(caplog)
    assert m["build"] in line and "2 of 50 tickers (4.0%)" in line and line.endswith(": T48, T49"), line
    assert "(2 not reached in " in line and " 0 failed)" in line and "not read, or read and unproven" in line, line


def test_a_read_that_failed_counts_as_not_read(monkeypatch, caplog):
    """A store that is locked for some tickers leaves them out as the deadline does: loud, and never over a fuller build."""
    order = [f"T{i:02d}" for i in range(50)]
    t = _traded(monkeypatch, order)

    def locked(*bad):
        read = _fake_read(t)

        def one(sym, *a, **kw):
            if sym in bad:
                raise OSError("database is locked")
            return read(sym, *a, **kw)
        return one
    m, _ = _build(locked("T07"), symbols=None)
    assert m["counts"]["error"] == 1 and "cut" not in m and _cut_lines(caplog) == [], "2%: not over it"
    m, _ = _build(locked("T07", "T30"), symbols=None)
    assert m["counts"]["error"] == 2 and m["counts"]["not_reached"] == 0 and m["cut"] == {"not_read": 2, "of": 50}
    m, _ = _build(locked("T07"), symbols=None, clock=_stops_after(49, 50))
    assert m["cut"] == {"not_read": 2, "of": 50}, "one failed and one not reached: two not read"
    first, second = _cut_lines(caplog)
    assert " 2 failed)" in first and first.endswith(": T07, T30") and "(1 not reached in " in second and " 1 failed)" in second


def _next_build(monkeypatch, t, minutes, clock=None, section=""):
    """The next builds are `minutes` after NOW; the one of `section` is read under `clock`."""
    def build(asof, **kw):
        kw.setdefault("floor", lambda tf: 1)
        extra = {"clock": clock} if clock is not None and kw.get("section", "") == section else {}
        return _REAL_BUILD(asof, read=_fake_read(t), series_from=lambda *a: None, now=NOW + timedelta(minutes=minutes), **kw, **extra)
    monkeypatch.setattr(eth, "build", build)


def test_a_cut_rebuild_never_replaces_the_sessions_fuller_packs(monkeypatch, r2, caplog):
    store, puts = r2
    t, n = _traded(monkeypatch), len(TRADED)
    _main(store)
    main = json.loads(store["ffseed/latest.json"])
    _next_build(monkeypatch, t, 0)
    first = eth.publish(ASOF, main)
    held, done = store[eth.MANIFEST_KEY], len(puts)
    assert first["tfs"]["5"]["symbols"] == n

    _next_build(monkeypatch, t, 30, _stops_after(n - 1, n))
    assert eth.publish(ASOF, main) == json.loads(held), "what devices hold, so the caller goes on"
    assert len(puts) == done and store[eth.MANIFEST_KEY] == held, "nothing uploaded"
    assert len(_cut_lines(caplog)) == 2 and _cut_lines(caplog)[1].endswith(f"({first['build']}) stay")

    # fuller at ONE timeframe is fuller: a 15m pack of 3 beside whole ones is no reason to give the others up
    thin = json.loads(held)
    thin["tfs"]["15"]["symbols"] = 3
    store[eth.MANIFEST_KEY] = json.dumps(thin).encode()
    _next_build(monkeypatch, t, 40, _stops_after(n - 1, n))
    assert eth.publish(ASOF, main)["build"] == first["build"]
    store[eth.MANIFEST_KEY] = held

    less = {k: v for k, v in t.items() if k[0] != "SPY"}
    _next_build(monkeypatch, less, 60)
    again = eth.publish(ASOF, main)
    assert again["build"] != first["build"] and json.loads(store[eth.MANIFEST_KEY])["build"] == again["build"], \
        "a rebuild read to its end goes out, also with a ticker less (one no longer proven is left out on purpose)"
    assert again["tfs"]["5"]["symbols"] == n - 1 and "cut" not in again


def test_a_cut_rebuild_a_few_tickers_short_goes_out_with_its_late_prints(monkeypatch, r2):
    """Two builds cut alike differ by a few of the least traded: only one over CUT_SHARE short of the held one is held back."""
    store, puts = r2
    order = [f"T{i:02d}" for i in range(60)]
    t = _traded(monkeypatch, order)
    _main(store)
    main = json.loads(store["ffseed/latest.json"])
    _next_build(monkeypatch, t, 0, _stops_after(59, 60))
    first = eth.publish(ASOF, main)
    assert first["tfs"]["5"]["symbols"] == 59
    _next_build(monkeypatch, t, 30, _stops_after(57, 60))
    assert eth.publish(ASOF, main)["build"] == first["build"], "57 of 59: over 2% fewer, held back"
    _next_build(monkeypatch, t, 60, _stops_after(58, 60))
    again = eth.publish(ASOF, main)
    assert again["cut"] == {"not_read": 2, "of": 60} and again["tfs"]["5"]["symbols"] == 58, "NON-VACUITY: cut, and fewer"
    assert json.loads(store[eth.MANIFEST_KEY])["build"] == again["build"] != first["build"], "58 of 59: it goes out"


def test_a_rebuild_held_back_is_not_built_again_by_the_next_turn(monkeypatch, r2):
    """The pre-open pass: the main packs are out again, these were cut and stay. The manifest that stays follows the main
    build before, so without a note of it the builder's next turn read everything once more, minutes before the open."""
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    t, n = _traded(monkeypatch), len(TRADED)
    _main(store)
    _next_build(monkeypatch, t, 0)
    first = eth.run_due(NOW)
    assert first["tfs"]["5"]["symbols"] == n and eth.run_due(NOW) is None

    def main_again(build):
        main = {**json.loads(store["ffseed/latest.json"]), "build": build}
        store["ffseed/latest.json"] = json.dumps(main).encode()
        return main
    main, builds = main_again("20261119T0754Z"), []
    _next_build(monkeypatch, t, 30, _stops_after(n - 1, n))
    cut = eth.build
    monkeypatch.setattr(eth, "build", lambda asof, **kw: builds.append(asof) or cut(asof, **kw))
    assert eth.publish(ASOF, main, ext="carry")["build"] == first["build"] and len(builds) == 1, "held back"
    assert eth.owed(ASOF) is None and eth.run_due(NOW) is None and len(builds) == 1, "and nothing is built on the next turn"

    main_again("20261119T0830Z")
    _next_build(monkeypatch, t, 60)
    assert eth.run_due(NOW)["main_build"] == "20261119T0830Z", "NON-VACUITY: another main build is another reason"


def test_a_cut_build_goes_out_when_no_fuller_one_of_its_session_is_held(monkeypatch, r2):
    store, puts = r2
    t, n = _traded(monkeypatch), len(TRADED)
    _main(store)
    main = json.loads(store["ffseed/latest.json"])
    _next_build(monkeypatch, t, 0)
    whole = eth.publish(ASOF, main)
    store[eth.MANIFEST_KEY] = json.dumps({**whole, "asof": "2026-11-17"}).encode()       # the session before's, all of them
    _next_build(monkeypatch, t, 30, _stops_after(2, n))
    first = eth.publish(ASOF, main)
    assert first["cut"] == {"not_read": n - 2, "of": n} and json.loads(store[eth.MANIFEST_KEY])["build"] == first["build"], \
        "a copy of the session before answers one more session only: the cut one goes out"
    _next_build(monkeypatch, t, 60, _stops_after(3, n))
    fuller = eth.publish(ASOF, main)
    assert fuller["cut"]["not_read"] == n - 3 and json.loads(store[eth.MANIFEST_KEY])["build"] == fuller["build"], \
        "cut too, and fuller than the one held"


def test_a_pack_under_its_floor_is_not_named():
    m, packs = _build(_fake_read(_store()), floor=lambda tf: 2 if tf == "5" else 1)
    assert "5" not in m["tfs"] and "5" not in packs and "15" in m["tfs"]


def test_clean_child_processes_build_the_very_packs_this_process_does(monkeypatch, tmp_path):
    """The children read the same store: a real bars.db and a real proof ledger, and each is its own interpreter."""
    from api.services import bars_sqlite, ffseed_intraday
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    led = ffseed_intraday._empty(ASOF)
    try:
        for sym in ("AAA", "BBB", "CCC"):
            for tf in DAYS:
                bars_sqlite.put_bars(sym, tf, [dict(zip("tohlcv", r)) for r in _rows(int(tf), DAYS[tf])])
                if tf != "1":
                    led["tfs"][tf][sym] = [ffseed_intraday._store_rev(sym, tf), ASOF.isoformat(), 0]
        led["tfs"]["5"].pop("CCC")                        # ...and what is not proven is left out there too
        ffseed_intraday.save_ledger(led)
        kw = {"symbols": ["AAA", "BBB", "CCC"], "now": NOW, "floor": lambda tf: 1}
        here = eth.build(ASOF, children=1, **kw)
        theirs = eth.build(ASOF, children=2, **kw)
    finally:
        bars_sqlite._drop_local_conn()
    assert set(here[1]) == set(eth.ETH_TFS) and here[0]["tfs"]["5"]["symbols"] == 2 and here[0]["tfs"]["15"]["symbols"] == 3
    assert theirs[1] == here[1]
    assert theirs[0]["counts"] == {"not_reached": 0, "error": 0, "inexact": 0, "floored": 0,
                                   "1m_quiet": 0, "1m_cut": 0, "1m_short": 0}


def test_a_child_that_dies_costs_its_symbols_only(monkeypatch, tmp_path):
    import subprocess
    from api.services import ffseed_parallel as par
    monkeypatch.setattr(par, "_hand_over", lambda work: None)
    monkeypatch.setattr(eth, "CHILD_GRACE_S", 0)
    dead = type("P", (), {"wait": lambda self, t: None, "poll": lambda self: 1, "returncode": 1})
    monkeypatch.setattr(subprocess, "Popen", lambda *a, **k: dead())
    m, packs = eth.build(ASOF, symbols=["AAA", "BBB", "CCC"], children=2, now=NOW, floor=lambda tf: 1)
    assert packs == {} and m["counts"]["not_reached"] == 3


# ---- dark, after the day's own packs, and never in their way --------------------------------------

@pytest.fixture
def r2(monkeypatch):
    """A bucket: {key: bytes}, and the order of the writes."""
    from api.services import data_sync
    store, puts = {}, []

    def put(key, data, kind=None):
        store[key] = data
        puts.append(key)
        return True
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: store.get(key))
    monkeypatch.setattr(data_sync, "put_bytes", put)
    monkeypatch.setattr(data_sync, "_client", lambda: None)
    monkeypatch.setattr(eth, "_tries", {})
    monkeypatch.setattr(eth, "_rebuilt", set(), raising=False)
    monkeypatch.setattr(eth, "_wall", lambda: NOW.timestamp())   # (a delta is begun only inside the quiet gap: `delta_room`)
    monkeypatch.setattr(ffseed, "universe", lambda: ["AAA"])
    from api.services import ffseed_intraday
    monkeypatch.setattr(ffseed_intraday, "known_complete", lambda asof: YES)
    real = eth.build
    monkeypatch.setattr(eth, "build", lambda asof, **kw: real(asof, read=_fake_read(_store()), series_from=lambda *a: None,
                                                              now=NOW, **kw))
    return store, puts


def _main(store, asof=ASOF):
    store["ffseed/latest.json"] = json.dumps({"v": 1, "kind": "ffseed", "build": "20261119T0100Z", "asof": asof.isoformat(),
                                              "tfs": {}, "splits": {"session": "2026-11-19", "symbols": {}}}).encode()


def test_dark_by_default(monkeypatch):
    from api.services import data_sync
    monkeypatch.delenv("FFSEED_ETH_ENABLED", raising=False)
    asked = []
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: asked.append(key))
    assert eth.run_due(NOW) is None and asked == []


def test_nothing_is_built_before_the_days_own_packs_are_out(monkeypatch, r2):
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    assert eth.run_due(NOW) is None and puts == []


def test_it_publishes_once_after_them_manifest_last_and_never_writes_theirs(monkeypatch, r2):
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    _main(store)
    was = store["ffseed/latest.json"]
    m = eth.run_due(NOW)
    assert m and puts[-1] == "ffseed/eth/latest.json"
    assert all(k.startswith("ffseed/eth/") for k in puts) and store["ffseed/latest.json"] == was
    assert {e["key"] for e in m["tfs"].values()} == set(puts[:-1])
    for tf, e in m["tfs"].items():
        assert e["url"] == f"/api/seed/v1/eth/{m['build']}/{tf}.ffs" and e["bytes"] == len(store[e["key"]])
        assert e["complete"] == {"proven": True}
    assert json.loads(store["ffseed/eth/latest.json"])["session"] == "eth"
    n = len(puts)
    assert eth.run_due(NOW) is None and len(puts) == n, "the session's packs are out: nothing more"


def test_not_once_the_next_session_has_begun(monkeypatch, r2):
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    _main(store)
    assert eth.run_due(datetime(2026, 11, 19, 9, 1, tzinfo=ZoneInfo("UTC"))) is None and puts == []   # 04:01 ET


def test_a_failure_is_tried_twice_a_session_and_never_raises(monkeypatch, r2):
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    _main(store)
    ran = []

    def boom(*a, **k):
        ran.append(1)
        raise RuntimeError("no")
    monkeypatch.setattr(eth, "publish", boom)
    for _ in range(4):
        assert eth.run_due(NOW) is None
    assert len(ran) == 2


def test_the_next_days_packs_come_with_the_delta_from_the_held_ones(monkeypatch, r2):
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    _main(store)
    assert eth.run_due(NOW)
    held = json.loads(store["ffseed/eth/latest.json"])
    held["asof"] = "2026-11-17"                                   # (a build of the day before, for this purpose)
    held["build"] = "20261118T0131Z"
    for tf, e in held["tfs"].items():
        data = store[e["key"]]
        pb = fmt.PackBuilder(tf, asof="2026-11-17", build=held["build"], depth=600)
        pb.add_served("AAA", fmt.read_served(data, "AAA")[:-3])
        old = pb.finish()
        e["key"] = f"ffseed/eth/{held['build']}/{tf}.ffs"
        e.update(bytes=len(old), sha256=hashlib.sha256(old).hexdigest())
        store[e["key"]] = old
    store["ffseed/eth/latest.json"] = json.dumps(held).encode()
    monkeypatch.setattr(eth, "_tries", {})
    m = eth.run_due(NOW)
    assert m and all(e["delta"]["base"] == "20261118T0131Z" for e in m["tfs"].values())
    assert m["tfs"]["5"]["delta"]["url"].endswith("/5.delta.ffs")


def test_the_builder_loop_runs_it_only_after_its_tick(monkeypatch):
    order = []

    class Stop(Exception):
        pass

    def sleep(s):
        if order:
            raise Stop
    monkeypatch.setattr(ffseed.time, "sleep", sleep)
    monkeypatch.setattr(ffseed, "tick", lambda: order.append("tick"))
    monkeypatch.setattr(eth, "run_due", lambda: order.append("eth"))
    with pytest.raises(Stop):
        ffseed._loop()
    assert order == ["tick", "eth"]


# ---- built again (2026-12-12): the 1m post-market read after the packs, and the main packs rebuilt -----------------
# The 12-11 session's packs (20261212T0400Z) were built at 04:00Z with the 1m REFUSED (822 symbols, floor 1,000): its
# post-market was read from 04:31Z to 06:19Z, after them. The main packs of that session were rebuilt three times on
# 12-12 (repairs written into the store); these stayed the first build all weekend.

def _mutable(monkeypatch, table=None):
    """Builds read `table` (None: a fresh store each time), each a minute after the one before (a build id apiece)."""
    k = [0]

    def build(asof, **kw):
        k[0] += 1
        return _REAL_BUILD(asof, read=_fake_read(table if table is not None else _store()), series_from=lambda *a: None,
                           now=NOW + timedelta(minutes=k[0]), **kw)
    monkeypatch.setattr(eth, "build", build)


_REAL_BUILD = eth.build


def _cut_post_market(table):
    """The 1m as the store held it at the build: the as-of session's post-market not read yet."""
    close = int(datetime(ASOF.year, ASOF.month, ASOF.day, 16, 0, tzinfo=ET).timestamp())
    table[("AAA", "1")] = [r for r in table[("AAA", "1")] if r[0] < close]


@pytest.fixture
def held_without_1m(monkeypatch, r2):
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    _main(store)
    table = _store()
    _cut_post_market(table)
    _mutable(monkeypatch, table)
    from api.services import ffseed_onemin
    whole = [False]
    monkeypatch.setattr(ffseed_onemin, "post_market_whole", lambda asof, syms: whole[0] and asof == ASOF and syms == ["AAA"],
                        raising=False)
    m = eth.run_due(NOW)
    assert m and "1" not in m["tfs"] and set(m["tfs"]) == {"5", "15", "30", "60"}, "NON-VACUITY: the 1m was refused"
    return store, puts, table, whole


def test_the_1m_refused_at_the_build_is_built_once_its_post_market_is_whole(held_without_1m):
    store, puts, table, whole = held_without_1m
    n = len(puts)
    assert eth.run_due(NOW) is None and len(puts) == n, "the post-market pass is not done: nothing again"
    table[("AAA", "1")] = _store()[("AAA", "1")]                      # the pass after the packs read it
    whole[0] = True
    m = eth.run_due(NOW)
    assert m and set(m["tfs"]) == {"1", "5", "15", "30", "60"} and puts[-1] == "ffseed/eth/latest.json"
    assert json.loads(store["ffseed/eth/latest.json"])["tfs"]["1"]["symbols"] == 1
    n = len(puts)
    assert eth.run_due(NOW) is None and len(puts) == n, "once"


def test_a_rebuild_that_still_has_no_1m_publishes_nothing_and_is_not_tried_again(held_without_1m):
    store, puts, table, whole = held_without_1m
    was, n = store["ffseed/eth/latest.json"], len(puts)
    whole[0] = True                                                   # the pass says whole, the rows still are not
    assert eth.run_due(NOW) is None and len(puts) == n and store["ffseed/eth/latest.json"] == was
    table[("AAA", "1")] = _store()[("AAA", "1")]
    assert eth.run_due(NOW) is None and len(puts) == n, "a session's 1m rebuild is tried once"


def test_a_rebuild_never_drops_a_timeframe_devices_hold(held_without_1m, monkeypatch):
    store, puts, table, whole = held_without_1m
    table[("AAA", "1")] = _store()[("AAA", "1")]
    whole[0] = True
    from api.services import ffseed_intraday
    monkeypatch.setattr(ffseed_intraday, "known_complete", lambda asof: (lambda s, tf: tf != "30"))
    was, n = store["ffseed/eth/latest.json"], len(puts)
    assert eth.run_due(NOW) is None and len(puts) == n and store["ffseed/eth/latest.json"] == was


def test_the_main_packs_rebuilt_build_these_again_once_per_main_build(monkeypatch, r2):
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    _main(store)
    _mutable(monkeypatch)
    m = eth.run_due(NOW)
    assert m["main_build"] == "20261119T0100Z" and eth.run_due(NOW) is None
    main = json.loads(store["ffseed/latest.json"])
    main["build"] = "20261119T1523Z"                                  # a forced rebuild of the same session
    store["ffseed/latest.json"] = json.dumps(main).encode()
    m2 = eth.run_due(NOW)
    assert m2 and m2["main_build"] == "20261119T1523Z" and m2["tfs"]["5"]["delta"]["base"] == m["build"]
    assert eth.run_due(NOW) is None, "once per main build"


def test_a_manifest_from_before_main_build_follows_any_later_main_build(monkeypatch, r2):
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    _main(store)
    _mutable(monkeypatch)
    assert eth.run_due(NOW)
    held = json.loads(store["ffseed/eth/latest.json"])
    held.pop("main_build")
    held["build"] = "20261119T0200Z"                                  # built after the main build it followed
    store["ffseed/eth/latest.json"] = json.dumps(held).encode()
    assert eth.run_due(NOW) is None
    held["build"] = "20261119T0030Z"                                  # (built before the main build now published)
    store["ffseed/eth/latest.json"] = json.dumps(held).encode()
    assert eth.run_due(NOW)


def test_no_rebuild_when_switched_off_or_after_the_quiet_gap(held_without_1m, monkeypatch):
    store, puts, table, whole = held_without_1m
    table[("AAA", "1")] = _store()[("AAA", "1")]
    whole[0] = True
    n = len(puts)
    monkeypatch.setenv("FFSEED_ETH_REBUILD", "0")
    assert eth.run_due(NOW) is None and len(puts) == n
    monkeypatch.delenv("FFSEED_ETH_REBUILD")
    assert eth.run_due(datetime(2026, 11, 19, 9, 1, tzinfo=ZoneInfo("UTC"))) is None and len(puts) == n   # 04:01 ET
    assert eth.run_due(NOW), "NON-VACUITY: the same rebuild inside the gap"


def test_the_1m_pass_reads_these_packs_symbols_first_and_none_when_off(monkeypatch):
    monkeypatch.setattr(eth, "universe", lambda asof: ["msft", "AAPL"])
    monkeypatch.delenv("FFSEED_ETH_ENABLED", raising=False)
    assert eth.pack_symbols(ASOF) == []
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    assert eth.pack_symbols(ASOF) == ["MSFT", "AAPL"]
    monkeypatch.setattr(eth, "universe", lambda asof: 1 / 0)
    assert eth.pack_symbols(ASOF) == []


# ---- THE EXT PACKS (2026-12-13): the extended-hours rows of every other ticker on the device ---------------------------
# The 2026-12-13 night sweep (extended hours, the wider ticker list): 1,381 charts painted from the network whose ticker the
# device held, every one in an x-slot (ext universe) pack and in no extended pack.

class _Bucket:
    """data_sync's client, enough for `prune`: the keys of `store`, deletes applied to it."""

    def __init__(self, store):
        self.store = store

    def get_paginator(self, name):
        store = self.store

        class P:
            def paginate(self, Bucket, Prefix):
                return [{"Contents": [{"Key": k} for k in sorted(store) if k.startswith(Prefix)]}]
        return P()

    def delete_object(self, Bucket, Key):
        self.store.pop(Key, None)


@pytest.fixture
def r2x(monkeypatch, r2):
    """`r2` with the ext universe CCC, BBB (the listing) and DDD (store-only), their rows AAA's, the quiet gap open."""
    store, puts = r2
    t = _store()
    for s in ("BBB", "CCC", "DDD"):
        for tf in DAYS:
            t[(s, tf)] = t[("AAA", tf)]
    calls = []

    def build(asof, **kw):
        calls.append(kw)
        return _REAL_BUILD(asof, read=_fake_read(t), series_from=lambda *a: None, now=NOW, **kw)
    monkeypatch.setattr(eth, "build", build)
    monkeypatch.setattr(ffseed, "ext_universe_parts", lambda main, asof=None: (["CCC", "BBB"], ["DDD"]))
    from api.services import bars_sqlite, data_sync
    monkeypatch.setattr(bars_sqlite, "avg_dollar_volume_bulk", lambda *a: {"AAA": 50.0, "BBB": 1.0, "CCC": 9.0})
    monkeypatch.setattr(eth, "_ext_tries", {})
    monkeypatch.setattr(eth, "_wall", lambda: NOW.timestamp())
    monkeypatch.setattr(data_sync, "_client", lambda: _Bucket(store))
    monkeypatch.setattr(data_sync, "_bucket", lambda: "b")
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.delenv("FFSEED_ETH_EXT", raising=False)
    _main(store)
    return store, puts, calls, t


def _syms(data):
    return sorted(fmt.read_trailer(data)["symbols"])


def test_ext_packs_are_dark_by_default(r2x):
    store, puts, calls, _ = r2x
    m = eth.run_due(NOW)
    assert m and "ext" not in m and all("/ext/" not in k for k in puts) and len(calls) == 1


def test_ext_packs_hold_the_ext_universe_beside_the_main_ones_which_do_not_change(r2x, monkeypatch):
    store, puts, calls, _ = r2x
    off = eth.run_due(NOW)
    main_off = {tf: (e["sha256"], e["symbols"]) for tf, e in off["tfs"].items()}
    store.pop(eth.MANIFEST_KEY)
    monkeypatch.setattr(eth, "_tries", {})
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    del puts[:]
    m = eth.run_due(NOW)
    assert {tf: (e["sha256"], e["symbols"]) for tf, e in m["tfs"].items()} == main_off, "the main packs, byte for byte"
    assert set(m["ext"]) == set(m["tfs"]) == {"1", "5", "15", "30", "60"}
    for tf, e in m["ext"].items():
        assert e["key"] == f"ffseed/eth/{m['build']}/ext/{tf}.ffs" and e["url"] == f"/api/seed/v1/eth/{m['build']}/ext/{tf}.ffs"
        assert e["build"] == m["build"] and e["complete"] == {"proven": True} and e["bytes"] == len(store[e["key"]])
        assert _syms(store[e["key"]]) == ["BBB", "CCC", "DDD"], "the ext universe, never a main symbol"
        assert _syms(store[m["tfs"][tf]["key"]]) == ["AAA"]
    assert puts[-1] == eth.MANIFEST_KEY and json.loads(store[eth.MANIFEST_KEY])["ext"] == m["ext"], "manifest last"
    assert calls[-1]["symbols"] == ["CCC", "BBB", "DDD"], "most traded first, then those with no volume"
    assert calls[-1]["limit"] == 600 and calls[-1]["bid"] == m["build"] and calls[-1]["section"] == "ext"


def test_the_ext_universe_most_traded_first_capped_by_its_variable(r2x, monkeypatch):
    assert eth.ext_universe(ASOF) == ["CCC", "BBB", "DDD"]
    monkeypatch.setenv("FFSEED_ETH_EXT_SYMBOLS", "2")
    assert eth.ext_universe(ASOF) == ["CCC", "BBB"]
    monkeypatch.setattr(ffseed, "ext_universe_parts", lambda main, asof=None: ([], []))
    assert eth.ext_universe(ASOF) == [], "the main build's ext packs off (FFSEED_EXT): none"


def test_a_deadline_cut_keeps_the_most_traded_ext_symbols(r2x, monkeypatch):
    store, puts, calls, t = r2x
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setenv("FFSEED_ETH_EXT_DEADLINE_S", "10")
    ticks = iter([0, 1, 5, 11, 11, 11])

    def build(asof, **kw):
        extra = {"clock": lambda: next(ticks)} if kw.get("section") else {}
        return _REAL_BUILD(asof, read=_fake_read(t), series_from=lambda *a: None, now=NOW, **kw, **extra)
    monkeypatch.setattr(eth, "build", build)
    m = eth.run_due(NOW)
    assert _syms(store[m["ext"]["5"]["key"]]) == ["BBB", "CCC"], "CCC and BBB read, DDD (no volume) cut"


def test_an_ext_pack_only_beside_a_main_pack_of_its_timeframe(r2x, monkeypatch):
    from api.services import ffseed_intraday
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setattr(ffseed_intraday, "known_complete", lambda asof: (lambda s, tf: not (s == "AAA" and tf == "30")))
    m = eth.run_due(NOW)
    assert "30" not in m["tfs"] and "30" not in m["ext"] and "5" in m["ext"]


def test_the_ext_packs_leave_out_what_the_server_answers_delisted_by_its_own_rule(r2x, monkeypatch):
    """The ext (y) packs too, through the DEFAULT rule: `routers/bars.delisted_intraday_among`, then the store's
    trading-again check (`ffseed._stored_intraday_trade_after_record`), as the main build calls them."""
    store, puts, calls, _ = r2x
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setattr(route, "delisted_intraday_among", lambda syms: [s for s in syms if s == "BBB"])
    monkeypatch.setattr(ffseed, "_stored_intraday_trade_after_record", lambda s: False)
    m = eth.run_due(NOW)
    assert set(m["ext"]) == {"1", "5", "15", "30", "60"}
    for tf, e in m["ext"].items():
        assert _syms(store[e["key"]]) == ["CCC", "DDD"], f"{tf}: the delisted BBB in no ext pack"
        assert _syms(store[m["tfs"][tf]["key"]]) == ["AAA"]


def test_anything_wrong_with_the_ext_packs_publishes_the_main_ones(r2x, monkeypatch):
    store, puts, calls, _ = r2x
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setattr(eth, "ext_universe", lambda asof: (_ for _ in ()).throw(RuntimeError("no")))
    m = eth.run_due(NOW)
    assert m and "ext" not in m and set(m["tfs"]) == {"1", "5", "15", "30", "60"}
    assert json.loads(store[eth.MANIFEST_KEY])["build"] == m["build"]


def test_switched_on_after_the_main_ones_published_they_follow_once(r2x, monkeypatch):
    store, puts, calls, _ = r2x
    m = eth.run_due(NOW)
    assert "ext" not in m
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    m2 = eth.run_due(NOW)
    assert m2 and m2["build"] == m["build"] and m2["tfs"] == m["tfs"] and set(m2["ext"]) == set(m["tfs"])
    assert json.loads(store[eth.MANIFEST_KEY])["ext"] == m2["ext"]
    n = len(puts)
    assert eth.run_due(NOW) is None and len(puts) == n, "held with them: nothing more"


def test_not_begun_when_the_quiet_gap_could_end_first(r2x, monkeypatch):
    from api.services import ffseed_intraday
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setattr(eth, "_wall", lambda: ffseed_intraday.gap_end(ASOF) - eth.ext_room_s() + 1)
    m = eth.run_due(NOW)
    assert m and "ext" not in m and all("/ext/" not in k for k in r2x[1])


def test_the_next_days_ext_packs_come_with_the_delta_from_the_held_ones(r2x, monkeypatch):
    store, puts, calls, _ = r2x
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    assert eth.run_due(NOW)
    held = json.loads(store[eth.MANIFEST_KEY])
    held["asof"], held["build"] = "2026-11-17", "20261118T0131Z"
    for tf, e in held["ext"].items():
        data = store[e["key"]]
        pb = fmt.PackBuilder(tf, asof="2026-11-17", build=held["build"], depth=600)
        for s in ("BBB", "CCC"):
            pb.add_served(s, fmt.read_served(data, s)[:-3])
        old = pb.finish()
        e["key"] = f"ffseed/eth/{held['build']}/ext/{tf}.ffs"
        e.update(bytes=len(old), sha256=hashlib.sha256(old).hexdigest(), build=held["build"])
        store[e["key"]] = old
    store[eth.MANIFEST_KEY] = json.dumps(held).encode()
    monkeypatch.setattr(eth, "_tries", {})
    m = eth.run_due(NOW)
    assert m and all(e["delta"]["base"] == "20261118T0131Z" for e in m["ext"].values())
    assert m["ext"]["5"]["delta"]["url"] == f"/api/seed/v1/eth/{m['build']}/ext/5.delta.ffs"


def test_the_pre_open_publish_carries_the_sessions_ext_packs_and_prune_keeps_them(r2x, monkeypatch):
    store, puts, calls, _ = r2x
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    first = eth.run_due(NOW)
    n = len(calls)
    for k in (1, 2, 3):                              # three more builds of the session: the first is past KEEP
        monkeypatch.setattr(eth, "build", lambda asof, _k=k, **kw: _REAL_BUILD(
            asof, read=_fake_read(r2x[3]), series_from=lambda *a: None, now=NOW + timedelta(minutes=_k), **kw))
        m = eth.publish(ASOF, json.loads(store["ffseed/latest.json"]), ext="carry")
        assert m["build"] != first["build"] and m["ext"] == first["ext"], "the session's ext packs, as they are"
    assert len(calls) == n, "no ext read"
    assert all(e["key"] in store for e in m["ext"].values()), "prune keeps the build the manifest names"
    second = ffseed.build_id(NOW + timedelta(minutes=1))
    assert not any(k.startswith(f"ffseed/eth/{second}/") for k in store), "NON-VACUITY: a build past KEEP was pruned"


def test_a_cut_ext_rebuild_never_replaces_the_sessions_fuller_ext_packs(r2x, monkeypatch, caplog):
    store, puts, calls, t = r2x
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    first = eth.run_due(NOW)
    main = json.loads(store["ffseed/latest.json"])
    _next_build(monkeypatch, t, 30, _stops_after(2, 3), section="ext")
    m = eth.publish(ASOF, main, ext="build")
    assert m["build"] != first["build"] and m["ext"] == first["ext"], "the main ones go out beside the ext ones held"
    assert len(_cut_lines(caplog)) == 2 and "ext" in _cut_lines(caplog)[1]
    _next_build(monkeypatch, t, 60)
    whole = eth.publish(ASOF, main, ext="build")
    assert {e["build"] for e in whole["ext"].values()} == {whole["build"]}, "NON-VACUITY: whole, they are built again"


def test_prune_drops_an_old_builds_ext_packs_with_it(r2x, monkeypatch):
    store, *_ = r2x
    for b in ("20261101T0100Z", "20261102T0100Z", "20261103T0100Z"):
        store[f"ffseed/eth/{b}/5.ffs"] = store[f"ffseed/eth/{b}/ext/5.ffs"] = b"x"
    assert eth.prune("20261103T0100Z") == ["20261101T0100Z"]
    assert not any(k.startswith("ffseed/eth/20261101T0100Z/") for k in store)
    assert "ffseed/eth/20261102T0100Z/ext/5.ffs" in store


# ---- THE EXT PACKS ONCE MORE, ON REQUEST (2027-01-02): FFSEED_ETH_EXT_AGAIN, behind a read of the older pages -------------

AT = NOW + timedelta(hours=12)                       # 08:31 ET of the day after, on which nothing trades here
READ = "2026-11-19T09:00Z/again"


@pytest.fixture
def again(r2x, monkeypatch, tmp_path):
    """`r2x` with its ext packs out, a day without a session, and the request to build them once more behind READ. (the
    manifest devices hold, {a read: what is missing of it, None when it has ended})."""
    store, puts, calls, t = r2x
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    assert eth.run_due(NOW)
    trades = ffseed.is_trading_day
    monkeypatch.setattr(ffseed, "is_trading_day", lambda d: d != AT.date() and trades(d))
    monkeypatch.setattr(eth, "_wall", lambda: AT.timestamp())
    monkeypatch.setattr(eth, "_again_said", set())
    from api.services import ffseed_eth_older
    ended = {READ: None}
    monkeypatch.setattr(ffseed_eth_older, "read_ended", lambda start, asof: ended.get(start, "not ended") if asof == ASOF else "no")
    monkeypatch.setenv("FFSEED_ETH_EXT_AGAIN", READ)
    del puts[:], calls[:]
    return json.loads(store[eth.MANIFEST_KEY]), ended


def _held_now(store):
    return json.loads(store[eth.MANIFEST_KEY])


def _but_ext(m):
    return {k: v for k, v in m.items() if k != "ext"}


def test_behind_the_end_of_the_named_read_the_ext_packs_alone_are_built_once_more(again, r2x, caplog):
    (store, puts, calls, t), (first, ended) = r2x, again
    files, bid = dict(store), ffseed.build_id(AT)
    ended[READ] = "the read has not ended"
    assert eth.run_ext_again(AT) is None and eth.run_ext_again(AT) is None and not puts and not calls
    assert sum("not now (the read has not ended)" in r.getMessage() for r in caplog.records) == 1, "said once"
    ended[READ] = None
    t[("BBB", "5")] = t[("BBB", "5")][-560:]                                   # (other rows of one symbol by now)
    m = eth.run_ext_again(AT)
    assert m == _held_now(store) and _but_ext(m) == _but_ext(first) and set(m["ext"]) == set(first["ext"]) == set(m["tfs"])
    for tf, e in m["ext"].items():
        path = f"eth/{bid}/ext/{tf}.ffs"
        assert (e["build"], e["key"], e["url"]) == (bid, f"ffseed/{path}", f"/api/seed/v1/{path}") and bid != first["build"]
        assert fmt.read_trailer(store[e["key"]])["build"] == bid and _syms(store[e["key"]]) == ["BBB", "CCC", "DDD"]
        assert e["delta"]["base"] == first["build"], "what devices hold"
    assert len(fmt.read_served(store[m["ext"]["5"]["key"]], "BBB")) + 40 == len(fmt.read_served(store[first["ext"]["5"]["key"]], "BBB"))
    assert [c["section"] for c in calls] == ["ext"] and calls[0]["symbols"] == ["CCC", "BBB", "DDD"]
    assert puts[-1] == eth.MANIFEST_KEY and all(k.startswith(f"ffseed/eth/{bid}/ext/") for k in puts[:-1]), "the manifest last"
    assert all(store[k] == data for k, data in files.items() if k != eth.MANIFEST_KEY), "no file that is out is written again"


def test_a_request_is_spent_on_the_volume_before_the_work_and_works_once(again, r2x, monkeypatch, tmp_path):
    store, puts, calls, t = r2x
    spent, real, held = [], eth.build, store[eth.MANIFEST_KEY]

    def breaks(asof, **kw):
        spent.append(eth._again_state().get("spent"))
        raise RuntimeError("no")
    monkeypatch.setattr(eth, "build", breaks)
    assert eth.run_ext_again(AT) is None and spent == [READ] and store[eth.MANIFEST_KEY] == held and not puts
    monkeypatch.setattr(eth, "build", real)
    monkeypatch.setattr(eth, "_ext_tries", {})                                 # (a restart)
    assert eth.run_ext_again(AT) is None and not calls, "spent, whatever became of it"
    monkeypatch.setenv("FFSEED_ETH_EXT_AGAIN", READ + "#2")
    assert eth.run_ext_again(AT) and len(calls) == 1, "another request behind the same read"
    assert eth.run_ext_again(AT + timedelta(minutes=30)) is None and len(calls) == 1


@pytest.mark.parametrize("state", ["gone", "torn"])
def test_without_a_record_of_it_nothing_is_built(again, r2x, monkeypatch, tmp_path, state):
    store, puts, calls, _ = r2x
    if state == "gone":
        monkeypatch.setenv("DATA_DIR", str(tmp_path / "gone"))                 # (nothing can be written there)
    else:
        (tmp_path / eth.AGAIN_FILE).write_text("{", encoding="ascii")          # (whether it was spent cannot be read)
    assert eth.run_ext_again(AT) is None and not calls and not puts


@pytest.mark.parametrize("hurt", ["a symbol", "a timeframe"])
def test_packs_with_less_than_devices_hold_are_not_published(again, r2x, monkeypatch, caplog, hurt):
    store, puts, calls, t = r2x
    if hurt == "a symbol":
        monkeypatch.setattr(ffseed, "ext_universe_parts", lambda main, asof=None: (["CCC", "BBB"], []))
    else:
        for s in ("BBB", "CCC", "DDD"):
            t[(s, "1")] = []
    held = store[eth.MANIFEST_KEY]
    assert eth.run_ext_again(AT) is None and len(calls) == 1 and store[eth.MANIFEST_KEY] == held and not puts
    assert "NOT built" in caplog.text and not any("were not read" in r.getMessage() for r in caplog.records), "NON-VACUITY: not cut"


@pytest.mark.parametrize("hurt,why", [("a session", "a session today"), ("the gap", "too near"), ("no ext", "no ext packs of"),
                                      ("older", "no ext packs of"), ("a typo", "not ended")])
def test_only_on_a_day_without_a_session_beside_the_last_ones_ext_packs_and_with_room(again, r2x, monkeypatch, caplog, hurt, why):
    from api.services import ffseed_intraday
    store, puts, calls, _ = r2x
    at, held = AT, _held_now(store)
    if hurt == "a session":
        at = AT - timedelta(hours=11)                                          # (21:31 ET of the session itself)
        monkeypatch.setattr(eth, "_wall", lambda: at.timestamp())
    elif hurt == "the gap":
        monkeypatch.setattr(eth, "_wall", lambda: ffseed_intraday.gap_end(ASOF) - eth.ext_room_s() + 1)
    elif hurt == "a typo":
        monkeypatch.setenv("FFSEED_ETH_EXT_AGAIN", READ[:-5] + "agian")
    else:
        store[eth.MANIFEST_KEY] = json.dumps(_but_ext(held) if hurt == "no ext" else {**held, "asof": "2026-11-17"}).encode()
    assert eth.run_ext_again(at) is None and not puts and not calls
    assert why in caplog.text and eth._again_state() == {}, "said, and not spent"


@pytest.mark.parametrize("name,value", [("FFSEED_ETH_EXT_AGAIN", ""), ("FFSEED_ETH_EXT_AGAIN", "0"), ("FFSEED_ETH_EXT", "0"),
                                        ("FFSEED_ETH_ENABLED", "0")])
def test_off_nothing_is_read(again, r2x, monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    monkeypatch.setattr(eth, "_held", lambda: pytest.fail("the manifest was read"))
    assert eth.run_ext_again(AT) is None


def test_back_names_the_ext_packs_again_that_the_manifest_came_with(again, r2x, monkeypatch, caplog):
    (store, puts, calls, _), (first, _ended) = r2x, again
    monkeypatch.setenv("FFSEED_ETH_EXT_AGAIN", "back")
    assert eth.run_ext_again(AT) is None and not puts and "no ext packs to go back to" in caplog.text
    for k, raw in enumerate((READ, READ + "#2")):                              # (two builds, and the way back leads behind both)
        monkeypatch.setenv("FFSEED_ETH_EXT_AGAIN", raw)
        assert eth.run_ext_again(AT + timedelta(minutes=k))["ext"] != first["ext"]
    del puts[:], calls[:]
    monkeypatch.setenv("FFSEED_ETH_EXT_AGAIN", "back")
    later = AT + timedelta(days=1)                                             # (a session: the way back is open on any day)
    assert eth.run_ext_again(later) == _held_now(store) == first and puts == [eth.MANIFEST_KEY] and not calls
    assert all(e["key"] in store for e in first["ext"].values())
    assert eth.run_ext_again(later) is None and len(puts) == 1, "once"
    store[eth.MANIFEST_KEY] = json.dumps({**first, "build": "20261120T0400Z"}).encode()
    monkeypatch.setenv("FFSEED_ETH_EXT_AGAIN", "back#2")
    assert eth.run_ext_again(later) is None and len(puts) == 1, "the packs of another build are out"


def test_a_manifest_that_moved_on_while_they_were_built_stays(again, r2x, monkeypatch, caplog):
    store, puts, calls, _ = r2x
    real, other = eth.build, {**_held_now(store), "build": "20261119T1300Z"}

    def build(asof, **kw):
        store[eth.MANIFEST_KEY] = json.dumps(other).encode()
        return real(asof, **kw)
    monkeypatch.setattr(eth, "build", build)
    assert eth.run_ext_again(AT) is None and len(calls) == 1 and _held_now(store) == other and "another manifest" in caplog.text


def test_the_build_after_it_is_made_and_prunes_as_without_it(again, r2x, monkeypatch):
    (store, _puts, _calls, t), (first, _ended) = r2x, again
    main, bid = json.loads(store["ffseed/latest.json"]), eth.run_ext_again(AT)["ext"]["5"]["build"]

    def builds():
        return {k.split("/")[2] for k in store if k.startswith("ffseed/eth/20")}
    _next_build(monkeypatch, t, 24 * 60)
    second = eth.publish(ASOF, main)
    assert {e["delta"]["base"] for e in second["tfs"].values()} == {first["build"]}
    assert {(e["build"], e["delta"]["base"]) for e in second["ext"].values()} == {(second["build"], bid)}, "what devices hold"
    assert builds() == {first["build"], bid, second["build"]}, "two whole builds stay (KEEP), and what lies between them"
    _next_build(monkeypatch, t, 48 * 60)
    assert {second["build"], eth.publish(ASOF, main)["build"]} == builds()


# ---- THE JUNK FLOOR (2026-12-26): no extended-hours row of a session older than FFSEED_ETH_FLOOR -------------------------
# The worker's store still holds the fallback vendor's ETH bars (volume 0, prices never printed) from ~June to 2026-12-09.
# The e / y packs are read from it, the regular-hours main / x packs are not affected by this floor.

JUNK_H = 999.0


def _junked(t, floor):
    """`t` with every row of a session before `floor` made junk: the fallback vendor's shape (v 0, a high never printed)."""
    fy = int(floor.strftime("%Y%m%d"))
    out = {}
    for k, rows in t.items():
        tf = k[1]
        out[k] = [(r[0], r[1], JUNK_H, r[3], r[4], 0) if ffseed.session_ymd_of({"t": r[0]}, tf) < fy else r for r in rows]
    return out


def _sessions(rows, tf):
    return {ffseed.session_ymd_of(b, tf) for b in rows}


def _good_after(t, sym, tf, floor, n):
    fy = int(floor.strftime("%Y%m%d"))
    return [dict(zip("tohlcv", r)) for r in t[(sym, tf)] if ffseed.session_ymd_of({"t": r[0]}, tf) >= fy][-n:]


def _rows_of(data, sym="AAA"):
    return [{k: (b[k] if k == "t" else float(b[k])) for k in "tohlcv"} for b in fmt.read_served(data, sym)]


def _plain(rows):
    return [{k: (b[k] if k == "t" else float(b[k])) for k in "tohlcv"} for b in rows]


def _check_floor(packs, t, floor, syms=("AAA",)):
    """Every pack row of every symbol is of a session on or after `floor`, none is junk, and every good row the depth
    allows is there (nothing real dropped)."""
    fy = int(floor.strftime("%Y%m%d"))
    for tf, data in packs.items():
        for sym in syms:
            got = _rows_of(data, sym)
            assert got, (tf, sym)
            assert min(_sessions(got, tf)) >= fy, f"{tf} {sym}: a row before the floor"
            assert all(b["h"] != JUNK_H and b["v"] > 0 for b in got), f"{tf} {sym}: a junk row"
            if tf == "60":
                fifteens = _good_after(t, sym, "15", floor, 2400)
                assert got == _plain(eth.eth_hours(fifteens, True))[-600:], f"{sym}: the 60m is the floored 15m's hours"
            else:
                assert got == _plain(_good_after(t, sym, tf, floor, 600)), f"{tf} {sym}: every good row kept"


def test_the_junk_floor_default_is_the_first_session_after_the_fallback_vendor_and_reads_its_variable(monkeypatch):
    monkeypatch.delenv("FFSEED_ETH_FLOOR")
    assert eth.junk_floor() == date(2026, 12, 11) == date.fromisoformat(eth.ETH_FLOOR_DEFAULT)
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "2026-12-14")
    assert eth.junk_floor() == date(2026, 12, 14)
    for off in ("0", "off", "", " none "):
        monkeypatch.setenv("FFSEED_ETH_FLOOR", off)
        assert eth.junk_floor() is None, off
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "Dec 11")
    assert eth.junk_floor() == date(2026, 12, 11), "malformed: the default, never no floor by accident"


@pytest.mark.parametrize("back", [12, 5])
def test_the_e_packs_hold_only_rows_at_or_after_the_junk_floor(back, monkeypatch):
    floor = _days(45)[-back]
    t = _junked(_store(), floor)
    assert any(r[5] == 0 for rows in t.values() for r in rows), "NON-VACUITY: junk before the floor"
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "0")
    _m, raw = _build(_fake_read(t))
    assert any(b["h"] == JUNK_H for b in _rows_of(raw["60"])), "NON-VACUITY: with no floor the e60 holds the junk"
    monkeypatch.setenv("FFSEED_ETH_FLOOR", floor.isoformat())
    m, packs = _build(_fake_read(t))
    assert set(packs) == {"1", "5", "15", "30", "60"}
    _check_floor(packs, t, floor)
    assert m["junk_floor"] == floor.isoformat()
    cut = {tf for tf in packs if len(_rows_of(packs[tf])) < len(_rows_of(raw[tf]))}
    assert cut == ({"30", "60"} if back == 12 else {"15", "30", "60"}), cut
    assert m["counts"]["floored"] == len(cut)
    # a timeframe the floor did not reach is byte for byte what it was
    for tf in set(packs) - cut:
        assert _rows_of(packs[tf]) == _rows_of(raw[tf]), tf


def test_a_copy_the_floor_cut_claims_no_series_from_and_one_that_starts_after_it_still_does(monkeypatch):
    """The client's whole-series mark (reducer `wholeFrom`) comes only from the pack's `series_from`: a cut copy must not
    state one, or the lake would never join the older (clean) ETH depth below it."""
    floor = _days(45)[-5]
    t = _junked(_store(), floor)
    for tf in ("5", "15", "30"):
        t[("AAA", tf)] = t[("AAA", tf)][-500:]          # SHORT series: fewer rows than read, so "every stored row" by count
    t |= {("NEW", tf): [r for r in rows if ffseed.session_ymd_of({"t": r[0]}, tf) >= int(floor.strftime("%Y%m%d"))]
          for (s, tf), rows in _store().items()}
    sf = lambda sym, tf, n: t[(sym, tf)][0][0]
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "0")
    _m, before = _build(_fake_read(t), symbols=["AAA", "NEW"], series_from=sf)
    assert "AAA" in fmt.read_trailer(before["30"]).get("series_from", {}), "NON-VACUITY: unfloored, the short copy states it"
    monkeypatch.setenv("FFSEED_ETH_FLOOR", floor.isoformat())
    _m, packs = _build(_fake_read(t), symbols=["AAA", "NEW"], series_from=sf)
    assert fmt.read_trailer(packs["5"])["series_from"]["AAA"] == t[("AAA", "5")][0][0], "a copy the floor did not reach: as before"
    for tf in ("15", "30", "60"):
        stated = fmt.read_trailer(packs[tf]).get("series_from", {})
        assert "AAA" not in stated, f"{tf}: the floor cut it, it claims nothing"
        assert stated.get("NEW") == t[("NEW", "15" if tf == "60" else tf)][0][0], f"{tf}: a series after the floor states its own"
        assert min(_sessions(_rows_of(packs[tf], "AAA"), tf)) >= int(floor.strftime("%Y%m%d"))


def test_a_1m_copy_the_floor_cut_claims_no_series_from_either(monkeypatch):
    """Every series shorter than the depth (so each would state its `series_from`), the floor on the as-of session: the
    1m too is cut (its earlier session goes) and claims nothing."""
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "2000")
    t = _store()
    sf = lambda sym, tf, n: t[(sym, tf)][0][0]
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "0")
    _m, before = _build(_fake_read(t), series_from=sf)
    assert "AAA" in fmt.read_trailer(before["1"]).get("series_from", {}), "NON-VACUITY: unfloored, the 1m states it"
    monkeypatch.setenv("FFSEED_ETH_FLOOR", ASOF.isoformat())
    m, packs = _build(_fake_read(t), series_from=sf)
    assert "1" in packs and _sessions(_rows_of(packs["1"]), "1") == {int(ASOF.strftime("%Y%m%d"))}
    for tf in packs:
        assert "series_from" not in fmt.read_trailer(packs[tf]), tf
    assert m["counts"]["floored"] == 5


def test_the_floor_sessions_first_hour_is_whole_even_when_its_first_quarter_is_not_on_the_hour(monkeypatch):
    """The floor drops whole sessions, so the 60m's first hour (04:00) of the floor session is every quarter of it, even
    when nothing traded 04:00-04:15 (a thin name): it is kept, as the lake and the server hold it."""
    floor = _days(45)[-12]
    t = _junked(_store(), floor)
    t[("AAA", "15")] = [r for r in t[("AAA", "15")] if datetime.fromtimestamp(r[0], ET).strftime("%H:%M") != "04:00"
                        or ffseed.session_ymd_of({"t": r[0]}, "15") != int(floor.strftime("%Y%m%d"))]
    monkeypatch.setenv("FFSEED_ETH_FLOOR", floor.isoformat())
    _m, packs = _build(_fake_read(t))
    first = _rows_of(packs["60"])[0]
    assert datetime.fromtimestamp(first["t"], ET) == datetime(floor.year, floor.month, floor.day, 4, 0, tzinfo=ET)
    assert first["v"] == 3 * 100 * 15, "the 04:00 hour of the floor session: its three quarters"


def test_the_floor_is_read_in_each_child_from_the_environment(monkeypatch):
    """The packs are read in clean children (`_children`), which call `read_part` with no floor argument: the env is it."""
    floor = _days(45)[-5]
    t = _junked(_store(), floor)
    monkeypatch.setenv("FFSEED_ETH_FLOOR", floor.isoformat())
    part = eth.read_part(ASOF, ["AAA"], 600, 60, read=_fake_read(t), complete=YES, series_from=lambda *a: None)
    assert part["count"]["floored"] == 3          # 15 / 30 / 60 (the 5m's 600 rows are ~3 sessions: not reached)
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "0")
    part = eth.read_part(ASOF, ["AAA"], 600, 60, read=_fake_read(t), complete=YES, series_from=lambda *a: None)
    assert part["count"]["floored"] == 0


def test_the_y_packs_hold_only_rows_at_or_after_the_junk_floor_too(r2x, monkeypatch):
    store, puts, calls, t = r2x
    floor = _days(45)[-12]
    t.update(_junked(t, floor))
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setenv("FFSEED_ETH_FLOOR", floor.isoformat())
    m = eth.run_due(NOW)
    assert set(m["ext"]) == set(m["tfs"]) == {"1", "5", "15", "30", "60"}
    assert m["junk_floor"] == floor.isoformat()
    _check_floor({tf: store[e["key"]] for tf, e in m["ext"].items()}, t, floor, syms=("BBB", "CCC", "DDD"))
    _check_floor({tf: store[e["key"]] for tf, e in m["tfs"].items()}, t, floor)


def test_the_regular_hours_packs_do_not_read_the_floor(monkeypatch):
    """The main / x packs (ffseed.build_tf) are unchanged by FFSEED_ETH_FLOOR: the same bytes, junk-era rows included."""
    floor = _days(45)[-12]
    t = _junked(_store(), floor)
    read = lambda sym, tf, count: ([dict(zip("tohlcv", r)) for r in t.get((sym, tf), [])][-count:],
                                   len(t.get((sym, tf), [])[-count:]))
    out = {}
    for env in ("0", floor.isoformat()):
        monkeypatch.setenv("FFSEED_ETH_FLOOR", env)
        out[env] = ffseed.build_tf("30", ["AAA"], ASOF, "B", depth=600, read=read, complete=lambda s, tf: True)[0]
    assert out["0"] == out[floor.isoformat()]
    assert min(_sessions(fmt.read_served(out["0"], "AAA"), "30")) < int(floor.strftime("%Y%m%d")), \
        "NON-VACUITY: the regular pack reaches before the floor"
