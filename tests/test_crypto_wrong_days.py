"""(2026-12-25) Days FMP's rows of a coin are known to be another market's are never served (`crypto_bars.WRONG_DAYS`)."""
import datetime as dt

import pytest

from api import crypto_bars as cb

TODAY = dt.date(2026, 12, 20)
ONE = dt.timedelta(days=1)


def bar(d, px=1.0):
    t = int(dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc).timestamp())
    return {"t": t, "o": px, "h": px, "l": px, "c": px, "v": 1.0}


def days(first, last=TODAY, skip=()):
    out, d = {}, dt.date.fromisoformat(first)
    while d <= last:
        if d.isoformat() not in skip:
            out[d] = bar(d)
        d += ONE
    return out


def served(pair, by_date):
    return [cb._date_of(b["t"]).isoformat() for b in cb._newest_run(by_date, TODAY, pair)]


def test_a_short_wrong_stretch_is_left_out_and_the_years_before_it_stay():
    got = served("BEAMUSD", days("2024-01-01"))
    assert got[0] == "2024-01-01" and got[-1] == "2026-12-20"
    assert "2026-10-12" in got and "2026-11-28" in got
    assert not [d for d in got if "2026-10-13" <= d <= "2026-11-27"]


def test_the_next_tail_read_keeps_those_years_too():
    """The held copy already has the hole: reading the newest days again must not end the history at it."""
    held = {cb._date_of(b["t"]): b for b in cb._newest_run(days("2024-01-01"), TODAY, "BEAMUSD")}
    assert served("BEAMUSD", held)[0] == "2024-01-01"


def test_a_long_wrong_stretch_is_where_the_history_starts():
    assert served("XCNUSD", days("2017-11-09"))[0] == "2026-09-27"


@pytest.mark.parametrize("pair,first", [("WUSD", "2024-04-03"), ("IMXUSD", "2021-11-06"), ("BTTUSD", "2022-07-07")])
def test_rows_from_before_the_coin_existed_are_gone(pair, first):
    assert served(pair, days("2019-01-01"))[0] == first


def test_a_single_wrong_day_is_stepped_over():
    got = served("WBTUSD", days("2022-08-26"))
    assert got[0] == "2022-08-26" and "2025-04-08" not in got and {"2025-04-07", "2025-04-09"} <= set(got)


def test_any_other_hole_still_ends_the_history():
    hole = {(dt.date(2026, 6, 1) + i * ONE).isoformat() for i in range(10)}
    for pair in ("BEAMUSD", "BTCUSD"):
        assert served(pair, days("2024-01-01", skip=hole))[0] == "2026-06-11"
    near = {(dt.date(2026, 10, 3) + i * ONE).isoformat() for i in range(10)}        # days missing beside the wrong ones
    assert served("BEAMUSD", days("2024-01-01", skip=near))[0] == "2026-11-28"


def test_a_price_rounded_to_one_digit_is_no_price():
    got = served("QUBICUSD", days("2026-07-13"))
    assert got[0] == "2026-07-13" and {"2026-09-28", "2026-10-13"} <= set(got)
    assert not [d for d in got if "2026-09-29" <= d <= "2026-10-12"]


def test_another_coin_loses_no_day():
    assert len(served("BTCUSD", days("2017-01-01"))) == len(days("2017-01-01"))


def test_the_hours_of_a_wrong_day_go_with_it(monkeypatch, tmp_path):
    cb._reset_for_tests()
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path))
    t0 = bar(dt.date(2026, 10, 12))["t"]
    rows = [{**bar(dt.date(2026, 10, 12)), "t": t0 + i * 3600} for i in range(72)]
    assert [b["t"] for b in cb._clean_intraday("BEAMUSD", rows)] == [b["t"] for b in rows[:24]] + [rows[-1]["t"]]
    assert cb._clean_intraday("BTCUSD", rows) == rows
    cb._reset_for_tests()


def test_the_list_is_well_formed():
    for pair, spans in cb.WRONG_DAYS.items():
        assert pair.endswith("USD") and spans
        ends = [e for span in spans for e in span if e]
        assert all(dt.date.fromisoformat(e).isoformat() == e for e in ends) and ends == sorted(ends)


def test_the_build_leaves_them_out(monkeypatch, tmp_path):
    cb._reset_for_tests()
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path))
    monkeypatch.setattr(cb, "_read_back", lambda pair, start, today: days("2017-11-09"))
    monkeypatch.setattr(cb, "_info", lambda pair: {"fmp": pair})
    now = dt.datetime(2026, 12, 20, 6, tzinfo=dt.timezone.utc).timestamp()
    assert cb._date_of(cb._build("XCNUSD", None, now)["series"][0]["t"]).isoformat() == "2026-09-27"
    cb._reset_for_tests()
