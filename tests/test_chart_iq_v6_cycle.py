"""Chart IQ v7, area `cycle` (api/services/chart_iq/v6/cycle.py): Oliver Kell's cycle of price action on the 10/20 EMA.

Synthetic bars only (the repo is public): each fixture is a piecewise-linear close path built here, shaped to contain the
stage under test. Real-ticker acceptance is rendered in the lab, not committed (lab/chart_iq_rebuild/v7/specs/cycle.md).

Rules pinned: one causal walk (the marks of a series cut at bar n are exactly the full series' marks confirmed by bar n:
no lookahead, no repaint); the stages in Kell's order with their bar and price; a turn is drawn only once its phase is
real, and pop / drop alternate; a failed pop is never drawn; an undercut-and-reclaim in an up trend is not a drop + a
pop; chop and a gentle decline draw nothing; v8: the chart draws the live leg and the one before it (at most SHOW_MAX),
continuation stages on the live leg only, a stage forming at the right edge hollow (a pop the day after, a pullback to
the rising EMAs), a pop out of a range that holds the EMAs does not fail on a close under its bar, the leg low is
marked when the reversal before it was undercut;, and in a range only a close through the range is a turn; an up trend gets
a crossback / base n' break on every pullback (fix round 1); no stage is ever drawn inside the other phase; a turn
taken back and retaken is dated at its first attempt; the top of a leg is marked when the drop comes; a reversal low
that is undercut shows as broken and the lower low qualifies; bear crossbacks are capped per phase; selection (one per
bar, one per side within 3 bars, over the cap the least value goes); the NOW line (pending turns, a failed pop, a
failed bounce, chop, the stretched down phase); member text (no ATR or banned words, 4 decimals under $1); the 60-bar
floor; the composer payload validates.
"""
from __future__ import annotations

import datetime as dt
import re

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


# a full cycle: flat -> decline -> capitulation -> pop -> rally -> pullback -> base -> break -> blow-off -> roll over
CYCLE = [(40, 100), (22, 80), (3, 70), (4, 83), (10, 96), (4, 91), (6, 101), (8, 101), (2, 105), (14, 130),
         (3, 126), (6, 112), (12, 95)]
# the same, then a rally back into the falling EMAs that fails and makes a lower low
CYCLE_BXB = CYCLE[:-1] + [(8, 104), (4, 108), (10, 92)]
# an up trend with a sharp 4-bar shakeout under the EMAs that is reclaimed at once
DIP_SHORT = [(40, 100), (40, 130), (4, 114), (5, 124), (20, 140)]
# a decline, a one-bar spike over the falling EMAs (a decisive pop bar), undone two bars later, then lower
FAILED_POP = [(40, 100), (25, 80), (1, 89), (2, 78), (15, 70)]
# a decline whose first stretched low is undercut right after the bounce: the reversal sits at the second low
UNDERCUT = [(40, 100), (22, 80), (2, 66), (2, 74), (2, 64), (10, 80), (10, 86)]
GENTLE = [(40, 100), (30, 92), (30, 104)]                  # a slow decline: never stretched, never a real down phase
CHOP = [(40, 100), (10, 101), (10, 99), (10, 101), (10, 99), (8, 100), (2, 99.2)]
# a long decline with four failed rallies into the falling EMAs
DOWN_RALLIES = [(40, 100), (16, 84), (5, 88), (12, 74), (5, 79), (12, 64), (5, 69), (12, 55), (5, 59), (12, 46)]
# a decline, a pop, then an up trend with three pullbacks to the rising EMAs, each followed by a new high
TREND_PB = [(40, 100), (20, 90), (6, 97), (10, 110), (4, 106), (10, 120), (4, 116), (10, 130), (4, 126), (10, 140)]
# the same start, one up leg that tops without a stretched blow-off, then a wedge drop
LEGTOP = [(40, 100), (20, 90), (6, 97), (12, 112), (3, 109), (8, 121), (16, 102)]
# a decline, a capitulation low, a bounce, then half the bounce given back under the falling EMAs
BOUNCE_FAIL = [(40, 100), (22, 80), (2, 66), (3, 76), (3, 70)]
# a flat range, then a close through its low and a decline
RANGE_DOWN = [(40, 100), (10, 101), (10, 99), (10, 101), (10, 99), (8, 100), (3, 93), (14, 84)]
# an up trend: a drop bar taken back the next day, then the drop again with no new high in between
RETAKE = [(40, 100), (40, 130), (3, 123), (1, 130), (2, 124), (14, 105)]

ALL = (CYCLE, CYCLE_BXB, DIP_SHORT, FAILED_POP, UNDERCUT, GENTLE, CHOP, DOWN_RALLIES, TREND_PB, LEGTOP, BOUNCE_FAIL,
       RANGE_DOWN, RETAKE)


def _S(segs, n=None, **kw):
    b = _bars(segs, **kw)
    return C.build(b[:n] if n else b)


def _find(S, **opts):
    return Y.find(S, C.make_ctx(S, "TEST", opts=opts))


def _read(S):
    return Y.read(S, first=0)


def _phases(r, after=0):
    return [e.phase for e in r["shown"] if e.k >= after]


def _ev(k, phase):
    return Y.Ev(k, phase, 100.0, "", k)


# ------------------------------------------------------------------------------------------------------------- the cycle

def test_full_cycle_each_stage_in_kells_order_at_its_defining_bar():
    S = _S(CYCLE)
    r = _read(S)
    seq = [e for e in r["shown"] if e.k >= 41]                 # bar 40 is the fixture's own first turn off the flat
    ph = [e.phase for e in seq]
    assert ph[:2] == [Y.REV, Y.POP] and ph[-2:] == [Y.EXH, Y.DROP]
    assert ph.count(Y.EXH) == 1                                 # the 105 pause is not an exhaustion (first needs a big stretch)
    rev, pop = seq[0], seq[1]
    # the up phase between printed continuation stages only (v8: the chart draws them on the live leg alone)
    mid = [e.phase for e in r["events"] if pop.k < e.k < seq[-1].k and e.phase != Y.EXH]
    assert mid and set(mid) <= {Y.XB, Y.BNB}
    dec = range(40, pop.k)
    assert rev.k == min(dec, key=lambda j: S.l[j]) and rev.price == S.l[rev.k]          # the capitulation low itself
    assert (S.e10[rev.k] - S.l[rev.k]) >= Y.REV_ATR * S.atr[rev.k]
    assert S.c[pop.k] > max(S.e10[pop.k], S.e20[pop.k]) and pop.price == S.c[pop.k]     # the first decisive close over
    top, drop = seq[-2], seq[-1]
    assert top.k == max(range(pop.k, drop.k), key=lambda j: S.h[j]) and top.price == S.h[top.k]   # the blow-off high
    assert S.c[drop.k] < min(S.e10[drop.k], S.e20[drop.k]) and drop.k > top.k
    for xb in (e for e in seq if e.phase == Y.XB):
        assert S.l[xb.k] <= S.e10[xb.k] + Y.XB_TOUCH_ATR * S.atr[xb.k] and xb.k - pop.k >= Y.XB_MIN_AFTER_POP
    for bnb in (e for e in r["events"] if e.phase == Y.BNB and e.k > pop.k):
        assert bnb.tags["base_hi"] < S.c[bnb.k]


def test_an_up_trend_gets_a_stage_on_every_pullback_not_only_the_first():
    S = _S(TREND_PB)
    r = _read(S)
    pop = next(e for e in r["shown"] if e.phase == Y.POP)
    xbs = [e for e in r["events"] if e.phase == Y.XB and e.k > pop.k]
    bnbs = [e for e in r["events"] if e.phase == Y.BNB and e.k > pop.k]
    assert len(xbs) >= 3 and len(bnbs) >= 2                    # three pullbacks to the EMAs, each one marked
    assert all(b.k - a.k >= Y.XB_SPACING for a, b in zip(xbs, xbs[1:]))
    for x in xbs:                                               # each at the pullback's low, on the 10 EMA, reclaimed
        assert x.price == S.l[x.k] and S.l[x.k] <= S.e10[x.k] + Y.XB_TOUCH_ATR * S.atr[x.k]
        assert any(S.c[j] > S.h[x.k] for j in range(x.k + 1, x.conf + 1))
    assert [e.tags["n"] for e in xbs] == list(range(1, len(xbs) + 1))


def test_a_gap_out_of_a_base_is_a_base_n_break():
    segs = [(40, 100), (20, 90), (6, 97), (10, 106), (12, 104)]
    b = _bars(segs)
    last = b[-1]["c"]
    b.append({"t": _days(len(b) + 1)[-1], "o": last + 6, "h": last + 8, "l": last + 5.5, "c": last + 7.5, "v": 4e6})
    for i in range(3):                                          # it holds over the base
        p = b[-1]["c"]
        b.append({"t": _days(len(b) + 1)[-1], "o": p, "h": p + 1, "l": p - 0.6, "c": p + 0.4, "v": 1e6})
    S = C.build(b)
    k = len(b) - 4
    ev = [e for e in Y.walk(S)["events"] if e.phase == Y.BNB and e.k == k]
    assert ev and ev[0].tags["base_hi"] < S.o[k] and "Gapped" in ev[0].why


def test_the_top_of_a_leg_is_marked_when_the_drop_comes():
    S = _S(LEGTOP)
    r = _read(S)
    drop = [e for e in r["events"] if e.phase == Y.DROP][-1]
    pop = [e for e in r["events"] if e.phase == Y.POP][-1]
    top = [e for e in r["events"] if e.phase == Y.EXH and e.k > pop.k]
    assert len(top) == 1 and top[0].tags.get("leg") and top[0].conf == drop.conf      # printed with the drop, not before
    assert top[0].k == max(range(pop.k, drop.k), key=lambda j: S.h[j]) and top[0].price == S.h[top[0].k]
    assert top[0].k < drop.k and top[0] in r["shown"] and drop in r["shown"]          # both drawn, a few bars apart


def test_find_builds_valid_markers_with_vocabulary_side_and_stable_ids():
    S = _S(CYCLE_BXB)
    out = _find(S)
    dates = {b["t"] for b in S.bars}
    assert out["marks"] and out["note"] is None and out["card"] is None
    for m in out["marks"]:
        assert K.validate_mark(m, S.t(S.n - 1), dates) == []
        assert m["type"] == "marker" and m["label"] in C.CYCLE_LABELS
        assert m["status"] in ("confirmed", "pending", "forming") or (
            m["status"] == "broken" and m["detail"]["phase"] in (Y.REV, Y.EXH))
        assert m["at"] == ("high" if m["role"] == "bear" else "low")
        slug = Y.SLUG[m["detail"]["phase"]]
        assert m["id"] == C.mark_id("cycle", m["d0"], slug)
    printed = [m["d0"] for m in out["marks"] if m["status"] in ("confirmed", "broken")]
    assert printed == sorted(printed) and len(out["marks"]) <= Y.SHOW_MAX
    assert out["now"]["tone"] in K.CYCLE_TONES and out["now"]["d"] == S.t(S.n - 1)


def test_bear_crossback_after_the_drop_and_a_capped_count_in_a_long_decline():
    r = _read(_S(CYCLE_BXB))
    tail = [e for e in r["shown"] if e.k > 118]
    assert Y.BXB in [e.phase for e in tail]
    r = _read(_S(DOWN_RALLIES))
    bx = [e for e in r["events"] if e.phase == Y.BXB]
    assert 1 <= len(bx) <= Y.BXB_MAX
    assert all(b2.k - b1.k >= Y.BXB_SPACING for b1, b2 in zip(bx, bx[1:]))
    S = _S(DOWN_RALLIES)
    for b in bx:                                               # at the rally high, tagging the falling 10 EMA
        assert S.h[b.k] >= S.e10[b.k] - Y.TOUCH_ATR * S.atr[b.k] and b.price == S.h[b.k]


# ------------------------------------------------------------------------------------------------------- noise is not drawn

def test_a_failed_pop_is_never_drawn():
    S = _S(FAILED_POP)
    assert Y._pop_bar(S, 65)                                   # control: bar 65 IS a decisive pop bar ...
    W = Y.walk(C.build(_bars(FAILED_POP)[:66]))
    assert (W["pending"]["kind"], W["pending"]["k"]) == (Y.POP, 65)     # ... pending the day after ...
    W = Y.walk(S)
    assert Y.POP not in [e.phase for e in W["events"] if e.k > 41]     # ... and undone: never drawn
    assert W["failed"]["kind"] == Y.POP and W["failed"]["k"] == 65


def test_an_undercut_and_reclaim_in_an_up_trend_is_not_a_drop_and_a_pop():
    S = _S(DIP_SHORT)
    assert any(Y._drop_bar(S, k) for k in range(80, 90))      # control: there are decisive drop bars in the dip
    r = _read(S)
    assert not [e for e in r["events"] if e.k >= 60 and e.phase in Y.TURNS]
    assert r["phases"][-1].up


def test_chop_and_a_gentle_decline_draw_nothing():
    r = _read(_S(CHOP))
    assert not [e for e in r["events"] if e.k > 45]
    assert r["now"][0] == "Chop"
    r = _read(_S(GENTLE))
    assert Y.REV not in [e.phase for e in r["events"]] and Y.DROP not in _phases(r, after=41)


def test_in_a_range_an_ema_cross_is_not_a_turn_a_close_through_the_range_is():
    S = _S(CHOP)
    crosses = [k for k in range(45, S.n) if Y._drop_bar(S, k)]
    assert crosses and Y._flat(S, crosses[0])                   # control: closes under both EMAs inside a flat range ...
    assert not [k for k in crosses if Y._turn_bar(S, k, True)]  # ... and none is a turn
    S = _S(RANGE_DOWN)
    r = _read(S)
    drops = [e for e in r["shown"] if e.phase == Y.DROP and e.k > 45]
    assert len(drops) == 1 and S.c[drops[0].k] < min(S.l[drops[0].k - Y.RANGE_BARS:drops[0].k])


def test_a_reversal_whose_low_is_undercut_shows_as_failed_and_the_lower_low_qualifies():
    S = _S(UNDERCUT)
    r = _read(S)
    revs = [e for e in r["events"] if e.phase == Y.REV]
    assert len(revs) == 2 and revs[0].price > revs[1].price
    assert revs[1].k == min(range(40, 75), key=lambda j: S.l[j])       # the real, lower low is marked too
    assert revs[0].conf - revs[0].k > Y.HOLD                           # it printed only after the turn held
    assert Y.failed_extreme(S, revs[0], r["events"]) is not None and Y.failed_extreme(S, revs[1], r["events"]) is None
    marks = {m["d0"]: m for m in _find(S)["marks"]}
    assert marks[S.t(revs[1].k)]["status"] == "confirmed"
    assert S.t(revs[0].k) not in marks                                   # v8: the undercut one goes once the lower one is drawn
    first = Y._to_mark(S, revs[0], S.t(S.n - 1), r["events"], 1, 0)       # ... and reads as failed where it is drawn
    assert first["status"] == "broken" and first["detail"]["failed"] and "Undercut" in first["hover"]["text"]


def test_no_stage_is_drawn_inside_the_other_phase():
    for segs in ALL:
        r = _read(_S(segs))
        state = None
        for e in sorted(r["events"], key=lambda e: e.k):
            if e.phase in Y.TURNS:
                state = "up" if e.phase == Y.POP else "down"
            elif state == "up":
                assert e.phase not in (Y.BXB, Y.REV) or e.tags.get("leg"), (segs, e)
            elif state == "down":
                assert e.phase not in (Y.XB, Y.BNB) or e.tags.get("leg"), (segs, e)


def test_a_turn_taken_back_and_retaken_is_dated_at_its_first_attempt():
    S = _S(RETAKE)
    tr = []
    W = Y.walk(S, trace=tr)
    undone = [x for x in tr if "undone" in x]
    assert undone                                               # control: a drop was taken back once
    drop = [e for e in W["events"] if e.phase == Y.DROP][-1]
    assert "retaken" in drop.tags and drop.tags["retaken"] > S.t(drop.k)
    assert Y._drop_bar(S, drop.k) and drop.price == S.c[drop.k]  # the first decisive close under, not the retake


def test_turns_alternate_and_each_is_drawn_once_its_phase_is_real():
    for segs in ALL:
        r = _read(_S(segs))
        turns = [e.phase for e in sorted(r["events"], key=lambda e: e.k) if e.phase in Y.TURNS]
        assert all(a != b for a, b in zip(turns, turns[1:])), (segs, turns)
        for e in r["events"]:
            if e.phase in Y.TURNS:
                assert e.conf >= e.k + Y.TURN_CONFIRM
                assert e.conf - r["phases"][e.ph].s >= Y.REAL_AGE        # drawn once the phase it opened is real


# ---------------------------------------------------------------------------------------------- no lookahead, no repaint

def test_the_walk_is_causal_cut_at_n_equals_the_full_marks_confirmed_by_n():
    for segs in (CYCLE_BXB, FAILED_POP, UNDERCUT, DIP_SHORT, DOWN_RALLIES, TREND_PB, LEGTOP, RETAKE):
        b = _bars(segs)
        full = {(e.k, e.phase, e.conf, round(e.price, 6)) for e in Y.walk(C.build(b))["events"]}
        for n in range(30, len(b) + 1):
            part = {(e.k, e.phase, e.conf, round(e.price, 6)) for e in Y.walk(C.build(b[:n]))["events"]}
            assert part == {x for x in full if x[2] <= n - 1}, (segs, n)


def test_a_printed_mark_never_moves_and_leaves_only_when_a_newer_turn_retires_its_leg():
    """v8: the chart draws the live leg and the one before it, so an old printed stage leaves the drawing once a newer
    turn is printed (it stays in the record: the walk test above). A printed mark never moves, and never leaves on a day
    no turn was printed, except by age: v8 fix 2 (b) draws nothing older than HIST_BARS and a continuation stage only
    while it is SEC_RECENT sessions old."""
    aged_out = 0
    for segs in (CYCLE_BXB, UNDERCUT, DOWN_RALLIES, CHOP, LEGTOP, RETAKE):
        b = _bars(segs)
        prev, prev_turns, prev_meta = None, None, None
        for n in range(Y.MIN_BARS, len(b) + 1):
            S = C.build(b[:n])
            marks = Y.find(S, C.make_ctx(S, "T", window=10 ** 6))["marks"]
            cur = {m["id"]: (m["price"], m["d0"]) for m in marks if m["status"] in ("confirmed", "broken")}
            meta = {m["id"]: (m["detail"]["phase"], S.idx()[m["d0"]]) for m in marks if m["id"] in cur}
            turns = sum(1 for e in Y.walk(S)["events"] if e.phase in Y.TURNS)
            if prev is not None:
                for i, v in prev.items():
                    assert cur.get(i, v) == v, (segs, n, i)               # never moves
                k_last = S.n - 1
                aged = {i for i in set(prev) - set(cur) if prev_meta[i][1] < k_last - Y.HIST_BARS or (
                    prev_meta[i][0] in Y.SECONDARY and prev_meta[i][1] < k_last - Y.SEC_RECENT)}
                aged_out += len(aged)
                gone = set(prev) - set(cur) - aged
                assert not gone or turns > prev_turns or len(cur) >= Y.SHOW_MAX - Y.FORM_MAX or any(
                    m["detail"]["phase"] in (Y.REV, Y.EXH) for m in marks), (segs, n, gone)
            prev, prev_turns, prev_meta = cur, turns, meta
    assert aged_out >= 1                                            # the fixtures really exercise the age rule


def test_find_is_pure_same_input_same_output():
    S = _S(CYCLE_BXB)
    assert _find(S) == _find(S)
    assert _find(_S(CYCLE_BXB)) == _find(S)


# -------------------------------------------------------------------------------------------------------------- selection

def test_select_one_per_bar_one_per_side_nearby_rank_wins_time_order():
    evs = [_ev(10, Y.XB), _ev(10, Y.POP), _ev(12, Y.BNB), _ev(20, Y.EXH), _ev(22, Y.BXB), _ev(30, Y.REV)]
    got = Y.select(evs, first=0, cap=99)
    assert [(e.k, e.phase) for e in got] == [(10, Y.POP), (20, Y.EXH), (30, Y.REV)]
    assert Y.select(evs, first=15, cap=99)[0].k == 20                  # the window cuts by bar


def test_over_the_cap_the_least_value_goes_rank_plus_recency_and_a_cut_opens_on_a_turn_or_extreme():
    evs = [_ev(0, Y.POP), _ev(10, Y.XB), _ev(20, Y.BNB), _ev(30, Y.EXH), _ev(40, Y.DROP), _ev(50, Y.BXB)]
    assert [e.phase for e in Y.select(evs, 0, cap=99)] == [Y.POP, Y.XB, Y.BNB, Y.EXH, Y.DROP, Y.BXB]
    assert [e.phase for e in Y.select(evs, 0, cap=5)] == [Y.POP, Y.BNB, Y.EXH, Y.DROP, Y.BXB]   # the old crossback
    assert [e.phase for e in Y.select(evs, 0, cap=3)] == [Y.EXH, Y.DROP, Y.BXB]                 # the recent cycle
    evs = [_ev(0, Y.XB), _ev(10, Y.DROP), _ev(20, Y.REV), _ev(30, Y.REV), _ev(40, Y.POP)]
    assert Y.select(evs, 0, cap=4)[0].phase == Y.DROP             # never opens on an orphan continuation stage
    got = Y.select(evs, 0, cap=3, broken={(20, Y.REV)})           # a failed extreme goes before a sound one
    assert [(e.k, e.phase) for e in got] == [(10, Y.DROP), (30, Y.REV), (40, Y.POP)]


def test_the_cap_follows_the_budget():
    assert Y.CAP == C.BUDGET["desktop"]["cycle"]
    assert Y.SHOW_MAX <= Y.CAP


# ------------------------------------------------------------------------------------------- v8: sparse and the right edge

def test_sparse_the_live_leg_and_the_one_before_it_only():
    S = _S(CYCLE_BXB)
    r = _read(S)
    turns = [e for e in r["events"] if e.phase in Y.TURNS]
    shown = r["shown"]
    assert len(shown) <= Y.SHOW_MAX
    assert shown[0].k >= turns[-2].k - Y.LEG_RECENT                    # nothing from the legs before
    assert turns[0] not in shown                                       # the fixture's first drop off the flat is history
    last = turns[-1].k
    assert not [e for e in shown if e.phase in Y.SECONDARY and e.k < last]   # continuation stages: the live leg only
    assert len([e for e in shown if e.phase in Y.SECONDARY]) <= Y.SEC_MAX
    assert [e.phase for e in shown[:2]] == [Y.REV, Y.POP]              # the leg before opens on its extreme + turn
    # a long up trend keeps the latest continuation stages of the live leg, not the first ones
    r = _read(_S(TREND_PB))
    sec = [e for e in r["shown"] if e.phase in Y.SECONDARY]
    allsec = [e for e in r["events"] if e.phase in Y.SECONDARY]
    assert sec and sec == sorted(allsec, key=lambda e: e.k)[-len(sec):]


def test_a_pop_is_drawn_hollow_the_day_after_and_keeps_its_id_when_printed():
    b = _bars(CYCLE)
    S = C.build(b[:69])                                         # the pop bar (68) is the last bar: pending
    out = _find(S)
    pend = [m for m in out["marks"] if m["status"] == "pending"]
    assert [(m["label"], m["d0"]) for m in pend] == [("Wedge pop", S.t(68))]
    S2 = C.build(b[:72])                                        # confirmed, phase not real yet: forming
    form = [m for m in _find(S2)["marks"] if m["status"] == "forming" and m["label"] == "Wedge pop"]
    assert form and form[0]["id"] == pend[0]["id"]
    S3 = C.build(b)                                             # printed later under the same id
    full = Y.find(S3, C.make_ctx(S3, "T", window=10 ** 6))["marks"]
    printed = [m for m in full if m["id"] == pend[0]["id"]]
    assert not printed or printed[0]["status"] == "confirmed"
    assert any(e.k == 68 and e.phase == Y.POP for e in Y.walk(S3)["events"])
    for m in out["marks"] + _find(S2)["marks"]:
        assert K.validate_mark(m, S2.t(S2.n - 1), {x["t"] for x in b}) == []


def test_a_failed_pop_leaves_the_chart_when_it_fails():
    b = _bars(FAILED_POP)
    S = C.build(b[:66])
    assert [m["label"] for m in _find(S)["marks"] if m["status"] == "pending"] == ["Wedge pop"]   # control: drawn ...
    S = C.build(b[:69])
    assert not [m for m in _find(S)["marks"] if m["label"] == "Wedge pop"]                        # ... and gone


def test_a_pullback_to_the_rising_emas_is_drawn_forming_at_its_low():
    b = _bars(TREND_PB)
    hits = 0
    for n in range(70, len(b) + 1):
        S = C.build(b[:n])
        r = Y.read(S, first=0)
        for e, st in r["forming"]:
            if e.phase != Y.XB:
                continue
            hits += 1
            k = S.n - 1
            assert st in ("forming", "pending") and k - e.k <= Y.FORM_BARS and e.price == S.l[e.k]
            assert S.l[e.k] <= S.e10[e.k] + Y.XB_TOUCH_ATR * S.atr[e.k] and S.e10[k] > S.e20[k]
            assert any(q.phase == Y.POP for q in r["shown"])                       # never an orphan continuation
    assert hits                                                                     # control: it fires on the pullbacks


def test_a_pop_out_of_a_range_survives_a_close_under_its_bar_while_it_holds_the_emas():
    # a decline, a flat range, a gap-up pop, then a close under the gap bar's low that still holds over the EMAs
    segs = [(40, 100), (20, 86), (25, 87)]
    b = _bars(segs, rng=0.4)
    last = b[-1]["c"]
    gap = {"t": None, "o": last + 4.0, "h": last + 5.0, "l": last + 3.6, "c": last + 4.8, "v": 3e6}
    b.append(dict(gap))
    for d in (0.3, -0.5, -1.4, 0.4, 0.6):                      # closes under the gap bar's low (last + 3.6) on day 3
        p = b[-1]["c"]
        b.append({"t": None, "o": p, "h": p + 0.6, "l": p - 0.6 + min(0, d), "c": p + d, "v": 1e6})
    t = _days(len(b))
    for i, x in enumerate(b):
        x["t"] = t[i]
    S = C.build(b)
    k = S.n - 1
    assert min(S.c[-4:]) < b[len(b) - 6]["l"]                   # control: a close under the pop bar's low ...
    assert min(S.c[-4:]) > Y._lo_ema(S, k)                       # ... that holds over both EMAs
    W = Y.walk(S)
    assert W["phases"][-1].up and not [e for e in W["events"] if e.phase == Y.DROP and e.k > 60]


def test_the_leg_low_is_marked_when_the_reversal_before_it_was_undercut():
    # a decline with a stretched low, a bounce, a lower low 2% under it that is not stretched enough to print, then a pop
    S = _S(UNDERCUT)
    r = _read(S)
    revs = [e for e in r["events"] if e.phase == Y.REV]
    pop = [e for e in r["events"] if e.phase == Y.POP][-1]
    low = min(range(40, pop.k), key=lambda j: S.l[j])
    assert any(e.k == low for e in revs)                        # the real low of the leg carries the mark


# -------------------------------------------------------------------------------------------------------------------- NOW

def test_now_names_a_pending_turn_and_the_chart_waits():
    S = C.build(_bars(CYCLE)[:69])                             # the pop bar (68) is the last bar
    r = _read(S)
    assert Y.POP not in [e.phase for e in r["shown"] if e.k > 41]
    assert r["now"][0] == Y.POP and "unconfirmed" in r["now"][1] and "today" in r["now"][1] and r["now"][2] == "bull"
    S = C.build(_bars(CYCLE)[:72])                             # confirmed, but the up phase is not real yet
    r = _read(S)
    assert Y.POP not in [e.phase for e in r["shown"] if e.k > 41]
    assert r["now"][0] == Y.POP and "not yet an up phase" in r["now"][1]


def test_now_in_a_stretched_decline_says_no_longs_yet():
    r = _read(_S(CYCLE))
    assert r["now"][0] == "Stretched down" and r["now"][2] == "bear" and "no longs" in r["now"][1]


def test_now_after_an_undercut_reversal_low_says_so():
    S = _S(FAILED_POP)
    r = _read(S)
    rev = [e for e in r["shown"] if e.phase == Y.REV]
    assert rev and min(S.l[rev[-1].k + 1:]) < rev[-1].price      # control: the fixture undercuts its reversal low
    assert "undercut" in r["now"][1] and r["now"][2] == "bear"


def test_now_names_a_pop_that_failed_in_the_last_sessions():
    S = C.build(_bars(FAILED_POP)[:69])                         # the pop (65) undone at 67: two sessions ago
    r = _read(S)
    # v8 fix 2 (a), judge 12/07: a pop taken back before its phase is real prints the real phase's continuation stage, a
    # bear crossback at the rally high, and NOW names that stage instead of "Failed pop"
    assert r["failed"] is not None and r["failed"]["k"] == 65 and r["failed"]["at"] == 67
    assert r["now"][0] == "Bear crossback" and r["now"][2] == "bear"
    assert C.md(S.t(65)) in r["now"][1] and C.md(S.t(67)) in r["now"][1] and "failed" in r["now"][1]
    assert "no long until" in r["now"][1]
    S = _S(FAILED_POP)                                          # long after, the line moves on
    r = _read(S)
    assert r["now"][0] not in ("Failed pop", "Bear crossback") and "pop failed" not in r["now"][1]


def test_now_after_a_failed_bounce_from_the_reversal_low_is_bearish():
    S = _S(BOUNCE_FAIL)
    r = _read(S)
    assert Y.REV in [e.phase for e in r["shown"]]
    assert "failed" in r["now"][1] and "no longs" in r["now"][1] and r["now"][2] == "bear"


def test_now_on_a_down_day_at_the_falling_emas_says_turned_down_not_rallying():
    S = _S(CYCLE_BXB)
    k = next(j for j in range(S.n - 1, 120, -1)
             if S.h[j] >= S.e10[j] - Y.TOUCH_ATR * S.atr[j] and S.c[j] < S.c[j - 1] and S.c[j] <= Y._hi_ema(S, j))
    W = Y.walk(C.build(_bars(CYCLE_BXB)[:k + 1]))
    line = Y.read(C.build(_bars(CYCLE_BXB)[:k + 1]), first=0)["now"][1]
    assert "rallying" not in line or isinstance(W["trk"], Y._Up)


def test_now_cites_only_drawn_marks():
    for segs in ALL:
        b = _bars(segs)
        for n in range(Y.MIN_BARS, len(b) + 1, 3):
            S = C.build(b[:n])
            r = Y.read(S)
            drawn = {C.md(S.t(e.k)) for e in r["shown"]}
            # dates only: not the "10/20" EMA pair, not a "171.78/173.14" price pair
            for md in re.findall(r"(?<![\d./])(\d{1,2}/\d{1,2})(?![\d./])", r["now"][1].replace("10/20", "")):
                pend = r["pending"]
                ok = md in drawn or (pend and md == C.md(S.t(pend["k"])))
                tev = r["phases"][-1].turn_ev
                ok = ok or (tev is not None and md == C.md(S.t(tev.k)))
                f = r["failed"]                                 # a turn taken back in the last sessions is on the tape
                ok = ok or (f is not None and md in (C.md(S.t(f["k"])), C.md(S.t(f["at"]))))
                assert ok, (segs, n, r["now"])


# ------------------------------------------------------------------------------------------------------------------- text

def test_no_atr_stop_or_persona_in_any_text_and_four_decimals_under_a_dollar():
    for segs in ALL:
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
                    assert len(m["hover"]["text"]) <= K.HOVER_TEXT_MAX
                if scale < 1:
                    line = re.sub(r"\d+(?:\.\d+)?%", "", out["now"]["line"])           # percentages are not prices
                    prices = re.findall(r"\d+\.\d+", line)
                    assert all(len(p.split(".")[1]) == 4 for p in prices if float(p) < 1), out["now"]["line"]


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
    mine = _find(S)["marks"]
    # the default level is the area's own read (v6.13: the sens 4-5 extras come from its "extra" list); r19 B2: plus the
    # health marks compose adds to the cycle area (detail.kind "health", v6/health.py), which the area never makes
    own = [m for m in p["areas"]["cycle"] if (m.get("detail") or {}).get("kind") != "health"]
    assert {m["id"] for m in own if m["sens"] <= 3} <= {m["id"] for m in mine}
    # levels 4-5: the area's extras (r13: its wedge drops among them) or its own marks compose's declutter moved there
    assert {m["id"] for m in own if m["sens"] > 3} <=         {m["id"] for m in (_find(S).get("extra") or []) + mine}
    assert p["cycle_now"]["phase"] == _find(S)["now"]["phase"]
    short = compose.analyze("TEST", bars=b[:59])
    assert short["areas"]["cycle"] == [] and short["validated"] is True
