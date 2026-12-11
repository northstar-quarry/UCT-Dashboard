"""The door rails gate (tools/door_gate_rails.py): its triggers, its list, and its two jobs.

WHY (2026-12-10): the door's tests ran in no required rail, and d7df78986f / c6be783966 left them red on master. The
`door` job of gate-rails-queue.yml (the required "merge queue gate rails" check) and the `door-rails` job of
master-deploy-gate.yml run tools/door_gate_rails.py's list whenever a commit changes a door path.
(tests/test_gate_static_rails_pr.py proves the queue job equals the gate job, step for step.)
"""
from __future__ import annotations

import importlib.util
import pathlib

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("door_gate_rails", ROOT / "tools" / "door_gate_rails.py")
dg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dg)

#: the files the two commits that turned door tests red on master changed (git show --name-only), verbatim
D7DF78986F = ("api/services/definition_conversation.py", "ci/mutants/door-maint1-build-answer.json",
              "tests/test_door_maint1_build_answer.py")
C6BE783966 = (".github/workflows/derived-inventories.yml", ".gitignore", "api/data/capabilities.json",
              "api/services/capability_registry.py", "api/services/definition_conversation.py",
              "api/services/script_conversation.py", "api/services/script_js_conversation.py",
              "tests/test_capability_registry.py", "tests/test_ci_derived_inventories.py",
              "tools/capability_registry/__init__.py", "tools/capability_registry/build.py")


def _doc(name: str) -> dict:
    return yaml.safe_load((ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8"))


def test_the_list_has_no_problem_and_holds_the_files_those_commits_turned_red():
    assert dg.problems() == []
    files = dg.gated()
    for red in ("tests/test_door_frontier_routing_gates.py", "tests/test_p2_slice2_server.py"):
        assert red in files


def test_THE_CONTROL_both_commits_that_turned_door_tests_red_trigger_the_rails():
    assert "api/services/definition_conversation.py" in dg.triggered(D7DF78986F)
    assert {"api/services/capability_registry.py", "api/data/capabilities.json"} <= set(dg.triggered(C6BE783966))


def test_a_commit_that_touches_no_door_path_runs_nothing(tmp_path, capsys):
    assert dg.triggered(["app/src/components/StockChart.jsx", "api/services/bars_sqlite.py", "README.md",
                         "tests/test_bars_contract.py", ""]) == []
    changed = tmp_path / "changed.txt"
    changed.write_text("app/src/x.js\n", encoding="utf-8")
    assert dg.main(["--changed", str(changed)]) == 0 and capsys.readouterr().out == ""
    changed.write_text("api\\services\\door_spec.py\n", encoding="utf-8")       # a Windows path is still a door path
    assert dg.main(["--changed", str(changed)]) == 0
    assert "tests/test_door_gate_rails.py" in capsys.readouterr().out.split()


def test_the_judge_names_each_kind_of_drift(tmp_path):
    assert any("empty" in p for p in dg.problems(root=tmp_path))
    assert any("REQUIRED file is excluded" in p
               for p in dg.problems(excluded={"tests/test_p2_slice2_server.py": "red"}))
    assert any("stale exclusion" in p for p in dg.problems(excluded={"tests/test_door_nope.py": "red"}))
    assert any("without a reason" in p for p in dg.problems(excluded={"tests/test_door_asked_twice.py": " "}))


def _door_job_problems(job: dict, verdict: dict, needs_name: str) -> list[str]:
    out = []
    if set(job) - {"name", "runs-on", "timeout-minutes", "steps"}:
        out.append("the door job carries a condition or a dependency: skipped passes")
    steps = job.get("steps") or []
    detect = [s for s in steps if s.get("id") == "door"]
    if len(detect) != 1 or "tools/door_gate_rails.py --changed" not in detect[0].get("run", "") \
            or "git diff --name-only HEAD^1 HEAD" not in detect[0].get("run", ""):
        out.append("no step derives the files from this commit's diff")
    run = [s for s in steps if "python -m pytest $FILES" in s.get("run", "")]
    if len(run) != 1 or run[0].get("env", {}).get("FILES") != "${{ steps.door.outputs.files }}":
        out.append("no step runs the derived files")
    if verdict.get("if") != "always()" or needs_name not in (verdict.get("needs") or []):
        out.append("the verdict does not wait for the door job")
    text = " ".join(str(s.get("run", "")) + str(s.get("env", "")) for s in verdict.get("steps") or [])
    if f"needs.{needs_name}.result" not in text:
        out.append("the verdict does not read the door job's result")
    return out


def test_both_gates_run_the_door_job_unconditionally_and_their_verdicts_test_it():
    gate, queue = _doc("master-deploy-gate.yml")["jobs"], _doc("gate-rails-queue.yml")["jobs"]
    assert _door_job_problems(gate["door-rails"], gate["verdict"], "door-rails") == []
    assert _door_job_problems(queue["door"], queue["verdict"], "door") == []
    assert 'test "$DOOR" = "success"' in queue["verdict"]["steps"][0]["run"]
    assert '[ "${{ needs.door-rails.result }}" = success ]' in gate["verdict"]["steps"][0]["run"]
    # not vacuous: the judge fails a job that grew a condition, and a verdict that stopped waiting for it
    bad = dict(queue["door"], **{"if": "false"})
    assert _door_job_problems(bad, dict(queue["verdict"], needs=["engine", "bars"]), "door") == [
        "the door job carries a condition or a dependency: skipped passes", "the verdict does not wait for the door job"]
