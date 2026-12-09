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


def test_the_replay_of_the_next_100_trades_is_one_definition(conn):
    from api.services.journal_two import metrics_registry

    # 32 trades over 16 days: a +120 and a -70 a day, fees of 1 each, so net +119 and -71
    for i in range(32):
        add_trade(conn, UID, day=f"2026-09-{1 + i // 2:02d}", pnl=120 if i % 2 == 0 else -70, fees=1.0,
                  symbol=f"R{i}", exit_iso=f"2026-09-{1 + i // 2:02d}T{15 + i % 2}:00:00Z", commit=False)
    conn.commit()
    card = metrics_registry.compute_metrics(UID, ["monte_carlo"], conn=conn)["metrics"]["monte_carlo"]
    chance, typical, bad = _total(conn, "sim_loss_chance", "sim_drawdown", "sim_drawdown_bad")
    assert card["trades"] == 32 and card["maxDrawdown"] is not None
    assert card["maxDrawdown"]["p50"] == pytest.approx(typical, abs=0.006)        # shown to the cent
    assert card["maxDrawdown"]["p95"] == pytest.approx(bad, abs=0.006)
    assert bad < typical < 0 and typical % 1 == 0          # a drop is whole trades: 119s and 71s
    # +119 or -71 at even odds: 100 trades lose only when wins number 37 or fewer, which is rare
    assert 0.0 <= chance < 0.02
    paths = metrics_registry.replay_paths([119.0, -71.0] * 16)
    assert chance == sum(1 for end, _drop in paths if end < 0) / len(paths)
    assert len(paths) == card["paths"] == 1000 and card["horizon"] == 100


def test_the_replay_is_blank_for_both_under_thirty_trades(conn):
    from api.services.journal_two import metrics_registry

    for i in range(29):
        add_trade(conn, UID, day=f"2026-09-{1 + i:02d}", pnl=50 if i % 2 else -40, commit=False)
    conn.commit()
    card = metrics_registry.compute_metrics(UID, ["monte_carlo"], conn=conn)["metrics"]["monte_carlo"]
    assert card["maxDrawdown"] is None and card["minTrades"] == 30
    assert _total(conn, "sim_loss_chance", "sim_drawdown", "sim_drawdown_bad") == [None, None, None]
