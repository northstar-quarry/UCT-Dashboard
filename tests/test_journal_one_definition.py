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
    UID, add_account, add_trade, add_user, conn, raw_plan,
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


def test_the_accounts_comparison_agrees_and_is_net_of_fees(conn):
    from api.services.journal_two import accounts

    aid = add_account(conn, UID, "Main", size=10_000)
    for i, (day, pnl, fees, side, setup, *marked) in enumerate(BOOK):
        add_trade(conn, UID, day=day, pnl=pnl, fees=fees, side=side, setup=setup, symbol=f"S{i}",
                  result=marked[0] if marked else None, account=aid,
                  exit_iso=f"{day}T{15 + i % 4}:00:00Z", commit=False)
    # one more day that dips 300 and comes back to -10: a dip inside a day is not a drawdown
    add_trade(conn, UID, day="2026-10-12", pnl=-300, symbol="DIP", account=aid, exit_iso="2026-10-12T15:00:00Z")
    add_trade(conn, UID, day="2026-10-12", pnl=290, symbol="DIP", account=aid, exit_iso="2026-10-12T16:00:00Z")
    conn.commit()
    row = accounts._account_metrics(UID, aid, 10_000.0, conn)
    net, rate, exp = _total(conn, "net_pnl", "win_rate", "expectancy")
    avg_win, avg_loss, pf = _total(conn, "avg_win", "avg_loss", "profit_factor")
    assert net == pytest.approx(464.0)
    assert row["totalPnl"] == pytest.approx(net) and row["currentBalance"] == pytest.approx(10_464.0)
    assert row["winRate"] == pytest.approx(rate) and row["expectancy"] == pytest.approx(exp)
    assert row["avgWin"] == pytest.approx(avg_win)
    assert abs(row["avgLoss"]) == pytest.approx(avg_loss)          # this page writes a loss with its sign
    assert row["profitFactor"] == pytest.approx(pf)
    # day by day: 10-06 is one day of -258 (two losses), the deepest fall from the high after 10-05
    assert row["maxDrawdown"] == pytest.approx(_total(conn, "max_drawdown")[0]) == pytest.approx(-258.0)


def test_goal_progress_counts_net_results(conn, monkeypatch):
    from datetime import datetime as real_datetime

    from api.services.journal_two import accounts
    from api.services.journal_two.calendar import ET

    class Clock(real_datetime):
        @classmethod
        def now(cls, tz=None):
            return real_datetime(2026, 10, 9, 17, 0, tzinfo=ET)

    monkeypatch.setattr(accounts, "datetime", Clock)
    aid = add_account(conn, UID, "Main", size=10_000)
    for i, (day, pnl, fees, side, setup, *marked) in enumerate(BOOK):
        add_trade(conn, UID, day=day, pnl=pnl, fees=fees, side=side, setup=setup, symbol=f"S{i}",
                  result=marked[0] if marked else None, account=aid,
                  exit_iso=f"{day}T{15 + i % 4}:00:00Z", commit=False)
    conn.commit()
    got = accounts.goal_progress(UID, aid, conn=conn)
    # Friday 10-09: +4 today; the week from Monday 10-05: 396 - 104 - 154 + 296 - 54 + 4 = 384; October: 474
    assert {k: v["pnl"] for k, v in got["periods"].items()} == {
        "daily": 4.0, "weekly": 384.0, "monthly": 474.0, "yearly": 474.0}
    month = _total(conn, "net_pnl", range={"from": "2026-10-01", "to": "2026-10-09"})[0]
    week = _total(conn, "net_pnl", range={"from": "2026-10-05", "to": "2026-10-09"})[0]
    assert (week, month) == (pytest.approx(384.0), pytest.approx(474.0))


def test_the_setup_panel_agrees_is_net_and_leaves_out_what_the_member_left_out(conn):
    from api.services.journal_two import setup_stats

    aid = add_account(conn, UID, "Main", size=10_000)
    for i, (day, pnl, fees, side, setup, *marked) in enumerate(BOOK):
        add_trade(conn, UID, day=day, pnl=pnl, fees=fees, side=side, setup=setup, symbol=f"S{i}",
                  result=marked[0] if marked else None, account=aid,
                  exit_iso=f"{day}T{15 + i % 4}:00:00Z", commit=False)
    # a Flag trade the member marked "leave out of my statistics"
    add_trade(conn, UID, day="2026-10-09", pnl=-5000, fees=9.0, setup="Flag", symbol="OUT", account=aid,
              excluded=1, commit=False)
    conn.commit()
    net, rate, count = (_split(conn, k, "setup") for k in ("net_pnl", "win_rate", "trades"))
    for setup in ("Flag", "VCP"):
        panel = setup_stats.get_setup_stats(UID, aid, setup, conn=conn)
        assert panel["totalPnlDollar"] == pytest.approx(net[setup])
        assert panel["winRate"] == pytest.approx(rate[setup])
        assert panel["tradeCount"] == count[setup]
    assert net["Flag"] == pytest.approx(390.0) and count["Flag"] == 5


def test_a_rule_window_win_rate_leaves_breakevens_out_like_every_other_win_rate():
    import sqlite3

    from api.services.journal_two import rule_versions

    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.execute("CREATE TABLE t (id TEXT, external_id TEXT, source TEXT, position_id TEXT, result TEXT,"
               " r_multiple REAL, symbol TEXT, entry_date TEXT, exit_date TEXT)")
    for i, result in enumerate(["Win", "Loss", "BE", "BE", "Win", "Loss", "Win"]):
        db.execute("INSERT INTO t VALUES (?, NULL, NULL, 'manual', ?, NULL, 'X', '2026-10-01', '2026-10-01')",
                   (f"t{i}", result))
    rows = [("2026-10-01", r) for r in db.execute("SELECT * FROM t").fetchall()]
    got = rule_versions._window(rows, None, None, {})
    assert (got["trades"], got["wins"]) == (7, 3)
    assert got["winRate"] == pytest.approx(3 / 5)          # 3 wins, 2 losses; the two breakevens are neither
    only_be = [("2026-10-01", r) for r in db.execute("SELECT * FROM t WHERE result = 'BE'").fetchall()]
    assert rule_versions._window(only_be, None, None, {})["winRate"] is None


def test_a_calendar_day_page_totals_leave_out_a_left_out_trade_but_still_list_it(conn):
    from api.services.journal_two import calendar

    add_trade(conn, UID, day="2026-10-06", pnl=200, fees=4.0, symbol="KEEP", exit_iso="2026-10-06T15:00:00Z")
    add_trade(conn, UID, day="2026-10-06", pnl=-5000, fees=9.0, symbol="OUT", excluded=1,
              exit_iso="2026-10-06T16:00:00Z")
    got = calendar.get_day_detail(UID, "2026-10-06", conn=conn)
    day_net = _total(conn, "net_pnl", range={"from": "2026-10-06", "to": "2026-10-06"})[0]
    assert got["metrics"]["netPnlDollar"] == pytest.approx(day_net) == pytest.approx(196.0)
    assert sorted(t["symbol"] for t in got["trades"]) == ["KEEP", "OUT"]


def test_the_verdict_scorecard_leaves_out_a_left_out_trade(conn):
    import json

    from api.services.journal_two import verdict_scorecard

    ctx = json.dumps({"compass_verdict_id": "v1", "compass_verdict_label": "GO"})
    for symbol, pnl, excluded in (("KEEP", 200, 0), ("OUT", -5000, 1)):
        tid = add_trade(conn, UID, day="2026-10-06", pnl=pnl, fees=4.0, symbol=symbol, excluded=excluded)
        conn.execute("UPDATE j2_trades SET context_at_entry = ? WHERE id = ?", (ctx, tid))
    conn.commit()
    got = verdict_scorecard.get_verdict_scorecard(UID, conn=conn)
    go = next(b for b in got["byVerdict"] if b["label"] == "GO")["taken"]
    assert (go["n"], go["netPnl"], go["winRate"]) == (1, 196.0, 1.0)
    assert got["coverage"] == {"tradesWithVerdict": 1, "tradesTotal": 1}


def test_the_playbook_cards_agree_with_the_widgets_setup_by_setup(conn):
    from api.services.journal_two import playbook_stats

    aid = add_account(conn, UID, "Main", size=10_000)
    for i, (day, pnl, fees, side, setup, *marked) in enumerate(BOOK):
        add_trade(conn, UID, day=day, pnl=pnl, fees=fees, side=side, setup=setup, symbol=f"S{i}",
                  result=marked[0] if marked else None, account=aid,
                  exit_iso=f"{day}T{15 + i % 4}:00:00Z", commit=False)
    add_trade(conn, UID, day="2026-10-09", pnl=-5000, fees=9.0, setup="Flag", symbol="OUT", account=aid,
              excluded=1, commit=False)
    conn.commit()
    cards = {c["setup"]: c for c in playbook_stats.get_playbook_stats(UID, aid, conn=conn, with_trades=True)}
    want = {k: _split(conn, k, "setup") for k in ("net_pnl", "win_rate", "trades", "expectancy", "profit_factor")}
    assert set(cards) == set(want["trades"]) and len(cards) >= 2
    for setup, card in cards.items():
        assert card["tradeCount"] == want["trades"][setup]
        assert card["totalPnlDollar"] == pytest.approx(want["net_pnl"][setup], abs=0.01)
        assert card["winRate"] == pytest.approx(want["win_rate"][setup])
        assert card["expectancy"] == pytest.approx(want["expectancy"][setup], abs=0.01)
        assert card["profitFactor"] == pytest.approx(want["profit_factor"][setup], abs=1e-4)
        # the trades behind a card add up to the card
        assert sum(t["pnlDollar"] for t in card["trades"]) == pytest.approx(card["totalPnlDollar"], abs=0.01)


#: one trade a day, so order is never in question: W W BE W W L L BE L W W W L L L W (13 decisive).
#: Skipping the breakevens would read W W (BE) W W as a run of FOUR wins; ending the run at one, the
#: longest is the later three.
RUNS = [200, 150, ("BE", 3), 120, 125, -80, -90, ("BE", -2), -60, 100, 110, 130, -70, -75, -85, 90]


def _runs_book(conn, extra=()):
    for i, item in enumerate(RUNS):
        marked, pnl = item if isinstance(item, tuple) else (None, item)
        add_trade(conn, UID, day=f"2026-09-{i + 1:02d}", pnl=pnl, fees=2.0, result=marked, symbol=f"R{i}",
                  exit_iso=f"2026-09-{i + 1:02d}T15:00:00Z", commit=False)
    for day, pnl, hour in extra:
        add_trade(conn, UID, day=day, pnl=pnl, fees=2.0, symbol="DIP", exit_iso=f"{day}T{hour}:00:00Z",
                  commit=False)
    conn.commit()


def test_a_breakeven_ends_a_streak_on_the_insights_tabs_as_it_does_in_the_widgets(conn):
    _runs_book(conn)
    old = analytics.get_analytics(UID, conn=conn)
    longest_win, longest_loss = _total(conn, "max_win_streak", "max_loss_streak")
    assert (longest_win, longest_loss) == (3, 3)
    risk = old["risk"]["streaks"]
    assert (risk["longestWin"], risk["longestLoss"]) == (longest_win, longest_loss)
    assert risk["current"] == {"type": "win", "length": 1}
    runs = [(r["type"], r["length"]) for r in old["distribution"]["winLossStreaks"]]
    assert runs == [("win", 2), ("win", 2), ("loss", 2), ("loss", 1), ("win", 3), ("loss", 3), ("win", 1)]


def test_the_risk_tab_drawdown_is_by_day_and_equals_the_widgets(conn):
    # a day that dips 500 and comes back to -10 right at the high: by trade a 502 drawdown, by day 14
    _runs_book(conn, extra=[("2026-09-12", -500, 15), ("2026-09-12", 490, 16)])
    old = analytics.get_analytics(UID, conn=conn)
    deepest = _total(conn, "max_drawdown")[0]
    assert old["risk"]["drawdown"]["maxDrawdownDollar"] == pytest.approx(abs(deepest))
    assert old["equity"]["kpis"]["maxDrawdown"] == pytest.approx(deepest)      # the two tabs agree
    assert abs(deepest) < 400


def test_the_edge_score_profit_factor_counts_a_loss_by_its_stored_result(conn):
    _runs_book(conn)
    pf = _total(conn, "profit_factor")[0]
    edge = analytics.get_analytics(UID, conn=conn)["edgeScore"]["components"]
    # the breakeven that lost 2 and its fees is on neither side
    assert edge["profitFactor"] == pytest.approx(pf, abs=1e-3)        # the score rounds to 3 places


def test_the_public_track_record_lists_no_trade_the_member_left_out(conn):
    from api.services.journal_two import public_profile
    add_trade(conn, UID, day="2026-10-01", pnl=200, fees=4.0, symbol="KEPT")
    add_trade(conn, UID, day="2026-10-02", pnl=9000, fees=4.0, symbol="LEFTOUT", excluded=1)
    token = public_profile.create_or_rotate(UID, conn=conn)["token"]
    out = public_profile.track_record(token, conn=conn)
    assert [t["symbol"] for t in out["recentTrades"]] == ["KEPT"]
    assert out["recentTrades"][0]["netPnl"] == pytest.approx(196.0)
    assert out["stats"]["tradeCount"] == 1 and out["stats"]["totalPnl"] == pytest.approx(196.0)


def test_the_metrics_page_day_spread_is_the_widgets_day_spread(book):
    from api.services.journal_two.filters import FilterSpec
    from api.services.journal_two.metrics_registry import compute_metrics
    old = compute_metrics(UID, ["consistency"], spec=FilterSpec(), conn=book)["metrics"]["consistency"]
    assert old["dailyStdev"] == pytest.approx(_total(book, "day_spread")[0], abs=0.01)
    # hand-worked: day nets 92, -2, 396, -258, 296, -54, 4 -> mean 67.714, sample spread 219.96 (203.65 if divided by n)
    assert old["dailyStdev"] == pytest.approx(219.96, abs=0.01)


def test_the_asset_type_profit_factor_counts_a_win_or_loss_by_its_stored_result():
    """Insights' Equity vs Options block: a scratch the member marked breakeven is on neither side."""
    rows = [{"pnl_dollar": 200.0, "fees": 0.0, "r_multiple": 2.0, "result": "Win"},
            {"pnl_dollar": -100.0, "fees": 0.0, "r_multiple": -1.0, "result": "Loss"},
            {"pnl_dollar": 5.0, "fees": 0.0, "r_multiple": 0.05, "result": "BE"},
            {"pnl_dollar": -50.0, "fees": 0.0, "r_multiple": -0.5, "result": "BE"}]
    out = analytics._options_section(rows, [])["byAssetType"]["equity"]
    assert out["profitFactor"] == pytest.approx(2.0)          # by sign it read 205 / 150 = 1.367
    assert out["winRate"] == pytest.approx(0.5) and out["count"] == 4
