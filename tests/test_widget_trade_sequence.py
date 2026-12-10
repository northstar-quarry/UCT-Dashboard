"""Where a trade sits in the run of trades a widget read (the Journal workspace, 2026-12-08):
the trade before it, first or later trade of its day, and how busy its day was. Hand-worked."""
from api.services.journal_two.widget_engine import sources


def _row(order, day, result):
    return {"id": order, "day": day, "result": result}


def test_the_sequence_fields_on_a_hand_worked_run():
    # Given newest first, as a scan reads them; exit order is the `id`.
    rows = [
        _row(6, "2026-11-04", "Win"),     # the only trade of 11-04, after a breakeven
        _row(5, "2026-11-03", "BE"),      # 4th of a four-trade day, after a loss
        _row(4, "2026-11-03", "Loss"),    # 3rd, after a loss
        _row(3, "2026-11-03", "Loss"),    # 2nd, after a win
        _row(2, "2026-11-03", "Win"),     # 1st of the day, after a loss
        _row(1, "2026-11-02", "Loss"),    # the first trade read: nothing before it
    ]
    sources._sequence(rows)
    by = {r["id"]: r for r in rows}
    assert [by[i]["prior_result"] for i in range(1, 7)] == [
        None, "After a loss", "After a win", "After a loss", "After a loss", "After a breakeven"]
    assert [by[i]["day_order"] for i in range(1, 7)] == [
        "First trade of the day", "First trade of the day", "Later trades", "Later trades",
        "Later trades", "First trade of the day"]
    assert [by[i]["day_load"] for i in range(1, 7)] == [
        "1 trade that day", "4 or more trades", "4 or more trades", "4 or more trades",
        "4 or more trades", "1 trade that day"]


def test_two_and_three_trade_days_share_a_band_and_a_trade_with_no_day_has_none():
    rows = [_row(1, "d1", "Win"), _row(2, "d1", "Win"), _row(3, "d2", "Win"), _row(4, "d2", "Loss"),
            _row(5, "d2", "Win"), _row(6, None, "Win")]
    sources._sequence(rows)
    assert {r["day_load"] for r in rows[:5]} == {"2 to 3 trades"}
    assert rows[5]["day_load"] is None and rows[5]["day_order"] is None
    assert rows[5]["prior_result"] == "After a win"


def test_the_three_fields_are_offered_as_splits_with_their_bands_in_order():
    f = sources.CLOSED.fields
    for key, bands in (("prior_result", sources.PRIOR_RESULTS), ("day_order", sources.DAY_ORDERS),
                       ("day_load", sources.DAY_LOADS)):
        assert f[key].split is True and tuple(f[key].bucket) == bands
    sources._sequence([])
