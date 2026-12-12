"""The bars rails run in four processes at once (`tools/ci_side_by_side.py`, 2026-12-12). This file holds that running them side
by side drops no test and hides no failure. It matches the gate's own pattern, so the gate runs it too."""
from __future__ import annotations

import importlib.util
import os
import pathlib
import subprocess
import sys

import pytest

REPO = pathlib.Path(__file__).resolve().parents[1]
TOOL = REPO / "tools" / "ci_side_by_side.py"


def _tool():
    spec = importlib.util.spec_from_file_location("ci_side_by_side", TOOL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _run(tmp_path, files: dict, *args):
    for name, text in files.items():
        (tmp_path / name).write_text(text, encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTEST_")}
    r = subprocess.run([sys.executable, str(TOOL), "pytest", *args, "--", *files], cwd=tmp_path, env=env,
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
    return r.returncode, r.stdout + r.stderr


GREEN = {f"test_{c}.py": f"import pytest\n@pytest.mark.parametrize('n', [1, 2])\ndef test_{c}(n):\n    assert n\n" for c in "abcde"}


def test_every_collected_test_runs_once_and_a_serial_file_runs_afterwards(tmp_path):
    code, said = _run(tmp_path, GREEN, "--groups", "3", "--serial", "test_c.py")
    assert code == 0, said
    assert "5 files, 10 tests collected, 10 ran (10 passed)" in said and "alone, afterwards: 1 files, exit 0" in said


def test_ONE_failing_test_fails_the_job_and_its_file_is_shown(tmp_path):
    code, said = _run(tmp_path, {**GREEN, "test_red.py": "def test_it_is_red():\n    assert 1 == 2\n"}, "--groups", "4")
    assert code == 1
    assert "FAILED test_red.py::test_it_is_red" in said and "assert 1 == 2" in said and "FAILED (exit 1)" in said
    assert "12 ran" not in said and "11 tests collected, 11 ran" in said


@pytest.mark.parametrize("text", ["import a_module_nobody_has\n", "def test_x():\n    import os; os._exit(0)\n"])
def test_a_file_that_cannot_be_read_or_a_process_that_dies_quietly_fails_the_job(tmp_path, text):
    code, said = _run(tmp_path, {**GREEN, "test_gone.py": text}, "--groups", "2")
    assert code == 1 and "::error::" in said, said


def test_the_difference_names_a_dropped_an_extra_and_a_repeated_test():
    d = _tool().difference
    assert d(["a", "b"], ["b", "a"]) == []
    assert d(["a", "b"], ["a"]) == ["collected but never ran: b"]
    assert d(["a"], ["a", "c"]) == ["ran but was not collected: c"]
    assert d(["a"], ["a", "a"]) == ["ran more than once: a"]
    assert d([], []) == ["no test was collected"]


def test_the_split_keeps_every_file_once_and_balances():
    files = [f"t{i}.py" for i in range(23)]
    lists = _tool().split(files, 4, lambda f: 1 + int(f[1:-3]))
    assert sorted(sum(lists, [])) == sorted(files) and len(lists) == 4
    sizes = [sum(1 + int(f[1:-3]) for f in g) for g in lists]
    assert max(sizes) - min(sizes) <= 23
    assert _tool().split(["only.py"], 4, lambda f: 1) == [["only.py"]]


def test_an_empty_list_or_an_unknown_serial_file_fails(tmp_path):
    assert _tool().run_pytest([], 4, []) == 1
    code, said = _run(tmp_path, GREEN, "--serial", "test_zzz.py")
    assert code == 1 and "test_zzz.py" in said


# ── the second form: a job's named steps, run ahead side by side ─────────────────────────────────────────────

WORKFLOW = """jobs:
  static:
    steps:
      - name: setup
        run: echo setup
      - name: good
        shell: python tools/ci_side_by_side.py step {0}
        run: echo fine
      - name: bad
        shell: python tools/ci_side_by_side.py step {0}
        run: |
          echo this one is wrong
          exit 3
"""


@pytest.mark.skipif(not __import__("shutil").which("bash"), reason="the runner's shell")
def test_each_step_reports_the_result_of_its_own_command(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("RUNNER_TEMP", str(tmp_path))
    (tmp_path / "w.yml").write_text(WORKFLOW, encoding="utf-8")
    tool = _tool()
    assert tool.run_checks(str(tmp_path / "w.yml"), "static", 4) == 0
    said = capsys.readouterr().out
    assert "RED " in said and "bad" in said and "2 checks in" in said and "setup" not in said
    for text, code, word in (("echo fine\n", 0, "fine"), ("echo this one is wrong\nexit 3\n", 3, "this one is wrong")):
        (tmp_path / "s.sh").write_text(text, encoding="utf-8")
        assert tool.run_step(str(tmp_path / "s.sh")) == code
        got = capsys.readouterr().out
        assert word in got and "ran ahead" in got
    # a command nobody ran ahead runs now, and its own failure counts
    (tmp_path / "s.sh").write_text("exit 5\n", encoding="utf-8")
    assert tool.run_step(str(tmp_path / "s.sh")) == 5


def test_a_job_with_no_marked_step_fails(tmp_path):
    (tmp_path / "w.yml").write_text("jobs:\n  static:\n    steps:\n      - name: x\n        run: echo x\n", encoding="utf-8")
    assert _tool().run_checks(str(tmp_path / "w.yml"), "static", 4) == 1
