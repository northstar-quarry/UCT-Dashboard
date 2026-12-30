"""Every page that counts "your closed trades" counts shares and options, and the same ones (2026-12-30).

`tests/test_closed_trades_count_options.py` holds the widget engine to it. This file holds the readers beside it: Insights, My metrics,
the calendar, the accounts, the playbook, Compass, the review drafts, Your trading year, the what-if simulator, the voice answers, the
notebook's own widgets, and the warnings about a losing streak and about trading too fast.

Seeded through `tests.test_widget_sources` (a temp sqlite file; nothing here reaches `C:\\data`)."""
from __future__ import annotations

import json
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

def _days_after_the_first(curve):
    """What an equity curve gains after its first point (the first point holds the balance the account began with)."""
    return curve[-1]["equity"] - curve[0]["equity"]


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
        "insights, the curve": (insights["risk"]["tradeCount"], insights["performance"]["byDay"][0]["pnl"] + _days_after_the_first(insights["equity"]["curve"])),
        "insights, the edge score": ((insights["edgeScore"]["components"] or {"tradeCount": insights["tradeCount"]})["tradeCount"], mine["net"]),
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


def test_the_rest_of_insights_and_my_metrics_counts_both_kinds_too(conn, book, monkeypatch):  # noqa: F811
    """Each of these could go back to share trades alone and every other test here stayed green."""
    from api.services.journal_two import analytics as insights
    from tests.test_widget_sources import add_checkin
    said = insights.get_analytics(UID, account_id=book["one"], spec=OCTOBER, conn=conn)
    assert (said["edgeScore"]["components"] or {}).get("tradeCount") == said["risk"]["tradeCount"] == said["tradeCount"] == 4
    # a day the member rated: its share trade and its option trade
    add_trade(conn, UID, day="2026-10-07", pnl=-20.0, account=book["one"])
    add_checkin(conn, UID, add_note(conn, UID, updated_at="2026-10-07T12:00:00+00:00"), day="2026-10-07", mood=5)
    rated = insights.get_analytics(UID, account_id=book["one"], spec=OCTOBER, conn=conn)["psychology"]["checkIns"]
    assert rated["joinedTrades"] == 2 and [(m["tradeCount"], m["avgPnl"]) for m in rated["mood"] if m["level"] == 5] == [(2, 17.5)]
    # a broker's account: the curve ends at what the broker says it is worth, and that holds the options' results
    conn.execute("UPDATE j2_accounts SET balance_source = 'broker', broker_total_equity = 50000 WHERE id = ?", (book["one"],))
    conn.commit()
    assert insights.get_analytics(UID, account_id=book["one"], conn=conn)["equity"]["curve"][-1]["equity"] == 50000.0
    # "this month against the last one"
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 10, 24, 11, 30, tzinfo=tz)
    monkeypatch.setattr(metrics_registry, "datetime", Clock)
    months = metrics_registry.compute_metrics(UID, ["period_compare"], account_id=book["two"], conn=conn)["metrics"]["period_compare"]
    assert (months["thisMonth"]["trades"], months["thisMonth"]["netPnl"]) == (3, 17.5)


def test_the_sixty_newest_trades_are_the_newest_of_both_kinds(conn):  # noqa: F811
    """The header reads the 60 newest alone, for the streak: read from the wrong end it was that of a member's first trades."""
    aid = add_account(conn, UID)
    first = date(2026, 7, 1)
    for n in range(70):
        day = (first + timedelta(days=n)).isoformat()
        won = n >= 67                                     # 67 losses, and then three trades won
        if n % 2:
            add_opt(conn, UID, closed_at=f"{day}T15:00:00Z", pnl=5.0 if won else -5.0, account=aid)
        else:
            add_trade(conn, UID, day=day, pnl=5.0 if won else -5.0, account=aid)
    whole = account_results.closed_results(conn, UID, aid)
    assert account_results.closed_results(conn, UID, aid, newest=60)[-60:] == whole[-60:] and len(whole) == 70
    assert nudges.get_nudges_state(UID, aid, conn=conn, limit=60)["winStreakCount"] == nudges.get_nudges_state(UID, aid, conn=conn)["winStreakCount"] == 3


def test_a_finished_option_trade_without_a_date_is_counted_nowhere(conn, book, monkeypatch):  # noqa: F811
    """A broker can send a sale without any date. No page can put it on a day, so no result holds it, and a bare count may not either."""
    from api.services.journal_two import books_audit
    from api.services.journal_two.widget_engine import run as wrun
    def told():
        return _october(conn, None), playbook_stats.untagged_count(UID, conn=conn), books_audit.run_books_audit(UID, conn=conn)["checks"]
    before = told()
    sid = add_opt(conn, UID, pnl=498.0, account=book["one"], stamp=False)
    conn.execute("UPDATE j2_option_strategies SET closed_at = NULL, trading_day_et = NULL WHERE id = ?", (sid,))
    conn.commit()
    assert told() == before
    alone = "u-undated"
    add_user(conn, alone)
    conn.execute("UPDATE j2_option_strategies SET user_id = ? WHERE id = ?", (alone, sid))
    conn.commit()
    monkeypatch.setattr(wrun, "SAMPLE_BELOW", 1)
    assert wrun.wants_sample(conn, alone) is True     # nothing of theirs can be shown yet: the example numbers stay


# -- the playbook --------------------------------------------------------------------------------------------------------------

def test_one_accounts_cards_and_years_hold_nothing_of_another_account(conn):  # noqa: F811
    one, two = add_account(conn, UID, name="One"), add_account(conn, UID, name="Two")
    add_trade(conn, UID, day="2026-10-06", setup="Flag", account=one)
    add_opt(conn, UID, closed_at="2026-10-07T18:00:00Z", setup="Flag", account=two)
    add_opt(conn, UID, closed_at="2024-03-07T18:00:00Z", setup="Flag", account=two)
    assert [c["tradeCount"] for a in (one, two, None) for c in playbook_stats.get_playbook_stats(UID, account_id=a, conn=conn)] == [1, 2, 3]
    assert [wrapped.years_with_trades(conn, UID, a) for a in (one, two, None)] == [[2026], [2026, 2024], [2026, 2024]]
    assert [wrapped.year_wrapped(conn, UID, 2024, a)["tradeCount"] for a in (one, two, None)] == [0, 1, 1]


def test_a_setups_card_counts_the_options_traded_on_it(conn, book):  # noqa: F811
    cards = {c["setup"]: c for c in playbook_stats.get_playbook_stats(UID, conn=conn, with_trades=True)}
    flag, base = cards["Flag"], cards["Base"]
    assert (flag["tradeCount"], flag["totalPnlDollar"], flag["winRate"]) == (3, pytest.approx(179.0), 1.0)
    assert (base["tradeCount"], base["totalPnlDollar"], base["winRate"]) == (2, pytest.approx(-52.5), 0.0)
    # what an option trade cannot have is asked of the share trades alone
    assert flag["exitEffCoverage"]["eligible"] == flag["adherenceCoverage"]["eligible"] == 2
    assert [t["pnlDollar"] for t in flag["trades"]] == [99.0, 55.0, 25.0]     # in the order they were closed
    option = flag["trades"][1]
    assert (option["id"], option["tradeRef"], option["strategy"]) == (f"opt:{option['strategyId']}", f"id:{option['strategyId']}", "Long call")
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
    share = next(t for c in cards for t in c["trades"] if "strategyId" not in t and c["setup"] == "Flag")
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
    assert (total["avg_r"], total["r_count"]) == (-0.6, 1) and "net_pnl_pct" not in total      # returns of single trades have no sum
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
        return [{"day": "2026-10-21", "result": {"w": "Win", "l": "Loss", "b": "BE"}[c.lower()], "timed": c.isupper(), "net": 1.0,
                 "option": False, "source": None, "account": "a", "symbol": "NVDA", "closed_at": "2026-10-21"} for c in said]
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
    assert (option["id"], option["tradeRef"], option["strategy"]) == (f"opt:{option['strategyId']}", f"id:{option['strategyId']}", "Long call")
    assert all(option[k] is None for k in ("shares", "entryPrice", "exitPrice", "originalStop", "status", "checks", "entryContext", "plan"))
    draft = review_drafts.build_monthly_draft(conn, UID, book["one"], "2026-10")
    assert draft["tradeCount"] == draft["baseline"]["n"] == 4
    assert draft["gradingCap"] == {"limit": review_drafts.MAX_GRADED_TRADES, "graded": 2, "ungraded": 0} and draft["optionTrades"] == 2
    assert (draft["bestTrade"]["strategyId"], draft["bestTrade"]["strategy"]) == (option["strategyId"], "Long call")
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
    # and of a week, whose weekend is in it: a broker dates an expiry on the Saturday, and that trade was in no week at all
    def week_of(monday):
        theirs = cda.assemble_week(user_id=UID, account_id=aid, week_start=monday, conn=conn)
        mine = review_drafts.build_weekly_draft(conn, UID, aid, monday)
        assert theirs["week"]["aggregates"]["trade_count"] == mine["tradeCount"] == mine["aggregates"]["trade_count"]
        assert theirs["week"]["aggregates"]["net_pnl_dollar"] == mine["aggregates"]["net_pnl_dollar"]
        return mine["tradeCount"], theirs["week"]["range"], theirs["week"]["vs_last_week"]
    count, said, _ = week_of("2026-10-12")
    assert (count, said) == (10, "2026-10-12 to 2026-10-16")
    count, _, before = week_of("2026-10-19")
    assert (count, before["prior_trade_count"]) == (0, 10)


def test_a_self_written_review_is_no_plan_of_the_trades_it_shows(conn, book):  # noqa: F811
    """Its best and its worst trade stand in it as charts. The note's own text ("Daily stop: 500") was read as their plan."""
    from api.services.journal_two import note_trade_links
    add_trade(conn, UID, day="2026-10-07", pnl=-300.0, r=-2.0, account=book["one"], source="broker", external_id="x-1")
    conn.execute("UPDATE j2_option_strategies SET r_multiple = 9.0, source = 'broker', external_id = 'o-1' WHERE pnl_dollar = 55.0")
    conn.commit()
    days = ("2026-10-01", "2026-10-31")

    def graded():
        return [(t["id"], t["status"], t["plan"]) for t in review_drafts._enrich_trades(
            conn, UID, review_drafts._fetch_days_trades(conn, UID, book["one"], *days))]

    before = graded()
    draft = review_drafts.build_monthly_draft(conn, UID, book["one"], "2026-10")
    best, worst = draft["bestTrade"], draft["worstTrade"]
    assert (best["tradeRef"], worst["tradeRef"]) == ("ext:o-1", "ext:x-1")       # they find their trades after a new import, too
    note = add_note(conn, UID, updated_at="2026-10-31T20:00:00+00:00")
    for i, (t, kind) in enumerate(((best, "option_strategy"), (worst, "equity_trade"))):
        conn.execute("INSERT INTO j2_note_embeds (note_id, user_id, position, widget_id, trade_ref, trade_ref_type) VALUES (?, ?, ?, 'chart', ?, ?)",
                     (note, UID, i, t["tradeRef"], kind))
        conn.commit()
        found = note_trade_links.resolve_trade_ref(conn, UID, t["tradeRef"], kind)
        assert (found["kind"], found["id"]) == (kind, t["strategyId"] or t["id"])
        assert note_trade_links.notes_linked_to_trade(conn, UID, found["id"], kind) == []
    assert graded() == before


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


# -- what an independent review found (2026-12-30) ---------------------------------------------------------------------------------------

def test_what_a_broker_closes_with_one_order_is_one_closing(conn):  # noqa: F811
    """It sends each contract as a trade: an iron condor is four. "You've closed 4 trades in the last hour", after the only one of the day."""
    aid = add_account(conn, UID)
    asked = {"user_id": UID, "account_id": aid}
    at = _now(20)
    for pnl in (-80.0, 30.0, -70.0, 40.0):                                         # -80 together: one loss
        add_opt(conn, UID, closed_at=at, pnl=pnl, source="broker", account=aid)
    assert interventions._check_rapid_fire(conn, **asked) is None
    rows = account_results.closed_results(conn, UID, aid)[::-1]
    assert (len(rows), len(account_results.closings(rows))) == (4, 1)
    assert (account_results.losses_in_a_row(rows), account_results.wins_in_a_row(rows)) == (1, 0)
    # another symbol, another minute, another account, and one that was written by hand are closings of their own
    second = add_account(conn, UID, name="Second")
    add_opt(conn, UID, closed_at=at, pnl=10.0, source="broker", underlying="QQQ", account=aid)
    add_opt(conn, UID, closed_at=_now(35), pnl=10.0, source="broker", account=aid)
    add_opt(conn, UID, closed_at=at, pnl=10.0, account=aid)
    add_opt(conn, UID, closed_at=at, pnl=10.0, source="broker", account=second)
    assert "closed 4 trades in the last hour" in interventions._check_rapid_fire(conn, **asked)["message"]
    assert account_results.closed_in_the_last_hour(conn, UID, [aid, second]) == 5


def test_today_in_the_chat_holds_no_trade_of_yesterday(conn, monkeypatch):  # noqa: F811
    monkeypatch.setattr(coach_chat_tools, "et_today", lambda: "2026-10-21")
    aid = add_account(conn, UID)
    for day, stored in (("2026-10-20", "2026-10-20"), ("2026-10-20", "2026-10-21T01:00:00Z"), ("2026-10-21", "2026-10-21"),
                        ("2026-10-21", "2026-10-21T14:00:00Z"), ("2026-01-01", "2026-01-01")):
        add_trade(conn, UID, day=day, exit_iso=stored, account=aid)
    add_opt(conn, UID, closed_at="2026-10-21T18:00:00Z", account=aid)

    def count(period):
        return coach_chat_tools._exec_get_aggregates(user_id=UID, account_id=aid, args={"period": period}, conn=conn)["aggregates"]["trade_count"]
    assert [count(p) for p in ("today", "week", "ytd")] == [3, 5, 6]
    listed = coach_chat_tools._exec_list_recent_trades(user_id=UID, account_id=aid, args={"days": 0}, conn=conn)
    assert listed["count"] == 3


def test_a_setup_without_an_r_is_judged_by_its_dollars_and_never_by_a_zero(conn, monkeypatch):  # noqa: F811
    from api.services import personal_edge
    aid = add_account(conn, UID)
    add_trade(conn, UID, day="2026-10-06", pnl=-100.0, r=-1.0, setup="Base", account=aid)
    add_trade(conn, UID, day="2026-10-06", pnl=100.0, r=1.0, setup="Flag", account=aid)
    for pnl in (300.0, 200.0):
        add_opt(conn, UID, closed_at="2026-10-07T18:00:00Z", pnl=pnl, setup="Flag", source="broker", account=aid)
        add_opt(conn, UID, closed_at="2026-10-07T18:00:00Z", pnl=-pnl, setup="Hedge", source="broker", account=aid)
    trades = cda._trades_in_range(conn, UID, aid, *cda._et_bounds("2026-10-01", 31))
    by_setup = cda._setup_performance(trades)
    assert [(s["setup"], s["total_r"], s["r_count"], s["net_pnl_dollar"]) for s in by_setup] == [
        ("Flag", 1.0, 1, 600.0), ("Base", -1.0, 1, -100.0), ("Hedge", None, 0, -500.0)]
    assert [coach_prompts.average_r(s) for s in by_setup] == ["+1.00 (over the 1 of 3 trades that have an R)", "-1.00", "—"]
    assert setup_stats.get_setup_stats(UID, aid, "Hedge", conn=conn)["totalR"] is None
    monkeypatch.setattr(personal_edge, "normalize_setup", lambda s: s)
    rows = [{"setup": "Flag", "trade_count": 40, "r_count": 2, "avg_r": 1.5, "total_r": 3.0, "win_rate": 0.5},
            {"setup": "Hedge", "trade_count": 40, "r_count": 0, "avg_r": None, "total_r": None, "win_rate": 0.5}]
    edge = personal_edge.edge_for_setups(UID, setup_perf_fn=lambda *_: rows)
    assert {k: (e["verdict"], e["muted"], e["r_n"]) for k, e in edge.items()} == {"Flag": ("thin", False, 2), "Hedge": ("unknown", False, 0)}
    assert edge["Flag"]["note"] == "small sample (2 of 40 trades have an R, avg +1.50R) — not conclusive"
    assert edge["Hedge"]["note"] == "none of your 40 trades here has an R — using the firm's win-rate"


def test_compass_knows_the_option_trades_that_are_open(conn):  # noqa: F811
    from api.services import voice_session_context
    aid = add_account(conn, UID)
    spread = add_opt(conn, UID, status="open", entry="2026-10-20T14:00:00Z", strategy_type="vertical_debit_call", legs=("2026-11-20", "2026-11-20"), account=aid)
    conn.execute("UPDATE j2_option_legs SET qty = 2 WHERE strategy_id = ?", (spread,))
    paid(conn, add_opt(conn, UID, status="open", underlying="QQQ", entry="2026-10-21T14:00:00Z", strategy_type="vertical_credit_put", account=aid), net_entry=-85.0)
    add_opt(conn, UID, closed_at="2026-10-21T18:00:00Z", account=aid)
    held = cda._open_positions(conn, UID, aid)
    assert [(h["symbol"], h["option"], h["contracts"], h["expires"]) for h in held] == [
        ("SPY", "Call debit spread", 2, "2026-11-20"), ("QQQ", "Put credit spread", None, None)]
    assert held[0]["paid_dollar"] == 100.0 and held[1]["received_dollar"] == 85.0 and "paid_dollar" not in held[1]
    assert all(h[k] is None for h in held for k in ("shares", "entry_price", "stop_price", "unrealized_r"))
    recap = coach_prompts.assemble_eod_user_message(data=cda.assemble_day(user_id=UID, account_id=aid, day_iso="2026-10-21", conn=conn))
    assert "- SPY option trade, call debit spread, 2 contracts, expires 2026-11-20, day " in recap and "- QQQ option trade, put credit spread, day " in recap
    said = voice_session_context._fmt_positions(held)
    assert "SPY" in said and "call debit spread" in said.lower() and "None" not in said


def test_what_compass_wrote_before_says_that_it_counted_share_trades_alone(conn):  # noqa: F811
    aid = add_account(conn, UID)
    for i, (kind, created, meta) in enumerate((("weekly_review", "2026-12-20T20:00:00+00:00", {"week_start": "2026-12-14"}),
                                                ("weekly_review", "2027-01-03T20:00:00+00:00", {"week_start": "2026-12-28"}),
                                                ("eod_recap", "2026-12-29T21:30:00+00:00", {"day": "2026-12-29"}))):
        conn.execute("INSERT INTO j2_coach_outputs (id, user_id, account_id, output_type, body, summary, metadata, created_at)"
                     " VALUES (?, ?, ?, ?, 'b', 'You made $500.', ?, ?)", (f"o{i}", UID, aid, kind, json.dumps(meta), created))
    conn.commit()

    def told():
        weeks = [w["shares_only"] for w in cda._recent_coach_memory(conn, UID, aid, 4)]
        day = cda._recent_eod_summaries(conn, UID, aid, before_day="2026-12-30", limit=2)[0]["shares_only"]
        chat = [r.get("counted") for r in coach_chat_tools._exec_get_recent_recaps(user_id=UID, account_id=aid, args={}, conn=conn)["recaps"]]
        return weeks, day, chat
    assert told() == ([False, False], False, [None, None, None])                 # no option trades: the same figures then and now
    add_opt(conn, UID, closed_at="2026-12-15T18:00:00Z", account=aid)
    assert told() == ([False, True], True, [None, "share trades only", "share trades only"])
    assert "figures leave out the option trades" in coach_prompts._shares_only({"shares_only": True}) and coach_prompts._shares_only({}) == ""


def test_a_review_of_before_is_not_quoted_beside_figures_it_did_not_have(conn, monkeypatch):  # noqa: F811
    aid = add_account(conn, UID)
    add_trade(conn, UID, day="2026-10-13", account=aid)
    add_trade(conn, UID, day="2026-10-14", exit_iso="2026-10-14T00:00:00+00:00", account=aid)

    def quote(created):
        rows = review_drafts._fetch_days_trades(conn, UID, aid, "2026-10-12", "2026-10-18")
        return review_drafts._same_period_or_omit(conn, UID, aid, "weekly", rows, {"createdAt": created}, week_start="2026-10-12", day_iso=None)
    old, new = "2026-12-20T20:00:00+00:00", "2027-01-03T20:00:00+00:00"
    assert quote(old)[1] is None                                                    # the same two trades: it is quoted
    add_opt(conn, UID, closed_at="2026-10-15T18:00:00Z", account=aid)
    assert quote(old)[1]["sentence"] == ("Compass counted share trades alone when it reviewed this week. This note counts 1 option trade as well, "
                                         "so the Compass review is not quoted here.")
    add_trade(conn, UID, day="2026-10-12", exit_iso="2026-10-12T00:00:00+00:00", account=aid)      # Sunday evening by its clock time
    said = quote(old)[1]["sentence"]
    assert "Eastern time, and counted share trades alone. This note covers" in said and "2 trades are in one and not the other" in said
    assert quote(new)[1] is None


def test_the_voice_tells_the_last_trade_of_a_stock_whatever_it_was(conn):  # noqa: F811
    from api.services import voice_briefings
    from api.services.journal_two.accounts import get_or_migrate_default_account
    aid = get_or_migrate_default_account(UID)["id"]
    add_trade(conn, UID, day="2026-10-06", symbol="SPY", pnl=100.0, account=aid)
    paid(conn, add_opt(conn, UID, closed_at="2026-10-07T18:00:00Z", pnl=-60.0, strategy_type="iron_condor", setup="Range", account=aid), pct=-0.6)
    assert voice_briefings.post_trade_review(symbol="spy", user_id=UID)["narration"] == (
        "Your most recent SPY trade was an option trade: iron condor. Setup Range, status closed. Result was -60 dollars after fees, -60.0 percent.")
    add_trade(conn, UID, day="2026-10-08", symbol="SPY", pnl=100.0, account=aid)
    assert "option" not in voice_briefings.post_trade_review(symbol="SPY", user_id=UID)["narration"]


def test_no_trade_known_by_its_day_alone_is_the_one_before_another_of_that_day():
    def trade(day, hour, result="Win", **more):
        return {"id": f"{day}{hour}{result}", "tradingDayEt": day, "hourEt": hour, "result": result, **more}
    monday, noon, late = trade("2026-10-19", 15, "Loss"), trade("2026-10-20", None, "Loss"), trade("2026-10-20", 15)
    assert leak_finder._trade_before([monday, noon, late], 2) is monday            # the loss of an unknown hour may have come after
    assert leak_finder._trade_before([monday, noon, late], 1) is monday
    assert leak_finder._trade_before([monday, noon], 0) is None
    assert leak_finder._trade_before([noon, trade("2026-10-21", 10)], 1) is noon


def test_results_by_size_say_how_many_trades_have_no_share_size(conn, book):  # noqa: F811
    def card(**kw):
        return metrics_registry.compute_metrics(UID, ["size_buckets"], conn=conn, **kw)["metrics"]["size_buckets"]
    assert (card()["trades"], card()["optionTrades"]) == (3, 5)
    assert card(account_id=book["two"])["optionTrades"] == 2
