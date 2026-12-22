"""The pine heavy NIGHTLY's notifier: says, by name, what is red when master's heavy Pine verification is red (2026-12-22).

pine heavy runs on pull requests (paths-filtered) and is not required in the merge queue, so a red that only shows
on master, or one a PR merged around, went unseen until the next Pine PR tripped over it. The workflow also runs on
a weekday schedule over master (`.github/workflows/pine-heavy.yml`, `on.schedule`), and its `nightly` job, which
runs ONLY on a scheduled run (the job's `if:`, railed by tests/test_ci_pine_heavy.py), calls this tool:

  * the run is red (the `pine heavy` verdict is `failure`): it names the failing legs, the failing tests each leg's
    log names, and the run's URL;
  * the run is green (`success`): it says nothing (or closes the issue, below);
  * anything else (`cancelled`, `skipped`): say so and change nothing. A run that was stopped proved nothing.

WHERE IT SAYS IT. ⭐ (2026-12-22) This repository has Issues TURNED OFF (`has_issues: false`), and turning them on is
a public-exposure decision for the owner, never a CI fix. So it asks the repository first (`gh api repos/<repo>`):
  * Issues off (today): a red night goes into the run's own page, the job's step summary (`$GITHUB_STEP_SUMMARY`,
    the legs and tests by name) and one `::error::` annotation per failing leg, and the tool exits 1, so the scheduled
    run reads red and GitHub's scheduled-failure mail carries it. A green night passes quietly.
  * Issues on: one issue titled ISSUE_TITLE, opened or commented on when red and closed on the next green.
  * The lookup, or any `gh` call, fails (network, permission): one plain `::warning::` line, then the run's page as
    above. ⛔ It never ends in a traceback: a night red only because the notifier crashed names nothing, and that is
    the one outcome this tool exists to prevent.
⚰️ The first version (#5895) only knew issues: on this repository its first call would have raised on every night.

It reads the run's jobs and their logs through `gh` (GH_TOKEN = the job's GITHUB_TOKEN, `actions: read`). Its only
writes are the step summary and, where Issues are on, that one issue (`issues: write`, granted to `nightly` alone).
`--dry-run` makes every `gh` call that would write print instead, and writes no summary: run it by hand against the
real repository to see what a night would do. Standard library only.

    python tools/ci_pine_heavy_nightly.py --verdict "$VERDICT" --run-id "$RUN_ID" --run-url "$RUN_URL" --repo o/r
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from typing import Callable

ISSUE_TITLE = "pine-heavy nightly red on master"
# the verdict job and this job are not legs: the verdict only aggregates them, and this job is the one asking
NOT_LEGS = frozenset({"pine heavy", "nightly"})
FAILED_CONCLUSIONS = frozenset({"failure", "timed_out", "cancelled", "startup_failure"})
MAX_TESTS_PER_LEG = 25
# (2026-12-22) a leg that fails a CHECK rather than a test (the equivalence rail's `##[error]MISSING ...` lines) says why
# in its runner errors: at most this many a leg, each cut to this many characters
MAX_ERRORS_PER_LEG = 10
MAX_ERROR_CHARS = 240

_ANSI = re.compile(r"\x1b\[[0-9;]*m")
_STAMP = re.compile(r"^\S*\d{4}-\d\d-\d\dT[\d:.]+Z\s?")
# pytest's `-rfE` summary (`FAILED tests/x.py::test_y - Assertion...`, `ERROR tests/x.py`) and vitest's
# default reporter (` FAIL  src/x.test.js > describe > it`)
_PYTEST = re.compile(r"^(?:FAILED|ERROR) (\S+)")
_VITEST = re.compile(r"^\s*FAIL\s+(\S.*?)\s*$")
# a runner error line (`echo "::error::..."` prints as `##[error]...`); the runner's own closing line says nothing
_ERROR = re.compile(r"^##\[error\](.*)$")
_RUNNER_EXIT = re.compile(r"^Process completed with exit code \d+\.?$")

Gh = Callable[[list[str]], str]
# what a failed `gh` call raises: its own non-zero exit, or no `gh` at all
GH_ERRORS = (subprocess.CalledProcessError, OSError)


def failing_tests(log: str) -> list[str]:
    """The failing tests a job's log names, in order, once each."""
    out: list[str] = []
    for raw in log.splitlines():
        line = _STAMP.sub("", _ANSI.sub("", raw)).rstrip()
        m = _PYTEST.match(line) or _VITEST.match(line)
        if m and m.group(1) not in out:
            out.append(m.group(1))
    return out


def error_lines(log: str) -> list[str]:
    """The runner errors a job's log prints (its `##[error]` lines), in order, once each, cut to MAX_ERROR_CHARS; never
    the runner's own "Process completed with exit code N"."""
    out: list[str] = []
    for raw in log.splitlines():
        m = _ERROR.match(_STAMP.sub("", _ANSI.sub("", raw)).rstrip())
        text = m.group(1).strip() if m else ""
        if not text or _RUNNER_EXIT.match(text):
            continue
        text = text if len(text) <= MAX_ERROR_CHARS else text[:MAX_ERROR_CHARS - 1] + "\u2026"
        if text not in out:
            out.append(text)
    return out


def failing_legs(jobs: list[dict]) -> list[dict]:
    """The run's legs that did not pass (a skipped leg is not a failure)."""
    return [j for j in jobs if j.get("name") not in NOT_LEGS and j.get("conclusion") in FAILED_CONCLUSIONS]


def _leg(leg) -> tuple[str, str, list[str], list[str]]:
    """A leg as (name, conclusion, tests, errors): errors only where the log names no test (a 3-tuple has none)."""
    name, conclusion, tests, *rest = leg
    return name, conclusion, tests, (rest[0] if rest and not tests else [])


def leg_says(conclusion: str, tests: list[str], errors: list[str]) -> str:
    """One leg in one line, for its annotation."""
    if tests:
        return f"{conclusion}: " + ", ".join(tests[:MAX_TESTS_PER_LEG])
    if errors:
        more = len(errors) - MAX_ERRORS_PER_LEG
        return (f"{conclusion}: its log names no failing test; its errors: " + " | ".join(errors[:MAX_ERRORS_PER_LEG])
                + (f" | ... and {more} more" if more > 0 else ""))
    return f"{conclusion}: its log names no failing test"


def red_body(run_url: str, legs: list[tuple], footer: str | None = None) -> str:
    lines = [f"The scheduled pine heavy run over master is red: {run_url}", ""]
    if not legs:
        lines.append("No leg reported a failure, so the verdict job itself failed: read the run.")
    for name, conclusion, tests, errors in map(_leg, legs):
        lines.append(f"- **{name}** ({conclusion})")
        shown = tests[:MAX_TESTS_PER_LEG]
        lines.extend(f"  - `{t}`" for t in shown)
        if len(tests) > len(shown):
            lines.append(f"  - ... and {len(tests) - len(shown)} more (the job's log has them all)")
        if not tests and errors:
            lines.append("  - (its log names no failing test; its errors:)")
            lines.extend(f"  - `{e}`" for e in errors[:MAX_ERRORS_PER_LEG])
            if len(errors) > MAX_ERRORS_PER_LEG:
                lines.append(f"  - ... and {len(errors) - MAX_ERRORS_PER_LEG} more (the job's log has them all)")
        elif not tests:
            lines.append("  - (its log names no failing test: read the job)")
    lines += ["", footer or "Opened by the `nightly` job (tools/ci_pine_heavy_nightly.py). The next green scheduled run closes it."]
    return "\n".join(lines)


def _cmd(text: str) -> str:
    """A workflow command's message, escaped as the runner reads it (one line)."""
    return text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def has_issues(gh: Gh, repo: str) -> bool | None:
    """Does the repository take issues? None: the lookup failed, or answered neither."""
    try:
        out = gh(["api", f"repos/{repo}", "--jq", ".has_issues"]).strip()
    except GH_ERRORS:
        return None
    return {"true": True, "false": False}.get(out)


def read_legs(gh: Gh, repo: str, run_id: str) -> list[tuple[str, str, list[str], list[str]]] | None:
    """The run's failing legs with the tests their logs name, and where they name none, the runner errors they print;
    None: the run's jobs could not be read."""
    try:
        # one page: a run has 23 jobs, well under 100 (`--paginate` would print one array per page)
        jobs = json.loads(gh(["api", f"repos/{repo}/actions/runs/{run_id}/jobs?per_page=100",
                              "--jq", "[.jobs[] | {id, name, conclusion}]"]) or "[]")
    except (*GH_ERRORS, ValueError):
        return None
    legs = []
    for j in failing_legs(jobs):
        log = job_log(gh, repo, j["id"])
        tests = failing_tests(log)
        legs.append((j["name"], j["conclusion"], tests, [] if tests else error_lines(log)))
    return legs


def job_log(gh: Gh, repo: str, job_id) -> str:
    """A job's log, or "" where it cannot be read. ⚰️ (2026-12-22) `gh api` REFUSES a body with terminal escape
    sequences (a test runner's colours: "the response contains terminal escape sequences") and exits 1 unless asked
    with `--allow-escape-sequences`, so every log read as "" and a red night named no test. A `gh` too old to know the
    flag is asked again without it."""
    path = f"repos/{repo}/actions/jobs/{job_id}/logs"
    for args in (["api", path, "--allow-escape-sequences"], ["api", path]):
        try:
            return gh(args)
        except GH_ERRORS:
            continue
    return ""


class Notice:
    """What a night did: the action (for the log and the rails), the step summary's text, the annotation lines,
    and the exit code (1 only for a red night told on the run's own page)."""

    def __init__(self, action: str, summary: str = "", lines: tuple[str, ...] = (), code: int = 0):
        self.action, self.summary, self.lines, self.code = action, summary, list(lines), code

    def __eq__(self, other):     # the rails compare a night by its action
        return self.action == other if isinstance(other, str) else NotImplemented

    def __repr__(self):
        return f"Notice({self.action!r}, code={self.code})"


def on_the_run_page(verdict: str, run_id: str, run_url: str, gh: Gh, repo: str, why: str,
                    warning: str | None = None) -> Notice:
    """Issues off, or the issue could not be used: a red night is said on the run's own page and the job exits 1."""
    lead = [f"::warning::{_cmd(warning)}"] if warning else []
    if verdict != "failure":
        return Notice(f"none: green, said nowhere ({why})", lines=lead)
    legs = read_legs(gh, repo, run_id)
    if legs is None:
        body = red_body(run_url, [], footer=f"The run's jobs could not be read, so no leg is named: read the run. ({why})")
        return Notice(f"red on the run's page ({why}); its jobs could not be read", body,
                      [*lead, f"::error::pine heavy is red on master and its jobs could not be read: {run_url}"], 1)
    body = red_body(run_url, legs, footer=f"Said by the `nightly` job (tools/ci_pine_heavy_nightly.py) on the run's "
                                          f"page, not in an issue ({why}).")
    errs = [f"::error title=pine heavy red on master: {_cmd(n)}::" + _cmd(leg_says(c, t, e))
            for n, c, t, e in map(_leg, legs)] or [f"::error::pine heavy is red on master and no leg failed: the verdict job did. {run_url}"]
    return Notice(f"red on the run's page ({why})", body, [*lead, *errs], 1)


def open_issue(gh: Gh) -> int | None:
    found = json.loads(gh(["issue", "list", "--state", "open", "--search", f'"{ISSUE_TITLE}" in:title',
                           "--json", "number,title", "--limit", "20"]) or "[]")
    exact = [i["number"] for i in found if i.get("title") == ISSUE_TITLE]
    return min(exact) if exact else None


def run(verdict: str, run_id: str, run_url: str, gh: Gh, repo: str) -> Notice:
    """Do what the verdict calls for; the Notice says what was done. ⛔ Never raises on a `gh` failure."""
    if verdict not in ("success", "failure"):
        return Notice(f"none: the run's verdict is '{verdict}', which proves nothing either way")
    issues = has_issues(gh, repo)
    if issues is None:
        return on_the_run_page(verdict, run_id, run_url, gh, repo, "the repository could not be asked about Issues",
                               "the nightly could not ask the repository whether it takes issues (gh api failed); "
                               "it says the run's result on the run's page instead")
    if issues is False:
        return on_the_run_page(verdict, run_id, run_url, gh, repo, "Issues are off in this repository")
    try:
        return Notice(by_issue(verdict, run_id, run_url, gh, repo))
    except GH_ERRORS as e:
        return on_the_run_page(verdict, run_id, run_url, gh, repo, "the issue could not be used",
                               f"the nightly could not use its issue (gh {type(e).__name__}); "
                               "it says the run's result on the run's page instead")


def by_issue(verdict: str, run_id: str, run_url: str, gh: Gh, repo: str) -> str:
    """Issues on: the one issue, opened, commented on or closed. Raises what `gh` raises (`run` catches it)."""
    existing = open_issue(gh)
    if verdict == "success":
        if existing is None:
            return "none: green, and no issue is open"
        gh(["issue", "comment", str(existing), "--body", f"Green again on the scheduled run {run_url}. Closing."])
        gh(["issue", "close", str(existing)])
        return f"closed #{existing}"
    legs = read_legs(gh, repo, run_id)
    if legs is None:
        raise subprocess.CalledProcessError(1, "gh api .../jobs")
    body = red_body(run_url, legs)
    if existing is None:
        gh(["issue", "create", "--title", ISSUE_TITLE, "--body", body])
        return "opened"
    gh(["issue", "comment", str(existing), "--body", body])
    return f"commented on #{existing}"


def _gh(args: list[str]) -> str:
    # UTF-8 whatever the machine's locale, and a byte that is not UTF-8 (a log's binary noise) replaced, never raised
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True, encoding="utf-8",
                          errors="replace").stdout


def writes(args: list[str]) -> bool:
    """Would this `gh` call change anything? Every call but an issue list and a GET through `gh api` does."""
    if args[:1] == ["api"]:
        return any(a in ("-X", "--method", "-f", "-F", "--field", "--raw-field", "--input") for a in args)
    return not (args[:2] == ["issue", "list"])


def dry(gh: Gh) -> Gh:
    """`gh` that reads for real and prints, instead of making, every call that would write."""
    def call(args: list[str]) -> str:
        if writes(args):
            print("dry-run, would run: gh " + " ".join(a if len(a) < 80 else a[:77] + "..." for a in args))
            return ""
        return gh(args)
    return call


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--verdict", required=True, help="needs.verdict.result")
    ap.add_argument("--run-id", required=True)
    ap.add_argument("--run-url", required=True)
    ap.add_argument("--repo", required=True, help="owner/name (github.repository)")
    ap.add_argument("--dry-run", action="store_true", help="read for real; print every write instead; no summary")
    a = ap.parse_args(argv)
    try:
        n = run(a.verdict, a.run_id, a.run_url, dry(_gh) if a.dry_run else _gh, a.repo)
    except Exception as e:      # ⛔ the last guard: never a traceback (a bug here must still leave a line that says so)
        print(f"::warning::the nightly's notifier failed ({type(e).__name__}: {_cmd(str(e))[:200]})")
        return 1 if a.verdict == "failure" else 0
    for line in n.lines:
        print(line)
    print(n.action)
    if n.summary:
        path = os.environ.get("GITHUB_STEP_SUMMARY")
        if path and not a.dry_run:
            with open(path, "a", encoding="utf-8") as f:
                f.write(n.summary + "\n")
        else:
            print(n.summary)
    return n.code


if __name__ == "__main__":
    sys.exit(main())
