"""Rails for the learning loop's nightly tools (tools/door_nightly.py, tools/door_trouble_cluster.py).

Mutants these rails were seen to turn red on (2026-12-07): the sealed-file guard loosened, a smoke run used as the
baseline, an operational gate graded as a pass, the over-90 threshold moved, the cluster day filter dropped.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))

import door_nightly as dn  # noqa: E402
import door_trouble_cluster as dtc  # noqa: E402


def _teardown(tmp_path: Path) -> Path:
    m = tmp_path / "golden-set" / "matrix-2026-12-04"
    m.mkdir(parents=True)
    items = [{"id": f"A{i:04d}", "kind": "oneshot", "expected": "build", "sym": "SPY", "tf": "D",
              "turns": [{"request": f"dev ask {i}"}]} for i in range(10)]
    items.append({"id": "A9999", "kind": "multi", "expected": "build", "turns": [{"request": "multi"}]})
    (m / "set_a_dev.json").write_text(json.dumps({"items": items}), encoding="utf-8")
    poison = {"items": [{"id": "S1", "kind": "oneshot", "expected": "build", "turns": [{"request": "SEALED ASK"}]}]}
    for name in ("set_a_sealed.json", "set_a_all.json"):
        (m / name).write_text(json.dumps(poison), encoding="utf-8")
    d = tmp_path / "diag9-own-asks"
    d.mkdir()
    (d / "drive.py").write_text(
        'import sys\nSRC = "indicator(" + "\'x\')"\n'
        'ASKS = [("edit", "make it slower", {"lane": "js", "source": SRC}, {"sym": "MSFT", "tf": "5m"}),\n'
        '        ("plain", "draw the 6m high", None)]\nraise SystemExit("never run")\n', encoding="utf-8")
    (d / "drive2.py").write_text('ASKS = {"a": "box every inside bar"}\n', encoding="utf-8")
    return tmp_path


def test_the_set_is_dev_and_own_asks_only_never_sealed(tmp_path):
    items = dn.build_set(_teardown(tmp_path), per_dev_set=4)
    msgs = [i["message"] for i in items]
    assert "SEALED ASK" not in msgs and "multi" not in msgs
    assert sum(1 for i in items if i["id"].startswith("dev:")) == 4
    own = {i["id"]: i for i in items if i["id"].startswith("own:")}
    assert set(own) == {"own:diag9-own-asks/drive:edit", "own:diag9-own-asks/drive:plain",
                        "own:diag9-own-asks/drive2:a"}
    assert own["own:diag9-own-asks/drive:edit"]["script"] == {"lane": "js", "source": "indicator('x')"}
    assert own["own:diag9-own-asks/drive:edit"]["chart"] == {"sym": "MSFT", "tf": "5m"}


def test_the_set_is_fixed_by_its_seed(tmp_path):
    t = _teardown(tmp_path)
    assert dn.build_set(t) == dn.build_set(t)


@pytest.mark.parametrize("name,bad", [
    ("set_a_sealed.json", True), ("set_a_all.json", True), ("requests.json", True), ("make_set_a.py", True),
    ("HOLDOUT-do-not-read.json", True), ("sealed.json", True), ("set_a_dev.json", False), ("drive.py", False),
])
def test_forbidden_names(name, bad):
    assert dn.is_forbidden(name) is bad


def test_the_set_freezes_on_first_night(tmp_path):
    t = _teardown(tmp_path / "t")
    out = tmp_path / "out"
    first = dn.frozen_set(out, t)
    (t / "golden-set" / "matrix-2026-12-04" / "set_a_dev.json").write_text('{"items": []}', encoding="utf-8")
    assert dn.frozen_set(out, t) == first


@pytest.mark.parametrize("expected,r,passed", [
    ("build", {"ok": True, "envelope": {"ops": [{"op": "create"}]}, "reply": "x"}, True),
    ("build", {"ok": True, "script": {"source": "x"}, "reply": "x"}, True),
    ("build", {"ok": True, "envelope": {"ops": []}, "reply": "x"}, False),
    ("refuse", {"ok": False, "gate": "concept:ungrounded", "reason": "UCT has no such data"}, True),
    ("refuse", {"ok": False, "gate": "concept:ungrounded", "reason": ""}, False),
    ("refuse", {"ok": False, "gate": "model:transport", "reason": "try again"}, False),
    ("question", {"ok": False, "gate": "rate:busy", "reason": "busy"}, False),
])
def test_grade(expected, r, passed):
    assert dn.grade({"expected": expected}, r)["passed"] is passed


def test_run_is_sequential_and_survives_a_driver_error():
    t = iter([0.0, 10.0, 10.0, 105.0])
    calls = []

    def send(it):
        calls.append(it["id"])
        if it["id"] == "b":
            raise TimeoutError()
        return {"ok": True, "envelope": {"ops": [1]}}
    rows = dn.run([{"id": "a"}, {"id": "b"}], send, clock=lambda: next(t), log=lambda s: None)
    assert calls == ["a", "b"] and [r["passed"] for r in rows] == [True, False]
    assert rows[1]["why"] == "operational driver:TimeoutError" and rows[1]["s"] == 95.0


def test_summary_counts_and_new_failures():
    rows = [{"id": "a", "s": 10.0, "passed": True}, {"id": "b", "s": 90.0, "passed": False},
            {"id": "c", "s": 90.1, "passed": False}, {"id": "d", "s": 30.0, "passed": True}]
    prev = {"stamp": "2026-12-06", "rows": [{"id": "b", "passed": True}, {"id": "c", "passed": False}]}
    s = dn.summarize(rows, prev)
    assert (s["items"], s["passed"], s["pass_rate"], s["over_90"]) == (4, 2, 0.5, 1)
    assert s["new_failures"] == ["b"] and s["failed"] == ["b", "c"] and s["previous"] == "2026-12-06"
    assert (s["p50_s"], s["p95_s"]) == (30.0, 90.1)
    text = dn.screen(s, "2026-12-07", "http://127.0.0.1:8099")
    assert "pass 2/4 (50.0%)" in text and "NEW  b" in text and len(text.splitlines()) <= 25


def test_a_smoke_run_is_never_the_baseline(tmp_path):
    (tmp_path / "door_nightly_2026-12-05.json").write_text(json.dumps({"stamp": "full", "rows": []}))
    (tmp_path / "door_nightly_2026-12-06.json").write_text(json.dumps({"stamp": "smoke", "limit": 3, "rows": []}))
    assert dn.previous_run(tmp_path)["stamp"] == "full"


def test_main_writes_dated_json_and_screen(tmp_path, monkeypatch):
    t = _teardown(tmp_path / "t")
    out = tmp_path / "out"

    class R:
        def __init__(self, b):
            self.b = b

        def read(self):
            return self.b
    monkeypatch.setattr(dn.urllib.request, "urlopen", lambda req, timeout=0: R(
        b'{"build_id":"local-door-cli"}' if isinstance(req, str) else b'{"ok":true,"envelope":{"ops":[1]}}'))
    assert dn.main(["--out", str(out), "--teardown", str(t), "--limit", "2"]) == 0
    (j,) = out.glob("door_nightly_*.json")
    doc = json.loads(j.read_text())
    assert doc["summary"]["items"] == 2 and doc["limit"] == 2 and j.with_suffix(".txt").exists()


def test_main_says_when_the_door_is_down(tmp_path, monkeypatch):
    monkeypatch.setattr(dn.urllib.request, "urlopen", lambda *a, **k: (_ for _ in ()).throw(OSError("refused")))
    assert dn.main(["--out", str(tmp_path), "--port", "1"]) == 2


# ── the cluster stub ────────────────────────────────────────────────────────

def test_cluster_tool_ranks_only_the_given_day(tmp_path):
    rows = [{"id": i, "at": f"2026-12-06T0{i}:00:00", "day": "2026-12-06", "member_key": f"m{i % 2}",
             "kind": "refusal", "gate": "concept:ungrounded", "lane": "formula", "request": f"ask {i}",
             "reason_codes": None, "latency_ms": 1000} for i in range(3)]
    rows.append({"id": 9, "at": "2026-12-05T01:00:00", "day": "2026-12-05", "member_key": "m9", "kind": "slow_turn",
                 "gate": None, "lane": "js", "request": "old", "latency_ms": 60000})
    src = tmp_path / "trouble.json"
    src.write_text(json.dumps({"rows": rows}))
    assert dtc.main(["--json", str(src), "--day", "2026-12-06", "--out", str(tmp_path / "o")]) == 0
    doc = json.loads((tmp_path / "o" / "trouble_clusters_2026-12-06.json").read_text())
    assert doc["events"] == 3 and [(c["kind"], c["members"], c["rows"]) for c in doc["clusters"]] == [
        ("refusal", 2, 3)]
    assert "concept:ungrounded" in (tmp_path / "o" / "trouble_clusters_2026-12-06.md").read_text()


def test_cluster_tool_reads_the_store(tmp_path, monkeypatch):
    from api.services import indicator_demand as demand
    db = tmp_path / "d.db"
    monkeypatch.setenv("INDICATOR_DEMAND_DB_PATH", str(db))
    monkeypatch.setattr(demand, "_prompt_sha", lambda: None)
    demand._reset_for_tests()
    demand.record_trouble_turn({"id": 1}, "x", {"ok": False, "gate": "concept:ungrounded"})
    today = demand._now().date().isoformat()
    assert [r["kind"] for r in dtc.rows_for(today, db=db)] == ["refusal"]
    demand._reset_for_tests()


def test_yesterday_is_utc():
    from datetime import datetime, timezone
    assert dtc.yesterday(datetime(2026, 12, 7, 0, 30, tzinfo=timezone.utc)) == "2026-12-06"
