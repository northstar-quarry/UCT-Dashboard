"""The daily look at every stored source (api/services/data_watch.py)."""
import importlib
from datetime import date, datetime, timezone

import pytest

from api.services import data_watch as W

NOW = datetime(2026, 12, 23, 11, 5, tzinfo=timezone.utc)          # Wednesday 06:05 in New York


def _c(read=lambda: None, **k):
    return W.Check("A source", "ABC", read, **k)


def test_times_are_read_in_every_form_a_store_uses():
    day = datetime(2026, 12, 22, tzinfo=timezone.utc)
    assert W.when("2026-12-22") == W.when("20261222") == W.when(20261222) == day
    assert W.when(day.timestamp()) == W.when("2026-12-22T00:00:00Z") == W.when("2026-12-21T19:00:00-05:00") == day
    assert W.when(None) is W.when("") is W.when("soon") is W.when(True) is None


def test_sessions_are_counted_on_the_market_calendar():
    assert W.sessions_behind(date(2026, 12, 22), date(2026, 12, 23)) == 0
    assert W.sessions_behind(date(2026, 12, 18), date(2026, 12, 22)) == 1             # the weekend is not two more
    assert W.sessions_behind(date(2026, 12, 24), date(2026, 12, 28)) == 0             # nor is Christmas


def test_a_source_is_late_past_its_own_limit_and_says_its_date():
    c = _c(sessions=1)
    assert W.judge(c, {"newest": "2026-12-21"}, NOW) is None
    assert W.judge(c, {"newest": "2026-12-18"}, NOW) == "its newest day is Dec 18, 2026"
    d = _c(days=3)
    assert W.judge(d, {"refreshed": "2026-12-21T00:00:00Z"}, NOW) is None
    assert W.judge(d, {"refreshed": "2026-12-07T00:00:00Z"}, NOW) == "it was last updated on Dec 7, 2026"
    assert "could not be read" in W.judge(d, {"newest": "2026-12-22"}, NOW)
    assert W.judge(d, {"bad": "it says so itself"}, NOW) == "it says so itself"


def test_never_held_is_silent_and_held_then_gone_is_late():
    c = _c()
    assert W.look({}, NOW, [c])["A source"]["state"] == "never"
    assert W.look({"A source": {"held": True}}, NOW, [c])["A source"]["state"] == "late"


def test_one_failed_read_waits_a_day_and_two_are_told():
    def broken():
        raise OSError("a path that must not be repeated")
    first = W.look({}, NOW, [_c(broken)])
    assert first["A source"]["state"] == "failed" and W.message(first) is None
    second = W.look(first, NOW, [_c(broken)])
    assert second["A source"]["state"] == "late" and "must not be repeated" not in W.message(second)


@pytest.fixture
def desk(monkeypatch, tmp_path):
    from api.services import chart_health_alerts
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    sent, rows = [], {"day": "2026-12-22"}
    monkeypatch.setattr(chart_health_alerts, "emit", lambda key, sev, msg, details=None: sent.append((key, sev, msg)))
    monkeypatch.setattr(W, "look", lambda before=None, now=None: _look(before, now, [_c(lambda: {"newest": rows["day"]}, sessions=0)]))
    return sent, rows


_look = W.look


def test_it_runs_once_in_its_hour_and_speaks_only_when_something_is_newly_late(desk):
    sent, rows = desk
    at = lambda d, h=11, m=5: datetime(2026, 12, d, h, m, tzinfo=timezone.utc)
    assert W.morning(at(23, 10)) is None and W.morning(at(23, 12)) is None            # 05:05 and 07:05
    assert W.morning(at(23)) and sent == []
    rows["day"] = "2026-12-18"
    assert W.morning(at(23, 11, 20)) is None                                          # today was done
    assert W.morning(at(24)) and len(sent) == 1
    key, severity, said = sent[0]
    assert severity == "critical" and said.startswith("1 Terminal source has stopped updating:\n- A source (ABC): its newest day is Dec 18")
    assert W.morning(at(25)) and len(sent) == 1                                       # still late: not again
    assert W.morning(at(28)) and len(sent) == 2                                       # until Monday
    rows["day"] = "2026-12-28"
    assert W.morning(at(29)) and len(sent) == 2


def test_the_screener_record_names_a_missing_session(monkeypatch):
    from api.services.screener import asof_archive
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.astimezone(tz)
    monkeypatch.setattr(W, "datetime", Clock)
    days = [20261209, 20261210, 20261211, 20261214, 20261215, 20261216, 20261217, 20261218, 20261221, 20261222]
    monkeypatch.setattr(asof_archive, "available_sessions", lambda: list(days))
    assert W._screener_record() == {"newest": "2026-12-22"}
    days.remove(20261221)                                                             # two sessions ago: being refilled
    assert W._screener_record() == {"newest": "2026-12-22"}
    days.remove(20261214)
    assert W._screener_record() == {"bad": "it has no record of Dec 14"}
    days.remove(20261222)
    assert W._screener_record() == {"newest": "2026-12-18"}


def test_every_check_has_a_name_codes_and_a_limit_of_its_own():
    names = [c.name for c in W.CHECKS]
    assert len(names) == len(set(names)) >= 30 and all(c.codes for c in W.CHECKS)
    assert [c.name for c in W.CHECKS if c.sessions is None and c.days is None and c.newest_days is None] == ["COT"]     # judged by its release calendar


@pytest.mark.parametrize("module", ["treasury_yields", "treasury_real_yields", "treasury_auctions", "mergers", "index_changes",
                                    "dividends_market", "market_history", "sector_earnings", "setup_history", "group_stats",
                                    "fund_holders_nport", "insider_clusters_sec", "filing_search", "short_data", "call_themes"])
def test_the_modules_it_reads_still_exist(module):
    importlib.import_module("api.services." + module)


def test_with_no_stores_at_all_nothing_is_late_and_nothing_is_built(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    from api.services import data_sync, market_history
    from api.services.econ import serving
    from api.services.marketcap import pit_serving
    from api.services.screener import asof_archive
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: None)
    monkeypatch.setattr(serving, "status", lambda: (200, {"service": {"published_at": NOW.timestamp()}, "series": []}, None))
    monkeypatch.setattr(pit_serving, "status", lambda: (200, {"currentness": {"state": "CURRENT"}, "knowledge": {"latest_valued_session": "2026-12-22"}}, None))
    monkeypatch.setattr(asof_archive, "available_sessions", lambda: [])
    monkeypatch.setattr(market_history, "get_market_history", lambda **k: pytest.fail("it asked for a build"))
    late = {n: r["why"] for n, r in W.look({}, NOW).items() if r["state"] == "late"}
    assert late == {}


@pytest.mark.parametrize("series,says", [
    ([{"symbol": "USEFFR", "state": "VALIDATION_FAILED", "latest_period": "2026-12-09", "expected_period": "2026-12-22"}],
     "1 series is refused by our own checks: USEFFR"),
    ([{"symbol": "USPRIME", "state": "VALIDATION_FAILED", "latest_period": "2026-12-03", "expected_period": "2026-12-22"},
      {"symbol": "USICSA4W", "state": "DELAYED", "latest_period": "2026-11-22", "expected_period": "2026-12-06"}],
     "1 series is refused by our own checks: USPRIME; 1 series is late: USICSA4W"),
    ([{"symbol": "USCPI", "state": "VALIDATION_FAILED", "latest_period": "2026-11-01", "expected_period": "2026-11-01"}], None),
    ([{"symbol": "USCPI", "state": "CURRENT", "latest_period": "2026-11-01", "expected_period": "2026-12-01"}], None)])
def test_a_series_our_own_checks_refuse_is_said_when_it_is_behind(monkeypatch, series, says):
    """2026-12-24: the Fed's rates stood at their old value for two weeks in VALIDATION_FAILED, and only `late` was read."""
    from api.services.econ import serving
    monkeypatch.setattr(serving, "status", lambda: (200, {"service": {"published_at": NOW.timestamp()}, "series": series}, None))
    assert W._econ().get("bad") == says
