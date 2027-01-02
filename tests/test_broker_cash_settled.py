"""What an option on an index paid when it ended (broker/cash_settled.py)."""
import json
import time
from datetime import date, datetime, timezone

import pytest

from api import index_bars
from api.services.journal_two import options, trading_days
from api.services.journal_two.broker import cash_settled, snaptrade_adapter
from tests.test_broker_hand_over import broker, empty_file, run, told_to_strangers  # noqa: F401 -- two are fixtures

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
    assert paid(name="SPX", last=THIRD, amount=-4100.0, many=2) == 20.5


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


def typed(strategy, price):
    options.close_strategy("u1", strategy["id"], {"exitPrices": {"0": price}, "exitDate": THIRD, "status": "expired"})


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


def test_the_account_s_past_has_its_cash():
    from api.services.journal_two.broker.historical_equity import events_from_account, replay_timeline
    evs = events_from_account("u1", "a", "link1", [record()], [])
    assert replay_timeline(evs, init_options={evs[0]["occ"]: -2}, init_cash=100.0)[-1]["cash"] == -2400.0
