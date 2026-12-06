"""Chart IQ v5 engine on synthetic charts (no bars.db): each layer's rule on a shape whose answer is known, both sides of
the rule where it has a threshold, and a no-lookahead property (what was knowable at bar m does not change when later
bars arrive)."""
import datetime as dt

from api.services.chart_iq.v5 import cycle, gaps, levels, read, series, structure, swings
from api.services.chart_iq.v5.eval import labels


def path(*legs, start=50.0, vol=1_000_000, band=0.006):
    """legs: (sessions, target_close). Linear closes, open = prior close, high/low = close +/- band (and the open)."""
    closes = [start]
    for n, tgt in legs:
        c0 = closes[-1]
        closes += [c0 + (tgt - c0) * (i + 1) / n for i in range(n)]
    d0 = dt.date(2022, 1, 3)
    bars, day = [], d0
    for k, c in enumerate(closes):
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        o = closes[k - 1] if k else c
        bars.append({"t": day.isoformat(), "o": o, "h": max(o, c) * (1 + band), "l": min(o, c) * (1 - band), "c": c, "v": vol})
        day += dt.timedelta(days=1)
    return bars


def S_of(bars):
    return series.build(series.clean(bars))


# ---------- swings ----------
def test_zigzag_finds_the_v_bottom_and_confirms_it_later():
    S = S_of(path((80, 50), (40, 30), (40, 45)))
    lows = [p for p in swings.zigzag(S, 3.0) if p.kind == "L"]
    k_bottom = min(range(S.n), key=lambda j: S.l[j])
    assert any(p.k == k_bottom for p in lows)
    assert all(p.confirmed > p.k for p in lows)


def test_no_lookahead_in_swings_gaps_and_cycle():
    bars = path((60, 80), (30, 70), (20, 85), (15, 78), (25, 95), (20, 82), (30, 100))
    bars[150]["o"] = bars[149]["c"] * 1.06                     # a gap up mid-chart
    bars[150]["l"] = bars[149]["c"] * 1.03
    bars[150]["h"] = max(bars[150]["h"], bars[150]["o"] * 1.01)
    full = S_of(bars)
    for m in (120, 160, 190):
        part = S_of(bars[:m])
        pf = [p for p in swings.zigzag(full, 1.5) if p.confirmed < m]
        pp = swings.zigzag(part, 1.5)
        assert pf == pp, m
        assert [(e.k, e.state) for e in cycle.events(part)] == [(e.k, e.state) for e in cycle.events(full) if e.k < m]
        gf = [(g.k, g.up, round(g.orig_bot, 6)) for g in gaps.find(full) if g.k < m]
        assert gf == [(g.k, g.up, round(g.orig_bot, 6)) for g in gaps.find(part)]


# ---------- gaps ----------
def _gap_chart(up=True):
    bars = path((60, 60), (10, 60))
    k = len(bars) - 1
    pc = bars[k]["c"]
    o = pc * (1.08 if up else 0.92)
    bars.append({"t": "2022-12-01", "o": o, "h": o * 1.01, "l": o * 0.995, "c": o * 1.005, "v": 3_000_000})
    if not up:
        bars[-1].update(h=o * 1.005, l=o * 0.99, c=o * 0.995)
    return bars, pc


def test_gap_up_zone_is_prior_close_to_gap_day_low_and_shrinks_then_fills():
    bars, pc = _gap_chart(True)
    g = [x for x in gaps.find(S_of(bars)) if x.up][-1]
    assert abs(g.bot - pc) < 1e-9 and abs(g.top - bars[-1]["l"]) < 1e-9 and g.state == "untested"
    mid = (g.bot + g.top) / 2
    bars.append({"t": "2022-12-02", "o": g.top * 1.01, "h": g.top * 1.02, "l": mid, "c": g.top * 1.01, "v": 1e6})
    g = [x for x in gaps.find(S_of(bars)) if x.up][-1]
    assert g.state == "tested" and abs(g.top - mid) < 1e-9 and g.open
    bars.append({"t": "2022-12-05", "o": mid, "h": mid, "l": pc * 0.97, "c": pc * 0.98, "v": 1e6})   # closes through
    g = [x for x in gaps.find(S_of(bars)) if x.up][-1]
    assert g.state == "filled" and not g.open


def test_a_wick_through_the_far_edge_without_a_close_does_not_fill():
    bars, pc = _gap_chart(True)
    top = bars[-1]["l"]
    bars.append({"t": "2022-12-02", "o": top, "h": top, "l": pc * 0.98, "c": pc * 1.001, "v": 1e6})
    g = [x for x in gaps.find(S_of(bars)) if x.up][-1]
    assert g.state != "filled" or g.top - g.bot <= 1e-9 * g.orig_top


def test_gap_down_is_mirrored_and_is_resistance_above_price():
    bars, pc = _gap_chart(False)
    g = [x for x in gaps.find(S_of(bars)) if not x.up][-1]
    assert abs(g.top - pc) < 1e-9 and abs(g.bot - bars[-1]["h"]) < 1e-9
    assert gaps.role(g, bars[-1]["c"]) == "resistance"


def test_power_gap_class_needs_size_and_volume():
    bars, _ = _gap_chart(True)
    assert [x for x in gaps.find(S_of(bars)) if x.up][-1].cls == "power"      # 8% on 3x
    bars[-1]["v"] = 1_200_000
    assert [x for x in gaps.find(S_of(bars)) if x.up][-1].cls != "power"


# ---------- structure ----------
def _types(bars):
    S = S_of(bars)
    return S, structure.find(S)


def test_flat_base_after_an_advance():
    S, bs = _types(path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78)))
    cur = [b for b in bs if b.kend == S.n - 1]
    assert cur and cur[-1].type == "Flat base" and cur[-1].status == "forming"
    assert cur[-1].depth <= 0.15 and abs(cur[-1].pivot - max(S.h[cur[-1].k0:])) < 1e-6


def test_no_base_without_a_prior_advance_unless_it_is_a_tight_range():
    S, bs = _types(path((60, 50.5), (6, 44), (6, 50), (6, 43), (6, 50), (6, 44), (6, 49)))   # flat, then a 14% range
    assert not any(b.type == "Flat base" for b in bs)


def test_cup_with_handle_pivot_is_the_handle_high():
    S, bs = _types(path((60, 100), (30, 75), (30, 98), (5, 93), (5, 96)))
    b = [b for b in bs if b.kend == S.n - 1][-1]
    assert b.type == "Cup with handle", [x.type for x in bs]
    assert b.pivot < b.left_high and b.handle is not None


def test_a_breakout_on_volume_is_actionable():
    base = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    pivot = max(b["h"] for b in base[61:])
    up = base + path((1, pivot * 1.02), start=base[-1]["c"])[1:]
    for b in up[-1:]:
        b["t"] = "2023-01-02"
        b["v"] = 3_000_000
    S, bs = _types(up)
    b = [x for x in bs if x.breakout_k is not None][-1]
    assert b.status == "actionable" and b.breakout_vol >= 1.4


def _broke_out_then(drop):
    """A 14%-deep flat base (low far under pivot - 8%), a breakout, then a slide to pivot x (1 - drop)."""
    base = path((60, 80), (6, 69), (6, 79), (6, 69), (6, 79), (6, 70), (6, 78))
    piv = [x for x in _types(base)[1] if x.kend == len(base) - 1][-1].pivot     # the engine's own pivot
    more = path((1, piv * 1.02), (6, piv * (1 - drop)), start=base[-1]["c"])[1:]
    d = dt.date(2023, 1, 2)
    for b in more:
        b["t"] = d.isoformat()
        d += dt.timedelta(days=1 if d.weekday() < 4 else 3)
    S, bs = _types(base + more)
    bo = [x for x in bs if x.breakout_k is not None]
    assert bo and abs(bo[-1].pivot - piv) < 1e-9
    assert bo[-1].low < piv * 0.88                     # the base low is under even a 12% cut: only the cut decides it
    return bo[-1]


def test_a_breakout_that_falls_8_percent_under_its_pivot_failed():
    assert _broke_out_then(0.10).status == "failed"


def test_a_breakout_that_pulls_back_5_percent_is_a_retest_not_a_failure():
    assert _broke_out_then(0.05).status == "retest"


# ---------- cycle ----------
def test_wedge_drop_after_an_uptrend_and_downtrend_state():
    S = S_of(path((120, 100), (25, 70)))
    ev = cycle.events(S)
    assert any(e.state == "Wedge drop" for e in ev)
    assert cycle.current(S, ev)[0] in ("Downtrend (no long)", "Reversal extension")


def test_exhaustion_extension_needs_the_stretch():
    calm = S_of(path((150, 100)))
    assert not any(e.state == "Exhaustion extension" for e in cycle.events(calm))
    hot = S_of(path((140, 100), (8, 135)))
    assert any(e.state == "Exhaustion extension" for e in cycle.events(hot))


# ---------- levels ----------
def test_support_is_under_price_and_resistance_over_it():
    S = S_of(path((60, 80), (15, 70), (15, 82), (15, 71), (15, 84), (15, 74)))
    piv = swings.all_scales(S)
    lv = levels.find(S, piv, structure.find(S, piv), gaps.find(S))
    assert lv
    for x in lv:
        assert (x.hi < S.c[-1]) if x.role == "support" else (x.lo > S.c[-1])
    assert sum(1 for x in lv if x.role == "support") <= levels.MAX_PER_SIDE


def test_select_puts_each_candidate_on_its_own_side_once():
    S = S_of(path((60, 80), (15, 70), (15, 82), (15, 71), (15, 84), (15, 74)))
    px, a = S.c[-1], S.atr[-1]
    mk = lambda p, sc: levels.Level(p, "level", p, p, "swing", score=sc, touches=2)
    cands = [mk(px + 3 * a, 9.0), mk(px + 6 * a, 8.0), mk(px - 3 * a, 2.0), mk(px - 6 * a, 1.0)]   # strongest are ABOVE
    out = levels.select(S, cands)
    assert len(out) == len({id(x) for x in out}) == 4
    assert sorted(x.price for x in out if x.role == "support") == [px - 6 * a, px - 3 * a]
    assert sorted(x.price for x in out if x.role == "resistance") == [px + 3 * a, px + 6 * a]


# ---------- read ----------
def test_read_is_complete_bounded_and_its_label_validates():
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    r = read.analyze_bars(bars, "TEST")
    assert r["thesis"].startswith("TEST is in a") and "Cycle:" in r["thesis"]
    kinds = [o["kind"] for o in r["clean"]]
    assert set(kinds) <= {"base", "hline", "zone", "trendline", "candle"}
    o = r["read"]["opts"]                       # bounded by the budgets: current + last base + flags; marks + pivots + a flat-top breakout
    assert kinds.count("base") <= 2 + o["flags"] and kinds.count("candle") <= o["marks"] + o["pivots"] + 1
    assert labels.validate(r["label"], {b["t"] for b in bars}) == []
    g = r["read"]["grade"]
    assert g["letter"] is None and g["checks"] == "%d of %d" % (sum(f["ok"] for f in g["factors"]), len(g["factors"]))


def test_current_base_indexes_the_bases_the_read_carries():
    """An old base (>260 sessions back) is dropped from read["bases"]; current_base must still point at the current one."""
    old = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    bars = old + path((200, 95), (60, 120), (6, 112), (6, 119), (6, 111), (6, 119), (6, 113), (6, 118), start=old[-1]["c"])[1:]
    d = dt.date(2022, 1, 3)
    for b in bars:
        while d.weekday() >= 5:
            d += dt.timedelta(days=1)
        b["t"] = d.isoformat()
        d += dt.timedelta(days=1)
    r = read.analyze_bars(bars, "T")["read"]
    S = S_of(bars)
    assert any(b.kend < S.n - 1 - 260 for b in structure.find(S)), "fixture must contain a base the read drops"
    cb = r["current_base"]
    assert cb is not None and r["bases"][cb]["kend"] == S.n - 1


def test_low_evidence_setups_stay_in_the_read_but_are_never_marked(monkeypatch):
    """Inside day / Gap up / light-volume breakout / tight closes are listed in the read, never drawn; at most 2 marks by default."""
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    k = len(bars) - 1
    names = ["Inside day", "Gap up", "Breakout (light volume)", "Tight closes", "HVC", "Oops reversal", "Pocket pivot"]
    fake = [read.ST.Setup(k - i, nm, "test", "20 EMA", 70.0) for i, nm in enumerate(names)]
    monkeypatch.setattr(read.ST, "find", lambda *a, **kw: list(fake))
    r = read.analyze_bars(bars, "T", opts={"pivots": 0, "marks": 2})   # the ranked budget alone (pivots have their own)
    drawn = [o["ptype"] for o in r["clean"] if o["kind"] == "candle"]
    listed = {x["name"] for x in r["read"]["setups"]}
    assert read.NOT_DRAWN <= listed, "the hidden setups must still be in the read"
    assert not set(drawn) & read.NOT_DRAWN, drawn
    assert 1 <= len(drawn) <= 2, drawn


def test_an_inside_day_outranks_a_pocket_pivot_for_a_mark(monkeypatch):
    """The team ledger: inside days carry the team's calls, pocket pivots do not; with 2 marks the inside day keeps its slot."""
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    k = len(bars) - 1
    fake = [read.ST.Setup(k, nm, "test", "20 EMA", 70.0) for nm in ("Pocket pivot", "MA remount", "Launch pad", "Inside day")]
    monkeypatch.setattr(read.ST, "find", lambda *a, **kw: list(fake))
    r = read.analyze_bars(bars, "T", opts={"marks": 2, "pivots": 0})   # the fixture's own Wedge pop (a cycle event) outranks both
    drawn = [o["ptype"] for o in r["clean"] if o["kind"] == "candle"]
    assert "Inside day" in drawn and not {"Pocket pivot", "MA remount", "Launch pad"} & set(drawn), drawn


def test_no_buy_zone_is_drawn_in_a_downtrend():
    """The read says no longs in a downtrend, so the current base gets no buy point and no buy zone."""
    r = read.analyze_bars(path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (4, 75)), "T")
    assert r["read"]["downtrend"] and r["read"]["current_base"] is not None, "fixture must be a downtrend with a current base"
    cur = [o for o in r["clean"] if o["kind"] == "base" and o["state"] == "forming"]
    assert cur and all(o["buy_zone"] is None and o["buy_point"] is None for o in cur)
    up = read.analyze_bars(path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78)), "T")   # control: uptrend keeps it
    assert not up["read"]["downtrend"] and any(o["kind"] == "base" and o["buy_zone"] for o in up["clean"])


def test_knobs_change_the_read():
    bars = path((60, 80), (15, 70), (15, 82), (15, 71), (15, 84), (15, 74), (15, 86), (15, 77))
    one = read.analyze_bars(bars, "T", opts={"levels_per_side": 1})
    four = read.analyze_bars(bars, "T", opts={"levels_per_side": 4})
    n = lambda r: sum(1 for o in r["clean"] if o["kind"] in ("hline", "zone"))
    assert n(one) <= n(four)


def test_too_few_bars_is_an_error_not_a_crash():
    assert "error" in read.analyze_bars(path((20, 60)), "T")


def test_a_forming_base_far_under_its_pivot_is_not_the_current_base():
    """A buy point far over price is not actionable: in a downtrend the base must be within 8% of its pivot (15% otherwise);
    the base stays in the read and is not drawn."""
    near = read.analyze_bars(path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (4, 75)), "T")
    far = read.analyze_bars(path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (4, 72)), "T")
    assert near["read"]["downtrend"] and far["read"]["downtrend"]
    assert near["read"]["current_base"] is not None
    assert far["read"]["current_base"] is None and far["read"]["bases"], "the base is still in the read"
    assert not [o for o in far["clean"] if o["kind"] == "base" and o["end"] == far["read"]["asof"]], "and not drawn"


def test_a_one_touch_swing_pivot_is_never_a_drawn_level():
    S = S_of(path((60, 80), (15, 70), (15, 82), (15, 71), (15, 84), (15, 74)))
    a, px = S.atr[S.n - 1], S.c[S.n - 1]
    one = levels.Level(px - 3 * a, "level", px - 3 * a, px - 3 * a, "swing", score=9, touches=1)
    two = levels.Level(px - 6 * a, "level", px - 6 * a, px - 6 * a, "swing", score=1, touches=2)
    out = levels.select(S, [one, two])
    assert two in out and one not in out


def test_a_launch_pad_is_marked_on_its_first_day_only():
    from api.services.chart_iq.v5 import setups
    bars = path((80, 50), (50, 75), (40, 76), start=50)
    S = S_of(bars)
    days = [k for k in range(S.n) if setups._pad(S, k)]
    assert len(days) >= 3, "fixture must hold a pad for several days"
    marked = [x.k for x in setups.find(S, [], [], [], []) if x.name == "Launch pad"]
    assert marked and all(not setups._pad(S, k - 1) for k in marked) and len(marked) < len(days)


def test_a_base_whose_pivot_was_tested_three_times_is_named_flat_top():
    from api.services.chart_iq.v5 import structure
    b = structure.Base(0, 30, 80, 72, 10, 80, 0, "Flag at highs", 0.8, 0.1, 30, 0.3)
    assert "flat top" not in read._ptype_base(b)
    b.factors["flat_top"] = 3
    assert read._ptype_base(b) == "Flag at highs · flat top (3 tests)"


def test_the_current_base_does_not_flicker_on_one_close():
    """The actionable test uses the best close of the last 5 sessions: one close past the line does not drop the base."""
    r = read.analyze_bars(path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (4, 75), (2, 73)), "T")["read"]
    cb = r["current_base"]
    assert r["downtrend"] and 1 - r["close"] / max(b["pivot"] for b in r["bases"]) > read.CUR_MAX_UNDER_DOWNTREND, "fixture"
    assert cb is not None


def test_a_flat_top_needs_three_spaced_tests_of_the_pivot():
    """The same flat base, once with its rallies reaching the pivot (3 tests) and once stopping 2% short of it (no flat top)."""
    from api.services.chart_iq.v5 import structure

    def flat_base(top):
        S = S_of(path((60, 80), (6, 74), (6, top), (6, 74), (6, top), (6, 74), (4, top - 2)))
        return next(b for b in structure.find(S) if b.type == "Flat base" and b.kend == S.n - 1)
    assert flat_base(80).factors["flat_top"] >= 3
    assert flat_base(78.4).factors["flat_top"] < 3


def test_a_failed_prior_base_is_not_drawn(monkeypatch):
    """The prior base is context only when it did not fail; a failed one stays in the read and off the chart."""
    from api.services.chart_iq.v5 import structure
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    real = structure.find

    def with_status(status):
        def find(S, piv=None):
            b = structure.Base(10, 40, 60, 55, 20, 60, 10, "Flat base", 0.8, 0.08, 31, 0.3, breakout_k=41)
            out = real(S, piv)
            b.status = status
            return [b] + out
        return find
    drawn = lambda: [o for o in read.analyze_bars(bars, "T")["clean"] if o["kind"] == "base" and o["start"] == bars[10]["t"]]
    monkeypatch.setattr(read.SR, "find", with_status("worked"))
    assert drawn(), "control: a prior base that worked is drawn"
    monkeypatch.setattr(read.SR, "find", with_status("failed"))
    assert not drawn()


def test_a_cup_starts_at_its_peak_not_a_lower_left_lip():
    """A lower swing high on the way down makes the cup look shallower and fit better; the cup still starts at the peak
    (IBD convention; Deepvue agrees: RKLB 2026-01 pivot at the October high, not the later, lower lip)."""
    from api.services.chart_iq.v5 import structure
    peak = structure.Base(10, 70, 80.0, 50.0, 40, 80.0, 10, "Cup", 0.40, 0.375, 61, 0.4)
    lower = structure.Base(20, 70, 76.0, 50.0, 40, 76.0, 20, "Cup", 0.60, 0.34, 51, 0.4)
    other = structure.Base(80, 100, 90.0, 82.0, 90, 90.0, 80, "Flat base", 0.5, 0.09, 21, 0.3)
    kept = structure._true_left_lip([peak, lower, other])
    assert peak in kept and lower not in kept
    assert other in kept, "a base with a different low is untouched"
    lone = structure.Base(20, 70, 76.0, 45.0, 45, 76.0, 20, "Cup", 0.60, 0.40, 51, 0.4)
    assert lone in structure._true_left_lip([peak, lone]), "a cup with its own low keeps its own lip"
    # end to end: the lower lip would win the overlap on fit; with the rule the drawn cup starts at the peak
    assert [b.k0 for b in structure._suppress(structure._true_left_lip([peak, lower]), 200)] == [10]
    assert [b.k0 for b in structure._suppress([peak, lower], 200)] == [20], "control: without the rule the lower lip wins"


def test_a_lone_bad_print_wick_is_clipped_to_its_neighbours():
    """NVDA 2024-06-10 (split day) carries a high of 195.95 on a 120-122 candle; that print must not reach the read."""
    from api.services.chart_iq.v5 import series
    bar = lambda t, o, h, l, c: {"t": t, "o": o, "h": h, "l": l, "c": c, "v": 1}
    out = series.clean([bar("a", 118, 121, 117, 120), bar("b", 120.37, 195.95, 117.01, 121.79), bar("c", 121, 123, 119, 122)])
    assert out[1]["h"] == 123 and out[1]["l"] == 117.01
    low = series.clean([bar("a", 50, 51, 49, 50), bar("b", 50, 51, 20, 50.5), bar("c", 50, 52, 49.5, 51)])
    assert low[1]["l"] == 49
    real = series.clean([bar("a", 100, 102, 99, 101), bar("b", 101, 130, 100, 128), bar("c", 128, 131, 125, 130)])
    assert real[1]["h"] == 130, "control: a big move whose body follows the wick is real and untouched"
    squeeze = series.clean([bar("a", 14, 14.1, 13.5, 14), bar("b", 16.7, 25.85, 16.24, 20.08), bar("c", 19, 19, 17, 18)])
    assert squeeze[1]["h"] == 25.85, "an event day (DJT 2023-07-21: body +43%) keeps its wick"


def test_v5_sends_the_cycle_and_the_trigger_stop_to_the_chart():
    """The cycle of price action and the setting-up trigger / stop are DRAWN (v4 shape), not only named in the text."""
    from api.services.chart_iq import pipeline as P
    ev = [{"d": "2024-01-02", "state": "EMA crossback"}, {"d": "2024-02-01", "state": "Wedge drop"},
          {"d": "2024-02-05", "state": "Reversal extension"}, {"d": "2024-02-09", "state": "Reversal extension"},
          {"d": "2024-02-20", "state": "Wedge pop"}] + [{"d": "2024-03-%02d" % i, "state": s} for i, s in
                                                         enumerate(["EMA crossback", "Wedge drop", "Wedge pop", "EMA crossback", "Wedge drop", "Wedge pop", "Wedge pop"], 1)]
    cyc = P._v5_cycle({"cycle": {"events": ev}}, "2024-01-15")
    assert all(c["d"] >= "2024-01-15" for c in cyc), "only the chart window"
    assert all(a["stage"] != b["stage"] for a, b in zip(cyc, cyc[1:])), "a repeat of the same state is not a new leg"
    assert len(cyc) == P.CYCLE_LEGS and cyc[-1]["d"] == "2024-03-06"
    assert [c["bear"] for c in cyc if c["stage"] == "Wedge drop"] == [True, True] and not cyc[-1]["bear"]
    w = P._v5_watches({"watch": [{"kind": "pivot", "price": 50.0}, {"kind": "inside day", "price": 51.234, "stop": 49.5},
                                 {"kind": "UnR", "price": 48.0}]})
    assert w == [{"kind": "inside day", "trigger": 51.23, "stop": 49.5}, {"kind": "UnR", "trigger": 48.0, "stop": None}]


def test_v5_payload_carries_cycle_markers(monkeypatch):
    """End to end through pipeline.analyze_v5: a real read's cycle reaches the payload the overlay draws."""
    from api.services.chart_iq import pipeline as P
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78), (20, 70), (20, 90))
    monkeypatch.setattr(P, "_daily", lambda t, a, n=520: [dict(b, v=b.get("v", 1000)) for b in bars])
    monkeypatch.setattr(P, "latest_day", lambda: bars[-1]["t"])
    r = P.analyze_v5("T", bars[-1]["t"])
    assert "error" not in r, r
    want = [e for e in r["read"]["cycle"]["events"] if e["d"] >= r["window"][0]]
    assert want, "control: the fixture has cycle events in the window"
    assert r["cycle"] and {c["stage"] for c in r["cycle"]} <= {e["state"] for e in want}


def test_a_pocket_pivot_inside_a_base_is_a_mid_range_pivot():
    """Pocket-pivot volume between a base's low and its pivot is the team's early entry: named Mid-range pivot, anchored to the
    base. The same day outside any base stays a Pocket pivot."""
    from api.services.chart_iq.v5 import series, setups, structure
    bars = path((80, 60), (20, 80), (20, 74), (6, 77), start=40.0)
    for b in bars[-12:-1]:
        b["v"] = 500_000 if b["c"] < b["o"] else 400_000
    bars[-1]["v"] = 2_000_000
    S = series.build(series.clean(bars))
    k = S.n - 1
    assert S.c[k] > S.c[k - 1], "fixture: the last bar is an up day"
    base = structure.Base(k - 20, k, 80.0, 73.0, k - 8, 80.0, k - 20, "Flat base", 0.8, 0.09, 21, 0.4)
    names = lambda bs: [x.name for x in setups.find(S, bs, [], [], [], look=3) if x.k == k]
    assert "Mid-range pivot" in names([base])
    assert "Pocket pivot" in names([]) and "Mid-range pivot" not in names([]), "control: no base, a plain pocket pivot"


def test_pocket_and_mid_range_pivots_have_their_own_mark_budget(monkeypatch):
    """The ranked marks stay at `marks`; pocket / mid-range pivots of the last `pivot_look` sessions draw on top, up to `pivots`,
    newest first. Older than the window, they stay in the read only."""
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    k = len(bars) - 1
    fake = [read.ST.Setup(k - i, "Pocket pivot" if j % 2 else "Mid-range pivot", "test", "20 EMA", 70.0)
            for j, i in enumerate((1, 3, 5, 7, 9))]
    fake.append(read.ST.Setup(k - 45, "Pocket pivot", "old", "20 EMA", 70.0))
    monkeypatch.setattr(read.ST, "find", lambda *a, **kw: list(fake))
    # recent=0: the ranked marks look at today only, so every pivot below comes from the pivot budget
    marks = lambda opts: [o for o in read.analyze_bars(bars, "T", opts=dict(opts, recent=0))["clean"]
                          if o["kind"] == "candle" and "pivot" in o["ptype"].lower()]
    six = marks({"pivots": 6, "pivot_look": 40})
    assert len(six) == 5 and bars[k - 45]["t"] not in {o["pts"][0]["d"] for o in six}, "all 5 in the window, not the old one"
    assert {o["ptype"] for o in six} == {"Pocket pivot", "Mid-range pivot"}
    two = marks({"pivots": 2})
    assert [o["pts"][0]["d"] for o in two] == [bars[k - 1]["t"], bars[k - 3]["t"]], "newest first"
    assert marks({"pivots": 0}) == [], "control: no budget, pivots are not ranked high enough for the 2 marks"


def test_a_rising_support_line_is_drawn_under_higher_swing_lows():
    """Two higher swing lows, no close under the line since, price near it: an uptrend support line. Broken: not drawn."""
    from api.services.chart_iq.v5 import series, swings
    bars = path((40, 70), (10, 62), (15, 80), (10, 72), (15, 88), (6, 84), start=50.0)
    S = series.build(series.clean(bars))
    piv = swings.all_scales(S)
    o = {"sl_near_atr": 50.0}
    ln = read._support_line(S, piv, 1.5, "Uptrend line (support)", o["sl_near_atr"])
    assert ln and ln["p2"] > ln["p1"], "control: higher lows give a rising line"
    broken = path((40, 70), (10, 62), (15, 80), (10, 72), (15, 88), (12, 60), start=50.0)
    S2 = series.build(series.clean(broken))
    assert read._support_line(S2, swings.all_scales(S2), 1.5, "x", 50.0) is None, "a close under the line ends it"
    assert read._support_line(S, piv, 1.5, "x", 0.01) is None, "a line far under price is not drawn"
    lower = path((40, 70), (10, 62), (15, 80), (10, 57), (15, 75), (6, 73), start=50.0)
    S3 = series.build(series.clean(lower))
    ls = [p for p in swings.all_scales(S3)[1.5] if p.kind == "L"]
    assert len(ls) >= 2 and ls[-1].p < ls[-2].p, "fixture: the last swing low is LOWER"
    assert read._support_line(S3, swings.all_scales(S3), 1.5, "x", 50.0) is None, "lower lows are not an uptrend line"


def test_more_trendlines_and_earlier_flags_are_drawn_by_default():
    bars = path((40, 70), (10, 62), (15, 80), (10, 72), (15, 88), (6, 84), start=50.0)
    tls = lambda opts: [o["ptype"] for o in read.analyze_bars(bars, "T", opts=opts)["clean"] if o["kind"] == "trendline"]
    assert "Uptrend line (support)" in tls({}) or "Major uptrend line (support)" in tls({}), tls({})
    assert len(tls({"trendlines": 1})) <= 1, "control: the old single-line budget"


def test_earlier_flags_in_view_are_drawn_and_failed_ones_are_not(monkeypatch):
    """The flags of the run: each earlier flag that did not fail is drawn (up to `flags`), on top of the current + last base."""
    from api.services.chart_iq.v5 import structure
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    real = structure.find

    def find(S, piv=None):
        out = real(S, piv)
        extra = []
        for k0, st in ((5, "worked"), (15, "failed"), (25, "worked"), (35, "worked")):
            b = structure.Base(k0, k0 + 6, 60, 57, k0 + 3, 60, k0, "Flag at highs", 0.8, 0.05, 7, 0.3, breakout_k=k0 + 7)
            b.status = st
            extra.append(b)
        return extra + out
    monkeypatch.setattr(read.SR, "find", find)
    starts = lambda opts: {o["start"] for o in read.analyze_bars(bars, "T", opts=opts)["clean"] if o["kind"] == "base"}
    got = starts({"flags": 4})
    assert {bars[5]["t"], bars[25]["t"]} <= got and bars[15]["t"] not in got, "worked flags drawn, the failed one not"
    assert bars[5]["t"] not in starts({"flags": 0}), "control: without the budget only the current + last base"


def _flat(n=40, p=80.0):
    return [{"t": (dt.date(2022, 1, 3) + dt.timedelta(days=i + 2 * (i // 5))).isoformat(), "o": p, "h": p * 1.006, "l": p * 0.994,
             "c": p, "v": 1_000_000} for i in range(n)]


def _day(prev, **kw):
    d = dt.date.fromisoformat(prev["t"]) + dt.timedelta(days=1)
    while d.weekday() >= 5:
        d += dt.timedelta(days=1)
    return dict({"t": d.isoformat(), "v": 1_000_000}, **kw)


def test_an_undercut_and_rally_over_two_sessions_is_an_unr():
    """TSLA 2024-11-04/05: a bar undercuts the 20 EMA after closes over it and closes under it; the next closes back over the
    EMA and the prior high. One bar alone never shows it. Control: today's close under the prior high is no UnR."""
    from api.services.chart_iq.v5 import setups
    bars = _flat(60, 80.0)
    for i in range(8):
        bars.append(_day(bars[-1], o=80 + i * 0.5, h=80.6 + i * 0.5, l=79.8 + i * 0.5, c=80.5 + i * 0.5))
    bars.append(_day(bars[-1], o=84.0, h=84.3, l=79.0, c=80.4))
    good = bars + [_day(bars[-1], o=80.6, h=85.2, l=80.2, c=85.0)]
    S = S_of(good)
    k = S.n - 1
    assert S.c[k - 1] < S.e20[k - 1] < S.c[k], "fixture: undercut bar closed under the 20 EMA, today over it"
    names = lambda S: [x.name for x in setups.find(S, [], [], [], [], look=3) if x.k == S.n - 1]
    assert "UnR at 20EMA" in names(S), names(S)
    weak = bars + [_day(bars[-1], o=80.6, h=84.1, l=80.2, c=83.9)]       # back over the EMA, NOT over the prior high
    assert not any(n.startswith("UnR") for n in names(S_of(weak))), names(S_of(weak))


def test_an_undercut_of_the_prior_low_at_an_anchor_is_an_unr(monkeypatch):
    """DKNG 2024-08-27: undercut yesterday's low at the 10 EMA and closed back over it in the upper half."""
    from api.services.chart_iq.v5 import setups
    bars = _flat(60, 80.0)
    bars.append(_day(bars[-1], o=80.0, h=80.3, l=79.6, c=80.0))
    bars.append(_day(bars[-1], o=79.9, h=80.4, l=79.3, c=80.3))
    S = S_of(bars)
    got = [x for x in setups.find(S, [], [], [], [], look=2) if x.k == S.n - 1 and x.name.startswith("UnR")]
    assert got and "prior low" in got[0].why, got
    monkeypatch.setattr(setups, "PRIOR_LOW_UNR", False)
    assert not [x for x in setups.find(S, [], [], [], [], look=2) if x.k == S.n - 1 and x.name.startswith("UnR")], "control: switch off"


def test_a_volume_gap_that_fades_is_marked_and_a_strong_one_is_a_gap_up():
    from api.services.chart_iq.v5 import setups
    base = _flat(60, 80.0)
    faded = base + [_day(base[-1], o=84.0, h=84.5, l=80.4, c=81.0, v=3_000_000)]
    strong = base + [_day(base[-1], o=84.0, h=86.0, l=83.8, c=85.8, v=3_000_000)]
    nm = lambda b: [x.name for x in setups.find(S_of(b), [], [], [], [], look=1) if x.k == len(b) - 1]
    assert "Gap up · faded" in nm(faded) and "Gap up" not in nm(faded), nm(faded)
    assert "Gap up" in nm(strong) and "Gap up · faded" not in nm(strong), nm(strong)
    quiet = base + [_day(base[-1], o=84.0, h=84.5, l=80.4, c=81.0, v=1_000_000)]
    assert "Gap up · faded" not in nm(quiet), "control: no volume, no mark"


def test_a_flat_top_is_found_and_its_breakout_is_dated():
    """Three highs at one price over 8+ sessions, never closed through: the flat-top line. Descending highs are not one."""
    bars = path((30, 100), (6, 94), (6, 100), (6, 95), (6, 100), (4, 97), start=70.0)
    S = S_of(bars)
    ft = read._flat_top(S)
    assert ft and len(ft["tests"]) >= 3 and ft["broke"] is None and abs(ft["top"] - 100 * 1.006) < 0.2, ft
    up = bars + [_day(bars[-1], o=97.0, h=102.5, l=96.9, c=102.0)]
    ft2 = read._flat_top(S_of(up))
    assert ft2 and ft2["broke"] == len(up) - 1, ft2
    drawn = [o["ptype"] for o in read.analyze_bars(up, "T")["clean"]]
    marks = [o for o in read.analyze_bars(up, "T")["clean"] if o["kind"] == "candle" and o["ptype"].startswith("Breakout")]
    assert any(p.startswith("Flat-top breakout") for p in drawn) and any(o["pts"][0]["d"] == up[-1]["t"] for o in marks), drawn
    lower = path((30, 100), (6, 94), (6, 97), (6, 91), (6, 94), (4, 92), start=70.0)
    assert read._flat_top(S_of(lower)) is None, "control: falling highs"


def test_volume_gaps_draw_their_open_and_low_lines():
    base = _flat(80, 80.0)
    gap = base + [_day(base[-1], o=84.0, h=86.0, l=83.5, c=85.8, v=3_000_000)]
    gap += [_day(gap[-1], o=85.8, h=86.2, l=85.4, c=85.9) for _ in range(1)]
    lines = lambda b: {o["ptype"].split(" · ")[-1]: o["price"] for o in read.analyze_bars(b, "T")["clean"] if o["ptype"].startswith("Volume gap")}
    got = lines(gap)
    assert got.get("open") == 84.0 and got.get("low") == 83.5, got
    quiet = base + [_day(base[-1], o=84.0, h=86.0, l=83.5, c=85.8, v=1_000_000)]
    assert lines(quiet) == {}, "control: a gap without volume draws nothing"
    assert lines(gap) and not [o for o in read.analyze_bars(gap, "T", opts={"er_gaps": False})["clean"] if o["ptype"].startswith("Volume gap")]


def test_the_plan_sizes_by_the_uct_formula_and_caps_a_wide_stop():
    """position % = account risk % / stop %; a right side wider than 8% is capped and flagged; a setup that fired today is the
    entry at the close on its own stop, ahead of a far pivot."""
    from api.services.chart_iq.v5 import plan as PL, levels as LVm, setups as STm
    bars = path((120, 60), (30, 100), (10, 92), start=40.0)
    S = S_of(bars)
    k = S.n - 1
    watch = [{"kind": "pivot", "price": 100.0, "text": "buy over the 100.00 pivot on volume"}]
    p = PL.build(S, None, watch, [], False, risk_pct=1.0)
    assert p["entry"] == 100.0 and p["trigger"] == "pivot"
    assert abs(p["position_pct"] - min(PL.MAX_POSITION, 1.0 / (p["stop_pct"] / 100))) < 0.11, p
    wide = PL.build(S, None, [{"kind": "pivot", "price": 140.0, "text": "x"}], [], False)
    assert wide["stop"] == round(140.0 * (1 - PL.MAX_STOP), 4) and any("capped" in f for f in wide["flags"]), wide
    res = [LVm.Level(115.0, "level", 115.0, 115.0, "swing", role="resistance")]
    assert PL.build(S, None, watch, res, False)["target"] == 115.0, "the nearest resistance at least 1R up"
    near = PL.build(S, None, watch, [LVm.Level(100.5, "level", 100.5, 100.5, "swing", role="resistance")], False)
    assert "100.50 is under 1R" in near["target_why"], near["target_why"]
    assert "no resistance overhead" in PL.build(S, None, watch, [], False)["target_why"]
    today = [STm.Setup(k, "UnR at 20EMA", "x", "20 EMA", round(S.c[k] * 0.97, 4))]
    t = PL.build(S, None, watch, [], False, today=today)
    assert t["trigger"] == "UnR at 20EMA" and t["entry"] == round(S.c[k], 4) and t["stop"] == today[0].stop, t
    assert PL.build(S, None, watch, [], True)["entry"] is None, "control: a downtrend has no pivot long"
    assert PL.build(S, None, [], [], False)["entry"] is None, "no trigger, no plan"


def test_the_weekly_trend_reads_the_weekly_bars():
    from api.services.chart_iq.v5 import plan as PL
    assert PL.weekly(S_of(path((300, 140), start=40.0)))["state"] == "agrees"
    assert PL.weekly(S_of(path((300, 40), start=140.0)))["state"] == "against"
    assert PL.weekly(S_of(path((60, 50), start=40.0)))["state"] == "unknown", "under 31 weeks"
    bounce = PL.weekly(S_of(path((300, 40), (15, 70), start=140.0)))
    assert bounce["state"] == "mixed", ("a bounce over the 10-week inside a weekly downtrend is not agreement", bounce)


def test_the_read_carries_the_plan_and_draws_its_stop_and_target():
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    r = read.analyze_bars(bars, "T")
    p = r["read"]["plan"]
    assert p is not None
    if p["entry"] is not None:
        ptypes = [o["ptype"] for o in r["clean"]]
        assert any(x.startswith("Plan stop") for x in ptypes) and any(x.startswith("Plan target") for x in ptypes)
        assert "Plan" in dict(r["card"]) and "Plan: enter at" in r["thesis"]
    assert read.analyze_bars(bars, "T", opts={"plan": False})["read"]["plan"] is None


def test_a_style_lens_draws_only_its_families_and_every_lens_is_in_the_read():
    from api.services.chart_iq.v5 import styles as SY
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    full = read.analyze_bars(bars, "T")
    assert set(full["read"]["lenses"]) == set(SY.STYLES) - {"all"}
    assert sum(1 for k, _ in full["card"] if k.startswith("Lens: ")) == len(SY.STYLES) - 1
    fam = lambda r: {SY.family(o) for o in r["clean"]}
    assert fam(read.analyze_bars(bars, "T", opts={"style": "drendel"})) <= {"gap", "gapline", "setup"}
    sw = read.analyze_bars(bars, "T", opts={"style": "swing"})
    assert "setup" not in fam(sw) and "base" not in fam(sw) and sw["card"][0][0] == "Lens"
    assert sw["thesis"].startswith("Through the Swing")
    assert read.analyze_bars(bars, "T", opts={"style": "nope"})["read"]["style"] == "all", "an unknown style is everything"
    kell = read.analyze_bars(bars, "T", opts={"style": "kell"})
    assert all(o["ptype"].startswith(SY.KELL_SETUPS) for o in kell["clean"] if o["kind"] == "candle")


def test_the_minervini_trend_template_and_drendel_draw_every_open_gap():
    from api.services.chart_iq.v5 import styles as SY
    up = SY.trend_template(S_of(path((300, 140), start=40.0)))
    assert len(up) == 7 and all(x["ok"] for x in up)
    down = SY.trend_template(S_of(path((300, 40), start=140.0)))
    assert not any(x["ok"] for x in down[:5])
    bars = _flat(80, 80.0)
    for i in range(7):                                  # seven small gaps up, each left open (more than the ranked levels keep)
        p0 = bars[-1]["c"]
        bars.append(_day(bars[-1], o=p0 * 1.02, h=p0 * 1.03, l=p0 * 1.015, c=p0 * 1.025))
        for _ in range(4):
            bars.append(_day(bars[-1], o=bars[-1]["c"], h=bars[-1]["c"] * 1.004, l=bars[-1]["c"] * 0.999, c=bars[-1]["c"] * 1.002))
    zones = lambda st: [o for o in read.analyze_bars(bars, "T", opts={"style": st})["clean"] if o["kind"] == "zone"]
    assert len(zones("drendel")) >= 3 and len(zones("drendel")) > len(zones("all")), (len(zones("drendel")), len(zones("all")))


def test_each_drawing_carries_its_track_record_from_the_one_type_mapping():
    from api.services.chart_iq.v5 import odds as OD
    t = OD.table()
    assert t["rows"] and set(t["tests"]) >= {"support", "resistance", "setup", "plan", "base"}
    for r in t["rows"].values():
        assert r["n"] >= 40 and r["both_halves"] in ("better", "worse", "no edge") and abs(r["lift"] - r["rate"] / r["baseline"]) < 0.02
    sup = {"kind": "hline", "ptype": "Recent hold (3x)", "price": 90.0, "role": "Support"}
    assert OD.type_of(sup, 100.0) == "support: recent hold"
    assert OD.type_of(dict(sup, price=110.0), 100.0) is None, "a 'support' over price is not scored as support"
    assert OD.type_of({"kind": "hline", "ptype": "Volume gap 05/06 +8% · open", "price": 95.0, "role": "Support"}, 100.0) == \
        "support: volume gap line (open)"
    assert OD.type_of({"kind": "candle", "ptype": "Gap up · faded"}, 100.0) == "setup: Gap up"
    assert OD.type_of({"kind": "hline", "ptype": "Plan stop 90.00 (-5.0%)", "price": 90.0, "role": "Support"}, 100.0) is None
    bars = path((60, 80), (6, 74), (6, 79), (6, 73), (6, 79), (6, 74), (6, 78))
    r = read.analyze_bars(bars, "T")
    scored = [o for o in r["clean"] if OD.lookup(OD.type_of(o, bars[-1]["c"]))]
    assert scored and all(o.get("odds") and "record:" in o["why"] for o in scored)
    unscored = [o for o in r["clean"] if not OD.lookup(OD.type_of(o, bars[-1]["c"]))]
    assert all("odds" not in o for o in unscored)
