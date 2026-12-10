"""Chart IQ r19 B6 + B7 (v6.22), on SYNTHETIC bars only (no bars.db, no real market data; the repo is public).

  B6  level 5 sees everything: the pattern ladder's level 5 holds every shape a detector found (pattern.L5_MAX more)
  B7  the concepts area (v6/concepts.py, its own switch "Setups & signals"): the traders' named setups and the IBD /
      Market School signals, dated markers whose `sens` follows their age (3 live, 4 recent, 5 the window's history),
      each kind with its own off switch (concepts.OFF here, layers.off in the client); every hover passes the contract
"""
from __future__ import annotations

import datetime
import math

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import concepts as CX
from api.services.chart_iq.v6 import contract as K


def _dates(n, start=datetime.date(2023, 1, 3)):
    d, out = start, []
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


def _bars(closes, vol=1e6, spread=0.008, wiggle=0.004, vols=None):
    ds = _dates(len(closes))
    out = []
    for i, c in enumerate(closes):
        c = c * (1 + wiggle * math.sin(i * 1.7))
        o = out[-1]["c"] if out else c
        out.append({"t": ds[i], "o": o, "c": c, "h": max(o, c) * (1 + spread), "l": min(o, c) * (1 - spread),
                    "v": float(vols[i]) if vols else vol})
    return out


def _S(bars):
    return C.build(C.clean(bars))


def _ctx(S):
    return C.make_ctx(S, "FIX")


def _all(res):
    return list(res["marks"]) + list(res["extra"])


# ---- the area ---------------------------------------------------------------------------------------------------------

def test_concepts_is_its_own_area_with_a_marker_contract_and_a_ladder():
    assert "concepts" in C.AREAS and CX.AREA == "concepts"
    assert K.AREA_TYPES["concepts"] == ("marker",)
    assert C.BUDGET["sens"]["concepts"] == sorted(C.BUDGET["sens"]["concepts"])
    assert C.BUDGET["sens"]["concepts"][2] <= C.BUDGET["desktop"]["concepts"]   # level 3 is never cut by the area cap
    for label in C.CONCEPT_LABELS:
        assert C.LABEL_RES["concepts"].match(label), label
        assert not C.LABEL_RES["pattern"].match(label), label                     # one area per word
        assert len(label) <= C.LABEL_MAX


def test_b6_pattern_level_5_holds_the_detector_pool():
    from api.services.chart_iq.v6 import pattern as PT
    lad = C.BUDGET["sens"]["pattern"]
    assert lad[:4] == [1, 2, 3, 4]                       # levels 1-4 never change
    assert lad[4] >= lad[3] + PT.L5_MAX - 2              # level 5 has room for the pool


def _uptrend(n=320):
    """A long, steady advance (a power trend) with a shallow pullback near the end."""
    closes = _path((200, n - 30), (188, 12), (205, 18), start=60)
    return _bars(closes)


def test_find_returns_live_marks_bare_and_older_ones_with_their_level_hint():
    S = _S(_uptrend())
    res = CX.find(S, _ctx(S))
    assert set(res) == {"marks", "extra"}
    assert all("sens" not in m for m in res["marks"])            # compose owns `sens` on drawn marks
    assert all(m["sens"] in (4, 5) for m in res["extra"])
    assert all(m["area"] == "concepts" and m["type"] == "marker" for m in _all(res))
    assert all((m.get("detail") or {}).get("kind_label") for m in _all(res))


def test_every_concept_hover_passes_the_contract():
    """Regression (12/09): the launch pad's hover said 'ATR', a banned word, so the contract dropped every launch pad."""
    S = _S(_uptrend())
    ctx = _ctx(S)
    dates = {S.t(i) for i in range(S.n)}
    res = CX.find(S, ctx)
    for m in _all(res):
        m = dict(m)
        m.pop("sens", None)
        assert not K.validate_mark(m, ctx.asof, dates), m


def test_power_trend_starts_in_a_steady_advance_and_ends_when_the_21_crosses_under_the_50():
    up = _path((200, 260), start=60)
    down = _path((120, 80), start=up[-1])[1:]
    S = _S(_bars(up + down))
    runs = CX.power_trend(S)
    assert runs, "a steady 260-session advance is a power trend"
    a, b = runs[0]
    assert a < 260 and b is not None and b > 260                 # it starts in the advance and ends in the decline
    e21 = CX._e(S, 21)
    assert e21[b] < S.s50[b] and e21[b - 1] >= S.s50[b - 1]


def test_no_power_trend_in_a_flat_range():
    closes = [100 + 3 * math.sin(i / 6) for i in range(300)]
    S = _S(_bars(closes, wiggle=0))
    assert CX.power_trend(S) == []


def test_level_follows_age():
    assert CX._level(100, 100) == 3 and CX._level(100, 98) == 3
    assert CX._level(100, 97) == 4 and CX._level(100, 80) == 4
    assert CX._level(100, 79) == 5


def test_an_off_kind_is_not_drawn(monkeypatch):
    S = _S(_uptrend())
    ctx = _ctx(S)
    kinds = {(m.get("detail") or {}).get("kind") for m in _all(CX.find(S, ctx))}
    assert kinds, "the fixture fires at least one concept"
    k = sorted(kinds)[0]
    monkeypatch.setattr(CX, "OFF", {k})
    assert k not in {(m.get("detail") or {}).get("kind") for m in _all(CX.find(S, ctx))}
    monkeypatch.setattr(CX, "CONCEPTS_ON", False)
    assert CX.find(S, ctx) == {"marks": [], "extra": []}


def test_at_most_max_per_concept_of_each_label_kind():
    S = _S(_uptrend())
    res = CX.find(S, _ctx(S))
    from collections import Counter
    n = Counter((m.get("detail") or {}).get("kind") for m in _all(res))
    assert max(n.values()) <= CX.MAX_PER_CONCEPT


def test_composed_payload_carries_the_concepts_area_and_validates():
    bars = _uptrend()
    p = compose.analyze("FIX", bars=bars)
    assert "concepts" in p["areas"]
    assert not K.validate(p)
    assert all(m["area"] == "concepts" and isinstance(m.get("sens"), int) for m in p["areas"]["concepts"])


@pytest.mark.parametrize("fn", ["ma_pullback", "launch_pad", "reclaim", "go_signal", "dry_up", "stage1", "shakeout3",
                                "dr_buyback", "stalling"])
def test_each_detector_is_quiet_on_too_short_a_history(fn):
    S = _S(_bars([100 + i * 0.1 for i in range(30)]))
    f = getattr(CX, fn)
    assert not (f(S, S.n - 1) if fn != "stage1" else f(S, S.n - 1))


def test_higher_low_never_shows_at_the_default_level():
    """A chart one day after a higher low: without the demotion it is a level-3 mark (so this is not vacuous)."""
    S = _S(_bars(_path((200, 200), (184, 8), (206, 12), (193, 6), (199, 2), start=80), wiggle=0))
    ctx = _ctx(S)
    res = CX.find(S, ctx, None)
    hl = [m for m in _all(res) if m["detail"]["kind"] == "higher_low"]
    assert [m["label"] for m in hl] == ["Higher low d1"]
    assert all(m["sens"] >= 4 for m in res["extra"] if m["detail"]["kind"] == "higher_low")
    assert not any(m["detail"]["kind"] == "higher_low" for m in res["marks"])
    assert CX.MIN_LEVEL["higher_low"] == 4


def test_go_signal_shows_only_at_level_5(monkeypatch):
    """Sealed half B: Go signal fired on 8% of the calls and 12% of random dates (the trader reads it intraday)."""
    S = _S(_bars(_path((150, 120), start=100)))
    monkeypatch.setattr(CX, "go_signal", lambda S_, j: j == S_.n - 1)
    res = CX.find(S, _ctx(S), None)
    assert not any(m["detail"]["kind"] == "go_signal" for m in res["marks"])
    assert [m["sens"] for m in res["extra"] if m["detail"]["kind"] == "go_signal"] == [5]


# ---- r20 B9: Oops trigger ---------------------------------------------------------------------------------------------

def _oops_bars(last_open, last_high, last_close):
    b = _bars(_path((120, 80), start=100), wiggle=0)
    pl = b[-1]["l"]
    ds = _dates(len(b) + 1)
    b.append({"t": ds[-1], "o": pl * last_open, "h": pl * last_high, "l": pl * last_open * 0.99,
              "c": pl * last_close, "v": 1e6})
    return b


def test_oops_trigger_opened_under_the_prior_low_and_traded_back_over_it():
    S = _S(_oops_bars(0.97, 1.01, 0.99))           # back over the low intraday, closed under it: still the trigger
    ms = [m for m in CX.find(S, _ctx(S))["marks"] if (m.get("detail") or {}).get("kind") == "oops_trigger"]
    assert ms and ms[-1]["d0"] == S.t(S.n - 1)                 # a level-3 (default) mark on today's bar
    assert C.LABEL_RES["concepts"].match(ms[-1]["label"])


def test_no_oops_trigger_when_price_never_got_back_to_the_prior_low():
    S = _S(_oops_bars(0.97, 0.995, 0.98))
    ms = [m for m in _all(CX.find(S, _ctx(S))) if (m.get("detail") or {}).get("kind") == "oops_trigger"
          and m["d0"] == S.t(S.n - 1)]
    assert ms == []


def test_an_old_oops_is_not_a_trigger():
    b = _oops_bars(0.97, 1.01, 0.99)
    ds = _dates(len(b) + 4)
    for i in range(4):                               # four quiet sessions after it, each inside the one before
        p = b[-1]
        b.append({"t": ds[len(b)], "o": p["c"], "h": p["h"] * 0.999, "l": p["l"] * 1.001, "c": p["c"], "v": 1e6})
    S = _S(b)
    assert not [m for m in _all(CX.find(S, _ctx(S))) if (m.get("detail") or {}).get("kind") == "oops_trigger"
                and m["d0"] == S.t(S.n - 5)]


# ---- r20: one mark per episode -----------------------------------------------------------------------------------------

def test_one_mark_per_episode_keeps_the_newest_of_each_run():
    ds = _dates(30)
    idx = {d: i for i, d in enumerate(ds)}
    ms = [{"d0": ds[i]} for i in (2, 3, 4, 12, 20, 25)]       # 2-3-4 one run; 12 alone; 20 and 25 one run (5 apart)
    assert [idx[m["d0"]] for m in CX._one_per_episode(ms, idx)] == [4, 12, 25]
    assert CX.EPISODE == 5


def test_concepts_never_draw_one_kind_twice_within_an_episode():
    S = _S(_bars(_path((200, 200), (184, 8), (206, 12), (193, 6), (199, 2), start=80), wiggle=0))
    res = CX.find(S, _ctx(S), None)
    idx = {S.t(i): i for i in range(S.n)}
    by = {}
    for m in _all(res):
        by.setdefault(m["detail"]["kind"], []).append(idx[m["d0"]])
    for kind, js in by.items():
        js.sort()
        assert all(b - a > CX.EPISODE for a, b in zip(js, js[1:])), kind
