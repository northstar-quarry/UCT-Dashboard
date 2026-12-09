"""Chart IQ r17 STRUCTURES round (v6.16): recognition and naming of chart structures, each rule from both sides, on
SYNTHETIC bars and hand-built patterns only (no bars.db, no real market data, no ledger data; the repo is public).

  S1  the bear side: a bear flag at the right edge (a sharp drop, a shallow bounce on a rising floor, price weak) is
      named "Bear flag" (role bear); a bounce that retraced most of the drop, or no drop at all, is not; a bearish
      second beside a bullish base is a different read and ships at the default level (same-role seconds stay level 4)
  S2  reverted (gate: no target structure moved; see the revert commit)
  S3  a W at the right edge (second low in the last 5 weeks, price over its midpoint) is found from the latest left high
      and beats a falling wedge / descending triangle laid on the same lows; a deep undercut or price under the
      midpoint is no edge W; a W may follow a shallower advance when its left high is near the 52-week high
  S4  a 4-session flag's floor is laid on its own lows (only a flag under 4 sessions reaches back to the pole's
      last lows); the per-session pennant slope test was measured and dropped (gate: it moved bull flags to pennant)
  S5  a right-edge flag that starts at a cup's rim, stays in its upper half and gives back <= 15% is the cup's HANDLE:
      one "Cup w/ handle" (pivot = the handle high); a deeper pullback is no handle
  S6  candle precedence: a kicker outranks the other team words and a plain gap reading of its bar (the rest by
      score), and a pattern setup marker never takes a candle's label (both are drawn)
  S7  a failed breakout: the first close 3%+ back under the pivot within 15 sessions of the breakout is a dated
      "Failed breakout" marker (role bear); a 2% dip, or a 3% one 20 sessions later, is not
  S8  an inferred report gap prints PEG / ER Gapper (never "EP") when 2+ earlier reactions sit ~63 sessions apart in a
      chain before it (hover: "inferred"); one earlier reaction, or reactions off the quarterly spacing, print nothing
  S9  new words: Slingshot (a close over the 4-EMA of the highs after 3+ closes under it, uptrend only), 3 weeks tight
      (3 weekly closes within 1.5% after a 20%+ advance; loose weeks are not), gap types on the band (Breakaway gap
      out of a tight range, held; a filled one is not) and a dated Exhaustion gap marker (a gap after a run filled
      within 5 sessions; one that held is not); every word passes the label rules (<= 18 characters, no %, x, dates).
      S9 gate: Slingshot, Exhaustion gap and the gap-type words are measured and switched OFF (false names), 3 weeks
      tight is on
  S10 the base ladder: a 4-week range <= 15% deep after an advance is a flat base, not a flag (a deeper one is not);
      an old high never cleared no longer hides the later pullbacks of an ascending base; the third pullback's low may
      sit within 1% under the second's (more is not ascending); a VCP's first contraction starts at the left high
      even when a lower swing high sits within 3 sessions of it
  R   (rotation re-check) on a pinned tape Slingshot and 3 weeks tight are dropped like every setup; the word-room
      rule (words only in the default level's free room) is measured and off (WORD_ROOM None), tested when set
"""
from __future__ import annotations

import dataclasses
import datetime
import math

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose as CO
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import pattern as P


# ---- fixtures -------------------------------------------------------------------------------------------------------
def _dates(n):
    d, out = datetime.date(2022, 1, 3), []
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += datetime.timedelta(days=1)
    return out


def _path(*legs, start):
    """Closes along straight legs: _path((100, 150), (92, 8), start=50) = 50 -> 100 in 150 bars, then -> 92 in 8."""
    xs = [float(start)]
    for target, n in legs:
        a = xs[-1]
        xs += [a + (target - a) * (i + 1) / n for i in range(n)]
    return xs


def _bars(closes, vol=1e6, spread=0.006, over=None):
    ds = _dates(len(closes))
    out = []
    for i, c in enumerate(closes):
        c = c * (1 + 0.002 * math.sin(i * 1.7))
        o = out[-1]["c"] if out else c
        b = {"t": ds[i], "o": o, "c": c, "h": max(o, c) * (1 + spread), "l": min(o, c) * (1 - spread), "v": vol}
        b.update((over or {}).get(i, {}))
        out.append(b)
    return out


def _series(bars):
    S = C.build(C.clean(bars))
    return S, C.make_ctx(S, "FIX")


def _run(bars):
    S, ctx = _series(bars)
    return S, ctx, P.find(S, ctx)


def _valid(S, ctx, res):
    dates = {b["t"] for b in S.bars}
    for m in res["marks"] + res.get("extra", []):
        assert K.validate_mark(m, ctx.asof, dates) == [], m


def _cx(S):
    return P._Ctx(S, P.swings(S), False, [])


# ---- S1 the bear side ------------------------------------------------------------------------------------------------
BEAR = _path((100, 150), (74, 12), (81, 9), start=50)        # a 26% drop in 12 sessions, a 9-session bounce (27%)


def test_s1_a_bear_flag_is_named_after_a_sharp_drop_and_a_shallow_bounce():
    S, ctx = _series(_bars(BEAR))
    f = P._edge_bear_flag(_cx(S))
    assert f is not None and f.name == "Bear flag" and f.role == "bear"
    assert f.pivot < S.c[S.n - 1] and len(f.lines) == 2
    S, ctx, res = _run(_bars(BEAR))
    _valid(S, ctx, res)
    labs = [m["label"] for m in res["marks"]]
    assert any(lb.startswith("Bear flag") for lb in labs), labs
    m = next(m for m in res["marks"] if m["label"].startswith("Bear flag"))
    assert m["role"] == "bear" and "breakdown level" in m["hover"]["text"]
    assert K.validate_mark(m, ctx.asof, {b["t"] for b in S.bars}) == []


def test_s1_a_bounce_that_retraced_most_of_the_drop_is_not_a_bear_flag():
    bars = _bars(_path((100, 150), (74, 12), (94, 9), start=50))     # 77% retrace: a V, not a flag
    S, _ = _series(bars)
    assert P._edge_bear_flag(_cx(S)) is None


def test_s1_a_shallow_pullback_is_not_a_bear_flag():
    bars = _bars(_path((100, 150), (94, 12), (96, 9), start=50))     # a 6% dip: no pole
    S, _ = _series(bars)
    assert P._edge_bear_flag(_cx(S)) is None


def test_s1_a_bear_flag_needs_weak_price(monkeypatch):
    S, _ = _series(_bars(BEAR))
    assert P._weak(S, S.n - 1)                                        # under the 21 EMA after the drop
    S2, _ = _series(_bars(_path((100, 150), start=50)))
    assert not P._weak(S2, S2.n - 1)                                  # a steady advance is not weak
    monkeypatch.setattr(P, "_weak", lambda S, k: False)
    assert P._edge_bear_flag(_cx(S)) is None                          # the same drop and bounce, price not weak


def _pat(name, role, k0, k1, pivot):
    p = P.Pattern(name=name, k0=k0, k1=k1, top=pivot * 1.05, pivot=pivot, pivot_k=k0, low=pivot * 0.9, low_k=k0 + 1,
                  long=False, role=role)
    p.path = [(k0, pivot), (k1, pivot)]
    p.pts = [(k0, pivot), (k1, pivot)]
    p.pts2 = [(k0, pivot * 0.9), (k1, pivot * 0.9)]
    return p


def _read_stub(cur, second):
    return lambda S, ctx: {"cur": cur, "hist": [], "events": [], "setup": None, "downtrend": False, "stage4": False,
                           "note": None, "prior": None, "all": [], "second": second, "hist_extra": [],
                           "down_far": None}


def test_s1_a_bearish_second_beside_a_bullish_base_ships_at_the_default_level(monkeypatch):
    S, ctx = _series(_bars(_path((100, 150), (90, 30), start=50)))
    n = S.n
    cur = _pat("Asc. triangle", "bull", n - 30, n - 1, 100.0)
    sec = _pat("Rising wedge", "bear", n - 28, n - 1, 92.0)
    monkeypatch.setattr(P, "read", _read_stub(cur, sec))
    res = P.find(S, ctx)
    assert any(m["label"].startswith("Rising wedge") for m in res["marks"])
    assert not any(m["label"].startswith("Rising wedge") for m in res["extra"])


def test_s1_a_same_role_second_over_the_same_span_stays_level_4(monkeypatch):
    S, ctx = _series(_bars(_path((100, 150), (90, 30), start=50)))
    n = S.n
    cur = _pat("Asc. triangle", "bull", n - 30, n - 1, 100.0)
    sec = _pat("Falling wedge", "bull", n - 28, n - 1, 98.0)
    monkeypatch.setattr(P, "read", _read_stub(cur, sec))
    res = P.find(S, ctx)
    assert not any(m["label"].startswith("Falling wedge") for m in res["marks"])
    assert any(m["label"].startswith("Falling wedge") and m["sens"] == 4 for m in res["extra"])


def test_s1_bear_flag_is_in_the_label_vocabulary():
    assert C.label_ok("pattern", "Bear flag 6d") == []
    assert C.label_ok("pattern", "Bear flag 3w") == []


# ---- S3 double bottom priority ---------------------------------------------------------------------------------------
W_EDGE = [(100, 150), (85, 12), (95, 10), (84.5, 12), (92, 6)]


def test_s3_a_recent_w_at_the_right_edge_is_the_read():
    S, ctx = _series(_bars(_path(*W_EDGE, start=50)))
    w = P._edge_double_bottom(_cx(S))
    assert w is not None and w.name == "Double bottom" and w.state == "forming"
    S, ctx, res = _run(_bars(_path(*W_EDGE, start=50)))
    _valid(S, ctx, res)
    assert res["marks"][0]["label"].startswith("Double bottom")


def test_s3_a_deep_undercut_or_price_under_the_midpoint_is_no_edge_w():
    S, _ = _series(_bars(_path((100, 150), (85, 12), (95, 10), (74, 12), (80, 6), start=50)))
    assert P._edge_double_bottom(_cx(S)) is None                     # a 12% undercut is a new low
    S, _ = _series(_bars(_path((100, 150), (85, 12), (95, 10), (84.5, 12), (86, 6), start=50)))
    assert P._edge_double_bottom(_cx(S)) is None                     # still in the lower half of the W


def test_s3_the_w_beats_a_wedge_only_when_the_floor_runs_through_its_lows():
    S, _ = _series(_bars(_path(*W_EDGE, start=50)))
    w = P._edge_double_bottom(_cx(S))
    a, _, b = w._w
    on = _pat("Falling wedge", "bull", a[0] - 5, S.n - 1, 96.0)
    on.lines = [[(a[0] - 5, 100.0), (S.n - 1, 96.0)], [(a[0], S.l[a[0]]), (b[0], S.l[b[0]])]]
    off = _pat("Falling wedge", "bull", a[0] - 5, S.n - 1, 96.0)
    off.lines = [[(a[0] - 5, 100.0), (S.n - 1, 96.0)], [(a[0], S.l[a[0]] - 10), (b[0], S.l[b[0]] - 10)]]
    assert P._floor_on(on, [a[0], b[0]], S)
    assert not P._floor_on(off, [a[0], b[0]], S)


def test_s3_near_the_52_week_high_both_sides():
    S, _ = _series(_bars(_path((100, 150), (85, 40), start=50)))
    assert P._near_52w(S, S.n - 1)                                   # 15% under the high
    S, _ = _series(_bars(_path((100, 150), (60, 40), start=50)))
    assert not P._near_52w(S, S.n - 1)                               # 40% under it


# ---- S4 pennant: a 4-session flag's floor is its own ----------------------------------------------------------------
def _pole_flag(n_flag):
    """A 40% pole whose last low sits at the flag's level, then a flag of n_flag sessions with rising lows."""
    closes = _path((100, 150), (140, 10), start=50) + [139.0 - 0.5 * i + (i % 2) * 1.2 for i in range(n_flag)]
    S, _ = _series(_bars(closes))
    hk = max(range(S.n - n_flag - 3, S.n), key=lambda j: S.h[j])
    return S, hk


def test_s4_a_four_session_flag_floor_starts_inside_the_flag():
    S, hk = _pole_flag(4)
    assert S.n - 1 - hk >= P.EF_FLOOR_SHORT - 1
    f = P._flag_floor(S, hk, S.n - 1)
    assert f is None or f[0] >= hk


def test_s4_the_shortest_flags_may_still_reach_back():
    assert P.EF_FLOOR_SHORT == 4 and P.EF_FLOOR_BACK > 0


# ---- S5 cup with handle from the edge flag ---------------------------------------------------------------------------
def test_s5_an_edge_flag_at_the_cup_rim_is_its_handle():
    S, ctx, res = _run(_bars(_path((100, 150), (80, 25), (80.5, 12), (101, 25), (95, 6), start=50)))
    _valid(S, ctx, res)
    m = res["marks"][0]
    assert m["label"].startswith("Cup w/ handle"), [x["label"] for x in res["marks"]]
    assert m["detail"]["handle"] is not None
    assert not any(x["label"].startswith("Flag") for x in res["marks"])


def test_s5_a_deep_pullback_at_the_rim_is_no_handle():
    S, ctx, res = _run(_bars(_path((100, 150), (80, 25), (80.5, 12), (101, 25), (86, 6), start=50)))
    assert not any(x["label"].startswith("Cup w/ handle") for x in res["marks"])


def test_s5_no_flag_no_handle():
    S, _ = _series(_bars(_path((100, 150), (80, 25), (80.5, 12), (101, 25), (95, 6), start=50)))
    assert P._cup_with_edge_handle(_cx(S), [], None) is None


# ---- S6 candle precedence --------------------------------------------------------------------------------------------
from api.services.chart_iq.v6 import candle as CA  # noqa: E402


def _cdl(rows, n=40):
    fill = [((99.6, 101.0, 99.0, 100.4) if i % 2 == 0 else (100.4, 101.0, 99.0, 99.6)) for i in range(n)]
    out, day = [], datetime.date(2025, 1, 2)
    for o, h, l, c in fill + rows:
        while day.weekday() >= 5:
            day += datetime.timedelta(days=1)
        out.append({"t": day.isoformat(), "o": o, "h": h, "l": l, "c": c, "v": 1e6})
        day += datetime.timedelta(days=1)
    return CA.Chart(C.build(out))


def _decline(c0=100.0, n=10, step=1.0):
    rows, c = [], c0
    for _ in range(n):
        o, c = c, c - step
        rows.append((o, o + 0.2, c - 0.2, c))
    return rows


def test_s6_an_oops_that_also_engulfs_reads_the_stronger_of_the_two():
    B = _cdl(_decline() + [(90.6, 91.0, 89.6, 89.8), (89.2, 91.0, 89.0, 90.95)])
    k = B.n - 1
    assert {"oops", "bull_engulf"} <= {s_[0] for s_ in CA.shapes(B, k)}
    last = [x for x in CA.candidates(B, 30) if x["k"] == k]
    assert last and last[0]["name"] in ("oops", "bull_engulf")


def test_s6_an_engulfing_without_an_oops_stays_engulfing():
    B = _cdl(_decline() + [(90.6, 91.0, 89.6, 89.8), (89.7, 91.0, 89.5, 90.95)])     # opened inside the prior range
    k = B.n - 1
    assert "oops" not in {s_[0] for s_ in CA.shapes(B, k)}
    last = [x for x in CA.candidates(B, 30) if x["k"] == k]
    assert last and last[0]["name"] == "bull_engulf"


def test_s6_the_kicker_outranks_the_other_team_words():
    r = CA.TEAM_RANK
    assert r["bull_kick"] < min(r[k] for k in ("oops", "unr", "bull_engulf", "hammer"))
    assert r["oops"] == r["bull_engulf"] == r["hammer"]                 # the rest by score
    assert set(CA.KICK_OVER) == {"gap_go", "gap_up", "gap_down"}


def _m(area, typ, label, d0, mid, pri=50):
    return {"id": mid, "area": area, "type": typ, "label": label, "d0": d0, "priority": pri, "role": "bull",
            "yields_to": []}


def test_s6_a_setup_marker_never_takes_a_candles_label():
    areas = {a: [] for a in C.AREAS}
    areas["pattern"] = [_m("pattern", "marker", "UnR", "2025-03-03", "pattern:unr", 82)]
    areas["candle"] = [_m("candle", "marker", "Oops reversal", "2025-03-03", "candle:oops", 70)]
    CO.c5_labels(areas, None, [])
    assert "pattern:unr" not in (areas["candle"][0].get("yields_to") or [])


def test_s6_a_cycle_label_on_the_bar_still_takes_the_candles_label():
    areas = {a: [] for a in C.AREAS}
    areas["gap"] = [_m("gap", "band", "Gap 3/3", "2025-03-03", "gap:1", 60)]
    areas["candle"] = [_m("candle", "marker", "Oops reversal", "2025-03-03", "candle:oops", 70)]
    CO.c5_labels(areas, None, [])
    assert "gap:1" in (areas["candle"][0].get("yields_to") or [])

# ---- S7 failed breakout marker ---------------------------------------------------------------------------------------
def _bo(after):
    """An advance, a flat stretch under 100, a breakout to 103 and then `after` legs."""
    closes = _path((98, 150), (99, 20), (103, 3), *after, start=50)
    S, ctx = _series(_bars(closes))
    p = _pat("Flat base", "bull", 151, 170, 100.0)
    p.bk = next(j for j in range(170, S.n) if S.c[j] > 100.0)
    return S, ctx, p


def test_s7_a_close_3pct_under_the_pivot_soon_after_the_breakout_is_a_failed_breakout():
    S, ctx, p = _bo([(96, 6), (95.5, 3)])
    f = P._failed_breakout(S, [p])
    assert f is not None and S.c[f["k"]] <= 97.0 and f["k"] - f["bk"] <= P.FB_WINDOW
    m = P._failed_mark(S, ctx, f)
    assert m["label"] == "Failed breakout" and m["role"] == "bear"
    assert K.validate_mark(m, ctx.asof, {b["t"] for b in S.bars}) == []


def test_s7_a_failure_price_closed_back_over_is_level_4():
    S, _, p = _bo([(96, 6), (95.5, 3), (102, 3)])                  # failed, then reclaimed the pivot
    f = P._failed_breakout(S, [p])
    assert f is not None and f["reclaimed"]
    S, _, p = _bo([(96, 6), (95.5, 3)])
    assert P._failed_breakout(S, [p])["reclaimed"] is False


def test_s7_a_shallow_dip_or_a_late_one_is_no_failed_breakout():
    S, _, p = _bo([(98.2, 6), (98.5, 3)])                         # 2% under: a squat, not a failure
    assert P._failed_breakout(S, [p]) is None
    S, _, p = _bo([(104, 17), (96, 3)])                           # back under 3%, but 20 sessions after the breakout
    assert P._failed_breakout(S, [p]) is None


# ---- S8 PEG / ER Gapper from the quarterly rhythm --------------------------------------------------------------------
from api.services.chart_iq.v6 import gap as G  # noqa: E402


def _quarterly(gaps, n=260):
    ds, out, c = _dates(n), [], 50.0
    for i in range(n):
        o = c * 1.07 if i in gaps else c
        c2 = o * (1.004 if i in gaps else 1 + 0.002 * math.sin(i * 1.3))
        out.append({"t": ds[i], "o": o, "c": c2, "h": max(o, c2) * 1.005, "l": min(o, c2) * 0.995,
                    "v": 5e6 if i in gaps else 1e6})
        c = c2
    return out


def _events_of(bars):
    S, ctx = _series(bars)
    return S, ctx, [m for m in G.find(S, ctx)["marks"] if (m.get("detail") or {}).get("event")]


def test_s8_a_gap_with_two_earlier_quarterly_reactions_prints_its_word():
    S, ctx, ev = _events_of(_quarterly({100, 163, 226}))
    assert len(ev) == 1 and ev[0]["detail"]["event"] in ("PEG", "ER Gapper")
    assert ev[0]["d0"] == S.t(226) and ev[0]["detail"]["er_source"] == "inferred"
    assert "inferred" in ev[0]["hover"]["text"] and C.check(ev[0]["hover"]["text"]) == []
    pm = [m for m in P.find(S, ctx)["marks"] if m["label"] in ("PEG", "ER Gapper") and m["d0"] == S.t(226)]
    assert pm, "the pattern area's catalyst marker reads the same rule"


def test_s8_the_hve_word_stays_on_its_day():
    bars = _quarterly({100, 163, 226})
    bars[226]["v"] = 9e6                                              # the report gap is also the highest volume
    S, ctx, ev = _events_of(bars)
    m = next(x for x in ev if x["d0"] == S.t(226))
    assert m["detail"]["event"] == "HVE"
    bars = _quarterly({100, 163, 226})
    S, ctx, ev = _events_of(bars)
    assert next(x for x in ev if x["d0"] == S.t(226))["detail"]["event"] in ("PEG", "ER Gapper")


def test_s8_one_earlier_reaction_or_an_off_rhythm_chain_prints_nothing():
    _, _, ev = _events_of(_quarterly({163, 226}))
    assert not [m for m in ev if m["detail"]["event"] in ("PEG", "ER Gapper")]
    _, _, ev = _events_of(_quarterly({60, 163, 226}))
    assert not [m for m in ev if m["detail"]["event"] in ("PEG", "ER Gapper")]
    assert G.quarterly_rhythm([100, 163], 226) and not G.quarterly_rhythm([163], 226)


# ---- S9 new names ----------------------------------------------------------------------------------------------------
def test_s9_slingshot_in_an_uptrend_not_in_a_downtrend():
    S, _ = _series(_bars(_path((100, 200), (97, 4), (101, 1), start=50)))
    assert P._slingshot(S, C.ema(S.c, 21)) == S.n - 1
    S, _ = _series(_bars(_path((100, 150), (60, 60), (57, 4), (60, 1), start=50)))
    assert P._slingshot(S, C.ema(S.c, 21)) is None


def test_s9_three_weeks_tight_needs_tight_weekly_closes_after_an_advance():
    tight = _path((80, 150), (100, 20), start=50) + [100 + 0.3 * math.sin(i) for i in range(15)]
    S, _ = _series(_bars(tight, spread=0.003))
    got = P._three_weeks_tight(S)
    assert got is not None and got[1] == S.n - 1
    loose = _path((80, 150), (100, 20), start=50) + [100 + 4 * math.sin(i / 2) for i in range(15)]
    S, _ = _series(_bars(loose, spread=0.003))
    assert P._three_weeks_tight(S) is None


def _gap_bars(pre, jump, after, vol=1.8e6):
    out = _bars(pre)
    ds = _dates(len(pre) + 1 + len(after))
    o = out[-1]["c"] * jump
    c = o * 1.01
    out.append({"t": ds[len(pre)], "o": o, "c": c, "h": c * 1.005, "l": o * 0.998, "v": vol})
    prev = c
    for i, x in enumerate(after):
        cc = c * x
        out.append({"t": ds[len(pre) + 1 + i], "o": prev, "c": cc, "h": max(prev, cc) * 1.004,
                    "l": min(prev, cc) * 0.996, "v": 1e6})
        prev = cc
    return out


def test_s9_a_breakaway_gap_is_named_on_its_band_and_a_filled_one_is_not(monkeypatch):
    pre = _path((100, 150), (100, 60), start=50)
    S, ctx = _series(_gap_bars(pre, 1.06, [1.01, 1.02, 1.03]))
    assert G.gap_type(S, len(pre), True) == "Breakaway gap"
    assert G.GAP_TYPES_ON is False                                    # S9 gate: measured, off pending the owner
    m = next(m for m in G.find(S, ctx)["marks"] if m["d0"] == S.t(len(pre)))
    assert m["detail"]["gap_type"] is None
    monkeypatch.setattr(G, "GAP_TYPES_ON", True)
    m = next(m for m in G.find(S, ctx)["marks"] if m["d0"] == S.t(len(pre)))
    assert m["label"].startswith("Breakaway gap") and m["detail"]["gap_type"] == "Breakaway gap"
    assert C.label_ok("gap", m["label"]) == [] and K.validate_mark(m, ctx.asof, {b["t"] for b in S.bars}) == []
    S, _ = _series(_gap_bars(pre, 1.06, [0.99, 0.93, 0.92]))
    assert G.gap_type(S, len(pre), True) is None


def test_s9_an_exhaustion_gap_fills_fast_after_a_run(monkeypatch):
    pre = _path((70, 150), (100, 20), start=50)
    S, ctx = _series(_gap_bars(pre, 1.06, [0.97, 0.94, 0.92]))
    assert G.exhaustion_gaps(S) and G.exhaustion_gaps(S)[-1][0] == len(pre)
    assert P.EXHAUSTION_ON is False and not [m for m in P.find(S, ctx)["marks"] if m["label"] == "Exhaustion gap"]
    monkeypatch.setattr(P, "EXHAUSTION_ON", True)
    res = P.find(S, ctx)
    m = next(m for m in res["marks"] if m["label"] == "Exhaustion gap")
    assert m["role"] == "bear" and m["d0"] == S.t(len(pre))
    S, _ = _series(_gap_bars(pre, 1.06, [1.01, 1.02, 1.03]))
    assert G.exhaustion_gaps(S) == []


def test_s9_every_new_word_passes_the_label_rules():
    for w in ("Slingshot", "3 weeks tight", "Exhaustion gap", "Failed breakout"):
        assert C.label_ok("pattern", w) == [] and len(w) <= C.LABEL_MAX
    for w in ("Breakaway gap", "Runaway gap", "Island"):
        assert C.label_ok("gap", C.gap_label(w, "2025-11-24")) == []
    assert C.check("Exhaustion gap") == [] and C.check("Slingshot") == []


# ---- S10 base ladder -------------------------------------------------------------------------------------------------
def _range(depth, n=21):
    return _path((100, 150), start=50) + [100 * (1 - depth / 2) + 100 * depth / 2 * math.cos(2 * math.pi * i / 10)
                                          for i in range(n)]


def test_s10_a_four_week_shallow_range_after_an_advance_is_a_flat_base():
    S, ctx, res = _run(_bars(_range(0.08)))
    _valid(S, ctx, res)
    assert res["marks"][0]["label"].startswith("Flat base"), [m["label"] for m in res["marks"]]


def test_s10_a_deeper_four_week_range_is_not_a_flat_base():
    S, ctx, res = _run(_bars(_range(0.20)))
    assert not any(m["label"].startswith("Flat base") for m in res["marks"])


def test_s10_an_old_high_never_cleared_does_not_hide_later_pullbacks():
    S, _ = _series(_bars(_path((150, 100), (60, 60), (80, 20), (72, 8), (88, 15), (80, 8), (95, 15), start=50)))
    pulls = P._pullbacks(_cx(S))
    assert len([x for x in pulls if x["k0"] > 160]) >= 2
    assert all(x["end"] is not None for x in pulls[:-1])


def _pull(k0, hi, lo, end):
    return {"k0": k0, "hi": hi, "lo": lo, "lk": k0 + 3, "end": end, "depth": 1 - lo / hi}


def test_s10_ascending_base_third_low_within_one_pct_of_the_second(monkeypatch):
    S, _ = _series(_bars(_path((100, 260), start=40)))
    cx = _cx(S)
    monkeypatch.setattr(P, "_prior_ok", lambda cx_, k: True)
    base = [_pull(150, 80.0, 70.0, 165), _pull(175, 88.0, 77.0, 190), _pull(200, 94.0, 76.5, 215)]
    assert P._ascending(cx, base)                                   # 76.5 is within 1% under 77.0
    worse = [_pull(150, 80.0, 70.0, 165), _pull(175, 88.0, 77.0, 190), _pull(200, 94.0, 75.0, 215)]
    assert not P._ascending(cx, worse)                              # 2.6% under: not ascending


# ---- rotation re-check fixes -----------------------------------------------------------------------------------------
def _busy_stub(S, with_setup):
    n = S.n
    cur = _pat("Asc. triangle", "bull", n - 30, n - 1, 100.0)
    setup = {"k": n - 1, "name": "UnR", "why": "Undercut the swing low.", "trigger": S.h[n - 1], "invalid": S.l[n - 1]}
    def rd(S_, ctx_):
        r = _read_stub(cur, None)(S_, ctx_)
        r.update(setup=setup if with_setup else None, failed_bo={"k": n - 2, "bk": n - 6, "pivot": 101.0, "name": "Flag"},
                 slingshot=n - 1)
        return r
    return rd


def test_r_no_room_rule_by_default():
    assert P.WORD_ROOM is None


def test_r_word_marks_take_only_free_room(monkeypatch):
    S, ctx = _series(_bars(_path((100, 150), (90, 30), start=50)))
    monkeypatch.setattr(P, "SLINGSHOT_ON", True)
    monkeypatch.setattr(P, "WORD_ROOM", 3)
    monkeypatch.setattr(P, "read", _busy_stub(S, True))
    res = P.find(S, ctx)
    labs = [m["label"] for m in res["marks"]]
    assert "Slingshot" in labs and "Failed breakout" not in labs           # shape, UnR, Slingshot = 3 units
    assert any(m["label"] == "Failed breakout" and m["sens"] == 4 for m in res["extra"])


def test_r_word_marks_show_when_there_is_room(monkeypatch):
    S, ctx = _series(_bars(_path((100, 150), (90, 30), start=50)))
    monkeypatch.setattr(P, "SLINGSHOT_ON", True)
    monkeypatch.setattr(P, "WORD_ROOM", 3)
    monkeypatch.setattr(P, "read", _busy_stub(S, False))
    labs = [m["label"] for m in P.find(S, ctx)["marks"]]
    assert "Failed breakout" in labs and "Slingshot" in labs


def test_r_a_pinned_tape_drops_the_new_setup_words(monkeypatch):
    monkeypatch.setattr(C, "pinned", lambda h, l: {"adr": 0.4, "range": 1.5})
    mk = lambda kind, lab: {"id": "pattern:" + kind, "area": "pattern", "type": "marker" if kind != "3wt" else "line",
                            "label": lab, "detail": {"kind": kind}}
    areas = {"pattern": [mk("slingshot", "Slingshot"), mk("3wt", "3 weeks tight"), mk("exhaustion gap", "Exhaustion gap")]}
    CO.c16_pinned(areas, type("S", (), {"h": [], "l": []})(), [])
    assert [m["label"] for m in areas["pattern"]] == ["Exhaustion gap"]
