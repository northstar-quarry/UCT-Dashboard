"""Chart IQ v6 trendlines and channels (v6/trend.py, BUILD-PLAN U3, specs/trend.md with its veteran review).

SYNTHETIC bars only (the repo is public): every fixture is built here from a straight line plus a zig-zag whose troughs
(or peaks) sit exactly on the line, so the right answer is known by construction. Every rule is pinned from both sides:
the shape that must be found (with its anchor date and price) and the near-miss that must not be, so a module that
answers "nothing" (or "always") to everything cannot pass.
"""
import datetime as dt

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import trend as T

AMPS = (3.0, 5.6, 3.8, 4.6, 2.6, 6.6, 3.3, 5.0)       # peak heights over the line: uneven, so the peaks make no 2nd rail


# ------------------------------------------------------------------------------------------------------------ fixtures

def bars_from(points, n=None, w=0.3, d0=dt.date(2025, 1, 2)):
    """Closes linearly interpolated through (bar, close) points; open = prior close, high/low = body +/- w; weekdays."""
    pts = sorted(points)
    n = n or pts[-1][0] + 1
    closes = []
    for k in range(n):
        for (k0, c0), (k1, c1) in zip(pts, pts[1:]):
            if k0 <= k <= k1:
                closes.append(c0 + (c1 - c0) * (k - k0) / (k1 - k0))
                break
        else:
            closes.append(pts[-1][1])
    bars, day = [], d0
    for k, c in enumerate(closes):
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        o = closes[k - 1] if k else c
        bars.append({"t": day.isoformat(), "o": o, "h": max(o, c) + w, "l": min(o, c) - w, "c": c, "v": 1_000_000})
        day += dt.timedelta(days=1)
    return bars


def wave(n=160, slope=0.3, base=100.0, amps=AMPS, troughs=None, gap=1.0, start=5.0, end=2.5):
    """Price riding above the line base + slope*k: a trough every 20 bars whose LOW sits exactly on the line (close
    `gap` above it), a peak `amps[i]` above the line between troughs. Returns (bars, line, troughs)."""
    def line(k):
        return base + slope * k
    troughs = list(troughs or range(20, n - 5, 20))
    pts = [(0, line(0) + start)]
    for i, tk in enumerate(troughs):
        pts.append((tk, line(tk) + gap))
        nxt = troughs[i + 1] if i + 1 < len(troughs) else n - 1
        pk = (tk + nxt) // 2
        if pk > tk:
            pts.append((pk, line(pk) + amps[i % len(amps)]))
    if pts[-1][0] < n - 1:
        pts.append((n - 1, line(n - 1) + end))
    b = bars_from(pts, n)
    for tk in troughs:
        b[tk]["l"] = line(tk)
    return b, line, troughs


def extend(bars, closes, w=0.3):
    """Append sessions with the given closes (open = prior close)."""
    day = dt.date.fromisoformat(bars[-1]["t"]) + dt.timedelta(days=1)
    for c in closes:
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        o = bars[-1]["c"]
        bars.append({"t": day.isoformat(), "o": o, "h": max(o, c) + w, "l": min(o, c) - w, "c": c, "v": 1_000_000})
        day += dt.timedelta(days=1)
    return bars


def mirror(bars, axis=400.0):
    """Price turned upside down (axis - p): support becomes resistance, an uptrend a downtrend."""
    return [{"t": b["t"], "o": axis - b["o"], "c": axis - b["c"], "h": axis - b["l"], "l": axis - b["h"], "v": b["v"]}
            for b in bars]


def run(bars, prev=None):
    S = C.build(bars)
    ctx = C.make_ctx(S, "TEST")
    res = T.find(S, ctx, prev)
    marks = res["marks"]
    dates = {b["t"] for b in bars}
    for m in marks:                                   # every mark this file builds is a valid contract mark
        assert K.validate_mark(m, ctx.asof, dates) == [], K.validate_mark(m, ctx.asof, dates)
    assert K.area_cap("trend", marks) == []
    return S, ctx, marks


def line_at(marks, date, side):
    return [m for m in marks if m["id"] == C.mark_id("trend", date, side)]


# ------------------------------------------------------------------------------------------------- lines are found

def test_rising_support_with_touches_is_an_uptrend_line():
    bars, line, troughs = wave()
    S, ctx, marks = run(bars)
    assert len(marks) == 1
    m = marks[0]
    assert (m["type"], m["role"], m["label"], m["status"]) == ("line", "support", "Uptrend line", "active")
    assert m["id"] == "trend:%s:support" % S.t(troughs[0])
    assert m["pts"][0] == {"d": S.t(troughs[0]), "p": C.rp(line(troughs[0]))}
    assert m["pts"][1] == {"d": S.t(troughs[-1]), "p": C.rp(line(troughs[-1]))}
    assert m["detail"]["touches"] == [S.t(k) for k in troughs]
    assert m["detail"]["scale"] == "linear" and m["detail"]["now"] == C.rp(line(S.n - 1))
    assert m["dash"] is False and m.get("ext_to") is None and m["d1"] is None and m["tag"] is False
    assert "a close under" in m["hover"]["text"]


def test_upside_down_it_is_a_downtrend_line():
    bars, line, troughs = wave()
    S, ctx, marks = run(mirror(bars))
    assert [(m["label"], m["role"]) for m in marks] == [("Downtrend line", "resistance")]
    assert marks[0]["pts"][0] == {"d": S.t(troughs[0]), "p": C.rp(400.0 - line(troughs[0]))}
    assert "a close over" in marks[0]["hover"]["text"]


def test_rising_peaks_on_a_parallel_make_a_rising_channel():
    bars, line, troughs = wave(amps=(4.0,))                        # every peak exactly 4.0 over the line: a 2nd rail
    S, ctx, marks = run(bars)
    assert len(marks) == 1
    m = marks[0]
    assert (m["type"], m["label"], m["role"]) == ("channel", "Rising channel", "neutral")
    assert m["id"] == "trend:%s:support:channel" % S.t(troughs[0])
    assert m["detail"]["base"] == "support" and len(m["detail"]["touches"]["opposite"]) >= 3
    assert m["pts2"][0]["d"] == m["detail"]["opp_d1"] and m["pts2"][0]["d"] > m["pts"][0]["d"]
    width = m["detail"]["upper_now"] - m["detail"]["lower_now"]
    assert abs(width - 4.3) < 0.05                                 # peak close 4.0 + 0.3 wick over the line
    # the opposite rail is the base rail + offset, same slope
    a, b = m["pts"]
    slope = (b["p"] - a["p"]) / (S.idx()[b["d"]] - S.idx()[a["d"]])
    p2 = m["pts2"][0]
    assert abs(p2["p"] - (a["p"] + slope * (S.idx()[p2["d"]] - S.idx()[a["d"]]) + 4.3)) < 0.05


def test_the_same_shape_upside_down_is_a_falling_channel():
    bars, _, _ = wave(amps=(4.0,))
    S, ctx, marks = run(mirror(bars))
    assert [(m["type"], m["label"]) for m in marks] == [("channel", "Falling channel")]


# ------------------------------------------------------------------------------------------- near misses are refused

def test_a_body_through_the_line_between_the_anchors_rejects_it():
    bars, line, troughs = wave(n=80, troughs=[20, 40, 60])
    assert line_at(run(bars)[2], bars[20]["t"], "support")        # control: the 3-touch line is there
    k = 24                                                         # a close 0.5 x ATR under the line, wick held it
    bars[k]["c"] = line(k) - 0.5
    bars[k]["l"] = min(bars[k]["o"], bars[k]["c"]) - 0.3
    bars[k + 1]["o"] = bars[k]["c"]
    S, ctx, marks = run(bars)
    assert not [m for m in marks if m["role"] == "support"]


def test_an_open_gapped_through_the_line_between_the_anchors_rejects_it():
    bars, line, troughs = wave(n=80, troughs=[20, 40, 60])
    assert line_at(run(bars)[2], bars[20]["t"], "support")        # control
    k = 26                                                         # opens 1.5 under the line, closes back above it
    bars[k]["o"] = line(k) - 1.5
    bars[k]["l"] = bars[k]["o"] - 0.3
    S, ctx, marks = run(bars)
    assert ctx.atr * T.OPEN_TOL < 1.5 and bars[k]["c"] > line(k)
    assert not line_at(marks, S.t(20), "support")


def test_two_touches_and_a_live_test_need_the_span_before_the_test():
    def shape(t2, n):
        bars, line, _ = wave(n=n, troughs=[20, t2], end=0.2)
        bars[-1]["l"] = line(n - 1)                                # today's wick tags the line: the live test
        return bars
    S, ctx, marks = run(shape(42, 61))                             # 22 bars between the touches: a line
    m = line_at(marks, S.t(20), "support")
    assert m and m[0]["detail"]["live_test"] is True and m[0]["detail"]["touches"][-1] == S.t(S.n - 1)
    assert "testing it now" in m[0]["hover"]["text"]
    S, ctx, marks = run(shape(32, 61))                             # 12 bars + today's test: not a line
    assert not line_at(marks, S.t(20), "support")


def test_a_flat_line_is_a_level_for_sr_not_a_trendline():
    S, ctx, marks = run(wave(slope=0.3)[0])
    assert marks and marks[0]["label"] == "Uptrend line"           # control: the same shape sloped
    S, ctx, marks = run(wave(slope=0.005)[0])                      # rising, but under 1.5 x ATR over its whole span
    assert marks == []


def test_a_counter_trend_line_across_a_rally_to_a_new_high_is_refused():
    falling = dict(slope=-0.06, base=150.0, troughs=[20, 45, 70, 95], n=110, start=10.0, gap=0.6)
    S, ctx, marks = run(wave(amps=(2.0, 3.4, 2.4, 1.8), **falling)[0])
    assert [m["label"] for m in marks] == ["Support line"]         # control: falling support under falling highs
    S, ctx, marks = run(wave(amps=(2.0, 3.4, 7.5, 1.8), **falling)[0])    # a rally to a new high between two lows
    assert not [m for m in marks if m["role"] == "support"]


def test_a_deeper_probe_replacing_a_confirmed_touch_keeps_the_span():
    # SMCI 2026-11-20: a probe 3 bars after the confirmed 11/17 touch replaced it (closer to the line), so the touches
    # read 10/20, 11/05 and a LIVE 11/20, the span fell to 12 bars and the line and its channel vanished for 2 sessions
    def line(k):
        return 100.0 + 0.3 * k

    def build(k1_off):
        bars = bars_from([(0, line(0) + 2.0), (54, line(54) + 2.0)], 55)
        for k in (20, 30, 53):                                      # anchors 20 / 30, today's-1 probe at 53
            bars[k]["l"] = line(k)
        bars[50]["l"] = line(50) + k1_off                           # the confirmed touch 30 bars after the anchor
        V = _view(bars)
        return V, T._build(V, "support", 20, 30)

    V, L = build(0.2)                                               # 0.2 over the line: a touch, the probe is closer
    assert L.touches == [20, 30, 53] and L.live and V.last - 53 < T.LOCAL
    assert L.span_end == 50 and L.span_end - L.a >= T.MIN_SPAN
    V, L = build(1.5)                                               # control: no confirmed touch at 50
    assert L.touches == [20, 30, 53] and L.live and L.span_end == 30 and L.span_end - L.a < T.MIN_SPAN
    V, L = build(0.0)                                               # control: a tie keeps the confirmed touch
    assert L.touches == [20, 30, 50] and not L.live and L.span_end == 50


def test_a_line_steeper_than_the_slope_cap_is_a_spike_not_a_trend(monkeypatch):
    # (on daily bars a fractal swing in a ramp needs a pullback, so ATR >= the ramp's slope; pin the cap on its edge)
    bars, line, troughs = wave()
    S, ctx, marks = run(bars)
    slope_atr = 0.3 / ctx.atr
    monkeypatch.setattr(T, "MAX_SLOPE_ATR", slope_atr * 1.05)
    assert [m["label"] for m in run(bars)[2]] == ["Uptrend line"]
    monkeypatch.setattr(T, "MAX_SLOPE_ATR", slope_atr * 0.95)
    assert run(bars)[2] == []


def test_under_forty_bars_on_screen_the_area_draws_nothing(monkeypatch):
    bars, _, _ = wave(n=39, troughs=[6, 28], end=0.2, start=8.0)
    bars[-1]["l"] = 100.0 + 0.3 * 38                               # 2 touches 22 bars apart + today's test
    S, ctx, marks = run(bars)
    assert marks == []
    monkeypatch.setattr(T, "MIN_BARS", 30)
    S, ctx, marks = run(bars)                                      # control: the floor is what kept it off
    assert [m["label"] for m in marks] == ["Uptrend line"]


# ------------------------------------------------------------------------------------------------------- breaks

def _broken_fixture(after):
    """The 7-touch uptrend line (last trough at bar 140), then `after` closes measured from the line (in price)."""
    bars, line, troughs = wave(n=150)
    k0 = len(bars)
    return extend(bars, [line(k0 + i) + d for i, d in enumerate(after)]), line, troughs


def test_two_closes_through_break_the_line_and_it_is_drawn_dashed_to_the_break():
    bars, line, troughs = _broken_fixture([0.5, -0.35, -0.35, -0.6, -0.6, -0.6])
    S, ctx, marks = run(bars)
    m = line_at(marks, S.t(20), "support")[0]
    assert m["status"] == "broken" and m["dash"] is True and m["ext_to"] == S.t(151)
    assert m["label"] == "Uptrend line" and m["hover"]["title"] == "Uptrend line · broke down"
    assert m["detail"]["broken"] == S.t(151) and m["detail"]["extend_bars"] == 0


def test_one_small_close_through_on_the_last_bar_is_a_test_not_a_break():
    bars, line, troughs = _broken_fixture([0.6, 0.6, 0.6, -0.35])
    S, ctx, marks = run(bars)
    assert line_at(marks, S.t(20), "support")[0]["status"] == "active"
    bars, line, troughs = _broken_fixture([0.6, 0.6, 0.6, -0.35, -0.35])     # the second close makes it a break
    S, ctx, marks = run(bars)
    assert line_at(marks, S.t(20), "support")[0]["ext_to"] == S.t(153)


def test_one_hard_close_through_breaks_the_line_at_once():
    bars, line, troughs = _broken_fixture([0.6, -1.2, -0.1, -0.1])
    S, ctx, marks = run(bars)
    m = line_at(marks, S.t(20), "support")[0]
    assert m["status"] == "broken" and m["ext_to"] == S.t(151)


def test_a_close_back_across_by_half_an_atr_after_the_break_spends_the_line():
    bars, line, troughs = _broken_fixture([0.5, -0.35, -0.35, -0.3, -0.3])
    assert line_at(run(bars)[2], bars[20]["t"], "support")         # control: broken and drawn
    k = len(bars)
    bars, line, troughs = _broken_fixture([0.5, -0.35, -0.35, -0.3, +1.0, -0.3])   # a shakeout: reclaimed, then lost
    S, ctx, marks = run(bars)
    assert S.n == k + 1
    assert not line_at(marks, S.t(20), "support")


def test_a_broken_line_is_kept_ten_bars_then_dropped():
    keep = [0.5, -0.4, -0.4] + [-0.5] * (T.BROKEN_KEEP - 1)        # the break bar is 151; last bar 151 + 10
    S, ctx, marks = run(_broken_fixture(keep)[0])
    assert line_at(marks, S.t(20), "support") and S.n - 1 - 151 == T.BROKEN_KEEP
    S, ctx, marks = run(_broken_fixture(keep + [-0.5])[0])
    assert not line_at(marks, S.t(20), "support")


# ------------------------------------------------------------------------------------------------ selection + caps

def _view(bars):
    S = C.build(bars)
    return T._View(S, C.make_ctx(S, "TEST"))


def test_fan_lines_through_one_swing_are_one_mark():
    V = _view(wave()[0])
    a = T.Line("resistance", 20, 140, 200.0, -0.30, touches=[20, 80, 140], score=12.0)
    fan = T.Line("resistance", 60, 140, 190.0, -0.45, touches=[60, 100, 139], score=11.0)   # shares the 140 high
    apart = T.Line("resistance", 60, 120, 150.0, -0.45, touches=[60, 90, 120], score=11.0)
    assert T._same(V, a, fan) and T._same(V, fan, a)
    assert not T._same(V, a, apart)
    channel, chosen = T._select(V, [a, fan], [], set())
    assert channel is None and chosen == [a]


def test_budget_is_two_lines_or_one_channel():
    V = _view(wave()[0])
    up = T.Line("support", 20, 140, 100.0, 0.30, touches=[20, 80, 140], score=14.0)
    down = T.Line("resistance", 30, 130, 200.0, -0.20, touches=[30, 80, 130], score=13.0)
    up2 = T.Line("support", 27, 133, 60.0, 0.10, touches=[27, 90, 133], score=12.0)   # far under the first, no cross
    channel, chosen = T._select(V, [up, down, up2], [], set())
    assert channel is None and chosen == [up, down]
    ch = T.Channel(up, 8.0, [50, 110], score=15.0)
    channel, chosen = T._select(V, [up, down, up2], [ch], set())
    assert channel is ch and chosen == []
    # a channel that is not built on the line already drawn does not replace it: 2 lines OR 1 channel
    ch2 = T.Channel(up2, 6.0, [50, 110], score=13.5)
    channel, chosen = T._select(V, [up, down], [ch2], set())
    assert channel is None and chosen == [up, down]


def test_a_second_mark_is_never_a_live_counter_trend_line():
    V = _view(wave()[0])
    up = T.Line("support", 20, 140, 100.0, 0.30, touches=[20, 80, 140], score=14.0)
    rising_res = T.Line("resistance", 30, 130, 131.8, 0.15, touches=[30, 80, 130], score=13.0)   # near, gentle
    assert T._select(V, [rising_res], [], set())[1] == [rising_res]   # control: alone it is drawn
    channel, chosen = T._select(V, [up, rising_res], [], set())
    assert chosen == [up]
    down = T.Line("resistance", 30, 130, 200.0, -0.20, touches=[30, 80, 130], score=13.0)
    assert T._select(V, [up, down], [], set())[1] == [up, down]    # control: a downtrend line may be second


def test_yesterdays_mark_wins_a_score_tie():
    V = _view(wave()[0])
    up = T.Line("support", 20, 140, 100.0, 0.30, touches=[20, 80, 140], score=12.0)
    other = T.Line("support", 27, 133, 130.0, 0.10, touches=[27, 90, 133], score=12.5)   # in reach of price
    assert T._select(V, [other, up], [], set())[1][0] is other
    assert T._select(V, [other, up], [], {T.line_id(V, up)})[1][0] is up


def _line_through(V, side, slope, now, touches=(20, 80, 140)):
    """A hand-made line whose value at the last bar is `now` (price), anchored at touches[0] / touches[1]."""
    a, b = touches[0], touches[1]
    return T.Line(side, a, b, now - slope * (V.last - a), slope, touches=list(touches), score=12.0)


def test_a_line_far_from_price_in_percent_is_not_drawn_even_if_drawn_yesterday():
    # MSTR 2026-12-04: a 5-touch downtrend line 106% above a crashed price (8 ATR: inside the strong-line ATR cap)
    V = _view(wave()[0])
    c = V.c[V.last]
    near = _line_through(V, "resistance", -0.2, c * (1 + T.MAX_DIST_PCT - 0.05), touches=(20, 50, 80, 110, 140))
    far = _line_through(V, "resistance", -0.2, c * (1 + T.MAX_DIST_PCT + 0.05), touches=(20, 50, 80, 110, 140))
    assert T._select(V, [near], [], set())[1] == [near]            # control: within the cap it is drawn
    assert T._select(V, [far], [], set())[1] == []
    assert T._select(V, [far], [], {T.line_id(V, far)})[1] == []   # yesterday's mark does not skip it
    far.broke = V.last - 2                                          # a fresh break is drawn wherever price went
    assert T._select(V, [far], [], set())[1] == [far]


def test_a_weak_counter_trend_line_price_has_left_is_not_drawn_alone():
    # NVDA / HOOD 2026-12-02: a 3-touch falling support line left 5 ATR under the rebound, kept by yesterday's mark
    V = _view(wave()[0])
    c, A = V.c[V.last], V.A
    slope = -0.1 * A                                                # gentle: under COUNTER_SLOPE_ATR
    # (far = WEAK_DIST_ATR + 1.5 ATR today: the closes rise ~0.2 a bar into the last bar, and the rule reads the last
    #  DIST_LOOKBACK closes, so + 0.5 would still be in reach two sessions ago)
    near = _line_through(V, "support", slope, c - (T.WEAK_DIST_ATR - 0.5) * A)
    far = _line_through(V, "support", slope, c - (T.WEAK_DIST_ATR + 1.5) * A)
    assert not far.defines_trend and far.side == "support"
    assert T._select(V, [near], [], set())[1] == [near]            # control: near price it is drawn
    assert T._select(V, [far], [], set())[1] == []
    assert T._select(V, [far], [], {T.line_id(V, far)})[1] == []
    strong = _line_through(V, "support", slope, c - (T.WEAK_DIST_ATR + 1.5) * A, touches=(20, 60, 100, 140))
    assert T._select(V, [strong], [], set())[1] == [strong]        # control: a 4-touch line keeps the ATR cap
    up = _line_through(V, "support", -slope, c - (T.WEAK_DIST_ATR + 1.5) * A)
    assert up.defines_trend and T._select(V, [up], [], set())[1] == [up]   # control: an uptrend line is not weak
    ch = T.Channel(far, (T.WEAK_DIST_ATR + 2.0) * A, [50, 110], score=13.0)
    assert T._select(V, [far], [ch], set())[0] is ch               # it may still be a channel's rail


def test_a_counter_trend_line_through_crash_lows_is_not_a_line():
    # NVDA 10/23 -> 11/20: a falling support line joining waterfall lows at 0.33 ATR a bar
    V = _view(wave()[0])
    c, A = V.c[V.last], V.A
    gentle = _line_through(V, "support", -(T.COUNTER_SLOPE_ATR - 0.05) * A, c - A)
    steep = _line_through(V, "support", -(T.COUNTER_SLOPE_ATR + 0.05) * A, c - A)
    assert T._select(V, [gentle], [], set())[1] == [gentle]        # control
    assert T._select(V, [steep], [], set())[1] == []
    down = _line_through(V, "resistance", -(T.COUNTER_SLOPE_ATR + 0.05) * A, c + A)
    assert down.defines_trend and T._select(V, [down], [], set())[1] == [down]   # a steep downtrend line is fine
    rising_res = _line_through(V, "resistance", (T.COUNTER_SLOPE_ATR + 0.05) * A, c + A)
    assert T._select(V, [rising_res], [], set())[1] == []          # the mirror: a rising resistance line
    ch = T.Channel(steep, 3.0 * A, [50, 110], score=13.0)
    assert T._select(V, [steep], [ch], set())[0] is ch             # the channel's own rules judge its rails


# ------------------------------------------------------------------------------------------- persistence (prev hook)

def test_prev_keeps_a_far_line_past_the_distance_cap_but_never_past_a_hard_rule():
    # a 3-touch uptrend line (cap MAX_DIST_ATR), then price runs ~5 x ATR above it for the last 4 sessions
    bars, line, troughs = wave(n=81, troughs=[20, 40, 60], amps=(3.8, 4.4, 4.0), gap=0.4, start=12.0)
    k0 = len(bars)
    bars = extend(bars, [line(k0 + i) + 2.5 + 0.3 * i for i in range(6)] + [line(k0 + 6 + i) + 5.0 for i in range(4)])
    S, ctx, _ = run(bars)
    lid = C.mark_id("trend", S.t(20), "support")
    assert abs(ctx.close - line(S.n - 1)) / ctx.atr > T.MAX_DIST_ATR     # today the line is past the cap
    assert not line_at(run(bars)[2], S.t(20), "support")
    kept = line_at(run(bars, prev=[{"id": lid}])[2], S.t(20), "support")
    assert kept and kept[0]["status"] == "active"
    # a hard rule still wins over yesterday: a close through the line breaks it, and an old break is dropped
    broken, _, _ = _broken_fixture([0.5, -0.4, -0.4] + [-0.5] * T.BROKEN_KEEP)
    S, ctx, _ = run(broken)
    assert not line_at(run(broken, prev=[{"id": C.mark_id("trend", S.t(20), "support")}])[2], S.t(20), "support")


def test_the_module_asks_for_prev():
    assert T.USES_PREV is True


# ------------------------------------------------------------------------------------------------------ lookahead

def test_no_lookahead_marks_on_a_prefix_use_only_the_prefix():
    full, line, troughs = _broken_fixture([0.6, 0.6, -0.4, -0.4, -0.5, -0.5])
    for n in range(45, len(full) + 1, 3):
        head = [dict(b) for b in full[:n]]
        S, ctx, marks = run(head)
        for m in marks:
            dates = [q["d"] for q in m["pts"] + m.get("pts2", [])] + [m.get("ext_to")]
            touches = m["detail"]["touches"]
            dates += touches if isinstance(touches, list) else touches["base"] + touches["opposite"]
            assert all(d is None or d <= ctx.asof for d in dates)
            # an anchor is a CONFIRMED swing: never one of the last FRACTAL bars
            assert S.idx()[m["pts"][0]["d"]] <= S.n - 1 - T.FRACTAL
        # the same prefix gives the same marks whatever comes after it
        tail = [dict(b, c=b["c"] * 3, h=b["h"] * 3, l=b["l"] * 0.5) for b in full[n:]]
        assert run(head + tail)[2] is not None
        assert run([dict(b) for b in full[:n]])[2] == marks


def test_a_fresh_low_is_not_an_anchor_until_it_is_confirmed():
    bars, line, troughs = wave(n=150)
    k0 = len(bars)
    bars = extend(bars, [line(k0 + i) + 3.0 for i in range(10)] + [line(k0 + 10) + 1.0])
    bars[-1]["l"] = bars[-1]["c"] - 2.0                            # bar n-1: the lowest low of the last 9 bars
    S, ctx, marks = run(bars)
    anchors = {S.idx()[m["pts"][0]["d"]] for m in marks}
    assert S.n - 1 not in anchors
    assert all(s.k <= S.n - 1 - T.FRACTAL for s in C.fractal(S, T.FRACTAL, "L"))


# -------------------------------------------------------------------------------------------------------- composer

def test_the_composer_draws_the_trend_area(monkeypatch):
    monkeypatch.setattr(compose, "_MODULES", {a: (T if a == "trend" else None) for a in C.AREAS})
    bars, line, troughs = wave()
    pay = compose.analyze("TEST", bars=bars, debug=True)
    assert pay["validated"] is True and K.validate(pay) == []
    assert [m["label"] for m in pay["areas"]["trend"]] == ["Uptrend line"]
    assert not pay["debug"].get("errors") and not pay["debug"].get("dropped")


def test_labels_are_the_closed_vocabulary():
    assert set(C.TREND_LABELS) == {"Uptrend line", "Downtrend line", "Support line", "Resistance line",
                                   "Rising channel", "Falling channel"}
    up = T.Line("support", 0, 10, 1.0, 0.1)
    assert T.line_label(up) == "Uptrend line"
    assert T.line_label(T.Line("support", 0, 10, 1.0, -0.1)) == "Support line"
    assert T.line_label(T.Line("resistance", 0, 10, 1.0, -0.1)) == "Downtrend line"
    assert T.line_label(T.Line("resistance", 0, 10, 1.0, 0.1)) == "Resistance line"
    assert T.channel_label(T.Channel(up, 1.0, [])) == "Rising channel"
    assert T.channel_label(T.Channel(T.Line("resistance", 0, 10, 1.0, -0.1), -1.0, [])) == "Falling channel"
