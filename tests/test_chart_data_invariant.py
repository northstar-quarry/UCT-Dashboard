"""The daily data invariant (api/services/chart_data_invariant.py; ROADMAP-100 P2) and its admin read.

  I1  the row: pack reconcile's flags after arbitration (unexplained = flagged - vendor_worker - vendor_published -
      vendor_basis), the one-writer totals per mode, the settle / spike share counts, each filed under the session
      the numbers are ABOUT; a publish file without an asof is not filed
  I2  off (the default): nothing written; on: the leader writes one row per session, a follower writes nothing, and a
      source that moved on to a newer session leaves the older row as it was; the throttle holds
  I3  pack reconcile stamps its main manifest's asof into its published stats
  I4  bars-api's settle loop calls the step; bars-api serves the read behind the service bearer
  I5  web's admin read: a member is refused; an admin gets the field digest and bars-api's rows, asked with the service
      bearer; one side failing never fails the other; no token or upstream field outside the named ones
"""
from __future__ import annotations

import inspect
import json

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import chart_data_invariant as inv

PACK = {"stats": {"mode": "dry", "build": "b2", "asof": "2026-12-11", "flagged": 40, "flagged_up": 30,
                  "flagged_down": 8, "flagged_price": 2, "unarbitrated": 5, "capped": 0, "breakers": [],
                  "stopped": None, "uploaded": True,
                  "arbitration": {"symbols": 9, "calls": 12, "failed": 1, "vendor_worker": 20, "vendor_published": 12,
                                  "vendor_basis": 2, "vendor_lacks": 1, "vendor_partial": 2, "capped": 0,
                                  "bars_api_wrong": 12, "bars_api_corrected": 0}},
        "flags": [{"sym": "ZZZZ", "dv": 1}], "probes": []}
OW_DRY = {"stats": {"mode": "dry", "build": "b2", "asof": "2026-12-11", "unreadable": [],
                    "total": {"rows": 1000, "same": 990, "differs": 7, "flagged": 3, "missing": 2, "extra": 1,
                              "basis": 0, "repaired": 4}}, "diffs": [{"sym": "ZZZZ"}]}
SETTLE = {"stats": {"ymd": 20261211, "mode": "dry", "tickers": 6, "bars": 15, "rows": 44, "uploaded": True},
          "changes": [{"sym": "ZZZZ"}]}


def _put(d, name, obj):
    (d / name).write_text(json.dumps(obj), encoding="ascii")


@pytest.fixture
def data(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(inv.FLAG, raising=False)
    monkeypatch.setattr(inv, "_last_step", 0.0)
    from api.services import bars_api_roles
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    _put(tmp_path, "pack_reconcile_publish.json", PACK)
    _put(tmp_path, "one_writer_install_dry.json", OW_DRY)
    _put(tmp_path, "settle_share_publish_20261211.json", SETTLE)
    _put(tmp_path, "spike_share_published.json", {"20261210": [3, 1.0, 9], "20261211": [7, 2.0, 11]})
    return tmp_path


def test_I1_the_row_is_filed_under_the_session_its_numbers_are_about(data):
    rows = inv.current()
    assert set(rows) == {"2026-12-10", "2026-12-11"}
    r = rows["2026-12-11"]
    pr = r["pack_reconcile"]
    assert (pr["flagged"], pr["vendor_worker"], pr["vendor_published"], pr["vendor_basis"]) == (40, 20, 12, 2)
    assert pr["resolved"] == 32 and pr["unexplained"] == 6 and r["unexplained_after_arbitration"] == 6
    assert r["target"] == 0 and r["at_target"] is False
    ow = r["one_writer"]["dry"]
    assert (ow["differs"], ow["missing"], ow["extra"], ow["flagged"], ow["proof"]) == (7, 2, 1, 3, 10)
    assert r["settle_share"] == {"mode": "dry", "tickers": 6, "bars": 15, "rows": 44, "uploaded": True}
    assert r["spike_share"] == {"keys": 7} and rows["2026-12-10"]["spike_share"] == {"keys": 3}
    assert rows["2026-12-10"]["at_target"] is None, "no pack reconcile for that session: no verdict"
    assert "ZZZZ" not in json.dumps(rows), "aggregate counts only: no symbol is copied"
    no_asof = json.loads(json.dumps(PACK))
    del no_asof["stats"]["asof"]
    _put(data, "pack_reconcile_publish.json", no_asof)
    assert "pack_reconcile" not in inv.current()["2026-12-11"]


def test_I2_off_writes_nothing_on_writes_rows_a_follower_none_and_older_rows_stay(data, monkeypatch):
    assert inv.step(now=1000.0) is False and not (data / inv.STORE_FILE).exists()
    monkeypatch.setenv(inv.FLAG, "1")
    from api.services import bars_api_roles
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    assert inv.step(now=1000.0) is False and not (data / inv.STORE_FILE).exists()
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    assert inv.step(now=1000.0) is True
    assert inv.step(now=1000.0 + inv.STEP_EVERY_S - 1) is False, "throttled"
    first = inv.stored()["2026-12-11"]
    assert first["unexplained_after_arbitration"] == 6 and first["updated_at"] == 1000.0
    # the next session: pack reconcile and one-writer move on; the 12-11 row keeps what it last saw
    nxt = json.loads(json.dumps(PACK))
    nxt["stats"].update(asof="2026-12-12", flagged=3, unarbitrated=0)
    nxt["stats"]["arbitration"].update(vendor_worker=2, vendor_published=1, vendor_basis=0)
    _put(data, "pack_reconcile_publish.json", nxt)
    ow1 = {"stats": dict(OW_DRY["stats"], mode="1", asof="2026-12-12", after={"differs": 0, "missing": 0},
                         refused={}, symbols_written=4)}
    _put(data, "one_writer_install_1.json", ow1)
    assert inv.step(now=5000.0) is True
    st = inv.stored()
    assert st["2026-12-11"]["unexplained_after_arbitration"] == 6 and st["2026-12-11"]["one_writer"]["dry"]["differs"] == 7
    assert st["2026-12-12"]["unexplained_after_arbitration"] == 0 and st["2026-12-12"]["at_target"] is True
    assert st["2026-12-12"]["one_writer"]["1"]["after"]["differs"] == 0
    r = inv.read(sessions=2)
    assert r["enabled"] is True and [x["session"] for x in r["sessions"]] == ["2026-12-12", "2026-12-11"]


def test_I3_pack_reconcile_stamps_the_manifest_asof_into_its_stats():
    from api.services import pack_reconcile
    src = inspect.getsource(pack_reconcile.run)
    assert '"asof": main.get("asof")' in src


def test_I4_the_settle_loop_calls_the_step_and_bars_api_serves_the_read():
    from api import bars_api_main
    from api.services import bars_live_store
    loop = inspect.getsource(bars_live_store)
    i_inst, i_inv = loop.index("_one_writer.install_step()"), loop.index("_invariant.step()")
    assert i_inst < i_inv
    src = inspect.getsource(bars_api_main._build_app)
    at = src.index('"/internal/data-invariant"')
    assert "Depends(require_bars_service)" in src[at:at + 300]


# -- web's admin read ------------------------------------------------------------------------------------------------

SECRET = "s3cret-not-for-the-page"
BARS = "https://bars-origin.example"
ADMIN = {"id": 1, "role": "admin", "email": "admin@test"}
MEMBER = {"id": 2, "role": "user", "email": "member@test"}


@pytest.fixture
def web(tmp_path, monkeypatch):
    from api.routers import admin_chart_daily as acd
    from api.routers import admin_stream_health as ash
    from api.services import chart_field_digest as fd
    monkeypatch.setenv("PUSH_SECRET", SECRET)
    monkeypatch.setenv("BARS_ORIGIN_URL", BARS + "/")
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(tmp_path / "perf.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(fd.FLAG, raising=False)
    monkeypatch.setattr(ash, "TIMEOUT_S", 0.3)
    seen, behave = [], {"bars": "ok"}
    body = {"enabled": False, "target_unexplained": 0, "sessions": [], "token_hint": SECRET,
            "current": [{"session": "2026-12-11", "unexplained_after_arbitration": 6}], "legend": {}}

    async def handler(req: httpx.Request):
        seen.append((str(req.url), req.headers.get("authorization")))
        if behave["bars"] == "raise":
            raise httpx.ConnectError("refused")
        return httpx.Response(200, json=body)

    monkeypatch.setattr(ash, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    from api.middleware.auth_middleware import get_current_user

    def client(user):
        app = FastAPI()
        app.include_router(acd.router)
        app.dependency_overrides[get_current_user] = lambda: user
        return TestClient(app)
    return client, seen, behave


def test_I5_admin_only_both_sides_and_one_failing_never_fails_the_other(web):
    client, seen, behave = web
    assert client(MEMBER).get("/api/admin/charts/daily").status_code == 403
    assert seen == [], "a refused caller reached bars-api"
    r = client(ADMIN).get("/api/admin/charts/daily?days=3")
    assert r.status_code == 200
    j = r.json()
    assert j["data_invariant"]["ok"] is True
    assert j["data_invariant"]["current"][0]["unexplained_after_arbitration"] == 6
    assert seen == [(BARS + "/internal/data-invariant?sessions=3", f"Bearer {SECRET}")]
    assert j["field_digest"]["ok"] is True and j["field_digest"]["enabled"] is False and "today" in j["field_digest"]
    assert SECRET not in r.text and BARS not in r.text
    behave["bars"] = "raise"
    j = client(ADMIN).get("/api/admin/charts/daily").json()
    assert j["data_invariant"] == {"ok": False, "error": "ConnectError", "ms": j["data_invariant"]["ms"]}
    assert j["field_digest"]["ok"] is True


def test_I5b_the_route_is_mounted_on_web():
    from pathlib import Path
    src = (Path(__file__).resolve().parents[1] / "api" / "main.py").read_text(encoding="utf-8")
    assert "app.include_router(admin_chart_daily_router.router)" in src


def test_I1_an_absent_bar_the_vendor_answered_is_resolved_and_another_basis_is_named():
    """(pack_reconcile, PACK_RECONCILE_ABSENT) a bar the pack holds and bars-api lacks: the vendor has it (bars-api gains
    it) or lacks it (the worker drops it) resolves it; `absent_basis` is a named cause; the rest stays unexplained."""
    st = json.loads(json.dumps(PACK["stats"]))
    st["flagged"] += 10
    st["arbitration"].update(absent_vendor_has=4, absent_vendor_lacks=3, absent_basis=1)
    pr = inv.pack_reconcile_row(st)
    assert pr["resolved"] == 32 + 7 and pr["unexplained"] == 6 + 2
