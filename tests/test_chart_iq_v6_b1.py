"""Chart IQ r19 B1 (v6.18): facts on the chart, each from both sides, on SYNTHETIC bars only (no bars.db, no real market
data, no ledger data; the repo is public).

  1   breakout-day facts (volume vs the 50 sessions before it, close in range, gap over the pivot, RS line new high from
      the held RS dates) and the pivot state with the day it began (active / extended / failed)
  3   the 8 trend-template checks (None where the data is not there; RS 70+ from the held rating), the 30-week stage
      with the week its run began
  6   tightness: a percentile of the chart's own year; a window holding a gap day is no reading (post-gap tightness)
  10  short history: a fact, the 52-week / 200-day checks unjudged, no crash or empty read from 30 to 251 bars
  11  Ants (12 of 15 up closes)
  failure modes: window-start invariance of the base / pivot / trigger, an unadjusted split draws no fake gap / level,
  clutter at level 5 stays inside the ladder, every price the read line quotes is a price in the payload
"""
from __future__ import annotations

import datetime
import math
import re

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import facts as F
from api.services.chart_iq.v6 import plan as PL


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


def _bars(closes, vol=1e6, spread=0.006, wiggle=0.002):
    ds = _dates(len(closes))
    out = []
    for i, c in enumerate(closes):
        c = c * (1 + wiggle * math.sin(i * 1.7))
        o = out[-1]["c"] if out else c
        out.append({"t": ds[i], "o": o, "c": c, "h": max(o, c) * (1 + spread), "l": min(o, c) * (1 - spread), "v": vol})
    return out


def _S(bars):
    return C.build(C.clean(bars))


def _ctx(S, opts=None):
    return C.make_ctx(S, "FIX", opts=opts)


UPTREND = _path((150, 400), start=50)                     # a steady 400-session climb
DOWNTREND = _path((40, 400), start=150)


# ---- item 1: breakout day ---------------------------------------------------------------------------------------------
def _breakout_bars(gap=True, vol_x=3.0):
    """A 300-session advance, a 6-week flat base under 100, then one breakout bar (gap over 100, big volume) and 4 more."""
    closes = _path((95, 300), start=40) + [96, 98, 97, 99, 97, 98] * 5
    b = _bars(closes, wiggle=0.0)
    for x in b[-30:]:
        x["h"] = min(x["h"], 99.8)
    prev = b[-1]["c"]
    o = 101.0 if gap else prev
    c = 104.0
    d = _dates(len(b) + 5)
    b.append({"t": d[len(b)], "o": o, "h": 104.5, "l": min(o, 100.5) if gap else prev * 0.995, "c": c, "v": 1e6 * vol_x})
    for i, cc in enumerate((104.5, 105.0, 104.0, 104.8)):
        b.append({"t": d[len(b)], "o": cc - 0.3, "h": cc + 0.6, "l": cc - 0.8, "c": cc, "v": 1e6})
    return b


def test_breakout_facts_read_the_breakout_bar_itself():
    b = _breakout_bars()
    S = _S(b)
    bk = S.n - 5
    f = F.breakout(S, bk, 100.0, rs_nh={S.t(bk)})
    assert f["d"] == S.t(bk)
    assert f["vol_x"] == 3.0                                  # against the 50 sessions BEFORE it (all 1M)
    assert f["close_pos"] == round(100 * (104.0 - S.l[bk]) / (104.5 - S.l[bk]))
    assert f["gapped_over"] is True and f["gap_pct"] > 0
    assert f["rs_new_high"] is True
    txt = F.breakout_text(f, ref=S.t(S.n - 1))
    assert "3.0x the 50-day volume" in txt and "gapped over the pivot" in txt and "RS line at a new high" in txt
    assert C.check(txt) == []


def test_breakout_facts_say_only_what_is_held():
    b = _breakout_bars(gap=False, vol_x=0.8)
    S = _S(b)
    bk = S.n - 5
    f = F.breakout(S, bk, 100.0, rs_nh=None)                  # no RS dates held: not said either way
    assert f["gapped_over"] is False and f["vol_x"] == 0.8 and f["rs_new_high"] is None
    txt = F.breakout_text(f)
    assert "gapped" not in txt and "RS line" not in txt
    assert F.breakout(S, bk, 100.0, rs_nh=set())["rs_new_high"] is False          # held, and that day was no new high
    assert "not at a new high" in F.breakout_text(F.breakout(S, bk, 100.0, rs_nh=set()))
    assert F.breakout(S, None, 100.0) is None and F.breakout(S, 0, 100.0) is None


def test_rs_dates_come_only_from_opts():
    assert F.rs_nh_dates({}) is None and F.rs_nh_dates(None) is None and F.rs_nh_dates({"rs": {"nh": "x"}}) is None
    assert F.rs_nh_dates({"rs": {"nh": ["2026-01-02"]}}) == {"2026-01-02"}


def test_pivot_state_is_dated():
    b = _breakout_bars()
    S = _S(b)
    bk = S.n - 5
    act = F.pivot_state(S, bk, 100.0, "buy zone")
    assert act == {"state": "active", "since": S.t(bk)}
    ext = F.pivot_state(S, bk, 98.0, "extended")              # every close since the breakout is over 98 x 1.05
    assert ext["state"] == "extended" and ext["since"] == S.t(bk)
    assert F.pivot_state(S, bk, 100.0, "failed", fail_k=S.n - 1) == {"state": "failed", "since": S.t(S.n - 1)}
    assert F.pivot_state(S, None, 100.0, "forming") == {"state": "forming", "since": None}
    assert F.pivot_state(S, bk, 100.0, "broke out") == {"state": "broke out", "since": S.t(bk)}


def test_the_pivot_mark_carries_the_breakout_facts_through_compose():
    b = _breakout_bars()
    nh = [b[-5]["t"]]
    p = compose.analyze("FIX", bars=b, opts={"rs": {"nh": nh}}, debug=True)
    assert K.validate(p) == [] and not p["debug"].get("errors")
    pivots = [m for m in p["areas"]["pattern"] if m["type"] == "pivot" and (m["detail"] or {}).get("breakout")]
    setups = [m for m in p["areas"]["pattern"] if m["label"] == "Breakout"]
    carriers = pivots + setups
    assert carriers, [m["label"] for m in p["areas"]["pattern"]]
    for m in carriers:
        bo = m["detail"]["breakout"]
        assert bo["rs_new_high"] is True and bo["d"] == b[-5]["t"]
        assert len(m["hover"]["text"]) <= K.HOVER_TEXT_MAX and len(m["hover"]["title"]) <= K.HOVER_TITLE_MAX


# ---- item 3: trend template, stage ------------------------------------------------------------------------------------
def test_template_passes_on_a_clean_uptrend_and_reads_rs_from_the_held_rating():
    S = _S(_bars(UPTREND))
    t = F.template(S, 92)
    assert [c["key"] for c in t["checks"]] == [k for k, _, _ in F.TEMPLATE] and len(t["checks"]) == 8
    assert all(c["ok"] is True for c in t["checks"]), t
    assert F.template_text(t) == "Trend template: all pass"
    t2 = F.template(S, 55)
    assert next(c for c in t2["checks"] if c["key"] == "rs_70")["ok"] is False
    assert F.template_text(t2) == "Trend template: misses RS 70+"
    t3 = F.template(S, None)                                   # no held rating: unjudged, never a guess
    assert next(c for c in t3["checks"] if c["key"] == "rs_70")["ok"] is None and t3["unknown"] == 1


def test_template_fails_on_a_downtrend_and_never_prints_a_count_out_of_eight():
    S = _S(_bars(DOWNTREND))
    t = F.template(S, 20)
    assert t["passed"] <= 1 and t["failed"] >= 6
    txt = F.template_text(t)
    assert not re.search(r"\d/8|of 8", txt) and C.check(txt) == []


def test_stage_reads_the_30_week_average_and_dates_its_run():
    up = F.stage(_S(_bars(UPTREND)))
    assert up["stage"] == 2 and up["since"] and up["slope_pct"] > 0
    dn = F.stage(_S(_bars(DOWNTREND)))
    assert dn["stage"] == 4 and dn["slope_pct"] < 0
    # an advance, then a long flat stretch: stage 3 dated after the advance ended
    top = F.stage(_S(_bars(_path((150, 300), start=50) + [150.0] * 200, wiggle=0.01)))
    assert top["stage"] == 3 and top["since"] > _dates(300)[-1][:7]
    assert F.stage(_S(_bars(UPTREND[:150]))) is None           # under 34 weeks: no stage


# ---- item 6: tightness ------------------------------------------------------------------------------------------------
def _noisy(n, amp=0.02, start=100.0):
    return [start * (1 + amp * math.sin(i * 0.9) + 0.5 * amp * math.sin(i * 2.3)) for i in range(n)]


def test_tightness_is_a_percentile_of_the_charts_own_year():
    closes = _noisy(300) + [100.0] * 6                        # the last week barely moves
    t = F.tightness(_S(_bars(closes, wiggle=0.0)))
    assert t["bars"] == 5 and t["pctl"] <= 5 and t["post_gap"] is False and t["look"] == F.YEAR
    loose = F.tightness(_S(_bars(_noisy(300) + _noisy(6, amp=0.08), wiggle=0.0)))
    assert loose["pctl"] >= 80
    assert C.check(F.tight_text(t)) == []


def test_a_gap_in_the_current_window_reads_only_the_sessions_after_it():
    b = _bars(_noisy(300) + [100.0] * 6, wiggle=0.0)
    d = _dates(len(b) + 6)
    last = b[-1]["c"]
    b.append({"t": d[len(b)], "o": last * 1.15, "h": last * 1.17, "l": last * 1.13, "c": last * 1.16, "v": 3e6})
    S1 = _S(b)
    assert S1.n - 1 in F.gap_days(S1)
    assert F.tightness(S1) is None                             # the gap day is today: no reading at all
    for i in range(3):
        c = last * 1.16
        b.append({"t": d[len(b)], "o": c, "h": c * 1.003, "l": c * 0.997, "c": c, "v": 1e6})
    t = F.tightness(_S(b))
    assert t["post_gap"] is True and t["bars"] == 3            # the three sessions after the gap day only
    assert t["range_pct"] < 1.0                                # the jump is not in the reading


def test_windows_holding_a_gap_day_are_out_of_the_reference():
    closes = _noisy(300, amp=0.01)
    b = _bars(closes, wiggle=0.0)
    for k in range(40, 300, 30):                               # a gap day every 30 sessions, each one undone
        for j in range(k, len(b)):
            sh = 1.12 if j < k + 15 else 1.0
            for f in ("o", "h", "l", "c"):
                b[j][f] = closes[j] * sh * (1.0 if f in ("o", "c") else 1.004 if f == "h" else 0.996)
    S = _S(b)
    gaps = F.gap_days(S)
    assert gaps
    t = F.tightness(S)
    n = t["bars"]
    clean = sum(1 for j in range(S.n - 1 - t["look"], S.n - 1)
                if j - n + 1 >= 0 and not any(j - n + 1 <= g <= j for g in gaps))
    assert t["ref"] == clean < t["look"]


# ---- item 10: short history -------------------------------------------------------------------------------------------
def test_short_history_is_a_fact_and_unjudged_checks_stay_unjudged():
    S = _S(_bars(UPTREND[:120]))
    f = F.build(S, _ctx(S, {"rs_rating": {"rating": 95}}))
    assert f["history"] == {"sessions": 120, "first": S.t(0)}
    by = {c["key"]: c["ok"] for c in f["template"]["checks"]}
    assert by["c_150_200"] is None and by["200_rising"] is None and by["low_30"] is None and by["high_25"] is None
    assert by["rs_70"] is True and by["c_50"] is True
    keys = [i["key"] for i in f["items"]]
    assert keys[0] == "history" and "stage" not in keys
    assert "(under 1y)" in next(i["text"] for i in f["items"] if i["key"] == "template")
    assert F.build(S, _ctx(S), broken=True)["history"] is None      # a data break is not an IPO


def test_short_history_charts_build_with_no_error_and_a_read():
    for n in (30, 31, 45, 60, 90, 120, 160, 200, 251):
        for path in (UPTREND, DOWNTREND, _path((90, 40), (60, 60), (85, 300), start=30)):
            p = compose.analyze("IPO", bars=_bars(path[:n]), debug=True)
            assert "error" not in p and p["validated"] is True, (n, p.get("debug", {}).get("invalid"))
            assert not p["debug"].get("errors"), (n, p["debug"]["errors"])
            assert p["read_line"] and p["facts"]["history"]["sessions"] == n


# ---- item 11: ants ----------------------------------------------------------------------------------------------------
def test_ants_needs_12_up_closes_of_15():
    base = [100.0] * 60
    up12 = base + [100 + i for i in range(1, 13)] + [111.5, 111.0, 110.5]          # 12 up, 3 down
    S = _S(_bars(up12, wiggle=0.0))
    a = F.ants(S)
    assert a["up"] == 12 and a["of"] == 15
    up11 = base + [100 + i for i in range(1, 12)] + [110.5, 110.0, 109.5, 109.0]
    assert F.ants(_S(_bars(up11, wiggle=0.0))) is None
    assert "ants" not in [i["key"] for i in F.build(S, _ctx(S))["items"]]          # the now chip says it, not the row


# ---- the payload ------------------------------------------------------------------------------------------------------
def test_facts_ride_the_payload_and_pass_the_text_guard():
    p = compose.analyze("FIX", bars=_bars(UPTREND), opts={"rs_rating": {"rating": 90}})
    assert K.validate(p) == [] and "facts" in K.OPTIONAL_PAYLOAD_KEYS
    assert p["facts"]["template"]["passed"] == 8
    for it in p["facts"]["items"]:
        assert C.check(it["text"]) == [], it
    bad = dict(p, facts=dict(p["facts"], items=[{"key": "x", "text": "a 90% win rate"}]))
    assert any("facts.x" in s for s in K.validate(bad))


def test_the_route_passes_the_facts_through():
    from api.routers import chart_iq as R
    assert "facts" in R._V6_FIELDS


def test_a_facts_failure_leaves_the_read_whole(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("facts broke")
    monkeypatch.setattr(F, "build", boom)
    p = compose.analyze("FIX", bars=_bars(UPTREND), debug=True)
    assert "facts" not in p and p["validated"] is True
    assert any(e.startswith("facts:") for e in p["debug"]["errors"])


# ---- item 6: 3 weeks tight as a trigger candidate ---------------------------------------------------------------------
def test_three_weeks_tight_high_is_a_trigger_candidate():
    bars = _bars(UPTREND)
    close = bars[-1]["c"]
    twt = {"id": "pattern:twt:x", "area": "pattern", "type": "line", "role": "bull", "label": "3 weeks tight",
           "detail": {"kind": "3wt", "top": round(close * 1.01, 2), "low": round(close * 0.98, 2)}, "sens": 3}
    payload = {"areas": {"pattern": [twt], "sr": [], "candle": []}, "candle_now": None}
    t = PL.find_trigger(payload, bars, atr=close * 0.02, downtrend=False)
    assert t["label"] == "3 weeks tight high" and t["price"] == twt["detail"]["top"] or t["source"] == "day high"
    # the day high is lower here; the earliest valid call wins unless the structural call is within SAME_CALL_ATR
    assert t["price"] <= twt["detail"]["top"]
    old = PL.TWT_ADDON
    try:
        PL.TWT_ADDON = False
        t2 = PL.find_trigger(payload, bars, atr=close * 0.02, downtrend=False)
        assert t2 is None or t2["label"] != "3 weeks tight high"
    finally:
        PL.TWT_ADDON = old
    assert PL.find_trigger(payload, bars, atr=close * 0.02, downtrend=True) is None


# ---- failure modes ----------------------------------------------------------------------------------------------------
BASE_CHART = (_path((60, 200), (100, 260), (88, 25), (99, 20), (91, 15), (98, 12), (94, 8), start=30))


def _key_read(p):
    piv = next((m for m in p["areas"]["pattern"] if m["type"] == "pivot" and K.sens_of(m) <= C.SENS_DEFAULT), None)
    shape = next((m for m in p["areas"]["pattern"] if m["type"] in ("box", "bowl", "w") and K.sens_of(m) <= 3), None)
    trig = (p.get("plan") or {}).get("trigger") or {}
    return (piv and piv["price"], piv and piv["detail"].get("state"), shape and shape["label"],
            trig.get("price"), trig.get("source"))


def test_window_start_does_not_move_the_active_base_pivot_or_trigger():
    bars = _bars(BASE_CHART)
    reads = {n: _key_read(compose.analyze("FIX", bars=bars[-n:])) for n in (len(bars), len(bars) - 40, len(bars) - 80)}
    assert len(set(reads.values())) == 1, reads
    assert all(x is not None for x in next(iter(reads.values()))), reads      # a base, its pivot and a trigger exist


def test_an_unadjusted_split_draws_no_fake_gap_or_level():
    closes = _path((200, 300), start=120)
    b = _bars(closes)
    k = 260
    for x in b[k:]:                                            # a 2:1 split the vendor never adjusted
        for f in ("o", "h", "l", "c"):
            x[f] /= 2.0
        x["v"] *= 2.0
    p = compose.analyze("FIX", bars=b)
    assert K.validate(p) == []
    assert p.get("notice") and (p.get("plan") is None or p["plan"]["trigger"] is None)
    assert p["bars"][0]["t"] >= b[k]["t"]                      # only the sessions after the break are read
    hi = max(x["h"] for x in b[k:])
    for a in C.AREAS:
        for m in p["areas"][a]:
            for key in ("price", "lo", "hi"):
                if m.get(key) is not None:
                    assert m[key] <= hi * 1.05, (a, m["id"], m[key])
    assert not [m for m in p["areas"]["gap"] if m.get("d0") == b[k]["t"]]


def test_level_5_stays_inside_the_ladder():
    for path in (BASE_CHART, UPTREND, DOWNTREND, _noisy(600, amp=0.15)):
        p = compose.analyze("FIX", bars=_bars(path))
        for a in C.AREAS:
            marks = [m for m in p["areas"][a] if K.sens_of(m) <= 5 and not (a == "pattern" and m["type"] == "pivot")]
            assert len(marks) <= C.BUDGET["sens"][a][4] + (2 if a == "pattern" else 0), (a, len(marks))


_PRICE = re.compile(r"(?<![\d.])\d+\.\d{2}(?!\d)")


def _payload_prices(p):
    out = set()
    for a in C.AREAS:
        for m in p["areas"][a]:
            for key in ("price", "lo", "hi"):
                if isinstance(m.get(key), (int, float)):
                    out.add(C.px(m[key]))
            for q in (m.get("pts") or []) + (m.get("pts2") or []):
                out.add(C.px(q["p"]))
            d = m.get("detail") or {}
            for v in d.values():
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    out.add(C.px(v))
    return out


def test_every_price_the_read_quotes_is_in_the_payload():
    for path in (BASE_CHART, UPTREND, DOWNTREND, _breakout_bars()):
        bars = path if isinstance(path[0], dict) else _bars(path)
        p = compose.analyze("FIX", bars=bars)
        have = _payload_prices(p)
        for x in _PRICE.findall(p["read_line"]):
            assert x in have, (x, p["read_line"])
