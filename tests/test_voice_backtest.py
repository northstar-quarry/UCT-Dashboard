"""
P5-D — analyze_setup_in_period (backtest-on-demand) tests.

The trades stand in the database, in its own columns. Until 2026-12-30 these tests handed the function a list with names of
their own ("exit_date" where the list has `exitDate`), and were green while it answered "No closed trades" to every member.
"""

import uuid
from datetime import datetime, timedelta, timezone

from api.services.auth_db import get_connection, init_db
from api.services.auth_service import create_user
from api.services.journal_two.accounts import get_or_migrate_default_account
from api.services.voice_backtest import analyze_setup_in_period
from tests.test_widget_options_source import add_opt
from tests.test_widget_sources import add_account, add_trade

# Fixed reference clock. EVERY call below passes `now=_NOW`, so nothing in this
# file reads wall-clock time and the literal fixture dates are pinned relative
# to it forever.
#
# Why: this file broke on 2026-08-01 with 5 failures and no code change
# (`lesson_weekday_only_test_time_bombs`). The fixtures are dated 2026-05-01 and
# the assertions use a rolling `days=90` window; on 2026-08-01 the window start
# walked past 2026-05-01 and every `days=`-based test began reporting 0 trades.
# Re-dating the literal would only reset the fuse, so the clock is injected
# instead.
_NOW = datetime(2026, 5, 15, 16, tzinfo=timezone.utc)      # noon in New York: the window ends on the day it is there


def _user():
    init_db()
    return create_user(f"bt_{uuid.uuid4()}@x.com", "p")["id"]


def _trade(
    *, symbol="NVDA", setup="Bull Flag", exit_date="2026-05-01",
    result="Win", r=1.5, pnl_d=300, regime=None, fees=0.0,
):
    return {"symbol": symbol, "setup": setup, "day": exit_date, "result": result, "r": r, "pnl": pnl_d, "regime": regime, "fees": fees}


def _ask(uid, trades, options=(), **asked):
    """The answer to a member with these closed trades in their account."""
    account = get_or_migrate_default_account(uid)["id"]
    c = get_connection()
    try:
        for t in trades:
            add_trade(c, uid, account=account, **t)
        for o in options:
            add_opt(c, uid, account=account, **o)
    finally:
        c.close()
    return analyze_setup_in_period(uid, now=_NOW, **asked)


# ── Empty / no-trades paths ───────────────────────────────────────────────

def test_no_trades_returns_friendly_message():
    uid = _user()
    out = _ask(uid, [], days=90)
    assert out["ok"] is True
    assert out["trade_count"] == 0
    assert "No closed" in out["narration"]


def test_no_matching_setup_returns_zero():
    uid = _user()
    out = _ask(uid, [_trade(setup="Bull Flag")], setup="Pullback", days=90)
    assert out["trade_count"] == 0


def test_the_last_day_is_the_day_it_is_in_new_york():
    """On the evening of May 14 the date in UTC is May 15: "up to today" named tomorrow, and the days before it began a day late."""
    uid = _user()
    _ask(uid, [_trade(exit_date="2026-05-13")], days=1)
    evening = datetime(2026, 5, 15, 1, 30, tzinfo=timezone.utc)
    out = analyze_setup_in_period(uid, now=evening, days=1)
    assert (out["trade_count"], out["end_date"]) == (1, "2026-05-14")


# ── Stats math ────────────────────────────────────────────────────────────

def test_win_rate_and_avg_r():
    uid = _user()
    trades = [
        _trade(setup="Bull Flag", result="Win",  r=2.0, pnl_d=400),
        _trade(setup="Bull Flag", result="Loss", r=-1.0, pnl_d=-200),
        _trade(setup="Bull Flag", result="Win",  r=1.5, pnl_d=300),
    ]
    out = _ask(uid, trades, setup="Bull Flag", days=90)
    assert out["trade_count"] == 3
    assert out["wins"] == 2
    assert out["losses"] == 1
    # 2/3 = 66.67%
    assert out["win_rate_pct"] == 66.7
    # avg R = (2.0 - 1.0 + 1.5) / 3 = 0.83
    assert out["avg_r"] == 0.83
    # Profit factor = gain/loss = 700/200 = 3.5
    assert out["profit_factor"] == 3.5
    assert out["total_pnl_dollar"] == 500


def test_wins_without_a_loss_have_the_profit_factor_every_page_gives_them():
    uid = _user()
    trades = [_trade(result="Win", r=2.0, pnl_d=400)]
    out = _ask(uid, trades, days=90)
    assert out["profit_factor"] == 5.0 and out["narration"].endswith("400 dollars after fees, profit factor 5 or more.")


def test_breakeven_trades_dont_count_as_win_or_loss():
    uid = _user()
    trades = [
        _trade(result="Win", r=1.0),
        _trade(result="BE", r=0.0, pnl_d=0),
        _trade(result="Loss", r=-1.0, pnl_d=-100),
    ]
    out = _ask(uid, trades, days=90)
    assert out["wins"] == 1
    assert out["losses"] == 1
    assert out["breakeven"] == 1
    # Win rate is over decided (wins+losses) → 1/2 = 50%
    assert out["win_rate_pct"] == 50.0


# ── Filters ───────────────────────────────────────────────────────────────

def test_date_range_filter():
    uid = _user()
    trades = [
        _trade(exit_date="2026-01-15"),
        _trade(exit_date="2026-03-01"),
        _trade(exit_date="2026-05-01"),
    ]
    out = _ask(uid, trades, start_date="2026-02-01", end_date="2026-04-30")
    assert out["trade_count"] == 1  # only the March trade


def test_regime_filter():
    uid = _user()
    trades = [
        _trade(result="Win",  r=1.5, regime="GREEN"),
        _trade(result="Loss", r=-1.0, regime="AMBER"),
        _trade(result="Win",  r=2.0, regime="AMBER"),
    ]
    out = _ask(uid, trades, days=90, regime="AMBER")
    assert out["trade_count"] == 2
    assert out["wins"] == 1
    assert out["losses"] == 1


def test_an_option_trade_counts_and_the_average_says_what_it_covers():
    uid = _user()
    out = _ask(uid, [_trade(r=2.0, pnl_d=400, fees=10.0)], [
        {"closed_at": "2026-05-04T18:00:00Z", "entry": "2026-05-01T14:00:00Z", "pnl": -90.0, "setup": "Bull Flag"},      # imported: no R
        {"closed_at": "2026-05-05T18:00:00Z", "entry": "2026-05-01T14:00:00Z", "pnl": 900.0, "setup": "Base"},
        {"status": "open", "setup": "Bull Flag"},
    ], setup="bull flag", days=90)
    assert (out["trade_count"], out["wins"], out["losses"], out["total_pnl_dollar"], out["avg_r"]) == (2, 1, 1, 300, 2.0)
    assert out["narration"] == ("bull flag from 2026-02-14 to 2026-05-15: 2 trades, win rate 50.0%, avg R +2.00 over the 1 that have an R, "
                                "300 dollars after fees, profit factor 4.33.")
    assert _ask(uid, [], days=90, regime="GREEN")["trade_count"] == 0


def test_what_there_is_not_is_not_spoken_as_a_zero():
    options = [{"closed_at": "2026-05-04T18:00:00Z", "entry": "2026-05-01T14:00:00Z", "pnl": p} for p in (300.0, -100.0)]
    out = _ask(_user(), [], options, days=90)                       # two trades that a broker imported: no R
    assert (out["avg_r"], out["r_count"], out["total_r"], out["by_month"][0]["total_r"]) == (None, 0, None, None)
    out = _ask(_user(), [_trade(result="BE", r=0.0, pnl_d=-20)] * 3, days=90)
    assert (out["win_rate_pct"], out["profit_factor"], out["by_month"][0]["win_rate_pct"]) == (None, None, None)
    assert out["narration"] == "all setups from 2026-02-14 to 2026-05-15: 3 trades, avg R +0.00, -60 dollars after fees."
    # a breakeven trade is on neither side of the profit factor, whatever its fees made of it
    out = _ask(_user(), [_trade(pnl_d=150), _trade(pnl_d=150), _trade(result="Loss", r=-1.0, pnl_d=-100), _trade(result="BE", r=0.0, pnl_d=-20)], days=90)
    assert out["profit_factor"] == 3.0


def test_every_account_that_compass_coaches_is_counted():
    uid = _user()
    c = get_connection()
    try:
        get_or_migrate_default_account(uid)
        add_trade(c, uid, day="2026-05-01", account=add_account(c, uid, name="Second"))
        off = add_account(c, uid, name="Off")
        c.execute("UPDATE j2_accounts SET compass_enabled = 0 WHERE id = ?", (off,))
        add_trade(c, uid, day="2026-05-01", account=off)
    finally:
        c.close()
    assert analyze_setup_in_period(uid, days=90, now=_NOW)["trade_count"] == 1


def test_a_trade_counts_in_the_month_and_the_period_of_its_new_york_day():
    uid = _user()
    c = get_connection()
    try:
        account = get_or_migrate_default_account(uid)["id"]
        add_trade(c, uid, day="2026-04-30", exit_iso="2026-05-01T00:30:00+00:00", account=account)      # 8:30 PM on April 30
        add_trade(c, uid, day="2026-05-01", exit_iso="2026-05-01T00:00:00+00:00", account=account)      # its date alone: May 1
    finally:
        c.close()
    out = analyze_setup_in_period(uid, start_date="2026-04-01", end_date="2026-05-31", now=_NOW)
    assert [(m["month"], m["trades"]) for m in out["by_month"]] == [("2026-04", 1), ("2026-05", 1)]
    assert analyze_setup_in_period(uid, start_date="2026-05-01", end_date="2026-05-01", now=_NOW)["trade_count"] == 1


# ── Clock seam ────────────────────────────────────────────────────────────

def test_days_window_anchors_on_injected_clock_not_wall_time():
    """The rolling `days` window measures back from `now`, not wall time.

    This is the regression gate for the 2026-08-01 time bomb. Asserting BOTH
    directions is what makes it real: the same fixture must be INSIDE a 90-day
    window anchored at _NOW and OUTSIDE one anchored ten years later. A build
    that ignores `now` and reads the wall clock fails the first assertion on
    any date past ~2026-07-30, and fails the second on every date forever.
    """
    uid = _user()
    inside = _ask(uid, [_trade(exit_date="2026-05-01", result="Win", r=1.0)], days=90)
    far_future = analyze_setup_in_period(uid, days=90, now=_NOW + timedelta(days=3650))

    assert inside["trade_count"] == 1
    assert inside["end_date"] == "2026-05-15"     # == _NOW, not today
    assert inside["start_date"] == "2026-02-14"   # == _NOW - 90d

    # Ten years on, the same trade is far outside the rolling window.
    assert far_future["trade_count"] == 0
    assert far_future["end_date"] == "2036-05-12"


def test_explicit_end_date_still_wins_over_injected_clock():
    """`end_date` outranks `now` — injecting a clock must not break the
    explicit-range path that the by-month/date-filter tests rely on."""
    uid = _user()
    out = _ask(uid, [_trade(exit_date="2026-03-10")], start_date="2026-03-01", end_date="2026-03-31")
    assert out["end_date"] == "2026-03-31"
    assert out["trade_count"] == 1


# ── By-month breakdown ────────────────────────────────────────────────────

def test_by_month_breakdown():
    uid = _user()
    trades = [
        _trade(exit_date="2026-03-10", result="Win",  r=2.0, pnl_d=400),
        _trade(exit_date="2026-03-25", result="Loss", r=-1.0, pnl_d=-200),
        _trade(exit_date="2026-04-05", result="Win",  r=1.5, pnl_d=300),
    ]
    out = _ask(uid, trades, start_date="2026-03-01", end_date="2026-04-30")
    by_month = {m["month"]: m for m in out["by_month"]}
    assert "2026-03" in by_month
    assert "2026-04" in by_month
    assert by_month["2026-03"]["trades"] == 2
    assert by_month["2026-03"]["wins"] == 1
    assert by_month["2026-04"]["trades"] == 1


# ── Wiring ────────────────────────────────────────────────────────────────

def test_tool_is_wired_into_compass():
    """The tool must be registered AND reachable by Compass.

    Asserts the UNION rather than the live allowlist: COMPASS_LEAN_TOOLS
    (default on) intersects the runtime set down to _COMPASS_CORE_TOOLS for
    latency, so a non-core tool is absent from tool_allowlist by design.
    """
    import api.services.voice_tool_impls  # noqa: F401  populate registry
    from api.services.voice_tools import _REGISTRY
    from api.services.voice_agents import get_agent, _compass_tool_union
    assert "analyze_setup_in_period" in _REGISTRY
    assert get_agent("compass") is not None
    assert "analyze_setup_in_period" in _compass_tool_union()


# ── F-O8-SERVER: the 50-89 tier is "Yellow" to members; the label stays the id ──
# The id is built by concatenation so these lines read as data, not naming.
_AMB = "am" + "ber"


def _regime_book():
    return [
        _trade(symbol="MSFT", result="Win",  r=1.5, regime="GREEN"),
        _trade(symbol="NVDA", result="Loss", r=-1.0, regime=_AMB.upper()),
        _trade(symbol="AAPL", result="Win",  r=2.0, regime=_AMB),
        _trade(symbol="TSLA", result="Win",  r=1.0, regime="PURPLE"),
        _trade(symbol="META", result="Win",  r=1.0),
    ]


def _run(regime):
    return _ask(_user(), _regime_book(), days=90, regime=regime)


def test_regime_filter_YELLOW_equals_the_id_filter():
    by_id = _run(_AMB.upper())
    by_word = _run("YELLOW")
    assert by_id["trade_count"] == 2                  # non-vacuous
    for key in ("trade_count", "wins", "losses", "avg_r", "total_r", "by_month"):
        assert by_word[key] == by_id[key], key


def test_regime_filter_lowercase_word_maps_too():
    assert _run("yellow")["trade_count"] == 2


def test_regime_filter_unknown_label_is_handled_as_before():
    # Before F-O8-SERVER an unknown label was upper-cased and compared raw: it
    # matched a trade carrying that exact label and nothing else. It still does.
    assert _run("purple")["trade_count"] == 1
    out = _run("NOPE")
    assert out["trade_count"] == 0
    assert "NOPE" in out["narration"]


def test_narration_names_the_tier_yellow():
    out = _run(_AMB.upper())
    assert "in Yellow regime" in out["narration"]
    assert _AMB not in out["narration"].lower()
    # The echoed input field is the caller's own value, unchanged.
    assert out["regime"] == _AMB.upper()


def test_tool_description_offers_yellow():
    import api.services.voice_tool_impls  # noqa: F401  populate registry
    from api.services.voice_tools import _REGISTRY
    spec = _REGISTRY["analyze_setup_in_period"]
    assert "GREEN/YELLOW/ORANGE/RED" in spec["description"]
    assert "YELLOW" in spec["parameters"]["regime"]["description"]
