"""One definition per statistic (the Journal workspace, 2026-12-09).

The older Insights page (`journal_two.analytics`) and the widget engine (`journal_two.measures`
through `widget_engine`) are asked about ONE seeded book and must give the same numbers. Every
amount is net of fees on both: a result is what the trade made after what it cost.

Seeded through the `tests.test_widget_sources` fixtures on a temp sqlite file; nothing here reaches
`C:\\data`.
"""
from __future__ import annotations

import pytest

from api.services.journal_two import analytics
from tests.test_widget_sources import (  # noqa: F401 -- `conn` is a fixture used by name
    UID, add_trade, add_user, conn, raw_plan,
)
from tests.test_widget_sources import run as engine

# day, gross result, fees, side, setup, and the result the member marked where it is not the sign
# of the amount. Net: 196, -104, -2, 396, -104, -154, 296, -54, +4 = 474.
BOOK = [
    ("2026-10-01", 200, 4.0, "Long", "Flag"),
    ("2026-10-01", -100, 4.0, "Long", "Flag"),
    ("2026-10-02", 0, 2.0, "Short", "Flag"),
    ("2026-10-05", 400, 4.0, "Long", "VCP"),
    ("2026-10-06", -100, 4.0, "Short", "VCP"),
    ("2026-10-06", -150, 4.0, "Long", "VCP"),
    ("2026-10-07", 300, 4.0, "Short", "Flag"),
    ("2026-10-08", -50, 4.0, "Long", "VCP"),
    ("2026-10-09", 5, 1.0, "Short", "Flag", "BE"),       # a scratch the member marked breakeven
]


@pytest.fixture()
def book(conn):
    for i, (day, pnl, fees, side, setup, *marked) in enumerate(BOOK):
        add_trade(conn, UID, day=day, pnl=pnl, fees=fees, side=side, setup=setup, symbol=f"S{i}",
                  result=marked[0] if marked else None,
                  exit_iso=f"{day}T{15 + i % 4}:00:00Z", commit=False)
    conn.commit()
    return conn


def _total(conn, *keys, **plan):
    _, res = engine(conn, raw_plan(measures=keys, **plan))
    return [c.value for c in res.total.cells]


def _split(conn, key, by):
    _, res = engine(conn, raw_plan(measures=(key,), split={"by": by}, view={"type": "bar"}))
    return {g.label: g.values.cells[0].value for g in res.groups}


def test_the_hand_worked_net_is_what_both_say(book):
    old = analytics.get_analytics(UID, conn=book)
    assert _total(book, "net_pnl") == [pytest.approx(474.0)]
    assert sum(d["pnl"] for d in old["performance"]["byDay"]) == pytest.approx(474.0)
    assert old["equity"]["curve"][-1]["equity"] - old["equity"]["curve"][0]["equity"] \
        + old["performance"]["byDay"][0]["pnl"] == pytest.approx(474.0)


def test_each_day_and_the_drawdown_agree(book):
    old = analytics.get_analytics(UID, conn=book)
    by_day = _split(book, "net_pnl", "day")
    assert {d["date"]: d["pnl"] for d in old["performance"]["byDay"]} == \
        {k[:10]: pytest.approx(v) for k, v in by_day.items()}
    assert old["equity"]["kpis"]["maxDrawdown"] == pytest.approx(_total(book, "max_drawdown")[0])


def test_long_against_short_agrees_and_is_net_of_fees(book):
    sides = analytics.get_analytics(UID, conn=book)["distribution"]["longVsShort"]
    net, rate, avg = (_split(book, k, "side") for k in ("net_pnl", "win_rate", "expectancy"))
    # longs: 196 - 104 + 396 - 154 - 54 = 280; shorts: -2 - 104 + 296 + 4 = 194
    assert net == {"Long": pytest.approx(280.0), "Short": pytest.approx(194.0)}
    for old_key, label in (("long", "Long"), ("short", "Short")):
        assert sides[old_key]["totalPnl"] == pytest.approx(net[label])
        assert sides[old_key]["winRate"] == pytest.approx(rate[label])
        assert sides[old_key]["avgPnl"] == pytest.approx(avg[label], abs=0.006)     # shown to the cent


def test_each_setup_agrees_and_is_net_of_fees(book):
    old = {s["setup"]: s for s in analytics.get_analytics(UID, conn=book)["attribution"]["bySetup"]}
    net = _split(book, "net_pnl", "setup")
    # Flag: 196 - 104 - 2 + 296 + 4 = 390; VCP: 396 - 104 - 154 - 54 = 84
    assert net == {"Flag": pytest.approx(390.0), "VCP": pytest.approx(84.0)}
    assert {k: v["totalPnl"] for k, v in old.items()} == net


def test_the_streaks_agree(book):
    runs = analytics.get_analytics(UID, conn=book)["distribution"]["winLossStreaks"]
    longest_win, longest_loss = _total(book, "max_win_streak", "max_loss_streak")
    assert max(r["length"] for r in runs if r["type"] == "win") == longest_win == 1
    assert max(r["length"] for r in runs if r["type"] == "loss") == longest_loss == 2
