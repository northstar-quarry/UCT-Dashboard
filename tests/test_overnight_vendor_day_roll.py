"""The vendor's trading day now starts at 21:00 New York (overnight trading, live 2026-12-06).

Two things moved with it, both measured on 2026-12-09:

  * a DAILY aggregate is stamped 21:00 ET the evening BEFORE its session (it was midnight ET), so
    the New York date of the stamp is the previous day;
  * the snapshot's `day` is zeroed and `prevDay` becomes the session that just closed from 21:00
    (it was about 03:30), while `lastTrade` carries live overnight prints.

Shapes below are the vendor's own answers that night, prices kept, nothing else.
"""
from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.routers import live_prices as lp
from api.services import massive
from api.services import provider_errors as _pe

ET = ZoneInfo("America/New_York")


def _ms(y, mo, d, h=0, mi=0):
    return int(datetime(y, mo, d, h, mi, tzinfo=ET).timestamp() * 1000)


# ── daily bars ────────────────────────────────────────────────────────────────────────────────

# (stamp, the session the vendor meant): three stamped the old way, three the new way, and one of
# each in daylight-saving time.
DAILY_STAMPS = [
    (_ms(2026, 12, 3), date(2026, 12, 3)),
    (_ms(2026, 12, 4), date(2026, 12, 4)),
    (_ms(2026, 12, 6, 21), date(2026, 12, 7)),     # Sunday evening = Monday's session
    (_ms(2026, 12, 7, 21), date(2026, 12, 8)),
    (_ms(2026, 12, 8, 21), date(2026, 12, 9)),
    (_ms(2026, 7, 1), date(2026, 7, 1)),           # EDT, old stamp
    (_ms(2027, 6, 30, 21), date(2027, 7, 1)),      # EDT, new stamp
]


@pytest.mark.parametrize("stamp,session", DAILY_STAMPS)
def test_session_date_of_a_daily_bar(stamp, session):
    assert massive.agg_bar_session_date({"t": stamp}) == session


def test_the_new_york_date_of_the_new_stamp_is_the_wrong_day():
    """The control: the reading this replaces is wrong for the new stamp, so these cases can fail."""
    stamp, session = DAILY_STAMPS[2]
    assert datetime.fromtimestamp(stamp / 1000, ET).date() != session


@pytest.mark.parametrize("bad", [{}, {"t": None}, {"t": "x"}, {"t": 10 ** 30}])
def test_session_date_of_an_unreadable_bar_is_none(bad):
    assert massive.agg_bar_session_date(bad) is None


def _new_style_bars():
    """Daily bars for the sessions 12/07, 12/08, 12/09, stamped the new way."""
    return [{"t": _ms(2026, 12, 6, 21), "c": 130.87, "v": 100},
            {"t": _ms(2026, 12, 7, 21), "c": 129.86, "v": 200},
            {"t": _ms(2026, 12, 8, 21), "c": 132.82, "v": 300}]


def test_volatility_reads_completed_sessions_only(monkeypatch):
    from api.services.options_analytics import vol
    vol.clear_cache()
    monkeypatch.setattr(vol, "_bars", lambda sym: _new_style_bars())
    got = vol._completed_closes("NVDA", today="2026-12-09")
    assert got == [("2026-12-07", 130.87), ("2026-12-08", 129.86)]
    vol.clear_cache()


def test_positioning_reads_todays_volume_from_todays_bar(monkeypatch):
    import asyncio
    from api.services.options_analytics import positioning
    monkeypatch.setattr(positioning, "_bars", lambda sym: _new_style_bars())
    positioning._ADV.clear()
    got = asyncio.run(positioning.stock_volume("NVDA", today="2026-12-09"))
    positioning._ADV.clear()
    assert got["today_volume"] == 300
    assert got["adv_sessions"] == 2        # 12/07 and 12/08; today's unfinished bar is not in it


# ── the overnight snapshot ───────────────────────────────────────────────────────────────────

NIGHT = datetime(2026, 12, 9, 22, 17, tzinfo=ET)          # a Wednesday


def _night_snapshot():
    """NVDA at 22:17 ET on 2026-12-09: the day already rolled, an overnight print live."""
    return {"ticker": "NVDA",
            "todaysChangePerc": -0.5273, "todaysChange": -0.7003,
            "day": {"o": 0, "h": 0, "l": 0, "c": 0, "v": 0, "vw": 0},
            "lastTrade": {"p": 132.1197, "t": int(NIGHT.timestamp() * 1e9)},
            "min": {"av": 3489247, "t": int(NIGHT.timestamp() * 1000), "c": 132.15, "v": 13862},
            "prevDay": {"o": 129.96, "h": 134.39, "l": 128.76, "c": 132.82, "v": 276086267}}


class _Client:
    _api_key = "k"

    def __init__(self, snap):
        self._snap = snap

    def get_batch_quotes(self, tickers, *, entity_ids=None):
        return _pe.ProviderResult(
            value={"NVDA": self._snap},
            provenance=_pe.ProvenanceRecord(vendor="massive", source_activity="test"),
            licensing_class="R")


@pytest.fixture
def night(monkeypatch):
    """22:17 ET, the settled maps knowing 12/09's close (132.82) and 12/08's (129.86)."""
    monkeypatch.setattr(lp, "_in_overnight_window", lambda now=None: True)
    monkeypatch.setattr(lp, "_session_closes", lambda: ({"NVDA": 132.82}, {"NVDA": 129.86}))
    monkeypatch.setattr(lp, "_warm_extended_volumes_async", lambda tickers: None)
    monkeypatch.setattr(lp, "_ext_session_start",
                        lambda session, now=None: NIGHT.replace(hour=16, minute=0).timestamp())
    lp._EXT_LAST.clear()
    lp._EXVOL_LAST.clear()
    yield
    lp._EXT_LAST.clear()


def test_overnight_row_keeps_the_closed_sessions_numbers(night):
    row = lp._fetch_snapshots(_Client(_night_snapshot()), ["NVDA"], "post_market")["NVDA"]
    assert row["price"] == 132.82                    # the 16:00 close, not the overnight print
    assert row["day_close"] == 132.82
    assert row["rth_close"] == 132.82
    assert row["prev_close"] == 129.86               # the close before it
    assert row["change"] == pytest.approx(2.96, abs=1e-6)
    assert row["change_pct"] == pytest.approx(2.96 / 129.86 * 100, abs=1e-3)
    assert (row["day_open"], row["day_high"], row["day_low"]) == (129.96, 134.39, 128.76)
    assert row["volume"] == 276086267
    assert row["ext_price"] == 132.12                # the overnight print, served beside it
    assert row["ext_session"] == "post_market"
    assert row["ext_fresh"] is True
    assert row["overnight"] is True                  # the print is an overnight-session one
    assert "market_closed" not in row


def test_outside_the_overnight_window_the_row_is_built_as_before(night, monkeypatch):
    """The control for the test above: with the window closed the same snapshot gives the
    overnight print as `price`, which is what every night since 2026-12-06 served. (On a trading
    day: on a day the exchange is shut such a row is read as before the roll at any hour.)"""
    monkeypatch.setattr(lp, "_in_overnight_window", lambda now=None: False)
    monkeypatch.setattr(lp, "is_trading_day", lambda day: True)
    row = lp._fetch_snapshots(_Client(_night_snapshot()), ["NVDA"], "post_market")["NVDA"]
    assert row["price"] == 132.12
    assert row["day_close"] is None
    assert row["overnight"] is False


def test_overnight_row_without_a_proven_prior_close_is_the_last_session_row(night, monkeypatch):
    """Maps that describe another session (still warming, or a day behind) prove nothing about the
    prior close: the row is the last session's close with no invented change."""
    monkeypatch.setattr(lp, "_session_closes", lambda: ({"NVDA": 129.86}, {"NVDA": 130.87}))
    row = lp._fetch_snapshots(_Client(_night_snapshot()), ["NVDA"], "post_market")["NVDA"]
    assert row["price"] == 132.82
    assert row["change_pct"] == 0.0
    assert row["market_closed"] is True


def test_a_stock_with_two_share_classes_has_its_close_before_too(night, monkeypatch):
    """The maps carry the vendor's names (BRK.B), the rows ours (BRK-B). Looked up under ours there was no close before:
    at night and all weekend BRK-B stood at 0.00% with a `prev_close` of 0 (found 2027-01-01)."""
    class TwoClasses(_Client):
        def get_batch_quotes(self, tickers, *, entity_ids=None):
            answer = super().get_batch_quotes(tickers)
            answer.value["BRK-B"] = answer.value.pop("NVDA")
            return answer

    def row(snap, session="post_market"):
        return lp._fetch_snapshots(TwoClasses(snap), ["BRK-B"], session)["BRK-B"]

    monkeypatch.setattr(lp, "_session_closes", lambda: ({"BRK.B": 132.82}, {"BRK.B": 129.86}))
    monkeypatch.setattr(lp, "_session_closes_day", date(2026, 12, 9))
    traded = row(_night_snapshot())
    assert (traded["prev_close"], traded["change"], traded["ext_price"]) == (129.86, pytest.approx(2.96), 132.12)

    monkeypatch.setattr(lp, "_in_overnight_window", lambda now=None: False)               # a weekend, without a trade
    quiet = row({**_night_snapshot(), "todaysChangePerc": 0, "todaysChange": 0, "lastTrade": {"p": 0, "t": 0}, "min": {}})
    assert quiet["market_closed"] is True
    assert (quiet["prev_close"], quiet["change"]) == (129.86, pytest.approx(2.96))
    assert quiet["session_close_at"] == int(NIGHT.replace(hour=16, minute=0).timestamp())

    assert row(_night_snapshot(), "pre_market")["prev_change"] == pytest.approx(2.96)     # the session before, in the chart's header


def test_a_day_that_has_not_rolled_is_left_alone(night):
    """20:00 to 21:00, before the vendor's roll: `day` is still the session that closed."""
    snap = _night_snapshot()
    snap["day"] = {"o": 129.96, "h": 134.39, "l": 128.76, "c": 132.82, "v": 276086267}
    snap["prevDay"] = {"c": 129.86, "v": 232232348}
    row = lp._fetch_snapshots(_Client(snap), ["NVDA"], "post_market")["NVDA"]
    assert row["price"] == 132.82
    assert row["prev_close"] == 129.86
    assert row["ext_price"] == 132.12


@pytest.mark.parametrize("when,expected", [
    (datetime(2026, 12, 6, 19, 59, tzinfo=ET), False),    # Sunday before 20:00
    (datetime(2026, 12, 6, 20, 0, tzinfo=ET), True),      # Sunday night opens the week
    (datetime(2026, 12, 7, 3, 59, tzinfo=ET), True),      # Monday before 04:00
    (datetime(2026, 12, 7, 4, 0, tzinfo=ET), False),
    (datetime(2026, 12, 9, 22, 17, tzinfo=ET), True),     # Wednesday night
    (datetime(2026, 12, 11, 2, 0, tzinfo=ET), True),      # Friday before 04:00
    (datetime(2026, 12, 11, 21, 0, tzinfo=ET), False),    # Friday night: no session
    (datetime(2026, 12, 12, 1, 0, tzinfo=ET), False),     # Saturday
    (datetime(2026, 12, 12, 22, 0, tzinfo=ET), False),
])
def test_overnight_window(when, expected):
    assert lp._in_overnight_window(when) is expected
