"""Chart IQ trendlines and channels (v6/trend.py): the v8 hand-drawn set (HAND = True, the default) and the v7 rules
(HAND = False, lab/chart_iq_rebuild/v7/specs/trend.md).

SYNTHETIC bars only (the repo is public): every fixture is built here from a straight line plus a zig-zag whose troughs
(or peaks) sit exactly on the line, so the right answer is known by construction. Every rule is pinned from both sides:
the shape that must be found (with its anchor date and price) and the near-miss that must not be, so a module that
answers "nothing" (or "always") to everything cannot pass.

Tests whose name contains "v8" run the default (hand) path; every other test pins the v7 rules (HAND = False) through the
autouse fixture below, so both paths stay proved.
"""
import datetime as dt

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import trend as T

AMPS = (3.0, 5.6, 3.8, 4.6, 2.6, 6.6, 3.3, 5.0)       # peak heights over the line: uneven, so the peaks make no 2nd rail


@pytest.fixture(autouse=True)
def _rules_under_test(request, monkeypatch):
    """v7 tests run the v7 rules; v8 tests run the default."""
    if "v8" not in request.node.name:
        monkeypatch.setattr(T, "HAND", False)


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
    assert len(marks) <= T.MAX_MARKS
    assert sum(1 for m in marks if m["type"] == "channel") <= T.MAX_CHANNELS
    assert len({m["id"] for m in marks}) == len(marks)
    assert [m["priority"] for m in marks] == sorted((m["priority"] for m in marks), reverse=True)
    return S, ctx, marks


def pick(V, cands, chans, prev_ids=frozenset()):
    """The objects _select draws, best first (lines and channels)."""
    return [x for _, x, _ in T._select(V, cands, chans, set(prev_ids))]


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
    assert not [m for m in marks if m["role"] == "support"]


def test_a_counter_trend_line_across_a_rally_to_a_new_high_is_refused():
    falling = dict(slope=-0.06, base=150.0, troughs=[20, 45, 70, 95], n=110, start=10.0, gap=0.6)
    S, ctx, marks = run(wave(amps=(2.0, 3.4, 2.4, 1.8), **falling)[0])
    assert [m["label"] for m in marks][0] == "Support line"        # control: falling support under falling highs
    # (v7: the lower highs 58 -> 83 that broke at 105 may be drawn second, as the pullback line that broke out)
    assert all(m["label"] == "Downtrend line" and m["status"] == "broken" for m in marks[1:])
    S, ctx, marks = run(wave(amps=(2.0, 3.4, 7.5, 1.8), **falling)[0])    # a rally to a new high between two lows
    assert not [m for m in marks if m["role"] == "support"]


def test_a_deeper_probe_replacing_a_confirmed_touch_keeps_the_span():
    # SMCI 2026-11-20: a probe 3 bars after the confirmed 11/17 touch replaced it (closer to the line), so the span fell
    # to 12 bars and the line and its channel vanished for 2 sessions. v7: a bar in the last LOCAL bars is not a
    # confirmed swing, so it never replaces a confirmed touch; only today's bar may stand in as the live test.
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
    assert L.touches == [20, 30, 50] and not L.live and V.last - 53 < T.LOCAL
    assert L.span_end == 50 and L.span_end - L.a >= T.MIN_SPAN
    V, L = build(1.5)                                               # control: no confirmed touch at 50
    assert L.touches == [20, 30] and L.span_end == 30 and L.span_end - L.a < T.MIN_SPAN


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


def _swing_fixture(after):
    """A SWING uptrend line (3 touches at 20 / 30 / 40: span 20 < PRIMARY_SPAN), then `after` closes from the line."""
    bars, line, troughs = wave(n=50, troughs=(20, 30, 40), amps=(3.0, 4.4, 3.6))
    return extend(bars, [line(50 + i) + d for i, d in enumerate(after)]), line, troughs


def test_the_wave_line_is_primary_and_a_short_one_is_swing():
    S, ctx, marks = run(wave()[0])
    assert marks[0]["detail"]["tier"] == "primary" and marks[0]["hover"]["text"].startswith("Primary uptrend line")
    S, ctx, marks = run(_swing_fixture([1.0, 1.2])[0])
    m = line_at(marks, S.t(20), "support")[0]
    assert m["detail"]["tier"] == "swing" and m["detail"]["touches"] == [S.t(k) for k in (20, 30, 40)]


def test_a_swing_line_won_back_within_ten_bars_is_reclaimed_and_upside_down_it_is_a_failed_breakout():
    # v7 (judge 12/07, CBRS 12/2 -> 12/4): an undercut won back, or a breakout that fell back under the line, is the
    # news on the chart, for a swing line as much as for a primary one (v6 called it "spent" and drew nothing)
    bars, line, troughs = _swing_fixture([0.5, -0.35, -0.35, -0.3, -0.3])
    S, ctx, marks = run(bars)
    assert line_at(marks, S.t(20), "support")[0]["status"] == "broken"      # control: broken and drawn
    bars, line, troughs = _swing_fixture([0.5, -0.35, -0.35, -0.3, +1.0, +0.6])   # a shakeout: won back
    S, ctx, marks = run(bars)
    m = line_at(marks, S.t(20), "support")[0]
    assert m["status"] == "active" and m["hover"]["title"] == "Uptrend line · reclaimed"
    assert m["detail"]["tier"] == "swing" and m["detail"]["reclaimed"] == [S.t(51), S.t(54)]
    S, ctx, marks = run(mirror(bars))                                        # the same, upside down
    m = line_at(marks, S.t(20), "resistance")[0]
    assert m["status"] == "active" and m["hover"]["title"] == "Downtrend line · breakout failed"
    assert "back under it" in m["hover"]["text"]


def test_a_primary_line_won_back_within_ten_bars_is_reclaimed_later_it_is_dead():
    bars, line, troughs = _broken_fixture([0.5, -0.35, -0.35, -0.3, +1.0, +0.6])     # lost 151, back on 154
    S, ctx, marks = run(bars)
    m = line_at(marks, S.t(20), "support")[0]
    assert m["status"] == "active" and m["dash"] is False and m["hover"]["title"] == "Uptrend line · reclaimed"
    assert m["detail"]["reclaimed"] == [S.t(151), S.t(154)] and "Lost it" in m["hover"]["text"]
    late = [0.5, -0.35, -0.35] + [-0.4] * T.RECLAIM_BARS + [+1.0, +0.6]               # won back after RECLAIM_BARS
    S, ctx, marks = run(_broken_fixture(late)[0])
    assert not line_at(marks, S.t(20), "support")


def test_a_broken_swing_line_is_kept_ten_bars_a_primary_line_thirty():
    keep = [0.5, -0.4, -0.4] + [-0.5] * (T.BROKEN_KEEP - 1)        # the break bar is 51; last bar 51 + 10
    S, ctx, marks = run(_swing_fixture(keep)[0])
    assert line_at(marks, S.t(20), "support")[0]["status"] == "broken" and S.n - 1 - 51 == T.BROKEN_KEEP
    S, ctx, marks = run(_swing_fixture(keep + [-0.5])[0])
    assert not [m for m in line_at(marks, S.t(20), "support") if m["status"] == "broken"]
    keep = [0.5, -0.4, -0.4] + [-0.5] * (T.PRIMARY_KEEP - 1)       # primary: the break bar is 151
    S, ctx, marks = run(_broken_fixture(keep)[0])
    m = line_at(marks, S.t(20), "support")[0]
    assert m["status"] == "broken" and m["detail"]["tier"] == "primary" and S.n - 1 - 151 == T.PRIMARY_KEEP
    S, ctx, marks = run(_broken_fixture(keep + [-0.5])[0])
    assert not line_at(marks, S.t(20), "support")


# ------------------------------------------------------------------------------------------------ selection + caps

def _view(bars, window=C.WINDOW):
    S = C.build(bars)
    return T._View(S, C.make_ctx(S, "TEST", window=window))


def test_fan_lines_through_one_swing_are_one_mark():
    V = _view(wave()[0])
    a = T.Line("resistance", 20, 140, 200.0, -0.30, touches=[20, 80, 140], score=12.0)
    fan = T.Line("resistance", 60, 140, 190.0, -0.45, touches=[60, 100, 139], score=11.0)   # shares the 140 high
    apart = T.Line("resistance", 60, 120, 150.0, -0.45, touches=[60, 90, 120], score=11.0)
    assert T._same(V, a, fan) and T._same(V, fan, a)
    assert not T._same(V, a, apart)
    assert pick(V, [a, fan], []) == [a]


def test_a_channel_and_lines_are_drawn_together_and_the_channel_absorbs_its_rail():
    V = _view(wave()[0])
    up = T.Line("support", 20, 140, 100.0, 0.30, touches=[20, 80, 140], score=14.0)
    down = T.Line("resistance", 30, 130, 200.0, -0.20, touches=[30, 80, 130], score=13.0)
    assert pick(V, [up, down], []) == [up, down]
    ch = T.Channel(up, 8.0, [50, 110], score=15.0)
    got = pick(V, [up, down], [ch])
    assert got == [ch, down]                                       # v7: a channel no longer takes the whole budget
    assert up not in got                                           # ... but it is the upgrade of the line it is built on


def test_crossing_is_judged_only_between_same_slope_lines_and_never_at_a_shared_swing():
    V = _view(wave()[0])
    A = V.A
    up = T.Line("support", 20, 140, 100.0, 0.30, touches=[20, 80, 140])
    steeper = T.Line("support", 20, 60, 95.0, 0.36, touches=[20, 60, 100])        # starts under, ends over: crosses
    assert T._crosses(V, up, steeper)
    flag_rail = T.Line("support", 120, 140, 140.0, -0.40, touches=[120, 130, 140])  # falling rail across a rising line
    assert not T._crosses(V, up, flag_rail)
    fan = T.Line("support", 20, 70, 100.0, 0.30 + 0.2 * A / 100, touches=[20, 70])  # fans out of the shared swing 20
    assert not T._crosses(V, up, fan)


def test_a_second_mark_is_never_a_live_counter_trend_line():
    V = _view(wave()[0])
    up = T.Line("support", 20, 140, 100.0, 0.30, touches=[20, 80, 140], score=14.0)
    rising_res = T.Line("resistance", 30, 130, 131.8, 0.15, touches=[30, 80, 130], score=13.0)   # near, gentle
    assert pick(V, [rising_res], []) == [rising_res]               # control: alone it is drawn
    assert pick(V, [up, rising_res], []) == [up]
    down = T.Line("resistance", 30, 130, 200.0, -0.20, touches=[30, 80, 130], score=13.0)
    assert pick(V, [up, down], []) == [up, down]                   # control: a downtrend line may be second


def test_a_weak_extra_mark_is_not_padding():
    V = _view(wave()[0])
    up = T.Line("support", 20, 140, 100.0, 0.30, touches=[20, 80, 140], score=14.0)
    down = T.Line("resistance", 30, 130, 200.0, -0.20, touches=[30, 80, 130], score=14.0 * T.MIN_REL_RANK + 0.1)
    assert pick(V, [up, down], []) == [up, down]                   # control: just over the floor
    down.score = 14.0 * T.MIN_REL_RANK - 0.1
    assert pick(V, [up, down], []) == [up]


def test_yesterdays_mark_wins_a_score_tie():
    V = _view(wave()[0])
    up = T.Line("support", 20, 140, 100.0, 0.30, touches=[20, 80, 140], score=12.0)
    other = T.Line("support", 27, 133, 130.0, 0.10, touches=[27, 90, 133], score=12.5)   # in reach of price
    assert pick(V, [other, up], [])[0] is other
    assert pick(V, [other, up], [], {T.line_id(V, up)})[0] is up


def _line_through(V, side, slope, now, touches=(20, 80, 140)):
    """A hand-made line whose value at the last bar is `now` (price), anchored at touches[0] / touches[1]."""
    a, b = touches[0], touches[1]
    return T.Line(side, a, b, now - slope * (V.last - a), slope, touches=list(touches), score=12.0)


def test_a_weak_line_far_from_price_in_percent_is_not_drawn_but_a_strong_trend_line_is_drawn_to_today():
    V = _view(wave()[0])
    c = V.c[V.last]
    # a 3-touch swing downtrend line: the percent cap holds, even for yesterday's mark
    near = _line_through(V, "resistance", -0.2, c * (1 + T.MAX_DIST_PCT - 0.05))
    far = _line_through(V, "resistance", -0.2, c * (1 + T.MAX_DIST_PCT + 0.05))
    assert pick(V, [near], []) == [near]            # control: within the cap it is drawn
    assert pick(V, [far], []) == []
    assert pick(V, [far], [], {T.line_id(V, far)}) == []   # yesterday's mark does not skip it
    far.broke = V.last - 2                                          # a fresh break is drawn wherever price went
    assert pick(V, [far], []) == [far]
    # v7 (judge 12/07, MSTR / CRWV waterfalls): a 5-touch downtrend line 106% over a crashed price is THE line a pro
    # draws: it is drawn over its touches and to today, never projected past it
    strong = _line_through(V, "resistance", -0.2, c * (1 + T.MAX_DIST_PCT + 0.05), touches=(20, 50, 80, 110, 140))
    assert T._strong(strong) and pick(V, [strong], []) == [strong]
    m = T._line_mark(V, strong, 78)
    assert m["detail"]["far"] is True and m["detail"]["extend_bars"] == 0 and m["status"] == "active"
    assert "below it" in m["hover"]["text"] and K.validate_mark(m, V.t(V.last), {b["t"] for b in V.S.bars}) == []
    close_by = _line_through(V, "resistance", -0.2, c + V.A)       # control: a line 1 ATR over price projects
    m = T._line_mark(V, close_by, 78)
    assert m["detail"]["far"] is False and m["detail"]["extend_bars"] == T.EXTEND_BARS


def test_a_weak_counter_trend_line_price_has_left_is_not_drawn_alone():
    # NVDA / HOOD 2026-12-02: a 3-touch falling support line left 5 ATR under the rebound, kept by yesterday's mark
    V = _view(wave()[0])
    c, A = V.c[V.last], V.A
    slope = -0.1 * A                                                # gentle: under COUNTER_SLOPE_ATR
    # (far = WEAK_DIST_ATR + 0.9 ATR today: the closes rise ~0.2 a bar into the last bar, and the rule reads the last
    #  DIST_LOOKBACK closes, so + 0.5 would still be in reach two sessions ago. v7 added FAR_ATR (4.0): any
    #  counter-trend line farther than that is dropped whatever its touches, so the weak rule is tested UNDER FAR_ATR)
    near = _line_through(V, "support", slope, c - (T.WEAK_DIST_ATR - 0.5) * A)
    far = _line_through(V, "support", slope, c - (T.WEAK_DIST_ATR + 0.9) * A)
    assert T.WEAK_DIST_ATR < T._dist_now(V, far)[0] < T.FAR_ATR      # the weak rule, not FAR_ATR, is what drops it
    assert not far.defines_trend and far.side == "support"
    assert pick(V, [near], []) == [near]            # control: near price it is drawn
    assert pick(V, [far], []) == []
    assert pick(V, [far], [], {T.line_id(V, far)}) == []
    strong = _line_through(V, "support", slope, c - (T.WEAK_DIST_ATR + 0.9) * A, touches=(20, 60, 100, 140))
    assert pick(V, [strong], []) == [strong]        # control: a 4-touch line at the same distance is not weak
    beyond = _line_through(V, "support", slope, c - (T.FAR_ATR + 0.5) * A, touches=(20, 60, 100, 140))
    assert pick(V, [beyond], []) == []              # v7 FAR_ATR: past 4 ATR a counter-trend line says nothing
    up = _line_through(V, "support", -slope, c - (T.WEAK_DIST_ATR + 1.5) * A)
    assert up.defines_trend and pick(V, [up], []) == [up]   # control: an uptrend line is not weak
    ch = T.Channel(far, (T.WEAK_DIST_ATR + 2.0) * A, [50, 110], score=13.0)
    assert pick(V, [far], [ch]) == [ch]               # it may still be a channel's rail


def test_a_counter_trend_line_through_crash_lows_is_not_a_line():
    # NVDA 10/23 -> 11/20: a falling support line joining waterfall lows at 0.33 ATR a bar
    V = _view(wave()[0])
    c, A = V.c[V.last], V.A
    gentle = _line_through(V, "support", -(T.COUNTER_SLOPE_ATR - 0.05) * A, c - A)
    steep = _line_through(V, "support", -(T.COUNTER_SLOPE_ATR + 0.05) * A, c - A)
    assert pick(V, [gentle], []) == [gentle]        # control
    assert pick(V, [steep], []) == []
    down = _line_through(V, "resistance", -(T.COUNTER_SLOPE_ATR + 0.05) * A, c + A)
    assert down.defines_trend and pick(V, [down], []) == [down]   # a steep downtrend line is fine
    rising_res = _line_through(V, "resistance", (T.COUNTER_SLOPE_ATR + 0.05) * A, c + A)
    assert pick(V, [rising_res], []) == []          # the mirror: a rising resistance line
    ch = T.Channel(steep, 3.0 * A, [50, 110], score=13.0)
    assert pick(V, [steep], [ch]) == [ch]             # the channel's own rules judge its rails


# ---------------------------------------------------------------------------------------------- v7: the leg line

def _leg(lower_highs=((122, 123.5),), peak90=None):
    """An uptrend on the line 100 + 0.15k (troughs every 20 bars), a leg high at 110 (the highest of every bar before
    it), a pullback across `lower_highs` (bar, high), a trough on the uptrend line at 132, then a breakout."""
    def line(k):
        return 100.0 + 0.15 * k
    pts = [(0, line(0) + 5)]
    for tk in (20, 40, 60, 80, 100):
        pts += [(tk, line(tk) + 1.0), (tk + 10, line(tk + 10) + 5.0)]
    pts[-1] = (110, line(110) + 10.0 - 0.3)                    # the leg high (high = close + 0.3 wick)
    if peak90 is not None:
        pts = [p if p[0] != 90 else (90, peak90) for p in pts]
    pts += [(116, line(116) + 4.5)] + [(k, h - 0.3) for k, h in lower_highs]
    pts += [(127, 120.6), (132, line(132) + 1.0), (135, 124.5), (138, 125.0)]
    bars = bars_from(sorted(pts), 139)
    for tk in (20, 40, 60, 80, 100, 132):
        bars[tk]["l"] = line(tk)
    return bars


def test_the_pullback_line_from_the_leg_high_needs_only_two_touches():
    S, ctx, marks = run(_leg())
    up = line_at(marks, S.t(20), "support")
    down = line_at(marks, S.t(110), "resistance")
    assert up and up[0]["detail"]["tier"] == "primary" and up[0]["status"] == "active"
    assert down and down[0]["label"] == "Downtrend line" and down[0]["status"] == "broken"
    assert down[0]["detail"]["tier"] == "swing" and len(down[0]["detail"]["touches"]) == 2
    assert down[0]["hover"]["title"] == "Downtrend line · broke out" and "2 touches" in down[0]["hover"]["text"]
    assert [m["id"] for m in marks] == [up[0]["id"], down[0]["id"]]          # primary first


def test_a_two_touch_line_from_a_high_that_is_not_the_legs_extreme_is_refused():
    S, ctx, marks = run(_leg(peak90=128.0))                     # an earlier high over the 110 high
    assert not line_at(marks, S.t(110), "resistance")
    assert line_at(marks, S.t(20), "support")                   # control: the uptrend line is still there


def test_the_leg_rule_needs_the_leg_high_to_dominate_thirty_bars(monkeypatch):
    bars = _leg()
    V = _view(bars)
    left, right = V.strength("resistance", 110)
    assert left >= T.TWO_TOUCH_LEFT and right >= T.TWO_TOUCH_RIGHT and T._leg_origin(V, "resistance", 110)
    monkeypatch.setattr(T, "TWO_TOUCH_LEFT", left + 1)
    S, ctx, marks = run(bars)
    assert not line_at(marks, S.t(110), "resistance")


# ------------------------------------------------------------------------------------- v7: pierces, history, channels

def test_wicks_through_the_line_are_pierces_and_too_many_reject_it():
    bars, line, troughs = wave()
    V = _view(bars)
    L = T._build(V, "support", 20, 40)
    assert L.pierces == 0 and T._accept(V, L, set())             # control
    for k in (30, 50, 70, 90):                                   # wicks 3 under the line, bodies held
        bars[k]["l"] = line(k) - 3.0
    V = _view(bars)
    assert 3.0 / V.A > T.DEEP_PROBE
    L = T._build(V, "support", 20, 40)
    assert L.pierces == 4 and L.pierces > T.MAX_PIERCE_SHARE * len(L.touches)
    assert not T._accept(V, L, set())


def test_an_anchor_before_the_visible_window_must_be_a_major_swing(monkeypatch):
    bars, line, troughs = wave(n=200)
    S = C.build(bars)
    ctx = C.make_ctx(S, "TEST", window=100)                      # the first trough (bar 20) is off screen
    assert ctx.w0 > 20
    V = T._View(S, ctx)
    assert V.sig("support", 20) < T.MAJOR
    assert all(S.idx()[m["pts"][0]["d"]] >= ctx.w0 for m in T.find(S, ctx)["marks"])
    monkeypatch.setattr(T, "MAJOR", V.sig("support", 20))      # the same trough, now major: the line reaches back
    marks = T.find(S, ctx)["marks"]
    m = [x for x in marks if x["id"] == C.mark_id("trend", S.t(20), "support")]
    assert m and m[0]["detail"]["tier"] == "primary" and m[0]["detail"]["touches"][0] == S.t(20)


def test_a_long_channel_that_barely_slopes_for_its_width_is_a_range(monkeypatch):
    bars, _, _ = wave(amps=(4.0,))
    S, ctx, marks = run(bars)
    assert marks[0]["id"] == "trend:%s:support:channel" % S.t(20)   # control: 140 bars, drifts 42 over a 4.3 width
    monkeypatch.setattr(T, "CHANNEL_DRIFT_MIN", 42.0 / 4.3 + 1)
    S, ctx, marks = run(bars)
    assert "trend:%s:support:channel" % S.t(20) not in [m["id"] for m in marks]


def test_a_rail_poked_through_for_a_day_and_closed_back_inside_is_still_the_rail():
    bars, line, troughs = wave(amps=(4.0,))
    k0 = len(bars)
    up = [line(k0 + i) + 4.0 + d for i, d in enumerate([1.5, 1.5])]          # two closes over the upper rail
    S, ctx, marks = run(extend([dict(b) for b in bars], up))
    assert marks[0]["status"] == "broken" and marks[0]["hover"]["title"] == "Rising channel · broke out"
    back = up + [line(k0 + 2) + 2.0, line(k0 + 3) + 2.2]                       # then back inside by 2
    S, ctx, marks = run(extend([dict(b) for b in bars], back))
    assert marks[0]["type"] == "channel" and marks[0]["status"] == "active"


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
    broken, _, _ = _broken_fixture([0.5, -0.4, -0.4] + [-0.5] * T.PRIMARY_KEEP)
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


# ------------------------------------------------------------------------------------ v7 fix round (judge 12/07)

def test_a_broken_primary_line_price_comes_back_to_is_kept_past_thirty_bars_as_a_retest():
    # NKE 10/15 -> 12/4: the primary downtrend line broke, price ran 3 ATR past it and came back to test it
    after = [0.5, -0.4, -0.4] + [-3.0] * 10 + [-1.0] * T.PRIMARY_KEEP        # break bar 151, last bar 151 + 42
    S, ctx, marks = run(_broken_fixture(after)[0])
    m = line_at(marks, S.t(20), "support")[0]
    assert S.n - 1 - 151 > T.PRIMARY_KEEP and m["status"] == "broken" and m["detail"]["retest"] is True
    assert m["hover"]["title"] == "Uptrend line · broke down, retest" and "the retest" in m["hover"]["text"]
    # control: price never left the line (0.5 under it the whole time): no retest, dropped after PRIMARY_KEEP
    S, ctx, marks = run(_broken_fixture([0.5, -0.4, -0.4] + [-0.5] * (T.PRIMARY_KEEP + 5))[0])
    assert not [m for m in line_at(marks, S.t(20), "support") if m["status"] == "broken"]


def test_a_hand_off_fan_and_a_held_versus_broken_pair_are_two_lines():
    V = _view(wave()[0])
    A = V.A
    top = T.Line("resistance", 20, 60, 200.0, -0.30, touches=[20, 60, 100], score=12.0)
    steep = T.Line("resistance", 100, 120, top.at(100), -0.30 * (T.FAN_SLOPE_RATIO + 0.2), touches=[100, 120, 135],
                   score=11.0)                                     # starts where `top` ends, steeper: the hand-off
    assert abs(top.at(V.last) - steep.at(V.last)) > 2 * A
    assert not T._same(V, top, steep) and not T._crosses(V, top, steep)
    assert pick(V, [top, steep], []) == [top, steep]
    gentle = T.Line("resistance", 100, 120, top.at(100), -0.30 * (T.FAN_SLOPE_RATIO - 0.3), touches=[100, 120, 135],
                    score=11.0)                                    # control: barely steeper, the same line
    assert T._same(V, top, gentle)
    # one held and one broke out of shared touches: two different facts (AAPL 11/19)
    up = T.Line("support", 20, 140, 100.0, 0.30, touches=[20, 80, 140], score=14.0)
    steep_up = T.Line("support", 20, 80, 100.0, 0.30 * 1.2, touches=[20, 80, 110], score=13.0, broke=V.last - 3)
    assert not T._same(V, up, steep_up)
    steep_up.broke = None
    assert T._same(V, up, steep_up)                                 # control: both live, ratio under the fan ratio


def test_a_channel_rail_needs_three_closes_outside_to_break_and_a_poke_back_inside_says_so():
    # TSLA 12/1-12/4: three closes over the upper rail, then back inside; v7: active "back inside", not a flip
    bars, line, troughs = wave(amps=(4.0,))
    k0 = len(bars)
    S, ctx, marks = run(extend([dict(b) for b in bars], [line(k0 + i) + 4.8 for i in range(2)]))
    assert marks[0]["type"] == "channel" and marks[0]["status"] == "active"           # 2 small closes over: a test
    assert marks[0]["hover"]["title"] == "Rising channel · testing upper rail"
    assert marks[0]["detail"]["state"] == "testing upper"
    S, ctx, marks = run(extend([dict(b) for b in bars], [line(k0 + i) + 4.8 for i in range(3)]))
    assert marks[0]["status"] == "broken" and marks[0]["hover"]["title"] == "Rising channel · broke out"
    back = [line(k0 + i) + 4.8 for i in range(3)] + [line(k0 + 3) + 2.5, line(k0 + 4) + 2.5]
    S, ctx, marks = run(extend([dict(b) for b in bars], back))
    assert marks[0]["status"] == "active" and marks[0]["hover"]["title"] == "Rising channel · back inside"
    assert "back inside" in marks[0]["hover"]["text"] and marks[0]["detail"]["state"] == "back inside"


def test_a_long_quiet_stretch_needs_price_away_from_the_line():
    # the 7-touch line lost and won back late is dead; a flatter line redrawn under the undercut (20 -> 151) would
    # need a 71-bar quiet stretch in which price kept coming back near it: refused (GAP_CLEAR_ATR)
    late = [0.5, -0.35, -0.35] + [-0.4] * T.RECLAIM_BARS + [+1.0, +0.6]
    bars = _broken_fixture(late)[0]
    V = _view(bars)
    L = T._build(V, "support", 20, 151)
    assert L is not None and L.touches[-2:] == [80, 151] and not T._gap_clear(V, L, 80, 151)
    assert not T._accept(V, L, set())
    assert T._gap_clear(V, T.Line("support", 20, 151, L.pa - 3 * V.A, L.slope), 80, 151)    # control: well clear


def test_marks_carry_the_tier_and_never_project_past_extend_bars():
    S, ctx, marks = run(wave()[0])
    assert marks[0]["detail"]["extend_bars"] == T.EXTEND_BARS and T.EXTEND_BARS <= 15
    bars, line, troughs = _broken_fixture([0.5, -0.35, -0.35, -0.6, -0.6, -0.6])
    S, ctx, marks = run(bars)
    m = line_at(marks, S.t(20), "support")[0]
    assert m["detail"]["extend_bars"] == 0 and m["detail"]["tier"] == "primary" and m["dash"] is True


# -------------------------------------------------------------------------------------------------------- composer

def test_the_composer_draws_the_trend_area(monkeypatch):
    monkeypatch.setattr(compose, "_MODULES", {a: (T if a == "trend" else None) for a in C.AREAS})
    bars, line, troughs = wave()
    pay = compose.analyze("TEST", bars=bars, debug=True)
    assert pay["validated"] is True and K.validate(pay) == []
    assert [m["label"] for m in pay["areas"]["trend"] if m["sens"] <= 3] == ["Uptrend line"]   # the default level
    assert all(m["sens"] in (4, 5) for m in pay["areas"]["trend"][1:])                       # v6.13 extras behind it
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


# ------------------------------------------------------------------------------------------- v8: the hand-drawn set

def _bump(bars, ks, dh=0.2):
    """Lift the high of each peak bar so the peak is one bar (the next bar opens at the peak close: an equal high)."""
    for k in ks:
        bars[k]["h"] += dh
    return bars


def _staircase(tail=((160, 126), (175, 131))):
    """A rise to the major high at bar 60 (150.5), then lower highs at 100 (144.5) and 140 (138.5) exactly on the line
    150.5 - 0.15 * (k - 60): the major line of the move, and the latest swing high at 140."""
    pts = [(0, 100), (60, 150), (80, 130), (100, 144), (120, 128), (140, 138)] + list(tail)
    return _bump(bars_from(pts), (60, 100, 140))


def test_v8_the_primary_line_runs_from_the_major_high_through_the_lower_highs_and_its_continuation_is_not_redrawn():
    """v8 fix round (judge 12/07, SKE): a swing line out of the primary's last touch at nearly the primary's slope is
    the primary extended, so one line is drawn, not two stacked ones."""
    S, ctx, marks = run(_staircase())
    assert [(m["id"], m["detail"]["tier"]) for m in marks] == [("trend:%s:resistance" % S.t(60), "primary")]
    prim = marks[0]
    assert (prim["label"], prim["status"], prim["dash"]) == ("Downtrend line", "active", False)
    assert prim["pts"] == [{"d": S.t(60), "p": 150.5}, {"d": S.t(140), "p": 138.5}]
    assert prim["detail"]["touches"] == [S.t(60), S.t(100), S.t(140)]
    assert "a close over it breaks it" in prim["hover"]["text"]
    # control: with the continuation rule off, the same swing line is there to be dropped
    S2 = C.build(_staircase())
    V = T._View(S2, C.make_ctx(S2, "TEST"))
    sw = T._hand_line(V, "resistance", 140)
    prim_line = T._hand_line(V, "resistance", 60)
    assert sw is not None and T._hand_off(sw, prim_line) and T._hand_dup(V, sw, prim_line)


def test_v8_a_flat_range_top_is_a_resistance_line():
    """v8 fix round (TSLA 470, BE 303): the team draws a range top with the trendline tool; three tests over 40 bars."""
    S, ctx, marks = run(bars_from([(0, 100), (60, 150), (70, 140), (80, 150), (90, 141), (100, 150), (110, 142),
                                   (116, 147)]))
    flat = [m for m in marks if m["label"] == "Resistance line"]
    assert len(flat) == 1 and flat[0]["status"] == "active"
    assert flat[0]["detail"]["touches"] == [S.t(60), S.t(80), S.t(100)]
    assert flat[0]["pts"] == [{"d": S.t(60), "p": 150.3}, {"d": S.t(100), "p": 150.3}]
    assert not [m for m in marks if m["label"] == "Downtrend line"]   # no ruler cut through the equal highs


def test_v8_a_swing_high_that_does_not_dominate_its_left_is_not_a_swing_origin(monkeypatch):
    monkeypatch.setattr(T, "HAND_SWING_LEFT", 50)                      # bar 140 dominates only 40 bars on its left
    S, ctx, marks = run(_staircase())
    assert [(m["id"], m["detail"]["tier"]) for m in marks] == [("trend:%s:resistance" % S.t(60), "primary")]


def test_v8_no_rising_primary_line_from_a_major_low():
    S, ctx, marks = run(mirror(_staircase()))
    assert not [m for m in marks if m["role"] == "support"]           # the team draws rising lines only on the leg


def test_v8_a_broken_primary_line_is_kept_dashed_to_the_break_then_dropped(monkeypatch):
    bars = _staircase(tail=((155, 126), (165, 137.8), (175, 136)))   # closes over the line from 8/19, under 138.5
    S, ctx, marks = run(bars)
    prim = [m for m in marks if m["id"] == "trend:%s:resistance" % S.t(60)]
    assert prim and (prim[0]["status"], prim[0]["dash"], prim[0]["ext_to"]) == ("broken", True, S.t(163))
    assert prim[0]["detail"]["extend_bars"] == 0
    monkeypatch.setattr(T, "HAND_BROKEN_KEEP", 5)                      # 12 bars since the break
    S, ctx, marks = run(bars)
    assert not [m for m in marks if m["id"] == "trend:%s:resistance" % S.t(60)]


def _rising_leg(end):
    """A low at bar 30 (99.7) and higher lows at 45 and 60 on the line 99.7 + 0.3 * (k - 30); the last close `end`."""
    b = bars_from([(0, 130), (30, 100), (38, 112), (45, 104.5), (52, 116), (60, 109.0), (66, end)])
    for k, v in ((30, 99.7), (45, 104.2), (60, 108.7)):
        b[k]["l"] = v
    return b


def test_v8_a_rising_line_is_drawn_only_while_price_is_on_it():
    S, ctx, marks = run(_rising_leg(111.5))                           # one ATR over the line
    up = [m for m in marks if m["role"] == "support"]
    assert [(m["id"], m["label"], m["detail"]["tier"]) for m in up] == [
        ("trend:%s:support" % S.t(30), "Uptrend line", "swing")]
    assert up[0]["pts"][0] == {"d": S.t(30), "p": 99.7} and S.t(60) in up[0]["detail"]["touches"]
    S, ctx, marks = run(_rising_leg(124.0))                           # price has run away from it
    assert not [m for m in marks if m["role"] == "support"]


def _breakout(extra=()):
    """Lower highs on 150.5 - 0.15 * (k - 60) at 60, 80 and 100; price breaks the line on 6/17 (bar 118) and takes out
    the 60 high at bar 126."""
    pts = [(0, 100), (60, 150), (70, 138), (80, 147), (90, 136), (100, 144), (110, 134), (126, 151.5), (127, 151)]
    return _bump(bars_from(pts + list(extra)), (60, 80, 100))


def test_v8_the_line_price_just_broke_out_of_is_drawn_dashed_until_it_is_old():
    S, ctx, marks = run(_breakout())
    bo = [m for m in marks if m["id"] == "trend:%s:resistance" % S.t(60)]
    assert bo and (bo[0]["status"], bo[0]["dash"], bo[0]["ext_to"]) == ("broken", True, S.t(118))
    assert bo[0]["detail"]["touches"] == [S.t(60), S.t(80), S.t(100)]
    assert "broke out" in bo[0]["hover"]["title"]
    S, ctx, marks = run(_breakout(extra=((152, 149),)))                # 34 bars after the break (r13 keep: 30)
    assert not [m for m in marks if m["id"] == "trend:%s:resistance" % S.t(60)]


def _flag():
    """A rise to 150 at bar 60, then a falling flag: highs on one line, lows (from bar 62) on a parallel, three each."""
    return bars_from([(0, 100), (60, 150), (62, 145), (66, 148), (70, 142), (74, 145), (78, 139), (82, 142),
                      (84, 140.5)])


def test_v8_a_young_falling_swing_line_with_lows_on_a_lower_rail_is_a_flag(monkeypatch):
    S, ctx, marks = run(_flag())
    fl = [m for m in marks if m["type"] == "channel"]
    assert [(m["id"], m["label"], m["status"]) for m in fl] == [
        ("trend:%s:resistance:channel" % S.t(60), "Falling channel", "active")]
    assert fl[0]["pts"][0] == {"d": S.t(60), "p": 150.3} and fl[0]["pts2"][0] == {"d": S.t(62), "p": 144.7}
    assert len(fl[0]["detail"]["touches"]["opposite"]) >= 3
    monkeypatch.setattr(T, "HAND_FLAG_TOUCHES_2", 4)                   # a rail under only three lows is not enough
    S, ctx, marks = run(_flag())
    assert [(m["id"], m["type"]) for m in marks] == [("trend:%s:resistance" % S.t(60), "line")]


def test_v8_five_years_of_history_still_draw_the_same_line_fast():
    import time
    pts = [(0, 90), (500, 110), (1000, 100), (1060, 150), (1080, 130), (1100, 144), (1120, 128), (1140, 138),
           (1160, 126), (1175, 131)]
    bars = _bump(bars_from(pts), (1060, 1100, 1140))                   # the staircase after 1000 quiet bars
    t0 = time.time()
    S, ctx, marks = run(bars)
    assert time.time() - t0 < 0.3
    assert [(m["id"], m["detail"]["tier"]) for m in marks] == [("trend:%s:resistance" % S.t(1060), "primary")]
    assert marks[0]["pts"] == [{"d": S.t(1060), "p": 150.5}, {"d": S.t(1140), "p": 138.5}]


# ------------------------------------------------------------------------------------------- v11 line geometry (defect 2)

def _geo_bars(n=60, base=100.0):
    """A flat tape with a 1-point range (ATR ~1): dates d0..d{n-1}, highs base+0.5, lows base-0.5, closes base."""
    dates = ["2025-01-%02d" % (i + 1) if i < 31 else "2025-02-%02d" % (i - 30) for i in range(n)]
    h = [base + 0.5] * n
    l = [base - 0.5] * n
    c = [base] * n
    return dates, h, l, c


def _geo_line(dates, i0, p0, i1, p1, role):
    return {"area": "trend", "type": "line", "role": role, "label": "x",
            "pts": [{"d": dates[i0], "p": p0}, {"d": dates[i1], "p": p1}], "detail": {}}


def test_a_rising_line_on_the_last_two_bars_is_not_drawn_but_a_proved_one_is():
    """Judge 12/08: "uptrend lines anchored on the last 2-3 bars". Two lows, the second one yesterday: unproved. The same
    line with three touches over 20 bars is proved."""
    dates, h, l, c = _geo_bars()
    k = len(dates) - 1
    for i, p in ((k - 8, 96.0), (k - 1, 97.4)):
        l[i] = p
    m = _geo_line(dates, k - 8, 96.0, k - 1, 97.4, "support")
    g = T.line_geometry(m, dates, h, l, c, 1.0)
    assert g["ok"] is False and g["touches"] == 2
    dates, h, l, c = _geo_bars()
    for i, p in ((k - 20, 94.0), (k - 12, 95.6), (k - 4, 97.2)):
        l[i] = p
    m = _geo_line(dates, k - 20, 94.0, k - 4, 97.2, "support")
    g = T.line_geometry(m, dates, h, l, c, 1.0)
    assert g["ok"] is True and g["touches"] >= 3


def test_the_short_falling_trigger_line_off_the_latest_swing_high_is_drawn_an_old_short_one_is_not():
    """The trigger exception (defect 4): a 2-touch falling line from the latest swing high (8 bars back) that price is
    pressing is drawn; the same 2-touch, 6-bar line from a high 40 bars back is not."""
    dates, h, l, c = _geo_bars()
    k = len(dates) - 1
    h[k - 8], h[k - 3] = 104.0, 102.5
    c[k] = 100.4                                                       # 1.2 under the line today: pressing it
    m = _geo_line(dates, k - 8, 104.0, k - 3, 102.5, "resistance")
    g = T.line_geometry(m, dates, h, l, c, 1.0)
    assert g["ok"] is True and g["trigger"] is True
    dates, h, l, c = _geo_bars()
    h[k - 40], h[k - 34] = 104.0, 103.0
    c[k] = 95.0
    m = _geo_line(dates, k - 40, 104.0, k - 34, 103.0, "resistance")
    assert T.line_geometry(m, dates, h, l, c, 1.0)["ok"] is True          # 40 bars to today: the span proves it
    m = _geo_line(dates, k - 40, 104.0, k - 34, 103.0, "resistance")
    cut = k - 26                                                       # today = 14 bars after the high: 2 touches, unproved
    assert T.line_geometry(m, dates[:cut + 1], h[:cut + 1], l[:cut + 1], c[:cut + 1], 1.0)["ok"] is False


def test_geometry_filter_keeps_what_it_cannot_judge_and_logs_what_it_drops():
    dates, h, l, c = _geo_bars()
    k = len(dates) - 1
    l[k - 6], l[k - 1] = 96.0, 97.0
    bad = _geo_line(dates, k - 6, 96.0, k - 1, 97.0, "support")
    off = {"area": "trend", "type": "line", "role": "support", "label": "y",
           "pts": [{"d": "2019-01-01", "p": 1.0}, {"d": "2019-02-01", "p": 2.0}], "detail": {}}
    log = []
    assert T.geometry_filter([bad, off], dates, h, l, c, 1.0, log) == [off]
    assert log and "dropped" in log[0]
