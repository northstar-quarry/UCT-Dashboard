"""Chart IQ v6.13 sensitivity levels (owner 12/08: "5 different levels of heightened sensitivity to show more stuff or
less stuff for each of the features"): every mark carries `sens` (the lowest level 1-5 it shows at), the default level 3
is the pre-v6.13 read, levels 4-5 add the weaker candidates the areas used to drop.

SYNTHETIC bars only (seeded random walks; the repo is public): no bars.db, no real market data, no names.
"""
import datetime as dt
import math
import random

import pytest

from api.services.chart_iq.v6 import candle, common as C, compose, contract as K, cycle, pattern, plan, sr, trend

LADDER = C.BUDGET["sens"]


def walk(seed, n=600, start=50.0, drift=0.0004, vol=0.022, gap_p=0.05):
    """A seeded random walk with the odd opening gap and volume spike. Weekdays only. Made-up prices."""
    r = random.Random(seed)
    bars, day, c = [], dt.date(2023, 1, 2), start
    for _ in range(n):
        while day.weekday() >= 5:
            day += dt.timedelta(days=1)
        g = r.gauss(0, vol * 2.5) if r.random() < gap_p else 0.0
        o = c * (1 + g)
        cc = o * (1 + r.gauss(drift, vol))
        h = max(o, cc) * (1 + abs(r.gauss(0, vol / 2)))
        lo = min(o, cc) * (1 - abs(r.gauss(0, vol / 2)))
        v = int(1e6 * math.exp(r.gauss(0, 0.4)) * (3 if g else 1))
        bars.append({"t": day.isoformat(), "o": round(o, 2), "h": round(h, 2), "l": round(lo, 2), "c": round(cc, 2), "v": v})
        c = cc
        day += dt.timedelta(days=1)
    return bars


SEEDS = [(s, -0.0006 + 0.0002 * (s % 10)) for s in range(1, 13)]


@pytest.fixture(scope="module")
def payloads():
    return [compose.analyze("SYN%d" % s, bars=walk(s, drift=d)) for s, d in SEEDS]


def _count(p, area, lv):
    return sum(1 for m in p["areas"][area] if m["sens"] <= lv)


# ------------------------------------------------------------------------------------------------------------ stamping

def test_every_mark_has_a_sens_1_to_5_and_the_payload_validates(payloads):
    assert compose.VERSION == "v6.26"
    for p in payloads:
        assert K.validate(p) == [] and p["validated"] is True, K.validate(p)[:5]
        for a in C.AREAS:
            for m in p["areas"][a]:
                assert isinstance(m["sens"], int) and 1 <= m["sens"] <= 5, (a, m["id"], m.get("sens"))
                assert not C.check(m["label"]) and not C.check(m["hover"]["text"])
                assert "EP" not in m["label"].split()


def test_level_1_is_small_and_levels_only_ever_add(payloads):
    for p in payloads:
        for a in C.AREAS:
            n = [_count(p, a, lv) for lv in range(1, 6)]
            assert n == sorted(n), (a, n)                                   # level 5 >= ... >= level 1
            unit = 1 if a == "pattern" else 0                               # the current shape + its pivot are one
            assert n[0] <= LADDER[a][0] + unit, (a, n)
            assert n[4] <= max(C.BUDGET["desktop"][a], LADDER[a][4]), (a, n)


def test_levels_4_and_5_genuinely_show_more(payloads):
    """The relaxed caps / thresholds yield extra marks on a typical chart (summed over the synthetic set)."""
    more = {a: sum(_count(p, a, 5) - _count(p, a, 3) for p in payloads) for a in C.AREAS}
    for a in ("sr", "trend", "candle", "cycle"):
        assert more[a] > 0, more
    # and an extra never sits at the default level
    for p in payloads:
        for a in C.AREAS:
            assert _count(p, a, 3) <= C.BUDGET["desktop"][a]


def _strip(monkeypatch, on):
    for mod in (sr, trend, candle, cycle):
        monkeypatch.setattr(mod, "SENS_EXTRAS", on)
    monkeypatch.setattr(pattern, "SENS_HIST_MAX", pattern.SENS_HIST_MAX if on else 0)


def test_the_default_level_is_unchanged_by_the_extras(monkeypatch):
    """What every view draws at the default level, the plan and the read line are the same with the level 4-5 extras on
    and off (the extras run through their own pass and never move a drawn mark)."""
    allon = {a: 3 for a in C.AREAS}
    for s, d in SEEDS[:8]:
        bars = walk(s, drift=d)
        _strip(monkeypatch, False)
        off = compose.analyze("SYN", bars=bars)
        _strip(monkeypatch, True)
        on = compose.analyze("SYN", bars=bars)
        assert sum(len(v) for v in on["areas"].values()) >= sum(len(v) for v in off["areas"].values())
        assert on["read_line"] == off["read_line"] and on.get("plan") == off.get("plan")
        for view in (allon, C.DEFAULT_AREAS, ("gap",), ("sr",), {"sr": 3, "gap": 3}):
            for phone in (False, True):
                a = [(m["id"], th, gh) for m, th, gh in compose.select_view(off, view, phone)]
                b = [(m["id"], th, gh) for m, th, gh in compose.select_view(on, view, phone)]
                assert a == b, (s, view, phone)
        assert [m["id"] for m in compose.focus_marks(off, allon)] == [m["id"] for m in compose.focus_marks(on, allon)]
        for a_ in C.AREAS:
            assert [m["id"] for m in off["areas"][a_] if m["sens"] <= 3] == \
                   [m["id"] for m in on["areas"][a_] if m["sens"] <= 3]


def test_select_view_by_level_adds_marks_up_the_ladder(payloads):
    for p in payloads:
        n = [len(compose.select_view(p, {a: lv for a in C.AREAS})) for lv in range(1, 6)]
        assert n == sorted(n), n
        assert compose.select_view(p, {a: 0 for a in C.AREAS}) == []
        # True is the default level; a tuple of areas is each at the default level
        assert [m["id"] for m, _, _ in compose.select_view(p, {a: True for a in C.AREAS})] == \
               [m["id"] for m, _, _ in compose.select_view(p, tuple(C.AREAS))]
        for m, _, _ in compose.select_view(p, {a: 2 for a in C.AREAS}):
            assert m["sens"] <= 2


# ------------------------------------------------------------------------------------------------- the pure functions

def _m(area, mid, priority, **kw):
    return dict({"id": "%s:%s" % (area, mid), "area": area, "type": "level", "priority": priority, "detail": {}}, **kw)


def test_stamp_base_sens_ranks_by_priority_and_never_trims_the_default_level():
    ms = [_m("sr", i, 90 - 5 * i) for i in range(10)]
    compose.stamp_base_sens("sr", ms, 50.0)
    assert [m["sens"] for m in ms] == [1, 1, 2, 3, 3, 3, 3, 3, 3, 3]       # sr ladder 2/3/6 (r15 H13): the rest stay at 3


def test_stamp_base_sens_puts_the_current_pattern_and_its_pivot_at_level_1():
    shape = dict(_m("pattern", "base", 95), type="box", detail={"current": True})
    piv = dict(_m("pattern", "pivot", 92), type="pivot")
    setup = dict(_m("pattern", "setup", 82), type="marker")
    old = dict(_m("pattern", "old", 72), type="box", detail={"current": False})
    ms = [shape, piv, setup, old]
    compose.stamp_base_sens("pattern", ms, 50.0)
    assert [m["sens"] for m in ms] == [1, 1, 2, 3]


def test_stamp_base_sens_gaps_keys_low_the_rest_at_4_and_5():
    def g(i, key, lo):
        return {"id": "gap:%d" % i, "area": "gap", "type": "band", "priority": 70, "lo": lo, "hi": lo + 1,
                "detail": {"key": key}}
    ms = [g(1, True, 49.0), g(2, False, 40.0), g(3, True, 52.0)] + [g(10 + i, False, 20.0 + i) for i in range(14)]
    compose.stamp_base_sens("gap", ms, 50.0)
    by = {m["id"]: m["sens"] for m in ms}
    assert by["gap:1"] == 1 and by["gap:3"] == 2                            # keys, nearest first
    assert sorted(v for k, v in by.items() if k not in ("gap:1", "gap:3")).count(4) == LADDER["gap"][3] - 2
    assert by["gap:2"] == 4                                                  # the nearest non-key gap is the first at 4
    assert max(by.values()) == 5


def test_stamp_extra_sens_respects_the_ladder():
    ex = [dict(_m("trend", i, 40 - i), sens=4) for i in range(6)] + [dict(_m("trend", "w%d" % i, 30), sens=5) for i in range(24)]
    kept = compose.stamp_extra_sens("trend", 2, ex)
    lv = [m["sens"] for m in kept]
    assert lv.count(4) == LADDER["trend"][3] - 2                            # level 4 shows 5 trend marks in all
    assert 2 + len(kept) == LADDER["trend"][4]                               # level 5 shows 20
    assert lv == sorted(lv)
    # a default level already at the level-4 count still gets one more at 4, then level 5 up to its count
    kept = compose.stamp_extra_sens("trend", 5, [dict(_m("trend", i, 40), sens=4) for i in range(6)])
    assert [m["sens"] for m in kept] == [4] + [5] * min(5, LADDER["trend"][4] - 6)


def test_level_caps_and_levels_of():
    b = C.BUDGET
    assert [compose.level_cap(b, "sr", lv) for lv in range(1, 6)] == [10, 10, 10, 10, 14]
    assert compose.level_cap(b, "trend", 5) == 20 and compose.level_cap(b, "trend", 3) == 4
    assert compose.level_cap(b, "sr", 3, phone=True) == 4 and compose.level_cap(b, "sr", 5, phone=True) == 8
    assert compose.global_cap_at(b, {"sr": 5, "trend": 3}) == b["desktop"]["global"] + 4
    assert compose.levels_of({"sr": True, "trend": False, "gap": 9, "cycle": 2}) == \
        {"sr": 3, "trend": 0, "pattern": 0, "candle": 0, "cycle": 2, "gap": 5, "ref": 0, "concepts": 0}
    assert compose.levels_of(("sr",)) == {"sr": 3, "trend": 0, "pattern": 0, "candle": 0, "cycle": 0, "gap": 0, "ref": 0, "concepts": 0}
    assert compose.view_level("gap", 3, {"gap"}) == 5 and compose.view_level("gap", 3, {"gap", "sr"}) == 3


def test_plan_focus_and_state_read_the_default_level_only(payloads):
    for p in payloads:
        for m in plan._marks(p, "sr"):
            assert m["sens"] <= 3
        for m in compose.focus_marks(p, {a: 5 for a in C.AREAS}):
            assert m["area"] == "gap" or m["sens"] <= 3
    q = {"areas": {"sr": [{"id": "sr:1", "sens": 5}, {"id": "sr:2", "sens": 3}, {"id": "sr:3"}], "gap": [{"id": "gap:1", "sens": 5}]}}
    assert [m["id"] for m in plan._marks(q, "sr")] == ["sr:2", "sr:3"]
    assert [m["id"] for m in compose.default_areas(q["areas"])["gap"]] == ["gap:1"]    # Focus keeps its own gap rule


# ------------------------------------------------------------------------------------------------------------ contract

def test_contract_sens_field_and_caps():
    S = C.build(C.clean(walk(1, n=80)))
    lv = K.mark("sr", "level", "support", "S 50.00", anchors=(50.0,), price=50.0, d0=S.t(5))
    assert K.validate_mark(lv) == []
    for bad in (0, 6, True, "3", 2.0):
        assert any("sens" in x for x in K.validate_mark(dict(lv, sens=bad))), bad
    for good in (1, 3, 5):
        assert K.validate_mark(dict(lv, sens=good)) == []
    cap = C.BUDGET["desktop"]["sr"]
    marks = [dict(lv, id="sr:%d" % i, sens=3) for i in range(cap)] + [dict(lv, id="sr:x%d" % i, sens=5) for i in range(4)]
    assert K.area_cap("sr", marks) == []                                  # extras over the default budget are fine
    assert K.area_cap("sr", marks + [dict(lv, id="sr:y", sens=2)])        # one more at the default level is not
    over = [dict(lv, id="sr:%d" % i, sens=5) for i in range(LADDER["sr"][4] + 1)]
    assert K.area_cap("sr", over)                                         # nor past the level-5 ceiling
