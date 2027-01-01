"""A board on two days of the member's own ("Custom dates"), on the real engine.

Insights has had two date fields all along and a board had none: "12 trades" there, counted over a March of one's own, opened a board of
all time with 48 of them (2026-12-31). A board keeps them as `from..to` (`lib/rangeDays.js`), and the engine is sent `{from, to}`.
"""
import copy
from datetime import date, datetime, timezone

import pytest

from api.services.journal_two.analytics import get_analytics
from api.services.journal_two.widget_engine import plan as wplan
from api.services.journal_two.widget_engine import run
from api.services.journal_two.widget_engine import sources as wsources
from tests.test_journal_board_catalogue import NOW, WIDGETS, _book, _fresh  # noqa: F401
from tests.test_widget_sources import UID, add_trade, conn  # noqa: F401

TODAY = date(2026, 10, 24)
FOLLOWS = [w for w in WIDGETS if not w.get("ownRange")]


def _cards(widgets, settings):
    out = {}
    for at in range(0, len(widgets), run.BOARD_MAX_CARDS):
        some = widgets[at:at + run.BOARD_MAX_CARDS]
        for c in run.run_plans_batch(UID, [(w["id"], w["plan"]) for w in some], now=NOW, lane="board",
                                     extras={w["id"]: {"settings": settings} for w in some})["cards"]:
            out[c["key"]] = c
    return out


def _net(settings):
    return _cards([w for w in WIDGETS if w["id"] == "net-pnl"], settings)["net-pnl"]["payload"]


def _by_hand(conn, first, last):
    """The trades closed on those days, as every card reads them."""
    p = wplan.validate_plan({"v": 1, "source": "closed_trades", "measures": [{"key": "net_pnl"}],
                             "range": {"from": first, "to": last}, "view": {"type": "number"}}, wsources.CATALOG)
    return wsources.scan(conn, p, {}, wplan.resolve_range(p["range"], TODAY), UID, today=TODAY).rows


@pytest.mark.parametrize("rng", [
    {"from": "2026-10-12", "to": "2026-10-20"}, {"from": "2026-10-12", "to": "2026-10-12"}, {"from": None, "to": "2026-10-20"},
    {"from": "2026-10-23", "to": "2026-10-24"},
])
def test_every_widget_that_follows_the_board_answers_for_them(conn, rng):
    _book(conn)
    cards = _cards(FOLLOWS, {"range": rng})
    assert set(cards) == {w["id"] for w in FOLLOWS}
    # What compares with the time before has none before the first trade, as at "All time", and says so.
    bad = {k: c.get("message") for k, c in cards.items() if "payload" not in c}
    assert set(bad.values()) <= ({wplan.S_NO_EARLIER} if rng["from"] is None else set()), bad
    for k, c in cards.items():
        if k not in bad:
            assert c["payload"]["range"] == rng, k


def test_both_days_count_and_the_ones_beside_them_do_not(conn):
    _book(conn)
    days = [r["day"] for r in _by_hand(conn, "2026-10-12", "2026-10-20")]
    assert min(days) == "2026-10-12" and max(days) == "2026-10-20"
    every = [r["day"] for r in _by_hand(conn, None, "2026-10-24")]
    assert len(days) == len([d for d in every if "2026-10-12" <= d <= "2026-10-20"]) < len(every)


def test_without_a_first_day_it_begins_with_the_first_trade(conn):
    _book(conn)
    until, every = _net({"range": {"from": None, "to": "2026-10-24"}}), _net({"range": {"token": "all"}})
    assert (until["count"], until["value"]) == (every["count"], every["value"])
    assert until["count"] > _net({"range": {"from": None, "to": "2026-10-20"}})["count"] > 0


@pytest.mark.parametrize("beside", ["recent-trades", "next-100"])
def test_a_card_says_the_same_beside_a_widget_that_goes_on_to_today(conn, beside):
    """One scan serves the cards of a board and keeps the newest 5,000 trades: after 5,100 more there was no March left in it."""
    for i in range(240):
        add_trade(conn, UID, day=f"2026-03-{i % 30 + 1:02d}", pnl=10.0, commit=False)
    for i in range(5100):
        add_trade(conn, UID, day=f"2026-{6 + i % 4:02d}-{i % 28 + 1:02d}", pnl=5.0, commit=False)
    conn.commit()
    march = {"settings": {"range": {"from": "2026-03-01", "to": "2026-03-31"}}}
    own = {w["id"] for w in WIDGETS if w.get("ownRange")}
    plans = {w["id"]: w["plan"] for w in WIDGETS}

    def net(*ids):
        run._reset_state()
        cards = run.run_plans_batch(UID, [(i, plans[i]) for i in ids], now=NOW, lane="board",
                                    extras={i: {"settings": {}} if i in own else march for i in ids})["cards"]
        got = {c["key"]: c["payload"] for c in cards}["net-pnl"]
        return got["count"], got["value"]["v1"], got["capped"]

    assert get_analytics(UID, date_from="2026-03-01", date_to="2026-03-31", conn=conn)["tradeCount"] == 240
    assert net("net-pnl") == (240, 2400.0, False)
    assert net("net-pnl", beside) == (240, 2400.0, False)


@pytest.mark.parametrize("rng", [{"from": "2026-12-01", "to": "2026-12-31"}, {"from": "2025-03-01", "to": "2026-12-31"}, {"from": None, "to": "2025-03-31"}])
def test_the_example_board_has_its_numbers_whatever_days_were_picked(conn, rng):
    """Under five closed trades of one's own a board shows the example book, which ends on a day of its own."""
    run._reset_state()
    plan = next(w["plan"] for w in WIDGETS if w["id"] == "net-pnl")
    got = run.run_plans_batch(UID, [("net-pnl", plan)], now=datetime(2026, 12, 31, 18, tzinfo=timezone.utc), lane="board",
                              extras={"net-pnl": {"settings": {"range": rng}}})["cards"][0]["payload"]
    assert got["sample"] is True and got["count"], (got["count"], got["rangeLabel"])


def test_the_card_says_which_days(conn):
    _book(conn)
    said = [_net({"range": r})["rangeLabel"] for r in (
        {"from": "2026-10-12", "to": "2026-10-20"}, {"from": "2026-10-12", "to": "2026-10-12"}, {"from": None, "to": "2026-10-20"},
        {"from": "2025-12-01", "to": "2026-10-20"})]
    assert said == ["Oct 12 to Oct 20, 2026", "Oct 12, 2026", "Until Oct 20, 2026", "Dec 1, 2025 to Oct 20, 2026"]


def test_days_the_wrong_way_round_and_no_last_day_are_refused_in_words():
    for rng, says in (({"from": "2026-10-20", "to": "2026-10-12"}, wplan.S_START_AFTER_END), ({"from": None, "to": None}, wplan.S_BAD_DATE),
                      ({"from": "2026-10-12", "to": None}, wplan.S_BAD_DATE), ({"from": None, "to": "2026-02-30"}, wplan.S_BAD_DATE)):
        with pytest.raises(wplan.PlanError, match=says.split(".")[0]):
            run.clean_settings({"range": copy.deepcopy(rng)})


def test_a_comparison_with_the_time_before_needs_a_first_day():
    plan = {"v": 1, "source": "closed_trades", "measures": [{"key": "net_pnl"}], "range": {"from": None, "to": "2026-10-20"},
            "view": {"type": "number"}, "compare": {"mode": "previous"}}
    with pytest.raises(wplan.PlanError, match=wplan.S_NO_EARLIER.split(",")[0]):
        wplan.validate_plan(plan, wsources.CATALOG)
