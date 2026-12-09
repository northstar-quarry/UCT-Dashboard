"""Chart IQ r17 STRUCTURES round (v6.16): recognition and naming of chart structures, each rule from both sides, on
SYNTHETIC bars and hand-built patterns only (no bars.db, no real market data, no ledger data; the repo is public).

  S1  the bear side: a bear flag at the right edge (a sharp drop, a shallow bounce on a rising floor, price weak) is
      named "Bear flag" (role bear); a bounce that retraced most of the drop, or no drop at all, is not; a bearish
      second beside a bullish base is a different read and ships at the default level (same-role seconds stay level 4)
  S2  one rails namer: two rails converge only over the span BOTH cover (a parallel falling channel is no wedge, a
      converging one is); trend's own two-rail flag is read by pattern.name_from_rails (a wedge when its rails
      converge, its title says so; the label stays "Falling channel"); a channel under a short pattern keeps both
      rails when each is touched twice over 6+ weeks
  S3  a W at the right edge (second low in the last 5 weeks, price over its midpoint) is found from the latest left high
      and beats a falling wedge / descending triangle laid on the same lows; a deep undercut or price under the
      midpoint is no edge W; a W may follow a shallower advance when its left high is near the 52-week high
  S4  a short flag whose top falls and floor rises by 0.04+ ATR per session each is a Pennant (the 0.5-ATR total flat
      band called 5-session pennants "Flag"); a parallel or a flat-floored short flag stays a Flag
"""
from __future__ import annotations

import dataclasses
import datetime
import math

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose as CO
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import pattern as P
from api.services.chart_iq.v6 import trend as TR


# ---- fixtures -------------------------------------------------------------------------------------------------------
def _dates(n):
    d, out = datetime.date(2022, 1, 3), []
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += datetime.timedelta(days=1)
    return out


def _path(*legs, start):
    """Closes along straight legs: _path((100, 150), (92, 8), start=50) = 50 -> 100 in 150 bars, then -> 92 in 8."""
    xs = [float(start)]
    for target, n in legs:
        a = xs[-1]
        xs += [a + (target - a) * (i + 1) / n for i in range(n)]
    return xs


def _bars(closes, vol=1e6, spread=0.006, over=None):
    ds = _dates(len(closes))
    out = []
    for i, c in enumerate(closes):
        c = c * (1 + 0.002 * math.sin(i * 1.7))
        o = out[-1]["c"] if out else c
        b = {"t": ds[i], "o": o, "c": c, "h": max(o, c) * (1 + spread), "l": min(o, c) * (1 - spread), "v": vol}
        b.update((over or {}).get(i, {}))
        out.append(b)
    return out


def _series(bars):
    S = C.build(C.clean(bars))
    return S, C.make_ctx(S, "FIX")


def _run(bars):
    S, ctx = _series(bars)
    return S, ctx, P.find(S, ctx)


def _valid(S, ctx, res):
    dates = {b["t"] for b in S.bars}
    for m in res["marks"] + res.get("extra", []):
        assert K.validate_mark(m, ctx.asof, dates) == [], m


def _cx(S):
    return P._Ctx(S, P.swings(S), False, [])


# ---- S1 the bear side ------------------------------------------------------------------------------------------------
BEAR = _path((100, 150), (74, 12), (81, 9), start=50)        # a 26% drop in 12 sessions, a 9-session bounce (27%)


def test_s1_a_bear_flag_is_named_after_a_sharp_drop_and_a_shallow_bounce():
    S, ctx = _series(_bars(BEAR))
    f = P._edge_bear_flag(_cx(S))
    assert f is not None and f.name == "Bear flag" and f.role == "bear"
    assert f.pivot < S.c[S.n - 1] and len(f.lines) == 2
    S, ctx, res = _run(_bars(BEAR))
    _valid(S, ctx, res)
    labs = [m["label"] for m in res["marks"]]
    assert any(lb.startswith("Bear flag") for lb in labs), labs
    m = next(m for m in res["marks"] if m["label"].startswith("Bear flag"))
    assert m["role"] == "bear" and "breakdown level" in m["hover"]["text"]
    assert K.validate_mark(m, ctx.asof, {b["t"] for b in S.bars}) == []


def test_s1_a_bounce_that_retraced_most_of_the_drop_is_not_a_bear_flag():
    bars = _bars(_path((100, 150), (74, 12), (94, 9), start=50))     # 77% retrace: a V, not a flag
    S, _ = _series(bars)
    assert P._edge_bear_flag(_cx(S)) is None


def test_s1_a_shallow_pullback_is_not_a_bear_flag():
    bars = _bars(_path((100, 150), (94, 12), (96, 9), start=50))     # a 6% dip: no pole
    S, _ = _series(bars)
    assert P._edge_bear_flag(_cx(S)) is None


def test_s1_a_bear_flag_needs_weak_price(monkeypatch):
    S, _ = _series(_bars(BEAR))
    assert P._weak(S, S.n - 1)                                        # under the 21 EMA after the drop
    S2, _ = _series(_bars(_path((100, 150), start=50)))
    assert not P._weak(S2, S2.n - 1)                                  # a steady advance is not weak
    monkeypatch.setattr(P, "_weak", lambda S, k: False)
    assert P._edge_bear_flag(_cx(S)) is None                          # the same drop and bounce, price not weak


def _pat(name, role, k0, k1, pivot):
    p = P.Pattern(name=name, k0=k0, k1=k1, top=pivot * 1.05, pivot=pivot, pivot_k=k0, low=pivot * 0.9, low_k=k0 + 1,
                  long=False, role=role)
    p.path = [(k0, pivot), (k1, pivot)]
    p.pts = [(k0, pivot), (k1, pivot)]
    p.pts2 = [(k0, pivot * 0.9), (k1, pivot * 0.9)]
    return p


def _read_stub(cur, second):
    return lambda S, ctx: {"cur": cur, "hist": [], "events": [], "setup": None, "downtrend": False, "stage4": False,
                           "note": None, "prior": None, "all": [], "second": second, "hist_extra": [],
                           "down_far": None}


def test_s1_a_bearish_second_beside_a_bullish_base_ships_at_the_default_level(monkeypatch):
    S, ctx = _series(_bars(_path((100, 150), (90, 30), start=50)))
    n = S.n
    cur = _pat("Asc. triangle", "bull", n - 30, n - 1, 100.0)
    sec = _pat("Rising wedge", "bear", n - 28, n - 1, 92.0)
    monkeypatch.setattr(P, "read", _read_stub(cur, sec))
    res = P.find(S, ctx)
    assert any(m["label"].startswith("Rising wedge") for m in res["marks"])
    assert not any(m["label"].startswith("Rising wedge") for m in res["extra"])


def test_s1_a_same_role_second_over_the_same_span_stays_level_4(monkeypatch):
    S, ctx = _series(_bars(_path((100, 150), (90, 30), start=50)))
    n = S.n
    cur = _pat("Asc. triangle", "bull", n - 30, n - 1, 100.0)
    sec = _pat("Falling wedge", "bull", n - 28, n - 1, 98.0)
    monkeypatch.setattr(P, "read", _read_stub(cur, sec))
    res = P.find(S, ctx)
    assert not any(m["label"].startswith("Falling wedge") for m in res["marks"])
    assert any(m["label"].startswith("Falling wedge") and m["sens"] == 4 for m in res["extra"])


def test_s1_bear_flag_is_in_the_label_vocabulary():
    assert C.label_ok("pattern", "Bear flag 6d") == []
    assert C.label_ok("pattern", "Bear flag 3w") == []


# ---- S2 one rails namer ----------------------------------------------------------------------------------------------
def _channel(conv, n=60):
    """An advance, then n sessions swinging down a falling path; the swing shrinks by `conv` (0 = parallel rails)."""
    xs = list(_path((100, 150), start=50))
    for i in range(n):
        xs.append(100 - 0.25 * i + 6 * (1 - conv * i / n) * math.sin(2 * math.pi * (i + 4) / 15))
    return xs


def test_s2_a_parallel_falling_channel_is_not_a_wedge():
    S, ctx = _series(_bars(_channel(0.0)))
    e = P._edge_lines(_cx(S))
    assert e is None or e.name != "Falling wedge"
    assert all(p.name != "Falling wedge" for p in P._classic(_cx(S), ctx, ctx.atr))


def test_s2_converging_falling_rails_are_a_falling_wedge():
    S, ctx = _series(_bars(_channel(0.7)))
    e = P._edge_lines(_cx(S))
    assert e is not None and e.name == "Falling wedge"


def _line(side, a, pa, slope, touches):
    return TR.Line(side, a, touches[-1], pa, slope, touches=list(touches))


def test_s2_trend_rails_are_named_by_the_pattern_namer():
    top = _line("resistance", 0, 100.0, -0.5, [0, 10, 20])
    wedge_floor = _line("support", 2, 90.0, -0.15, [2, 12, 22])        # falls slower: the rails converge
    channel_floor = _line("support", 2, 89.0, -0.5, [2, 12, 22])      # parallel
    assert TR.rails_name(top, wedge_floor, 24) == "Falling wedge"
    assert TR.rails_name(top, channel_floor, 24) is None


def _chan_mark(base, opp):
    return {"type": "channel", "label": "Falling channel", "detail": {"touches": {"base": base, "opposite": opp}}}


def test_s2_a_channel_with_two_proved_rails_keeps_both():
    assert CO._proved_rails(_chan_mark(["2024-01-02", "2024-02-20"], ["2024-01-15", "2024-02-28"]))


def test_s2_a_channel_with_a_one_touch_rail_or_a_short_span_is_reduced():
    assert not CO._proved_rails(_chan_mark(["2024-01-02", "2024-02-20"], ["2024-01-15"]))
    assert not CO._proved_rails(_chan_mark(["2024-01-02", "2024-01-20"], ["2024-01-10", "2024-01-25"]))


# ---- S3 double bottom priority ---------------------------------------------------------------------------------------
W_EDGE = [(100, 150), (85, 12), (95, 10), (84.5, 12), (92, 6)]


def test_s3_a_recent_w_at_the_right_edge_is_the_read():
    S, ctx = _series(_bars(_path(*W_EDGE, start=50)))
    w = P._edge_double_bottom(_cx(S))
    assert w is not None and w.name == "Double bottom" and w.state == "forming"
    S, ctx, res = _run(_bars(_path(*W_EDGE, start=50)))
    _valid(S, ctx, res)
    assert res["marks"][0]["label"].startswith("Double bottom")


def test_s3_a_deep_undercut_or_price_under_the_midpoint_is_no_edge_w():
    S, _ = _series(_bars(_path((100, 150), (85, 12), (95, 10), (74, 12), (80, 6), start=50)))
    assert P._edge_double_bottom(_cx(S)) is None                     # a 12% undercut is a new low
    S, _ = _series(_bars(_path((100, 150), (85, 12), (95, 10), (84.5, 12), (86, 6), start=50)))
    assert P._edge_double_bottom(_cx(S)) is None                     # still in the lower half of the W


def test_s3_the_w_beats_a_wedge_only_when_the_floor_runs_through_its_lows():
    S, _ = _series(_bars(_path(*W_EDGE, start=50)))
    w = P._edge_double_bottom(_cx(S))
    a, _, b = w._w
    on = _pat("Falling wedge", "bull", a[0] - 5, S.n - 1, 96.0)
    on.lines = [[(a[0] - 5, 100.0), (S.n - 1, 96.0)], [(a[0], S.l[a[0]]), (b[0], S.l[b[0]])]]
    off = _pat("Falling wedge", "bull", a[0] - 5, S.n - 1, 96.0)
    off.lines = [[(a[0] - 5, 100.0), (S.n - 1, 96.0)], [(a[0], S.l[a[0]] - 10), (b[0], S.l[b[0]] - 10)]]
    assert P._floor_on(on, [a[0], b[0]], S)
    assert not P._floor_on(off, [a[0], b[0]], S)


def test_s3_near_the_52_week_high_both_sides():
    S, _ = _series(_bars(_path((100, 150), (85, 40), start=50)))
    assert P._near_52w(S, S.n - 1)                                   # 15% under the high
    S, _ = _series(_bars(_path((100, 150), (60, 40), start=50)))
    assert not P._near_52w(S, S.n - 1)                               # 40% under it


# ---- S4 pennant per-session slope test -------------------------------------------------------------------------------
def test_s4_a_five_session_pennant_with_small_converging_slopes_is_a_pennant():
    atr, mid, bars = 1.0, 50.0, 5
    flat = P.NR_FLAT_ATR * atr / mid
    pflat = P.NR_PENNANT_BAR * bars * atr / mid
    ru, rd = -0.3 / mid, 0.3 / mid                    # each rail moves 0.06 ATR per session: under the old 0.5 band
    assert P.name_from_rails(ru, rd, 3.0, 2.4, flat, short=True) == "Flag"            # the old reading
    assert P.name_from_rails(ru, rd, 3.0, 2.4, flat, short=True, pflat=pflat) == "Pennant"


def test_s4_a_parallel_or_flat_floored_short_flag_stays_a_flag():
    atr, mid, bars = 1.0, 50.0, 5
    flat = P.NR_FLAT_ATR * atr / mid
    pflat = P.NR_PENNANT_BAR * bars * atr / mid
    assert P.name_from_rails(-0.3 / mid, -0.3 / mid, 3.0, 3.0, flat, short=True, pflat=pflat) == "Flag"
    assert P.name_from_rails(-0.3 / mid, 0.1 / mid, 3.0, 2.6, flat, short=True, pflat=pflat) == "Flag"
