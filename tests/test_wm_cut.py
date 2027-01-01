"""Weeks and months cut off at their START get all their days (2027-01-01, api/services/wm_from_daily.py `cut_symbol`). DARK: BARS_WM_CUT.

  C1  off by default: no loop, nothing looked for, nothing written
  C2  a cut week and month become the resample of all their days, whatever number of days was kept; no other row moves, the old rows are
      in the undo log, the history revs move, the daily stays
  C3  nothing CLOSE is taken for cut: a share, the last digit, the first days instead of the last, a day missing inside, the running period
  C4  what stays and is counted: the daily lacks a day or begins on the same day; the missing days stand on another price scale, or on one
      nobody proved; quotes of days without a trade; a correction in its place; taken back by hand
  C5  a ticker whose daily cannot be judged is skipped and stays in the list
  C6  the search: one line with rows by timeframe and three times ten examples; goes on where a night stopped; once a week
  C7  the write: only what a whole look under `dry` found, judged anew; goes on the next evening
  C8  one undo takes back this job's rewrites and nobody else's
  C9  the clock: the evening of a session, after the store's final daily, over before the copies' rows are published
  C10 one thread, two jobs: each has its own switch, and neither's failure is the other's
All data synthetic.
"""
import json
import math
import random
import time
from datetime import date, datetime
from types import SimpleNamespace

import pytest

from api.services import bars_fetch as bf, bars_live_store as bls, bars_sqlite as bs, ffseed, wm_from_daily as wfd, wm_served
from tests.test_ffseed_wm import store  # noqa: F401 -- fixture
from tests.test_wm_from_daily import LAST, _key, _put, _rows, _rs, _sessions

TFS = wfd.TFS


BEGIN = date(2026, 6, 1)           # a Monday: the first session of its week and of its month


def _walk(seed=7, volume=True, night=0.02):
    """A daily from BEGIN to LAST that goes up and down (every period's open, high, low and close come from different days); a night moves it
    by `night` at most."""
    rnd, c, out = random.Random(seed), 50.0, []
    for d in (x for x in _sessions(160) if x >= BEGIN):
        o = round(c * (1 + rnd.uniform(-night, night)), 4)
        c = round(o * (1 + rnd.uniform(-0.04, 0.04)), 4)
        out.append({"t": d.isoformat(), "o": o, "h": round(max(o, c) * (1 + rnd.uniform(0.001, 0.02)), 4),
                    "l": round(min(o, c) * (1 - rnd.uniform(0.001, 0.02)), 4), "c": c, "v": rnd.randrange(1000, 9000) if volume else 0})
    return out


def _days(tf, daily, key):
    return [b for b in daily if bf._wm_key_of(tf, _key(b)) == key]


def _img(tf, days):
    return bf._wm_image(_rs(tf, days)[0])


def _keys(tf, daily):
    return sorted({bf._wm_key_of(tf, _key(b)) for b in daily})


def _bar(k, row):
    return {"t": wfd._iso(k), **dict(zip("ohlcv", row))}


def _lay(sym="AAA", daily=None, cut=None, **other):
    """The daily, its own W / M, and `cut` {(tf, n-th period): days kept} of them cut off at their start. Returns (daily, {(tf, key): row before})."""
    daily = daily or _walk()
    _put(sym, "D", daily)
    was = {}
    for tf in TFS:
        keys = _keys(tf, daily)
        rows = {k: _img(tf, _days(tf, daily, k)) for k in keys}
        for (t, i), n in (cut or {}).items():
            if t == tf:
                rows[keys[i]] = _img(tf, _days(tf, daily, keys[i])[-n:])
                was[tf, keys[i]] = rows[keys[i]]
        for (t, i), row in other.get("rows", {}).items():
            if t == tf:
                rows[keys[i]] = row(rows[keys[i]], _days(tf, daily, keys[i]))
        _put(sym, tf, [_bar(k, r) for k, r in rows.items()])
    return daily, was


def _all(*syms):
    return {(s, tf): _rows(s, tf) for s in syms or ("AAA",) for tf in ("D", *TFS)}


def _revs(sym="AAA"):
    return wfd._revs(bs._conn(), sym)


def _find(by="dry", **k):
    """A look under the switch `by`. (only one under `dry` says what `_write` may write)"""
    k.setdefault("splits", lambda: {})
    with pytest.MonkeyPatch.context() as m:
        m.setenv("BARS_WM_CUT", by)
        return wfd.cut_find(pause=0, **k)


def _write(**k):
    k.setdefault("splits", lambda: {})
    return wfd.cut_write(pause=0, **k)


@pytest.fixture
def on(store, monkeypatch, tmp_path):  # noqa: F811
    import api.services.bars_api_roles as roles
    monkeypatch.setattr(roles, "leader_only", lambda *a, **k: None)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BARS_WM_CUT", "1")
    for name in ("BARS_WM_FROM_D", "BARS_WM_BACK_WRITE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("BARS_CORRECTIONS_SERVE", "0")
    monkeypatch.setenv("BARS_REBUILD_SERVE", "0")
    monkeypatch.setattr(wfd, "_today", lambda: LAST)
    monkeypatch.setattr(ffseed, "building", lambda: False)
    return monkeypatch


CUT = {("M", 2): 7, ("W", 5): 2}


def test_C1_off_by_default(on, tmp_path):
    _lay(cut=CUT)
    before = _all()
    for v in (None, "0", "", "yes"):
        on.delenv("BARS_WM_CUT", raising=False) if v is None else on.setenv("BARS_WM_CUT", v)
        assert wfd.cut_mode() == "0" and wfd.start_nightly_loop() is False
        for now in (datetime(2026, 11, 18, 3, 30), datetime(2026, 11, 18, 20, 20)):
            wfd.cut_tick(now, {})
        assert _write() == {"refused": "BARS_WM_CUT is not 1"}
    assert _all() == before and not (tmp_path / wfd.CUT_STATE).exists()
    on.setenv("BARS_WM_CUT", "dry")
    assert _find()["rows"] == {"W": 1, "M": 1}, "NON-VACUITY: there is something to find"
    assert _write() == {"refused": "BARS_WM_CUT is not 1"}
    assert _all() == before


def test_C2_all_its_days_and_nothing_else(on):
    daily, was = _lay(cut=CUT)
    before, revs = _all(), _revs()
    assert len(was) == 2 and all(before["AAA", tf][k] == row for (tf, k), row in was.items())
    bf.cache.set("bars_AAA_M_x", {"old": 1}, 60)
    _find()
    assert _all() == before, "the search writes nothing"
    res = _write()
    assert (res["tickers"], res["rows"], res["still"]) == (1, {"W": 1, "M": 1}, 0)
    now = _all()
    for (tf, k), row in was.items():
        want = _img(tf, _days(tf, daily, k))
        assert now["AAA", tf].pop(k) == want != row
        before["AAA", tf].pop(k)
    assert now == before
    logged = bs._conn().execute("SELECT tf, ts, o, h, l, c, v FROM wm_rewrite_undo WHERE ticker='AAA' AND reverted IS NULL").fetchall()
    assert {(r[0], int(r[1])): tuple(r[2:]) for r in logged} == was, "the old row of each is in the undo log"
    assert _revs()[0] == revs[0] and _revs()[1] > revs[1] and _revs()[2] > revs[2]
    assert bf.cache.get("bars_AAA_M_x") is None, "no answer made from the old row is served on"
    assert wfd.checked("AAA")[0] is True, "W and M are the daily's own now"
    assert _write()["tickers"] == 0 and _find()["rows"] == {"W": 0, "M": 0}


@pytest.mark.parametrize("volume", [True, False])            # (an index has no volume: its prices decide)
def test_C2_however_many_days_were_kept(on, volume):
    daily = _walk(volume=volume)
    for tf in TFS:
        days = _days(tf, daily, _keys(tf, daily)[3])
        assert len(days) in (5, 21, 22)
        for n in range(1, len(days)):
            got = wfd._kept_days(_img(tf, days[-n:]), days, lambda d: _img(tf, d))      # noqa: B023
            assert got is not None and _img(tf, days[-got:]) == _img(tf, days[-n:]) and (not volume or got == n), (tf, n)
        assert wfd._kept_days(_img(tf, days), days, lambda d: _img(tf, d)) is None, "a whole one is not cut"   # noqa: B023


def _less(field, by):
    i = "ohlcv".index(field)

    def row(_whole, days):
        r = list(_img("M", days[-7:]))
        r[i] = round(r[i] + by, 4)
        return tuple(r)
    return row


@pytest.mark.parametrize("row", [
    _less("v", 1), _less("v", -1), _less("o", 0.0001), _less("h", 0.0001), _less("l", -0.0001), _less("c", 0.0001),
    lambda _w, days: _img("M", days[:7]),                     # its FIRST days: a month frozen while it ran (another job's)
    lambda _w, days: _img("M", days[5:12]),                   # days from its middle
    lambda _w, days: _img("M", days[-9:-5] + days[-4:]),      # its last days without one
    lambda _w, days: (*_img("M", days[-7:])[:4], _img("M", days)[4]),      # the prices of the last days on the whole volume
    lambda _w, days: (*_img("M", days)[:4], _img("M", days[-7:])[4]),      # ...and the other way round
])
def test_C3_nothing_close_is_taken_for_cut(on, row):
    _lay(rows={("M", 2): row})
    before = _all()
    line = _find()
    assert line["rows"] == {"W": 0, "M": 0} and line["with"] == 0 and line["left"] == {}
    _write()
    assert _all() == before


def test_C3_the_running_period_is_the_read_overlays(on):
    daily, was = _lay(cut={("M", -1): 2, ("W", -1): 1})
    before, line = _all(), _find()
    assert len(was) == 2 and line["rows"] == {"W": 0, "M": 0} and line["left"] == {}, "not its own, so not even counted"
    _write()
    assert _all() == before


def test_C4_a_day_missing_in_the_daily(on):
    daily = _walk()
    k = _keys("M", daily)[2]
    days = _days("M", daily, k)
    gone = days[3]["t"]
    short = [b for b in daily if b["t"] != gone]
    _lay(daily=short, cut={("M", 2): 7})
    before = _all()
    line = _find()
    assert (line["rows"]["M"], line["left"]) == (0, {"a day missing": 1})
    _write()
    assert _all() == before


def test_C4_the_daily_begins_on_the_same_day(on):
    """Nothing to mend with: the daily itself has no day before the change of symbol (a listing looks the same). Counted."""
    daily = _walk()
    k = _keys("M", daily)[2]
    daily = [b for b in daily if b["t"] >= _days("M", daily, k)[-7]["t"]]
    _lay(daily=daily)
    assert date.fromisoformat(daily[0]["t"]).weekday() != 0, "in the middle of its week too"
    line = _find()
    assert line["rows"] == {"W": 0, "M": 0} and line["left"] == {"begins there": 2}


def test_C4_the_first_period_of_a_listing_has_all_its_days_where_the_series_begins_with_it(on):
    daily = _walk()
    k = _keys("M", daily)[2]
    daily = [b for b in daily if b["t"] >= _days("M", daily, k)[-15]["t"]]
    _lay(daily=daily, cut={("M", 0): 11})
    assert _find()["rows"]["M"] == 1, "the stock's own first month, four days short"
    _put("AAA", "M", [_bar(20200101, (1, 2, 0.5, 1.5, 9))])
    line = _find()
    assert line["rows"]["M"] == 0 and line["left"]["a day missing"] == 1, "an older month: the daily does not know all days of this one"


def test_C4_a_correction_in_its_place_stays(on):
    from api.services import bars_corrections as cor
    _daily, was = _lay(cut={("M", 2): 7})
    (_tf, k), = was
    real = cor.apply_rows
    on.setattr(cor, "apply_rows", lambda t, tf, rows, *a: [(r[0], r[1], r[2] + 1, *r[3:]) if tf == "M" and r[0] == k and not cor._raw.get()
                                                           else r for r in real(t, tf, rows, *a)])     # (a raw read gets the row as stored)
    line = _find()
    assert line["rows"] == {"W": 0, "M": 0} and line["left"] == {"corrected": 1}


def test_C4_one_taken_back_by_hand_stays(on):
    _lay(cut={("M", 2): 7})
    before = _all()
    _find()
    assert _write()["rows"]["M"] == 1
    assert bf.wm_undo("AAA", "M")["restored"] == 1
    assert _all() == before
    line = _find()
    assert line["rows"] == {"W": 0, "M": 0} and line["left"] == {"taken back by hand": 1}


AUG = ("M", 2)             # August 2026 of `_walk`; cut to its last 7 sessions it begins on Friday the 21st


def _august(daily):
    k = _keys("M", daily)[AUG[1]]
    return k, _days("M", daily, k)


def _times(days, f):
    for b in days:
        b.update({x: round(b[x] * f, 4) for x in "ohlc"})


def _stays(on, tmp_path, daily, kept, left, named, splits=lambda: {}):
    """August, cut to its last `kept` days, is left for the reason `left` and named `named`, and nothing is written. (the line that named it)"""
    k, _days_ = _august(daily)
    _lay(daily=daily, cut={AUG: kept})
    before = _all()
    line = _find(splits=splits)
    assert (line["rows"]["M"], line["left"], line["named"]) == (0, {left: 1}, [f"AAA M {wfd._iso(k)} {x}" for x in named])
    _write(splits=splits)
    assert _all() == before
    return line


def _lifted(tmp_path):
    """Looked at by hand: this job's own list lifts the doubt, for the search and for the write; the nightly job's does not."""
    nightly = tmp_path / "wm_from_daily_proven.txt"
    nightly.write_text("AAA\n")
    assert _find()["rows"]["M"] == 0
    nightly.unlink()
    (tmp_path / wfd.CUT_PROVEN).write_text("AAA\n")
    assert _find()["rows"]["M"] == 1 and _write()["rows"]["M"] == 1


@pytest.mark.parametrize("times", [1.8, 0.5])
def test_C4_a_missing_day_far_from_the_first_kept_one(on, tmp_path, times):
    daily = _walk()
    _k, days = _august(daily)
    _times(days[:3], times * days[-7]["o"] / days[2]["o"])
    _stays(on, tmp_path, daily, 7, "apart", ["a day far off"])
    _lifted(tmp_path)


@pytest.mark.parametrize("times", [1.4, 0.75])
def test_C4_CONTROL_days_as_far_apart_as_a_month_may_be(on, times):
    daily = _walk()
    _k, days = _august(daily)
    _times(days[:3], times * days[-7]["o"] / days[2]["o"])
    _lay(daily=daily, cut={AUG: 7})
    assert _find()["rows"]["M"] == 1


@pytest.mark.parametrize("night, times", [(0.02, 2.0), (0.02, 1.5), (0.02, 1.16), (0.02, 0.86), (0.02, 0.5), (0.02, 1.08), (0.02, 0.92), (0.05, 1.16), (0.003, 1.04), (0.003, 0.96)])
def test_C4_all_missing_days_on_another_scale(on, tmp_path, night, times):
    """The seam, where the days of the second source are joined to the vendor's: a 2-for-1, a 3-for-2, four stock dividends of 4 % (CX), two or one
    of them. That it is cut is as true as ever, but its other days are not on its scale."""
    daily = _walk(night=night)
    k, days = _august(daily)
    _times(days[:-7], times)
    _stays(on, tmp_path, daily, 7, "apart", [f"{days[-7]['o'] / days[-8]['c']:.3f} over the seam"])
    _lifted(tmp_path)


@pytest.mark.parametrize("night, times", [(0.003, 1.02), (0.02, 1.04), (0.02, 0.98)])
def test_C4_CONTROL_a_step_as_large_as_the_stocks_own_nights(on, night, times):
    daily = _walk(night=night)
    _k, days = _august(daily)
    _times(days[:-7], times)
    _lay(daily=daily, cut={AUG: 7})
    assert _find()["rows"]["M"] == 1


def test_C4_KNOWN_LIMIT_a_jump_on_that_very_night_hides_the_scale(on):
    """(an independent reader's case) The missing days stand 1.16 times too high, and the stock jumped by a fifth on the one night of the seam: what
    is left of the step is an ordinary night, so no price tells it from a right one (a split of that size is declared, on another date). It is
    written. The old row's log and `undo` are the way back."""
    def splits():
        return {"AAA": [("2026-10-01", 1.16)]}
    daily = _walk()
    k, days = _august(daily)
    _times(days[:-7], 1.16 * 0.97 * days[-7]["o"] / max(b["h"] for b in days[:-7]))
    step, most = wfd._seam(daily, daily.index(days[-7]))
    assert step < most and max(b["h"] for b in days[:-7]) > 1.12 * days[-7]["o"], "NON-VACUITY: an ordinary night, and a scale that is off"
    _lay(daily=daily, cut={AUG: 7})
    before = _all()
    assert _find(splits=splits)["rows"]["M"] == 1 and _write(splits=splits)["rows"]["M"] == 1
    assert _rows("AAA", "M")[k] == _img("M", days)
    assert wfd.cut_undo(pause=0)["restored"] == 1 and _all() == before


def test_C4_the_seam_of_a_series_with_few_days(on):
    daily = [{"t": f"2026-08-{d}", "o": o, "h": 11, "l": 9, "c": 10.0, "v": 1} for d, o in ((3, 10.0), (4, 10.2), (5, 10.4))]
    assert wfd._seam(daily[:2], 1) == (pytest.approx(0.0198, abs=1e-4), 0.03), "no other night to go by"
    assert wfd._seam(daily, 2) == (pytest.approx(0.0392, abs=1e-4), 0.10)
    assert wfd._seam([{**daily[0], "c": 0}, daily[1]], 1)[0] == float("inf")


def test_C4_the_nights_that_count_are_those_around_the_seam(on):
    """Wild years before or after it say nothing about a calm stock."""
    daily = [{"t": str(i), "o": 10.01 if 200 <= i < 300 else 10.5, "h": 11, "l": 9, "c": 10.0, "v": 1} for i in range(500)]
    assert (wfd._seam(daily, 250)[1], wfd._seam(daily, 100)[1]) == (0.03, 0.10)


@pytest.mark.parametrize("which", [slice(2, 4), slice(-7, -5)])
def test_C4_a_missing_day_from_a_source_whose_scale_nobody_proved(on, tmp_path, which):
    """`bars_sqlite.unjoined_writes`: days filled from the second source without a proven join. Among the days kept they change nothing."""
    daily = _walk()
    _k, days = _august(daily)
    bs.put_bars("AAA", "D", [bs.AddOnlyBar(b) for b in days[which]], date_tf=True)
    assert bs.unjoined_writes("AAA", "D"), "NON-VACUITY: noted"
    if which.start > 0:
        _stays(on, tmp_path, daily, 7, "unproven", ["unproven"])
        _lifted(tmp_path)
    else:
        _lay(daily=daily, cut={AUG: 7})
        assert _find()["rows"]["M"] == 1


def _quotes(days):
    """The second source has quotes for days on which nothing traded: four different prices, no volume."""
    _times(days, 1.3)
    for b in days:
        b["v"] = 0


def test_C4_quotes_before_traded_days_do_not_give_it_their_prices(on, tmp_path):
    daily = _walk()
    _quotes(_august(daily)[1][:3])
    _stays(on, tmp_path, daily, 7, "quotes", [])


def test_C4_a_month_that_lacks_nothing_but_quotes(on, tmp_path):
    """Every share that traded is in the stored row. (the seam is the quotes' own here, so it is looked at with that doubt lifted)"""
    daily = _walk()
    _k, days = _august(daily)
    _quotes(days[:3])
    (tmp_path / wfd.CUT_PROVEN).write_text("AAA\n")
    _stays(on, tmp_path, daily, len(days) - 3, "quotes", [])


def test_C4_CONTROL_a_day_without_a_trade_that_gives_it_nothing(on):
    daily = _walk()
    _k, days = _august(daily)
    days[3].update(v=0, o=days[2]["c"], h=days[2]["c"], l=days[2]["c"], c=days[2]["c"])
    _lay(daily=daily, cut={AUG: 7})
    assert _find()["rows"]["M"] == 1


def test_C4_CONTROL_a_series_that_never_has_volume(on):
    daily, was = _lay(daily=_walk(volume=False), cut={AUG: 7})
    k, days = _august(daily)
    _find()
    assert _write()["rows"]["M"] == 1 and _rows("AAA", "M")[k] == _img("M", days)


def test_C5_a_daily_that_cannot_be_judged(on):
    daily, was = _lay(cut=CUT)
    before = _all()
    day = daily[100]["t"]
    from api.services import bars_sanitize
    ledger = wfd.ledger
    _find()
    for reason, splits, led in (("splits-unknown", lambda: None, ledger), ("ledger-unread", lambda: {}, lambda s: None),
                                ("split-missing", lambda: {"AAA": [(day, 1 / 6)]}, ledger)):
        on.setattr(bars_sanitize, "unadjusted_splits", lambda bars, declared: bool(declared))
        on.setattr(wfd, "ledger", led)
        assert wfd.cut_symbol("AAA", splits())["suspect"] == reason
        res = _write(splits=splits)
        assert res["skipped"] == {reason: 1} and res["still"] == 1 and _all() == before, reason
    on.setattr(wfd, "ledger", ledger)
    assert _write()["rows"] == {"W": 1, "M": 1}, "it stayed in the list for an evening that can"


def _many(names, cut=CUT):
    for i, s in enumerate(names):
        daily = _walk(seed=i + 1)
        for b in daily:
            b["v"] *= i + 1
        _lay(s, daily=daily, cut=cut)


NAMES = [f"ZZ{chr(65 + i)}" for i in range(12)]


def test_C6_one_line_and_ten_examples(on, caplog):
    _many(NAMES, cut={("M", 2): 7})
    _lay("AAA")
    before = _all("AAA", *NAMES)
    with caplog.at_level("WARNING", logger="api.services.wm_from_daily"):
        line = _find()
    assert _all("AAA", *NAMES) == before
    said = [r.getMessage() for r in caplog.records]
    assert len(said) == 1 and said[0].startswith("[wm-cut] found {") and "\n" not in said[0] and json.loads(said[0][15:]) == line
    assert (line["until"], line["tickers"], line["with"], line["rows"], line["to write"]) == (None, 13, 12, {"W": 0, "M": 12}, 12)
    k = sorted(before["ZZA", "M"])[2]
    daily = lambda s: [{"t": wfd._iso(ts), **dict(zip("ohlcv", r))} for ts, r in before[s, "D"].items()]       # noqa: E731
    want = {s: _img("M", _days("M", daily(s), k)) for s in NAMES}
    numbers = lambda text: tuple(map(float, text.split(",")))                                                  # noqa: E731
    first = lambda s: _days("M", daily(s), k)[-7]["t"]                                                         # noqa: E731
    night = lambda s: next(abs(math.log(b["o"] / a["c"])) for a, b in zip(daily(s), daily(s)[1:]) if b["t"] == first(s))      # noqa: E731
    change = lambda s: max(abs(n / o - 1) for o, n in zip(before[s, "M"][k][:4], want[s][:4]))                 # noqa: E731
    for what, size in (("most traded", lambda s: want[s][3] * want[s][4]), ("largest steps", night), ("largest changes", change)):
        assert [x.split(" ")[0] for x in line[what]] == sorted(NAMES, key=size, reverse=True)[:10], f"{what}: ten, the biggest first"
    for x in line["most traded"] + line["largest steps"] + line["largest changes"]:
        what, rows = x.split(" days ")
        sym = what.split(" ")[0]
        assert what == f"{sym} M {wfd._iso(k)} 7 of {len(_days('M', daily(sym), k))}"
        assert [numbers(t) for t in rows.split(" -> ")] == [before[sym, "M"][k], want[sym]]


def test_C6_it_goes_on_where_the_night_stopped_and_rests_a_week(on):
    _many(NAMES[:5])
    on.setattr(wfd, "CUT_SAVE_EVERY", 1)
    read, left = [], [3]
    real = wfd.cut_symbol
    on.setattr(wfd, "cut_symbol", lambda s, *a: read.append(s) or real(s, *a))

    def stop():
        left[0] -= 1
        return left[0] < 0
    line = _find(stop=stop)
    assert (line["until"], line["tickers"], line["rows"]) == ("ZZC", 3, {"W": 3, "M": 3}) and wfd._pass_due()
    line = _find()
    assert read == NAMES[:5] and (line["until"], line["tickers"], line["with"], line["rows"]) == (None, 5, 5, {"W": 5, "M": 5})
    for days, due in ((0, False), (6, False), (7, True)):
        on.setattr(wfd, "_today", lambda days=days: date.fromordinal(LAST.toordinal() + days))
        assert wfd._pass_due() is due, days


def test_C6_a_night_cut_short_keeps_its_place(on):
    """The process ends in the middle: what was saved and where it stood belong together (no ticker counted twice, none left out)."""
    _many(NAMES[:5])
    on.setattr(wfd, "CUT_SAVE_EVERY", 2)
    real = wfd.cut_symbol

    def dies(s, *a):
        if s == "ZZD":
            raise KeyboardInterrupt
        return real(s, *a)
    on.setattr(wfd, "cut_symbol", dies)
    with pytest.raises(KeyboardInterrupt):
        _find()
    read = []
    on.setattr(wfd, "cut_symbol", lambda s, *a: read.append(s) or real(s, *a))
    line = _find()
    assert (line["tickers"], line["with"], line["rows"]) == (5, 5, {"W": 5, "M": 5})
    assert read == NAMES[2:5], "the two saved on the way are not read again"


def test_C6_one_bad_series_never_ends_the_pass(on):
    _many(NAMES[:3])
    real = wfd.cut_symbol
    on.setattr(wfd, "cut_symbol", lambda s, *a: 1 / 0 if s == "ZZB" else real(s, *a))
    line = _find()
    assert (line["failed"], line["with"], line["until"]) == (1, 2, None)


def test_C7_only_what_was_found_and_as_it_is_now(on):
    _many(NAMES[:4])
    _find()
    keys = {s: [k for k in _keys("M", _walk(seed=i + 1))][2] for i, s in enumerate(NAMES[:4])}
    _put("ZZA", "M", [_bar(keys["ZZA"], (1, 2, 0.5, 1.5, 9))])                 # somebody wrote it since
    _lay("ZZZ", cut=CUT)                                                       # cut, but not found: the next pass's
    before = _all("ZZA", "ZZZ")
    on.setattr(bf, "_wm_write", (lambda real: lambda s, *a: 1 / 0 if s == "ZZB" else real(s, *a))(bf._wm_write))
    res = _write()
    assert (res["tickers"], res["rows"], res["failed"], res["still"]) == (3, {"W": 3, "M": 2}, 1, 1)
    assert _rows("ZZA", "M") == before["ZZA", "M"] and _rows("ZZZ", "M") == before["ZZZ", "M"]
    assert list(wfd._load_state(wfd.CUT_STATE)["list"]) == ["ZZB"], "one that failed is tried again the next evening"


def test_C7_only_what_a_whole_look_under_dry_found(on):
    """The owner's yes is for the line they read. What is found later is told, and waits for a line of its own."""
    _many(NAMES[:3])
    before = _all(*NAMES[:3])
    line = _find(by="1")
    assert (line["with"], line["to write"]) == (3, 0) and _write()["tickers"] == 0 and _all(*NAMES[:3]) == before
    stop = lambda left: lambda: left.append(1) or len(left) > 2                                                # noqa: E731
    for first, then in (("dry", "1"), ("1", "dry")):
        assert _find(by=first, stop=stop([]))["until"] == "ZZB"
        assert _find(by=then)["to write"] == 0 and _write()["tickers"] == 0, f"begun under {first}, ended under {then}"
    assert _find()["to write"] == 3
    _lay("ZZX", cut=CUT)
    line = _find(by="1", stop=stop([]))
    assert (line["until"], line["to write"]) == ("ZZB", 3), "a look under way leaves the list alone"
    line = _find(by="1")
    assert (line["with"], line["to write"]) == (4, 3)
    assert _write()["tickers"] == 3 and _rows("ZZX", "M")[_keys("M", _walk())[2]] != _img("M", _days("M", _walk(), _keys("M", _walk())[2]))
    line = _find(by="1")
    assert (line["with"], line["to write"]) == (1, 0) and _write()["tickers"] == 0


def test_C7_an_evening_that_ends_goes_on_the_next(on):
    _many(NAMES[:4])
    _find()
    left = [2]

    def stop():
        left[0] -= 1
        return left[0] < 0
    assert (lambda r: (r["tickers"], r["still"]))(_write(stop=stop)) == (2, 2)
    assert (lambda r: (r["tickers"], r["still"]))(_write()) == (2, 0)
    assert _find()["with"] == 0


def test_C7_an_evening_cut_short_keeps_what_it_did(on):
    _many(NAMES[:4])
    before = _all(*NAMES[:4])
    _find()
    on.setattr(wfd, "CUT_SAVE_EVERY", 2)
    real = wfd.cut_symbol

    def dies(s, *a):
        if s == "ZZD":
            raise KeyboardInterrupt
        return real(s, *a)
    on.setattr(wfd, "cut_symbol", dies)
    with pytest.raises(KeyboardInterrupt):
        _write()
    assert list(wfd._load_state(wfd.CUT_STATE)["list"]) == ["ZZC", "ZZD"], "as it was saved, after two"
    on.setattr(wfd, "cut_symbol", real)
    res = _write()
    assert (res["tickers"], res["rows"], res["still"]) == (1, {"W": 1, "M": 1}, 0), "one of the two was whole already"
    assert _find()["with"] == 0
    assert wfd.cut_undo(pause=0)["restored"] == 8 and _all(*NAMES[:4]) == before, "and every one of them is known to the undo"


def test_C7_no_write_where_writing_back_is_off(on):
    _lay(cut=CUT)
    _find()
    on.setenv("BARS_WM_BACK_WRITE", "0")
    before = _all()
    assert _write() == {"refused": "BARS_WM_BACK_WRITE=0"} and _all() == before


@pytest.fixture
def one_moment(on):
    """The clock stands still: everything the jobs write is written in the same millisecond."""
    on.setattr(wfd, "time", SimpleNamespace(time=lambda: 1_796_000_000.25, monotonic=time.monotonic, sleep=time.sleep))
    return on


def test_C8_one_undo_takes_this_jobs_rewrites_back_and_no_others(on, one_moment):
    daily, was = _lay(cut=CUT)
    _lay("BBB", cut={("W", 4): 3})
    spoiled = {}
    for tf in TFS:                                                             # the other job's work, on the same ticker
        k = _keys(tf, daily)[3]
        row = _bar(k, _rows("AAA", tf)[k])
        _put("AAA", tf, [{**row, "h": round(row["h"] - 0.01, 4), "v": row["v"] - 5}])
        spoiled[tf, k] = _rows("AAA", tf)[k]
    before = _all("AAA", "BBB")
    _find()
    _write()
    assert not wfd._pass_due()
    on.setenv("BARS_WM_FROM_D", "1")
    assert wfd.run(pause=0, splits=lambda: {}, second=None)["rows"] >= 2
    after = _all("AAA", "BBB")
    res = wfd.cut_undo(pause=0)
    assert (res["restored"], res["kept"], res["done"]) == (3, 0, True)
    now = _all("AAA", "BBB")
    for (tf, k) in spoiled:
        assert now["AAA", tf].pop(k) == after["AAA", tf][k] != before["AAA", tf].pop(k), "the other job's stays"
    assert now == before
    assert wfd.cut_undo(pause=0)["rewrites"] == 0, "once"
    assert wfd._pass_due() and _write()["tickers"] == 0, "nothing of the search is left: a new one comes first, and need not wait a week"
    assert _find()["rows"] == {"W": 2, "M": 1}, "and it may run again"


def test_C8_the_other_jobs_undo_leaves_this_ones_alone(on, one_moment):
    daily, was = _lay(cut=CUT)
    k = _keys("M", daily)[3]
    row = _bar(k, _rows("AAA", "M")[k])
    _put("AAA", "M", [{**row, "h": round(row["h"] - 0.01, 4), "v": row["v"] - 5}])
    spoiled = _rows("AAA", "M")[k]
    _find()
    _write()
    mended = _all()
    on.setenv("BARS_WM_FROM_D", "1")
    assert wfd.run(pause=0, splits=lambda: {}, second=None)["rows"] == 1
    records = lambda: bs._conn().execute("SELECT count(*) FROM wm_from_daily").fetchone()[0]                   # noqa: E731
    assert records() and _rows("AAA", "M")[k] != spoiled
    assert wfd.undo_all(pause=0)["restored"] == 1
    assert _all() == mended and mended["AAA", "M"][k] == spoiled and records() == 0
    assert all(mended["AAA", tf][key] != row for (tf, key), row in was.items()), "the cut ones keep all their days"


def test_C9_the_evening_lies_between_the_final_daily_and_the_copies(on):
    assert bls.FINAL_FROM_MIN < wfd.CUT_EVENING[0] < wfd.CUT_EVENING[1] < wm_served.READY_MIN
    at = lambda d, h, m: datetime(2026, *d, h, m)                               # noqa: E731
    assert [wfd.evening(at((11, 18), 20, m)) for m in (11, 12, 41, 42)] == [False, True, True, False]
    assert wfd.evening(at((11, 18), 8, 20)) is False
    assert [wfd.evening(at(d, 20, 20)) for d in ((11, 21), (11, 22), (11, 26), (12, 25), (11, 27))] == [False, False, False, False, True]
    on.setattr(ffseed, "building", lambda: True)
    assert wfd.evening(at((11, 18), 20, 20)) is False, "never beside a pack build"


def test_C10_what_runs_when(on):
    ran = []
    on.setattr(wfd, "cut_find", lambda **k: ran.append("find"))
    on.setattr(wfd, "cut_write", lambda **k: ran.append("write"))
    done = [False]
    on.setattr(wfd, "cut_undo", lambda **k: ran.append("undo") or {"done": done[0]})
    night, noon, evening = (datetime(2026, 11, 18, h, m) for h, m in ((3, 30), (12, 0), (20, 20)))
    for mode, want in (("dry", ["find"]), ("1", ["find", "write"]), ("0", [])):
        on.setenv("BARS_WM_CUT", mode)
        ran.clear()
        seen = {}
        for now in (night, night, noon, evening, evening):
            wfd.cut_tick(now, seen)
        assert ran == want, mode
        wfd.cut_tick(datetime(2026, 11, 19, 3, 30), seen)
        assert ran == want + (["find"] if mode != "0" else []), "the next night"
    for due, want in ((False, []), (True, ["find"])):
        on.setattr(wfd, "_pass_due", lambda due=due: due)
        for mode in ("dry", "1"):
            on.setenv("BARS_WM_CUT", mode)
            ran.clear()
            wfd.cut_tick(night, {})
            assert ran == want, "a whole pass once a week, not every night"
    ran.clear()
    on.setenv("BARS_WM_CUT", "undo")
    seen = {}
    wfd.cut_tick(noon, seen)
    assert ran == ["undo"]
    done[0] = True
    for _ in range(3):
        wfd.cut_tick(noon, seen)
    assert ran == ["undo", "undo"], "until it is through, then no more"


def test_C10_the_night_and_the_evening_end(on):
    """What the two are told about their time: the search stops with the night, the write with the evening."""
    stops = {}
    on.setattr(wfd, "cut_find", lambda *, stop: stops.update(find=stop))
    on.setattr(wfd, "cut_write", lambda *, stop: stops.update(write=stop))
    now = [datetime(2026, 11, 18, 3, 30)]
    on.setattr(wfd, "datetime", type("D", (datetime,), {"now": classmethod(lambda cls, tz=None: now[0])}))
    seen = {}
    wfd.cut_tick(now[0], seen)
    assert stops["find"]() is False
    now[0] = datetime(2026, 11, 18, 4, 0)
    assert stops["find"]() is True
    now[0] = datetime(2026, 11, 18, 20, 12)
    wfd.cut_tick(now[0], seen)
    assert stops["write"]() is False
    now[0] = datetime(2026, 11, 18, 20, 42)
    assert stops["write"]() is True


def test_C10_one_thread_two_jobs(on):
    ran = []
    on.setattr(wfd, "cut_tick", lambda now, seen: ran.append("cut"))
    on.setattr(wfd, "tick", lambda now, seen, serves: ran.append(f"from daily {serves}"))
    wfd.minute({}, {}, True)
    assert ran == ["cut"], "the other job is off: it tells no list either"
    for v in ("1", "dry", "undo"):
        on.setenv("BARS_WM_FROM_D", v)
        ran.clear()
        wfd.minute({}, {}, True)
        assert ran == ["cut", "from daily True"], v
    on.setattr(wfd, "cut_tick", lambda now, seen: 1 / 0)
    ran.clear()
    wfd.minute({}, {}, False)
    assert ran == ["from daily False"]
    on.setattr(wfd, "tick", lambda *a: 1 / 0)
    wfd.minute({}, {}, False)


def test_C10_the_loop_starts_for_either_switch(on):
    import api.services.bars_api_roles as roles
    import api.services.bars_cpu_pin as pin
    started = []
    on.setattr(pin, "background_thread", lambda fn, name: type("T", (), {"start": lambda self: started.append(name)})())
    for v, want in (("0", False), ("dry", True), ("1", True), ("undo", True)):
        on.setenv("BARS_WM_CUT", v)
        assert wfd.start_nightly_loop() is want, v
    on.setattr(roles, "role", lambda: "follower")
    assert wfd.start_nightly_loop() is False, "the leader's alone"
    assert started == ["wm-from-daily-nightly"] * 3


def test_C10_only_the_leader(on):
    import api.services.bars_api_roles as roles
    on.setattr(roles, "leader_only", lambda what: (_ for _ in ()).throw(RuntimeError(what)))
    for job in (_find, _write, lambda: wfd.cut_undo(pause=0)):
        with pytest.raises(RuntimeError, match="wm cut"):
            job()
