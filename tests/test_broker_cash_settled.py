"""What an option on an index paid when it ended (broker/cash_settled.py)."""
import json
import time
from datetime import date, datetime, timezone

import pytest

from api import index_bars
from api.services.journal_two import accounts, excursion_jobs, options, trading_days
from api.services.journal_two.broker import cash_settled, historical_equity, option_marks, option_reconstruct, snaptrade_adapter
from tests.test_broker_hand_over import Broker, broker, empty_file, run, told_to_strangers  # noqa: F401 -- two are fixtures

WED, FRI, THIRD = "2026-08-12", "2026-08-14", "2026-08-21"      # two weekly ends, and the third Friday of the month
CLOSES = {"SPX": {WED: 6030.0, FRI: 6012.5, THIRD: 6050.0}, "RUT": {WED: 2305.0, FRI: 2300.0}}


def keep(monkeypatch, tmp_path, closes, saved_at=None):
    """The server's own copy of the indexes' days, on its disk as index_bars writes it."""
    monkeypatch.setattr(index_bars, "_DISK_DIR", str(tmp_path))
    monkeypatch.setattr(index_bars, "_in_memory", lambda sym, tf: None)
    cash_settled._read.clear()
    for index, days in closes.items():
        series = [{"t": int(datetime.fromisoformat(d).replace(tzinfo=timezone.utc).timestamp()), "o": c, "h": c, "l": c, "c": c, "v": 0} for d, c in sorted(days.items())]
        with open(index_bars._disk_path(index, "D"), "w", encoding="utf-8") as fh:
            json.dump({"saved_at": time.time() if saved_at is None else saved_at, "series": series}, fh)


@pytest.fixture(autouse=True)
def bars(tmp_path, monkeypatch):
    (tmp_path / "bars").mkdir()
    keep(monkeypatch, tmp_path / "bars", CLOSES)


def record(kind="OPTIONEXPIRATION", *, name="SPXW", root=None, last=FRI, strike=6000.0, right="CALL", many=1, amount=None, at=None):
    osym = {"underlying_symbol": {"symbol": name}, "strike_price": strike, "expiration_date": last, "option_type": right}
    if root:
        osym["ticker"] = f"{root:<6}{last[2:].replace('-', '')}{right[0]}{int(strike * 1000):08d}"
    return {"id": f"{kind}{name}{last}{strike}{right}", "type": kind, "units": many, "amount": amount, "price": 0, "fee": 0, "currency": "USD",
            "trade_date": at or f"{last}T20:00:00Z", "option_symbol": osym}


def paid(bought=None, **o):
    return cash_settled.paid(snaptrade_adapter.to_option_event(record(**o), 1), bought)


def test_from_the_index_s_own_close():
    assert paid() == 12.5
    assert paid(right="PUT", strike=6020.0) == 7.5
    assert paid(right="PUT") == 0.0                                       # it ran out worthless, and that is known
    assert paid(name="MRUT", strike=228.0) == 2.0                         # a tenth of the Russell
    assert paid(name="$SPX.X") == 12.5
    assert paid(name="AAPL", strike=200.0) is None                        # it ends in shares


def test_the_monthly_ones_settle_in_the_morning_and_nobody_here_knows_that_print():
    assert paid(name="SPX", last=THIRD) is None
    assert paid(name="SPX", last=FRI) == 12.5                             # on every other day SPX is an SPXW
    assert paid(name="SPX", root="SPXW", last=THIRD) == 50.0              # the contract says it itself
    assert paid(name="VIX", last=WED, strike=15.0) is None


def test_not_before_the_day_is_over_nor_from_a_copy_of_its_middle(monkeypatch, tmp_path):
    monkeypatch.setattr(trading_days, "today_et", lambda now=None: date(2026, 8, 14))
    assert paid() is None and paid(last=WED) == 30.0
    monkeypatch.setattr(trading_days, "today_et", lambda now=None: date(2026, 8, 15))
    clock = datetime(2026, 8, 15, 14, 0, tzinfo=timezone.utc).timestamp()
    monkeypatch.setattr(cash_settled.time, "time", lambda: clock)
    days = {"SPX": {d: CLOSES["SPX"][d] for d in (WED, FRI)}}
    keep(monkeypatch, tmp_path / "bars", days, saved_at=datetime(2026, 8, 14, 16, 0, tzinfo=timezone.utc).timestamp())      # Friday at noon in New York
    assert paid() is None and paid(last=WED) == 30.0
    keep(monkeypatch, tmp_path / "bars", days, saved_at=clock - 60)
    assert paid() == 12.5
    keep(monkeypatch, tmp_path / "none", {})
    assert paid(name="RUTW", strike=2290.0) is None                       # this server holds nothing of it


def test_the_record_s_cash_comes_first_but_a_fee_or_the_strike_is_none():
    assert paid(amount=1300.0) == 13.0
    assert paid(True, amount=-5.0) == 12.5                                # a bought one paid nothing for its end but a fee
    assert paid(False, amount=-1300.0) == 13.0 and paid(False, amount=5.0) == 12.5
    assert paid(amount=600000.0) == 12.5                                  # 100 x the strike
    assert paid(True, amount=599995.0) == paid(False, amount=-600005.0) == 12.5      # and a fee in it: until 2027-01-02 a gain of $598,995
    assert paid(False, right="PUT", strike=6100.0, amount=-5.0) == 87.5   # a fee costs a written one money too: it is far from what was owed
    assert paid(True, amount=1245.0) == 12.45 and paid(False, strike=6100.0, amount=-0.65) == 0.0065
    assert paid(name="SPX", last=THIRD, amount=-4100.0, many=2) == 20.5


def test_a_copy_of_the_index_s_days_is_read_once(monkeypatch, tmp_path):
    """A thousand ended options had it read a thousand times in every sync: ten seconds."""
    read, load = [], index_bars._load_disk
    monkeypatch.setattr(index_bars, "_load_disk", lambda *a: read.append(a) or load(*a))
    assert [paid(), paid(), paid(last=WED)] == [12.5, 12.5, 30.0] and len(read) == 1
    time.sleep(0.02)
    with open(index_bars._disk_path("SPX", "D"), "r+", encoding="utf-8") as fh:      # another copy
        new = fh.read().replace("6012.5", "6020.0")
        fh.seek(0), fh.write(new), fh.truncate()
    assert [paid(), paid()] == [20.0, 20.0] and len(read) == 2


# ── the trades ──────────────────────────────────────────────────────────────────

def trade(side="BUY", price=10.0, strike=6000.0, right="CALL", at=f"{WED}T15:00:00Z", **o):
    act = record(strike=strike, right=right, at=at, **o)
    return {**act, "id": f"{side}{act['id']}", "type": side, "option_type": f"{side}_TO_OPEN", "price": price, "amount": None}


def sync(broker, *acts):
    broker.syncs(*acts, full=True)
    return sorted(broker.options(), key=lambda s: s["strike"])


def test_a_trade_that_stands_at_nothing_follows_once_it_is_known(broker, monkeypatch, tmp_path):  # noqa: F811
    keep(monkeypatch, tmp_path / "none", {})
    [before] = sync(broker, trade(), record())
    assert (before["status"], before["net_exit"], before["pnl_dollar"], before["result"]) == ("expired", 0.0, -1000.0, "Loss")
    run("UPDATE j2_option_strategies SET notes = 'held to the end', setup = 'Gap' WHERE id = ?", before["id"])
    keep(monkeypatch, tmp_path / "bars", CLOSES)
    [now] = sync(broker)
    assert now == {**before, "net_exit": 1250.0, "pnl_dollar": 250.0, "pnl_percent": 0.25, "result": "Win", "exit_price": 12.5, "notes": "held to the end",
                   "setup": "Gap", "updated_at": now["updated_at"]}
    keep(monkeypatch, tmp_path / "none", {})
    assert sync(broker) == [now]                                          # a server that has lost its copy takes nothing back


def test_a_spread_ends_with_what_was_owed(broker):  # noqa: F811
    """The put sold at 6,100 had brought $3,000 and the one bought at 6,050 had cost $1,000. At 6,012.50 they were worth $8,750 and $3,750."""
    rows = sync(broker, trade("SELL", price=30.0, strike=6100.0, right="PUT"), trade(price=10.0, strike=6050.0, right="PUT"),
                record(strike=6100.0, right="PUT"), record(strike=6050.0, right="PUT"))
    assert [r["pnl_dollar"] for r in rows] == [2750.0, -5750.0]


def typed(strategy, price, day=THIRD, **more):
    options.close_strategy("u1", strategy["id"], {"exitPrices": {"0": price}, "exitDate": day, "status": "expired", **more})


@pytest.mark.parametrize("contract, exit_price, made", [
    (dict(name="SPX", last=THIRD), 47.25, 3725.0),      # a monthly one: nobody but the member knows
    (dict(), 12.5, 250.0)])
def test_what_a_member_typed_stays_where_nobody_else_knows(broker, contract, exit_price, made):  # noqa: F811
    [row] = sync(broker, trade(**contract))
    typed(row, 47.25)
    [ended] = sync(broker, record(**contract))
    assert (ended["id"], ended["status"], ended["exit_price"], ended["pnl_dollar"]) == (row["id"], "expired", exit_price, made)
    assert (ended["r_multiple"], ended["ended_by_member"]) == (None, 0 if exit_price == 47.25 else None)      # the broker's record has ended it
    assert sync(broker) == [ended] and told_to_strangers() == (1, 0 if exit_price == 47.25 else 1)


@pytest.mark.parametrize("snap_id", (None, "S1-new"), ids=("as the same account", "under another id"))
def test_and_when_the_broker_is_linked_again(broker, snap_id):  # noqa: F811
    """Until 2027-01-02 the new link made a total loss of it again."""
    monthly = dict(name="SPX", last=THIRD)
    [row] = sync(broker, trade(**monthly))
    typed(row, 47.25)
    sync(broker, record(**monthly))
    for time_ in ("again", "and once more"):
        history = broker.links_again(snap_id and f"{snap_id} {time_}")
        [stands] = sync(broker, *history)
        assert [stands[k] for k in ("status", "exit_price", "pnl_dollar", "ended_by_member", "r_multiple")] == ["expired", 47.25, 3725.0, 0, None]
    assert told_to_strangers() == (1, 0)


@pytest.mark.parametrize("how", ("booked under another day", "its purchase is corrected"))
def test_and_when_the_broker_writes_it_anew(broker, how):  # noqa: F811
    monthly = dict(name="SPX", last=THIRD)
    [row] = sync(broker, trade(**monthly))
    typed(row, 47.25)
    sync(broker, record(**monthly))
    gone, instead = ("OPTIONEXPIRATION", record(**monthly, at="2026-08-22T00:00:00Z")) if "day" in how else ("BUY", {**trade(**monthly), "price": 10.5})
    broker.history = [a for a in broker.history if a["type"] != gone]
    for acts in ([{**instead, "id": "again"}], []):
        [stands] = sync(broker, *acts)
        assert (stands["id"], stands["exit_price"], stands["ended_by_member"]) == (row["id"], 47.25, 0)


def test_once_the_broker_says_it_it_is_the_broker_s_word(broker):  # noqa: F811
    monthly = dict(name="SPX", last=THIRD)
    [row] = sync(broker, trade(**monthly))
    typed(row, 47.25)
    sync(broker, record(**monthly))
    assert told_to_strangers() == (1, 0)
    broker.history = [a for a in broker.history if a["type"] != "OPTIONEXPIRATION"]
    [now] = sync(broker, {**record(**monthly, amount=4700.0), "id": "again"})
    assert (now["exit_price"], now["ended_by_member"], told_to_strangers()) == (47.0, None, (1, 1))


@pytest.mark.parametrize("entry_fee", (0.0, 1.3))
def test_the_fee_typed_with_it_stays_too(broker, entry_fee):  # noqa: F811
    monthly = dict(name="SPX", last=THIRD)
    [row] = sync(broker, {**trade(**monthly), "fee": entry_fee})
    typed(row, 47.25, exitFees=5.0)
    for acts in ([record(**monthly)], [], []):
        [now] = sync(broker, *acts)
        assert (now["exit_price"], now["fees"], now["exit_fees"], now["pnl_dollar"]) == (47.25, entry_fee, 5.0, 3720.0 - entry_fee)


def test_what_was_typed_goes_once_it_is_known_that_it_ended_at_nothing(broker, monkeypatch):  # noqa: F811
    """The record comes on the last evening, and the index's close counts from the next day on."""
    [row] = sync(broker, trade(strike=6050.0))
    monkeypatch.setattr(trading_days, "today_et", lambda now=None: date(2026, 8, 14))
    typed(row, 3.0, day=FRI)
    [evening] = sync(broker, record(strike=6050.0))
    monkeypatch.setattr(trading_days, "today_et", lambda now=None: date(2026, 8, 17))
    [monday] = sync(broker)
    assert [(r["exit_price"], r["pnl_dollar"]) for r in (evening, monday)] == [(3.0, -700.0), (0.0, -1000.0)]
    assert sync(broker) == [monday]


def _only_the_list_knows(broker, name="SPXW", strike=6000.0):  # noqa: F811
    held = {"symbol": {"option_symbol": {"ticker": f"{name:<6}260814C{int(strike * 1000):08d}", "underlying_symbol": {"symbol": name}, "strike_price": strike,
                                         "expiration_date": FRI, "option_type": "CALL"}},
            "units": 1, "price": 9.0, "average_purchase_price": 1000.0, "currency": {"code": "USD"}}
    option_reconstruct.reconcile_option_holdings("u1", broker.ba, [held])
    run("UPDATE j2_option_strategies SET entry_date = ?, created_at = ?, broker_mark_synced_at = ?", f"{WED}T20:00:00Z", f"{WED}T20:00:00Z", f"{FRI}T07:00:00Z")
    run("UPDATE j2_broker_accounts SET created_at = ?", "2026-08-01T00:00:00Z")
    return broker.options()


@pytest.mark.parametrize("amount, exit_price", ((None, 12.5), (1300.0, 13.0)))
def test_one_click_on_close_as_expired_names_no_amount(broker, amount, exit_price):  # noqa: F811
    """Of one that only the broker's list had known. Until 2027-01-02 the click made a total loss of it for good."""
    [row] = _only_the_list_knows(broker)
    options.mark_expired("u1", row["id"])
    [now] = sync(broker, record(amount=amount))
    assert (now["id"], now["exit_price"], now["ended_by_member"]) == (row["id"], exit_price, None)
    assert sync(broker) == [now]


def test_but_an_amount_that_was_typed_does_and_one_on_shares_ends_at_nothing(broker):  # noqa: F811
    [row] = _only_the_list_knows(broker)
    typed(row, 20.0, day=FRI)
    assert [r["exit_price"] for r in sync(broker, record(amount=1300.0))] == [20.0]
    run("DELETE FROM j2_option_legs"), run("DELETE FROM j2_option_strategies")
    [row] = _only_the_list_knows(broker, "AAPL", 200.0)
    options.mark_expired("u1", row["id"])
    was = broker.options()
    assert sync(broker, record(name="AAPL", strike=200.0)) == was


def test_two_accounts_that_are_one_at_the_broker_still_become_one(broker, monkeypatch, tmp_path):  # noqa: F811
    """No sync reaches the old one any more, so its option still ended at nothing. It is the same trade, and keeps its words."""
    keep(monkeypatch, tmp_path / "none", {})
    sync(broker, trade(), record())
    second = Broker(snap_id="S2")
    run("DELETE FROM j2_broker_activities"), run("DELETE FROM j2_broker_accounts WHERE id = ?", broker.ba["id"])
    sync(second, *({**a, "id": "second " + a["id"]} for a in (trade(), record())))
    run("UPDATE j2_option_strategies SET notes = 'the plan' WHERE account_id = ?", broker.account)
    keep(monkeypatch, tmp_path / "bars", CLOSES)
    sync(second)
    accounts.move_all_to("u1", broker.account, second.account)
    assert [(r["source"], r["exit_price"], r["notes"]) for r in second.options()] == [("broker", 12.5, "the plan")]


def test_what_was_measured_with_the_exit_at_nothing_is_measured_again(broker, monkeypatch, tmp_path):  # noqa: F811
    def bar_fetch(_sym, _start, _end, _tf):
        return [{"t": int(datetime(2026, 8, d, 12, tzinfo=timezone.utc).timestamp()), "o": c, "h": h, "l": low, "c": c}
                for d, h, low, c in ((12, 11.0, 8.0, 10.0), (13, 15.0, 9.0, 12.0), (14, 14.0, 11.0, 12.5))]

    def measured():
        excursion_jobs.run_backfill(user_id="u1", bar_fetch=bar_fetch)
        return [(r["exit_efficiency"], r["true_r"]) for r in run("SELECT * FROM j2_trade_excursions")]
    keep(monkeypatch, tmp_path / "none", {})
    sync(broker, trade(), record("OPTIONEXERCISE"))
    assert measured() == [(0.0, -5.0)]
    keep(monkeypatch, tmp_path / "bars", CLOSES)
    sync(broker)
    assert measured() == [(0.5, 1.25)]


# ── "Today", and the account's past ──────────────────────────────────────────

def _today_says(monkeypatch, moment, before, before_day):
    """[(the session, what the ended options did to it)], when the contract was worth `before` at the close before."""
    option_marks._reset_cache_for_tests()
    monkeypatch.setattr(option_marks, "_now_et", lambda: datetime.fromisoformat(moment).replace(tzinfo=option_marks._ET))
    monkeypatch.setattr(option_marks, "_quotes_until", lambda *a: [])
    monkeypatch.setattr(option_marks.massive, "get_option_snapshot", lambda *a, **k: None)
    at = int(datetime.fromisoformat(f"{before_day}T00:00:00+00:00").timestamp() * 1000)
    monkeypatch.setattr(option_marks.massive, "get_daily_agg", lambda *a, **k: [{"t": at, "c": before}])
    return [(m["day"], m["made"]) for m in option_marks.get_option_marks("u1").values() if m.get("ended")]


@pytest.mark.parametrize("how", ("OPTIONEXPIRATION", "OPTIONEXERCISE"))
def test_today_says_nothing_of_one_that_nobody_knows(broker, monkeypatch, how):  # noqa: F811
    """Worth $45.00 on Thursday: until 2027-01-02 "Today" had -$4,500 for it, all weekend."""
    sync(broker, trade(name="SPX", last=THIRD), record(how, name="SPX", last=THIRD))
    assert _today_says(monkeypatch, "2026-08-22T12:00:00", 45.0, "2026-08-20") == []


def test_today_has_a_weekly_one_as_soon_as_its_close_counts(broker, monkeypatch):  # noqa: F811
    monkeypatch.setattr(trading_days, "today_et", lambda now=None: date(2026, 8, 14))
    sync(broker, trade(), record())
    assert _today_says(monkeypatch, f"{FRI}T21:00:00", 30.0, "2026-08-13") == []
    monkeypatch.setattr(trading_days, "today_et", lambda now=None: date(2026, 8, 15))
    sync(broker)
    assert _today_says(monkeypatch, "2026-08-15T12:00:00", 30.0, "2026-08-13") == [(FRI, -1750.0)]


def _past(broker, cash, closes):  # noqa: F811
    """What the account was worth each day: $10,000 came in on the first of them, and today it holds `cash` and nothing else."""
    first = min(closes)
    run("UPDATE j2_accounts SET broker_cash = ? WHERE id = ?", cash, broker.account)
    run("INSERT INTO j2_broker_cash_flows (id, user_id, account_id, broker_account_id, external_id, flow_date, flow_type, amount, is_external, currency, source, "
        "created_at) SELECT 'd1', 'u1', ?, ?, 'd1', ?, 'deposit', 10000.0, 1, 'USD', 'broker', ?", broker.account, broker.ba["id"], first, first)
    return [r["equity"] for r in historical_equity.reconstruct_daily_equity(
        "u1", broker.account, price_fn=lambda _kind, _sym, d: closes.get(d), today="2026-08-17")]


@pytest.mark.parametrize("name, strike, bought, cash, closes, worth", (
    ("SPXW", 6000.0, 10.0, 10250.0, (9.0, 10.0, 11.0, 12.5), [10000.0, 10000.0, 10100.0, 10250.0, 10250.0]),
    ("AAPL", 200.0, 5.0, 9500.0, (4.0, 5.0, 2.0, 0.01), [10000.0, 10000.0, 9700.0, 9500.0, 9500.0])))
def test_the_account_s_past_holds_an_option_until_it_ran_out(broker, name, strike, bought, cash, closes, worth):  # noqa: F811
    sync(broker, trade(name=name, strike=strike, price=bought), record(name=name, strike=strike))
    assert _past(broker, cash, dict(zip(("2026-08-11", WED, "2026-08-13", FRI), closes))) == worth


@pytest.mark.parametrize("ids", ("ab", "ba"), ids=("the purchase is first", "the end is first"))
def test_and_one_bought_on_its_last_day_by_a_broker_that_names_the_day_alone(broker, ids):  # noqa: F811
    sync(broker, {**trade(at=f"{FRI}T00:00:00Z"), "id": ids[0]}, {**record(at=f"{FRI}T00:00:00Z"), "id": ids[1]})
    assert _past(broker, 10250.0, {WED: 9.0, "2026-08-13": 11.0, FRI: 12.5}) == [10000.0, 10000.0, 10250.0, 10250.0]


def test_and_of_three_one_exercised_before_the_others_were_sold(broker):  # noqa: F811
    """Three at $10.00. One ends on Thursday and brings $12.50, two are sold on Friday at $14.00."""
    sold = {**trade("SELL", price=14.0, at=f"{FRI}T15:00:00Z", many=2), "option_type": "SELL_TO_CLOSE"}
    sync(broker, trade(many=3), record("OPTIONEXERCISE", amount=1250.0, at="2026-08-13T20:00:00Z"), sold)
    assert _past(broker, 11050.0, {"2026-08-11": 9.0, WED: 10.0, "2026-08-13": 11.0, FRI: 14.0}) == [10000.0, 10000.0, 10450.0, 11050.0, 11050.0]


def test_the_account_s_past_has_its_cash():
    evs = historical_equity.events_from_account("u1", "a", "link1", [record()], [])
    assert historical_equity.replay_timeline(evs, init_options={evs[0]["occ"]: -2}, init_cash=100.0)[-1]["cash"] == -2400.0
