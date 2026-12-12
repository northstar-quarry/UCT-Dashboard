"""The PR job runs the gate's Pine runtime rails, read from the gate, never retyped (2026-11-15)."""
import yaml

from tools import run_gate_pine_rails as R


def test_it_reads_the_gates_pytest_commands_including_the_two_that_broke_master():
    files = " ".join(" ".join(c) for c in R.gate_commands())
    assert "tests/test_pine_runtime_deploy_gate.py" in files      # the unnamed-test census
    assert "tests/test_pine_runtime_service_smoke.py" in files    # the engine-fixture rail


def test_it_reads_the_gates_node_commands_including_the_one_that_held_every_deploy():
    node = [c for c in R.gate_commands() if c[0] == "node"]
    tests = next(c for c in node if c[1] == "--test")
    assert "services/pine_runtime/test/result.test.mjs" in tests and "*" not in " ".join(tests)     # #4988, 2026-12-12
    assert any(c[1] == "tools/pine_runtime_closure.mjs" for c in node)
    assert any(c[1] == "tools/pine_runtime_host_parity.mjs" for c in node)


def test_no_rail_of_the_gates_job_is_left_to_the_gate_alone():
    """Every command of the job is run on the PR, or is named here with the reason."""
    doc = yaml.safe_load(open(R.GATE, encoding="utf-8"))
    read = {w for c in R.gate_commands() for w in c}
    for step in doc["jobs"][R.JOB]["steps"]:
        for line in map(str.strip, str(step.get("run") or "").splitlines()):
            if line.startswith(R.PREFIX) or line.startswith(R.NODE_PREFIXES):
                assert any(w in read for w in line.split()[2:]) or "*" in line, line
            elif line.startswith("node "):
                # the bundle is built by the PR workflow's own step; its bare import is what every node rail does first
                assert "build-pine-runtime.mjs" in line or line.startswith("node -e"), f"run this on the PR too: {line}"


def test_the_pr_workflow_triggers_on_everything_the_service_is_built_from():
    import json
    on = yaml.safe_load(open(".github/workflows/pine-gate-rails-pr.yml", encoding="utf-8"))
    paths = (on.get(True) or on.get("on"))["pull_request"]["paths"]
    watched = json.load(open("services/pine_runtime/railway.json", encoding="utf-8"))["build"]["watchPatterns"]
    assert watched and [p for p in watched if p not in paths] == []


def test_a_gate_without_the_job_cannot_be_judged(tmp_path, monkeypatch):
    p = tmp_path / "gate.yml"
    p.write_text(yaml.safe_dump({"jobs": {"other": {"steps": [{"run": "echo hi"}]}}}), encoding="utf-8")
    assert R.gate_commands(str(p)) == []
    monkeypatch.setattr(R, "GATE", str(p))
    assert R.main(["--list"]) == 2


def test_the_pr_workflow_triggers_on_what_broke_master_and_runs_the_reader():
    wf = yaml.safe_load(open(".github/workflows/pine-gate-rails-pr.yml", encoding="utf-8"))
    on = wf.get(True) or wf.get("on")
    paths = on["pull_request"]["paths"]
    for p in ("tests/test_pine_runtime_*.py", "tests/fixtures/pine_runtime/**",
              "app/src/components/chart/engine/**", ".github/workflows/master-deploy-gate.yml"):
        assert p in paths, p
    runs = " ".join(str(s.get("run") or "") for s in wf["jobs"]["pine-gate-rails"]["steps"])
    assert "tools/run_gate_pine_rails.py" in runs
