"""Chart IQ v6, gap area (api/services/chart_iq/v6/gap.py), on SYNTHETIC bars built here (the repo is public: no real
market data). Each rule is pinned from both sides: the shape that must be found (right prices, right date, right word)
and the near miss that must not be.
"""
import datetime as dt

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import gap as G

M = 1_000_000


# ------------------------------------------------------------------------------------------------------------ fixtures

class Bars:
    """A bar list built leg by leg; dates are weekdays from 2025-01-02, assigned by .done()."""

    def __init__(self):
        self.rows = []

    @property
    def last(self):
        return self.rows[-1][3]

    def add(self, o, h, l, c, v=M):
        self.rows.append((o, h, l, c, v))
        return len(self.rows) - 1

    def flat(self, n, p, half=0.5, v=M):
        for _ in range(n):
            self.add(p, p + half, p - half, p, v)
        return self

    def walk(self, n, to, half=0.5, v=M):
        c0 = self.last
        for i in range(n):
            o = c0 + (to - c0) * i / n
            c = c0 + (to - c0) * (i + 1) / n
            self.add(o, max(o, c) + half, min(o, c) - half, c, v)
        return self

    def done(self):
        out, day = [], dt.date(2025, 1, 2)
        for o, h, l, c, v in self.rows:
            while day.weekday() >= 5:
                day += dt.timedelta(days=1)
            out.append({"t": day.isoformat(), "o": o, "h": h, "l": l, "c": c, "v": v})
            day += dt.timedelta(days=1)
        return out


def run(bars, opts=None):
    S = C.build(bars)
    ctx = C.make_ctx(S, "TEST", opts=opts)
    res = G.find(S, ctx)
    dates = {b["t"] for b in bars}
    for m in res["marks"]:                              # every mark the area builds is a valid contract mark
        assert K.validate_mark(m, ctx.asof, dates) == [], m
        assert m["tag"] is False and m["type"] == "band" and m["id"] == "gap:" + m["d0"]
        assert m["lo"] <= m["hi"]
    assert len(res["marks"]) <= G.CAP
    return S, ctx, res


def at(res, d):
    return next((m for m in res["marks"] if m["d0"] == d), None)


def md(d):
    return C.md(d)


def gap_up_chart(tail=3, v=3 * M):
    """60 quiet sessions at 100, then a gap up: prior close 100, gap-day low 105 (+6% open), then quiet at 107."""
    b = Bars().flat(60, 100)
    k = b.add(106, 108, 105, 107, v)
    b.flat(tail, 107)
    return b, k


# ------------------------------------------------------------------------------------------------- detect and track

def test_gap_up_zone_runs_from_prior_close_to_gap_day_low():
    b, k = gap_up_chart()
    bars = b.done()
    S, ctx, res = run(bars)
    m = at(res, bars[k]["t"])
    assert m is not None
    assert (m["lo"], m["hi"]) == (100.0, 105.0)
    assert m["role"] == "support" and m["status"] == "active"
    assert m["detail"]["fill_target"] == 100.0 and m["detail"]["orig"] == [100.0, 105.0]
    assert m["detail"]["dir"] == "up" and m["detail"]["cls"] == "power"
    assert m["label"] == "Power gap %s" % md(bars[k]["t"])
    assert "+6.0%" in m["hover"]["text"] and "3.0x volume" in m["hover"]["text"]


def test_gap_down_zone_runs_from_gap_day_high_to_prior_close():
    b = Bars().flat(60, 100)
    k = b.add(94, 95, 92, 93, 3 * M)
    b.flat(3, 93)
    bars = b.done()
    S, ctx, res = run(bars)
    m = at(res, bars[k]["t"])
    assert (m["lo"], m["hi"]) == (95.0, 100.0)
    assert m["role"] == "resistance" and m["detail"]["fill_target"] == 100.0 and m["detail"]["dir"] == "down"
    assert m["label"] == "Power gap %s" % md(bars[k]["t"])
    assert m["hover"]["title"].startswith("Power gap down")


def test_wick_shrinks_the_zone_and_a_close_back_outside_is_a_hold():
    b, k = gap_up_chart(tail=1)
    j = b.add(107, 107.5, 103, 106.8)        # wick into the zone, close back above it
    b.flat(2, 107)
    bars = b.done()
    S, ctx, res = run(bars)
    m = at(res, bars[k]["t"])
    assert (m["lo"], m["hi"]) == (100.0, 103.0)
    assert m["status"] == "partial" and m["detail"]["state"] == "partial"
    assert m["detail"]["held"] == [bars[j]["t"]]


def test_a_close_inside_the_zone_is_not_a_hold():
    b, k = gap_up_chart(tail=1)
    b.add(106, 106.5, 102, 104)              # closes inside 100-105: being filled, not holding
    b.flat(2, 106)
    S, ctx, res = run(b.done())
    m = at(res, b.done()[k]["t"])
    assert m["detail"]["held"] == []


@pytest.mark.parametrize("low", [99.9, 100.0, 100.05])
def test_a_print_through_or_a_sliver_fills_the_gap_and_it_is_not_drawn(low):
    b, k = gap_up_chart(tail=1)
    j = b.add(106, 106.5, low, 106)
    b.flat(2, 106)
    bars = b.done()
    S, ctx, res = run(bars)
    assert at(res, bars[k]["t"]) is None
    # a major gap filled in the last 5 sessions goes to the card, not the chart
    assert res["card"] == {"gap_fills": ["Power gap %s filled on %s" % (md(bars[k]["t"]), md(bars[j]["t"]))]}


def test_a_remainder_above_the_sliver_line_is_still_drawn():
    b, k = gap_up_chart(tail=1)
    b.add(106, 106.5, 101.0, 106)            # 1.0 of 5.0 left: 20% of the zone, not a sliver
    b.flat(2, 106)
    bars = b.done()
    S, ctx, res = run(bars)
    m = at(res, bars[k]["t"])
    assert m is not None and (m["lo"], m["hi"]) == (100.0, 101.0)


@pytest.mark.parametrize("low,found", [(100.5, False), (100.8, True)])
def test_noise_floor_is_three_quarters_of_a_percent(low, found):
    b = Bars().flat(60, 100, half=0.2)
    b.add(low + 0.2, low + 0.5, low, low + 0.3)     # a 0.5% hole is noise; a 0.8% hole is a gap
    b.flat(3, low + 0.3, half=0.1)
    assert bool(run(b.done())[2]["marks"]) is found


def test_an_open_only_gap_leaves_no_zone():
    b = Bars().flat(60, 100)
    b.add(103, 104, 99.8, 103.5)             # opened away, traded back through the prior close the same day
    b.flat(3, 103.5, half=0.2)
    assert run(b.done())[2]["marks"] == []


def test_floor_under_eleven_bars_returns_nothing():
    b = Bars().flat(5, 100)
    b.add(106, 108, 105, 107, 3 * M)
    b.flat(3, 107)
    S = C.build(b.done())
    assert G.find(S, C.make_ctx(S, "TEST"))["marks"] == []


# ------------------------------------------------------------------------------------------------------------ classify

@pytest.mark.parametrize("vol,word,cls", [(1.0 * M, "Gap", "common"), (1.6 * M, "Breakaway gap", "breakaway")])
def test_breakaway_needs_one_and_a_half_times_volume(vol, word, cls):
    b = Bars().flat(60, 100)
    k = b.add(101.8, 102.6, 101.5, 102.2, vol)        # clears the 20-session high, +1.8% open
    b.flat(2, 102.2, half=0.3)
    bars = b.done()
    S, ctx, res = run(bars)
    m = at(res, bars[k]["t"])
    assert m["detail"]["cls"] == cls and m["label"] == "%s %s" % (word, md(bars[k]["t"]))


def test_breakaway_down_is_called_a_breakdown_gap():
    b = Bars().flat(60, 100)
    k = b.add(98.2, 98.5, 97.4, 97.8, 1.6 * M)
    b.flat(2, 97.8, half=0.3)
    bars = b.done()
    S, ctx, res = run(bars)
    assert at(res, bars[k]["t"])["label"] == "Breakdown gap %s" % md(bars[k]["t"])


def test_power_needs_both_the_open_and_the_volume():
    b, k = gap_up_chart(v=1.4 * M)            # +6% open on 1.4x: not power, not breakaway (large: >= 4%, >= 1 ATR)
    bars = b.done()
    m = at(run(bars)[2], bars[k]["t"])
    assert m["detail"]["cls"] == "large" and m["label"] == "Gap %s" % md(bars[k]["t"])


def test_ipo_volume_falls_back_to_prior_sessions_without_the_ipo_day():
    b = Bars()
    b.add(20, 21, 19, 20, 50 * M)             # the IPO day: huge volume
    b.flat(23, 20, half=0.2)
    k = b.add(21.2, 21.8, 21.0, 21.5, 2.5 * M)  # +6% open on 2.5x the post-IPO average
    b.flat(2, 21.5, half=0.2)
    bars = b.done()
    S = C.build(bars)
    assert G.volume_mult(S, k) == pytest.approx(2.5)
    assert G.volume_mult(S, 8) == 0.0          # under 10 prior sessions: too short to say
    m = at(run(bars)[2], bars[k]["t"])
    assert m["detail"]["cls"] == "power" and m["label"].startswith("Power gap")


def test_earnings_only_from_a_report_date_given_in_opts():
    b, k = gap_up_chart()
    bars = b.done()
    gd, before = bars[k]["t"], bars[k - 1]["t"]
    word = lambda opts: at(run(bars, opts)[2], gd)["label"].rsplit(" ", 1)[0]
    assert word(None) == "Power gap"                                           # no calendar: power
    assert word({"earnings": [{"date": before, "timing": "amc"}]}) == "Earnings gap"
    assert word({"earnings": [{"date": gd, "timing": "bmo"}]}) == "Earnings gap"
    assert word({"earnings": [before]}) == "Earnings gap"                      # timing unknown: either session
    assert word({"earnings": [{"date": gd, "timing": "amc"}]}) == "Power gap"   # reaction would be the next day
    assert word({"earnings": [bars[k - 10]["t"]]}) == "Power gap"               # not this gap's report


def _island(vol_a, vol_b, big=False):
    """Base at 100; gap up A, one or two bars alone at the high, gap down B back over A's prices."""
    b = Bars().flat(60, 100)
    if big:     # a one-bar island with > 10% moves in and out (the bad-print shape)
        a = b.add(101.5, 115, 101, 114, vol_a)
        bk = b.add(100, 100.8, 99, 100, vol_b)
        b.flat(3, 100, half=0.3)
    else:
        a = b.add(103, 104, 102.5, 103.5, vol_a)
        b.add(103.6, 104.5, 102.8, 103.8)
        bk = b.add(101, 101.5, 100.6, 100.9, vol_b)
        b.flat(3, 100.9, half=0.3)
    return b.done(), a, bk


def test_island_reversal_is_named_on_the_closing_gap():
    bars, a, bk = _island(M, M)
    m = at(run(bars)[2], bars[bk]["t"])
    assert m["label"] == "Island %s" % md(bars[bk]["t"])
    assert m["detail"]["island_from"] == bars[a]["t"] and (m["lo"], m["hi"]) == (101.5, 103.8)
    assert m["hover"]["title"].startswith("Island reversal")


def test_no_island_when_the_bars_beyond_the_gap_are_not_a_twenty_session_extreme():
    b = Bars().flat(30, 110).walk(30, 100)    # the 20 sessions before still hold higher highs than the island
    b.flat(5, 100)
    a = b.add(103, 104, 102.5, 103.5)
    bk = b.add(101, 101.5, 100.6, 100.9)
    b.flat(3, 100.9, half=0.3)
    bars = b.done()
    S, ctx, res = run(bars)
    m = at(res, bars[bk]["t"])
    assert m is None or m["detail"]["island_from"] is None


def test_data_guard_one_bar_island_with_big_moves_on_light_volume_is_not_drawn():
    bars, a, bk = _island(0.5 * M, 0.5 * M, big=True)
    res = run(bars)[2]
    assert at(res, bars[bk]["t"]) is None and at(res, bars[a]["t"]) is None
    bars, a, bk = _island(3 * M, 3 * M, big=True)                 # the same shape on heavy volume is real
    m = at(run(bars)[2], bars[bk]["t"])
    assert m is not None and m["detail"]["island_from"] == bars[a]["t"]
    assert m["label"] == "Power gap %s" % md(bars[bk]["t"]) and "island" in m["hover"]["title"]


# -------------------------------------------------------------------------------------------------------------- select

def _far_power_gap(decline, poke=False):
    b = Bars().flat(60, 140, half=0.7)
    k = b.add(129, 130, 127, 128, 3 * M)     # power gap down, zone 130-140
    if poke:
        b.add(128, 136, 127.5, 128.5)        # trades back up to 136: only 40% of the zone left
        decline -= 1
    b.walk(decline, 100)
    bars = b.done()
    return bars, k


def test_far_gap_within_120_sessions_is_drawn():
    bars, k = _far_power_gap(100)
    m = at(run(bars)[2], bars[k]["t"])
    assert m is not None and (m["lo"], m["hi"]) == (130.0, 140.0)


@pytest.mark.parametrize("decline,poke", [(170, False), (100, True)])
def test_far_stale_or_mostly_filled_gap_is_dropped(decline, poke):
    bars, k = _far_power_gap(decline, poke)
    assert at(run(bars)[2], bars[k]["t"]) is None


def test_far_ordinary_gap_is_dropped():
    b = Bars().flat(60, 140, half=0.7)
    k = b.add(137.5, 138, 136.5, 137)        # a 1.4% common gap down
    b.walk(100, 100)
    bars = b.done()
    assert at(run(bars)[2], bars[k]["t"]) is None


def _staircase():
    b = Bars().flat(60, 200)
    ks = [b.add(188, 190, 186, 187, 3 * M)]
    b.flat(5, 187)
    ks.append(b.add(175.8, 177, 174, 175, 3 * M))
    b.flat(5, 175)
    ks.append(b.add(164.5, 166, 163, 164, 3 * M))
    b.flat(5, 164)
    ks.append(b.add(154, 155, 153, 154, 3 * M))
    b.flat(5, 154)
    return b.done(), ks


def test_cap_three_keeps_the_nearest_and_drops_the_farthest():
    bars, ks = _staircase()
    res = run(bars)[2]
    got = sorted(m["d0"] for m in res["marks"])
    assert got == sorted(bars[k]["t"] for k in ks[1:])          # the farthest (first) step is the one dropped
    nearest = at(res, bars[ks[-1]]["t"])
    assert nearest["priority"] == G.PRIORITY_FIRST
    assert all(m["priority"] < G.PRIORITY_FIRST for m in res["marks"] if m is not nearest)


def test_d4_three_in_all_each_sides_nearest_first_the_farthest_dropped():
    S = C.build(Bars().flat(300, 100).done())
    k = S.n - 1

    def g(at, up, bot, top):
        x = G.Gap(at, up, bot, top, bot, top, bot if up else top, True, 6.0 if up else -6.0, 3.0, cls="power")
        return x

    sup_near, sup_far = g(k - 5, True, 95, 97), g(k - 30, True, 85, 88)
    res_near, res_far = g(k - 6, False, 103, 105), g(k - 40, False, 113, 115)
    picked = G.select(S, [sup_far, sup_near, res_far, res_near], k)
    assert len(picked) == G.CAP == 3
    assert picked[:2] == [sup_near, res_near]          # each side's nearest, nearest first
    assert picked[2] is sup_far                        # then the next nearest (12 away); res_far (13 away) is dropped


def test_d4_cap_a_hair_nearer_sliver_does_not_evict_a_big_event_gap():
    """Two candidates for the 3rd slot within 1 ATR of each other count as equally far: the weaker goes, not the one a
    few cents farther (live: NVDA as of 12/1 dropped its 125-141 power gap for a 2-point sliver 0.7 ATR nearer, and the
    support mark blinked off for one day)."""
    S = C.build(Bars().flat(300, 100).done())
    k = S.n - 1

    def g(at, up, bot, top):
        return G.Gap(at, up, bot, top, bot, top, bot if up else top, True, 6.0 if up else -6.0, 3.0, cls="power")

    sup_near, res_near = g(k - 5, True, 95, 97), g(k - 6, False, 103, 105)
    big_far = g(k - 30, True, 80, 88.5)                 # 11.5 below, 8.5 tall
    sliver = g(k - 10, False, 111, 111.3)               # 11.0 above, 0.3 tall: nearer by 0.5 ATR
    picked = G.select(S, [big_far, sup_near, sliver, res_near], k)
    assert picked[:2] == [sup_near, res_near] and picked[2] is big_far and sliver not in picked
    # a real difference in distance still decides by distance: move the big gap 2 ATR farther and it is the one dropped
    big_far2 = g(k - 30, True, 78, 86.5)                # 13.5 below
    picked = G.select(S, [big_far2, sup_near, sliver, res_near], k)
    assert picked[2] is sliver and big_far2 not in picked


def _sliver_against_big_gap(pc_b):
    """Power gap down A (zone 182-200), a rally to B's prior close `pc_b` under A, power gap down B, then a wick back up
    that leaves B a thin remainder (B's top 1.5 below pc_b) and closes back down."""
    b = Bars().flat(60, 200, half=2)
    a = b.add(180, 182, 178, 180, 3 * M)
    b.flat(8, 180, half=1.5).walk(6, pc_b, half=0.3)
    o = round(pc_b * 0.947, 2)
    k = b.add(o, o + 1, o - 2, o - 1, 3 * M)
    b.add(o - 1, pc_b - 1.5, o - 1.5, o - 0.5)
    b.flat(4, o - 0.5, half=2)
    return b.done(), a, k


def test_a_thin_event_gap_sliver_touching_a_big_gap_is_folded_into_it():
    """HONA as of 12/4: a 1.6-point remainder of the 10/29 power gap down sat 0.44 below the 26-point 8/6 power gap.
    Event gaps never share a label (R5), so the chart showed two stacked labels on what a trader reads as one hole.
    The sliver is folded into the big zone: one band, one label, the sliver named in the hover and detail."""
    bars, a, k = _sliver_against_big_gap(181.6)
    S, ctx, res = run(bars)
    ma, mk = at(res, bars[a]["t"]), at(res, bars[k]["t"])
    assert mk is None and ma is not None
    assert (ma["lo"], ma["hi"]) == (182.0, 200.0) and ma["label"] == "Power gap %s" % md(bars[a]["t"])
    assert ma["detail"]["joins"] == [{"date": bars[k]["t"], "lo": 180.1, "hi": 181.6}]
    assert "Touches the %s gap" % md(bars[k]["t"]) in ma["hover"]["text"]


def test_a_thin_gap_clear_of_the_big_gap_keeps_its_own_mark():
    bars, a, k = _sliver_against_big_gap(178.0)          # 4 below A: a separate hole (APP 11/23 vs 11/5 type)
    S, ctx, res = run(bars)
    ma, mk = at(res, bars[a]["t"]), at(res, bars[k]["t"])
    assert ma is not None and mk is not None
    assert (mk["lo"], mk["hi"]) == (176.5, 178.0) and ma["detail"]["joins"] == []


def test_two_per_side_unless_the_third_is_an_event_gap():
    b = Bars().flat(60, 200)
    for _ in range(4):                        # four ordinary (large) gaps down, 1.3x volume
        pc = b.last
        b.add(pc * 0.955, pc * 0.96, pc * 0.95, pc * 0.952, 1.3 * M)
        b.flat(5, b.last, half=0.3)
    res = run(b.done())[2]
    assert len([m for m in res["marks"] if m["role"] == "resistance"]) == 2


def test_adjacent_ordinary_gaps_share_one_label():
    b = Bars().flat(60, 100)
    g1 = b.add(98.5, 98.7, 98.0, 98.3)
    b.flat(2, 98.3, half=0.3)
    g2 = b.add(97.1, 97.3, 96.6, 96.9)
    b.flat(2, 96.9, half=0.3)
    bars = b.done()
    res = run(bars)[2]
    m1, m2 = at(res, bars[g1]["t"]), at(res, bars[g2]["t"])
    want = "Gaps %s + %s" % (md(bars[g1]["t"]), md(bars[g2]["t"]))
    assert m1["label"] == m2["label"] == want
    assert [m1["detail"]["show_label"], m2["detail"]["show_label"]] == [True, False]
    assert m2["detail"]["label_shared_with"] == m1["id"]


def test_an_event_gap_never_shares_its_label():
    b = Bars().flat(60, 100)
    g1 = b.add(95, 98.7, 94.8, 98.3, 3 * M)   # -5% open on 3x: a power gap
    b.flat(2, 98.3, half=0.3)
    g2 = b.add(97.1, 97.3, 96.6, 96.9)
    b.flat(2, 96.9, half=0.3)
    bars = b.done()
    res = run(bars)[2]
    assert at(res, bars[g1]["t"])["label"] == "Power gap %s" % md(bars[g1]["t"])
    assert at(res, bars[g2]["t"])["label"] == "Gap %s" % md(bars[g2]["t"])
    assert all(m["detail"]["show_label"] for m in res["marks"])


@pytest.mark.parametrize("close,drawn", [(102.0, True), (101.0, False)])
def test_an_old_common_gap_is_drawn_only_when_proven_by_a_close_back_outside(close, drawn):
    b = Bars().flat(60, 100)
    k = b.add(101.6, 102.2, 101.5, 101.9)     # a 1.5% common gap up, zone 100-101.5
    b.walk(12, 110).walk(8, 102)
    b.add(102, max(102, close) + 0.3, 100.5, close)   # the test: low 100.5 into the zone
    b.walk(6, 110)
    bars = b.done()
    m = at(run(bars)[2], bars[k]["t"])
    assert (m is not None) is drawn
    if drawn:
        assert (m["lo"], m["hi"]) == (100.0, 100.5)


# ---------------------------------------------------------------------------------------------------------- lookahead

def test_no_lookahead_a_gap_is_seen_until_the_bar_that_fills_it():
    b, k = gap_up_chart(tail=4)
    j = b.add(106, 106.5, 99.5, 101)          # fills it
    b.flat(3, 101)
    bars = b.done()
    for n in range(k + 1, len(bars) + 1):
        S, ctx, res = run(bars[:n])
        assert all(m["d0"] <= ctx.asof for m in res["marks"])
        assert (at(res, bars[k]["t"]) is not None) is (n <= j)


def test_no_lookahead_marks_on_a_prefix_ignore_what_comes_after():
    b, k = gap_up_chart(tail=4)
    base = b.done()
    alt = [dict(x) for x in base] + [{"t": "2030-01-02", "o": 50, "h": 51, "l": 49, "c": 50, "v": M}]
    for n in range(k + 1, len(base) + 1):
        assert run(base[:n])[2] == run(alt[:n])[2]


def test_composer_runs_the_area_and_the_payload_validates(monkeypatch):
    from api.services.chart_iq.v6 import compose
    monkeypatch.setitem(compose._MODULES, "gap", G)
    b, k = gap_up_chart()
    p = compose.analyze("TEST", bars=b.done())
    assert p["validated"] is True and K.validate(p) == []
    assert [m["id"] for m in p["areas"]["gap"]] == ["gap:" + b.done()[k]["t"]]
