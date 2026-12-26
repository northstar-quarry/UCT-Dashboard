"""(2026-12-25) bars-api answers coins from many processes, so two may save one coin at the same moment."""
import os

import pytest

from api import crypto_bars as cb


@pytest.fixture(autouse=True)
def store(monkeypatch, tmp_path):
    cb._reset_for_tests()
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path))
    yield tmp_path
    cb._reset_for_tests()


def copy(price):
    rows = [{"t": "2026-12-%02d" % d, "o": price, "h": price, "l": price, "c": price, "v": 1.0} for d in range(1, 21)]
    return {"saved_at": price, "full_at": price, "series": rows}


def test_another_process_saving_the_same_coin_meanwhile_costs_neither_its_file(monkeypatch, store, caplog):
    real, depth = os.replace, []

    def replace(src, dst):
        """The other process saves its whole copy between our write and our rename."""
        if not depth:
            depth.append(1)
            monkeypatch.setattr(os, "getpid", lambda: 4242)
            cb._save_disk_key("ONEUSD", copy(2.0))
            monkeypatch.undo_pid()
        real(src, dst)
    pid = os.getpid()
    monkeypatch.undo_pid = lambda: monkeypatch.setattr(os, "getpid", lambda: pid)
    monkeypatch.setattr(os, "replace", replace)
    cb._save_disk_key("ONEUSD", copy(1.0))
    assert not [r for r in caplog.records if "save failed" in r.getMessage()]
    cb._reset_for_tests()                                                       # memory gone: only the files are left
    assert cb._load_disk("ONEUSD")["series"][0]["c"] == 1.0                     # the last to rename is the one read
    assert not list(store.glob("*.tmp"))
