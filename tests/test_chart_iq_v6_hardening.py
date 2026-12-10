"""Chart IQ r15 hardening (v6.15): the stress audit's wrong-and-misleading defects, each rule from both sides, on
SYNTHETIC bars and hand-built marks only (no bars.db, no real market data, no ledger data; the repo is public).

  H1  a bad-data break in the window (an unadjusted split, a run of missing sessions, a +300% day): the read starts
      after it, says so, and the plan is withheld; the pipeline runs the served-bars sanitizer first
  H2  a pattern's state re-checks today's close whatever namer set it: under the pivot is never "buy zone", over +5%
      is "extended"
  H3  the plan respects the cycle: no long trigger in an extension / bear phase or 2+ ATR over the 10 EMA, and the
      cycle's "next buy is a pullback to X" IS the trigger
  N10 (r16) the cycle's other verdicts also withhold the trigger: Chop, "too wide", "no longs", "no edge"
  H13 a room smaller than the tight-stop risk is said (room.warn, room_note)
  R1/R2 (r16) a trend line is never lost to a duplicate id; a kept line re-proves its touches and is not drawn 40%+
      from the close
  H7  a level 4-5 pool line price closed through is drawn as broken; raising a level never hides a mark (yields_to
      resolves only against marks at the yielder's level or lower)
  H9  (+ r16 R3) the window's biggest gap event always shows at the default level (gap key, catalyst kept, or a
      dated Gap up / Gap down marker)
  N2  (r16) in a downtrend a bull pattern is never "in the buy zone", and one forming far under its pivot is level 4
  N5  (r16) "Uptrend" needs more than a rising 50-day: not under a falling or overhead 200-day
  N1  (r16) an inverse H&S pivot is never over both neckline peaks (capped at the higher peak)
  N3  (r16) no triangle / wedge / H&S fitted across a catalyst gap (8% / 3 ATR on 2.5x volume)
  N9  (r16) a failed past base price closed back over reads "reclaimed"; level 1 is the current pattern's only
  N6  (r16) one current shape per span: a second name over the same sessions ships at level 4
  N8  (r16) a trend line from a drawn pattern rail's anchor with a different slope goes (C17); one that agrees stays
  H8  S/R levels keep their identity day to day (a level within max(0.5 ATR, 1%) <= 2% of yesterday's takes its id) and yesterday's level lost only on ranking stays while no hard rule kills it
  H8  a two-rail pattern keeps yesterday's name while today's rails still read it within the flat-threshold band
  N7  (r16) a flag's lower rail is drawn from the flag-high bar (the edge-triangle first-third rule is measured off)
  H13 level 2 is its own S/R step (2 -> 3 -> 6) and the gap ladder climbs 3 -> 6 -> 50; an S/R level more than 50% from
      the close is a level-4 mark
  H14 a flat tape is fast and draws no trend line or pattern
  N11 (r16) a day-high call with a structural call within 0.25 ATR over it gives way to the structural one
  H4  a stop within max(0.25%, 0.2 ATR) of its trigger is noise: the next structural low under it, else no valid
      stop and no size
  H5  a pinned tape (a month of sub-0.6% days in a narrow range): the read says pinned, no setups, no plan
  H12 an extreme tape (ADR over 15% or a close under $3): the trend state from the 10/20 EMA, levels only, no plan
  H11 pattern names fit the geometry: high tight flag pole +100% (setup library), double bottom undercut <= 5%,
      flat base <= 15% deep, ascending base pullbacks 10-20%
  H6  a failed setup has no live trigger; a bearish pattern "broke down" only while the close is under its level
"""
import datetime as dt
import math

import pytest

from api.services.chart_iq import pipeline as PIPE
from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import pattern as PA
from api.services.chart_iq.v6 import plan as PL
from api.services.chart_iq.v6 import sr as SR
from api.services.chart_iq.v6 import trend as TR

V = 1_000_000


# ------------------------------------------------------------------------------------------------------------ fixtures

def wave(n=320, start=50.0, drift=0.0015, amp=0.04, period=23, rng=0.018, d0=dt.date(2024, 1, 2), vol=V):
    """n weekday sessions: a gentle drift with a sine swing, each bar `rng` wide around its close."""
    out, day, prev = [], d0, start
    for k in range(n):
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        c = start * (1 + drift) ** k * (1 + amp * math.sin(2 * math.pi * k / period))
        o = prev
        out.append({"t": day.isoformat(), "o": round(o, 4), "h": round(max(o, c) * (1 + rng / 2), 4),
                    "l": round(min(o, c) * (1 - rng / 2), 4), "c": round(c, 4), "v": vol})
        prev = c
        day += dt.timedelta(days=1)
    return out


def scale(bars, f, vol_f=1.0):
    return [dict(b, o=b["o"] * f, h=b["h"] * f, l=b["l"] * f, c=b["c"] * f, v=b["v"] * vol_f) for b in bars]


# ------------------------------------------------------------------------------------------------------------ H1

def test_h1_an_unadjusted_forward_split_is_found_by_price_and_volume():
    bars = wave()
    cut = len(bars) - 60
    bad = scale(bars[:cut], 10.0, 0.1) + bars[cut:]          # the history before it still on the old basis
    brk = C.data_break(bad)
    assert brk is not None and brk["k"] == cut and brk["kind"] == "split" and brk["split"] == 10
    assert brk["read"].startswith(C.DATA_CHECK) and len(brk["read"]) <= K.READ_LINE_MAX
    assert C.check(brk["read"]) == [] and C.check(brk["notice"]) == []
    assert C.data_break(bars) is None                          # the clean series has no break


def test_h1_a_half_price_day_without_the_volume_shift_is_a_real_move_not_a_split():
    bars = wave()
    cut = len(bars) - 40
    crash = bars[:cut] + scale(bars[cut:], 0.5)                # a real -50% day, volume unchanged
    assert C.data_break(crash) is None                         # not a split, and under the 300% move line


def test_h1_a_reverse_split_a_big_move_and_missing_sessions_are_breaks():
    bars = wave()
    rev = bars[:-30] + scale(bars[-30:], 20.0, 0.05)
    assert C.data_break(rev)["kind"] == "reverse split"
    jump = bars[:-5] + scale(bars[-5:], 6.0)                   # +500% with no volume story: a move
    assert C.data_break(jump)["kind"] == "move"
    hole = bars[:-80] + bars[-40:]                             # 40 sessions missing
    b = C.data_break(hole)
    assert b["kind"] == "missing" and b["k"] == len(bars) - 80 and b["missing"] >= 30
    old = scale(bars[:20], 10.0, 0.1) + bars[20:]             # a break older than the window is not this guard's
    assert C.data_break(old) is None


def test_h1_compose_reads_after_the_break_says_so_and_withholds_the_plan():
    bars = wave(n=400)
    cut = len(bars) - 80
    bad = scale(bars[:cut], 10.0, 0.1) + bars[cut:]
    p = compose.analyze("SYN", bars=bad)
    assert p["validated"] is True and K.validate(p) == []
    assert p["bars"][0]["t"] == bars[cut]["t"] and len(p["bars"]) == 80
    assert p["read_line"].startswith(C.DATA_CHECK) and p["notice"].startswith(C.DATA_CHECK)
    assert p["plan"]["status"] == "no trigger" and "data check" in p["plan"]["note"]
    top = max(b["h"] for b in bars[cut:])
    for ms in p["areas"].values():                              # nothing drawn at the old basis
        for m in ms:
            for v in [m.get("price"), m.get("lo"), m.get("hi")] + [q["p"] for q in m.get("pts") or []]:
                assert v is None or v <= top * 2
    clean = compose.analyze("SYN", bars=bars)
    assert "notice" not in clean and not clean["read_line"].startswith(C.DATA_CHECK)


def test_h1_a_break_with_too_few_sessions_after_it_is_an_empty_read_with_the_notice():
    bars = wave()
    bad = scale(bars[:-10], 10.0, 0.1) + bars[-10:]
    p = compose.analyze("SYN", bars=bad)
    assert p["validated"] is True and len(p["bars"]) == 10 and p["read_line"].startswith(C.DATA_CHECK)
    assert all(not ms for ms in p["areas"].values()) and "plan" not in p


def test_h1_fixture_bars_are_sorted_and_deduplicated_before_the_read():
    bars = wave(n=200)
    shuffled = list(reversed(bars)) + [dict(bars[50])]
    p = compose.analyze("SYN", bars=shuffled)
    assert p["validated"] is True and [b["t"] for b in p["bars"]] == [b["t"] for b in bars]


def test_h1_the_pipeline_sanitizer_never_blanks_a_read(monkeypatch):
    bars = wave(n=50)
    import sys
    import types
    boom = types.ModuleType("api.services.bars_sanitize")

    def bad(ticker, b, tf):
        raise RuntimeError("x")
    boom.sanitize_daily_bars = bad
    monkeypatch.setitem(sys.modules, "api.services.bars_sanitize", boom)
    assert PIPE.sanitized("SYN", bars) == bars                 # a raise leaves the raw read
    boom.sanitize_daily_bars = lambda ticker, b, tf: []
    assert PIPE.sanitized("SYN", bars) == bars                 # an empty answer too
    boom.sanitize_daily_bars = lambda ticker, b, tf: [dict(x, c=x["c"] + 1) for x in b[1:]]
    out = PIPE.sanitized("SYN", bars)
    assert len(out) == len(bars) - 1 and out[0]["c"] == bars[1]["c"] + 1 and set(out[0]) == {"t", "o", "h", "l", "c", "v"}


def test_h1_the_plan_is_withheld_whenever_the_payload_carries_a_notice():
    bars = wave(n=120)
    p = {"bars": bars, "trend_state": {"tone": "up", "label": "Uptrend"}, "notice": "Data check: x.",
         "areas": {a: [] for a in C.AREAS}}
    pl = PL.build(p)
    assert pl["status"] == "no trigger" and pl["trigger"] is None and K.validate_plan(pl) == []
    del p["notice"]
    assert "data check" not in (PL.build(p)["note"] or "")


# ------------------------------------------------------------------------------------------------------------ H2 / H6

def closes(cs, d0=dt.date(2025, 1, 2)):
    out, day, prev = [], d0, cs[0]
    for c in cs:
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        out.append({"t": day.isoformat(), "o": prev, "h": max(prev, c) * 1.005, "l": min(prev, c) * 0.995, "c": c, "v": V})
        prev = c
        day += dt.timedelta(days=1)
    return out


def pat(S, bk, pivot=100.0, low=90.0, role="bull", name="Falling wedge"):
    p = PA.Pattern(name=name, k0=0, k1=bk - 1, top=pivot, pivot=pivot, pivot_k=5, low=low, low_k=10, role=role,
                   long=False)
    p.bk, p.state = bk, ("buy zone" if role == "bull" else "broke down")
    return p


@pytest.mark.parametrize("last,state", [(97.0, "retest"), (100.0, "buy zone"), (104.9, "buy zone"), (106.0, "extended")])
def test_h2_a_breakout_state_follows_todays_close(last, state):
    S = C.build(closes([95.0] * 40 + [101.0, 102.0, 101.5, last]))
    p = pat(S, 40)
    PA.today_state(S, p)
    assert p.state == state and p.fail_k is None


def test_h2_h6_a_close_under_the_fail_line_after_the_breakout_fails_it_and_dates_it():
    S = C.build(closes([95.0] * 40 + [101.0, 91.0, 99.0, 101.0]))     # 91 < 100 - 8%: failed, even back over
    p = pat(S, 40)
    PA.today_state(S, p)
    assert p.state == "failed" and p.fail_k == 41
    worked = pat(S, 40)
    worked.state = "worked"
    PA.today_state(S, worked)
    assert worked.state == "worked"                                   # a base that already worked keeps its word


@pytest.mark.parametrize("last,state", [(95.0, "broke down"), (101.0, "retest"), (103.0, "failed")])
def test_h6_a_bearish_pattern_broke_down_only_while_the_close_is_under_its_level(last, state):
    S = C.build(closes([105.0] * 40 + [98.0, 97.0, 96.0, last]))
    p = pat(S, 40, role="bear", name="H&S top", low=80.0)
    PA.today_state(S, p)
    assert p.state == state
    assert (p.fail_k is not None) == (state == "failed")


def pl_payload(bars, pattern=(), sr=(), tone="up", cycle_now=None, candle=(), candle_now=None):
    return {"bars": bars, "trend_state": {"tone": tone, "label": C.TREND_LABEL[tone]}, "cycle_now": cycle_now,
            "candle_now": candle_now,
            "areas": {"sr": list(sr), "trend": [], "pattern": list(pattern), "candle": list(candle), "cycle": [], "gap": []}}


def shape_mark(bars, k0, k1, pivot, low, name="Flat base", state="forming", role="bull", fail_d=None, breakout_d=None):
    det = {"name": name, "state": state, "current": True, "start": bars[k0]["t"], "end": bars[k1]["t"], "pivot": pivot,
           "low": low, "fail_d": fail_d, "breakout_d": breakout_d}
    return K.mark("pattern", "box", role, C.pattern_label("Flat base", k1 - k0), anchors=("base", bars[k0]["t"]),
                  pts=[(bars[k0]["t"], pivot), (bars[k1]["t"], pivot)], pts2=[(bars[k0]["t"], low), (bars[k1]["t"], low)],
                  d0=bars[k0]["t"], d1=bars[k1]["t"], detail=det)


def pivot_mark(bars, k, p, state="forming", role="bull"):
    return K.mark("pattern", "pivot", "pivot", C.pivot_label(p), anchors=("pivot", bars[k]["t"]), price=p,
                  d0=bars[k]["t"], detail={"state": state, "role": role})


def setup_mark(bars, k, label, trigger, invalid):
    return K.mark("pattern", "marker", "bull", label, anchors=("setup", bars[k]["t"]), d0=bars[k]["t"], at="low",
                  detail={"trigger": trigger, "invalid": invalid, "p": bars[k]["l"]})


def flat(n=120, close=100.0, rng=2.0, last=None):
    bars = closes([close] * n)
    for b in bars:
        b.update(o=close, h=close + rng / 2, l=close - rng / 2)
    if last:
        bars[-1].update(last)
    return bars


def test_h6_a_failed_current_pattern_withdraws_the_trigger_and_says_when():
    bars = flat(last={"c": 99.5, "h": 100.5, "l": 98.5})
    failed = shape_mark(bars, 60, 110, 102.0, 95.0, state="failed", fail_d=bars[-3]["t"], breakout_d=bars[-8]["t"])
    pl = PL.build(pl_payload(bars, pattern=[failed, pivot_mark(bars, 100, 102.0, "failed")]))
    assert pl["status"] == "no trigger" and "failed" in pl["note"] and C.md(bars[-3]["t"]) in pl["note"]
    assert K.validate_plan(pl) == []
    live = shape_mark(bars, 60, 118, 102.0, 95.0, state="forming")
    assert PL.build(pl_payload(bars, pattern=[live, pivot_mark(bars, 100, 102.0)]))["status"] == "trigger"


def test_h6_a_bearish_pattern_that_broke_down_gives_no_long_and_a_reclaimed_one_does_not_block():
    bars = flat()
    top = shape_mark(bars, 60, 110, 103.0, 90.0, state="broke down", role="bear")
    pl = PL.build(pl_payload(bars, pattern=[top]))
    assert pl["status"] == "no trigger" and "broke down" in pl["note"]
    reclaimed = shape_mark(bars, 60, 110, 97.0, 90.0, state="failed", role="bear")
    assert PL.build(pl_payload(bars, pattern=[reclaimed]))["status"] == "trigger"


def test_h6_no_long_of_any_source_in_a_downtrend():
    bars = flat(last={"c": 99.5, "h": 100.5, "l": 98.5})
    su = setup_mark(bars, len(bars) - 2, "UnR", 101.0, 98.0)
    assert PL.build(pl_payload(bars, pattern=[su]))["trigger"]["source"] == "setup"
    pl = PL.build(pl_payload(bars, pattern=[su], tone="down"))
    assert pl["status"] == "no trigger" and "downtrend" in pl["note"]


def test_h6_a_close_already_under_the_fails_below_price_is_no_trigger():
    bars = flat(last={"c": 99.5, "h": 100.5, "l": 98.5})
    su = setup_mark(bars, len(bars) - 2, "Inside day", 101.0, 99.8)        # its invalid price is over the close
    pl = PL.build(pl_payload(bars, pattern=[su]))
    assert pl["status"] == "no trigger" and K.validate_plan(pl) == []     # the failed call is not a candidate
    lvl = K.mark("sr", "level", "resistance", C.sr_label("resistance", 101.5), anchors=(101.5, "trigger"), price=101.5,
                 d0=bars[-2]["t"], detail={"trigger": "prior-day high"})
    other = PL.build(pl_payload(bars, pattern=[su], sr=[lvl]))
    assert other["trigger"]["source"] == "trigger level"                  # another valid call stands
    ok = setup_mark(bars, len(bars) - 2, "Inside day", 101.0, 99.0)
    assert PL.build(pl_payload(bars, pattern=[ok]))["status"] == "trigger"


# ------------------------------------------------------------------------------------------------------------ H3

@pytest.mark.parametrize("phase", PL.BLOCK_PHASES)
def test_h3_no_long_trigger_in_an_extension_or_bear_phase_and_the_cycle_says_why(phase):
    bars = flat()
    cn = {"phase": phase, "line": "extended; trim into strength, do not chase", "tone": "bear"}
    pl = PL.build(pl_payload(bars, cycle_now=cn))
    assert pl["status"] == "no trigger" and pl["note"].startswith("no trigger (%s" % phase) and K.validate_plan(pl) == []
    ok = PL.build(pl_payload(bars, cycle_now={"phase": "Basing", "line": "tight 99-101", "tone": "bull"}))
    assert ok["status"] == "trigger" and ok["trigger"]["source"] == "day high"


def test_h3_no_long_trigger_more_than_two_atr_over_the_10_ema():
    bars = flat(n=120, close=100.0, rng=2.0)
    bars[-1].update(o=100.0, h=108.2, l=99.8, c=108.0)                     # ~2.7 ATR over the 10 EMA
    pl = PL.build(pl_payload(bars))
    assert pl["status"] == "no trigger" and "10 EMA" in pl["note"] and "pullback" in pl["note"]
    near = flat(n=120, close=100.0, rng=2.0)
    near[-1].update(o=100.0, h=101.6, l=99.8, c=101.5)                     # ~0.7 ATR over: still a trigger
    assert PL.build(pl_payload(near))["status"] == "trigger"


def test_h3_the_cycles_pullback_level_is_the_trigger_not_the_day_high():
    bars = flat(n=120, close=100.0, rng=2.0)
    for i, b in enumerate(bars):                                            # a steady climb: the 20 EMA under the 10
        c = 80.0 + 0.2 * i
        b.update(o=c - 0.1, h=c + 0.5, l=c - 0.5, c=c)
    close = bars[-1]["c"]
    e10 = C.ema([b["c"] for b in bars], 10)[-1]
    cn = {"phase": "Up phase", "tone": "bull",
          "line": "riding the rising 10/20 EMA, 1.0%% over the 10; next buy is a pullback to %s" % C.px(e10)}
    pl = PL.build(pl_payload(bars, cycle_now=cn))
    assert K.validate_plan(pl) == []
    t = pl["trigger"]
    assert t["source"] == "pullback" and t["price"] == C.rp(float(C.px(e10))) and t["price"] < close
    tight = next(s for s in pl["stops"] if s["kind"] == "tight")
    assert tight["price"] < t["price"] and tight["why"] == "the 20 EMA"
    plain = PL.build(pl_payload(bars, cycle_now=dict(cn, line="riding the rising 10/20 EMA")))
    assert plain["trigger"]["source"] == "day high"                         # no pullback named: the earliest call


# ------------------------------------------------------------------------------------------------------------ H4

def test_h4_a_noise_stop_moves_to_the_next_swing_low_under_it():
    bars = flat(n=120, close=100.0, rng=2.0)
    bars[-6].update(l=97.0)                                                 # a swing low five sessions back
    t = len(bars) - 2
    su = setup_mark(bars, t, "Inside day", 101.0, 97.5)
    bars[t].update(l=100.95, h=101.0, o=100.97, c=100.98)                   # the setup bar's low = the trigger, almost
    bars[-1].update(c=99.6, h=100.4, l=99.0)
    pl = PL.build(pl_payload(bars, pattern=[su]))
    assert K.validate_plan(pl) == [] and pl["status"] == "trigger"
    tight = next(s for s in pl["stops"] if s["kind"] == "tight")
    assert tight["price"] == 97.0 and "swing low" in tight["why"] and tight["pct"] > 1.0
    assert 101.0 - tight["price"] >= PL.stop_floor(101.0, PL.atr_of(bars))


def test_h4_no_structural_low_under_a_noise_stop_means_no_valid_stop_and_no_size():
    bars = flat(n=120, close=100.95, rng=0.7)                              # flat lows 100.60: no swing low under it
    t = len(bars) - 2
    bars[t].update(l=100.9, h=101.0, o=100.95)                              # the setup bar: its low within noise
    su = setup_mark(bars, t, "Inside day", 101.0, 80.0)
    bars[-1].update(c=100.92)
    pl = PL.build(pl_payload(bars, pattern=[su]))
    assert pl["status"] == "trigger" and pl["stops"] == [] and pl["stop_note"] == PL.NO_STOP
    assert K.validate_plan(pl) == []
    bad = dict(pl, stop_note=None)
    assert K.validate_plan(bad)                                             # a trigger without a stop must say why


def test_h4_a_stop_past_the_floor_is_left_alone():
    bars = flat(n=120, close=100.0, rng=2.0)
    su = setup_mark(bars, len(bars) - 2, "Inside day", 101.0, 98.0)
    bars[-1].update(c=99.6, h=100.4, l=99.0)
    pl = PL.build(pl_payload(bars, pattern=[su]))
    tight = next(s for s in pl["stops"] if s["kind"] == "tight")
    assert tight["price"] == bars[-2]["l"] and pl["stop_note"] is None


# ------------------------------------------------------------------------------------------------------------ H5 / H12

def pinned_bars(n=200, close=50.0, pin_from=150, day=0.003):
    bars = wave(n=n, start=40.0, drift=0.002, rng=0.02)
    for b in bars[pin_from:]:
        b.update(o=close, h=close * (1 + day / 2), l=close * (1 - day / 2), c=close)
    return bars


def test_h5_a_pinned_tape_is_found_and_a_quiet_but_moving_one_is_not():
    bars = pinned_bars()
    h, lo = [b["h"] for b in bars], [b["l"] for b in bars]
    pin = C.pinned(h, lo)
    assert pin is not None and pin["adr"] < C.PIN_ADR and pin["range"] < C.PIN_RANGE
    short = pinned_bars(pin_from=200 - C.PIN_BARS + 5)                     # only 25 quiet sessions
    assert C.pinned([b["h"] for b in short], [b["l"] for b in short]) is None
    drifting = [dict(b) for b in bars]
    for i, b in enumerate(drifting[150:]):                                  # tight days, but the price walks 10%
        c = 50.0 * (1 + 0.004 * i)
        b.update(o=c, h=c * 1.0015, l=c * 0.9985, c=c)
    assert C.pinned([b["h"] for b in drifting], [b["l"] for b in drifting]) is None


def test_h5_pinned_read_says_so_has_no_setups_and_no_plan():
    p = compose.analyze("SYN", bars=pinned_bars())
    assert p["validated"] is True and "pinned" in p["read_line"] and "no setups" in p["read_line"]
    assert not [m for m in p["areas"]["pattern"] if m["type"] == "pivot" or (m.get("detail") or {}).get("trigger")]
    assert p["plan"]["status"] == "no trigger" and "pinned" in p["plan"]["note"]
    free = compose.analyze("SYN", bars=wave(n=200))
    assert "pinned" not in free["read_line"]


def test_h12_an_extreme_tape_reads_from_the_10_20_ema_and_gets_levels_only():
    bars = wave(n=200, start=40.0, drift=0.004, rng=0.02)
    for i, b in enumerate(bars[-25:]):                                      # a violent slide, 25%+ daily ranges
        c = 60.0 * (0.97 ** (i + 1))
        b.update(o=c * 1.05, h=c * 1.15, l=c * 0.9, c=c)
    S = C.build(bars)
    r = C.regime(S)
    assert r["extreme"] is not None and r["label"] == "Downtrend" and r["downtrend"] is True
    p = compose.analyze("SYN", bars=bars)
    assert "high volatility" in p["read_line"] and p["plan"]["status"] == "no trigger"
    assert "high volatility" in p["plan"]["note"]
    calm = C.build(wave(n=200, start=40.0, drift=0.004, rng=0.02))
    assert "extreme" not in C.regime(calm)


def test_h12_a_sub_three_dollar_close_is_extreme_and_three_dollars_is_not():
    h, lo = [3.1] * 30, [2.9] * 30
    assert C.extreme(h, lo, [2.99] * 30)["why"] == "under $3"
    assert C.extreme(h, lo, [3.0] * 30) is None


# ------------------------------------------------------------------------------------------------------------ H11

def test_h11_thresholds_follow_the_library_and_ibd():
    assert PA.HTF_POLE == 1.00 and PA.HTF_DEPTH == 0.25
    assert PA.DB_UNDERCUT == 0.05 and PA.ASC_PULL == (0.10, 0.20) and PA.FLAT_DEPTH == 0.15


def test_h11_a_double_bottom_undercut_by_more_than_five_percent_is_not_a_double_bottom():
    from tests.test_chart_iq_v6_pattern import ADVANCE, _bars, _cur, _long, _run
    _, _, ok = _run(_bars(_long(*ADVANCE, (80, 15), (90, 8), (78, 10), (93, 10))))     # 2.5% undercut: a W
    assert _cur(ok)["label"].startswith("Double bottom ")
    _, _, deep = _run(_bars(_long(*ADVANCE, (80, 15), (90, 8), (68, 10), (93, 10))))   # 15% undercut: a new low
    assert not any(m["label"].startswith("Double bottom") for m in deep["marks"])


def test_h11_a_flat_base_that_grew_past_fifteen_percent_is_an_unnamed_consolidation():
    p = PA.Pattern(name="Flat base", k0=0, k1=30, top=100.0, pivot=100.0, pivot_k=0, low=83.0, low_k=10)
    PA.name_guard(p)
    assert p.name == "Consolidation" and p.clean is False
    q = PA.Pattern(name="Flat base", k0=0, k1=30, top=100.0, pivot=100.0, pivot_k=0, low=86.0, low_k=10)
    PA.name_guard(q)
    assert q.name == "Flat base"


# ------------------------------------------------------------------------------------------------------------ N10 / H13

@pytest.mark.parametrize("phase,line", [("Chop", "10/20 EMA flat and tangled: no edge"),
                                        ("Up phase", "closed over the 10 EMA (16% away: too wide, wait for a tighter entry)"),
                                        ("Testing the EMAs", "under the 20: no longs until a close over 101")])
def test_n10_the_cycles_verdict_words_withhold_the_trigger(phase, line):
    bars = flat()
    pl = PL.build(pl_payload(bars, cycle_now={"phase": phase, "line": line, "tone": "neutral"}))
    assert pl["status"] == "no trigger" and line[:20] in pl["note"] and K.validate_plan(pl) == []
    ok = PL.build(pl_payload(bars, cycle_now={"phase": "Testing the EMAs", "line": "a close under 98 is a wedge drop"}))
    assert ok["status"] == "trigger"


def test_h13_a_room_smaller_than_the_risk_is_said_and_a_larger_one_is_not():
    bars = flat(last={"l": 97.0})                                   # day high 101, tight 97: risk 4
    near = PL.build(pl_payload(bars, sr=[K.mark("sr", "level", "resistance", C.sr_label("resistance", 102.0),
                                                anchors=(102.0,), price=102.0, d0=bars[50]["t"])]))
    assert near["room"]["vs_stop"] < 1 and near["room"]["warn"] is True and near["room_note"] == PL.ROOM_SHORT
    far = PL.build(pl_payload(bars, sr=[K.mark("sr", "level", "resistance", C.sr_label("resistance", 110.0),
                                               anchors=(110.0,), price=110.0, d0=bars[50]["t"])]))
    assert far["room"]["vs_stop"] > 1 and "warn" not in far["room"] and far["room_note"] is None
    assert K.validate_plan(near) == [] and K.validate_plan(far) == []


# ------------------------------------------------------------------------------------------------------------ R1 / R2 / H7

def _line(bars, i0, i1, p0, p1, role="resistance", touches=None):
    return K.mark("trend", "line", role, "Resistance line" if role == "resistance" else "Support line",
                  anchors=(bars[i0]["t"], role), pts=[(bars[i0]["t"], p0), (bars[i1]["t"], p1)],
                  detail={"touches": touches or []})


def test_r1_two_lines_from_one_anchor_keep_both_with_distinct_stable_ids():
    bars = flat()
    a, b = _line(bars, 10, 40, 101.0, 101.0), _line(bars, 10, 60, 101.0, 100.5)
    assert a["id"] == b["id"]
    out = TR.unique_ids([a, b])
    assert len({m["id"] for m in out}) == 2 and out[0]["id"] == "trend:%s:resistance" % bars[10]["t"]
    assert out[1]["id"] == C.mark_id("trend", bars[10]["t"], bars[60]["t"], "resistance")
    c = _line(bars, 20, 50, 101.0, 101.0)
    assert [m["id"] for m in TR.unique_ids([c])] == [c["id"]]          # a single line keeps its plain id


def test_r2_claimed_touches_off_the_line_are_dropped_and_a_far_line_is_not_drawn():
    bars = flat()                                                     # highs 101 everywhere, ATR ~2
    dates, h, l, c = [b["t"] for b in bars], [b["h"] for b in bars], [b["l"] for b in bars], [b["c"] for b in bars]
    bars[70]["h"] = 101.0
    m = _line(bars, 10, 40, 101.0, 101.0, touches=[bars[10]["t"], bars[70]["t"]])
    m["detail"]["touches"].append("2025-01-01")                        # a date not on the bars: left alone
    off = _line(bars, 10, 40, 110.0, 110.0, touches=[bars[10]["t"], bars[70]["t"]])
    assert TR.verify_touches(m, dates, h, l, c, 2.0) and m["detail"]["touches"][:2] == [bars[10]["t"], bars[70]["t"]]
    assert TR.verify_touches(off, dates, h, l, c, 2.0) and off["detail"]["touches"] == []     # 110 is 9 off every bar
    far = _line(bars, 10, 40, 150.0, 150.0)
    assert TR.verify_touches(far, dates, h, l, c, 2.0) is False
    assert TR.geometry_filter([far], dates, h, l, c, 2.0) == []


def test_h7_a_pool_line_two_closes_through_is_broken_and_one_is_not():
    bars = flat()
    S = C.build(bars)
    k = S.n - 1
    x = {"a": 10, "b": 30, "pa": 101.0, "slope": 0.0}
    assert TR._pool_break(S, x, "resistance", k, 2.0) is None
    S.c[90] = 103.0
    assert TR._pool_break(S, x, "resistance", k, 2.0) is None            # one close through holds
    S.c[95] = 103.0
    assert TR._pool_break(S, x, "resistance", k, 2.0) == 90


# ------------------------------------------------------------------------------------------------------------ H9

def event_bars(filled=True, big=True):
    bars = wave(n=260, start=50.0, drift=0.001, amp=0.02, rng=0.02)
    k = len(bars) - 20
    pc = bars[k - 1]["c"]
    jump = 1.25 if big else 1.01
    for j, b in enumerate(bars[k:]):
        c = pc * jump if (j < 3 or not filled) else pc * 0.98
        b.update(o=c if j else pc * jump, h=max(c, pc * jump) * 1.01, l=min(c, pc * jump) * 0.99, c=c)
    bars[k]["v"] = V * 12
    return bars, bars[k]["t"]


def test_h9_a_filled_big_gap_with_no_word_gets_a_dated_event_marker_at_the_default_level():
    bars, d = event_bars(filled=True)
    p = compose.analyze("SYN", bars=bars)
    assert p["validated"] is True
    ev = [m for m in p["areas"]["pattern"] if m.get("d0") == d and m["type"] == "marker"]
    # r17 S9: a gap after a run that filled within days is named "Exhaustion gap" on its day (it holds the event)
    assert ev and ev[0]["label"] in ("Gap up", "Exhaustion gap") and ev[0]["sens"] <= C.SENS_DEFAULT
    assert "illed" in ev[0]["hover"]["text"] and C.check(ev[0]["hover"]["text"]) == []


def test_h9_an_unfilled_big_gap_is_a_key_gap_at_the_default_level():
    bars, d = event_bars(filled=False)
    p = compose.analyze("SYN", bars=bars)
    g = [m for m in p["areas"]["gap"] if m["d0"] == d]
    assert g and g[0]["sens"] <= C.SENS_DEFAULT and g[0]["detail"]["key"] is True


def test_h9_a_small_gap_is_not_an_event():
    bars, d = event_bars(big=False)
    S = C.build(bars)
    assert compose.window_event(S) is None
    p = compose.analyze("SYN", bars=bars)
    assert not [m for m in p["areas"]["pattern"] if (m.get("detail") or {}).get("kind") == "event"]


# ------------------------------------------------------------------------------------------------------------ N2 / N5

def test_n5_a_bounce_under_a_falling_200_day_is_not_an_uptrend():
    up = [100.0 + 0.2 * i for i in range(260)]
    S = C.build(closes(up))
    assert C.regime(S)["label"] == "Uptrend"
    down = [200.0 - 0.5 * i for i in range(230)] + [85.0 + 0.4 * i for i in range(40)]   # a long slide, then a bounce
    S2 = C.build(closes(down))
    k = S2.n - 1
    assert S2.c[k] > S2.s50[k] and S2.c[k] < S2.s200[k]                  # over a rising 50, under the 200
    assert C.regime(S2)["label"] != "Uptrend"


def test_n2_a_downtrend_breakout_is_broke_out_without_a_buy_zone():
    p = PA.Pattern(name="Falling wedge", k0=0, k1=10, top=100.0, pivot=100.0, pivot_k=5, low=90.0, low_k=8, long=False)
    p.state = "broke out"
    assert PA.buy_zone(p) is None and "downtrend" in PA.STATE_WORDS["broke out"]
    p.state = "buy zone"
    assert PA.buy_zone(p) == [100.0, 105.0]
    assert PA.STATUS["broke out"] == "confirmed" and PA.DOWN_PIVOT_ATR == 1.0


# ------------------------------------------------------------------------------------------------------------ N1 / N3

def test_n3_a_catalyst_gap_inside_a_span_is_found_and_a_small_one_is_not():
    bars = flat(n=120)
    S = C.build(bars)
    assert PA.gap_inside(S, 20, 100) is None
    jump = [dict(b) for b in bars]
    for b in jump[60:]:
        b.update(o=b["o"] * 1.15, h=b["h"] * 1.15, l=b["l"] * 1.15, c=b["c"] * 1.15)
    jump[60]["o"] = 115.0
    jump[60]["v"] = V * 6
    S2 = C.build(jump)
    assert PA.gap_inside(S2, 20, 100) == 60 and PA.gap_inside(S2, 61, 100) == 60     # starting on its spike: same
    assert PA.gap_inside(S2, 63, 100) is None                                        # a base after the gap is fine
    quiet = [dict(b) for b in jump]
    quiet[60]["v"] = V
    assert PA.gap_inside(C.build(quiet), 20, 100) is None                            # no volume: not a catalyst


def test_h1_a_half_price_crash_on_climax_volume_is_not_a_split():
    bars = wave()
    cut = len(bars) - 40
    crash = bars[:cut] + scale(bars[cut:], 0.5, 3.0)
    crash[cut] = dict(crash[cut], v=V * 18)                    # the crash day itself on 18x volume
    assert C.data_break(crash) is None
    split = bars[:cut] + scale(bars[cut:], 0.5, 2.0)           # the same move, volume exactly x2: a 2:1 split
    assert C.data_break(split)["kind"] == "split"


def test_n1_inverse_hs_thresholds_and_a_pivot_never_over_the_pattern():
    assert PA.IH_SHOULDER == PA.HS_HEAD
    from tests.test_chart_iq_v6_pattern import _bars, _long, _run
    bars = _bars(_long((100, 120), (80, 15), (90, 8), (70, 12), (95, 12), (84, 8), (92, 6)))
    S, _, res = _run(bars)
    for m in res["marks"]:
        if (m.get("detail") or {}).get("name") == "Inverse H&S":
            top = max(q["p"] for q in m["pts"])
            assert m["detail"]["pivot"] <= top + 1e-6


# ------------------------------------------------------------------------------------------------------------ N9

def test_n9_a_failed_past_base_reclaimed_reads_reclaimed_and_a_still_failed_one_failed():
    cs = [100.0] * 60 + [105.0] * 5 + [90.0] * 10 + [101.0] * 20
    S = C.build(closes(cs))
    ctx = C.make_ctx(S, "SYN")
    p = PA.Pattern(name="Flat base", k0=20, k1=59, top=100.0, pivot=100.0, pivot_k=30, low=95.0, low_k=40)
    p.bk, p.state, p.fail_k = 60, "failed", 65
    m = PA._shape_mark(S, ctx, p, False)
    assert m["detail"]["state"] == "reclaimed" and "reclaimed" in m["hover"]["text"] and m["status"] == "confirmed"
    S2 = C.build(closes(cs[:-20] + [92.0] * 20))
    m2 = PA._shape_mark(S2, C.make_ctx(S2, "SYN"), p, False)
    assert m2["detail"]["state"] == "failed" and m2["status"] == "broken"


def test_n9_level_one_is_the_current_patterns_only():
    bars = flat()
    past = K.mark("pattern", "line", "bull", "Flat base 6w", anchors=("base", bars[10]["t"]),
                  pts=[(bars[10]["t"], 101.0), (bars[40]["t"], 101.0)], priority=72, detail={"current": False})
    marks = [past]
    compose.stamp_base_sens("pattern", marks, 100.0)
    assert past["sens"] == 2
    cur = shape_mark(bars, 60, 110, 102.0, 95.0)
    marks = [dict(cur, priority=95), dict(past)]
    compose.stamp_base_sens("pattern", marks, 100.0)
    assert marks[0]["sens"] == 1 and marks[1]["sens"] >= 2


# ------------------------------------------------------------------------------------------------------------ N6 / N8

def test_n6_two_shapes_over_one_span_are_one_base():
    a = PA.Pattern(name="Double bottom", k0=100, k1=130, top=1, pivot=1, pivot_k=110, low=1, low_k=105)
    b = PA.Pattern(name="Falling wedge", k0=105, k1=135, top=1, pivot=1, pivot_k=110, low=1, low_k=105)
    c = PA.Pattern(name="Flat base", k0=10, k1=60, top=1, pivot=1, pivot_k=20, low=1, low_k=30)
    tri = PA.Pattern(name="Desc. triangle", k0=60, k1=135, top=1, pivot=1, pivot_k=70, low=1, low_k=80)
    assert PA.same_span(a, b) and PA.same_span(b, a)
    assert not PA.same_span(a, c)
    assert not PA.same_span(a, tri)                    # a 6-week W inside a 15-week triangle: two structures


def test_n8_a_trend_line_on_a_pattern_rails_anchor_goes_and_another_stays():
    bars = flat()
    rail = [{"d": bars[50]["t"], "p": 110.0}, {"d": bars[100]["t"], "p": 104.0}]
    pat = dict(shape_mark(bars, 50, 110, 104.0, 95.0, name="Falling wedge"))
    pat["detail"] = dict(pat["detail"], lines=[rail])
    clash = _line(bars, 50, 90, 110.2, 109.5)                     # same bar, 0.2% off, a much flatter slope
    agree = _line(bars, 50, 90, 110.1, 105.3)                      # same anchor, the rail's slope: the team's line
    other = _line(bars, 20, 90, 110.0, 106.0)                      # another anchor
    agree["id"] = agree["id"] + ":b"
    areas = {"pattern": [pat], "trend": [clash, agree, other]}
    log = []
    compose.c17_line_on_pattern_rail(areas, C.build(bars), log)
    assert [m["id"] for m in areas["trend"]] == [agree["id"], other["id"]] and log


# ------------------------------------------------------------------------------------------------------------ H7 nesting

def test_h7_raising_a_level_never_hides_what_a_lower_level_shows():
    bars = flat()
    box = shape_mark(bars, 60, 110, 102.0, 95.0, name="Flat base")
    line = _line(bars, 50, 100, 103.0, 102.0)
    box = dict(box, sens=1, yields_to=[line["id"]])
    late = dict(line, sens=2)
    pay = {"budget": C.BUDGET, "bars": bars, "areas": {"sr": [], "trend": [late], "pattern": [box], "candle": [],
                                                       "cycle": [], "gap": []}}

    def shown(level):
        return {m["id"] for m, th, gh in compose.select_view(pay, on={a: level for a in C.AREAS}) if not gh}
    for lv in range(1, 5):
        assert shown(lv) <= shown(lv + 1)
    assert box["id"] in shown(2)                       # the line entered at 2: the box does not hide
    early = dict(line, sens=1)
    pay["areas"]["trend"] = [early]
    got = {m["id"]: (th, gh) for m, th, gh in compose.select_view(pay, on={a: 1 for a in C.AREAS})}
    assert got[box["id"]] != (False, False)            # same level: the yield still applies


# ------------------------------------------------------------------------------------------------------------ H8 S/R

def _lvl(role, p, d0, tests=None):
    return K.mark("sr", "level", role, C.sr_label(role, p), anchors=(float(p),), price=p, d0=d0,
                  detail={"tests": tests or [d0]})


def test_h8_a_level_that_moved_a_little_keeps_yesterdays_id_and_price():
    bars = flat()
    S = C.build(bars)
    k = S.n - 1
    y = [_lvl("support", 96.00, bars[30]["t"]), _lvl("resistance", 104.0, bars[40]["t"])]
    t = [_lvl("support", 96.40, bars[30]["t"]), _lvl("resistance", 104.0, bars[40]["t"])]
    out = SR.hold_identity(t, y, S, k)
    sup = next(m for m in out if m["role"] == "support")
    assert sup["id"] == y[0]["id"] and sup["price"] == 96.4
    far = [_lvl("support", 90.0, bars[30]["t"])]                          # 6% away: a different level
    out = SR.hold_identity(far, y, S, k)
    assert far[0]["id"] in [m["id"] for m in out]


def test_h8_yesterdays_level_lost_on_ranking_stays_until_a_hard_rule_kills_it():
    bars = flat()
    S = C.build(bars)
    k = S.n - 1
    y = [_lvl("support", 96.0, bars[30]["t"])]
    out = SR.hold_identity([], y, S, k)
    assert [m["id"] for m in out] == [y[0]["id"]] and out[0]["detail"]["held"] is True
    crossed = [_lvl("support", 101.5, bars[30]["t"])]                     # the close (100) is under it: broken
    assert SR.hold_identity([], crossed, S, k) == []
    distant = [_lvl("support", 80.0, bars[30]["t"])]                      # 20% away
    assert SR.hold_identity([], distant, S, k) == []


# ------------------------------------------------------------------------------------------------------------ N11

def test_n11_a_structural_call_just_over_the_day_high_is_the_trigger():
    bars = flat()                                                     # day high 101, ATR ~2
    lvl = K.mark("sr", "level", "resistance", C.sr_label("resistance", 101.3), anchors=(101.3, "trigger"), price=101.3,
                 d0=bars[-2]["t"], detail={"trigger": "prior-day high"})
    pl = PL.build(pl_payload(bars, sr=[lvl]))
    assert pl["trigger"]["source"] == "trigger level" and pl["trigger"]["price"] == 101.3
    far = K.mark("sr", "level", "resistance", C.sr_label("resistance", 102.5), anchors=(102.5, "trigger"), price=102.5,
                 d0=bars[-2]["t"], detail={"trigger": "prior-day high"})
    assert PL.build(pl_payload(bars, sr=[far]))["trigger"]["source"] == "day high"     # 0.75 ATR over: the earlier call


# ------------------------------------------------------------------------------------------------------------ H8 names

def _tri(S, top0, top1, bot0, bot1, k0, name):
    end = S.n - 1
    p = PA.Pattern(name=name, k0=k0, k1=end, top=top0, pivot=top1, pivot_k=k0, low=bot0, low_k=k0, long=False)
    p.lines = [[(k0, top0), (end, top1)], [(k0, bot0), (end, bot1)]]
    p.path = [(end, top1), (k0, top0), (k0, bot0), (end, bot1)]
    return p


def test_h8_a_near_flat_top_keeps_yesterdays_ascending_name_and_a_clear_slope_does_not():
    bars = flat()
    S = C.build(bars)
    k0 = S.n - 30
    prev = [{"type": "box", "detail": {"current": True, "name": "Asc. triangle", "start": S.t(k0)}}]
    edge = _tri(S, 104.0, 100.6, 90.0, 98.0, k0, "Sym. triangle")      # top -3.4%: just past the 3% flat line
    PA.hold_name(S, edge, prev)
    assert edge.name == "Asc. triangle"
    clear = _tri(S, 108.0, 100.0, 90.0, 98.0, k0, "Sym. triangle")     # top -8%: a real change
    PA.hold_name(S, clear, prev)
    assert clear.name == "Sym. triangle"
    moved = _tri(S, 104.0, 100.6, 90.0, 98.0, k0 - 10, "Sym. triangle")   # started 10 sessions earlier: another fit
    PA.hold_name(S, moved, prev)
    assert moved.name == "Sym. triangle"


# ------------------------------------------------------------------------------------------------------------ N7

def test_n7_rail_start_share_and_a_flag_rail_drawn_from_its_high():
    assert PA.RAIL_START_SHARE == 1.0 / 3 and PA.RAIL_START_GUARD is False     # measured off: it cost gate truth
    from tests.test_chart_iq_v6_pattern import _bars, _long, _run
    bars = _bars(_long((50, 100), (75, 20), (71, 6)))                    # a pole, then a short flag at the edge
    S, ctx, res = _run(bars)
    for m in res["marks"]:
        d = m.get("detail") or {}
        if d.get("name") in ("Flag", "Pennant", "Falling wedge", "High tight flag") and d.get("lines") and d.get("current"):
            top, bot = d["lines"][0], d["lines"][1]
            assert bot[0]["d"] >= top[0]["d"]                              # never left of the flag's high


# ------------------------------------------------------------------------------------------------------------ H13 / H14

def test_h13_ladders_step_and_a_far_level_is_level_four():
    assert C.BUDGET["sens"]["sr"][:3] == [2, 3, 6] and C.BUDGET["sens"]["gap"] == [1, 2, 3, 6, 50]
    near = [_lvl("support", 95.0 + i, "2025-01-02") for i in range(4)]
    far = _lvl("resistance", 160.0, "2025-01-02")
    ms = [dict(m, priority=90 - i) for i, m in enumerate(near)] + [dict(far, priority=99)]
    compose.stamp_base_sens("sr", ms, 100.0)
    by = {m["price"]: m["sens"] for m in ms}
    assert by[160.0] == 4 and sorted(v for k, v in by.items() if k != 160.0) == [1, 1, 2, 3]


def test_h14_a_flat_tape_is_fast_and_draws_no_line_or_pattern():
    import time
    bars = flat(n=300, close=10.0, rng=0.0)
    t0 = time.time()
    p = compose.analyze("SYN", bars=bars)
    assert time.time() - t0 < 5.0 and p["validated"] is True
    assert p["areas"]["trend"] == [] and not [m for m in p["areas"]["pattern"] if m["type"] in ("box", "w", "bowl")]
    assert PA.flat_tape(C.build(bars), 100) and not PA.flat_tape(C.build(wave()), 100)
