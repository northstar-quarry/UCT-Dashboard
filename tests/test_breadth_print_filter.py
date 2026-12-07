"""(owner 2026-12-05) The breadth engine counts a stock at its FILTERED price, never a stray print."""
from api.services import breadth_live as live


def test_the_session_bar_close_beats_a_raw_last_print(monkeypatch):
    monkeypatch.delenv(live.PRINT_FILTER_ENV, raising=False)
    # a stray odd-lot print at the low; the filtered bar is well above it
    d = {"last_price": 10.0, "day_c": 10.15, "day_high": 10.4, "day_low": 10.0}
    assert live.engine_price(d) == 10.15
    # the gap-scan snapshot names it day_close
    assert live.engine_price({"last_price": 10.0, "day_close": 10.2, "day_high": 10.4, "day_low": 10.0}) == 10.2


def test_never_outside_the_days_range_and_raw_before_the_open(monkeypatch):
    monkeypatch.delenv(live.PRINT_FILTER_ENV, raising=False)
    assert live.engine_price({"last_price": 9.0, "day_c": 0.0, "day_high": 10.4, "day_low": 10.0}) == 10.0
    assert live.engine_price({"last_price": 9.5, "day_c": 0.0, "day_high": 0.0, "day_low": 0.0}) == 9.5
    assert live.engine_price({"last_price": 0.0}) is None


def test_the_switch_restores_the_raw_last(monkeypatch):
    monkeypatch.setenv(live.PRINT_FILTER_ENV, "0")
    assert live.engine_price({"last_price": 10.0, "day_c": 10.15, "day_high": 10.4, "day_low": 10.0}) == 10.0
