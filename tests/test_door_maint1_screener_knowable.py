"""2026-12-08 maint1 (5): a screener session's value is drawn on the session it became knowable, never one early;
proved on a session boundary (a weekend, and the next session's close)."""
import inspect
from datetime import datetime, timezone

from api.services import pine_financial as pf
from api.services import screener_series as ss

FRI = 20261204                     # a Friday session; the next session is Monday 2026-12-07


def _close(day):
    return pf._session_close_utc(datetime.strptime(day, "%Y-%m-%d").date()).timestamp()


def test_the_nightly_build_is_drawn_on_the_next_session():
    sat_3am_et = datetime(2026, 12, 5, 8, 0, tzinfo=timezone.utc).timestamp()
    assert ss.knowable_session(FRI, sat_3am_et) == "2026-12-07"
    assert ss.knowable_session(FRI) == "2026-12-07"


def test_a_build_published_after_the_next_sessions_close_is_drawn_a_session_later():
    mon_close = _close("2026-12-07")
    assert ss.knowable_session(FRI, mon_close) == "2026-12-07"          # at the close: known on that bar
    assert ss.knowable_session(FRI, mon_close + 1) == "2026-12-08"      # one second after: the next session


def test_control_a_backfill_rebuild_keeps_the_next_session_rule():
    later = _close("2026-12-07") + 30 * 86400
    assert ss.knowable_session(FRI, later) == "2026-12-07"


def test_series_places_each_row_by_its_knowable_session():
    assert "knowable_session(s, (m.get(\"sessions\") or {}).get(str(int(s))))" in inspect.getsource(ss.series)
