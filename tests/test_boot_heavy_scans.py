"""Rails for api/services/boot_heavy_scans.py: the whole-file integrity scans web starts after a boot run only in the
quiet window (incident 2026-12-22 14:42Z: a 25.7 GB bars.db quick_check plus a 1.65 GB flow.db check in the leader,
twelve minutes into the session, took web down for ~15 minutes).

Each "market hours" rail goes red if the window gate is removed from the module; the source rails go red if
api/main.py goes back to running either scan inline.
"""
import datetime as dt
import os
import pathlib

import pytest

from api.services import boot_heavy_scans as bhs

UTC = dt.timezone.utc
# Tuesday 2026-12-22 14:42:34Z = 09:42 ET, in the session: the incident's own minute.
INCIDENT = dt.datetime(2026, 12, 22, 14, 42, 34, tzinfo=UTC)
# Tuesday 2026-12-22 06:00Z = 01:00 ET: inside the overnight quiet window.
OVERNIGHT = dt.datetime(2026, 12, 22, 6, 0, tzinfo=UTC)
# Saturday 2026-12-19 15:00Z = 10:00 ET: weekend, quiet all day.
SATURDAY = dt.datetime(2026, 12, 19, 15, 0, tzinfo=UTC)
# Monday 2026-12-21 21:00Z = 16:00 ET: after the close but before 20:15 ET, still members' hours.
AFTER_CLOSE = dt.datetime(2026, 12, 21, 21, 0, tzinfo=UTC)

MAIN = (pathlib.Path(__file__).resolve().parents[1] / "api" / "main.py").read_text(encoding="utf-8")


def _env(tmp_path, **extra):
    return {"DATA_DIR": str(tmp_path), "BARS_INTEGRITY_FULL_DELAY_SECS": "0", **extra}


class _Calls:
    def __init__(self, result=True):
        self.n = 0
        self.result = result

    def __call__(self):
        self.n += 1
        return self.result


def _bars(tmp_path, when, *, env=None, check=None, sleeps=None, fails=None):
    check = check or _Calls()
    logs = []
    status = bhs.bars_full_check(
        integrity_ok=check,
        on_fail=(fails.append if fails is not None else (lambda r: None)),
        sleep=(sleeps.append if sleeps is not None else (lambda s: None)),
        now=lambda: when,
        env=env if env is not None else _env(tmp_path),
        log=logs.append,
    )
    return status, check, logs


@pytest.mark.parametrize("when", [INCIDENT, AFTER_CLOSE], ids=["incident-minute", "after-close"])
def test_bars_scan_never_reads_in_members_hours_and_leaves_it_due(tmp_path, when):
    status, check, logs = _bars(tmp_path, when)
    assert status == "deferred"
    assert check.n == 0, "the 25.7 GB quick_check ran in members' hours"
    assert not (tmp_path / bhs.BARS_MARKER).exists(), "a deferral must not mark the check done"
    assert any("DEFERRED" in m for m in logs)


@pytest.mark.parametrize("when", [OVERNIGHT, SATURDAY], ids=["overnight", "weekend"])
def test_bars_scan_runs_in_the_quiet_window_and_writes_the_marker(tmp_path, when):
    status, check, logs = _bars(tmp_path, when)
    assert status == "passed" and check.n == 1
    assert (tmp_path / bhs.BARS_MARKER).exists()
    assert any("full integrity check passed" in m for m in logs)


def test_bars_window_is_asked_after_the_delay_not_at_boot(tmp_path):
    """A boot at 03:40 ET whose 600 s delay ends at 03:50 ET is out of the window by run time."""
    clock = {"now": dt.datetime(2026, 12, 22, 8, 40, tzinfo=UTC)}  # 03:40 ET, quiet

    def sleep(s):
        clock["now"] = clock["now"] + dt.timedelta(seconds=600)  # 03:50 ET, members' premarket

    check = _Calls()
    status = bhs.bars_full_check(integrity_ok=check, on_fail=lambda r: None, sleep=sleep, now=lambda: clock["now"],
                                 env=_env(tmp_path), log=lambda m: None)
    assert status == "deferred" and check.n == 0


def test_bars_recent_marker_skips_without_waiting(tmp_path):
    (tmp_path / bhs.BARS_MARKER).write_text("1")
    sleeps = []
    status, check, _ = _bars(tmp_path, OVERNIGHT, sleeps=sleeps)
    assert status == "skipped" and check.n == 0 and sleeps == []


def test_bars_stale_marker_is_due_again(tmp_path):
    m = tmp_path / bhs.BARS_MARKER
    m.write_text("1")
    old = m.stat().st_mtime - 25 * 3600
    os.utime(m, (old, old))
    status, check, _ = _bars(tmp_path, OVERNIGHT)
    assert status == "passed" and check.n == 1


def test_bars_failure_asks_for_resync_and_writes_no_marker(tmp_path):
    fails = []
    status, check, _ = _bars(tmp_path, OVERNIGHT, check=_Calls(result=False), fails=fails)
    assert status == "failed" and len(fails) == 1 and "quick_check" in fails[0]
    assert not (tmp_path / bhs.BARS_MARKER).exists()


def test_bars_disabled_does_nothing(tmp_path):
    status, check, _ = _bars(tmp_path, OVERNIGHT, env=_env(tmp_path, BARS_INTEGRITY_FULL_ENABLED="0"))
    assert status == "disabled" and check.n == 0


def test_bars_error_never_raises(tmp_path):
    def boom():
        raise RuntimeError("disk")
    status, _, logs = _bars(tmp_path, OVERNIGHT, check=boom)
    assert status == "error" and any("non-fatal" in m for m in logs)


def test_operator_escape_restores_any_hour(tmp_path):
    status, check, _ = _bars(tmp_path, INCIDENT, env=_env(tmp_path, BOOT_SCANS_ANY_HOUR="1"))
    assert status == "passed" and check.n == 1


def test_flow_probe_never_reads_in_members_hours():
    calls = []
    status = bhs.flow_probe(check=lambda: calls.append(1) or {"ok": True}, now=lambda: INCIDENT, env={}, log=lambda m: None)
    assert status == "deferred" and calls == [], "the 1.65 GB flow.db check ran in members' hours"


def test_flow_probe_runs_overnight_and_reports_failure():
    assert bhs.flow_probe(check=lambda: {"ok": True}, now=lambda: OVERNIGHT, env={}, log=lambda m: None) == "ok"
    logs = []
    assert bhs.flow_probe(check=lambda: {"ok": False, "detail": "bad page"}, now=lambda: OVERNIGHT, env={},
                          log=logs.append) == "failed"
    assert any("FLOW DB INTEGRITY FAILED" in m for m in logs)


def test_the_window_is_data_syncs_not_a_copy():
    """One authority: the store adoption's quiet window. A restated copy here would drift from it."""
    from api.services import data_sync
    for when in (INCIDENT, OVERNIGHT, SATURDAY, AFTER_CLOSE):
        assert bhs.allowed(when, env={}) == data_sync.in_quiet_window(when)


def test_main_runs_the_bars_scan_only_through_the_gate():
    body = MAIN[MAIN.index("def _integrity_check_bg():"):MAIN.index('name="sqlite-integrity").start()')]
    assert "_bhs.bars_full_check(integrity_ok=_bs_check.integrity_ok, on_fail=_resync)" in body
    assert "_bs_check.integrity_ok()" not in body, "main.py calls the full quick_check directly again"
    assert MAIN.count("integrity_ok()") == 0, "a second, ungated full quick_check call site appeared in main.py"


def test_main_runs_the_flow_probe_only_through_the_gate():
    probe = MAIN[MAIN.index("def _flow_integrity_probe():"):MAIN.index('name="flow-integrity-probe"')]
    assert "flow_probe(check=flow_backup.startup_integrity_check)" in probe
    assert "startup_integrity_check()" not in probe, "main.py runs the flow.db check directly again"
