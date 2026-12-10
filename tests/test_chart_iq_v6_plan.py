"""Chart IQ v6 plan (roadmap item 2, owner ruling D1 12/08): "the chart's levels" from a composed payload, on SYNTHETIC
bars and hand-built marks (no bars.db, no real market data; the repo is public).

Each rule is tested from both sides: the case it names fires, and the neighbouring case it must leave alone. The plan
never invents a trigger, keeps the risk at or under 2%, and says no odds.
"""
import datetime as dt
import types

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import plan as PL


# ------------------------------------------------------------------------------------------------------------ fixtures

def flat_bars(n=120, close=100.0, rng=2.0, d0=dt.date(2025, 1, 2), last=None):
    """n weekday sessions closing at `close`, each `rng` high-low wide (ATR ~= rng). `last` overrides the last bar."""
    bars, day = [], d0
    for k in range(n):
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        bars.append({"t": day.isoformat(), "o": close, "h": close + rng / 2, "l": close - rng / 2, "c": close,
                     "v": 1_000_000})
        day += dt.timedelta(days=1)
    if last:
        bars[-1].update(last)
    return bars


UNDER = {"c": 99.5, "h": 100.5, "l": 98.5}      # a last close under the 20 EMA: no day-high trigger


def payload(bars, sr=(), pattern=(), candle=(), tone="up", candle_now=None):
    return {"bars": bars, "trend_state": {"tone": tone, "label": C.TREND_LABEL[tone]}, "candle_now": candle_now,
            "areas": {"sr": list(sr), "trend": [], "pattern": list(pattern), "candle": list(candle), "cycle": [],
                      "gap": []}}


def level(role, p, d0, structural=None, trigger=None):
    det = {}
    if structural:
        det["structural"] = structural
    if trigger:
        det["trigger"] = trigger
    return K.mark("sr", "level", role, C.sr_label(role, p), anchors=(float(p),) + (("trigger",) if trigger else ()),
                  price=p, d0=d0, detail=det)


def base(bars, k0, k1, top, low, name="Flat base", state="forming", base_count=None, breakout_d=None, handle=None):
    t = bars
    det = {"name": name, "state": state, "current": True, "start": t[k0]["t"], "end": t[k1]["t"], "pivot": top,
           "low": low, "depth_pct": round(100 * (1 - low / top), 1), "weeks": round((k1 - k0 + 1) / 5, 1),
           "breakout_d": breakout_d, "base_count": base_count, "contractions": [20, 10, 5], "handle": handle}
    return K.mark("pattern", "box", "bull", C.pattern_label(name, k1 - k0), anchors=("base", t[k0]["t"]),
                  pts=[(t[k0]["t"], top), (t[k1]["t"], top)], pts2=[(t[k0]["t"], low), (t[k1]["t"], low)],
                  d0=t[k0]["t"], d1=t[k1]["t"], detail=det)


def pivot(bars, k, p, state="forming"):
    return K.mark("pattern", "pivot", "pivot", C.pivot_label(p), anchors=("pivot", bars[k]["t"]), price=p,
                  d0=bars[k]["t"], detail={"state": state, "role": "bull", "buy_zone": [p, round(p * 1.05, 2)]})


def setup(bars, k, label, trigger, invalid):
    return K.mark("pattern", "marker", "bull", label, anchors=("setup", bars[k]["t"]), d0=bars[k]["t"], at="low",
                  detail={"trigger": trigger, "invalid": invalid, "p": bars[k]["l"]})


def ok(pl):
    assert K.validate_plan(pl) == [], K.validate_plan(pl)
    return pl


def stop(pl, kind):
    return next((s for s in pl["stops"] if s["kind"] == kind), None)


# ------------------------------------------------------------------------------------------------------------ trigger

def test_a_forming_pivot_is_the_trigger_with_the_prior_day_low_the_structure_stop_and_the_room():
    bars = flat_bars(last={"l": 99.0, "c": 99.9})                       # closed under the 20 EMA: no day-high call
    p = payload(bars, pattern=[base(bars, 60, 118, 102.0, 95.0), pivot(bars, 100, 102.0)],
                sr=[level("resistance", 110.0, bars[50]["t"])])
    pl = ok(PL.build(p))
    assert pl["status"] == "trigger" and pl["trigger"]["source"] == "pivot" and pl["trigger"]["price"] == 102.0
    assert pl["trigger"]["mark_id"] == p["areas"]["pattern"][1]["id"]
    assert stop(pl, "tight")["price"] == 99.0                        # the bar before the trigger day
    assert stop(pl, "structure")["price"] == 95.0 and stop(pl, "structure")["why"] == "the base low"
    assert pl["fails_below"]["price"] == round(max(95.0, 102.0 * 0.92), 2)
    assert pl["room"]["price"] == 110.0 and pl["room"]["pct"] == round(100 * 8 / 102, 2)
    assert pl["education"] == "Education only, not advice."


def test_no_live_trigger_says_no_trigger_and_never_invents_one():
    bars = flat_bars(last=UNDER)
    ext = base(bars, 60, 100, 90.0, 80.0, state="extended")             # price left the base far behind
    pl = ok(PL.build(payload(bars, pattern=[ext, pivot(bars, 90, 90.0, state="extended")],
                             sr=[level("support", 95.0, bars[40]["t"])])))
    assert pl["status"] == "no trigger" and pl["trigger"] is None and pl["stops"] == [] and pl["note"] == PL.NO_TRIGGER
    down = ok(PL.build(payload(bars, tone="down", sr=[level("resistance", 101.5, bars[-2]["t"],
                                                              trigger="prior-day high")])))
    assert down["status"] == "no trigger" and "downtrend" in down["note"]


def test_the_earliest_live_call_is_the_trigger_and_the_pivot_over_it_is_the_room():
    bars = flat_bars(last={"l": 99.0})                                   # close 100 = the 20 EMA, high 101, ATR ~2
    near = payload(bars, pattern=[base(bars, 40, 118, 102.0, 90.0), pivot(bars, 60, 102.0)])
    pl = ok(PL.build(near))                                              # the day high (101) is earlier than the pivot
    assert pl["trigger"]["source"] == "day high" and pl["trigger"]["price"] == 101.0
    assert pl["room"]["price"] == 102.0 and pl["room"]["why"].startswith("the pivot")
    under = payload(bars, pattern=[base(bars, 40, 118, 100.6, 90.0), pivot(bars, 60, 100.6)])
    pl = ok(PL.build(under))                                             # a pivot under the day high is the earlier call
    assert pl["trigger"]["source"] == "pivot" and pl["trigger"]["price"] == 100.6
    tie = payload(bars, pattern=[base(bars, 40, 118, 101.0, 90.0), pivot(bars, 60, 101.0)])
    assert ok(PL.build(tie))["trigger"]["source"] == "pivot"            # a tie goes to the pivot (its own fail price)
    lvl = level("resistance", 100.4, bars[-2]["t"], trigger="prior-day high")
    pl = ok(PL.build(payload(bars, sr=[lvl], pattern=[base(bars, 40, 118, 102.0, 90.0), pivot(bars, 60, 102.0)])))
    assert pl["trigger"]["source"] == "trigger level" and pl["trigger"]["price"] == 100.4


def test_the_day_high_comes_before_a_far_pivot_and_only_over_the_20_ema():
    bars = flat_bars()                                                   # close 100 = the 20 EMA, high 101
    far = 108.0                                                          # 4 ATR over the close, inside the 15% reach
    p = payload(bars, pattern=[base(bars, 40, 118, far, 90.0), pivot(bars, 60, far)])
    pl = ok(PL.build(p))
    assert pl["trigger"]["source"] == "day high" and pl["trigger"]["price"] == 101.0 and pl["trigger"]["mark_id"] is None
    assert stop(pl, "tight")["price"] == 99.0 and stop(pl, "tight")["why"] == "the day's low"
    assert pl["room"]["price"] == far and pl["room"]["why"].startswith("the pivot")
    under = flat_bars(last=UNDER)
    pl = ok(PL.build(payload(under, pattern=[base(under, 40, 118, far, 90.0), pivot(under, 60, far)])))
    assert pl["trigger"]["source"] == "pivot" and pl["trigger"]["price"] == far
    beyond = 99.5 * (1 + PL.TRIGGER_REACH) + 1                            # out of reach: not tomorrow's trigger
    pl = ok(PL.build(payload(under, pattern=[base(under, 40, 118, beyond, 90.0), pivot(under, 60, beyond)],
                             sr=[level("resistance", 101.5, under[-2]["t"], trigger="prior-day high")])))
    assert pl["trigger"]["source"] == "trigger level" and pl["trigger"]["price"] == 101.5
    assert ok(PL.build(payload(bars, tone="down")))["status"] == "no trigger"    # no day high in a downtrend


def test_a_recent_setup_comes_before_the_trigger_level_and_an_old_one_does_not():
    bars = flat_bars(last=UNDER)
    lvl = level("resistance", 101.5, bars[-2]["t"], trigger="prior-day high")
    pl = ok(PL.build(payload(bars, sr=[lvl], pattern=[setup(bars, len(bars) - 2, "Inside day", 101.0, 99.2)])))
    assert pl["trigger"]["source"] == "setup" and pl["trigger"]["label"] == "Inside day high"
    assert pl["fails_below"]["price"] == 99.2
    old = ok(PL.build(payload(bars, sr=[lvl], pattern=[setup(bars, len(bars) - 10, "Inside day", 101.0, 99.2)])))
    assert old["trigger"]["source"] == "trigger level"


def test_the_candle_confirm_is_the_last_resort_and_only_for_a_bull_candle():
    bars = flat_bars(last=UNDER)
    cm = K.mark("candle", "marker", "bull", "Hammer", anchors=(bars[-1]["t"],), d0=bars[-1]["t"], at="low")
    now = {"text": "Hammer: a turn.", "id": cm["id"], "confirm": 101.2, "cancel": 98.9}
    pl = ok(PL.build(payload(bars, candle=[cm], candle_now=now)))
    assert pl["trigger"]["source"] == "candle" and pl["trigger"]["price"] == 101.2 and pl["fails_below"]["price"] == 98.9
    assert stop(pl, "tight")["price"] == 98.5                            # the candle day's low
    bear = dict(cm, role="bear")
    assert PL.build(payload(bars, candle=[bear], candle_now=now))["status"] == "no trigger"


def test_a_fired_pivot_in_the_buy_zone_uses_the_breakout_days_low():
    bars = flat_bars(close=103.0)
    bars[-3]["l"] = 101.0
    p = payload(bars, pattern=[base(bars, 40, 110, 102.0, 95.0, state="buy zone", breakout_d=bars[-3]["t"]),
                               pivot(bars, 60, 102.0, state="buy zone")])
    pl = ok(PL.build(p))
    assert pl["trigger"]["state"] == "fired" and stop(pl, "tight")["price"] == 101.0
    assert stop(pl, "tight")["why"] == "the breakout day's low"


# ------------------------------------------------------------------------------------------------------------- stops

def test_a_tight_stop_over_one_atr_is_flagged_and_one_under_is_not():
    wide = flat_bars(last={"l": 96.0})                                  # 6 under a 102 trigger, ATR ~2
    pl = ok(PL.build(payload(wide, pattern=[base(wide, 60, 118, 102.0, 95.0), pivot(wide, 100, 102.0)])))
    assert stop(pl, "tight")["over_atr"] is True and stop(pl, "tight")["atr"] > 1
    narrow = flat_bars(last={"l": 101.0, "c": 101.5, "h": 101.8})
    pl = ok(PL.build(payload(narrow, pattern=[base(narrow, 60, 118, 102.0, 95.0), pivot(narrow, 100, 102.0)])))
    assert stop(pl, "tight")["over_atr"] is False


def test_structure_prefers_the_handle_then_a_named_structural_support_and_refuses_one_past_fifteen_percent():
    bars = flat_bars()
    handle = {"start": bars[110]["t"], "end": bars[118]["t"], "high": 102.0, "low": 98.0}
    pl = ok(PL.build(payload(bars, pattern=[base(bars, 60, 118, 102.0, 90.0, handle=handle), pivot(bars, 100, 102.0)])))
    assert stop(pl, "structure")["price"] == 98.0 and stop(pl, "structure")["why"] == "the handle low"
    lvl = [level("support", 97.0, bars[30]["t"]), level("support", 96.0, bars[20]["t"], structural="holding")]
    pl = ok(PL.build(payload(bars, sr=lvl + [level("resistance", 101.5, bars[-2]["t"], trigger="prior-day high")])))
    assert stop(pl, "structure")["price"] == 96.0 and "holding" in stop(pl, "structure")["why"]
    run = flat_bars(n=60, close=60.0)
    for k in range(40, 60):                                              # a 20-day run 60 -> 100: the 20 EMA lags far below
        c = 60.0 + 2.0 * (k - 39)
        run[k].update(o=c - 1, h=c + 1, l=c - 1.5, c=c)
    far = [level("support", 100.0 * (1 - PL.STRUCT_REACH) - 5, run[20]["t"], structural="holding")]
    e20 = C.ema([b["c"] for b in run], 20)[-1]
    assert e20 < 101 * (1 - PL.STRUCT_REACH)
    # r15 H3: this straight run is 2+ ATR over its 10 EMA, so the plan itself withholds the trigger; the structure rule
    # is read directly at the day-high trigger it would have had
    assert PL.find_structure(payload(run, sr=far), 101.0, 98.5, 100.0, e20) is None
    assert PL.build(payload(run, sr=far))["status"] == "no trigger"


def test_the_20_ema_is_the_structure_stop_when_it_sits_under_the_tight_stop():
    bars = flat_bars(n=120)
    for k in range(80, 120):                                             # a slow climb: the 20 EMA trails under the price
        c = 100.0 + 0.25 * (k - 79)
        bars[k].update(o=c - 0.2, h=c + 0.3, l=c - 0.3, c=c)
    pl = ok(PL.build(payload(bars)))
    e20 = C.ema([b["c"] for b in bars], 20)[-1]
    assert e20 < stop(pl, "tight")["price"]
    assert stop(pl, "structure")["price"] == round(e20, 2) and stop(pl, "structure")["why"] == "the 20 EMA"


def test_size_is_risk_over_stop_distance_capped_and_the_risk_never_passes_two_percent():
    assert PL.position_pct(1.0, 8.0) == 12.5
    assert PL.position_pct(1.0, 2.0) == PL.MAX_POSITION_PCT               # 50% wanted, the cap holds
    assert PL.position_pct(5.0, 8.0) == 25.0 and PL.position_pct(2.0, 8.0) == 25.0   # 5% risk is read as 2%
    bars = flat_bars(last={"l": 98.0, "c": 99.9})
    pl = ok(PL.build(payload(bars, pattern=[base(bars, 60, 118, 102.0, 90.0), pivot(bars, 100, 102.0)]), risk_pct=9))
    assert pl["risk_pct"] == 2.0
    t = stop(pl, "tight")
    assert t["pct"] == round(100 * 4 / 102, 2) and t["position_pct"] == round(min(25.0, 200 / t["pct"]), 1)


# ----------------------------------------------------------------------------------------------------------- anatomy

def test_anatomy_counts_the_base_flags_late_stage_and_measures_the_advance_into_it():
    bars = flat_bars(n=200)
    for k in range(40, 120):                                             # a run from 60 up to 100 before the base
        bars[k].update(l=60.0 + 0.5 * (k - 40) - 1, h=60.0 + 0.5 * (k - 40) + 1, c=60.0 + 0.5 * (k - 40))
    late = PL.anatomy(payload(bars, pattern=[base(bars, 120, 190, 102.0, 85.0, base_count=3)]), bars)
    assert late["late_stage"] is True and late["base_count"] == 3 and late["contractions"] == [20, 10, 5]
    assert late["advance_pct"] > 50 and late["depth_vs_advance"] == round(late["depth_pct"] / late["advance_pct"], 2)
    early = PL.anatomy(payload(bars, pattern=[base(bars, 120, 190, 102.0, 85.0, base_count=1)]), bars)
    assert early["late_stage"] is False
    assert PL.anatomy(payload(bars), bars) is None


# ---------------------------------------------------------------------------------------------------------- contract

def test_validate_plan_allows_stop_and_size_words_and_refuses_odds_ep_and_an_invented_trigger():
    bars = flat_bars(last={"l": 99.0})
    pl = ok(PL.build(payload(bars, pattern=[base(bars, 60, 118, 102.0, 95.0), pivot(bars, 100, 102.0)])))
    assert any("stop" in s["why"] or "low" in s["why"] for s in pl["stops"])
    bad = dict(pl, note="a 62% win rate")
    assert any("odds" in x for x in K.validate_plan(bad))
    assert K.validate_plan(dict(pl, note="the EP pivot"))
    assert K.validate_plan(dict(pl, risk_pct=3.0))
    assert K.validate_plan(dict(pl, status="no trigger"))                  # stops without a trigger = invented
    over = dict(pl, stops=[dict(pl["stops"][0], price=200.0)])
    assert any("over the trigger" in x for x in K.validate_plan(over))


# ------------------------------------------------------------------------------------------------------- composition

@pytest.fixture
def no_areas(monkeypatch):
    monkeypatch.setattr(compose, "_MODULES", {a: None for a in C.AREAS})


def _install(**finds):
    for area, f in finds.items():
        m = types.ModuleType(area)
        m.find = (lambda f: lambda S, ctx, prev=None: f(S, ctx))(f)
        compose._MODULES[area] = m


def test_compose_ships_the_plan_and_the_payload_stays_valid(no_areas):
    bars = flat_bars()
    _install(sr=lambda S, ctx: [level("resistance", 101.5, S.t(ctx.k - 1), trigger="prior-day high"),
                                level("support", 97.0, S.t(ctx.k - 30), structural="holding")])
    p = compose.analyze("TEST", bars=bars)
    assert K.validate(p) == [] and p["validated"] is True
    # r16 N11: the prior-day high (101.5) sits within 0.25 ATR over the day high (101): the same call, the stable one
    assert p["plan"]["trigger"]["source"] == "trigger level" and stop(p["plan"], "structure")["price"] == 97.0


def test_a_plan_bug_never_takes_the_chart_down(no_areas, monkeypatch):
    def boom(_):
        raise RuntimeError("plan bug")
    monkeypatch.setattr(PL, "build", boom)
    p = compose.analyze("TEST", bars=flat_bars(), debug=True)
    assert "plan" not in p and p["validated"] is True
    assert any("plan" in e for e in p["debug"]["errors"])


def test_an_invalid_plan_is_dropped_not_shipped(no_areas, monkeypatch):
    real = PL.build
    monkeypatch.setattr(PL, "build", lambda pay: dict(real(pay), note="odds are good"))
    p = compose.analyze("TEST", bars=flat_bars(), debug=True)
    assert "plan" not in p and K.validate(p) == []
