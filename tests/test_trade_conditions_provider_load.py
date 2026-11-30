"""Fix 4 (2026-11-30): every service that classifies prints loads the vendor's trade-condition table, with the stdlib
(bars-api and stream-ingest have no httpx, so the old load failed there, warning-only, and classified every print with a
hand-written fallback that disagreed with the table on 15, 30 and 5); the fallback IS the vendor's table, recorded; and
each service says which rules are in force (`rules_source`)."""
import builtins
import inspect
import io
import json

import pytest

from api.services import trade_conditions as tc


@pytest.fixture
def fresh(monkeypatch):
    monkeypatch.setattr(tc, "FILTER_ENABLED", True)
    monkeypatch.setattr(tc, "_loaded_from_provider", False)
    monkeypatch.setattr(tc, "_load_error", None)
    for name in ("_hl_ineligible", "_last_ineligible", "_vol_ineligible", "_session_ids"):
        monkeypatch.setattr(tc, name, set(getattr(tc, name)))
    return tc


def _serve(monkeypatch, payload=None, exc=None):
    import urllib.request

    class _Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def _open(url, timeout=None):
        if exc is not None:
            raise exc
        return _Resp(json.dumps(payload).encode())
    monkeypatch.setattr(urllib.request, "urlopen", _open)


def _recorded():
    with open(tc.RECORDED_TABLE_PATH, encoding="utf-8") as f:
        return json.load(f)["results"]


# ── the fallback is the vendor's table, recorded ───────────────────────────────────────────────────────────────────
def test_the_fallback_sets_are_derived_from_the_recorded_table():
    hl, last, vol = tc._parse_provider_rules3(_recorded())
    assert (tc._HL_INELIGIBLE_FALLBACK, tc._LAST_INELIGIBLE_FALLBACK, tc._VOL_INELIGIBLE_FALLBACK) == (hl, last, vol)


def test_the_fallback_agrees_with_the_table_on_the_codes_the_old_one_got_wrong():
    assert 15 in tc._LAST_INELIGIBLE_FALLBACK          # MC Official Close: updates_open_close FALSE
    assert 5 in tc._LAST_INELIGIBLE_FALLBACK           # Bunched Sold: FALSE (missing before)
    assert 30 not in tc._LAST_INELIGIBLE_FALLBACK      # Sold Last: TRUE (refused before)
    assert all(46 not in s for s in (tc._HL_INELIGIBLE_FALLBACK, tc._LAST_INELIGIBLE_FALLBACK,
                                     tc._VOL_INELIGIBLE_FALLBACK))     # not in the vendor's table at all
    assert tc._VOL_INELIGIBLE_FALLBACK == frozenset({15, 16, 38})


def test_the_recorded_table_is_the_vendor_s_shape_and_names_the_codes_we_classify_by():
    rows = {r["id"]: r for r in _recorded()}
    for cid in (2, 5, 7, 9, 10, 12, 13, 14, 15, 16, 17, 30, 32, 33, 37, 38, 41, 52, 53):
        rules = rows[cid]["update_rules"]["consolidated"]
        assert {"updates_high_low", "updates_open_close", "updates_volume"} <= set(rules), cid
    assert rows[15]["name"] == "Market Center Official Close"


# ── the live load: stdlib only, says what happened ─────────────────────────────────────────────────────────────────
def test_the_live_load_runs_without_httpx(fresh, monkeypatch):
    real_import = builtins.__import__

    def _no_httpx(name, *a, **k):
        if name == "httpx" or name.startswith("httpx."):
            raise ImportError("No module named 'httpx'")
        return real_import(name, *a, **k)
    monkeypatch.setattr(builtins, "__import__", _no_httpx)
    monkeypatch.setenv("MASSIVE_API_KEY", "test-not-a-key")
    _serve(monkeypatch, {"results": _recorded()})
    assert tc.rules_source() == "fallback"
    tc.load_from_provider()
    assert tc._loaded_from_provider is True and tc.rules_source() == "provider"
    assert tc.status()["rules_source"] == "provider" and tc.status()["load_error"] is None
    assert tc.classify3([15]) == (False, False, False) and tc.classify3([30]) == (True, True, True)


def test_a_failed_load_says_so_and_never_names_the_key(fresh, monkeypatch):
    monkeypatch.setenv("MASSIVE_API_KEY", "sekrit-key-123")
    _serve(monkeypatch, exc=OSError("boom for https://api.massive.com/...apiKey=sekrit-key-123"))
    tc.load_from_provider()
    st = tc.status()
    assert st["rules_source"] == "fallback" and st["load_error"].startswith("OSError")
    assert "sekrit-key-123" not in st["load_error"]


def test_no_key_says_the_recorded_table_is_in_force(fresh, monkeypatch):
    monkeypatch.delenv("MASSIVE_API_KEY", raising=False)
    tc.load_from_provider()
    assert tc.rules_source() == "fallback" and "MASSIVE_API_KEY" in tc.status()["load_error"]


# ── every service that classifies prints starts the load and reports the source ────────────────────────────────────
def test_bars_api_starts_the_load_and_reports_the_source():
    from api import bars_api_main
    src = inspect.getsource(bars_api_main)
    assert "_tc.start_background_load()" in inspect.getsource(bars_api_main._lifespan)
    assert '"trade_rules": _trade_rules_source()' in src


def test_stream_ingest_starts_the_load_and_reports_the_source():
    from api import stream_ingest_main
    assert "trade_conditions.start_background_load()" in inspect.getsource(stream_ingest_main.main)
    assert '"trade_conditions": _trade_conditions_status()' in inspect.getsource(stream_ingest_main.build_server)
    st = stream_ingest_main._trade_conditions_status()
    assert set(st) == {"rules_source", "load_error"}


def test_stream_edge_starts_the_load_and_reports_the_source(monkeypatch):
    from fastapi.testclient import TestClient
    from api import stream_edge_main
    started = []
    monkeypatch.setattr(tc, "start_background_load", lambda: started.append(1))
    app = stream_edge_main.build_app(start_feed=False)
    with TestClient(app) as client:
        assert started == [1]
        body = client.get("/internal/status").json()
    assert body["trade_rules"] in ("provider", "fallback")


# ── review of #3502: the table missing from a build never takes a service down ─────────────────────────────────────
def test_the_embedded_sets_equal_the_recorded_table():
    hl, last, vol = tc._parse_provider_rules3(_recorded())
    assert (tc._EMBEDDED_HL, tc._EMBEDDED_LAST, tc._EMBEDDED_VOL) == (hl, last, vol)


def test_a_missing_table_file_falls_back_to_the_embedded_copy_loudly(monkeypatch, caplog, tmp_path):
    import logging
    monkeypatch.setattr(tc, "RECORDED_TABLE_PATH", str(tmp_path / "missing.json"))
    with caplog.at_level(logging.ERROR, logger=tc.log.name):
        sets = tc._fallback_sets()
    assert sets == (tc._EMBEDDED_HL, tc._EMBEDDED_LAST, tc._EMBEDDED_VOL)
    assert any("could not be read" in r.getMessage() for r in caplog.records)


def test_the_module_imports_without_the_table_file(tmp_path):
    """A fresh interpreter with the JSON unreadable: the import succeeds and the rules are the embedded copy."""
    import os
    import subprocess
    import sys
    code = ("import sys, builtins; sys.path.insert(0, %r)\n"
            "real = builtins.open\n"
            "def _open(p, *a, **k):\n"
            "    if str(p).endswith('massive_trade_conditions.json'): raise FileNotFoundError(p)\n"
            "    return real(p, *a, **k)\n"
            "builtins.open = _open\n"
            "from api.services import trade_conditions as tc\n"
            "print(tc._LAST_INELIGIBLE_FALLBACK == tc._EMBEDDED_LAST)\n") % os.getcwd()
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert out.stdout.strip().splitlines()[-1] == "True", out.stderr


def test_git_keeps_the_table_file_in_every_working_copy():
    import subprocess
    r = subprocess.run(["git", "check-ignore", "-q", "api/data/massive_trade_conditions.json"], capture_output=True)
    assert r.returncode == 1                              # 1 = not ignored
    r = subprocess.run(["git", "ls-files", "--error-unmatch", "api/data/massive_trade_conditions.json"],
                       capture_output=True)
    assert r.returncode == 0                              # tracked
