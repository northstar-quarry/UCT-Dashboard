"""`rth_rows`: a regular-hours first read asked in DRAWN rows (api/services/bars_rth_window.py, 2026-12-09).

A regular-hours chart draws only the regular-session rows of an answer, and `bars=` counts stored rows: the first ask drew
390-468 rows, under the 600 a view needs, so every regular-hours first answer waited on the lake's depth join.
  N1 the store holds them: `bars` becomes the stored rows from the regular open of the session completing N buckets
  N2 the store does not hold them (a short series): `bars` exactly as asked (today's answer, no new slow path)
  N3 only an ordinary regular-hours intraday first read: a delta, a replay, ETH, D, a non-positive N leave `bars`
  N4 never fewer rows than asked; any read failure leaves `bars`
  N5 serve_bars_http: without `rth_rows` serve_bars is called exactly as before; with it, at the counted `bars`
  N6 the web route hands `rth_rows` to the tier and to the local serve only when asked
  N7 the served window holds the stored rows, so the serve never takes the deep fetch (`is_partial` is false); and a
     series whose old answer could carry the whole-series stamp (`series_from`) is asked exactly as before
  N8 one index read: the count never reads a row (review of #4438)
  N9 N is rounded up onto the ladder: widths between two rungs share one answer (and one edge copy)
  N10 (2026-12-30) the night of a name that trades overnight is not counted in: no answer carries it
  N11 a store that ends just behind the window is deep enough for the ask (no vendor fetch before the first paint)
  N12 a name that trades through the night by right (crypto) is counted whole
  N13 the count without the night is the read's own rule, row for row, and still reads no row
  N14 a name that misses a few bars still gets every row its view draws
"""
from datetime import date, datetime, timedelta

import pytest
from starlette.responses import JSONResponse

from api.routers import bars as br
from api.services import bars_fetch as bf
from api.services import bars_rth_window as rw
from api.services import bars_sqlite as bs
from api.services.ffseed import ET, is_rth_bar, is_trading_day
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture


def _days(n, end=date(2026, 12, 8)):
    out, d = [], end
    while len(out) < n:
        if is_trading_day(d):
            out.append(d)
        d -= timedelta(days=1)
    return sorted(out)


WINTER, SUMMER = date(2026, 12, 8), date(2026, 8, 14)


def _five_minute_rows(sessions, end=WINTER, night=False):
    """5m rows 04:00-20:00 ET for `sessions` trading days (192 a day, 78 of them regular-session). `night`: from 20:00 ET
    of the evening before, as a name that trades overnight is stored (288 a day)."""
    rows = []
    for d in _days(sessions, end):
        t0 = int(datetime(d.year, d.month, d.day, 4, 0, tzinfo=ET).timestamp())
        for i in range(-96 if night else 0, 192):
            rows.append({"t": t0 + i * 300, "o": 10, "h": 11, "l": 9, "c": 10.5, "v": 100})
    return rows


def _put(sym, rows, tf="5"):
    bs.put_bars(sym, tf, rows)


def test_N1_the_store_holds_them_bars_reaches_the_nth_regular_row(store):
    _put("DEEP", _five_minute_rows(15))            # 15 sessions: 1,170 regular rows, 2,880 stored
    n = rw.first_paint_bars("DEEP", "5", 1152, 600, session="rth")
    rows = bs.get_bars("DEEP", "5", n)
    drawn = sum(1 for r in rows if is_rth_bar(int(r[0])))
    assert drawn >= 600
    assert drawn - 78 < 600 + 78                  # at most one session past N, besides the newest (forming) one
    assert n > 1152 and n == len(rows)
    # the window starts AT a regular open (no extended-hours row older than it is sent)
    t0 = datetime.fromtimestamp(int(rows[0][0]), ET)
    assert (t0.hour, t0.minute) == (9, 30)
    # (the old ask drew short: the reason for the param)
    old = bs.get_bars("DEEP", "5", 1152)
    assert sum(1 for r in old if is_rth_bar(int(r[0]))) < 600


def test_N2_a_short_series_is_asked_exactly_as_today(store):
    _put("THIN", _five_minute_rows(5))             # 390 regular rows: fewer than 600 + 78
    assert rw.first_paint_bars("THIN", "5", 1152, 600, session="rth") == 1152
    assert rw.first_paint_bars("NONE", "5", 1152, 600, session="rth") == 1152


def test_N3_only_an_ordinary_regular_hours_intraday_first_read(store):
    _put("DEEP", _five_minute_rows(15))
    for kw in ({"since": "1765000000"}, {"to": "2026-12-01"}, {"session": "eth"}):
        assert rw.first_paint_bars("DEEP", "5", 1152, 600, **kw) == 1152, kw
    assert rw.first_paint_bars("DEEP", "D", 600, 600) == 600
    for n in (0, -5, None, "x"):
        assert rw.first_paint_bars("DEEP", "5", 1152, n, session="rth") == 1152, n
    # an absent session on an intraday read is the regular session (the legacy ask)
    assert rw.first_paint_bars("DEEP", "5", 1152, 600, session="") > 1152


def test_N4_never_fewer_rows_and_a_failed_read_leaves_bars(store):
    _put("DEEP", _five_minute_rows(15))
    assert rw.first_paint_bars("DEEP", "5", 2800, 100, session="rth") == 2800

    def _boom(*a, **k):
        raise RuntimeError("store down")
    assert rw.first_paint_bars("DEEP", "5", 1152, 600, session="rth", bounds=_boom) == 1152
    assert rw.first_paint_bars("DEEP", "5", 1152, 600, session="rth", count_from=_boom) == 1152


def test_N5_serve_bars_http_old_asks_unchanged_new_asks_counted(store, monkeypatch):
    _put("DEEP", _five_minute_rows(15))
    calls = []
    monkeypatch.setattr(br, "serve_bars", lambda *a: calls.append(a) or JSONResponse({}))
    br.serve_bars_http("DEEP", "5", 1152, "", "", 0, "rth")
    assert calls[-1] == ("DEEP", "5", 1152, "", "", 0, "rth")
    br.serve_bars_http("DEEP", "5", 1152, "", "", 0, "rth", rth_rows=600)
    assert calls[-1][2] == rw.first_paint_bars("DEEP", "5", 1152, 600, session="rth") > 1152
    br.serve_bars_http("THIN", "5", 1152, "", "", 0, "rth", rth_rows=600)
    assert calls[-1] == ("THIN", "5", 1152, "", "", 0, "rth")


class _Req:
    headers = {}


async def test_N6_the_web_route_hands_rth_rows_on_only_when_asked(monkeypatch):
    monkeypatch.setenv("BARS_PROXY_ENABLED", "1")
    monkeypatch.setenv("BARS_PROXY_PCT", "100")
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://bars-api.internal:8080")
    sent = []

    async def _proxy(*a, **k):
        sent.append(k)
        return JSONResponse({"src": "tier"})
    monkeypatch.setattr(br, "_proxy_bars_to_tier", _proxy)
    await br.get_bars("AAPL", tf="5", bars=1152, since="", to="", warm=0, session="rth", rth_rows=600, request=_Req())
    await br.get_bars("AAPL", tf="5", bars=1152, since="", to="", warm=0, session="rth", rth_rows=0, request=_Req())
    assert sent == [{"rth_rows": 600}, {}]
    # ...and the local serve the same
    monkeypatch.delenv("BARS_ORIGIN_URL")
    local = []
    monkeypatch.setattr(br, "serve_bars_http", lambda *a, **k: local.append(k) or JSONResponse({}))
    await br.get_bars("AAPL", tf="5", bars=1152, since="", to="", warm=0, session="rth", rth_rows=600, request=_Req())
    await br.get_bars("AAPL", tf="5", bars=1152, since="", to="", warm=0, session="rth", rth_rows=0, request=_Req())
    assert [k.get("rth_rows") for k in local] == [600, None]


def test_N7_the_counted_window_is_held_so_the_serve_is_never_partial(store):
    _put("DEEP", _five_minute_rows(15))
    n = rw.first_paint_bars("DEEP", "5", 1152, 600, session="rth")
    assert n >= 1200                               # past the deep threshold by count...
    held = len(bs.get_bars("DEEP", "5", n))
    assert held >= n * 0.9                         # ...but the store holds them: bars_fetch `is_partial` is false
    # `series_from` (#4378): the whole-series stamp needs a recorded full fetch as deep as the ask, so a deeper ask can
    # lose it. It never costs a paint: the ask grows only where the store holds MORE rows than today's ask, so today's
    # answer could not reach the series' first row (no whole-series short paint rode on it); a series the store holds
    # whole within today's ask is asked exactly as today, stamp and all.
    assert len(bs.get_bars("DEEP", "5", 100_000)) > 1152
    _put("WHOLE", _five_minute_rows(5))            # 960 stored rows: the whole series inside today's 1152
    assert rw.first_paint_bars("WHOLE", "5", 1152, 600, session="rth") == 1152


def test_N8_the_count_reads_no_row(store, monkeypatch):
    _put("DEEP", _five_minute_rows(15))
    expect = rw.first_paint_bars("DEEP", "5", 1152, 600, session="rth")

    def _no_rows(*a, **k):
        raise AssertionError("the count read rows")
    monkeypatch.setattr(bs, "get_bars", _no_rows)
    monkeypatch.setattr(bs, "get_bars_packed", _no_rows)
    assert rw.first_paint_bars("DEEP", "5", 1152, 600, session="rth") == expect > 1152


def test_N9_n_is_rounded_up_onto_the_ladder(store):
    _put("DEEP", _five_minute_rows(25))
    at = {n: rw.first_paint_bars("DEEP", "5", 1152, n, session="rth") for n in (1, 600, 601, 700, 800, 801)}
    assert at[1] == at[600]
    assert at[601] == at[700] == at[800] > at[600]
    assert at[801] > at[800]
    assert rw.ladder(5000) == rw.RTH_ROWS_LADDER[-1] and rw.ladder(1) == rw.RTH_ROWS_LADDER[0]


@pytest.mark.parametrize("end", [WINTER, SUMMER])
def test_N10_the_night_is_not_counted_in(store, end):
    _put("DAYS", _five_minute_rows(15, end))
    _put("NIGHT", _five_minute_rows(15, end, night=True))
    assert bs.count_from("NIGHT", "5", 0) == 15 * 288, "the store holds the night"
    days = rw.first_paint_bars("DAYS", "5", 1152, 600, session="rth")
    night = rw.first_paint_bars("NIGHT", "5", 1152, 600, session="rth")
    # sqlite leaves out seven of a night's eight hours (`_NOT_NIGHT`); the eighth, another UTC hour in winter than in
    # summer, is the calendar's to judge and is counted: 12 rows a night, 8 nights (9 with the half day in the window)
    assert days < night <= days + 9 * 12
    rows, held = bf.read_newest("NIGHT", "5", night, with_raw=True)
    assert held == len(rows) == night
    as_days = [r[0] for r in bf.read_newest("DAYS", "5", days)]
    assert [r[0] for r in rows][-days:] == as_days, "the same window, and no row of the night in it"
    assert sum(1 for r in rows if is_rth_bar(int(r[0]))) >= 600


def test_N11_a_store_that_ends_behind_the_window_is_deep_enough(store):
    rows = _five_minute_rows(15, night=True)
    start = rw.window_start("5", rows[-1]["t"], 600)
    _put("JUST", [r for r in rows if r["t"] >= start])
    n = rw.first_paint_bars("JUST", "5", 1152, 600, session="rth")
    _, held = bf.read_newest("JUST", "5", n, with_raw=True)
    assert n >= bf._DEEP_REQUEST_THRESHOLD and held >= n * 0.9       # bars_fetch `is_partial` is false
    # what it was: with the night in it the ask passed what the store can answer, and at this size that is a vendor fetch
    # inside the request
    assert held < bs.count_from("JUST", "5", start) * 0.9


def test_N12_a_name_that_trades_through_the_night_is_counted_whole(store):
    rows = _five_minute_rows(15, night=True)
    _put("X:BTCUSD", rows)
    start = rw.window_start("5", rows[-1]["t"], 600)
    whole = sum(1 for r in rows if r["t"] >= start)
    assert rw.first_paint_bars("X:BTCUSD", "5", 1152, 600, session="rth") == whole > 1152
    assert len(bf.read_newest("X:BTCUSD", "5", whole)) == whole


def test_N13_the_count_is_the_reads_own_and_reads_no_row(store, monkeypatch):
    rows = _five_minute_rows(6, night=True)
    _put("NIGHT", rows)
    read = [r[0] for r in bs.get_bars_without_night("NIGHT", "5", 10_000)]
    assert 6 * 192 <= len(read) < len(rows)
    for t in (0, rows[0]["t"], rows[500]["t"], rows[501]["t"], rows[-1]["t"], rows[-1]["t"] + 1):
        want = sum(1 for r in read if r >= t)
        assert bs.count_from("NIGHT", "5", t, without_night=True) == want, t
        for limit in (100, 10_000):
            assert bs.count_from("NIGHT", "5", t, limit=limit, without_night=True) == min(limit, want), t
        assert bs.count_from("NIGHT", "5", t) == sum(1 for r in rows if r["t"] >= t), t
        assert bs.count_from("NIGHT", "5", t, limit=100) == min(100, sum(1 for r in rows if r["t"] >= t)), t
    # one index range, as without it: sqlite's own plan of the two statements
    said, c = [], bs._conn()
    c.set_trace_callback(said.append)
    bs.count_from("NIGHT", "5", 0)
    bs.count_from("NIGHT", "5", 0, without_night=True)
    c.set_trace_callback(None)
    plain, day = [[r[-1] for r in c.execute("EXPLAIN QUERY PLAN " + q)] for q in said[-2:]]
    assert plain == day == ["SEARCH ohlcv USING PRIMARY KEY (ticker=? AND tf=? AND ts>?)"]


@pytest.mark.parametrize("day", [date(2026, 12, 30), date(2026, 12, 31), date(2027, 1, 4), date(2027, 1, 5), date(2026, 8, 14)])
def test_N14_a_name_that_misses_a_few_bars_still_gets_every_row_its_view_draws(store, day):
    # before the opening of `day`: of the 15-minute bars the store holds, those from 04:00 to 09:30 are the day's only ones
    rows = []
    for d in _days(40, day):
        t0 = int(datetime(d.year, d.month, d.day, 4, 0, tzinfo=ET).timestamp())
        rows += [{"t": t0 + i * 900, "o": 10, "h": 11, "l": 9, "c": 10.5, "v": 100} for i in range(22 if d == day else 64)]
    regular = [r["t"] for r in rows if is_rth_bar(r["t"])]
    none_traded = set(regular[-1::-50][:12])                          # twelve quarters of an hour without a trade
    _put("QUIET", [r for r in rows if r["t"] not in none_traded], "15")
    n = rw.first_paint_bars("QUIET", "15", 1152, 600, session="rth")
    assert sum(1 for r in bs.get_bars("QUIET", "15", n) if is_rth_bar(int(r[0]))) >= 600
    # and what that takes is a day more at most
    assert n <= 1152 + 26 * 64


def test_N15_every_step_of_the_ladder_has_a_row_in_fifty_to_spare():
    for day in (date(2026, 12, 30), date(2026, 12, 8), date(2026, 8, 14)):
        newest = int(datetime(day.year, day.month, day.day, 8, 0, tzinfo=ET).timestamp())
        for tf, step in rw.PERIOD_MIN.items():
            for want in rw.RTH_ROWS_LADDER:
                d, have, days = datetime.fromtimestamp(rw.window_start(tf, newest, want), ET).date(), 0, 0
                while d < day:
                    if is_trading_day(d):
                        have, days, one = have + rw._buckets(tf, d), days + 1, rw._buckets(tf, d)
                        first = one if days == 1 else first
                    d += timedelta(days=1)
                assert have >= want + want // 50, (day, tf, want, have)
                assert have - first < want + want // 50, (day, tf, want, "a session more than it takes")
