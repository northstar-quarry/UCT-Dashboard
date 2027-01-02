"""The journal's accounts and the brokers behind them: an account is deleted, moved, renamed, or its broker linked again.

Each of these lost trades of the member's, or put them where no page shows them (review of 2026-12-30)."""
from __future__ import annotations

import asyncio
import contextlib
import json
import threading
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from api.routers import broker_sync
from api.services import auth_db
from api.services.alert_taxonomy import position_risk_projection
from api.services.awareness import engine, rules
from api.services.journal_two import (account_results, accounts, coach_data_assembler, filters, notebook_widgets, overview, plan_grading,
                                      public_profile, trade_refs)
from api.services.journal_two import options as options_service
from api.services.journal_two import trades as trades_service
from api.services.journal_two.broker import activities_store, balances, connections, dedup, option_marks, service, sync
from api.services.journal_two.broker import snaptrade_client as snap
from api.services.journal_two.widget_engine import plan as board_plan
from api.services.journal_two.widget_engine import sources as board_sources
from tests.test_broker_hand_over import (CALL, Broker, _Group, _held, _holding, _lists, _Say, _trip, _two_sales_of_as_many, at, broker,  # noqa: F401
                                         day, empty_file, on, order, record, review, reviews, run, write_on)


def another(name="Another"):
    return accounts.create_account("u1", {"name": name, "color": "blue", "startingBalance": 1000})["id"]


def everywhere(*words, table="j2_trades"):
    """Every share trade of the member's (or option trade, or open position), whatever account it is in: the account's name, the stock and the
    words asked for."""
    stock = "underlying" if table == "j2_option_strategies" else "symbol"
    return [tuple(r.values()) for r in run(f"SELECT a.name, t.{stock}, {', '.join(f't.{w}' for w in words)} FROM {table} t "
                                           f"LEFT JOIN j2_accounts a ON a.id = t.account_id ORDER BY t.{stock}, a.created_at")]


# ── deleted while its first trades come ───────────────────────────────────────

def test_an_account_whose_first_trades_are_just_coming_is_not_deleted(broker, monkeypatch):  # noqa: F811
    """The member has just linked the broker, sees an empty account and deletes it, while the sync writes its first trade. The trade was left
    in an account that was gone. Now the answer is the one that an account with trades always gives, and nothing is lost."""
    another()
    said, leaving, found_empty = [], [], threading.Event()
    stores, rests = trades_service.bulk_insert_trades, activities_store.at_rest

    def leave():
        try:
            said.append(accounts.delete_account("u1", broker.account))
        except accounts.AccountConflictError as e:
            said.append(e.payload)

    def at_rest(links):
        found_empty.set()                                    # and now it waits for the sync
        return rests(links)

    def while_they_come(*args, **kw):
        if not leaving:
            leaving.append(threading.Thread(target=leave, daemon=True))
            leaving[0].start()
            assert found_empty.wait(10)
        return stores(*args, **kw)
    monkeypatch.setattr(activities_store, "at_rest", at_rest)
    monkeypatch.setattr(trades_service, "bulk_insert_trades", while_they_come)
    broker.syncs(*_trip("r", 9, option=False, what=record), full=True)
    leaving[0].join(10)
    assert said == [{"openPositionCount": 0, "tradeCount": 1}]
    assert run("SELECT t.symbol FROM j2_trades t JOIN j2_accounts a ON a.id = t.account_id") == [{"symbol": "NVDA"}]
    assert accounts.delete_account("u1", broker.account, purge=True) and run("SELECT id FROM j2_trades") == []


# ── moved to another account ──────────────────────────────────────────────────

def _holds(one, *shares):
    """The broker's list of the shares in that account: the stock, how many, and what one cost."""
    balances.reconcile_positions("u1", one.ba, [{"symbol": {"symbol": {"symbol": stock, "raw_symbol": stock}}, "units": units, "price": price + 1,
                                                 "average_purchase_price": price} for stock, units, price in shares], [])


def _beside(trade):
    """A screenshot of it and the rules ticked for it. Returns the name they are filed under."""
    ref = trade_refs.trade_ref_for_row(trade)
    run("INSERT INTO j2_trade_attachments (id, user_id, trade_ref, filename, created_at) VALUES ('p1', 'u1', ?, 'p1.png', 'x')", ref)
    run("INSERT INTO j2_trade_adherence (user_id, trade_ref, checked_rule_ids, updated_at) VALUES ('u1', ?, '[\"r1\"]', 'x')", ref)
    return ref


def _filed_under():
    return [r["trade_ref"] for r in run("SELECT trade_ref FROM j2_trade_attachments UNION ALL SELECT trade_ref FROM j2_trade_adherence")]


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
@pytest.mark.parametrize("to", ("a broker linked before", "a broker linked since", "no broker"))
def test_trades_moved_to_another_account_stay_there(broker, option, to):  # noqa: F811
    """The member deletes one of two accounts and has its trades moved to the other. The broker of that one did not know them: its next sync
    deleted them, and gave what was written on them to a trade of its own. What is moved is the member's own now, and nobody takes it away."""
    two = None if to == "no broker" else Broker(snap_id="S2", number="2")
    goes, stays = (two, broker) if to == "a broker linked before" else (broker, two)
    target, rows = stays.account if stays else another(), goes.options if option else goes.shares
    goes.syncs(*_trip("g", 5, option=option, what=record, sold=7.0), full=True)
    trade, = rows()
    write_on(trade, setup="Flag", notes="my best one")
    review(trade)
    moved = {**rows()[0], "account_id": target, "source": "moved"}
    accounts.move_all_to("u1", goes.account, target)
    assert accounts.delete_account("u1", goes.account)
    goes.account = target
    if stays:      # it has another trade in the same thing on the same day
        stays.syncs(*_trip("s", 5, option=option, what=record, units=3, sold=6.0), full=True)
        stays.syncs()
        assert [(t["setup"], t["notes"]) for t in rows() if t["id"] != trade["id"]] == [(None, None)] and moved in rows()
        stays.disconnects(purge_trades=True)
    assert rows() == [moved] and reviews() == {(trade["id"], "held too long")}


def test_a_moved_trade_has_what_is_filed_beside_it_until_its_member_deletes_it(broker):  # noqa: F811
    """Its screenshots and ticked rules are filed under the name that the broker gave it, and its page shows the broker's fills, also when the
    broker is linked again and they came over another link by then. No sync brings it back, so deleting it is for good."""
    broker.syncs(*_trip("g", 5, option=False, what=record), full=True)
    trade, = broker.shares()
    ref, page = _beside(trade), trades_service.get_trade_detail("u1", trade["id"])
    stays = Broker(snap_id="S2", number="2")
    accounts.move_all_to("u1", broker.account, stays.account)
    assert accounts.delete_account("u1", broker.account)
    stays.syncs(*_trip("s", 5, option=False, what=record, stock="AMD"), full=True)
    broker.link()
    broker.syncs(full=True)
    now = trades_service.get_trade_detail("u1", trade["id"])
    assert (now["tradeRef"], now["brokerActivities"]) == (ref, page["brokerActivities"]) and len(now["brokerActivities"]) == 2
    assert _filed_under() == [ref, ref]
    assert trades_service.delete_trade("u1", trade["id"]) and _filed_under() == []


@pytest.mark.parametrize("units", (10, -10), ids=("long", "short"))
def test_open_shares_that_were_moved_are_no_brokers_either(broker, monkeypatch, units):  # noqa: F811
    """A broker names no stop, and the entry price stands for "none" on a broker's row alone: on one of the member's own it would be a stop at
    what they had paid, and a mail would say that it is reached. Neither broker's list of holdings changes it: the other one does not have it,
    and its own comes once more when the account could not be deleted."""
    two, stop = Broker(snap_id="S2", number="2"), 45.0 if units > 0 else 55.0
    _holds(broker, ("AMD", units, 50.0), ("NVDA", units, 100.0))
    run("UPDATE j2_positions SET stop_price = ? WHERE symbol = 'AMD'", stop)
    accounts.move_all_to("u1", broker.account, two.account)
    for _ in range(2):
        _holds(two, ("TSLA", units, 30.0))
        _holds(broker, ("NVDA", 2 * units, 90.0))
    name = "Schwab ••2"
    assert everywhere("source", "shares", "entry_price", "stop_price", "broker_price", table="j2_positions") == [
        (name, "AMD", "moved", 10, 50.0, stop, None), (name, "NVDA", "moved", 10, 100.0, 0, None), (name, "TSLA", "broker", 10, 30.0, 30.0, 31.0)]
    run("CREATE TABLE watchlists (id, user_id)"), run("CREATE TABLE watchlist_items (watchlist_id, sym)")
    member, prices = engine._bulk_load_user_contexts()["u1"], {"live_prices": {"AMD": 50.0, "NVDA": 100.0, "TSLA": 30.0}}
    assert len(member["positions"]) == 3 and rules.rule_stop_watch(prices, member) == []
    monkeypatch.setattr(position_risk_projection._rollout, "cohort_user_ids", lambda _which: ["u1"])
    # The rule that is to follow it sees the same, and is told besides which stops the member moved.
    assert position_risk_projection.project_cohort_positions() == {"u1": [{**p, "stop_moved": False} for p in member["positions"]]}


def _trades_at_six(monkeypatch):
    monkeypatch.setattr(option_marks, "_snapshot_for", lambda *_a: {"day": {"close": 6.0, "previous_close": 5.5}})
    monkeypatch.setattr(option_marks, "_bars_for", lambda *_a, **_k: [])
    monkeypatch.setattr(option_marks, "_quotes_until", lambda *_a: [])


@pytest.mark.parametrize("told", ("by its record", "by the list alone"))
def test_an_open_option_that_was_moved_stays_open_until_its_member_ends_it(broker, monkeypatch, told):  # noqa: F811
    """The other broker's list does not name it, which is how one looks that was sold. It is worth what the market says, as before."""
    two = Broker(snap_id="S2", number="2")
    if told == "by its record":
        _held(broker, CALL)
    _lists(broker, _holding(CALL, average=3.0))
    option, = broker.options()
    accounts.move_all_to("u1", broker.account, two.account)
    assert accounts.delete_account("u1", broker.account)
    _trades_at_six(monkeypatch)

    def goes_on():
        two.syncs()
        _lists(two, _holding({**CALL, "strike_price": 300.0}))
        return next(t for t in two.options() if t["id"] == option["id"])
    now = goes_on()
    assert (now["status"], now["qty"], now["broker_current_value"]) == ("open", 2, None)
    assert option_marks.get_option_marks("u1", two.account)[option["id"]]["currentValue"] == 1200.0
    options_service.close_strategy("u1", option["id"], {"exitPrices": {"0": 5.0}, "exitDate": on(1), "status": "closed"})
    now = goes_on()
    assert (now["status"], now["pnl_dollar"]) == ("closed", 400.0)


def test_a_moved_option_that_has_run_out_is_worth_nothing(broker, monkeypatch):  # noqa: F811
    """No broker's list says so any more. It went on at its last price for as long as the contract's last days are found, and then had none."""
    main = another("Main")
    _held(broker, CALL)
    _lists(broker, _holding(CALL, average=3.0))
    option, = broker.options()
    accounts.move_all_to("u1", broker.account, main)
    _trades_at_six(monkeypatch)

    def worth():
        now, = options_service.list_strategies("u1", account_id=main)
        return option_marks.get_option_marks("u1").get(option["id"], {}).get("currentValue"), now["brokerCurrentValue"]
    assert worth() == (1200.0, None)
    run("UPDATE j2_option_legs SET expiration = ?", on(2))
    assert worth() == (None, 0)
    options_service.mark_expired("u1", option["id"])
    assert [(o["status"], o["pnl_dollar"], o["broker_current_value"]) for o in run("SELECT * FROM j2_option_strategies")] == [("expired", -600.0, None)]


def test_moved_in_two_goes_nothing_is_there_twice(broker):  # noqa: F811
    """A sync writes a trade between the move and the deletion: the account stays, and the member is asked to try again. The broker is still
    linked then, and its records name what was moved: it is not brought once more, and stays as it was moved."""
    main = another("Main")
    broker.looks(*_trip("a", 5, option=False, stock="AMD"), *_trip("o", 5))
    _holds(broker, ("TSLA", 10, 100.0))
    accounts.move_all_to("u1", broker.account, main)
    broker.looks(*_trip("late", 4, option=False, stock="AMD"))      # not booked within three days: it goes, and waits for its record
    write_on(broker.shares()[0], notes="about the other one")
    broker.syncs(*_trip("a", 5, option=False, what=record, when=day, stock="AMD", fee=1.0), *_trip("o", 5, what=record, when=day, fee=1.0),
                 *_trip("n", 3, option=False, what=record))
    _holds(broker, ("TSLA", 12, 101.0))
    with pytest.raises(accounts.AccountConflictError) as said:
        accounts.delete_account("u1", broker.account)
    assert said.value.payload == {"openPositionCount": 0, "tradeCount": 1}
    accounts.move_all_to("u1", broker.account, main)
    assert accounts.delete_account("u1", broker.account)
    assert everywhere("fees", "notes") == [("Main", "AMD", 0, None), ("Main", "NVDA", 0, None)]
    assert everywhere("fees", table="j2_option_strategies") == [("Main", "NVDA", 0)]
    assert everywhere("shares", "entry_price", table="j2_positions") == [("Main", "TSLA", 10, 100.0)]


def test_a_move_waits_for_the_sync_that_is_writing(broker, monkeypatch):  # noqa: F811
    """A long history is written in portions, and others are let in between. The member who moved the trades and deleted the account just then
    was told to try again, as often as they tried, until the last portion was in."""
    main, said, leaving = another("Main"), [], []

    def leave():
        try:
            said.append((accounts.move_all_to("u1", broker.account, main)["movedTrades"], accounts.delete_account("u1", broker.account)))
        except accounts.AccountConflictError as e:
            said.append(e.payload)

    def between(_seconds):
        if not leaving and broker.shares():
            leaving.append(threading.Thread(target=leave, daemon=True))
            leaving[0].start()
            leaving[0].join(0.5)
    monkeypatch.setattr(activities_store, "PORTION", 1)
    monkeypatch.setattr(activities_store, "time", SimpleNamespace(sleep=between))
    trips = [_trip(stock, back, option=False, what=record, stock=stock) for stock, back in (("AMD", 9), ("NVDA", 10), ("TSLA", 11))]
    with contextlib.suppress(sync.BrokerAccountNotFound):      # the account may be gone before the sync has asked for the holdings
        broker.syncs(*(r for trip in trips for r in trip), full=True)
    leaving[0].join(10)
    assert said == [(3, True)] and [r[:2] for r in everywhere("id")] == [("Main", "AMD"), ("Main", "NVDA"), ("Main", "TSLA")]


def test_a_moved_trade_that_its_broker_sends_again_is_asked_about_like_a_typed_one(broker):  # noqa: F811
    """The broker is linked again, and all that it ever sent comes once more. "The same trade?" is the member's to say, and the one that is
    left has what the moved one had."""
    main = another("Main")
    broker.syncs(*_trip("g", 5, option=False, what=record), full=True)
    trade, = broker.shares()
    write_on(trade, setup="Flag", notes="the plan", original_stop=2.5)
    review(trade)
    _beside(trade)
    accounts.move_all_to("u1", broker.account, main)
    assert accounts.delete_account("u1", broker.account)
    broker.link()
    broker.syncs(full=True)
    flag, = dedup.list_flags("u1")
    assert (flag["manual"]["id"], [flag["broker"]["id"]]) == (trade["id"], [t["id"] for t in broker.shares()])
    dedup.resolve_flag("u1", flag["id"], "merge")
    broker.syncs(full=True)
    now, = run("SELECT * FROM j2_trades")
    assert (now["account_id"], now["source"], now["setup"], now["notes"], now["original_stop"]) == (broker.account, "broker", "Flag", "the plan", 2.5)
    assert reviews() == {(now["id"], "held too long")} and _filed_under() == [trade_refs.trade_ref_for_row(now)] * 2


def test_the_same_idea_in_two_accounts_is_two_trades(broker):  # noqa: F811
    """A trade typed in that looks much like the broker's is most likely the same one. One that another broker sent is not: a member who trades
    alike in two accounts would be asked about every trade once the one is moved into the other, and "Keep one" would take a real one away."""
    two = Broker(snap_id="S2", number="2")
    broker.syncs(*_trip("a", 5, option=False, what=record), full=True)
    accounts.move_all_to("u1", broker.account, two.account)
    two.syncs(*_trip("b", 5, option=False, what=record, sold=5.01), full=True)
    assert len(everywhere("id")) == 2 and dedup.list_flags("u1") == []


def test_a_question_asked_before_the_move_is_still_answered_after_it(broker):  # noqa: F811
    main = another("Main")
    broker.syncs(*_trip("g", 5, option=False, what=record), full=True)
    theirs, = broker.shares()
    typed = {**theirs, "id": "typed", "account_id": main, "source": None, "external_id": None, "notes": "typed in that evening"}
    run(f"INSERT INTO j2_trades ({', '.join(typed)}) VALUES ({', '.join('?' * len(typed))})", *typed.values())
    dedup.scan_for_duplicates("u1")
    accounts.move_all_to("u1", broker.account, main)
    flag, = dedup.list_flags("u1")
    dedup.resolve_flag("u1", flag["id"], "merge")
    assert everywhere("notes", "external_id") == [("Main", "NVDA", "typed in that evening", theirs["external_id"])]


def _once_more(trade, how, account, **otherwise):
    """The member logs that trade as well: typed in, or out of a file of theirs, both with the days alone."""
    mine = {"symbol": trade["symbol"], "side": trade["side"], "shares": trade["shares"], "entryPrice": trade["entry_price"], "accountId": account,
            "exitPrice": trade["exit_price"], "entryDate": f"{trade['entry_date'][:10]}T00:00:00Z", "exitDate": f"{trade['exit_date'][:10]}T00:00:00Z",
            "fees": 0, "notes": "from my own list", **otherwise}
    if how == "typed in":
        trades_service.create_trade_manual("u1", mine, accounts.get_account_settings("u1", account))
    else:
        trades_service.assign_csv_external_ids([mine])
        trades_service.bulk_insert_trades("u1", [mine], accounts.get_account_settings("u1", account), account_id=account, source="csv")
    dedup.scan_for_duplicates("u1")


@pytest.mark.parametrize("how", ("typed in", "from a file"))
def test_a_moved_trade_that_the_member_logs_as_well_is_asked_about(broker, how):  # noqa: F811
    """They moved the broker's trades to "Main" and deleted the account. Weeks later they type one of them in, or import a file that has it: both
    counted, and nobody asked. "Keep one" keeps the one that the broker sent, where it is now, with what was written on either. Only the very
    same numbers are asked about."""
    main = another("Main")
    broker.syncs(*_trip("g", 5, option=False, what=record), full=True)
    trade, = broker.shares()
    write_on(trade, setup="Flag")
    accounts.move_all_to("u1", broker.account, main)
    assert accounts.delete_account("u1", broker.account)
    _once_more(trade, how, main, exitPrice=trade["exit_price"] + 0.02)
    assert dedup.list_flags("u1") == []
    _once_more(trade, how, main)
    flag, = dedup.list_flags("u1")
    assert flag["manual"]["source"] != "moved" and flag["broker"]["id"] == trade["id"]
    dedup.resolve_flag("u1", flag["id"], "merge")
    now, _other = sorted(run("SELECT * FROM j2_trades"), key=lambda t: t["exit_price"])
    assert (now["account_id"], now["source"], now["external_id"], now["setup"], now["notes"]) == (
        main, "moved", trade["external_id"], "Flag", "from my own list")


def test_what_was_answered_about_a_moved_trade_is_not_asked_again(broker):  # noqa: F811
    """Its broker was linked again and sent it once more: "Keep both", said the member. Then they typed it in, wrote a review of that one, and
    kept one of the two. It goes by the id of the typed one from then on, and is the same trade."""
    main = another("Main")
    broker.syncs(*_trip("g", 5, option=False, what=record), full=True)
    trade, = broker.shares()
    accounts.move_all_to("u1", broker.account, main)
    assert accounts.delete_account("u1", broker.account)
    broker.link()
    broker.syncs(full=True)
    dedup.resolve_flag("u1", dedup.list_flags("u1")[0]["id"], "dismiss")
    _once_more(trade, "typed in", main)
    typed, = run("SELECT * FROM j2_trades WHERE source IS NULL")
    review(typed)
    flag, = [f for f in dedup.list_flags("u1") if f["broker"]["id"] == trade["id"]]
    dedup.resolve_flag("u1", flag["id"], "merge")
    dedup.scan_for_duplicates("u1")
    assert dedup.list_flags("u1") == [] and sorted(t["source"] for t in run("SELECT * FROM j2_trades")) == ["broker", "moved"]


# ── one account at the broker, two here ───────────────────────────────────────

HELD = {**CALL, "strike_price": 300.0}


def _is_held(one):
    _holds(one, ("TSLA", 10, 100.0))
    _lists(one, _holding(HELD, average=3.0))


def _has_the_history(one, ident, *more):
    """A share trade, an option trade, an option that is still held, and ten shares of another stock."""
    one.syncs(*_trip(ident + "s", 5, option=False, what=record), *_trip(ident + "o", 5, what=record),
              record(ident + "h", "OPEN", 2, 3.0, at(4), contract=HELD), *more, full=True)
    _is_held(one)


def _in_the_journal(*words):
    """The trades, the option trades, and the positions that are open."""
    return [[r[2:] for r in everywhere(*words, table=table)] for table in ("j2_trades", "j2_option_strategies")] + [
        [tuple(r.values()) for r in run(f"SELECT {', '.join(words)} FROM j2_positions WHERE closed_at IS NULL")]]


@pytest.mark.parametrize("left", ("its connection broke", "it was disconnected"))
@pytest.mark.parametrize("on", ("the old one", "the second", "both"))
def test_two_accounts_that_are_one_at_the_broker_become_one(broker, left, on):  # noqa: F811
    """The broker was connected anew and SnapTrade gave the account another id: it is a second one here, "(2)", with the whole history once more.
    The member moves what the old one has into it, and deletes the old one. Everything stood there twice for good. Now it is there once, with
    what was written on either, and the sync goes on with it."""
    _has_the_history(broker, "a")
    second = Broker(snap_id="S2")
    if left == "it was disconnected":
        run("DELETE FROM j2_broker_activities"), run("DELETE FROM j2_broker_accounts WHERE id = ?", broker.ba["id"])
    _has_the_history(second, "b")
    for one, setup, notes in ((broker, "Flag", "the plan"), (second, "Breakout", "held too long")):
        for table in ("j2_trades", "j2_option_strategies", "j2_positions") if on in ("both", "the old one" if one is broker else "the second") else ():
            run(f"UPDATE {table} SET setup = ?, notes = ? WHERE account_id = ?", setup, notes, one.account)
    review(broker.shares()[0])
    accounts.move_all_to("u1", broker.account, second.account)
    assert accounts.delete_account("u1", broker.account)
    said = ("broker", "Flag", "the plan") if on == "the old one" else ("broker", "Breakout", "held too long")
    said = said if on != "both" else (*said[:2], "held too long\n\nthe plan")
    for _ in range(2):
        assert _in_the_journal("source", "setup", "notes") == [[said], [said, said], [said]]
        assert reviews() == {(second.shares()[0]["id"], "held too long")}
        second.syncs()
        _is_held(second)


def _written_on_both(first, second):
    for one, *words, since in ((first, "Flag", "the plan", 90, at(8)), (second, "Breakout", "held too long", 95, at(2))):
        run("UPDATE j2_positions SET setup = ?, notes = ?, stop_price = ?, created_at = ?, updated_at = ? WHERE account_id = ?", *words, since, since, one.account)


@pytest.mark.parametrize("named", (False, True), ids=("no note names one", "a note names the second"))
def test_what_is_on_both_open_positions_goes_to_the_trade(broker, named):  # noqa: F811
    """The same ten shares stood open in both accounts, and the member had written on both. When they were sold, the trade had what was on the
    old one, and what the member had read on the position until then was gone."""
    second = Broker(snap_id="S2")
    for one in (broker, second):
        one.syncs(record(f"b{one.account}", "BUY", 10, 100.0, at(9)), full=True)
        _holds(one, ("NVDA", 10, 100.0))
    _written_on_both(broker, second)
    seconds, = run("SELECT id FROM j2_positions WHERE account_id = ?", second.account)
    if named:
        run("INSERT INTO j2_note_embeds (note_id, user_id, position, widget_id, symbol, trade_ref, trade_ref_type) VALUES ('n1', 'u1', 0, 'w1', 'NVDA', ?, 'position')", seconds["id"])
    accounts.move_all_to("u1", broker.account, second.account)
    assert accounts.delete_account("u1", broker.account)
    _holds(second, ("NVDA", 10, 100.0))
    words = ("Breakout", "held too long\n\nthe plan", 95)
    held, = run("SELECT * FROM j2_positions")
    assert (held["setup"], held["notes"], held["stop_price"]) == words and (held["id"] == seconds["id"]) == named
    second.syncs(record("s", "SELL", 10, 120.0, at(1)))
    _holds(second)
    assert [(t["setup"], t["notes"], t["original_stop"]) for t in second.shares()] == [words]


def test_the_position_has_the_numbers_of_the_second_account(broker):  # noqa: F811
    """Ten more were bought while the connection of the old one was broken, and the member raised their stop to the price of the first ten. On
    the row of the old one, which goes on, a stop at that price would stand for none, and the broker's next list would have taken it away."""
    second = Broker(snap_id="S2")
    broker.syncs(record("b1", "BUY", 10, 100.0, at(9)), full=True)
    _holds(broker, ("NVDA", 10, 100.0))
    second.syncs(record("b2", "BUY", 10, 100.0, at(9)), record("c2", "BUY", 10, 110.0, at(4)), full=True)
    _holds(second, ("NVDA", 20, 105.0))
    _written_on_both(broker, second)
    run("UPDATE j2_positions SET stop_price = 100 WHERE account_id = ?", second.account)
    accounts.move_all_to("u1", broker.account, second.account)
    assert accounts.delete_account("u1", broker.account)
    for _ in range(2):
        assert [(p["shares"], p["entry_price"], p["stop_price"], p["notes"]) for p in run("SELECT * FROM j2_positions")] == [(20, 105, 100, "held too long\n\nthe plan")]
        _holds(second, ("NVDA", 20, 105.0))


def test_what_the_second_account_holds_was_bought_after_the_first_was_sold(broker):  # noqa: F811
    """The connection of the old one was broken for days when its ten shares were sold and five bought again. What was written on the ten is
    about their trade, and what was written on the five is about the five, also when those are sold."""
    second = Broker(snap_id="S2")
    broker.syncs(record("b1", "BUY", 10, 100.0, at(9)), full=True)
    _holds(broker, ("NVDA", 10, 100.0))
    second.syncs(record("b2", "BUY", 10, 100.0, at(9)), record("s2", "SELL", 10, 120.0, at(5)), record("b3", "BUY", 5, 130.0, at(3)), full=True)
    _holds(second, ("NVDA", 5, 130.0))
    _written_on_both(broker, second)
    accounts.move_all_to("u1", broker.account, second.account)
    assert accounts.delete_account("u1", broker.account)
    second.syncs()
    _holds(second, ("NVDA", 5, 130.0))
    second.syncs(record("s3", "SELL", 5, 140.0, at(1)))
    _holds(second)
    assert sorted((t["entry_price"], t["setup"], t["notes"]) for t in second.shares()) == [(100.0, "Flag", "the plan"), (130.0, "Breakout", "held too long")]


@pytest.mark.parametrize("told", ("by its record", "by the list alone"))
def test_what_the_old_account_still_holds_was_sold_since(broker, told):  # noqa: F811
    """Its connection had been broken for days when the shares and the option were sold. What was written on them is about the trades that the
    second account has of them by now, and they are not held any more."""
    broker.syncs(record("b", "BUY", 10, 100.0, at(9)), *[record("h", "OPEN", 2, 3.0, at(9), contract=HELD)] if told == "by its record" else [], full=True)
    _holds(broker, ("NVDA", 10, 100.0))
    _lists(broker, _holding(HELD, average=3.0))
    run("UPDATE j2_positions SET setup = 'Flag', notes = 'the plan', created_at = ?, updated_at = ?", at(8), at(8))
    run("UPDATE j2_option_strategies SET setup = 'Flag', notes = 'the plan', entry_date = ?", at(9 if told == "by its record" else 8))
    second = Broker(snap_id="S2")
    second.syncs(record("b2", "BUY", 10, 100.0, at(9)), record("s2", "SELL", 10, 120.0, at(3)), record("h2", "OPEN", 2, 3.0, at(9), contract=HELD),
                 record("c2", "CLOSE", 2, 5.0, at(3), contract=HELD), full=True)
    accounts.move_all_to("u1", broker.account, second.account)
    assert accounts.delete_account("u1", broker.account)
    second.syncs()
    _holds(second), _lists(second)
    assert _in_the_journal("source", "setup", "notes") == [[("broker", "Flag", "the plan")], [("broker", "Flag", "the plan")], []]
    assert [o["status"] for o in second.options()] == ["closed"]


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
def test_what_the_second_account_does_not_know_is_kept(broker, option):  # noqa: F811
    """Its history may come later: then the trade is that one, with what was written on it. Another trade of that day is another trade: the one
    with the member's words is their own from now on, and no sync takes it away."""
    broker.syncs(*_trip("a", 5, option=option, what=record), *_trip("b", 9, option=option, what=record), full=True)
    rows, trades = (broker.options, "j2_option_strategies") if option else (broker.shares, "j2_trades")
    for trade in rows():
        write_on(trade, notes=f"sold on {(trade.get('exit_date') or trade.get('closed_at'))[:10]}")
    second = Broker(snap_id="S2")
    second.syncs(*_trip("c", 5, option=option, what=record, sold=6.0), full=True)
    accounts.move_all_to("u1", broker.account, second.account)
    assert accounts.delete_account("u1", broker.account)
    second.syncs(*_trip("d", 9, option=option, what=record), full=True)
    assert sorted((r[2:] for r in everywhere("source", "notes", table=trades)), key=str) == [
        ("broker", f"sold on {at(9)[:10]}"), ("broker", None), ("moved", f"sold on {at(5)[:10]}")]


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
def test_what_was_bought_before_the_history_of_the_second_account_is_kept(broker, option):  # noqa: F811
    """The old account knew two purchases, and both were sold on one day. The history of the new connection does not go back to the first one. The trade
    with it was taken for a second one of the other, and went with its result."""
    opened, closed, cost, got = ("OPEN", "CLOSE", 3.0, 6.0) if option else ("BUY", "SELL", 50.0, 100.0)
    late = [("b", opened, 1, cost + 1, at(30)), ("s", closed, 1, got, at(5, "10:30")), ("t", closed, 1, got + 1, at(5, "11:30"))]
    broker.syncs(record("a", opened, 1, cost, at(50)), *(record(*x) for x in late), full=True)
    second = Broker(snap_id="S2")
    second.syncs(*(record(x[0] + "2", *x[1:]) for x in late), full=True)
    accounts.move_all_to("u1", broker.account, second.account)
    assert accounts.delete_account("u1", broker.account)
    for _ in range(2):
        second.syncs()
        assert sorted((t["entry_price"], t["source"]) for t in (second.options() if option else second.shares())) == [(cost, "moved"), (cost + 1, "broker")]


@pytest.mark.parametrize("told", ("by its record", "by the list alone"))
def test_moved_before_the_second_account_has_its_first_trades(broker, told):  # noqa: F811
    """The broker is connected anew, and the member moves the old account into "(2)" at once. The option that is still held became the member's own, and
    stood there twice from the first sync of "(2)" on."""
    def comes(one, ident, *more):
        one.syncs(*_trip(ident, 5, option=False, what=record), *[record(ident + "h", "OPEN", 2, 3.0, at(4), contract=HELD)] if told == "by its record" else [],
                  *more, full=True)
    comes(broker, "a"), _is_held(broker)
    for table in ("j2_trades", "j2_option_strategies", "j2_positions"):
        run(f"UPDATE {table} SET notes = 'the plan'")
    second = Broker(snap_id="S2")
    accounts.move_all_to("u1", broker.account, second.account)
    assert accounts.delete_account("u1", broker.account)
    for _ in range(2):
        comes(second, "b"), _is_held(second)
        assert _in_the_journal("source", "notes") == [[("broker", "the plan")]] * 3
    if told == "by its record":      # the list has first named it a moment ago, so no sale of yesterday is its own
        comes(second, "b", record("c", "CLOSE", 2, 4.0, at(1), contract=HELD)), _lists(second)
        assert [(o["status"], o["notes"]) for o in second.options()] == [("closed", "the plan")]


def test_put_together_in_two_goes_nothing_is_there_twice(broker):  # noqa: F811
    """The old one was still linked, and a trade came between the move and the deletion: the member is asked to try again. Its sync went on
    until then, and found the names of its positions taken."""
    _has_the_history(broker, "a", *_trip("x", 7, option=False, what=record, stock="AMD"))
    second = Broker(snap_id="S2")
    _has_the_history(second, "b")
    run("UPDATE j2_trades SET notes = 'the plan' WHERE account_id = ?", broker.account)
    accounts.move_all_to("u1", broker.account, second.account)
    broker.syncs(*_trip("y", 1, option=False, what=record, stock="AMD"), full=True)
    _is_held(broker)
    with pytest.raises(accounts.AccountConflictError):
        accounts.delete_account("u1", broker.account)
    accounts.move_all_to("u1", broker.account, second.account)
    assert accounts.delete_account("u1", broker.account)
    second.syncs(*_trip("z", 1, option=False, what=record, stock="AMD"))
    _is_held(second)
    assert _in_the_journal("source", "notes") == [
        [("broker", "the plan"), ("broker", None), ("broker", "the plan")], [("broker", None)] * 2, [("broker", None)]]


def _boards(conn):
    """How the rows of a member's own boards say that they were logged."""
    today, rows = datetime.now(timezone.utc).date(), []
    for source, measure in (("closed_trades", "net_pnl"), ("open_positions", "open_positions"), ("trading_days", "avg_day_pnl")):
        asked = board_plan.validate_plan({"v": 1, "source": source, "measures": [{"key": measure}], "range": {"token": "last_30d"}},
                                         board_sources.CATALOG)
        rows += board_sources.scan(conn, asked, {}, board_plan.resolve_range(asked["range"], today), "u1", today=today).rows
    return [r["origin"] for r in rows if "origin" in r]


def test_a_moved_trade_still_counts_as_one_that_a_broker_sent(broker):  # noqa: F811
    """A shared page says how many trades came from a broker, and a board how each was logged. Two legs closed in one minute are one trade to the
    rules about pace. The coach asks for no plan that an import cannot have, the plan's page offers its setup, the journal asks for one; and
    of two trades of one moment the same one comes first in every list."""
    main = another("Main")
    broker.syncs(*_trip("a", 5, option=False, what=record, stock="AMD"), *_trip("n", 5, option=False, what=record),
                 *_trip("c1", 5, what=record), *_trip("c2", 5, what=record, contract={**CALL, "strike_price": 210.0}), full=True)
    _holds(broker, ("TSLA", 10, 100.0))
    for t, own in zip(sorted(broker.shares(), key=lambda t: t["external_id"]), ("2", "1")):
        write_on(t, id=own)
    ref = _beside(run("SELECT * FROM j2_trades WHERE id = '1'")[0])
    run("INSERT INTO j2_trade_plan_links (user_id, trade_ref, symbol, source_kind, match_tier, plan_json, matched_at) "
        "VALUES ('u1', ?, 'X', 'verdict', 'verdict', ?, 'x')", ref, json.dumps({"entry": 3.0, "stop": 2.5, "setup": "Breakout"}))
    run("CREATE TABLE users (id, display_name)"), run("INSERT INTO users VALUES ('u1', 'Sam')")
    token, now = public_profile.create_or_rotate("u1")["token"], datetime.now(timezone.utc)

    def says(account):
        with contextlib.closing(auth_db.get_connection()) as conn:
            ended = account_results.closed_results(conn, "u1", account)
            grade = plan_grading.grade_payload(conn, "u1", conn.execute("SELECT * FROM j2_trades WHERE id = '1'").fetchone())
            return {
                "the shared page": public_profile.track_record(token, conn)["stats"]["brokerTradeCount"],
                "the boards": _boards(conn),
                "a note's board": notebook_widgets.origin([r["source"] for r in conn.execute("SELECT source FROM j2_trades")]),
                "pace": (len(ended), len(account_results.closings(ended))),
                "the coach": [t["imported"] for t in coach_data_assembler._trades_in_range(conn, "u1", account, now - timedelta(days=30), now)],
                "the plan": (grade["setupChip"], "stop_from_plan" in grade["labels"]),
                "to be given a setup": (broker_sync.unreviewed_imports({"id": "u1"})["total"],
                                        overview.get_overview(user_id="u1", account_id=account, conn=conn)["broker_unreviewed_count"]),
                "the order": [r["id"] for r in conn.execute(f"SELECT id FROM j2_trades ORDER BY {filters.close_order()}")],
            }
    was = says(broker.account)
    assert was["the order"] == ["2", "1"] and was["the boards"] == ["broker"] * 6 and was["pace"] == (4, 3)
    assert was["the plan"] == ({"setup": "Breakout"}, True)
    accounts.move_all_to("u1", broker.account, main)
    assert says(main) == was


# ── linked again ──────────────────────────────────────────────────────────────

@pytest.mark.parametrize("name, unknown", (("Swing", "never"), ("Swing", "until it left"), (None, "when it came back")),
                         ids=("renamed", "renamed, and linked before we kept the broker's name", "left before we kept it, not renamed"))
def test_a_renamed_account_is_the_same_one_when_its_broker_is_linked_again(broker, name, unknown):  # noqa: F811
    """SnapTrade forgets who disconnects, and gives the account another id. What was compared then was the name it bears here: one that the
    member had renamed became a second account, with every trade once more and nothing written on them."""
    broker.syncs(*_trip("b", 9, option=False, what=record), full=True)
    write_on(broker.shares()[0], setup="Breakout")
    if name:
        accounts.update_account("u1", broker.account, {"name": name})
    if unknown == "until it left":
        run("UPDATE j2_accounts SET broker_label = NULL")
    was = broker.account
    broker.disconnects()
    if unknown == "when it came back":
        run("UPDATE j2_accounts SET broker_label = NULL")
    connections.save_broker_user("u1", "snap-again", "secret")
    broker.snap_id = "S2"
    broker.link()
    broker.syncs(full=True)
    assert everywhere("setup") == [(name or "Schwab ••1", "NVDA", "Breakout")] and broker.account == was


def test_two_accounts_with_the_same_last_digits_are_both_found_again(broker):  # noqa: F811
    """The second one is "Schwab ••1 (2)" here, which is no broker's name for it either: it became a third."""
    second = Broker(snap_id="S9")
    for one, stock in ((broker, "AMD"), (second, "NVDA")):
        one.syncs(*_trip(stock, 9, option=False, what=record, stock=stock), full=True)
        write_on(one.shares()[0], notes=f"my {stock}")
    broker.history = broker.links_again("S2")
    second.snap_id = "S8"
    second.link()
    broker.syncs(full=True), second.syncs(full=True)
    assert everywhere("notes") == [("Schwab ••1", "AMD", "my AMD"), ("Schwab ••1 (2)", "NVDA", "my NVDA")]


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
@pytest.mark.parametrize("moved", (False, True), ids=("deleted with them", "they were moved before"))
def test_an_account_was_deleted_and_its_trades_come_again_with_its_broker(broker, option, moved):  # noqa: F811
    """The member deletes the account, to begin anew or because its trades are in another one now, and links the broker again. What the broker
    sent before was still known, so it counted as seen: the broker was connected, and none of the earlier trades ever came."""
    main, rows = another("Main"), broker.options if option else broker.shares
    broker.syncs(*_trip("r", 5, option=option, what=record), full=True)
    result, = [t["pnl_dollar"] for t in rows()]
    if moved:
        accounts.move_all_to("u1", broker.account, main)
    accounts.delete_account("u1", broker.account, purge=True)
    broker.link()
    broker.syncs(full=True)
    assert [t["pnl_dollar"] for t in rows()] == [result]
    was = rows()
    broker.syncs(full=True)
    assert rows() == was


@pytest.mark.parametrize("first", (False, True), ids=("deleted", "disconnected, then deleted"))
def test_the_fills_of_the_day_come_again_too(broker, first):  # noqa: F811
    another()
    broker.looks(*_trip("o", 1))
    if first:
        broker.disconnects()
        connections.save_broker_user("u1", "snap-again", "secret")
    accounts.delete_account("u1", broker.account, purge=True)
    broker.link()
    broker.looks(*_trip("o", 1))
    assert len(broker.options()) == 1


def _asks_for_the_accounts(connection=None):
    """What the page with the connections asks for: two accounts at one broker, and one at another. Returns those that are linked then."""
    named = [{"id": ident, "name": theirs, "number": "1", "institution_name": theirs, "brokerage_authorization": f"at {theirs}"}
             for ident, theirs in (("S1", "Schwab"), ("S2", "Schwab"), ("S3", "Webull"))]
    snap.configure(_Group(account_information=_Group(list_user_accounts=lambda **_kw: _Say(named))))
    return [a["snaptradeAccountId"] for a in asyncio.run(broker_sync.refresh_accounts({"id": "u1"}, connection=connection))["accounts"]]


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
@pytest.mark.parametrize("moved", (False, True), ids=("deleted with them", "they were moved before"))
def test_an_account_that_was_deleted_does_not_come_back_by_itself(broker, option, moved):  # noqa: F811
    """Its broker is still connected, and SnapTrade goes on naming it. The page with the connections asked for it as soon as it was opened, and
    so did whatever looked for another account: it was there again, with every trade. Now it comes when its member connects that very broker
    again, in the window of its connection or after a disconnect."""
    main, rows, table = another("Main"), broker.options if option else broker.shares, "j2_option_strategies" if option else "j2_trades"
    broker.syncs(*_trip("g", 5, option=option, what=record), full=True)

    def deletes_it():
        if moved:
            accounts.move_all_to("u1", broker.account, main)
        accounts.delete_account("u1", broker.account, purge=True)
    deletes_it()
    left = everywhere("source", table=table)
    assert _asks_for_the_accounts() == _asks_for_the_accounts("at Webull") == ["S2", "S3"]
    assert service.status("u1")["accountsDeletedHere"] == 1 and everywhere("source", table=table) == left
    assert _asks_for_the_accounts("at Schwab") == _asks_for_the_accounts() == ["S1", "S2", "S3"]
    broker.link()
    broker.syncs(full=True)
    assert len(rows()) == 1 and service.status("u1")["accountsDeletedHere"] == 0
    deletes_it()
    assert _asks_for_the_accounts() == ["S2", "S3"]
    broker.disconnects()
    connections.save_broker_user("u1", "snap-again", "secret")
    assert _asks_for_the_accounts() == ["S1", "S2", "S3"]


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
def test_trades_that_were_moved_by_the_version_before_do_not_come_a_second_time(broker, option):  # noqa: F811
    """It changed their account alone, and wrote down no link that was gone. When its broker was linked again, by the member or by the page, no
    trade from before came: each record counted as seen. So it stays for these. In the first night of this version all of them would have come
    once more, beside the ones that the member had moved and written on."""
    main, table = another("Main"), "j2_option_strategies" if option else "j2_trades"
    broker.syncs(*_trip("g", 30, option=option, what=record), full=True)
    trade, = broker.options() if option else broker.shares()
    write_on(trade, setup="Flag")
    run(f"UPDATE {table} SET account_id = ? WHERE account_id = ?", main, broker.account)
    run("DELETE FROM j2_broker_accounts"), run("DELETE FROM j2_accounts WHERE id = ?", broker.account)
    broker.link()
    broker.syncs(full=True)
    assert everywhere("setup", table=table) == [("Main", "NVDA", "Flag")]
    broker.syncs(*_trip("n", 3, option=option, what=record), full=True)
    assert everywhere("setup", table=table) == [("Main", "NVDA", "Flag"), ("Schwab ••1", "NVDA", None)]


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
@pytest.mark.parametrize("parts", (1, 2), ids=("in one go", "in two parts"))
@pytest.mark.parametrize("dated", (at, day), ids=("with the time", "with the day alone"))
def test_linked_again_on_the_evening_of_a_sale(broker, option, parts, dated):  # noqa: F811
    """What was sold that day, in one go or in two parts, has the member's words and a review. They disconnect that evening, keep the trades, and
    link the broker again: its history has the purchase, and the sales come in the night. Until then all of it was open again, and of the two
    parts one had the words of both for good."""
    first, then = ("OPEN", "CLOSE") if option else ("BUY", "SELL")
    rows = broker.options if option else broker.shares
    broker.syncs(record("b", first, 2, 3.0, dated(3)))
    sales = [(then, 2 // parts, 5.0 + i) for i in range(parts)]
    broker.looks(*[order(f"o{i}", *sale, at(1, f"1{i}:00")) for i, sale in enumerate(sales)])
    for t, (setup, notes) in zip(rows(), (("Flag", "sold too early"), ("Breakout", "let it run"))):
        write_on(t, setup=setup, notes=notes)
        review(t, f"a review: {notes}")

    def all_of_it():
        said = dict(reviews())
        return [(t["exit_price"], t["setup"], t["notes"], said.get(t["id"])) for t in rows()]
    was = all_of_it()
    assert [w[0] for w in was] == [5.0, 6.0][:parts] and None not in {x for w in was for x in w}
    history = broker.links_again()
    broker.syncs(*history, full=True)
    assert all_of_it() == was
    broker.syncs(*[record(f"r{i}", *sale, dated(1, f"1{i}:00") if dated is at else day(1)) for i, sale in enumerate(sales)])
    assert all_of_it() == was
    assert run("SELECT 1 FROM j2_broker_activities WHERE external_id LIKE 'intraday:%'") == []


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
def test_the_time_of_day_of_earlier_trades_stays_when_the_broker_is_linked_again(broker, option):  # noqa: F811
    """A broker that sends the day alone: when a trade was made we know from the look for new fills, and nobody else does."""
    rows, ended = (broker.options, "closed_at") if option else (broker.shares, "exit_date")
    broker.looks(*_trip("o", 1, option=option))
    broker.syncs(*_trip("r", 1, option=option, what=record, when=day))
    was = [(t["entry_date"], t[ended]) for t in rows()]
    assert len(was) == 1 and not any("T00:00:00" in stamp for stamp in was[0])
    for _again in range(2):
        broker.syncs(*broker.links_again(), full=True)
        assert [(t["entry_date"], t[ended]) for t in rows()] == was
    broker.disconnects(purge_trades=True)
    assert rows() == [] and run("SELECT 1 FROM j2_broker_precise_times") == []


@pytest.mark.parametrize("option", (True, False), ids=("options", "shares"))
@pytest.mark.parametrize("price", (5.1, 5.0), ids=("at another price", "at the same price"))
@pytest.mark.parametrize("dated", (3, 2), ids=("the day of the trade", "the day it settles"))
def test_two_sales_of_as_many_on_one_day_keep_their_own_hours_when_the_broker_is_linked_again(broker, option, price, dated):  # noqa: F811
    """What waits for the next link is one clock for each record. By their words alone the two sales of two had one between them: the second
    stood before its own purchase and closed nothing."""
    trades = _two_sales_of_as_many(broker, option, price, dated)
    was = trades()
    assert was == [(3.0, 5.0, 2, at(3, "09:40"), at(3, "10:10")), (3.1, price, 1, at(3, "13:00"), at(3, "14:45")),
                   (3.1, price, 2, at(3, "13:00"), at(3, "14:45"))]
    for _again in range(3):
        broker.syncs(*broker.links_again(), full=True)
        assert trades() == was
    history = [{**r, "id": f"new-{r['id']}"} for r in broker.links_again()]      # and this time it calls every record by another name
    broker.history = []
    broker.syncs(*history, full=True)
    assert trades() == was


def test_the_fills_that_wait_are_those_of_a_week_and_go_with_the_imported_trades(broker):  # noqa: F811
    """And another account of the member's does not get them."""
    def waiting():
        return [r["units"] for r in run("SELECT json_extract(raw_json, '$.units') AS units FROM j2_broker_activities")]
    broker.looks(*_trip("o", 1), *_trip("p", 1, units=3))
    run("UPDATE j2_broker_activities SET occurred_at = ? WHERE json_extract(raw_json, '$.units') = 3", at(9))
    broker.disconnects()
    assert waiting() == [2, 2]
    connections.save_broker_user("u1", "snap-again", "secret")
    other = connections.map_snaptrade_account("u1", {"id": "S7", "name": "Schwab", "number": "7", "institution_name": "Schwab"})
    assert other["j2AccountId"] != broker.account and activities_store.get_activities("u1", other["id"]) == []
    broker.link()
    assert len(activities_store.get_activities("u1", broker.ba["id"])) == 2
    broker.disconnects(purge_trades=True)
    assert waiting() == []


def test_what_came_over_a_link_that_is_still_there_stays_with_it(broker):  # noqa: F811
    """One account that SnapTrade names under two connections: the second does not take the trades of the first."""
    trip = _trip("r", 5, option=False, what=record)
    broker.syncs(*trip, full=True)
    second = Broker(snap_id="S9")
    second.syncs(*trip, full=True), broker.syncs(full=True)
    assert len(broker.shares()) == 1 and second.shares() == []
