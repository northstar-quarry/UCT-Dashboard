"""The web pod folds the daily base at night while the deltas keep its store current (data_sync.base_can_wait, its WHY:
2026-12-23, the same 7.5 GB base started 11 times between deploys and finished none)."""
from __future__ import annotations

import inspect
import os
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import data_sync as ds

ET = ZoneInfo("America/New_York")
SESSION = datetime(2026, 12, 23, 14, 42, tzinfo=ET)
NIGHT = datetime(2026, 12, 23, 20, 20, tzinfo=ET)


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(ds, "_DATA_DIR", str(tmp_path))
    (tmp_path / "bars.db").write_bytes(b"x")
    ds._write_marker(ds._LAST_SYNC_MARKER, "100")
    return tmp_path


def _delta(age: timedelta, at=SESSION):
    ds._write_marker(ds._LAST_DELTA_MARKER, str(int((at - age).timestamp())))


def test_the_base_waits_in_the_day_while_deltas_are_recent(store):
    _delta(timedelta(hours=3))
    assert ds.base_can_wait(SESSION) is True
    assert ds.base_can_wait(NIGHT) is False                                   # its turn
    assert ds.base_can_wait(datetime(2026, 12, 26, 12, 0, tzinfo=ET)) is False    # a Saturday


def test_a_store_the_deltas_have_not_kept_current_never_waits(store):
    assert ds.base_can_wait(SESSION) is False                                 # no delta on record
    _delta(timedelta(seconds=ds.BASE_WAIT_MAX_DELTA_AGE_S + 60))
    assert ds.base_can_wait(SESSION) is False
    assert ds.BASE_WAIT_MAX_DELTA_AGE_S < 86400 * min(ds.DELTA_WINDOW_INTRADAY_DAYS, ds.DELTA_WINDOW_DAILY_DAYS,
                                                      ds.DELTA_WINDOW_SLOW_DAYS)


@pytest.fixture
def pull(store, monkeypatch):
    did = []
    monkeypatch.setattr(ds, "get_latest_snapshot_ts", lambda: "200")
    monkeypatch.setattr(ds, "merge_snapshot", lambda ts: did.append(("base", ts)) or True)
    monkeypatch.setattr(ds, "apply_delta", lambda ts: did.append(("delta", ts)) or True)
    monkeypatch.setattr(ds, "download_snapshot", lambda ts: did.append(("install", ts)) or True)
    monkeypatch.setattr(ds, "_list_remote_deltas", lambda: ["99999999999"])
    monkeypatch.setattr(ds, "base_can_wait", lambda now=None: True)
    return did


def test_a_waiting_base_still_takes_the_deltas(pull):
    assert ds.sync_with_deltas(base_waits=True) == "99999999999"
    assert pull == [("delta", "99999999999")]


def test_the_chart_server_and_a_cold_store_do_not_wait(pull, store):
    ds.sync_with_deltas()
    assert pull == [("base", "200"), ("delta", "99999999999")]                # bars-api: exactly as before
    pull.clear()
    os.remove(store / "bars.db")
    ds.sync_with_deltas(base_waits=True)
    assert pull[0] == ("install", "200")


DAY = 1798047250                                                              # the delta web stood at, 12:34 ET on 12-23


@pytest.fixture
def behind(pull, monkeypatch):
    """Web at 22:15 ET on 2026-12-23: one delta applied at noon, 21 newer ones, a base whose turn it is."""
    ds._write_marker(ds._LAST_DELTA_MARKER, str(DAY))
    pending = [str(DAY + 1550 * i) for i in range(1, 22)]
    monkeypatch.setattr(ds, "_list_remote_deltas", lambda: [*pending[7:], str(DAY), *pending[:7]])
    monkeypatch.setattr(ds, "apply_delta",
                        lambda ts: ds._write_marker(ds._LAST_DELTA_MARKER, ts) or pull.append(("delta", ts)) or True)
    monkeypatch.setattr(ds, "base_can_wait", lambda now=None: False)
    return pull, pending


def test_web_takes_the_newest_delta_alone_and_before_the_base(behind):
    did, pending = behind
    assert ds.sync_with_deltas(base_waits=True) == pending[-1]
    assert did == [("delta", pending[-1]), ("base", "200")]


def test_a_new_process_takes_it_without_starting_the_base(behind):
    did, pending = behind
    assert ds.apply_newest_delta() == pending[-1] and did == [("delta", pending[-1])]
    assert ds.apply_newest_delta() is None and len(did) == 1                  # nothing newer: nothing done


def test_the_chart_server_still_takes_every_delta_after_the_base(behind):
    did, pending = behind
    ds.sync_with_deltas()
    assert did == [("base", "200"), *(("delta", ts) for ts in pending)]


@pytest.mark.parametrize("why", ["none on record", "outside the window", "no store", "adopting"])
def test_the_newest_alone_is_not_enough(behind, store, why):
    did, pending = behind
    if why == "none on record":
        os.remove(store / ds._LAST_DELTA_MARKER)
    elif why == "outside the window":
        ds._write_marker(ds._LAST_DELTA_MARKER, str(int(pending[-1]) - ds.BASE_WAIT_MAX_DELTA_AGE_S))
    elif why == "no store":
        os.remove(store / "bars.db")
    else:
        ds._adoption_active.set()
    try:
        assert ds.apply_newest_delta() is None and did == []
    finally:
        ds._adoption_active.clear()


def test_only_the_web_pods_loop_asks_for_it():
    from api import bars_api_main
    main = open(os.path.join(os.path.dirname(ds.__file__), "..", "main.py"), encoding="utf-8").read()
    assert main.count("sync_with_deltas(base_waits=True)") == 1
    loop = main[main.index("def _s3_pull_loop"):main.index("sync_with_deltas(base_waits=True)")]
    assert loop.index("FIRST_DELTA_S") < loop.index("apply_newest_delta()") < loop.index("while True")
    assert ds.FIRST_DELTA_S < ds.SNAPSHOT_INTERVAL_SECONDS
    chart_server = inspect.getsource(bars_api_main)
    assert "base_waits" not in chart_server and "apply_newest_delta" not in chart_server
