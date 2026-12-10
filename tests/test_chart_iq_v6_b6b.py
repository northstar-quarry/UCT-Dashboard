"""Chart IQ r20 B6b (v6.23): trend level 5 shows every pool line (owner 12/09: "even the highest sensitivity misses a
lot"). Synthetic bars only (the repo is public)."""
from __future__ import annotations

import datetime
import math

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import trend as T


def _dates(n, start=datetime.date(2023, 1, 3)):
    d, out = start, []
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += datetime.timedelta(days=1)
    return out


def _bars(n=260):
    """A choppy up-and-down tape: many swings, so the pool holds far more lines than the level-4 pass reads."""
    ds = _dates(n)
    out = []
    for i in range(n):
        c = 100 + 12 * math.sin(i / 9.0) + 6 * math.sin(i / 3.1) + 0.05 * i
        o = out[-1]["c"] if out else c
        out.append({"t": ds[i], "o": o, "c": c, "h": max(o, c) * 1.01, "l": min(o, c) * 0.99, "v": 1e6})
    return out


def _S():
    return C.build(C.clean(_bars()))


def _l5(res):
    return [m for m in res.get("extra") or [] if (m.get("detail") or {}).get("l5")]


def test_level_5_ships_pool_lines_past_the_level_4_pass():
    S = _S()
    res = T.find(S, C.make_ctx(S, "FIX"))
    l5 = _l5(res)
    assert l5, "level 5 must add pool lines beyond the level-4 pass"
    assert all(m["sens"] == 5 for m in l5)
    assert len(l5) <= T.SENS5_MAX
    ids = [m["id"] for m in res["marks"] + res["extra"]]
    assert len(ids) == len(set(ids))
    # every level-5 line is a line the level-4 proof would have cut or never read: no duplicate of a shown line
    shown = [m for m in res["extra"] if not (m.get("detail") or {}).get("l5")] + list(res["marks"])
    for m in l5:
        assert all(m["pts"][:2] != q.get("pts", [])[:2] for q in shown)


def test_level_5_off_switch_restores_the_old_extras(monkeypatch):
    S = _S()
    monkeypatch.setattr(T, "SENS5_ALL", False)
    assert _l5(T.find(S, C.make_ctx(S, "FIX"))) == []


def test_the_default_levels_do_not_change():
    S = _S()
    on = T.find(S, C.make_ctx(S, "FIX"))
    T.SENS5_ALL = False
    try:
        off = T.find(S, C.make_ctx(S, "FIX"))
    finally:
        T.SENS5_ALL = True
    assert on["marks"] == off["marks"]
    assert [m["id"] for m in on["extra"] if not (m.get("detail") or {}).get("l5")] == [m["id"] for m in off["extra"]]


def _line(id_, d0, p0, d1, p1, l5=False, priority=50):
    return {"id": id_, "area": "trend", "type": "line", "role": "resistance", "label": "Downtrend line",
            "priority": priority, "pts": [{"d": d0, "p": p0}, {"d": d1, "p": p1}],
            "detail": {"trend": "down", "l5": l5} if l5 else {"trend": "down"}}


def test_c14a_keeps_a_level_5_line_that_only_ends_at_a_drawn_lines_price():
    S = _S()
    ctx = C.make_ctx(S, "FIX")
    t = [b["t"] for b in S.bars]
    k = S.n - 1
    now = 100.0
    drawn = _line("trend:a", t[k - 10], now + 2, t[k - 2], now + 0.4)             # a short flag line
    for l5, survives in ((True, True), (False, False)):
        long_ = _line("trend:b", t[k - 120], now + 40, t[k - 30], now + 10, l5=l5, priority=10)
        f = (lambda m: lambda i: m["pts"][0]["p"] + (m["pts"][1]["p"] - m["pts"][0]["p"]) * (i - t.index(m["pts"][0]["d"]))
             / (t.index(m["pts"][1]["d"]) - t.index(m["pts"][0]["d"])))
        assert abs(f(long_)(k) - f(drawn)(k)) <= compose.DUP_LINE_ATR * ctx.atr   # same price today ...
        areas = {a: [] for a in C.AREAS}
        areas["trend"] = [drawn, long_]
        compose.c14_hygiene(areas, S, ctx, [])
        assert ("trend:b" in [m["id"] for m in areas["trend"]]) is survives    # ... another line all the same


def test_trend_level_5_ladder_has_room():
    assert C.BUDGET["sens"]["trend"][4] >= T.SENS5_MAX + 5


# ---- r20 C19: a Setups & signals idea is said once per bar ------------------------------------------------------------

def _mk(area, label, d0, kind=None):
    m = {"id": "%s:%s:%s" % (area, label, d0), "area": area, "type": "marker", "label": label, "d0": d0,
         "priority": 50, "yields_to": [], "detail": {}}
    if kind:
        m["detail"]["kind"] = kind
    return m


def test_c19_drops_a_concept_another_area_already_names_on_that_bar():
    areas = {a: [] for a in C.AREAS}
    areas["pattern"] = [_mk("pattern", "Pullback 21 EMA", "2026-10-15")]
    areas["candle"] = [_mk("candle", "Oops reversal", "2026-10-15")]
    areas["concepts"] = [_mk("concepts", "21 EMA pullback", "2026-10-15", "ma_pullback"),
                         _mk("concepts", "Oops trigger", "2026-10-15", "oops_trigger"),
                         _mk("concepts", "Oops trigger", "2026-10-14", "oops_trigger"),       # another bar: kept
                         _mk("concepts", "Launch pad", "2026-10-15", "launch_pad")]           # another idea: kept
    log = []
    compose.c19_concept_said_once(areas, log)
    assert [(m["label"], m["d0"]) for m in areas["concepts"]] == [("Oops trigger", "2026-10-14"),
                                                                   ("Launch pad", "2026-10-15")]
    assert len(log) == 2
    assert [m["label"] for m in areas["pattern"] + areas["candle"]] == ["Pullback 21 EMA", "Oops reversal"]


def test_c19_runs_in_cross_area():
    import inspect
    assert "c19_concept_said_once(areas, log)" in inspect.getsource(compose.cross_area)


def test_c19_one_inside_day_per_bar():
    areas = {a: [] for a in C.AREAS}
    areas["pattern"] = [_mk("pattern", "Inside day", "2026-10-14")]
    areas["candle"] = [_mk("candle", "Inside day", "2026-10-14"), _mk("candle", "Inside day", "2026-10-13")]
    compose.c19_concept_said_once(areas, [])
    assert [m["d0"] for m in areas["candle"]] == ["2026-10-13"] and len(areas["pattern"]) == 1
