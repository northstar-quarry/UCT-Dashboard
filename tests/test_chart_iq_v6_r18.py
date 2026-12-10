"""Chart IQ r18 (v6.17): the weakest structures of the r16 library, each rule from both sides, on SYNTHETIC bars only
(no bars.db, no real market data, no ledger data; the repo is public).

  S1  a rising wedge (both rails rising, the floor faster, converging) on the coarse swings is named "Rising wedge"
      (role bear, breakdown level = the floor) and drawn beside the bull read; parallel rising rails (a channel) and a
      flat top over rising lows (an ascending triangle) are not
  S2  a head and shoulders top on the coarse swings (head 3%+ over shoulders within 10%, price at the neckline) is
      named "H&S top"; three equal highs (a triple top) are not; the inverse form names "Inverse H&S"
  S3  a flag whose regression lines through its highs fall and through its lows rise, converging, is a "Pennant"; a
      falling flag with parallel rails stays "Flag"
  S5  (measured and OFF: BF_UP_POLE 0) at 3, over the 200-day a bear flag needs a pole whose second half takes 3+ sessions: a one-day flush is no pole; the
      same flush under the 200-day, or a steady 12-session drop, still is
  S6  a "Flat base" whose reported depth (from the higher of its left high and pivot) is over 15% is a Consolidation
"""
from __future__ import annotations

import datetime
import math

from api.services.chart_iq.v6 import common as C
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
    xs = [float(start)]
    for target, n in legs:
        a = xs[-1]
        xs += [a + (target - a) * (i + 1) / n for i in range(n)]
    return xs


def _bars(closes, vol=1e6, spread=0.006):
    ds = _dates(len(closes))
    out = []
    for i, c in enumerate(closes):
        c = c * (1 + 0.002 * math.sin(i * 1.7))
        o = out[-1]["c"] if out else c
        out.append({"t": ds[i], "o": o, "c": c, "h": max(o, c) * (1 + spread), "l": min(o, c) * (1 - spread), "v": vol})
    return out


def _series(bars):
    S = C.build(C.clean(bars))
    return S, C.make_ctx(S, "FIX")


def _cx(S):
    return P._Ctx(S, P.swings(S), False, [])


def _valid(S, ctx, res):
    dates = {b["t"] for b in S.bars}
    for m in res["marks"] + res.get("extra", []):
        assert K.validate_mark(m, ctx.asof, dates) == [], m


# an advance, then swings whose highs rise 5% and lows 11% over 12 weeks
RISING_WEDGE = _path((100, 150), (96, 8), (108, 12), (101, 12), (112, 12), (106, 12), (115, 12), (111, 10), (116, 8),
                     (113, 5), start=50)
RISING_CHANNEL = _path((100, 150), (94, 10), (108, 12), (102, 12), (116, 12), (110, 12), (124, 12), (118, 12),
                       (132, 12), (127, 6), start=50)
ASC_TRIANGLE = _path((100, 150), (92, 8), (110, 12), (98, 12), (110.5, 12), (102, 12), (110, 12), (105, 10),
                     (110.2, 8), (107, 5), start=50)
HS_TOP = _path((100, 150), (92, 10), (108, 12), (93, 12), (101, 10), (93.5, 6), start=50)
TRIPLE_TOP = _path((100, 150), (92, 10), (100.5, 12), (93, 12), (100, 10), (93.5, 6), start=50)
INV_HS = _path((100, 150), (70, 40), (80, 10), (72, 8), (81, 8), (64, 10), (81, 12), (72, 8), (80, 6), start=50)
PENNANT = _path((80, 150), (100, 10), (94, 2), (98.5, 2), (95.5, 2), (97.6, 2), (96.3, 2), start=50)
FALLING_FLAG = _path((80, 150), (100, 10), (97, 2), (98.5, 2), (95, 2), (96.5, 2), (93.5, 2), start=50)


# ---- S1 rising wedge ------------------------------------------------------------------------------------------------
def test_s1_coarse_swings_alternate_and_end_at_the_last_extreme():
    S, _ = _series(_bars(RISING_WEDGE))
    sw = P._coarse_swings(S, 160)
    assert len(sw) >= 6
    assert all(a[2] != b[2] for a, b in zip(sw, sw[1:]))
    assert all(a[0] < b[0] for a, b in zip(sw, sw[1:]))
    assert sw[-1][0] <= S.n - 1


def test_s1_a_rising_wedge_is_named_with_its_floor_as_the_breakdown_level():
    S, _ = _series(_bars(RISING_WEDGE))
    w = P._rising_wedge(_cx(S))
    assert w is not None and w.name == "Rising wedge" and w.role == "bear"
    assert len(w.lines) == 2 and w.pivot < S.c[S.n - 1]
    (a0, u0), (a1, u1) = w.lines[0]
    (b0, d0), (b1, d1) = w.lines[1]
    assert u1 > u0 and d1 > d0                                   # both rails rise
    assert (d1 - d0) / (b1 - b0) > (u1 - u0) / (a1 - a0)          # the floor faster: they converge
    assert any("floor rises faster" in f for f in w.facts)


def test_s1_the_wedge_starts_at_its_lowest_swing_low(monkeypatch):
    S, _ = _series(_bars(RISING_WEDGE))
    w = P._rising_wedge(_cx(S))
    real = P._coarse_swings(S, P.RW_LOOK)
    lows = [q for q in real if q[2] == "L"]
    # a higher low and a high before the wedge's low (the end of a slide into it) enter the swing window
    k = lows[-3][0]
    fake = [q for q in real if q[0] < k - 12] + [(k - 12, lows[-3][1] * 1.08, "L"), (k - 6, lows[-3][1] * 1.12, "H")] +         [q for q in real if q[0] >= k]
    monkeypatch.setattr(P, "_coarse_swings", lambda S_, back: fake)
    monkeypatch.setattr(P, "RW_PIVOTS", P.RW_PIVOTS + 2)
    w2 = P._rising_wedge(_cx(S))
    assert w2 is not None and w2.k0 == w.k0 and S.l[w2.k0] <= min(S.l[w2.k0:]) + 1e-9
    monkeypatch.setattr(P, "RW_FROM_LOW", False)
    w3 = P._rising_wedge(_cx(S))
    assert w3 is None or w3.k0 != w.k0


def test_s1_parallel_rising_rails_are_no_wedge():
    S, _ = _series(_bars(RISING_CHANNEL))
    assert P._rising_wedge(_cx(S)) is None


def test_s1_a_flat_top_over_rising_lows_is_no_rising_wedge():
    S, _ = _series(_bars(ASC_TRIANGLE))
    assert P._rising_wedge(_cx(S)) is None


def test_s1_the_rising_wedge_is_drawn_beside_the_bull_read():
    S, ctx = _series(_bars(RISING_WEDGE))
    r = P.read(S, ctx)
    names = [f.name for f in (r["cur"], r["second"]) if f is not None]
    assert "Rising wedge" in names
    res = P.find(S, ctx)
    _valid(S, ctx, res)
    m = next(m for m in res["marks"] if m["label"].startswith("Rising wedge"))
    assert m["role"] == "bear" and "breakdown level" in m["hover"]["text"]


def test_s1_the_coarse_wedge_replaces_a_fine_swing_one(monkeypatch):
    S, ctx = _series(_bars(RISING_WEDGE))
    w = P._rising_wedge(_cx(S))
    old = P._classic

    def classic_plus(cx, ctx_, atr):
        fake = P.Pattern(name="Rising wedge", k0=w.k0 - 40, k1=S.n - 1, top=w.top, pivot=w.pivot, pivot_k=w.pivot_k,
                         low=w.low, low_k=w.low_k, long=False, role="bear")
        fake.state = "forming"
        return old(cx, ctx_, atr) + [fake]
    monkeypatch.setattr(P, "_classic", classic_plus)
    r = P.read(S, ctx)
    got = [f for f in (r["cur"], r["second"]) if f is not None and f.name == "Rising wedge"]
    assert got and got[0].k0 == w.k0


def test_s1_switched_off_draws_no_coarse_wedge(monkeypatch):
    monkeypatch.setattr(P, "RW_ON", False)
    S, ctx = _series(_bars(RISING_WEDGE))
    r = P.read(S, ctx)
    assert not any(f is not None and f.name == "Rising wedge" for f in (r["cur"], r["second"]))


# ---- S2 head and shoulders ------------------------------------------------------------------------------------------
def test_s2_a_head_and_shoulders_top_at_the_neckline():
    S, _ = _series(_bars(HS_TOP))
    p = P._coarse_hs(_cx(S), True)
    assert p is not None and p.name == "H&S top" and p.role == "bear" and len(p.pts) == 5
    ls, _, hd, _, rs = p.pts
    assert hd[1] > max(ls[1], rs[1]) * 1.03
    assert abs(S.c[S.n - 1] / p.pivot - 1) < 0.05 and any(f.startswith("Neckline") for f in p.facts)


def test_s2_a_triple_top_is_no_head_and_shoulders():
    S, _ = _series(_bars(TRIPLE_TOP))
    assert P._coarse_hs(_cx(S), True) is None


def test_s2_an_inverse_head_and_shoulders():
    S, _ = _series(_bars(INV_HS))
    p = P._coarse_hs(_cx(S), False)
    assert p is not None and p.name == "Inverse H&S" and p.role == "bull"
    assert P._coarse_hs(_cx(S), True) is None


def test_s2_the_top_is_read_and_ships(monkeypatch):
    S, ctx = _series(_bars(HS_TOP))
    r = P.read(S, ctx)
    assert any(f is not None and f.name == "H&S top" for f in (r["cur"], r["second"]))
    res = P.find(S, ctx)
    _valid(S, ctx, res)
    assert any(m["label"].startswith("H&S top") for m in res["marks"] + res["extra"])
    monkeypatch.setattr(P, "HS2_ON", False)
    r = P.read(S, ctx)
    assert not any(f is not None and f.name == "H&S top" for f in (r["cur"], r["second"]))


def test_s2_labels_fit_the_vocabulary():
    assert C.label_ok("pattern", "Rising wedge 12w") == []
    assert C.label_ok("pattern", "H&S top 10w") == []
    assert C.label_ok("pattern", "Inverse H&S 13w") == []


# ---- S3 pennant -----------------------------------------------------------------------------------------------------
def test_s3_converging_regression_rails_after_a_pole_are_a_pennant():
    S, _ = _series(_bars(PENNANT))
    f = P._edge_flag(_cx(S))
    assert f is not None and f.name == "Pennant"
    assert P._lsq_pennant(S, f.k0, S.n - 1) is not None
    (a0, u0), (a1, u1) = f.lines[0]
    (b0, d0), (b1, d1) = f.lines[1]
    assert u1 < u0 and d1 > d0 and u1 > d1


def test_s3_a_falling_flag_stays_a_flag():
    S, _ = _series(_bars(FALLING_FLAG))
    f = P._edge_flag(_cx(S))
    assert f is not None and f.name == "Flag"
    assert P._lsq_pennant(S, f.k0, S.n - 1) is None


def test_s3_short_flags_and_the_switch(monkeypatch):
    S, _ = _series(_bars(PENNANT))
    assert P._lsq_pennant(S, S.n - 1 - (P.PN_MIN - 1), S.n - 1) is None      # under PN_MIN sessions
    monkeypatch.setattr(P, "PN_ON", False)
    f = P._edge_flag(_cx(S))
    assert P._lsq_pennant(S, f.k0, S.n - 1) is None


# ---- S5 bear-flag pole guard ----------------------------------------------------------------------------------------
ONE_DAY_UP = _path((100, 200), (99, 10), (83, 1), (87, 6), start=50)       # over the 200-day, a one-day flush
STEADY_UP = _path((100, 200), (83, 12), (87, 6), start=50)                 # over the 200-day, a 12-session drop
ONE_DAY_DOWN = _path((100, 150), (70, 60), (69, 10), (58, 1), (61, 6), start=50)   # under the 200-day


def _over_200(S):
    e = S.n - 1
    return S.s200[e] is not None and S.c[e] >= S.s200[e]


def test_s5_the_guard_is_off_by_default():
    assert P.BF_UP_POLE == 0                     # gate: it cut library bear flags 45.6 -> 37.8%


def test_s5_a_one_day_pole_over_the_200_day_is_no_bear_flag_when_on(monkeypatch):
    S, _ = _series(_bars(ONE_DAY_UP))
    assert _over_200(S)
    f = P._edge_bear_flag(_cx(S))
    assert f is not None and f.name == "Bear flag"
    monkeypatch.setattr(P, "BF_UP_POLE", 3)
    assert P._edge_bear_flag(_cx(S)) is None


def test_s5_a_steady_pole_or_price_under_the_200_day_keeps_the_bear_flag(monkeypatch):
    monkeypatch.setattr(P, "BF_UP_POLE", 3)
    S, _ = _series(_bars(STEADY_UP))
    assert _over_200(S)
    assert P._edge_bear_flag(_cx(S)) is not None
    S, _ = _series(_bars(ONE_DAY_DOWN))
    assert not _over_200(S)
    assert P._edge_bear_flag(_cx(S)) is not None


# ---- S6 flat base depth ---------------------------------------------------------------------------------------------
def _flat(top, pivot, low):
    return P.Pattern(name="Flat base", k0=0, k1=30, top=top, pivot=pivot, pivot_k=5, low=low, low_k=10)


def test_s6_a_flat_base_over_15pct_from_its_pivot_is_a_consolidation(monkeypatch):
    p = _flat(100.0, 101.8, 86.3)                # 13.7% under the left high, 15.2% under the pivot
    assert 1 - p.low / p.top < P.FLAT_DEPTH < p.depth
    P.name_guard(p)
    assert p.name == "Consolidation" and not p.clean
    monkeypatch.setattr(P, "FLAT_GUARD_PIVOT", False)
    q = _flat(100.0, 101.8, 86.3)
    P.name_guard(q)
    assert q.name == "Flat base"


def test_s6_a_shallow_flat_base_keeps_its_name():
    p = _flat(100.0, 100.5, 88.0)
    P.name_guard(p)
    assert p.name == "Flat base"
