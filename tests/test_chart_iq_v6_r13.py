"""Chart IQ r13 (the owner's 5.3/10 round): every rule this round changed, from both sides, on SYNTHETIC bars and
hand-built marks only (no bars.db, no real market data, no ledger data; the repo is public).

  fix 1-2  Focus carries the top trendline and a second support (compose.focus_marks; the client's focusMarks agrees)
  fix 3    the trend line price just broke out of stays (trend._hand_just_broke, HAND_BO_KEEP)
  fix 4    a flag's lower rail starts at the flag high's bar, never the bar before it (trend._hand_flag)
  fix 5    history markers leave the default level (compose.declutter) and stay inside the level ladder
  fix 6    one pattern-naming function (pattern.name_from_rails), High tight flag before Flag
  fix 8    the team's kicker and loose hammer (candle.shapes)
  fix 9    the cycle as a state (cycle.state_line, cycle_now.state), the wedge drop off the default level
  fix 11   a short flag framed at ~70 sessions (compose.default_view_bars), S/R rays from the default frame
  fix 12   a structure stop is always under the tight stop (plan.find_structure)
"""
import datetime as dt
import types

import pytest

from api.services.chart_iq.v6 import candle as CA
from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import cycle as CY
from api.services.chart_iq.v6 import pattern as PA
from api.services.chart_iq.v6 import plan as PL
from api.services.chart_iq.v6 import sr as SR
from api.services.chart_iq.v6 import trend as TR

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


def path(*legs, start=50.0, band=0.006):
    """legs: (sessions, target_close). Linear closes, open = prior close, high/low = close +/- band."""
    closes = [start]
    for n, tgt in legs:
        c0 = closes[-1]
        closes += [c0 + (tgt - c0) * (i + 1) / n for i in range(n)]
    rows = []
    for k, c in enumerate(closes):
        o = closes[k - 1] if k else c
        rows.append((o, max(o, c) * (1 + band), min(o, c) * (1 - band), c))
    return dated(rows)


def zig(n=300, start=50.0, amp=4.0, period=20, drift=0.02):
    legs, up, c = [], True, start
    for _ in range(n // (period // 2)):
        c = c + drift * (period // 2) + (amp if up else -amp)
        legs.append((period // 2, c))
        up = not up
    return path(*legs, start=start)


BARS = zig()


@pytest.fixture
def fake_areas(monkeypatch):
    """No real area modules; install(area=fn) injects the marks a test needs."""
    monkeypatch.setattr(compose, "_MODULES", {a: None for a in C.AREAS})

    def install(**finds):
        for area, f in finds.items():
            m = types.ModuleType(area)
            m.find = (lambda f: lambda S, ctx, prev=None: f(S, ctx))(f)
            compose._MODULES[area] = m
    return install


def run(bars=BARS):
    p = compose.analyze("TEST", bars=bars, debug=True)
    assert K.validate(p) == [] and p["validated"] is True, K.validate(p)
    return p


def sr(role, p, d0, structural=None, priority=80):
    m = K.mark("sr", "level", role, C.sr_label(role, p), anchors=(float(p),), price=p, d0=d0, priority=priority,
               hover_text="Held 3 times.")
    if structural:
        m["detail"] = {"structural": structural}
    return m


def tline(S, k0, p0, k1, p1, role="support", label="Uptrend line", anchor="a", priority=70):
    return K.mark("trend", "line", role, label, anchors=(anchor,), pts=[(S.t(k0), p0), (S.t(k1), p1)],
                  priority=priority, detail={"scale": "linear"})


def marker(area, S, k, label, role="bull", at="low", priority=60, anchors=None):
    return K.mark(area, "marker", role, label, anchors=anchors or (S.t(k), label.lower().replace(" ", "_")),
                  d0=S.t(k), at=at, priority=priority, status="confirmed", hover_title=label)


def default(p, area):
    return [m for m in p["areas"][area] if K.sens_of(m) <= C.SENS_DEFAULT]


# ------------------------------------------------------------------------------------------------- fixes 1-2: Focus

def test_focus_carries_the_top_trendline_only_and_respects_the_switch(fake_areas):
    fake_areas(trend=lambda S, ctx: [
        tline(S, ctx.k - 60, ctx.close - 9, ctx.k - 5, ctx.close - 3, anchor="hi", priority=78),
        tline(S, ctx.k - 80, ctx.close + 12, ctx.k - 10, ctx.close + 4, role="resistance", label="Downtrend line",
              anchor="lo", priority=68)])
    p = run()
    top = max(default(p, "trend"), key=lambda m: m["priority"])
    got = [m for m in compose.focus_marks(p, set(C.AREAS)) if m["area"] == "trend"]
    assert [m["id"] for m in got] == [top["id"]]                                  # the top one, one line
    assert compose.FOCUS_TREND_MAX == 1
    off = {a: (0 if a == "trend" else 3) for a in C.AREAS}
    assert [m for m in compose.focus_marks(p, off) if m["area"] == "trend"] == []  # switched off stays off


def test_focus_keeps_a_structural_second_support_away_from_the_drawn_ones(fake_areas):
    def sr_(S, ctx):
        c, a = ctx.close, ctx.atr
        return [sr("support", c - 0.6 * a, S.t(ctx.k - 30)),                       # the nearest support (drawn)
                sr("support", c - 1.2 * a, S.t(ctx.k - 35)),                       # within 1.5 ATR of it: never
                sr("support", c - 4.0 * a, S.t(ctx.k - 60)),                       # plain, nearer
                sr("support", c - 6.0 * a, S.t(ctx.k - 90), structural="base-floor"),   # structural, deeper: wins
                sr("resistance", c + 1.0 * a, S.t(ctx.k - 40))]
    fake_areas(sr=sr_)
    p = run()
    a = compose._payload_atr(p)
    close = p["bars"][-1]["c"]
    sup = sorted((m for m in compose.focus_marks(p, set(C.AREAS)) if m["role"] == "support"), key=lambda m: -m["price"])
    assert len(sup) == 2
    assert abs(sup[0]["price"] - (close - 0.6 * a)) < 0.05 * a
    assert (sup[1].get("detail") or {}).get("structural") == "base-floor"         # structural first, not the nearest
    assert sup[0]["price"] - sup[1]["price"] > compose.FOCUS_SUPPORT2_ATR * a


def test_focus_second_support_is_the_nearest_plain_one_and_never_too_deep(fake_areas):
    def sr_(S, ctx):
        c, a = ctx.close, ctx.atr
        return [sr("support", c - 0.6 * a, S.t(ctx.k - 30)),
                sr("support", c - 4.0 * a, S.t(ctx.k - 60)),
                sr("support", c - 7.0 * a, S.t(ctx.k - 90)),
                sr("support", c * 0.5, S.t(ctx.k - 120), structural="base-floor")]    # 50% under: out of reach
    fake_areas(sr=sr_)
    p = run()
    a = compose._payload_atr(p)
    close = p["bars"][-1]["c"]
    sup = sorted((m for m in compose.focus_marks(p, set(C.AREAS)) if m["role"] == "support"), key=lambda m: -m["price"])
    assert len(sup) == 2 and abs(sup[1]["price"] - (close - 4.0 * a)) < 0.05 * a
    assert all((close - m["price"]) / close <= compose.FOCUS_SUPPORT2_DEPTH for m in sup)


# ------------------------------------------------------------------------------------------------- fix 3-4: trend

def _view(bars):
    S = C.build(C.clean(bars))
    return TR._View(S, C.make_ctx(S, "TEST")), S


def test_a_line_a_close_just_went_through_is_exempt_from_the_distance_cap():
    bars = path((60, 60.0), (30, 50.0), (5, 54.0))
    V, S = _view(bars)
    k = V.last
    L = TR.Line("resistance", k - 30, k - 20, float(S.h[k - 30]), (float(S.h[k - 20]) - float(S.h[k - 30])) / 10.0)
    over = any(S.c[j] - L.at(j) > TR.BODY_TOL * V.atr[j] for j in range(k - TR.HAND_JUST_BROKE_BARS + 1, k + 1))
    assert TR._hand_just_broke(V, L) == over
    far = TR.Line("resistance", k - 30, k - 20, float(S.h[k - 30]) + 50.0, 0.0)   # far over every close: never broken
    assert TR._hand_just_broke(V, far) is False
    assert TR.HAND_BO_KEEP == 30 and TR.HAND_SWING_BROKEN_KEEP == 40


def test_a_flag_lower_rail_never_starts_on_the_bar_before_a_gap_up_high():
    rows = [(50.0 + 0.3 * i, 50.6 + 0.3 * i, 49.6 + 0.3 * i, 50.3 + 0.3 * i) for i in range(70)]
    c = rows[-1][3]
    rows.append((c + 4.0, c + 6.0, c + 3.6, c + 5.5))                             # the gap-up high day (flag high)
    top = c + 6.0
    for i in range(1, 9):                                                         # a falling flag under it
        hi = top - 0.45 * i
        lo = c + 3.6 - 0.25 * i
        rows.append((hi - 0.3, hi, lo, lo + 0.4))
    V, S = _view(dated(rows))
    a = 70
    L = TR.Line("resistance", a, a + 6, float(S.h[a]), (float(S.h[a + 6]) - float(S.h[a])) / 6.0, touches=[a, a + 6])
    R = TR._hand_flag(V, L)
    assert S.l[a - 1] < S.l[a]                                                    # the pre-gap low is lower ...
    assert R is None or R.a >= a                                                  # ... and never anchors the rail


# ------------------------------------------------------------------------------------------------- fix 5: declutter

def test_history_markers_leave_the_default_level_and_the_payload_still_validates(fake_areas):
    def can(S, ctx):
        k = ctx.k
        return [marker("candle", S, k - 1, "Hammer"),                              # 1 session: stays
                marker("candle", S, k - 10, "Engulfing", anchors=(S.t(k - 10), "e")),   # 10 sessions: level 4
                marker("candle", S, k - 10 + 1, "Inside day", anchors=(S.t(k - 9), "i")),  # kept by its own rules
                marker("candle", S, k - 60, "Key reversal", anchors=(S.t(k - 60), "kr"))]  # 60 sessions: level 5

    def cyc(S, ctx):
        k = ctx.k
        return [marker("cycle", S, k - 40, "Exhaustion ext.", role="bear", at="high", anchors=(S.t(k - 40), "x")),
                marker("cycle", S, k - 30, "EMA crossback", anchors=(S.t(k - 30), "xb"))]

    def pat(S, ctx):
        k = ctx.k
        return [marker("pattern", S, k - 30, "PEG", anchors=(S.t(k - 30), "peg")),     # the latest catalyst: stays
                marker("pattern", S, k - 35, "HVE", anchors=(S.t(k - 35), "hve"))]     # an older one: demoted
    fake_areas(candle=can, cycle=cyc, pattern=pat)
    p = run()
    d = {m["label"]: K.sens_of(m) for a in ("candle", "cycle", "pattern") for m in p["areas"][a]}
    assert d["Hammer"] <= 3 and d["Inside day"] <= 3 and d["Exhaustion ext."] <= 3 and d["PEG"] <= 3
    assert d["Engulfing"] == 4 and d["EMA crossback"] in (4, 5)
    assert d["Key reversal"] == 5 and d["HVE"] >= 4


def test_declutter_keeps_the_plan_trigger_and_a_marker_inside_the_last_sessions():
    bars = BARS
    dates = [b["t"] for b in bars]
    k = len(dates) - 1
    mk = lambda d, lab, a: K.mark(a, "marker", "bull", lab, anchors=(d, lab), d0=d, at="low", priority=60,  # noqa: E731
                                  status="confirmed", hover_title=lab)
    areas = {a: [] for a in C.AREAS}
    areas["pattern"] = [mk(dates[k - 20], "UnR", "pattern"), mk(dates[k - 2], "Breakout", "pattern")]
    trig = areas["pattern"][0]["id"]
    moved = compose.declutter(areas, dates, {"trigger": {"mark_id": trig}})
    assert {m["label"] for m in areas["pattern"]} == {"UnR", "Breakout"} and moved["pattern"] == []
    moved = compose.declutter(areas, dates, None)
    assert [m["label"] for m in areas["pattern"]] == ["Breakout"] and moved["pattern"][0]["sens"] == 4


# ------------------------------------------------------------------------------------------------- fix 6: naming

@pytest.mark.parametrize("ru,rd,w0,w1,short,htf,want", [
    (0.0, 0.08, 10, 5, False, False, "Asc. triangle"),
    (-0.08, 0.0, 10, 5, False, False, "Desc. triangle"),
    (-0.08, 0.06, 10, 4, False, False, "Sym. triangle"),
    (-0.10, -0.05, 10, 5, False, False, "Falling wedge"),
    (-0.10, -0.10, 10, 9.5, False, False, None),                  # parallel falling rails: a channel, not a pattern
    (0.10, 0.15, 10, 5, False, False, "Rising wedge"),
    (-0.10, -0.05, 10, 5, True, False, "Falling wedge"),
    (-0.10, -0.10, 10, 9.5, True, False, "Flag"),
    (-0.06, 0.05, 10, 4, True, False, "Pennant"),
    (-0.06, 0.05, 10, 4, True, True, "High tight flag"),          # the pole decides first
])
def test_name_from_rails(ru, rd, w0, w1, short, htf, want):
    assert PA.name_from_rails(ru, rd, w0, w1, 0.03, short=short, htf=htf) == want


def test_short_name_reads_the_drawn_rails():
    rows = [(50.0 + 0.3 * i, 50.6 + 0.3 * i, 49.6 + 0.3 * i, 50.3 + 0.3 * i) for i in range(60)]
    c = rows[-1][3]
    top = c + 2.0
    falling = [(top - 0.5 * i - 0.2, top - 0.5 * i, top - 2.0 - 0.15 * i, top - 1.2 - 0.3 * i) for i in range(8)]
    S = C.build(dated(rows + falling))
    k0 = 60
    got = PA._short_name(S, k0, S.n - 1)
    assert got in ("Flag", "Falling wedge", "Pennant")
    assert PA._short_name(S, k0, S.n - 1, htf=True) == "High tight flag"


# ------------------------------------------------------------------------------------------------- fix 8: candles

def _filler(n=40):
    return [((99.6, 101.0, 99.0, 100.4) if i % 2 == 0 else (100.4, 101.0, 99.0, 99.6)) for i in range(n)]


def _keys(*rows):
    B = CA.Chart(C.build(dated(_filler() + list(rows))))
    return [s[0] for s in CA.shapes(B, B.n - 1)], B


def test_the_teams_kicker_opens_over_the_red_open_and_the_emas_and_holds():
    red = (100.6, 101.0, 99.4, 99.6)                                  # red day, open 100.60
    got, B = _keys(red, (101.3, 102.4, 101.2, 102.2, 0.5 * V))       # +0.35 ATR over the red open, light volume
    assert "bull_kick" in got                                         # no gap-size or volume rule
    got, _ = _keys(red, (100.8, 102.0, 100.7, 101.8))                 # only 0.1 ATR over the red open
    assert "bull_kick" not in got
    got, _ = _keys(red, (101.3, 101.5, 100.0, 100.3))                 # closed back under the red open
    assert "bull_kick" not in got


def test_the_teams_kicker_needs_the_open_over_the_10_and_20_ema():
    low = [(80.0, 80.5, 79.5, 80.0)] * 3                              # price far under the EMAs
    got, B = _keys(*low, (80.6, 81.0, 79.4, 79.6), (80.3, 81.5, 80.2, 81.2))
    k = B.n - 1
    assert B.S.o[k] < B.S.e20[k - 1] and "bull_kick" not in got


def test_a_loose_hammer_is_read_only_at_a_level():
    down = [(100.0 - i, 100.3 - i, 98.9 - i, 99.0 - i) for i in range(8)]   # a pullback to a 10-day low
    last = down[-1][3]
    ham = (last - 0.2, last + 0.3, last - 2.0, last + 0.1)            # lower wick ~74%, close in the top 20%
    got, B = _keys(*down, ham)
    assert "hammer" in got or "hammer_sh" in got
    up = [(100.0 + i, 101.3 + i, 99.9 + i, 101.0 + i) for i in range(12)]   # far over the 20 EMA, no 10-day low
    top = up[-1][3]
    loose = (top + 0.4, top + 1.0, top - 1.2, top + 0.6)              # lower wick 45-55%: only the loose shape
    got, B = _keys(*up, loose)
    k = B.n - 1
    assert B.S.l[k] > min(B.S.l[k - 10:k]) and abs(B.S.l[k] - B.S.e20[k - 1]) > CA.HAM_AT_ATR * B.a[k]
    assert "hammer" not in got


# ------------------------------------------------------------------------------------------------- fix 9: cycle state

def _series(n=120):
    return C.build(path((n, 60.0), start=50.0))


def test_the_cycle_state_names_the_turn_the_latest_stage_and_the_day():
    S = _series()
    k = S.n - 1
    pop = CY.Ev(k - 30, CY.POP, 55.0, "pop", k - 29, 0)
    xb = CY.Ev(k - 4, CY.XB, 58.0, "xb", k - 2, 0)
    ph = CY.Phase(True, k - 30, k, real=True)
    got = CY.state_line(S, {"phases": [ph], "events": [pop, xb]})
    assert got == "Wedge pop %s → EMA crossback, day 5" % CY._md(S, k - 30)
    assert CY.state_line(S, {"phases": [ph], "events": [pop]}) == "Wedge pop %s, day 31" % CY._md(S, k - 30)
    assert CY.state_line(S, {"phases": [ph], "events": []}) is None          # no dated turn in the leg: no state
    assert CY.state_line(S, {"phases": [], "events": [pop]}) is None


def test_the_wedge_drop_is_not_drawn_at_the_default_level(monkeypatch):
    S = _series()
    k = S.n - 1
    drop = CY.Ev(k - 5, CY.DROP, 59.0, "drop", k - 4, 0)
    pop = CY.Ev(k - 40, CY.POP, 54.0, "pop", k - 39, 0)
    monkeypatch.setattr(CY, "read", lambda S, first=None: {
        "now": ("Wedge drop", "line", "bear"), "phases": [CY.Phase(False, k - 5, k)], "shown": [pop, drop],
        "forming": [], "events": [pop, drop], "deduped": [pop, drop], "legs": []})
    monkeypatch.setattr(CY, "SENS_EXTRAS", False)
    res = CY.find(S, C.make_ctx(S, "TEST"))
    assert [m["label"] for m in res["marks"]] == ["Wedge pop"]
    assert [(m["label"], m["sens"]) for m in res["extra"]] == [("Wedge drop", 4)]


def test_cycle_now_state_is_checked_like_the_line():
    p = run()
    p["cycle_now"] = {"phase": "Up phase", "line": "holding", "tone": "bull", "state": "Wedge pop 3/20, day 4"}
    assert not [x for x in K.validate(p) if "cycle_now" in x]
    p["cycle_now"]["state"] = 7
    assert [x for x in K.validate(p) if "cycle_now.state" in x]


# ------------------------------------------------------------------------------------------------- fix 11: S/R ray

def test_an_old_level_ray_starts_inside_the_default_frame():
    rows = [(100.0, 101.0, 99.0, 100.0)] * 260
    rows[40] = (100.0, 101.0, 90.0, 95.0)                                         # a test 220 sessions back
    rows[200] = (100.0, 101.0, 90.2, 95.0)                                        # and one 60 sessions back
    S = C.build(dated(rows))
    k = S.n - 1
    lv = SR.Level(price=90.1, lo=90.0, hi=90.2, tests=[SR.Swing(40, 90.0, "L", 2, 2, 5), SR.Swing(200, 90.2, "L", 2, 2, 5)])
    lv.band = (90.0, 90.2)
    j = SR._ray_start(lv, S, k, 0)
    assert j >= k - SR.RAY_FRAME + 1 and j <= 200                                 # from its first test in the frame
    assert SR.RAY_FRAME == compose.DEFAULT_VIEW_BARS


# ------------------------------------------------------------------------------------------------- fix 11: frame

def _flag_payload(n_flag, name="Flag"):
    bars = BARS
    k = len(bars) - 1
    box = {"id": "pattern:f:box", "area": "pattern", "type": "box", "label": "%s %dd" % (name, n_flag), "sens": 1,
           "detail": {"name": name, "start": bars[k - n_flag]["t"], "current": True}}
    return {"bars": bars, "areas": {"pattern": [box]}}


def test_a_short_flag_is_framed_at_about_70_sessions_and_a_long_base_is_not():
    assert compose.default_view_bars(_flag_payload(12)) == compose.SHORT_VIEW_BARS == 70
    assert compose.default_view_bars(_flag_payload(12, "Falling wedge")) == 70
    assert compose.default_view_bars(_flag_payload(40)) >= compose.DEFAULT_VIEW_BARS              # 8 weeks: no
    assert compose.default_view_bars(_flag_payload(12, "Flat base")) == compose.DEFAULT_VIEW_BARS  # not a flag


# ------------------------------------------------------------------------------------------------- fix 12: plan

def _support(lo, hi, kind="holding"):
    return {"id": "sr:%.2f" % lo, "area": "sr", "type": "band", "role": "support", "lo": lo, "hi": hi,
            "price": (lo + hi) / 2, "detail": {"structural": kind}}


def test_a_structure_stop_is_never_over_the_tight_stop():
    pay = {"areas": {"sr": [_support(34.70, 35.10), _support(31.90, 32.40)], "pattern": []}}
    st = PL.find_structure(pay, trigger=36.0, tight=33.66, close=35.5, e20=None)
    assert st is not None and st["price"] < 33.66 and abs(st["price"] - 31.90) < 1e-9   # the next one under it
    pay = {"areas": {"sr": [_support(34.70, 35.10)], "pattern": []}}
    assert PL.find_structure(pay, trigger=36.0, tight=33.66, close=35.5, e20=None) is None   # the tight stop alone
    pay = {"areas": {"sr": [_support(32.80, 33.20)], "pattern": []}}
    st = PL.find_structure(pay, trigger=36.0, tight=33.66, close=35.5, e20=None)
    assert st is not None and abs(st["price"] - 32.80) < 1e-9                          # already under: unchanged
    st = PL.find_structure({"areas": {"sr": [], "pattern": []}}, trigger=36.0, tight=33.66, close=35.5, e20=34.5)
    assert st is None                                                                  # a 20 EMA over the tight stop
    st = PL.find_structure({"areas": {"sr": [], "pattern": []}}, trigger=36.0, tight=33.66, close=35.5, e20=33.0)
    assert st is not None and st["price"] == 33.0
