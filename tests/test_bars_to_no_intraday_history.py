"""A dated intraday window the vendor has NO intraday for settles (2026-11-30, speed rig 46333236633).

MAGN is Glatfelter renamed: its daily runs back to 1980, its intraday starts at the rename. A `to=` window before the
rename walked back to empty rounds, the daily said the series traded, so the fill ended "gap", and the route answered
a warming 503 every ~3 s forever (with a vendor refetch every ~20 s). Now a one-bar vendor read showing nothing at or
before the cutoff settles the window (a window that holds nothing: on its first gap end; one that holds rows: on a
second gap end at least the fail TTL after the first): a 200 no_data answer, reason `no_intraday_history`. A gap where the vendor DOES hold earlier bars stays warming. Backstop: past the cap of
consecutive warming answers for one window, the settled 200. Harness: test_bars_to_window_short.py's.
"""
import pytest

from api.services import bars_fetch
from tests.bars_window_waits import _bars_window_waits_as_the_rails_were_written  # noqa: F401 - autouse (2026-12-14)
from api.services.cache import cache
from tests.test_bars_to_window_short import TO, ASK, END, _body, _rth, store  # noqa: F401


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
    for p in ("towingap_", "towinwarm_"):                           # an earlier file's gaps are not this test's
        cache.delete_prefix(p)
    yield
    for p in ("towingap_", "towinwarm_"):
        cache.delete_prefix(p)


def test_deep_daily_and_no_vendor_intraday_settles_to_200_no_data_on_its_first_fill(win, monkeypatch):
    """(2026-12-22, was "on the second ask") a window that holds NOTHING settles on its first gap end: the probe at the
    cutoff is the whole proof (tests/test_bars_to_window_settle_once.py)."""
    probes = []
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", lambda *a: probes.append(a) or False)
    bars_fetch._get_bars_to_response("MAGN", "15", ASK, TO)
    _settled_jobs()
    assert len(probes) == 1 and not _keys("towingap_")             # one fill, one probe, no second pass waited for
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


def _first_session(sym):
    """One stored session ending the window: a listing's first day (26 of the 1,000 rows asked)."""
    rows = _rth(END)
    bars_fetch._sqlite.put_bars(sym, "15", rows)
    return rows


def test_a_short_window_that_holds_a_listings_first_session_settles_on_nothing_older_than_its_run(win, monkeypatch):
    """(2026-12-06, production BLZRU 5m) the probe is asked BEFORE THE RUN'S OLDEST ROW, never at the cutoff."""
    rows = _first_session("FIRSTA")
    probes = []
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", lambda *a: probes.append(a) or False)
    r1 = bars_fetch._get_bars_to_response("FIRSTA", "15", ASK, TO)
    _settled_jobs()
    assert _body(r1).get("filling") is True and probes == []      # the first gap alone proves nothing
    r2 = bars_fetch._get_bars_to_response("FIRSTA", "15", ASK, TO)
    _settled_jobs()
    r3 = bars_fetch._get_bars_to_response("FIRSTA", "15", ASK, TO)
    b = _body(r3)
    assert len(probes) == 1 and probes[0][2] == rows[0]["t"] - 1, probes
    assert r3.status_code == 200 and not b.get("filling") and b.get("window_complete") is True, {k: b.get(k) for k in ("filling", "window_complete")}
    assert len(b["bars"]) == len(rows) and not b.get("no_data")
    assert not any((cache.get(k) or {}).get("none") for k in _keys("towin_"))   # it holds rows: never the empty answer
    del r2


def test_a_short_window_stays_filling_while_the_vendor_holds_bars_older_than_its_run(win, monkeypatch):
    _first_session("FIRSTB")
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", lambda *a: True)
    for _ in range(3):
        r = bars_fetch._get_bars_to_response("FIRSTB", "15", ASK, TO)
        _settled_jobs()
    b = _body(r)
    assert b.get("filling") is True and b.get("window_complete") is not True


def test_a_short_window_stays_filling_when_the_probe_cannot_answer(win, monkeypatch):
    _first_session("FIRSTC")

    def boom(*a):
        raise RuntimeError("vendor probe status ERROR")
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", boom)
    for _ in range(3):
        r = bars_fetch._get_bars_to_response("FIRSTC", "15", ASK, TO)
        _settled_jobs()
    assert _body(r).get("filling") is True and not any((cache.get(k) or {}).get("final") for k in _keys("towin_"))


def test_B1_a_storm_of_warmings_on_a_window_that_later_fills_is_never_terminal_nor_cached(win, monkeypatch):
    """11 warmings in a burst (many charts on one window): every one a 503, no-store, never a no_data; then the fill
    lands and the window answers its bars."""
    from tests.test_bars_to_window_short import _rth, _sessions, END
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", lambda *a: True)
    got = [bars_fetch._get_bars_to_response("SLOWFILL", "15", ASK, TO) for _ in range(11)]
    for r in got:
        assert r.status_code == 503 and r.headers.get("cache-control") == "no-store" and not _body(r).get("no_data")
    days = _sessions(END, 45)
    rows = [b for d in days for b in _rth(d)]
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: rows)
    cache.delete_prefix("towinfail_")
    _settled_jobs()
    r = bars_fetch._get_bars_to_response("SLOWFILL", "15", ASK, TO)
    _settled_jobs()
    r = bars_fetch._get_bars_to_response("SLOWFILL", "15", ASK, TO)
    assert r.status_code == 200 and len(_body(r)["bars"]) == ASK and not _body(r).get("no_data")
    assert not _keys("towinwarm_")                                   # the proving fill reset the backstop clock


def test_B1_past_the_slow_mark_the_warming_is_slower_never_terminal(win, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_TO_WINDOW_WARM_SLOW_S", 0)
    monkeypatch.setattr(bars_fetch, "_vendor_has_intraday_before", lambda *a: True)
    r = bars_fetch._get_bars_to_response("STUCK", "15", ASK, TO)
    b = _body(r)
    assert r.status_code == 503 and b.get("slow") is True and not b.get("no_data")
    assert r.headers.get("retry-after") == str(bars_fetch._TO_WINDOW_WARM_SLOW_RETRY)
    assert r.headers.get("cache-control") == "no-store"


class _Client:
    def __init__(self, answers):
        self.answers, self._api_key = list(answers), "k"

    def _get(self, url):
        return self.answers.pop(0)


@pytest.mark.parametrize("answers,want", [
    ([{"status": "OK", "results": [{"t": 1}]}], True),
    ([{"status": "OK", "results": []}, {"status": "DELAYED", "resultsCount": 0}], False),
    ([{"status": "OK", "results": []}, {"status": "OK", "results": [{"t": 1}]}], True),   # the second read disagrees
])
def test_B2_the_probe_reads_none_only_from_an_affirmative_empty_twice(monkeypatch, answers, want):
    from api.services import massive
    monkeypatch.setattr(massive, "_get_client", lambda: _Client(answers))
    assert bars_fetch._vendor_has_intraday_before("MAGN", "15", 1730000000) is want


@pytest.mark.parametrize("answers", [
    [{"status": "ERROR", "error": "x"}],
    [{"status": "OK"}],                                               # no results key, no resultsCount
    [{"status": "NOT_AUTHORIZED", "results": []}],
    [{"status": "OK", "results": []}, {"status": "ERROR"}],
])
def test_B2_anything_but_an_affirmative_empty_raises(monkeypatch, answers):
    from api.services import massive
    monkeypatch.setattr(massive, "_get_client", lambda: _Client(answers))
    with pytest.raises(RuntimeError):
        bars_fetch._vendor_has_intraday_before("MAGN", "15", 1730000000)
