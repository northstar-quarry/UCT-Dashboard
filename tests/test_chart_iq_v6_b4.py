"""Chart IQ r19 B4 (v6.21): context chips from the existing authorities, on SYNTHETIC data only (no bars.db, no real market
data, no ledger data; the repo is public).

  5   the RS line chip: the blue dot (the latest 52-week high of THE RS line, relative_strength's own columns and
      last_rs_high), dated while recent, "before price"; the divergence (price at its high, the line under its own)
  7   the market chip: the follow-through day and the distribution-day count from Breadth Monitor rows, the held regime
      label (never computed here), power trend never said
  12  the group chip: GRPS's rank, its 4-week change and breadth shares; leaders setting up from the at-a-trigger rows
  owner 12/09 additions: (a) an H&S needs a real trend into its left shoulder, (b) the largest down day is never a
      market-wide selloff day and needs 1.5x volume, (c) Focus draws the nearest reference line / the reclaim's AVWAP
  failure modes: missing data (no empty chip, no crash), stale data (the chip says its date), every number a chip says is
      a number in the payload, no flicker t..t+10, the packed read re-held on the serving machine
"""
from __future__ import annotations

import datetime as dt
import math
import re
import sys

import pytest

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import compose
from api.services.chart_iq.v6 import context as CX
from api.services.chart_iq.v6 import health as H
from api.services.chart_iq.v6 import pattern as PT


# ---- fixtures -------------------------------------------------------------------------------------------------------
def days(n, start=dt.date(2024, 1, 2)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


def bars_from(closes, span=0.02, v=2_000_000, start=dt.date(2024, 1, 2)):
    ts = days(len(closes), start)
    return [{"t": t, "o": c * (1 - span / 4), "h": c * (1 + span), "l": c * (1 - span), "c": c, "v": v}
            for t, c in zip(ts, closes)]


def spy_of(bars, closes):
    return [{"t": b["t"], "c": c} for b, c in zip(bars, closes)]


def _nums(text):
    return [float(x) for x in re.findall(r"\d+(?:\.\d+)?", text.replace(",", ""))]


# ---- item 5: the RS line chip ----------------------------------------------------------------------------------------
def test_blue_dot_today_with_price():
    b = bars_from([50 + 0.1 * k for k in range(300)])                    # a steady climb against a flat SPY
    ctx = CX.build(b, "FIX", spy_bars=spy_of(b, [400.0] * len(b)))
    it = next(i for i in ctx["items"] if i["key"] == "rs_line")
    assert it["text"] == "RS line new high" and it["dot"] is True
    assert ctx["rs_line"]["last_high"]["ago"] == 0 and ctx["rs_line"]["last_high"]["before_price"] is False


def _before_price(extra=0):
    # price tops at 60 and drifts lower while SPY falls harder: the RS line makes new highs, price does not
    closes = [40 + 0.1 * k for k in range(201)] + [60 - 0.04 * t for t in range(1, 101)]
    spy = [400.0] * 201 + [400 - 0.6 * t for t in range(1, 101)]
    closes += [closes[-1] * (1 - 0.002 * t) for t in range(1, extra + 1)]     # then the line eases off its high
    spy += [spy[-1]] * extra
    b = bars_from(closes)
    return b, spy_of(b, spy)


def test_blue_dot_before_price_is_dated_while_recent_then_ages_out():
    b, s = _before_price(0)
    it = next(i for i in CX.build(b, "FIX", spy_bars=s)["items"] if i["key"] == "rs_line")
    assert it["text"] == "RS line new high before price" and it["dot"] and "before price" in it["title"]
    b, s = _before_price(3)
    ctx = CX.build(b, "FIX", spy_bars=s)
    it = next(i for i in ctx["items"] if i["key"] == "rs_line")
    lh = ctx["rs_line"]["last_high"]
    assert lh["ago"] == 3 and it["text"] == "RS line new high before price " + C.md(lh["d"])
    b, s = _before_price(CX.RS_RECENT + 1)
    ctx = CX.build(b, "FIX", spy_bars=s)
    assert ctx["rs_line"]["last_high"]["ago"] == CX.RS_RECENT + 1
    assert all(i["key"] != "rs_line" or not i.get("dot") for i in ctx["items"])


def _divergence():
    # price makes a new closing high on the last bar while SPY ran harder: the RS line sits well under its own high
    n = 300
    closes = [50 + 0.1 * k for k in range(n)]
    spy = [400.0] * 200 + [400.0 * (1 + 0.004 * t) for t in range(1, n - 199)]
    b = bars_from(closes)
    return b, spy_of(b, spy)


def test_divergence_price_high_rs_line_under():
    b, s = _divergence()
    ctx = CX.build(b, "FIX", spy_bars=s)
    dv = ctx["rs_line"]["divergence"]
    assert dv is not None and dv["d"] == b[-1]["t"] and dv["rs_off_pct"] >= CX.RS_DIV_PCT
    it = next(i for i in ctx["items"] if i["key"] == "rs_line")
    assert it["text"] == "Price high %s, RS line %.1f%% under" % (C.md(dv["d"]), dv["rs_off_pct"])
    assert "dot" not in it


def test_no_divergence_when_the_rs_line_keeps_up():
    b = bars_from([50 + 0.1 * k for k in range(300)])
    assert CX.build(b, "FIX", spy_bars=spy_of(b, [400.0] * len(b)))["rs_line"]["divergence"] is None


def test_the_rs_facts_are_the_authority_s_own_reading(monkeypatch):
    """One RS source: the chip moves when relative_strength.last_rs_high moves (never a second definition here)."""
    from api.services import relative_strength as RS
    b, s = _divergence()
    monkeypatch.setattr(RS, "last_rs_high", lambda cols, times: {"index": len(times) - 1, "time": times[-1],
                                                                  "beforePrice": True, "redDay": None, "barsAgo": 0})
    ctx = CX.build(b, "FIX", spy_bars=s)
    assert ctx["rs_line"]["last_high"] == {"d": b[-1]["t"], "before_price": True, "ago": 0}
    assert ctx["rs_line"]["divergence"] is None                        # the RS line made a high since: no divergence
    it = next(i for i in ctx["items"] if i["key"] == "rs_line")
    assert it["text"] == "RS line new high before price" and it["dot"]
    import inspect
    src = inspect.getsource(CX)
    assert "252" not in src and "DEFAULT_LOOKBACK" in src              # the authority's lookback, none of its own


# ---- item 7: the market chip -----------------------------------------------------------------------------------------
ROWS = [{"date": "2026-11-20", "is_ftd": False, "qqq_dist_days": 6, "spy_dist_days": 5},
        {"date": "2026-11-26", "is_ftd": True, "qqq_dist_days": 2, "spy_dist_days": 2},
        {"date": "2026-12-07", "is_ftd": False, "qqq_dist_days": 4, "spy_dist_days": 3},
        {"date": "2026-12-08", "is_ftd": False, "qqq_dist_days": None, "spy_dist_days": None},
        {"date": "2026-12-10", "is_ftd": True, "qqq_dist_days": 1, "spy_dist_days": 1}]      # after the day asked


def test_market_rows_point_in_time():
    mk = CX.market_from_rows(ROWS, "2026-12-08", regime="Label X")
    assert mk["dist_days"] == {"nasdaq": 4, "sp500": 3} and mk["asof"] == "2026-12-07"
    assert mk["ftd"] == {"d": "2026-11-26", "ago": 2} and mk["regime"] == "Label X"
    text, title, _ = CX._market_item(mk, "2026-12-08")
    assert text == "Market: Label X, FTD 11/26, 4 dist. days"
    assert "Nasdaq 100 4" in title and "S&P 500 3" in title
    assert not re.search(r"power", text + title, re.I)                  # power trend: OFF by owner direction


def test_market_missing_and_stale():
    assert CX.market_from_rows([], "2026-12-08") is None
    assert CX.market_from_rows(None, "2026-12-08") is None
    assert CX.market_from_rows([{"date": "2026-12-07"}], "2026-12-08") is None        # nothing to say: no empty chip
    mk = CX.market_from_rows(ROWS[:3], "2026-12-16")                    # 7 sessions behind the chart
    text = CX._market_item(mk, "2026-12-16")[0]
    assert text.endswith(" (as of 12/7)")
    mk = CX.market_from_rows(ROWS[:3], "2026-12-08")                    # one session behind: the normal morning lag
    assert "as of" not in CX._market_item(mk, "2026-12-08")[0]


def test_read_market_is_fail_soft_and_cached(monkeypatch):
    CX._MARKET_CACHE.clear()
    calls = []

    class BM:
        @staticmethod
        def get_history(days, end=None, anchor="le"):
            calls.append((days, end))
            return ROWS
    import api.services as _svc                                         # `from api.services import breadth_monitor`
    monkeypatch.setitem(sys.modules, "api.services.breadth_monitor", BM)    # reads the package attribute first once
    monkeypatch.setattr(_svc, "breadth_monitor", BM, raising=False)        # another test imported the real module
    monkeypatch.setattr(CX, "_held_regime_label", lambda: None)
    assert CX.read_market("2026-12-08", latest=False)["dist_days"]["nasdaq"] == 4
    CX.read_market("2026-12-08", latest=False)
    assert calls == [(CX.MARKET_SESSIONS, "2026-12-08")]                 # one read per day per TTL, never per chart
    CX._MARKET_CACHE.clear()

    class Boom:
        @staticmethod
        def get_history(*a, **k):
            raise RuntimeError("no breadth db")
    monkeypatch.setitem(sys.modules, "api.services.breadth_monitor", Boom)
    monkeypatch.setattr(_svc, "breadth_monitor", Boom, raising=False)
    assert CX.read_market("2026-12-08", latest=True) is None
    CX._MARKET_CACHE.clear()


def test_the_regime_label_is_read_never_computed(monkeypatch):
    from api.services import voice_regime_classifier as VR
    from api.services import voice_regime_held as VH
    monkeypatch.setattr(VR, "get_current_regime", lambda **k: (_ for _ in ()).throw(AssertionError("computed")))
    monkeypatch.setattr(VH, "held_regime", lambda: None)
    assert CX._held_regime_label() is None
    rid = VR.REGIMES[0]
    monkeypatch.setattr(VH, "held_regime", lambda: ({"regime": rid}, 0.0))
    assert CX._held_regime_label() == VR.label_of(rid)
    monkeypatch.setattr(VH, "held_regime", lambda: ({"regime": "junk"}, 0.0))
    assert CX._held_regime_label() is None                              # the unknown sentinel is no chip


# ---- item 12: the group chip and its leaders --------------------------------------------------------------------------
GROUP = {"rank": 12, "of": 197, "chg_4w": 19, "name": "Synthetic Widgets", "asof": "2026-12-07",
         "breadth": {"above50": 62.0, "above200": 71.0, "near_high": 30.0}}


def test_group_chip_rank_change_breadth():
    text, title, _ = CX._group_item(GROUP, "2026-12-08")
    assert text == "Group 12/197, up 19 in 4w"
    assert title.startswith("Synthetic Widgets: industry rank 12 of 197.") and "62% over the 50-day" in title
    down = dict(GROUP, chg_4w=-4)
    assert CX._group_item(down, "2026-12-08")[0] == "Group 12/197, down 4 in 4w"
    assert CX._group_item(dict(GROUP, chg_4w=None, asof="2026-12-01"), "2026-12-08")[0] == "Group 12/197 (as of 12/1)"


def test_read_group_adds_grps_detail(monkeypatch):
    monkeypatch.setattr(CX, "_group_map", lambda s: {"TST": {"group_rank": 12, "group_rank_of": 197,
                                                             "group_rank_chg_4w": 19}})
    monkeypatch.setattr(CX, "_group_detail", lambda: {"session": "2026-12-07",
                                                      "blocks": {"Synthetic Widgets": GROUP["breadth"]},
                                                      "of_ticker": {"TST": "Synthetic Widgets"}, "members": {}})
    g = CX.read_group("TST", "2026-12-08", latest=True)
    assert g == dict(GROUP)
    monkeypatch.setattr(CX, "_group_detail", lambda: (_ for _ in ()).throw(RuntimeError("not held")))
    assert CX.read_group("TST", "2026-12-08", latest=True) == {"rank": 12, "of": 197, "chg_4w": 19}


def test_leaders_setting_up():
    rows = [{"ticker": "AAA", "rs_rating": 95, "asof": "2026-12-07"}, {"ticker": "BBB", "rs_rating": 70, "asof": "2026-12-07"},
            {"ticker": "TST", "rs_rating": 99, "asof": "2026-12-07"}, {"ticker": "CCC", "rs_rating": None, "asof": "2026-12-07"},
            {"ticker": "DDD", "rs_rating": 91, "asof": "2026-12-07"}, {"ticker": "EEE", "rs_rating": 85, "asof": "2026-12-07"},
            {"ticker": "FFF", "rs_rating": 99, "asof": "2026-12-07"},              # another group
            {"ticker": "GGG", "rs_rating": 80, "asof": "2026-12-07"}]
    members = ["AAA", "BBB", "TST", "CCC", "DDD", "EEE", "GGG"]
    ld = CX.leaders_from(rows, members, "TST", rating=lambda t, d: {"rating": 97} if t == "CCC" else None)
    assert [x["ticker"] for x in ld["names"]] == ["CCC", "AAA", "DDD"] and ld["n"] == 5   # self, laggard, other group out
    text, title, _ = CX._leaders_item(ld, "2026-12-08")
    assert text == "Leaders setting up: CCC, AAA, DDD" and "CCC RS 97" in title
    assert CX.leaders_from(rows, ["BBB", "TST"], "TST") is None
    assert CX.read_leaders("TST", GROUP, latest=False) is None
    assert CX.read_leaders("TST", {"rank": 3}, latest=True) is None               # no industry name: nothing to look up


# ---- failure modes ----------------------------------------------------------------------------------------------------
def _trend(n=300):
    return bars_from([50 * (1 + 0.002 * k) * (1 + 0.05 * math.sin(k / 9.0)) for k in range(n)])


def test_missing_data_leaves_no_empty_chip_and_no_crash():
    b = _trend()
    ctx = CX.build(b, "FIX", market=None, leaders={"names": []}, group={"rank": None})
    keys = [i["key"] for i in ctx["items"]]
    assert "market" not in keys and "leaders" not in keys and "group" not in keys
    assert all(i["text"].strip() for i in ctx["items"])
    ctx = CX.build(b, "FIX", market={"asof": None, "regime": None, "dist_days": None, "ftd": None})
    assert "market" not in [i["key"] for i in ctx["items"]]
    assert CX.rehold(None, "FIX", True) is None and CX.rehold({}, "FIX", True) == {}


def test_every_number_a_chip_says_is_in_the_payload():
    """The AI-read invariant: a number in a chip is a number in the structured context (nothing typed only in words)."""
    b, s = _divergence()
    mk = CX.market_from_rows(ROWS, "2026-12-08")
    ctx = CX.build(b, "FIX", spy_bars=s, rs_rating={"rating": 88, "asof": b[-1]["t"]}, group=GROUP, market=mk,
                   leaders={"asof": "2026-12-07", "names": [{"ticker": "AAA", "rs": 95}], "n": 1})
    held = set()

    def walk(x):
        if isinstance(x, dict):
            for v in x.values():
                walk(v)
        elif isinstance(x, (list, tuple)):
            for v in x:
                walk(v)
        elif isinstance(x, (int, float)) and not isinstance(x, bool):
            held.update({float(x), float(round(x)), float(round(x, 1)), abs(float(x))})
        elif isinstance(x, str) and re.match(r"^\d{4}-\d{2}-\d{2}$", x):
            held.update({float(int(x[5:7])), float(int(x[8:10]))})
    walk({k: v for k, v in ctx.items() if k not in ("items", "line")})
    for key in ("rs_line", "group", "market", "leaders", "rs"):
        it = next(i for i in ctx["items"] if i["key"] == key)
        for n in _nums(it["text"]):
            if key == "group" and n == 4:                                 # "in 4w": the authority's window name
                continue
            assert n in held, (key, it["text"], n)


def test_no_flicker_t_to_t_plus_10():
    """The chips read daily held facts: a chip never goes on-off-on across 11 consecutive sessions."""
    b, s = _before_price(12)
    seq = []
    for k in range(len(b) - 11, len(b)):
        ctx = CX.build(b[:k + 1], "FIX", spy_bars=s[:k + 1], group=GROUP,
                       market=CX.market_from_rows(ROWS, b[k]["t"]))
        seq.append({i["key"]: i["text"].split(" (as of")[0] for i in ctx["items"]})
    for key in ("rs_line", "group", "market"):
        on = [key in x for x in seq]
        flips = sum(1 for a, c in zip(on, on[1:]) if a != c)
        assert flips <= 1, (key, on)


def test_strip_text_passes_the_guard():
    b, s = _divergence()
    ctx = CX.build(b, "FIX", spy_bars=s, group=GROUP, market=CX.market_from_rows(ROWS, "2026-12-08", regime="Label X"),
                   leaders={"asof": "2026-12-07", "names": [{"ticker": "AAA", "rs": 95}], "n": 1})
    for it in ctx["items"]:
        assert C.check(it["text"]) == [] and C.check(it.get("title") or "") == []
        assert len(it.get("title") or "") <= CX.TITLE_MAX
        assert not re.search(r"\b(buy|sell|avoid|odds|probab)", it["text"] + (it.get("title") or ""), re.I)


def test_a_packed_read_is_re_held_on_the_serving_machine(monkeypatch):
    from api.services.chart_iq import pipeline
    b = _trend()
    packed = {"ticker": "TST", "context": CX.build(b, "TST")}
    assert "group" not in [i["key"] for i in packed["context"]["items"]]
    monkeypatch.setattr(CX, "read_group", lambda t, d, latest: dict(GROUP) if latest else None)
    monkeypatch.setattr(CX, "read_market", lambda d, latest: CX.market_from_rows(ROWS, "2026-12-08"))
    monkeypatch.setattr(CX, "read_leaders", lambda t, g, latest: {"asof": None, "names": [{"ticker": "AAA", "rs": 95}]})
    out = pipeline.v6_rehold(packed, "TST", True)
    keys = [i["key"] for i in out["context"]["items"]]
    assert {"group", "leaders", "market"} <= set(keys)
    assert "group" not in [i["key"] for i in packed["context"]["items"]]      # the cached original is untouched
    monkeypatch.setattr(CX, "read_market", lambda d, latest: (_ for _ in ()).throw(RuntimeError("x")))
    assert pipeline.v6_rehold(packed, "TST", True)["context"] == packed["context"]   # a failure keeps the packed one


def test_router_re_holds_the_packed_read():
    import inspect
    from api.routers import chart_iq as R
    assert "v6_rehold" in inspect.getsource(R.chart_iq)


# ---- owner additions 12/09 ----------------------------------------------------------------------------------------------
def _S(closes, vol=1e6):
    return C.build(C.clean(bars_from(closes, span=0.01, v=vol)))


def test_hs_top_needs_a_real_trend_into_the_left_shoulder():
    bounce = [80 - 30 * k / 199 for k in range(200)] + [50 * (1 + 0.12 * t / 40) for t in range(1, 41)]  # a 12% bounce in a decline
    S = _S(bounce)
    assert PT._hs_prior_ok(S, S.n - 1, True) is False
    run = [50.0] * 200 + [50 * (1 + 0.40 * t / 40) for t in range(1, 41)]           # a 40% advance
    S = _S(run)
    assert PT._hs_prior_ok(S, S.n - 1, True) is True
    slow = [40 * (1 + 0.0015 * k) for k in range(300)]                              # a slow trend over a rising 200-day
    S = _S(slow)
    assert PT._hs_prior_ok(S, S.n - 1, True) is True
    drop = [60.0] * 200 + [60 * (1 - 0.30 * t / 40) for t in range(1, 41)]          # inverse: a 30% decline in
    assert PT._hs_prior_ok(_S(drop), 239, False) is True
    dip = [60.0] * 200 + [60 * (1 - 0.12 * t / 40) for t in range(1, 41)]
    assert PT._hs_prior_ok(_S(dip), 239, False) is True   # 12/09 gate: the inverse keeps its own prior tests only


def test_a_weak_hs_is_kept_for_level_5_not_dropped():
    import inspect
    src = inspect.getsource(PT)
    assert PT.Pattern.__dataclass_fields__["weak"].default is False
    assert 'r.get("weak")' in src and 'm["sens"] = 5' in src


def _down_day(drop=-0.08, vol_x=2.0):
    closes = [50 * (1 + 0.004 * k) for k in range(120)]
    S0 = bars_from(closes, span=0.005)
    S0[-6]["c"] = S0[-7]["c"] * (1 + drop)
    S0[-6]["l"] = S0[-6]["c"] * 0.995
    S0[-6]["v"] = S0[-6]["v"] * vol_x
    return C.build(C.clean(S0))


def test_largest_down_day_needs_volume_and_to_beat_the_market():
    S = _down_day()
    bk = S.n - 20
    j = S.n - 6
    calm = {S.t(j - 1): 400.0, S.t(j): 399.0}                           # SPY -0.25%
    selloff = {S.t(j - 1): 400.0, S.t(j): 380.0}                        # SPY -5%: the stock's -8% is under 2x
    assert H.largest_down(S, [], bk, calm)["k"] == j
    assert H.largest_down(S, [], bk, None)["k"] == j                    # market not held: the volume rule alone
    assert H.largest_down(S, [], bk, selloff) is None
    assert H.largest_down(_down_day(vol_x=1.3), [], bk, calm) is None   # under 1.5x the 50-day volume


def _focus_payload(ref_marks, trigger=None):
    b = bars_from([50 + 0.05 * k for k in range(60)], span=0.01)
    plan = {"atr": 1.0}
    if trigger:
        plan["trigger"] = {"mark_id": trigger}
    return {"bars": b, "plan": plan, "areas": {"sr": [], "pattern": [], "gap": [], "trend": [], "ref": ref_marks}}


def _avwap(i, now):
    return {"id": "ref:avwap:%d" % i, "area": "ref", "type": "line", "role": "neutral", "sens": 1,
            "detail": {"kind": "avwap", "now": now}}


def test_focus_draws_the_nearest_reference_line_within_one_atr():
    close = 50 + 0.05 * 59
    near, far = _avwap(1, close + 0.6), _avwap(2, close - 3.0)
    wl = {"id": "ref:w:1", "area": "ref", "type": "level", "role": "resistance", "price": close + 0.8, "sens": 3}
    on = {"sr": 3, "pattern": 3, "gap": 3, "trend": 3, "ref": 3}
    got = [m["id"] for m in compose.focus_marks(_focus_payload([far, wl, near]), on)]
    assert got == ["ref:avwap:1"]                                        # one line, the nearest
    assert compose.focus_marks(_focus_payload([far]), on) == []         # 3 ATR away: none
    assert compose.focus_marks(_focus_payload([near]), dict(on, ref=0)) == []   # the switch off stays off


def test_focus_always_draws_the_avwap_behind_a_reclaim_trigger():
    close = 50 + 0.05 * 59
    trig = _avwap(1, close + 1.4)                                       # 1.4 ATR over: outside the nearest-line reach
    on = {"sr": 3, "pattern": 3, "gap": 3, "trend": 3, "ref": 3}
    got = [m["id"] for m in compose.focus_marks(_focus_payload([trig], trigger=trig["id"]), on)]
    assert got == [trig["id"]]


def test_version():
    assert compose.VERSION == "v6.26"
