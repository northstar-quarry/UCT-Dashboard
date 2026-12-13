"""D3 -- the nightly agreement job (``tools/data_agreement_nightly.py``): its comparison can fail, its sample rotates, it
writes only its own report (outside the repo) and refuses to run on a Railway pod."""
from __future__ import annotations

import datetime as dt
import io
import json
import shutil
from pathlib import Path

import pytest

from tools import data_agreement_nightly as dan

DAY = dt.date(2026, 12, 12)


def _bars(n=20, tf="15", start=1_765_000_000):
    step = 900 if tf != "D" else 86_400
    return [{"t": start + i * step, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(n)]


def test_the_capture_index_holds_us_listings_only():
    idx = dan.capture_index()
    assert ("RDDT", "15") in idx and ("SPY", "D") in idx
    assert all(dan.TICKER.match(t) for t, _ in idx)
    assert not any(t in ("BTCUSD", "EURUSD") for t, _ in idx)


def test_the_sample_rotates_deterministically_and_visits_every_pair():
    keys = [(f"T{i}", "D") for i in range(70)]
    a, b = dan.rotating_sample(keys, DAY, 30), dan.rotating_sample(keys, DAY + dt.timedelta(days=1), 30)
    assert a == dan.rotating_sample(keys, DAY, 30) and a != b and len(set(a)) == 30
    seen = set()
    for i in range(7):
        seen |= set(dan.rotating_sample(keys, DAY + dt.timedelta(days=i), 30))
    assert seen == set(keys)
    assert dan.rotating_sample([], DAY) == [] and len(dan.rotating_sample(keys[:5], DAY, 30)) == 5


def test_identical_bars_agree_fully():
    src = _bars()
    r = dan.compare(src, src, "15")
    assert r["compared"] == 20 and r["coverage"] == r["price"] == r["everyBar"] == 100.0 and r["lastCloseEqual"]
    assert r["volumeRatioMedian"] == 1.0


def test_the_comparison_can_fail_on_price_volume_coverage_and_last_close():
    src = _bars()
    ours = [dict(b) for b in src]
    ours[3]["h"] += 0.01                                   # a price difference at the store's grain
    ours[5]["v"] *= 1.4                                     # odd-lot volume
    ours[-1]["c"] += 0.5                                    # the last close
    del ours[8]                                             # a missing bar
    r = dan.compare(ours, src, "15")
    assert r["price"] < 100 and r["everyBar"] < r["price"] and r["coverage"] < 100 and not r["lastCloseEqual"]
    assert r["onlySource"] == 1
    assert dan.compare([dict(b, c=b["c"] + 0.00001) for b in src], src, "15")["price"] == 100.0   # past the 4th decimal


def test_the_forming_bar_and_bars_outside_both_spans_are_not_compared():
    src = _bars(20)
    assert dan.compare(src[:-1], src, "15", source_forming=True)["coverage"] == 100.0
    assert dan.compare(src[5:], src, "15")["coverage"] == 100.0         # history the store does not reach says nothing
    assert dan.compare([], src, "15")["status"] == "no-overlap"
    assert dan.compare(_bars(5, start=1), _bars(5, start=10 ** 9), "15")["status"] == "no-overlap"


def test_a_daily_slot_is_the_new_york_session_date_whatever_the_stamp():
    assert dan.bar_key(1794580200, "D") == dan.bar_key(20261113, "D") == "20261113"     # 09:30 ET open, YYYYMMDD
    assert dan.bar_key(1794580200000, "D") == "20261113"
    assert dan.bar_key(1794580200000, "15") == 1794580200


def _captures(tmp_path):
    idx = dan.capture_index()
    return {k: idx[k] for k in (("RDDT", "15"), ("SPY", "D"))}


def test_a_run_pools_each_source_and_says_approximate_below_its_bar():
    caps = {("RDDT", "15"): dan.capture_index()[("RDDT", "15")], ("SPY", "D"): dan.capture_index()[("SPY", "D")]}

    def ours(ticker, tf, n):
        bars, _ = dan.capture_bars(caps[(ticker, tf)])
        if tf == "15":                                     # every other intraday bar's volume differs (odd lots)
            bars = [dict(b, v=(b["v"] or 0) * 1.4) if i % 2 else b for i, b in enumerate(bars)]
        return bars
    rep = dan.run(ours, DAY, 30, caps)
    assert rep["sample"] == 2 and {p["source"] for p in rep["pairs"]} == {"bars.daily", "bars.intraday"}
    assert rep["sources"]["bars.daily"]["status"] == "meets-bar" and rep["sources"]["bars.daily"]["agreement"] >= 99.0
    assert rep["sources"]["bars.intraday"]["status"] == "approximate"
    assert rep["sources"]["bars.intraday"]["price"] == 100.0


def test_one_pairs_failure_is_that_pairs_row():
    caps = {("SPY", "D"): dan.capture_index()[("SPY", "D")]}

    def boom(*_):
        raise TimeoutError("x")
    rep = dan.run(boom, DAY, 30, caps)
    assert rep["pairs"][0]["status"] == "error" and rep["sources"]["bars.daily"]["status"] == "unmeasured"


def test_the_report_is_written_outside_the_repo_only_and_holds_no_bar_values(tmp_path):
    rep = {"date": "2026-12-12", "sources": {}, "pairs": [{"ticker": "SPY", "tf": "D", "everyBar": 100.0}]}
    with pytest.raises(dan.Refused):
        dan.write_report(rep, dan.ROOT / "tests")
    p = dan.write_report(rep, tmp_path / "out")
    assert p.exists() and (tmp_path / "out" / "latest.json").exists()
    caps = {("SPY", "D"): dan.capture_index()[("SPY", "D")]}
    real = dan.run(lambda t, tf, n: dan.capture_bars(caps[(t, tf)])[0], DAY, 30, caps)
    for row in real["pairs"]:
        assert not {"o", "h", "l", "c", "v", "t", "bars", "rows"} & set(row)


def test_it_refuses_on_a_railway_pod(monkeypatch, tmp_path):
    monkeypatch.setenv("RAILWAY_ENVIRONMENT", "production")
    assert dan.main(["--ours-dir", str(tmp_path), "--out-dir", str(tmp_path / "o")]) == 2
    assert not (tmp_path / "o").exists()


def test_the_url_reader_is_one_get_with_the_trusted_bearer(monkeypatch):
    monkeypatch.setenv("PUSH_SECRET", "s3cret")
    seen = []

    class R(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def opener(req, timeout):
        seen.append(req)
        return R(json.dumps({"bars": [{"t": 1, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]}).encode())
    bars = dan.ours_from_url("https://example.test/", opener)("BRK.B", "D", 10)
    assert len(bars) == 1 and seen[0].get_method() == "GET"
    assert seen[0].full_url == "https://example.test/api/bars/BRK-B?tf=D&bars=10"
    assert seen[0].get_header("Authorization") == "Bearer s3cret"


def test_update_registry_writes_only_the_measured_sources_of_the_file_named(tmp_path):
    reg = tmp_path / "dataRegistry.json"
    shutil.copy(dan.REGISTRY, reg)
    before = dan.REGISTRY.read_text(encoding="utf-8")
    rep = {"date": "2026-12-13", "against": "X", "sources": {"bars.intraday": {"pairs": 4, "agreement": 91.25},
                                                               "bars.daily": {"pairs": 0, "agreement": None}}}
    assert dan.update_registry(rep, reg) == ["bars.intraday"]
    doc = json.loads(reg.read_text(encoding="utf-8"))
    v = next(s for s in doc["sources"] if s["id"] == "bars.intraday")["verification"]
    assert v["agreement"] == 91.25 and v["date"] == "2026-12-13" and v["bar"] == 99.0
    assert dan.REGISTRY.read_text(encoding="utf-8") == before
