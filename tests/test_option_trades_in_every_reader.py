"""Every page that counts "your closed trades" counts shares and options, and the same ones (2026-12-30).

`tests/test_closed_trades_count_options.py` holds the widget engine to it. This file holds the readers beside it: Insights, My metrics,
the calendar, the accounts, the playbook, Compass, the review drafts, Your trading year, the what-if simulator, the voice answers, the
notebook's own widgets, and the warnings about a losing streak and about trading too fast.

Seeded through `tests.test_widget_sources` (a temp sqlite file; nothing here reaches `C:\\data`)."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest

from api.services.journal_two import (
    account_results, accounts, analytics, calendar, coach_chat_tools, coach_prompts, coach_scope, interventions, leak_finder,
    metrics_registry, notebook_widgets, nudges, option_trades, playbook_patterns, playbook_stats, review_drafts, setup_stats, wrapped,
)
from api.services.journal_two import coach_data_assembler as cda
from api.services.journal_two.filters import FilterSpec
from tests.test_closed_trades_count_options import book, paid, raw, value  # noqa: F401 -- `book` is a fixture used by name
from tests.test_widget_options_source import add_opt
from tests.test_widget_sources import UID, add_account, add_note, add_trade, add_user, conn  # noqa: F401 -- `conn` is a fixture

ALL = coach_scope.UNIFIED_ACCOUNT_ID
OCTOBER = FilterSpec(date_from="2026-10-01", date_to="2026-10-31")


def _now(minutes_ago=0):
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).isoformat()


# -- one answer, on every page -------------------------------------------------------------------------------------------------

def _october(c, account):
    """{page: (how many trades, net result)} for October 2026, of one account or of all."""
    insights = analytics.get_analytics(UID, account_id=account, spec=OCTOBER, conn=c)
    mine = {k["name"]: k["value"] for k in metrics_registry.compute_metrics(
        UID, [], kpis=[("n", "trades"), ("net", "net_pnl")], account_id=account, spec=OCTOBER, conn=c)["custom"]}
    month = calendar.get_calendar(UID, view="month", year=2026, month=10, account_id=account, conn=c)["totals"]
    compass = cda._aggregate_trades(cda._trades_in_range(c, UID, account or ALL, *cda._et_bounds("2026-10-01", 31)))
    draft = review_drafts.build_monthly_draft(c, UID, account or ALL, "2026-10")
    scope = [account] if account else [a["id"] for a in c.execute("SELECT id FROM j2_accounts WHERE user_id = ?", (UID,))]
    rows = [accounts._account_metrics(UID, a, 10_000.0, c, spec=OCTOBER) for a in scope]
    settings = {"accountId": account} if account else {}
    asked = {"range": {"from": "2026-10-01", "to": "2026-10-31"}, "settings": settings}
    return {
        "insights": (insights["tradeCount"], sum(d["pnl"] for d in insights["performance"]["byDay"])),
        "insights, the days": (sum(d["tradeCount"] for d in insights["performance"]["byDay"]), insights["equity"]["kpis"]["cumulativePnl"])
        if "cumulativePnl" in insights["equity"]["kpis"] else (insights["tradeCount"], sum(d["pnl"] for d in insights["performance"]["byDay"])),
        "my metrics": (mine["n"], mine["net"]),
        "calendar": (month["tradeCount"], month["netPnlDollar"]),
        "compass": (compass["trade_count"], compass["net_pnl_dollar"]),
        "review draft": (draft["aggregates"]["trade_count"], draft["aggregates"]["net_pnl_dollar"]),
        "review draft, its list": (len(draft["trades"]) if "trades" in draft else draft["tradeCount"], draft["aggregates"]["net_pnl_dollar"]),
        "accounts": (sum(r["tradeCount"] for r in rows), sum(r["totalPnl"] for r in rows)),
        "performance cards": (value(c, raw(("trades",), **{"range": asked["range"]}), settings=settings),
                              value(c, raw(("net_pnl",), **{"range": asked["range"]}), settings=settings)),
    }


def test_every_page_counts_the_same_trades_and_the_same_money(conn, book):  # noqa: F811
    want = {None: (7, 203.75), book["one"]: (4, 186.25), book["two"]: (3, 17.5)}
    for account, (n, net) in want.items():
        for page, (count, money) in _october(conn, account).items():
            assert (count, money) == (n, pytest.approx(net)), (page, account)


def test_a_trade_left_out_of_the_statistics_is_left_out_beside_option_trades_too(conn, book):  # noqa: F811
    add_trade(conn, UID, day="2026-10-20", pnl=-5000.0, excluded=1, account=book["one"])
    assert {v[0] for v in _october(conn, book["one"]).values()} == {4}
    assert playbook_stats.untagged_count(UID, conn=conn) == 3                 # the three options without a setup, and not this one


# -- the playbook --------------------------------------------------------------------------------------------------------------

def test_a_setups_card_counts_the_options_traded_on_it(conn, book):  # noqa: F811
    cards = {c["setup"]: c for c in playbook_stats.get_playbook_stats(UID, conn=conn, with_trades=True)}
    flag, base = cards["Flag"], cards["Base"]
    assert (flag["tradeCount"], flag["totalPnlDollar"], flag["winRate"]) == (3, pytest.approx(179.0), 1.0)
    assert (base["tradeCount"], base["totalPnlDollar"], base["winRate"]) == (2, pytest.approx(-52.5), 0.0)
    # what an option trade cannot have is asked of the share trades alone
    assert flag["exitEffCoverage"]["eligible"] == flag["adherenceCoverage"]["eligible"] == 2
    assert [t["pnlDollar"] for t in flag["trades"]] == [99.0, 55.0, 25.0]     # in the order they were closed
    option = flag["trades"][1]
    assert option["id"] is None and option["tradeRef"] == f"id:{option['strategyId']}" and option["strategy"] == "Long call"
    assert all(t["id"] and "strategyId" not in t for t in (flag["trades"][0], flag["trades"][2]))
    assert playbook_stats.untagged_count(UID, conn=conn) == 3
    for setup, account, n, net in (("Flag", "one", 3, 179.0), ("Base", "two", 2, -52.5), ("Base", "one", 0, 0.0)):
        panel = setup_stats.get_setup_stats(UID, book[account], setup, conn=conn)
        assert (panel["tradeCount"], panel["totalPnlDollar"]) == (n, pytest.approx(net)), (setup, account)


def test_the_last_trades_are_the_newest_of_both_kinds(conn, book):  # noqa: F811
    newest = FilterSpec(last_n=3)               # 10-15 (two options), 10-20 (a share trade)
    assert analytics.get_analytics(UID, spec=newest, conn=conn)["tradeCount"] == 3
    cards = playbook_stats.get_playbook_stats(UID, spec=newest, conn=conn)
    assert [(c["setup"], c["tradeCount"]) for c in cards] == [("Flag", 1)]
    assert sum(r["net"] for r in account_results.closed_results(conn, UID, book["one"], spec=FilterSpec(last_n=2))) == pytest.approx(32.25)


def test_a_note_linked_to_an_option_trade_is_found_on_its_setups_card(conn, book):  # noqa: F811
    cards = playbook_stats.get_playbook_stats(UID, conn=conn, with_trades=True)
    option = next(t for c in cards for t in c["trades"] if t.get("strategyId") and c["setup"] == "Flag")
    share = next(t for c in cards for t in c["trades"] if t["id"] and c["setup"] == "Flag")
    note = add_note(conn, UID, updated_at="2026-10-08T12:00:00+00:00")
    for i, (ref, kind) in enumerate(((option["strategyId"], "option_strategy"), (share["id"], "equity_trade"))):
        conn.execute("INSERT INTO j2_note_embeds (note_id, user_id, position, widget_id, trade_ref, trade_ref_type) VALUES (?, ?, ?, 'x', ?, ?)",
                     (note, UID, i, ref, kind))
    conn.commit()
    assert playbook_patterns.notes_by_setup(conn, UID, cards)["Flag"] == [{"noteId": note, "title": "n", "tradeCount": 2}]


# -- Compass -------------------------------------------------------------------------------------------------------------------

def test_compass_reads_an_option_trade_as_what_it_is(conn):  # noqa: F811
    aid = add_account(conn, UID)
    add_trade(conn, UID, day="2026-10-06", pnl=100.0, fees=1.0, pct=0.02, setup="Flag", regime="green", account=aid)
    spread = paid(conn, add_opt(conn, UID, closed_at="2026-10-07T18:00:00Z", pnl=-60.0, r=-0.6, strategy_type="vertical_debit_call",
                                setup="Flag", account=aid), fees=1.3, exit_fees=1.7, pct=-0.6)
    conn.execute("UPDATE j2_option_strategies SET notes = 'Bought too late.' WHERE id = ?", (spread,))
    paid(conn, add_opt(conn, UID, closed_at="2026-10-08T00:00:00Z", pnl=30.0, stamp=False, strategy_type="never heard of", account=aid))
    conn.commit()
    share, option, dated = cda._trades_in_range(conn, UID, aid, *cda._et_bounds("2026-10-01", 31))
    assert (share["option"], option["option"], dated["option"]) == (None, "Call debit spread", "Option trade")
    assert (option["pnl_dollar"], option["gross_pnl_dollar"], option["fees"]) == (pytest.approx(-60.0), pytest.approx(-57.0), pytest.approx(3.0))
    assert (option["r_multiple"], option["r_source"], option["notes"], option["account_name"]) == (-0.6, "max_risk", "Bought too late.", "Main")
    for t in (option, dated):
        assert all(t[k] is None for k in ("shares", "entry_price", "exit_price", "original_stop", "regime")) and t["mistake_tags"] == []
    assert dated["exit_date"] == "2026-10-08"                                # its day, and not a time nobody knows
    total = cda._aggregate_trades([share, option, dated])
    assert (total["trade_count"], total["net_pnl_dollar"]) == (3, pytest.approx(69.0))
    assert total["net_pnl_pct"] == pytest.approx(0.02)                       # 60% of a premium is no 60% of a position
    table = coach_prompts._format_trades_table([share, option])
    assert "| NVDA | Flag" in table and "| SPY (option: Call debit spread) | Flag" in table
    by_regime = {b["key"]: b["trade_count"] for b in coach_chat_tools._breakdown_trades([share, option, dated], "regime")}
    assert by_regime == {"green": 1}                                         # an option trade is in no group, not in "(no regime)"
    by_hour = {b["key"]: b["trade_count"] for b in coach_chat_tools._breakdown_trades([share, option, dated], "hour")}
    assert by_hour == {"14:00": 2}


def test_a_trade_known_by_its_day_alone_counts_on_that_day_and_in_its_week(conn):  # noqa: F811
    """A Schwab import names no time: stored at midnight UTC, the evening before in New York. A Monday's trades were in no week."""
    aid = add_account(conn, UID)
    for i, stored in enumerate(("2026-10-19T00:00:00+00:00", "2026-10-19", "2026-10-19T00:00:00Z")):
        add_trade(conn, UID, day="2026-10-19", exit_iso=stored, pnl=10.0 * (i + 1), account=aid)
    add_opt(conn, UID, closed_at="2026-10-19T12:00:00Z", pnl=5.0, account=aid)
    monday, week_before = cda._et_bounds("2026-10-19", 5), cda._et_bounds("2026-10-12", 5)
    assert sum(t["pnl_dollar"] for t in cda._trades_in_range(conn, UID, aid, *monday)) == pytest.approx(65.0)
    assert cda._trades_in_range(conn, UID, aid, *week_before) == []
    assert len(cda._trades_in_range(conn, UID, aid, *cda._et_bounds("2026-10-19", 1))) == 4
    assert cda._trades_in_range(conn, UID, aid, *cda._et_bounds("2026-10-18", 1)) == []


def test_compasss_discipline_facts_count_the_losing_day_and_the_a_plus_setup_of_an_option_trade(conn):  # noqa: F811
    aid = add_account(conn, UID, size=10_000)
    conn.execute("UPDATE j2_accounts SET daily_loss_limit_pct = 2, a_plus_setups = '[\"Flag\"]', cooling_off_minutes_after_loss = 15"
                 " WHERE id = ?", (aid,))
    conn.commit()
    add_trade(conn, UID, day="2026-10-20", pnl=-150.0, account=aid)
    add_opt(conn, UID, closed_at="2026-10-20T18:00:00Z", pnl=-90.0, setup="Flag", account=aid)
    got = cda._discipline_events(conn, UID, aid, *cda._et_bounds("2026-10-19", 5))
    assert (got["daily_loss_lockouts"], got["a_plus_taken"], got["cooling_off_fires"]) == (1, 1, 2)      # 240 lost, the limit is 200


# -- the warnings --------------------------------------------------------------------------------------------------------------

def test_a_losing_row_is_counted_across_shares_and_options(conn):  # noqa: F811
    aid = add_account(conn, UID)
    now = datetime(2026, 10, 21, 20, 0, tzinfo=timezone.utc)

    def row():
        return nudges.get_nudges_state(UID, aid, conn=conn, now=now)

    add_trade(conn, UID, day="2026-10-21", pnl=-10.0, exit_iso="2026-10-21T15:00:00Z", account=aid)
    add_opt(conn, UID, closed_at="2026-10-21T16:20:00Z", pnl=-5.0, account=aid)          # 16:00Z is noon there: "only the day is known"
    add_trade(conn, UID, day="2026-10-21", pnl=-20.0, exit_iso="2026-10-21T17:00:00Z", account=aid)
    assert (row()["lossStreakCount"], row()["winStreakCount"]) == (3, 0)
    add_opt(conn, UID, closed_at="2026-10-21T18:00:00Z", pnl=25.0, account=aid)
    assert (row()["lossStreakCount"], row()["winStreakCount"]) == (0, 1)      # the option trade that won ended the row
    add_trade(conn, UID, day="2026-10-21", pnl=30.0, exit_iso="2026-10-21T19:00:00Z", account=aid)
    assert row()["winStreakCount"] == 2


def test_a_trade_known_by_its_day_alone_has_no_place_in_a_row():
    def day(*said):                              # newest first; a small letter: only its day is known
        return [{"day": "2026-10-21", "result": {"w": "Win", "l": "Loss", "b": "BE"}[c.lower()], "timed": c.isupper()} for c in said]
    lost, won = account_results.losses_in_a_row, account_results.wins_in_a_row
    assert [lost(day(*s)) for s in ("LLL", "LLW", "WLL", "LbL", "LwLL", "")] == [3, 2, 0, 2, 3, 0]
    assert [lost(day(*s)) for s in ("lll", "LlL", "llw", "lW")] == [3, 3, 0, 0]      # every one lost: in whatever order, they are in a row
    assert [won(day(*s)) for s in ("WWL", "WwW", "Wl", "LWW", "")] == [2, 3, 0, 0, 0]


def test_three_trades_closed_in_an_hour_are_three_whatever_they_are(conn):  # noqa: F811
    aid, other = add_account(conn, UID), add_account(conn, UID, name="Second")
    for i in range(2):
        add_trade(conn, UID, day=_now()[:10], exit_iso=_now(5 + i), pnl=10.0, account=aid)
    asked = {"user_id": UID, "account_id": aid}
    assert interventions._check_rapid_fire(conn, **asked) is None
    add_opt(conn, UID, closed_at=_now(90), pnl=1.0, account=aid)              # more than an hour ago
    assert interventions._check_rapid_fire(conn, **asked) is None
    add_opt(conn, UID, closed_at=_now(20), pnl=1.0, account=aid)
    assert "closed 3 trades in the last hour" in interventions._check_rapid_fire(conn, **asked)["message"]
    for _ in range(3):
        add_opt(conn, UID, closed_at=_now(10), pnl=1.0, account=other)
    assert "closed 6 trades across your accounts" in interventions._check_portfolio_rapid_fire(conn, user_id=UID, account_id=ALL)["message"]


# -- the review drafts ---------------------------------------------------------------------------------------------------------

def test_a_draft_lists_an_option_trade_and_grades_it_against_nothing(conn, book):  # noqa: F811
    conn.execute("UPDATE j2_option_strategies SET r_multiple = 9.0 WHERE pnl_dollar = 55.0")
    conn.commit()
    rows = review_drafts._fetch_days_trades(conn, UID, book["one"], "2026-10-01", "2026-10-31")
    enriched = review_drafts._enrich_trades(conn, UID, rows)
    assert [t["pnlDollarNet"] for t in enriched] == [99.0, 55.0, 7.25, 25.0]
    option = enriched[1]
    assert option["id"] is None and option["strategyId"] and option["strategy"] == "Long call"
    assert option["tradeRef"] == f"id:{option['strategyId']}"
    assert all(option[k] is None for k in ("shares", "entryPrice", "exitPrice", "originalStop", "status", "checks", "entryContext", "plan"))
    draft = review_drafts.build_monthly_draft(conn, UID, book["one"], "2026-10")
    assert draft["tradeCount"] == draft["baseline"]["n"] == 4
    assert draft["gradingCap"] == {"limit": review_drafts.MAX_GRADED_TRADES, "graded": 2, "ungraded": 0}
    assert (draft["bestTrade"]["strategyId"], draft["bestTrade"]["id"], draft["bestTrade"]["strategy"]) == (option["strategyId"], None, "Long call")
    assert draft["aggregates"]["net_pnl_dollar"] == pytest.approx(186.25)      # after fees, as its line "Net P&L" says


def test_a_draft_and_compass_count_the_same_trades_of_a_day_and_of_a_week(conn):  # noqa: F811
    aid = add_account(conn, UID)
    for day, stored in (("2026-10-12", "2026-10-12T00:00:00+00:00"), ("2026-10-13", "2026-10-13T19:59:00+00:00"),
                        ("2026-10-14", "2026-10-15T00:30:00+00:00"), ("2026-10-16", "2026-10-16"), ("2026-10-17", "2026-10-17T15:00:00Z")):
        add_trade(conn, UID, day=day, exit_iso=stored, account=aid)
    for stored, stamp in (("2026-10-12T14:00:00Z", True), ("2026-10-15T00:30:00Z", False), ("2026-10-15T00:00:00Z", False),
                          ("2026-10-16T20:00:00Z", True), ("2026-10-18T16:00:00Z", True)):
        add_opt(conn, UID, closed_at=stored, stamp=stamp, account=aid)
    seen = 0
    for i in range(9):
        day = (date(2026, 10, 11) + timedelta(days=i)).isoformat()
        theirs = {r["id"] for r in cda.closed_in_range(conn, UID, aid, *cda._et_bounds(day, 1))}
        assert theirs == {r["id"] for r in review_drafts._fetch_day_trades(conn, UID, aid, day)}, day
        seen += len(theirs)
    assert seen == 10
    week = {r["id"] for r in cda.closed_in_range(conn, UID, aid, *cda._et_bounds("2026-10-12", 5))}
    assert week == {r["id"] for r in review_drafts._fetch_days_trades(conn, UID, aid, "2026-10-12", "2026-10-16")} and len(week) == 8


def test_a_revenge_trade_is_looked_for_among_share_trades_as_the_calendar_does():
    def closed(i):                      # bought again three minutes after the loss before it
        return {"id": f"t{i}", "tradeRef": f"id:t{i}", "symbol": "NVDA", "side": "Long", "shares": 10.0, "entryPrice": 100.0, "exitPrice": 90.0,
                "entryDate": f"2026-10-20T15:{5 * i:02d}:00Z", "exitDate": f"2026-10-20T15:{5 * i + 2:02d}:00Z", "originalStop": 95.0,
                "setup": None, "source": None, "pnlDollarGross": -100.0, "fees": 0.0, "pnlDollarNet": -100.0, "rMultiple": -1.0,
                "result": "Loss", "hourEt": 11, "tradingDayEt": "2026-10-20", "contextAtEntry": None, "status": None, "checks": None,
                "entryContext": None, "plan": None}
    trades = [closed(i) for i in range(4)]
    options = [{**t, "id": None, "strategyId": t["id"], "strategy": "Long call", "shares": None, "entryPrice": None, "exitPrice": None,
                "originalStop": None} for t in trades]

    def kinds(ts):
        return {f["kind"]: [t["strategyId"] for t in f["trades"]] for f in leak_finder.find_leaks(ts, baseline=leak_finder.baseline_stats(ts))}

    assert kinds(trades)["revenge_reentry"] == [None, None, None]
    assert "revenge_reentry" not in kinds(options)


# -- Your trading year, the what-if simulator, the voice, the notebook's own widgets ----------------------------------------------

def test_your_trading_year_opens_for_a_member_who_trades_options_alone(conn, monkeypatch):  # noqa: F811
    monkeypatch.setattr(wrapped, "et_today", lambda: "2026-12-30")
    aid = add_account(conn, UID)
    assert wrapped.year_wrapped(conn, UID, 2026, None)["available"] is False
    add_opt(conn, UID, closed_at="2026-10-07T18:00:00Z", setup="Flag", account=aid)
    add_opt(conn, UID, closed_at="2025-03-04T18:00:00Z", account=aid)
    got = wrapped.year_wrapped(conn, UID, 2026, None)
    assert (got["available"], got["tradeCount"]) == (True, 1) and [s["setup"] for s in got["bestSetups"]] == ["Flag"]
    assert sorted(wrapped.years_with_trades(conn, UID, None)) == [2025, 2026]
    add_trade(conn, UID, day="2026-10-08", account=aid)
    assert wrapped.year_wrapped(conn, UID, 2026, aid)["tradeCount"] == 2


def test_the_what_if_simulator_leaves_a_trade_of_unknown_risk_out_of_both_totals(conn):  # noqa: F811
    from api.services import scenario_simulator
    aid = add_account(conn, UID, size=10_000)
    today = _now()[:10]
    add_trade(conn, UID, day=today, exit_iso=_now(60), pnl=200.0, r=2.0, setup="Flag", account=aid)
    add_opt(conn, UID, closed_at=_now(50), pnl=-100.0, r=-1.0, account=aid)
    add_opt(conn, UID, closed_at=_now(40), pnl=50.0, r=None, account=aid)

    def ask(rule, amount):
        return scenario_simulator.simulate(user_id=UID, rule=rule, rule_value=amount, account_id=aid)

    flat = ask("flat_dollar", 300)
    assert (flat["trade_count"], flat["trades_left_out"]) == (2, 1)
    assert (flat["actual_pnl"], flat["scenario_pnl"]) == (pytest.approx(100.0), pytest.approx(300.0))
    assert flat["left_out_note"] == "1 trade is in neither total: what it risked is not known."
    assert ask("flat_pct", 1)["scenario_pnl"] == pytest.approx(100.0)          # 1% of 10,000 is 100 a trade, for +2R and -1R
    twice = ask("multiplier", 2)
    assert (twice["trade_count"], twice["trades_left_out"], twice["left_out_note"]) == (3, 0, None)
    assert (twice["actual_pnl"], twice["scenario_pnl"]) == (pytest.approx(150.0), pytest.approx(300.0))


def test_the_voice_answers_count_what_the_calendar_counts(conn):  # noqa: F811
    from api.services import voice_self_qa
    aid = add_account(conn, UID)
    add_trade(conn, UID, day=_now()[:10], exit_iso=_now(60), pnl=200.0, fees=4.0, symbol="NVDA", setup="Flag", account=aid)
    paid(conn, add_opt(conn, UID, closed_at=_now(50), pnl=-50.0, underlying="SPY", setup="Flag", account=aid), pct=-0.5)
    said = voice_self_qa.get_my_pnl(user_id=UID, period="week")
    assert (said["trade_count"], said["pnl_dollar"], said["pnl_pct"]) == (2, pytest.approx(146.0), None)
    assert said["narration"] == "For week: 2 trades; 146 dollars after fees; 50 percent win rate. Best was NVDA. Worst was SPY."
    assert voice_self_qa.get_my_setup_performance(user_id=UID, setup="Flag")["narration"] == "Flag: 2 trades; 50 percent win rate; 73 dollars a trade."
    found = voice_self_qa.find_my_trades(user_id=UID, symbol="spy")
    assert found["count"] == 1 and "SPY option trade closed, -50.0 percent" in found["narration"]


def test_a_notebook_figure_says_where_all_its_trades_came_from(conn):  # noqa: F811
    aid = add_account(conn, UID)
    add_opt(conn, UID, closed_at="2026-10-07T18:00:00Z", source="broker", account=aid)
    assert notebook_widgets._closed_sources(UID, "2026-10-01", "2026-10-31") == ["broker"]
    add_trade(conn, UID, day="2026-10-08", source=None, account=aid)
    assert sorted(notebook_widgets._closed_sources(UID, "2026-10-01", "2026-10-31"), key=str) == [None, "broker"]


def test_a_members_own_values_hold_the_tickers_and_setups_of_their_option_trades(conn, monkeypatch):  # noqa: F811
    from api.routers import notebook_widget_definitions as router
    add_trade(conn, UID, day="2026-10-06", symbol="NVDA", setup="Flag")
    add_opt(conn, UID, underlying="SPY", setup="Earnings play")
    assert {"NVDA", "SPY"} <= set(router._member_values(UID, "symbol"))
    assert {"Flag", "Earnings play"} <= set(router._member_values(UID, "setup"))


def test_the_rule_names_a_kind_as_the_screens_do():
    assert option_trades.kind({"strategy_type": "vertical_credit_put"}) == "Put credit spread"
    assert option_trades.kind({"strategy_type": None}) == "Option trade"
