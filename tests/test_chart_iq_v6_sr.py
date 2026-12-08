"""Chart IQ v6 support and resistance (v6/sr.py, BUILD-PLAN U2, specs/sr.md with its veteran review).

SYNTHETIC bars only, built here (the repo is public: no real market data). Each fixture is a shape built to contain the
level under test, with a near-miss beside it, so a rule that answers "yes" (or "no") to everything cannot go green.
Real-ticker acceptance (the 12 + 4 rows of sr.md (e)) and the stability gate are lab checks on bars.db:
lab/chart_iq_rebuild/scratch/sr/v6_accept.py and v6_stability.py.
"""
import datetime as dt

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import sr as SR


# ------------------------------------------------------------------------------------------------------------ fixtures

def path(*legs, start=100.0, band=0.006, d0=dt.date(2025, 1, 2)):
    """legs: (sessions, target_close). Linear closes, open = prior close, high/low = body +/- band. Weekdays only."""
    closes = [start]
    for n, tgt in legs:
        c0 = closes[-1]
        closes += [c0 + (tgt - c0) * (i + 1) / n for i in range(n)]
    bars, day = [], d0
    for k, c in enumerate(closes):
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        o = closes[k - 1] if k else c
        bars.append({"t": day.isoformat(), "o": o, "h": max(o, c) * (1 + band), "l": min(o, c) * (1 - band), "c": c,
                     "v": 1_000_000})
        day += dt.timedelta(days=1)
    return bars


def double_top(second=120.0, scale=1.0):
    """Up to 120 (bar 40), down to 108, back to `second` (bar 60), down to 104, up to 112: 86 bars."""
    s = scale
    return path((20, 90 * s), (20, 120 * s), (10, 108 * s), (10, second * s), (15, 104 * s), (10, 112 * s), start=100 * s)


def flat(n=40, price=100.0):
    """A flat tape: close 100, high 100.6, low 99.4, so the ATR is 1.2."""
    return path((n, price), start=price)


def run(bars, prev=None):
    S = C.build(bars)
    return S, SR.find(S, C.make_ctx(S, "SYN"), prev)["marks"]


def valid(S, marks):
    dates = {b["t"] for b in S.bars}
    for m in marks:
        assert K.validate_mark(m, S.t(S.n - 1), dates) == [], m
        assert C.LABEL_RES["sr"].match(m["label"]) and len(m["label"]) <= C.LABEL_MAX
        assert m["tag"] is True and m["area"] == "sr" and m["type"] in ("level", "band")


def near(marks, price, tol):
    return [m for m in marks if abs(m["price"] - price) <= tol]


def sw(k, p, kind="L", react=3.0):
    return SR.Swing(k, p, kind, react, 2.0, 3)


def lvl(price, role, lo=None, hi=None, score=4.0, tests=None, tags=None, sticky=False):
    lo = price if lo is None else lo
    hi = price if hi is None else hi
    t = tests or [sw(5, lo, "L"), sw(15, hi, "H")]
    return SR.Level(price=price, lo=lo, hi=hi, tests=t, ep0={x.key: x.k for x in t}, tags=list(tags or []),
                    score=score, role=role, sticky=sticky)


# ---------------------------------------------------------------------------------------------------- rules 1-2, 8

def test_double_top_is_one_resistance_line_at_the_peak_price():
    S, marks = run(double_top())
    valid(S, marks)
    top = C.rp(120 * 1.006)
    r = near(marks, top, 0.01)
    assert len(r) == 1
    m = r[0]
    assert m["role"] == "resistance" and m["type"] == "level" and m["label"] == "R %s" % C.px(top)
    assert len(m["detail"]["tests"]) == 2                    # both peaks, one per episode
    assert m["detail"]["tests"][0] in (S.t(40), S.t(41))     # the first top (bar 40 and its tie at 41: one episode)
    assert m["detail"]["tests"][1] in (S.t(60), S.t(61))
    assert m["d0"] == m["detail"]["tests"][0]
    assert "Tested 2 times since" in m["hover"]["text"]


def test_near_miss_second_peak_too_far_is_not_one_level():
    S, marks = run(double_top(second=116.0))                 # 4 points under: well over 0.5 ATR (~2.1)
    valid(S, marks)
    assert all(len(m["detail"]["tests"]) == 1 for m in marks)
    assert not any(len(m["detail"]["tests"]) >= 2 and abs(m["price"] - 120.72) < 1 for m in marks)


def test_tests_spread_wider_than_035_atr_draw_a_zone_filled_from_the_latest_episode():
    S, marks = run(double_top(second=121.0))                 # peaks 120.72 and 121.73: one level, a zone
    valid(S, marks)
    z = [m for m in marks if m["type"] == "band"]
    assert len(z) == 1
    m = z[0]
    assert m["role"] == "resistance" and (m["lo"], m["hi"]) == (C.rp(120 * 1.006), C.rp(121 * 1.006))
    assert m["label"] == "R %s–%s" % (C.px(m["lo"]), C.px(m["hi"]))
    assert m["d0"] == m["detail"]["tests"][0]
    last = S.idx()[m["detail"]["tests"][-1]]
    assert S.idx()[m["d_fill"]] in range(last - SR.EPISODE + 1, last + 1)      # C7: fill from the latest episode
    assert m["detail"]["near"] == m["lo"]                    # resistance: its near edge is the bottom


def test_episodes_keep_one_test_with_the_larger_reaction():
    a, b, c = sw(10, 100, react=1.0), sw(12, 100.1, react=3.0), sw(30, 100, react=2.0)
    tests, ep0 = SR._episodes([c, a, b])
    assert tests == [b, c]
    assert ep0[b.key] == 10 and ep0[c.key] == 30


# ------------------------------------------------------------------------------------------------------- rule 3 chop

CHOP_BASE = [(20, 95), (15, 110), (10, 100), (10, 110), (10, 101), (15, 130), (15, 113)]


def test_a_level_price_has_traded_through_is_dropped_by_the_chop_rule():
    S, marks = run(path(*CHOP_BASE, (10, 114), start=100))            # control: double top at 110.66, untouched since
    a = S.atr[-1]
    m = near(marks, 110.66, 0.5 * a)
    assert len(m) == 1 and len(m[0]["detail"]["tests"]) == 2 and m[0]["role"] == "support"

    chop = path(*CHOP_BASE, *([(4, 104), (4, 117)] * 4), (6, 114), start=100)   # then 8 closes back and forth through it
    S2, marks2 = run(chop)
    valid(S2, marks2)
    a2 = S2.atr[-1]
    assert not near(marks2, 110.66, 0.5 * a2)
    cands, _, _ = SR.candidates(S2)
    old = [c for c in cands if abs(c.price - 110.66) <= 0.5 * a2]
    assert old and all(len(c.tests) == 1 for c in old)               # the older test is chopped away
    assert all(c.crosses > SR.MAX_CROSSES for c in old)


def test_only_structure_broken_extreme_and_huge_levels_survive_more_than_three_crosses():
    x = lvl(100.0, "S")
    x.crosses = 4
    assert SR._chop_drops(x)
    x.crosses = 3
    assert not SR._chop_drops(x)
    x.crosses = 9
    for tag in ("structure-low", "broken-high", "52w-high", "huge"):
        x.tags = [tag]
        assert not SR._chop_drops(x), tag


def test_crosses_count_decisive_closes_only():
    bars = path((5, 100), (3, 103), (3, 97), (3, 100.1), (3, 103), start=100)
    S = C.build(bars)
    assert SR._crosses(S, 100, 0.25, 0, S.n - 1) == 2                # above, below, above; 100.1 is inside the tolerance
    assert SR._crosses(S, 100, 5.0, 0, S.n - 1) == 0


# ---------------------------------------------------------------------------------------------- rule 4 broken pivot

BROKEN = [(20, 100), (8, 92), (12, 106)]


def test_last_broken_pivot_is_drawn_as_support():
    S, marks = run(path(*BROKEN, (5, 104), start=80))
    valid(S, marks)
    piv = C.rp(100 * 1.006)
    m = near(marks, piv, 0.01)
    assert len(m) == 1
    m = m[0]
    assert m["role"] == "support" and "broken-high" in m["detail"]["tags"]
    assert "old resistance, cleared on" in m["hover"]["text"]


def test_near_miss_close_back_under_the_pivot_is_not_a_broken_pivot():
    S, marks = run(path(*BROKEN, (5, 99), start=80))
    valid(S, marks)
    assert not any("broken-high" in m["detail"]["tags"] for m in marks)


def test_broken_pivot_needs_a_recent_break():
    S = C.build(path(*BROKEN, (5, 104), start=80))
    sw_ = SR.swings(S, 0, S.n - 1)
    assert "broken-high" in SR._broken(S, sw_, S.n - 1)
    old = C.build(path(*BROKEN, (5, 104), (45, 104.5), start=80))   # same break, 45+ sessions ago
    assert "broken-high" not in SR._broken(old, SR.swings(old, 0, old.n - 1), old.n - 1)


def test_a_lost_pivot_is_resistance_even_inside_its_band():
    S = C.build(path((30, 100), (5, 104), (1, 100)))                 # prior closes above, close inside the band
    x = lvl(100.0, "", lo=99.5, hi=100.5)
    assert SR._side(x, S, S.n - 1, S.atr[-1]) == "S"                 # rule 7: came from above
    x.tags = ["broken-low"]
    assert SR._side(x, S, S.n - 1, S.atr[-1]) == "R"


# --------------------------------------------------------------------------------------------- rule 4 52-week extremes

def test_a_52_week_high_made_today_is_not_drawn():
    S, marks = run(path((20, 90), (20, 110), (10, 100), (15, 125), start=100))
    valid(S, marks)
    assert not any(m["role"] == "resistance" for m in marks)
    assert not any(m["price"] >= 125 for m in marks)
    assert not any("52w-high" in m["detail"]["tags"] for m in marks)


def test_a_52_week_high_made_last_week_is_drawn_with_listing_wording_on_a_young_chart():
    S, marks = run(path((20, 90), (20, 110), (10, 100), (15, 125), (5, 121), start=100))
    valid(S, marks)
    m = near(marks, C.rp(125 * 1.006), 0.01)
    assert len(m) == 1 and m[0]["role"] == "resistance" and "52w-high" in m[0]["detail"]["tags"]
    assert "the high since listing" in m[0]["hover"]["text"] and "52-week" not in m[0]["hover"]["text"]


def test_52_week_wording_after_a_full_year():
    bars = path((150, 90), (20, 130), (60, 100), (30, 125), (5, 121), start=100)       # 266 bars
    S, marks = run(bars)
    valid(S, marks)
    m = [x for x in marks if "52w-high" in x["detail"]["tags"]]
    assert m and "52-week high" in m[0]["hover"]["text"]


# ------------------------------------------------------------------------------------------------ rule 6 selection

def test_same_side_levels_closer_than_one_atr_merge_into_one_zone():
    S = C.build(flat())
    a = S.atr[-1]
    x, y = lvl(98.0, "S", score=3.0), lvl(98.0 - 0.6 * a, "S", score=4.0)
    out = SR.spacing([x, y], S, S.n - 1, a)
    assert len(out) == 1
    m = out[0]
    assert (m.band, m.role) == ((y.price, x.price), "S")
    assert m.members == sorted([x.price, y.price]) and m.score == 4.0 and m.price == pytest.approx((x.price + y.price) / 2)


def test_same_side_levels_too_wide_to_merge_keep_one():
    S = C.build(flat())
    a = S.atr[-1]
    x = lvl(98.0, "S", lo=98.0 - 0.3 * a, hi=98.0, score=3.0)            # nearer, 0.3 ATR wide
    y = lvl(98.0 - 0.3 * a - 0.7 * a - 0.2 * a, "S", lo=98.0 - 1.2 * a, hi=98.0 - 1.0 * a, score=3.4)
    y.band, x.band = (y.lo, y.hi), (x.lo, x.hi)
    out = SR.spacing([x, y], S, S.n - 1, a)
    assert out == [x]                                                     # nearer and 3.0 >= 0.85 x 3.4
    x.score = 2.0
    assert SR.spacing([x, y], S, S.n - 1, a) == [y]                       # clearly weaker: the stronger stays
    y2 = lvl(98.0 - 2.5 * a, "S", score=3.4)
    assert SR.spacing([x, y2], S, S.n - 1, a) == [x, y2]                  # 1 ATR+ of clear chart: both stay


def test_spacing_keeps_the_nearer_level_unless_it_is_much_weaker():
    """Lab 2026-12-07: at the clash rule's 0.85 a nearer 3-test level lost to a far one and the first mark on a side sat
    3-4 ATR from price (CRWD close 235: S 174-181 over the 195-204 lows). The nearer stays from 0.6x the strength."""
    S = C.build(flat())
    a = S.atr[-1]
    x = lvl(98.0, "S", lo=98.0 - 0.3 * a, hi=98.0, score=2.5)            # nearer, 0.74x as strong
    y = lvl(98.0 - 1.1 * a, "S", lo=98.0 - 1.2 * a, hi=98.0 - 1.0 * a, score=3.4)
    y.band, x.band = (y.lo, y.hi), (x.lo, x.hi)
    assert SR.SPACING_NEAR_WINS == pytest.approx(0.6)
    assert SR.spacing([x, y], S, S.n - 1, a) == [x]
    x.score = 0.59 * 3.4                                                  # just under 0.6x: the stronger stays
    assert SR.spacing([x, y], S, S.n - 1, a) == [y]
    x.score = 0.6 * 3.4                                                   # at 0.6x: the nearer stays
    assert SR.spacing([x, y], S, S.n - 1, a) == [x]


def test_caps_two_per_side_four_in_all_and_the_nearest_per_side_first():
    S = C.build(flat())
    a = S.atr[-1]
    sup = [lvl(100 - d * a, "", score=4.0) for d in (1.5, 3.0, 4.5)]
    res = [lvl(100 + d * a, "", score=4.0) for d in (1.5, 3.0, 4.5)]
    out = SR.select(sup + res, S, S.n - 1, a)
    assert len(out) == 4
    assert sorted(round((x.price - 100) / a, 1) for x in out) == [-3.0, -1.5, 1.5, 3.0]


def test_a_clashing_level_is_replaced_only_by_a_nearer_nearly_as_strong_one():
    S = C.build(flat())
    a = S.atr[-1]
    strong, nearer = lvl(100 - 2.0 * a, "", score=5.0), lvl(100 - 1.4 * a, "", score=4.5)
    assert [x.price for x in SR.select([strong, nearer], S, S.n - 1, a)] == [nearer.price]
    weak = lvl(100 - 1.4 * a, "", score=3.0)                              # under 0.85 x 5.0
    assert [x.price for x in SR.select([strong, weak], S, S.n - 1, a)] == [strong.price]


def test_out_of_reach_and_under_the_floor_are_not_drawn():
    S = C.build(flat())
    a = S.atr[-1]
    assert a == pytest.approx(1.2)
    assert SR.reach(100, a) == pytest.approx(7.2)                # min(6 ATR, max(25% of price, 3 ATR))
    far, inside = lvl(107.5, "", score=9.0), lvl(107.0, "", score=9.0)
    assert SR.select([far], S, S.n - 1, a) == []
    assert SR.select([inside], S, S.n - 1, a) == [inside]
    low, ok = lvl(100 - 2 * a, "", score=2.49), lvl(100 - 2 * a, "", score=2.5)
    assert SR.select([low], S, S.n - 1, a) == []
    assert SR.select([ok], S, S.n - 1, a) == [ok]


def test_role_inside_a_band_follows_the_side_price_came_from():
    x = lvl(100.0, "", lo=99.5, hi=100.5)
    up = C.build(path((30, 100), (5, 96), (1, 100)))
    assert SR._side(x, up, up.n - 1, up.atr[-1]) == "R"                  # tested from below: resistance under test
    dn = C.build(path((30, 100), (5, 104), (1, 100)))
    assert SR._side(x, dn, dn.n - 1, dn.atr[-1]) == "S"


# ----------------------------------------------------------------------------------------------------- rule 9 edges

def test_fewer_than_30_bars_draw_nothing():
    legs = [(5, 110), (5, 100), (5, 110), (5, 100), (5, 104)]
    short = path(*legs, start=100)                              # 26 bars holding a clean double top at 110.66
    assert len(short) == 26 and run(short)[1] == []
    assert compose.analyze("SYN", bars=short)["areas"]["sr"] == []
    S, marks = run(path((4, 100), *legs, start=100))           # control: the same shape on 30 bars is drawn
    assert S.n == 30 and "R 110.66" in [m["label"] for m in marks]


def test_flip_wording_follows_chronology():
    S = C.build(path((30, 102)))
    x = lvl(100.0, "S", tests=[sw(5, 100, "H"), sw(20, 100, "L")])
    x.flip, x.band = True, (99.5, 100.5)
    assert SR._flip_words(x, S, S.n - 1) == "resistance turned support"
    y = lvl(100.0, "S", tests=[sw(5, 100, "L"), sw(20, 100, "H")])      # held as support, THEN capped price
    y.flip, y.band = True, (99.5, 100.5)
    assert SR._flip_words(y, S, S.n - 1) is None
    below = C.build(path((30, 97)))
    assert SR._flip_words(y, below, below.n - 1) == "support turned resistance"


def test_a_cleared_ceiling_and_a_lost_floor_say_so_in_the_hover():
    """All-high tests with price above the band read 'old resistance, cleared on <the first close of the run above it>'
    (ANF 172.00 read only 'Swing high of Nov 5.' under a Support tag); mirrored for lows. Mixed or in-band: nothing."""
    up = C.build(path((30, 100), (6, 106)))                    # closes 100 for 30 bars, then 101 .. 106
    k = up.n - 1
    first_above = next(j for j in range(k + 1) if all(c > 100.5 for c in up.c[j:k + 1]))
    x = lvl(100.0, "S", tests=[sw(5, 100.0, "H"), sw(20, 100.2, "H")])
    x.band = (99.8, 100.5)
    want = "old resistance, cleared on %s" % SR._day(up.t(first_above), up.t(k))
    assert SR._crossed_words(x, up, k) == want
    assert want in SR._hover_text(x, up, k, 0)
    inside = C.build(path((30, 100), (6, 100.3)))              # price still in the band: no claim
    assert SR._crossed_words(x, inside, inside.n - 1) is None
    mixed = lvl(100.0, "S", tests=[sw(5, 100.0, "H"), sw(20, 100.2, "L")])
    mixed.band = (99.8, 100.5)
    assert SR._crossed_words(mixed, up, k) is None             # a flip level has its own words
    dn = C.build(path((30, 100), (6, 94)))
    y = lvl(100.0, "R", tests=[sw(5, 100.0, "L")])
    y.band = (99.5, 100.2)
    first_below = next(j for j in range(dn.n) if all(c < 99.5 for c in dn.c[j:]))
    assert SR._crossed_words(y, dn, dn.n - 1) == "old support, lost on %s" % SR._day(dn.t(first_below), dn.t(dn.n - 1))
    assert SR._crossed_words(y, up, k) is None                 # a low under price is still support: nothing to say


def test_prices_under_a_dollar_print_four_decimals():
    S, marks = run(double_top(scale=0.005))
    valid(S, marks)
    r = [m for m in marks if m["role"] == "resistance"]
    assert r and r[0]["label"] == "R 0.6036"


def test_a_zone_whose_ends_print_the_same_is_a_line():
    S = C.build(flat(price=1.0))
    x = lvl(1.0, "S", lo=0.99996, hi=1.00004)
    x.band = (0.99996, 1.00004)
    m = SR.to_mark(x, S, S.n - 1, 0, 90)
    assert m["type"] == "level" and m["label"] == "S 1.00" and "lo" not in m
    assert K.validate_mark(m, S.t(S.n - 1), {b["t"] for b in S.bars}) == []


def _split(bars, s):
    out = [dict(b) for b in bars]
    for b in out[s:]:
        for f in "ohlc":
            b[f] = b[f] / 2
    out[s].update(o=out[s]["c"], h=out[s]["c"] * 1.006, l=out[s]["c"] * 0.994)
    return out


def test_an_unadjusted_split_drops_every_level_from_before_it(monkeypatch):
    raw = path((20, 90), (20, 120), (10, 108), (10, 120), (15, 104), (1, 104), (40, 236))
    bars = _split(raw, 77)                       # 104 -> 52 overnight, then a rally to 118 under the old 120.72 top
    S, marks = run(bars)
    assert SR.split_start(S, S.n - 1) == 77
    assert all(d >= S.t(77) for m in marks for d in m["detail"]["tests"])
    assert not near(marks, 120.72, 1.0)
    monkeypatch.setattr(SR, "SPLIT_MOVE", 9.9)   # control: the guard off draws the stale top as resistance
    _, marks_off = run(bars)
    assert near(marks_off, 120.72, 0.01)


def test_a_big_gap_inside_the_range_is_not_a_split():
    bars = path((30, 100), (1, 130), (10, 131))  # +30% day whose range contains the prior close
    S = C.build(bars)
    assert SR.split_start(S, S.n - 1) == 0


# ------------------------------------------------------------------------------------------------- no lookahead

def _walk(n=320, seed=7):
    import random
    rnd = random.Random(seed)
    legs, c = [], 100.0
    while sum(x[0] for x in legs) < n:
        c = max(20.0, c + rnd.uniform(-14, 14))
        legs.append((rnd.randint(4, 14), round(c, 2)))
    return path(*legs, start=100.0)


@pytest.mark.parametrize("m", [120, 200, 260, 300])
def test_levels_on_a_prefix_never_read_the_bars_after_it(m):
    bars = _walk()
    full = C.build(bars)
    a, _ = SR.levels(full, k=m - 1)
    b, _ = SR.levels(C.build(bars[:m]))
    sig = lambda xs: [(round(x.price, 6), x.role, x.band, [t.k for t in x.tests], sorted(x.tags)) for x in xs]
    assert sig(a) == sig(b)
    future = bars[:m] + [dict(x, h=x["h"] * 3, c=x["c"] * 2, o=x["o"] * 2) for x in bars[m:]]
    assert SR.find(C.build(future[:m]))["marks"] == SR.find(C.build(bars[:m]))["marks"]
    for mk in SR.find(C.build(bars[:m]))["marks"]:
        assert max(mk["detail"]["tests"]) <= bars[m - 1]["t"] and mk["d0"] <= bars[m - 1]["t"]


def test_a_swing_needs_two_bars_to_its_right():
    bars = path((20, 90), (20, 110), (1, 108), start=100)   # the 110 top is one bar old
    S = C.build(bars)
    assert not [s for s in SR.swings(S, 0, S.n - 1) if s.k >= S.n - 2]


@pytest.mark.parametrize("seed", [1, 4, 5, 6, 8])
def test_random_walks_respect_caps_spacing_and_the_contract(seed):
    S, marks = run(_walk(seed=seed))
    valid(S, marks)
    assert 1 <= len(marks) <= 4
    for role in ("support", "resistance"):
        mine = [m for m in marks if m["role"] == role]
        assert len(mine) <= 2
        if len(mine) == 2:
            (a1, b1), (a2, b2) = [(m.get("lo", m["price"]), m.get("hi", m["price"])) for m in mine]
            assert max(a2 - b1, a1 - b2) >= SR.SIDE_GAP_ATR * S.atr[-1] - 0.02
        assert [m["priority"] for m in mine] == [SR.PRIORITY_NEAR, SR.PRIORITY_SECOND][:len(mine)]
    for m in marks:
        lo, hi = m.get("lo", m["price"]), m.get("hi", m["price"])
        assert (hi < S.c[-1]) <= (m["role"] == "support") and (lo > S.c[-1]) <= (m["role"] == "resistance")
    assert len({m["id"] for m in marks}) == len(marks)


# ---------------------------------------------------------------------------------------------- memory (BUILD-PLAN 1.5)

def test_a_level_drawn_yesterday_gets_the_bonus():
    S = C.build(double_top())
    plain, a, _ = SR.candidates(S)
    _, marks = run(double_top())
    held, _, _ = SR.candidates(S, prev=marks)
    for p, h in zip(plain, held):
        drawn = any(abs(h.price - m["price"]) <= SR.STICKY_TOL * a or m.get("lo", 1e9) <= h.price <= m.get("hi", -1)
                    for m in marks)
        assert h.sticky == drawn
        assert h.score == pytest.approx(p.score + (0.5 if drawn else 0.0))        # BUILD-PLAN 1.5: +0.5
    assert any(h.sticky for h in held) and not any(p.sticky for p in plain)


def test_the_second_slot_of_a_side_goes_to_yesterdays_level():
    S = C.build(flat())
    a = S.atr[-1]
    mk = lambda: [lvl(100 - d * a, "", score=4.0) for d in (1.5, 3.0, 4.5)]
    assert sorted(round((x.price - 100) / a, 1) for x in SR.select(mk(), S, S.n - 1, a)) == [-3.0, -1.5]
    xs = mk()
    xs[2].sticky = True
    assert sorted(round((x.price - 100) / a, 1) for x in SR.select(xs, S, S.n - 1, a)) == [-4.5, -1.5]
    xs = mk()
    xs[0].sticky = xs[1].sticky = False
    xs[2].sticky = True
    xs.append(lvl(100 - 0.4 * a, "", score=3.0))           # a NEW nearer level still takes the first slot
    got = sorted(round((x.price - 100) / a, 1) for x in SR.select(xs, S, S.n - 1, a))
    assert got == [-4.5, -0.4]


def test_a_merged_zone_keeps_yesterdays_edges_while_both_members_survive():
    S = C.build(flat())
    a = S.atr[-1]
    x, y = lvl(98.0, "S", score=3.0), lvl(98.0 - 0.6 * a, "S", score=4.0)
    prev = [{"type": "band", "lo": 97.1, "hi": 98.1, "price": 97.6, "role": "support",
             "detail": {"members": [C.rp(y.price + 0.1 * a), C.rp(98.0)]}}]
    assert SR.spacing([x, y], S, S.n - 1, a, prev)[0].band == (97.1, 98.1)
    moved = [dict(prev[0], detail={"members": [C.rp(y.price - 0.5 * a), 98.0]})]   # a member moved: today's edges
    assert SR.spacing([x, y], S, S.n - 1, a, moved)[0].band == (y.price, x.price)


def test_the_composers_yesterday_run_carries_its_own_memory():
    bars = _walk(seed=4)
    S = C.build(bars)
    ctx = C.make_ctx(S, "SYN")
    Sy, cy = C.yesterday(S, ctx)
    assert cy.is_prev
    inner = SR.find(C.build(Sy.bars[:-1]))["marks"]
    got = SR.find(Sy, cy, None)["marks"]
    assert got and got == SR.find(Sy, None, inner)["marks"]
    assert SR.USES_PREV is True


# ------------------------------------------------------------------------------------------------- composer + text

def test_compose_carries_the_sr_marks_and_validates():
    bars = double_top()
    p = compose.analyze("SYN", bars=bars, debug=True)
    assert p["validated"] is True and K.validate(p) == []
    assert not [e for e in p["debug"].get("errors", []) if e.startswith("sr:")]
    labels = [m["label"] for m in p["areas"]["sr"]]
    assert "R 120.72" in labels


@pytest.mark.parametrize("fixture", ["double_top", "zone", "broken", "chop", "walk"])
def test_hover_words_pass_the_text_guard(fixture):
    bars = {"double_top": double_top(), "zone": double_top(second=121.0), "broken": path(*BROKEN, (5, 104), start=80),
            "chop": path(*CHOP_BASE, *([(4, 104), (4, 117)] * 4), (6, 114), start=100), "walk": _walk(seed=6)}[fixture]
    S, marks = run(bars)
    assert marks
    for m in marks:
        assert C.check(m["hover"]["title"]) == [] and C.check(m["hover"]["text"]) == []
        assert m["hover"]["title"].startswith(("Support ", "Resistance "))
        assert len(m["hover"]["title"]) <= K.HOVER_TITLE_MAX and len(m["hover"]["text"]) <= K.HOVER_TEXT_MAX
        assert "score" not in m["hover"]["text"].lower() and "ATR" not in m["hover"]["text"]
