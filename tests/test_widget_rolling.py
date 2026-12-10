"""A rolling line (the Journal workspace, 2026-12-09): each point of a line by day is the measures
over the last N trades up to that day, and the point opens exactly those trades. Hand-worked.

Seeded through the `tests.test_widget_sources` fixtures on a temp sqlite file; nothing here reaches
`C:\\data`.
"""
from __future__ import annotations

from datetime import datetime, timezone

import pytest

from api.services.journal_two import notebook_widgets as nw
from api.services.journal_two.widget_engine import aggregate as waggregate
from api.services.journal_two.widget_engine import drill as wdrill
from api.services.journal_two.widget_engine import plan as wplan
from api.services.journal_two.widget_engine import run as wrun
from api.services.journal_two.widget_engine import sources as wsources
from api.services.journal_two.widget_engine.plan import PlanError
from tests.test_widget_sources import (  # noqa: F401 -- `conn` is a fixture used by name
    UID, add_trade, add_user, conn, raw_plan,
)
from tests.test_widget_sources import run as scan_and_evaluate

NOW = datetime(2026, 10, 24, 15, 30, tzinfo=timezone.utc)

# Thirteen trades in exit order. Days 1 to 9 hold one each, day 10 holds two (the 10th and 11th),
# days 11 and 12 one each. A win is +20, a loss -10, and the last win is +30.
BOOK = [20, 20, 20, -10, -10, 20, 20, -10, 20, 20, -10, -10, 30]
DAYS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 11, 12]


@pytest.fixture(autouse=True)
def _fresh_state(monkeypatch):
    monkeypatch.setattr(nw, "_POOL", nw.BoundedPool(nw.WIDGET_POOL_WORKERS, "nb-widget-roll-test",
                                                    reserve=nw.WIDGET_POOL_RESERVE))
    wrun._reset_state()
    yield
    wrun._reset_state()


def _seed(c):
    for i, (pnl, d) in enumerate(zip(BOOK, DAYS)):
        add_trade(c, UID, day=f"2026-10-{d:02d}", pnl=pnl, symbol=f"T{i + 1:02d}", setup="Flag",
                  exit_iso=f"2026-10-{d:02d}T{14 + i % 5}:00:00Z", commit=False)
    c.commit()


def _rolling(n=10, **kw):
    return raw_plan(measures=("win_rate", "net_pnl"), split={"by": "day"}, view={"type": "line"},
                    display={"rolling": n}, **kw)


def test_each_point_is_the_last_ten_trades_up_to_its_day(conn):
    _seed(conn)
    _, res = scan_and_evaluate(conn, _rolling())
    by = {g.key[:10]: g for g in res.groups}
    # nine days pass before ten trades exist: the line starts on day 10, never a number on fewer
    assert sorted(by) == ["2026-10-10", "2026-10-11", "2026-10-12"]
    # day 10 ends on trade 11: trades 2..11 = six wins, four losses
    assert [c.value for c in by["2026-10-10"].values.cells] == [pytest.approx(0.6), pytest.approx(80.0)]
    # day 11: trades 3..12 = five wins, five losses
    assert [c.value for c in by["2026-10-11"].values.cells] == [pytest.approx(0.5), pytest.approx(50.0)]
    # day 12: trades 4..13 = five wins (one of them +30), five losses
    assert [c.value for c in by["2026-10-12"].values.cells] == [pytest.approx(0.5), pytest.approx(60.0)]
    assert by["2026-10-12"].values.n == 10
    # the total under the line is still every trade the widget read
    assert res.count == 13 and res.total.cells[1].value == pytest.approx(120.0)


def test_too_few_trades_is_said_in_a_sentence_never_drawn_as_an_empty_chart(conn):
    for i in range(4):
        add_trade(conn, UID, day=f"2026-10-0{i + 1}", pnl=10, commit=False)
    conn.commit()
    _, res = scan_and_evaluate(conn, _rolling())
    assert res.groups == [] and res.empty == "This line needs 10 trades to start. There are 4 here so far."
    _, none = scan_and_evaluate(conn, _rolling(range={"from": "2020-01-01", "to": "2020-01-31"}))
    assert none.empty is None                # no trades at all: the card's own empty state


def test_the_window_follows_the_widgets_own_filter(conn):
    _seed(conn)
    for i in range(10):          # ten losing trades of another setup, the same days
        add_trade(conn, UID, day=f"2026-10-{i + 1:02d}", pnl=-5, symbol="ZZZ", setup="Other",
                  commit=False)
    conn.commit()
    plan = _rolling(filters=[{"field": "setup", "op": "in", "values": ["Flag"]}])
    _, res = scan_and_evaluate(conn, plan)
    by = {g.key[:10]: g for g in res.groups}
    assert by["2026-10-12"].values.cells[1].value == pytest.approx(60.0)


def test_a_trade_left_out_of_the_statistics_takes_no_place_in_a_window(conn):
    _seed(conn)
    # a trade marked "leave out of my statistics", exited last on day 11
    add_trade(conn, UID, day="2026-10-11", pnl=-999, symbol="OUT", setup="Flag", excluded=1,
              exit_iso="2026-10-11T20:00:00Z")
    _, res = scan_and_evaluate(conn, {**_rolling(), "view": {"type": "line"}})
    by = {g.key[:10]: g for g in res.groups}
    assert [c.value for c in by["2026-10-11"].values.cells] == [pytest.approx(0.5), pytest.approx(50.0)]
    assert [c.value for c in by["2026-10-12"].values.cells] == [pytest.approx(0.5), pytest.approx(60.0)]
    label = by["2026-10-12"].label
    out = wdrill.drill(UID, _rolling(), {}, {"label": label}, now=NOW)
    assert "OUT" not in [r["symbol"] for r in out["rows"]] and out["count"] == 10


def test_a_point_opens_the_trades_it_measured(conn):
    _seed(conn)
    _, res = scan_and_evaluate(conn, _rolling())
    label = next(g.label for g in res.groups if g.key[:10] == "2026-10-11")
    out = wdrill.drill(UID, _rolling(), {}, {"label": label}, now=NOW)
    assert sorted(r["symbol"] for r in out["rows"]) == [f"T{i:02d}" for i in range(3, 13)]
    assert out["count"] == 10 and out["rows"][0]["symbol"] == "T12"       # newest first
    # a day before the line starts is not a point: asking for it opens nothing
    assert wdrill.drill(UID, _rolling(), {}, {"label": "2026-10-05"}, now=NOW)["rows"] == []
    # the whole widget still opens every trade
    assert wdrill.drill(UID, _rolling(), {}, {}, now=NOW)["count"] == 13


def test_the_card_says_what_a_point_covers(conn):
    _seed(conn)
    out = wrun.run_plan(UID, _rolling(), {}, lane="run", now=NOW)
    assert "Each point covers your last 10 trades up to that day. The line starts once you have 10." \
        in out["footnotes"]
    assert [r["label"] for r in out["series"]] == ["2026-10-10", "2026-10-11", "2026-10-12"]
    assert out["title"] == "Win rate and Net P&L over the last 10 trades, all time"
    assert "over the last 10 trades at each day" in out["summary"] and "split by" not in out["summary"]
    plain = raw_plan(measures=("win_rate",), split={"by": "day"}, view={"type": "line"})
    was = wrun.run_plan(UID, plain, {}, lane="run", now=NOW)
    assert not any("Each point" in f for f in was["footnotes"])
    assert was["title"] == "Win rate by day, all time" and "split by day" in was["summary"]


@pytest.mark.parametrize("change, sentence", [
    ({"display": {"rolling": 15}}, wplan.S_ROLLING_WINDOW),
    ({"display": {"rolling": True}}, wplan.S_ROLLING_WINDOW),
    ({"view": {"type": "bar"}}, wplan.S_ROLLING),
    ({"split": {"by": "setup"}}, wplan.S_ROLLING),
    ({"source": "trading_days", "measures": [{"key": "avg_day_pnl"}]}, wplan.S_ROLLING),
])
def test_a_rolling_line_is_refused_where_it_would_not_mean_what_it_says(change, sentence):
    raw = {**_rolling(), **change}
    with pytest.raises(PlanError) as e:
        wplan.validate_plan(raw, wsources.CATALOG)
    assert str(e.value) == sentence


def test_rolling_and_a_running_total_cannot_share_a_line():
    raw = raw_plan(measures=("net_pnl",), split={"by": "day"}, view={"type": "line"},
                   display={"rolling": 20, "cumulative": True})
    with pytest.raises(PlanError) as e:
        wplan.validate_plan(raw, wsources.CATALOG)
    assert str(e.value) == wplan.S_ROLLING_AND_TOTAL


def test_every_offered_window_is_kept_on_the_plan():
    for n in wplan.ROLLING_WINDOWS:
        assert waggregate.rolling_of(wplan.validate_plan(_rolling(n), wsources.CATALOG)) == n
    assert waggregate.rolling_of(wplan.validate_plan(raw_plan(), wsources.CATALOG)) is None
