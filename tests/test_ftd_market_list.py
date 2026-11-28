"""The Terminal's bare `FTD` (2026-11-27): the biggest fails-to-deliver of the newest ingested period,
`ftd_dataset.market_list` and `GET /api/research/ftd-market`. No network: every file is an invented
cnsfails text in the SEC's own pipe-delimited shape, written through `ingest_file` with a stand-in transport."""
from __future__ import annotations

import inspect
import io
import threading
import zipfile

import pytest

from api.services import ftd_dataset as ftd

HEAD = "SETTLEMENT DATE|CUSIP|SYMBOL|QUANTITY (FAILS)|DESCRIPTION|PRICE"


def _zip(lines):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("x.txt", "\n".join([HEAD, *lines, f"Trailer record count {len(lines)}"]) + "\n")
    return buf.getvalue()


def _reset():
    _join()
    with ftd._market_lock:
        ftd._market_held.clear()
        ftd._market_inflight = None
        ftd._market_failed = None


def _join():
    t = ftd._market_thread
    if t is not None:
        t.join(10)


def _ask(rank="shares"):
    """What a member sees once the panel has asked again: the first ask after an ingest starts the ONE
    background build and answers `computing` (or the last list, `refreshing`); the build is joined and the list asked for again."""
    out = ftd.market_list(rank)
    if out["state"] == "computing" or out.get("refreshing"):
        _join()
        out = ftd.market_list(rank)
    return out


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("FTD_DB_PATH", str(tmp_path / "ftd.db"))
    _reset()
    yield tmp_path
    _reset()


OLD = ["20260815|000000AA1|ZOLD|9999999|OLD PERIOD CO|10.00"]
NEW = [
    "20260901|000000BB1|ZBIG|500000|BIG FAILS INC|2.00",
    "20260902|000000BB1|ZBIG|800000|BIG FAILS INC|2.50",
    "20260914|000000BB1|ZBIG|100000|BIG FAILS INC|3.00",
    "20260902|000000CC1|ZVAL|50000|VALUE CORP|100.00",
    "20260914|000000DD1|ZNOP|300000|NO PRICE TRUST|",
    "20260914|000000EE1||12345|NO SYMBOL ROW|1.00",
]


def _ingest(files):
    for name, lines in files.items():
        ftd.ingest_file(name, get=lambda url, lines=lines: _zip(lines))


class TestTheList:
    def test_nothing_ingested_is_its_own_state(self, store):
        out = ftd.market_list("shares")
        assert out["state"] == "not_ingested" and out["rows"] == [] and "ingested" in out["reason"]

    def test_the_newest_period_only_ranked_by_one_days_balance_never_a_sum(self, store):
        _ingest({"cnsfails202608b": OLD, "cnsfails202609a": NEW})
        out = _ask("shares")
        assert out["state"] == "ok" and out["file"] == "cnsfails202609a"
        assert out["period"] == {"from": "2026-09-01", "through": "2026-09-14"}
        assert [r["symbol"] for r in out["rows"]] == ["ZBIG", "ZNOP", "ZVAL"]      # no ZOLD, no blank symbol
        big = out["rows"][0]
        assert big["peak"] == {"settle_date": "2026-09-02", "quantity": 800000, "price": 2.5, "value": 2000000.0}
        assert big["latest"]["settle_date"] == "2026-09-14" and big["latest"]["quantity"] == 100000
        assert big["days_listed"] == 3 and out["settle_dates"] == 3                 # 09-01, 09-02, 09-14
        assert big["description"] == "BIG FAILS INC"
        assert "never a sum" in out["basis"] and out["cut"] is False and out["total"] == 3

    def test_by_value_ranks_balance_times_the_files_own_price_and_says_what_has_no_price(self, store):
        _ingest({"cnsfails202609a": NEW})
        out = _ask("value")
        assert [(r["symbol"], r["peak_value"]["value"]) for r in out["rows"]] == [("ZVAL", 5000000.0), ("ZBIG", 2000000.0)]
        assert out["no_price"] == 1 and out["total"] == 2
        nop = next(r for r in _ask("shares")["rows"] if r["symbol"] == "ZNOP")
        assert nop["peak"]["price"] is None and nop["peak"]["value"] is None and nop["peak_value"] is None

    def test_the_list_is_capped_from_the_small_end_and_says_so(self, store, monkeypatch):
        monkeypatch.setattr(ftd, "MARKET_CAP", 2)
        _ingest({"cnsfails202609a": NEW})
        out = _ask("shares")
        assert [r["symbol"] for r in out["rows"]] == ["ZBIG", "ZNOP"] and out["cut"] is True and out["total"] == 3

    def test_worked_out_once_per_file_and_again_after_a_new_ingest(self, store, monkeypatch):
        _ingest({"cnsfails202609a": NEW})
        _ask("shares")
        calls = []
        real = ftd._market_build
        monkeypatch.setattr(ftd, "_market_build", lambda *a: calls.append(a[1]) or real(*a))
        ftd.market_list("shares")
        ftd.market_list("value")
        assert calls == []                                                     # held: no second build
        _ingest({"cnsfails202609b": ["20260916|000000FF1|ZNEW|42|NEW HALF INC|1.00"]})
        assert [r["symbol"] for r in _ask("shares")["rows"]] == ["ZNEW"]
        assert calls == ["cnsfails202609b"]

    def test_a_bad_rank_is_refused(self, store):
        with pytest.raises(ValueError):
            ftd.market_list("sum")


class TestTheRoute:
    @pytest.fixture
    def client(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from api.routers import research_depth as route
        app = FastAPI()
        app.include_router(route.router)
        app.dependency_overrides[route.require_paid] = lambda: {"id": "u1"}
        return route, TestClient(app)

    def test_dark_is_a_404_armed_serves_and_a_bad_rank_is_a_422(self, client, store, monkeypatch):
        route, c = client
        monkeypatch.delenv("FTD_DATASET_ENABLED", raising=False)
        assert c.get("/api/research/ftd-market").status_code == 404
        monkeypatch.setenv("FTD_DATASET_ENABLED", "1")
        _ingest({"cnsfails202609a": NEW})
        first = c.get("/api/research/ftd-market?rank=value").json()
        assert first["state"] == "computing" and first["rows"] == []           # never built on the request
        assert first["period"] == {"from": "2026-09-01", "through": "2026-09-14"}
        _join()
        body = c.get("/api/research/ftd-market?rank=value").json()
        assert body["state"] == "ok" and body["rank"] == "value" and body["rows"][0]["symbol"] == "ZVAL"
        assert c.get("/api/research/ftd-market?rank=sum").status_code == 422
        assert c.get("/api/research/ftd/ZBIG").json()["state"] == "ok"          # the per-stock route is unchanged
        assert not inspect.iscoroutinefunction(route.ftd_market_route)


class TestOffTheRequest:
    """Polish pass 2 (2026-11-28): the list is built on ONE background thread, never on the request, and
    warmed after boot (api/main.py `terminal-warms`)."""

    def test_a_request_never_scans_the_fails_and_two_requests_start_one_build(self, store, monkeypatch):
        _ingest({"cnsfails202609a": NEW})
        gate, calls = threading.Event(), []
        real = ftd._market_build

        def slow(*a):
            calls.append(a[1])
            gate.wait(10)
            return real(*a)

        monkeypatch.setattr(ftd, "_market_build", slow)
        one, two = ftd.market_list("shares"), ftd.market_list("value")
        assert one["state"] == two["state"] == "computing" and one["rows"] == []
        assert "ask again" in one["reason"] and one["file"] == "cnsfails202609a"
        gate.set()
        _join()
        assert calls == ["cnsfails202609a"]
        assert ftd.market_list("shares")["state"] == "ok" and calls == ["cnsfails202609a"]

    def test_the_last_list_is_served_marked_refreshing_while_a_new_file_builds(self, store, monkeypatch):
        _ingest({"cnsfails202609a": NEW})
        assert _ask()["file"] == "cnsfails202609a"
        _ingest({"cnsfails202609b": ["20260916|000000FF1|ZNEW|42|NEW HALF INC|1.00"]})
        gate = threading.Event()
        real = ftd._market_build
        monkeypatch.setattr(ftd, "_market_build", lambda *a: gate.wait(10) and real(*a))
        out = ftd.market_list("shares")
        assert out["state"] == "ok" and out["file"] == "cnsfails202609a" and out["refreshing"] is True
        assert out["period"] == {"from": "2026-09-01", "through": "2026-09-14"}     # the period of the list shown
        gate.set()
        _join()
        out = ftd.market_list("shares")
        assert out["file"] == "cnsfails202609b" and out["refreshing"] is False

    def test_a_failed_build_is_said_then_tried_again_after_the_hold(self, store, monkeypatch):
        _ingest({"cnsfails202609a": NEW})
        real = ftd._market_build
        monkeypatch.setattr(ftd, "_market_build", lambda *a: (_ for _ in ()).throw(RuntimeError("disk")))
        assert ftd.market_list("shares")["state"] == "computing"
        _join()
        out = ftd.market_list("shares")
        assert out["state"] == "unavailable" and out["error"] == "RuntimeError" and out["rows"] == []
        assert ftd._market_inflight is None                                    # no new build inside the hold
        monkeypatch.setattr(ftd, "_market_build", real)
        monkeypatch.setattr(ftd, "MARKET_ERROR_HOLD_S", 0.0)
        assert _ask("shares")["state"] == "ok"

    def test_the_boot_warm_builds_once_and_is_a_no_op_when_off_empty_or_held(self, store, monkeypatch):
        monkeypatch.delenv("FTD_DATASET_ENABLED", raising=False)
        assert ftd.warm() == "off"
        monkeypatch.setenv("FTD_DATASET_ENABLED", "1")
        assert ftd.warm() == "nothing ingested"
        _ingest({"cnsfails202609a": NEW})
        assert ftd.warm() == "started"
        _join()
        assert ftd.warm() == "held"
        out = ftd.market_list("shares")                                        # the first ask is an answer
        assert out["state"] == "ok" and out["rows"][0]["symbol"] == "ZBIG"

    def test_the_warm_reads_the_local_store_only(self):
        src = inspect.getsource(ftd.warm) + inspect.getsource(ftd._market_start) + inspect.getsource(ftd._market_build_bg)
        assert "_sec_get" not in src and "run_ingest" not in src and "ingest_file" not in src
