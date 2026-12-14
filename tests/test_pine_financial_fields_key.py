"""(2026-12-11) The latest-earnings read EV-FRL-D0 (`UCT_LATEST_EARNINGS_DAYS_SINCE:D`) was MISSING from every production
`/api/pine/financial/<sym>` document for days after the catalog began serving it (dd7e445f7d, 2026-12-08).

The cause: a copy is gathered once and held (disk + memory). `read` served a held copy whatever field map it was built
under, and the chart holds a 200 for hours (`financialSupply.js`), so a field the catalog added after a symbol's copy
was made was simply absent (the copies read on 2026-12-11 were refreshed 2026-12-04: 76 fields, the catalog maps 77).

What must hold, each going red when it breaks:
  * the served document carries the latest-earnings read, `ok`, for a symbol with a known past report (one point: the
    newest report), through the route a chart asks;
  * a symbol with no reported earnings is served the read too, `none`, saying why by name (never absent, never a value);
  * a copy gathered under another field map (no `fieldsKey`, or another one) is NOT served: it answers `pending` (202)
    and kicks ONE refresh, and the refreshed copy carries the field;
  * a copy of today's map is served as before (a stale one still kicks a refresh and is served);
  * a copy kept over a failed store read (`unavailable`) is still served, never `pending` for ever;
  * `fields_key` moves when a field is added, removed or re-pointed.
"""
from __future__ import annotations

import copy
import json
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import pine_financial as route
from api.services import pine_financial as pf

ROOT = Path(__file__).resolve().parents[1]
CATALOG = json.loads((ROOT / "app/src/components/chart/engine/pineDataCatalog.json").read_text(encoding="utf-8"))
LATEST = "UCT_LATEST_EARNINGS_DAYS_SINCE:D"

# Wednesdays in 2026, ordinary sessions; the newest report last.
REPORTED = {"state": "ok", "rows": [{"date": "2026-04-15", "actual": 1.0, "estimate": 0.9},
                                    {"date": "2026-07-15", "actual": 1.1, "estimate": 1.0},
                                    {"date": "2026-10-21", "actual": 1.2, "estimate": 1.1}]}
NONE_REPORTED = {"state": "ok", "rows": []}
EARN = {"AAPL": REPORTED, "MSFT": NONE_REPORTED}


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("PINE_FINANCIAL_DIR", str(tmp_path / "pine_financial"))
    monkeypatch.delenv("PINE_FINANCIAL_SUPPLY_ENABLED", raising=False)
    pf._MEM.clear()
    with pf._INFLIGHT_LOCK:
        pf._INFLIGHT.clear()
    monkeypatch.setattr(pf, "_read_iv", lambda sym: None)
    monkeypatch.setattr(pf, "_read_short", lambda sym: None)
    monkeypatch.setattr(pf, "_read_tide", lambda: None)
    monkeypatch.setattr(pf, "_read_straddle", lambda sym: None)
    monkeypatch.setattr(pf, "_current_fields", lambda sym: {})
    monkeypatch.setattr(pf, "_refusal", lambda: None)
    monkeypatch.setattr(pf, "_read_store", lambda sym: {
        "company": {"cik": 1, "name": sym, "builtAt": 1.0, "splitStatus": "verified", "withheldSplitSensitive": False},
        "metrics": {}, "source": {"store": "fundamentals_pit", "derivationVersion": 4, "serving": "v4"}})
    # UCT's own stores: the earnings copy only (each symbol's as above), the calendar read held nothing
    monkeypatch.setattr(pf, "_read_uct", lambda sym: {"earnings": copy.deepcopy(EARN.get(sym)), "more": {}})
    yield
    pf._MEM.clear()


def _client():
    app = FastAPI()
    app.include_router(route.router)
    app.dependency_overrides[route.require_paid] = lambda: {"id": "a", "role": "admin", "plan": "pro"}
    return TestClient(app)


def _age_the_copy(sym: str, drop: str = LATEST, key="absent") -> None:
    """Make `sym`'s held copy what production held: gathered before `drop` was served (and before copies were stamped)."""
    path = pf._path(sym)
    doc = json.loads(open(path, encoding="utf-8").read())
    doc["fields"].pop(drop, None)
    if key == "absent":
        doc.pop("fieldsKey", None)
    else:
        doc["fieldsKey"] = key
    pf._write_atomic(path, doc)
    pf._MEM.clear()


# ── the rail and its control ─────────────────────────────────────────────────────────────────────────────────────
def test_the_served_document_carries_the_latest_earnings_read_for_a_symbol_with_a_past_report():
    pf.refresh("AAPL")
    r = _client().get("/api/pine/financial/AAPL")
    assert r.status_code == 200
    f = r.json()["fields"].get(LATEST)
    assert f is not None, "the latest-earnings read is absent from the served document"
    assert f["state"] == "ok" and [p["periodEnd"] for p in f["points"]] == ["2026-10-21"]
    assert f["points"][0]["knownFrom"] == "2026-10-22" and f["points"][0]["v"] == 20747.0


def test_control_a_symbol_with_no_reported_earnings_is_served_the_read_as_none_by_name():
    pf.refresh("MSFT")
    r = _client().get("/api/pine/financial/MSFT")
    assert r.status_code == 200
    f = r.json()["fields"].get(LATEST)
    assert f is not None and f["state"] == "none" and f["points"] == []
    assert "no reported earnings" in f["why"]


# ── a copy of another field map ─────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("key", ["absent", "0123456789abcdef"])
def test_a_copy_gathered_before_the_field_was_served_is_gathered_again_never_served_without_it(monkeypatch, key):
    pf.refresh("AAPL", now=time.time())
    _age_the_copy("AAPL", key=key)
    queued = []
    monkeypatch.setattr(pf._POOL, "submit", lambda fn: queued.append(fn))
    r = _client().get("/api/pine/financial/AAPL")
    assert r.status_code == 202 and r.headers["retry-after"] == "5" and r.json()["state"] == "pending"
    assert _client().get("/api/pine/financial/AAPL").status_code == 202
    assert len(queued) == 1, "one refresh, not one per ask"
    queued[0]()
    r = _client().get("/api/pine/financial/AAPL")
    assert r.status_code == 200 and r.json()["fields"][LATEST]["state"] == "ok"
    assert r.json()["fieldsKey"] == pf.fields_key()


def test_a_copy_of_todays_map_is_served_and_a_stale_one_still_kicks_a_refresh(monkeypatch):
    pf.refresh("AAPL", now=1_000)
    kicked = []
    monkeypatch.setattr(pf, "kick", lambda sym: kicked.append(sym) or True)
    r = pf.read("AAPL", now=1_010)
    assert r["state"] == "ready" and r["refreshing"] is False and kicked == []
    r = pf.read("AAPL", now=1_000 + pf.TTL_S + 1)
    assert r["state"] == "ready" and r["refreshing"] is True and kicked == ["AAPL"]


def test_a_copy_kept_over_a_failed_store_read_is_still_served(monkeypatch):
    pf.refresh("AAPL", now=time.time())
    _age_the_copy("AAPL")
    monkeypatch.setattr(pf, "_read_store", lambda sym: (_ for _ in ()).throw(TimeoutError()))
    kept = pf.refresh("AAPL")
    assert kept["familyState"] == "unavailable" and kept["fields"]
    monkeypatch.setattr(pf, "kick", lambda sym: True)
    assert pf.read("AAPL")["state"] == "ready"


def test_the_field_key_moves_when_a_field_is_added_removed_or_re_pointed():
    base = pf.fields_key(CATALOG)
    assert base == pf.fields_key() == pf._current_fields_key()
    dropped = copy.deepcopy(CATALOG)
    del dropped["families"]["financial"]["fields"]["UCT_LATEST_EARNINGS_DAYS_SINCE"]
    assert pf.fields_key(dropped) != base
    repointed = copy.deepcopy(CATALOG)
    repointed["families"]["financial"]["fields"]["UCT_LATEST_EARNINGS_DAYS_SINCE"]["periods"]["D"] = "report_day"
    assert pf.fields_key(repointed) != base
    reworded = copy.deepcopy(CATALOG)
    reworded["families"]["financial"]["fields"]["UCT_LATEST_EARNINGS_DAYS_SINCE"]["disclosure"] += " (reworded)"
    assert pf.fields_key(reworded) == base, "a disclosure edit is not a new field map"


def test_a_change_in_how_values_are_made_retires_every_held_copy(monkeypatch):
    """⭐⭐ (2026-12-14) the ATM IV became percent and production served the old fractions for hours: a copy's stamp now
    holds FIELD_VALUES_VERSION, so bumping it changes the key with no field added, removed or re-pointed."""
    from api.services import pine_financial as pf
    before = pf.fields_key()
    monkeypatch.setattr(pf, "FIELD_VALUES_VERSION", pf.FIELD_VALUES_VERSION + 1)
    assert pf.fields_key() != before
