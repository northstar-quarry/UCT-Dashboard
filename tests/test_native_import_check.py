"""The boot self-check answers "can THIS process import the native providers?" in THIS process's environment.

2026-11-28: a `railway ssh` probe reported numpy/pandas/curl_cffi/yfinance unimportable on bars-api and worker
(libstdc++.so.6), while the running processes, whose environment carries Nixpacks' LD_LIBRARY_PATH, imported them.
The check therefore runs in a child of the service process with that process's own environment.
"""
from __future__ import annotations

import pathlib
import time

from api.services import native_import_check as nic


def test_a_present_and_a_missing_module_are_both_reported():
    res = nic.check(("json", "no_such_module_xyz_3111"))
    assert res["json"] is None
    assert "ModuleNotFoundError" in res["no_such_module_xyz_3111"], res
    line = nic.summary(res)
    assert line.startswith("[native-imports] FAILED: no_such_module_xyz_3111") and line.endswith("ok: json"), line


def test_the_child_runs_in_this_processs_environment(tmp_path, monkeypatch):
    # a module that imports only when the PROCESS environment says so (the LD_LIBRARY_PATH case in miniature)
    (tmp_path / "envgated_mod_3111.py").write_text(
        "import os\nif os.environ.get('NIC_GATE') != '1':\n    raise ImportError('libstdc++.so.6: cannot open')\n")
    monkeypatch.setenv("PYTHONPATH", str(tmp_path))
    monkeypatch.delenv("NIC_GATE", raising=False)
    assert "libstdc++.so.6" in (nic.check(("envgated_mod_3111",))["envgated_mod_3111"] or "")
    monkeypatch.setenv("NIC_GATE", "1")
    assert nic.check(("envgated_mod_3111",)) == {"envgated_mod_3111": None}


def test_all_ok_reads_ok():
    assert nic.summary({"a": None, "b": None}) == "[native-imports] ok: a b"


def test_it_starts_once_per_process_and_can_be_switched_off(monkeypatch, capsys):
    monkeypatch.setattr(nic, "_started", type(nic._started)())
    monkeypatch.setattr(nic, "check", lambda *a, **k: {"json": None})
    monkeypatch.setenv("NATIVE_IMPORT_CHECK_DISABLED", "1")
    assert nic.start_once("t") is False
    monkeypatch.delenv("NATIVE_IMPORT_CHECK_DISABLED")
    assert nic.start_once("t") is True and nic.start_once("t") is False
    deadline = time.monotonic() + 5
    out = ""
    while time.monotonic() < deadline and "[native-imports]" not in out:
        time.sleep(0.05)
        out += capsys.readouterr().out
    assert "[native-imports] ok: json [service=t]" in out, out


def test_the_bars_services_boot_starts_it_and_web_does_not():
    # worker + bars-api are the yfinance users (the deep graft, the intraday fallback); web is not, and its memory is
    # tight (review of #3116): it never spawns the check
    root = pathlib.Path(__file__).resolve().parents[1]
    for rel, svc in (("api/worker_main.py", "worker"), ("api/bars_api_main.py", "bars-api")):
        assert f'native_import_check.start_once("{svc}")' in (root / rel).read_text(encoding="utf-8"), rel
    assert "native_import_check" not in (root / "api/main.py").read_text(encoding="utf-8")
