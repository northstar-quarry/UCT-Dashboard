"""Every page that counts "your closed trades" counts shares and options, and the same ones (2026-12-30).

`tests/test_closed_trades_count_options.py` holds the widget engine to it. This file holds the readers beside it: Insights, My metrics,
the calendar, the accounts, the playbook, Compass, the review drafts, Your trading year, the what-if simulator, the voice answers, the
notebook's own widgets, and the warnings about a losing streak and about trading too fast.

Seeded through `tests.test_widget_sources` (a temp sqlite file; nothing here reaches `C:\\data`)."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from api.services.journal_two import (
    account_results, accounts, analytics, calendar, coach_chat_tools, coach_prompts, coach_scope, discipline, interventions, leak_finder,
    metrics_registry, notebook_widgets, nudges, option_trades, playbook_patterns, playbook_stats, review_drafts, setup_stats, wrapped,
)
from api.services.journal_two import coach_data_assembler as cda
from api.services.journal_two.filters import FilterSpec
from tests.test_closed_trades_count_options import book, paid, raw, value  # noqa: F401 -- `book` is a fixture used by name
from tests.test_widget_options_source import add_opt
from tests.test_widget_sources import UID, add_account, add_note, add_position, add_trade, add_user, conn  # noqa: F401 -- `conn` is a fixture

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
        return [{"day": "2026-10-21", "result": {"w": "Win", "l": "Loss", "b": "BE"}[c.lower()], "timed": c.isupper(), "net": 1.0, "paid": None, "near": None,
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


def test_the_what_if_simulator_takes_a_percent_of_the_account_the_trade_was_made_in(conn):  # noqa: F811
    """A member with two coached accounts asks about both. Their size together was read as 0, and one percent of it made nothing of every trade."""
    from api.services import scenario_simulator
    small, large, off = (add_account(conn, UID, name=f"of {size}", size=size) for size in (10_000, 50_000, 0))
    for account, r in ((small, 2.0), (large, -1.0), (off, 3.0)):
        add_trade(conn, UID, day=_now()[:10], exit_iso=_now(60), pnl=100.0 * r, r=r, setup="Flag", account=account)
    for whose in ({}, {"account_id": "_all_"}):
        said = scenario_simulator.simulate(user_id=UID, rule="flat_pct", rule_value=1, **whose)
        assert (said["trade_count"], said["trades_left_out"], said["account_size"]) == (2, 1, None)      # one account has its size switched off
        assert (said["actual_pnl"], said["scenario_pnl"]) == (pytest.approx(100.0), pytest.approx(2 * 100.0 - 500.0))
        assert scenario_simulator.simulate(user_id=UID, rule="flat_dollar", rule_value=100, **whose)["scenario_pnl"] == pytest.approx(400.0)
    alone = scenario_simulator.simulate(user_id=UID, rule="flat_pct", rule_value=1, account_id=off)
    assert alone == {"error": "the account size is 0, so a percent of it is no amount"}


@pytest.mark.parametrize("near", ("{", "", "null", "[1]", '{"a": null}'))
def test_a_breakeven_range_that_cannot_be_read_is_none(conn, near):  # noqa: F811
    from api.services import scenario_simulator
    from api.services.journal_two import accounts, overview
    aid = add_account(conn, UID)
    other = add_account(conn, UID, name="Other")
    add_opt(conn, UID, closed_at=_now(60), pnl=50.0, r=1.0, account=aid)
    conn.execute("UPDATE j2_accounts SET breakeven_range = ? WHERE id = ?", (near, aid))
    conn.commit()
    assert overview.get_overview(user_id=UID, account_id=aid, conn=conn) and accounts.comparison(UID)
    said = scenario_simulator.simulate(user_id=UID, rule="flat_dollar", rule_value=100)
    assert (said["trade_count"], said["scenario_pnl"], said["account_size"]) == (1, pytest.approx(100.0), None) and other


@pytest.mark.parametrize("closed, held", (("2026-10-07T14:30:00+00:00", 5), ("2026-10-07T14:30", 5), ("2026-10-07", 4), ("soon", None)))
def test_insights_answers_although_a_time_was_written_without_its_zone(conn, closed, held):  # noqa: F811
    from api.services.journal_two import analytics
    aid = add_account(conn, UID)
    paid(conn, add_opt(conn, UID, closed_at="2026-10-07T14:30:00+00:00", pnl=50.0, r=1.0, account=aid), pct=0.5)
    conn.execute("UPDATE j2_option_strategies SET entry_date = '2026-10-02T14:00:00+00:00', closed_at = ?", (closed,))
    conn.commit()
    said = analytics.get_analytics(UID, account_id=aid)["options"]
    assert [x["daysHeld"] for x in said["dteScatter"]] == ([] if held is None else [held]) and said["headline"]["count"] == 1


@pytest.mark.parametrize("stamped, closed", (
    ("someday", "2026-10-07T14:30:00+00:00"), ("2026-10-07 14:30:00", "2026-10-07T14:30:00+00:00"), (None, "2026-10-07 14:30:00")))
def test_a_day_stored_in_another_form_takes_no_page_down(conn, stamped, closed):  # noqa: F811
    from api.services.journal_two import analytics, coach_chat_tools
    aid = add_account(conn, UID)
    add_opt(conn, UID, closed_at="2026-10-07T14:30:00+00:00", pnl=50.0, r=1.0, account=aid)
    conn.execute("UPDATE j2_option_strategies SET trading_day_et = ?, closed_at = ?, entry_date = '2026-10-02 14:00:00'", (stamped, closed))
    conn.commit()
    assert [t["trading_day_et"] for t in option_trades.closed(conn, UID)] == ["2026-10-07"]
    assert analytics.get_analytics(UID, account_id=aid)["options"]["headline"]["count"] == 1
    assert wrapped.years_with_trades(conn, UID, aid) == [2026]
    days = coach_chat_tools.TOOLS["analyze_day_of_week"]["executor"](user_id=UID, account_id=aid, args={"days": 3650}, conn=conn)
    assert "'Fri'" in str(days) and "error" not in days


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


def test_of_a_broker_that_sends_the_day_alone_every_option_trade_is_a_closing(conn):  # noqa: F811
    """Nothing says that two of them were closed with one order. A winner and a loser of one day were one win: "5 wins in a row. Keep your
    size where it is.", over five days with a loss each."""
    mixed, won, lost = (add_account(conn, UID, name=n) for n in ("Mixed", "Won", "Lost"))
    for day in ("2026-10-15", "2026-10-16", "2026-10-19", "2026-10-20", "2026-10-21"):
        for pnl in (300.0, -100.0):
            add_opt(conn, UID, entry=f"{day}T00:00:00Z", closed_at=f"{day}T00:00:00Z", pnl=pnl, source="broker", account=mixed)
    for n in range(5):
        add_opt(conn, UID, entry="2026-10-21T00:00:00Z", closed_at="2026-10-21T00:00:00Z", pnl=50.0 + n, source="broker", account=won)
        add_opt(conn, UID, entry="2026-10-21T00:00:00Z", closed_at="2026-10-21T00:00:00Z", pnl=-50.0 - n, source="broker", account=lost)

    def in_a_row(account):
        rows = account_results.closed_results(conn, UID, account)[::-1]
        return account_results.wins_in_a_row(rows), account_results.losses_in_a_row(rows)
    assert (in_a_row(mixed), in_a_row(won), in_a_row(lost)) == ((0, 0), (5, 0), (0, 5))


def test_legs_closed_together_are_graded_as_one_trade_is(conn):  # noqa: F811
    """By the member's breakeven range, of what was paid for all of them, and a cent of nothing is neither a win nor a loss."""
    def in_a_row(nets, near=None, net_entry=100.0):
        aid = add_account(conn, UID, name=f"{nets} {near}")
        if near:
            conn.execute("UPDATE j2_accounts SET breakeven_range = ? WHERE id = ?", (json.dumps({"enabled": True, **near}), aid))
        for net in nets:
            sid = add_opt(conn, UID, closed_at="2026-10-20T18:00:00Z", pnl=net, source="broker", account=aid)
            paid(conn, sid, net_entry=net_entry)
        rows = account_results.closed_results(conn, UID, aid)[::-1]
        return account_results.wins_in_a_row(rows), account_results.losses_in_a_row(rows)
    fifty, tenth = {"unit": "$", "value": 50}, {"unit": "%", "value": 10}
    assert in_a_row((40.0, -35.0)) == (1, 0) and in_a_row((-40.0, 35.0)) == (0, 1)
    assert in_a_row((0.1, 0.2, -0.3)) == (0, 0)                                     # 5.5e-17, by the computer
    assert in_a_row((0.1, 0.2, -0.3), {"unit": "$", "value": 0}) == (0, 0)          # and with a range that says nothing about it
    assert in_a_row((40.0, -35.0), fifty) == (0, 0) and in_a_row((30.0, 30.0), fifty) == (1, 0)
    assert in_a_row((40.0, -25.0), tenth) == (0, 0) and in_a_row((40.0, -15.0), tenth) == (1, 0)      # 10% of $200


def _today_at(clock, own):
    """A moment of today in New York: as a broker writes it with its own offset (`own`), or in UTC."""
    at = datetime.fromisoformat(f"{calendar.et_today()}T{clock}:00").replace(tzinfo=ZoneInfo("America/New_York"))
    return at.isoformat() if own else at.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


@pytest.mark.parametrize("closed, losses", [
    ((("12:00", False, -50), ("12:30", False, -50), ("13:00", False, -50), ("15:30", True, 80)), 0),     # by the text the win came first
    ((("10:00", False, 80), ("11:00", True, -50), ("11:30", True, -50), ("12:00", True, -50)), 3),       # and here it came last
])
def test_compass_counts_the_losses_in_a_row_as_the_line_above_the_journal_does(conn, closed, losses):  # noqa: F811
    aid = add_account(conn, UID)
    for clock, own, pnl in closed:
        add_trade(conn, UID, day=calendar.et_today(), exit_iso=_today_at(clock, own), entry_iso="2026-10-01", pnl=float(pnl), account=aid)
    said = interventions._check_loss_streak(conn, user_id=UID, account_id=aid)
    assert account_results.losses_in_a_row(account_results.closed_results(conn, UID, aid)[::-1]) == losses
    assert (said or {}).get("message", "").startswith(f"{losses} consecutive losses today") if losses else said is None


def test_one_sale_of_four_purchases_ends_a_streak_with_its_newest_purchase(conn):  # noqa: F811
    """Three of them at a loss and the last at a gain, all closed in one second: the trade that stands last won."""
    aid, other = add_account(conn, UID), add_account(conn, UID, name="Other")
    for account, last in ((aid, 80.0), (other, -50.0)):
        for day, pnl in (("2026-10-01", -50.0), ("2026-10-02", -50.0), ("2026-10-05", -50.0), ("2026-10-06", last)):
            add_trade(conn, UID, day=calendar.et_today(), exit_iso=_today_at("12:00" if account == aid else "11:00", False),
                      entry_iso=f"{day}T14:00:00Z", pnl=pnl, account=account)
    assert interventions._check_loss_streak(conn, user_id=UID, account_id=aid) is None
    assert interventions._check_loss_streak(conn, user_id=UID, account_id=other)["message"].startswith("4 consecutive losses today")
    # both accounts together: the newest of all is the win
    assert interventions._check_portfolio_loss_streak(conn, user_id=UID, account_id=ALL) is None


def test_the_accounts_page_has_the_profit_factor_of_every_other_page(conn):  # noqa: F811
    """A trade of +$5 before its $30 fee is kept as a win. Its loss was taken off what was won: 1.50 on Accounts and 2.00 on Insights."""
    aid = add_account(conn, UID)
    for pnl, fees in ((100.0, 0.0), (5.0, 30.0), (-50.0, 0.0)):
        add_trade(conn, UID, day="2026-10-20", pnl=pnl, fees=fees, account=aid, setup="Flag")
    [mine] = metrics_registry.compute_metrics(UID, [], kpis=[("pf", "profit_factor")], account_id=aid, conn=conn)["custom"]
    [card] = playbook_stats.get_playbook_stats(UID, account_id=aid, conn=conn)
    assert accounts._account_metrics(UID, aid, 10_000.0, conn)["profitFactor"] == mine["value"] == card["profitFactor"] == 2.0
    assert value(conn, raw(("profit_factor",))) == 2.0


def test_the_newest_loss_of_two_option_trades_is_the_newest_moment(conn):  # noqa: F811
    aid = add_account(conn, UID)
    for at in ("2026-10-20T15:30:00-04:00", "2026-10-20T18:00:00Z"):              # 3:30 PM and 2 PM in New York
        add_opt(conn, UID, closed_at=at, pnl=-50.0, source="broker", account=aid)
    assert account_results.newest_loss_at(conn, UID, aid) == "2026-10-20T15:30:00-04:00"


def test_an_iron_condor_closed_at_a_profit_starts_no_pause(conn):  # noqa: F811
    """A broker sends it as four trades, and two of them lost: "you took a loss in the last 30 minutes", after a win."""
    aid = add_account(conn, UID)
    conn.execute("UPDATE j2_accounts SET cooling_off_minutes_after_loss = 60 WHERE id = ?", (aid,))
    first = _now(60 * 24 * 3)
    add_opt(conn, UID, closed_at=first, pnl=-10.0, source="broker", underlying="QQQ", account=aid)
    today = _now(20)
    for pnl in (80.0, -30.0, 70.0, -40.0):
        add_opt(conn, UID, closed_at=today, pnl=pnl, source="broker", account=aid)
    asked = {"user_id": UID, "account_id": aid}
    assert account_results.newest_loss_at(conn, UID, aid) == first
    assert interventions._check_cooling_off_active(conn, **asked) is None
    week = cda._et_bounds((date.today() - timedelta(days=5)).isoformat(), 8)
    assert cda._discipline_events(conn, UID, aid, *week)["cooling_off_fires"] == 1
    # closed at a loss of all four, it does; and so does a share trade that lost, whatever came of the options beside it
    add_opt(conn, UID, closed_at=today, pnl=-500.0, source="broker", account=aid)
    assert account_results.newest_loss_at(conn, UID, aid) == today
    assert "you took a loss" in interventions._check_cooling_off_active(conn, **asked)["message"]
    assert cda._discipline_events(conn, UID, aid, *week)["cooling_off_fires"] == 2
    second, latest = add_account(conn, UID, name="Second"), _now(5)
    add_opt(conn, UID, closed_at=today, pnl=80.0, source="broker", account=second)
    add_opt(conn, UID, closed_at=today, pnl=-30.0, source="broker", account=second)
    assert account_results.newest_loss_at(conn, UID, second) is None
    add_trade(conn, UID, day=latest[:10], exit_iso=latest, pnl=-5.0, account=second)
    assert account_results.newest_loss_at(conn, UID, second) == latest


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


def _broker_held(c, sid, table="j2_option_strategies", **values):
    """This open trade was held already when the broker was connected: nobody knows since when."""
    values = values or {"external_id": f"bkoptpos:{sid}"}
    c.execute(f"UPDATE {table} SET {', '.join(k + ' = ?' for k in values)} WHERE id = ?", (*values.values(), sid))
    c.commit()


def test_nobody_knows_how_long_an_option_was_held_that_the_broker_only_listed(conn):  # noqa: F811
    """It carries the moment it was first seen in the broker's list. Ended two days later, it was "held 2 days" on every card, in Compass's
    words and in the file of the trade log, and its dot stood among the days held."""
    from api.services.journal_two import trade_log
    from tests.test_closed_trades_count_options import look
    from tests.test_widget_options_source import raw as strategies, scan_eval
    aid = add_account(conn, UID)
    known = add_opt(conn, UID, entry="2026-10-05T14:00:00Z", closed_at="2026-10-09T18:00:00Z", pnl=50.0, r=0.5, legs=("2026-10-25",), account=aid)
    listed = add_opt(conn, UID, entry="2026-10-07T14:00:00Z", closed_at="2026-10-09T18:00:00Z", pnl=70.0, r=0.7, underlying="QQQ", legs=("2026-10-25",),
                     source="broker", account=aid)
    _broker_held(conn, listed)
    # closed at one moment, so the one first seen later stands later, as before
    trades = option_trades.with_options([], option_trades.closed(conn, UID))
    assert [(t["strategy_id"], t["entry_date"], t["hold_days"]) for t in trades] == [(known, "2026-10-05T14:00:00Z", 4), (listed, None, None)]
    scan, told = look(conn, raw(("avg_hold_days", "trades")))
    assert [c.value for c in told.total.cells] == [4.0, 2]
    assert [(r["_tid"], r["hold_days"], r["hold_bucket"], r["hold_minutes"], r["entry_hour_et"]) for r in scan.rows] == [
        (listed, None, None, None, None), (known, 4.0, "2-5 days", 4 * 1440 + 240.0, 10.0)]
    _, by_expiry, _ = scan_eval(conn, strategies())
    assert {r["_tid"]: r["dte_entry"] for r in by_expiry.rows} == {known: 20.0, listed: None}
    dots = analytics.get_analytics(UID, account_id=aid, conn=conn)["options"]["dteScatter"]
    assert [(d["strategyId"], d["daysHeld"]) for d in dots] == [(known, 4)]
    held = coach_chat_tools._exec_analyze_hold_duration(user_id=UID, account_id=aid, args={"days": 36500}, conn=conn)
    assert held["winners"] == {"count": 1, "avg_days": 4.0, "median_days": 4.0}
    table = coach_prompts._format_trades_table(cda._trades_in_range(conn, UID, aid, *cda._et_bounds("2026-10-01", 31)))
    assert "| 4d |" in table and "| - | - |" in table and "None" not in table
    for spec in (FilterSpec(), FilterSpec(last_n=2)):
        assert [(r["id"], r["entryDate"], r["holdDays"]) for r in trade_log.log_rows(UID, account_id=aid, spec=spec)] == [
            (known, "2026-10-05T14:00:00Z", 4), (listed, None, None)]
    assert [r["id"] for r in trade_log.log_rows(UID, account_id=aid, spec=FilterSpec(last_n=1))] == [listed]


def test_compass_knows_the_option_trades_that_are_open(conn):  # noqa: F811
    from api.services import voice_session_context
    aid = add_account(conn, UID)
    spread = add_opt(conn, UID, status="open", entry="2026-10-20T14:00:00Z", strategy_type="vertical_debit_call", legs=("2099-11-20", "2099-11-20"), account=aid)
    conn.execute("UPDATE j2_option_legs SET qty = 2 WHERE strategy_id = ?", (spread,))
    paid(conn, add_opt(conn, UID, status="open", underlying="QQQ", entry="2026-10-21T14:00:00Z", strategy_type="vertical_credit_put", account=aid), net_entry=-85.0)
    add_opt(conn, UID, closed_at="2026-10-21T18:00:00Z", account=aid)
    held = cda._open_positions(conn, UID, aid)
    assert [(h["symbol"], h["option"], h["contracts"], h["expires"]) for h in held] == [
        ("SPY", "Call debit spread", 2, "2099-11-20"), ("QQQ", "Put credit spread", None, None)]
    assert held[0]["paid_dollar"] == 100.0 and held[1]["received_dollar"] == 85.0 and "paid_dollar" not in held[1]
    assert all(h[k] is None for h in held for k in ("shares", "entry_price", "stop_price", "unrealized_r"))
    recap = coach_prompts.assemble_eod_user_message(data=cda.assemble_day(user_id=UID, account_id=aid, day_iso="2026-10-21", conn=conn))
    assert "- SPY option trade, call debit spread, 2 contracts, expires 2099-11-20, day " in recap and "- QQQ option trade, put credit spread, day " in recap
    said = voice_session_context._fmt_positions(held)
    assert "SPY" in said and "call debit spread" in said.lower() and "None" not in said


def test_what_is_open_is_read_for_one_member_and_the_account_asked_for(conn):  # noqa: F811
    aid, second = add_account(conn, UID), add_account(conn, UID, name="Second")
    other = "u-other"
    add_user(conn, other)
    for uid, account, symbol in ((UID, aid, "SPY"), (UID, second, "QQQ"), (other, add_account(conn, other), "TSLA")):
        add_opt(conn, uid, status="open", underlying=symbol, legs=("2099-01-15",), account=account)

    def held(uid, account):
        return sorted(p["symbol"] for p in cda._open_positions(conn, uid, account))
    assert (held(UID, aid), held(UID, second), held(UID, ALL), held(other, ALL)) == (["SPY"], ["QQQ"], ["QQQ", "SPY"], ["TSLA"])


def test_an_option_past_its_last_day_is_held_no_more(conn):  # noqa: F811
    from api.services import voice_briefings_proactive, voice_session_context
    from api.services.journal_two import coach
    aid = add_account(conn, UID)
    add_opt(conn, UID, status="open", underlying="TSLA", strategy_type="long_put", legs=("2026-01-16",), account=aid)
    assert coach.generate_eod_recap(user_id=UID, account_id=aid, day="2026-10-21", conn=conn) == {"skipped": True, "reason": "no_activity"}
    add_opt(conn, UID, status="open", underlying="NVDA", strategy_type="long_put", legs=("2099-01-16",), account=aid)
    add_opt(conn, UID, status="open", underlying="SPY", strategy_type="calendar", legs=("2026-01-16", "2099-01-16"), account=aid)      # its far leg lives on
    held = cda._open_positions(conn, UID, aid)
    assert {p["symbol"]: (p["expires"], p.get("expired")) for p in held} == {
        "TSLA": ("2026-01-16", True), "NVDA": ("2099-01-16", None), "SPY": ("2099-01-16", None)}
    recap = coach_prompts.assemble_eod_user_message(data=cda.assemble_day(user_id=UID, account_id=aid, day_iso="2026-10-21", conn=conn))
    overnight, over = recap.split("### Open positions held overnight")[1].split("### Option trades that have expired")
    assert "NVDA" in overnight and "SPY" in overnight and "TSLA" not in overnight
    assert "- TSLA option trade, long put, 1 contract, expired 2026-01-16" in over
    said = voice_session_context._fmt_positions(held)
    assert said.startswith("Open positions (2):") and said.endswith("(held no more): TSLA long put, 1 contract, expired 2026-01-16")
    assert voice_session_context._fmt_positions([p for p in held if p.get("expired")]).startswith("Option trades that have expired")
    # a put that was bought is "Long" in the log, and earns when the stock falls: its kind is said, never its side
    assert voice_briefings_proactive._format_positions(held) == "You're holding: NVDA long put options, SPY calendar options."
    assert voice_briefings_proactive._format_positions([p for p in held if p.get("expired")]) == "You have no open positions."
    assert coach_chat_tools._exec_analyze_correlation(user_id=UID, account_id=aid, args={}, conn=conn)["open_count"] == 2
    asked = coach_chat_tools._exec_get_open_positions(user_id=UID, account_id=aid, args={}, conn=conn)
    assert asked["count"] == 2 and {p["symbol"] for p in asked["positions"]} == {"NVDA", "SPY"}
    assert [p["symbol"] for p in asked["past_their_last_day_and_not_closed_yet"]] == ["TSLA"]


def test_days_held_are_days_of_new_york_for_shares_and_options_alike(conn, monkeypatch):  # noqa: F811
    """Both bought on Monday 3:30 PM: on Tuesday morning the recap said day 0 for the shares and day 1 for the option, and in the evening the
    voice said 2 days."""
    from api.services import voice_session_context

    class Clock(datetime):
        at = None

        @classmethod
        def now(cls, tz=None):
            return datetime.fromisoformat(cls.at).replace(tzinfo=cda.ET).astimezone(tz)
    monkeypatch.setattr(cda, "datetime", Clock)
    aid = add_account(conn, UID)
    add_opt(conn, UID, status="open", legs=("2099-01-16",), account=aid)
    add_position(conn, UID, symbol="AAPL", account=aid)
    add_position(conn, UID, symbol="MSFT", account=aid)
    conn.execute("UPDATE j2_option_strategies SET entry_date = '2026-12-28T20:30:00+00:00'")
    conn.execute("UPDATE j2_positions SET entry_date = CASE symbol WHEN 'AAPL' THEN '2026-12-28T15:30:00-05:00' ELSE '2026-12-28T00:00:00+00:00' END")
    conn.commit()
    for Clock.at, days in (("2026-12-28T16:00", 0), ("2026-12-29T10:00", 1), ("2026-12-29T19:30", 1), ("2026-12-30T09:00", 2)):
        assert {p["days_held"] for p in voice_session_context._load_positions(conn, UID, aid)} == {days}, Clock.at


def test_nobody_is_told_how_long_a_trade_is_held_when_the_broker_never_said(conn):  # noqa: F811
    from api.services import voice_session_context
    aid = add_account(conn, UID)
    _broker_held(conn, add_opt(conn, UID, status="open", legs=("2099-01-16",), account=aid))
    _broker_held(conn, add_position(conn, UID, symbol="AAPL", account=aid), "j2_positions", entry_estimated=1)
    add_position(conn, UID, symbol="MSFT", account=aid)
    held = voice_session_context._load_positions(conn, UID, aid)
    assert {p["symbol"]: (p["days_held"] is None, p["entry_date"] is None) for p in held} == {
        "SPY": (True, True), "AAPL": (True, True), "MSFT": (False, False)}
    recap = coach_prompts.assemble_eod_user_message(data=cda.assemble_day(user_id=UID, account_id=aid, day_iso="2026-10-21", conn=conn))
    assert recap.count("opening day not known") == 2 and "day None" not in recap and "MSFT Long 10.0 sh, entry $100.00, day " in recap


def test_the_stress_test_says_what_it_leaves_out(conn, monkeypatch):  # noqa: F811
    from api.services import portfolio_stress
    monkeypatch.setattr(portfolio_stress, "_get_sector_for", lambda _s: None)
    aid = add_account(conn, UID)
    for symbol in ("SPY", "QQQ"):
        add_opt(conn, UID, status="open", underlying=symbol, legs=("2099-01-16",), account=aid)
    add_opt(conn, UID, status="open", underlying="TSLA", legs=("2026-01-16",), account=aid)              # over: nothing to lose any more
    alone = portfolio_stress.stress_test(UID, "regime_red")
    assert (alone["position_count"], alone["total_expected_pnl"], alone["option_trades_left_out"]) == (0, None, 2)
    add_position(conn, UID, symbol="AAPL", entry=400.0, shares=100, account=aid)
    both = portfolio_stress.stress_test(UID, "regime_red")
    assert [p["symbol"] for p in both["positions"]] == ["AAPL"]
    assert (both["position_count"], both["total_exposure"], both["total_expected_pnl"], both["portfolio_impact_pct"]) == (1, 40000.0, -3200.0, -8.0)
    assert both["note"].startswith("2 open option trades are not in these figures")


def test_what_compass_wrote_before_says_that_it_counted_share_trades_alone(conn):  # noqa: F811
    aid = add_account(conn, UID)
    for i, (kind, created, meta) in enumerate((("weekly_review", "2026-12-20T20:00:00+00:00", {"week_start": "2026-12-14"}),
                                                ("weekly_review", "2027-01-03T20:00:00+00:00", {"week_start": "2026-12-28", **cda.COUNTS_ALL}),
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
    add_opt(conn, UID, closed_at="2026-12-15T18:00:00Z", account=add_account(conn, UID, name="Second"))
    add_opt(conn, UID, closed_at="2026-11-10T18:00:00Z", account=aid)
    add_user(conn, "u-other")
    add_opt(conn, "u-other", closed_at="2026-12-15T18:00:00Z", account=aid)
    assert told() == ([False, False], False, [None, None, None])                 # in another account, another week, or another member's
    add_opt(conn, UID, closed_at="2026-12-19T05:00:00Z", account=aid)            # the Saturday after that week: Compass counts it in the week now
    assert told() == ([False, True], False, [None, None, "share trades only"])
    add_opt(conn, UID, closed_at="2026-12-29T18:00:00Z", account=aid)
    assert told() == ([False, True], True, [None, "share trades only", "share trades only"])
    assert "figures leave out the option trades" in coach_prompts._shares_only({"shares_only": True}) and coach_prompts._shares_only({}) == ""
    # of all accounts together it left out what was closed in the ones it coaches, and in no other
    about_all, week = cda.counted_shares_only(conn, UID), {"week_start": "2026-12-14"}
    assert about_all({"account_id": ALL}, week) is True and cda.counted_shares_only(conn, "u-other")({"account_id": ALL}, week) is False
    conn.execute("UPDATE j2_accounts SET compass_enabled = 0")
    conn.commit()
    assert cda.counted_shares_only(conn, UID)({"account_id": ALL}, week) is False


def test_a_review_that_was_forgotten_has_no_focus_and_takes_none(conn):  # noqa: F811
    from api.services import voice_session_context
    aid = add_account(conn, UID)
    conn.execute("INSERT INTO j2_coach_outputs (id, user_id, account_id, output_type, body, summary, metadata, forgotten, created_at) VALUES"
                 " ('old', ?, ?, 'weekly_review', 'b', 's', ?, 1, ?)", (UID, aid, json.dumps({"week_start": "2026-10-12", "this_weeks_focus": "Trade less"}), _now()))
    conn.commit()
    assert voice_session_context._load_weekly_focus(conn, UID, aid) == ""
    assert coach_chat_tools._set_weekly_focus_execute(user_id=UID, account_id=aid, args={"text": "Wait for the close"}, conn=conn)["ok"]
    assert voice_session_context._load_weekly_focus(conn, UID, aid) == "Wait for the close"
    assert "Trade less" in conn.execute("SELECT metadata FROM j2_coach_outputs WHERE id = 'old'").fetchone()[0]
    # what the focus was written into is no review, and nothing is said to be missing from its figures
    add_opt(conn, UID, closed_at=_now(), account=aid)
    assert coach_chat_tools._exec_get_recent_recaps(user_id=UID, account_id=aid, args={}, conn=conn)["recaps"] == []


def test_a_review_of_before_is_not_quoted_beside_figures_it_did_not_have(conn, monkeypatch):  # noqa: F811
    aid = add_account(conn, UID)
    add_trade(conn, UID, day="2026-10-13", account=aid)
    add_trade(conn, UID, day="2026-10-14", exit_iso="2026-10-14T00:00:00+00:00", account=aid)

    def quote(says):
        monkeypatch.setattr(review_drafts.coach, "list_weekly_reviews", lambda *_a, **_k: [
            {"metadata": {"week_start": "2026-10-12", **says}, "body": "A steady week.", "created_at": "2026-12-20T20:00:00+00:00"}])
        rows = review_drafts._fetch_days_trades(conn, UID, aid, "2026-10-12", "2026-10-18")
        return review_drafts._compass_for_draft(conn, UID, aid, "weekly", rows, week_start="2026-10-12")
    old, new = {}, cda.COUNTS_ALL
    assert quote(old)[1] is None                                                    # the same two trades: it is quoted
    add_opt(conn, UID, closed_at="2026-10-15T18:00:00Z", account=aid)
    assert quote(old)[1]["sentence"] == ("Compass counted share trades alone when it reviewed this week. This note counts 1 option trade as well, "
                                         "so the Compass review is not quoted here.")
    add_trade(conn, UID, day="2026-10-12", exit_iso="2026-10-12T00:00:00+00:00", account=aid)      # Sunday evening by its clock time
    said = quote(old)[1]["sentence"]
    assert "Eastern time, and counted share trades alone. This note covers Monday to Friday in Eastern time and the weekend after it." in said
    assert "2 trades are in one and not the other" in said
    assert quote(new)[1] is None and quote(new)[0]["text"] == "A steady week."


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


# Two brokers write one afternoon in two ways: the win closed at 2 PM in New York, the loss at 3:30 PM, and as text the loss comes first.
WIN_AT_TWO, LOSS_AT_HALF_PAST_THREE = "2026-12-14T19:00:00Z", "2026-12-14T15:30:00-05:00"


def test_the_order_of_a_day_is_the_order_of_its_moments(conn):  # noqa: F811
    from api.services import voice_briefings, voice_deep_data_tools, voice_self_qa
    from api.services.journal_two.accounts import get_or_migrate_default_account
    aid = get_or_migrate_default_account(UID)["id"]
    add_trade(conn, UID, day="2026-12-14", exit_iso=LOSS_AT_HALF_PAST_THREE, pnl=-100.0, shares=10, r=-1.0, symbol="AMD", account=aid)
    add_trade(conn, UID, day="2026-12-14", exit_iso=WIN_AT_TWO, pnl=500.0, shares=100, r=1.0, symbol="AMD", setup="First", account=aid)
    trades = review_drafts._enrich_trades(conn, UID, review_drafts._fetch_days_trades(conn, UID, aid, "2026-12-14", "2026-12-14"))
    found = leak_finder.find_leaks(trades, baseline=leak_finder.baseline_stats(trades))
    assert [t["result"] for t in trades] == ["Win", "Loss"] and "size_up_after_loss" not in [f["kind"] for f in found]
    # and the other way round: the loss at 2 PM, the bigger trade at 3:30
    second = add_account(conn, UID, name="Second")
    add_trade(conn, UID, day="2026-12-14", exit_iso=LOSS_AT_HALF_PAST_THREE, pnl=500.0, shares=100, r=1.0, symbol="AMD", account=second)
    add_trade(conn, UID, day="2026-12-14", exit_iso=WIN_AT_TWO, pnl=-100.0, shares=10, r=-1.0, symbol="AMD", account=second)
    trades = review_drafts._enrich_trades(conn, UID, review_drafts._fetch_days_trades(conn, UID, second, "2026-12-14", "2026-12-14"))
    assert "size_up_after_loss" in [f["kind"] for f in leak_finder.find_leaks(trades, baseline=leak_finder.baseline_stats(trades))]

    def after(outcome):
        return coach_chat_tools._exec_analyze_sequence(user_id=UID, account_id=aid, args={"prior_outcome": outcome, "days": 3650}, conn=conn)["trade_count"]
    assert (after("Win"), after("Loss")) == (1, 0)
    # and of a share trade and an option trade that closed after it, but reads earlier
    add_opt(conn, UID, closed_at="2026-12-14T15:45:00-05:00", underlying="AMD", setup="Last", account=aid)
    assert "option trade" in voice_briefings.post_trade_review(symbol="AMD", user_id=UID)["narration"]
    assert voice_deep_data_tools.get_trade_detail(symbol="AMD", user={"id": UID})["narration"].count("option") >= 1
    assert [t["setup"] for t in voice_self_qa._find_trades(UID, symbol="AMD", days=3650)] == ["Last", None, "First"]


def test_a_bigger_trade_beside_a_loss_of_unknown_hour_is_no_sizing_up(conn):  # noqa: F811
    aid = add_account(conn, UID)
    for day, stored, pnl, shares in (("2026-12-10", None, 50.0, 10), ("2026-12-11", None, 50.0, 10),
                                     ("2026-12-14", "2026-12-14T00:00:00+00:00", -100.0, 10), ("2026-12-14", None, 80.0, 100)):
        add_trade(conn, UID, day=day, exit_iso=stored, hour=None if stored else 13, pnl=pnl, shares=shares, r=1.0, account=aid)

    def kinds():
        trades = review_drafts._enrich_trades(conn, UID, review_drafts._fetch_days_trades(conn, UID, aid, "2026-12-07", "2026-12-20"))
        return [f["kind"] for f in leak_finder.find_leaks(trades, baseline=leak_finder.baseline_stats(trades))]
    assert "size_up_after_loss" not in kinds()                    # that loss may have come after it
    add_trade(conn, UID, day="2026-12-15", pnl=80.0, shares=100, r=1.0, account=aid)
    add_trade(conn, UID, day="2026-12-14", exit_iso="2026-12-14T20:30:00Z", hour=15, pnl=-90.0, shares=10, account=aid)
    assert "size_up_after_loss" in kinds()                        # the day before it ended with one


def test_the_voices_list_of_trades_keeps_to_its_account_its_days_and_the_result_after_fees(conn):  # noqa: F811
    from api.services import voice_self_qa, voice_trades
    from api.services.journal_two.accounts import get_or_migrate_default_account
    aid, second = get_or_migrate_default_account(UID)["id"], add_account(conn, UID, name="Second")
    recent = _now(24 * 60 * 5)
    sid = add_opt(conn, UID, closed_at=recent, pnl=90.0, underlying="SPY", account=aid)
    conn.execute("UPDATE j2_option_strategies SET fees = 6, exit_fees = 4 WHERE id = ?", (sid,))
    conn.commit()
    add_opt(conn, UID, closed_at=_now(24 * 60 * 200), underlying="OLD", account=aid)
    add_opt(conn, UID, closed_at=recent, underlying="QQQ", account=second)
    assert [(o["symbol"], o["pnlDollarNet"]) for o in voice_trades.closed_options(UID, aid)] == [("SPY", 90.0), ("OLD", 100.0)]
    assert sorted(o["symbol"] for o in voice_trades.closed_options(UID)) == ["OLD", "QQQ", "SPY"]
    assert [t["sym"] for t in voice_self_qa._find_trades(UID, days=30)] == ["SPY"]


class _Heard:
    """Stands for the model and keeps what it was sent."""
    def write_verdict(self, *, user_message, **_more):
        self.sent = user_message
        return {"body": '{"label": "HOLD", "paragraph": "x", "factors": []}'}

    def write_review(self, *, user_message, **_more):
        self.sent = user_message
        return {"body": "x"}


@pytest.mark.parametrize("setup, named, count, net, rs", [
    (None, "all", 3, "-$250.00", "+1.00 (over the 1 of 3 trades that have an R)"), ("Flag", "Flag", 2, "-$50.00", "+1.00 (over the 1 of 2 trades that have an R)")])
def test_a_verdict_and_a_trade_review_are_told_the_dollars_and_what_the_average_covers(conn, setup, named, count, net, rs):  # noqa: F811
    from api.services.journal_two import pre_trade_verdict, trade_review
    aid = add_account(conn, UID)
    day = _now(24 * 60 * 3)
    reviewed = add_trade(conn, UID, day=day[:10], exit_iso=day, pnl=100.0, r=1.0, setup="Flag", account=aid)
    add_opt(conn, UID, closed_at=_now(24 * 60 * 2), pnl=-150.0, setup="Flag", source="broker", account=aid)
    add_opt(conn, UID, closed_at=_now(24 * 60 * 2), pnl=-200.0, source="broker", account=aid)
    conn.execute("UPDATE j2_trades SET setup = ? WHERE id = ?", (setup, reviewed))
    if setup is None:
        conn.execute("UPDATE j2_option_strategies SET setup = NULL")
    conn.commit()
    verdict, review = _Heard(), _Heard()
    pre_trade_verdict._llm_verdict(user_id=UID, account_id=aid, conn=conn, client=verdict, risk_pct=None,
                                   params={"symbol": "NVDA", "side": "Long", "shares": 1, "entry_price": 100.0, "stop_price": 99.0, "setup": setup})
    trade_review.generate_review(user_id=UID, account_id=aid, trade_id=reviewed, client=review, conn=conn)
    for sent in (verdict.sent, review.sent):
        told = sent.split(f"## Setup performance over last 90 days ({named})")[1].split("##")[0]
        assert f"- Trades: {count}" in told and f"- Net P&L: {net}" in told and f"- Avg R: {rs}" in told


def test_a_week_of_option_trades_alone_is_not_blamed_for_missing_tags(conn):  # noqa: F811
    aid = add_account(conn, UID)
    add_opt(conn, UID, closed_at="2026-10-21T18:00:00Z", account=aid)

    def told():
        sent = coach_prompts.assemble_user_message(data=cda.assemble_week(user_id=UID, account_id=aid, week_start="2026-10-19", conn=conn))
        return sent.split("### Psychology")[1].split("###")[0]
    assert "cannot be recorded for them" in told() and "no tags applied" not in told()
    add_trade(conn, UID, day="2026-10-20", account=aid)
    assert told().count("no tags applied this week") == 2


def test_an_average_stands_beside_the_number_of_trades_it_is_taken_over(conn, monkeypatch):  # noqa: F811
    from api.services import ai_search_personal, personal_edge
    edge = {"Flag": {"n": 40, "r_n": 2, "avg_r": 1.5, "win_rate": 0.5}, "Base": {"n": 40, "r_n": 40, "avg_r": 0.5, "win_rate": 0.5}}
    monkeypatch.setattr(ai_search_personal, "_edge_for", lambda *_: edge)
    assert ai_search_personal._fmt_edge(UID, "a") == "YOUR EDGE BY SETUP: Flag +1.50R/2t; Base +0.50R/40t"
    monkeypatch.setattr(notebook_widgets, "_setup_edge_read", lambda _u: {"edge": edge, "sources": []})
    assert personal_edge._MUTE_MIN_N > 2
    assert {r["setup"]: r["thin"] for r in notebook_widgets._my_setup_edge(UID, {}, datetime.now(timezone.utc))["rows"]} == {"Flag": True, "Base": False}


def test_results_by_size_say_how_many_trades_have_no_share_size(conn, book):  # noqa: F811
    def card(**kw):
        return metrics_registry.compute_metrics(UID, ["size_buckets"], conn=conn, **kw)["metrics"]["size_buckets"]
    assert (card()["trades"], card()["optionTrades"]) == (3, 5)
    assert card(account_id=book["two"])["optionTrades"] == 2


# -- what a second review found in the figures Compass and the rules go by (2026-12-30) -----------------------------------------------------

def _filed(c, account, kind, summary, made, **meta):
    """A text of Compass's, as it is stored."""
    c.execute("INSERT INTO j2_coach_outputs (id, user_id, account_id, output_type, body, summary, metadata, forgotten, created_at)"
              " VALUES (?, ?, ?, ?, 'b', ?, ?, 0, ?)", (f"{kind} {summary}", UID, account, kind, summary, json.dumps(meta), made))
    c.commit()


def _pause(c, account, minutes=60):
    c.execute("UPDATE j2_accounts SET cooling_off_minutes_after_loss = ? WHERE id = ?", (minutes, account))
    c.commit()


def _warned(c, account):
    """What the Compass page is told about the pause at this look."""
    return [w for w in interventions.evaluate_interventions(user_id=UID, account_id=account, conn=c) if w["rule"] == "cooling_off_active"]


@pytest.mark.parametrize("won, lost, hint", [(10, 3, "balanced"), (0, 8, "holding_losers"), (2, 4, "holding_losers"), (0, 1, "balanced"), (4, None, None)])
def test_the_hold_hint_says_what_the_days_say(conn, won, lost, hint):  # noqa: F811
    """Winners held long beside losers cut fast was "cutting winners short", and losers held 8 days beside winners of one day "balanced"."""
    aid = add_account(conn, UID)
    add_trade(conn, UID, day="2026-10-20", pnl=100.0, hold=won, account=aid)
    if lost is not None:
        add_trade(conn, UID, day="2026-10-20", pnl=-50.0, hold=lost, account=aid)
    assert coach_chat_tools._exec_analyze_hold_duration(user_id=UID, account_id=aid, args={"days": 3650}, conn=conn)["hint"] == hint


def test_a_trade_after_two_wins_is_counted_once(conn):  # noqa: F811
    aid = add_account(conn, UID)
    for day, pnl in (("2026-10-12", 10.0), ("2026-10-13", 10.0), ("2026-10-14", 10.0), ("2026-10-15", -50.0)):
        add_trade(conn, UID, day=day, pnl=pnl, account=aid)
    after = coach_chat_tools._exec_analyze_sequence(user_id=UID, account_id=aid, args={"prior_outcome": "Win", "n": 3, "days": 3650}, conn=conn)
    assert (after["trade_count"], after["losses"], after["net_pnl_dollar"]) == (3, 1, -30.0)


def test_the_coach_of_all_accounts_reads_what_it_wrote_itself(conn):  # noqa: F811
    """What it writes about all accounts together is filed under an id of its own, and it looked under those of the accounts alone: the member's
    focus was missing from the recap, and every weekly review was "the first"."""
    aid, second = add_account(conn, UID), add_account(conn, UID, name="Second")
    _filed(conn, ALL, "weekly_review", "Cut the losers", _now(60), week_start="2026-10-12")
    coach_chat_tools._set_weekly_focus_execute(user_id=UID, account_id=ALL, args={"text": "Only A+ setups."}, conn=conn)

    def told(account=ALL):
        memory = cda.assemble_day(user_id=UID, account_id=account, day_iso="2026-10-20", conn=conn)["memory"]
        return memory["this_weeks_focus"], memory["last_weekly_summary"]

    def weeks(limit):
        return [m["summary"] for m in cda._recent_coach_memory(conn, UID, ALL, limit=limit)]
    assert told() == ("Only A+ setups.", "Cut the losers") and weeks(3) == ["Cut the losers"]
    assert told(aid) == (None, "")
    # reviews of single accounts, written later: the focus set for all of them stays, and of one week its own review stands first
    _filed(conn, aid, "weekly_review", "Main alone", _now(9), week_start="2026-10-12", this_weeks_focus="Of Main")
    _filed(conn, second, "weekly_review", "Second alone", _now(8), week_start="2026-10-12", this_weeks_focus="Of Second")
    assert told() == ("Only A+ setups.", "Cut the losers") and weeks(1) == ["Cut the losers"]
    assert told(aid) == ("Of Main", "Main alone")
    _filed(conn, aid, "weekly_review", "Main, a week later", _now(7), week_start="2026-10-19")
    assert told() == ("Only A+ setups.", "Main, a week later") and weeks(2) == ["Main, a week later", "Cut the losers"]


def test_a_focus_set_before_the_first_review_hides_no_review(conn):  # noqa: F811
    """It is filed as a review without words."""
    aid = add_account(conn, UID)
    _filed(conn, aid, "weekly_review", "Main alone", _now(60), week_start="2026-10-12")
    coach_chat_tools._set_weekly_focus_execute(user_id=UID, account_id=ALL, args={"text": "Only A+ setups."}, conn=conn)
    last = cda._last_weekly_summary_and_focus(conn, UID, ALL)
    assert (last["this_weeks_focus"], last["summary"]) == ("Only A+ setups.", "Main alone")
    assert [m["summary"] for m in cda._recent_coach_memory(conn, UID, ALL, limit=3)] == ["Main alone"]


def test_the_coach_of_all_accounts_reads_its_own_recaps_and_what_was_said_of_them(conn):  # noqa: F811
    aid = add_account(conn, UID)
    for account, name, made in ((ALL, "all", 60), (aid, "main", 5)):
        for day in ("2026-10-19", "2026-10-20"):
            _filed(conn, account, "eod_recap", f"{name} {day}", _now(made), day=day)
    conn.execute("UPDATE j2_coach_outputs SET feedback = 'unhelpful' WHERE summary = 'all 2026-10-20'")
    conn.commit()
    assert [r["summary"] for r in cda._recent_eod_summaries(conn, UID, ALL, before_day="2026-10-21", limit=3)] == [
        "all 2026-10-20", "main 2026-10-20", "all 2026-10-19"]
    assert {r["summary"] for r in cda._eod_summaries_in_week(conn, UID, ALL, "2026-10-20", "2026-10-23")} == {"all 2026-10-20", "main 2026-10-20"}
    assert [r["summary"] for r in cda._eod_feedback_signals(conn, UID, ALL)] == [r["summary"] for r in cda._feedback_signals(conn, UID, ALL)] == ["all 2026-10-20"]
    assert cda._feedback_signals(conn, UID, aid) == []


def test_a_weekly_review_of_all_accounts_teaches_the_profile_of_all_accounts(conn):  # noqa: F811
    """It was handed an empty profile, and the new one was thrown away."""
    from api.services.journal_two import coach, unified_coach

    class Writer:
        def write_review(self, **_more):
            return {"body": "A good week.", "summary": "A good week."}

        def write_profile_update(self, *, user_message, **_more):
            self.sent = user_message
            return {"updated_profile": "Trades breakouts."}
    add_account(conn, UID)
    writer = Writer()
    coach.generate_weekly_review(UID, ALL, "2026-10-12", client=writer, conn=conn)
    assert unified_coach.get_or_create(conn, UID)["traderProfile"] == "Trades breakouts."
    coach.generate_weekly_review(UID, ALL, "2026-10-19", client=writer, conn=conn)
    assert writer.sent.startswith("Current profile:\nTrades breakouts.\n")


def test_compass_shows_its_reviews_with_all_accounts_chosen(conn, monkeypatch):  # noqa: F811
    from api.services.journal_two import overview, regime
    monkeypatch.setenv("J2_CELEBRATIONS_ENABLED", "0")
    monkeypatch.setattr(regime, "_read_exposure", lambda: None)
    aid, second = add_account(conn, UID), add_account(conn, UID, name="Second")
    for i, account in enumerate((aid, second)):
        conn.execute("INSERT INTO j2_trade_reviews (id, user_id, account_id, trade_id, body, created_at) VALUES (?, ?, ?, ?, 'held well', ?)",
                     (f"r{i}", UID, account, add_trade(conn, UID, day="2026-10-20", account=account), _now(9 - i)))
    conn.commit()

    def shown(account):
        return [r["id"] for r in overview.get_overview(user_id=UID, account_id=account, conn=conn)["recent_trade_reviews"]]
    assert (shown(ALL), shown(aid), shown(second)) == (["r1", "r0"], ["r0"], ["r1"])


@pytest.mark.parametrize("breach", ("a warning", "a lock"))
def test_a_day_with_a_breach_in_one_account_is_no_clean_day_of_all(conn, monkeypatch, tmp_path, breach):  # noqa: F811
    from api.services import calendar_seen
    from api.services.journal_two import overview, regime
    monkeypatch.setattr(calendar_seen, "_DB_PATH", str(tmp_path / "seen.db"))
    monkeypatch.setattr(calendar_seen, "_INIT_DONE", False)
    monkeypatch.setattr(regime, "_read_exposure", lambda: None)
    aid, today = add_account(conn, UID), calendar.et_today()
    add_account(conn, UID, name="Second")
    add_trade(conn, UID, day=today, exit_iso=_now(), pnl=-50.0, account=aid)
    _filed(conn, ALL, "eod_recap", "s", _now(), day=today)

    def praised():
        return [c["kind"] for c in overview.get_overview(user_id=UID, account_id=ALL, conn=conn)["celebrations"]]
    if breach == "a lock":
        _pause(conn, aid)
    else:
        interventions._record_firing(conn, user_id=UID, account_id=aid, rule="loss_streak", severity="danger", message="m", factors=[])
    assert praised() == []
    _pause(conn, aid, None)
    conn.execute("DELETE FROM j2_interventions")
    conn.commit()
    assert praised() == ["discipline"]


def test_compass_is_not_told_an_opening_day_that_nobody_knows(conn):  # noqa: F811
    from api.services.journal_two import trade_review
    sid = add_opt(conn, UID, entry="2026-10-07T14:00:00Z", closed_at="2026-10-09T18:00:00Z", pnl=70.0, source="broker", legs=("2026-10-25",),
                  account=add_account(conn, UID))

    def told():
        return "\n".join(trade_review._option_trade(conn, sid, UID)[1])
    assert "- Opened: 2026-10-07, paid $100.00\n" in told() and "- Hold days: 2\n" in told()
    _broker_held(conn, sid)
    assert "2026-10-07" not in told() and "- Hold days: not known\n" in told()
    assert "- Opened: before the broker was connected, the day is not known, paid $100.00\n" in told()


def test_the_day_a_broker_was_connected_is_no_day_traded(conn):  # noqa: F811
    """A routine was due on it, and missed. The day such an option was closed is a day traded."""
    from api.services.journal_two import routines
    aid = add_account(conn, UID)
    held = add_opt(conn, UID, status="open", entry="2026-10-07T14:00:00Z", source="broker", legs=("2099-01-16",), account=aid)
    sold = add_opt(conn, UID, entry="2026-10-06T14:00:00Z", closed_at="2026-10-08T18:00:00Z", source="broker", account=aid)

    def days():
        return sorted(routines.traded_days(conn, UID, "2026-10-05", "2026-10-09"))
    assert days() == ["2026-10-06", "2026-10-07", "2026-10-08"]
    _broker_held(conn, held)
    _broker_held(conn, sold)
    assert days() == ["2026-10-08"]


def test_legs_inside_the_breakeven_range_that_lost_together_start_the_pause(conn):  # noqa: F811
    aid, at = add_account(conn, UID), _now(20)
    _pause(conn, aid)
    conn.execute("UPDATE j2_accounts SET breakeven_range = ? WHERE id = ?", (json.dumps({"enabled": True, "unit": "$", "value": 50}), aid))
    add_opt(conn, UID, closed_at=at, pnl=-40.0, result="BE", source="broker", account=aid)
    assert account_results.newest_loss_at(conn, UID, aid) is None and _warned(conn, aid) == []        # one alone is a breakeven
    add_opt(conn, UID, closed_at=at, pnl=-40.0, result="BE", source="broker", account=aid)
    assert account_results.losses_in_a_row(account_results.closed_results(conn, UID, aid, money=True)[::-1]) == 1
    assert account_results.newest_loss_at(conn, UID, aid) == at and len(_warned(conn, aid)) == 1


def _lost_by_hand(c, account, day, option):
    """A losing trade closed on screen: only its day is known. (A share trade is stored at midnight UTC, an option trade at noon.)"""
    if option:
        noon = datetime.fromisoformat(f"{day}T12:00:00").replace(tzinfo=ZoneInfo("America/New_York")).astimezone(timezone.utc).isoformat()
        return add_opt(c, UID, closed_at=noon, pnl=-50.0, account=account)
    return add_trade(c, UID, day=day, exit_iso=f"{day}T00:00:00+00:00", pnl=-50.0, account=account)


@pytest.mark.parametrize("option", [False, True])
def test_a_loss_known_by_its_day_alone_holds_a_pause_of_a_day_for_that_day(conn, option):  # noqa: F811
    """Closed by hand, the share trade was "last loss at 19:00" of the evening before, and the option trade one of noon: a pause of an hour
    held a member at 10 AM who had lost at 9:45, and after a loss of 2 PM there was none."""
    aid = add_account(conn, UID)
    _lost_by_hand(conn, aid, "2026-10-21", option)
    assert account_results.newest_loss_at(conn, UID, aid) == "2026-10-21T00:00:00-04:00"

    def held(minutes, at):
        _pause(conn, aid, minutes)
        return [r["unlockAt"] for r in discipline.compute_discipline_state(UID, aid, conn=conn, now=datetime.fromisoformat(at))["reasons"]]
    for at in ("2026-10-21T10:00:00-04:00", "2026-10-21T12:30:00-04:00", "2026-10-21T19:59:00-04:00"):
        assert held(60, at) == []                                                    # nobody knows whether it was in the last hour
        assert held(1440, at) == ["2026-10-22T04:00:00+00:00"]                       # but it was today
    assert held(1440, "2026-10-22T09:00:00-04:00") == []
    add_trade(conn, UID, day="2026-10-21", exit_iso="2026-10-21T14:30:00+00:00", pnl=-5.0, account=aid)      # and one that names its moment
    assert held(60, "2026-10-21T11:00:00-04:00") == ["2026-10-21T15:30:00+00:00"]


@pytest.mark.parametrize("option", [False, True])
def test_the_warning_says_that_the_time_of_a_loss_is_not_known(conn, option):  # noqa: F811
    aid, day = add_account(conn, UID), calendar.et_today()
    _pause(conn, aid, 2 * 1440)
    earlier = _now(60 * 24 * 3)
    add_trade(conn, UID, day=earlier[:10], exit_iso=earlier, pnl=-10.0, account=aid)
    assert _warned(conn, aid) == []
    _lost_by_hand(conn, aid, day, option)
    now, = _warned(conn, aid)
    assert now["factors"] == [f"last loss on {date.fromisoformat(day):%b} {date.fromisoformat(day).day}, its time is not known"]
    week = cda._et_bounds((date.fromisoformat(day) - timedelta(days=5)).isoformat(), 6)
    assert cda._discipline_events(conn, UID, aid, *week)["cooling_off_fires"] == 2
    _pause(conn, aid, 60)
    assert cda._discipline_events(conn, UID, aid, *week)["cooling_off_fires"] == 1


def test_a_pause_of_this_week_is_not_the_one_of_october(conn):  # noqa: F811
    """A warning that nobody had dismissed was shown again at any age, with the time of its own loss, and the week's e-mail counted none."""
    aid = add_account(conn, UID)
    _pause(conn, aid)
    add_opt(conn, UID, closed_at=_now(50), pnl=-10.0, source="broker", account=aid)
    first, = _warned(conn, aid)
    assert [w["id"] for w in _warned(conn, aid)] == [first["id"]]                 # asked again: the same one
    conn.execute("UPDATE j2_interventions SET fired_at = '2026-10-05T15:00:00+00:00', cooldown_until = '2026-10-05T15:00:00+00:00'")
    lost = _now(5)
    add_opt(conn, UID, closed_at=lost, pnl=-10.0, underlying="QQQ", source="broker", account=aid)
    now, = _warned(conn, aid)
    assert now["id"] != first["id"] and now["factors"] == [f"last loss at {datetime.fromisoformat(lost).astimezone(ZoneInfo('America/New_York')):%H:%M} New York time"]
    assert conn.execute("SELECT COUNT(*) FROM j2_interventions WHERE rule = 'cooling_off_active' AND fired_at > ?", (_now(60),)).fetchone()[0] == 1


def test_a_dismissed_pause_stays_dismissed_until_the_next_loss(conn):  # noqa: F811
    aid = add_account(conn, UID)
    _pause(conn, aid)
    add_opt(conn, UID, closed_at=_now(20), pnl=-10.0, source="broker", account=aid)
    first, = _warned(conn, aid)
    interventions.dismiss_intervention(intervention_id=first["id"], user_id=UID, conn=conn)
    assert _warned(conn, aid) == []                                               # it was back at once, word for word
    conn.execute("UPDATE j2_interventions SET fired_at = ?", (_now(15),))
    add_opt(conn, UID, closed_at=_now(10), pnl=-10.0, underlying="QQQ", source="broker", account=aid)
    assert [w["id"] != first["id"] for w in _warned(conn, aid)] == [True]


def test_a_loss_stamped_later_than_now_warns_once(conn):  # noqa: F811
    """A broker's stamp in the wrong time zone: no warning is newer than that loss, and each look wrote another one."""
    aid = add_account(conn, UID)
    _pause(conn, aid)
    add_opt(conn, UID, closed_at=_now(-180), pnl=-10.0, source="broker", account=aid)
    assert len({w["id"] for _ in range(3) for w in _warned(conn, aid)}) == 1


def test_a_pause_is_not_called_a_day(conn):  # noqa: F811
    aid = add_account(conn, UID)
    _pause(conn, aid, 15)
    for hour in (14, 16, 18):
        add_trade(conn, UID, day="2026-10-20", pnl=-50.0, exit_iso=f"2026-10-20T{hour}:00:00Z", account=aid)
    sent = coach_prompts.assemble_user_message(data=cda.assemble_week(user_id=UID, account_id=aid, week_start="2026-10-19", conn=conn))
    assert "- Pauses after a loss: 3\n" in sent and "Pauses after a loss: N" in coach_prompts.COMPASS_SYSTEM_PROMPT
    assert "Days cooling-off" not in coach_prompts.COMPASS_SYSTEM_PROMPT


def test_a_day_at_the_loss_limit_counts_in_the_review_as_it_locked_the_account(conn):  # noqa: F811
    """A loss left out of the statistics by hand locks the account all the same."""
    aid = add_account(conn, UID, size=50_000)
    conn.execute("UPDATE j2_accounts SET daily_loss_limit_pct = 2 WHERE id = ?", (aid,))
    add_trade(conn, UID, day="2026-10-20", pnl=-1200.0, excluded=1, account=aid)
    assert account_results.day_net(conn, UID, aid, "2026-10-20") == -1200.0
    assert cda._discipline_events(conn, UID, aid, *cda._et_bounds("2026-10-19", 7))["daily_loss_lockouts"] == 1


def test_a_run_in_a_bad_market_is_found_as_the_market_is_stored(conn):  # noqa: F811
    """The market's colour is stored in small letters and was looked for in capitals: this run was never found."""
    aid = add_account(conn, UID)
    for n, colour in enumerate(("green", "orange", "green", "red", "orange")):
        add_trade(conn, UID, day=f"2026-10-{12 + n}", regime=colour, account=aid)
    arcs = cda.assemble_day(user_id=UID, account_id=aid, day_iso="2026-10-16", conn=conn)["recent_arcs"]
    assert "3 of the last 5 trades were taken while the market regime was orange or red" in arcs
