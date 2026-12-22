"""The pine heavy NIGHTLY's notifier: one issue that says master's heavy Pine verification is red (2026-12-22).

pine heavy runs on pull requests (paths-filtered) and is not required in the merge queue, so a red that only shows
on master, or one a PR merged around, went unseen until the next Pine PR tripped over it. The workflow also runs on
a weekday schedule over master (`.github/workflows/pine-heavy.yml`, `on.schedule`), and its `nightly` job, which
runs ONLY on a scheduled run (the job's `if:`, railed by tests/test_ci_pine_heavy.py), calls this tool:

  * the run is red (the `pine heavy` verdict is `failure`): open the issue titled ISSUE_TITLE, or comment on the
    open one, naming the failing legs, the failing tests each leg's log names, and the run's URL;
  * the run is green (`success`): if the issue is open, comment with the run's URL and close it;
  * anything else (`cancelled`, `skipped`): say so and change nothing. A run that was stopped proved nothing.

It reads the run's jobs and their logs through `gh` (GH_TOKEN = the job's GITHUB_TOKEN, `actions: read`) and writes
only that one issue (`issues: write`, granted to the `nightly` job alone). Standard library only.

    python tools/ci_pine_heavy_nightly.py --verdict "$VERDICT" --run-id "$RUN_ID" --run-url "$RUN_URL"
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from typing import Callable

ISSUE_TITLE = "pine-heavy nightly red on master"
# the verdict job and this job are not legs: the verdict only aggregates them, and this job is the one asking
NOT_LEGS = frozenset({"pine heavy", "nightly"})
FAILED_CONCLUSIONS = frozenset({"failure", "timed_out", "cancelled", "startup_failure"})
MAX_TESTS_PER_LEG = 25

_ANSI = re.compile(r"\x1b\[[0-9;]*m")
_STAMP = re.compile(r"^\S*\d{4}-\d\d-\d\dT[\d:.]+Z\s?")
# pytest's `-rfE` summary (`FAILED tests/x.py::test_y - Assertion...`, `ERROR tests/x.py`) and vitest's
# default reporter (` FAIL  src/x.test.js > describe > it`)
_PYTEST = re.compile(r"^(?:FAILED|ERROR) (\S+)")
_VITEST = re.compile(r"^\s*FAIL\s+(\S.*?)\s*$")

Gh = Callable[[list[str]], str]


def failing_tests(log: str) -> list[str]:
    """The failing tests a job's log names, in order, once each."""
    out: list[str] = []
    for raw in log.splitlines():
        line = _STAMP.sub("", _ANSI.sub("", raw)).rstrip()
        m = _PYTEST.match(line) or _VITEST.match(line)
        if m and m.group(1) not in out:
            out.append(m.group(1))
    return out


def failing_legs(jobs: list[dict]) -> list[dict]:
    """The run's legs that did not pass (a skipped leg is not a failure)."""
    return [j for j in jobs if j.get("name") not in NOT_LEGS and j.get("conclusion") in FAILED_CONCLUSIONS]


def red_body(run_url: str, legs: list[tuple[str, str, list[str]]]) -> str:
    lines = [f"The scheduled pine heavy run over master is red: {run_url}", ""]
    if not legs:
        lines.append("No leg reported a failure, so the verdict job itself failed: read the run.")
    for name, conclusion, tests in legs:
        lines.append(f"- **{name}** ({conclusion})")
        shown = tests[:MAX_TESTS_PER_LEG]
        lines.extend(f"  - `{t}`" for t in shown)
        if len(tests) > len(shown):
            lines.append(f"  - ... and {len(tests) - len(shown)} more (the job's log has them all)")
        if not tests:
            lines.append("  - (its log names no failing test: read the job)")
    lines += ["", "Opened by the `nightly` job (tools/ci_pine_heavy_nightly.py). The next green scheduled run closes it."]
    return "\n".join(lines)


def open_issue(gh: Gh) -> int | None:
    found = json.loads(gh(["issue", "list", "--state", "open", "--search", f'"{ISSUE_TITLE}" in:title',
                           "--json", "number,title", "--limit", "20"]) or "[]")
    exact = [i["number"] for i in found if i.get("title") == ISSUE_TITLE]
    return min(exact) if exact else None


def run(verdict: str, run_id: str, run_url: str, gh: Gh, repo: str) -> str:
    """Do what the verdict calls for; return the action taken (for the log and the rail)."""
    if verdict not in ("success", "failure"):
        return f"none: the run's verdict is '{verdict}', which proves nothing either way"
    existing = open_issue(gh)
    if verdict == "success":
        if existing is None:
            return "none: green, and no issue is open"
        gh(["issue", "comment", str(existing), "--body", f"Green again on the scheduled run {run_url}. Closing."])
        gh(["issue", "close", str(existing)])
        return f"closed #{existing}"
    # one page: a run has 23 jobs, well under 100 (`--paginate` would print one array per page)
    jobs = json.loads(gh(["api", f"repos/{repo}/actions/runs/{run_id}/jobs?per_page=100",
                          "--jq", "[.jobs[] | {id, name, conclusion}]"]) or "[]")
    legs = []
    for j in failing_legs(jobs):
        try:
            log = gh(["api", f"repos/{repo}/actions/jobs/{j['id']}/logs"])
        except subprocess.CalledProcessError:
            log = ""
        legs.append((j["name"], j["conclusion"], failing_tests(log)))
    body = red_body(run_url, legs)
    if existing is None:
        gh(["issue", "create", "--title", ISSUE_TITLE, "--body", body])
        return "opened"
    gh(["issue", "comment", str(existing), "--body", body])
    return f"commented on #{existing}"


def _gh(args: list[str]) -> str:
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--verdict", required=True, help="needs.verdict.result")
    ap.add_argument("--run-id", required=True)
    ap.add_argument("--run-url", required=True)
    ap.add_argument("--repo", required=True, help="owner/name (github.repository)")
    a = ap.parse_args(argv)
    print(run(a.verdict, a.run_id, a.run_url, _gh, a.repo))
    return 0


if __name__ == "__main__":
    sys.exit(main())
