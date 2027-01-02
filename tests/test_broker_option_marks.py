"""Live option marks (broker/option_marks.py) — Massive-daily-agg pricing for
open broker strategies, the between-syncs freshness rail for net-liq + Today.

Every dollar expectation is hand-worked and asserted exactly. The multiplier
is DERIVED from the strategy's own stored net_entry — never a second
implementation of the mini-option rule (this repo's most-repeated defect)."""

from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone

import pytest

from api.services import auth_db
from api.services.journal_two.db import ensure_schema
from api.services.journal_two import accounts as accounts_service
from api.services.journal_two.broker import option_marks as om
from api.services.journal_two.broker import option_reconstruct as oro


@pytest.fixture
def env(tmp_path, monkeypatch):
    dbfile = tmp_path / "auth.db"
    monkeypatch.setattr(auth_db, "_DB_PATH", str(dbfile))
    conn = auth_db.get_connection()
    ensure_schema(conn)
    conn.close()
    om._reset_cache_for_tests()
    # No network in tests: the snapshot path is OFF unless a test opts in.
    monkeypatch.setattr(om.massive, "get_option_snapshot", lambda u, o: None)
    monkeypatch.setattr(om.massive, "get_daily_agg", lambda *a, **k: [])
    monkeypatch.setattr(om, "_quotes_until", lambda *a: [])
    # A Wednesday: on a day without a session "today" has no bar.
    monkeypatch.setattr(om, "_now_et", lambda: datetime(2026, 8, 19, 15, 0, tzinfo=om._ET))
    acct = accounts_service.create_account(
        "u1", {"name": "Broker", "color": "blue", "startingBalance": 1.0}
    )
    return {"j2": acct["id"]}


def _insert_strategy(env, *, ext, qty, entry_price, entry_date,
                     underlying="BA", strike=250.0, expiration="2027-01-15",
                     contract_type="call", side="buy", user="u1"):
    conn = auth_db.get_connection()
    try:
        stype = oro._strategy_type(side, contract_type)
        s = {
            "underlying": underlying, "strike": strike, "expiration": expiration,
            "contractType": contract_type, "side": side, "strategy_type": stype,
            "direction": oro._direction(stype), "qty": qty,
            "entry_price": entry_price, "entry_date": entry_date,
            "entry_fee": 0.0, "exit_price": None, "closed_at": None,
            "status": "open",
        }
        conn.execute("BEGIN")
        oro._insert_strategy(conn, user, env["j2"], s, ext)
        conn.commit()
        return conn.execute(
            "SELECT id FROM j2_option_strategies WHERE user_id = ? AND external_id = ?",
            (user, ext),
        ).fetchone()["id"]
    finally:
        conn.close()


def _bar(iso_date: str, close: float) -> dict:
    ts = datetime.fromisoformat(iso_date).replace(tzinfo=timezone.utc)
    return {"t": int(ts.timestamp() * 1000), "c": close}


def test_derived_multiplier_recovers_standard_and_mini():
    # standard: net_entry 3450 = 3 × 11.50 × 100
    assert om._derived_multiplier(3450.0, 3, 11.5) == 100.0
    # mini: net_entry 165 = 3 × 5.50 × 10
    assert om._derived_multiplier(165.0, 3, 5.5) == 10.0
    # short credit (negative net_entry): sign stripped
    assert om._derived_multiplier(-500.0, 1, 5.0) == 100.0
    # degenerate inputs fall back to the standard contract
    assert om._derived_multiplier(None, 3, 11.5) == 100.0
    assert om._derived_multiplier(3450.0, 0, 11.5) == 100.0


def test_marks_are_signed_totals_with_a_prev_close_baseline(env, monkeypatch):
    """Hand-worked: 3 BA calls @ entry 11.50 (net_entry 3450 → mult 100).
    Yesterday closed 7.70, today trades at 7.00:
      currentValue   = +3 × 7.00 × 100 = 2100.00
      prevCloseValue = +3 × 7.70 × 100 = 2310.00
      day move       = −210.00 (the option decay Robinhood counts and the
                       sync-time brokerCurrentValue cannot see)."""
    sid = _insert_strategy(env, ext="bkopt:ba", qty=3, entry_price=11.5,
                           entry_date="2026-08-17T19:01:49Z")
    today = om._now_et().date().isoformat()
    yesterday_ord = om._now_et().date().toordinal() - 1
    from datetime import date as _date
    yesterday = _date.fromordinal(yesterday_ord).isoformat()
    monkeypatch.setattr(
        om.massive, "get_daily_agg",
        lambda *a, **k: [_bar(yesterday, 7.70), _bar(today, 7.00)],
    )

    marks = om.get_option_marks("u1")

    assert marks[sid]["mark"] == 7.00
    assert marks[sid]["prevClose"] == 7.70
    assert marks[sid]["currentValue"] == 2100.00
    assert marks[sid]["prevCloseValue"] == 2310.00
    assert marks[sid]["entryEstimated"] is False


def test_no_trade_today_reports_zero_day_move_not_a_fabrication(env, monkeypatch):
    sid = _insert_strategy(env, ext="bkopt:ba2", qty=3, entry_price=11.5,
                           entry_date="2026-08-17T19:01:49Z")
    from datetime import date as _date
    stale = _date.fromordinal(om._now_et().date().toordinal() - 3).isoformat()
    monkeypatch.setattr(om.massive, "get_daily_agg",
                        lambda *a, **k: [_bar(stale, 7.70)])

    marks = om.get_option_marks("u1")

    assert marks[sid]["currentValue"] == marks[sid]["prevCloseValue"] == 2310.00


@pytest.mark.parametrize("utc, bars, prev", [
    ("2026-12-18T22:00", ("2026-12-17", "2026-12-18"), 300.0),    # Friday evening
    ("2026-12-19T17:00", ("2026-12-17", "2026-12-18"), 300.0),    # Saturday
    ("2026-12-21T08:59", ("2026-12-17", "2026-12-18"), 300.0),    # Monday, 3:59 in New York
    ("2026-12-21T09:00", ("2026-12-17", "2026-12-18"), 400.0),    # 4:00: Monday's day, no trade in it yet
    ("2027-01-01T17:00", ("2026-12-30", "2026-12-31"), 300.0),    # New Year's Day
    ("2026-12-19T17:00", ("2026-12-16", "2026-12-17"), 400.0),    # Saturday, and no trade on Friday
])
def test_while_the_market_is_shut_an_option_keeps_the_move_of_the_last_session(env, monkeypatch, utc, bars, prev):
    sid = _insert_strategy(env, ext="bkopt:ba3", qty=1, entry_price=2.0, entry_date="2026-12-01T19:01:49Z")
    monkeypatch.setattr(om.massive, "get_daily_agg", lambda *a, **k: [_bar(bars[0], 3.0), _bar(bars[1], 4.0)])
    monkeypatch.setattr(om, "_now_et", lambda: datetime.fromisoformat(utc).replace(tzinfo=timezone.utc).astimezone(om._ET))

    marks = om.get_option_marks("u1")

    assert (marks[sid]["currentValue"], marks[sid]["prevCloseValue"]) == (400.0, prev)


def test_short_strategy_values_are_negative(env, monkeypatch):
    sid = _insert_strategy(env, ext="bkopt:short", qty=1, entry_price=5.0,
                           side="sell", entry_date="2026-08-17T19:01:49Z")
    today = om._now_et().date().isoformat()
    monkeypatch.setattr(om.massive, "get_daily_agg",
                        lambda *a, **k: [_bar(today, 3.0)])

    marks = om.get_option_marks("u1")

    assert marks[sid]["currentValue"] == -300.00


def test_carried_in_strategies_are_flagged_entry_estimated(env, monkeypatch):
    sid = _insert_strategy(env, ext="bkoptpos:acct:BA:250.0:2027-01-15:call:buy",
                           qty=3, entry_price=11.5,
                           entry_date="2026-08-20T21:07:37Z")
    today = om._now_et().date().isoformat()
    monkeypatch.setattr(om.massive, "get_daily_agg",
                        lambda *a, **k: [_bar(today, 7.0)])

    marks = om.get_option_marks("u1")

    assert marks[sid]["entryEstimated"] is True


def test_no_bars_omits_the_strategy_never_zeroes_it(env, monkeypatch):
    _insert_strategy(env, ext="bkopt:dead", qty=3, entry_price=11.5,
                     entry_date="2026-08-17T19:01:49Z")
    monkeypatch.setattr(om.massive, "get_daily_agg", lambda *a, **k: [])

    assert om.get_option_marks("u1") == {}


def test_route_is_mounted():
    """The endpoint exists on the broker router (probe derived from
    router.routes, never a grep)."""
    from api.routers import broker_sync as router_mod
    paths = {r.path for r in router_mod.router.routes}
    assert "/api/j2/broker/option-marks" in paths
    # control: a sibling the probe is not looking for is also visible
    assert "/api/j2/broker/trust" in paths


# ── real-time snapshot path (preferred over daily aggs) ─────────────────────

def _snap(*, bid=0, ask=0, mid=0, day_close=0, prev_close=0, last_trade=0, traded=None):
    at = int(datetime(*traded, tzinfo=om._ET).timestamp()) * 10**9 if traded else None
    return {
        "last_quote": {"bid": bid, "ask": ask, "midpoint": mid},
        "day": {"close": day_close, "previous_close": prev_close, "last_updated": at},
        "last_trade": {"price": last_trade, "sip_timestamp": at},
    }


def test_snapshot_midpoint_is_the_preferred_mark(env, monkeypatch):
    """Live NBBO midpoint = the mark brokers display. 3 contracts × mid 7.10
    × 100 = 2130; day baseline from the session's own previous_close 9.03."""
    sid = _insert_strategy(env, ext="bkopt:snap1", qty=3, entry_price=11.5,
                           entry_date="2026-08-17T19:01:49Z")
    monkeypatch.setattr(om.massive, "get_option_snapshot",
                        lambda u, o: _snap(bid=7.0, ask=7.2, mid=7.10,
                                           day_close=7.0, prev_close=9.03))
    marks = om.get_option_marks("u1")
    assert marks[sid]["mark"] == 7.10
    assert marks[sid]["prevClose"] == 9.03
    assert marks[sid]["currentValue"] == 2130.00
    assert marks[sid]["prevCloseValue"] == 2709.00
    assert marks[sid]["source"] == "snapshot"


def test_zeroed_overnight_book_never_marks_at_zero(env, monkeypatch):
    """Overnight the NBBO is zeroed (bid=ask=mid=0, verified live 8/21) —
    midpoint must be ignored and the session close used instead."""
    sid = _insert_strategy(env, ext="bkopt:snap2", qty=3, entry_price=11.5,
                           entry_date="2026-08-17T19:01:49Z")
    monkeypatch.setattr(om.massive, "get_option_snapshot",
                        lambda u, o: _snap(day_close=7.0, prev_close=9.03))
    marks = om.get_option_marks("u1")
    assert marks[sid]["mark"] == 7.0
    assert marks[sid]["currentValue"] == 2100.00
    assert marks[sid]["prevCloseValue"] == 2709.00


def test_snapshot_failure_falls_back_to_daily_aggs(env, monkeypatch):
    sid = _insert_strategy(env, ext="bkopt:snap3", qty=3, entry_price=11.5,
                           entry_date="2026-08-17T19:01:49Z")
    monkeypatch.setattr(om.massive, "get_option_snapshot", lambda u, o: None)
    today = om._now_et().date().isoformat()
    monkeypatch.setattr(om.massive, "get_daily_agg",
                        lambda *a, **k: [_bar(today, 7.0)])
    marks = om.get_option_marks("u1")
    assert marks[sid]["currentValue"] == 2100.00
    assert marks[sid]["source"] == "aggs"


# ── the close before: of the session before the one the pages show ─────────

def _at(env, monkeypatch, when, *, trades, snap, quotes=None):
    """One bought call at that New York time. `trades` {day: last trade}, `quotes` {day: (bid, ask)}: (its row, what was asked for)."""
    asked = []

    def daily(occ, start, end, **_k):
        asked.append(("trades", start, end))
        return [_bar(d, c) for d, c in trades.items() if start <= d <= end]

    def until(occ, moment):
        asked.append(("quotes", moment.strftime("%m-%d %H:%M")))
        seen = [q for d, q in (quotes or {}).items() if d <= moment.date().isoformat()]
        return [{"bid_price": b, "ask_price": a} for b, a in reversed(seen)]

    monkeypatch.setattr(om, "_now_et", lambda: datetime(*when, tzinfo=om._ET))
    monkeypatch.setattr(om.massive, "get_daily_agg", daily)
    monkeypatch.setattr(om, "_quotes_until", until)
    monkeypatch.setattr(om.massive, "get_option_snapshot", lambda u, o: _snap(**snap) if snap else None)
    if "one" not in env:
        env["one"] = _insert_strategy(env, ext="bkopt:one", qty=1, entry_price=3.0, entry_date="2026-12-01T16:00:00Z")
    row = om.get_option_marks("u1")[env["one"]]
    return (row["prevCloseValue"], row["currentValue"]), asked


# As the vendor sent it on 2027-01-01, a holiday, at 12:42 New York: the contract's next day has begun there.
NVDA_BEFORE = {"2026-12-29": 8.99, "2026-12-30": 7.00}
NVDA = {**NVDA_BEFORE, "2026-12-31": 5.70}
TURNED = dict(bid=5.65, ask=5.75, mid=5.70, day_close=5.70, prev_close=5.70)
NIGHTS = [(2026, 12, 31, 18, 0), (2026, 12, 31, 23, 30), (2027, 1, 1, 3, 59), (2027, 1, 1, 12, 42), (2027, 1, 2, 12, 0), (2027, 1, 3, 21, 0),
          (2027, 1, 4, 3, 59)]


@pytest.mark.parametrize("snap", [TURNED, None], ids=["snapshot", "daily bars only"])
@pytest.mark.parametrize("when", NIGHTS)
def test_the_last_sessions_move_stays_until_the_next_one_begins(env, monkeypatch, when, snap):
    """7.00 on Wednesday, 5.70 on Thursday: −$130 all evening, on New Year's Day, at the weekend and until Monday 4:00."""
    values, _ = _at(env, monkeypatch, when, trades=NVDA, snap=snap)
    assert values == (700.0, 570.0)


@pytest.mark.parametrize("when", [(2027, 1, 4, 4, 0), (2027, 1, 4, 9, 30), (2027, 1, 4, 15, 59), (2027, 1, 4, 20, 0)])
def test_from_four_on_the_new_day_starts_at_the_last_close(env, monkeypatch, when):
    values, _ = _at(env, monkeypatch, when, trades={**NVDA, "2027-01-04": 6.20}, snap=dict(bid=6.1, ask=6.3, mid=6.2, day_close=6.2, prev_close=5.7))
    assert values == (570.0, 620.0)


def test_the_riddle_of_august_2026_is_solved_as_the_broker_had_it(env, monkeypatch):
    """Saturday, August 29: by us −$10 on Friday (675 to 665), by the broker +$10 (655 to 665). 675 was Friday's own last trade."""
    values, _ = _at(env, monkeypatch, (2026, 8, 29, 12, 0), trades={"2026-08-27": 6.55, "2026-08-28": 6.75},
                    snap=dict(bid=6.45, ask=6.85, mid=6.65, day_close=6.75, prev_close=6.75))
    assert values == (655.0, 665.0)


# A call that had not traded since December 24.
GME, BOOK = {"2026-12-23": 4.37, "2026-12-24": 4.55}, {"2026-12-30": (3.45, 4.75), "2026-12-31": (3.75, 4.30)}
EMPTY = dict(day_close=4.55, prev_close=4.55, traded=(2026, 12, 24, 9, 30))
QUOTED = dict(EMPTY, bid=3.75, ask=4.30, mid=4.025)


@pytest.mark.parametrize("when", [(2026, 12, 31, 15, 0), *NIGHTS])
def test_an_old_trade_is_not_lost_again_every_day(env, monkeypatch, when):
    values, _ = _at(env, monkeypatch, when, trades=GME, quotes=BOOK, snap=QUOTED)
    assert values == (410.0, 402.5)


@pytest.mark.parametrize("when", NIGHTS)
def test_an_emptied_book_changes_nothing_at_night(env, monkeypatch, when):
    values, _ = _at(env, monkeypatch, when, trades=GME, quotes=BOOK, snap=EMPTY)
    assert values == (410.0, 402.5)


def test_before_the_open_an_emptied_book_has_made_nothing_yet(env, monkeypatch):
    values, _ = _at(env, monkeypatch, (2027, 1, 4, 8, 0), trades=GME, quotes=BOOK, snap=EMPTY)
    assert values == (402.5, 402.5)


@pytest.mark.parametrize("trades", [{**NVDA, "2026-12-31": 0.03}, NVDA_BEFORE, {}], ids=["", "the bar of today is not there yet", "the bars do not answer"])
def test_nobody_bids_then_a_trade_of_today_counts_and_not_last_nights_quote(env, monkeypatch, trades):
    values, _ = _at(env, monkeypatch, (2026, 12, 31, 15, 0), trades=trades, snap=dict(ask=0.05, day_close=0.03, prev_close=7.0, traded=(2026, 12, 31, 10, 0)))
    assert values == (700.0, 3.0)


@pytest.mark.parametrize("when,snap", [((2027, 1, 4, 9, 30), EMPTY), ((2027, 1, 4, 15, 0), {**EMPTY, "ask": 4.3}), ((2027, 1, 4, 18, 0), {**EMPTY, "ask": 4.3})],
                         ids=["no quote yet at 9:30", "nobody bids by day", "nobody bids, in the evening"])
def test_an_old_trade_is_never_set_against_a_quote(env, monkeypatch, when, snap):
    """Last traded at 4.55 on December 24, last quoted at 4.025 on Thursday: on Monday it has made nothing, not +$52."""
    values, _ = _at(env, monkeypatch, when, trades=GME, quotes={**BOOK, "2027-01-04": (0, 4.3)}, snap=snap)
    assert values == (402.5, 402.5)


def test_a_contract_of_that_day_has_no_close_before_at_night_either(env, monkeypatch):
    """Its previous_close is its own last trade then: 3.20 against the last quote of 3.50 is no move."""
    values, _ = _at(env, monkeypatch, (2027, 1, 1, 12, 0), trades={"2026-12-31": 3.20}, snap=dict(bid=3.4, ask=3.6, mid=3.5, day_close=3.2, prev_close=3.2))
    assert values == (350.0, 350.0)


def test_without_a_trade_or_a_quote_then_the_last_trade_stands_and_without_any_the_vendors_word(env, monkeypatch):
    when = (2026, 12, 31, 15, 0)
    assert _at(env, monkeypatch, when, trades=GME, snap=QUOTED)[0] == (455.0, 402.5)
    om._reset_cache_for_tests()
    assert _at(env, monkeypatch, when, trades={}, snap={**QUOTED, "prev_close": 5.0})[0] == (500.0, 402.5)


def test_what_is_settled_is_asked_for_once_and_what_was_missing_once_a_minute(env, monkeypatch):
    clock = [1_000_000.0]
    monkeypatch.setattr(om.time, "time", lambda: clock[0])

    def asks_of_an_hour(**kw):
        om._reset_cache_for_tests()
        _, asked = _at(env, monkeypatch, (2027, 1, 1, 12, 42), **kw)
        for _ in range(60):
            clock[0] += 60
            om.get_option_marks("u1")
        return asked

    assert asks_of_an_hour(trades=NVDA, snap=TURNED) == [("trades", "2026-12-22", "2027-01-01")]
    assert asks_of_an_hour(trades=GME, quotes=BOOK, snap=EMPTY) == [("trades", "2026-12-22", "2027-01-01"), ("quotes", "12-30 16:20"), ("quotes", "12-31 16:20")]
    assert len(asks_of_an_hour(trades=GME, snap=QUOTED)) == 2 * 61


def test_after_a_failed_request_the_close_before_is_right_a_minute_later(env, monkeypatch):
    """An empty list is all a failed request says. Taken for "no trade", the quote stood in for the close until the next morning."""
    clock = [1_000_000.0]
    monkeypatch.setattr(om.time, "time", lambda: clock[0])
    at = dict(when=(2027, 1, 4, 12, 0), quotes={"2026-12-31": (5.0, 7.0)}, snap=dict(bid=6.1, ask=6.3, mid=6.2, day_close=6.2, prev_close=5.7))
    assert _at(env, monkeypatch, trades={}, **at)[0] == (600.0, 620.0)
    clock[0] += 60
    assert _at(env, monkeypatch, trades=NVDA, **at)[0] == (570.0, 620.0)


def test_a_quote_of_ten_past_four_is_not_the_last_one_yet(env, monkeypatch):
    """Options on index funds trade until 16:15."""
    clock = [1_000_000.0]
    monkeypatch.setattr(om.time, "time", lambda: clock[0])
    at = dict(trades=NVDA, snap=dict(ask=5.0, day_close=5.7, prev_close=7.0, traded=(2026, 12, 31, 16, 2)))
    assert _at(env, monkeypatch, (2026, 12, 31, 16, 10), quotes={"2026-12-31": (5.0, 5.2)}, **at)[0] == (700.0, 510.0)
    clock[0] += 3600
    assert _at(env, monkeypatch, (2026, 12, 31, 17, 10), quotes={"2026-12-31": (5.4, 5.6)}, **at)[0] == (700.0, 550.0)


def test_the_quotes_are_asked_for_up_to_the_end_of_that_session(monkeypatch):
    """Half an hour's difference would be the next session's first quotes, or none."""
    paths = []

    class Client:
        def get_rest_json(self, path):
            paths.append(path)
            return {"results": [{"bid_price": 0, "ask_price": 0}, {"bid_price": 3.45, "ask_price": 4.75}]}

    monkeypatch.setattr(om.massive, "_get_client", lambda: Client())
    om._reset_cache_for_tests()
    assert om._last_quote("O:GME270122C00017000", datetime(2026, 12, 30).date()) == pytest.approx(4.10)
    until = int(datetime(2026, 12, 30, 16, 20, tzinfo=om._ET).timestamp()) * 10**9
    assert paths == [f"/v3/quotes/O:GME270122C00017000?timestamp.lte={until}&order=desc&sort=timestamp&limit=10"]
    om._reset_cache_for_tests()


@pytest.mark.parametrize("bought, last, ext, made", (
    ("2026-08-10T14:00:05Z", 0.01, "bkopt:ba", -180.0), ("2026-08-21T14:00:05Z", 0.01, "bkopt:ba", -300.0), ("2026-08-21T14:00:05Z", 0.01, "bkoptpos:ba", -180.0),
    ("2026-08-10T14:00:05Z", 1.40, "bkopt:ba", None)),
    ids=("held for long", "bought on its last day", "only the list tells of it, and nobody knows since when", "in the money it became shares"))
def test_one_that_ran_out_counts_until_its_record_comes(env, monkeypatch, bought, last, ext, made):
    """Two calls that end on Friday, August 21, at 0.90 the day before, bought at 1.50. On Saturday the broker's list does not name them any more, and
    the record of their end comes on Monday: until 2027-01-02 "Today" left out what Friday did to them, the whole weekend."""
    sid = _insert_strategy(env, ext=ext, qty=2, entry_price=1.5, entry_date=bought, expiration="2026-08-21")
    with closing(auth_db.get_connection()) as conn, conn:
        conn.execute("UPDATE j2_option_strategies SET broker_current_value = 0 WHERE id = ?", (sid,))      # what the sync writes then
    monkeypatch.setattr(om, "_now_et", lambda: datetime(2026, 8, 22, 12, 0, tzinfo=om._ET))
    monkeypatch.setattr(om.massive, "get_daily_agg", lambda *a, **k: [_bar("2026-08-20", 0.90), _bar("2026-08-21", last)])
    said = {"ended": True, "accountId": env["j2"], "day": "2026-08-21", "made": made, "openedAt": None}
    for _ in range(2):      # and from what was kept of the first answer
        assert om.get_option_marks("u1") == ({} if made is None else {sid: said})


def test_one_that_ran_out_the_week_before_is_no_part_of_today(env, monkeypatch):
    """Its record never came. On Saturday it is the day that is shown, and on Tuesday nothing is said of it any more."""
    sid = _insert_strategy(env, ext="bkopt:ba", qty=2, entry_price=1.5, entry_date="2026-08-10T14:00:05Z", expiration="2026-08-21")
    with closing(auth_db.get_connection()) as conn, conn:
        conn.execute("UPDATE j2_option_strategies SET broker_current_value = 0 WHERE id = ?", (sid,))
    monkeypatch.setattr(om.massive, "get_daily_agg", lambda *a, **k: [_bar("2026-08-20", 0.90), _bar("2026-08-21", 0.01)])
    seen = []
    for day in (22, 25):
        om._reset_cache_for_tests()
        monkeypatch.setattr(om, "_now_et", lambda day=day: datetime(2026, 8, day, 12, 0, tzinfo=om._ET))
        seen.append({k: v["made"] for k, v in om.get_option_marks("u1").items()})
    assert seen == [{sid: -180.0}, {}]


def test_a_multi_leg_strategy_is_omitted_never_last_leg_priced(tmp_path, monkeypatch):
    """The per-leg loop keyed out[id] — a multi-leg strategy's value silently
    became its LAST leg's (a debit spread priced as its long leg with no
    short offset). Multi-leg rows are now skipped wholesale; the frontend
    falls back to the correctly-netted brokerCurrentValue."""
    from api.services import auth_db as _adb
    from api.services.journal_two.db import ensure_schema
    from api.services.journal_two.broker import option_marks as om
    monkeypatch.setattr(_adb, "_DB_PATH", str(tmp_path / "auth.db"))
    conn = _adb.get_connection()
    ensure_schema(conn)
    conn.execute(
        "INSERT INTO j2_option_strategies (id, user_id, account_id, underlying,"
        " strategy_type, direction, net_entry, entry_date, status, source,"
        " external_id, created_at, updated_at)"
        " VALUES ('ml1', 'u1', 'a1', 'AAPL', 'vertical_debit_call', 'bullish',"
        " 300.0, '2026-08-01', 'open', 'broker', 'bkopt:ml', '2026-08-01',"
        " '2026-08-01')")
    for i, (side, strike) in enumerate((("buy", 100.0), ("sell", 105.0))):
        conn.execute(
            "INSERT INTO j2_option_legs (id, strategy_id, leg_index, side,"
            " contract_type, strike, expiration, qty, entry_price)"
            " VALUES (?, 'ml1', ?, ?, 'call', ?, '2026-12-18', 1, 1.5)",
            (f"leg{i}", i, side, strike))
    conn.commit()
    conn.close()
    om._reset_cache_for_tests()
    monkeypatch.setattr(om, "_snapshot_for", lambda u, occ: {"day": {"close": 2.0}})
    out = om.get_option_marks("u1")
    assert out == {}          # omitted entirely — never a one-leg total
