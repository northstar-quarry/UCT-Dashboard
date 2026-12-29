"""The nightly base is unpacked only where it is wanted and only where it fits (`data_sync`, its WHY: 2026-12-29).

To fold the worker's nightly base a store unpacks a whole second bars.db beside its own: on bars-api 33 GB beside 36, on a
volume of 78, with no look at the free space. A full volume fails every write of the live store.
"""
from __future__ import annotations

import logging
import os
import time
from types import SimpleNamespace

import pytest

from api.services import chart_health_alerts
from api.services import data_sync as ds
from tests.test_data_sync_bounded_reads import _StrictBody, _local_rows, _seed_db, _tar_gz_of

GB = 1 << 30
PAD = 64 * 1024                                         # the second file of `_tar_gz_of`'s tarballs, larger than bars.db
BASE, DELTA = "1798530407", "1798536130"
OLD = ("AAPL", "D", 100, 1.0)
FROM_BASE = ("AAPL", "D", 200, 2.0)
FROM_DELTA = ("AAPL", "5", 300, 3.0)


class _Body(_StrictBody):
    closed = 0

    def close(self):
        self.closed += 1


class _S3:
    def __init__(self, objs):
        self.objs, self.got = objs, []

    def get_object(self, Bucket, Key):
        body = _Body(self.objs[Key])
        self.got.append((Key, body))
        return {"Body": body, "ContentLength": len(self.objs[Key])}

    def keys(self):
        return [k for k, _ in self.got]


@pytest.fixture
def pod(tmp_path, monkeypatch):
    for name in ("DATA_SYNC_FOLD_BASE", "DATA_SYNC_KEEP_FREE_GB"):
        monkeypatch.delenv(name, raising=False)
    src, home, scratch = (tmp_path / n for n in ("src", "home", "scratch"))
    for d in (src, home, scratch):
        d.mkdir()
    _seed_db(str(src / "bars.db"), [("AAPL", "D", 100, 1, 1, 1, 1, 10), ("AAPL", "D", 200, 2, 2, 2, 2, 20)])
    _seed_db(str(src / "delta.db"), [("AAPL", "5", 300, 3, 3, 3, 3, 30)])
    _seed_db(str(home / "bars.db"), [("AAPL", "D", 100, 1, 1, 1, 1, 10)])
    base = _tar_gz_of(str(src / "bars.db"), "bars.db")
    s3 = _S3({f"snapshots/{BASE}.tar.gz": base, "snapshots/1798616800.tar.gz": base,
              f"deltas/{DELTA}.tar.gz": _tar_gz_of(str(src / "delta.db"), "delta.db")})
    disk = SimpleNamespace(total=78 * GB, used=0, free=40 * GB)
    alerts = []
    monkeypatch.setattr(ds, "_DATA_DIR", str(home))
    monkeypatch.setattr(ds, "_client", lambda: s3)
    monkeypatch.setattr(ds, "_bucket", lambda: "b")
    monkeypatch.setattr(ds, "get_latest_snapshot_ts", lambda: BASE)
    monkeypatch.setattr(ds, "_list_remote_deltas", lambda: [DELTA])
    monkeypatch.setattr(ds, "_STREAM_READ_BYTES", 512)
    monkeypatch.setattr(ds, "_adopt_logged", set())
    monkeypatch.setattr(ds.tempfile, "tempdir", str(scratch))
    monkeypatch.setattr(ds.shutil, "disk_usage", lambda path: disk)
    monkeypatch.setattr(chart_health_alerts, "emit", lambda *a, **k: alerts.append(a) or True)
    return SimpleNamespace(home=home, scratch=scratch, s3=s3, disk=disk, alerts=alerts, base=base,
                           size=os.path.getsize(src / "bars.db"))


def _files(folder):
    return [f for _, _, names in os.walk(folder) for f in names]


def _refused_ago(pod, seconds, ts=BASE):
    (pod.home / ds._NO_ROOM_MARKER).write_text(f"{ts}\n{int(time.time()) - seconds}\n")


def _delta_built_ago(seconds):
    ds._write_marker(ds._LAST_DELTA_MARKER, str(int(time.time()) - seconds))


# ── the room ────────────────────────────────────────────────────────────────

def test_a_base_that_just_fits_is_folded_as_before(pod):
    assert pod.size < PAD
    pod.disk.free = 6 * GB + PAD                                              # its largest file leaves exactly 6 GB
    assert ds.merge_snapshot(BASE) is True
    assert _local_rows(pod.home) == [OLD, FROM_BASE]
    assert ds.get_local_sync_state()["snapshot_ts"] == BASE and pod.alerts == [] and _files(pod.scratch) == []


def test_a_base_that_would_leave_too_little_is_not_begun(pod, monkeypatch, caplog):
    written, refuse = [], ds._refuse_base
    monkeypatch.setattr(ds, "_refuse_base", lambda ts, e: written.append(_files(pod.scratch)) or refuse(ts, e))
    pod.disk.free = 6 * GB + pod.size - 1
    with caplog.at_level(logging.WARNING, logger=ds.logger.name):
        assert ds.merge_snapshot(BASE) is False
    assert written == [[]]                                                    # not a byte of its bars.db was written
    (key, body), = pod.s3.got
    assert body.closed == 1 and sum(body.requests) < 16384 < len(pod.base)     # and the rest was never downloaded
    assert _local_rows(pod.home) == [OLD] and ds.get_local_sync_state()["snapshot_ts"] is None
    assert os.listdir(pod.scratch) == []
    (alert, severity, text, numbers), = pod.alerts
    assert (alert, severity) == ("base_no_room", "critical")                  # only a critical alert reaches a person
    assert numbers == {"base": BASE, "bytes": pod.size, "free": pod.disk.free, "keep_free": 6 * GB}
    said, = [r.getMessage() for r in caplog.records]
    assert "bars.db takes 0.0 GB, 6.0 GB are free and 6.0 GB must stay free" in said and text.endswith(said[12:])


@pytest.mark.parametrize("delta_age,needed", [(3600, False), (6 * 86400, True), (None, True)])
def test_a_store_that_needs_the_base_is_told_that_days_stay_missing(pod, delta_age, needed):
    """A volume put back from an old copy: once the next delta is in, the store counts as current and the days between are
    nobody's; the alert says what to do."""
    if delta_age:
        _delta_built_ago(delta_age)
    pod.disk.free = 0
    assert ds.merge_snapshot(BASE) is False
    text = pod.alerts[0][2]
    assert ("NEEDS IT" in text and "stay missing" in text) is needed and ("The deltas go on;" in text) is not needed
    assert ("Enlarge the volume" in text and "DATA_SYNC_FOLD_BASE=1 and restart" in text) is needed


@pytest.mark.parametrize("full,folded", [("home", True), ("scratch", False)])
def test_the_room_is_measured_where_the_base_is_unpacked(pod, monkeypatch, full, folded):
    tight, roomy, at = SimpleNamespace(free=0), SimpleNamespace(free=40 * GB), str(getattr(pod, full))
    monkeypatch.setattr(ds.shutil, "disk_usage", lambda path: tight if str(path).startswith(at) else roomy)
    assert ds.merge_snapshot(BASE) is folded                                  # on web the store and /tmp are two disks
    assert bool(pod.alerts) is not folded and _local_rows(pod.home) == ([OLD, FROM_BASE] if folded else [OLD])


def test_every_file_of_the_base_is_weighed(pod):
    pod.disk.free = 6 * GB + PAD - 1                                          # bars.db fits, the file after it does not
    assert ds.merge_snapshot(BASE) is False
    assert pod.alerts[0][3]["bytes"] == PAD and _local_rows(pod.home) == [OLD] and os.listdir(pod.scratch) == []


def test_a_refused_base_is_left_alone_for_six_hours_and_a_new_one_is_not(pod):
    pod.disk.free = 0
    assert ds.merge_snapshot(BASE) is False and len(pod.s3.got) == 1
    pod.disk.free = 40 * GB
    assert ds.merge_snapshot(BASE) is False and len(pod.s3.got) == 1          # not even asked for
    _refused_ago(pod, 6 * 3600 - 60)
    assert ds.merge_snapshot(BASE) is False and len(pod.s3.got) == 1
    _refused_ago(pod, 6 * 3600 + 1)
    assert ds.merge_snapshot(BASE) is True
    _refused_ago(pod, 60)
    assert ds.merge_snapshot("1798616800") is True                            # the next night's


@pytest.mark.parametrize("text", ["", BASE, f"{BASE}\n", f"{BASE}\nsoon\n"])
def test_a_marker_cut_short_refuses_nothing(pod, text):
    (pod.home / ds._NO_ROOM_MARKER).write_text(text)                          # what a full volume leaves of a write
    assert ds.merge_snapshot(BASE) is True


@pytest.mark.parametrize("raw,keep", [
    (None, 6 * GB), ("", 6 * GB), ("10", 10 * GB), (" 0.5 ", GB // 2), ("0", 0), ("-3", 0), ("six", 6 * GB),
    ("inf", 6 * GB), ("nan", 6 * GB), ("off", None), (" OFF ", None),
])
def test_the_reserve_as_it_is_stored(pod, monkeypatch, raw, keep):
    if raw is not None:
        monkeypatch.setenv("DATA_SYNC_KEEP_FREE_GB", raw)
    assert ds.base_keep_free() == keep


def test_the_stored_reserve_is_the_one_used(pod, monkeypatch):
    monkeypatch.setenv("DATA_SYNC_KEEP_FREE_GB", "45")
    assert ds.merge_snapshot(BASE) is False and pod.alerts[0][3]["keep_free"] == 45 * GB


def test_off_is_the_fold_without_a_check(pod, monkeypatch):
    monkeypatch.setenv("DATA_SYNC_KEEP_FREE_GB", "off")
    pod.disk.free = 0
    _refused_ago(pod, 60)
    assert ds.merge_snapshot(BASE) is True and pod.alerts == []


def test_a_store_without_bars_is_installed_whatever_is_free(pod):
    os.remove(pod.home / "bars.db")
    pod.disk.free = 0                                                         # nothing to protect: as before
    assert ds.merge_snapshot(BASE) is True and _local_rows(pod.home) == [OLD, FROM_BASE]


# ── the deltas go on ────────────────────────────────────────────────────────

@pytest.mark.parametrize("alert", ["sent", "raises"])
def test_the_deltas_go_on_behind_a_refused_base(pod, monkeypatch, caplog, alert):
    if alert == "raises":
        monkeypatch.setattr(chart_health_alerts, "emit", lambda *a, **k: 1 / 0)
    pod.disk.free = 0
    with caplog.at_level(logging.WARNING, logger=ds.logger.name):
        assert ds.sync_with_deltas() == DELTA
    said = [r.getMessage().split(":")[0] for r in caplog.records]             # an alert that fails is said, and nothing else fails
    assert said[1:] == ([] if alert == "sent" else [f"[data_sync] the alert for base {BASE} was not sent"]), said
    assert _local_rows(pod.home) == [FROM_DELTA, OLD]
    assert pod.s3.keys() == [f"snapshots/{BASE}.tar.gz", f"deltas/{DELTA}.tar.gz"]
    assert ds.sync_with_deltas() is None and len(pod.s3.got) == 2             # the next pull asks for neither again


@pytest.mark.parametrize("web", [False, True])
def test_a_store_told_so_takes_the_deltas_alone(pod, monkeypatch, caplog, web):
    monkeypatch.setenv("DATA_SYNC_FOLD_BASE", "0")
    monkeypatch.setattr(ds, "base_can_wait", lambda now=None: False)          # the night: the base's turn
    monkeypatch.setattr(ds, "apply_newest_delta", lambda: None)
    ds._write_marker(ds._LAST_DELTA_MARKER, str(int(BASE) - 60))
    monkeypatch.setattr(ds, "_delta_is_recent", lambda at: True)
    with caplog.at_level(logging.INFO, logger=ds.logger.name):
        assert ds.sync_with_deltas(base_waits=web) == DELTA
        ds.sync_with_deltas(base_waits=web)
        assert pod.s3.keys() == [f"deltas/{DELTA}.tar.gz"] and _local_rows(pod.home) == [FROM_DELTA, OLD]
        monkeypatch.setattr(ds, "get_latest_snapshot_ts", lambda: "1798616800")          # the next night's
        ds.sync_with_deltas(base_waits=web)
    said = [r.getMessage() for r in caplog.records if "is not folded here" in r.getMessage()]
    assert len(said) == 2 and BASE in said[0] and "1798616800" in said[1], "one line a base"
    assert not [k for k in pod.s3.keys() if k.startswith("snapshots/")]


@pytest.mark.parametrize("raw,alone", [("0", True), (" 0 ", True), (None, False), ("", False), ("1", False), ("no", False)])
def test_only_a_stored_0_leaves_the_base_out(pod, monkeypatch, raw, alone):
    if raw is not None:
        monkeypatch.setenv("DATA_SYNC_FOLD_BASE", raw)
    _delta_built_ago(3600)
    assert ds.deltas_alone() is alone


def test_without_a_recent_delta_the_base_is_folded_after_all(pod, monkeypatch):
    monkeypatch.setenv("DATA_SYNC_FOLD_BASE", "0")
    assert ds.deltas_alone() is False                                         # no delta on record
    _delta_built_ago(ds.BASE_WAIT_MAX_DELTA_AGE_S + 60)
    assert ds.deltas_alone() is False
    assert ds.sync_with_deltas() is not None and pod.s3.keys()[0] == f"snapshots/{BASE}.tar.gz"
    assert FROM_BASE in _local_rows(pod.home)
    _delta_built_ago(ds.BASE_WAIT_MAX_DELTA_AGE_S - 60)
    assert ds.deltas_alone() is True


def _nights(pod, monkeypatch, bases, deltas):
    """The store's `bases` and `deltas`, as this many seconds ago; returns them as the names they have there."""
    now, base, delta = int(time.time()), pod.base, pod.s3.objs[f"deltas/{DELTA}.tar.gz"]
    bases, deltas = [str(now - s) for s in bases], [str(now - s) for s in deltas]
    pod.s3.objs = {**{f"snapshots/{t}.tar.gz": base for t in bases}, **{f"deltas/{t}.tar.gz": delta for t in deltas}}
    monkeypatch.setattr(ds, "get_latest_snapshot_ts", lambda: bases[0])
    monkeypatch.setattr(ds, "_list_remote_deltas", lambda: list(deltas))
    return bases, deltas


def test_without_a_delta_on_record_the_base_is_folded_once_and_not_every_night(pod, monkeypatch):
    """`adopt_clustered_store` takes the record away: one base, then the deltas alone again."""
    monkeypatch.setenv("DATA_SYNC_FOLD_BASE", "0")
    (first, second), (delta, *_) = _nights(pod, monkeypatch, [7200, 60], [3600])
    monkeypatch.setattr(ds, "_list_remote_deltas", lambda: [])
    assert ds.sync_with_deltas() == first and ds.sync_with_deltas() is None    # once, though no delta has come yet
    monkeypatch.setattr(ds, "_list_remote_deltas", lambda: [delta])
    assert ds.sync_with_deltas() == delta
    monkeypatch.setattr(ds, "get_latest_snapshot_ts", lambda: second)
    assert ds.sync_with_deltas() is None
    assert pod.s3.keys() == [f"snapshots/{first}.tar.gz", f"deltas/{delta}.tar.gz"]


@pytest.mark.parametrize("base_is", ["left out", "refused", "folded"])
def test_a_delta_built_before_a_base_is_dropped_only_when_that_base_is_in(pod, monkeypatch, base_is):
    (base,), (before, after) = _nights(pod, monkeypatch, [3600], [7200, 1800])
    ds._write_marker(ds._LAST_DELTA_MARKER, str(int(before) - 1800))
    if base_is == "left out":
        monkeypatch.setenv("DATA_SYNC_FOLD_BASE", "0")
    pod.disk.free = 0 if base_is == "refused" else 40 * GB
    assert ds.sync_with_deltas() == after
    deltas = [k for k in pod.s3.keys() if k.startswith("deltas/")]
    assert deltas == [f"deltas/{t}.tar.gz" for t in ((after,) if base_is == "folded" else (before, after))]


def test_a_new_store_still_installs_the_base(pod, monkeypatch):
    monkeypatch.setenv("DATA_SYNC_FOLD_BASE", "0")
    (base,), (_before, after) = _nights(pod, monkeypatch, [3600], [7200, 1800])
    _delta_built_ago(9000)
    os.remove(pod.home / "bars.db")
    assert ds.sync_with_deltas() == after
    assert pod.s3.keys() == [f"snapshots/{base}.tar.gz", f"deltas/{after}.tar.gz"] and FROM_BASE in _local_rows(pod.home)


# ── what this store wrote itself ────────────────────────────────────────────

@pytest.mark.parametrize("door", ["the base", "a delta"])
def test_a_repaired_gap_is_out_of_reach_of_both(pod, door):
    """The gap sweep (`bars_gap_sweep`) fills old stretches of THIS store from the vendor. The worker's copy may hold other
    rows there, or more: for minute bars neither door looks further back than 5 days before our newest row, and there a row
    of ours gives way only to one with more volume."""
    day, newest = 86400, int(DELTA) // 900 * 900

    def bar(days, c, v, later=0):
        return "THIN", "15", newest - days * day + later, c, c, c, c, v
    same = [bar(0, 10.0, 100), bar(1, 10.0, 100), bar(30, 10.0, 100)]
    _seed_db(str(pod.home / "bars.db"), [*same, bar(20, 10.1, 5), bar(5, 10.1, 5), bar(5, 10.1, 5, 900), bar(3, 10.1, 999)])
    theirs = str(pod.home.parent / "src" / "thin.db")
    _seed_db(theirs, [*same, bar(20, 10.15, 999), bar(19, 10.15, 999), bar(5, 10.15, 999), bar(5, 10.15, 999, 900),
                      bar(3, 10.15, 5), bar(2, 10.15, 7)])
    pod.s3.objs = {f"snapshots/{BASE}.tar.gz": _tar_gz_of(theirs, "bars.db"), f"deltas/{DELTA}.tar.gz": _tar_gz_of(theirs, "delta.db")}
    assert (ds.merge_snapshot(BASE) if door == "the base" else ds.apply_delta(DELTA)) is True
    got = {(newest - ts) / day: c for ticker, _tf, ts, c in _local_rows(pod.home) if ticker == "THIN"}
    assert got == {30: 10.0, 20: 10.1, 5: 10.1, 5 - 900 / day: 10.15, 3: 10.1, 2: 10.15, 1: 10.0, 0: 10.0}
