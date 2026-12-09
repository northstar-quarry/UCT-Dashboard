"""The Journal workspace's measures (2026-12-08), each on a hand-worked book.

The book: four trades on four days.
    day 1  Win   +200   r +2.0   mfe 3.0  mae -0.5  eff 0.50  risk 100
    day 2  Loss  -100   r -1.0   mfe 0.5  mae -1.0  eff 0.00  risk 100
    day 3  Win   +400   r +4.0   mfe 5.0  mae -0.2  eff 0.80  risk 100
    day 4  Loss  -100   r -1.0   (no price path)              risk 300
"""
import math

import pytest

from api.services.journal_two.measures import MEASURES
from api.services.journal_two.widget_engine import measures as wmeasures, payload


def _t(i, net, r, **more):
    return {"id": i, "day": f"2026-11-0{i}", "net": float(net), "gross": float(net), "fees": 0.0,
            "result": "Win" if net > 0 else "Loss", "r": r, **more}


BOOK = [
    _t(1, 200, 2.0, mfe_r=3.0, mae_r=-0.5, exit_efficiency=0.5, risk_dollars=100.0),
    _t(2, -100, -1.0, mfe_r=0.5, mae_r=-1.0, exit_efficiency=0.0, risk_dollars=100.0),
    _t(3, 400, 4.0, mfe_r=5.0, mae_r=-0.2, exit_efficiency=0.8, risk_dollars=100.0),
    _t(4, -100, -1.0, risk_dollars=300.0),
]


def v(key, rows=BOOK):
    return MEASURES[key].fn(rows)


def test_excursion_averages_leave_out_the_trade_with_no_price_path():
    assert v("avg_mfe_r").value == pytest.approx((3.0 + 0.5 + 5.0) / 3)
    assert v("avg_mae_r").value == pytest.approx((-0.5 - 1.0 - 0.2) / 3)
    assert v("avg_exit_efficiency").value == pytest.approx((0.5 + 0.0 + 0.8) / 3)
    for k in ("avg_mfe_r", "avg_mae_r", "avg_exit_efficiency"):
        assert (v(k).n, v(k).have) == (4, 3)
    assert v("avg_risk").value == pytest.approx(150.0) and v("avg_risk").have == 4


def test_r_spread_is_the_sample_standard_deviation_and_sqn_is_built_on_it():
    # R: 2, -1, 4, -1. mean 1. squared deviations 1 + 4 + 9 + 4 = 18. 18 / 3 = 6.
    assert v("r_spread").value == pytest.approx(math.sqrt(6))
    assert v("sqn").value == pytest.approx(1 / math.sqrt(6) * 2)
    one = BOOK[:1]
    assert v("r_spread", one).value is None and v("sqn", one).value is None
    same = [_t(1, 100, 1.0), _t(2, 100, 1.0)]
    assert v("r_spread", same).value == 0 and v("sqn", same).value is None


def test_breakeven_win_rate_and_kelly_come_from_the_payoff():
    # average win 300, average loss 100: payoff 3. Break even at 1 / 4. Win rate 1 / 2.
    assert v("payoff").value == pytest.approx(3.0)
    assert v("breakeven_win_rate").value == pytest.approx(0.25)
    assert v("kelly").value == pytest.approx(0.5 - 0.5 / 3)
    # one win of 100 against three losses of 100: payoff 1, win rate 1/4, Kelly -1/2 (no edge).
    bad = [_t(1, 100, 1.0), _t(2, -100, -1.0), _t(3, -100, -1.0), _t(4, -100, -1.0)]
    assert v("kelly", bad).value == pytest.approx(-0.5)
    wins_only = [_t(1, 100, 1.0), _t(2, 50, 0.5)]
    assert v("kelly", wins_only).value is None and v("breakeven_win_rate", wins_only).value is None


def test_recovery_factor_is_net_over_the_deepest_drawdown():
    # running total 200, 100, 500, 400: deepest fall 100 (twice). Net 400.
    assert v("max_drawdown").value == pytest.approx(-100.0)
    assert v("recovery_factor").value == pytest.approx(4.0)
    assert v("recovery_factor", [_t(1, 100, 1.0), _t(2, 50, 0.5)]).value is None
    assert v("recovery_factor", []).value is None


def test_top_win_share_is_the_best_winner_over_all_the_winners_made():
    assert v("top_win_share").value == pytest.approx(400 / 600)
    assert v("top_win_share", BOOK[1:2]).value is None


def test_every_new_measure_is_offered_to_closed_trades_with_a_format():
    new = ("avg_mfe_r", "avg_mae_r", "avg_exit_efficiency", "avg_adherence", "avg_risk",
           "avg_return_pct", "r_spread", "sqn", "breakeven_win_rate", "kelly", "recovery_factor",
           "top_win_share")
    offered = wmeasures.measures_for("closed_trades")
    for k in new:
        assert k in offered and k in payload.MEASURE_FMT, k
        assert MEASURES[k].fn([]).value is None
    assert "recovery_factor" in payload.PATH_DEPENDENT


def test_the_day_ratios_on_the_hand_worked_book():
    # Day nets 200, -100, 400, -100: mean 100, sample variance (100^2+200^2+300^2+200^2)/3 = 60000.
    assert v("day_spread").value == pytest.approx(math.sqrt(60000))
    assert v("day_sharpe").value == pytest.approx(100 / math.sqrt(60000))
    # Downside: the two red days' squares over ALL four days = 20000 / 4.
    assert v("day_sortino").value == pytest.approx(100 / math.sqrt(5000))
    assert v("day_sharpe").n == 4
    # Two trades on one day are ONE day.
    two = [_t(1, 300, 1.0), dict(_t(1, -100, -1.0), id=9), _t(2, 100, 1.0)]
    assert v("day_spread", two).n == 2 and v("day_spread", two).value == pytest.approx(math.sqrt(5000))


def test_the_day_ratios_refuse_what_they_cannot_say():
    assert v("day_spread", BOOK[:1]).value is None                 # one day has no spread
    assert v("day_sharpe", [_t(1, 50, 1.0), _t(2, 50, 1.0)]).value is None   # every day the same
    assert v("day_sortino", [_t(1, 50, 1.0), _t(2, 80, 1.0)]).value is None  # no red day


def test_risk_variation_is_the_spread_of_risk_over_its_average():
    # Risk 100, 100, 100, 300: mean 150, sample sd 100.
    assert v("risk_variation").value == pytest.approx(100 / 150)
    assert v("risk_variation", [dict(BOOK[0]), {k: x for k, x in BOOK[1].items() if k != "risk_dollars"}]).value is None


def test_the_expectancy_range_on_the_hand_worked_book():
    # Nets 200, -100, 400, -100: mean 100, sample sd sqrt(60000), standard error sd / 2.
    half = 1.96 * math.sqrt(60000) / 2
    assert v("expectancy_low").value == pytest.approx(100 - half)
    assert v("expectancy_high").value == pytest.approx(100 + half)
    assert v("expectancy_low").value < v("expectancy").value < v("expectancy_high").value
    assert v("expectancy_low", BOOK[:1]).value is None          # one trade has no range
    same = [_t(1, 50, 1.0), _t(2, 50, 1.0)]
    assert v("expectancy_low", same).value == v("expectancy_high", same).value == pytest.approx(50)



def _book(nets):
    return [_t(i, net, None) for i, net in enumerate(nets)]


def sv(key, rows):
    return v(key, rows).value


def test_a_replay_of_trades_that_only_win_never_draws_down_and_never_loses():
    rows = _book([10.0] * 30)
    assert sv("sim_loss_chance", rows) == 0.0
    assert sv("sim_drawdown", rows) == 0.0 and sv("sim_drawdown_bad", rows) == 0.0


def test_a_replay_of_trades_that_only_lose_falls_the_whole_way():
    # 100 trades of -10 each: every run ends at -1,000, and that fall is its drawdown
    rows = _book([-10.0] * 30)
    assert sv("sim_loss_chance", rows) == 1.0
    assert sv("sim_drawdown", rows) == pytest.approx(-1000.0)
    assert sv("sim_drawdown_bad", rows) == pytest.approx(-1000.0)


def test_a_replay_of_a_coin_flip_book_sits_where_a_coin_flip_does():
    # +10 or -10 at even odds over 100 trades: a loss a little under half the time (an exact tie,
    # about 8 runs in 100, is not a loss), and the typical drop is some ten trades' worth.
    rows = _book([10.0, -10.0] * 15)
    assert 0.38 <= sv("sim_loss_chance", rows) <= 0.54
    typical, bad = sv("sim_drawdown", rows), sv("sim_drawdown_bad", rows)
    assert -180.0 <= typical <= -80.0
    assert bad < typical and -400.0 <= bad <= -180.0
    assert typical % 10 == 0 and bad % 10 == 0          # a drop is a whole number of trades


def test_a_replay_gives_the_same_answer_for_the_same_trades_and_needs_thirty():
    rows = _book([30.0, -10.0, -10.0, 15.0] * 8)
    assert [sv(k, rows) for k in ("sim_loss_chance", "sim_drawdown", "sim_drawdown_bad")] == \
           [sv(k, list(reversed(rows))) for k in ("sim_loss_chance", "sim_drawdown", "sim_drawdown_bad")]
    for key in ("sim_loss_chance", "sim_drawdown", "sim_drawdown_bad"):
        assert sv(key, _book([10.0, -10.0] * 14 + [10.0])) is None       # 29 trades
        assert payload.MEASURE_FMT[key] in ("pct", "money")
