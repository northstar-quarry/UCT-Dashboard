"""perf beacon: the app shells (ios, android) are clients, and a load report may carry the device form."""
from __future__ import annotations

import sqlite3

import pytest

from api.services import perf_beacon as pb


@pytest.fixture
def store(tmp_path, monkeypatch):
    path = tmp_path / "perf.db"
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(path))
    monkeypatch.delenv(pb.KILL_SWITCH, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    return path


def _report(**over):
    r = {"page": "/charts", "client": "browser", "ttfb": 120, "fcp": 600, "lcp": 900, "dom_ready": 700,
         "load": 1500, "long_task_ms": 80, "long_tasks": 2, "api": []}
    r.update(over)
    return r


def _rows(path):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM perf_loads ORDER BY id")]
    finally:
        conn.close()


@pytest.mark.parametrize("client", ["ios", "android", "desktop", "browser"])
def test_every_app_shell_is_a_client(store, client):
    assert pb.record(_report(client=client, form="phone"), ip="198.51.100.1", country_header="US")["stored"] == 1
    (row,) = _rows(store)
    assert row["client"] == client and row["form"] == "phone"


def test_a_report_without_a_form_is_stored_with_an_empty_form(store):
    pb.record(_report(), ip="198.51.100.2", country_header="US")
    assert _rows(store)[0]["form"] == ""


@pytest.mark.parametrize("bad", [{"client": "watchos"}, {"form": "watch"}, {"form": 1}, {"form": "PHONE"}])
def test_an_unknown_client_or_form_is_refused(store, bad):
    assert pb.record(_report(**bad), ip="198.51.100.3", country_header="US")["invalid"] == 1


def test_summary_splits_mobile_safari_from_the_app_by_client_and_form(store):
    pb.record(_report(client="browser", form="phone", lcp=2000), ip="198.51.100.4", country_header="US")
    pb.record(_report(client="ios", form="phone", lcp=800), ip="198.51.100.5", country_header="US")
    pb.record(_report(client="browser", lcp=500), ip="198.51.100.6", country_header="US")
    forms = {(r["client"], r["form"]): r for r in pb.summary(hours=1)["forms"]}
    assert forms[("browser", "phone")]["lcp_p75"] == 2000
    assert forms[("ios", "phone")]["lcp_p75"] == 800
    assert forms[("browser", "unknown")]["loads"] == 1


def test_an_older_store_gains_the_form_column(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE perf_loads (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at REAL NOT NULL, page TEXT NOT NULL,"
                 " client TEXT NOT NULL, country TEXT NOT NULL DEFAULT '', ttfb INTEGER, fcp INTEGER, lcp INTEGER,"
                 " dom_ready INTEGER, load INTEGER, long_task_ms INTEGER, long_tasks INTEGER, rate_key TEXT NOT NULL)")
    conn.commit()
    conn.close()
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(path))
    monkeypatch.delenv(pb.KILL_SWITCH, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    assert pb.record(_report(client="ios", form="tablet"), ip="198.51.100.7", country_header="US")["stored"] == 1
    assert _rows(path)[0]["form"] == "tablet"
