"""The edge-window shadow week's beacon (`kind: "ew"`, api/services/perf_beacon.py; app/src/data/deviceStore/ewShadow.js).

Counts of comparing the edge's seed window with the painted /api/bars answer, per (timeframe, outcome), merged per ET
day under the switch reports' own quotas. Anything but the exact shape is invalid, never stored.
"""
from __future__ import annotations

import pytest

from api.services import perf_beacon as pb


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(tmp_path / "perf.db"))
    monkeypatch.delenv(pb.KILL_SWITCH, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    return tmp_path


def _ew(counts, **over):
    r = {"page": "/charts", "client": "browser", "kind": "ew", "ew": {"v": 1, "counts": counts}}
    r.update(over)
    return r


NOW = 1795800000.0


def test_a_shadow_report_is_stored_and_summed_per_day(store):
    assert pb.record(_ew({"D:ok": 5, "5:mismatch": 1}), ip="1.2.3.4", country_header=None, now=NOW)["stored"] == 1
    assert pb.record(_ew({"D:ok": 3, "D:absent": 2}), ip="5.6.7.8", country_header=None, now=NOW + 1)["stored"] == 1
    [day] = pb.ew_summary(1, now=NOW + 2)
    assert day["counts"] == {"5:mismatch": 1, "D:absent": 2, "D:ok": 8}
    assert day["compared"] == 9 and day["differences"] == 1 and day["clean_pct"] == round(800 / 9, 2)


@pytest.mark.parametrize("bad", [
    _ew({"D:fine": 1}), _ew({"7:ok": 1}), _ew({"D:ok": 0}), _ew({"D:ok": 1.5}), _ew({"D:ok": True}),
    _ew({"D:ok": pb.MAX_EW_COUNT + 1}), _ew({}), _ew({"D:ok": 1}, client="robot"), _ew({"D:ok": 1}, page="not a page"),
    {**_ew({"D:ok": 1}), "extra": 1}, {"page": "/charts", "client": "browser", "kind": "ew", "ew": {"v": 2, "counts": {"D:ok": 1}}},
    _ew({f"{tf}:{o}": 200 for tf in pb.EW_TFS for o in pb.EW_OUTCOMES}),          # 9,600 > MAX_SWITCH_TOTAL
])
def test_anything_but_the_exact_shape_is_INVALID_and_not_stored(store, bad):
    assert pb.record(bad, ip="1.2.3.4", country_header=None, now=NOW)["invalid"] == 1
    assert pb.ew_summary(1, now=NOW) == []


def test_the_shadow_reports_share_the_switch_quota(store):
    stored = sum(pb.record(_ew({"D:ok": 1}), ip="9.9.9.9", country_header=None, now=NOW + i)["stored"]
                 for i in range(pb.SWITCH_RATE_LIMIT + 5))
    assert stored == pb.SWITCH_RATE_LIMIT


def test_the_shadow_names_never_leak_into_the_switch_counters(store):
    pb.record(_ew({"D:mismatch": 4}), ip="1.2.3.4", country_header=None, now=NOW)
    for day in pb.switch_summary(1, now=NOW)["by_day"]:
        assert not any(str(k).startswith("ew:") for k in day)


def test_the_JS_lists_match():
    """ewShadow.js holds the same timeframes and outcomes (one fact, two files, read from both)."""
    import pathlib
    import re
    src = (pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "data" / "deviceStore" / "ewShadow.js").read_text(encoding="utf-8")
    tfs = re.search(r"export const SEED_TFS = Object.freeze\(\[([^\]]*)\]\)", src).group(1)
    outs = re.search(r"export const OUTCOMES = Object.freeze\(\[([^\]]*)\]\)", src).group(1)
    assert tuple(re.findall(r"'([^']+)'", tfs)) == pb.EW_TFS
    assert tuple(re.findall(r"'([^']+)'", outs)) == pb.EW_OUTCOMES
