"""Chart IQ v6 foundation (U0): the shared helpers in v6/common.py, the mark/payload contract in v6/contract.py and the
composer stub in v6/compose.py, on SYNTHETIC bars built here (no bars.db, no real market data).

Every guard is tested from both sides: a case that must pass and a case that must fail, so a validator that answers
"invalid" (or "valid") to everything cannot go green.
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


def zig(n=240, start=50.0, amp=4.0, period=20, drift=0.0):
    """A saw-tooth: clean swing highs and lows every period/2 bars."""
    legs, up, c = [], True, start
    for _ in range(n // (period // 2)):
        c = c + drift * (period // 2) + (amp if up else -amp)
        legs.append((period // 2, c))
        up = not up
    return path(*legs, start=start)


@pytest.fixture(autouse=True)
def _no_area_modules(monkeypatch):
    """Each test starts with no area modules loaded (the real ones may exist on the branch); tests inject fakes."""
    monkeypatch.setattr(compose, "_MODULES", {a: None for a in C.AREAS})


def fake_area(monkeypatch, area, find, uses_prev=False):
    m = types.ModuleType(area)
    m.find = find
    m.USES_PREV = uses_prev
    compose._MODULES[area] = m
    return m


def sr_level(S, j, role="support", priority=50, **kw):
    p = S.l[j] if role == "support" else S.h[j]
    return K.mark("sr", "level", role, C.sr_label(role, p), anchors=(p,), price=p, d0=S.t(j), priority=priority,
                  hover_text="Held since %s." % C.md(S.t(j)), **kw)


# ------------------------------------------------------------------------------------------------------- common: series

def test_ema_sma_and_true_range():
    assert C.sma([1, 2, 3, 4], 2) == [None, 1.5, 2.5, 3.5]
    e = C.ema([10.0] * 5 + [20.0], 3)
    assert e[:5] == [10.0] * 5 and 10.0 < e[5] < 20.0
    bars = [{"t": "2025-01-02", "o": 10, "h": 11, "l": 9, "c": 10, "v": 1},
            {"t": "2025-01-03", "o": 13, "h": 14, "l": 12.5, "c": 13.5, "v": 1}]     # gap up: TR reaches back to 10
    S = C.build(bars)
    assert C.true_range(S) == [2, 4]
    assert C.atr_prior(S, 1) == S.atr[0] and C.atr_prior(S, 0) == S.atr[0]


def test_wilder_atr_is_the_v5_authority():
    from api.services.chart_iq.v5 import series as v5
    assert C.build is v5.build and C.wilder_atr is v5.wilder_atr


def test_avg_volume_ipo_fallback_and_floor():
    bars = path((15, 60.0))
    bars[-1]["v"] = 3_000_000
    S = C.build(bars)
    k = S.n - 1
    assert C.avg_volume(S, k, n=50, min_n=10) == pytest.approx(1_000_000)     # 15 sessions < 50: uses what exists
    assert C.vol_mult(S, k) == pytest.approx(3.0)
    assert C.avg_volume(S, 5, n=50, min_n=10) is None                          # only 5 before it: too short to say


# ------------------------------------------------------------------------------------------------------- common: swings

def test_fractal_finds_the_zigzag_swings_and_only_confirmed_ones():
    S = C.build(zig(n=120))
    lows = C.fractal(S, 3, "L")
    highs = C.fractal(S, 3, "H")
    assert len(lows) >= 4 and len(highs) >= 4
    assert all(s.confirmed == s.k + 3 <= S.n - 1 for s in lows + highs)
    # no lookahead: a swing returned on bars[:m] is returned identically on the full bars
    m = 70
    Sm = C.build(S.bars[:m])
    early = C.fractal(Sm, 3, "both")
    full = {(s.k, s.kind) for s in C.fractal(S, 3, "both")}
    assert early and all((s.k, s.kind) in full for s in early)
    # a swing whose right side is not complete yet is NOT returned
    last_low = lows[-1].k
    Sc = C.build(S.bars[:last_low + 2])
    assert all(s.k != last_low for s in C.fractal(Sc, 3, "L"))


def test_fractal_order_reaction_approach():
    S = C.build(zig(n=80))
    j = C.fractal(S, 3, "H")[0].k
    assert C.fractal_order(S, j, "H", 3) == 3
    assert C.fractal_order(S, j - 1, "H", 3) == 0
    assert C.reaction(S, j, "H", 10) > 1.0 and C.approach(S, j, "H", 10) > 1.0


# ------------------------------------------------------------------------------------------------------- common: regime

def test_regime_up_down_sideways_and_short_history():
    up = C.build(path((260, 120.0)))
    assert C.regime(up)["state"] == "up" and C.regime(up)["label"] == "Uptrend"
    down = C.build(path((100, 120.0), (160, 50.0)))
    r = C.regime(down)
    assert r["state"] == "down" and r["downtrend"] and r["stage4"]
    flat = C.build(zig(n=200, amp=2.0))
    assert C.regime(flat)["state"] in ("sideways", "up", "down")
    short = C.build(path((30, 60.0)))
    assert C.regime(short)["state"] == "sideways" and not C.regime(short)["stage4"]


# --------------------------------------------------------------------------------------------------------- common: text

def test_px_md_mark_id():
    assert C.px(338.3) == "338.30" and C.px(0.45123) == "0.4512" and C.rp(0.451234) == 0.4512
    assert C.md("2026-11-05") == "11/5" and C.md("2025-11-05", ref="2026-01-02") == "11/5/25"
    assert C.mark_id("sr", 338.3) == "sr:338.30"
    assert C.mark_id("trend", "2026-09-28", "support") == "trend:2026-09-28:support"


@pytest.mark.parametrize("bad", [
    "odds of a bounce", "record 7-2", "n=12", "a random level", "score 8", "1.2 ATR over the 10 EMA", "a 3R move",
    "stop at 40", "target 55", "size it small", "add to the position", "Minervini VCP", "the Qullamaggie flag",
])
def test_text_guard_rejects(bad):
    assert C.check(bad)


@pytest.mark.parametrize("good", [
    "Held 4 times since Sep 28; resistance turned support.", "opened +33.1% on 4.4x volume",
    "a close under 338.30 ends it", "Base n' break", "Gap & go", "Reversal ext.",
])
def test_text_guard_allows(good):
    assert C.check(good) == []


def test_label_rules_are_stricter_than_hover():
    assert C.check("opened +33.1% on 4.4x volume") == []
    assert C.check("Gap +33%", label=True) and C.check("EP 4.4x", label=True) and C.check("Base 11/5", label=True)
    assert C.check("Gap 11/5", label=True, allow_date=True) == []


# -------------------------------------------------------------------------------------------------------- common: vocab

@pytest.mark.parametrize("area,label", [
    ("sr", "R 433.23"), ("sr", "S 338.30–342.99"), ("sr", "S 0.4512"), ("pattern", "Pivot 360.83"),
    ("trend", "Uptrend line"), ("trend", "Falling channel"),
    ("pattern", "Flat base 8w"), ("pattern", "Cup w/ handle 6w"), ("pattern", "PEG flag 4d"), ("pattern", "Base 9w"),
    ("pattern", "High tight flag 3w"), ("pattern", "Breakout retest"), ("pattern", "PEG"), ("pattern", "Inside day"),
    ("candle", "Big volume"), ("candle", "Gap & go"), ("cycle", "Base n' break"), ("cycle", "Exhaustion ext."),
    ("gap", "Power gap 11/5"), ("gap", "Island 12/3"), ("gap", "Gaps 11/16 + 12/3"), ("gap", "Earnings gap 11/24"),
])
def test_vocabulary_accepts(area, label):
    assert C.label_ok(area, label) == []


@pytest.mark.parametrize("area,label", [
    ("pattern", "EP"), ("sr", "R"), ("sr", "Support 338.30"), ("sr", "R 433.2"), ("trend", "TL"), ("trend", "Falling channel · broke out"),
    ("pattern", "Base 9w -32%"), ("pattern", "Squat (breakout retest)"), ("pattern", "Flat base"), ("candle", "HVC"),
    ("candle", "Inside dayz"), ("candle", "inside"), ("cycle", "Reversal extension"), ("cycle", "Downtrend (no long)"),
    ("gap", "Gap"), ("gap", "Earnings gap down 11/6 · island"), ("gap", "Gap 2026-11-05"), ("trend", "Pivot 360.83"),
])
def test_vocabulary_rejects(area, label):
    assert C.label_ok(area, label)


def test_label_builders_stay_in_vocabulary():
    assert C.sr_label("support", 342.99, 338.3) == "S 338.30–342.99"
    assert C.sr_label("resistance", 433.23) == "R 433.23"
    assert C.pattern_label("Flat base", 40) == "Flat base 8w"
    assert C.pattern_label("PEG flag", 4) == "PEG flag 4d" and C.pattern_label("Flag", 12) == "Flag 2w"
    assert C.gap_label("Power gap", "2026-11-05") == "Power gap 11/5"
    assert C.gaps_label("2026-11-16", "2026-12-03") == "Gaps 11/16 + 12/3"
    for area, lab in (("sr", C.sr_label("support", 1.0, 2.0)), ("pattern", C.pivot_label(360.83)),
                      ("pattern", C.pattern_label("Cup w/ handle", 30)), ("gap", C.gap_label("Island", "2026-12-03"))):
        assert C.label_ok(area, lab) == []


def test_every_label_in_the_closed_lists_fits():
    for area, labs in (("trend", C.TREND_LABELS), ("candle", C.CANDLE_LABELS), ("cycle", C.CYCLE_LABELS)):
        for lab in labs:
            assert C.label_ok(area, lab) == [] and len(lab) <= C.LABEL_MAX
    for lab in C.SETUP_LABELS:
        assert C.label_ok("pattern", lab) == []


def test_budget_shape():
    for dev in ("desktop", "phone"):
        assert set(C.BUDGET[dev]) == set(C.AREAS) | {"global"}
        assert all(C.BUDGET[dev][a] >= 1 for a in C.AREAS)
    # v7 (owner 12/07 "more lines, more patterns, more candles"): caps raised; gap 50 = Deepvue's Gap Limit
    assert C.BUDGET["desktop"] == {"sr": 10, "trend": 4, "pattern": 4, "candle": 8, "cycle": 12, "gap": 50, "ref": 3, "concepts": 8,
                                    "global": 90}
    assert C.BUDGET["phone"]["global"] == 20
    for a in C.AREAS:                                     # a phone never draws more than a desktop
        assert C.BUDGET["phone"][a] <= C.BUDGET["desktop"][a]


def test_inside_day_is_a_candle_word_since_v8():
    """v8 (candle seat 12/07): the team's inside day is a candle read on the now bar (it was rejected before v8)."""
    assert C.label_ok("candle", "Inside day") == [] and C.label_ok("pattern", "Inside day") == []


# ------------------------------------------------------------------------------------------------------ contract: marks

def _S():
    return C.build(zig(n=120))


def test_mark_builder_gives_a_valid_mark_for_each_type():
    S = _S()
    k = S.n - 1
    t = S.t
    marks = [
        sr_level(S, 20),
        K.mark("sr", "band", "resistance", C.sr_label("resistance", 55.0, 56.0), anchors=(55.0,), lo=55.0, hi=56.0,
               d0=t(10), d_fill=t(50)),
        K.mark("trend", "line", "support", "Uptrend line", anchors=(t(10), "support"), pts=[(t(10), 50.0), (t(60), 52.0)]),
        K.mark("trend", "channel", "neutral", "Rising channel", anchors=(t(10), "ch"),
               pts=[(t(10), 50.0), (t(60), 52.0)], pts2=[(t(10), 54.0), (t(60), 56.0)]),
        K.mark("pattern", "box", "neutral", "Flat base 8w", anchors=(t(40), "box"), pts=[(t(40), 56.0), (t(k), 52.0)],
               status="forming"),
        K.mark("pattern", "bowl", "neutral", "Cup 7w", anchors=(t(40), "cup"),
               pts=[(t(40), 56.0), (t(60), 50.0), (t(75), 56.0)]),
        K.mark("pattern", "w", "neutral", "Double bottom 4w", anchors=(t(40), "w"),
               pts=[(t(40), 56.0), (t(45), 50.0), (t(50), 53.0), (t(55), 50.2), (t(60), 56.0)]),
        K.mark("pattern", "pivot", "pivot", C.pivot_label(56.0), anchors=("pivot",), price=56.0, d0=t(40)),
        K.mark("pattern", "marker", "bull", "Breakout", anchors=(t(k), "setup"), d0=t(k), at="low", status="pending"),
        K.mark("candle", "marker", "bear", "Shooting star", anchors=(t(30),), d0=t(30), at="high", status="confirmed"),
        K.mark("cycle", "marker", "bull", "Wedge pop", anchors=(t(30),), d0=t(30), at="low"),
        K.mark("gap", "band", "support", C.gap_label("Power gap", t(30)), anchors=(t(30),), lo=50.0, hi=51.0, d0=t(30),
               detail={"fill_target": 50.0}),
    ]
    for m in marks:
        assert K.validate_mark(m, S.t(k), set(S.t(j) for j in range(S.n))) == [], m
    assert marks[0]["tag"] is True and marks[7]["tag"] is True and marks[2]["tag"] is False


def test_mark_builder_refuses_unknown_geometry_and_missing_id():
    with pytest.raises(ValueError):
        K.mark("sr", "level", "support", "S 1.00", anchors=(1.0,), price=1.0, d0="2025-01-02", top=2.0)
    with pytest.raises(ValueError):
        K.mark("sr", "level", "support", "S 1.00", price=1.0, d0="2025-01-02")


@pytest.mark.parametrize("change,why", [
    ({"area": "volume"}, "unknown area"),
    ({"type": "line"}, "type"),
    ({"role": "up"}, "role"),
    ({"status": "triggered"}, "status"),
    ({"priority": 101}, "priority"),
    ({"priority": 50.5}, "priority"),
    ({"tag": "yes"}, "tag must be bool"),
    ({"label": "S 30.00 stop"}, "vocabulary"),
    ({"hover": {"title": "Support", "text": "odds 70%"}}, "banned"),
    ({"hover": {"title": "", "text": ""}}, "hover.title"),
    ({"hover": {"title": "Support", "text": "x" * 200}}, "hover.text over"),
    ({"d0": "2099-01-02"}, "lookahead"),
    ({"d0": "2025-01-04"}, "not a session"),
    ({"d0": "1/2/25"}, "YYYY-MM-DD"),
    ({"price": -1.0}, "positive"),
    ({"id": "gap:30.00"}, "id must start"),
    ({"id": "nocolon"}, "area:anchor"),
    ({"yields_to": "gap:2025-01-02"}, "yields_to"),
    ({"top": 3.0}, "unknown keys"),
    ({"price": None}, "level needs price"),
])
def test_validate_mark_catches(change, why):
    S = _S()
    m = sr_level(S, 20)
    assert K.validate_mark(m, S.t(S.n - 1), {b["t"] for b in S.bars}) == []          # control: valid as built
    m = dict(m, **change)
    probs = K.validate_mark(m, S.t(S.n - 1), {b["t"] for b in S.bars})
    assert any(why in p for p in probs), probs


def test_tag_column_is_sr_and_pivot_only():
    S = _S()
    m = K.mark("gap", "band", "support", C.gap_label("Gap", S.t(30)), anchors=(S.t(30),), lo=50.0, hi=51.0, d0=S.t(30),
               tag=True)
    assert any("tag column" in p for p in K.validate_mark(m))
    m["tag"] = False
    assert K.validate_mark(m) == []


def test_marker_side_and_shape_point_counts():
    S = _S()
    t = S.t
    m = K.mark("candle", "marker", "bull", "Hammer", anchors=(t(30),), d0=t(30), at="middle")
    assert any("low|high" in p for p in K.validate_mark(m))
    w = K.mark("pattern", "w", "neutral", "Double bottom 4w", anchors=("w",), pts=[(t(40), 56.0), (t(45), 50.0)])
    assert any("exactly 5" in p for p in K.validate_mark(w))
    band = K.mark("sr", "band", "support", "S 50.00–51.00", anchors=(50.0,), lo=51.0, hi=50.0, d0=t(1))
    assert any("lo > hi" in p for p in K.validate_mark(band))


def test_area_caps():
    S = _S()
    cap = C.BUDGET["desktop"]["sr"]                                               # v7: 10
    full = [sr_level(S, j) for j in range(5, 5 + 5 * cap, 5)]
    assert len(full) == cap and K.area_cap("sr", full) == []
    assert K.area_cap("sr", full + [sr_level(S, 5 + 5 * cap)])
    ln = K.mark("trend", "line", "support", "Support line", anchors=("a",), pts=[(S.t(1), 50.0), (S.t(9), 51.0)])
    ch = K.mark("trend", "channel", "neutral", "Rising channel", anchors=("b",), pts=ln["pts"], pts2=ln["pts"])
    assert K.area_cap("trend", [ln, ln]) == [] and K.area_cap("trend", [ch]) == []
    assert K.area_cap("trend", [ch, ln]) == [] and K.area_cap("trend", [ch, ch, ln, ln]) == []     # v7: together
    assert K.area_cap("trend", [ch, ch, ch])                                                          # 3 channels
    assert K.area_cap("trend", [ln] * (C.BUDGET["desktop"]["trend"] + 1))                            # over the cap


# --------------------------------------------------------------------------------------------------- compose + payload

def test_empty_payload_from_synthetic_bars_is_valid():
    bars = zig(n=300)
    p = compose.analyze("TEST", bars=bars)
    assert K.validate(p) == [] and p["validated"] is True
    assert p["engine"] == "v6" and p["asof"] == bars[-1]["t"] and all(p["areas"][a] == [] for a in C.AREAS)
    assert p["window"] == [bars[-C.WINDOW]["t"], bars[-1]["t"]]
    assert len(p["series"]["ema10"]) == C.WINDOW and p["budget"] == C.BUDGET
    assert p["read_line"].startswith(p["trend_state"]["label"])


def test_asof_cuts_the_bars():
    bars = zig(n=300)
    p = compose.analyze("TEST", asof=bars[200]["t"], bars=bars)
    assert p["asof"] == bars[200]["t"] and len(p["bars"]) == 201 and K.validate(p) == []


def test_short_history_gives_the_notice_and_still_validates():
    p = compose.analyze("TEST", bars=path((20, 55.0)))
    assert p["read_line"] == C.SHORT_HISTORY_NOTICE and K.validate(p) == [] and p["validated"] is True


def test_validate_catches_payload_level_faults():
    p = compose.analyze("TEST", bars=zig(n=300))
    assert K.validate(p) == []
    for bad in ({"read_line": "x" * 91}, {"read_line": "Uptrend · 3R to target"}, {"engine": "v5"},
                {"budget": {"desktop": {}, "phone": {}}}, {"trend_state": {"label": "Up", "tone": "up"}},
                {"candle_now": {"text": "odds favour a bounce"}}, {"notes": ["random"]}, {"validated": False},
                {"areas": {"sr": []}}, {"clean": []}):
        q = dict(p, **bad)
        assert K.validate(q), bad


def test_validate_catches_duplicate_ids_and_misfiled_marks():
    bars = zig(n=300)
    p = compose.analyze("TEST", bars=bars)
    S = C.build(p["bars"])
    m = sr_level(S, 250)
    q = dict(p, areas=dict(p["areas"], sr=[m, dict(m)]))
    assert any("duplicate id" in x for x in K.validate(q))
    q = dict(p, areas=dict(p["areas"], trend=[m]))
    assert any("sits under areas.trend" in x for x in K.validate(q))


def test_compose_runs_areas_drops_invalid_caps_by_priority_and_validates(monkeypatch):
    def sr_find(S, ctx, prev):
        lows = [s for s in C.fractal(S, 3, "L") if s.k >= ctx.w0]
        out = [sr_level(S, s.k, priority=10 + i) for i, s in enumerate(lows)]       # more than the budget (10)
        best = {}                                   # a valley of two equal lows yields one id twice: compose keeps one
        for m in out:
            best[m["id"]] = max(best.get(m["id"], 0), m["priority"])
        sr_find.offered = list(best.values())
        bad = sr_level(S, lows[0].k)
        bad["label"] = "S %s stop" % C.px(bad["price"])
        bad["id"] = "sr:bad"
        return {"marks": out + [bad], "note": None, "card": {"prior_base": "Flat base 6w, broke out"}}

    fake_area(monkeypatch, "sr", sr_find)
    p = compose.analyze("TEST", bars=zig(n=300, drift=0.05), debug=True)     # drift: every swing low a distinct price
    assert K.validate(p) == [] and p["validated"] is True
    sr = p["areas"]["sr"]
    cap = C.BUDGET["desktop"]["sr"]
    assert len(sr) == cap
    assert "sr:bad" not in {m["id"] for m in sr} and p["debug"]["dropped"]
    offered = sr_find.offered                                               # every valid priority the area offered
    assert len(offered) > cap                                               # the fixture must exceed the cap to test it
    assert sorted(m["priority"] for m in sr) == sorted(offered)[-cap:]      # the lowest priorities were dropped
    assert p["card"] == {"prior_base": "Flat base 6w, broke out"}
    assert "support" in p["read_line"]


def test_trend_keeps_up_to_its_cap_lines_and_channels_together(monkeypatch):
    """v7: a primary channel and the current leg's lines are drawn together (budget trend 4, at most 2 channels)."""
    def trend_find(S, ctx, prev):
        t = S.t
        pts = [(t(ctx.w0), 50.0), (t(ctx.k), 52.0)]
        return [K.mark("trend", "channel", "neutral", "Rising channel", anchors=("c",), pts=pts, pts2=pts, priority=40),
                K.mark("trend", "line", "support", "Support line", anchors=("a",), pts=pts, priority=90),
                K.mark("trend", "line", "resistance", "Resistance line", anchors=("b",), pts=pts, priority=80)]

    fake_area(monkeypatch, "trend", trend_find)
    p = compose.analyze("TEST", bars=zig(n=300))
    assert [m["id"] for m in p["areas"]["trend"]] == ["trend:c", "trend:a", "trend:b"] and K.validate(p) == []
    chans = [{"type": "channel", "id": "x%d" % i} for i in range(3)]
    assert K.area_cap("trend", chans) == ["trend: at most 2 channels (got 3 channels, 0 lines)"]
    assert K.area_cap("trend", chans[:2] + [{"type": "line"}, {"type": "line"}]) == []


def test_one_area_crashing_never_takes_the_chart_down(monkeypatch):
    def boom(S, ctx, prev):
        raise RuntimeError("boom")

    fake_area(monkeypatch, "gap", boom)
    fake_area(monkeypatch, "sr", lambda S, ctx, prev: [sr_level(S, ctx.k - 30)])
    p = compose.analyze("TEST", bars=zig(n=300), debug=True)
    assert p["areas"]["gap"] == [] and len(p["areas"]["sr"]) == 1 and p["validated"] is True
    assert any("gap: RuntimeError" in e for e in p["debug"]["errors"])


def test_missing_module_and_module_without_find_are_empty(monkeypatch):
    compose._MODULES["cycle"] = types.ModuleType("cycle")          # no find()
    p = compose.analyze("TEST", bars=zig(n=300))
    assert p["areas"]["cycle"] == [] and p["validated"] is True
    monkeypatch.setattr(compose, "_MODULES", {})
    assert compose.area_module("sr") is None or hasattr(compose.area_module("sr"), "find")


def test_prev_is_yesterdays_marks_only_when_asked(monkeypatch):
    seen = []

    def sr_find(S, ctx, prev):
        seen.append((ctx.asof, ctx.is_prev, None if prev is None else [m["id"] for m in prev]))
        return [sr_level(S, ctx.k - 30)]

    bars = zig(n=300)
    fake_area(monkeypatch, "sr", sr_find, uses_prev=True)
    compose.analyze("TEST", bars=bars)
    assert seen[0][:2] == (bars[-2]["t"], True) and seen[0][2] is None
    assert seen[1][:2] == (bars[-1]["t"], False) and seen[1][2] == ["sr:%s" % C.px(bars[-32]["l"])]
    seen.clear()
    fake_area(monkeypatch, "sr", sr_find, uses_prev=False)
    compose.analyze("TEST", bars=bars)
    assert len(seen) == 1 and seen[0][2] is None


def test_area_floor_skips_short_charts(monkeypatch):
    calls = []
    fake_area(monkeypatch, "cycle", lambda S, ctx, prev: calls.append(S.n) or [])
    compose.analyze("TEST", bars=zig(n=50))                       # 51 bars < cycle's 60
    assert calls == []


def test_ids_stable_when_a_bar_is_appended(monkeypatch):
    def sr_find(S, ctx, prev):
        return [sr_level(S, s.k) for s in C.fractal(S, 3, "L") if s.k >= ctx.w0][-2:]

    fake_area(monkeypatch, "sr", sr_find)
    bars = zig(n=300)
    a = compose.analyze("TEST", bars=bars[:-12])
    b = compose.analyze("TEST", bars=bars[:-11])
    assert [m["id"] for m in a["areas"]["sr"]] == [m["id"] for m in b["areas"]["sr"]]


def test_no_lookahead_in_the_payload(monkeypatch):
    """A mark dated after the as-of is refused by the contract, so an area that reads the future cannot ship it."""
    bars = zig(n=300)

    def cheat(S, ctx, prev):
        return [K.mark("candle", "marker", "bull", "Hammer", anchors=("2099-01-02",), d0="2099-01-02", at="low")]

    fake_area(monkeypatch, "candle", cheat)
    p = compose.analyze("TEST", bars=bars, debug=True)
    assert p["areas"]["candle"] == [] and any("lookahead" in x for x in p["debug"]["dropped"])


def test_duplicate_ids_keep_the_higher_priority(monkeypatch):
    def sr_find(S, ctx, prev):
        j = ctx.k - 30
        return [sr_level(S, j, priority=20), sr_level(S, j, priority=70, d_fill=S.t(j + 5))]

    fake_area(monkeypatch, "sr", sr_find)
    p = compose.analyze("TEST", bars=zig(n=300), debug=True)
    assert len(p["areas"]["sr"]) == 1 and p["areas"]["sr"][0]["priority"] == 70 and K.validate(p) == []
    assert any("duplicate" in x for x in p["debug"]["dropped"])
