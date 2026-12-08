"""Chart IQ v6, area `pattern` (api/services/chart_iq/v6/pattern.py): chart patterns and setups.

Every fixture is SYNTHETIC (the repo is public: no market data): a price path built from straight legs with a small
deterministic wiggle, shaped to contain the pattern under test. Each rule from lab specs/pattern.md (with its veteran
review) and BUILD-PLAN U4 is pinned: the pattern exists -> it is found at the right price and date; a near miss -> it is
not; the caps; the gates (downtrend, stage 4, the actionable gate); a failed EP is not drawn; no lookahead.
"""
from __future__ import annotations

import dataclasses
import datetime
import math

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import pattern as P


# ---- fixtures -------------------------------------------------------------------------------------------------------
def _dates(n):
    d, out = datetime.date(2023, 1, 2), []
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
    """Daily bars from closes: open = the prior close, high/low 0.6% beyond the body, a +-0.2% wiggle so no two bars tie.
    `over` = {index: {field: value}} for the bars a test shapes by hand (a gap, a breakout, an inside day)."""
    ds = _dates(len(closes))
    out = []
    for i, c in enumerate(closes):
        c = c * (1 + 0.002 * math.sin(i * 1.7))
        o = out[-1]["c"] if out else c
        b = {"t": ds[i], "o": o, "c": c, "h": max(o, c) * (1 + spread), "l": min(o, c) * (1 - spread), "v": vol}
        b.update((over or {}).get(i, {}))
        out.append(b)
    return out


def _append(bars, **kw):
    t = _dates(len(bars) + 1)[-1]
    b = dict({"t": t, "v": 1e6}, **kw)
    return bars + [b]


def _run(bars, ctx_regime=None):
    S = C.build(C.clean(bars))
    ctx = C.make_ctx(S, "FIX")
    if ctx_regime:
        ctx = dataclasses.replace(ctx, regime=dict(ctx.regime, **ctx_regime))
    return S, ctx, P.find(S, ctx)


def _valid(S, ctx, res):
    dates = {b["t"] for b in S.bars}
    for m in res["marks"]:
        assert K.validate_mark(m, ctx.asof, dates) == [], m
        assert m["area"] == "pattern"
    for s in (res["note"], *(res["card"] or {}).values()):
        assert C.check(s) == []


def _one(res, *types):
    got = [m for m in res["marks"] if m["type"] in types]
    assert len(got) == 1, [m["label"] for m in res["marks"]]
    return got[0]


def _setup(res):
    return next((m for m in res["marks"] if m["id"].startswith("pattern:setup:")), None)


def _ep(res):
    return next((m for m in res["marks"] if m["id"].startswith("pattern:ep:")), None)


def _with_stage4(today_only):
    """Force the stage-4 gate: on the as-of bar only (one close under the 200-day) or on every bar."""
    real = C.regime

    def fake(S, k=None):
        r = real(S, k)
        return dict(r, stage4=True) if not today_only or k is None or k == S.n - 1 else r
    return real, fake


ADVANCE = _path((96, 150), start=50)                       # +92% over 30 weeks: the prior advance a base needs
# an AAPL-like flat top: a first high at 98, the highest high (100) three weeks later, a shallow second dip, rebuilt
FLAT = ADVANCE + _path((90, 7), (98, 9), (91, 8), (100, 9), (93, 7), (98, 5), start=96)[1:]
CUP_ADV = _path((100, 150), start=50)
CUP = CUP_ADV + _path((88, 8), (80, 8), (76, 6), (75.5, 6), (77, 6), (82, 8), (90, 8), (96, 6), start=100)[1:]
# the same depth and length, but the left side breaks down: one close-to-close drop of 12%
CRASH = CUP_ADV + _path((99, 3), (87, 1), (80, 8), (76, 6), (75.5, 6), (77, 6), (82, 8), (90, 8), (96, 6), start=100)[1:]
# a W late in a base: lip ~90, low 1 ~78, middle peak ~88, low 2 ~77 (a shakeout under low 1), right side back to 86
W = CUP_ADV + _path((90, 15), (84, 6), (90, 6), (78, 6), (88, 8), (77, 8), (86, 6), start=100)[1:]
DOWN = CUP_ADV + _path((60, 200), start=100)
EP_ADV = _path((80, 150), start=50)
EP_BAR = {150: {"o": 92.0, "c": 95.0, "h": 96.0, "l": 91.5, "v": 5e6}}      # +15% open on 5x volume, held the close
PEG = EP_ADV + [95, 97, 96.5, 95.8, 96.2, 96.8, 96.9]                       # a 6-day flag right after the EP
FAILED_EP = EP_ADV + [95, 93, 90, 88, 86, 85, 84]                           # the gap is given back: closes under 91.5


# ---- shapes: found where they are -----------------------------------------------------------------------------------
def test_flat_base_is_one_base_from_the_first_high_with_the_pivot_at_the_highest_high():
    S, ctx, res = _run(_bars(FLAT))
    _valid(S, ctx, res)
    box = _one(res, "box", "bowl", "w")
    piv = _one(res, "pivot")
    assert box["type"] == "box" and box["label"].startswith("Flat base ")
    d = box["detail"]
    assert d["name"] == "Flat base" and d["state"] == "forming" and d["clean"]
    # the flat-top extension: the base starts at the earlier high (bar 166, ~98) not at the pivot bar (bar 183, ~100)
    idx = S.idx()
    assert idx[d["start"]] < idx[d["pivot_d"]]
    assert 160 <= idx[d["start"]] < 172 and S.h[idx[d["start"]]] == max(S.h[160:172])
    assert idx[d["pivot_d"]] > 175 and S.h[idx[d["pivot_d"]]] == max(S.h[150:])
    assert piv["price"] == C.rp(max(S.h[150:]))
    assert piv["label"] == C.pivot_label(piv["price"]) and piv["tag"] is True
    assert d["depth_pct"] <= 15
    assert d["buy_zone"] == [piv["price"], C.rp(max(S.h[150:]) * 1.05)]
    # only one shape: no chain of flags
    assert sum(1 for m in res["marks"] if m["type"] in ("box", "bowl", "w")) == 1
    assert res["note"] is None


def test_flat_base_box_geometry_is_top_and_bottom_edges():
    S, ctx, res = _run(_bars(FLAT))
    box = _one(res, "box")
    d = box["detail"]
    assert [q["p"] for q in box["pts"]] == [d["pivot"], d["pivot"]]
    assert [q["p"] for q in box["pts2"]] == [d["low"], d["low"]]
    assert box["pts"][0]["d"] == box["pts2"][0]["d"] == d["start"]
    assert not box.get("dash")


def test_a_rising_channel_is_not_a_flat_base():
    # the same advance, then 40 bars that climb steadily inside a 12% band: an up-channel, not a base (FLAT_RISE)
    ch = ADVANCE + [96 + 0.25 * i - 3 * (i % 8 >= 4) for i in range(1, 41)]
    S, ctx, res = _run(_bars(ch))
    _valid(S, ctx, res)
    assert not any(m["label"].startswith("Flat base") for m in res["marks"])
    k0, k1 = S.n - 40, S.n - 1
    assert P._rise(S, k0, k1, max(S.h[k0:]), min(S.l[k0:])) > P.FLAT_RISE


def test_cup_is_a_bowl_from_the_lip_with_the_pivot_at_the_lip():
    S, ctx, res = _run(_bars(CUP))
    _valid(S, ctx, res)
    bowl = _one(res, "bowl", "box", "w")
    assert bowl["type"] == "bowl" and bowl["label"].startswith("Cup ")
    lip = S.idx()[bowl["detail"]["start"]]
    assert 140 <= lip < 160 and S.h[lip] == max(S.h[140:160])                 # the lip is the top of the advance
    assert bowl["detail"]["pivot"] == C.rp(S.h[lip]) == _one(res, "pivot")["price"]
    assert bowl["detail"]["low"] == C.rp(min(S.l[150:]))
    assert S.l[S.idx()[bowl["detail"]["low_d"]]] == min(S.l[150:])


def test_bowl_curve_sits_under_the_lows_and_touches_the_low():
    S, ctx, res = _run(_bars(CUP))
    bowl = _one(res, "bowl")
    idx = S.idx()
    pts = [(idx[q["d"]], q["p"]) for q in bowl["pts"]]
    k0, rk = pts[0][0], pts[-1][0]
    assert pts[0][1] == C.rp(S.h[k0]) and pts[-1][1] == C.rp(S.h[rk])         # pinned at the lip and the rim
    xs = list(range(k0 + 1, rk))
    ys = P.bowl_curve(pts, xs)
    for j, y in zip(xs, ys):
        assert y <= S.l[j] + P.BOWL_TOL_ATR * S.atr[j] + 1e-6, (S.t(j), y, S.l[j])
    dense = P.bowl_curve(pts, [k0 + i * (rk - k0) / 2000 for i in range(2001)])
    assert min(dense) == pytest.approx(bowl["detail"]["low"], abs=0.01)


def test_bowl_curve_is_monotone_between_points():
    pts = [(0, 10.0), (3, 6.0), (5, 5.0), (9, 5.5), (12, 9.0)]
    xs = [i / 10 for i in range(121)]
    ys = P.bowl_curve(pts, xs)
    lo = ys.index(min(ys))
    assert all(a >= b - 1e-12 for a, b in zip(ys[:lo], ys[1:lo + 1]))
    assert all(a <= b + 1e-12 for a, b in zip(ys[lo:], ys[lo + 1:]))
    assert min(ys) == pytest.approx(5.0)


def test_a_crash_on_the_left_side_is_not_a_cup():
    S, ctx, res = _run(_bars(CRASH))
    _valid(S, ctx, res)
    assert not any(m["type"] == "bowl" for m in res["marks"])
    assert not any(m["label"].startswith("Cup") for m in res["marks"])
    assert P._crash(S, 150, S.n - 1)


def test_double_bottom_is_drawn_from_its_own_lip():
    S, ctx, res = _run(_bars(W))
    _valid(S, ctx, res)
    w = _one(res, "w", "box", "bowl")
    assert w["type"] == "w" and w["label"].startswith("Double bottom ")
    assert len(w["pts"]) == 5
    idx = S.idx()
    ks = [idx[q["d"]] for q in w["pts"]]
    assert ks == sorted(ks)
    lip, l1, mid, l2, rr = ks
    # the W's lip is its own swing high (~90, bar ~171), not the base's left high (100, bar 150)
    assert lip > 150 + 15 and S.h[lip] < 0.95 * max(S.h[140:160])
    assert w["detail"]["start"] == S.t(lip)
    # the lows are the base's lows, the second one undercuts the first; the pivot is the middle peak
    assert S.l[l2] < S.l[l1] and S.l[l2] == min(S.l[150:])
    assert _one(res, "pivot")["price"] == C.rp(S.h[mid]) == w["detail"]["pivot"]
    assert rr == max(range(l2, S.n), key=lambda j: S.h[j])
    # the label counts weeks from the W's lip, not from the base start
    assert w["label"] == C.pattern_label("Double bottom", S.n - 1 - lip + 1)


def test_base_is_unnamed_dashed_and_labelled_without_depth():
    S, ctx, res = _run(_bars(CRASH))
    box = _one(res, "box")
    assert box["label"].startswith("Base ") and box["dash"] is True
    assert "%" not in box["label"] and "-" not in box["label"]
    assert box["detail"]["clean"] is False


# ---- gates: nothing drawn, and the note says why --------------------------------------------------------------------
def test_downtrend_draws_nothing_and_says_so():
    S, ctx, res = _run(_bars(DOWN))
    assert ctx.regime["downtrend"]
    assert res["marks"] == []
    assert res["note"] == P.NOTE_DOWNTREND


def test_stage4_draws_no_base():
    real, fake = _with_stage4(today_only=False)            # stage 4 today and yesterday (STAGE4_CLOSES)
    try:
        C.regime = fake
        S, ctx, res = _run(_bars(FLAT))
    finally:
        C.regime = real
    assert res["marks"] == []
    assert res["note"] == P.NOTE_STAGE4


def test_stage4_still_allows_a_peg_flag():
    real, fake = _with_stage4(today_only=False)
    try:
        C.regime = fake
        S, ctx, res = _run(_bars(PEG, over=EP_BAR))
    finally:
        C.regime = real
    assert ctx.regime["stage4"]
    assert any(m["label"].startswith("PEG flag ") for m in res["marks"])


def test_a_base_whose_right_side_is_not_built_is_not_drawn():
    # a 10% flat base whose right side is only ~30% rebuilt (93 against a 100.5 pivot and a ~89.5 low). The regime is
    # pinned to "not a downtrend" so the ACTIONABLE gate is what is tested, not the downtrend gate.
    near = CUP_ADV + _path((90, 10), (94, 8), (90.5, 8), (93, 4), start=100)[1:]
    S, ctx, res = _run(_bars(near), ctx_regime={"downtrend": False, "state": "sideways", "stage4": False})
    assert P.pick_current(S, P._lows(S), None)[0] is not None            # the base exists ...
    assert res["marks"] == []                                            # ... but is not drawn
    assert res["note"] == P.NOTE_NONE
    built = CUP_ADV + _path((90, 10), (94, 8), (90.5, 8), (98.5, 6), start=100)[1:]
    S, ctx, res = _run(_bars(built))                                     # rebuilt: drawn
    assert _one(res, "box")["label"].startswith("Flat base ")


def test_short_history_uses_the_20ema_downtrend_fallback():
    closes = _path((60, 40), start=100)                     # 41 bars straight down: no 50-day yet
    S, ctx, res = _run(_bars(closes))
    assert S.s50[S.n - 1] is None
    assert res["marks"] == [] and res["note"] == P.NOTE_DOWNTREND


def test_floor_chart_of_ten_bars_does_not_crash():
    S, ctx, res = _run(_bars(_path((12, 9), start=10)))
    assert res["marks"] == [] and res["note"] == P.NOTE_NONE


# ---- the episodic pivot ---------------------------------------------------------------------------------------------
def test_held_ep_and_peg_flag():
    S, ctx, res = _run(_bars(PEG, over=EP_BAR))
    _valid(S, ctx, res)
    ep = _ep(res)
    assert ep is not None and ep["label"] == "EP" and ep["d0"] == S.t(150) and ep["at"] == "low"
    assert ep["yields_to"] == [C.mark_id("gap", S.t(150))]                    # C3: the gap band owns the gap day
    assert ep["detail"]["gap_pct"] == pytest.approx(100 * (92.0 / S.c[149] - 1), abs=0.1)
    assert ep["priority"] < min(m["priority"] for m in res["marks"] if m is not ep)
    flag = _one(res, "box")
    assert flag["label"] == "PEG flag 6d"
    assert flag["detail"]["after_ep"] == S.t(150)
    assert _one(res, "pivot")["price"] == C.rp(max(S.h[151:]))


def test_failed_ep_is_not_drawn():
    S, ctx, res = _run(_bars(FAILED_EP, over=EP_BAR))
    assert _ep(res) is None
    assert any(not e["held"] for e in P.episodic_pivots(S))       # it was a gap, but it was given back


def test_a_gap_that_fades_under_half_is_not_an_ep():
    over = {150: {"o": 92.0, "c": 85.0, "h": 92.5, "l": 84.8, "v": 5e6}}   # opened +15%, closed only +6%: under half
    S, ctx, res = _run(_bars(EP_ADV + [85, 86, 85.5, 86], over=over))
    assert P.episodic_pivots(S) == [] and _ep(res) is None


def test_a_gap_on_ordinary_volume_is_not_an_ep():
    over = {150: dict(EP_BAR[150], v=2e6)}                                 # 2x volume, under EP_VOL
    S, ctx, res = _run(_bars(PEG, over=over))
    assert P.episodic_pivots(S) == [] and _ep(res) is None


def test_ipo_ep_uses_the_volume_available():
    closes = _path((30, 14), start=20) + [35, 36, 37, 38, 39, 40, 41, 40, 39.5, 40.2, 40.8, 41.2, 41.0, 41.3]
    over = {15: {"o": 33.5, "c": 35.0, "h": 35.5, "l": 33.2, "v": 6e6}}
    S, ctx, res = _run(_bars(closes, over=over))
    assert S.av50[15] is None                                             # no 50-day volume at bar 15
    ep = _ep(res)
    assert ep is not None and ep["d0"] == S.t(15)
    assert ep["detail"]["vol_x"] == pytest.approx(6.0, abs=0.01)


# ---- setups ---------------------------------------------------------------------------------------------------------
def _flat_breakout(vol=3e6):
    b = _bars(FLAT)
    piv = max(x["h"] for x in b[150:])
    return _append(b, o=b[-1]["c"], c=piv * 1.02, h=piv * 1.03, l=b[-1]["c"] * 0.998, v=vol), piv


def test_breakout_setup_and_buy_zone_state():
    b, piv = _flat_breakout()
    S, ctx, res = _run(b)
    _valid(S, ctx, res)
    box = _one(res, "box")
    assert box["detail"]["state"] == "buy zone" and box["detail"]["breakout_d"] == ctx.asof
    assert box["status"] == "confirmed"
    x = _setup(res)
    assert x["label"] == "Breakout" and x["d0"] == ctx.asof and not x["detail"]["light_volume"]
    assert "light volume" not in x["hover"]["text"]


def test_breakout_on_light_volume_says_so_in_the_hover_only():
    b, piv = _flat_breakout(vol=1.1e6)
    S, ctx, res = _run(b)
    x = _setup(res)
    assert x["label"] == "Breakout" and x["detail"]["light_volume"] and "light volume" in x["hover"]["text"]


def test_breakout_retest_holding_the_20ema():
    b, piv = _flat_breakout()
    for f in (1.004, 0.995, 0.99, 0.985):          # four sessions later (the Breakout mark has aged out of the last 3)
        b = _append(b, o=b[-1]["c"], c=piv * f, h=piv * (f + 0.008), l=piv * (f - 0.006), v=1e6)
    S, ctx, res = _run(b)
    _valid(S, ctx, res)
    assert S.c[-1] >= S.e20[-1]
    assert _one(res, "box")["detail"]["state"] == "retest"
    x = _setup(res)
    assert x["label"] == "Breakout retest" and x["detail"]["trigger"] == C.rp(piv)


def test_a_close_8pct_under_the_pivot_fails_the_breakout():
    b, piv = _flat_breakout()
    b = _append(b, o=b[-1]["c"], c=piv * 0.91, h=piv * 0.99, l=piv * 0.905, v=1e6)
    S, ctx, res = _run(b)
    assert not any(m["type"] == "box" and m["detail"].get("breakout_d") for m in res["marks"])


def test_inside_day_at_the_top_of_the_base():
    b = _bars(FLAT)
    p = b[-1]
    b = _append(b, o=p["c"], c=p["c"] * 1.001, h=p["h"] * 0.998, l=p["l"] * 1.003, v=8e5)
    S, ctx, res = _run(b)
    _valid(S, ctx, res)
    x = _setup(res)
    assert x["label"] == "Inside day" and x["d0"] == ctx.asof
    assert x["detail"]["trigger"] == C.rp(S.h[-1]) and x["detail"]["invalid"] == C.rp(S.l[-1])


def test_pocket_pivot_under_the_pivot():
    b = _bars(FLAT)
    p = b[-1]
    b = _append(b, o=p["c"], c=p["c"] * 1.012, h=p["c"] * 1.016, l=p["c"] * 0.998, v=3e6)
    S, ctx, res = _run(b)
    x = _setup(res)
    assert S.c[-1] < _one(res, "pivot")["price"]
    assert x["label"] == "Pocket pivot"


def test_no_setup_without_a_pattern_or_ep():
    S, ctx, res = _run(_bars(DOWN))
    assert P.best_setup(S, None, []) is None and _setup(res) is None


# ---- flag geometry: a channel only with two touches on each line ----------------------------------------------------
def _flag_series(lows):
    hs = [100 - 0.5 * j for j in range(len(lows))]
    bars = [{"t": t, "o": (h + l) / 2, "c": (h + l) / 2, "h": h, "l": l, "v": 1e6}
            for t, h, l in zip(_dates(len(lows)), hs, lows)]
    return C.build(bars)


def test_flag_channel_needs_two_touches_on_the_lower_line():
    line = [95 - 0.5 * j for j in range(12)]
    two = [x if j in (4, 10) else x + 2.5 for j, x in enumerate(line)]
    g = P._flag_geom(_flag_series(two), 0, 11)
    assert g["sloped"] and g["pts"][0][1] > g["pts"][1][1]
    assert g["pts2"][1][1] == pytest.approx(line[11], abs=1e-6)
    one = [x if j == 10 else x + 2.5 for j, x in enumerate(line)]
    g = P._flag_geom(_flag_series(one), 0, 11)
    assert not g["sloped"]
    assert g["pts"][0][1] == g["pts"][1][1] == 100 and g["pts2"][0][1] == g["pts2"][1][1] == min(one)


def test_short_flag_is_a_box():
    line = [95 - 0.5 * j for j in range(6)]
    g = P._flag_geom(_flag_series(line), 0, 5)
    assert not g["sloped"]


# ---- caps, labels, ids ----------------------------------------------------------------------------------------------
def test_at_most_one_of_each_mark_and_ranked():
    for closes, over in ((FLAT, None), (CUP, None), (W, None), (PEG, EP_BAR)):
        S, ctx, res = _run(_bars(closes, over=over))
        ms = res["marks"]
        assert len(ms) <= 4
        kinds = [m["type"] if m["type"] in ("box", "bowl", "w", "pivot") else m["id"].split(":")[1] for m in ms]
        assert len([k for k in kinds if k in ("box", "bowl", "w")]) <= 1
        assert kinds.count("pivot") <= 1 and kinds.count("setup") <= 1 and kinds.count("ep") <= 1
        assert [m["priority"] for m in ms] == sorted((m["priority"] for m in ms), reverse=True)
        assert len({m["id"] for m in ms}) == len(ms)


def test_composer_caps_the_area_at_three_and_drops_the_ep_first():
    b = _bars(PEG, over=EP_BAR)
    piv = max(x["h"] for x in b[151:])
    b = _append(b, o=b[-1]["c"], c=piv * 1.02, h=piv * 1.03, l=b[-1]["c"] * 0.998, v=3e6)
    S, ctx, res = _run(b)
    assert len(res["marks"]) == 4 and _ep(res) is not None and _setup(res)["label"] == "Breakout"
    pay = compose.analyze("FIX", bars=b)
    got = pay["areas"]["pattern"]
    assert len(got) == C.BUDGET["desktop"]["pattern"] == 3
    assert not any(m["id"].startswith("pattern:ep:") for m in got)
    assert K.area_cap("pattern", got) == []


def test_labels_are_in_the_closed_vocabulary():
    cases = [(FLAT, None), (CUP, None), (CRASH, None), (W, None), (PEG, EP_BAR)]
    for closes, over in cases:
        S, ctx, res = _run(_bars(closes, over=over))
        for m in res["marks"]:
            assert C.label_ok("pattern", m["label"]) == [], m["label"]
            assert len(m["label"]) <= C.LABEL_MAX
            if m["type"] == "marker":
                assert m["label"] in C.SETUP_LABELS
    assert P.label(P.Pattern("Cup with handle", 0, 29, 1, 1, 0, 1, 0, 0.2)) == "Cup w/ handle 6w"


def test_hover_text_never_says_stop_or_target():
    b, piv = _flat_breakout()
    for bars in (b, _bars(PEG, over=EP_BAR), _bars(CUP), _bars(W)):
        S, ctx, res = _run(bars)
        for m in res["marks"]:
            assert C.check(m["hover"]["title"]) == [] and C.check(m["hover"]["text"]) == []
            assert len(m["hover"]["text"]) <= K.HOVER_TEXT_MAX


def test_ids_are_stable_day_to_day():
    b = _bars(FLAT)
    b = _append(b, o=b[-1]["c"], c=b[-1]["c"] * 1.002, h=b[-1]["c"] * 1.006, l=b[-1]["c"] * 0.996, v=9e5)
    ids = []
    for n in (len(b) - 2, len(b) - 1, len(b)):
        S, ctx, res = _run(b[:n])
        ids.append(sorted(m["id"] for m in res["marks"] if m["type"] in ("box", "pivot")))
    assert ids[0] == ids[1] == ids[2] and len(ids[0]) == 2


# ---- no lookahead ---------------------------------------------------------------------------------------------------
def test_no_lookahead_results_on_a_prefix_ignore_later_bars():
    b, piv = _flat_breakout()
    wild = b + [dict(b[-1], t=t, c=b[-1]["c"] * 3, h=b[-1]["c"] * 3.1) for t in _dates(len(b) + 5)[len(b):]]
    for n in range(len(b) - 12, len(b) + 1):
        S, ctx, res = _run(b[:n])
        S2, ctx2, res2 = _run(wild[:n])
        assert res == res2
        _valid(S, ctx, res)
        for m in res["marks"]:
            for key in ("d0", "d1"):
                assert m.get(key) is None or m[key] <= ctx.asof
    # point in time: the day before the breakout the base is still forming; on the breakout day it is in the buy zone
    assert _one(_run(b[:-1])[2], "box")["detail"]["state"] == "forming"
    assert _one(_run(b)[2], "box")["detail"]["state"] == "buy zone"


def test_find_is_pure():
    b = _bars(PEG, over=EP_BAR)
    S = C.build(C.clean(b))
    snap = (list(S.c), list(S.h), list(S.l), [dict(x) for x in S.bars])
    ctx = C.make_ctx(S, "FIX")
    r1 = P.find(S, ctx)
    r2 = P.find(S, ctx)
    assert r1 == r2
    assert snap == (list(S.c), list(S.h), list(S.l), [dict(x) for x in S.bars])


# ---- veteran check 2026-12-07: what a trader disputed on real charts, pinned on synthetic shapes ---------------------
# a peak bar (high 101) and, the next bar, a lower high (100); a 55-bar base under them; then a close of 100.5: over the
# lower high, under the peak, and over the prior 40-session high (IWM 2026-04-15: a "breakout" over 269.05 under 271.60)
SPIKE = ADVANCE + _path((98, 4), start=96)[1:] + [99.5, 99.2] + _path((88, 15), (87, 20), (98.5, 18), start=99.2)[1:]
SPIKE_OVER = {154: {"h": 101.0}, 155: {"h": 100.0}}


def test_the_base_starts_at_the_peak_bar_not_the_lower_high_after_it():
    b = _bars(SPIKE, over=SPIKE_OVER)
    b = _append(b, o=b[-1]["c"], c=100.5, h=100.7, l=b[-1]["c"] * 0.998, v=2e6)
    S, ctx, res = _run(b)
    _valid(S, ctx, res)
    assert P._is_breakout_bar(S, S.n - 1)                                  # a 40-session-high close ...
    assert P._shadowed(S, 155) and not P._shadowed(S, 154)
    piv = _one(res, "pivot")
    assert piv["price"] == 101.0 and piv["d0"] == S.t(154)                 # ... but the pivot is the peak, not cleared
    assert _one(res, "box", "bowl", "w")["detail"]["state"] == "forming"
    assert _setup(res) is None or _setup(res)["label"] != "Breakout"


# base 1: a peak at 100, a 10% dip, a breakout to 103 that has held over 100 for 16 sessions, a new high 104 (within the
# 4% flat-top tolerance of 100) and a shelf under it: base on base, not one box from the first peak (IWM 2026-05-06)
BOB = ADVANCE + _path((100, 4), (98, 4), (100, 4), (91, 6), (90.5, 20), (98, 8), (102.5, 3), (101.5, 4), (104, 3),
                      (102, 4), (103, 3), start=96)[1:]


def test_the_flat_top_extension_stops_at_a_pivot_price_cleared_and_held():
    S, ctx, res = _run(_bars(BOB))
    _valid(S, ctx, res)
    k0 = max(range(S.n - 12, S.n), key=lambda j: S.h[j])                  # the shelf's high (~104)
    old = max(range(150, 160), key=lambda j: S.h[j])                      # base 1's peak (~100)
    assert S.h[old] >= S.h[k0] * (1 - P.FLAT_TOL)                          # in the flat-top tolerance ...
    assert P._cleared(S, old, k0, S.n - 1)                                 # ... but closed over and held since
    assert P._flat_extend(S, k0, S.n - 1) > old
    idx = S.idx()
    for m in res["marks"]:
        if m["type"] in ("box", "bowl", "w"):
            assert idx[m["detail"]["start"]] > old, m["label"]


# a W whose lip is the base's left high (100): low 1 84, middle peak 93, low 2 83.5 (a shakeout), right side to 91; then
# a close over the middle peak whose HIGH tops the lip (TSLA 2026-11-30: the W left the staircase for a day)
W_LIP = CUP_ADV + _path((84, 10), (93, 8), (83.5, 8), (91, 8), start=100)[1:]


def test_a_breakout_over_a_w_pivot_whose_high_tops_the_lip_keeps_the_w():
    b = _bars(W_LIP)
    lip = max(x["h"] for x in b[140:160])
    b = _append(b, o=b[-1]["c"] * 1.005, c=96.0, h=lip + 0.6, l=b[-1]["c"] * 1.003, v=3e6)
    S, ctx, res = _run(b)
    _valid(S, ctx, res)
    assert not P._is_breakout_bar(S, S.n - 1)                              # not a 40-session high close
    w = _one(res, "w", "box", "bowl")
    assert w["type"] == "w" and w["detail"]["state"] == "buy zone" and w["detail"]["breakout_d"] == ctx.asof
    assert _setup(res)["label"] == "Breakout"
    # the day before, the same W, forming, with the same pivot (the regime pinned: the gate is not what is tested)
    S1, ctx1, res1 = _run(b[:-1], ctx_regime={"downtrend": False, "state": "sideways"})
    assert _one(res1, "w")["detail"]["state"] == "forming"
    assert _one(res1, "pivot")["price"] == _one(res, "pivot")["price"]


def test_a_wick_over_the_pivot_without_a_close_over_it_keeps_the_base():
    b = _bars(FLAT)
    S0, ctx0, res0 = _run(b)
    piv = _one(res0, "pivot")["price"]
    b = _append(b, o=b[-1]["c"], c=piv * 0.985, h=piv * 1.012, l=b[-1]["c"] * 0.995, v=2e6)   # APP 2026-11-30
    S, ctx, res = _run(b)
    _valid(S, ctx, res)
    box = _one(res, "box")
    assert box["label"].startswith("Flat base ") and box["detail"]["state"] == "forming"
    assert _one(res, "pivot")["price"] == piv and box["d1"] == ctx.asof


def test_stage4_draws_no_base_after_two_sessions_and_one_close_under_is_not_enough():
    real = C.regime
    try:
        C.regime = _with_stage4(today_only=True)[1]
        S, ctx, res = _run(_bars(FLAT))
        assert ctx.regime["stage4"]
        assert _one(res, "box")["label"].startswith("Flat base ")          # CELH 2026-12-02, TSLA 2026-11-25
        C.regime = _with_stage4(today_only=False)[1]
        S, ctx, res = _run(_bars(FLAT))
        assert res["marks"] == [] and res["note"] == P.NOTE_STAGE4
    finally:
        C.regime = real


# a peak at 100; 6 sessions later, after a pullback to 95, a lower high (~98); then a 22% cup whose right side reaches
# 80% of the depth from the lower high but not from the peak (SMH 2026-10-02: a cup from the lower lip, the pivot moved
# up to the peak two days later)
LOWER_LIP = CUP_ADV + _path((95, 3), (98, 3), (88, 8), (80, 8), (78, 6), (78.5, 6), (85, 8), (94.6, 8), start=100)[1:]


def test_a_lower_high_just_after_the_peak_is_not_a_cup_lip():
    S, ctx, res = _run(_bars(LOWER_LIP))
    _valid(S, ctx, res)
    peak = max(range(140, 152), key=lambda j: S.h[j])
    lower = max(range(152, 158), key=lambda j: S.h[j])
    assert S.h[lower] < S.h[peak] * (1 - P.LIP_TIE) and lower - peak < P.PEAK_GAP
    assert P._under_peak(S, lower, S.n - 1)
    idx = S.idx()
    assert res["marks"]
    for m in res["marks"]:
        if m["type"] in ("box", "bowl", "w"):
            assert S.h[idx[m["detail"]["start"]]] >= S.h[peak], m["label"]          # it starts AT the peak
        if m["type"] == "pivot":
            assert m["price"] >= C.rp(S.h[peak])


# a W whose left leg is a one-day -18% breakdown (about 15 ATR on this calm chart): not a W (UNH 2026-04-13)
W_GAP = CUP_ADV + _path((99.5, 3), (81.5, 1), (78, 5), (88, 7), (77, 8), (86, 6), start=100)[1:]


def test_a_w_whose_left_leg_is_a_breakdown_is_not_a_double_bottom():
    S, ctx, res = _run(_bars(W_GAP))
    _valid(S, ctx, res)
    assert P._crash(S, 150, S.n - 1, P.W_CRASH_ATR)
    assert not any(m["type"] == "w" for m in res["marks"])
    assert not any(m["label"].startswith("Double bottom") for m in res["marks"])
