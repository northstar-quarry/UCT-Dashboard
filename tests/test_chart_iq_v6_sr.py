"""Chart IQ support and resistance, v7 rules (v6/sr.py; spec lab/chart_iq_rebuild/v7/specs/sr.md).

SYNTHETIC bars only, built here (the repo is public: no real market data). Each fixture is a shape built to contain the
level under test, with a near-miss beside it, so a rule that answers "yes" (or "no") to everything cannot go green.
Real-ticker checks (12 tune + 10 hold-out tickers, rendered) are lab work on bars.db, not tests. v8 (scored against the
hand-drawn reference levels in the lab) added the HVE close, the holding gap-day edge, the tight-range steps and the trim;
those rules are tested here on synthetic shapes too.
"""
import datetime as dt
import random

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import sr as SR


# ------------------------------------------------------------------------------------------------------------ fixtures

def path(*legs, start=100.0, band=0.006, d0=dt.date(2023, 1, 2), vols=None):
    """legs: (sessions, target_close). Linear closes, open = prior close, high/low = body +/- band. Weekdays only.
    vols: {bar index: volume} overrides (default 1,000,000)."""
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
                     "v": (vols or {}).get(k, 1_000_000)})
        day += dt.timedelta(days=1)
    return bars


def double_top(second=120.0, scale=1.0):
    """Up to 120 (bar 40), down to 108, back to `second` (bar 60), down to 104, up to 112: 86 bars."""
    s = scale
    return path((20, 90 * s), (20, 120 * s), (10, 108 * s), (10, second * s), (15, 104 * s), (10, 112 * s), start=100 * s)


def old_floor():
    """A double bottom at ~80 in the first months, a long rally and plateau, then a slide back onto it in the last
    year and a bounce: the floor is ~2 years old when it is tested again. 501 bars."""
    return path((30, 80), (30, 110), (30, 80.3), (60, 140), (200, 135), (60, 120), (60, 81), (30, 95), start=100)


def flat(n=40, price=100.0):
    return path((n, price), start=price)


def walk(n=600, seed=7):
    rnd = random.Random(seed)
    legs, c = [], 100.0
    while sum(x[0] for x in legs) < n:
        c = max(20.0, c + rnd.uniform(-14, 14))
        legs.append((rnd.randint(4, 14), round(c, 2)))
    return path(*legs, start=100.0)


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


def sw(k, p, kind="L", react=3.0, frac=3):
    return SR.Swing(k, p, kind, react, 2.0, frac)


def lvl(price, lo=None, hi=None, score=6.0, tags=None, tests=None):
    lo = price if lo is None else lo
    hi = price if hi is None else hi
    t = tests or [sw(5, lo, "L"), sw(15, hi, "H")]
    x = SR.Level(price=price, lo=lo, hi=hi, tests=t, ep0={s.key: s.k for s in t}, tags=list(tags or []), score=score)
    x.band = (lo, hi)
    return x


def env_for(S, wlo=None, whi=None):
    k = S.n - 1
    return SR.Env(k=k, start=0, a=S.atr[k], tol_pct=SR.tolerance_pct(S, k), w0=0,
                  wlo=min(S.l) if wlo is None else wlo, whi=max(S.h) if whi is None else whi)


# --------------------------------------------------------------------------------------- pivots, clusters, lines

def test_double_top_is_one_resistance_line_on_the_peak_high():
    S, marks = run(double_top())
    valid(S, marks)
    top = C.rp(120 * 1.006)
    r = near(marks, top, 0.01)
    assert len(r) == 1
    m = r[0]
    assert m["role"] == "resistance" and m["type"] == "level" and m["label"] == "R %s" % C.px(top)
    assert len(m["detail"]["tests"]) == 2                    # both peaks, one per episode
    assert m["detail"]["tests"][0] in (S.t(40), S.t(41))
    assert m["detail"]["tests"][1] in (S.t(60), S.t(61))
    assert m["d0"] == m["detail"]["tests"][0]
    assert "Tested 2 times since" in m["hover"]["text"]
    assert m["priority"] == SR.PRIORITIES[0]                 # the nearest resistance


def test_near_miss_second_peak_outside_the_tolerance_is_two_levels():
    S, marks = run(double_top(second=116.0))                 # 3.4% under the first top: over the % tolerance
    valid(S, marks)
    assert not any(len(m["detail"]["tests"]) >= 2 and m["role"] == "resistance" for m in marks)
    assert near(marks, C.rp(116 * 1.006), 0.01) and near(marks, C.rp(120 * 1.006), 0.01)


def test_tests_spread_wider_than_035_atr_draw_a_zone_with_real_touch_edges():
    S, marks = run(double_top(second=121.0))                 # peaks 120.72 and 121.73: one level, a zone
    valid(S, marks)
    z = [m for m in marks if m["type"] == "band"]
    assert len(z) == 1
    m = z[0]
    assert m["role"] == "resistance" and (m["lo"], m["hi"]) == (C.rp(120 * 1.006), C.rp(121 * 1.006))
    assert m["lo"] in m["detail"]["touch_prices"] and m["hi"] in m["detail"]["touch_prices"]
    assert m["label"] == "R %s" % C.px(m["lo"])              # ONE price on the tag: the edge facing price ...
    assert m["hover"]["title"] == "Resistance %s–%s" % (C.px(m["lo"]), C.px(m["hi"]))   # ... the range in the hover
    last = S.idx()[m["detail"]["tests"][-1]]
    assert S.idx()[m["d_fill"]] in range(last - SR.EPISODE + 1, last + 1)      # C7: fill from the latest episode
    assert m["detail"]["near"] == m["lo"]


def test_the_tolerance_is_a_percent_so_a_scaled_chart_draws_the_same_levels():
    _, a = run(double_top())
    _, b = run(double_top(scale=10.0))
    sig = lambda ms: sorted((m["role"], m["type"], len(m["detail"]["tests"])) for m in ms)
    assert sig(a) == sig(b)
    assert sorted(round(m["price"] * 10, 1) for m in a) == sorted(round(m["price"], 1) for m in b)


def test_a_line_sits_on_a_real_swing_price_the_medoid():
    assert SR._medoid([100.0, 100.4, 101.0]) == 100.4
    assert SR._medoid([100.0, 101.0]) == 100.0             # a tie takes the lower price (deterministic)
    x = SR._band_of([100.0, 100.1, 100.05], 100.05, a_here=2.0)
    assert x == (100.05, 100.05)                           # within 0.35 ATR: a line
    lo, hi = SR._band_of([100.0, 101.0, 100.5, 99.0, 104.0], 100.5, a_here=2.0)
    assert (lo, hi) == (100.0, 101.0)                      # one outlier trimmed each side, edges are touch prices


def test_episodes_keep_one_test_with_the_larger_reaction_and_a_pivot_beats_a_gap_edge():
    a, b, c = sw(10, 100, react=1.0), sw(12, 100.1, react=3.0), sw(30, 100, react=2.0)
    tests, ep0 = SR._episodes([c, a, b])
    assert tests == [b, c]
    assert ep0[b.key] == 10 and ep0[c.key] == 30
    g = SR.Swing(31, 100.2, "G", 5.0, 0.0, 0)
    tests, _ = SR._episodes([c, g])
    assert tests == [c]


def test_a_floor_two_years_old_is_found_when_price_comes_back_to_it():
    S, marks = run(old_floor())
    valid(S, marks)
    # fix round 12/07 (LINES_ONLY): the floor is ONE line at the medoid of its touches (79.52 / 79.82 / 80.51), the
    # touch range stays in the hover title
    m = [x for x in marks if x["role"] == "support" and 79.5 <= x["price"] <= 80.6]
    assert len(m) == 1
    m = m[0]
    assert m["type"] == "level" and m["price"] == 79.82
    assert m["hover"]["title"] == "Support 79.52–80.51"
    assert len(m["detail"]["tests"]) == 3
    assert m["detail"]["tests"][0] < S.t(S.n - SR.YEAR)          # the first test is more than a year old
    assert ", 2023" in m["hover"]["text"]                         # an older year is written out


def test_a_swing_needs_two_bars_to_its_right():
    bars = path((20, 90), (20, 110), (1, 108), start=100)       # the 110 top is one bar old, today's high equals it
    S = C.build(bars)
    assert not [s for s in SR.pivots(S, S.n - 1) if s.k >= S.n - 2]


def test_pivot_order_counts_bars_each_side_up_to_f_max():
    x = [1, 2, 3, 4, 5, 4, 3, 2, 1, 2]
    assert SR._order(x, 4, 0, len(x) - 1, True) == 4
    assert SR._order(x, 5, 0, len(x) - 1, True) == 0             # a higher bar to its left: not a swing high
    assert SR._order([3, 2, 1, 2, 0, 5], 2, 0, 5, False) == 1     # the lower 0 two bars right ends it at 1
    long = list(range(30)) + list(range(30, 0, -1))
    assert SR._order(long, 30, 0, len(long) - 1, True) == SR.F_MAX


# ------------------------------------------------------------------------------------------------------- gap edges

def test_a_big_gap_on_volume_leaves_its_pre_gap_edge_as_a_touch():
    bars = path((30, 100), (10, 101), start=100)
    j = 32
    for b in bars[j:]:
        for f in "ohlc":
            b[f] *= 1.08                                          # +8% gap at bar 32 (~4 ATR)
    bars[j]["v"] = 3_000_000
    S = C.build(bars)
    g = SR.gap_edges(S, S.n - 1)
    assert [(s.k, s.kind) for s in g] == [(j - 1, "G")] and g[0].p == S.h[j - 1]
    bars[j]["v"] = 1_000_000                                      # near miss: the same gap on ordinary volume
    assert SR.gap_edges(C.build(bars), S.n - 1) == []


# ------------------------------------------------------------------------------------------------- chop (life rule)

CHOP_BASE = [(20, 95), (15, 110), (10, 100), (10, 110), (10, 101), (15, 130), (15, 113)]


def test_a_level_price_has_traded_through_is_not_drawn(monkeypatch):
    monkeypatch.setattr(SR, "USE_STEPS", False)   # the life rule alone (a step floor at 112.3 would re-centre it)
    S, marks = run(path(*CHOP_BASE, (10, 114), start=100))      # control: double top at 110.66, untouched since
    m = near(marks, 110.66, 0.05)
    assert len(m) == 1 and len(m[0]["detail"]["tests"]) == 2 and m[0]["role"] == "support"
    chop = path(*CHOP_BASE, *([(4, 104), (4, 117)] * 4), (6, 114), start=100)   # 8 closes back and forth through it
    S2, marks2 = run(chop)
    valid(S2, marks2)
    assert not near(marks2, 110.66, 0.5)
    assert near(marks2, 117.7, 0.5) and near(marks2, 103.4, 0.5)  # the range's edges are the levels now


def test_cross_bars_count_decisive_closes_only():
    bars = path((5, 100), (3, 103), (3, 97), (3, 100.1), (3, 103), start=100)
    S = C.build(bars)
    assert len(SR._cross_bars(S, 100, 0.25, 0, S.n - 1)) == 2     # above, below, above; 100.1 is inside the tolerance
    assert SR._cross_bars(S, 100, 5.0, 0, S.n - 1) == []


# ----------------------------------------------------------------------------------------- broken pivot, extremes

BROKEN = [(20, 100), (8, 92), (12, 106)]


def test_last_broken_pivot_is_drawn_as_support(monkeypatch):
    monkeypatch.setattr(SR, "USE_STEPS", False)   # the broken-pivot rule alone (the step floor 101.9 would host it)
    S, marks = run(path(*BROKEN, (5, 104), start=80))
    valid(S, marks)
    m = near(marks, C.rp(100 * 1.006), 0.01)
    assert len(m) == 1 and m[0]["role"] == "support" and "broken-high" in m[0]["detail"]["tags"]
    assert "old resistance, cleared on" in m[0]["hover"]["text"]


def test_near_miss_close_back_under_the_pivot_is_not_a_broken_pivot(monkeypatch):
    monkeypatch.setattr(SR, "USE_STEPS", False)
    S, marks = run(path(*BROKEN, (5, 99), start=80))
    assert not any("broken-high" in m["detail"]["tags"] for m in marks)


def test_a_lost_pivot_is_resistance_even_inside_its_band():
    S = C.build(path((30, 100), (5, 104), (1, 100)))
    x = lvl(100.0, lo=99.5, hi=100.5)
    assert SR._side(x, S, S.n - 1) == "S"                         # came from above
    x.tags = ["broken-low"]
    assert SR._side(x, S, S.n - 1) == "R"


def test_a_52_week_high_made_today_is_not_drawn_and_one_made_earlier_is():
    S, marks = run(path((30, 100), (20, 130), start=100))         # the high is today's bar
    assert not any("52w-high" in m["detail"]["tags"] or "ath" in m["detail"]["tags"] for m in marks)
    S, marks = run(double_top())
    m = near(marks, 120.72, 0.01)[0]
    assert "ath" in m["detail"]["tags"] and "the high since listing" in m["hover"]["text"]


# ------------------------------------------------------------------------------------------------------- selection

def test_selection_caps_per_side_and_overall_and_keeps_levels_apart():
    S = C.build(flat())
    env = env_for(S, wlo=50.0, whi=150.0)
    sep = SR._sep(env)
    xs = [lvl(100 + d * sep * 1.2) for d in range(-8, 9) if d] + [lvl(100 + 0.3 * sep)]   # one clashes with +1.2
    got = SR.select(xs, S, env, cap=10)
    assert len(got) <= 10
    for side in ("S", "R"):
        assert sum(1 for x in got if x.role == side) <= SR.MAX_PER_SIDE
    for i, x in enumerate(got):
        for y in got[i + 1:]:
            assert not SR._clash(x, y, sep)


def test_the_nearest_levels_come_first_then_the_strongest(monkeypatch):
    S = C.build(flat())
    env = env_for(S, wlo=50.0, whi=150.0)
    sep = SR._sep(env)

    def pick():
        near_weak = [lvl(100 - d * sep * 1.2, score=3.2) for d in (1, 2, 3)]          # all within NEAR_DIST
        far_strong = [lvl(100 - d * sep * 1.2, score=12.0 - d * 0.1) for d in (6, 7, 8, 9)]   # 21-32% under price
        got = SR.select(near_weak + far_strong, S, env, cap=10)
        return near_weak, far_strong, sorted((x for x in got if x.role == "S"), key=lambda x: -x.price)

    # the selection stages alone (the v8 trim switched off): the 3 nearest, though weaker, then ONE far level a side
    with monkeypatch.context() as mp:
        mp.setattr(SR, "TRIM", 0)
        mp.setattr(SR, "SIDE_TRIM", {})
        near_weak, far_strong, sup = pick()
        assert sup[:3] == near_weak
        assert sup[3:] == [far_strong[0]] and SR.FAR_PICK == 1
    # fix round 12/07: at most SIDE_TRIM['S'] supports drawn; the strongest far level (score >= FAR_KEEP) keeps its
    # place, the least drawable near one goes
    near_weak, far_strong, sup = pick()
    assert len(sup) == SR.SIDE_TRIM["S"] == 3
    assert far_strong[0] in sup and not any(x in sup for x in far_strong[1:])
    assert sup[:2] == near_weak[:2] and near_weak[2] not in sup


def test_a_much_stronger_clashing_neighbour_takes_the_nearest_slot():
    S = C.build(flat())
    env = env_for(S, wlo=50.0, whi=150.0)
    sep = SR._sep(env)
    weak = lvl(100 - 1.0 * sep, score=3.0)
    strong = lvl(100 - 1.6 * sep, score=3.0 * SR.NEAR_LOSES + 0.1)
    got = SR.select([weak, strong], S, env)
    assert strong in got and weak not in got
    strong.score = 3.0 * SR.NEAR_LOSES - 0.5                     # near miss: not strong enough to take the slot
    got = SR.select([weak, strong], S, env)
    assert weak in got and strong not in got


def test_levels_under_the_floor_or_outside_the_view_are_not_drawn():
    S = C.build(flat())
    env = env_for(S, wlo=80.0, whi=120.0)
    sep = SR._sep(env)
    weak = lvl(100 - 2 * sep, score=SR.MIN_NEAR - 0.1)
    out = lvl(60.0, score=12.0)
    keep = lvl(100 - 4 * sep, score=SR.MIN_SCORE)
    got = SR.select([weak, out, keep], S, env)
    assert got == [keep]


def test_one_level_beyond_the_window_shows_only_when_price_is_near_that_edge():
    S = C.build(flat())                                           # close 100
    over = lvl(112.0, score=9.0, tags=["ath"])
    env = env_for(S, wlo=60.0, whi=104.0)                         # 4% under the window's top
    assert over in SR.select([over], S, env) and over.beyond
    env = env_for(S, wlo=60.0, whi=104.0)
    assert SR.select([lvl(125.0, score=9.0, tags=["ath"])], S, env) == []        # past BEYOND_MAX
    env = env_for(S, wlo=60.0, whi=118.0)                         # price 18% under the top: not near it
    assert SR.select([lvl(112.0 + 10, score=9.0, tags=["ath"])], S, env) == []
    plain = lvl(112.0, score=SR.MIN_SCORE)                        # near miss: an ordinary level may not reach out
    assert SR.select([plain], S, env_for(S, wlo=60.0, whi=104.0)) == []


def _bar_after(bars, o, h, l, c):
    d = dt.date.fromisoformat(bars[-1]["t"]) + dt.timedelta(days=1)
    while d.weekday() >= 5:
        d += dt.timedelta(days=1)
    return bars + [{"t": d.isoformat(), "o": o, "h": h, "l": l, "c": c, "v": 1_000_000}]


def test_yesterdays_high_rejected_by_a_full_atr_today_is_a_swing():
    up = path((30, 100), (10, 112))                               # yesterday's high 112.67, ATR ~1.9
    S = C.build(_bar_after(up, 105.0, 106.0, 103.0, 104.0))      # today: gap down, 5 ATR under it
    k = S.n - 1
    s = [x for x in SR.pivots(S, k) if x.k == k - 1]
    assert [x.kind for x in s] == ["H"] and s[0].react >= SR.LAST_REACT and s[0].fresh
    S = C.build(_bar_after(up, 111.8, 112.2, 111.0, 111.5))      # near miss: a pullback under one ATR
    assert not [x for x in SR.pivots(S, S.n - 1) if x.k == S.n - 2]


def test_the_latest_swing_low_is_drawn_before_far_strong_levels(monkeypatch):
    # the selection stages alone: the v8 trim (TRIM / SIDE_TRIM, tested in the trim tests) is switched off here
    monkeypatch.setattr(SR, "TRIM", 0)
    monkeypatch.setattr(SR, "SIDE_TRIM", {})
    S = C.build(flat())
    env = env_for(S, wlo=50.0, whi=150.0)

    def drawn(tags):
        near_ = [lvl(97, score=6), lvl(93, score=6)]
        far = [lvl(75, score=12), lvl(70, score=11.5), lvl(65, score=11)]
        anchor = lvl(85.5, score=2.6, tags=tags)                   # weak, 14.5% away: no near slot, under MIN_SCORE
        got = SR.select(near_ + far + [anchor], S, env, cap=10)
        assert far[0] in got and far[1] not in got and far[2] not in got     # one far level, the strongest
        return anchor in got

    assert drawn(["last-low"]) and drawn(["structure-low"]) and drawn(["broken-high"])
    assert not drawn([])                                           # near miss: the same level, no checklist tag


def test_an_ath_beside_a_shelf_joins_it_as_one_supply_zone():
    S = C.build(flat())                                            # close 100, ATR 1.2
    env = env_for(S, wlo=50.0, whi=150.0)

    def run_(ath_p):
        shelf = lvl(110.0, lo=109.5, hi=110.2, score=8, tags=["structure-high"])
        ath = lvl(ath_p, score=5, tags=["ath"])
        return SR.select([shelf, ath], S, env)

    got = run_(111.2)                                              # 1.7 wide together: one zone, the ATH its top
    assert len(got) == 1 and got[0].band == (109.5, 111.2) and "ath" in got[0].tags and got[0].merged
    got = run_(112.0)                                              # near miss: 2.5 wide is over MERGE_MAX_ATR
    assert len(got) == 1 and got[0].band == (109.5, 110.2) and "ath" not in got[0].tags


def test_nothing_is_drawn_inside_a_tight_base():
    S = C.build(flat())                                            # close 100, ATR 1.2
    env = env_for(S, wlo=95.0, whi=105.0)

    def mid_drawn(top):
        floor, ceiling = lvl(98.5, score=5, tags=["last-low"]), lvl(top, score=5, tags=["last-high"])
        mid = lvl(100.5, score=9)
        got = SR.select([floor, ceiling, mid], S, env)
        assert floor in got and ceiling in got
        return mid in got

    assert not mid_drawn(102.0)                                    # a 3.5-point base (< BASE_ATR): no midline
    assert mid_drawn(104.5)                                        # near miss: a 6-point range is no tight base


def test_two_shelves_of_one_floor_merge_into_one_zone():
    S = C.build(flat())
    env = env_for(S, wlo=50.0, whi=150.0)

    def merged(ylo, yhi):
        x = lvl(95.0, lo=94.8, hi=95.2, score=6)
        y = lvl((ylo + yhi) / 2, lo=ylo, hi=yhi, score=5, tests=[sw(20, ylo, "L"), sw(30, yhi, "L")])
        x.role = y.role = "S"
        return SR._merge([x, y], S, env)

    out = merged(96.0, 96.4)
    assert len(out) == 1 and out[0].band == (94.8, 96.4) and out[0].merged and len(out[0].tests) == 4
    assert len(merged(96.6, 96.9)) == 2                            # near miss: 2.1 wide is over MERGE_MAX_ATR


def test_a_support_and_a_resistance_either_side_of_price_need_little_room():
    S = C.build(flat())
    env = env_for(S, wlo=50.0, whi=150.0)
    sep = SR._sep(env)
    sup, res = lvl(99.4, lo=99.0, hi=99.6), lvl(100.6)            # centres 1.2 apart, well under SEP
    got = SR.select([sup, res], S, env)
    assert sup in got and res in got and (sup.role, res.role) == ("S", "R")
    a, b = lvl(99.0, lo=98.5, hi=99.95), lvl(100.0)
    a.role, b.role = "S", "R"
    assert SR._clash(a, b, sep, env.a)                             # near miss: 0.05 of clear chart is too little
    assert SR._clash(lvl(99.0), lvl(100.6), sep, env.a)            # one side (no roles yet): SEP still applies


def test_one_far_level_a_side_and_the_all_time_high_only_near_price():
    S = C.build(flat())
    env = env_for(S, wlo=50.0, whi=300.0)

    def got(top):
        far = [lvl(p, score=9) for p in (140, 150, 160, 170)]     # 40-70% over price
        g = SR.select(far + [top], S, env)
        assert far[0] in g and not any(x in g for x in far[1:])  # one far level a side (170 is past MAX_DIST anyway)
        return top in g

    assert got(lvl(120, score=4, tags=["ath"]))                    # the ATH 20% over price is drawn, though weak
    assert not got(lvl(250, score=4, tags=["ath"]))                # 150% over price: past TOP_DIST, no slot
    assert not got(lvl(120, score=4))                              # near miss: an ordinary weak level stays out


def test_no_level_but_the_ath_past_max_dist():
    S = C.build(flat())                                            # close 100
    env = env_for(S, wlo=30.0, whi=160.0)
    assert SR.MAX_DIST == 0.40                                     # fix round 12/07 (was 0.6)
    a, b = lvl(55.0, score=12), lvl(65.0, score=12)               # 45% (past MAX_DIST) and 35% under price
    ath = lvl(150.0, score=4, tags=["ath"])                        # 50% over price, past MAX_DIST: the ATH stays
    got = SR.select([a, b, ath], S, env)
    assert b in got and ath in got and a not in got
    assert SR.select([a, lvl(150.0, score=4)], S, env) == []       # near miss: the same far level without the ATH tag


def test_over_the_trim_the_least_drawable_go_but_one_strong_historical_level_stays():
    S = C.build(flat())
    env = env_for(S, wlo=50.0, whi=150.0)
    sep = SR._sep(env)

    def got(far_score):
        xs = ([lvl(100 - d * sep * 1.2, score=6) for d in (1, 2, 3, 4)] + [lvl(100 + d * sep * 1.2, score=6) for d in (1, 2)]
              + [lvl(70.0, score=far_score)])
        return sorted(round(x.price, 1) for x in SR.select(xs, S, env, cap=10))

    assert len(got(10.0)) == SR.TRIM and 70.0 in got(10.0)        # the strong multi-month shelf keeps its place
    assert len(got(8.5)) == SR.TRIM and 70.0 not in got(8.5)      # near miss: under FAR_KEEP it is the first to go


def test_seeds_at_one_price_are_one_level_but_not_across_the_close():
    S = C.build(flat())                                            # close 100, tolerance 0.6%
    env = env_for(S)
    a, b = lvl(105.0, score=8), lvl(105.3, score=5, tags=["structure-high"])
    out = SR._consolidate([a, b], S, env)
    assert out == [a] and "structure-high" in a.tags               # the stronger keeps the slot, inherits the tag
    a, b = lvl(100.25, score=8), lvl(99.9, score=5)
    assert len(SR._consolidate([a, b], S, env)) == 2               # near miss: either side of the close


def test_a_line_born_before_the_window_starts_at_its_first_test_inside_it():
    S = C.build(flat(n=400))
    k = S.n - 1
    w0 = k - SR.RAY_FRAME + 1                     # r13: the default frame, not the 252-bar window
    assert SR._ray_start(lvl(100.0, tests=[sw(10, 100.0), sw(k - 50, 100.0)]), S, k, 0) == k - 50 - SR.RAY_STUB
    assert SR._ray_start(lvl(100.0, tests=[sw(w0 + 5, 100.0), sw(k - 50, 100.0)]), S, k, 0) == w0 + 5
    assert SR._ray_start(lvl(150.0, tests=[sw(10, 150.0), sw(20, 150.0)]), S, k, 0) == w0


def test_a_role_reversal_carries_the_date_it_flipped(monkeypatch):
    monkeypatch.setattr(SR, "USE_STEPS", False)   # the flip rule alone (a cleared step top is a flip of its own)
    S, marks = run(path(*BROKEN, (5, 104), start=80))
    m = near(marks, C.rp(100 * 1.006), 0.01)[0]                    # old resistance, now support
    assert m["detail"]["was"] == "resistance" and m["detail"]["flip_d"] > m["detail"]["tests"][-1]
    S, marks = run(double_top())
    assert not any("flip_d" in x["detail"] for x in marks)        # near miss: supports that only ever held


def test_role_inside_a_band_follows_the_side_price_came_from():
    S = C.build(path((30, 104), (3, 100)))
    assert SR._side(lvl(100.0, lo=99.0, hi=101.0), S, S.n - 1) == "S"
    S = C.build(path((30, 96), (3, 100), start=96))
    assert SR._side(lvl(100.0, lo=99.0, hi=101.0), S, S.n - 1) == "R"


# ------------------------------------------------------------------------------------- v8 specials: HVE, gap day, steps

def test_the_heaviest_volume_close_is_a_level_at_that_close():
    bars = path((60, 100), (20, 120), (30, 110), start=90, vols={50: 12_000_000})
    S, marks = run(bars)
    valid(S, marks)
    assert SR.hve(S, S.n - 1) == 50
    m = [x for x in marks if "hve" in x["detail"]["tags"]]
    assert len(m) == 1 and m[0]["price"] == C.rp(S.c[50]) and m[0]["role"] == "support"   # the CLOSE, not a wick
    assert "Heaviest-volume close of" in m[0]["hover"]["text"]
    assert SR.HVE_MULT == 2.5                                        # fix round 12/07 (was 3.0)
    S = C.build(path((60, 100), (20, 120), (30, 110), start=90, vols={50: 2_500_000}))
    assert SR.hve(S, S.n - 1) == 50                                  # exactly HVE_MULT qualifies
    S, marks = run(path((60, 100), (20, 120), (30, 110), start=90, vols={50: 2_400_000}))
    assert SR.hve(S, S.n - 1) is None and not any("hve" in x["detail"]["tags"] for x in marks)   # near miss: 2.4x


def _after(bars, o, h, l, c, v=1_000_000):
    d = dt.date.fromisoformat(bars[-1]["t"]) + dt.timedelta(days=1)
    while d.weekday() >= 5:
        d += dt.timedelta(days=1)
    return bars + [{"t": d.isoformat(), "o": o, "h": h, "l": l, "c": c, "v": v}]


def _gapped(hold):
    """A flat month at 100, a gap up on 5x volume (low 105.5), then 15 days holding above it (or back under it)."""
    b = _after(path((40, 100), start=100), 106.0, 109.0, 105.5, 108.5, 5_000_000)
    for _ in range(15):
        b = _after(b, 108.5, 110.0, 107.5, 109.0) if hold else _after(b, 104.0, 104.5, 103.0, 103.6)
    return b


def test_a_holding_gap_day_low_is_a_support_and_a_filled_one_is_not():
    S, marks = run(_gapped(True))
    valid(S, marks)
    assert SR.gap_day(S, S.n - 1) == {"gap-low": 41}
    m = [x for x in marks if "gap-low" in x["detail"]["tags"]]
    assert len(m) == 1 and m[0]["price"] == 105.5 and m[0]["role"] == "support"
    assert m[0]["hover"]["text"].startswith("Gap-day low of")
    S, marks = run(_gapped(False))                                 # near miss: closes 1+ ATR under the gap-day low
    assert SR.gap_day(S, S.n - 1) == {} and not any("gap-low" in x["detail"]["tags"] for x in marks)


def test_the_current_tight_range_draws_its_top_and_floor():
    S, marks = run(path((40, 100), (10, 120), (25, 121), start=90))   # a run, then 25 quiet days at 120-121
    valid(S, marks)
    i, j, top, floor = SR.steps(S, S.n - 1)[0]
    assert j == S.n - 1 and j - i + 1 >= SR.STEP_MIN
    hs = sorted(S.h[i:j + 1], reverse=True)
    assert top == hs[1] and floor == sorted(S.l[i:j + 1])[1]      # the median of the 3 extremes: a real high / low
    tags = {t for m in marks for t in m["detail"]["tags"]}
    assert {"step-top", "step-low"} <= tags
    assert [m for m in marks if "step-top" in m["detail"]["tags"]][0]["price"] == C.rp(top)
    S = C.build(path((40, 100), (10, 120), (25, 160), start=90))  # near miss: a steady climb has no current step
    assert all(j < S.n - 1 - SR.STEP_AGE for _, j, _, _ in SR.steps(S, S.n - 1))


def test_the_52_week_low_is_no_special_any_more(monkeypatch):
    S = C.build(path((40, 80), (30, 100), start=100))
    cands, _ = SR.candidates(S)
    assert not any("52w-low" in x.tags for x in cands)
    monkeypatch.setattr(SR, "USE_52L", True)                       # control: the switch on tags it
    cands, _ = SR.candidates(S)
    assert any("52w-low" in x.tags for x in cands)


def test_the_broken_pivot_is_the_one_nearest_price(monkeypatch):
    # a lower high (100, bar 40) AFTER a higher one (104, bar 20); one rally clears both, price holds at 111
    S = C.build(path((20, 104), (8, 95), (12, 100), (8, 94), (15, 112), (5, 111), start=80))
    sw_ = SR.pivots(S, S.n - 1)
    br = SR._broken(S, sw_, S.n - 1)
    assert abs(br["broken-high"][0].p - 104 * 1.006) < 0.05       # the breakout level nearest price
    monkeypatch.setattr(SR, "BROKEN_NEAREST", False)               # control: the v7 rule takes the latest one
    assert abs(SR._broken(S, sw_, S.n - 1)["broken-high"][0].p - 100 * 1.006) < 0.05


# ------------------------------------------------------------------------------------------------------- strength

def test_strength_rewards_touches_reversal_and_recency_and_punishes_crosses():
    k = 600
    base = lvl(100.0, tests=[sw(500, 100, "L"), sw(560, 100.2, "L")])
    s0 = SR._score(base, k)
    more = lvl(100.0, tests=[sw(400, 100, "L"), sw(500, 100, "L"), sw(560, 100.2, "L")])
    assert SR._score(more, k) > s0
    flip = lvl(100.0, tests=[sw(500, 100, "H"), sw(560, 100.2, "L")])
    flip.flip = True
    assert SR._score(flip, k) == pytest.approx(s0 + SR.FLIP_BONUS)
    old = lvl(100.0, tests=[sw(10, 100, "L"), sw(70, 100.2, "L")])
    assert SR._score(old, k) < s0
    chopped = lvl(100.0, tests=[sw(500, 100, "L"), sw(560, 100.2, "L")])
    chopped.crosses = 4
    assert SR._score(chopped, k) == pytest.approx(s0 - 3 * SR.CROSS_PEN)


# ----------------------------------------------------------------------------------------------- splits and edges

def _split(bars, s):
    out = [dict(b) for b in bars]
    for b in out[s:]:
        for f in "ohlc":
            b[f] = b[f] / 2
    out[s].update(o=out[s]["c"], h=out[s]["c"] * 1.006, l=out[s]["c"] * 0.994)
    return out


def test_an_unadjusted_split_drops_every_level_from_before_it(monkeypatch):
    raw = path((20, 90), (20, 120), (10, 108), (10, 120), (15, 104), (1, 104), (40, 236))
    bars = _split(raw, 77)                       # 104 -> 52 overnight (a 2:1 ratio), then a rally under the old top
    S, marks = run(bars)
    assert SR.split_start(S, S.n - 1) == 77
    assert all(d >= S.t(77) for m in marks for d in m["detail"]["tests"])
    monkeypatch.setattr(SR, "SPLIT_MOVE", 9.9)   # control: the guard off reaches back past the split
    _, off = run(bars)
    assert any(d < S.t(77) for m in off for d in m["detail"]["tests"])


def test_an_earnings_gap_that_is_not_a_split_ratio_is_not_a_split():
    bars = path((30, 100), (1, 100), (10, 150))
    for b in bars[31:]:
        for f in "ohlc":
            b[f] *= 1.46                          # +46% overnight, prior close outside the bar: not 2:1, 3:1 ...
    S = C.build(bars)
    assert SR.split_start(S, S.n - 1) == 0
    assert SR._split_ratio(2.03) and SR._split_ratio(1 / 3.0) and not SR._split_ratio(1.46)


def test_a_big_gap_inside_the_range_is_not_a_split():
    S = C.build(path((30, 100), (1, 130), (10, 131)))
    assert SR.split_start(S, S.n - 1) == 0


def test_fewer_than_30_bars_draw_nothing():
    S, marks = run(path((28, 110)))
    assert marks == []


def test_prices_under_a_dollar_print_four_decimals():
    S, marks = run(double_top(scale=0.005))
    valid(S, marks)
    assert marks and all(len(m["label"].split()[1].split("–")[0].split(".")[1]) == 4 for m in marks)


# ----------------------------------------------------------------------------------------- properties on random walks

@pytest.mark.parametrize("seed", [1, 4, 5, 6, 8])
def test_random_walks_respect_caps_alignment_and_the_contract(seed):
    bars = walk(seed=seed)
    S, marks = run(bars)
    valid(S, marks)
    assert 1 <= len(marks) <= C.BUDGET["desktop"]["sr"]
    extremes = {C.rp(b["h"]) for b in bars} | {C.rp(b["l"]) for b in bars}
    closes = {C.rp(b["c"]) for b in bars}
    for m in marks:                               # every drawing lines up with a real high or low on the chart
        if m["type"] == "level":
            assert m["price"] in extremes or ("hve" in m["detail"]["tags"] and m["price"] in closes)
        else:
            assert m["lo"] in extremes and m["hi"] in extremes
    for role in ("support", "resistance"):
        mine = sorted((m for m in marks if m["role"] == role), key=lambda m: abs(m["price"] - S.c[-1]))
        assert len(mine) <= SR.MAX_PER_SIDE
        assert [m["priority"] for m in mine] == list(SR.PRIORITIES[:len(mine)])
    for m in marks:
        lo, hi = m.get("lo", m["price"]), m.get("hi", m["price"])
        assert (hi < S.c[-1]) <= (m["role"] == "support") and (lo > S.c[-1]) <= (m["role"] == "resistance")
    assert len({m["id"] for m in marks}) == len(marks)


@pytest.mark.parametrize("m", [200, 400, 599])
def test_levels_on_a_prefix_never_read_the_bars_after_it(m):
    bars = walk()
    future = bars[:m] + [dict(x, h=x["h"] * 3, c=x["c"] * 2, o=x["o"] * 2) for x in bars[m:]]
    assert SR.find(C.build(future[:m]))["marks"] == SR.find(C.build(bars[:m]))["marks"]
    for mk in SR.find(C.build(bars[:m]))["marks"]:
        assert max(mk["detail"]["tests"]) <= bars[m - 1]["t"] and mk["d0"] <= bars[m - 1]["t"]


# ---------------------------------------------------------------------------------------------- memory (BUILD-PLAN 1.5)

def test_a_level_drawn_yesterday_gets_the_bonus():
    S = C.build(double_top())
    plain, env = SR.candidates(S)
    _, marks = run(double_top())
    held, _ = SR.candidates(S, prev=marks)
    assert len(plain) == len(held)
    key = lambda x: (round(x.price, 4), tuple(sorted(x.tags)))    # the bonus may reorder them: pair by level
    for p, h in zip(sorted(plain, key=key), sorted(held, key=key)):
        assert h.score == pytest.approx(p.score + (SR.STICKY_BONUS if h.sticky else 0.0))
    assert any(h.sticky for h in held) and not any(p.sticky for p in plain)
    assert SR.USES_PREV is True


# ------------------------------------------------------------------------------------------------- composer + text

def test_compose_carries_the_sr_marks_and_validates():
    p = compose.analyze("SYN", bars=old_floor(), debug=True)
    assert p["validated"] is True and K.validate(p) == []
    assert not [e for e in p["debug"].get("errors", []) if e.startswith("sr:")]
    assert p["areas"]["sr"]


@pytest.mark.parametrize("fixture", ["double_top", "zone", "broken", "chop", "old", "walk"])
def test_hover_words_pass_the_text_guard(fixture):
    bars = {"double_top": double_top(), "zone": double_top(second=121.0), "broken": path(*BROKEN, (5, 104), start=80),
            "chop": path(*CHOP_BASE, *([(4, 104), (4, 117)] * 4), (6, 114), start=100), "old": old_floor(),
            "walk": walk(seed=6)}[fixture]
    S, marks = run(bars)
    assert marks
    for m in marks:
        assert C.check(m["hover"]["title"]) == [] and C.check(m["hover"]["text"]) == []
        assert m["hover"]["title"].startswith(("Support ", "Resistance "))
        assert len(m["hover"]["title"]) <= K.HOVER_TITLE_MAX and len(m["hover"]["text"]) <= K.HOVER_TEXT_MAX
        txt = m["hover"]["text"]
        assert "score" not in txt.lower() and "ATR" not in txt and "EP" not in txt.split()


# ------------------------------------------------------------------------------------------------- v11 trigger level

def test_the_prior_day_high_just_over_the_close_is_the_trigger_level_and_a_far_one_is_not():
    """Judge 12/08 defect 4: the trader's short trigger (the prior-day high). The prior-day high within 1 ATR over the
    close is a resistance level tagged detail.trigger; on an inside day it is the mother bar's high; a prior-day high far
    over the close (a gap down) is no trigger."""
    bars = path((60, 120), (20, 110), (5, 112))
    bars[-2].update(h=bars[-1]["c"] * 1.01)                        # yesterday's high 1% over today's close
    bars[-1].update(l=bars[-2]["l"] * 0.99)                        # ... and today undercut yesterday's low: no inside day
    S = C.build(bars)
    k = S.n - 1
    t = SR.trigger_level(S, k)
    assert t is not None and t["role"] == "resistance" and t["price"] == C.rp(bars[-2]["h"])
    assert t["detail"]["trigger"] == "prior-day high" and t["hover"]["title"].startswith("Resistance ")
    inside = [dict(b) for b in bars]
    inside[-1].update(h=min(inside[-2]["h"] * 0.999, inside[-1]["h"]), l=inside[-2]["l"] * 1.001)
    inside[-1]["c"] = min(inside[-1]["c"], inside[-1]["h"])
    t2 = SR.trigger_level(C.build(inside), k)
    assert t2 is not None and t2["detail"]["trigger"] == "inside-day high"
    far = [dict(b) for b in bars]
    far[-2].update(h=far[-1]["c"] * 1.5)
    assert SR.trigger_level(C.build(far), k) is None
    under = [dict(b) for b in bars]
    under[-2].update(h=under[-1]["c"] * 0.99)                      # today closed over it: no longer a trigger
    assert SR.trigger_level(C.build(under), k) is None
    down = [dict(b) for b in bars]
    down[-2].update(l=down[-1]["c"] * 1.002)                       # today closed under yesterday's low: a breakdown day
    assert SR.trigger_level(C.build(down), k) is None


def test_the_trigger_joins_the_resistance_side_in_distance_order_within_the_side_cap():
    bars = path((60, 120), (20, 110), (5, 112))
    bars[-2].update(h=bars[-1]["c"] * 1.01)
    S, marks = run(bars)
    valid(S, marks)
    res = sorted((m for m in marks if m["role"] == "resistance"), key=lambda m: abs(m["price"] - S.c[-1]))
    assert any(m["detail"].get("trigger") for m in res) and len(res) <= SR.MAX_PER_SIDE
    assert [m["priority"] for m in res] == list(SR.PRIORITIES[:len(res)])
