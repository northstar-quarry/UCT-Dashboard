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

# ⛔ No credential-shaped LITERAL lives in this file or in export_rows.py: every fixture is built at run time
# (export_rows.sample_leaks), because gitleaks and tools/secret_scrub.py scan both files like any other.
ENV = export_rows.SAMPLE_ENV
LEAKS = export_rows.sample_leaks()
COOKIE_ROW = dict(LEAKS)["a session cookie"]
COOKIE_VALUE = COOKIE_ROW.split("=", 1)[1].split(";", 1)[0]
ROW = json.loads(export_rows.SAMPLE_CLEAN[0])


def row(**extra) -> str:
    return json.dumps({**ROW, **extra})


@pytest.mark.parametrize("what,line", LEAKS, ids=[w for w, _ in LEAKS])
def test_a_result_row_holding_a_credential_shape_fails_the_check_and_is_clean_after_the_scrub(what, line):
    assert export_rows.violations(line, ENV), f"{what}: not caught"
    cleaned = export_rows.scrub(line, ENV)
    assert not export_rows.violations(cleaned, ENV), f"{what}: still there after the scrub"
    json.loads(cleaned)                      # a scrubbed row is still a row
    for secret in (ENV["PROOF_PASSWORD"], ENV["PROOF_EMAIL"], COOKIE_VALUE):
        assert secret not in cleaned


def test_the_fixtures_are_the_shapes_they_claim_and_no_literal_of_them_is_in_the_source():
    """18 shapes, each caught by name; and neither source file holds one (the repository's own scanner, on both)."""
    assert len(LEAKS) >= 16 and len(COOKIE_VALUE) >= 16
    kinds = {what: export_rows.violations(line, ENV) for what, line in LEAKS}
    assert any("secret_scrub:session-cookie" in v for v in kinds.values())
    assert "jwt" in kinds["a JWT"] and "email" in kinds["an e-mail address"]
    import secret_scrub
    for f in (pathlib.Path(__file__), RIG / "export_rows.py"):
        assert secret_scrub.scan_text(f.read_text(encoding="utf-8")) == [], f.name


def test_CONTROL_a_real_row_is_neither_refused_nor_changed():
    """A check that refused everything would also pass the rail above."""
    line = row()
    assert export_rows.violations(line, ENV) == []
    assert export_rows.scrub(line, ENV) == line
    for clean in export_rows.SAMPLE_CLEAN:
        assert export_rows.violations(clean, ENV) == [] and export_rows.scrub(clean, ENV) == clean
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
        (raw / name).write_text(COOKIE_ROW, encoding="utf-8")
    for d in ("state", "profiles", "traces", "shots", "prof-base"):
        (raw / d).mkdir()
        (raw / d / "Cookies").write_text(COOKIE_ROW, encoding="utf-8")
    out = tmp_path / "export"
    wrote, refused = export_rows.export(str(raw), str(out), ENV)
    assert refused == []
    assert sorted(p.name for p in out.iterdir()) == ["results.jsonl", "summary.txt"]
    assert wrote["results.jsonl"] == 2
    assert all(not export_rows.NEVER.search(n) for n in export_rows.ALLOWED)
    for bad in ("cookies.json", "storage-state.json", "x.har", "x.cpuprofile", "trace.json", "shot.png", "profile", "ledger.jsonl"):
        assert export_rows.NEVER.search(bad), bad


def test_an_export_scrubs_what_it_copies(tmp_path):
    raw = _run_folder(tmp_path, [row(), COOKIE_ROW, row(why=["signed in as " + ENV["PROOF_EMAIL"]])])
    out = tmp_path / "export"
    wrote, refused = export_rows.export(str(raw), str(out), ENV)
    text = (out / "results.jsonl").read_text(encoding="utf-8")
    assert refused == [] and wrote["results.jsonl"] == 3
    assert COOKIE_VALUE not in text and "bench.member" not in text and text.count("[redacted]") == 2
    assert [json.loads(x)["sym"] for x in text.splitlines() if x] == ["BRK-B", "NVDA", "BRK-B"]


def test_THE_CHECK_DOES_NOT_TRUST_THE_SCRUB_a_file_it_could_not_clean_is_not_exported(tmp_path, monkeypatch):
    """Mutation: a scrub that does nothing. The row with the cookie must then stop the whole file, by the checker alone."""
    raw = _run_folder(tmp_path, [row(), COOKIE_ROW])
    monkeypatch.setattr(export_rows, "scrub", lambda text, env=None: text)
    out = tmp_path / "export"
    wrote, refused = export_rows.export(str(raw), str(out), ENV)
    assert "results.jsonl" not in wrote and not (out / "results.jsonl").exists()
    assert refused and "line 2" in refused[0] and COOKIE_VALUE not in " ".join(refused)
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
    # every job that exports or stamps (export_rows.py) has the repository's one scrubber on disk: it is required there
    for name, job in jobs.items():
        runs = " ".join(str(st.get("run") or "") for st in _steps(job))
        if any(x in runs for x in ("pair.py", "export_rows.py", "plan_ab.py --stamp", "test_switch_rig_scrub.py")):
            sparse = next(str(st["with"].get("sparse-checkout") or "") for st in _steps(job) if "actions/checkout" in str(st.get("uses") or ""))
            assert "tools/secret_scrub.py" in sparse, f"{name}: its sparse checkout leaves out tools/secret_scrub.py"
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
