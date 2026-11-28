"""bars-api boot warm-up: `/api/health` (Railway's deploy healthcheck) is ready only after the hot set is read once,
the warm-up is bounded far inside the healthcheck window, and it always ends ready (api/services/bars_boot_warm.py)."""
import json
import threading

import pytest

from api import bars_api_main as bam
from api.services import bars_boot_warm as bw


@pytest.fixture(autouse=True)
def _fresh(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(bw, "WARM_ENABLED", True)
    bw._reset_for_tests(enabled=True)
    yield
    bw._reset_for_tests(enabled=False)


def _health_fn():
    app = bam._build_app()
    return next(r.endpoint for r in app.routes if getattr(r, "path", None) == "/api/health")


@pytest.fixture
def reads(monkeypatch):
    from api.services import bars_sqlite
    from api.routers import bars as bars_router
    got = {"bars": [], "meta": [], "serve": []}
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda t, tf, n: got["bars"].append((t, tf, n)) or [(1,)] * 3)
    monkeypatch.setattr(bars_sqlite, "series_meta", lambda t, tf: got["meta"].append((t, tf)) or {})
    monkeypatch.setattr(bars_router, "serve_bars", lambda t, tf, n, warm=0: got["serve"].append((t, tf, warm)))
    return got


def test_health_answers_503_while_warming_and_200_once_warm(reads):
    health = _health_fn()
    cold = health()
    assert getattr(cold, "status_code", 200) == 503, "ready before the warm-up: the first request meets a cold cache"
    assert json.loads(cold.body)["warm"]["done"] is False
    bw.run(None)
    warm = health()
    assert isinstance(warm, dict) and warm["alive"] is True and warm["warm"]["done"] is True


def test_liveness_is_never_gated():
    internal = next(r.endpoint for r in bam._build_app().routes if getattr(r, "path", None) == "/internal/health")
    assert internal()["alive"] is True


def test_the_warm_up_reads_the_recorded_hot_set_on_every_first_paint_tf(reads):
    assert bw.persist_hotset(["zzz", "SPY", "abc"])
    st = bw.run(None)
    assert st["done"] and st["source"] == "hotset"
    assert [t for t, _, _ in reads["bars"][:len(bw.WARM_TFS)]] == ["ZZZ"] * len(bw.WARM_TFS)
    assert {(tf, n) for _, tf, n in reads["bars"]} == set(bw.WARM_TFS)
    assert {"ZZZ", "ABC", "SPY", "QQQ"} <= {t for t, _, _ in reads["bars"]}    # recorded first, then the liquid list
    assert len(reads["meta"]) == len(reads["bars"]) and st["rows"] == 3 * len(reads["bars"])
    assert reads["serve"] and all(w == 1 for _, _, w in reads["serve"]), "warm serves must be warm=1 (background)"


def test_no_recorded_hot_set_warms_the_liquid_list(reads, tmp_path):
    (tmp_path / ".bars-hotset.json").write_text("{not json")
    tickers, src = bw.hot_tickers(5)
    assert src == "default" and tickers == list(bw.DEFAULT_HOT[:5])


def test_a_failing_store_still_ends_ready(monkeypatch, reads):
    from api.services import bars_sqlite

    def boom(*a, **k):
        raise RuntimeError("no such table")
    monkeypatch.setattr(bars_sqlite, "get_bars", boom)
    st = bw.run(None)
    assert st["done"] is True and st["pairs"] == 0


def test_a_long_install_does_not_hold_ready(monkeypatch, reads):
    monkeypatch.setattr(bw, "WARM_WAIT_INSTALL_S", 0.05)
    release = threading.Event()
    install = threading.Thread(target=release.wait, daemon=True)
    install.start()
    try:
        st = bw.run(install)
    finally:
        release.set()
    assert st["done"] is True and "install still running" in st["skipped"] and reads["bars"] == []


def test_the_read_budget_stops_the_pass(monkeypatch, reads):
    now = [0.0]

    def clock():
        now[0] += 1.0
        return now[0]
    monkeypatch.setattr(bw, "WARM_BUDGET_S", 5.0)
    st = bw.run(None, clock=clock)
    assert st["done"] is True and "budget" in st["skipped"] and st["tickers"] < len(bw.DEFAULT_HOT)


def test_the_worst_case_warm_up_fits_far_inside_the_healthcheck_window():
    import pathlib
    cfg = json.loads((pathlib.Path(__file__).resolve().parents[1] / "railway.json").read_text())
    window = cfg["deploy"]["healthcheckTimeout"]
    worst = bw.WARM_WAIT_INSTALL_S + bw.WARM_BUDGET_S + 10      # install wait + reads + serve slack
    assert worst <= window / 4, (worst, window)


def test_disabled_is_ready_at_once(monkeypatch):
    bw._reset_for_tests(enabled=False)
    assert bw.ready()
