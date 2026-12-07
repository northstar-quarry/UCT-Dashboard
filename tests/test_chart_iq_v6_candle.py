"""Chart IQ v6 candlestick area (api/services/chart_iq/v6/candle.py) on SYNTHETIC bars built here (no bars.db, no real
market data: the repo is public).

Every rule is pinned from both sides: the shape / turn / gap exists -> it is found with the right date and price; a
near-miss just past one threshold -> it is not. Plus the selection rules (caps, one mark per turn, spacing, one plain
gap, the now candle, the left edge, the prev bonus), the data guards (split, half-day) and no lookahead.

The fixture base: alternating 99.6 / 100.4 bodies inside a 99-101 range, so every true range is 2.00 and the prior
bar's Wilder ATR is exactly 2.00 when a test bar is appended; volume 1,000,000 (vm 1.0).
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
    """filler + rows; returns (B, k of the last row)."""
    bars = dated(filler(n) + list(rows))
    B = CA.Chart(C.build(bars))
    return B, B.n - 1


def shapes_of(*rows):
    B, k = chart(*rows)
    assert abs(B.a[k] - 2.0) < 0.1, "fixture assumption: prior ATR ~2.00, got %.3f" % B.a[k]
    return CA.shapes(B, k)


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


# ------------------------------------------------------------------------------------------------- step 1: the shapes

@pytest.mark.parametrize("name, hit, miss", [
    ("bull_kr", (99.0, 101.8, 98.5, 101.5), (99.0, 101.8, 98.5, 100.95)),          # close must clear the prior high
    ("bear_kr", (101.0, 101.5, 98.2, 98.5), (101.0, 101.5, 98.2, 99.05)),          # close must break the prior low
    ("oops", (98.7, 99.8, 98.5, 99.6), (98.9, 99.8, 98.5, 99.6)),                  # open must be 0.1 ATR under p.l
    ("hammer", (100.0, 100.4, 98.2, 100.3), (100.0, 100.15, 99.0, 100.1)),         # range >= 0.8 ATR
    ("star", (100.0, 101.8, 99.6, 99.7), (100.0, 101.8, 98.9, 99.0)),              # upper wick >= 2x body
    ("doji", (100.0, 101.0, 99.0, 100.1), (100.0, 101.0, 99.0, 100.3)),            # body <= 10% of range
])
def test_one_bar_and_reversal_shapes(name, hit, miss):
    assert name in shapes_of(P_RED, hit)
    assert name not in shapes_of(P_RED, miss)


def test_engulfing_both_sides_and_body_threshold():
    assert "bull_engulf" in shapes_of(P_RED, (99.6, 101.1, 99.5, 101.0))
    assert "bull_engulf" not in shapes_of(P_RED, (99.6, 101.1, 99.5, 100.7))       # body 1.1 < 0.6 ATR
    assert "bear_engulf" in shapes_of(P_GREEN, (100.4, 100.5, 98.9, 99.0))
    assert "bear_engulf" not in shapes_of(P_GREEN, (100.4, 100.5, 98.9, 99.3))
    assert "bull_engulf" not in shapes_of(P_GREEN, (99.6, 101.1, 99.5, 101.0))     # the prior bar must be red


def test_kicker_needs_a_real_gap_and_volume():
    p = (100.6, 101.0, 99.4, 99.6)                         # red, body 1.0
    assert "bull_kick" in shapes_of(p, (102.0, 103.2, 101.9, 103.0, 1.2 * V))
    assert "bull_kick" not in shapes_of(p, (102.0, 103.2, 101.9, 103.0, 0.9 * V))  # veteran rule 4: vm >= 1.0
    assert "bull_kick" not in shapes_of(p, (100.7, 102.0, 100.6, 101.8, 1.2 * V))  # a 1% gap is no kicker
    q = (99.4, 100.6, 99.2, 100.4)                         # green, body 1.0
    assert "bear_kick" in shapes_of(q, (98.3, 98.4, 97.3, 97.5, 1.2 * V))
    assert "bear_kick" not in shapes_of(q, (98.3, 98.4, 97.3, 97.5, 0.9 * V))


def test_a_gap_must_also_be_three_quarters_of_an_atr():
    """PLUG 7/30 (veteran rule 4): a 2% gap on a wide-ranging chart is noise. Base range 6 -> prior ATR ~6, so a
    +2.5% gap (2.5 points) is under 0.75 ATR (4.5)."""
    rows = [((99.0, 103.0, 97.0, 101.0) if i % 2 == 0 else (101.0, 103.0, 97.0, 99.0)) for i in range(40)]
    p = (101.0, 101.5, 99.5, 100.0)                           # a narrow prior bar: the open clears its high
    bars = dated(rows + [p, (102.5, 106.0, 102.3, 105.5, 1.6 * V)])
    B = CA.Chart(C.build(bars))
    assert B.a[B.n - 1] > 5.0
    assert not {"gap_go", "gap_up", "bull_kick"} & set(CA.shapes(B, B.n - 1))
    bars = dated(rows + [p, (105.0, 111.0, 104.8, 110.5, 1.6 * V)])                    # +5%, 5 points
    assert "gap_go" in CA.shapes(CA.Chart(C.build(bars)), B.n - 1)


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
    assert "gap_up" in up and "gap_go" not in up                  # closed under its open, still over p.h
    small = shapes_of(P_RED, (103.5, 104.0, 102.3, 102.5, 1.6 * V))
    assert "gap_up" not in small and "gap_go" not in small        # a 3.5% gap that faded is not "Gap up"
    assert "gap_down" in shapes_of(P_GREEN, (97.5, 97.7, 96.8, 97.0, 1.6 * V))
    assert "gap_down" not in shapes_of(P_GREEN, (97.5, 99.3, 96.8, 99.2, 1.6 * V))   # closed back in p's range


def test_big_volume_and_heavy_selling():
    assert "hvc" in shapes_of(P_RED, (100.2, 102.4, 100.1, 102.2, 2.6 * V))
    assert "hvc" not in shapes_of(P_RED, (100.2, 102.4, 100.1, 102.2, 1.9 * V))
    assert "heavy_sell" in shapes_of(P_GREEN, (99.8, 99.9, 97.6, 97.8, 2.6 * V))
    assert "heavy_sell" not in shapes_of(P_GREEN, (99.8, 99.9, 97.6, 97.8, 1.9 * V))
    assert CA.LABEL["hvc"] == "Big volume"                    # D6
    assert CA.LABEL["heavy_sell"] == "Heavy selling"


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


def test_vocabulary_is_the_closed_list():
    assert set(CA.LABEL.values()) <= set(C.CANDLE_LABELS)
    assert all(len(v) <= 14 for v in CA.LABEL.values())
    assert "inside" not in CA.LABEL and "Inside day" not in CA.LABEL.values()    # C10: the pattern area owns it
    assert "HVC" not in CA.LABEL.values()


# ------------------------------------------------------------------------------------------------ step 2: the context

def test_reversal_needs_a_move_into_it():
    hammer = (90.0, 90.4, 88.0, 90.3)
    B, k = chart(*decline(100.0, 10), hammer)
    r = CA.context(B, k, "hammer")
    assert r is not None and r[0] == "hammer" and r[2][0].startswith("after a ")
    B, k = chart((100.0, 100.4, 98.0, 100.3))                # the same hammer with no drop into it
    assert "hammer" in CA.shapes(B, k) and CA.context(B, k, "hammer") is None


def test_doji_needs_a_level_and_the_extreme():
    doji = (90.0, 91.0, 89.0, 90.05)
    B, k = chart(*decline(100.0, 10), doji)
    assert "doji" in CA.shapes(B, k) and CA.context(B, k, "doji") is None      # alone at a low: indecision
    pre = filler(20) + [(100.0, 101.0, 89.0, 99.8)] + filler(19)              # a swing low at 89.00 earlier
    bars = dated(pre + decline(100.0, 10) + [doji])
    B = CA.Chart(C.build(bars))
    r = CA.context(B, B.n - 1, "doji")
    assert r is not None and r[0] == "doji_bot" and any("level (89.00)" in x for x in r[2])


# --------------------------------------------------------------------------------------------------- step 3: the proof

def test_history_engulfing_is_found_with_its_date_and_price():
    bars, k = engulf_chart()
    S, res = run(bars)
    m = [x for x in res["marks"] if x["d0"] == bars[k]["t"]]
    assert len(m) == 1
    m = m[0]
    assert (m["label"], m["role"], m["at"], m["status"], m["price"]) == ("Engulfing", "bull", "low", "confirmed", 89.5)
    assert m["id"] == "candle:%s" % bars[k]["t"] and m["yields_to"] == []
    assert m["detail"]["pattern"] == "bull_engulf" and m["detail"]["now"] is False
    valid(res["marks"], S)


def test_history_engulfing_that_failed_is_not_shown():
    fail = [(91.6, 91.9, 91.0, 91.2), (91.2, 91.3, 88.6, 88.8), (88.8, 89.0, 88.0, 88.4)] + rally(88.4, 15) + flat(96, 8)
    bars, k = engulf_chart(after=fail)
    _, res = run(bars)
    assert bars[k]["t"] not in {m["d0"] for m in res["marks"]}


def test_history_reversal_without_follow_through_is_not_shown():
    bars, k = engulf_chart(after=flat(91.0, 20))             # held, but never ran 1.5 ATR
    _, res = run(bars)
    assert bars[k]["t"] not in {m["d0"] for m in res["marks"]}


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
    assert CA.outcome(B, k, True, "gap_go")[0] == "pending"   # not half filled, < 10 sessions: still standing
    assert CA.outcome(B, k, True, "bull_kick")[0] == "failed"  # a non-plain gap fails on its own low
    B, _ = chart(P_RED, gap, (103.4, 103.6, 100.8, 101.0))
    assert CA.outcome(B, B.n - 2, True, "gap_go")[0] == "failed"


# ------------------------------------------------------------------------------------------- step 4: pick and the caps

def _cand(B, k, name, score, recent=False):
    return {"k": k, "name": name, "score": score, "notes": [], "bull": name in CA.BULL, "state": "confirmed",
            "recent": recent, "run": 3.0, "t": B.S.t(k)}


@pytest.fixture
def B80():
    return CA.Chart(C.build(dated(filler(80))))


def _pick(B, cands, prev=()):
    return [(c["k"], c["name"]) for c in CA.select(B, cands, 21, B.S.t(B.n - 1), set(prev))]


def test_caps_three_history_plus_one_now(B80):
    names = ["hammer", "star", "bull_kr", "bear_kr", "oops", "bear_engulf"]
    cands = [_cand(B80, 31 + 7 * i, nm, 9 - i * 0.1) for i, nm in enumerate(names)]
    cands.append(_cand(B80, 79, "gap_down", 6.0, recent=True))
    got = _pick(B80, cands)
    assert len(got) == 4 and (79, "gap_down") in got
    assert len([g for g in got if g[0] != 79]) == CA.CAP_HISTORY


def test_one_mark_per_turn_and_spacing(B80):
    assert _pick(B80, [_cand(B80, 40, "hammer", 8), _cand(B80, 47, "bull_engulf", 7)]) == [(40, "hammer")]
    assert _pick(B80, [_cand(B80, 40, "hammer", 8), _cand(B80, 47, "bear_engulf", 7)]) == [(40, "hammer"),
                                                                                          (47, "bear_engulf")]
    assert _pick(B80, [_cand(B80, 40, "hammer", 8), _cand(B80, 43, "star", 7)]) == [(40, "hammer")]   # < 5 apart
    assert _pick(B80, [_cand(B80, 40, "hammer", 8), _cand(B80, 52, "hammer", 7)]) == [(40, "hammer")]  # label < 15


def test_now_candle_is_exempt_from_one_turn(B80):
    got = _pick(B80, [_cand(B80, 70, "shakeout", 8), _cand(B80, 79, "gap_go", 6.0, recent=True)])
    assert got == [(70, "shakeout"), (79, "gap_go")]


def test_now_candle_needs_its_score(B80):
    assert _pick(B80, [_cand(B80, 79, "hammer", 3.9, recent=True)]) == []           # spec: score >= 4.0
    assert _pick(B80, [_cand(B80, 79, "hammer", 4.0, recent=True)]) == [(79, "hammer")]


def test_at_most_one_plain_gap_in_history(B80):
    got = _pick(B80, [_cand(B80, 32, "gap_go", 9), _cand(B80, 50, "gap_down", 8.5), _cand(B80, 70, "bull_kick", 8)])
    assert got == [(32, "gap_go"), (70, "bull_kick")]          # a kicker is not a plain gap


def test_left_edge_rule(B80):
    assert _pick(B80, [_cand(B80, 21 + CA.SWING - 1, "hammer", 9)]) == []
    assert _pick(B80, [_cand(B80, 21 + CA.SWING, "hammer", 9)]) == [(21 + CA.SWING, "hammer")]


def test_prev_bonus_breaks_a_near_tie_only(B80):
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
    assert CA.recency("2026-12-04", "2026-03-20") == 0.0


# ------------------------------------------------------------------------------------------------ data guards

def test_split_bar_is_not_a_gap_nor_a_prior_bar():
    split = (50.0, 50.5, 49.5, 49.8, 1.3 * V)               # a 2:1 split: open at half the prior close, 1.3x volume
    after = (48.9, 49.7, 48.8, 49.6)                         # would read as an Oops off the split bar's low
    B, _ = chart(P_GREEN, split, after)
    k = B.n - 2
    assert B.split[k] and CA.shapes(B, k) == [] and CA.shapes(B, k + 1) == []
    assert not CA.flush(B, k)
    B, _ = chart(P_GREEN, split[:4] + (2.5 * V,), after)     # a real -50% gap on heavy volume is a gap
    assert not B.split[B.n - 2] and "gap_down" in CA.shapes(B, B.n - 2) and "oops" in CA.shapes(B, B.n - 1)


def test_half_day_is_never_the_now_candle(B80):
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


# -------------------------------------------------------------------------------------- the now candle and its sentence

def _gap_down_now():
    bars, _ = engulf_chart()
    pc = bars[-1]["c"]
    o = round(pc * 0.95, 2)
    nxt = dt.date.fromisoformat(bars[-1]["t"]) + dt.timedelta(days=1)
    while nxt.weekday() >= 5:
        nxt += dt.timedelta(days=1)
    bars.append({"t": nxt.isoformat(), "o": o, "h": o + 0.1, "l": o - 0.7, "c": o - 0.5, "v": 2 * V})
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
    seen = 0
    for k in range(CA.FIRST_BAR, B.n):
        Bc = CA.Chart(C.build(bars[:k + 1]))
        assert CA.shapes(B, k) == CA.shapes(Bc, k), k
        assert CA.flush(B, k) == CA.flush(Bc, k), k
        for s in CA.shapes(B, k):
            seen += 1
            assert CA.context(B, k, s) == CA.context(Bc, k, s), (k, s)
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
    sessions) was a pause, not a turn (AAPL 9/22: a 0.85x shooting star, a 1.9 ATR dip, in an uptrend)."""
    short = rally(91.6, 8, 0.5) + flat(94.5, 20)          # ran ~2.1 ATR: confirmed, but small
    long_ = rally(91.6, 15) + flat(99.1, 10)              # ran ~3.9 ATR
    cases = (
        (0.8 * V, short, True, False),                    # light, small reaction, small turn: dropped
        (1.2 * V, short, True, True),                     # same candle on volume: kept
        (0.8 * V, long_, True, True),                     # light but a real reaction: kept
        (0.8 * V, short, False, True),                    # light, small reaction, but THE low of the chart: kept
    )
    for vol, after, earlier_low, shown in cases:
        bars, k = _light_chart(vol, after, earlier_low)
        B = CA.Chart(C.build(bars))
        assert CA.outcome(B, k, True, "bull_engulf")[0] == "confirmed"
        span = CA.turn_span(B, k, True)
        assert (span < CA.LIGHT_SPAN) is earlier_low, span
        S, res = run(bars)
        assert (bars[k]["t"] in {m["d0"] for m in res["marks"]}) is shown, (vol, earlier_low, res["marks"])
        valid(res["marks"], S)


def test_left_edge_counts_from_the_chart_start_on_an_ipo():
    """An IPO's chart starts at bar 0, so its post-IPO top at bar 28 has 28 bars of chart on its left and is shown
    (BSP 8/11 was hidden when the edge was measured from FIRST_BAR, bar 21, instead of the window start)."""
    rows = filler(18) + rally(100.0, 10, 1.0) + [(110.0, 113.0, 109.6, 109.8, 1.5 * V)] + decline(109.8, 12, 1.0)
    rows += flat(97.5, 15)
    bars, k = dated(rows), 28
    assert k < CA.FIRST_BAR + CA.SWING                    # the case the old rule got wrong
    S, res = run(bars)
    assert C.make_ctx(S, "TEST").w0 == 0
    got = [(m["d0"], m["label"], m["price"]) for m in res["marks"]]
    assert (bars[k]["t"], "Shooting star", 113.0) in got, got
    valid(res["marks"], S)
