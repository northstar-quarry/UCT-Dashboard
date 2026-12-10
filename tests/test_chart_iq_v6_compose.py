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
    """Every test starts with no real area modules; each injects the marks it needs. The r13 declutter (history markers
    to levels 4-5) is off here so each older rule is tested alone; tests/test_chart_iq_v6_r13.py tests it."""
    monkeypatch.setattr(compose, "_MODULES", {a: None for a in C.AREAS})
    monkeypatch.setattr(compose, "DECLUTTER", False)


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

def test_c2a_a_trend_mark_inside_a_named_pattern_stays_and_the_box_yields_to_it():
    """v8 trend fix round: the team draws the flag's lines inside the short pattern (dropping them cost trend 9 truth
    hits). The line stays and the box geometry yields to it; a line outside is untouched."""
    def pat(S, ctx):
        return [box(S, ctx.k - 40, ctx.k, ctx.close + 3, ctx.close - 3, name="Flag"), pivot(S, ctx.k - 10, ctx.close + 3)]

    def tr(S, ctx):
        k = ctx.k
        return [line(S, k - 30, ctx.close, k - 5, ctx.close + 1, anchor="inside"),
                line(S, k - 120, ctx.close - 10, k - 60, ctx.close - 5, anchor="before")]

    areas(pattern=pat, trend=tr)
    p = run()
    assert sorted(ids(p, "trend")) == ["trend:before", "trend:inside"]
    flag = next(m for m in p["areas"]["pattern"] if m["type"] == "box")
    assert "trend:inside" in flag["yields_to"] and "trend:before" not in flag["yields_to"]

    def base(S, ctx):     # an unnamed Base owns nothing: the line inside it stays
        return [box(S, ctx.k - 40, ctx.k, ctx.close + 3, ctx.close - 3, name="Base")]
    areas(pattern=base)
    assert "trend:inside" in ids(run(), "trend")


def test_c2a_only_a_short_pattern_owns_the_trend_marks_inside_it_and_never_a_break_or_a_primary_line():
    """v7 (judge 12/07): TSLA went blank because a line inside a 29-week cup was dropped; a long base does not own the
    lines a trader watches inside it, and a broken or primary line is never the pattern's own drawing."""
    def long_pat(S, ctx):     # a named 29-week cup-like base (~145 sessions)
        return [box(S, ctx.k - 145, ctx.k, ctx.close + 3, ctx.close - 30, name="Flat base"),
                pivot(S, ctx.k - 10, ctx.close + 3)]

    def tr(S, ctx):
        k = ctx.k
        return [line(S, k - 30, ctx.close, k - 5, ctx.close + 1, anchor="inside")]

    areas(pattern=long_pat, trend=tr)
    assert ids(run(), "trend") == ["trend:inside"]

    def short_pat(S, ctx):
        return [box(S, ctx.k - 40, ctx.k, ctx.close + 3, ctx.close - 3, name="Flag"), pivot(S, ctx.k - 10, ctx.close + 3)]

    def tr2(S, ctx):
        k = ctx.k
        # v11: 5 points (over 4 ATR) off the "inside" line, or C14a would call the two one line at the right edge
        broken = line(S, k - 30, ctx.close + 5, k - 5, ctx.close + 6, anchor="broken")
        broken.update(status="broken", dash=True, ext_to=S.t(k - 2))
        primary = line(S, k - 30, ctx.close - 2, k - 6, ctx.close - 1, anchor="primary")
        primary["detail"] = dict(primary["detail"], tier="primary")
        return [line(S, k - 30, ctx.close, k - 5, ctx.close + 1, anchor="inside"), broken, primary]

    areas(pattern=short_pat, trend=tr2)
    p = run()
    got = ids(p, "trend")
    assert "trend:inside" in got                         # v8: a plain line inside a short pattern stays ...
    assert "trend:inside" in next(m for m in p["areas"]["pattern"] if m["type"] == "box")["yields_to"]   # ... box yields
    assert "trend:broken" in got and "trend:primary" in got


def test_c2b_a_primary_channel_keeps_both_rails():
    """AAPL 12/04: the primary rising channel was drawn as one rail labelled 'Uptrend line'."""
    def pat(S, ctx):
        return [box(S, ctx.k - 40, ctx.k, ctx.close + 3, ctx.close - 3), pivot(S, ctx.k - 20, ctx.close + 3)]

    def tr(S, ctx):
        ch = channel(S, ctx.k - 120, ctx.close - 20, ctx.k - 45, ctx.close - 6, off=8, up=True)
        ch["detail"] = dict(ch["detail"], tier="primary")
        return [ch]

    areas(pattern=pat, trend=tr)
    m = run()["areas"]["trend"][0]
    assert m["type"] == "channel" and m["label"] == "Rising channel" and m.get("pts2")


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

def test_c3_the_gap_band_owns_its_day_catalysts_and_plain_gap_candles_yield_and_candle_words_reach_the_gap():
    """APP / ANF (v7): a PEG marker on a gap that prints PEG, and a Gap & go candle on the gap day."""
    def pat(S, ctx):
        return [box(S, ctx.k - 20, ctx.k, ctx.close + 3, ctx.close - 3, name="PEG flag"), pivot(S, ctx.k - 10, ctx.close + 3),
                marker("pattern", S, ctx.k - 25, "PEG", anchors=("peg", S.t(ctx.k - 25)), priority=30,
                       yields=["gap:%s" % S.t(ctx.k - 25)])]

    def gp(S, ctx):
        g = gap(S, ctx.k - 25, ctx.close - 9, ctx.close - 5, word="PEG")
        g["detail"].update(tag_text="PEG", show_label=True)
        return [g]

    areas(pattern=pat,
          candle=lambda S, ctx: [marker("candle", S, ctx.k - 25, "Gap & go", anchors=(S.t(ctx.k - 25),)),
                                 marker("candle", S, ctx.k - 60, "Hammer")],
          gap=gp)
    p = run()
    g = p["areas"]["gap"][0]
    peg = next(m for m in p["areas"]["pattern"] if m["label"] == "PEG")
    gg = next(m for m in p["areas"]["candle"] if m["label"] == "Gap & go")
    hammer = next(m for m in p["areas"]["candle"] if m["label"] == "Hammer")
    assert g["id"] in peg["yields_to"] and g["id"] in gg["yields_to"] and hammer["yields_to"] == []
    assert "Gap & go" in g["hover"]["text"]
    on = {m["id"]: (t, gh) for m, t, gh in compose.select_view(p, C.AREAS)}
    assert peg["id"] not in on                                                 # gaps on: the gap prints PEG, the marker hides
    assert on[gg["id"]] == (True, False)                                       # the candle keeps its glyph, not its text
    off = {m["id"] for m, _, _ in compose.select_view(p, ("sr", "trend", "pattern", "candle"))}
    assert peg["id"] in off                                                    # gaps off: the marker is back


def test_c3_a_catalyst_keeps_its_word_when_the_gap_does_not_print_it():
    """NKE 4/1 (v7): an inferred report date. The gap draws no word (hover only), so the pattern's ER gap down marker
    must not hide behind it: the word stays on the chart, the zone stays drawn."""
    def pat(S, ctx):
        return [marker("pattern", S, ctx.k - 25, "ER gap down", role="bear", at="high", anchors=("erd", S.t(ctx.k - 25)),
                       yields=["gap:%s" % S.t(ctx.k - 25)])]

    areas(pattern=pat, gap=lambda S, ctx: [gap(S, ctx.k - 25, ctx.close + 5, ctx.close + 9, role="resistance", show_label=False)])
    p = run()
    m = p["areas"]["pattern"][0]
    assert m["yields_to"] == []
    assert m["id"] in {x["id"] for x, _, _ in compose.select_view(p, C.AREAS)}


def test_the_word_ep_never_validates():
    """Owner 12/07: never "EP". The vocabulary refuses it, so the composer drops a mark that tries."""
    areas(pattern=lambda S, ctx: [dict(marker("pattern", S, ctx.k - 25, "PEG", anchors=("x", S.t(ctx.k - 25))), label="EP")])
    p = run()
    assert p["areas"]["pattern"] == [] and any("EP" in d for d in p["debug"]["dropped"])


# ---------------------------------------------------------------------------------------------------------------- C4

def test_c4_is_retired_every_gap_is_drawn_and_the_sr_hover_names_it():
    """v7 (owner 12/07: gaps like Deepvue): NVDA's 11/24 gap under R 159.98-164.27 is still drawn; the S/R hover names it."""
    def sr_find(S, ctx):
        c, a = ctx.close, ctx.atr
        return [sr("resistance", c + 3 * a, c + 4 * a, d0=S.t(ctx.k - 30))]

    areas(sr=sr_find, gap=lambda S, ctx: [gap(S, ctx.k - 8, ctx.close + 3 * ctx.atr, ctx.close + 4.2 * ctx.atr, role="resistance")])
    p = run()
    g = p["areas"]["gap"][0]
    assert g["yields_to"] == []
    assert {m["id"]: gh for m, _, gh in compose.select_view(p)}[g["id"]] is False
    assert "sits in this zone" in p["areas"]["sr"][0]["hover"]["text"]


def test_c9_an_unnamed_range_with_its_pivot_out_of_reach_is_not_drawn():
    """TSLA 12/4 (v7 judge): a 48-week 'Base' with the pivot 21% over the close drew a box over the whole chart. Dropped
    with its pivot; a named base with the same pivot stays."""
    def pat(name):
        def f(S, ctx):
            top = ctx.close * 1.21
            return [box(S, ctx.k - 200, ctx.k, top, ctx.close * 0.8, name=name), pivot(S, ctx.k - 200, top)]
        return f

    areas(pattern=pat("Base"))
    p = run()
    assert p["areas"]["pattern"] == [] and any(r.startswith("C9 ") for r in p["debug"]["rules"])
    areas(pattern=pat("Flat base"))
    assert len(run()["areas"]["pattern"]) == 2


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
    total = sum(len(p["areas"][a]) for a in C.AREAS)
    # v7 (owner 12/07 "more lines"): the desktop global cap is 90, so 18 marks need no cut ...
    assert C.BUDGET["desktop"]["global"] == 90
    assert len(compose.select_view(p, C.AREAS)) == total
    # ... and the C8 drop order is pinned with the payload's own budget tightened to the old 12 (the client reads
    # payload.budget too, so a tighter budget is applied the same way)
    q = dict(p, budget=dict(p["budget"], desktop=dict(p["budget"]["desktop"], **{"global": 12})))
    view = [m for m, _, _ in compose.select_view(q, C.AREAS)]
    assert len(view) == 12 < total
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
    assert len(default) == sum(len(p["areas"][a]) for a in C.DEFAULT_AREAS) <= C.BUDGET["desktop"]["global"]   # no cut
    phone = [m for m, _, _ in compose.select_view(p, C.AREAS, phone=True)]
    assert len(phone) <= C.BUDGET["phone"]["global"]


def test_per_area_cap_keeps_the_highest_priority_and_trend_up_to_two_channels():
    ms = [{"id": "x%d" % i, "type": "level", "priority": p} for i, p in enumerate((10, 90, 50, 70, 30))]
    assert [m["id"] for m in compose.cap_area("sr", ms, 3)] == ["x1", "x2", "x3"]
    ch = {"id": "c", "type": "channel", "priority": 60}
    l1, l2 = {"id": "a", "type": "line", "priority": 90}, {"id": "b", "type": "line", "priority": 50}
    # v7: the highest-priority marks up to the cap, a channel and a line together, returned in the area's own order
    assert [m["id"] for m in compose.cap_area("trend", [ch, l1, l2], 2)] == ["c", "a"]
    assert [m["id"] for m in compose.cap_area("trend", [dict(ch, priority=40), l1, l2], 2)] == ["a", "b"]
    assert [m["id"] for m in compose.cap_area("trend", [dict(ch, priority=95), l1, l2], 2)] == ["c", "a"]
    assert [m["id"] for m in compose.cap_area("trend", [ch, l1, l2], 4)] == ["c", "a", "b"]       # v7: drawn together
    chs = [{"id": "c%d" % i, "type": "channel", "priority": 90 - i} for i in range(3)]
    assert [m["id"] for m in compose.cap_area("trend", chs + [l2], 4)] == ["c0", "c1", "b"]        # at most 2 channels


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

def test_no_two_areas_draw_the_same_line_without_a_rule_linking_them():
    """BUILD-PLAN U7: two horizontal LINES of different areas at one price (within 0.25 ATR) are absorbed (C1) or linked
    by yields_to. v7: a gap under an S/R band is drawn on purpose (Deepvue), so gaps are exempt."""
    def sr_find(S, ctx):
        c, a = ctx.close, ctx.atr
        return [sr("resistance", c + 5 * a - 0.1 * a, d0=S.t(ctx.k - 40)), sr("support", c - 3 * a, c - 2 * a, d0=S.t(ctx.k - 30))]

    areas(sr=sr_find,
          pattern=lambda S, ctx: [pivot(S, ctx.k - 20, ctx.close + 5 * ctx.atr)],
          gap=lambda S, ctx: [gap(S, ctx.k - 10, ctx.close - 3 * ctx.atr, ctx.close - 2.1 * ctx.atr)])
    p = run()
    atr = p["debug"]["atr"]
    hz = [m for a in C.AREAS for m in p["areas"][a] if compose.interval(m) and m["area"] != "gap"]
    for i, a in enumerate(hz):
        for b in hz[i + 1:]:
            if a["area"] == b["area"]:
                continue
            (alo, ahi), (blo, bhi) = compose.interval(a), compose.interval(b)
            if alo == ahi and blo == bhi and abs(alo - blo) <= 0.25 * atr:
                assert b["id"] in a["yields_to"] or a["id"] in b["yields_to"], (a["id"], b["id"])
    assert p["areas"]["gap"][0]["yields_to"] == []                             # v7: the gap is drawn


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


def test_a_shared_gap_label_stays_when_both_bands_draw_even_inside_an_sr_zone():
    """v7: C4 no longer hides a gap behind an S/R band, so a 'Gaps M/D + M/D' pair keeps its shared label."""
    def gp(S, ctx):
        d1, d2 = S.t(ctx.k - 15), S.t(ctx.k - 5)
        lab = C.gaps_label(d1, d2)
        c, a = ctx.close, ctx.atr
        return [gap(S, ctx.k - 15, c + 4.1 * a, c + 5 * a, role="resistance", label=lab),
                gap(S, ctx.k - 5, c + 3 * a, c + 3.6 * a, role="resistance", label=lab, show_label=False,
                    shared_with="gap:%s" % d1)]

    areas(sr=lambda S, ctx: [sr("resistance", ctx.close + 2 * ctx.atr, ctx.close + 4 * ctx.atr, d0=S.t(ctx.k - 40))], gap=gp)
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


# ------------------------------------------------------------------------- v9 display round (C13, the view numbers)

def _keyed(m, key, why=None, dist=0.0):
    m["detail"].update(key=key, key_why=why, dist_atr=dist, dist_open_atr=dist, sliver=False)
    return m


def test_c13_the_gap_the_setup_sits_on_is_key_and_keys_stay_at_three():
    """Owner 12/08: the ALL view shows the live gap(s) nearest price, or the gap the setup sits on, max 3."""
    def pat(S, ctx):
        c, a = ctx.close, ctx.atr
        b = box(S, ctx.k - 30, ctx.k, c + 2 * a, c - 6 * a)
        b["detail"]["low"] = c - 6 * a
        return [b, pivot(S, ctx.k - 30, c + 2 * a)]

    def gp(S, ctx):
        c, a = ctx.close, ctx.atr
        return [_keyed(gap(S, ctx.k - 5, c - 0.6 * a, c - 0.2 * a, show_label=False), True, "near", 0.2),
                _keyed(gap(S, ctx.k - 8, c - 1.3 * a, c - 0.9 * a, show_label=False), True, "near", 0.9),
                _keyed(gap(S, ctx.k - 12, c - 1.8 * a, c - 1.4 * a, show_label=False), True, "near", 1.4),
                _keyed(gap(S, ctx.k - 40, c - 6.5 * a, c - 5.8 * a, show_label=False), False, None, 5.8),   # the base low
                _keyed(gap(S, ctx.k - 60, c - 12 * a, c - 11 * a, show_label=False), False, None, 11.0)]

    areas(pattern=pat, gap=gp)
    p = run()
    g = {m["d0"]: m["detail"] for m in p["areas"]["gap"]}
    dates = sorted(g)
    under, far = g[dates[1]], g[dates[0]]
    assert (under["key"], under["key_why"]) == (True, "setup")
    assert far["key"] is False
    assert sum(1 for d in g.values() if d["key"]) == compose.KEY_GAPS_MAX
    assert g[dates[2]]["key"] is False                       # the farthest "near" key made room
    assert any(r.startswith("C13 ") for r in p["debug"]["rules"])


def test_c13_leaves_a_gap_alone_when_no_setup_sits_on_it():
    def pat(S, ctx):
        c, a = ctx.close, ctx.atr
        b = box(S, ctx.k - 30, ctx.k, c + 2 * a, c - 2 * a)
        b["detail"]["low"] = c - 2 * a
        return [b]

    areas(pattern=pat, gap=lambda S, ctx: [_keyed(gap(S, ctx.k - 40, ctx.close - 9 * ctx.atr, ctx.close - 8 * ctx.atr,
                                                      show_label=False), False, None, 8.0)])
    assert run()["areas"]["gap"][0]["detail"]["key"] is False


def test_the_all_view_draws_key_gaps_only_and_the_gaps_view_the_full_deepvue_set():
    def gp(S, ctx):
        c, a = ctx.close, ctx.atr
        return [_keyed(gap(S, ctx.k - 10, c - 1.0 * a, c - 0.5 * a, show_label=False), True, "near", 0.5),
                _keyed(gap(S, ctx.k - 80, c - 9 * a, c - 8 * a, show_label=False), False, None, 8.0)]

    areas(gap=gp)
    p = run()
    key = [m["id"] for m in p["areas"]["gap"] if m["detail"]["key"]]
    every = sorted(m["id"] for m in p["areas"]["gap"])
    assert len(key) == 1 and len(every) == 2
    assert [m["id"] for m, _, _ in compose.select_view(p, C.DEFAULT_AREAS) if m["area"] == "gap"] == key
    assert [m["id"] for m, _, _ in compose.select_view(p, C.AREAS) if m["area"] == "gap"] == key
    assert sorted(m["id"] for m, _, _ in compose.select_view(p, ("gap",))) == every
    for m in p["areas"]["gap"]:                               # an older payload without the field keeps them all
        m["detail"].pop("key")
        m.pop("sens")                                         # (and, before v6.13, without sens)
    assert sorted(m["id"] for m, _, _ in compose.select_view(p, C.DEFAULT_AREAS) if m["area"] == "gap") == every


def test_default_view_bars_is_six_months_widened_to_hold_the_current_pattern():
    bars = [{"t": "2020-%02d-%02d" % (1 + k // 28, 1 + k % 28), "o": 1, "h": 1, "l": 1, "c": 1} for k in range(300)]

    def base(start, current=True):
        return {"type": "box", "detail": {"start": bars[start]["t"], "current": current}}

    assert (compose.DEFAULT_VIEW_BARS, compose.VIEW_MAX_BARS, compose.PROJ_MAX_BARS) == (126, 200, 10)   # v11: 15 -> 10
    assert compose.default_view_bars({"bars": bars, "areas": {"pattern": []}}) == 126
    assert compose.default_view_bars({"bars": bars, "areas": {"pattern": [base(300 - 150)]}}) == 150 + compose.VIEW_PAD_BARS
    assert compose.default_view_bars({"bars": bars, "areas": {"pattern": [base(5)]}}) == compose.VIEW_MAX_BARS
    assert compose.default_view_bars({"bars": bars, "areas": {"pattern": [base(5, current=False)]}}) == 126
    assert compose.default_view_bars({"bars": bars[:60], "areas": {}}) == 60


def test_no_at_mark_text_over_the_last_ten_bars():
    assert compose.EDGE_BARS == 10
    areas(cycle=lambda S, ctx: [marker("cycle", S, ctx.k - 7, "Wedge pop", anchors=(S.t(ctx.k - 7), "wp")),
                                marker("cycle", S, ctx.k - 30, "Reversal ext.", anchors=(S.t(ctx.k - 30), "rev"))])
    p = run()
    zones = {m["label"]: z for m, _, z in compose.view_labels(p, C.AREAS)}
    assert zones == {"Wedge pop": "edge", "Reversal ext.": "normal"}


# ---------------------------------------------------------------------------------------------------- C14 / C15 (v11)

def test_c14a_two_same_side_lines_meeting_at_the_right_edge_are_one_and_a_pennant_keeps_both():
    """Judge 12/08 defect 3: two "Downtrend line" labels on one chart. Same direction within 1 ATR at the right edge:
    the higher priority stays. A falling and a rising line meeting at a pennant's apex are two lines."""
    def tr(S, ctx):
        k, c, a = ctx.k, ctx.close, ctx.atr
        hi = line(S, k - 60, c + 12 * a, k - 10, c + 2 * a, role="resistance", label="Downtrend line", anchor="hi",
                  priority=78)
        lo = line(S, k - 40, c + 8.3 * a, k - 12, c + 2.7 * a, role="resistance", label="Downtrend line", anchor="lo",
                  priority=68)
        far = line(S, k - 60, c + 20 * a, k - 10, c + 10 * a, role="resistance", label="Downtrend line", anchor="far",
                   priority=58)
        for m in (hi, lo, far):
            m["detail"] = dict(m["detail"], trend="down")
        return [hi, lo, far]

    areas(trend=tr)
    p = run()
    assert sorted(ids(p, "trend")) == ["trend:far", "trend:hi"]
    assert any(r.startswith("C14a ") for r in p["debug"]["rules"])

    def pennant(S, ctx):
        k, c, a = ctx.k, ctx.close, ctx.atr
        top = line(S, k - 30, c + 4 * a, k - 5, c + 0.6 * a, role="resistance", label="Downtrend line", anchor="top")
        bot = line(S, k - 30, c - 4 * a, k - 5, c - 0.4 * a, role="support", label="Uptrend line", anchor="bot")
        top["detail"] = dict(top["detail"], trend="down")
        bot["detail"] = dict(bot["detail"], trend="up")
        return [top, bot]

    areas(trend=pennant)
    assert sorted(ids(run(), "trend")) == ["trend:bot", "trend:top"]


def test_c14b_a_line_at_a_levels_price_takes_the_place_of_that_level_unless_it_is_structural():
    """A line AND a level at the same price say one thing: the (unstructural) level goes, the line stays."""
    def tr(S, ctx):
        k, c, a = ctx.k, ctx.close, ctx.atr
        return [line(S, k - 60, c + 3 * a, k - 10, c + 3.1 * a, role="resistance", label="Resistance line", anchor="top")]

    def lv(S, ctx):
        c, a = ctx.close, ctx.atr
        return [sr("resistance", c + 3.05 * ctx.atr, d0=S.t(ctx.k - 60)), sr("support", c - 4 * a, d0=S.t(ctx.k - 80))]

    areas(trend=tr, sr=lv)
    p = run()
    assert ids(p, "trend") == ["trend:top"]
    assert [m["role"] for m in p["areas"]["sr"]] == ["support"]

    def lv_struct(S, ctx):
        m = sr("resistance", ctx.close + 3.05 * ctx.atr, d0=S.t(ctx.k - 60))
        m["detail"] = dict(m["detail"], structural="pressing")
        return [m]

    areas(sr=lv_struct)
    assert len(run()["areas"]["sr"]) == 1                 # the structural level stays beside the line


def test_c14c_a_fresh_level_on_the_close_goes_an_old_or_structural_one_stays():
    """Judge 12/08: "a level ON the current price". A level the last bars made (first test recent, < 3 tests) within
    0.25 ATR of the close is dropped; an OLD level price has come back to, and the structural hold level, stay."""
    def fresh(S, ctx):
        m = sr("support", ctx.close - 0.1 * ctx.atr, d0=S.t(ctx.k - 3))
        m["detail"] = dict(m["detail"], tests=[S.t(ctx.k - 3)])
        return [m, sr("support", ctx.close - 5 * ctx.atr, d0=S.t(ctx.k - 90))]

    areas(sr=fresh)
    p = run()
    assert len(p["areas"]["sr"]) == 1 and any(r.startswith("C14c ") for r in p["debug"]["rules"])

    def old(S, ctx):
        m = sr("support", ctx.close - 0.1 * ctx.atr, d0=S.t(ctx.k - 80))
        m["detail"] = dict(m["detail"], tests=[S.t(ctx.k - 80), S.t(ctx.k - 2)])
        return [m]

    areas(sr=old)
    assert len(run()["areas"]["sr"]) == 1

    def held(S, ctx):
        m = sr("support", ctx.close - 0.1 * ctx.atr, d0=S.t(ctx.k - 3))
        m["detail"] = dict(m["detail"], tests=[S.t(ctx.k - 3)], structural="holding")
        return [m]

    areas(sr=held)
    assert len(run()["areas"]["sr"]) == 1


def test_c14d_two_horizontals_a_hair_apart_are_one_tag_and_the_pivot_wins():
    """R just over the pivot (0.4 ATR) and two supports 0.3 ATR apart: the pivot and the higher priority
    support stay; levels a full ATR apart both stay."""
    def lv(S, ctx):
        c, a = ctx.close, ctx.atr
        return [sr("resistance", c + 3.4 * a, d0=S.t(ctx.k - 40)),
                sr("support", c - 2 * a, d0=S.t(ctx.k - 60), priority=90),
                sr("support", c - 2.3 * a, d0=S.t(ctx.k - 70), priority=80),
                sr("support", c - 3.5 * a, d0=S.t(ctx.k - 90), priority=70)]

    areas(sr=lv, pattern=lambda S, ctx: [pivot(S, ctx.k - 20, ctx.close + 3 * ctx.atr)])
    p = run()
    got = sorted(round((m["price"] - p["bars"][-1]["c"]) / p["debug"]["atr"], 1) for m in p["areas"]["sr"])
    assert got == [-3.5, -2.0]
    assert sum(1 for r in p["debug"]["rules"] if r.startswith("C14d ")) == 2


def test_c15a_a_pivot_price_has_left_far_below_is_not_drawn_a_near_one_is():
    """Judge 12/08 defect 5: a pivot left 50 points under price on a breakout day."""
    def far(S, ctx):
        return [pivot(S, ctx.k - 30, min(ctx.close - 4 * ctx.atr, ctx.close * 0.9))]

    areas(pattern=far)
    p = run()
    assert p["areas"]["pattern"] == [] and any(r.startswith("C15a ") for r in p["debug"]["rules"])
    areas(pattern=lambda S, ctx: [pivot(S, ctx.k - 30, ctx.close - 1 * ctx.atr)])
    assert len(run()["areas"]["pattern"]) == 1


def test_c15b_a_generic_range_box_over_the_whole_chart_is_not_drawn_a_named_one_is():
    """Judge 12/08 defect 5: big generic "Base" boxes that add nothing. An unnamed box over GENERIC_BOX_BARS sessions
    goes (its pivot, in reach, stays); a named base of the same span stays."""
    def pat(name):
        def f(S, ctx):
            top = ctx.close + 2 * ctx.atr
            return [box(S, ctx.k - 150, ctx.k, top, ctx.close - 6 * ctx.atr, name=name), pivot(S, ctx.k - 150, top)]
        return f

    areas(pattern=pat("Base"))
    p = run()
    assert [m["type"] for m in p["areas"]["pattern"]] == ["pivot"]
    areas(pattern=pat("Flat base"))
    assert sorted(m["type"] for m in run()["areas"]["pattern"]) == ["box", "pivot"]


def test_view_labels_write_one_trend_label_per_text():
    """v11: two lines that both say "Downtrend line" write the words once (chartIqPlan.planLabels mirrors it)."""
    def tr(S, ctx):
        k, c, a = ctx.k, ctx.close, ctx.atr
        x = line(S, k - 80, c + 14 * a, k - 40, c + 8 * a, role="resistance", label="Downtrend line", anchor="x")
        y = line(S, k - 60, c - 2 * a, k - 30, c - 6 * a, role="support", label="Downtrend line", anchor="y")
        return [x, y]

    areas(trend=tr)
    p = run()
    assert len(p["areas"]["trend"]) == 2
    written = [m["label"] for m, _, _ in compose.view_labels(p) if m["area"] == "trend"]
    assert written == ["Downtrend line"]



# ------------------------------------------------------------------------------------------- Focus view (item 1, 12/08)

def test_focus_draws_the_base_pivot_trigger_structure_and_nearest_levels_and_never_trend_candle_or_cycle():
    def sr_(S, ctx):
        c, a = ctx.close, ctx.atr
        trig = sr("resistance", c + 0.6 * a, d0=S.t(ctx.k - 1))
        trig["detail"] = {"trigger": "prior-day high"}
        hold = sr("support", c - 1.5 * a, d0=S.t(ctx.k - 40))
        hold["detail"] = {"structural": "holding"}
        return [trig, hold, sr("support", c - 4 * a, d0=S.t(ctx.k - 60)), sr("resistance", c + 3 * a, d0=S.t(ctx.k - 50)),
                sr("resistance", c + 6 * a, d0=S.t(ctx.k - 70))]

    def pat(S, ctx):
        c, a = ctx.close, ctx.atr
        b = box(S, ctx.k - 40, ctx.k, c + 0.3 * a, c - 5 * a)
        b["detail"]["current"] = True
        return [b, pivot(S, ctx.k - 20, c + 0.3 * a)]

    areas(sr=sr_, pattern=pat,
          trend=lambda S, ctx: [line(S, ctx.k - 60, ctx.close - 9, ctx.k - 5, ctx.close - 3)],
          candle=lambda S, ctx: [marker("candle", S, ctx.k - 1, "Hammer")],
          cycle=lambda S, ctx: [marker("cycle", S, ctx.k - 3, "Wedge pop", anchors=(S.t(ctx.k - 3), "wp"))],
          gap=lambda S, ctx: [gap(S, ctx.k - 12, ctx.close - 1.2 * ctx.atr, ctx.close - 0.8 * ctx.atr, show_label=False),
                              gap(S, ctx.k - 90, ctx.close - 9 * ctx.atr, ctx.close - 8 * ctx.atr, show_label=False)])
    p = run()
    every = set(C.AREAS)
    sel = compose.select_view(p, every, view="focus")
    got = [m for m, _, _ in sel]
    assert {m["area"] for m in got} <= {"sr", "pattern", "gap", "trend"}         # no candle / cycle ink
    assert len([m for m in got if m["area"] == "trend"]) == compose.FOCUS_TREND_MAX   # r13: the top trendline
    non_gap = [m for m in got if m["area"] != "gap"]
    assert any(m["type"] == "box" for m in non_gap) and any(m["type"] == "pivot" for m in non_gap)
    pl = p.get("plan") or {}
    if (pl.get("trigger") or {}).get("mark_id"):                                 # the plan's trigger mark is drawn
        assert pl["trigger"]["mark_id"] in {m["id"] for m in got}
    holds = [m for m in non_gap if (m.get("detail") or {}).get("structural") == "holding"]
    assert len(holds) == 1                                                        # the structural stop level
    far = max((m for m in p["areas"]["sr"] if m["role"] == "resistance"), key=lambda m: m["price"])
    assert far["id"] not in {m["id"] for m in got}                                # the far level is Full-only
    assert len([m for m in got if m["area"] == "gap"]) == 1                       # the gap 9 ATR away is not
    assert len(non_gap) <= compose.FOCUS_MAX + 1 + compose.FOCUS_TREND_MAX + 1   # 4 items (base + pivot one), the
                                                                                  # trendline and a second support (r13)
    full = compose.select_view(p, every)
    assert len(full) > len(sel) and any(m["area"] in ("trend", "candle", "cycle") for m, _, _ in full)


def test_focus_is_selectable_and_the_default_view_is_unchanged():
    # a level needs its d0 (contract): every level here starts 40-70 sessions back
    areas(sr=lambda S, ctx: [sr("support", ctx.close - 2 * ctx.atr, d0=S.t(ctx.k - 40)),
                             sr("resistance", ctx.close + 2 * ctx.atr, d0=S.t(ctx.k - 50)),
                             sr("support", ctx.close - 5 * ctx.atr, d0=S.t(ctx.k - 60)),
                             sr("resistance", ctx.close + 5 * ctx.atr, d0=S.t(ctx.k - 70))],
          trend=lambda S, ctx: [line(S, ctx.k - 60, ctx.close - 9, ctx.k - 5, ctx.close - 3)])
    p = run()
    assert compose.VIEWS == ("full", "focus")
    assert [m["id"] for m, _, _ in compose.select_view(p, C.DEFAULT_AREAS)] == \
        [m["id"] for m, _, _ in compose.select_view(p, C.DEFAULT_AREAS, view="full")]
    focus = [m for m, _, _ in compose.select_view(p, C.DEFAULT_AREAS, view="focus")]
    close = p["bars"][-1]["c"]
    want = {min((m for m in p["areas"]["sr"] if m["role"] == r), key=lambda m: abs(m["price"] - close))["id"]
            for r in ("support", "resistance")}
    want.add(max(p["areas"]["trend"], key=lambda m: m["priority"])["id"])           # r13 fix 1: the top trendline
    sup2 = [m for m in focus if m["role"] == "support" and m["id"] not in want]     # r13 fix 2: one second support
    assert {m["id"] for m in focus} == want | {m["id"] for m in sup2} and len(sup2) <= 1


def test_focus_skips_a_nearest_level_that_says_the_structure_levels_price_and_respects_the_switches():
    def sr_(S, ctx):
        c, a = ctx.close, ctx.atr
        hold = sr("support", c - 2 * a, d0=S.t(ctx.k - 40))
        hold["detail"] = {"structural": "holding"}
        return [hold, sr("support", c - 4 * a, d0=S.t(ctx.k - 50)), sr("resistance", c + 2 * a, d0=S.t(ctx.k - 60))]

    areas(sr=sr_)
    p = run()
    p.pop("plan", None)                                                          # an older payload: the fallback rules
    c, a = p["bars"][-1]["c"], compose._payload_atr(p)
    hold = next(m for m in p["areas"]["sr"] if (m.get("detail") or {}).get("structural") == "holding")
    twin = sr("support", hold["price"] + 0.2 * a, d0=p["bars"][-30]["t"])       # compose C14d would merge it; put it back
    p["areas"]["sr"].append(twin)
    got = [m for m, _, _ in compose.select_view(p, C.DEFAULT_AREAS, view="focus")]
    sup = [m for m in got if m["role"] == "support"]
    assert twin["id"] not in {m["id"] for m in sup}                                 # the twin is the hold's price
    assert sup[0]["detail"].get("structural") == "holding"
    assert len(sup) <= 2 and all(abs(m["price"] - hold["price"]) > compose.FOCUS_SUPPORT2_ATR * a for m in sup[1:])
    assert compose.select_view(p, ("pattern", "gap"), view="focus") == []         # S/R switched off: no S/R in Focus
