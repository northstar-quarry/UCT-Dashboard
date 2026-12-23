"""A DERIVE NEVER LOSES PRINTS (2026-12-17; bars_fetch._base_short, part of BARS_DERIVE_FROM_BASE's rule). bars-api's
`[derive-from-base] (dry)` lines of 12-16 / 12-17 sampled 28 extended-hours rebuilds that would LOSE real data (the
04:00 ET bucket, whose stored 5m lacks prints the vendor's native bar has) beside regular-hours ones short by a few
shares of volume rounding. Each case below is shaped on those lines: the losses stay whole (`base_short`) on every path
(the write's own hook, the batch hook, the backfill's planner) and in every mode; the rounding cases and a bar the base
explains are rebuilt. VOLUME ONLY (owner's ruling, 2026-12-17): a stored high / low no base row reaches, with the
base's shares, is a bad print the rule removes, as it did before. A real bars.db; prices from the dry lines."""
from datetime import datetime

import pytest

from api.services import bars_fetch, bars_sqlite as bs
from tests.test_bars_derive_from_base import ENV, sq  # noqa: F401 -- fixture
from tests.test_bars_night_fill import ET, env, stored  # noqa: F401 -- fixture


def at(day, h, m):
    return int(datetime(*day, h, m, tzinfo=ET).timestamp())


def bar(t, o, h, l, c, v):
    return {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}


def as_row(b):
    return (b["o"], b["h"], b["l"], b["c"], b["v"])


LAES_D, TENB_D, ANT_D, GOOG_D = (2026, 12, 2), (2026, 12, 3), (2026, 11, 19), (2026, 12, 16)


def laes():
    """LAES 15m 2026-12-02 09:00Z (04:00 ET): stored [2.33, 2.42, 2.14, 2.16, 881325]; its 5m make [2.33, 2.33, 2.14,
    2.16, 262524] (volume -70%, the 2.42 high gone)."""
    q = at(LAES_D, 4, 0)
    five = [bar(q, 2.33, 2.33, 2.25, 2.30, 100_000), bar(q + 300, 2.30, 2.31, 2.14, 2.20, 100_000),
            bar(q + 600, 2.20, 2.25, 2.15, 2.16, 62_524)]
    bs.put_bars("LAES", "5", five)
    bs.put_bars("LAES", "15", [bar(q, 2.33, 2.42, 2.14, 2.16, 881_325)])
    return q, five, (2.33, 2.33, 2.14, 2.16, 262_524)


def tenb():
    """TENB 15m 2026-12-03 09:00Z (04:00 ET): stored [52.1, 52.99, 50.8, 51.46, 18104]; its 5m make [52.1, 52.99, 51.46,
    51.46, 4001] (the 50.8 low gone)."""
    q = at(TENB_D, 4, 0)
    five = [bar(q, 52.1, 52.99, 51.8, 52.0, 2000), bar(q + 300, 52.0, 52.2, 51.5, 51.6, 1500),
            bar(q + 600, 51.6, 51.7, 51.46, 51.46, 501)]
    bs.put_bars("TENB", "5", five)
    bs.put_bars("TENB", "15", [bar(q, 52.1, 52.99, 50.8, 51.46, 18_104)])
    return q, five, (52.1, 52.99, 51.46, 51.46, 4001)


def ant():
    """ANT 60m 2026-11-19 17:30Z (12:30 ET, the regular session): stored volume 131,605,371, its 15m make 131,605,364
    (7 shares of rounding under a 60-minute bucket): the same bar otherwise. Returns the hour's start."""
    h0 = at(ANT_D, 12, 30)
    path = [100.845, 101.2, 101.0, 99.5, 98.0, 95.0, 93.5, 94.0, 95.5, 96.0, 96.5, 96.7, 96.835]
    five = []
    for i in range(12):
        o, c = path[i], path[i + 1]
        hi = 101.58 if i == 1 else round(max(o, c) + 0.01, 4)
        lo = 92.72 if i == 6 else round(min(o, c) - 0.01, 4)
        five.append(bar(h0 + 300 * i, o, hi, lo, c, 21_605_364 if i == 11 else 10_000_000))
    bs.put_bars("ANT", "5", five)
    f15 = bars_fetch._resample_derived("15", five)
    bs.put_bars("ANT", "15", f15)
    start = bars_fetch._derived_bucket_start("60", h0)
    (hour,) = [b for b in bars_fetch._resample_derived("60", f15) if b["t"] == start]
    assert as_row(hour) == (100.845, 101.58, 92.72, 96.835, 131_605_364)
    bs.put_bars("ANT", "60", [{**hour, "v": 131_605_371}])
    return hour["t"], five


def goog(extra):
    """GOOGL 15m 2026-12-16 17:00Z (12:00 ET): the stored 15m `extra` shares over its 5m (the dry line's -9)."""
    q = at(GOOG_D, 12, 0)
    five = [bar(q, 263.42, 263.715, 263.0, 263.1, 300_000), bar(q + 300, 263.1, 263.3, 262.92, 263.2, 276_829),
            bar(q + 600, 263.2, 263.4, 263.0, 263.16, 250_000)]
    bs.put_bars("GOOGL", "5", five)
    bs.put_bars("GOOGL", "15", [bar(q, 263.42, 263.715, 262.92, 263.16, 826_829 + extra)])
    return q, five


def plan(sym, q):
    return bars_fetch.plan_rederive(sym, fifteen=[q], now=q + 86_400 * 30)


@pytest.mark.parametrize("make", [laes, tenb], ids=["LAES", "TENB"])
def test_a_rebuild_that_loses_prints_is_never_planned(sq, monkeypatch, make):
    q, _five, lossy = make()
    was = stored(sq, make.__name__.upper(), "15")[q]
    changes, counts = plan(make.__name__.upper(), q)
    assert changes["15"] == [] and counts["15"]["base_short"] == 1, (changes, counts)
    monkeypatch.setattr(bars_fetch, "_derive_volume", lambda tf, b, r, whole=False: (b, False))   # the rule as it was (#5276's
    monkeypatch.setattr(bars_fetch, "_derive_eth", lambda b0: False)           # aside: it keeps a thin TENB's low)
    changes, _c = plan(make.__name__.upper(), q)
    assert [(t, old, as_row(n)) for t, old, n in changes["15"]] == [(q, was, lossy)], "not vacuous: the dry line's loss"


@pytest.mark.parametrize("how", ["1", "dry"])
@pytest.mark.parametrize("make", [laes, tenb], ids=["LAES", "TENB"])
def test_every_write_path_keeps_the_stored_bar_whole(sq, monkeypatch, make, how):
    """The write's own hook (`put_bars`), the batch hook (`put_bars_many`) and the backfill's planner (`rederive_span`,
    `plan_rederive(insert=False)`): the stored 15m stays field by field, counted `base_short`."""
    q, five, _lossy = make()
    sym = make.__name__.upper()
    was = stored(sq, sym, "15")
    monkeypatch.setenv(ENV, how)
    bars_fetch._derive_tally.clear()
    bs.put_bars(sym, "5", [{**five[1], "v": five[1]["v"] + 1}])
    bs.put_bars_many("5", {sym: [{**five[2], "v": five[2]["v"] + 1}]})
    bars_fetch.rederive_span(sym, q - 3600, q + 3600)
    assert stored(sq, sym, "15") == was
    t = bars_fetch.derive_tally()
    assert t["skipped"]["15"]["base_short"] == 3 and t["planned"]["15"] == 0 and t["calls"] == 3, t
    _c, counts = bars_fetch.plan_rederive(sym, lo=q - 86_400, hi=q + 86_400, insert=False, now=q + 86_400 * 30)
    assert counts["15"]["base_short"] == 1


def test_volume_rounding_under_one_share_a_minute_is_written_to_the_15m_on_a_60m(sq, monkeypatch):
    """ANT 60m: 7 shares under a 60-minute bucket is the store's rounding (every stored volume truncated to whole
    shares, the live tier's 5m a sum of such minutes), and the same bar otherwise. (2026-12-23, the third ruling,
    bars_fetch.DERIVE_VOL_EXACT_TFS) a 30m / 60m's volume IS its 15m's whole shares, as the lake builds it: the
    rebuild lowers it to them (not `base_short`, no `vol_floor`). The 15m keeps the floor (GOOGL cases below)."""
    h0, five = ant()
    changes, counts = bars_fetch.plan_rederive("ANT", fifteen=[five[0]["t"]], now=h0 + 86_400 * 30)
    assert counts["60"]["base_short"] == 0 and counts["60"]["vol_floor"] == 0, counts
    assert [(t, n["v"]) for t, _o, n in changes["60"]] == [(h0, 131_605_364)]
    monkeypatch.setenv(ENV, "1")
    rev = sq.series_meta("ANT", "60")["rev"]
    bars_fetch.rederive_span("ANT", h0 - 3600, h0 + 7200)
    assert stored(sq, "ANT", "60")[h0] == (100.845, 101.58, 92.72, 96.835, 131_605_364)
    assert sq.series_meta("ANT", "60")["rev"] != rev, "written"


@pytest.mark.parametrize("extra,short", [(9, False), (15, False), (16, True)])
def test_the_volume_tolerance_is_one_share_a_minute_of_the_bucket(sq, extra, short):
    """GOOGL 15m 12-16 -9 shares is rounding; the tolerance is DERIVE_VOL_TOL_PER_MIN x 15 shares, no more. Inside it
    the rebuild keeps the stored shares (the same row: nothing to write); past it the stored row stays whole."""
    assert bars_fetch.DERIVE_VOL_TOL_PER_MIN * 15 == 15
    q, _five = goog(extra)
    changes, counts = plan("GOOGL", q)
    assert changes["15"] == [], (changes, counts)
    assert counts["15"]["base_short"] == int(short) and counts["15"]["vol_floor"] == int(not short), counts


@pytest.mark.parametrize("how", ["plan", "hook", "batch"])
def test_a_price_fix_inside_the_rounding_keeps_the_stored_shares(sq, monkeypatch, how):
    """IWO 15m (the dry line: low 338.4346 -> 340.63, volume 49,221 -> 49,220): the base removes a bad print and comes
    up a few shares short inside the rounding. The print goes; the stored shares stay (never lowered)."""
    q, five = goog(9)
    raw = (263.42, 263.715, 255.0, 263.16, 826_838)                    # a low no 5m reaches, 9 shares over them
    bs.put_bars("GOOGL", "15", [bar(q, *raw)])
    if how == "plan":
        changes, counts = plan("GOOGL", q)
        assert [as_row(n) for _t, _o, n in changes["15"]] == [(263.42, 263.715, 262.92, 263.16, 826_838)]
        assert counts["15"]["vol_floor"] == 1 and counts["15"]["base_short"] == 0, counts
        return
    # the stored 5m one share off under the store, so the write below changes it (a row that is the stored row itself
    # goes to no hook: tests/test_bars_derive_unchanged_rows.py)
    bs._conn().execute("UPDATE ohlcv SET v = v - 1 WHERE ticker='GOOGL' AND tf='5' AND ts=?", (int(five[0]["t"]),))
    bs._conn().commit()
    monkeypatch.setenv(ENV, "1")
    if how == "hook":
        bs.put_bars("GOOGL", "5", [five[0]])
    else:
        bs.put_bars_many("5", {"GOOGL": [five[0]]})
    assert stored(sq, "GOOGL", "15")[q] == (263.42, 263.715, 262.92, 263.16, 826_838), "the print gone, the shares kept"


def test_a_derive_adds_volume_the_base_holds(sq):
    """The floor never caps a gain: a stored 15m short of its 5m's shares (and range) is rebuilt to them."""
    q, _five = goog(-500)
    changes, counts = plan("GOOGL", q)
    assert [as_row(n) for _t, _o, n in changes["15"]] == [(263.42, 263.715, 262.92, 263.16, 826_829)]
    assert counts["15"]["vol_floor"] == 0, counts


def test_a_bar_the_base_explains_is_still_rebuilt(sq):
    """The stored 15m short of its 5m (the forming bar's case, the dry lines' 623 gains): rebuilt, range and shares."""
    q, _five = goog(0)
    bs.put_bars("GOOGL", "15", [bar(q, 263.42, 263.5, 263.0, 263.16, 800_000)])
    changes, counts = plan("GOOGL", q)
    assert counts["15"]["base_short"] == 0
    assert [as_row(n) for _t, _o, n in changes["15"]] == [(263.42, 263.715, 262.92, 263.16, 826_829)]


@pytest.mark.parametrize("side", ["h", "l"])
def test_a_spike_its_base_lacks_with_the_base_s_shares_is_removed(sq, monkeypatch, side):
    """The rule's point stands: a stored 15m whose high (low) no 5m reaches, its volume the 5m's own, is rebuilt from
    them (the spike removed), on the hook as in the plan; never `base_short`."""
    q, five = goog(0)
    spike = {"h": 271.0, "l": 255.0}[side]
    bs.put_bars("GOOGL", "15", [{**bar(q, 263.42, 263.715, 262.92, 263.16, 826_829), side: spike}])
    changes, counts = plan("GOOGL", q)
    assert counts["15"]["base_short"] == 0, counts
    assert [as_row(n) for _t, _o, n in changes["15"]] == [(263.42, 263.715, 262.92, 263.16, 826_829)]
    monkeypatch.setenv(ENV, "1")
    bs.put_bars("GOOGL", "5", [{**five[1], "v": five[1]["v"] + 1}])
    assert stored(sq, "GOOGL", "15")[q] == (263.42, 263.715, 262.92, 263.16, 826_830), "the spike is gone"
