"""⭐⭐ (2026-11-30) THE SCAN UNIVERSE'S FILINGS COPY, WARMED BY THE WORKER (`pine_financial_warm`, dark).

* the warmed copy is the chart's own builder (`pine_financial.build_fields`) on ONE store read, filings fields only,
  and a sweep reads it exactly as it reads a held copy (`ast_data_supply.SweepSupply`: placed, cut at `held_through`);
* a pass reads each due symbol once, skips a fresh one, never stops on one failure, and its counts close;
* the web reader: the cache when fresh, else R2; the copy gathered later wins over the held copy; the flag off is the
  held copy alone, byte for byte as before; nothing touches the chart's copies;
* the worker starts nothing unless the flag is exactly 1.
No network: the store read, R2 and the clock are stubbed.
"""
from __future__ import annotations

import json
import pathlib

import pytest

from api.services import ast_data_supply as ads
from api.services import pine_financial, pine_financial_warm as w

ROOT = pathlib.Path(__file__).resolve().parents[1]
PARITY = json.loads((ROOT / "app/src/components/chart/engine/serverFilingsParity.json").read_text(encoding="utf-8"))
NOW = 1_764_500_000.0


def _store(sym="AAPL"):
    """A store read whose metrics are the parity fixture's held fields' own points (so the build is checkable)."""
    doc = PARITY["documents"][sym]
    metrics = {}
    for key, field in doc["fields"].items():
        metrics[field["series"]] = [[p["publicAt"], p.get("v"), p["periodEnd"], p.get("method") or "direct"]
                                    for p in field.get("points") or []]
    return {"company": {"cik": 1, "name": sym}, "metrics": metrics, "source": {"store": "fundamentals_pit"}}


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("PINE_FINANCIAL_DIR", str(tmp_path / "pine_financial"))
    monkeypatch.setattr(pine_financial, "_refusal", lambda: None)
    monkeypatch.setattr(pine_financial, "_disclosure", lambda: "UCT data")
    w._STATE.clear()
    yield
    w._STATE.clear()


def test_the_warmed_copy_is_the_charts_builder_filings_fields_only():
    doc = w.filings_copy("AAPL", NOW, read_store=lambda s: _store(s))
    assert doc["scope"] == w.SCOPE and doc["refreshedAt"] == NOW and doc["familyState"] == "ok"
    keys = w.filings_keys()
    assert set(doc["fields"]) == set(keys) and len(keys) >= 10
    assert all(not pine_financial.field_map()[k].get("store") for k in keys)
    full = pine_financial.build_fields({**_store(), "symbol": "AAPL"})
    assert {k: full[k] for k in keys} == doc["fields"]
    # the chart's held copy (the parity fixture) is reproduced point for point from the same rows
    for key, field in PARITY["documents"]["AAPL"]["fields"].items():
        assert doc["fields"][key]["state"] == "ok" and doc["fields"][key]["points"] == field["points"], key


def test_a_sweep_reads_a_warmed_copy_as_it_reads_a_held_one(monkeypatch):
    doc = w.filings_copy("AAPL", NOW, read_store=lambda s: _store(s))
    bars = [{"t": t, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for t in (20230103, 20230601, 20240104, 20250602)]
    held = ads.SweepSupply(["EV-FED-Q0"], held_doc=lambda s: {k: v for k, v in doc.items() if k != "scope"})
    warmed = ads.SweepSupply(["EV-FED-Q0"], held_doc=lambda s: doc)
    a, b = held.for_symbol("AAPL", bars), warmed.for_symbol("AAPL", bars)
    assert a[1] is None and b[1] is None, (a[1], b[1])
    col = lambda got: [r["c"] for r in list(got[0].values())[0]]
    assert col(a) == col(b) and any(v == v for v in col(b))      # the same placed figures, and some are numbers


def test_a_pass_reads_each_due_symbol_once_and_its_counts_close():
    reads, puts, slept = [], {}, []
    fresh = {"MSFT": NOW - 60}

    def read_store(sym):
        reads.append(sym)
        if sym == "BAD":
            raise OSError("r2 down")
        return _store("AAPL")

    out = w.warm_pass(["aapl", "MSFT", "BAD", "NVDA"], now=lambda: NOW, sleep=slept.append,
                      put=lambda k, d: puts.setdefault(k, d) is d, warmed_at=fresh.get, read_store=read_store,
                      spacing=0.5)
    assert reads == ["AAPL", "BAD", "NVDA"]
    assert (out["symbols"], out["due"], out["warmed"], out["failed"], out["skipped_fresh"]) == (4, 3, 2, 1, 1)
    assert sorted(puts) == sorted([w.key_for("AAPL"), w.key_for("NVDA")]) and slept == [0.5, 0.5, 0.5]
    assert w._decode(puts[w.key_for("AAPL")])["symbol"] == "AAPL" and out["bytes"] > 0


def test_a_pass_stops_when_asked_and_names_what_it_did_not_reach():
    calls = iter([False, True])
    out = w.warm_pass(["A", "B", "C"], now=lambda: NOW, sleep=lambda s: None, put=lambda k, d: True,
                      warmed_at=lambda s: None, read_store=lambda s: _store(), spacing=0,
                      stop=lambda: next(calls, True))
    assert out["stopped"] and (out["warmed"], out["not_reached"]) == (1, 2)


def test_the_web_reader_prefers_the_cache_then_r2_and_the_later_copy_wins(monkeypatch):
    doc = w.filings_copy("AAPL", NOW, read_store=lambda s: _store(s))
    gets = []
    got = w.sweep_copy("AAPL", now=lambda: NOW + 10, get=lambda k: gets.append(k) or w._encode(doc))
    assert got == doc and gets == [w.key_for("AAPL")]
    assert w.sweep_copy("AAPL", now=lambda: NOW + 20, get=lambda k: pytest.fail("the fresh cache was not read")) == doc
    assert w.sweep_copy("ZZZ", now=lambda: NOW, get=lambda k: None) is None
    older = {**doc, "scope": None, "refreshedAt": NOW - 100}
    assert w.freshest(older, doc) is doc and w.freshest({**doc, "refreshedAt": NOW + 1}, doc)["refreshedAt"] == NOW + 1
    kept = {**doc, "scope": None, "familyState": "unavailable", "staleSince": NOW - 999, "refreshedAt": NOW + 5}
    assert w.freshest(kept, doc) is doc                 # a copy kept over a failure speaks for its staleSince
    assert w.freshest(None, None) is None


def test_the_flag_off_is_the_held_copy_alone(monkeypatch):
    held = {"schema": w.SCHEMA, "refreshedAt": NOW - 999}
    monkeypatch.setattr(pine_financial, "held", lambda sym, remember=True: held)
    monkeypatch.setattr(w, "sweep_copy", lambda sym, **k: pytest.fail("the warm was read with the flag off"))
    monkeypatch.delenv(w.FLAG, raising=False)
    assert ads._held_document("aapl") is held
    newer = {"schema": w.SCHEMA, "scope": w.SCOPE, "refreshedAt": NOW}
    monkeypatch.setattr(w, "sweep_copy", lambda sym, **k: newer)
    monkeypatch.setenv(w.FLAG, "1")
    assert ads._held_document("aapl") is newer


def test_the_worker_starts_nothing_unless_the_flag_is_exactly_1(monkeypatch):
    for v in (None, "", "0", "true"):
        if v is None:
            monkeypatch.delenv(w.FLAG, raising=False)
        else:
            monkeypatch.setenv(w.FLAG, v)
        assert w.start_worker_warm() is None


def test_nothing_is_written_where_a_chart_reads(tmp_path):
    w.warm_pass(["AAPL"], now=lambda: NOW, sleep=lambda s: None, put=lambda k, d: True, warmed_at=lambda s: None,
                read_store=lambda s: _store(), spacing=0)
    w.sweep_copy("AAPL", now=lambda: NOW, get=lambda k: w._encode(w.filings_copy("AAPL", NOW, read_store=_store)))
    assert pine_financial.held("AAPL", remember=False) is None
    assert not pathlib.Path(pine_financial._dir()).exists()
