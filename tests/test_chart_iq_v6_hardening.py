"""Chart IQ r15 hardening (v6.15): the stress audit's wrong-and-misleading defects, each rule from both sides, on
SYNTHETIC bars and hand-built marks only (no bars.db, no real market data, no ledger data; the repo is public).

  H1  a bad-data break in the window (an unadjusted split, a run of missing sessions, a +300% day): the read starts
      after it, says so, and the plan is withheld; the pipeline runs the served-bars sanitizer first
  H2  a pattern's state re-checks today's close whatever namer set it: under the pivot is never "buy zone", over +5%
      is "extended"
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
    assert pl["status"] == "no trigger" and "setup failed" in pl["note"] and K.validate_plan(pl) == []
    ok = setup_mark(bars, len(bars) - 2, "Inside day", 101.0, 99.0)
    assert PL.build(pl_payload(bars, pattern=[ok]))["status"] == "trigger"
