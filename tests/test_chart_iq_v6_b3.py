"""Chart IQ r19 B3 (v6.20): reference lines, on SYNTHETIC bars only (no bars.db, no real market data; the repo is public).

  4   anchored VWAP (v6/ref.py): at most two lines, the event one from the latest PEG / ER Gapper / HVE session, the
      other from the 52-week high while price is under it, else the undercut / base / swing low; computed by the ONE
      AVWAP authority (indicator_compute.compute_avwap_raw), never a local formula; "AVWAP reclaim" in the plan's
      earliest-valid-call rule
  14  volume-by-price shelves: v6/vprofile.py is a line-for-line port of app/src/components/chart/volumeProfileCompute.js
      (the parity numbers below were produced by the JS module on the same bars); the POC and the top nodes join the
      S/R level at their price (tag, hover) or stand as their own candidate, never a second line
  13  weekly levels on the daily (the weekly resample authority bars_fetch._resample_weekly_iso): dashed, tagged W,
      anchored on the DAILY bar that made the week's extreme (never the weekly bar's Friday), the running week never
      judged, a level an S/R line already holds joins it
  failure modes: no flicker t..t+10, window-start invariance, clutter at level 5 inside the ladder, a split artefact
  makes no line
"""
from __future__ import annotations

import datetime
import math

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import plan as PL
from api.services.chart_iq.v6 import ref as RF
from api.services.chart_iq.v6 import sr as SR
from api.services.chart_iq.v6 import vprofile as VP


# ---- fixtures -------------------------------------------------------------------------------------------------------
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


def _bars(closes, vol=1e6, spread=0.008, wiggle=0.004, vols=None, start=datetime.date(2023, 1, 3)):
    ds = _dates(len(closes), start)
    out = []
    for i, c in enumerate(closes):
        c = c * (1 + wiggle * math.sin(i * 1.7))
        o = out[-1]["c"] if out else c
        out.append({"t": ds[i], "o": o, "c": c, "h": max(o, c) * (1 + spread), "l": min(o, c) * (1 - spread),
                    "v": float(vols[i]) if vols else vol})
    return out


def _S(bars):
    return C.build(C.clean(bars))


def _ctx(S, opts=None):
    return C.make_ctx(S, "FIX", opts=opts)


def _hve_bars(n=420, spike=360):
    """An advance, a high, a pullback; one session (spike) on 6x the volume: the chart's HVE."""
    closes = _path((140, 300), (118, 60), (126, n - 361), start=80)
    vols = [1e6] * len(closes)
    vols[spike] = 6e6
    return _bars(closes, vols=vols)


def _ref(p):
    return p["areas"]["ref"]


# ---- 14: the volume profile port (parity with volumeProfileCompute.js) ------------------------------------------------
def _lcg_bars(n, seed):
    """The generator the JS run used (Park-Miller, exact in a double; Math.round = floor(x + 0.5))."""
    s = seed

    def r():
        nonlocal s
        s = (s * 16807) % 2147483647
        return s / 2147483647

    def rnd(x):
        return math.floor(x + 0.5)

    out, p = [], 50.0
    for _ in range(n):
        o = p
        c = rnd(p * (1 + (r() - 0.48) * 0.06) * 100) / 100
        h = rnd(max(o, c) * (1 + r() * 0.02) * 100) / 100
        lo = rnd(min(o, c) * (1 - r() * 0.02) * 100) / 100
        v = rnd(1e5 + r() * 9e5)
        out.append({"h": h, "l": lo, "v": v})
        p = c
    return out


# volumeProfile(bars, {bins}) in node on app/src/components/chart/volumeProfileCompute.js (origin/master 2026-12-09)
JS_CASES = [
    ({"n": 120, "seed": 7, "bins": 24}, {"poc": 6, "pocPrice": 66.45895833333334, "vaLow": 2, "vaHigh": 16,
                                          "val": 53.84583333333334, "vah": 95.88958333333335, "hvn": [6, 10, 15, 19],
                                          "lvn": [2, 8, 13, 16], "step": 2.802916666666667, "rowsSum": 68010095,
                                          "rowPoc": 6495232.342625956}),
    ({"n": 252, "seed": 11, "bins": 40}, {"poc": 29, "pocPrice": 118.16900000000001, "vaLow": 9, "vaHigh": 39,
                                           "val": 69.338, "vah": 143.18, "hvn": [1, 4, 8, 17, 21, 28, 36],
                                           "lvn": [2, 7, 12, 20, 24, 35], "step": 2.382,
                                           "rowsSum": 136259984.99999997, "rowPoc": 8966402.249502143}),
    ({"n": 60, "seed": 3, "bins": 8}, {"poc": 5, "pocPrice": 58.324375, "vaLow": 4, "vaHigh": 6, "val": 54.565,
                                        "vah": 62.08375, "hvn": [5], "lvn": [2], "step": 2.5062500000000005,
                                        "rowsSum": 31554443.999999996, "rowPoc": 8069727.343801059}),
]


@pytest.mark.parametrize("case,want", JS_CASES)
def test_volume_profile_port_matches_the_js_module(case, want):
    p = VP.volume_profile(_lcg_bars(case["n"], case["seed"]), bins=case["bins"])
    got = {"poc": p["poc"], "pocPrice": p["poc_price"], "vaLow": p["va_low"], "vaHigh": p["va_high"], "val": p["val"],
           "vah": p["vah"], "hvn": p["hvn"], "lvn": p["lvn"], "step": p["step"], "rowsSum": sum(p["rows"]),
           "rowPoc": p["rows"][p["poc"]]}
    for k, v in want.items():
        if isinstance(v, float):
            assert got[k] == pytest.approx(v, rel=1e-9), k
        else:
            assert got[k] == v, k


def test_value_area_steps_one_row_toward_the_larger_neighbour_and_nodes_are_local_extrema():
    rows = [1, 2, 9, 3, 1, 1, 5, 1]
    # from the POC (9): up 3, then down 2, then the ties step up (1, 1): 16 of 23 <= 70% (16.1); the 5 would pass it
    assert VP.value_area_rows(rows, 2, 70) == (1, 5)
    nodes = VP.volume_nodes([0, 0, 4, 4, 4, 0, 0, 8, 0, 0])
    assert nodes["hvn"] and all(0 < i < 9 for i in nodes["hvn"])
    assert VP.volume_profile([], bins=24) is None
    assert VP.volume_profile([{"h": 10, "l": 10, "v": 5}], bins=24) is None      # no range: nothing to profile


def test_shelves_join_the_sr_level_at_their_price_never_a_second_line():
    bars = _hve_bars()
    S = _S(bars)
    k = S.n - 1
    shelves = VP.shelves(S, k, 0)
    assert shelves and shelves[0]["kind"] == "poc" and len(shelves) <= 1 + VP.SHELF_NODES
    p = compose.analyze("FIX", bars=bars)
    lv = [m for m in p["areas"]["sr"] if m["detail"].get("shelf")]
    a = p["debug"]["atr"] if "debug" in p else S.atr[k]
    prices = sorted(float(m.get("price") or m.get("lo")) for m in p["areas"]["sr"])
    for x, y in zip(prices, prices[1:]):
        assert y - x > 0.2 * a                 # no two S/R lines on one shelf
    for m in lv:
        assert m["detail"]["shelf"] in ("poc", "node")
        assert "volume shelf" in m["hover"]["text"] or "high-volume shelf" in m["hover"]["text"] \
            or "Volume shelf" in m["hover"]["text"]
        assert not K.validate_mark(m, p["asof"], {b["t"] for b in p["bars"]})


def test_a_lone_shelf_is_a_candidate_and_off_it_changes_nothing_else(monkeypatch):
    bars = _hve_bars()
    S = _S(bars)
    k = S.n - 1
    on, _ = SR.candidates(S, k)
    monkeypatch.setattr(SR, "USE_VP", False)
    off, _ = SR.candidates(S, k)
    assert not any(t.startswith("vp-") for x in off for t in x.tags)
    assert any(t.startswith("vp-") for x in on for t in x.tags)
    assert len(on) - len(off) <= 1 + VP.SHELF_NODES         # at most one new candidate per shelf


# ---- 4: anchored VWAP -------------------------------------------------------------------------------------------------
def test_avwap_is_the_authority_s_number_from_the_hve_session():
    from api.services.indicator_compute import compute_avwap_raw
    bars = _hve_bars()
    p = compose.analyze("FIX", bars=bars)
    ev = [m for m in _ref(p) if m["detail"].get("slot") == "event"]
    assert len(ev) == 1
    m = ev[0]
    assert m["label"] == "AVWAP HVE" and m["detail"]["anchor_d"] == bars[360]["t"] and m["sens"] == 1
    assert m["hover"]["title"].startswith("AVWAP from the HVE session of")
    # the authority, called directly on the same sessions, gives the same line
    tail = bars[360:]
    rows = [{"t": RF._epoch(b["t"]), "h": b["h"], "l": b["l"], "c": b["c"], "v": b["v"]} for b in tail]
    want = compute_avwap_raw(rows, RF._epoch(tail[0]["t"]))
    assert [q["p"] for q in m["pts"]] == [C.rp(x) for x in want]
    assert m["pts"][0]["d"] == bars[360]["t"] and m["pts"][-1]["d"] == bars[-1]["t"]
    assert len(_ref(p)) <= C.BUDGET["sens"]["ref"][-1]
    assert sum(1 for x in _ref(p) if x["type"] == "line") <= 2


def test_no_authority_no_avwap_line_never_a_local_formula(monkeypatch):
    monkeypatch.setitem(RF._AUTH, "avwap", None)
    p = compose.analyze("FIX", bars=_hve_bars())
    assert not [m for m in _ref(p) if m["type"] == "line"]
    assert p["validated"]


def test_second_line_from_the_52_week_high_while_price_is_under_it():
    closes = _path((150, 300), (110, 60), (112, 40), start=80)       # a high, then 25% under it
    p = compose.analyze("FIX", bars=_bars(closes))
    hi = [m for m in _ref(p) if m["detail"].get("anchor") == "52w-high"]
    assert len(hi) == 1 and hi[0]["role"] == "resistance" and hi[0]["label"] == "AVWAP 52w high"
    assert hi[0]["detail"]["now"] > p["bars"][-1]["c"]


def test_second_line_from_a_low_when_price_is_over_the_highs_line():
    closes = _path((150, 300), (130, 40), (149, 30), start=80)       # a shallow pullback, price back up near the high
    p = compose.analyze("FIX", bars=_bars(closes))
    an = [m for m in _ref(p) if m["detail"].get("slot") == "anchor"]
    assert len(an) == 1 and an[0]["detail"]["anchor"] in ("undercut-low", "base-low")
    assert an[0]["role"] == "support"


def test_avwap_reclaim_is_a_trigger_candidate_in_the_earliest_valid_call():
    closes = [101.0 + 0.1 * math.sin(i) for i in range(40)] + [100.5, 99.6, 99.2]
    bars = [{"t": d, "o": c, "h": c + 0.5, "l": c - 0.5, "c": c, "v": 1e6} for d, c in zip(_dates(len(closes)), closes)]
    line = [{"d": b["t"], "p": 100.0} for b in bars]
    m = K.mark("ref", "line", "resistance", "AVWAP PEG", anchors=("avwap", bars[0]["t"]), priority=90, pts=line,
               hover_title="AVWAP", detail={"kind": "avwap", "now": 100.0, "slot": "event"})
    payload = {"areas": {"ref": [m], "pattern": [], "sr": [], "candle": []}, "candle_now": None}
    t = PL.find_trigger(payload, bars, 1.0, False)
    assert t["source"] == "avwap" and t["label"] == "AVWAP reclaim" and t["price"] == 100.0
    assert t["fail"] == pytest.approx(min(b["l"] for b in bars[-2:]))          # the low since it lost the line
    assert t["source"] in K.PLAN_SOURCES
    # a stock that has lived under the line for longer than RECLAIM_LOOK is not reclaiming it
    under = [{"d": b["t"], "p": 103.0} for b in bars]
    m2 = dict(m, pts=under, detail=dict(m["detail"], now=100.0))
    assert PL.find_trigger({"areas": {"ref": [m2], "pattern": [], "sr": [], "candle": []}}, bars, 1.0, False) is None
    assert PL.find_trigger(payload, bars, 1.0, True) is None                    # never in a downtrend
    # a reclaim straight into a drawn resistance closer than its risk is no call
    wall = K.mark("sr", "level", "resistance", "R 100.30", anchors=(100.3,), price=100.3, d0=bars[0]["t"], hover_title="R")
    boxed = {"areas": {"ref": [m], "pattern": [], "sr": [wall], "candle": []}, "candle_now": None}
    assert PL.find_trigger(boxed, bars, 1.0, False) is None


# ---- 13: weekly levels --------------------------------------------------------------------------------------------------
def _weekly_fixture():
    """A spike high on a TUESDAY, then a pullback that never closes a week over it."""
    ds = _dates(260)
    closes = _path((120, 150), (110, 109), start=80)
    bars = _bars(closes[:260], spread=0.004, wiggle=0.0)
    j = next(i for i, d in enumerate(ds) if i > 140 and datetime.date.fromisoformat(d).weekday() == 1)
    bars[j]["h"] = bars[j]["c"] * 1.07
    return bars, j


def test_weekly_level_is_anchored_on_the_daily_bar_that_made_it():
    bars, j = _weekly_fixture()
    S = _S(bars)
    ctx = _ctx(S)
    lv = RF.weekly_levels(S, ctx)
    hi = [x for x in lv if x["kind"] == "high" and x["price"] == pytest.approx(bars[j]["h"])]
    assert hi, lv
    assert S.t(hi[0]["k"]) == bars[j]["t"]                     # the Tuesday, never the weekly bar's Friday
    assert hi[0]["week"] != bars[j]["t"]
    base, extra = RF.weekly_marks(S, ctx, {"sr": [], "pattern": []})
    w = [m for m in base + extra if m["role"] == "resistance"]
    assert w and w[0]["d0"] == bars[j]["t"] and w[0]["label"].startswith("W R ") and w[0]["tag"] is True
    for m in base + extra:
        assert not K.validate_mark(m, ctx.asof, {b["t"] for b in bars})


def test_weekly_level_an_sr_line_holds_joins_it():
    bars, j = _weekly_fixture()
    S = _S(bars)
    ctx = _ctx(S)
    p = bars[j]["h"]
    host = K.mark("sr", "level", "resistance", C.sr_label("resistance", p), anchors=(C.rp(p),), price=p, d0=bars[j]["t"],
                  hover_title="Resistance", hover_text="Tested 2 times.")
    base, extra = RF.weekly_marks(S, ctx, {"sr": [host], "pattern": []})
    assert not [m for m in base + extra if m["role"] == "resistance"]
    assert host["detail"]["weekly"]["d"] == bars[j]["t"] and "weekly swing high" in host["hover"]["text"]


def test_the_running_week_is_never_judged():
    bars, j = _weekly_fixture()
    # a fresh spike on the as-of Wednesday: the running week, not a swing
    cut = next(i for i in range(len(bars) - 1, 0, -1) if datetime.date.fromisoformat(bars[i]["t"]).weekday() == 2)
    bars = bars[:cut + 1]
    bars[-1]["h"] = bars[-1]["c"] * 1.30
    S = _S(bars)
    lv = RF.weekly_levels(S, _ctx(S))
    assert all(S.t(x["k"]) != bars[-1]["t"] for x in lv)


# ---- failure modes ----------------------------------------------------------------------------------------------------
def test_no_flicker_t_to_t_plus_10():
    bars = _hve_bars(n=440)
    seen = []
    for back in range(10, -1, -1):
        p = compose.analyze("FIX", bars=bars[:len(bars) - back])
        seen.append({m["id"] for m in _ref(p) if m["sens"] <= C.SENS_DEFAULT})
    for mid in set().union(*seen):
        on = [mid in s for s in seen]
        flips = sum(1 for a, b in zip(on, on[1:]) if a != b)
        assert flips <= 1, (mid, on)                          # appears or goes once, never on-off-on


def test_window_start_invariance():
    bars = _hve_bars(n=900, spike=840)
    full = compose.analyze("FIX", bars=bars)
    cut = compose.analyze("FIX", bars=bars[-700:])

    def key(p):
        return sorted((m["id"], m["label"], m["sens"], m.get("price"), (m.get("pts") or [{}])[-1].get("p"))
                      for m in _ref(p))
    assert key(full) == key(cut)
    S1, S2 = _S(bars), _S(bars[-700:])
    a = [(x["kind"], round(x["price"], 6)) for x in VP.shelves(S1, S1.n - 1, 0)]
    b = [(x["kind"], round(x["price"], 6)) for x in VP.shelves(S2, S2.n - 1, 0)]
    assert a == b


def test_clutter_at_level_5_stays_inside_the_ladder():
    for bars in (_hve_bars(), _weekly_fixture()[0]):
        p = compose.analyze("FIX", bars=bars)
        refs = _ref(p)
        lad = C.BUDGET["sens"]["ref"]
        assert len(refs) <= lad[-1]
        assert sum(1 for m in refs if m["sens"] <= C.SENS_DEFAULT) <= C.BUDGET["desktop"]["ref"]
        for lv in range(1, 6):
            assert sum(1 for m in refs if m["sens"] <= lv) <= lad[lv - 1]
        assert not K.area_cap("ref", refs)
        assert p["validated"] and not K.validate(p)


def test_a_split_artefact_makes_no_line():
    closes = _path((140, 300), (130, 60), start=80)
    bars = _bars(closes)
    k0 = 330                                                  # an unadjusted 2:1 split: half the price, twice the volume
    for b in bars[k0:]:
        for f in ("o", "h", "l", "c"):
            b[f] /= 2.0
        b["v"] *= 2.0
    p = compose.analyze("FIX", bars=bars)
    split_d = bars[k0]["t"]
    assert p.get("notice")                                    # the data break is said, the read starts after it
    for m in _ref(p):
        for q in m.get("pts") or []:
            assert q["d"] >= split_d
        if m.get("d0"):
            assert m["d0"] >= split_d
        if m.get("price") is not None:
            assert m["price"] < 100                           # never a pre-split price
    post = [b for b in bars if b["t"] >= split_d]
    for m in p["areas"]["sr"]:
        if m["detail"].get("shelf"):
            assert min(b["l"] for b in post) <= m.get("price", m.get("lo")) <= max(b["h"] for b in post)


# ---- contract -----------------------------------------------------------------------------------------------------------
def test_ref_vocabulary_tags_and_version():
    assert compose.VERSION >= "v6.20"
    assert "ref" in C.AREAS and C.FLOORS["ref"] and C.BUDGET["phone"]["ref"] <= C.BUDGET["desktop"]["ref"]
    for ok in ("AVWAP PEG", "AVWAP ER Gapper", "AVWAP HVE", "AVWAP 52w high", "AVWAP undercut low", "W R 123.45",
               "W S 9.1234"):
        assert not C.label_ok("ref", ok), ok
    for bad in ("AVWAP EP", "AVWAP 11/5", "W R 12", "AVWAP"):
        assert C.label_ok("ref", bad), bad
    assert ("ref", "level") in K.TAG_TYPES and ("ref", "line") not in K.TAG_TYPES
    assert C.STYLE["ref"]["avwap_event"] not in {v["color"] for v in C.STYLE["ma"].values()}
    assert C.STYLE["ref"]["avwap_anchor"] not in {v["color"] for v in C.STYLE["ma"].values()}
