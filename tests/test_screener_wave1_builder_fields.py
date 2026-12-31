import pytest


def test_rs_fields_carries_period_returns():
    from api.services.screener.snapshot_builder import rs_fields
    out = rs_fields({"rs_rank": 91, "rs_score": 44.2,
                     "returns": {"1w": 2.0, "1m": 8.0, "3m": 30.5, "6m": 55.1}})
    assert out["chg_pct_3m"] == 30.5
    assert out["chg_pct_6m"] == 55.1
    assert rs_fields({"rs_rank": 50}).get("chg_pct_3m") is None


def test_dollar_vol_derivation():
    from api.services.screener import snapshot_builder
    bars = [{"o": 100, "h": 101, "l": 99, "c": 100, "v": 2_000_000}] * 40
    row = snapshot_builder.build_row("T", bars, None, None)
    assert row["dollar_vol_30d"] == row["price"] * row["avg_volume_30d"]
    row = snapshot_builder.build_row("T", [], None, None)
    assert row["dollar_vol_30d"] is None


# --------------------------------------------------------------------------- #
# the changes since 3 and 6 months ago: every row's own bars
# --------------------------------------------------------------------------- #

RATED = {"rs_rank": 91, "rs_score": 44.2, "returns": {"1w": 2.0, "1m": 8.0, "3m": 30.5, "6m": 55.1}}


def _closes(n):
    return [round(50 + i * 0.25 + (i * 7 % 11) * 0.3, 2) for i in range(n)]


def _row(closes, rs_row=None):
    from api.services.screener import snapshot_builder
    bars = [{"t": 20260101 + i, "o": c, "h": c, "l": c, "c": c, "v": 2_000_000} for i, c in enumerate(closes)]
    return snapshot_builder.build_row("T", bars, None, None, rs_row=rs_row, identity_state={})


def _change(closes, back):
    return round((closes[-1] / closes[-1 - back] - 1) * 100, 2)


def test_every_row_with_the_bars_has_its_change_over_three_and_six_months():
    """2026-12-29: 2,109 of 5,129 stocks and 5,328 of 5,333 funds had no 3-month change, and were missing from every scan
    that asked for one: it came with the strength rating alone, which follows some 3,700 companies."""
    closes = _closes(200)
    row = _row(closes)
    assert (row["chg_pct_3m"], row["chg_pct_6m"]) == (_change(closes, 63), _change(closes, 126))
    assert row["rs_rank"] is None
    # a rated company reads the same way as every other row: the sessions its 1 week and 1 month are counted on
    assert (_row(closes, RATED)["chg_pct_3m"], _row(closes, RATED)["chg_pct_6m"]) == (row["chg_pct_3m"], row["chg_pct_6m"])
    assert _row(closes, RATED)["rs_rank"] == 91


def test_every_row_with_the_bars_has_its_rs_return():
    """2026-12-31: tonight's table had the RS return of the 3,231 stocks the rating follows, a past day that of all 11,000 names."""
    from api.services.screener import asof_columns
    closes = _closes(200)
    r3, r6, m1, w1 = (_change(closes, n) for n in (63, 126, 21, 5))
    row = _row(closes)
    assert row["rs_return"] == pytest.approx(.4 * r3 + .2 * r6 + .2 * m1 + .2 * w1, abs=0.02) and row["rs_rank"] is None
    bars = [{"t": 20260101 + i, "o": c, "h": c, "l": c, "c": c, "v": 2_000_000} for i, c in enumerate(closes)]
    assert row["rs_return"] == asof_columns.ticker_columns(bars, "T", None, None)["rs_return"], "as a past day has it"
    assert _row(closes, RATED)["rs_return"] == 44.2, "the rating's own where it has one"
    # what is missing is left out and the rest weighs more; without three months there is none
    short = _closes(100); r3, m1, w1 = (_change(short, n) for n in (63, 21, 5))
    assert _row(short)["rs_return"] == pytest.approx((.4 * r3 + .2 * m1 + .2 * w1) / .8, abs=0.02)
    assert (_row(_closes(64))["rs_return"] is not None, _row(_closes(63))["rs_return"], _row(_closes(63), RATED)["rs_return"]) == (True, None, 44.2)


def test_the_ratings_change_stands_in_where_the_bars_do_not_reach_back():
    assert (_row(_closes(64))["chg_pct_3m"], _row(_closes(63))["chg_pct_3m"]) == (_change(_closes(64), 63), None)
    assert (_row(_closes(127))["chg_pct_6m"], _row(_closes(126))["chg_pct_6m"]) == (_change(_closes(127), 126), None)
    assert _row(_closes(63))["chg_pct_1m"] == _change(_closes(63), 21), "one session short of it costs nothing else"
    row = _row(_closes(100), RATED)
    assert (row["chg_pct_3m"], row["chg_pct_6m"]) == (_change(_closes(100), 63), 55.1)
    assert (_row(_closes(20), RATED)["chg_pct_3m"], _row(_closes(20), RATED)["chg_pct_6m"]) == (30.5, 55.1)


@pytest.mark.parametrize("sessions, withheld", [
    (62, "chg_pct_3m live_base_close_3m chg_pct_6m live_base_close_6m"), (63, "chg_pct_3m chg_pct_6m live_base_close_6m"),
    (64, "chg_pct_6m live_base_close_6m"), (125, "chg_pct_6m live_base_close_6m"), (126, "chg_pct_6m"), (127, "")])
def test_a_break_in_the_prices_counts_as_far_back_as_a_change_reads(monkeypatch, sessions, withheld):
    """Three months are 63 sessions, so 64 closes; what the next session's live price is set against lies 63 back from it."""
    from api.services.screener import technicals
    monkeypatch.setattr(technicals, "series_contradicts_itself", lambda bars: (4, sessions))
    ours = {"chg_pct_3m", "chg_pct_6m", "live_base_close_3m", "live_base_close_6m"}
    assert technicals.seam_withheld_columns([]) & ours == set(withheld.split())


def test_a_series_that_contradicts_itself_gives_neither():
    """Two steps down and back up by half inside a week, as a chart with two price scales: no change is counted across
    them, and nothing is left for the live price to count from. The rating reads another source and may say its own."""
    closes = _closes(200)
    broken = closes[:-30] + [c * 0.5 for c in closes[-30:-28]] + closes[-28:-26] + [c * 0.5 for c in closes[-26:-24]] + closes[-24:]
    row = _row(broken)
    assert (row["chg_pct_3m"], row["chg_pct_6m"], row["live_base_close_3m"], row["live_base_close_6m"]) == (None,) * 4
    assert row["chg_pct_1w"] is not None and row["rs_return"] is None, "a week does not reach the break, the RS return does"
    row = _row(broken, RATED)
    assert (row["chg_pct_3m"], row["chg_pct_6m"], row["live_base_close_3m"], row["rs_return"]) == (30.5, 55.1, None, 44.2)
