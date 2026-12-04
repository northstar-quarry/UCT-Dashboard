"""EVENT-ANCHORED date bounds (2026-12-04): "since the 2020 low", "since the March 2020 bottom", "after the 2022 peak",
"since the last 10% correction".

  plan["dates"][side] may be an ANCHOR instead of a date:
    {"anchor": "low" | "high", "in": "YYYY" | "YYYY-MM", "symbol"?: T}          the lowest / highest CLOSE in that window
    {"anchor": "correction", "depth": N, "point"?: "peak" | "low", "symbol"?: T}  the last decline of N% or more, close to close

* RESOLVED FROM DATA, deterministically, by code (study/anchors.py) over the symbol's stored daily closes (price.daily,
  the same held-only loader; default SPY, disclosed as the S&P 500 stand-in). The model never computes the date.
* The answer STATES the resolved date ("Since the 2020 low on Mar 23, 2020 (SPY)").
* AMBIGUOUS -> ASK WITH CHOICES (value-free choices: no date, no price): a correction with no `point`; a window whose
  extreme close falls on more than one session.
* FAIL CLOSED: a window outside, or not wholly inside, the stored history (or with a session missing from it), no such
  correction, an unreadable symbol: every step is refused, nothing runs on a guessed date.
* date_bounds.stated_in reads these phrases, and plan_problem sends a plan that ignores the anchor to the repair round.

Fixtures: the series suite's INVENTED SPY walk (planted drops) and hand-built closes. No real market value appears here.
"""
from __future__ import annotations

import re

import pytest

from api.services.market_intel import price_reads
from api.services.uct_agent import date_bounds as DB
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.display import fmt_date
from api.services.uct_agent.study.store import STORE

from tests.test_uct_agent_study_series import DROPS, SPY_CLOSE, SPY_DAY, _cal, _spy_bars, world  # noqa: F401
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

LOW20 = {"anchor": "low", "in": "2020"}
HIGH22 = {"anchor": "high", "in": "2022"}
CORR10 = {"anchor": "correction", "depth": 10}


def drops_plan(dates=None):
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "episodes": "all"}},
        {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"sessions": 20}]}}],
        "show": {"tables": ["$n2"], "summary": "tables.v1"}}
    if dates is not None:
        plan["dates"] = dates
    return plan


def _run(plan, turn="t-anchor"):
    norm, why = P.validate(plan)
    assert why is None, why
    return norm, X.run(norm, user_id=7, turn_id=turn)


def _closes(bars=None):
    """The stored research history: price.daily is cut at its era floor (study/today.ERA_FLOOR)."""
    floor = T.ERA_FLOOR["price.daily"]
    return [(b["t"], b["c"]) for b in (bars or _spy_bars()) if b["t"] >= floor]


def _extreme(window: str, low=True, bars=None):
    xs = [(d, c) for d, c in _closes(bars) if d.startswith(window)]
    return (min if low else max)(xs, key=lambda x: (x[1], x[0] if not low else ""))[0]


def _last_correction(depth, bars=None):
    """Independent: running peak (a close at or above it is a new peak), a decline of depth% or more from it opens a
    correction, its low is the lowest close until a close gets back to the peak."""
    cs = _closes(bars)
    peak, out, cur = 0, [], None
    for i, (_d, c) in enumerate(cs):
        if c >= cs[peak][1]:
            cur, peak = None, i
            continue
        if cur is None and (c / cs[peak][1] - 1) * 100 <= -depth + 1e-9:
            cur = [peak, i]
            out.append(cur)
        elif cur is not None and c < cs[cur[1]][1]:
            cur[1] = i
    p, t = out[-1]
    return cs[p][0], cs[t][0], cur is not None


# ── the grammar (pure) ──────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("dates", [
    {"from": LOW20}, {"after": {**HIGH22, "symbol": "QQQ"}}, {"from": CORR10}, {"from": {**CORR10, "point": "low"}},
    {"from": {"anchor": "low", "in": "2020-03"}, "to": "2023"}, {"before": HIGH22}, {"from": "2015", "to": {"anchor": "high", "in": "2022"}},
])
def test_an_anchor_is_a_well_formed_date(dates):
    assert DB.check(dates) is None
    assert DB.static(dates) == DB.static({k: v for k, v in dates.items() if isinstance(v, str)})


@pytest.mark.parametrize("dates", [
    {"from": {"anchor": "crash", "in": "2008"}}, {"from": {"anchor": "low"}}, {"from": {"anchor": "low", "in": "2020-03-15"}},
    {"from": {"anchor": "low", "in": "-5Y"}}, {"from": {"anchor": "low", "in": "2020", "depth": 10}},
    {"from": {**CORR10, "in": "2020"}}, {"from": {"anchor": "correction", "depth": 3}}, {"from": {"anchor": "correction", "depth": 60}},
    {"from": {"anchor": "correction", "depth": True}}, {"from": {"anchor": "correction"}}, {"from": {**CORR10, "point": "middle"}},
    {"from": {**LOW20, "symbol": "not a ticker"}}, {"from": {**LOW20, "extra": 1}}, {"from": {**LOW20, "point": "low"}},
    {"from": {"anchor": "low", "in": "1850"}}, {"from": {"anchor": "low", "in": "2020-13"}},
])
def test_a_malformed_anchor_is_refused(dates):
    assert DB.check(dates)


# ── the member's words (pure) ───────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text", [
    "breadth after 3% drops since the 2020 low", "SPY since the March 2020 bottom", "what happened after the 2022 peak",
    "returns since the last 10% correction", "since the low in March 2020, how often did SPY fall 5%",
    "before the 2022 top, what did breadth do",
])
def test_an_anchored_bound_is_detected(text):
    assert DB.stated_in(text), text


def test_the_crash_and_plain_events_are_still_not_bounds():
    assert DB.stated_in("what happened after the 2008 crash") == []
    assert DB.stated_in("the last time SPY fell 5%") == []


def test_an_anchored_phrase_is_not_also_read_as_a_period():
    assert DB.stated_in("since the low in March 2020") == ["since the low in march 2020"]


@pytest.mark.parametrize("text,dates,ok", [
    ("since the 2020 low", None, False),
    ("since the 2020 low", {"from": "2020"}, False),                         # a year is not the low
    ("since the 2020 low", {"from": LOW20}, True),
    ("since the 2020 low", {"after": LOW20}, False),                         # since includes the low's session
    ("since the 2020 low", {"from": {"anchor": "high", "in": "2020"}}, False),
    ("since the 2020 low", {"from": {"anchor": "low", "in": "2021"}}, False),
    ("since the 2020 low", {"from": {"anchor": "low", "in": "2020-03"}}, False),
    ("since the 2020 low", {"to": LOW20}, False),                            # the wrong side
    ("since the March 2020 bottom", {"from": {"anchor": "low", "in": "2020-03"}}, True),
    ("since the March 2020 bottom", {"from": LOW20}, False),
    ("since the low in March 2020", {"from": {"anchor": "low", "in": "2020-03"}}, True),
    ("after the 2022 peak", {"after": HIGH22}, True),
    ("after the 2022 peak", {"from": HIGH22}, False),
    ("after the 2022 peak", {"after": {**HIGH22, "symbol": "QQQ"}}, True),   # the symbol is the plan's choice
    ("before the 2022 top", {"before": HIGH22}, True),
    ("before the 2022 top", {"to": HIGH22}, False),
    ("since the last 10% correction", {"from": CORR10}, True),
    ("since the last 10% correction", {"from": {**CORR10, "point": "low"}}, True),
    ("since the last 10% correction", {"from": {"anchor": "correction", "depth": 5}}, False),
    ("since the last 10% correction", {"from": "-1Y"}, False),
    # probe A06 (2026-12-04): the member names the correction's point
    ("since the low of the last 10% correction", {"from": {**CORR10, "point": "low"}}, True),
    ("since the low of the last 10% correction", {"from": {**CORR10, "point": "peak"}}, False),
    ("since the low of the last 10% correction", {"from": CORR10}, False),
    ("since the bottom of the last 10% correction", {"from": {**CORR10, "point": "low"}}, True),
    ("after the peak of the last 8% pullback", {"after": {"anchor": "correction", "depth": 8, "point": "peak"}}, True),
    ("after the top of the last 8% pullback", {"after": {"anchor": "correction", "depth": 8}}, False),
    ("since the 2020 low, before 2023", {"from": LOW20, "before": "2023"}, True),
    ("since the 2020 low, before 2023", {"from": LOW20}, False),
    ("since 2015", {"from": LOW20}, False),                                  # an anchor never stands in for a stated date
])
def test_plan_problem_checks_an_anchored_bound(text, dates, ok):
    plan = drops_plan(dates)
    why = DB.plan_problem(plan, text)
    assert (why is None) is ok, (text, dates, why)
    if not ok:
        assert '"anchor"' in why or "dates" in why


# ── resolution from data, end to end ────────────────────────────────────────────────────────────────────────────

def test_since_the_2020_low_resolves_from_spy_closes_and_is_stated(world):
    low = _extreme("2020")
    norm, res = _run(drops_plan({"from": LOW20}))
    assert all(n["status"] == "ok" for n in res["nodes"]), res["nodes"]
    assert [r["date"] for r in res["tables"]["n1"].rows] == [d for d in DROPS if d >= low]
    assert res["window"]["asked"]["from"] == low
    assert res["window"]["anchors"] == [{"side": "from", "anchor": "low", "in": "2020", "symbol": "SPY", "on": low,
                                         "so_far": False, "tied": False}]
    rs = present.for_member(res, norm, res["tables"])["answer"]["research"]
    assert rs["window"]["text"].startswith(f"Since the 2020 low on {fmt_date(low)} (SPY): ")
    assert "Using SPY (S&P 500 ETF) as the S&P 500 stand-in." in rs["proxies"]


def test_after_excludes_the_anchor_session_and_a_month_window_works(world):
    high = _extreme("2022", low=False)
    _n, res = _run(drops_plan({"after": HIGH22}))
    from datetime import date, timedelta
    assert res["window"]["asked"]["from"] == (date.fromisoformat(high) + timedelta(days=1)).isoformat()
    low = _extreme("2020-03")
    _n, res = _run(drops_plan({"from": {"anchor": "low", "in": "2020-03"}}), turn="t-m")
    assert res["window"]["asked"]["from"] == low
    _n, res = _run(drops_plan({"from": "2015", "before": {"anchor": "low", "in": "2020-03"}}), turn="t-b")
    assert res["window"]["asked"]["to"] == (date.fromisoformat(low) - timedelta(days=1)).isoformat()
    assert [r["date"] for r in res["tables"]["n1"].rows] == [d for d in DROPS if "2015" <= d < low]


def test_a_correction_with_its_point_resolves_like_an_independent_scan(world):
    peak, low, ongoing = _last_correction(10)
    _n, res = _run(drops_plan({"from": {**CORR10, "point": "peak"}}))
    assert res["window"]["asked"]["from"] == peak
    _n, res = _run(drops_plan({"from": {**CORR10, "point": "low"}}), turn="t-cl")
    assert res["window"]["asked"]["from"] == low
    assert res["window"]["anchors"][0]["so_far"] is ongoing


def test_a_correction_without_its_point_asks_with_value_free_choices(world):
    peak, low, _o = _last_correction(10)
    norm, res = _run(drops_plan({"from": CORR10}))
    assert res["nodes"][0]["status"] == "asked" and res["nodes"][0]["code"] == "anchor_ambiguous"
    assert all(n["status"] in ("asked", "refused") for n in res["nodes"]) and res["tables"] == {}
    ans = present.for_member(res, norm, res["tables"])["answer"]
    assert fmt_date(peak) in ans["ask"]["text"] and fmt_date(low) in ans["ask"]["text"]
    cands = ans["ask"]["candidates"]
    assert len(cands) == 2
    for c in cands:
        assert not re.search(r"\b(19|20)\d\d\b|\d{4}-\d{2}|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b", c), c


def _bars_with(closes: dict, first="2019-01-02", last="2021-12-31"):
    out, c = [], 100.0
    for d in _cal(first, last):
        c = closes.get(d, c + 0.01)
        out.append({"t": d, "o": c, "h": c, "l": c, "c": c, "v": 1000})
    return out


def test_a_tied_extreme_takes_the_first_session_and_says_so_never_asks(world, monkeypatch):
    """Owner 2026-12-04: a tie is not real ambiguity. The FIRST session at the extreme, stated as "first reached"."""
    bars = _bars_with({"2020-03-16": 50.0, "2020-03-17": 60.0, "2020-03-23": 50.0, "2020-03-24": 61.0})
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars if sym in ("SPY", "QQQ") else [])
    norm, res = _run(drops_plan({"from": {"anchor": "low", "in": "2020-03"}}))
    assert all(n["status"] == "ok" for n in res["nodes"]), res["nodes"]
    assert res["window"]["asked"]["from"] == "2020-03-16"
    assert res["window"]["anchors"][0]["tied"] is True
    rs = present.for_member(res, norm, res["tables"])["answer"]["research"]
    assert rs["window"]["text"].startswith(f"Since the Mar 2020 low, first reached {fmt_date('2020-03-16')} (SPY): ")
    # one session lower by a hair: no tie, the ordinary words
    bars2 = _bars_with({"2020-03-16": 50.0, "2020-03-17": 60.0, "2020-03-23": 49.99, "2020-03-24": 61.0})
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars2 if sym == "SPY" else [])
    norm, res = _run(drops_plan({"from": {"anchor": "low", "in": "2020-03"}}), turn="t-t2")
    assert res["window"]["asked"]["from"] == "2020-03-23" and res["window"]["anchors"][0]["tied"] is False
    rs = present.for_member(res, norm, res["tables"])["answer"]["research"]
    assert rs["window"]["text"].startswith(f"Since the Mar 2020 low on {fmt_date('2020-03-23')} (SPY): ")
    # a high tie: the first too
    bars3 = _bars_with({"2020-03-16": 500.0, "2020-03-17": 60.0, "2020-03-23": 500.0, "2020-03-24": 61.0})
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars3 if sym == "SPY" else [])
    _n, res = _run(drops_plan({"from": {"anchor": "high", "in": "2020-03"}}), turn="t-t3")
    assert res["window"]["asked"]["from"] == "2020-03-16"


def test_the_current_correction_is_said_to_be_ongoing_since_its_peak(world, monkeypatch):
    """Owner 2026-12-04: a last correction that has not recovered is "the current N% correction, ongoing since <peak>"."""
    closes = {"2020-01-02": 100.0, "2020-01-03": 95.0, "2020-01-06": 89.0, "2020-01-07": 85.0, "2020-01-08": 87.0}
    bars = [b for b in _bars_with(closes, "2019-12-02", "2020-01-08") if b["t"] >= "2020-01-02"]
    for b in bars:
        b["c"] = closes[b["t"]]
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars if sym == "SPY" else [])
    for point, on, words in (("low", "2020-01-07", "the low so far of the current 10% correction, ongoing since"),
                             ("peak", "2020-01-02", "the peak of the current 10% correction, ongoing since")):
        norm, res = _run(drops_plan({"from": {**CORR10, "point": point}}), turn=f"t-o-{point}")
        a = res["window"]["anchors"][0]
        assert res["window"]["asked"]["from"] == on and a["ongoing"] is True and a["peak"] == "2020-01-02"
        assert a["so_far"] is (point == "low")            # the peak of an open correction is known; its low is so far
        text = present.for_member(res, norm, res["tables"])["answer"]["research"]["window"]["text"]
        assert text.startswith(f"Since {words} {fmt_date('2020-01-02')}"), text
        assert f"on {fmt_date(on)} (SPY)" in text if point == "low" else "(SPY)" in text
    norm, res = _run(drops_plan({"from": CORR10}), turn="t-o-ask")
    ask = present.for_member(res, norm, res["tables"])["answer"]["ask"]["text"]
    assert ask.startswith(f"The current 10% correction in SPY, ongoing since its peak on {fmt_date('2020-01-02')}")


def test_a_tie_in_an_open_window_is_first_reached_so_far(world, monkeypatch):
    bars = _bars_with({"2026-03-16": 50.0, "2026-03-17": 60.0, "2026-06-15": 50.0, "2026-06-16": 61.0},
                      "2025-12-01", "2026-11-25")
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars if sym == "SPY" else [])
    norm, res = _run(drops_plan({"from": {"anchor": "low", "in": "2026"}}))
    text = present.for_member(res, norm, res["tables"])["answer"]["research"]["window"]["text"]
    assert text.startswith(f"Since the 2026 low so far, first reached {fmt_date('2026-03-16')} (SPY)"), text


def test_a_recovered_correction_is_the_last_not_the_current(world, monkeypatch):
    closes = {"2020-01-02": 100.0, "2020-01-03": 90.0, "2020-01-06": 100.0}
    bars = [b for b in _bars_with(closes, "2019-12-02", "2020-01-06") if b["t"] >= "2020-01-02"]
    for b in bars:
        b["c"] = closes[b["t"]]
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars if sym == "SPY" else [])
    norm, res = _run(drops_plan({"from": {**CORR10, "point": "low"}}))
    assert res["window"]["anchors"][0]["ongoing"] is False
    text = present.for_member(res, norm, res["tables"])["answer"]["research"]["window"]["text"]
    assert text.startswith(f"Since the low of the last 10% correction on {fmt_date('2020-01-03')} (SPY)"), text


@pytest.mark.parametrize("anchor,why", [
    ({"anchor": "low", "in": "1990"}, "before"),                 # before the stored history
    ({"anchor": "low", "in": "2030"}, "no_sessions"),            # no sessions held there
    ({"anchor": "low", "in": "2020", "symbol": "QQQ"}, "load"),  # a symbol not held
    ({"anchor": "correction", "depth": 10}, "none"),             # no such correction in the history (a rising series)
])
def test_an_unresolvable_anchor_fails_closed(world, monkeypatch, anchor, why):
    if why == "none":
        bars = _bars_with({})
        monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars if sym == "SPY" else [])
    _n, res = _run(drops_plan({"from": anchor}))
    assert all(n["status"] in ("refused", "unavailable") for n in res["nodes"]), res["nodes"]
    assert res["nodes"][0]["code"] == "anchor_unavailable"
    assert res["tables"] == {}


def test_a_window_only_partly_held_fails_closed(world):
    world.price_first = "2020-02-03"
    _n, res = _run(drops_plan({"from": LOW20}))
    assert res["nodes"][0]["code"] == "anchor_unavailable" and res["tables"] == {}


def test_a_window_with_a_missing_session_fails_closed(world):
    world.skip = {"2020-06-15"}
    _n, res = _run(drops_plan({"from": LOW20}))
    assert res["nodes"][0]["code"] == "anchor_unavailable"
    assert "missing" in res["nodes"][0]["detail"]


def test_the_current_year_resolves_as_so_far(world):
    low = _extreme("2026")
    norm, res = _run(drops_plan({"from": {"anchor": "low", "in": "2026"}}))
    assert res["window"]["asked"]["from"] == low and res["window"]["anchors"][0]["so_far"] is True
    rs = present.for_member(res, norm, res["tables"])["answer"]["research"]
    assert rs["window"]["text"].startswith(f"Since the 2026 low so far on {fmt_date(low)} (SPY): ")


def test_a_window_that_ends_on_the_latest_session_is_complete_not_so_far(world, monkeypatch):
    from datetime import datetime
    monkeypatch.setattr(T, "now_et", lambda: datetime(2026, 9, 30, 18, 0, tzinfo=T.ET))    # Wed: Sep 30 is a session
    world.price_last = "2026-09-30"
    _n, res = _run(drops_plan({"from": {"anchor": "low", "in": "2026-09"}}))
    assert res["window"]["anchors"][0]["so_far"] is False
    _n, res = _run(drops_plan({"from": {"anchor": "low", "in": "2026"}}), turn="t-y")
    assert res["window"]["anchors"][0]["so_far"] is True


def test_an_anchor_names_its_own_symbol(world, monkeypatch):
    bars = _bars_with({"2020-03-16": 50.0, "2020-03-17": 60.0})
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars if sym in ("SPY", "QQQ") else [])
    _n, res = _run(drops_plan({"from": {"anchor": "low", "in": "2020-03", "symbol": "qqq"}}), turn="t-q")
    assert res["window"]["anchors"][0]["symbol"] == "QQQ"


def test_a_correction_edge_cases_on_hand_built_closes(world, monkeypatch):
    """peak 100 (and an equal close later: the LATER is the peak), down exactly 10% opens it, the low deepens to 85,
    back to 100 closes it; a second dip of 9% is no correction."""
    closes = {"2020-01-02": 100.0, "2020-01-03": 95.0, "2020-01-06": 100.0, "2020-01-07": 90.0, "2020-01-08": 88.0,
              "2020-01-09": 85.0, "2020-01-10": 92.0, "2020-01-13": 100.0, "2020-01-14": 91.0, "2020-01-15": 95.0}
    bars = [b for b in _bars_with(closes, "2019-12-02", "2020-01-15") if b["t"] >= "2020-01-02"]
    for b in bars:
        b["c"] = closes.get(b["t"], 100.0)
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars if sym == "SPY" else [])
    _n, res = _run(drops_plan({"from": {**CORR10, "point": "peak"}}))
    assert res["window"]["asked"]["from"] == "2020-01-06"
    _n, res = _run(drops_plan({"from": {**CORR10, "point": "low"}}), turn="t-l")
    assert res["window"]["asked"]["from"] == "2020-01-09" and res["window"]["anchors"][0]["so_far"] is False
    _n, res = _run(drops_plan({"from": {"anchor": "correction", "depth": 11, "point": "low"}}), turn="t-11")
    assert res["window"]["asked"]["from"] == "2020-01-09"
    _n, res = _run(drops_plan({"from": {"anchor": "correction", "depth": 16, "point": "low"}}), turn="t-16")
    assert res["nodes"][0]["code"] == "anchor_unavailable"
    # a decline of EXACTLY the depth is a correction
    exact = {"2020-01-02": 100.0, "2020-01-03": 90.0}
    for b in bars:
        b["c"] = exact.get(b["t"], 100.0)
    _n, res = _run(drops_plan({"from": {**CORR10, "point": "low"}}), turn="t-ex")
    assert res["window"]["asked"]["from"] == "2020-01-03"


# ── AUDIT-2 NO-GO on #3867 (2026-12-04): the LAST correction of several, and NO gap over the span it relies on ─────

#: invented closes: an OLDER, DEEPER correction (2019), then TWO qualifying 10% corrections (2020, 2021), each recovered
SEVERAL = {"2019-06-03": 50.0, "2019-06-04": 200.0,                              # -50%, back above the peak at once
           "2020-03-02": 175.0, "2020-03-03": 170.0, "2020-03-04": 300.0,        # about -15%, recovered
           "2021-06-01": 265.0, "2021-06-02": 260.0, "2021-06-03": 400.0}        # about -13%, recovered: the LAST
LAST_PEAK, LAST_LOW = "2021-05-28", "2021-06-02"                                 # (2021-05-31 is Memorial Day)


def _several(monkeypatch, drop=()):
    bars = [b for b in _bars_with(SEVERAL) if b["t"] not in set(drop)]
    monkeypatch.setattr(price_reads, "_load_bars", lambda sym, max_bars=None: bars if sym == "SPY" else [])
    return bars


def test_since_the_last_correction_is_the_most_recent_of_several_never_the_first(world, monkeypatch):
    bars = _several(monkeypatch)
    assert _last_correction(10, bars)[:2] == (LAST_PEAK, LAST_LOW)        # the independent scan agrees
    for point, on in (("peak", LAST_PEAK), ("low", LAST_LOW)):
        _n, res = _run(drops_plan({"from": {**CORR10, "point": point}}), turn=f"t-s-{point}")
        assert res["window"]["asked"]["from"] == on, (point, res["nodes"][0])
        assert res["window"]["anchors"][0]["ongoing"] is False


FIRST_HELD, LAST_HELD = "2019-01-02", "2021-12-31"        # _bars_with's first and last stored sessions


@pytest.mark.parametrize("gap", [
    LAST_LOW,              # the low itself: the next close would silently become the low
    "2021-06-01",          # between the peak and the low
    "2021-09-01",          # after its recovery: a later correction could be hidden there, so "the last" is unknown
    # AUDIT-2 ruling (2026-12-04): the RUN-UP to the peak too, from the last stored close STRICTLY ABOVE the peak's close
    # (else the first stored session): a hidden higher close there would be the real peak. The running peak is the
    # highest close so far, so no stored close before it is above it: the run-up is the whole stored history before it
    "2021-05-27", "2020-09-01", "2019-06-05",
])
def test_a_missing_session_over_the_span_the_last_correction_relies_on_fails_closed(world, monkeypatch, gap):
    _several(monkeypatch, drop=[gap])
    for point in ("peak", "low"):
        _n, res = _run(drops_plan({"from": {**CORR10, "point": point}}), turn=f"t-g-{point}")
        n0 = res["nodes"][0]
        assert n0["code"] == "anchor_unavailable" and res["tables"] == {}, (gap, point, n0)
        # it states the span: from the run-up's start (here the first stored session) to the last stored close
        assert "missing" in n0["detail"] and fmt_date(FIRST_HELD) in n0["detail"] and fmt_date(LAST_HELD) in n0["detail"], \
            n0["detail"]


def test_the_run_up_starts_at_the_last_close_strictly_above_the_peak():
    """The run-up's start, on hand-built closes (a stored close above a later running peak cannot come out of the
    correction scan, so the rule's 'earlier higher close' is pinned on the helper): strictly above, never at or above;
    the first stored session when there is none; never the peak itself."""
    from api.services.uct_agent.study import anchors as A
    rows = [("2020-01-02", 90.0), ("2020-01-03", 120.0), ("2020-01-06", 100.0), ("2020-01-07", 110.0),
            ("2020-01-08", 105.0), ("2020-01-09", 110.0)]
    assert A._runup_start(rows, 5) == "2020-01-03"         # 120 > 110; the equal 110 on 01-07 is not above it
    assert A._runup_start(rows, 1) == "2020-01-02"         # nothing above 120 before it: the first stored session
    assert A._runup_start(rows, 0) == "2020-01-02"
    # a gap BEFORE that higher close is not relied on (the span starts at it), one after it is
    assert A._runup_start(rows[:1] + rows[2:], 4) == "2020-01-02"       # without the 120 close: the first stored session
    # two higher closes before the peak: the LAST of them (the nearest), never the first
    two = [("2019-12-31", 150.0)] + rows
    assert A._runup_start(two, 6) == "2020-01-03"


def test_an_anchor_that_empties_the_dates_fails_closed(world):
    _n, res = _run(drops_plan({"from": LOW20, "to": "2019"}))
    assert res["nodes"][0]["code"] == "anchor_unavailable" and "empty" in res["nodes"][0]["detail"]


# ── self-mutant pins ────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("depth,ok", [(4, False), (5, True), (50, True), (51, False)])
def test_a_corrections_depth_edges(depth, ok):
    assert (DB.check({"from": {"anchor": "correction", "depth": depth}}) is None) is ok


@pytest.mark.parametrize("tie", ["first", "last", "middle", None])
def test_there_is_no_tie_field_any_more(tie):
    """Owner 2026-12-04: a tie never asks, so a plan has nothing to choose: `tie` is not part of the grammar."""
    assert DB.check({"from": {**LOW20, "tie": tie}})


def test_malformed_dates_never_pass_the_anchor_check():
    why = DB.plan_problem(drops_plan({"from": LOW20, "after": "2019"}), "since the 2020 low")
    assert why and '"anchor"' in why


def test_a_window_starting_before_the_history_says_so(world):
    world.price_first = "2020-02-03"
    _n, res = _run(drops_plan({"from": LOW20}))
    assert "history starts on" in res["nodes"][0]["detail"]


def test_anchor_words_need_a_resolved_session():
    from api.services.uct_agent.study import display as D
    assert D.asked_words({"from": LOW20}, [{"side": "from", "symbol": "SPY"}]) is None
    assert D.asked_words({"from": LOW20}, None) is None
    assert D.asked_words({"from": LOW20}, [{"side": "from", "symbol": "SPY", "on": "2020-03-23", "so_far": False}]) \
        == "Since the 2020 low on Mar 23, 2020 (SPY)"


def test_the_anchors_own_series_is_disclosed_as_a_proxy_even_when_no_step_reads_it(world):
    plan = {"v": 1, "dates": {"from": LOW20}, "nodes": [
        {"id": "n1", "op": "find", "in": {"b": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}},
         "args": {"cond": {"s": "b", "op": "lt", "v": 25}}}], "show": {"tables": ["$n1"], "summary": "tables.v1"}}
    assert present.proxy_lines(plan) == ["Using SPY (S&P 500 ETF) as the S&P 500 stand-in."]
    assert present.proxy_lines({**plan, "dates": {"from": "2020"}}) == []


def test_validate_checks_the_anchor_series_access(world, monkeypatch):
    from api.services.uct_agent.study import catalog
    monkeypatch.setenv(catalog.DATASETS_ENV, "breadth.daily")
    plan = {"v": 1, "dates": {"from": LOW20}, "nodes": [
        {"id": "n1", "op": "find", "in": {"b": {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}},
         "args": {"cond": {"s": "b", "op": "lt", "v": 25}}}], "show": {"tables": ["$n1"], "summary": "tables.v1"}}
    _norm, why = P.validate(plan)
    assert why and why["code"] == "dataset_unavailable"


def test_the_model_sees_nothing_of_the_anchor(world):
    norm, res = _run(drops_plan({"from": LOW20}))
    note = P.request_note(norm)
    assert not re.search(r"\d", note)
    for n in res["nodes"]:
        assert str(_extreme("2020")) not in str(n.get("handle"))
    STORE.clear()


def test_the_guide_teaches_anchors():
    from api.services.uct_agent.study import guide
    assert '"anchor"' in guide.DATES_RULE and "correction" in guide.DATES_RULE
    assert "since the 2020 low" in guide.DATES_RULE
    assert '"tie"' not in guide.DATES_RULE                              # a tie never asks (owner 2026-12-04)


def test_every_anchor_shape_the_guide_shows_is_well_formed():
    import json
    from api.services.uct_agent.study import guide
    shown = re.findall(r"= (\{\"(?:from|after|to|before)\": \{.*?\}\})", guide.DATES_RULE)
    assert len(shown) == 4
    for s in shown:
        assert DB.check(json.loads(s)) is None, s


# ── the turn: a plan that ignores the anchor gets the repair round (v1) / a tool error (v2) ─────────────────────

ANCHOR_ASK = "How did SPY do after 5% drops since the 2020 low?"


def test_v1_a_plan_that_ignores_the_anchor_gets_the_repair_round():
    import json
    from api.services.uct_agent import turn
    from tests.test_uct_agent import _resp, caller_of
    from tests.test_uct_agent_study_dates_turn import CTX, STUDY_RUN, _served_plan, _study_env
    c = caller_of(_resp(_study_env(drops_plan({"from": "2020"}))), _resp(_study_env(drops_plan({"from": LOW20}))))
    with pytest.MonkeyPatch.context() as m:
        m.setattr(turn, "_record_cost", lambda resp: 0.001)
        out = turn.run_turn(message=ANCHOR_ASK, context=CTX, history=[], capabilities=[STUDY_RUN], caller=c)
    assert out["usage"]["model_calls"] == 2 and out["usage"]["study_dates"] == "repaired"
    repair = c.calls[1]["messages"][-1]["content"]
    assert "since the 2020 low" in repair and '\\"anchor\\"' in repair
    assert _served_plan(out)["dates"] == {"from": LOW20}
    assert json.dumps(_served_plan(out))


def test_v2_a_step_that_ignores_the_anchor_gets_a_tool_error():
    import json
    from api.services.uct_agent import turn_v2
    from tests.test_uct_agent_study_dates_turn import CTX, STUDY_RUN

    def use(plan):
        return {"id": "tu1", "name": turn_v2.tool_name("study.run"),
                "input": {"target": "stockData", "args": {"plan": json.dumps(plan)}}}
    state = turn_v2._start(ANCHOR_ASK, CTX, [], [STUDY_RUN], None, None, None, None, None)
    got = turn_v2._prepare(state, use(drops_plan({"from": "2020"})), None)
    assert got[0] == "result" and got[1]["is_error"] is True and "since the 2020 low" in json.dumps(got[1])
    ok = turn_v2._prepare(turn_v2._start(ANCHOR_ASK, CTX, [], [STUDY_RUN], None, None, None, None, None),
                          use(drops_plan({"from": LOW20})), None)
    assert ok[0] == "step"
