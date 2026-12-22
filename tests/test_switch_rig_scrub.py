"""RAIL: nothing that could sign a person in ever leaves a cloud A/B runner (2026-12-21, .github/workflows/rig-ab.yml).

The repository is PUBLIC, and so is every artifact and log line of its workflows. The cloud A/B signs two synthetic
bench members into production in headless browsers on GitHub's runners; each browser's profile holds a live session
cookie. What this rail holds:

  * THE SCRUB (scripts/proofs/switch-rig/export_rows.py): a result row that holds a cookie, a token, an e-mail address
    or a login of the environment is caught by `violations`, is clean after `scrub`, and an export whose scrub did
    nothing REFUSES the file instead of writing it (the checker does not trust the scrubber).
  * THE ALLOWLIST: an export copies only the named text files; a profile, cookie jar, storage state, HAR, trace,
    screenshot or CPU profile lying in the run folder is never copied, whatever it is called.
  * THE WORKFLOW: standard runners only; the logins reach one step; nothing but the checked export, the build
    archives and the verdict is ever uploaded; no cache; and the step that signs out and deletes whatever a dead
    pair left runs `always()`, before the upload.
  * THE DRIVER: no script of the rig reads a cookie, takes a screenshot, or records a profile or a trace.

Standard library + PyYAML.
"""
from __future__ import annotations

import json
import pathlib
import re
import sys

import pytest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
RIG = ROOT / "scripts" / "proofs" / "switch-rig"
WORKFLOW = ROOT / ".github" / "workflows" / "rig-ab.yml"
sys.path.insert(0, str(RIG))
import export_rows  # noqa: E402

ENV = {"BENCH_EMAIL": "bench.member@uct.example", "BENCH_PASSWORD": "Pw/not+real 1", "BENCH_EMAIL_2": "second.member@uct.example",
       "BENCH_PASSWORD_2": 'two"quoted&odd', "PATH": "/usr/bin"}
ROW = {"run": "2026-12-21T23-52-01-123Z", "i": 7, "surface": "charts", "trigger": "typed", "sym": "BRK-B", "status": "shown", "ms": 84,
       "charts": [{"id": "sw-chart-a", "tf": "5", "key": "BRK-B_5", "ms": 84, "staged": [], "painted": "device", "join": [{"why": "forming", "tail": None, "dev": 12}]}],
       "checks": {"a": False, "b": True, "c": True, "d": True}, "why": ["5: late 84 ms"], "pass": False}


def row(**extra) -> str:
    return json.dumps({**ROW, **extra})


LEAKS = [
    ("a session cookie", row(note="uct_session=3f9a1c2b7d; Path=/; HttpOnly")),
    ("a Cookie header", row(net={"requests": [{"headers": "Cookie: uct_chart_edge=abc123def456"}]})),
    ("a Set-Cookie header", row(note="set-cookie: sid=abcdef012345; Secure")),
    ("a token in a URL", row(net={"requests": [{"url": "/api/bars/NVDA?tf=5&token=abcDEF123456"}]})),
    ("an access token field", row(access_token="ya29.a0AfH6SMBx")),
    ("a bearer header", row(note="Authorization: Bearer abc.def-ghi_123456")),
    ("a JWT", row(note="eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sflKxwRJSMeKKF2QT4fwpM")),
    ("an e-mail address", row(why=["page error: signed in as someone@gmail.com"])),
    ("a URL-encoded e-mail address", row(note="next=%2Fcharts&email=someone%40gmail.com")),
    ("the bench account's own address", row(note="bench.member@uct.example")),
    ("the bench password", row(note="Pw/not+real 1")),
    ("the second password, JSON-escaped", row(note='two"quoted&odd')),
    ("the bench password, URL-encoded", row(note="p=Pw%2Fnot%2Breal%201")),
    ("a long opaque hex token", row(note="9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08")),
    ("a long opaque token", row(note="AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrSt")),
    ("a Cloudflare clearance cookie", row(note="cf_clearance=Zk3x.9aQ-1700000000-0-150")),
]


@pytest.mark.parametrize("what,line", LEAKS, ids=[w for w, _ in LEAKS])
def test_a_result_row_holding_a_credential_shape_fails_the_check_and_is_clean_after_the_scrub(what, line):
    assert export_rows.violations(line, ENV), f"{what}: not caught"
    cleaned = export_rows.scrub(line, ENV)
    assert not export_rows.violations(cleaned, ENV), f"{what}: still there after the scrub"
    json.loads(cleaned)                      # a scrubbed row is still a row
    for secret in (ENV["BENCH_PASSWORD"], ENV["BENCH_EMAIL"], "someone@gmail.com", "abcDEF123456", "3f9a1c2b7d"):
        assert secret not in cleaned


def test_CONTROL_a_real_row_is_neither_refused_nor_changed():
    """A check that refused everything would also pass the rail above."""
    line = row()
    assert export_rows.violations(line, ENV) == []
    assert export_rows.scrub(line, ENV) == line
    # JSON literals after a credential-sounding key are data, and stay JSON
    odd = row(session=None, auth=True, sessions={"sw-chart-a": "eth"})
    assert export_rows.scrub(odd, ENV) == odd and export_rows.violations(odd, ENV) == []


def _run_folder(tmp_path, lines):
    raw = tmp_path / "raw"
    raw.mkdir()
    (raw / "results.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (raw / "summary.txt").write_text("TICKER SWEEP | seed 1 | 12 min\n", encoding="utf-8")
    return raw


def test_an_export_copies_the_allowlist_and_nothing_else(tmp_path):
    raw = _run_folder(tmp_path, [row(), row(sym="NVDA")])
    for name in ("cookies.json", "storage-state.json", "run.har", "3-NVDA-typed.cpuprofile", "trace.json", "shot.png", "device-info.json", "packs.json"):
        (raw / name).write_text('{"uct_session":"3f9a1c2b7d"}', encoding="utf-8")
    for d in ("state", "profiles", "traces", "shots", "prof-base"):
        (raw / d).mkdir()
        (raw / d / "Cookies").write_text("uct_session=3f9a1c2b7d", encoding="utf-8")
    out = tmp_path / "export"
    wrote, refused = export_rows.export(str(raw), str(out), ENV)
    assert refused == []
    assert sorted(p.name for p in out.iterdir()) == ["results.jsonl", "summary.txt"]
    assert wrote["results.jsonl"] == 2
    assert all(not export_rows.NEVER.search(n) for n in export_rows.ALLOWED)
    for bad in ("cookies.json", "storage-state.json", "x.har", "x.cpuprofile", "trace.json", "shot.png", "profile", "ledger.jsonl"):
        assert export_rows.NEVER.search(bad), bad


def test_an_export_scrubs_what_it_copies(tmp_path):
    raw = _run_folder(tmp_path, [row(), row(note="uct_session=3f9a1c2b7d"), row(why=["signed in as bench.member@uct.example"])])
    out = tmp_path / "export"
    wrote, refused = export_rows.export(str(raw), str(out), ENV)
    text = (out / "results.jsonl").read_text(encoding="utf-8")
    assert refused == [] and wrote["results.jsonl"] == 3
    assert "3f9a1c2b7d" not in text and "bench.member" not in text and text.count("[redacted]") == 2
    assert [json.loads(x)["sym"] for x in text.splitlines() if x] == ["BRK-B"] * 3


def test_THE_CHECK_DOES_NOT_TRUST_THE_SCRUB_a_file_it_could_not_clean_is_not_exported(tmp_path, monkeypatch):
    """Mutation: a scrub that does nothing. The row with the cookie must then stop the whole file, by the checker alone."""
    raw = _run_folder(tmp_path, [row(), row(note="uct_session=3f9a1c2b7d")])
    monkeypatch.setattr(export_rows, "scrub", lambda text, env=None: text)
    out = tmp_path / "export"
    wrote, refused = export_rows.export(str(raw), str(out), ENV)
    assert "results.jsonl" not in wrote and not (out / "results.jsonl").exists()
    assert refused and "line 2" in refused[0] and "3f9a1c2b7d" not in " ".join(refused)
    assert (out / "summary.txt").exists()      # the clean file beside it is still exported


def test_the_self_checks_pass():
    assert export_rows.self_check() == 0


# ── the workflow ─────────────────────────────────────────────────────────────────────────────────────────────

def _doc():
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))


def _steps(job):
    return job.get("steps") or []


def test_the_cloud_ab_runs_on_standard_runners_only_and_only_when_asked():
    doc = _doc()
    on = doc.get("on") or doc.get(True)       # PyYAML reads the bare key `on` as True
    assert set(on) == {"workflow_dispatch", "pull_request"}, set(on)
    assert on["pull_request"].get("paths"), "the pull request trigger must be path-filtered to the rig's own files"
    jobs = doc["jobs"]
    assert {"check", "plan", "build_base", "build_cand", "pair", "verdict"} <= set(jobs)
    for name, job in jobs.items():
        assert job.get("runs-on") == "ubuntu-24.04", f"{name}: runs-on {job.get('runs-on')!r} (a standard runner, named exactly)"
        assert isinstance(job.get("timeout-minutes"), (int, str)), f"{name}: no timeout"
        assert "environment" not in job, name
    # everything that measures is dispatch-only; the pull request runs the self-checks alone
    assert jobs["check"]["if"].strip() == "github.event_name == 'pull_request'"
    assert jobs["plan"]["if"].strip() == "github.event_name == 'workflow_dispatch'"
    for name in ("build_base", "build_cand", "pair", "verdict"):
        needs = jobs[name]["needs"]
        assert "plan" in ([needs] if isinstance(needs, str) else needs), f"{name} must hang off the dispatch-only plan job"
    text = WORKFLOW.read_text(encoding="utf-8")
    code = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
    assert "actions/cache" not in code, "no cache: a signed-in profile must never be restorable, and a cache is unpacked unchecked"
    assert "pull_request_target" not in code and "self-hosted" not in code and "vars." not in code


def test_the_logins_reach_one_step_and_nothing_else_does():
    doc = _doc()
    holders = []
    for name, job in doc["jobs"].items():
        assert "secrets" not in json.dumps(job.get("env") or {}), f"{name}: a job-wide env holds a secret"
        for i, step in enumerate(_steps(job)):
            blob = json.dumps(step)
            if "secrets." in blob:
                holders.append((name, step.get("name")))
                assert "secrets." not in str(step.get("run") or ""), "a secret interpolated into a shell line is printed by `set -x` and by errors"
                assert set(step.get("env") or {}) >= {"BENCH_EMAIL", "BENCH_PASSWORD"}
    assert holders == [("pair", "Run the pair (base and candidate at the same time)")], holders
    assert "secrets" not in json.dumps(doc.get("env") or {})


def test_only_the_checked_export_the_builds_and_the_verdict_are_ever_uploaded():
    doc = _doc()
    allowed = {
        "build_base": {"${{ runner.temp }}/rig-dist/dist-*.tar", "${{ runner.temp }}/rig-dist/dist-*.tar.sha256"},
        "build_cand": {"${{ runner.temp }}/rig-dist/dist-*.tar", "${{ runner.temp }}/rig-dist/dist-*.tar.sha256"},
        "pair": {"${{ runner.temp }}/rig-export/"},
        "verdict": {"${{ runner.temp }}/verdict/"},
    }
    seen = {}
    for name, job in doc["jobs"].items():
        for step in _steps(job):
            if "upload-artifact" in str(step.get("uses") or ""):
                paths = {p.strip() for p in str(step["with"]["path"]).splitlines() if p.strip()}
                seen.setdefault(name, set()).update(paths)
                assert not any(re.search(r"rig-raw|prof|cookie|\.har|trace|\$\{\{ runner\.temp \}\}/?$", p) for p in paths), (name, paths)
    assert seen == allowed, seen


def test_a_dead_pair_is_signed_out_and_its_folder_deleted_before_anything_is_uploaded():
    steps = _steps(_doc()["jobs"]["pair"])
    names = [s.get("name") or s.get("uses") for s in steps]
    run_at = names.index("Run the pair (base and candidate at the same time)")
    out_at = names.index("Sign out and delete whatever is left")
    up_at = next(i for i, s in enumerate(steps) if "upload-artifact" in str(s.get("uses") or ""))
    assert run_at < out_at < up_at, names
    out = steps[out_at]
    assert out["if"].strip() == "always()"
    assert "--signout-leftovers" in out["run"] and 'rm -rf "$RUNNER_TEMP/rig-raw"' in out["run"]
    assert "cancelled()" in steps[up_at]["if"]
    pair = (RIG / "pair.py").read_text(encoding="utf-8")
    assert "finally:" in pair and "sign_out_leftover(" in pair and "remove(profiles[side])" in pair


def test_no_script_of_the_rig_reads_a_cookie_or_records_the_screen():
    banned = re.compile(r"getCookies|getAllCookies|document\.cookie|captureScreenshot|startScreencast|Profiler\.start|Tracing\.start|HeapProfiler|"
                        r"storageState|Storage\.getCookies|\.har\b")
    scanned = 0
    for p in sorted(RIG.iterdir()):
        if p.suffix in (".mjs", ".js", ".py"):
            scanned += 1
            code = "\n".join(line for line in p.read_text(encoding="utf-8").splitlines() if not line.lstrip().startswith(("//", "#", "*", "/*")))
            hit = banned.search(code)
            if p.name == "export_rows.py":
                continue                      # it NAMES these things, to refuse them
            assert not hit, f"{p.name}: {hit.group(0) if hit else ''}"
    assert scanned >= 8, scanned
    # the driver signs in and out through the speed rig's launcher, whose close() signs out first
    sweep = (RIG / "sweep.mjs").read_text(encoding="utf-8")
    assert "from '../speed-rig/launch.mjs'" in sweep and "/api/auth/login" not in sweep
    launch = (ROOT / "scripts" / "proofs" / "speed-rig" / "launch.mjs").read_text(encoding="utf-8")
    assert "/api/auth/logout" in launch
