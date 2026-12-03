"""⛔⛔ (2026-11-30) A SCRIPT'S TIME IS THE CHART'S ON THE SERVER: ``bar.time``, ``bar.session`` and the calendar of
``bar.time`` on the bar store's bars equal the chart's on the same bars.

The bar store keys a date bar by its ``YYYYMMDD`` integer; ``script_server_lane._ms`` read 20260226 as unix SECONDS, so
every alert on a JavaScript indicator that read the bar's date saw August 1970. The shared fixture
(``tests/fixtures/js_time_parity.json``) holds the same bars in the chart's form and the store's, and columns derived by
Python's zoneinfo (``tests/_js_time_oracle.py``), never by either lane; the chart's sandbox reproduces the same file
(``jsLaneTimeParity.test.js``).
"""
from __future__ import annotations

import json

import pytest

from api.services import script_server_lane as ssl
from tests import _js_time_oracle as oracle

FX = json.loads(oracle.FIXTURE_PATH.read_text(encoding="utf-8"))


@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


def _doc():
    return {"schemaVersion": 1, "id": "u_jstimepar01", "version": 1,
            "compute": {"kind": "script", "fn": "script:u_jstimepar01", "rev": 1, "source": FX["source"], "data": []},
            "meta": {"name": "time parity"}, "placement": {"target": "pane"}, "inputs": [], "plots": FX["plots"]}


def test_the_fixture_is_the_oracles():
    assert FX == json.loads(json.dumps(oracle.build_fixture()))


def test_a_store_date_key_is_utc_midnight_of_its_date_never_1970():
    assert ssl._ms(20260226) == 1772064000000.0                          # 2026-02-26T00:00:00Z
    assert ssl._ms(20260226) == ssl._ms("2026-02-26")                  # the chart's ISO date, the same instant
    assert ssl._ms(1772116200) == 1772116200000.0                       # unix seconds stay an instant
    assert ssl._ms(1772116200000) == 1772116200000.0
    assert ssl._ms(True) is None and ssl._ms(20261341) is None


@pytest.mark.parametrize("case", sorted(FX["cases"]))
def test_the_server_lane_reproduces_the_charts_time_on_the_stores_bars(qjs, case):
    c = FX["cases"][case]
    r = ssl.run(FX["source"], c["store_bars"])
    for k, col in c["columns"].items():
        assert r["columns"][k] == col, f"{case}.{k}"


@pytest.mark.parametrize("case", sorted(FX["cases"]))
def test_the_alert_lane_reads_the_same_columns(qjs, case):
    """``alert_user_series._make_script_value_fn``: what an armed alert reads, at the alert's own timeframe."""
    from api.services import alert_user_series as aus
    c = FX["cases"][case]
    for k, col in c["columns"].items():
        fn = aus._make_script_value_fn("u_jstimepar01", k, _doc())
        assert fn.column(c["store_bars"], {}, c["tf"]) == col, f"{case}.{k}"
