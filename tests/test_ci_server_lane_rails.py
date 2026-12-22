"""The server script lane's PR job (.github/workflows/server-lane-rails.yml) follows its tool (tools/ci_server_lane_rails.py).

WHY (2026-12-22): 45 of the 72 test files that use the lane ran in no pull-request job, so the lane or the chart's
prelude.js could change with them red. The tool derives the list; this file holds both halves to it:
  * every test file that names the lane is in the family (recomputed here a second way, over the raw text);
  * everything that matters starts the workflow, and a source of the lane runs the whole family;
  * the shards are a partition: every file in exactly one;
  * a new lane test is demanded the day it lands, and one the workflow would not start on is named (the controls).

Run ONLY this file:  python -m pytest tests/test_ci_server_lane_rails.py -q   (stdlib + PyYAML; never imports api.*)
"""
from __future__ import annotations

import importlib.util
import json
import pathlib
import re

import pytest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("ci_server_lane_rails_under_test", ROOT / "tools" / "ci_server_lane_rails.py")
T = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(T)

PRELUDE = T.JS_LANE + "prelude.js"
SCAN_PARITY = "tests/test_scan_chart_parity.py"


@pytest.fixture(scope="module")
def fam():
    return T.family()


def _doc() -> dict:
    return yaml.safe_load((ROOT / T.WORKFLOW).read_text(encoding="utf-8"))


def test_no_test_file_that_imports_the_lane_is_left_out(fam):
    rx = re.compile(rf"^\s*(?:from\s[^\n#]*|import\s[^\n#]*)\b{T.LANE}\b|import(?:_module|__)\(\s*['\"][\w.]*{T.LANE}", re.M)
    seen = {p.relative_to(ROOT).as_posix() for top in T.TEST_ROOTS for p in (ROOT / top).rglob("*.py")
            if (p.name.startswith("test_") or p.name.endswith("_test.py"))
            and rx.search(p.read_text(encoding="utf-8", errors="replace"))}
    assert len(seen) >= 60, len(seen)                           # non-vacuity: the raw scan sees the tests
    assert not seen - set(fam), sorted(seen - set(fam))
    assert {SCAN_PARITY, "tests/test_alert_chart_parity.py", f"tests/test_{T.LANE}.py"} <= set(fam)


def test_everything_that_matters_starts_the_workflow():
    assert T.problems() == []
    assert T.LANE_SOURCE in T.sources() and PRELUDE in T.sources() and len(T.callers()) >= 5


def test_a_source_of_the_lane_runs_every_file(fam):
    for changed in (T.LANE_SOURCE, PRELUDE, T.JS_LANE + "aDeletedFile.js", T.WORKFLOW, "requirements.txt"):
        assert T.select(ROOT, [changed]) == fam, changed
    assert T.select(ROOT, []) == fam, "an unreadable diff is ALL, never nothing"


def test_any_other_change_runs_only_what_it_touches(fam):
    assert T.select(ROOT, [SCAN_PARITY, "docs/x.md"]) == [SCAN_PARITY]
    assert SCAN_PARITY in T.select(ROOT, ["tests/test_alert_chart_parity.py"]), "it imports that file's harness"
    assert T.select(ROOT, ["tests/test_ci_cost_rails.py", "app/src/pages/Dashboard.jsx"]) == []
    for caller in T.callers():
        assert T.select(ROOT, [caller]), f"{caller} calls the lane and a change to it would run nothing"


def test_the_shards_are_a_partition_and_the_two_parity_files_are_apart(fam):
    timings = T.load_timings()
    assert SCAN_PARITY in timings, "the recorded timings are missing: every shard would be cut blind"
    cut = T.shards(fam, T.shard_count(fam, timings), timings)
    flat = [f for s in cut for f in s]
    assert sorted(flat) == fam and all(cut) and 2 <= len(cut) <= T.MAX_SHARDS
    assert not [s for s in cut if {SCAN_PARITY, "tests/test_alert_chart_parity.py"} <= set(s)]


def test_the_plan_is_what_the_shards_run(capsys, tmp_path, fam):
    (tmp_path / "changed.txt").write_text(PRELUDE + "\n", encoding="utf-8")
    assert T.main(["--plan", "--changed", str(tmp_path / "changed.txt"), "--timings", str(tmp_path / "none.json")]) == 0
    out = dict(line.split("=", 1) for line in capsys.readouterr().out.splitlines())
    legs = json.loads(out["shards"])
    assert sorted(f for leg in legs for f in leg["files"].split()) == fam and out["count"] == str(len(fam))
    assert [leg["shard"] for leg in legs] == list(range(1, int(out["n"]) + 1))
    (tmp_path / "changed.txt").write_text("docs/x.md\n", encoding="utf-8")
    assert T.main(["--plan", "--changed", str(tmp_path / "changed.txt")]) == 0
    assert capsys.readouterr().out.splitlines() == ["count=0", "n=0", "shards=[]"]


def test_the_workflow_runs_the_tools_list_on_pull_requests_and_standard_runners_only():
    doc, text = _doc(), (ROOT / T.WORKFLOW).read_text(encoding="utf-8")
    assert text.splitlines()[0].startswith("# promotion-gate: no")
    assert set(doc.get("on", doc.get(True))) == {"pull_request"}
    assert doc["permissions"] == {"contents": "read"} and "secrets." not in text
    assert {j["runs-on"] for j in doc["jobs"].values()} == {"ubuntu-latest"}, "never the paid larger runner"
    plan, lane = doc["jobs"]["plan"], doc["jobs"]["lane"]
    runs = {k: "\n".join(str(s.get("run", "")) for s in j["steps"]) for k, j in (("plan", plan), ("lane", lane))}
    assert "tools/ci_server_lane_rails.py --plan" in runs["plan"] and "tests/test_ci_server_lane_rails.py" in runs["plan"]
    assert lane["strategy"]["matrix"] == {"include": "${{ fromJSON(needs.plan.outputs.shards) }}"}
    assert "python -m pytest $FILES " in runs["lane"] and "lane.available()" in runs["lane"]
    assert [s for s in lane["steps"] if (s.get("env") or {}).get("FILES") == "${{ matrix.files }}"]


# ── controls: each half can fail ────────────────────────────────────────────────────────────────────────────────

def _repo(tmp_path: pathlib.Path, files: dict[str, str]) -> pathlib.Path:
    for rel, body in {T.LANE_SOURCE: "import json\n", PRELUDE: "export const PRELUDE = ''\n", **files}.items():
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / rel).write_text(body, encoding="utf-8")
    return tmp_path


def test_CONTROL_a_new_lane_test_is_demanded_and_prose_is_not(tmp_path):
    repo = _repo(tmp_path, {
        "tests/test_a.py": f"from api.services import {T.LANE} as ssl\n",
        "tests/deep/test_b.py": f"def test_x():\n    __import__('api.services.{T.LANE}', fromlist=['x'])\n",
        "api/services/c_test.py": f"import api.services.{T.LANE}\n",
        "tests/test_broken.py": f"from api.services import {T.LANE}\ndef broken(:\n",
        "tests/test_prose.py": f'"""It says {T.LANE}."""\n# {T.LANE}\nimport json\n',
        "tests/helper.py": f"from api.services import {T.LANE}\n",
    })
    assert T.family(repo) == ["api/services/c_test.py", "tests/deep/test_b.py", "tests/test_a.py", "tests/test_broken.py"]


def test_CONTROL_a_file_the_workflow_would_not_start_on_is_named(tmp_path):
    repo = _repo(tmp_path, {"tests/test_new.py": f"from api.services import {T.LANE}\nfrom tests.helper import x\n",
                            "tests/helper.py": "x = 1\n",
                            "api/services/caller.py": f"from api.services import {T.LANE}\n"})
    found = "\n".join(T.problems(repo, paths=["tests/test_js_*.py", T.LANE_SOURCE]))
    for rel in ("tests/test_new.py", "tests/helper.py", "api/services/caller.py", PRELUDE):
        assert f"{rel} does not start" in found, rel
    assert T.LANE_SOURCE + " does not start" not in found
    assert T.problems(repo, paths=["tests/**.py", "api/**", "app/**"]) == []
    assert "EMPTY" in T.problems(_repo(tmp_path / "none", {}), paths=["**"])[0]


def test_CONTROL_a_caller_no_test_imports_runs_every_file(tmp_path):
    repo = _repo(tmp_path, {"tests/test_a.py": f"from api.services import {T.LANE}\n",
                            "tests/test_b.py": f"from api.services import {T.LANE}, near\n",
                            "api/services/near.py": f"from api.services import {T.LANE}\n",
                            "api/services/far.py": f"from api.services import {T.LANE}\n"})
    assert T.select(repo, ["api/services/near.py"]) == ["tests/test_b.py"]
    assert T.select(repo, ["api/services/far.py"]) == ["tests/test_a.py", "tests/test_b.py"]
