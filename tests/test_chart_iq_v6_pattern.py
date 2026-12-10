"""Chart IQ v7, area `pattern` (api/services/chart_iq/v6/pattern.py): chart patterns and setups.

Every fixture is SYNTHETIC (the repo is public: no market data): a price path built from straight legs with a small
deterministic wiggle, shaped to contain the pattern under test. Each rule from lab v7/specs/pattern.md is pinned: the
pattern exists -> it is named and drawn at the right price and date; a near miss -> it is not; the base count; the
catalysts (PEG / ER Gapper / HVE, never "EP"); the setups; the gates; the contract; no lookahead.
"""
from __future__ import annotations

import dataclasses
import datetime
import math

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import pattern as P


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


def _run(bars, opts=None, ctx_regime=None):
    S = C.build(C.clean(bars))
    ctx = C.make_ctx(S, "FIX", opts=opts)
    if ctx_regime:
        ctx = dataclasses.replace(ctx, regime=dict(ctx.regime, **ctx_regime))
    return S, ctx, P.find(S, ctx)


def _valid(S, ctx, res):
    dates = {b["t"] for b in S.bars}
    for m in res["marks"]:
        assert K.validate_mark(m, ctx.asof, dates) == [], m
        assert m["area"] == "pattern"
        assert m["label"] != "EP" and "episodic" not in (m["hover"]["title"] + m["hover"]["text"]).lower()
    for s in (res["note"], *(res["card"] or {}).values()):
        assert C.check(s) == []


def _cur(res):
    return next((m for m in res["marks"] if (m.get("detail") or {}).get("current")), None)


def _pivot(res):
    return next((m for m in res["marks"] if m["type"] == "pivot"), None)


def _setup(res):
    return next((m for m in res["marks"] if m["id"].startswith("pattern:setup:")), None)


def _events(res):
    return [m for m in res["marks"] if m["id"].startswith("pattern:event:")]


def _hist(res):
    return [m for m in res["marks"] if m["type"] == "line"]


ADVANCE = ((100, 150),)          # the prior advance every base needs: 50 -> 100 over 150 sessions
PREFIX = ((120, 280), (50, 160))   # a listed stock's history before the fixture: flat at 120, then a 58% decline to 50


def _long(*legs, start=50):
    """Closes with PREFIX in front (120 flat, then down to `start`), so the series is long enough not to be read as a
    recent IPO and the first base comes out of a deep decline (base count 1)."""
    pre = _path((120, 280), (start, 160), start=120)
    return pre[:-1] + _path(*legs, start=start)


def flat_base_forming():
    """A 9-week, ~11% deep flat range after a 100% advance, price back near the top."""
    return _bars(_long(*ADVANCE, (90, 10), (99, 10), (91.5, 10), (98.5, 10), (90.5, 10), (97.5, 8)))


def cup_with_handle_forming():
    """A 25% cup, 7+ weeks, rounded bottom, right side back to 98, then a 7% handle in its upper half."""
    return _bars(_long(*ADVANCE, (75, 15), (76, 8), (98, 15), (91, 6), (96, 5)))


def double_bottom_breakout():
    """100 -> 80 -> 90 (middle peak) -> 78 (undercut) -> 93: a W whose middle peak was cleared in the last sessions."""
    return _bars(_long(*ADVANCE, (80, 15), (90, 8), (78, 10), (93, 10)))


def high_tight_flag():
    """Flat at 50, +110% in 6 weeks, then a 3-week flag giving back ~16%."""
    return _bars(_long((50, 100), (105, 30), (88, 8), (100, 8)))


def two_bases():
    """A 40% decline, an advance, base A, a breakout that runs 25%+, base B, a breakout: the count goes 1 -> 2."""
    return _bars(_long((90, 60), (81, 12), (89, 12), (82, 11), (113, 25), (102, 12), (112, 12), (103, 11),
                       (128, 20), (140, 20), start=55))


def downtrend():
    return _bars(_long((100, 60), (70, 120), (64, 20), (72, 10), start=100))


# ---- bases ----------------------------------------------------------------------------------------------------------
def test_flat_base_is_drawn_with_its_outline_pivot_and_buy_zone():
    S, ctx, res = _run(flat_base_forming())
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("Flat base ")
    assert cur["status"] == "forming" and cur["type"] == "box"
    start = cur["detail"]["start"]
    k0 = S.idx()[start]
    assert abs(k0 - 589) <= 2                                     # starts at the left-side high after the advance
    top = max(S.h[k0:])
    pv = _pivot(res)
    assert pv is not None and abs(pv["price"] - C.rp(top)) < 0.02
    assert pv["detail"]["buy_zone"] == [C.rp(pv["price"]), C.rp(pv["price"] * 1.05)]
    # drawn as a BRACKET (a box with a top and a floor), never a zigzag through every swing (owner proxy 12/07); a
    # base still forming is open on the right: top rail, left side, floor
    path = cur["detail"]["path"]
    assert cur["detail"]["draw"] == "bracket"
    assert len(path) == 4 and {q["d"] for q in path} == {start, S.t(S.n - 1)}
    assert {q["p"] for q in path} == {C.rp(top), cur["detail"]["low"]}
    assert 0.08 <= cur["detail"]["depth_pct"] / 100 <= 0.15
    # the buy zone is a short stub at the right edge, not a box across the whole base
    assert S.idx()[pv["d0"]] >= S.n - 1 - P.PIVOT_STUB and pv["detail"]["pivot_d"] <= pv["d0"]


def test_a_range_without_a_prior_advance_is_not_a_base():
    bars = _bars(_long((51, 150), (46, 10), (50, 10), (45.5, 10), (49.5, 10), (49, 5)))
    S, ctx, res = _run(bars)
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is None or not cur["label"].startswith(("Flat base", "Consolidation"))


def test_cup_with_handle_pivot_is_the_handle_high():
    S, ctx, res = _run(cup_with_handle_forming())
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("Cup w/ handle "), [m["label"] for m in res["marks"]]
    h = cur["detail"]["handle"]
    assert h is not None and h["high"] == cur["detail"]["pivot"]
    assert cur["detail"]["pivot"] < cur["detail"]["path"][0]["p"]  # the handle high sits under the lip
    assert cur["detail"]["bowl"] and len(cur["detail"]["bowl"]) >= 3
    # ONE U from the lip to the rim, under the lows (it never cuts a candle), then the handle
    assert cur["type"] == "bowl" and cur["detail"]["draw"] == "u"
    for a, b in zip(cur["detail"]["bowl"], cur["detail"]["bowl"][1:]):
        ka, kb = S.idx()[a["d"]], S.idx()[b["d"]]
        for j in range(ka + 1, kb):
            line = a["p"] + (b["p"] - a["p"]) * (j - ka) / (kb - ka)
            assert S.l[j] >= line - 0.02
    # Minervini reads the same base as contractions: the cup then the handle
    assert cur["detail"]["contractions"] and len(cur["detail"]["contractions"]) >= 2


def test_a_dip_from_a_high_range_is_not_a_cup():
    """Most of the time near the top and one quick dip: the closes average high in the range, so it is not a cup."""
    bars = _bars(_long(*ADVANCE, (84, 6), (99, 6), (97, 20), (99, 10), (98, 5)))
    S, ctx, res = _run(bars)
    cur = _cur(res)
    assert cur is None or not cur["label"].startswith("Cup")


def test_double_bottom_is_a_w_with_the_middle_peak_as_pivot():
    S, ctx, res = _run(double_bottom_breakout())
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("Double bottom "), [m["label"] for m in res["marks"]]
    assert cur["type"] == "w" and len(cur["pts"]) == 5
    lows = [cur["pts"][1]["p"], cur["pts"][3]["p"]]
    assert lows[1] < lows[0]                                       # the second low undercut the first
    assert abs(cur["detail"]["pivot"] - cur["pts"][2]["p"]) < 0.02
    assert cur["detail"]["breakout_d"] is not None
    assert cur["detail"]["state"] in ("buy zone", "extended")


def test_base_starts_at_the_true_left_high_not_a_lower_high_under_it():
    """Owner proxy 12/07 (TSLA 2026): the base ran from the 498.83 high, not from a lower high under it. A 38% base
    from the real peak is a deep Base (bracket, pivot = that high), never a "Consolidation" from the lower high, and is
    not counted."""
    bars = _bars(_long(*ADVANCE, (80, 20), (93, 15), (62, 25), (90, 30)))
    S, ctx, res = _run(bars)
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("Base "), [m["label"] for m in res["marks"]]
    k0 = S.idx()[cur["detail"]["start"]]
    assert S.h[k0] == max(S.h[k0 - 20:])                             # the peak of the advance, not the 93 lower high
    assert abs(_pivot(res)["price"] - C.rp(S.h[k0])) < 0.02
    assert cur["detail"]["base_count"] is None and " base ·" not in cur["hover"]["title"]


def test_a_cup_deeper_than_35_percent_is_not_called_a_cup():
    """IBD caps a cup at about a third (50% only in a bear market): a 45% rounded drop is an unnamed deep Base."""
    S, ctx, res = _run(_bars(_long(*ADVANCE, (55, 25), (57, 10), (97, 25))))
    _valid(S, ctx, res)
    assert not any(m["label"].startswith(("Cup", "Saucer", "Double bottom")) for m in res["marks"])


def test_a_breakout_is_failed_only_within_six_weeks_of_it():
    """SPY 2026: a July breakout that worked and became a new base is not "failed" by a selloff months later."""
    fb = _long(*ADVANCE, (90, 10), (99, 10), (91.5, 10), (98.5, 10), (90.5, 10), (97.5, 8))
    bars = _bars(fb + _path((110, 8), (110, 45), (84, 12), start=fb[-1])[1:])
    S, ctx, res = _run(bars)
    _valid(S, ctx, res)
    r = P.read(S, ctx)
    flat = next(p for p in r["all"] if p.name == "Flat base")
    # the close sits 16% under its pivot (past FAIL_CUT) but ~60 sessions after the breakout (past FAIL_WINDOW)
    assert S.c[S.n - 1] < flat.pivot * (1 - P.FAIL_CUT) and S.n - 1 - flat.bk > P.FAIL_WINDOW
    assert flat.state == "open"
    # v8 (judge 12/07): the selloff is a downtrend now, so no past base is DRAWN; the bearish bracket is the read
    assert r["downtrend"] and r["hist"] == [] and _hist(res) == []
    assert _cur(res)["detail"]["state"] == "broke down"


def test_a_tight_range_that_broke_down_is_drawn_as_a_bearish_bracket():
    """SPY 11/2026: the Aug-Nov range that broke down is the structure of the chart: a bracket, no buy point."""
    bars = _bars(_long(*ADVANCE, (97, 8), (100, 8), (97.5, 8), (99.5, 8), (97, 8), (99, 8), (88, 6)))
    S, ctx, res = _run(bars)
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["role"] == "bear" and cur["detail"]["state"] == "broke down"
    assert cur["label"].startswith("Consolidation ") and _pivot(res) is None


def test_double_bottom_whose_second_low_holds_well_above_the_first_is_not_one():
    bars = _bars(_long(*ADVANCE, (80, 15), (90, 8), (84, 10), (93, 10)))
    S, ctx, res = _run(bars)
    assert not any(m["label"].startswith("Double bottom") for m in res["marks"])


def test_high_tight_flag():
    S, ctx, res = _run(high_tight_flag())
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("High tight flag "), [m["label"] for m in res["marks"]]
    assert cur["detail"]["depth_pct"] <= 25


def test_vcp_counts_its_contractions():
    """Three tightening pullbacks under a flat top: 16%, 9%, 5%, lows rising."""
    bars = _bars(_long(*ADVANCE, (84, 10), (99, 10), (90, 8), (99, 8), (94, 6), (98.5, 6)))
    S, ctx, res = _run(bars)
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("VCP "), [m["label"] for m in res["marks"]]
    t = int(cur["label"].split()[1][:-1])
    assert t == len(cur["detail"]["contractions"]) >= 2
    cs = cur["detail"]["contractions"]
    assert all(b < a for a, b in zip(cs, cs[1:]))


def test_base_history_is_drawn_as_lines_and_counted():
    S, ctx, res = _run(two_bases())
    _valid(S, ctx, res)
    # the count runs over every base found: 1, then 2 after a breakout that worked
    bases = [p for p in P.read(S, ctx)["all"] if p.long]
    assert [p.stage for p in bases][:2] == [1, 2]
    # v8 (judge 12/07): only past bases within HIST_FAR of today's close are drawn; base 1 (pivot ~89, close ~140) is
    # history the price has left, base 2 (pivot ~113) is drawn with its count
    c = S.c[S.n - 1]
    assert abs(c / bases[0].pivot - 1) > P.HIST_FAR >= abs(c / bases[1].pivot - 1)
    hist = _hist(res)
    assert len(hist) == 1, [m["label"] for m in res["marks"]]
    assert hist[0]["detail"]["base_count"] == 2
    for m in hist:
        assert m["status"] in ("confirmed", "broken")
        assert m["detail"]["breakout_d"] is not None
        assert not m["detail"]["current"]
        assert m["detail"]["buy_zone"] is None
    # a past base never takes the composer's current-shape slot
    assert all(m["type"] not in ("box", "bowl", "w") for m in hist)


def test_base_count_resets_when_a_base_undercuts_the_prior_base_low():
    S = C.build(two_bases())
    o = len(_long(start=55)) - 1          # the fixture's own bars start after PREFIX (the 58% decline: base 1 is a 1)

    def stages(c_low):
        a = P.Pattern(name="Flat base", k0=o + 60, k1=o + 90, top=90, pivot=90, pivot_k=o + 60, low=80, low_k=o + 70,
                      bk=o + 91, state="worked")
        b = P.Pattern(name="Flat base", k0=o + 120, k1=o + 150, top=110, pivot=110, pivot_k=o + 120, low=95,
                      low_k=o + 130, bk=o + 151, state="worked")
        c = P.Pattern(name="Flat base", k0=o + 170, k1=o + 190, top=112, pivot=112, pivot_k=o + 170, low=c_low,
                      low_k=o + 180)
        P._stage(S, [a, b, c])
        return a.stage, b.stage, c.stage

    assert stages(79) == (1, 2, 1)            # c undercuts b's low (95) and a's: the count resets
    assert stages(100) == (1, 2, 2)           # near miss: c holds over b's low, no new +20% advance: the count stays


def test_downtrend_draws_no_current_base_and_says_so():
    S, ctx, res = _run(downtrend())
    _valid(S, ctx, res)
    assert _cur(res) is None or _cur(res)["role"] == "bear"
    if _cur(res) is None:
        assert res["note"] in (P.NOTE_DOWNTREND, P.NOTE_STAGE4)
    assert _setup(res) is None


# ---- catalysts ------------------------------------------------------------------------------------------------------
def _event_series():
    """An uptrend with three gap sessions: a strong earnings gap (PEG), a weak earnings gap (ER Gapper) and a
    non-earnings gap on the highest volume of the series (HVE)."""
    closes = _long(*ADVANCE, (104, 60))
    n = len(closes)
    ks = (n - 50, n - 30, n - 10)
    spec = {ks[0]: (0.10, 4e6, True), ks[1]: (0.05, 3e6, False), ks[2]: (0.08, 9e6, True)}
    for k, (gap, _, _) in spec.items():
        closes[k:] = [c * (1 + gap) for c in closes[k:]]
    bars = _bars(closes)
    for k, (gap, vol, strong) in spec.items():
        pc = bars[k - 1]["c"]
        o = pc * (1 + gap)
        c = o * (1.03 if strong else 0.985)
        bars[k].update(o=o, c=c, h=max(o, c) * 1.004, l=min(o, c) * 0.996, v=vol)
        nx = bars[k + 1]
        nx.update(o=c, h=max(nx["h"], c), l=min(nx["l"], c))
    return bars, ks


def test_peg_er_gapper_and_hve_are_named_and_ep_never_is():
    bars, (k_peg, k_erg, k_hve) = _event_series()
    S0 = C.build(C.clean(bars))
    opts = {"earnings": [S0.t(k_peg), S0.t(k_erg)]}
    S, ctx, res = _run(bars, opts=opts)
    _valid(S, ctx, res)
    got = {m["d0"]: m for m in _events(res)}
    assert got[S.t(k_peg)]["label"] == "PEG"
    assert got[S.t(k_erg)]["label"] == "ER Gapper"
    assert got[S.t(k_hve)]["label"] == "HVE"
    assert got[S.t(k_hve)]["detail"]["earnings"] is None
    assert all(m["label"] != "EP" for m in res["marks"])
    assert "Power earnings gap" in got[S.t(k_peg)]["hover"]["title"]


def test_an_earnings_gap_down_is_its_own_red_word_below_the_bar():
    """Owner proxy 12/07: in this school an ER Gapper gaps UP. A gap down on earnings is "ER gap down", bearish, red,
    drawn below the bar; a gap up's marker sits above it."""
    closes = _long(*ADVANCE, (104, 60))
    k = len(closes) - 20
    closes[k:] = [c * 0.90 for c in closes[k:]]
    bars = _bars(closes)
    o = bars[k - 1]["c"] * 0.90
    bars[k].update(o=o, c=o * 0.99, h=o * 1.004, l=o * 0.99 * 0.996, v=4e6)
    bars[k + 1].update(o=bars[k]["c"], h=max(bars[k + 1]["h"], bars[k]["c"]), l=min(bars[k + 1]["l"], bars[k]["c"]))
    S0 = C.build(C.clean(bars))
    S, ctx, res = _run(bars, opts={"earnings": [S0.t(k)]})
    _valid(S, ctx, res)
    m = next(m for m in _events(res) if m["d0"] == S.t(k))
    assert m["label"] == "ER gap down" and m["role"] == "bear" and m["at"] == "low"
    assert m["detail"]["color"] == P.EVENT_COLOR["ER gap down"]
    bars2, (k_peg, _, _) = _event_series()
    S2 = C.build(C.clean(bars2))
    _, _, res2 = _run(bars2, opts={"earnings": [S2.t(k_peg)]})
    assert next(m for m in _events(res2) if m["d0"] == S2.t(k_peg))["at"] == "high"


def test_an_implausible_gap_is_flagged_as_a_data_check_never_a_peg():
    """NVDA 11/23/2026: +33% at the open on a mega-cap. A 15%+ gap that is 8x+ the stock's quietest recent range is
    never drawn as a catalyst; the card says to check the data."""
    closes = _long(*ADVANCE, (104, 60))
    k = len(closes) - 10
    closes[k:] = [c * 1.40 for c in closes[k:]]
    bars = _bars(closes)
    o = bars[k - 1]["c"] * 1.40
    bars[k].update(o=o, c=o * 1.01, h=o * 1.015, l=o * 0.995, v=5e6)
    bars[k + 1].update(o=bars[k]["c"], h=max(bars[k + 1]["h"], bars[k]["c"]), l=min(bars[k + 1]["l"], bars[k]["c"]))
    S0 = C.build(C.clean(bars))
    S, ctx, res = _run(bars, opts={"earnings": [S0.t(k)]})
    _valid(S, ctx, res)
    assert not any(m["d0"] == S.t(k) for m in _events(res))
    assert "check the data" in res["card"]["data_check"]


def test_a_big_gap_without_earnings_and_without_record_volume_is_not_marked():
    bars, (k_peg, k_erg, k_hve) = _event_series()
    S, ctx, res = _run(bars, opts={"earnings": []})
    labels = {m["d0"]: m["label"] for m in _events(res)}
    assert labels.get(S.t(k_peg)) is None and labels.get(S.t(k_erg)) is None
    assert labels.get(S.t(k_hve)) == "HVE"


# ---- setups ---------------------------------------------------------------------------------------------------------
def test_pullback_to_the_10_ema_in_an_uptrend():
    closes = _long((100, 200), (112, 6))
    bars = _bars(closes)
    S = C.build(C.clean(bars))
    e10 = S.e10[-1]
    lo = e10 * 0.999
    bars.append({"t": _dates(len(bars) + 1)[-1], "o": bars[-1]["c"] * 0.99, "h": bars[-1]["c"] * 0.995,
                 "l": lo, "c": e10 * 1.01, "v": 1e6})
    S, ctx, res = _run(bars)
    _valid(S, ctx, res)
    x = _setup(res)
    assert x is not None and x["label"] == "Pullback 10 EMA", res["marks"]
    assert abs(x["detail"]["invalid"] - C.rp(bars[-1]["l"])) < 0.02


def test_breakout_setup_on_the_breakout_bar():
    bars = flat_base_forming()
    top = max(b["h"] for b in bars[590:])
    pc = bars[-1]["c"]
    bars.append({"t": _dates(len(bars) + 1)[-1], "o": pc, "h": top * 1.03, "l": pc * 0.995, "c": top * 1.025,
                 "v": 3e6})
    S, ctx, res = _run(bars)
    _valid(S, ctx, res)
    x = _setup(res)
    assert x is not None and x["label"] == "Breakout"
    cur = _cur(res)
    assert cur is not None and cur["detail"]["state"] == "buy zone"


# ---- the contract ---------------------------------------------------------------------------------------------------
def test_labels_are_in_the_closed_vocabulary_and_short():
    for bars in (flat_base_forming(), cup_with_handle_forming(), double_bottom_breakout(), high_tight_flag(),
                 two_bases()):
        S, ctx, res = _run(bars)
        for m in res["marks"]:
            assert C.label_ok("pattern", m["label"]) == [], m["label"]
            assert len(m["label"]) <= C.LABEL_MAX


def test_hover_text_never_says_stop_or_target():
    for bars in (flat_base_forming(), double_bottom_breakout(), two_bases()):
        S, ctx, res = _run(bars)
        for m in res["marks"]:
            assert C.check(m["hover"]["title"]) == [] and C.check(m["hover"]["text"]) == []
            assert len(m["hover"]["title"]) <= K.HOVER_TITLE_MAX and len(m["hover"]["text"]) <= K.HOVER_TEXT_MAX


def test_ids_are_stable_day_to_day():
    bars = flat_base_forming()
    _, _, a = _run(bars[:-1])
    _, _, b = _run(bars)
    ida = {m["id"] for m in a["marks"] if m["type"] in ("box", "pivot")}
    idb = {m["id"] for m in b["marks"] if m["type"] in ("box", "pivot")}
    assert ida and ida == idb


def test_no_lookahead_a_prefix_ignores_later_bars():
    bars = two_bases()
    k = len(bars) - 25
    S1, ctx1, r1 = _run(bars[:k])
    S2 = C.build(C.clean(bars[:k]))
    r2 = P.find(S2, C.make_ctx(S2, "FIX"))
    assert r1 == r2
    for m in r1["marks"]:
        for key in ("d0", "d1"):
            assert m.get(key) is None or m[key] <= bars[k - 1]["t"]


def test_find_is_pure():
    bars = cup_with_handle_forming()
    S = C.build(C.clean(bars))
    ctx = C.make_ctx(S, "FIX")
    before = (list(S.c), dict(ctx.regime))
    a = P.find(S, ctx)
    b = P.find(S, ctx)
    assert a == b and (list(S.c), dict(ctx.regime)) == before


def test_floor_chart_of_ten_bars_does_not_crash():
    bars = _bars(_path((55, 10), start=50))
    S, ctx, res = _run(bars)
    _valid(S, ctx, res)


def test_swings_alternate():
    S = C.build(two_bases())
    sw = P.swings(S)
    assert all(a[2] != b[2] for a, b in zip(sw, sw[1:]))
    assert all(a[0] < b[0] for a, b in zip(sw, sw[1:]))


# ---- v8: what the team draws (right-edge flags, triangles off the major high, inverse H&S, flat tops) ---------------
def edge_flag():
    """A quiet range at 60, a +30% pole in 12 sessions, then a 4-session pullback of ~5%."""
    return _bars(_long((60, 100), (60, 40), (78, 12), (74.5, 4)))


def sym_triangle():
    """After the advance: 100 -> 80 -> 95 -> 84 -> 92 -> 87 -> 89: lower highs over higher lows, converging."""
    return _bars(_long(*ADVANCE, (80, 15), (95, 12), (84, 10), (92, 8), (87, 6), (89, 2)))


def desc_triangle():
    """After the advance: 100 -> 85 -> 96 -> 85.3 -> 92 -> 85.6 -> 88: falling highs over a flat floor."""
    return _bars(_long(*ADVANCE, (85, 12), (96, 10), (85.3, 10), (92, 8), (85.6, 6), (88, 3)))


def inverse_hs():
    """A decline from 110 into a left shoulder at 80 (27%: r19 B4 asks 25%+ into it), a rally to 90, the head at 72, a
    rally to 90.5, the right shoulder pulling back to 81 and price turning up (84): the right shoulder still forming."""
    return _bars(_long((110, 100), (110, 20), (80, 30), (90, 12), (72, 15), (90.5, 15), (81, 10), (84, 3)))


def flat_top():
    """After the advance: a 20% pullback with a lower-pivot W inside, and price back at 99 under the 100 high."""
    return _bars(_long(*ADVANCE, (82, 10), (92, 10), (80.5, 10), (99, 12)))


def base_on_base():
    """A double bottom breaks out over its 90 middle peak, runs to 95.5 (+6%) and pauses 2+ weeks over the pivot."""
    return _bars(_long(*ADVANCE, (80, 15), (90, 8), (78, 10), (93, 10), (95.5, 4), (91.5, 6), (94.5, 5)))


def _line_at(ln, j, S):
    (a, b) = ln[0], ln[-1]
    ka, kb = S.idx()[a["d"]], S.idx()[b["d"]]
    return a["p"] + (b["p"] - a["p"]) * (j - ka) / max(1, kb - ka)


def test_a_flag_after_a_pole_is_the_current_pattern_drawn_as_two_rails():
    S, ctx, res = _run(edge_flag())
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("Flag "), [m["label"] for m in res["marks"]]
    assert cur["detail"]["draw"] == "lines" and len(cur["detail"]["lines"]) == 2
    top, floor = cur["detail"]["lines"]
    hk = S.idx()[top[0]["d"]]
    assert S.h[hk] == max(S.h[S.n - 20:])                          # the upper rail starts on the pole's high
    assert top[-1]["p"] < top[0]["p"] and top[-1]["d"] == S.t(S.n - 1)
    for j in range(hk, S.n):                                       # the rails hold every bar of the flag
        assert S.h[j] <= _line_at(top, j, S) + 0.02
        # v8 _flag_floor: the lower rail runs through two lows with every low over it, a wick of EF_WICK ATR allowed
        assert S.l[j] >= _line_at(floor, j, S) - P.EF_WICK * S.atr[j] - 0.02
    touch = [j for j in range(hk, S.n) if abs(S.l[j] - _line_at(floor, j, S)) <= 0.02]
    assert len(touch) >= 2                                         # ... and it sits ON two of them
    pv = _pivot(res)
    assert pv is not None and abs(pv["price"] - top[-1]["p"]) < 0.02   # the buy point is the upper rail today


def test_a_pullback_without_a_pole_is_not_a_flag():
    S, ctx, res = _run(_bars(_long((60, 100), (60, 40), (64, 12), (62.5, 4))))
    _valid(S, ctx, res)
    assert not any(m["label"].startswith(("Flag", "Pennant", "Falling wedge")) for m in res["marks"])


def test_a_triangle_is_laid_from_the_major_high_through_the_next_lower_high():
    S = C.build(C.clean(sym_triangle()))
    p = P._edge_lines(P._Ctx(S, P.swings(S), False, []))
    assert p is not None and p.name == "Sym. triangle"
    (ka, pa), (kb, pb) = p.lines[0]
    (la, qa), (lb, qb) = p.lines[1]
    assert pa == max(S.h[S.n - 1 - P.TL_LOOK[1]:])                  # the top line starts on the major high
    assert pb < pa and qb > qa                                     # falling top, rising floor
    k0 = min(ka, la)
    u = lambda j: pa + (pb - pa) * (j - ka) / (kb - ka)            # noqa: E731
    d = lambda j: qa + (qb - qa) * (j - la) / (lb - la)            # noqa: E731
    assert u(S.n - 1) - d(S.n - 1) <= P.TL_CONV * (u(k0) - d(k0))  # converging
    for j in range(k0, S.n - P.TL_BREAK):                          # closes inside the lines
        assert d(j) - P.TL_SLACK * S.atr[j] <= S.c[j] <= u(j) + P.TL_SLACK * S.atr[j]


def test_a_descending_triangle_is_bearish_with_no_buy_point():
    S, ctx, res = _run(desc_triangle())
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("Desc. triangle "), [m["label"] for m in res["marks"]]
    assert cur["role"] == "bear" and _pivot(res) is None
    floor = cur["detail"]["lines"][1]
    assert abs(floor[-1]["p"] / floor[0]["p"] - 1) <= P.TL_FLAT     # the floor is flat


def test_parallel_swings_are_no_triangle():
    """Highs and lows falling together (a channel) never converge: not a triangle or a wedge."""
    S = C.build(C.clean(_bars(_long(*ADVANCE, (85, 10), (95, 8), (80, 10), (90, 8), (75, 10), (85, 8)))))
    p = P._edge_lines(P._Ctx(S, P.swings(S), False, []))
    assert p is None or p.name not in ("Sym. triangle", "Asc. triangle", "Desc. triangle")


def test_inverse_head_and_shoulders_with_the_right_shoulder_forming():
    S, ctx, res = _run(inverse_hs())
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("Inverse H&S "), [m["label"] for m in res["marks"]]
    assert cur["type"] == "w" and len(cur["pts"]) == 5 and cur["status"] == "forming"
    ls, n1, hd, n2, rs = [q["p"] for q in cur["pts"]]
    assert hd < min(ls, rs) * (1 - P.HS_HEAD)                      # the head is 3%+ under both shoulders
    assert abs(cur["detail"]["pivot"] - C.rp(max(n1, n2))) < 0.02  # a flat neckline at the higher peak
    assert abs(_pivot(res)["price"] - cur["detail"]["pivot"]) < 0.02


def test_flat_top_retest_is_the_base_whatever_the_walk_called_inside_it():
    S, ctx, res = _run(flat_top())
    _valid(S, ctx, res)
    cur = _cur(res)
    # r15 H11: this retest is 20% deep, past the 15% a flat base allows: the same base, unnamed (Consolidation)
    assert cur is not None and cur["label"].startswith("Consolidation "), [m["label"] for m in res["marks"]]
    k0 = S.idx()[cur["detail"]["start"]]
    assert abs(_pivot(res)["price"] - C.rp(S.h[k0])) < 0.02         # the line across the two tops is the pivot
    assert cur["detail"]["draw"] == "bracket"


def test_a_lower_high_under_overhead_supply_is_no_flat_top():
    """A retest of a lower high while an older, higher high stands is not a flat top (the walk's deep base stands)."""
    bars = _bars(_long(*ADVANCE, (70, 30), (70, 100), (90, 20), (78, 12), (89.5, 10)))   # 100 high ~170 sessions back
    S = C.build(C.clean(bars))
    assert max(S.h[S.n - 1 - P.FT_SUPPLY:]) > 95                     # the older high is still in the year
    assert P._edge_flat_top(P._Ctx(S, P.swings(S), False, [])) is None


def test_a_tight_pause_over_a_fresh_breakout_is_a_base_on_base():
    S, ctx, res = _run(base_on_base())
    _valid(S, ctx, res)
    cur = _cur(res)
    assert cur is not None and cur["label"].startswith("Base on base "), [m["label"] for m in res["marks"]]
    db = next(m for m in _hist(res) if m["label"].startswith("Double bottom "))
    assert cur["detail"]["low"] >= db["detail"]["pivot"] * P.BOB_FLOOR


def test_history_is_at_most_two_named_bases_and_no_old_er_gap_markers():
    S, ctx, res = _run(two_bases())
    hist = _hist(res)
    assert len(hist) <= P.HIST_MAX and all(not m["label"].startswith(P.UNNAMED) for m in hist)
    k = S.n - 1
    for m in _events(res):
        assert m["label"] in ("PEG", "HVE") or S.idx()[m["d0"]] >= k - P.EVENT_RECENT


# ------------------------------------------------------------------------------------------------- v11 shelf top

class _Shelf:
    """The few Series fields shelf_top reads."""
    def __init__(self, highs, atr=1.0):
        self.h = list(highs)
        self.atr = [atr] * len(highs)


def test_a_one_day_spike_over_the_shelf_is_not_the_base_top():
    """Judge 12/08 defect 5: "base top at a spike high instead of the shelf". Highs return to 100 again and again; one
    bar spiked to 104: the top is 100. Two tests at 103 and 104 far apart are the shelf itself (no spike)."""
    hs = [100.0, 99.0, 98.5, 100.0, 99.2, 104.0, 99.0, 98.0, 99.8, 100.0, 99.5, 98.7, 99.9, 99.1]
    assert P.shelf_top(_Shelf(hs), 0, len(hs) - 1) == 100.0
    hs2 = [100.0, 99.0, 103.0, 99.0, 98.0, 97.5, 98.2, 99.0, 104.0, 99.3, 98.8, 99.0]
    assert P.shelf_top(_Shelf(hs2), 0, len(hs2) - 1) == 104.0       # 103 is within 1 ATR: not a spike
    assert P.shelf_top(_Shelf(hs[:6]), 0, 5) == 104.0               # too short to call a spike
