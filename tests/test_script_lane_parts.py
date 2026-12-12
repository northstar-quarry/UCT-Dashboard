"""⭐⭐ (2026-12-12) A script's ready-made parts (``bar.day``, support and resistance, ``bar.size``, ``bar.pct``) read the same
number on the server as on the chart, and the one the definition gives (``tests/_js_parts_oracle.py``, by brute force); the
chart's sandbox reproduces the same file (``jsLaneParts.test.js``)."""
from __future__ import annotations

import json

import pytest

from api.services import script_server_lane as ssl
from tests import _js_parts_oracle as oracle

FX = json.loads(oracle.FIXTURE_PATH.read_text(encoding="utf-8"))


def _close(got, want):
    return len(got) == len(want) and all((a is None) == (b is None) and (a is None or abs(a - b) < 1e-9) for a, b in zip(got, want))


def test_the_fixture_is_the_oracles():
    assert FX == json.loads(json.dumps(oracle.build_fixture()))


def test_the_fixture_can_tell_the_rules_apart():
    """CONTROLS: pre-market goes lower than the session, a half day has bars after 13:00, a level is broken."""
    c = FX["cases"]["30 minutes, extended hours, a half day"]["columns"]
    bars = FX["cases"]["30 minutes, extended hours, a half day"]["chart_bars"]
    assert any(b["l"] < c["dL"][i] for i, b in enumerate(bars) if c["dL"][i] is not None and c["today"][i] == 0)
    assert len({v for v in c["s3"] if v is not None}) > 2 and None in c["long"] and any(c["short"])


@pytest.mark.parametrize("case", sorted(FX["cases"]))
def test_the_server_reads_the_definitions_values(case):
    pytest.importorskip("quickjs")
    c = FX["cases"][case]
    r = ssl.run(FX["source"], c["store_bars"])
    for k, col in c["columns"].items():
        assert _close(r["columns"][k], col), f"{case}.{k}"


@pytest.mark.parametrize("case", sorted(FX["cases"]))
def test_an_alert_reads_the_same_columns(case):
    pytest.importorskip("quickjs")
    from api.services import alert_user_series as aus
    c = FX["cases"][case]
    doc = {"schemaVersion": 1, "id": "u_jsparts001", "version": 1,
           "compute": {"kind": "script", "fn": "script:u_jsparts001", "rev": 1, "source": FX["source"], "data": []},
           "meta": {"name": "parts"}, "placement": {"target": "pane"}, "inputs": [], "plots": FX["plots"]}
    for k, col in c["columns"].items():
        got = aus._make_script_value_fn("u_jsparts001", k, doc).column(c["store_bars"], {}, c["tf"])
        assert _close(got, col), f"{case}.{k}"
