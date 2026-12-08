"""Chart IQ v6 composer (U7): the cross-area rules C1-C5, the caps (C8) and the read line (C12), on SYNTHETIC bars and
hand-built marks (no bars.db, no real market data; the repo is public).

Each rule is tested from both sides: the case the plan names fires, and the neighbouring case it must leave alone (so a
rule that fires on everything, or on nothing, cannot go green). The real-chart cases the plan cites (AAPL R 360.16 into
the pivot, NVDA's R 159.98-164.27 over the 11/24 gap, CRWD's 17 marks) are reproduced here as shapes, not as prices.
"""
import datetime as dt
import types

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K


# ------------------------------------------------------------------------------------------------------------ fixtures

def path(*legs, start=50.0, vol=1_000_000, band=0.006, d0=dt.date(2025, 1, 2)):
    """legs: (sessions, target_close). Linear closes, open = prior close, high/low = close +/- band. Weekdays only."""
    closes = [start]
    for n, tgt in legs:
        c0 = closes[-1]
        closes += [c0 + (tgt - c0) * (i + 1) / n for i in range(n)]
    bars, day = [], d0
    for k, c in enumerate(closes):
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        o = closes[k - 1] if k else c
        bars.append({"t": day.isoformat(), "o": o, "h": max(o, c) * (1 + band), "l": min(o, c) * (1 - band), "c": c,
                     "v": vol})
        day += dt.timedelta(days=1)
    return bars


def zig(n=300, start=50.0, amp=4.0, period=20, drift=0.02):
    legs, up, c = [], True, start
    for _ in range(n // (period // 2)):
        c = c + drift * (period // 2) + (amp if up else -amp)
        legs.append((period // 2, c))
        up = not up
    return path(*legs, start=start)


BARS = zig()


@pytest.fixture(autouse=True)
def _no_area_modules(monkeypatch):
    """Every test starts with no real area modules; each injects the marks it needs."""
    monkeypatch.setattr(compose, "_MODULES", {a: None for a in C.AREAS})


def areas(**finds):
    """Install fake area modules: areas(sr=lambda S, ctx: [...], ...)."""
    for area, f in finds.items():
        m = types.ModuleType(area)
        m.find = (lambda f: lambda S, ctx, prev=None: f(S, ctx))(f)
        compose._MODULES[area] = m


def run(bars=BARS, **kw):
    p = compose.analyze("TEST", bars=bars, debug=True, **kw)
    assert K.validate(p) == [] and p["validated"] is True, K.validate(p)
    return p


def ids(p, area=None):
    return [m["id"] for a in ([area] if area else C.AREAS) for m in p["areas"][a]]


def by_id(p, mid):
    return next(m for a in C.AREAS for m in p["areas"][a] if m["id"] == mid)


# mark builders (contract.mark, the same builder the areas use)

def sr(role, lo, hi=None, d0=None, priority=80, text="Held 3 times."):
    if hi is None:
        return K.mark("sr", "level", role, C.sr_label(role, lo), anchors=(float(lo),), price=lo, d0=d0,
                      priority=priority, hover_text=text)
    return K.mark("sr", "band", role, C.sr_label(role, lo, hi), anchors=(float(lo),), lo=lo, hi=hi, price=(lo + hi) / 2,
                  d0=d0, d_fill=d0, priority=priority, hover_text=text)


def box(S, k0, k1, top, bot, name="Flat base", state="forming", priority=90):
    lab = C.pattern_label(name, k1 - k0)
    return K.mark("pattern", "box", "bull", lab, anchors=(name.lower().replace(" ", "_"), S.t(k0)), priority=priority,
                  status="forming", pts=[(S.t(k0), top), (S.t(k1), top)], pts2=[(S.t(k0), bot), (S.t(k1), bot)],
                  d0=S.t(k0), d1=S.t(k1), hover_text="A base.",
                  detail={"name": name, "state": state, "start": S.t(k0), "end": S.t(k1), "breakout_d": None})


def pivot(S, k, p, priority=85):
    return K.mark("pattern", "pivot", "pivot", C.pivot_label(p), anchors=("pivot", S.t(k)), price=p, d0=S.t(k), d1=None,
                  priority=priority, hover_text="Pivot from %s." % C.md(S.t(k)))


def marker(area, S, k, label, role="bull", at="low", priority=60, yields=None, anchors=None):
    return K.mark(area, "marker", role, label, anchors=anchors or (S.t(k),), d0=S.t(k), at=at, priority=priority,
                  yields_to=yields, status="confirmed", hover_title=label)


def line(S, k0, p0, k1, p1, role="support", label="Support line", anchor="a", priority=70):
    return K.mark("trend", "line", role, label, anchors=(anchor,), pts=[(S.t(k0), p0), (S.t(k1), p1)], priority=priority,
                  detail={"scale": "linear"})


def channel(S, k0, p0, k1, p1, off, up=True, priority=72, anchor="ch"):
    """Base rail (support for a rising channel) from k0 to k1; the opposite rail `off` away."""
    return K.mark("trend", "channel", "neutral", "Rising channel" if up else "Falling channel", anchors=(anchor,),
                  pts=[(S.t(k0), p0), (S.t(k1), p1)], pts2=[(S.t(k0), p0 + off), (S.t(k1), p1 + off)],
                  priority=priority, detail={"scale": "linear", "base": "support" if up else "resistance",
                                             "trend": "up" if up else "down"})


def gap(S, k, lo, hi, role="support", word="Gap", priority=70, show_label=True, shared_with=None, label=None):
    det = {"fill_target": lo if role == "support" else hi, "show_label": show_label}
    if shared_with:
        det["label_shared_with"] = shared_with
    return K.mark("gap", "band", role, label or C.gap_label(word, S.t(k)), anchors=(S.t(k),), lo=lo, hi=hi, d0=S.t(k),
                  priority=priority, status="active", hover_title="%s %s" % (word, C.md(S.t(k))),
                  hover_text="Opened +3.0% on 2.0x volume.", detail=det)


# ---------------------------------------------------------------------------------------------------------------- C1

def test_c1_an_sr_level_at_the_pivot_is_absorbed_and_its_slot_is_not_backfilled():
    """AAPL's R 360.16 under Pivot 360.83: one gold line, one tag; the S/R evidence moves to the pivot's hover."""
    def sr_find(S, ctx):
        a, c = ctx.atr, ctx.close
        P = c + 5 * a
        return [sr("resistance", P - 0.3 * a, d0=S.t(ctx.k - 40), text="Tested 3 times since Sep 28."),
                sr("support", c - 2 * a, d0=S.t(ctx.k - 60)), sr("support", c - 6 * a, d0=S.t(ctx.k - 90), priority=60),
                sr("resistance", P + 4 * a, d0=S.t(ctx.k - 120), priority=60)]

    def pat_find(S, ctx):
        P = ctx.close + 5 * ctx.atr
        return [box(S, ctx.k - 40, ctx.k, P, ctx.close - 3 * ctx.atr), pivot(S, ctx.k - 20, P)]

    areas(sr=sr_find, pattern=pat_find)
    p = run()
    assert len(p["areas"]["sr"]) == 3                                          # 4 drawn, 1 absorbed, none backfilled
    pv = next(m for m in p["areas"]["pattern"] if m["type"] == "pivot")
    gone = pv["detail"]["absorbed"][0]
    assert gone["id"] not in ids(p) and gone["role"] == "resistance"
    assert "Resistance" in pv["hover"]["text"] and "Tested 3 times" in pv["hover"]["text"]
    assert any(r.startswith("C1 ") for r in p["debug"]["rules"])


def test_c1_keeps_a_zone_whose_near_edge_is_far_even_when_its_far_edge_is_the_pivot():
    """CRWD keeps R 274.34-286.99 AND Pivot 286.99: the near edge (274.34) is the one measured."""
    def sr_find(S, ctx):
        P = ctx.close + 6 * ctx.atr
        return [sr("resistance", P - 3 * ctx.atr, P, d0=S.t(ctx.k - 50))]

    areas(sr=sr_find, pattern=lambda S, ctx: [pivot(S, ctx.k - 30, ctx.close + 6 * ctx.atr)])
    p = run()
    assert len(p["areas"]["sr"]) == 1 and "absorbed" not in p["areas"]["pattern"][0]["detail"]


def test_c1_a_support_zone_is_measured_at_its_top_edge():
    """TSLA's S 404.40-410.85 is absorbed into Pivot 404.40 only through its near (top) edge rule, within 0.5 ATR."""
    def sr_find(S, ctx):
        P = ctx.close - 2 * ctx.atr
        return [sr("support", P - 2 * ctx.atr, P + 0.4 * ctx.atr, d0=S.t(ctx.k - 50)),     # top 0.4 ATR over the pivot
                sr("support", P - 5 * ctx.atr, P - 0.2 * ctx.atr, d0=S.t(ctx.k - 80))]     # top 0.2 ATR under it
    areas(sr=sr_find, pattern=lambda S, ctx: [pivot(S, ctx.k - 30, ctx.close - 2 * ctx.atr)])
    p = run()
    assert p["areas"]["sr"] == []                      # both tops within 0.5 ATR of the pivot: both absorbed

    def sr_far(S, ctx):
        P = ctx.close - 2 * ctx.atr
        return [sr("support", P - 2 * ctx.atr, P - 0.6 * ctx.atr, d0=S.t(ctx.k - 50))]
    areas(sr=sr_far)
    assert len(run()["areas"]["sr"]) == 1


# ---------------------------------------------------------------------------------------------------------------- C2

def test_c2a_a_trend_mark_inside_a_named_pattern_is_dropped_and_one_outside_stays():
    def pat(S, ctx):
        return [box(S, ctx.k - 40, ctx.k, ctx.close + 3, ctx.close - 3, name="Flag"), pivot(S, ctx.k - 10, ctx.close + 3)]

    def tr(S, ctx):
        k = ctx.k
        return [line(S, k - 30, ctx.close, k - 5, ctx.close + 1, anchor="inside"),
                line(S, k - 120, ctx.close - 10, k - 60, ctx.close - 5, anchor="before")]

    areas(pattern=pat, trend=tr)
    p = run()
    assert ids(p, "trend") == ["trend:before"]

    def base(S, ctx):     # an unnamed Base owns nothing: the line inside it stays
        return [box(S, ctx.k - 40, ctx.k, ctx.close + 3, ctx.close - 3, name="Base")]
    areas(pattern=base)
    assert "trend:inside" in ids(run(), "trend")


def test_c2b_a_channel_running_into_a_named_pattern_is_reduced_to_its_trend_rail():
    """AAPL: the rising channel crossing the flat base becomes 'Uptrend line', drawn on the lower (support) rail."""
    def pat(S, ctx):
        return [box(S, ctx.k - 40, ctx.k, ctx.close + 3, ctx.close - 3), pivot(S, ctx.k - 20, ctx.close + 3)]

    def tr(S, ctx):
        return [channel(S, ctx.k - 120, ctx.close - 20, ctx.k - 45, ctx.close - 6, off=8, up=True)]

    areas(pattern=pat, trend=tr)
    p = run()
    m = p["areas"]["trend"][0]
    assert m["id"] == "trend:ch" and m["type"] == "line" and m["label"] == "Uptrend line" and m["role"] == "support"
    assert "pts2" not in m and [q["p"] for q in m["pts"]] == [C.rp(p["bars"][-1]["c"] - 20), C.rp(p["bars"][-1]["c"] - 6)]
    assert m["detail"]["reduced_from"] == "Rising channel"

    def falling(S, ctx):     # a falling channel keeps its UPPER (resistance) rail
        return [channel(S, ctx.k - 120, ctx.close + 20, ctx.k - 45, ctx.close + 6, off=-8, up=False)]
    areas(trend=falling)
    m = run()["areas"]["trend"][0]
    assert m["label"] == "Downtrend line" and m["role"] == "resistance" and m["pts"][0]["p"] == C.rp(BARS[-1]["c"] + 20)


def test_c2c_an_unnamed_base_box_yields_to_a_channel_covering_it_and_comes_back_without_it():
    """CRWD: the falling channel draws the structure; the Base box hides, its label and pivot tag stay."""
    def pat(S, ctx):
        return [box(S, ctx.k - 45, ctx.k, ctx.close + 8, ctx.close - 8, name="Base"), pivot(S, ctx.k - 45, ctx.close + 8)]

    def tr(S, ctx):
        return [channel(S, ctx.k - 45, ctx.close + 6, ctx.k - 5, ctx.close - 2, off=-9, up=False)]

    areas(pattern=pat, trend=tr)
    p = run()
    b = next(m for m in p["areas"]["pattern"] if m["type"] == "box")
    assert b["yields_to"] == ["trend:ch"]
    view = {m["id"]: (t, g) for m, t, g in compose.select_view(p, C.DEFAULT_AREAS)}
    assert view[b["id"]] == (False, True)                                       # geometry hidden, label kept
    assert any(m["id"] == b["id"] for m, _, _ in compose.view_labels(p, C.DEFAULT_AREAS))
    view = {m["id"]: (t, g) for m, t, g in compose.select_view(p, ("sr", "pattern", "gap"))}
    assert view[b["id"]] == (False, False)                                      # trend off: the box is back

    def short(S, ctx):    # a channel that broke and ended early covers a small part of the base: it does not take it
        m = channel(S, ctx.k - 45, ctx.close + 6, ctx.k - 38, ctx.close + 4, off=-9, up=False)
        return [dict(m, status="broken", dash=True, ext_to=S.t(ctx.k - 33))]
    areas(trend=short)
    p = run()
    assert next(m for m in p["areas"]["pattern"] if m["type"] == "box")["yields_to"] == []


# ---------------------------------------------------------------------------------------------------------------- C3

def test_c3_the_gap_band_owns_its_day_ep_and_plain_gap_candles_yield_and_their_words_reach_the_gap():
    """APP / ANF: the EP marker and a Gap & go candle on the gap day."""
    def pat(S, ctx):
        return [box(S, ctx.k - 20, ctx.k, ctx.close + 3, ctx.close - 3, name="PEG flag"), pivot(S, ctx.k - 10, ctx.close + 3),
                marker("pattern", S, ctx.k - 25, "EP", anchors=("ep", S.t(ctx.k - 25)), priority=30)]

    areas(pattern=pat,
          candle=lambda S, ctx: [marker("candle", S, ctx.k - 25, "Gap & go", anchors=(S.t(ctx.k - 25),)),
                                 marker("candle", S, ctx.k - 60, "Hammer")],
          gap=lambda S, ctx: [gap(S, ctx.k - 25, ctx.close - 9, ctx.close - 5, word="Power gap")])
    p = run()
    g = p["areas"]["gap"][0]
    ep = next(m for m in p["areas"]["pattern"] if m["label"] == "EP")
    gg = next(m for m in p["areas"]["candle"] if m["label"] == "Gap & go")
    hammer = next(m for m in p["areas"]["candle"] if m["label"] == "Hammer")
    assert g["id"] in ep["yields_to"] and g["id"] in gg["yields_to"] and hammer["yields_to"] == []
    assert "EP" in g["hover"]["text"] and "Gap & go" in g["hover"]["text"]
    on = {m["id"]: (t, gh) for m, t, gh in compose.select_view(p, C.AREAS)}
    assert ep["id"] not in on                                                  # gaps on: the EP hides whole
    assert on[gg["id"]] == (True, False)                                       # the candle keeps its glyph, not its text
    off = {m["id"] for m, _, _ in compose.select_view(p, ("sr", "trend", "pattern", "candle"))}
    assert ep["id"] in off                                                     # gaps off: the EP is back


# ---------------------------------------------------------------------------------------------------------------- C4

def test_c4_a_gap_the_sr_band_covers_is_drawn_as_one_band():
    """NVDA: R 159.98-164.27 over the 11/24 gap 159.98-165.05 is one band; the gap keeps its label."""
    def sr_find(S, ctx):
        c, a = ctx.close, ctx.atr
        return [sr("resistance", c + 3 * a, c + 4 * a, d0=S.t(ctx.k - 30))]

    areas(sr=sr_find, gap=lambda S, ctx: [gap(S, ctx.k - 8, ctx.close + 3 * ctx.atr, ctx.close + 4.2 * ctx.atr, role="resistance")])
    p = run()
    g = p["areas"]["gap"][0]
    assert g["yields_to"] == [p["areas"]["sr"][0]["id"]]
    assert {m["id"]: gh for m, _, gh in compose.select_view(p)}[g["id"]] is True
    assert any(m["id"] == g["id"] for m, _, _ in compose.view_labels(p))       # the label stays


def test_c4_leaves_a_big_gap_a_small_band_only_touches_and_a_level_inside_a_gap():
    """ANF: a 16-point power gap with a 4-point S/R band over its top stays drawn; so does a gap with a level in it."""
    def sr_find(S, ctx):
        c, a = ctx.close, ctx.atr
        return [sr("support", c - 3 * a, c - 2 * a, d0=S.t(ctx.k - 30)), sr("support", c - 8 * a, d0=S.t(ctx.k - 70))]

    areas(sr=sr_find, gap=lambda S, ctx: [gap(S, ctx.k - 20, ctx.close - 8 * ctx.atr, ctx.close - 2.2 * ctx.atr, word="Power gap")])
    p = run()
    assert p["areas"]["gap"][0]["yields_to"] == []


# ---------------------------------------------------------------------------------------------------------------- C5

def test_c5_one_turn_one_label_and_one_label_per_bar():
    """CRWD _all: a Shakeout candle 2 bars before a Reversal ext. on the same side gives the text to the cycle; a Base
    n' break on the gap bar loses its label; no bar carries two labels."""
    def cyc(S, ctx):
        k = ctx.k
        return [marker("cycle", S, k - 30, "Reversal ext.", anchors=(S.t(k - 30), "rev")),
                marker("cycle", S, k - 12, "Base n' break", anchors=(S.t(k - 12), "bnb")),
                marker("cycle", S, k - 60, "Wedge drop", role="bear", at="high", anchors=(S.t(k - 60), "wd"))]

    def can(S, ctx):
        k = ctx.k
        return [marker("candle", S, k - 32, "Shakeout"),                       # same side, 2 bars: one turn
                marker("candle", S, k - 60, "Shooting star", role="bear", at="high"),   # same bar as the Wedge drop
                marker("candle", S, k - 80, "Hammer")]                         # alone: keeps its text

    areas(cycle=cyc, candle=can, gap=lambda S, ctx: [gap(S, ctx.k - 12, ctx.close - 9, ctx.close - 6)])
    p = run()
    cyc_ids = {m["label"]: m["id"] for m in p["areas"]["cycle"]}
    can_m = {m["label"]: m for m in p["areas"]["candle"]}
    assert cyc_ids["Reversal ext."] in can_m["Shakeout"]["yields_to"]
    assert cyc_ids["Wedge drop"] in can_m["Shooting star"]["yields_to"]
    assert can_m["Hammer"]["yields_to"] == []
    bnb = next(m for m in p["areas"]["cycle"] if m["label"] == "Base n' break")
    assert p["areas"]["gap"][0]["id"] in bnb["yields_to"]
    labels = compose.view_labels(p, C.AREAS)
    days = [d for _, d, zone in labels if zone != "gutter"]
    assert len(days) == len(set(days))                                         # one label per bar
    written = {m["label"] for m, _, _ in labels}
    assert "Hammer" in written and "Shakeout" not in written and "Base n' break" not in written


# ---------------------------------------------------------------------------------------------------------------- C8

def _crowd(S, ctx):
    """CRWD-like: 18 marks before the cap, every area at its own budget."""
    k, c, a = ctx.k, ctx.close, ctx.atr
    return {
        "sr": lambda: [sr("support", c - 2 * a, d0=S.t(k - 40)), sr("support", c - 9 * a, c - 8 * a, d0=S.t(k - 90)),
                       sr("resistance", c + 3 * a, c + 4 * a, d0=S.t(k - 60))],
        "trend": lambda: [channel(S, k - 150, c - 30, k - 100, c - 20, off=12, up=True)],
        "pattern": lambda: [box(S, k - 45, k, c + 6 * a, c - 5 * a, name="Base"), pivot(S, k - 45, c + 6 * a),
                            marker("pattern", S, k, "Inside day", anchors=("setup", S.t(k)))],
        "candle": lambda: [marker("candle", S, k - d, lab) for d, lab in ((150, "Hammer"), (100, "Doji"), (70, "Engulfing"))]
                          + [K.mark("candle", "marker", "bull", "Hammer", anchors=(S.t(k),), d0=S.t(k), at="low",
                                    status="pending", priority=80, detail={"now": True})],
        "cycle": lambda: [marker("cycle", S, k - d, lab, anchors=(S.t(k - d), lab))
                          for d, lab in ((140, "Wedge pop"), (120, "EMA crossback"), (95, "Wedge drop"),
                                         (55, "Reversal ext."), (35, "Wedge pop"), (17, "EMA crossback"))],
        "gap": lambda: [gap(S, k - 25, c - 15 * a, c - 13 * a)],
    }


def test_c8_the_global_cap_holds_with_all_six_on_and_protects_the_pattern_and_nearest_levels():
    areas(**{a: (lambda a: lambda S, ctx: _crowd(S, ctx)[a]())(a) for a in C.AREAS})
    p = run()
    assert sum(len(p["areas"][a]) for a in C.AREAS) >= 17                       # every area within its own cap
    for a in C.AREAS:
        assert len(p["areas"][a]) <= C.BUDGET["desktop"][a]
    view = [m for m, _, _ in compose.select_view(p, C.AREAS)]
    assert len(view) == C.BUDGET["desktop"]["global"]
    got = {m["id"] for m in view}
    assert {m["id"] for m in p["areas"]["pattern"] if m["type"] != "marker"} <= got     # the pattern is never dropped
    near = {min((m for m in p["areas"]["sr"] if m["role"] == r), key=lambda m: abs(compose.near_price(m) - p["bars"][-1]["c"]))["id"]
            for r in ("support", "resistance")}
    assert near <= got
    cand = [m for m in view if m["area"] == "candle"]
    assert [m["label"] for m in cand] == ["Hammer"] and cand[0]["status"] == "pending"  # history went first, the now candle stays
    old_cycle = min(p["areas"]["cycle"], key=lambda m: m["d0"])
    assert old_cycle["id"] not in got                                                   # then the oldest cycle marks
    default = [m for m, _, _ in compose.select_view(p, C.DEFAULT_AREAS)]
    assert len(default) == sum(len(p["areas"][a]) for a in C.DEFAULT_AREAS) <= 12       # the default view needs no cut
    phone = [m for m, _, _ in compose.select_view(p, C.AREAS, phone=True)]
    assert len(phone) <= C.BUDGET["phone"]["global"]


def test_per_area_cap_keeps_the_highest_priority_and_trend_two_lines_or_one_channel():
    ms = [{"id": "x%d" % i, "type": "level", "priority": p} for i, p in enumerate((10, 90, 50, 70, 30))]
    assert [m["id"] for m in compose.cap_area("sr", ms, 3)] == ["x1", "x2", "x3"]
    ch = {"id": "c", "type": "channel", "priority": 60}
    l1, l2 = {"id": "a", "type": "line", "priority": 90}, {"id": "b", "type": "line", "priority": 50}
    assert [m["id"] for m in compose.cap_area("trend", [ch, l1, l2], 2)] == ["a", "b"]
    assert [m["id"] for m in compose.cap_area("trend", [dict(ch, priority=95), l1, l2], 2)] == ["c"]


# --------------------------------------------------------------------------------------------------------- read line

def test_read_line_three_slots_from_the_one_regime_the_pattern_and_the_nearest_sr():
    def pat(S, ctx):
        return [box(S, ctx.k - 40, ctx.k, ctx.close + 3, ctx.close - 3), pivot(S, ctx.k - 20, ctx.close + 3)]

    def sr_find(S, ctx):
        return [sr("support", ctx.close - 3, ctx.close - 1, d0=S.t(ctx.k - 50)), sr("resistance", ctx.close + 9, d0=S.t(ctx.k - 80))]

    areas(pattern=pat, sr=sr_find)
    p = run()
    c = p["bars"][-1]["c"]
    parts = p["read_line"].split(" · ")
    assert parts[0] == p["trend_state"]["label"] == C.regime(C.build(p["bars"]))["label"]
    assert parts[1] == "flat base forming, pivot %s" % C.px(c + 3)
    assert parts[2] == "support %s" % C.px(c - 1)                              # the near (top) edge of the zone
    assert len(p["read_line"]) <= K.READ_LINE_MAX


def test_read_line_falls_back_to_the_cycle_phase_and_says_at_inside_a_zone():
    areas(cycle=lambda S, ctx: {"marks": [], "now": {"phase": "Testing the EMAs", "line": "x", "tone": "neutral"}},
          sr=lambda S, ctx: [sr("resistance", ctx.close - 0.5, ctx.close + 0.5, d0=S.t(ctx.k - 50))])
    p = run()
    parts = p["read_line"].split(" · ")
    assert parts[1] == "testing the EMAs" and parts[2].startswith("at resistance ")


def test_read_line_drops_the_last_slot_rather_than_cut_a_word():
    areas(cycle=lambda S, ctx: {"marks": [], "now": {"phase": "W" * 70, "line": "x", "tone": "neutral"}},
          sr=lambda S, ctx: [sr("support", ctx.close - 2, d0=S.t(ctx.k - 50))])
    p = run()
    assert len(p["read_line"]) <= K.READ_LINE_MAX and "support" not in p["read_line"]


# ------------------------------------------------------------------------------------------------ the payload as a whole

def test_no_two_areas_draw_the_same_price_without_a_rule_linking_them():
    """BUILD-PLAN U7: horizontal marks of different areas at one price are absorbed (C1) or linked by yields_to (C4).
    Same price = two lines within 0.25 ATR, or a gap that an S/R band covers for 60% or more of its height."""
    def sr_find(S, ctx):
        c, a = ctx.close, ctx.atr
        return [sr("resistance", c + 5 * a - 0.1 * a, d0=S.t(ctx.k - 40)), sr("support", c - 3 * a, c - 2 * a, d0=S.t(ctx.k - 30))]

    areas(sr=sr_find,
          pattern=lambda S, ctx: [pivot(S, ctx.k - 20, ctx.close + 5 * ctx.atr)],
          gap=lambda S, ctx: [gap(S, ctx.k - 10, ctx.close - 3 * ctx.atr, ctx.close - 2.1 * ctx.atr)])
    p = run()
    atr = p["debug"]["atr"]
    hz = [m for a in C.AREAS for m in p["areas"][a] if compose.interval(m)]
    for i, a in enumerate(hz):
        for b in hz[i + 1:]:
            if a["area"] == b["area"]:
                continue
            (alo, ahi), (blo, bhi) = compose.interval(a), compose.interval(b)
            same_line = alo == ahi and blo == bhi and abs(alo - blo) <= 0.25 * atr
            g, s = (a, b) if a["area"] == "gap" else (b, a) if b["area"] == "gap" else (None, None)
            covered = g is not None and (min(compose.interval(s)[1], g["hi"]) - max(compose.interval(s)[0], g["lo"])
                                         >= 0.6 * (g["hi"] - g["lo"]))
            if same_line or covered:
                assert b["id"] in a["yields_to"] or a["id"] in b["yields_to"], (a["id"], b["id"])
    assert p["areas"]["gap"][0]["yields_to"]                                    # the fixture did exercise C4


def test_a_box_drawn_as_two_rails_becomes_the_contracts_corner_list():
    areas(pattern=lambda S, ctx: [box(S, ctx.k - 40, ctx.k, 60.0, 50.0)])
    m = run()["areas"]["pattern"][0]
    assert "pts2" not in m and [q["p"] for q in m["pts"]] == [50.0, 60.0, 60.0, 50.0]
    assert [q["d"] for q in m["pts"]] == sorted(q["d"] for q in m["pts"])


def test_yields_to_a_mark_outside_the_payload_is_dropped_and_a_shared_gap_label_moves_to_the_partner():
    def gp(S, ctx):
        return [gap(S, ctx.k - 10, ctx.close - 5, ctx.close - 4, show_label=False, shared_with="gap:1999-01-04",
                    label=C.gaps_label("2024-01-04", S.t(ctx.k - 10)))]

    areas(gap=gp, candle=lambda S, ctx: [marker("candle", S, ctx.k - 40, "Doji", yields=["gap:1999-01-04"])])
    p = run()
    assert p["areas"]["candle"][0]["yields_to"] == []
    g = p["areas"]["gap"][0]
    assert g["detail"]["show_label"] is True and g["label"] == C.gap_label("Gap", g["d0"])     # its own label now


def test_a_shared_gap_label_splits_when_one_band_hides_behind_sr_and_stays_when_both_draw():
    """HOOD: 'Gaps 11/16 + 12/3' where the 12/3 band sits inside R 73.26-75.87 (C4): each gap names itself."""
    def gp(S, ctx, lo2):
        d1, d2 = S.t(ctx.k - 15), S.t(ctx.k - 5)
        lab = C.gaps_label(d1, d2)
        c, a = ctx.close, ctx.atr
        return [gap(S, ctx.k - 15, c + 4.1 * a, c + 5 * a, role="resistance", label=lab),
                gap(S, ctx.k - 5, lo2(c, a), lo2(c, a) + 0.6 * a, role="resistance", label=lab, show_label=False,
                    shared_with="gap:%s" % d1)]

    def sr_find(S, ctx):
        return [sr("resistance", ctx.close + 2 * ctx.atr, ctx.close + 4 * ctx.atr, d0=S.t(ctx.k - 40))]

    areas(sr=sr_find, gap=lambda S, ctx: gp(S, ctx, lambda c, a: c + 3 * a))        # second gap inside the R zone
    p = run()
    assert [m["label"] for m in p["areas"]["gap"]] == [C.gap_label("Gap", m["d0"]) for m in p["areas"]["gap"]]
    areas(sr=lambda S, ctx: [], gap=lambda S, ctx: gp(S, ctx, lambda c, a: c + 5.2 * a))   # no S/R: both bands draw
    p = run()
    assert len({m["label"] for m in p["areas"]["gap"]}) == 1 and p["areas"]["gap"][0]["label"].startswith("Gaps ")


def test_a_bug_in_the_cross_area_pass_never_takes_the_chart_down(monkeypatch):
    areas(sr=lambda S, ctx: [sr("support", ctx.close - 2, d0=S.t(ctx.k - 30))])

    def boom(*a, **k):
        raise RuntimeError("boom")

    monkeypatch.setattr(compose, "c4_gap_under_sr", boom)
    p = run()
    assert len(p["areas"]["sr"]) == 1 and any("compose: RuntimeError" in e for e in p["debug"]["errors"])


def test_opts_reach_every_area_as_ctx_opts():
    seen = []
    areas(gap=lambda S, ctx: seen.append(ctx.opts) or [])
    run(opts={"earnings": ["2025-03-04"]})
    assert seen == [{"earnings": ["2025-03-04"]}]
