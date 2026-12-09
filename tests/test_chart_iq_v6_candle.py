"""Chart IQ v7 candlestick area (api/services/chart_iq/v6/candle.py) on SYNTHETIC bars built here (no bars.db, no real
market data: the repo is public). Spec: lab/chart_iq_rebuild/v7/specs/candle.md.

Every rule is pinned from both sides: the shape / turn / gap exists -> it is found with the right date and price; a
near-miss just past one threshold -> it is not. Plus the context gates (move into it, the extreme, a level or volume,
a location for thrust candles), the proof rules (follow-through, hold, THE turn, live marks), the selection rules (caps,
one mark per turn, spacing, the weak-family rank, plain gaps, the now candle, the left edge, the prev bonus), the data
guards (split, half-day, short history) and no lookahead.

The fixture base: alternating 99.6 / 100.4 bodies inside a 99-101 range, so every true range is 2.00 and the prior
bar's Wilder ATR is about 2.00 when a test bar is appended; volume 1,000,000 (vm 1.0).
"""
import datetime as dt

import pytest

from api.services.chart_iq.v6 import candle as CA
from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K

V = 1_000_000


# ------------------------------------------------------------------------------------------------------------ fixtures

def dated(rows, d0=dt.date(2025, 1, 2)):
    """rows: (o, h, l, c[, v]) -> bars on consecutive weekdays."""
    out, day = [], d0
    for r in rows:
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        o, h, l, c = r[:4]
        out.append({"t": day.isoformat(), "o": o, "h": h, "l": l, "c": c, "v": r[4] if len(r) > 4 else V})
        day += dt.timedelta(days=1)
    return out


def filler(n=40):
    return [((99.6, 101.0, 99.0, 100.4) if i % 2 == 0 else (100.4, 101.0, 99.0, 99.6)) for i in range(n)]


P_RED = (100.4, 101.0, 99.0, 100.0)      # prior bar, red, closes 100.00
P_GREEN = (99.6, 101.0, 99.0, 100.0)     # prior bar, green, closes 100.00


def chart(*rows, n=40):
    """filler(n) + rows; returns (B, k of the last row)."""
    bars = dated(filler(n) + list(rows))
    B = CA.Chart(C.build(bars))
    return B, B.n - 1


def keys(B, k):
    return [s[0] for s in CA.shapes(B, k)]


def shapes_of(*rows, n=40):
    B, k = chart(*rows, n=n)
    assert abs(B.a[k] - 2.0) < 0.1, "fixture assumption: prior ATR ~2.00, got %.3f" % B.a[k]
    return keys(B, k)


def decline(c0=100.0, n=10, step=1.0):
    """n red bars, each closing `step` lower (o = prior close)."""
    rows, c = [], c0
    for _ in range(n):
        o, c = c, c - step
        rows.append((o, o + 0.2, c - 0.2, c))
    return rows


def rally(c0, n=15, step=0.5):
    rows, c = [], c0
    for _ in range(n):
        o, c = c, c + step
        rows.append((o, c + 0.2, o - 0.2, c))
    return rows


def flat(c, n=10):
    return [((c - 0.3, c + 0.5, c - 0.5, c + 0.3) if i % 2 == 0 else (c + 0.3, c + 0.5, c - 0.5, c - 0.3))
            for i in range(n)]


def reading(B, k, key, nb=1):
    return CA.context(B, k, key, nb)


def r_of(B, k, name, nb=1):
    """A bare reading for outcome(): the group's extremes over its nb bars."""
    S = B.S
    return {"name": name, "lo": min(S.l[k - nb + 1:k + 1]), "hi": max(S.h[k - nb + 1:k + 1]), "nb": nb}


ENGULF_P = (90.6, 91.9, 89.6, 89.8)      # an upper wick to 91.90, so the close is no key reversal
ENGULF_T = (89.7, 91.8, 89.5, 91.6)


def engulf_chart(after=None):
    """A decline into a bullish engulfing at the swing low (low 89.50), then a rally and a flat top."""
    rows = filler(40) + decline(100.0, 10) + [ENGULF_P, ENGULF_T]
    rows += after if after is not None else rally(91.6, 15) + flat(99.1, 10)
    bars = dated(rows)
    return bars, 51      # index of ENGULF_T


def run(bars, prev=None):
    S = C.build(bars)
    return S, CA.find(S, C.make_ctx(S, "TEST"), prev)


def valid(marks, S):
    dates = {S.t(k) for k in range(S.n)}
    for m in marks:
        assert K.validate_mark(m, S.t(S.n - 1), dates) == [], m


# ------------------------------------------------------------------------------------------------ the library itself

def test_vocabulary_is_the_closed_list_and_every_word_is_clean():
    assert set(CA.LABEL.values()) <= set(C.CANDLE_LABELS)
    for key, (label, bias, fam, weight, meaning) in CA.LIB.items():
        assert C.label_ok("candle", label) == [], key
        assert len(label) <= C.LABEL_MAX
        assert C.check(meaning) == [], key                    # no "stop", "target", odds, ... in a hover
        assert fam in ("rev", "weak", "thrust", "unr", "flush", "vol", "gap", "inside", "watch")
    # fix round 2 (judge 12/07): the setup-bar reads on the last bar, with the trigger price, are the `watch` family
    assert {v[0] for v in CA.LIB.values() if v[2] == "watch"} == {"Red day", "Undercut"}
    labels = set(CA.LABEL.values())
    # v8 (candle seat): the team's inside day is read by the candle area on the now bar; the pattern area's setup label
    # of the same word on the same bar wins the text (C5)
    assert "Inside day" in labels and "Inside day" in C.CANDLE_LABELS
    assert "HVC" not in labels and "EP" not in labels          # D6; owner 12/07: never "EP"
    assert not any("episodic" in m.lower() for m in CA.MEANING.values())
    for k in ("hammer", "star", "bull_engulf", "bear_engulf", "piercing", "dark_cloud", "morning_star", "evening_star",
              "bull_harami", "bear_harami", "bull_harami_x", "bear_harami_x", "tweezer_bot", "tweezer_top",
              "hanging", "inv_hammer", "dragonfly", "gravestone", "ll_doji_bot", "ll_doji_top", "doji_bot", "doji_top",
              "bull_maru", "bear_maru", "soldiers", "crows", "bull_kick", "bear_kick", "bull_outside", "bear_outside",
              "bull_kr", "bear_kr", "up_rev", "down_rev", "unr", "shakeout", "hvc", "heavy_sell", "hve_up", "hve_dn"):
        assert k in CA.LIB, k                                 # the library the owner asked for (12/07)


def test_bias_sets_agree_with_the_library():
    for key, v in CA.LIB.items():
        assert (key in CA.BULL) is bool(v[1])
    assert CA.REVERSAL == {k for k, v in CA.LIB.items() if v[2] in ("rev", "weak")}


# ------------------------------------------------------------------------------------------------- step 1: the shapes

@pytest.mark.parametrize("name, hit, miss", [
    ("bull_kr", (99.0, 101.8, 98.5, 101.5), (99.0, 101.8, 98.5, 100.95)),          # close must clear the prior high
    ("bear_kr", (101.0, 101.5, 98.2, 98.5), (101.0, 101.5, 98.2, 99.05)),          # close must break the prior low
    ("oops", (98.7, 99.8, 98.5, 99.6), (98.9, 99.8, 98.5, 99.6)),                  # open must be 0.1 ATR under p.l
    ("hammer_sh", (100.0, 100.4, 98.2, 100.3), (100.0, 100.15, 99.0, 100.1)),      # range >= 0.8 ATR
    ("star_sh", (100.0, 101.8, 99.6, 99.7), (100.0, 101.8, 98.9, 99.0)),           # upper wick >= 2x body
    ("doji_sh", (100.0, 101.0, 99.0, 100.1), (100.0, 101.0, 99.0, 100.3)),         # body <= 10% of range
])
def test_one_bar_and_reversal_shapes(name, hit, miss):
    assert name in shapes_of(P_RED, hit)
    assert name not in shapes_of(P_RED, miss)


def test_doji_family_is_split_by_its_wicks():
    assert "dragonfly_sh" in shapes_of(P_RED, (100.0, 100.05, 98.0, 100.0))      # all lower wick
    assert "gravestone_sh" in shapes_of(P_RED, (100.0, 102.0, 99.95, 100.0))     # all upper wick
    assert "ll_doji_sh" in shapes_of(P_RED, (100.0, 101.5, 98.5, 100.05))        # wide, wicks both ways
    plain = shapes_of(P_RED, (100.0, 101.0, 99.0, 100.1))
    assert "doji_sh" in plain and not {"dragonfly_sh", "gravestone_sh", "ll_doji_sh"} & set(plain)
    assert "hammer_sh" not in shapes_of(P_RED, (100.0, 100.05, 98.0, 100.0))     # a doji body is not a hammer


def test_engulfing_both_sides_and_body_threshold():
    assert "bull_engulf" in shapes_of(P_RED, (99.6, 101.1, 99.5, 101.0))
    assert "bull_engulf" not in shapes_of(P_RED, (99.6, 101.1, 99.5, 100.7))       # body 1.1 < 0.6 ATR
    assert "bear_engulf" in shapes_of(P_GREEN, (100.4, 100.5, 98.9, 99.0))
    assert "bear_engulf" not in shapes_of(P_GREEN, (100.4, 100.5, 98.9, 99.3))
    assert "bull_engulf" not in shapes_of(P_GREEN, (99.6, 101.1, 99.5, 101.0))     # the prior bar must be red


def test_piercing_line_and_dark_cloud_cover():
    long_red, long_green = (101.0, 101.2, 98.8, 99.0), (99.0, 101.2, 98.8, 101.0)
    assert "piercing" in shapes_of(long_red, (98.5, 100.6, 98.4, 100.5))          # past the middle (100.00)
    assert "piercing" not in shapes_of(long_red, (98.5, 100.0, 98.4, 99.9))       # under the middle
    assert "dark_cloud" in shapes_of(long_green, (101.5, 101.6, 99.4, 99.5))
    assert "dark_cloud" not in shapes_of(long_green, (101.5, 101.6, 100.1, 100.2))
    assert "piercing" not in shapes_of(P_RED, (98.5, 100.6, 98.4, 100.5))         # the first body must be long


def test_harami_and_harami_cross():
    mother = (101.2, 101.4, 98.6, 98.8)                                           # long red, body 2.4
    assert "bull_harami" in shapes_of(mother, (99.5, 100.4, 99.3, 100.2))
    assert "bull_harami_x" in shapes_of(mother, (99.9, 100.5, 99.3, 99.95))
    assert not {"bull_harami", "bull_harami_x"} & set(shapes_of((100.8, 101.0, 98.9, 99.2),
                                                                 (99.5, 100.4, 99.3, 100.2)))   # mother body < 1 ATR
    assert "bear_harami" in shapes_of((98.8, 101.4, 98.6, 101.2), (100.6, 100.7, 99.6, 99.8))


def test_morning_and_evening_star():
    assert "morning_star" in shapes_of((101.0, 101.2, 98.8, 99.0), (98.9, 99.2, 98.2, 98.6), (98.8, 100.6, 98.6, 100.5))
    assert "morning_star" not in shapes_of((101.0, 101.2, 98.8, 99.0), (98.9, 99.2, 98.2, 98.6),
                                           (98.8, 99.9, 98.6, 99.8))              # third close under the middle
    assert "evening_star" in shapes_of((99.0, 101.2, 98.8, 101.0), (101.1, 101.8, 100.8, 101.4),
                                       (101.2, 101.4, 99.4, 99.5))


def test_three_white_soldiers_and_three_black_crows():
    up = [(99.0, 100.6, 98.9, 100.5), (100.0, 102.1, 99.9, 102.0), (101.5, 103.6, 101.4, 103.5)]
    assert "soldiers" in shapes_of(*up)
    assert "soldiers" not in shapes_of(*up[:2], (101.5, 102.6, 101.4, 101.9))      # the third must close higher
    assert "crows" in shapes_of((101.0, 101.1, 99.4, 99.5), (100.0, 100.1, 97.9, 98.0), (98.5, 98.6, 96.4, 96.5))


def test_tweezers_need_the_same_price_to_within_a_hair():
    assert "tweezer_bot" in shapes_of((100.4, 100.5, 98.0, 98.4), (98.5, 99.9, 98.05, 99.8))
    assert "tweezer_bot" not in shapes_of((100.4, 100.5, 98.0, 98.4), (98.5, 99.9, 97.6, 99.8))   # 0.4 apart
    assert "tweezer_top" in shapes_of((99.6, 102.0, 99.5, 101.6), (101.5, 101.95, 100.1, 100.2))


def test_marubozu_needs_a_long_body_and_almost_no_wicks():
    assert "bull_maru" in shapes_of(P_RED, (99.0, 101.85, 98.95, 101.8))
    assert "bull_maru" not in shapes_of(P_RED, (99.0, 102.4, 98.6, 101.8))         # wicks 26% of the range


def test_outside_day_and_reversal_days():
    assert "bull_outside" in shapes_of(P_RED, (99.5, 101.2, 98.6, 100.9))
    assert "bear_outside" in shapes_of(P_GREEN, (100.5, 101.4, 98.8, 99.1))
    assert "up_rev" in shapes_of(P_RED, (99.5, 100.6, 98.0, 100.4, 1.3 * V))       # a new 20-day low, closed up
    assert "up_rev" not in shapes_of(P_RED, (99.5, 100.6, 98.0, 100.4, 1.0 * V))    # needs 1.2x volume
    assert "down_rev" in shapes_of(P_GREEN, (100.5, 102.0, 99.4, 99.6, 1.3 * V))


def test_undercut_and_reclaim_needs_a_low_that_mattered():
    rows = filler(40)
    rows[25] = (100.0, 101.0, 97.0, 100.4)                 # a swing low price rallied 2 ATR off
    B = CA.Chart(C.build(dated(rows + [(98.0, 98.6, 96.5, 98.4)])))
    k = B.n - 1
    assert "unr" in keys(B, k)
    r = reading(B, k, "unr")
    assert r["name"] == "unr" and any("97.00" in x for x in r["notes"])
    B = CA.Chart(C.build(dated(rows + [(98.0, 98.6, 96.5, 96.9)])))
    assert "unr" not in keys(B, B.n - 1)                    # did not close back over it
    rows[25] = (100.0, 101.0, 98.6, 100.4)                  # a 1.2 ATR wiggle low is not a level to undercut
    B = CA.Chart(C.build(dated(rows + [(98.5, 99.0, 98.3, 98.9)])))
    assert "unr" not in keys(B, B.n - 1)


def test_kicker_needs_a_real_gap_and_volume():
    p = (100.6, 101.0, 99.4, 99.6)                         # red, body 1.0
    assert "bull_kick" in shapes_of(p, (102.0, 103.2, 101.9, 103.0, 1.2 * V))
    assert "bull_kick" in shapes_of(p, (102.0, 103.2, 101.9, 103.0, 0.8 * V))
    assert "bull_kick" in shapes_of(p, (102.0, 103.2, 101.9, 103.0, 0.7 * V))      # r13: the bull kicker reads no volume
    assert "bull_kick" not in shapes_of(p, (100.7, 102.0, 100.6, 101.8, 1.2 * V))  # under 0.25 ATR over the red open
    q = (99.4, 100.6, 99.2, 100.4)                         # green, body 1.0
    assert "bear_kick" in shapes_of(q, (98.3, 98.4, 97.3, 97.5, 1.2 * V))
    assert "bear_kick" not in shapes_of(q, (98.3, 98.4, 97.3, 97.5, 0.7 * V))


def test_a_gap_must_also_be_three_quarters_of_an_atr():
    """A 2% gap on a wide-ranging chart is noise. Base range 6 -> prior ATR ~6, so a +2.5% gap (2.5 points) is
    under 0.75 ATR (4.5)."""
    rows = [((99.0, 103.0, 97.0, 101.0) if i % 2 == 0 else (101.0, 103.0, 97.0, 99.0)) for i in range(40)]
    p = (101.0, 101.5, 99.5, 100.0)
    bars = dated(rows + [p, (102.5, 106.0, 102.3, 105.5, 1.6 * V)])
    B = CA.Chart(C.build(bars))
    assert B.a[B.n - 1] > 5.0
    assert not {"gap_go", "gap_up"} & set(keys(B, B.n - 1))   # (r13: the team's kicker reads no gap size)
    bars = dated(rows + [p, (105.0, 111.0, 104.8, 110.5, 1.6 * V)])                    # +5%, 5 points
    assert "gap_go" in keys(CA.Chart(C.build(bars)), B.n - 1)


def test_gap_reversal_both_sides():
    assert "bull_gaprev" in shapes_of(P_RED, (96.8, 99.1, 96.6, 99.0, 1.6 * V))
    assert "bull_gaprev" not in shapes_of(P_RED, (96.8, 99.1, 96.6, 99.0, 1.4 * V))  # vm >= 1.5
    assert "bear_gaprev" in shapes_of(P_RED, (103.2, 103.4, 100.9, 101.0, 1.6 * V))
    assert "bear_gaprev" not in shapes_of(P_RED, (102.8, 103.0, 100.9, 101.0, 1.6 * V))  # gap >= 3%


def test_gap_and_go_gap_up_gap_down():
    assert "gap_go" in shapes_of(P_RED, (102.5, 103.7, 102.3, 103.5, 1.6 * V))
    assert "gap_go" not in shapes_of(P_RED, (102.5, 103.7, 102.3, 103.5, 1.4 * V))   # a <4% gap needs 1.5x
    assert "gap_go" in shapes_of(P_RED, (104.5, 105.7, 104.3, 105.5, 1.3 * V))       # a >=4% gap needs 1.2x
    up = shapes_of(P_RED, (105.0, 105.5, 103.8, 104.0, 1.3 * V))
    assert "gap_up" in up and "gap_go" not in up
    assert "gap_down" in shapes_of(P_GREEN, (97.5, 97.7, 96.8, 97.0, 1.6 * V))
    assert "gap_down" not in shapes_of(P_GREEN, (97.5, 99.3, 96.8, 99.2, 1.6 * V))   # closed back in p's range


def test_big_volume_and_heavy_selling():
    assert "hvc" in shapes_of(P_RED, (100.2, 102.4, 100.1, 102.2, 2.6 * V))
    assert "hvc" not in shapes_of(P_RED, (100.2, 102.4, 100.1, 102.2, 1.9 * V))
    assert "heavy_sell" in shapes_of(P_GREEN, (99.8, 99.9, 97.6, 97.8, 2.6 * V))
    assert "heavy_sell" not in shapes_of(P_GREEN, (99.8, 99.9, 97.6, 97.8, 1.9 * V))


def test_hve_needs_history_a_record_and_a_real_move():
    """HVE = the highest volume on the chart. An index day (Russell reconstitution) prints record volume on a quiet
    bar; that is plumbing, not money, so HVE also needs a move of 1 ATR and a close at the right end."""
    B, k = chart((100.0, 102.4, 99.9, 102.3, 3 * V), n=130)
    assert "hve_up" in keys(B, k)
    B, k = chart((100.0, 100.6, 99.6, 100.4, 3 * V), n=130)          # record volume, +0.4%: not an HVE
    assert not {"hve_up", "hve_dn"} & set(keys(B, k))
    B, k = chart((100.0, 102.4, 99.9, 102.3, 3 * V), n=100)          # under HVE_MIN_BARS of history
    assert "hve_up" not in keys(B, k)
    B, k = chart((99.5, 99.6, 97.0, 97.1, 3 * V), n=130)            # -2.5 off a 99.60 close
    assert "hve_dn" in keys(B, k)


def test_shakeout_flush_and_reclaim():
    rows = [P_GREEN, (99.0, 99.2, 97.0, 97.4, 1.9 * V), (97.5, 99.0, 97.3, 98.8), (98.8, 100.6, 98.7, 100.5)]
    B, _ = chart(*rows)
    k = B.n - 3
    assert CA.flush(B, k) and CA.reclaim(B, k) == k + 2
    rows[2] = (97.5, 97.6, 96.5, 96.8)                      # a close under the flush low comes first
    B, _ = chart(*rows)
    assert CA.reclaim(B, B.n - 3) is None
    B, _ = chart(P_GREEN, (99.0, 99.2, 97.0, 97.4, 1.5 * V), (97.5, 100.6, 97.3, 100.5))
    assert not CA.flush(B, B.n - 2)                         # 1.5x with no gap is no flush


def test_shakeout_reclaim_window_is_seven_sessions():
    flush_bar = (99.0, 99.2, 97.0, 97.4, 1.9 * V)
    slow = [(97.5, 98.0, 97.3, 97.8)] * 5 + [(97.8, 100.6, 97.7, 100.5)]          # bought back on the 6th session
    B, _ = chart(P_GREEN, flush_bar, *slow)
    k = B.n - 7
    assert CA.flush(B, k) and CA.reclaim(B, k) == k + 6
    late = [(97.5, 98.0, 97.3, 97.8)] * 7 + [(97.8, 100.6, 97.7, 100.5)]          # the 8th: too late
    B, _ = chart(P_GREEN, flush_bar, *late)
    assert CA.reclaim(B, B.n - 9) is None


# ------------------------------------------------------------------------------------------------ step 2: the context

def test_reversal_needs_a_move_into_it():
    hammer = (90.0, 90.4, 88.0, 90.3)
    B, k = chart(*decline(100.0, 10), hammer)
    r = reading(B, k, "hammer_sh")
    assert r is not None and r["name"] == "hammer" and r["notes"][0].startswith("after a ")
    B, k = chart((100.0, 100.4, 98.0, 100.3))                # the same hammer with no drop into it
    assert "hammer_sh" in keys(B, k) and reading(B, k, "hammer_sh") is None


def test_the_same_shape_is_a_hammer_at_a_low_and_a_hanging_man_at_a_high():
    r = rally(100.0, 15)
    top = r[-1][3]
    B, k = chart(*r, (top + 0.2, top + 0.75, top - 1.6, top + 0.7, 1.6 * V))
    got = reading(B, k, "hammer_sh")
    assert got is not None and got["name"] == "hanging" and CA.LABEL["hanging"] == "Hanging man"
    B, k = chart(*decline(100.0, 10), (90.0, 91.9, 89.8, 90.3, 1.6 * V))
    got = reading(B, k, "star_sh")
    assert got is not None and got["name"] == "inv_hammer" and CA.LABEL["inv_hammer"] == "Inverted hammer"


def test_weak_shapes_need_the_extreme_and_a_level_or_volume():
    B, k = chart(*decline(100.0, 10), (90.0, 91.9, 89.8, 90.3, 1.0 * V))     # inverted hammer, no level, no volume
    assert reading(B, k, "star_sh") is None
    doji = (90.0, 91.0, 89.0, 90.05)
    B, k = chart(*decline(100.0, 10), doji)
    assert "doji_sh" in keys(B, k) and reading(B, k, "doji_sh") is None       # alone at a low: indecision
    pre = filler(20) + [(100.0, 101.0, 89.0, 99.8)] + filler(19)              # a swing low at 89.00 earlier
    bars = dated(pre + decline(100.0, 10) + [doji])
    B = CA.Chart(C.build(bars))
    r = reading(B, B.n - 1, "doji_sh")
    assert r is not None and r["name"] == "doji_bot" and any("low (89.00)" in x for x in r["notes"])


def test_thrust_candles_need_a_location():
    B, k = chart(P_RED, (99.0, 101.85, 98.95, 101.8))                         # a close over the 20-day high
    r = reading(B, k, "bull_maru")
    assert r is not None and "a close over the 20-day high" in r["notes"]
    B, k = chart(P_RED, (97.8, 100.45, 97.75, 100.4))                         # mid-range, no breakout, no low
    assert "bull_maru" in keys(B, k) and reading(B, k, "bull_maru") is None


def test_a_reversal_name_beats_a_thrust_reading_of_the_same_bar():
    rev = {"name": "bull_engulf", "score": 5.0}
    thrust = {"name": "bull_maru", "score": 9.0}
    assert CA._better(rev, thrust) is True and CA._better(thrust, rev) is False
    assert CA._better({"name": "hvc", "score": 9.0}, {"name": "hammer", "score": 5.0}) is True


def test_level_wording_says_n_year_unless_the_bars_start_at_the_listing():
    rows = filler(260) + rally(100.0, 12, 1.0)
    top = max(r[1] for r in rows)
    bars = dated(rows + [(110.5, top + 0.2, 109.0, 109.3)])
    B = CA.Chart(C.build(bars))
    k = B.n - 1
    assert B.n < C.N_BARS
    txt, at = CA._level(B, k, top + 0.2, "high")
    assert txt.startswith("the all-time high") and at is True


# --------------------------------------------------------------------------------------------------- step 3: the proof

def test_history_engulfing_is_found_with_its_date_and_price():
    bars, k = engulf_chart()
    S, res = run(bars)
    m = [x for x in res["marks"] if x["d0"] == bars[k]["t"]]
    assert len(m) == 1
    m = m[0]
    assert (m["label"], m["role"], m["at"], m["status"], m["price"]) == ("Engulfing", "bull", "low", "confirmed", 89.5)
    assert m["id"] == "candle:%s" % bars[k]["t"] and m["yields_to"] == []
    assert m["detail"]["pattern"] == "bull_engulf" and m["detail"]["now"] is False and m["detail"]["bars"] == 2
    valid(res["marks"], S)


def test_history_engulfing_that_failed_is_not_shown():
    fail = [(91.6, 91.9, 91.0, 91.2), (91.2, 91.3, 88.6, 88.8), (88.8, 89.0, 88.0, 88.4)] + rally(88.4, 15) + flat(96, 8)
    bars, k = engulf_chart(after=fail)
    _, res = run(bars)
    assert bars[k]["t"] not in {m["d0"] for m in res["marks"]}


def test_history_reversal_without_follow_through_is_not_shown():
    bars, k = engulf_chart(after=flat(91.0, 20))             # held, but never ran 1.5 ATR, and is old
    _, res = run(bars)
    assert bars[k]["t"] not in {m["d0"] for m in res["marks"]}


def test_a_young_intact_reversal_is_shown_as_live_pending():
    """Within LIVE_BARS a reversal that has not failed and is still the extreme shows as pending (live), with the
    closes that confirm and cancel it in its hover."""
    young, k = engulf_chart(after=flat(91.0, 6))             # 6 sessions old, held, not yet run 1.5 ATR
    B = CA.Chart(C.build(young))
    r = CA.context(B, k, "bull_engulf", 2)
    assert r is not None
    c = CA.judge(B, k, dict(r, notes=list(r["notes"])), False)
    assert c is not None and c["live"] is True and c["state"] == "pending"
    S, res = run(young)
    m = [x for x in res["marks"] if x["d0"] == young[k]["t"]]
    assert len(m) == 1 and m[0]["status"] == "pending" and m[0]["detail"]["live"] is True
    assert "cancels it" in m[0]["hover"]["text"]
    valid(res["marks"], S)
    old, _ = engulf_chart(after=flat(91.0, 20))              # the same candle 20 sessions on, still never ran
    B = CA.Chart(C.build(old))
    assert CA.judge(B, k, dict(r, notes=list(r["notes"])), False) is None


def test_swing_extreme_tolerance_back_and_forward():
    rows = filler(40) + [(99.5, 100.5, 98.0, 99.8)] + filler(15)
    k = 40
    B = CA.Chart(C.build(dated(rows)))
    assert CA.is_swing_extreme(B, k, True)
    a = B.a[k]
    for later, ok in ((0.05, True), (0.3, False)):           # a retest vs a lower low within 10 sessions
        r = list(rows)
        r[k + 5] = (99.6, 101.0, 98.0 - later * a, 100.4)
        assert CA.is_swing_extreme(CA.Chart(C.build(dated(r))), k, True) is ok
    for earlier, ok in ((0.3, True), (0.8, False)):          # a higher low under an earlier one is still the turn
        r = list(rows)
        r[k - 5] = (99.6, 101.0, 98.0 - earlier * a, 100.4)
        assert CA.is_swing_extreme(CA.Chart(C.build(dated(r))), k, True) is ok


def test_plain_gap_fails_only_past_its_middle():
    gap = (102.5, 103.7, 102.3, 103.5, 1.6 * V)              # gap & go off 100.00: middle 101.25, low 102.30
    held = [(103.4, 103.6, 101.6, 101.8)]                     # closes under the bar low, over the middle
    B, _ = chart(P_RED, gap, *held)
    k = B.n - 2
    assert CA.gap_mid(B.S, k) == pytest.approx(101.25)
    assert CA.outcome(B, r_of(B, k, "gap_go"), k)[0] == "pending"     # not half filled, < 10 sessions
    assert CA.outcome(B, r_of(B, k, "hammer"), k)[0] == "failed"     # any other candle fails on its low (102.30)
    # fix round 2 (judge 12/07): a kicker fails only once its gap is filled, a close under the first day's open (100.40)
    assert CA.outcome(B, r_of(B, k, "bull_kick", 2), k)[0] == "pending"
    B, _ = chart(P_RED, gap, (103.4, 103.6, 100.1, 100.2))
    assert CA.outcome(B, r_of(B, B.n - 2, "bull_kick", 2), B.n - 2)[0] == "failed"
    B, _ = chart(P_RED, gap, (103.4, 103.6, 100.8, 101.0))
    assert CA.outcome(B, r_of(B, B.n - 2, "gap_go"), B.n - 2)[0] == "failed"
    assert CA.outcome(B, r_of(B, B.n - 2, "bull_kick", 2), B.n - 2)[0] == "pending"   # 101.00 is over 100.40


def test_a_group_fails_on_its_own_extreme():
    """A morning star fails on a close under the STAR's low (the group's low), not the third bar's."""
    rows = [(101.0, 101.2, 98.8, 99.0), (98.9, 99.2, 98.2, 98.6), (98.8, 100.6, 98.6, 100.5)]
    B, _ = chart(*rows, (100.5, 100.6, 98.3, 98.4))          # closes under bar 3's low (98.6), over the star (98.2)
    k = B.n - 2
    assert CA.outcome(B, r_of(B, k, "morning_star", 3), k)[0] != "failed"
    assert CA.outcome(B, r_of(B, k, "hammer", 1), k)[0] == "failed"


# ------------------------------------------------------------------------------------------- step 4: pick and the caps

def _cand(B, k, name, score, recent=False, nb=1, live=False):
    S = B.S
    return {"k": k, "name": name, "score": score, "notes": [], "bull": name in CA.BULL, "state": "confirmed",
            "recent": recent, "live": live, "run": 3.0, "t": S.t(k), "nb": nb, "lo": S.l[k], "hi": S.h[k]}


@pytest.fixture
def B80():
    return CA.Chart(C.build(dated(filler(80))))


@pytest.fixture
def B100():
    return CA.Chart(C.build(dated(filler(100))))


@pytest.fixture
def no_age(monkeypatch):
    """The selection rules below (caps, spacing, one turn, plain gaps, the left edge, the prev bonus, majors) are pinned
    on marks 20-60 sessions old; fix round 2 (judge 12/07) limits history to the last HIST_AGE_MAX = 25 sessions, a rule
    pinned on its own in test_history_is_the_current_setup_plus_the_hve_landmark. Here the age limit is lifted so each
    test still isolates its own rule."""
    monkeypatch.setattr(CA, "HIST_AGE_MAX", 10_000)


def _pick(B, cands, prev=()):
    return [(c["k"], c["name"]) for c in CA.select(B, cands, 21, B.S.t(B.n - 1), set(prev))[0]]


def test_caps_history_plus_one_now(B100, no_age):
    """v8: the team draws few candles; CAP_HISTORY history marks + the now candle. The cap is a ceiling under the
    composer's budget, never a quota."""
    names = ["hammer", "star", "bull_kr", "bear_kr", "oops", "bear_engulf", "bull_engulf", "dark_cloud", "piercing"]
    cands = [_cand(B100, 31 + 6 * i, nm, 9 - i * 0.1) for i, nm in enumerate(names)]
    cands.append(_cand(B100, 99, "gap_down", 6.0, recent=True))
    got = _pick(B100, cands)
    assert len(got) == CA.CAP_TOTAL <= C.BUDGET["desktop"]["candle"] and (99, "gap_down") in got
    assert len([g for g in got if g[0] != 99]) == CA.CAP_HISTORY


def test_one_mark_per_turn_and_spacing(B80, no_age):
    assert _pick(B80, [_cand(B80, 40, "hammer", 8), _cand(B80, 47, "bull_engulf", 7)]) == [(40, "hammer")]
    assert _pick(B80, [_cand(B80, 40, "hammer", 8), _cand(B80, 47, "bear_engulf", 7)]) == [(40, "hammer"),
                                                                                          (47, "bear_engulf")]
    assert _pick(B80, [_cand(B80, 40, "hammer", 8), _cand(B80, 43, "star", 7)]) == [(40, "hammer")]   # < 5 apart
    assert _pick(B80, [_cand(B80, 40, "hammer", 8), _cand(B80, 52, "hammer", 7)]) == [(40, "hammer")]  # label < 20
    assert _pick(B80, [_cand(B80, 40, "hammer", 8), _cand(B80, 61, "hammer", 7)]) == [(40, "hammer"), (61, "hammer")]


def test_a_weak_shape_never_takes_a_turn_from_a_real_event(B80, no_age):
    """ANF 8/27/26: a Harami beat the +20.6%, 15.5x Gap & go the day before. The weak family ranks at WEAK_RANK."""
    got = _pick(B80, [_cand(B80, 50, "gap_go", 7.0), _cand(B80, 51, "bear_harami", 8.0)])
    assert got == [(50, "gap_go")]
    assert 8.0 * CA.WEAK_RANK < 7.0


def test_now_candle_is_exempt_from_one_turn(B80):
    got = _pick(B80, [_cand(B80, 70, "shakeout", 8), _cand(B80, 79, "gap_go", 6.0, recent=True)])
    assert got == [(70, "shakeout"), (79, "gap_go")]


def test_now_candle_needs_its_score(B80):
    assert _pick(B80, [_cand(B80, 79, "hammer", 3.4, recent=True)]) == []           # score >= NOW_MIN_SCORE (3.5)
    assert _pick(B80, [_cand(B80, 79, "hammer", 3.5, recent=True)]) == [(79, "hammer")]


def test_a_newer_opposite_candle_takes_the_now_slot(B80):
    """CELH 12/2-12/3/26: an Evening star, then a bullish Engulfing the next day. The newest word wins."""
    got = _pick(B80, [_cand(B80, 78, "evening_star", 9.0, recent=True, nb=3),
                      _cand(B80, 79, "bull_engulf", 5.0, recent=True, nb=2)])
    assert got == [(79, "bull_engulf")]
    got = _pick(B80, [_cand(B80, 78, "bull_kick", 9.0, recent=True, nb=2),
                      _cand(B80, 79, "hammer", 5.0, recent=True)])
    assert got == [(78, "bull_kick")]                       # same side: the stronger one stays


def test_at_most_two_plain_gaps_in_history(B80, no_age):
    got = _pick(B80, [_cand(B80, 32, "gap_go", 9), _cand(B80, 45, "gap_down", 8.5), _cand(B80, 58, "gap_go", 8.4),
                      _cand(B80, 70, "bull_kick", 8)])
    assert got == [(32, "gap_go"), (45, "gap_down"), (70, "bull_kick")]     # a kicker is not a plain gap


def test_left_edge_rule(B80, no_age):
    assert _pick(B80, [_cand(B80, 21 + CA.SWING - 1, "hammer", 9)]) == []
    assert _pick(B80, [_cand(B80, 21 + CA.SWING, "hammer", 9)]) == [(21 + CA.SWING, "hammer")]
    three = _cand(B80, 21 + CA.SWING + 1, "morning_star", 9, nb=3)          # a group counts from its first bar
    assert _pick(B80, [three]) == []


def test_prev_bonus_breaks_a_near_tie_only(B80, no_age):
    a, b = 50, 53                                          # both in the same calendar month
    assert CA.recency(B80.S.t(79), B80.S.t(a)) == CA.recency(B80.S.t(79), B80.S.t(b))
    near = [_cand(B80, a, "hammer", 6.0), _cand(B80, b, "bull_engulf", 5.9)]
    assert _pick(B80, near) == [(a, "hammer")]
    assert _pick(B80, near, prev={CA.mark_id(B80.S.t(b))}) == [(b, "bull_engulf")]
    far = [_cand(B80, a, "hammer", 6.0), _cand(B80, b, "bull_engulf", 5.5)]
    assert _pick(B80, far, prev={CA.mark_id(B80.S.t(b))}) == [(a, "hammer")]


def test_recency_moves_by_calendar_month_only():
    assert CA.recency("2026-12-04", "2026-12-01") == 1.0
    assert CA.recency("2026-12-04", "2026-11-30") == CA.recency("2026-12-04", "2026-11-01")
    assert CA.recency("2026-12-05", "2026-07-15") == CA.recency("2026-12-31", "2026-07-15")   # no daily drift
    assert CA.recency("2026-12-04", "2025-12-20") == 0.0                                       # a year back


def test_turn_size_outranks_a_mid_range_candle():
    """A candle that names a 45-session turn gets the full span bonus; the run that followed (RUN_LOOK sessions) and
    the bar's own size and volume carry the rest of the rank."""
    assert CA.SPAN_BONUS_MAX >= 3.0 and 45 / CA.SPAN_BONUS_DIV >= CA.SPAN_BONUS_MAX
    assert CA.RUN_MAX >= 4.0 and CA.RUN_LOOK >= 2 * CA.FOLLOW_BARS


# ------------------------------------------------------------------------------------------------ data guards

def test_split_bar_is_not_a_gap_nor_a_prior_bar():
    split = (50.0, 50.5, 49.5, 49.8, 1.3 * V)               # a 2:1 split: open at half the prior close, 1.3x volume
    after = (48.9, 49.7, 48.8, 49.6)                         # would read as an Oops off the split bar's low
    B, _ = chart(P_GREEN, split, after)
    k = B.n - 2
    assert B.split[k] and CA.shapes(B, k) == [] and CA.shapes(B, k + 1) == []
    assert not CA.flush(B, k)
    B, _ = chart(P_GREEN, split[:4] + (2.5 * V,), after)     # a real -50% gap on heavy volume is a gap
    assert not B.split[B.n - 2] and "gap_down" in keys(B, B.n - 2) and "oops" in keys(B, B.n - 1)


def test_half_day_is_never_the_now_candle():
    rows = filler(79) + [(100.0, 100.4, 99.8, 100.2, 0.5 * V)]        # 0.5x volume, 0.6 / 2.0 ATR range
    B = CA.Chart(C.build(dated(rows)))
    assert B.half_day(79)
    assert _pick(B, [_cand(B, 79, "hammer", 9.0, recent=True)]) == []
    rows[-1] = (100.0, 100.4, 99.8, 100.2, 1.0 * V)
    B = CA.Chart(C.build(dated(rows)))
    assert not B.half_day(79) and _pick(B, [_cand(B, 79, "hammer", 9.0, recent=True)]) == [(79, "hammer")]


def test_short_history_has_no_volume_multiple_and_no_marks():
    bars = dated(filler(25))
    B = CA.Chart(C.build(bars))
    assert B.vm[15] is None and B.vm[22] is not None       # < 20 prior sessions: no multiple at all
    _, res = run(bars[:21])
    assert res["marks"] == [] and res["now"] is None


def test_flat_noise_draws_nothing():
    S, res = run(dated(filler(300)))
    assert res["marks"] == [] and res["now"] is None


# -------------------------------------------------------------------------------------- the now candle and its sentence

def _gap_down_now():
    bars, _ = engulf_chart()
    pc = bars[-1]["c"]
    o = round(pc * 0.95, 2)
    nxt = dt.date.fromisoformat(bars[-1]["t"]) + dt.timedelta(days=1)
    while nxt.weekday() >= 5:
        nxt += dt.timedelta(days=1)
    bars.append({"t": nxt.isoformat(), "o": o, "h": o + 0.1, "l": o - 0.7, "c": o - 0.5, "v": 2 * V})
    bars[5]["v"] = 3 * V              # an older, bigger volume day: the gap day is a plain gap, not the chart's HVE
    return bars, pc, o


def test_gap_down_now_candle_cancels_at_the_gap_middle():
    bars, pc, o = _gap_down_now()
    S, res = run(bars)
    now = [m for m in res["marks"] if m["detail"]["now"]]
    assert len(now) == 1
    m = now[0]
    mid = C.rp((pc + o) / 2)
    assert (m["label"], m["role"], m["at"], m["status"]) == ("Gap down", "bear", "high", "pending")
    assert m["yields_to"] == ["gap:%s" % bars[-1]["t"]] and m["priority"] == CA.PRIORITY_NOW     # C3
    assert m["detail"]["cancel"] == mid and m["detail"]["confirm"] == C.rp(bars[-1]["l"])
    txt = res["now"]["text"]
    assert txt.startswith("Gap down %s:" % C.md(bars[-1]["t"]))
    assert "a close over %s (half the gap filled) cancels it" % C.px(mid) in txt
    assert "A close under %s confirms it" % C.px(bars[-1]["l"]) in txt
    assert res["now"]["cancel"] == mid and C.check(txt) == []
    valid(res["marks"], S)


def test_now_candle_already_confirmed_says_so():
    bars, pc, o = _gap_down_now()
    last = bars[-1]
    nxt = dt.date.fromisoformat(last["t"]) + dt.timedelta(days=1)
    while nxt.weekday() >= 5:
        nxt += dt.timedelta(days=1)
    c2 = last["l"] - 0.6
    bars.append({"t": nxt.isoformat(), "o": last["c"], "h": last["c"] + 0.1, "l": c2 - 0.1, "c": c2, "v": V})
    _, res = run(bars)
    m = [x for x in res["marks"] if x["detail"]["now"]][0]
    assert m["d0"] == last["t"] and m["status"] == "confirmed"
    assert "Confirmed %s (closed %s)" % (C.md(nxt.isoformat()), C.px(c2)) in res["now"]["text"]


def test_a_cancelled_fresh_candle_says_nothing():
    bars, pc, o = _gap_down_now()
    last = bars[-1]
    nxt = dt.date.fromisoformat(last["t"]) + dt.timedelta(days=1)
    while nxt.weekday() >= 5:
        nxt += dt.timedelta(days=1)
    back = (pc + o) / 2 + 0.3                                 # a close back over the gap's middle
    bars.append({"t": nxt.isoformat(), "o": last["c"], "h": back + 0.1, "l": last["c"] - 0.1, "c": back, "v": V})
    _, res = run(bars)
    assert last["t"] not in {m["d0"] for m in res["marks"]}


# --------------------------------------------------------------------------------------------------- no lookahead

def test_shape_and_context_never_read_past_the_bar():
    rows = (filler(20) + [(100.0, 101.0, 89.0, 99.8)] + filler(19)           # a swing low (a pivot level) at 89.00
            + decline(100.0, 10) + [ENGULF_P, ENGULF_T] + rally(91.6, 15) + flat(99.1, 6)
            + [(99.1, 101.5, 98.9, 99.0), (99.0, 99.2, 96.8, 99.1), (99.1, 100.1, 98.1, 99.15)]   # star, hammer, doji
            + [(94.2, 94.3, 93.5, 93.7, 2 * V), (93.7, 94.0, 92.9, 93.1)])                         # a gap down
    bars = dated(rows)
    B = CA.Chart(C.build(bars))
    # v8 / fix round 2: the inside day and the setup-bar reads (Red day, Undercut) are NOW reads by design: they are read
    # only on the last NOW_BARS (last) bar of a chart. Truncating the chart at k makes k its now bar, so those reads may
    # appear there; every other shape must be identical, and the full chart may carry them only on its own now bars.
    now_only = {"inside", "red_day", "undercut"}

    def fixed(xs):
        return [x for x in xs if x[0] not in now_only]

    seen = 0
    for k in range(CA.FIRST_BAR, B.n):
        Bc = CA.Chart(C.build(bars[:k + 1]))
        assert fixed(CA.shapes(B, k)) == fixed(CA.shapes(Bc, k)), k
        if k < B.n - CA.NOW_BARS:
            assert not now_only & {x[0] for x in CA.shapes(B, k)}, k
        assert CA.flush(B, k) == CA.flush(Bc, k), k
        for key, nb in CA.shapes(B, k):
            seen += 1
            assert CA.context(B, k, key, nb) == CA.context(Bc, k, key, nb), (k, key)
    assert seen >= 3                                          # the fixture really exercises shapes


def test_marks_on_a_truncated_chart_never_use_later_bars():
    bars, _, _ = _gap_down_now()
    for m in range(40, len(bars) + 1, 7):
        S, res = run(bars[:m])
        asof = S.t(S.n - 1)
        assert all(x["d0"] <= asof for x in res["marks"])
        valid(res["marks"], S)
        mutated = [dict(b) for b in bars[:m]] + [{**b, "c": b["c"] * 3, "h": b["h"] * 3} for b in bars[m:]]
        assert run(mutated[:m])[1] == res                     # bars after m cannot change the answer


# ------------------------------------------------------------------------------------------------ through the composer

def test_compose_carries_the_candle_area_and_validates(monkeypatch):
    bars, _, _ = _gap_down_now()
    monkeypatch.setattr(compose, "_MODULES", {a: None for a in C.AREAS})
    compose._MODULES["candle"] = CA
    p = compose.analyze("TEST", bars=bars, debug=True)
    assert p["validated"] is True and K.validate(p) == []
    assert not p["debug"].get("errors") and not p["debug"].get("dropped")
    marks = p["areas"]["candle"]
    assert 1 <= len(marks) <= C.BUDGET["desktop"]["candle"]
    assert sum(m["detail"]["now"] for m in marks) == 1
    assert p["candle_now"]["text"].startswith("Gap down")
    assert len({m["d0"] for m in marks}) == len(marks)        # one mark per bar
    assert CA.USES_PREV is True


def _light_chart(vol, after, earlier_low=True):
    """A decline into a bullish engulfing (index 51, low 89.50) on `vol`; `earlier_low` puts a deeper low (84.00)
    20 sessions before it, so the engulfing is the extreme of only 20 sessions each side."""
    deep = (99.6, 100.0, 84.0, 99.5) if earlier_low else filler(1)[0]
    rows = filler(30) + [deep] + filler(9) + decline(100.0, 10) + [ENGULF_P, ENGULF_T[:4] + (vol,)] + after
    return dated(rows), 51


def test_light_volume_reversal_needs_a_real_reaction_or_a_big_turn():
    """A history reversal on under-average volume that produced a small reaction (< 2.5 ATR) at a small turn (< 25
    sessions) was a pause, not a turn."""
    short = rally(91.6, 8, 0.5) + flat(94.5, 20)          # ran ~2.1 ATR: confirmed, but small
    bars, k = _light_chart(0.8 * V, short, True)
    B = CA.Chart(C.build(bars))
    assert CA.outcome(B, r_of(B, k, "bull_engulf", 2), k)[0] == "confirmed"
    assert CA.turn_span(B, k, True) < CA.LIGHT_SPAN
    S, res = run(bars)
    assert bars[k]["t"] not in {m["d0"] for m in res["marks"]}
    valid(res["marks"], S)


def test_left_edge_counts_from_the_chart_start_on_an_ipo(no_age):
    """An IPO's chart starts at bar 0, so its post-IPO top at bar 28 has 28 bars of chart on its left and is shown.
    (no_age: the top is 27 sessions old; the HIST_AGE_MAX rule is pinned on its own.)"""
    rows = filler(18) + rally(100.0, 10, 1.0) + [(110.0, 113.0, 109.6, 109.8, 1.5 * V)] + decline(109.8, 12, 1.0)
    rows += flat(97.5, 15)
    bars, k = dated(rows), 28
    assert k < CA.FIRST_BAR + CA.SWING                    # the case the old rule got wrong
    S, res = run(bars)
    assert C.make_ctx(S, "TEST").w0 == 0
    got = [(m["d0"], m["label"], m["price"]) for m in res["marks"]]
    assert bars[k]["t"] in {g[0] for g in got}, got
    valid(res["marks"], S)


# ------------------------------------------------------------------------------------- v7 fix round (judge 12/07)

def _shakeout_bars():
    """A decline into a 2.5x flush that closed at its low (87.40, low 87.00), a pause, then the bar that closes back
    over the pre-flush close (90.00), then a rally."""
    rows = (filler(40) + decline(100.0, 10) + [(89.8, 90.0, 87.0, 87.4, 2.5 * V), (87.5, 89.0, 87.3, 88.8),
                                               (88.8, 90.6, 88.7, 90.5)] + rally(90.5, 15) + flat(98.0, 10))
    return dated(rows), 50, 52                               # (bars, flush index, reclaim index)


def test_shakeout_is_marked_on_the_reclaim_bar_never_under_the_flush():
    """Judge 12/07: a green arrow under a bar that closed at its low misreads the candle on the day it printed. The
    Shakeout sits on the bar that bought the flush back; the flush is its bracket start (detail.d_first)."""
    bars, f, j = _shakeout_bars()
    B = CA.Chart(C.build(bars))
    assert CA.flush(B, f) and CA.reclaim(B, f) == j
    so = CA.shakeouts(B, 21)
    assert f not in so and so[j]["xk"] == f and so[j]["lo"] == 87.0
    S, res = run(bars)
    by_d = {m["d0"]: m for m in res["marks"]}
    assert bars[f]["t"] not in by_d                           # nothing under the flush bar
    m = by_d[bars[j]["t"]]
    assert m["label"] == "Shakeout" and m["role"] == "bull" and m["detail"]["d_first"] == bars[f]["t"]
    assert "bought back the %s flush" % C.md(bars[f]["t"]) in m["hover"]["text"]
    valid(res["marks"], S)


def test_one_shakeout_per_chart(B80, no_age):
    """A market-wide flush prints on every chart the same week: at most CAP_SHAKEOUT Shakeouts on one chart."""
    got = _pick(B80, [_cand(B80, 40, "shakeout", 9.0), _cand(B80, 60, "shakeout", 8.0)])
    assert got == [(40, "shakeout")] and CA.CAP_SHAKEOUT == 1


def test_a_major_bar_is_never_displaced_by_a_small_shape(B80, no_age):
    """AAPL 7/29/26: a -0.6% Shooting star held the slot two sessions before the -7.4%, 2.3x gap. A MAJOR bar (2x
    volume, 2 ATR) is placed first; the small shape loses the spacing fight."""
    small = _cand(B80, 40, "star", 9.0)
    big = dict(_cand(B80, 42, "gap_down", 6.0), major=True)
    assert _pick(B80, [small, big]) == [(42, "gap_down")]
    assert _pick(B80, [small, dict(big, major=False)]) == [(40, "star")]


def test_one_mark_per_turn_is_measured_at_each_marks_extreme(B80, no_age):
    """TSLA 11/11 + 11/23/26: a Shakeout of the 11/5 flush and a Kicker off the 11/20 low are two turns, 8 bars apart
    by their marked bars but 11 by their extremes."""
    a = dict(_cand(B80, 50, "shakeout", 9.0), xk=46)
    b = dict(_cand(B80, 58, "bull_kick", 8.0, nb=2), xk=57)
    assert _pick(B80, [a, b]) == [(50, "shakeout"), (58, "bull_kick")]
    assert _pick(B80, [a, dict(b, xk=55)]) == [(50, "shakeout")]


def test_plumbing_days_do_not_count_as_volume():
    """AAPL 6/26/26 (Russell reconstitution) quoted 5.1x volume as evidence. On quad witching and reconstitution day a
    quiet bar's volume is plumbing: the multiple is capped at 1.0 and never quoted."""
    assert CA._plumbing_day("2026-06-26") and CA._plumbing_day("2026-06-19") and CA._plumbing_day("2026-03-20")
    assert not CA._plumbing_day("2026-06-12") and not CA._plumbing_day("2026-07-17")
    bars = dated(filler(70), d0=dt.date(2026, 4, 1))
    i = next(j for j, b in enumerate(bars) if b["t"] == "2026-06-26")
    bars[i]["v"] = 5 * V
    B = CA.Chart(C.build(bars))
    assert B.plumb[i] and B.vm[i] > 4.0 and B.vmv(i) == 1.0 and CA._vol_note(B, i) == []
    bars[i] = dict(bars[i], o=99.6, h=104.6, l=99.5, c=104.5)              # a real move on the same day is money
    B = CA.Chart(C.build(bars))
    assert not B.plumb[i] and B.vmv(i) > 4.0


def test_a_level_is_at_only_when_close_and_near_otherwise():
    """Judge 12/07: "at the 200-day (169.67)" with the low 2.9% away. 'at' within LEVEL_AT_ATR, 'near' to LEVEL_ATR."""
    pre = filler(20) + [(100.0, 101.0, 89.0, 99.8)] + filler(19)          # a swing low at 89.00
    B = CA.Chart(C.build(dated(pre + decline(100.0, 10) + [(90.0, 90.4, 89.1, 90.3)])))
    k = B.n - 1
    a = B.a[k]
    txt, at = CA._level(B, k, 89.0 + 0.1 * a, "low")
    assert "low (89.00)" in txt and at is True
    txt, at = CA._level(B, k, 89.0 + 0.4 * a, "low")
    assert "low (89.00)" in txt and at is False
    assert CA._level(B, k, 89.0 + 0.6 * a, "low") is None


def test_a_fresh_candle_that_closed_at_its_extreme_is_decisive():
    """Judge 12/07: CBRS 12/4/26 closed 105.36 against a 105.00 low and still read "pending: a close under 105.00
    confirms". A gap that closed at its low is decided."""
    bars, pc, o = _gap_down_now()
    bars[-1] = dict(bars[-1], c=bars[-1]["l"])
    S, res = run(bars)
    m = [x for x in res["marks"] if x["detail"]["now"]][0]
    assert m["status"] == "confirmed" and "decisive" in res["now"]["text"] and "confirms it" not in res["now"]["text"]
    assert C.check(res["now"]["text"]) == []
    valid(res["marks"], S)


def test_a_fresh_candle_given_back_draws_no_arrow_and_says_so():
    """Judge 12/07: NKE 12/3/26's Engulfing still held the now slot after 12/4 took it back to 0.15 over its low."""
    rows = filler(40) + decline(100.0, 10) + [ENGULF_P, ENGULF_T, (91.6, 91.7, 89.7, 89.9)]
    bars = dated(rows)
    S, res = run(bars)
    assert bars[51]["t"] not in {m["d0"] for m in res["marks"]}
    assert res["now"] is not None and res["now"]["text"].startswith("Engulfing %s did not follow through" %
                                                                     C.md(bars[51]["t"]))
    assert C.check(res["now"]["text"]) == []
    B = CA.Chart(C.build(bars))
    c = {"k": 51, "name": "bull_engulf", "bull": True, "lo": 89.5, "hi": 91.9}
    assert CA.erased(B, c) == 52


def test_a_kicker_holds_when_the_close_keeps_most_of_the_gap():
    """NVDA 11/23/26: +33.1% gap, closed 1.2% under its open on 4.4x. Requiring c >= o missed the biggest candle of
    the year; the kicker holds while the close keeps 65% of the gap."""
    p = (100.6, 101.0, 99.4, 99.6)                            # red, body 1.0
    assert "bull_kick" in shapes_of(p, (103.0, 103.4, 102.0, 102.7, 1.2 * V))      # closed under its open
    assert "bull_kick" not in shapes_of(p, (103.0, 103.5, 100.2, 100.4, 1.2 * V))   # r13: closed back under the red open


def test_a_gap_reversal_takes_back_a_real_share_of_the_gap():
    """AAPL 7/31/26 closed near its high but kept 85% of an -8.6% gap: the gap held, it was not reversed."""
    assert "bull_gaprev" in shapes_of(P_RED, (96.0, 98.0, 95.4, 97.9, 1.6 * V))       # took back 47%
    assert "bull_gaprev" not in shapes_of(P_RED, (96.0, 97.0, 94.6, 96.9, 1.6 * V))   # took back 22%


def test_two_day_upside_reversal():
    """SPY 3/30-3/31/26: the year low, then a close over that day's high near the top on volume."""
    rows = filler(40) + decline(100.0, 5) + [(95.2, 98.6, 95.0, 98.5, 1.5 * V)]
    B, k = CA.Chart(C.build(dated(rows))), 45
    assert "up_rev2" in keys(B, k) and CA.LABEL["up_rev2"] == "Upside reversal" and CA.BARS["up_rev2"] == 2
    rows[-1] = (95.2, 98.6, 95.0, 98.5, 1.0 * V)                                     # needs 1.2x volume
    assert "up_rev2" not in keys(CA.Chart(C.build(dated(rows))), 45)


def test_events_one_bar_one_name():
    """Judge 12/07 defect 6: the candle area defers to the gap layer's word on its sessions. With the gap: renamed HVE
    on an HVE session, dropped on an earnings session (PEG / ER Gapper are the gap layer's words); against it (the
    event was absorbed): kept, with the event in the hover; a guessed report date changes nothing."""
    B, k = chart(P_RED, (102.5, 103.7, 102.3, 103.5, 1.6 * V))
    r = {"name": "gap_go", "score": 6.0, "notes": ["gap +2.5%"], "nb": 1, "lo": 102.3, "hi": 103.7}
    B.events = {k: ("HVE", "hve")}
    got = CA.apply_events(B, k, [dict(r)])
    assert [g["name"] for g in got] == ["hve_up"] and CA.LABEL["hve_up"] == "HVE"
    B.events = {k: ("PEG", "confirmed")}
    assert CA.apply_events(B, k, [dict(r)]) == []
    B.events = {k: ("PEG", "inferred")}
    assert [g["name"] for g in CA.apply_events(B, k, [dict(r)])] == ["gap_go"]
    against = {"name": "bear_gaprev", "score": 7.0, "notes": [], "nb": 1, "lo": 102.3, "hi": 103.7}
    B.events = {k: ("ER Gapper", "confirmed")}
    got = CA.apply_events(B, k, [dict(r), dict(against)])
    assert [g["name"] for g in got] == ["bear_gaprev"] and got[0]["notes"][0] == "against the ER Gapper"
    assert not any("EP" in n.split() for g in got for n in g["notes"])
    B.events = {k: ("HVE", "hve")}
    B.plumb[k] = True                                         # an index plumbing day is never a big-money event
    assert [g["name"] for g in CA.apply_events(B, k, [dict(r)])] == ["gap_go"]


def test_an_island_names_the_stranded_gap():
    """CBRS 12/1 -> 12/4/26: a gap up, two sessions over it, a gap down: an island top."""
    rows = filler(40) + [(103.0, 104.0, 102.5, 103.8), (103.8, 104.2, 103.0, 103.5), (100.5, 100.8, 99.5, 99.7)]
    B = CA.Chart(C.build(dated(rows)))
    assert CA._island(B, 42, False) == 40
    rows[41] = (103.8, 104.2, 100.6, 103.5)                   # the gap was closed before the gap down: no island
    assert CA._island(CA.Chart(C.build(dated(rows))), 42, False) is None


def test_a_higher_low_reversal_is_a_turn():
    """SPY 11/25/26, PLTR 10/16/26: a strong reversal at a higher low (lower high) after a real pullback names a turn
    even though an earlier, deeper extreme sits within SWING sessions."""
    rows = filler(40) + decline(100.0, 10) + rally(90.0, 8, 0.5) + decline(94.0, 3, 0.8) + rally(91.6, 12, 0.5)
    B = CA.Chart(C.build(dated(rows)))
    k = 60
    x = B.S.l[k]
    assert B.S.h[57] - x >= CA.PULLBACK_ATR * B.a[k]          # fixture: the pullback really ran
    assert not CA.is_swing_extreme(B, k, True, x)
    assert CA.is_pullback_turn(B, k, True, x)
    assert not CA.is_pullback_turn(B, 55, True, B.S.l[55])    # a bar inside the bounce is no turn


def test_an_hve_that_was_given_back_stays_as_broken():
    """The highest volume on the chart is a fact, not a call: given back, it is drawn broken with what happened."""
    rows = filler(130) + [(100.0, 104.8, 99.9, 104.6, 3 * V)] + decline(104.6, 10, 0.7) + flat(97.0, 10)
    bars = dated(rows)
    B = CA.Chart(C.build(bars))
    k = 130
    r = CA.context(B, k, "hve_up", 1)
    assert r is not None
    c = CA.judge(B, k, dict(r, notes=list(r["notes"])), False)
    assert c is not None and c["state"] == "broken"
    m = CA.to_mark(B, c, 70)
    assert m["status"] == "broken" and m["hover"]["text"].startswith("The highest volume")
    assert "given back" in m["hover"]["text"]
    valid([m], B.S)


def test_marks_carry_a_glyph_grade_for_the_renderer():
    bars, k = engulf_chart()
    _, res = run(bars)
    m = [x for x in res["marks"] if x["d0"] == bars[k]["t"]][0]
    assert m["detail"]["grade"] in (1, 2, 3) and m["detail"]["major"] in (True, False)
    assert m["detail"]["d_first"] == bars[k - 1]["t"]          # a two-bar group: the bracket's first bar


# ------------------------------------------------------------------------------- v8 (candle seat 12/07): the team's bar

def test_history_is_the_current_setup_plus_the_hve_landmark():
    """On the TRAIN calls a candle 0-20 sessions old sat on a pivot the trader drew 38% of the time, 120-260 sessions
    old 2%. History marks live in the last HIST_AGE_MAX sessions; an intact HVE is the one older landmark."""
    B = CA.Chart(C.build(dated(filler(150))))
    old, young = 149 - CA.HIST_AGE_MAX - 1, 149 - CA.HIST_AGE_MAX
    assert _pick(B, [_cand(B, old, "hammer", 9.0)]) == []
    assert _pick(B, [_cand(B, young, "hammer", 9.0)]) == [(young, "hammer")]
    assert _pick(B, [_cand(B, 40, "hve_up", 7.0)]) == [(40, "hve_up")]
    assert _pick(B, [dict(_cand(B, 40, "hve_up", 7.0), state="broken")]) == []          # given back: not a landmark
    assert CA.CAP_HISTORY <= 3 and CA.CAP_TOTAL <= 4


def _inside_rows(trend):
    mother = (115.0, 116.5, 114.6, 116.3)
    inside = (116.0, 116.3, 115.4, 115.9)                       # range 0.9 <= 70% of the mother's 1.9
    if trend == "up":
        return rally(100.0, 30, 0.5) + [mother, inside]
    return decline(130.0, 14, 1.0) + [(116.5, 116.6, 114.6, 114.8), (115.0, 115.6, 114.8, 115.2)]


def test_inside_day_is_the_now_read_in_an_uptrend():
    bars = dated(filler(40) + _inside_rows("up"))
    B = CA.Chart(C.build(bars))
    k = B.n - 1
    assert "inside" in keys(B, k)
    r = reading(B, k, "inside")
    assert r is not None and r["name"] == "inside" and r["notes"][0].startswith("inside the ")
    S, res = run(bars)
    now = [m for m in res["marks"] if m["detail"]["now"]]
    assert len(now) == 1 and now[0]["label"] == "Inside day" and now[0]["d0"] == bars[k]["t"]
    assert now[0]["role"] == "bull" and now[0]["detail"]["confirm"] == 116.3 and now[0]["detail"]["cancel"] == 115.4
    assert res["now"]["text"].startswith("Inside day") and C.check(res["now"]["text"]) == []
    valid(res["marks"], S)
    down = CA.Chart(C.build(dated(filler(40) + _inside_rows("down"))))
    assert "inside" in keys(down, down.n - 1) and reading(down, down.n - 1, "inside") is None   # no uptrend: no read
    # an inside day is never a history mark
    c = reading(B, k, "inside")
    assert CA.judge(B, k, c, False) is None


def test_inside_day_on_the_last_bar_takes_the_now_slot_and_survives_a_quiet_session(B80):
    """SLV 6/3/25: "very nice inside day" the day after a Gap & go; Z 11/18/24: a 0.57x inside day is a rest, not a
    half session."""
    got = _pick(B80, [_cand(B80, 78, "gap_go", 8.0, recent=True), _cand(B80, 79, "inside", 4.0, recent=True)])
    assert got == [(79, "inside")]
    got = _pick(B80, [_cand(B80, 79, "hammer", 8.0, recent=True), _cand(B80, 78, "inside", 4.0, recent=True)])
    assert got == [(79, "hammer")]                              # only an inside day ON the last bar
    rows = filler(79) + [(100.0, 100.4, 99.8, 100.2, 0.55 * V)]
    B = CA.Chart(C.build(dated(rows)))
    assert B.half_day(79)
    assert _pick(B, [_cand(B, 79, "inside", 4.0, recent=True)]) == [(79, "inside")]
    assert _pick(B, [_cand(B, 79, "hammer", 9.0, recent=True)]) == []
    rows[-1] = (100.0, 100.4, 99.8, 100.2, 0.4 * V)
    B = CA.Chart(C.build(dated(rows)))
    assert _pick(B, [_cand(B, 79, "inside", 4.0, recent=True)]) == []      # a real half day


def test_undercut_and_reclaim_over_several_sessions():
    """ETHA 9/2025: the range floor broke for three sessions, then a close back over it. The mark sits on the first
    close back over the low; the group runs from the first session under it."""
    rows = filler(40)
    rows[25] = (100.0, 101.0, 97.0, 100.4)                      # a swing low price rallied 2 ATR off
    under = [(99.0, 99.2, 96.5, 96.9), (96.9, 97.2, 96.4, 96.8)]
    B = CA.Chart(C.build(dated(rows + under + [(96.8, 98.6, 96.7, 98.4)])))
    k = B.n - 1
    assert ("unr", 3) in CA.shapes(B, k)
    r = reading(B, k, "unr", 3)
    assert r is not None and r["lo"] == 96.4 and any("97.00" in x for x in r["notes"])
    early = [(99.0, 99.2, 96.5, 96.9), (96.9, 97.6, 96.4, 97.5)]   # the second session already closed back over it
    B = CA.Chart(C.build(dated(rows + early + [(97.5, 98.6, 97.3, 98.4)])))
    assert "unr" not in keys(B, B.n - 1) and ("unr", 2) in CA.shapes(B, B.n - 2)
    long_ = [(99.0, 99.2, 96.5, 96.9)] + [(96.9, 97.0, 96.4, 96.8)] * CA.UNR_MULTI_BARS
    B = CA.Chart(C.build(dated(rows + long_ + [(96.8, 98.6, 96.7, 98.4)])))
    assert "unr" not in keys(B, B.n - 1)                        # under it too long: that low is gone


def test_kicker_after_a_small_red_day_that_ends_a_pullback():
    """r13 (the team's kicker): a small red day, then an open 0.25 ATR over its open AND over the 10/20 EMA that holds.
    The same two bars far under the EMAs (a dip that never got back over them) are no kicker."""
    small_red = (100.4, 100.6, 99.8, 100.0)
    kick = (101.0, 102.2, 100.9, 102.0)
    B, k = chart(small_red, kick)
    assert B.S.o[k] > max(B.S.e10[k - 1], B.S.e20[k - 1])
    assert "bull_kick" in keys(B, k)
    B, k = chart(*decline(100.0, 4, 2.5), (90.1, 90.3, 89.6, 89.8), (92.0, 93.2, 91.9, 93.0))
    assert B.S.o[k] < B.S.e20[k - 1] and "bull_kick" not in keys(B, k)


def test_engulfing_body_needs_only_to_match_the_prior_body():
    """ABNB 7/1/25: a body 98% of the prior one the team called engulfing; the open / close bounds make it swallow."""
    prior = (101.3, 101.5, 99.8, 100.0)                         # red body 1.3
    assert "bull_engulf" in shapes_of(prior, (100.0, 101.4, 99.9, 101.3))         # body 1.3, closes at the red open
    assert "bull_engulf" not in shapes_of(prior, (100.0, 101.3, 99.9, 101.2))     # closes under the red open


def test_the_team_word_names_the_bar():
    """ZM 1/23/25 (a hammer that also took out the prior low and closed over the prior high) read Key reversal; the
    team said hammer. LWLG 3/19/26 (a gap down taken back over the prior low) read Gap reversal; the team said oops."""
    B, k = chart(*decline(100.0, 10), (90.6, 90.8, 89.8, 90.0), (90.3, 91.0, 87.5, 90.9))
    names = keys(B, k)
    assert "bull_kr" in names and "hammer_sh" in names
    best = [c for c in CA.candidates(B, 21) if c["k"] == k]
    assert best and best[0]["name"] == "hammer"
    B, k = chart(*decline(100.0, 10), (90.4, 90.6, 89.6, 89.8), (87.0, 90.2, 86.6, 90.0, 1.6 * V))
    names = keys(B, k)
    assert "bull_gaprev" in names and "oops" in names
    best = [c for c in CA.candidates(B, 21) if c["k"] == k]
    assert best and best[0]["name"] == "oops"
    assert set(CA.TEAM_WORDS).isdisjoint(CA.LIBRARY_WORDS)
