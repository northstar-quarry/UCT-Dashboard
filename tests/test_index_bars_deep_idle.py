"""A deep index store with nothing due is not read again (`index_bars.deep_backfill_pass`, 2026-12-25).

Every two minutes the pass parsed all four stores twice (28 MB of JSON, the GIL held through each) to find nothing to
ask; under traffic web's event loop froze past a second in step with it. Railed here: the stores are left alone while
nothing can be due, and are read again the moment something can: a session settled, the store changed, a failed call's
hour or a gap's week is over, a refused ETF fill's week is over, or the fill was switched.
"""
import datetime as dt
import json

import pytest

from api import index_bars
from tests.test_index_bars_deep_etf_fill import _from, _hole, HOLE, etf  # noqa: F401 - the fixtures apply here too
from tests.test_index_bars_deep_history import DEC2, DEC4, DEC5, ET, NOW, fmp, sandbox  # noqa: F401

WEEK = index_bars.DEEP_NEGATIVE_TTL_S
#: Friday 12-05 closes at 16:00 ET and has settled REPAIR_SETTLE_S later.
SETTLED = dt.datetime(2025, 12, 5, 16, 0, tzinfo=ET).timestamp() + index_bars.REPAIR_SETTLE_S


@pytest.fixture
def loads(monkeypatch):
    """Every store the code parses, by path; one symbol and the 5-minute lane, no refresh kicked."""
    seen, real = [], index_bars._load_deep
    monkeypatch.setattr(index_bars, "_load_deep", lambda p: seen.append(p) or real(p))
    monkeypatch.setattr(index_bars, "_deep_idle", {})
    monkeypatch.setattr(index_bars, "deep_vendor_symbols", lambda: ["^GSPC"])
    monkeypatch.setattr(index_bars, "DEEP_LANE_TFS", {"5": ("5",)})
    monkeypatch.setattr(index_bars, "_deep_turn", __import__("contextlib").nullcontext)
    monkeypatch.setattr(index_bars, "_kick_bg_refresh", lambda *a: None)
    return seen


def _settle_down(now=NOW):
    """Passes until one asks nothing and reads no ETF: from then on the store is idle."""
    for _ in range(20):
        p = index_bars.deep_backfill_pass(now=now)
        if not any(x["asked"] or x.get("fill") for x in p):
            return
    raise AssertionError("the store never came to rest")


def _pass(fmp, loads, now):
    """(stores parsed, sessions FMP was asked for) by one pass at `now`."""
    fmp["calls"].clear()
    loads.clear()
    index_bars.deep_backfill_pass(now=now)
    return len(loads), len(fmp["calls"])


def test_a_complete_store_is_not_read_again_until_a_session_has_settled(fmp, loads):
    _settle_down()
    for later in (NOW + 120, NOW + 3600, SETTLED - 1):
        assert _pass(fmp, loads, later) == (0, 0)
    read, asked = _pass(fmp, loads, SETTLED)
    assert read and asked == 1
    days = json.load(open(index_bars._deep_path("^GSPC"), encoding="utf-8"))["days"]
    assert days[DEC5.isoformat()]["state"] == "complete"


def test_over_a_weekend_the_store_rests_until_mondays_session_has_settled(fmp, loads):
    _settle_down(SETTLED)
    monday = SETTLED + 3 * 86400
    assert _pass(fmp, loads, monday - 1) == (0, 0)
    assert _pass(fmp, loads, monday)[1] == 1


def test_a_store_that_changed_is_read_at_the_next_pass(fmp, loads):
    _settle_down()
    path = index_bars._deep_path("^GSPC")
    data = json.load(open(path, encoding="utf-8"))
    del data["days"][DEC4.isoformat()]
    json.dump(data, open(path, "w", encoding="utf-8"))
    read, asked = _pass(fmp, loads, NOW + 120)
    assert read and asked == 1, "the session that went missing is asked for"


def test_a_failed_call_is_asked_again_after_its_hour(fmp, loads):
    fmp["raise_"] = RuntimeError("down")
    index_bars.deep_backfill_pass(now=NOW)
    _settle_down(NOW + 1)
    hour = NOW + index_bars.DEEP_ERROR_RETRY_S
    assert _pass(fmp, loads, hour - 1) == (0, 0)
    fmp["raise_"] = None
    assert _pass(fmp, loads, hour)[1] >= 1


def test_a_session_fmp_does_not_have_is_asked_again_after_a_week(fmp, loads):
    fmp["missing"].add(DEC2.isoformat())
    _settle_down()
    _settle_down(NOW + WEEK - 60)                      # the week's own sessions are in; only the gap waits now
    assert _pass(fmp, loads, NOW + WEEK - 1) == (0, 0)
    fmp["missing"].clear()
    assert _pass(fmp, loads, NOW + WEEK)[1] == 1


def test_a_refused_fill_is_asked_again_after_a_week(fmp, etf, loads):
    _hole(fmp, DEC2, HOLE)
    etf["scale"][DEC2.isoformat()] = _from(DEC2, "13:20", 10.0 * (1 + 3 * index_bars.DEEP_FILL_RATIO_DRIFT))
    _settle_down(NOW - 7200)                           # FMP's last ask is two hours older than the refusal
    path = index_bars._deep_path("^GSPC")
    data = json.load(open(path, encoding="utf-8"))
    day = data["days"][DEC2.isoformat()]
    assert day["fill"]["state"] == "refused"
    day["fill"]["at"], day["asked_at"] = NOW - 7200, NOW   # the refusal's week ends first
    json.dump(data, open(path, "w", encoding="utf-8"))
    _settle_down(NOW - 7200 + WEEK - 60)
    etf["reads"].clear()
    assert _pass(fmp, loads, NOW - 7200 + WEEK - 1) == (0, 0) and etf["reads"] == []
    index_bars.deep_backfill_pass(now=NOW - 7200 + WEEK)
    assert etf["reads"] == [("SPY", DEC2.isoformat())]


def test_switching_the_fill_on_reads_the_store_again(fmp, etf, loads, monkeypatch):
    _hole(fmp, DEC2, HOLE)
    monkeypatch.setenv(index_bars.DEEP_FILL_ENV, "0")
    _settle_down()
    assert _pass(fmp, loads, NOW + 120) == (0, 0) and etf["reads"] == []
    monkeypatch.delenv(index_bars.DEEP_FILL_ENV)
    index_bars.deep_backfill_pass(now=NOW + 240)
    assert etf["reads"] == [("SPY", DEC2.isoformat())]


def test_an_idle_store_still_gets_a_missing_prefix_built(fmp, loads, monkeypatch):
    _settle_down()
    kicked = []
    monkeypatch.setattr(index_bars, "_kick_bg_refresh", lambda *a: kicked.append(a))
    assert _pass(fmp, loads, NOW + 120) == (0, 0)
    assert ("SPX", "5") in kicked


def test_no_store_and_no_key_never_counts_as_idle(loads, monkeypatch):
    from api.services import fmp_client

    def no_key(*a, **k):
        raise fmp_client.FMPNotConfigured("no key")
    monkeypatch.setattr(fmp_client, "get_index_intraday", no_key)
    index_bars.deep_backfill_pass(now=NOW)
    loads.clear()
    index_bars.deep_backfill_pass(now=NOW + 120)
    assert loads, "every session is still due"


def test_one_idle_store_does_not_hold_back_the_next_symbols(fmp, loads, monkeypatch):
    _settle_down()
    monkeypatch.setattr(index_bars, "deep_vendor_symbols", lambda: ["^GSPC", "^NDX"])
    _pass(fmp, loads, NOW + 120)
    assert {c[0] for c in fmp["calls"]} == {"^NDX"} and index_bars._deep_path("^GSPC") not in loads
