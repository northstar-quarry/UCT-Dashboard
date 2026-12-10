"""Chart IQ r19 B2 (v6.19): holding the stock + state over time, on SYNTHETIC bars only (no bars.db, no real market data,
no ledger data; the repo is public).

  2   health marks (v6/health.py): 50-day break on the heaviest volume, 10-week line break (completed weeks only), climax
      run, largest down day since the breakout, far over the 200-day, late-stage base; dated, never advice words; level 3
      shows at most one; the cycle ladder holds at every level
  8   the pattern's life (facts.life): forming / actionable / triggered / working | extended | failed / expired, dated,
      built on pivot_state; a refit (another pivot bar) is a new id, a sliding rail is not
  9   S/R touch count and recency (detail + hover), and the recency term in the level ranking
  failure modes: marks do not flicker from t to t+10, the base count resets in a bear market, health marks never fire
  on a split artefact, clutter at level 5 stays inside the budget; plus the B1 follow-ups (one RS pass, the SPY read
  cache, O(1) average volume) and the non-finite bar guard behind the 6.18 500
"""
from __future__ import annotations

import datetime
import json
import math
import random

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import facts as F
from api.services.chart_iq.v6 import health as H
from api.services.chart_iq.v6 import pattern as P
from api.services.chart_iq.v6 import sr as SR

BANNED_ADVICE = ("sell", "exit", "get out", "take profit", "trim", "stop", "target", "odds")


# ---- fixtures -------------------------------------------------------------------------------------------------------
def _dates(n, start=datetime.date(2021, 1, 4)):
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


def _bars(closes, vol=1e6, spread=0.006, wiggle=0.002, vols=None):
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


def _ctx(S, opts=None):
    return C.make_ctx(S, "FIX", opts=opts)


def _health(p):
    return [m for m in p["areas"]["cycle"] if (m.get("detail") or {}).get("kind") == "health"]


def _fifty_bars():
    """300 sessions up, then a heavy close under the 50-day, then 12 quiet sessions under it."""
    closes = _path((150, 300), start=60)
    vols = [1e6] * len(closes)
    closes.append(closes[-1] * 0.85)               # through the 50-day (it trails ~7% under a 1%/week climb)
    vols.append(3e6)
    for i in range(12):
        closes.append(closes[-1] * (1.0 + 0.002 * (-1) ** i))
        vols.append(8e5)
    return _bars(closes, vols=vols, wiggle=0.0)


# ---- item 2: the health families --------------------------------------------------------------------------------------
def test_fifty_day_break_needs_the_run_and_the_heaviest_down_volume():
    b = _fifty_bars()
    S = _S(b)
    e = H.fifty_break(S, H.artefacts(S))
    k = 301
    assert e and e["k"] == k and e["run"] >= H.RUN_50 and e["vol_x"] >= 2.5
    light = [dict(x) for x in b]
    light[k]["v"] = 0.9e6                          # under the 50-day average: not the damage day
    assert H.fifty_break(_S(light), []) is None
    light = [dict(x) for x in b]
    light[250]["c"] = light[249]["c"] * 0.999      # an earlier down day on heavier volume than the break
    light[250]["v"] = 5e6
    assert H.fifty_break(_S(light), []) is None


def test_ten_week_break_judges_only_completed_weeks():
    closes = _path((150, 300), start=60) + _path((110, 15), start=150)[1:]
    b = _bars(closes, wiggle=0.0)
    S = _S(b)
    e = H.ten_week_break(S, [])
    assert e is not None and e["weeks"] >= H.RUN_10W
    ends = H.week_ends(S)
    assert e["k"] in ends
    assert datetime.date.fromisoformat(S.t(e["k"])).weekday() == 4 or e["k"] < ends[-1] + 1
    # cut on a Wednesday: the running week is not judged
    for cut in range(S.n - 1, S.n - 8, -1):
        if datetime.date.fromisoformat(b[cut]["t"]).weekday() == 2:
            Sw = _S(b[:cut + 1])
            assert all(datetime.date.fromisoformat(Sw.t(x)).isocalendar()[:2] !=
                       datetime.date.fromisoformat(Sw.t(Sw.n - 1)).isocalendar()[:2] for x in H.week_ends(Sw))
            break


def test_climax_run_is_the_largest_up_day_at_a_new_high_after_a_run():
    closes = _path((120, 250), start=60) + _path((150, 14), start=120)[1:]
    closes.append(closes[-1] * 1.09)               # the largest up day of the advance, at a new high
    b = _bars(closes, wiggle=0.0)
    b[-1]["o"] = b[-2]["c"] * 1.04                 # it opened +4%
    b[-1]["l"] = min(b[-1]["l"], b[-1]["o"])
    S = _S(b)
    e = H.climax_run(S, [])
    assert e and e["k"] == S.n - 1 and e["run_pct"] >= 25 and e["gap_pct"] == 4.0
    title, text, fact = H.words(e, S, S.t(S.n - 1))
    assert "opened +4.0%" in text and "xhaustion" not in (title + text + fact)
    flat = _bars(_path((80, 300), start=60), wiggle=0.0)
    assert H.climax_run(_S(flat), []) is None


def test_largest_down_day_is_since_the_breakout_and_dated():
    closes = _path((120, 300), start=60)
    closes += [closes[-1] * 0.95] + _path((125, 10), start=closes[-1] * 0.95)[1:]
    b = _bars(closes, wiggle=0.0)
    b[301]["v"] *= 2.0                                         # r19 B4: the damage day needs 1.5x+ the 50-day volume
    S = _S(b)
    bk = 280
    e = H.largest_down(S, [], bk)
    assert e and e["k"] == 301 and e["chg_pct"] <= -4.9 and e["breakout_d"] == S.t(bk)
    assert H.largest_down(S, [], None) is None
    assert H.largest_down(S, [], S.n - 2) is None          # too soon after the breakout to say
    areas = {"pattern": [{"type": "box", "role": "bull", "detail": {"breakout_d": S.t(bk)}},
                         {"type": "line", "role": "bull", "detail": {"breakout_d": S.t(100)}}]}
    assert H.latest_breakout(areas, S.idx()) == bk


def test_far_over_the_200_day_dates_the_first_close_of_the_run():
    closes = [50.0] * 260 + _path((100, 60), start=50)[1:]
    b = _bars(closes, wiggle=0.0)
    S = _S(b)
    e = H.far_over_200(S, [])
    assert e and e["pct"] >= 70 and e["peak_pct"] >= e["pct"]
    j = e["k"]
    assert S.c[j - 1] / S.s200[j - 1] - 1 < H.FAR_200 <= S.c[j] / S.s200[j] - 1


def test_late_stage_base_reads_the_pattern_count():
    S = _S(_bars(_path((150, 300), start=60)))
    idx = S.idx()
    areas = {"pattern": [{"type": "box", "role": "bull", "label": "Flat base 6w",
                          "detail": {"base_count": 3, "breakout_d": S.t(S.n - 5), "current": True, "name": "Flat base"}},
                         {"type": "line", "role": "bull", "detail": {"base_count": 2, "breakout_d": S.t(S.n - 60)}}]}
    e = H.late_stage(S, areas, idx)
    assert e and e["count"] == 3 and e["k"] == S.n - 5
    areas["pattern"][0]["detail"]["base_count"] = 2
    assert H.late_stage(S, areas, idx) is None


def test_health_words_are_facts_never_advice_and_fit_the_contract():
    b = _fifty_bars()
    p = compose.analyze("FIX", bars=b, debug=True)
    assert K.validate(p) == [] and not p["debug"].get("errors")
    hs = _health(p)
    assert hs, [m["label"] for m in p["areas"]["cycle"]]
    for m in hs:
        assert m["label"] in C.CYCLE_LABELS and len(m["label"]) <= C.LABEL_MAX
        assert len(m["hover"]["title"]) <= K.HOVER_TITLE_MAX and len(m["hover"]["text"]) <= K.HOVER_TEXT_MAX
        words = (m["label"] + " " + m["hover"]["title"] + " " + m["hover"]["text"]).lower()
        for w in BANNED_ADVICE:
            assert " %s " % w not in " %s " % words.replace(".", " ").replace(",", " "), (w, words)
        assert m["role"] == "bear" and m["at"] == "high" and m["id"].startswith("cycle:")
    assert any(m["label"] == "50-day break" for m in hs)
    item = [i for i in p["facts"]["items"] if i["key"] == "health"]
    assert item and "50-day break" in item[0]["text"] and not C.check(item[0]["text"])
    json.dumps(p, allow_nan=False)


def test_level_3_shows_at_most_one_health_mark_and_the_strongest():
    evs = [dict(fam="down", k=10, live=True), dict(fam="fifty", k=8, live=True), dict(fam="far", k=5, live=False),
           dict(fam="climax", k=9, live=True)]
    evs.sort(key=lambda e: (not e["live"], H.SEVERITY.index(e["fam"]), -e["k"]))
    lv, moved = H.place(evs, [], C.BUDGET["sens"]["cycle"])
    assert [e["fam"] for e in evs][0] == "fifty" and lv[0] == H.HOME["fifty"]
    assert sum(1 for x in lv if x is not None and x <= C.SENS_DEFAULT) == 1
    assert lv[1:] == [4, 4, 5] and moved == {}


def test_clutter_at_level_5_stays_inside_the_cycle_ladder():
    lad = C.BUDGET["sens"]["cycle"]
    # a cycle area already full at every level: history at 4 and 5, the default level untouched
    cyc = ([{"id": "cycle:a%d" % i, "sens": 1 + (i * 3) // lad[2], "d0": "2026-01-%02d" % (i + 1)} for i in range(lad[2])]
           + [{"id": "cycle:b%d" % i, "sens": 4, "d0": "2026-02-%02d" % (i + 1)} for i in range(lad[3] - lad[2])]
           + [{"id": "cycle:c%d" % i, "sens": 5, "d0": "2026-03-%02d" % (i + 1)} for i in range(lad[4] - lad[3])])
    evs = [dict(fam="fifty", k=8, live=True), dict(fam="down", k=9, live=True), dict(fam="far", k=1, live=False)]
    lv, moved = H.place(evs, cyc, lad)
    final = {m["id"]: moved.get(m["id"], m["sens"]) if m["id"] in moved else m["sens"] for m in cyc}
    for i, x in enumerate(lv):
        if x is not None:
            final["h%d" % i] = x
    for level in range(1, 6):
        assert sum(1 for v in final.values() if v is not None and v <= level) <= lad[level - 1], level
    for m in cyc:                                   # nothing the default level shows moves
        if m["sens"] <= C.SENS_DEFAULT:
            assert m["id"] not in moved
    assert all(v is None or v > 3 for v in moved.values())


def test_level_5_payloads_stay_inside_the_ladder():
    for b in (_fifty_bars(), _bars(_path((150, 400), start=50)), _bars([50.0] * 260 + _path((100, 60), start=50)[1:])):
        p = compose.analyze("FIX", bars=b)
        for a in C.AREAS:
            marks = [m for m in p["areas"][a] if K.sens_of(m) <= 5 and not (a == "pattern" and m["type"] == "pivot")]
            assert len(marks) <= C.BUDGET["sens"][a][4] + (2 if a == "pattern" else 0), (a, len(marks))
        assert sum(1 for m in _health(p) if K.sens_of(m) <= C.SENS_DEFAULT) <= 1


# ---- failure modes ----------------------------------------------------------------------------------------------------
def test_health_marks_do_not_flicker_from_t_to_t_plus_10():
    b = _fifty_bars()
    t = 301                                         # the break day; quiet sessions follow
    first = None
    for j in range(0, 11):
        cut = b[:t + 1 + j] if t + 1 + j <= len(b) else b
        p = compose.analyze("FIX", bars=cut)
        ids = {m["id"] for m in _health(p)}
        if first is None:
            first = ids
            assert first
        assert first <= ids, (j, first - ids)


def test_an_unadjusted_split_fires_no_health_mark():
    closes = _path((200, 300), start=120)
    b = _bars(closes)
    k = 260
    for x in b[k:]:                                 # a 2:1 split the vendor never adjusted
        for f in ("o", "h", "l", "c"):
            x[f] /= 2.0
        x["v"] *= 2.0
    S = _S(b)                                       # the engine's guard cuts it; read the raw series too
    arts = H.artefacts(S)
    assert k in arts
    for e in (H.fifty_break(S, arts), H.ten_week_break(S, arts), H.climax_run(S, arts), H.far_over_200(S, arts),
              H.largest_down(S, arts, k - 30)):
        assert e is None or e["k"] < k or e["k"] - k > H.SPLIT_LOOK, e
    p = compose.analyze("FIX", bars=b)
    assert not [m for m in _health(p) if m["d0"] == b[k]["t"]]


def _pat(k0, k1, low, pivot, bk, stage=None):
    x = P.Pattern(name="Flat base", k0=k0, k1=k1, top=pivot, pivot=pivot, pivot_k=k0, low=low, low_k=k0 + 2)
    x.bk = bk
    x.stage = stage
    return x


def test_the_base_count_resets_in_a_bear_market():
    closes = _path((60, 100), (70, 40), (90, 60), (100, 40), (130, 60), (140, 40), (180, 60), start=40)
    S = _S(_bars(closes, wiggle=0.0))
    a = _pat(30, 140, 60, 70, 141)                  # starts in the first 40 sessions: counted from 1
    b = _pat(200, 240, 80, 100, 241)
    c = _pat(300, 340, 120, 140, 341)
    P._stage(S, [a, b, c])
    counts = (a.stage, b.stage, c.stage)
    assert counts[0] is not None and counts[2] == counts[0] + 2
    a2, b2, c2 = _pat(30, 140, 60, 70, 141), _pat(200, 240, 80, 100, 241), _pat(300, 340, 120, 140, 341)
    P._stage(S, [a2, b2, c2], bear={270})          # a bear leg between base 2 and base 3
    assert c2.stage == 1 and b2.stage == b.stage


def test_bear_bars_read_the_market_closes_routed_in():
    S = _S(_bars(_path((150, 300), start=60)))
    ds = [S.t(k) for k in range(S.n)]
    mk = {d: 100.0 for d in ds}
    for d in ds[200:220]:
        mk[d] = 82.0                                # an 18% drop
    got = P.bear_bars(S, _ctx(S, {"market": {"closes": mk}}))
    assert got == set(range(200, 220))
    mild = {d: (92.0 if d in ds[200:220] else 100.0) for d in ds}
    assert P.bear_bars(S, _ctx(S, {"market": {"closes": mild}})) == set()
    assert P.bear_bars(S, _ctx(S)) == set()


# ---- item 8: life stage -------------------------------------------------------------------------------------------------
def test_life_is_dated_and_built_on_pivot_state():
    closes = _path((95, 300), start=40) + [96, 98, 97, 99, 97, 98] * 5 + [104, 104.5, 105, 104, 104.8]
    S = _S(_bars(closes, wiggle=0.0))
    bk = S.n - 5
    lf = F.life(S, bk, 100.0, "buy zone", k0=S.n - 35)
    assert [s["stage"] for s in lf["path"]] == ["forming", "triggered", "working"]
    assert lf["path"][1]["d"] == S.t(bk) and lf["path"][2]["d"] == S.t(bk + F.TRIGGER_DAYS)
    ext = F.life(S, bk, 98.0, "extended", k0=S.n - 35)
    assert ext["stage"] == "extended" and ext["since"] == F.pivot_state(S, bk, 98.0, "extended")["since"]
    fail = F.life(S, bk, 100.0, "failed", fail_k=S.n - 1, k0=S.n - 35)
    assert fail["stage"] == "failed" and fail["since"] == S.t(S.n - 1)
    exp = F.life(S, bk, 100.0, "open", k0=S.n - 35, expired_k=S.n - 1)
    assert exp["stage"] == "expired"
    assert F.life(S, bk, 100.0, "buy zone", role="bear") is None
    near = F.life(_S(_bars(closes[:-5], wiggle=0.0)), None, 100.0, "forming", k0=S.n - 35)
    assert near["stage"] == "actionable"                    # closes within 5% under the pivot
    far = F.life(_S(_bars(closes[:-5], wiggle=0.0)), None, 120.0, "forming", k0=S.n - 35)
    assert far["stage"] == "forming"
    assert F.life_text(lf, ref=S.t(S.n - 1)).startswith("Forming ")


def test_the_pivot_id_is_its_base_start_and_the_life_rides_the_pivot():
    closes = _path((95, 300), start=40) + [96, 98, 97, 99, 97, 98] * 5
    b = _bars(closes, wiggle=0.0)
    for x in b[-30:]:
        x["h"] = min(x["h"], 99.8)
    p = compose.analyze("FIX", bars=b)
    pv = [m for m in p["areas"]["pattern"] if m["type"] == "pivot"]
    for m in pv:
        det = m["detail"]
        # the id is the base start (a refit id measured +11 rotation flickers per suite); the anchor bar is detail
        assert m["id"].count(":") == 2 and det["pivot_d"]
        if det.get("role") == "bull":
            assert det["life"] and det["life"]["path"][0]["stage"] == "forming"


def test_pivot_anchor_stays_frozen_after_the_breakout():
    closes = _path((95, 300), start=40) + [96, 98, 97, 99, 97, 98] * 5
    b = _bars(closes, wiggle=0.0)
    for x in b[-30:]:
        x["h"] = min(x["h"], 99.8)
    d = _dates(len(b) + 12)
    for i, cc in enumerate((103.0, 103.5, 104.0, 103.6, 104.2, 104.6, 104.1, 104.9, 105.2, 104.8, 105.0)):
        b.append({"t": d[len(b)], "o": cc - 0.4, "h": cc + 0.6, "l": cc - 0.8, "c": cc, "v": 2e6 if i == 0 else 1e6})
    seen = {}
    for cut in range(len(b) - 10, len(b) + 1):
        p = compose.analyze("FIX", bars=b[:cut])
        for m in p["areas"]["pattern"]:
            if m["type"] == "pivot" and (m["detail"] or {}).get("breakout"):
                seen.setdefault(m["id"], set()).add(m["price"])
    for pid, prices in seen.items():
        assert len(prices) == 1, (pid, prices)              # one id, one price: the anchor never moves


# ---- item 9: S/R touch count and recency ----------------------------------------------------------------------------------
def test_sr_levels_carry_touch_count_and_recency():
    p = compose.analyze("FIX", bars=_bars(_path((120, 120), (90, 60), (120, 60), (92, 60), (121, 60), (95, 40),
                                                 start=90), wiggle=0.004))
    srs = [m for m in p["areas"]["sr"] if "tests" in (m.get("detail") or {})]      # the clustered levels (to_mark)
    assert srs
    for m in srs:
        det = m["detail"]
        assert det["touches"] == len(det["tests"]) and 0 <= det["reactions"] <= det["touches"]
        assert det["last_touch"] == det["tests"][-1]
        assert isinstance(det["last_ago"], int) and det["last_ago"] >= 0
    multi = [m for m in srs if m["detail"]["touches"] >= 2]
    for m in multi:
        assert "last " in m["hover"]["text"] and ("sessions ago" in m["hover"]["text"] or "today" in m["hover"]["text"]
                                                 or "1 session ago" in m["hover"]["text"])


def test_a_recent_reaction_ranks_a_level_higher():
    def lvl(age):
        k = 600
        t = SR.Swing(k=k - age, p=100.0, kind="H", react=2.0, approach=2.0, frac=6)
        u = SR.Swing(k=k - 300, p=100.0, kind="H", react=2.0, approach=2.0, frac=6)
        return SR.Level(price=100.0, lo=100.0, hi=100.0, tests=[u, t]), k
    recent, k = lvl(20)
    old, _ = lvl(SR.RECENT_REACT_BARS + 5)
    gap = SR._score(recent, k) - SR._score(old, k)
    age_only = SR.AGE_PEN * (SR.RECENT_REACT_BARS + 5 - 20) / SR.AGE_DIV
    assert abs(gap - (age_only + SR.RECENT_REACT_BONUS)) < 1e-9
    assert SR.touch_facts(recent, k) == {"touches": 2, "reactions": 2, "last_k": k - 20, "last_ago": 20}


# ---- B1 follow-ups and the 6.18 500 ---------------------------------------------------------------------------------------
def test_average_volume_prefix_sums_equal_the_slice_mean():
    rnd = random.Random(7)
    vols = [float(rnd.choice([0, rnd.randint(1, 5_000_000)])) for _ in range(400)]
    S = _S(_bars([100.0] * 400, vols=vols))

    def slow(k, n=50, min_n=10, inc=False):
        end = k + 1 if inc else k
        xs = [x for x in S.v[max(0, end - n):end] if x > 0]
        return None if len(xs) < min_n else sum(xs) / len(xs)
    for k in (0, 1, 5, 11, 60, 250, 399):
        for inc in (False, True):
            assert C.avg_volume(S, k, include_today=inc) == slow(k, inc=inc)
            assert C.avg_volume(S, k, n=20, min_n=3, include_today=inc) == slow(k, 20, 3, inc)


def test_a_non_finite_bar_never_reaches_the_payload():
    b = _bars(_path((150, 300), start=60))
    b[150] = dict(b[150], c=float("nan"))
    b[151] = dict(b[151], h=float("inf"))
    b[152] = dict(b[152], v=float("nan"))
    p = compose.analyze("FIX", bars=b)
    assert "error" not in p and K.validate(p) == []
    json.dumps(p, allow_nan=False)                  # the route's encoder refuses NaN: this was a 500
    assert all(x["t"] not in (b[150]["t"], b[151]["t"]) for x in p["bars"])


def test_the_context_strip_reuses_the_pipelines_rs_columns(monkeypatch):
    from api.services.chart_iq.v6 import context as CX
    b = _bars(_path((150, 300), start=60))
    cols = {"rsLine": [1.0 + i / 1000.0 for i in range(len(b))], "rsNH": [0.0] * (len(b) - 1) + [1.0],
            "rsNHbeforePx": [0.0] * len(b)}
    calls = []
    monkeypatch.setattr(CX, "rs_columns", lambda *a, **k: calls.append(1) or None)
    got = CX.rs_line(b, cols=cols)
    assert calls == [] and got["new_high"] is True
    assert CX.rs_line(b, cols={"rsLine": [1.0]}) is None and calls == [1]      # misaligned: computed (here None)


def test_the_spy_read_is_shared_across_charts_of_a_session(monkeypatch):
    from api.services.chart_iq import pipeline as PP
    reads = []
    monkeypatch.setattr(PP, "_daily", lambda t, last, n=None: reads.append((t, last)) or [{"t": last, "c": 1.0}])
    monkeypatch.setattr(PP, "_SPY_CACHE", {})
    a = PP._spy_daily("2026-12-04", 1260)
    b2 = PP._spy_daily("2026-12-04", 1260)
    assert a is b2 and reads == [("SPY", "2026-12-04")]
    PP._spy_daily("2026-12-05", 1260)
    assert len(reads) == 2
