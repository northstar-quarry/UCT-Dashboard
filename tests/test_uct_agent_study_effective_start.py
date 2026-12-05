"""A study answer states WHERE an outcome series' stored history starts when it starts after the dates studied
(the QQQ investigation, 2026-12-05).

WHAT WAS SEEN (a read-only production check, counts and dates only): QQQ's served daily history starts 2006-08-07,
because the store has no QQQ bars 2004-12-01 .. 2006-08-04 (the QQQQ ticker era) and the serve-time listing cut
(`bars_sanitize._apply_listing_cutoff`, a 150+ day gap) drops everything before that hole. A study "QQQ 20 sessions
after SPY fell 3%, since Sep 2003" then said "searched Sep 10, 2003 to ..." and "N event(s) before that series' history
starts": no series named, no date. The member could not tell that three years of the asked window were never measured.

THE FAMILY (display only; no data, store or cut changes): when an outcome step (forward, event_study) measures a
series whose effective first session is after the plan's start (or the dataset's research era floor), or when events
fell before it, the research block names the series and its dated start, in the window line and in the dated
`before_history` coverage line. A series that starts on or before the dates studied adds no text. The anchored-window
refusal (study/anchors.py) is unchanged.

Fixtures are invented (the series fixtures' made-up SPY walk); the QQQ hole goes through the REAL serve-time sanitize,
so the cut is the production rule, not a stand-in. No real market value appears here.
"""
from __future__ import annotations

import pytest

from api.services import bars_sanitize
from api.services.market_intel import price_reads
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study.display import fmt_date

from tests.test_uct_agent_study_series import DROPS, SPY_CLOSE, SPY_DAY, _spy_bars, world  # noqa: F401 — fixture
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name

pytestmark = pytest.mark.usefixtures("study_datasets_listed")

#: SPY drops planted before QQQ's served start (study events that QQQ cannot measure)
EARLY = ["2004-03-10", "2005-05-10", "2006-03-15"]
HOLE = ("2004-12-01", "2006-08-04")
QQQ_START = "2006-08-07"                        # the first session after the hole: where the cut serves QQQ from
FLOOR = "2003-09-10"


def _qqq_raw():
    """Made-up QQQ rows with production's shape: a hole of 150+ days in the QQQQ era."""
    return [dict(b, c=b["c"] * 1.3, o=b["o"] * 1.3, h=b["h"] * 1.3, l=b["l"] * 1.3)
            for b in _spy_bars() if not (HOLE[0] <= b["t"] <= HOLE[1])]


@pytest.fixture()
def hole(world, monkeypatch):
    world.drops = DROPS + EARLY

    def load(sym, max_bars=None):
        if sym == "SPY":
            return _spy_bars(world.price_first, world.price_last, world.drops, world.moves, world.skip)
        if sym in ("QQQ", "IWM"):
            raw = _qqq_raw() if sym == "QQQ" else _spy_bars(drops=())
            with bars_sanitize.suppress_meta_warm():                 # the serve path's own heal, the real cut
                return bars_sanitize.sanitize_daily_bars(sym, raw, "D")
        return []
    monkeypatch.setattr(price_reads, "_load_bars", load)
    return world


def _close(sym):
    return {"ds": "price.daily", "key": {"symbol": sym}, "field": "close"}


def _plan(outcome="QQQ", events=SPY_DAY, op="forward", dates=None):
    args = ({"horizons": [{"sessions": 20}], "kind": "change", "entry": "event_close"} if op == "forward"
            else {"horizons": [{"sessions": 20}]})
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": events}, "args": {"cond": {"s": "x", "op": "lte", "v": -3}, "episodes": "all"}},
        {"id": "n2", "op": op, "in": {"s": _close(outcome), "at": "$n1"}, "args": args}],
        "show": {"tables": ["$n2"], "summary": "tables.v1" if op == "forward" else "event_study.v1"}}
    if dates is not None:
        plan["dates"] = dates
    return plan


def _research(plan, turn):
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id=turn)
    r = present.research(norm, res["nodes"], res["tables"], res.get("window"))
    assert r is not None
    return res, r


def _texts(r):
    return [r["window"]["text"]] + list(r.get("alignment") or []) + list(r.get("caveats") or [])


def test_the_cut_is_the_real_serve_rule(hole):
    """Premise: the QQQ fixture is served from the first session after the hole, by bars_sanitize itself."""
    got = price_reads.daily_closes("QQQ")
    assert got["status"] == "ok" and got["first"] == QQQ_START


@pytest.mark.parametrize("op", ["forward", "event_study"])
def test_spy_events_with_qqq_outcomes_state_qqqs_dated_start(hole, op):
    """The dry-run case: events from SPY since Sep 2003, outcomes on QQQ. The answer names QQQ and its start date."""
    res, r = _research(_plan(op=op, dates={"from": FLOOR}), f"t-es-{op}")
    assert {n["id"]: n["status"] for n in res["nodes"]} == {"n1": "ok", "n2": "ok"}
    start = f"QQQ's stored history starts {fmt_date(QQQ_START)}"
    # the window line says it
    assert start in r["window"]["text"], r["window"]["text"]
    # the coverage line is dated and names the series, with the count of events it could not measure
    cov = [x for x in r["caveats"] if "before that" in x]
    assert cov == [f"{start}; {len(EARLY)} event(s) before that weren't measured."], r["caveats"]
    assert not any("before that series' history starts" in x for x in r["caveats"])


def test_qqq_events_on_itself_still_state_the_dated_start(hole):
    """Events found on QQQ itself (none before its start): no count, but the window line still names the start."""
    _res, r = _research(_plan(events={"ds": "price.daily", "key": {"symbol": "QQQ"}, "field": "day_pct"},
                              dates={"from": FLOOR}), "t-es-self")
    assert f"QQQ's stored history starts {fmt_date(QQQ_START)}" in r["window"]["text"]
    assert not any("weren't measured" in x for x in r["caveats"])


def test_no_dates_asked_compares_with_the_research_era_floor(hole):
    """No plan dates: the reference is the dataset's era floor (2003-09-10 for price), so QQQ's 2006 start is named."""
    _res, r = _research(_plan(), "t-es-nodates")
    assert f"QQQ's stored history starts {fmt_date(QQQ_START)}" in r["window"]["text"]


def test_dates_asked_after_the_start_add_nothing(hole):
    """Since 2010: QQQ's history covers the dates asked, so nothing new is said."""
    _res, r = _research(_plan(dates={"from": "2010"}), "t-es-2010")
    assert not any("stored history starts" in t for t in _texts(r)), _texts(r)


def test_control_a_series_without_a_cut_adds_no_text(hole):
    """IWM (made-up, continuous from before the era floor) through the same serve path: no new line anywhere."""
    _res, r = _research(_plan(outcome="IWM", dates={"from": FLOOR}), "t-es-iwm")
    assert not any("stored history starts" in t for t in _texts(r)), _texts(r)
    assert not any("weren't measured" in t for t in _texts(r))


def test_control_the_undated_wording_stays_when_no_start_is_known():
    """A table without the outcome series' start (an older result, a made-up table) keeps the counted wording."""
    from api.services.uct_agent.study import display as D
    text = " ".join(D.caveats([], None, {"before_history": 2}))
    assert "2 event(s) before that series' history starts" in text


def test_one_dated_start_record_carries_an_optional_reason():
    """The record is general (any cause of a later start): an optional `why` is stated in parentheses, in the window
    words and in the dated coverage line alike; without it the words are as above."""
    from api.services.uct_agent.study import display as D
    rec = {"ds": "price.daily", "label": "QQQ", "source": "UCT price history", "first": QQQ_START}
    assert D.history_start_words(rec) == "QQQ's stored history starts Aug 7, 2006"
    why = {**rec, "why": "made-up reason"}
    assert D.history_start_words(why) == "QQQ's stored history starts Aug 7, 2006 (made-up reason)"
    assert D.coverage_lines({"before_history": 2}, [why]) == [
        "QQQ's stored history starts Aug 7, 2006 (made-up reason); 2 event(s) before that weren't measured."]
    assert D.history_start_words({**rec, "why": "  "}) == D.history_start_words(rec)
    assert D.history_start_words({**rec, "ds": "breadth.daily", "source": "UCT breadth", "label": "us"}) == \
        "The stored history of UCT breadth (us) starts Aug 7, 2006"


def test_control_the_anchored_refusal_is_unchanged(hole):
    """study/anchors.py's refusal for a window before the history keeps its own words (not this change's)."""
    hole.price_first = "2020-02-03"
    plan = {"v": 1, "dates": {"from": {"anchor": "low", "in": "2020"}}, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "episodes": "all"}},
        {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"}, "args": {"horizons": [{"sessions": 20}]}}],
        "show": {"tables": ["$n2"], "summary": "tables.v1"}}
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id="t-es-anchor")
    detail = res["nodes"][0]["detail"]
    assert detail.startswith(f"SPY's stored history starts on {fmt_date('2020-02-03')}, after the start of "), detail
    assert "weren't measured" not in detail


# ── AUDIT-2 on #3968 (0aeb52ecc4): the two other outcome paths that count events before an outcome series' history ──

def test_analogs_with_qqq_outcomes_state_qqqs_dated_start(hole):
    """similar's forward leg (_with_forward) copies forward's coverage, so it carries forward's dated start record too:
    an analog study measuring what followed on QQQ names QQQ and its start, never an undated count."""
    from tests.test_uct_agent_study_analogs import US
    plan = {"v": 1, "dates": {"from": FLOOR}, "nodes": [
        {"id": "n1", "op": "similar", "in": {"a": US, "fwd": _close("QQQ")}, "args": {"top_n": 5, "horizons": [{"sessions": 20}]}}],
        "show": {"tables": ["$n1"], "summary": "similar.v1"}}
    res, r = _research(plan, "t-es-similar")
    assert res["nodes"][0]["status"] == "ok", res["nodes"][0]
    assert f"QQQ's stored history starts {fmt_date(QQQ_START)}" in r["window"]["text"], r["window"]["text"]
    assert not any("before that series' history starts" in x for x in r["caveats"]), r["caveats"]


def test_seasonality_over_qqq_states_the_dated_start_beside_its_count(hole):
    """calendar_events counts the windows before the series' history (before_history); the count is dated and names
    the series (every August since Sep 2003 on QQQ: August 2006's window opens on a close before QQQ's served start)."""
    plan = {"v": 1, "dates": {"from": FLOOR}, "nodes": [
        {"id": "n1", "op": "calendar_events", "in": {"s": _close("QQQ")}, "args": {"rule": "month", "month": 8}}],
        "show": {"tables": ["$n1"], "summary": "tables.v1"}}
    res, r = _research(plan, "t-es-calendar")
    assert res["nodes"][0]["status"] == "ok", res["nodes"][0]
    start = f"QQQ's stored history starts {fmt_date(QQQ_START)}"
    assert start in r["window"]["text"], r["window"]["text"]
    # a counted window before the start, when there is one, is dated (never the undated wording)
    cov = [x for x in r["caveats"] if "before that" in x or "history starts" in x]
    # R4: the Augusts of 2004 and 2005 (inside the dates, ending before QQQ's start) are counted too, never dropped
    assert cov == [f"{start}; 3 event(s) before that weren't measured."], r["caveats"]
    assert not any("before that series' history starts" in x for x in r["caveats"]), r["caveats"]


def test_control_seasonality_over_a_continuous_series_adds_no_text(hole):
    plan = {"v": 1, "dates": {"from": FLOOR}, "nodes": [
        {"id": "n1", "op": "calendar_events", "in": {"s": _close("IWM")}, "args": {"rule": "month", "month": 12}}],
        "show": {"tables": ["$n1"], "summary": "tables.v1"}}
    _res, r = _research(plan, "t-es-calendar-iwm")
    assert not any("stored history starts" in t for t in _texts(r)), _texts(r)


def test_a_join_keeps_the_spines_dated_start_with_its_coverage():
    """table.join (ops/table.py) builds its meta as {**spine.meta, **merged}: the spine's coverage and its dated start
    record travel together, and a joined-in outcome table brings neither (no undated count can appear from a join)."""
    from api.services.uct_agent.study.ops import Table
    from api.services.uct_agent.study.ops import table as TB
    rec = {"ds": "price.daily", "label": "QQQ", "source": "UCT price history", "first": QQQ_START}
    spine = Table(type="table", columns=[{"key": "date", "type": "date"}], rows=[{"date": "2010-01-04"}],
                  meta={"datasets": {}, "coverage": {"before_history": 1}, "outcome_starts": [rec]})
    other = Table(type="table", columns=[{"key": "date", "type": "date"}, {"key": "x", "type": "number"}],
                  rows=[{"date": "2010-01-04", "x": 1.0}],
                  meta={"datasets": {}, "coverage": {"before_history": 2}, "outcome_starts": [dict(rec, label="IWM")]})
    joined = TB._join({"a": spine, "b": other}, {"on": "date"}, {}).table
    assert joined.meta["coverage"] == {"before_history": 1} and joined.meta["outcome_starts"] == [rec]


def test_two_outcome_steps_on_the_same_series_state_its_start_once():
    """Two outcome steps that measure the same series (same ds, label and first session) carry two equal dated start
    records; the answer states that start ONCE (present.late_starts deduplicates by ds, label and first)."""
    from api.services.uct_agent.study import display as D
    from api.services.uct_agent.study.ops import Table
    rec = {"ds": "price.daily", "label": "QQQ", "source": "UCT price history", "first": QQQ_START}
    t = Table(type="table", columns=[{"key": "date", "type": "date"}], rows=[],
              meta={"datasets": {}, "outcome_starts": [dict(rec), dict(rec)]})
    got = present.late_starts(t, {"asked": {"from": FLOOR}})
    assert got == [rec]
    words = [D.history_start_words(x) for x in got]
    assert words.count(f"QQQ's stored history starts {fmt_date(QQQ_START)}") == 1
