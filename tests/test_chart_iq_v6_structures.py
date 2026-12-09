"""Chart IQ r17 STRUCTURES round (v6.16): recognition and naming of chart structures, each rule from both sides, on
SYNTHETIC bars and hand-built patterns only (no bars.db, no real market data, no ledger data; the repo is public).

  S1  the bear side: a bear flag at the right edge (a sharp drop, a shallow bounce on a rising floor, price weak) is
      named "Bear flag" (role bear); a bounce that retraced most of the drop, or no drop at all, is not; a bearish
      second beside a bullish base is a different read and ships at the default level (same-role seconds stay level 4)
"""
from __future__ import annotations

import dataclasses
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
