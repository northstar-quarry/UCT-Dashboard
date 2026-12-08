"""Chart IQ v6, area `cycle` (api/services/chart_iq/v6/cycle.py): the cycle of price action on the 10/20 EMA.

Synthetic bars only (the repo is public): each fixture is a piecewise-linear close path built here, shaped to contain the
phase under test. Real-ticker acceptance (cycle.md (e), the point-in-time checks, the repaint walk) is rendered in the lab,
not committed. Rules pinned: legs merge under 10 bars; the phases in order with their price and date; pop and crossback
never on one bar and the crossback >= 4 bars after the pop; a reclaim pop restarts the sequence; failed pops / breaks are
not drawn; one mark per side per 5 bars; every failed rally of a down leg is a bear crossback (first + latest two,
10 bars apart, none right before the reversal low); a dip inside 4 bars of the pop is the pop; a wide exit is flagged; cap 6; live-leg marks drawn only once confirmed (D5); no lookahead; no ATR or
banned words in text; 4-decimal prices under $1; the chop NOW state; the 60-bar floor.
"""
from __future__ import annotations

import datetime as dt
import re

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import cycle as Y


# ---------------------------------------------------------------------------------------------------------------- fixtures

def _days(n, start="2025-01-02"):
    d = dt.date.fromisoformat(start)
    out = []
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


def _path(segs, p0=100.0):
    """[(n_bars, end_close)] straight legs, with a +-0.3 zigzag so no two bars are alike."""
    xs, p = [], p0
    for n, end in segs:
        for i in range(1, n + 1):
            xs.append(p + (end - p) * i / n)
        p = end
    return [x + (0.3 if i % 2 else -0.3) for i, x in enumerate(xs)]


def _bars(segs, rng=0.5, scale=1.0):
    closes = _path(segs)
    t = _days(len(closes))
    out, prev = [], closes[0]
    for i, c in enumerate(closes):
        o = prev
        out.append({"t": t[i], "o": o * scale, "h": (max(o, c) + rng) * scale, "l": (min(o, c) - rng) * scale,
                    "c": c * scale, "v": 1e6})
        prev = c
    return out


# a full up leg between two down legs: low -> pop -> rally -> pullback -> resume -> base -> break -> blow-off -> roll over
CYCLE = [(40, 100), (22, 80), (3, 70), (4, 83), (10, 96), (4, 91), (6, 101), (8, 101), (2, 105), (14, 130),
         (3, 126), (6, 112), (12, 95)]
# the same, with a rally back into the falling EMAs that fails and makes a lower low
CYCLE_BXB = CYCLE[:-1] + [(8, 104), (4, 108), (10, 92)]
UPTREND = [(40, 100), (40, 130)]
DIP_SHORT = UPTREND + [(4, 114), (5, 124), (20, 140)]       # a sharp shakeout: a raw 4-bar down leg in the up leg
DIP_14 = UPTREND + [(14, 112), (24, 140)]                  # a real 14-bar down leg
RECLAIM = [(40, 100), (12, 115), (4, 110), (14, 130), (2, 116), (2, 114), (2, 128), (8, 136), (3, 132), (10, 144)]
GENTLE = [(40, 100), (30, 92), (30, 104)]                  # a slow decline: its low is never stretched
CHOP_BASE = [(40, 100), (10, 101), (10, 99), (10, 101), (10, 99), (8, 100)]
CHOP = CHOP_BASE + [(2, 99.2)]
CHOP_THEN_LEAVE = CHOP + [(3, 105)]                       # tangled 19 of 20, but not TODAY: not chop
# a long down leg with four separate failed rallies into the falling EMAs, each followed by a lower low (MSTR 10/21, 11/04)
DOWN_RALLIES = [(40, 100), (16, 84), (5, 88), (12, 74), (5, 79), (12, 64), (5, 69), (12, 55), (5, 59), (12, 46)]
RETEST = [(40, 100), (16, 84), (5, 88), (3, 82), (3, 87), (12, 74)]   # two tags of one zone 6 bars apart (NVDA 10/21 + 10/28)
POP_THEN_TAG = RECLAIM[:7] + [(3, 133), (1, 127)]        # a reclaim pop, and 3 bars later a dip to the 10 EMA (KLAR 12/04)


def _S(segs, n=None, **kw):
    b = _bars(segs, **kw)
    return C.build(b[:n] if n else b)


def _find(S, **opts):
    return Y.find(S, C.make_ctx(S, "TEST", opts=opts))


def _shown(S):
    return [(S.t(m.k), m.phase, round(m.price, 2)) for m in Y.read(S, first=0)["shown"]]


def _M(k, phase):
    return Y.Mark(k, phase, 100.0, "", 0)


# ------------------------------------------------------------------------------------------------------------------- legs

def test_a_short_down_leg_is_merged_into_the_up_leg(monkeypatch):
    S = _S(DIP_SHORT)
    assert [(L.up, L.s, L.e) for L in Y.legs(S)] == [(True, 20, S.n - 1)]
    phases = [m.phase for m in Y.read(S, first=0)["all"]]
    assert Y.DROP not in phases and Y.BXB not in phases and Y.REV not in phases    # an undercut, not a down cycle
    monkeypatch.setattr(Y, "LEG_MIN", 1)                   # control: without the merge the dip IS a down leg
    LG = Y.legs(S)
    assert [L.up for L in LG] == [True, False, True] and LG[1].e - LG[1].s + 1 < 10


def test_a_fourteen_bar_decline_is_its_own_leg():
    S = _S(DIP_14)
    LG = Y.legs(S)
    assert [L.up for L in LG] == [True, False, True]
    assert LG[1].e - LG[1].s + 1 >= Y.LEG_MIN


def test_the_live_leg_is_never_merged_however_short():
    S = _S(CYCLE, n=125)                                   # the down leg is 2 bars old here
    LG = Y.legs(S)
    assert LG[-1].up is False and LG[-1].e - LG[-1].s + 1 < Y.LEG_MIN


# ------------------------------------------------------------------------------------------------------- the phases, in order

def test_full_cycle_each_phase_once_in_order_with_price_and_date():
    S = _S(CYCLE)
    assert _shown(S) == [
        ("2025-04-02", "Reversal extension", 69.2),       # the low, 1.5+ ATR under the 10 EMA
        ("2025-04-08", "Wedge pop", 82.7),                # first decisive close back over both EMAs
        ("2025-04-28", "EMA crossback", 90.2),            # first held pullback, its low
        ("2025-05-19", "Base n' break", 103.3),           # close over the 7-bar pause
        ("2025-06-06", "Exhaustion extension", 129.01),   # the stretch peak, its high
        ("2025-06-17", "Wedge drop", 118.7),              # the close under both EMAs the down leg follows
    ]


def test_find_builds_valid_markers_with_vocabulary_side_and_ids():
    S = _S(CYCLE)
    out = _find(S)
    ms = out["marks"]
    dates = {S.t(k) for k in range(S.n)}
    for m in ms:
        assert K.validate_mark(m, S.t(S.n - 1), dates) == []
    assert [m["label"] for m in ms] == ["Reversal ext.", "Wedge pop", "EMA crossback", "Base n' break", "Exhaustion ext.",
                                        "Wedge drop"]
    assert [m["at"] for m in ms] == ["low", "low", "low", "low", "high", "high"]
    assert [m["role"] for m in ms] == ["bull", "bull", "bull", "bull", "bear", "bear"]
    assert ms[0]["id"] == "cycle:2025-04-02:reversal-ext" and ms[0]["price"] == 69.2
    assert all(m["status"] == "confirmed" and m["tag"] is False for m in ms)
    assert [m["d0"] for m in ms] == sorted(m["d0"] for m in ms)
    pr = [m["priority"] for m in ms]
    assert pr[-1] > pr[0]                                  # C8 drops the oldest cycle mark first
    assert ms[3]["detail"]["base"]["hi"] < 103.3            # the base n' break carries its base


def test_bear_crossback_in_the_down_leg_and_the_cap_keeps_the_latest_six():
    S = _S(CYCLE_BXB)
    shown = _shown(S)
    assert shown[-1] == ("2025-07-08", "Bear crossback", 108.8)
    assert len(shown) == Y.MAX_MARKS == C.BUDGET["desktop"]["cycle"]
    assert shown[0][1] == "Wedge pop"                      # the reversal ext. was the oldest: capped out
    m = _find(S)["marks"][-1]
    assert m["label"] == "Bear crossback" and m["at"] == "high" and m["role"] == "bear"


def test_every_failed_rally_in_a_long_down_leg_first_and_latest_two():
    S = _S(DOWN_RALLIES)
    assert [L.up for L in Y.legs(S)] == [True, False]      # ONE down leg
    bxb = [m.k for m in Y.read(S, first=0)["all"] if m.phase == Y.BXB]
    assert bxb == [60, 94, 111]                            # 4 failed rallies: the first + the latest two (77 dropped)
    assert all(S.l[q] < S.l[k] for k in bxb for q in range(k + 1, S.n))  # each was followed by a lower low
    assert _find(S)["marks"][-1]["label"] == "Bear crossback" and _find(S)["marks"][-1]["d0"] == S.t(111)


def test_a_retest_of_the_same_zone_is_one_bear_crossback(monkeypatch):
    S = _S(RETEST)
    assert [m.k for m in Y.read(S, first=0)["all"] if m.phase == Y.BXB] == [60]   # the earlier one: no repaint
    monkeypatch.setattr(Y, "BXB_GAP", 1)                   # control: without the spacing the re-test is a second mark
    assert [m.k for m in Y.read(S, first=0)["all"] if m.phase == Y.BXB] == [60, 66]


def test_a_bear_crossback_right_before_the_reversal_extension_is_not_drawn():
    sel = lambda *ms: [(m.k, m.phase) for m in Y.select(None, list(ms), first=0)]
    assert sel(_M(10, Y.BXB), _M(11, Y.REV)) == [(11, Y.REV)]                  # PLTR / IWM 11/19 -> 11/20
    assert sel(_M(10, Y.BXB), _M(10 + Y.FLUSH_GAP, Y.REV)) == [(10 + Y.FLUSH_GAP, Y.REV)]
    assert sel(_M(10, Y.BXB), _M(11 + Y.FLUSH_GAP, Y.REV)) == [(10, Y.BXB), (11 + Y.FLUSH_GAP, Y.REV)]


def test_near_miss_a_slow_decline_gives_no_reversal_extension():
    S = _S(GENTLE)
    assert not [m for m in Y.read(S, first=0)["all"] if m.phase == Y.REV]


def test_pop_and_crossback_are_different_bars_and_at_least_4_apart(monkeypatch):
    for segs in (CYCLE, CYCLE_BXB, RECLAIM, DIP_14, DIP_SHORT):
        S = _S(segs)
        LG = Y.legs(S)
        M = Y.read(S, first=0)["all"]
        for li in {m.leg for m in M}:
            pops = [m.k for m in M if m.leg == li and m.phase == Y.POP]
            for x in (m for m in M if m.leg == li and m.phase == Y.XB):
                start = max([p for p in pops if p <= x.k] or [LG[li].s])      # measured from max(leg start, pop)
                assert x.k not in pops and x.k - start >= Y.XB_MIN_AFTER_POP, (segs, x.k, pops)
    S = _S(CYCLE)          # pop bar 68, the up leg from bar 74, crossback bar 82: 8 bars after max(leg start, pop)
    assert Y.legs(S)[2].s == 74
    monkeypatch.setattr(Y, "XB_MIN_AFTER_POP", 8)
    assert ("2025-04-28", "EMA crossback", 90.2) in _shown(S)
    monkeypatch.setattr(Y, "XB_MIN_AFTER_POP", 9)
    assert not [x for x in _shown(S) if x[1] == "EMA crossback"]


def test_a_reclaim_wedge_pop_restarts_the_sequence():
    S = _S(RECLAIM)
    assert len(Y.legs(S)) == 1                             # the undercut stays inside the up leg
    M = Y.read(S, first=0)["all"]
    xb = [m for m in M if m.phase == Y.XB]
    pop = [m for m in M if m.phase == Y.POP]
    assert [S.t(m.k) for m in xb] == ["2025-03-20", "2025-05-02"]
    assert len(pop) == 1 and S.t(pop[0].k) == "2025-04-21" and pop[0].why.startswith("Undercut the 10/20 EMA to 113.80")
    assert xb[0].k < pop[0].k < xb[1].k and "after the reclaim" in xb[1].why
    assert ("2025-05-02", "EMA crossback", 131.2) in _shown(S)


# -------------------------------------------------------------------------------------------------------------- selection

def test_a_failed_pop_or_break_is_not_drawn():
    for phase in (Y.POP, Y.BNB):
        got = Y.select(None, [_M(10, phase), _M(13, Y.DROP)], first=0)
        assert [m.phase for m in got] == [Y.DROP]
        got = Y.select(None, [_M(10, phase), _M(10 + Y.FAIL_GAP + 1, Y.DROP)], first=0)
        assert [m.phase for m in got] == [phase, Y.DROP]


def test_one_mark_per_side_per_5_bars_primary_wins():
    sel = lambda *ms: [(m.k, m.phase) for m in Y.select(None, list(ms), first=0)]
    assert sel(_M(10, Y.XB), _M(13, Y.BNB)) == [(13, Y.BNB)]              # same rank: the later
    assert sel(_M(10, Y.POP), _M(12, Y.XB)) == [(10, Y.POP)]              # primary beats secondary
    assert sel(_M(10, Y.REV), _M(12, Y.POP)) == [(10, Y.REV), (12, Y.POP)]  # the low and its pop are a pair
    assert sel(_M(10, Y.DROP), _M(14, Y.BXB)) == [(10, Y.DROP)]           # SPY 10/22 vs 10/28
    assert sel(_M(10, Y.XB), _M(15, Y.BNB)) == [(10, Y.XB), (15, Y.BNB)]  # 5 apart: both
    assert sel(_M(10, Y.XB), _M(12, Y.EXH)) == [(10, Y.XB), (12, Y.EXH)]  # other side: both


def test_one_mark_per_bar_and_the_window():
    got = Y.select(None, [_M(10, Y.BNB), _M(10, Y.EXH)], first=0)
    assert [(m.k, m.phase) for m in got] == [(10, Y.EXH)]
    got = Y.select(None, [_M(5, Y.POP), _M(30, Y.XB)], first=20)
    assert [m.k for m in got] == [30]


def test_cap_is_six_latest_in_time_order():
    ms = [_M(10 * i, Y.XB if i % 2 else Y.BXB) for i in range(1, 10)]
    got = Y.select(None, ms, first=0)
    assert [m.k for m in got] == [40, 50, 60, 70, 80, 90]


# ---------------------------------------------------------------------------------------------- live leg: confirmed only (D5)

def test_a_live_crossback_is_drawn_only_once_the_leg_resumes():
    for n in (83, 84, 85):                                 # the pullback held but no new high yet
        S = _S(CYCLE, n=n)
        out = _find(S)
        assert not [m for m in out["marks"] if m["label"] == "EMA crossback"]
        assert out["now"]["phase"] == "EMA crossback"      # NOW carries the unconfirmed state
        pend = [m for m in _find(S, cycle_unconfirmed=True)["marks"] if m["status"] == "pending"]
        assert [(m["label"], m["d0"]) for m in pend] == [("EMA crossback", "2025-04-28")]
    out = _find(_S(CYCLE, n=86))
    xb = [m for m in out["marks"] if m["label"] == "EMA crossback"]
    assert [(m["d0"], m["status"]) for m in xb] == [("2025-04-28", "confirmed")]


def test_a_live_exhaustion_top_waits_for_the_pullback_and_a_live_wedge_drop_is_now_only():
    S = _S(CYCLE, n=113)
    out = _find(S)
    assert not [m for m in out["marks"] if m["label"] == "Exhaustion ext."]
    assert out["now"]["phase"] == "Exhaustion extension"
    assert [m["d0"] for m in _find(_S(CYCLE, n=116))["marks"] if m["label"] == "Exhaustion ext."] == ["2025-06-06"]
    S = _S(CYCLE, n=119)                                   # the decisive drop bar, leg still up
    out = _find(S)
    assert out["now"]["phase"] == "Wedge drop"
    assert not [m for m in out["marks"] if m["label"] == "Wedge drop" and m["d0"] == "2025-06-17"]
    assert [m["d0"] for m in _find(_S(CYCLE, n=125))["marks"] if m["label"] == "Wedge drop"] == ["2025-06-17"]


# ------------------------------------------------------------------------------------------------------------ no lookahead

def test_no_lookahead_and_every_disappearance_has_a_reason():
    bars = _bars(CYCLE_BXB)
    full = C.build(bars)
    final = {(full.t(m.k), m.phase): m for m in Y.read(full, first=0)["all"]}
    prev, gone = set(), []
    for n in range(Y.MIN_BARS, len(bars) + 1):
        S = C.build(bars[:n])
        assert S.n == n and S.t(n - 1) == bars[n - 1]["t"]
        r = Y.read(S, first=0)
        assert all(m.k <= n - 1 for m in r["all"])
        assert all(m["d0"] <= S.t(n - 1) for m in _find(S)["marks"])
        conf = {(S.t(m.k), m.phase) for m in r["all"] if m.confirmed}
        gone += [(S.t(n - 1), d, p) for d, p in sorted(prev - conf)]
        prev = conf
    # the only two: a base n' break before the first pullback (Kell order: the break follows the crossback), and a
    # reversal extension that a lower low undercut
    assert gone == [("2025-04-25", "2025-04-21", "Base n' break"), ("2025-07-11", "2025-07-02", "Reversal extension")]
    # a drawn mark anchored at bar m is identical on bars[:m+20] and on the full bars (finished legs)
    for (d, phase), m in final.items():
        if m.k + 20 <= len(bars) and m.leg < len(Y.legs(full)) - 1:
            S = C.build(bars[:m.k + 20])
            again = {(S.t(x.k), x.phase): round(x.price, 6) for x in Y.read(S, first=0)["all"] if x.confirmed}
            assert again.get((d, phase)) == round(m.price, 6), (d, phase)


def test_find_is_pure_same_input_same_output():
    S = _S(CYCLE)
    assert _find(S) == _find(S)
    assert C.build(_bars(CYCLE)).c == S.c


# --------------------------------------------------------------------------------------------------------------- NOW states

@pytest.mark.parametrize("n, phase", [
    (66, "Down leg, stretched"), (67, "Reversal extension"), (69, "Wedge pop"), (86, "EMA crossback"),
    (96, "Pullback to the EMAs"), (112, "Exhaustion extension"), (119, "Wedge drop"),
    (114, "Exhaustion extension"),     # only via the PENDING exhaustion top (NOW carries the unconfirmed state, D5)
])
def test_now_point_in_time(n, phase):
    assert _find(_S(CYCLE, n=n))["now"]["phase"] == phase


def test_now_crossback_exit_is_under_the_ema_zone_not_over_it():
    S = _S(CYCLE, n=86)
    line = _find(S)["now"]["line"]
    k = S.n - 1
    want = min(min(S.l[k - 1:k + 1]), S.e20[k])
    assert "a close under %s ends it" % C.px(want) in line and want <= S.e10[k]


def test_now_a_dip_to_the_10_ema_right_after_the_pop_is_the_pop_holding_not_a_crossback(monkeypatch):
    S = _S(POP_THEN_TAG)
    k = S.n - 1
    pops = [m.k for m in Y.read(S, first=0)["shown"] if m.phase == Y.POP]
    assert Y.legs(S)[-1].up and pops and 0 < k - pops[-1] < Y.XB_MIN_AFTER_POP
    assert S.l[k] <= S.e10[k] + Y.TOUCH_ATR * S.atr[k]   # the low did tag the 10 EMA
    now = _find(S)["now"]
    assert now["phase"] == "Wedge pop" and now["line"].startswith("Wedge pop ")
    monkeypatch.setattr(Y, "XB_MIN_AFTER_POP", 0)          # control: without the rule it read "the buy" on day 3
    assert _find(S)["now"]["phase"] in (Y.XB, "Pullback to the EMAs")


def test_now_flags_an_exit_too_far_away():
    assert Y._exit(90.0, 100.0) == "a close under 90.00 ends it"
    wide = Y._exit(78.0, 100.0)                             # PSQL 12/04: 3.49 under 4.45
    assert wide.startswith("a close under 78.00 ends it") and "22% away: too wide" in wide
    assert C.check(wide) == [] and "stop" not in wide.lower() and "size" not in wide.lower()



def test_now_a_down_leg_pop_exits_under_the_pop_bar_the_same_line_as_after_the_turn():
    S = _S(CYCLE, n=69)                                    # the pop bar is the last bar; the leg has not turned yet
    k = S.n - 1
    line = _find(S)["now"]["line"]
    assert Y.legs(S)[-1].up is False and _find(S)["now"]["phase"] == "Wedge pop"
    assert "a close under %s ends it" % C.px(S.l[k]) in line and "too wide" not in line   # not the reversal low 3 bars back
    assert "a close under %s ends it" % C.px(min(S.l[k - 3:k + 1])) not in line


def test_now_down_leg_needs_a_decisive_pop():
    S = _S(DIP_SHORT, n=88)                                # the live down leg pokes back over its EMAs (XLE 12/04)
    k = S.n - 1
    assert Y.legs(S)[-1].up is False and S.c[k] > max(S.e10[k], S.e20[k]) and not Y._decisive_pop(S, k)
    now = _find(S)["now"]
    assert now["phase"] == "Testing the EMAs" and "not a wedge pop until a decisive close over" in now["line"]


def test_now_cites_only_drawn_marks():
    line = _find(_S(CYCLE, n=115))["now"]["line"]          # the exhaustion top is still pending here: never "last:"
    assert line.startswith("riding over the rising 10/20 EMA") and "exhaustion" not in line
    for segs in (CYCLE, CYCLE_BXB, RECLAIM, DIP_14, DIP_SHORT):
        b = _bars(segs)
        for n in range(Y.MIN_BARS, len(b) + 1):
            S = C.build(b[:n])
            out = _find(S)
            drawn = {C.md(m["d0"]) for m in out["marks"]} | {C.md(S.t(S.n - 1))}
            for md in re.findall(r"(?<![\d.])\d{1,2}/\d{1,2}(?![\d.])", out["now"]["line"]):
                if md != "10/20":
                    assert md in drawn, (segs, n, out["now"]["line"])


def test_chop_state_and_its_guard():
    S = _S(CHOP)
    assert Y._chop(S, S.n - 1)
    now = _find(S)["now"]
    assert now["phase"] == "Chop" and now["tone"] == "neutral" and now["line"].startswith("10/20 EMA flat and tangled")
    S = _S(CHOP_THEN_LEAVE)                                # the 20-bar count passes; today's spread does not
    k = S.n - 1
    assert sum(1 for j in range(k - 19, k + 1) if abs(S.e10[j] - S.e20[j]) < 0.3 * S.atr[j]) >= Y.CHOP_BARS
    assert abs(S.e10[k] - S.e20[k]) >= Y.CHOP_SPREAD_ATR * S.atr[k]
    assert not Y._chop(S, k) and _find(S)["now"]["phase"] != "Chop"
    assert not Y._chop(_S(CYCLE), _S(CYCLE).n - 1)


def test_a_drawn_pop_this_week_beats_chop_in_an_up_leg():
    S = _S(CHOP_BASE + [(2, 99.2), (1, 101.6), (1, 101.4), (1, 101.7)])   # flat tangled EMAs, closing over them
    k = S.n - 1
    assert Y._chop(S, k) and S.c[k] > max(S.e10[k], S.e20[k])
    LG = [Y.Leg(True, Y.LEG_START, k)]
    assert Y.now(S, LG, [])[0] == "Chop"                                   # control: no pop drawn -> chop
    pop = Y.Mark(k - 2, Y.POP, S.c[k - 2], "", 0)
    assert Y.now(S, LG, [pop])[0] == Y.POP                                 # KLAR 12/01-12/02: the drawn pop, not "no edge"
    old = Y.Mark(k - 8, Y.POP, S.c[k - 8], "", 0)
    assert Y.now(S, LG, [old])[0] == "Chop"                                # a pop older than a week gives way again


# --------------------------------------------------------------------------------------------------------------------- text

def test_no_atr_stop_or_persona_in_any_text_and_four_decimals_under_a_dollar():
    for segs in (CYCLE, CYCLE_BXB, RECLAIM, DIP_14, CHOP, GENTLE):
        for scale in (1.0, 0.005):
            b = _bars(segs, scale=scale)
            for n in range(Y.MIN_BARS, len(b) + 1, 4):
                S = C.build(b[:n])
                out = _find(S)
                assert C.check(out["now"]["phase"]) == [] and C.check(out["now"]["line"]) == [], out["now"]
                assert "ATR" not in out["now"]["line"]
                for m in out["marks"]:
                    assert C.label_ok("cycle", m["label"]) == []
                    assert C.check(m["hover"]["text"]) == [] and C.check(m["hover"]["title"]) == []
                if scale < 1:
                    prices = re.findall(r"\d+\.\d+", out["now"]["line"])
                    assert prices and all(len(p.split(".")[1]) == 4 for p in prices if float(p) < 1), out["now"]["line"]


# --------------------------------------------------------------------------------------------------------- floor + composer

def test_under_60_bars_is_not_enough_history_and_never_crashes():
    for n in (1, 5, 21, 59):
        S = _S(CYCLE, n=n)
        out = _find(S)
        assert out["marks"] == [] and out["now"]["phase"] == Y.NOT_ENOUGH and out["now"]["leg"] is None
    assert _find(_S(CYCLE, n=60))["now"]["phase"] != Y.NOT_ENOUGH


def test_composer_carries_the_area_and_the_payload_validates():
    b = _bars(CYCLE_BXB)
    p = compose.analyze("TEST", bars=b, debug=True)
    assert p["validated"] is True and K.validate(p) == []
    assert not [e for e in p["debug"].get("errors", []) if e.startswith("cycle")]
    S = C.build(C.clean(b))
    assert p["areas"]["cycle"] == _find(S)["marks"]
    assert p["cycle_now"]["phase"] == "Down leg, stretched" and p["cycle_now"]["tone"] == "bear"
    assert len(p["series"]["ema10"]) == len(p["series"]["ema20"]) == min(len(b), C.WINDOW)
    short = compose.analyze("TEST", bars=b[:59])
    assert short["areas"]["cycle"] == [] and short["validated"] is True
