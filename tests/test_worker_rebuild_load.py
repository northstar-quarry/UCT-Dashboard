"""Every process that answers D/W/M history loads the rebuilt history (bars_rebuild), and one that has not loaded it
never marks a sealed answer cacheable.

2026-12-01, production: the worker (web's /api/bars-history origin, and the daily pack's builder) never started the
rebuild's sync, so it served the STORED rows of rebuilt tickers (DHR 2023-01-05 = 37.1524 there, 226.236 on bars-api)
as `immutable` for a year at the edge. Every price here is synthetic.
"""
import ast
import gzip
import inspect
import json
from contextlib import contextmanager
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import bars as bars_router
from api.services import bars_fetch
from api.services import bars_rebuild as R
from tests.authclients import sign_in_bars_caller


@pytest.fixture(autouse=True)
def _paid_bars_caller(monkeypatch):
    sign_in_bars_caller(monkeypatch)


@pytest.fixture
def rebuild_on(tmp_path, monkeypatch):
    """The rebuild switched ON (production's default), nothing loaded, a volume of its own."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(R.ENV_SERVE, raising=False)
    saved = dict(R._state)
    R._state.update(version=0, end=None, symbols=frozenset(), retired=frozenset(), revs={}, loaded=False)
    R._cache.clear()
    yield tmp_path
    R._state.clear()
    R._state.update(saved)
    R._cache.clear()


def _load(tmp_path, symbols, with_series=()):
    for s in with_series:
        p = tmp_path / "bars_rebuild" / "v1" / f"{s}.json.gz"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(gzip.compress(json.dumps({"bars": [["2020-01-02", 1, 2, 0.5, 1.5, 10]]}).encode()))
    R._set_manifest({"version": 1, "end": "2020-01-02", "symbols": list(symbols)})


# ── 1. the worker loads it, like the other two serving processes ─────────────
def _calls_rebuild_sync(fn) -> bool:
    tree = ast.parse(inspect.getsource(fn))
    imports = any(isinstance(n, ast.ImportFrom) and n.module == "api.services"
                  and any(a.name == "bars_rebuild" for a in n.names) for n in ast.walk(tree))
    calls = any(isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                and n.func.attr == "start_background_sync"
                and isinstance(n.func.value, ast.Name) and "rebuild" in n.func.value.id for n in ast.walk(tree))
    return imports and calls


def test_worker_main_starts_the_rebuild_sync():
    from api import worker_main
    assert _calls_rebuild_sync(worker_main.main), \
        "worker_main.main must start bars_rebuild's sync: it answers /api/bars-history and builds the daily pack"


def test_the_control_a_function_without_it_reads_false():
    from api import worker_main
    assert not _calls_rebuild_sync(worker_main._start_memwatch)


# ── 2. vouches ──────────────────────────────────────────────────────────────
def test_switched_on_and_not_loaded_vouches_for_nothing(rebuild_on):
    assert R.vouches("AAPL") is False


def test_switched_off_vouches(rebuild_on, monkeypatch):
    monkeypatch.setenv(R.ENV_SERVE, "0")
    assert R.vouches("AAPL") is True


def test_loaded_vouches_for_an_unlisted_ticker(rebuild_on):
    _load(rebuild_on, ["DHR"], with_series=["DHR"])
    assert R.vouches("AAPL") is True


def test_loaded_vouches_for_a_listed_ticker_whose_series_is_here(rebuild_on):
    _load(rebuild_on, ["DHR"], with_series=["DHR"])
    assert R.vouches("DHR") is True


def test_loaded_but_the_listed_series_missing_does_not_vouch(rebuild_on):
    _load(rebuild_on, ["DHR"])
    assert R.vouches("DHR") is False


# ── 3. the history answer ───────────────────────────────────────────────────
def _client():
    app = FastAPI()
    app.include_router(bars_router.router)
    return TestClient(app)


@contextmanager
def _stored(bars):
    with patch.object(bars_fetch._sqlite, "get_bars", return_value=[("row",)]), \
         patch("api.routers.bars._fmt_sqlite_bars", return_value=list(bars)), \
         patch("api.routers.bars._history_known_complete", return_value=True):
        yield


_BARS = [{"t": "2020-01-02", "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10},
         {"t": "2020-01-03", "o": 1, "h": 2, "l": 0.5, "c": 1.6, "v": 10}]


def test_an_unvouched_sealed_answer_is_served_and_never_cached(rebuild_on):
    with _stored(_BARS):
        r = _client().get("/api/bars-history/DHR?tf=D&d=2020-01-03")
    assert r.status_code == 200 and r.json()["count"] == 2           # the chart still draws
    assert r.headers.get("Cache-Control") == "no-store"
    assert r.headers.get("X-Bars-History") == "unvouched"


def test_a_vouched_sealed_answer_is_still_immutable(rebuild_on):
    _load(rebuild_on, ["DHR"], with_series=["DHR"])
    with _stored(_BARS):
        r = _client().get("/api/bars-history/AAPL?tf=D&d=2020-01-03")
    assert "immutable" in r.headers.get("Cache-Control", "")
    assert r.headers.get("X-Bars-History") is None
