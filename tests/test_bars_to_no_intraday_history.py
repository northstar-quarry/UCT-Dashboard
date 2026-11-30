"""A dated intraday window the vendor has NO intraday for settles (2026-11-30, speed rig 46333236633).

MAGN is Glatfelter renamed: its daily runs back to 1980, its intraday starts at the rename. A `to=` window before the
rename walked back to empty rounds, the daily said the series traded, so the fill ended "gap", and the route answered
a warming 503 every ~3 s forever (with a vendor refetch every ~20 s). Now two "gap" ends at least the fail TTL apart,
plus a one-bar vendor read showing nothing at or before the cutoff, settle the window: a 200 no_data answer, reason
`no_intraday_history`. A gap where the vendor DOES hold earlier bars stays warming. Backstop: past the cap of
consecutive warming answers for one window, the settled 200. Harness: test_bars_to_window_short.py's.
"""
import pytest

from api.services import bars_fetch
from api.services.cache import cache
from tests.test_bars_to_window_short import TO, ASK, _body, store  # noqa: F401


def _settled_jobs(timeout=3.0):
    """Wait for the window's background fill to finish (its in-flight key gone)."""
    import time
    end = time.time() + timeout
    while time.time() < end:
        with bars_fetch._inflight_lock:
            if not any(str(k).startswith("replayto") for k in bars_fetch._inflight):
                return
        time.sleep(0.02)


def _keys(prefix):
    try:
        return [k for k in list(cache._store) if str(k).startswith(prefix)]
    except Exception:  # noqa: BLE001
        return []


@pytest.fixture
def win(store, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_TO_WINDOW_FAIL_TTL", 0)       # "at least the fail TTL apart" at once
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: [])   # the vendor: empty rounds
    yield
    for p in ("towingap_", "towinwarm_"):
        cache.delete_prefix(p)


def test_deep_daily_and_no_vendor_intraday_settles_to_200_no_data_on_the_second_ask(win, monkeypatch):
    probes = []
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", lambda *a: probes.append(a) or False)
    r1 = bars_fetch._get_bars_to_response("MAGN", "15", ASK, TO)
    _settled_jobs()
    assert r1.status_code == 503 and probes == []                 # the first gap alone proves nothing
    assert _keys("towingap_")                                                    # the first gap is noted
    assert not any((cache.get(k) or {}).get("none") for k in _keys("towin_"))   # and settles nothing
    r2 = bars_fetch._get_bars_to_response("MAGN", "15", ASK, TO)
    b = _body(r2)
    assert r2.status_code == 200 and b["no_data"] is True and b["reason"] == "no_intraday_history" and b["bars"] == []
    assert len(probes) == 1 and r2.headers.get("cache-control") == "public, max-age=300"
    r3 = bars_fetch._get_bars_to_response("MAGN", "15", ASK, TO)  # settled: no new fetch, the same answer
    assert r3.status_code == 200 and _body(r3)["reason"] == "no_intraday_history" and len(probes) == 1


def test_a_temporary_gap_where_the_vendor_has_earlier_bars_stays_warming(win, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", lambda *a: True)
    for _ in range(3):
        r = bars_fetch._get_bars_to_response("TMPGAP", "15", ASK, TO)
        assert r.status_code == 503 and r.headers.get("x-bars-shed") == "warming"


def test_the_warming_backstop_answers_the_settled_200_past_the_cap(win, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_TO_WINDOW_WARM_MAX", 3)
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", lambda *a: True)
    got = [bars_fetch._get_bars_to_response("STUCK", "15", ASK, TO) for _ in range(5)]
    assert [r.status_code for r in got[:3]] == [503, 503, 503]
    assert got[3].status_code == 200 and _body(got[3])["reason"] == "warming_exhausted" and _body(got[3])["no_data"]
