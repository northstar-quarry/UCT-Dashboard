"""The stream's seed asks the vendor for tonight's overnight minutes (filed under the trading day they end in)."""
from datetime import datetime
from zoneinfo import ZoneInfo

from api.services import bar_broadcaster

ET = ZoneInfo("America/New_York")


def _at(y, mo, d, h, mi=0):
    return datetime(y, mo, d, h, mi, tzinfo=ET).timestamp()


def test_evening_seed_reaches_tomorrows_vendor_date():
    # Thursday 2026-12-10 21:30 ET: tonight's minutes are filed under Friday 12/11
    assert bar_broadcaster.seed_days(_at(2026, 12, 10, 21, 30)) == ("2026-12-10", "2026-12-11")
    assert bar_broadcaster.seed_days(_at(2026, 12, 10, 20, 0)) == ("2026-12-10", "2026-12-11")


def test_day_and_after_midnight_ask_for_one_day():
    assert bar_broadcaster.seed_days(_at(2026, 12, 10, 10, 0)) == ("2026-12-10", "2026-12-10")
    assert bar_broadcaster.seed_days(_at(2026, 12, 10, 19, 59)) == ("2026-12-10", "2026-12-10")
    assert bar_broadcaster.seed_days(_at(2026, 12, 11, 1, 0)) == ("2026-12-11", "2026-12-11")


def test_no_overnight_session_friday_night():
    # Friday 2026-12-11 21:00: no overnight session (Saturday is not a trading day)
    assert bar_broadcaster.seed_days(_at(2026, 12, 11, 21, 0)) == ("2026-12-11", "2026-12-11")


def test_the_fetcher_asks_that_range(monkeypatch):
    from api.services import bars_fetch
    seen = []
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range",
                        lambda sym, tf, a, b, raise_errors=False: seen.append((sym, tf, a, b)) or [{"t": 1, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}])
    monkeypatch.setattr(bar_broadcaster, "seed_days", lambda now: ("2026-12-10", "2026-12-11"))
    out = bar_broadcaster._default_seed_fetcher("SPY")
    assert seen == [("SPY", "1", "2026-12-10", "2026-12-11")]
    assert out[0]["t"] == 1000
