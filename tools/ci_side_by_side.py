"""RUN A CI JOB'S CHECKS SIDE BY SIDE ON ONE MACHINE, AND PROVE NOTHING WAS DROPPED.

WHY (2026-12-12). A standard runner of a public repository has four processors and the merge queue's two slowest checks
used one: the bars rails ran 189 test files in a row (10 to 14 minutes). The same files now run in four processes at once.

    python tools/ci_side_by_side.py pytest --groups 4 [--serial "a.py b.py"] -- FILE...
    python tools/ci_side_by_side.py checks WORKFLOW.yml JOB --workers 4      # then, as each step's own shell:
    python tools/ci_side_by_side.py step {0}

THE SECOND FORM is for a job whose checks are separate named steps (`gate-static-rails-pr.yml`). One step first runs, side by
side, every later step whose `shell` is this tool. Each of those steps keeps its name, its command, its log and its red or
green: its shell looks up the result of its own command text and prints it, or runs the command itself when there is none.

WHAT THE FIRST FORM HOLDS
  * WHOLE FILES. A test file is never split: its tests run in one process, in their own order.
  * THE SAME TESTS. The files are first collected together, exactly as one run would collect them. Every test id in that
    list must have a result from some group, and no other id may; a difference fails the job by name.
  * A FAILURE IS LOUD. Any group that does not exit 0 fails the job; its whole output is printed last, with its name.
  * A FILE THAT CANNOT SHARE THE MACHINE runs after the groups, alone (`--serial`): the caller names it with the reason.

Standard library only (pytest itself runs in the child processes)."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import time

#: the recorder each pytest child loads: the ids it collected, and each test's outcome and seconds
RECORDER = '''
import json, os
_ids, _ran = [], {}
def pytest_collection_finish(session):
    _ids.extend(i.nodeid for i in session.items)
def pytest_runtest_logreport(report):
    was = _ran.get(report.nodeid, [None, 0.0])
    if report.when == "call" or report.outcome != "passed":
        was[0] = report.outcome if was[0] in (None, "passed") else was[0]
    was[1] += report.duration
    _ran[report.nodeid] = was
def pytest_sessionfinish(session):
    with open(os.environ["CI_SIDE_BY_SIDE_OUT"], "w", encoding="utf-8") as f:
        json.dump({"ids": _ids, "ran": _ran}, f)
'''
RECORDER_NAME = "ci_side_by_side_recorder"


def split(files: list[str], groups: int, weight) -> list[list[str]]:
    """The files in at most ``groups`` lists of about equal weight, heaviest first; no file lost, none twice."""
    bins: list[tuple[float, list[str]]] = [(0.0, []) for _ in range(max(1, min(groups, len(files))))]
    for f in sorted(dict.fromkeys(files), key=lambda f: (-weight(f), f)):
        i = min(range(len(bins)), key=lambda n: (bins[n][0], n))
        bins[i] = (bins[i][0] + weight(f), bins[i][1] + [f])
    return [sorted(b) for _, b in bins if b]


def difference(collected: list[str], ran: list[str]) -> list[str]:
    """What is wrong when the tests that ran are not the tests one run collects. Empty when they are the same."""
    out = []
    want, got = set(collected), set(ran)
    if not collected:
        out.append("no test was collected")
    out += [f"collected but never ran: {i}" for i in sorted(want - got)]
    out += [f"ran but was not collected: {i}" for i in sorted(got - want)]
    twice = sorted({i for i in ran if ran.count(i) > 1}) if len(ran) != len(got) else []
    out += [f"ran more than once: {i}" for i in twice]
    return out


def _child(files: list[str], out: pathlib.Path, plugin_dir: str, extra: tuple[str, ...] = ()) -> subprocess.Popen:
    env = dict(os.environ, CI_SIDE_BY_SIDE_OUT=str(out))
    env["PYTHONPATH"] = os.pathsep.join(p for p in (plugin_dir, env.get("PYTHONPATH")) if p)
    log = open(out.with_suffix(".log"), "wb")
    cmd = [sys.executable, "-m", "pytest", *files, "-q", "-p", "no:cacheprovider", "-p", RECORDER_NAME, *extra]
    return subprocess.Popen(cmd, env=env, stdout=log, stderr=subprocess.STDOUT)


def _read(out: pathlib.Path) -> dict:
    try:
        return json.loads(out.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"ids": [], "ran": {}}


def run_pytest(files: list[str], groups: int, serial: list[str]) -> int:
    unknown = [f for f in serial if f not in files]
    if not files or unknown:
        print(f"::error::no files, or a serial file that is not in the list: {unknown}")
        return 1
    started = time.time()
    beside = [f for f in files if f not in serial]
    lists = split(beside, groups, lambda f: os.path.getsize(f)) if beside else []
    with tempfile.TemporaryDirectory(prefix="ci-side-by-side-") as tmp:
        root = pathlib.Path(tmp)
        (root / f"{RECORDER_NAME}.py").write_text(RECORDER, encoding="utf-8")
        everything = _child(files, root / "collect.json", tmp, ("--collect-only",))
        kids = [(f"group {n}", g, root / f"g{n}.json", _child(g, root / f"g{n}.json", tmp)) for n, g in enumerate(lists, 1)]
        codes: dict[str, int] = {}
        while len(codes) < len(kids):
            for name, g, _out, kid in kids:
                if name not in codes and kid.poll() is not None:
                    codes[name] = kid.returncode
                    print(f"{name}: {len(g)} files, exit {codes[name]}, {time.time() - started:.0f} s", flush=True)
            time.sleep(0.2)
        collect_code = everything.wait()
        if serial:
            out = root / "serial.json"
            kid = _child(serial, out, tmp)
            codes["alone, afterwards"] = kid.wait()
            kids.append(("alone, afterwards", serial, out, kid))
        ran, seconds, outcomes = [], {}, {}
        for name, g, out, _kid in kids:
            for i, (outcome, secs) in _read(out)["ran"].items():
                ran.append(i)
                outcomes[outcome or "no result"] = outcomes.get(outcome or "no result", 0) + 1
                f = i.split("::", 1)[0]
                seconds[f] = seconds.get(f, 0.0) + secs
        collected = _read(root / "collect.json")["ids"]
        wrong = difference(collected, ran)
        if collect_code != 0:
            wrong.insert(0, f"the whole list could not be collected (exit {collect_code})")
        red = [k for k in kids if codes[k[0]] != 0]
        for name, g, out, _kid in sorted(kids, key=lambda k: codes[k[0]] != 0):
            bad = codes[name] != 0
            print(f"::group::{name}: {len(g)} files, exit {codes[name]}" if not bad else f"\n===== {name} FAILED (exit {codes[name]}) =====")
            print(out.with_suffix(".log").read_text(encoding="utf-8", errors="replace"))
            if not bad:
                print("::endgroup::")
        if collect_code != 0:
            print((root / "collect.log").read_text(encoding="utf-8", errors="replace")[-6000:])
    slow = sorted(seconds.items(), key=lambda kv: -kv[1])[:20]
    print("slowest files: " + ", ".join(f"{f} {s:.0f}s" for f, s in slow))
    print(f"{len(files)} files, {len(collected)} tests collected, {len(ran)} ran "
          f"({', '.join(f'{n} {o}' for o, n in sorted(outcomes.items()))}) in {time.time() - started:.0f} s")
    for w in wrong[:40]:
        print(f"::error::{w}")
    for name, g, _out, _kid in red:
        print(f"::error::{name} failed; its output is above")
    return 1 if red or wrong else 0


STEP_SHELL = "python tools/ci_side_by_side.py step {0}"


def _results() -> pathlib.Path:
    return pathlib.Path(os.environ.get("RUNNER_TEMP") or tempfile.gettempdir()) / "ci-side-by-side"


def _key(text: str) -> str:
    return hashlib.sha256(text.replace("\r\n", "\n").strip().encode("utf-8")).hexdigest()[:32]


def marked_steps(doc: dict, job: str) -> list[tuple[str, str]]:
    """``(name, command)`` of the job's steps that are run ahead: the ones whose `shell` is this tool."""
    return [(str(s.get("name")), s["run"]) for s in doc["jobs"][job]["steps"] if "run" in s and s.get("shell") == STEP_SHELL]


def run_checks(workflow: str, job: str, workers: int) -> int:
    """Run the marked steps' commands side by side and keep each result for its own step. Fails only when there is nothing
    to run: a red check is reported by the step that carries its name."""
    import yaml
    steps = marked_steps(yaml.safe_load(pathlib.Path(workflow).read_text(encoding="utf-8")), job)
    if not steps:
        print(f"::error::no step of {workflow} {job!r} runs through this tool")
        return 1
    root = _results()
    root.mkdir(parents=True, exist_ok=True)
    started, waiting, running = time.time(), list(steps), []
    while waiting or running:
        while waiting and len(running) < workers:
            name, text = waiting.pop(0)
            script = root / f"{_key(text)}.sh"
            script.write_text(text, encoding="utf-8", newline="\n")
            log = open(script.with_suffix(".log"), "wb")
            running.append((name, script, time.time(), subprocess.Popen(["bash", "-e", str(script)], stdout=log, stderr=subprocess.STDOUT)))
        for item in list(running):
            name, script, began, kid = item
            if kid.poll() is not None:
                running.remove(item)
                script.with_suffix(".json").write_text(json.dumps({"code": kid.returncode, "seconds": time.time() - began}), encoding="utf-8")
                print(f"{'ok  ' if kid.returncode == 0 else 'RED '} {time.time() - began:5.0f} s  {name}", flush=True)
        time.sleep(0.2)
    print(f"{len(steps)} checks in {time.time() - started:.0f} s; each one's log and result are in its own step below")
    return 0


def run_step(script: str) -> int:
    """The shell of one named step: its command's kept result, or the command itself when none was kept."""
    text = pathlib.Path(script).read_text(encoding="utf-8")
    kept = _results() / f"{_key(text)}.json"
    if not kept.exists():
        print("(not run ahead: running it now)", flush=True)
        return subprocess.call(["bash", "-e", script])
    result = json.loads(kept.read_text(encoding="utf-8"))
    print(kept.with_suffix(".log").read_text(encoding="utf-8", errors="replace"))
    print(f"(ran ahead, side by side with the other checks: {result['seconds']:.0f} s, exit {result['code']})")
    return int(result["code"])


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="mode", required=True)
    p = sub.add_parser("pytest")
    p.add_argument("--groups", type=int, default=4)
    p.add_argument("--serial", default="", help="files that run alone afterwards, space-separated")
    p.add_argument("files", nargs="*")
    k = sub.add_parser("checks")
    k.add_argument("workflow")
    k.add_argument("job")
    k.add_argument("--workers", type=int, default=4)
    t = sub.add_parser("step")
    t.add_argument("script")
    a = ap.parse_args(argv)
    if a.mode == "checks":
        return run_checks(a.workflow, a.job, a.workers)
    if a.mode == "step":
        return run_step(a.script)
    return run_pytest(a.files, a.groups, re.split(r"\s+", a.serial.strip()) if a.serial.strip() else [])


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
