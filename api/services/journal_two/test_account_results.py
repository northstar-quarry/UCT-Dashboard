"""What an account made is one figure: the goals, the balance, the daily loss limit and Compass's summary say what the calendar says."""
import importlib
import sqlite3
import uuid
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from api.services.journal_two import accounts, calendar, discipline, options, overview
from api.services.journal_two.account_results import closed_results, day_net, newest_loss_at
from api.services.journal_two.filters import FilterSpec
from api.services.journal_two.timeutil import compute_trading_day_et

ET = ZoneInfo("America/New_York")


@pytest.fixture
def db_conn(tmp_path, monkeypatch):
    path = str(tmp_path / "auth.db")
    monkeypatch.setenv("AUTH_DB_PATH", path)
    from api.services import auth_db
    importlib.reload(auth_db)
    auth_db.init_db()
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    yield conn
    conn.close()


@pytest.fixture
def acc(db_conn):
    db_conn.execute("INSERT INTO users (id, email, password_hash) VALUES ('u_res', 'res@x.com', 'pw')")
    db_conn.commit()
    return accounts.get_or_migrate_default_account("u_res", conn=db_conn)["id"]


def _today():
    return datetime.now(ET).date()


def _share(conn, acc, day, pnl, *, fees=0.0, symbol="NVDA", setup=None, excluded=None, at=None, r=None):
    """A share trade as the app stores one: a closing date without a time is midnight UTC of that date."""
    tid, now = str(uuid.uuid4()), datetime.now(timezone.utc).isoformat()
    closed = at or f"{day}T00:00:00+00:00"
    conn.execute(
        "INSERT INTO j2_trades (id, user_id, position_id, symbol, side, shares, entry_price, entry_date, exit_price, exit_date,"
        " original_stop, setup, notes, pnl_dollar, pnl_percent, r_multiple, hold_days, result, context_at_entry, created_at,"
        " account_id, fees, trading_day_et, analytics_excluded)"
        " VALUES (?, 'u_res', 'manual', ?, 'Long', 10, 100, ?, 101, ?, 95, ?, NULL, ?, 0.01, ?, 0, ?, '{}', ?, ?, ?, ?, ?)",
        (tid, symbol, closed, closed, setup, pnl, r, "Win" if pnl > 0 else "Loss", now, acc, fees, str(day), excluded))
    conn.commit()
    return tid


def _option(conn, acc, day, exit_price, *, entry_price=2.0, underlying="PLTR", setup=None):
    """One long call, bought `day` and sold the same day: it makes (exit - entry) x 100, less a dollar of fees each way. A day that has not
    come is taken from nobody any more (since 2027-01-02), but older records have some: such a one is written straight into them."""
    typed = min(day, _today())
    st = options.create_strategy("u_res", {
        "underlying": underlying, "strategyType": "long_call", "direction": "bullish", "entryDate": str(typed), "fees": 1.0, "setup": setup,
        "legs": [{"side": "buy", "contract_type": "call", "strike": 100, "expiration": (date.today() + timedelta(days=60)).isoformat(), "qty": 1, "entry_price": entry_price}],
    }, account_id=acc, conn=conn)
    options.close_strategy("u_res", st["id"], {"exitPrices": {"0": exit_price}, "exitDate": str(typed), "exitFees": 1.0}, conn=conn)
    if day > typed:
        at = f"{day}T00:00:00+00:00"      # a day without a time, as `_share` has it
        conn.execute("UPDATE j2_option_strategies SET entry_date = ?, closed_at = ?, trading_day_et = ? WHERE id = ?", (at, at, compute_trading_day_et(at), st["id"]))
        conn.commit()
    return st["id"]


def test_shares_and_options_net_of_fees_on_the_day_they_were_closed(db_conn, acc):
    d = date(2026, 11, 4)
    _share(db_conn, acc, d, 100, fees=3)
    _option(db_conn, acc, d, 2.5)
    _share(db_conn, acc, d - timedelta(days=1), -40)
    _share(db_conn, acc, d, 5000, excluded=1)          # left out of the statistics: left out here, but it was made
    rows = closed_results(db_conn, "u_res", acc)
    assert [(r["day"], round(r["net"], 2), r["result"]) for r in rows] == [
        ("2026-11-03", -40, "Loss"), ("2026-11-04", 97, "Win"), ("2026-11-04", 48, "Win")]
    assert day_net(db_conn, "u_res", acc, "2026-11-04") == pytest.approx(5145)
    assert closed_results(db_conn, "u_res", acc, since="2026-11-04") == rows[1:]


def test_a_loss_limit_counts_a_loss_left_out_of_the_statistics(db_conn, acc):
    """Leaving a loss out of the statistics by hand does not bring the money back (ruling W10-R33); a data error never took it."""
    st = accounts.get_account_settings("u_res", acc, conn=db_conn)
    accounts.upsert_account_settings("u_res", acc, {**st, "accountSize": 10_000, "dailyLossLimitPct": 1}, conn=db_conn)
    today = _today()
    by_hand, error = _share(db_conn, acc, today, -120, excluded=1), _share(db_conn, acc, today, -5000, excluded=1)
    db_conn.execute("UPDATE j2_trades SET analytics_excluded_reason = 'manual' WHERE id = ?", (by_hand,))
    db_conn.execute("UPDATE j2_trades SET analytics_excluded_reason = 'phantom_short' WHERE id = ?", (error,))
    db_conn.commit()
    assert closed_results(db_conn, "u_res", acc) == []
    assert day_net(db_conn, "u_res", acc, today.isoformat()) == -120
    assert [r["type"] for r in discipline.compute_discipline_state("u_res", acc, conn=db_conn)["reasons"]] == ["daily_loss"]
    db_conn.execute("UPDATE j2_trades SET analytics_excluded_reason = NULL WHERE id = ?", (by_hand,))
    assert day_net(db_conn, "u_res", acc, today.isoformat()) == -120, "no reason recorded: by hand"


def test_the_pause_after_a_loss_passes_over_a_data_error_and_nothing_else(db_conn, acc):
    """A wrong row of the broker's took no money, so it starts no pause; a loss the member left out by hand did."""
    today = _today()
    before = today - timedelta(days=2)
    real, error = _share(db_conn, acc, before, -10, at=f"{before}T15:00:00Z"), _share(db_conn, acc, today, -5000, excluded=1, at=f"{today}T15:00:00Z")
    db_conn.execute("UPDATE j2_trades SET analytics_excluded_reason = 'phantom_short' WHERE id = ?", (error,))
    db_conn.commit()
    when = {r["id"]: r["exit_date"] for r in db_conn.execute("SELECT id, exit_date FROM j2_trades")}
    assert newest_loss_at(db_conn, "u_res", acc) == when[real]
    db_conn.execute("UPDATE j2_trades SET analytics_excluded_reason = 'manual' WHERE id = ?", (error,))
    assert newest_loss_at(db_conn, "u_res", acc) == when[error]


def _limits(db_conn, acc, **more):
    st = accounts.get_account_settings("u_res", acc, conn=db_conn)
    accounts.upsert_account_settings("u_res", acc, {**st, "accountSize": 10_000, **more}, conn=db_conn)


@pytest.mark.parametrize("scope, rule", [("own", "daily_loss_approach"), ("_all_", "portfolio_daily_loss")])
def test_compass_warns_of_the_loss_the_limit_counts(db_conn, acc, scope, rule):
    """75% of a 1% limit on $10,000: a share trade that lost $30 with $6 of fees, and an option that lost $52."""
    from api.services.journal_two import interventions
    _limits(db_conn, acc, dailyLossLimitPct=1)
    _share(db_conn, acc, _today(), -30, fees=6)
    where = acc if scope == "own" else scope
    assert interventions.evaluate_interventions(user_id="u_res", account_id=where, conn=db_conn) == []
    _option(db_conn, acc, _today(), 1.5)
    [said] = [i for i in interventions.evaluate_interventions(user_id="u_res", account_id=where, conn=db_conn) if i["rule"] == rule]
    assert "$88" in said["message"]


def test_compass_counts_losses_in_a_row_among_what_has_a_time(db_conn, acc):
    """An option closed with its date only is stored at noon: on a day that saw a win it neither breaks a row of losses nor makes one."""
    from api.services.journal_two import interventions
    noon = datetime.now(ET).replace(hour=12, minute=0, second=0, microsecond=0)
    rules = lambda: {i["rule"] for i in interventions.evaluate_interventions(user_id="u_res", account_id=acc, conn=db_conn)}
    for minutes in (-60, 60):
        _share(db_conn, acc, _today(), -10, at=(noon + timedelta(minutes=minutes)).astimezone(timezone.utc).isoformat())
    _option(db_conn, acc, _today(), 1.0)
    _option(db_conn, acc, _today(), 3.0)
    assert "loss_streak" not in rules(), "two losses with a time, one without, and a win nobody knows the place of"
    _share(db_conn, acc, _today(), -10, at=(noon + timedelta(minutes=90)).astimezone(timezone.utc).isoformat())
    assert "loss_streak" in rules(), "a win without a time does not end it"


def test_compass_knows_the_pause_after_an_options_loss(db_conn, acc):
    from api.services.journal_two import interventions
    _limits(db_conn, acc, coolingOffMinutesAfterLoss=30)
    sid = _option(db_conn, acc, _today() - timedelta(days=1), 1.0)      # known by its day alone, it counts from midnight: not today, at ten past twelve
    rules = lambda: {i["rule"] for i in interventions.evaluate_interventions(user_id="u_res", account_id=acc, conn=db_conn)}
    assert "cooling_off_active" not in rules()
    db_conn.execute("UPDATE j2_option_strategies SET closed_at = ? WHERE id = ?", ((datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat(), sid))
    db_conn.commit()
    assert "cooling_off_active" in rules()


def test_the_check_before_a_trade_counts_what_the_limit_counts(db_conn, acc):
    from api.services.journal_two import pre_trade_verdict
    _limits(db_conn, acc, dailyLossLimitPct=1)
    _option(db_conn, acc, _today(), 0.5)
    said = pre_trade_verdict._hard_checks(user_id="u_res", account_id=acc, params={"symbol": "NVDA"}, conn=db_conn)
    assert said["hard_check_failed"] == "daily_loss_limit_breach" and "$152" in said["paragraph"]


def test_the_filter_is_the_trade_logs_own(db_conn, acc):
    d = date(2026, 11, 4)
    _share(db_conn, acc, d, 100, symbol="NVDA", setup="VCP")
    _option(db_conn, acc, d, 2.5, underlying="NVDA", setup="Breakout")
    _option(db_conn, acc, d + timedelta(days=1), 3.0, underlying="PLTR", setup="VCP")
    nets = lambda **kw: [round(r["net"]) for r in closed_results(db_conn, "u_res", acc, spec=FilterSpec(**kw))]
    assert nets(symbol="nvda") == [100, 48]
    assert nets(setups=["VCP"]) == [100, 98]
    assert nets(date_from="2026-11-05") == [98]
    assert nets(tags=["Chased"]) == []
    assert nets(last_n=2) == [48, 98]                   # the newest of both kinds together


def test_goals_agree_with_the_calendar(db_conn, acc):
    today = _today()
    accounts.update_goals("u_res", acc, {"daily": 100, "monthly": 1000}, conn=db_conn)
    _share(db_conn, acc, today, -60, fees=2)
    _option(db_conn, acc, today, 3.0)
    goals = accounts.goal_progress("u_res", acc, conn=db_conn)["periods"]
    month = calendar.get_calendar("u_res", view="month", year=today.year, month=today.month, account_id=acc, conn=db_conn)
    days = {d["date"]: d["pnlDollar"] for d in month["days"] if d.get("tradeCount")}
    assert goals["daily"]["pnl"] == pytest.approx(days[today.isoformat()]) == pytest.approx(36)
    assert goals["monthly"]["pnl"] == pytest.approx(sum(days.values()))


def test_this_weeks_goal_reaches_back_over_new_year(db_conn, acc, monkeypatch):
    """Friday 1 January 2027: the week began on Monday 28 December, last year."""
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2027, 1, 1, 12, 0, tzinfo=ET).astimezone(tz)
    monkeypatch.setattr(accounts, "datetime", Clock)
    _share(db_conn, acc, date(2026, 12, 29), 300)
    _share(db_conn, acc, date(2027, 1, 1), 50)
    got = accounts.goal_progress("u_res", acc, conn=db_conn)["periods"]
    assert {k: v["pnl"] for k, v in got.items()} == {"daily": 50, "weekly": 350, "monthly": 50, "yearly": 50}


def test_the_balance_and_the_comparison_count_option_trades(db_conn, acc):
    d = date(2026, 11, 4)
    _share(db_conn, acc, d, 100)
    _option(db_conn, acc, d + timedelta(days=1), 1.0)
    a = next(x for x in accounts.comparison("u_res", conn=db_conn)["accounts"] if x["id"] == acc)
    assert a["tradeCount"] == 2 and a["winRate"] == 0.5
    assert a["shareTradeCount"] == 1      # the first edge report reads share trades: ten option trades are no report
    assert a["totalPnl"] == pytest.approx(-2)
    assert a["currentBalance"] == pytest.approx(a["startingBalance"] - 2)
    assert a["maxDrawdown"] == pytest.approx(-102)


@pytest.mark.parametrize("lose", ["share_with_only_a_date", "fees", "option"])
def test_the_daily_loss_limit_sees_every_kind_of_loss(db_conn, acc, lose):
    st = accounts.get_account_settings("u_res", acc, conn=db_conn)
    accounts.upsert_account_settings("u_res", acc, {**st, "accountSize": 10_000, "dailyLossLimitPct": 1}, conn=db_conn)
    today = _today()
    if lose == "share_with_only_a_date":
        _share(db_conn, acc, today, -120)
    elif lose == "fees":
        _share(db_conn, acc, today, -90, fees=15, at=datetime.now(timezone.utc).isoformat())
    else:
        _option(db_conn, acc, today, 0.5)
    state = discipline.compute_discipline_state("u_res", acc, conn=db_conn)
    assert [r["type"] for r in state["reasons"]] == ["daily_loss"]
    assert state["todaysPnlDollar"] == {"share_with_only_a_date": -120, "fees": -105, "option": -152}[lose]


def test_the_newest_loss_is_the_newest_moment_and_not_the_newest_text(db_conn, acc):
    """A broker's stamp keeps its own offset. By its text a loss at 2 PM ("...18:00:00Z") was newer than one at 3:30 PM in New York."""
    at = date(2026, 11, 4)
    late, early = _share(db_conn, acc, at, -10, at="2026-11-04T15:30:00-05:00"), _share(db_conn, acc, at, -10, at="2026-11-04T19:00:00Z")
    assert late and early and newest_loss_at(db_conn, "u_res", acc) == "2026-11-04T15:30:00-05:00"
    sid = _option(db_conn, acc, at, 1.0)
    for closed, want in (("2026-11-04T20:00:00Z", "2026-11-04T15:30:00-05:00"), ("2026-11-04T15:45:00-05:00", "2026-11-04T15:45:00-05:00")):
        db_conn.execute("UPDATE j2_option_strategies SET closed_at = ? WHERE id = ?", (closed, sid))
        db_conn.commit()
        assert newest_loss_at(db_conn, "u_res", acc) == want


def test_the_pause_after_a_loss_sees_an_option_trade(db_conn, acc):
    assert newest_loss_at(db_conn, "u_res", acc) is None
    _share(db_conn, acc, date(2026, 11, 4), -10, at="2026-11-04T19:00:00Z")
    sid = _option(db_conn, acc, date(2026, 11, 5), 1.0)
    assert newest_loss_at(db_conn, "u_res", acc) == "2026-11-05T00:00:00-05:00", "closed by hand: stored at noon, which is not when it was"
    moment = datetime.now(timezone.utc).isoformat()
    db_conn.execute("UPDATE j2_option_strategies SET closed_at = ?, trading_day_et = ? WHERE id = ?", (moment, compute_trading_day_et(moment), sid))
    db_conn.commit()
    assert newest_loss_at(db_conn, "u_res", acc) == moment
    st = accounts.get_account_settings("u_res", acc, conn=db_conn)
    accounts.upsert_account_settings("u_res", acc, {**st, "coolingOffMinutesAfterLoss": 15}, conn=db_conn)
    assert [r["type"] for r in discipline.compute_discipline_state("u_res", acc, conn=db_conn)["reasons"]] == ["cooling_off"]


def test_a_closing_day_that_has_not_come_starts_no_pause(db_conn, acc):
    """A wrong year typed, or a calendar closed as expired while its far leg still ran: the account was shut until that day (2026-12-30)."""
    st = accounts.get_account_settings("u_res", acc, conn=db_conn)
    accounts.upsert_account_settings("u_res", acc, {**st, "coolingOffMinutesAfterLoss": 1440}, conn=db_conn)
    _option(db_conn, acc, _today() + timedelta(days=16), 1.0)
    _share(db_conn, acc, _today() + timedelta(days=365), -10)
    assert newest_loss_at(db_conn, "u_res", acc) is None
    assert discipline.compute_discipline_state("u_res", acc, conn=db_conn)["reasons"] == []
    # it hides no real loss, and more of them do not either
    for ahead in range(1, 8):
        _option(db_conn, acc, _today() + timedelta(days=ahead), 1.0)
    _option(db_conn, acc, _today(), 1.0)
    assert newest_loss_at(db_conn, "u_res", acc) == datetime(*_today().timetuple()[:3], tzinfo=ET).isoformat()
    assert [r["type"] for r in discipline.compute_discipline_state("u_res", acc, conn=db_conn)["reasons"]] == ["cooling_off"]


def test_compass_counts_today_and_this_week_as_the_calendar_does(db_conn, acc):
    today = _today()
    _option(db_conn, acc, today, 3.0)
    _share(db_conn, acc, today, -60, fees=2, r=-1.0)
    got = overview.get_overview(user_id="u_res", account_id=acc, conn=db_conn)
    assert (got["today"]["trade_count"], got["today"]["net_pnl_dollar"]) == (2, 36)
    week = got["week_to_date"]
    assert (week["trade_count"], week["wins"], week["losses"], week["net_pnl_dollar"]) == (2, 1, 1, 36)
    assert week["avg_r"] is not None
