"""Local sharded Agent vitest runs with a coverage reconciliation, plus a related-files inner loop.

Entry points live in tools/agent_suite_lock.py (`shard-run`, `quick`); this module holds the logic.

    # FULL coverage, sharded (counts for T2 / merge only if it prints COVERAGE=FULL and RESULT=PASS):
    python tools/agent_suite_lock.py shard-run --who <you>
    # inner loop only (NEVER a substitute for the full run before T2 or merge):
    python tools/agent_suite_lock.py quick --who <you> [--since origin/master]

WHY (2026-11-28, owner): one full `vitest run $AGENT_VITEST_PATHS` holds a suite-lock slot for the whole run and
every other worker queues behind it. A sharded run cuts the SAME file set into N <= 3 parts with the same
time-balanced partition CI uses (tools/agent_vitest_shards.assign over tools/agent_vitest_shard_timings.json),
runs each part in its own vitest process, and then PROVES coverage instead of assuming it:

  * expected = `vitest list <paths> --filesOnly` of this tree (the list the CI union rail uses);
  * the plan is a partition of expected (union equal, no file twice);
  * each shard's vitest JSON report lists exactly the files that shard was given;
  * the union of the reports equals expected, and no file appears in two reports;
  * each report's numTotalTests equals the sum of its files' test results, and the printed TOTALS line is the sum
    of the shards' counts;
  * every shard exited 0 with numFailedTests == 0 and numFailedTestSuites == 0.

Any mismatch prints RECONCILE=FAIL and exits non-zero. Nothing is filtered, sampled or skipped: the only knobs are
how many processes (`--shards`) and how many forks each one gets (`--maxWorkers`), which change scheduling, not the
set of tests or their timeouts. Each shard gets its own vite cacheDir (a generated wrapper config that imports
app/vite.config.js unchanged) and its own TEMP/TMP/TMPDIR, so concurrent shards never write the same cache file.

Memory: each shard process runs in a Windows job object, so the reported peak is the whole process tree's peak
committed memory (forks included), not an estimate. Admission is guarded by free physical memory.
"""
from __future__ import annotations

import ctypes
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import threading
import time

REPO = pathlib.Path(__file__).resolve().parent.parent
#: the worktree whose tests run: this tool's own checkout unless set_target() points at another one (--tree)
TARGET = REPO
APP = REPO / "app"
sys.path.insert(0, str(REPO / "tools"))
import agent_vitest_shards as avs  # noqa: E402  (the CI partition, reused verbatim)

MAX_SHARDS = 3
#: forks one legacy full run uses: app/vite.config.js maxWorkers '50%' of the logical CPUs.
RUN_FORKS = max(1, (os.cpu_count() or 2) // 2)
#: free-RAM floor (GB) kept for the other sessions on the box, and the admission estimate per fork (GB).
RESERVE_GB = float(os.environ.get("UCT_AGENT_SHARD_RESERVE_GB") or 8)
PER_FORK_GB = float(os.environ.get("UCT_AGENT_SHARD_PER_FORK_GB") or 1.5)
CMDLINE_MAX = 30000  # CreateProcess caps a command line at 32767 chars
#: where every shard-run / small run keeps its per-shard reports (T2 evidence): <RUNS_DIR>/<who>-<yyyymmdd-hhmmss>/
RUNS_DIR = pathlib.Path(os.environ.get("UCT_AGENT_SHARD_RUNS_DIR") or
                        (r"C:\UCT\agent-shard-runs" if os.name == "nt" else tempfile.gettempdir() + "/agent-shard-runs"))
#: AUDIT condition 1 (2026-11-28): unlocked runs are capped box-wide and pinned to a light, cache-free shape
SMALL_MAX_FILES = 5
SMALL_FORKS = 2
SMALL_SLOTS = 2
#: AUDIT condition 2: the first uses of shard-run as T2 evidence each carry --compare against an unsharded run
COMPARE_REQUIRED_USES = 3
#: AUDIT T2 item 6: a shard that runs longer than this is killed and the run FAILS (never a skip); the lock's TIMEOUT_S
#: (90 min) is the queue's, this is the run's. CI's browser shard cap is 40 min for 1/12 of the set at 2 forks.
SHARD_TIMEOUT_S = int(os.environ.get("UCT_AGENT_SHARD_TIMEOUT_S") or 75 * 60)
TIMEOUT_RC = 124


def _say(msg: str) -> None:
    print(msg, flush=True)  # flushed: callers pipe this through tail/grep while shards run


# --------------------------------------------------------------------------- the file set
def set_target(root) -> None:
    """Run another worktree's tests (its app/, its agent-ci.yml path list, its shard timings, its git history)
    with this copy of the runner, so a worker can adopt it before its branch carries the tool."""
    global TARGET, APP
    root = pathlib.Path(root).resolve()
    if root.name == "app":
        root = root.parent
    if not (root / "app" / "vite.config.js").is_file():
        raise SystemExit(f"--tree {root}: no app/vite.config.js there")
    if not (root / "app" / "node_modules" / "vitest" / "vitest.mjs").is_file():
        raise SystemExit(f"--tree {root}: app/node_modules has no vitest (install it there first)")
    TARGET, APP = root, root / "app"


def agent_paths() -> list:
    """AGENT_VITEST_PATHS from .github/workflows/agent-ci.yml: the one list the CI shards and union rail use."""
    text = (TARGET / ".github" / "workflows" / "agent-ci.yml").read_text(encoding="utf-8")
    try:  # the workflow-level env value exactly as Actions reads it, so a reflowed (multi-line) value keeps every path
        import yaml
        v = ((yaml.safe_load(text) or {}).get("env") or {}).get("AGENT_VITEST_PATHS")
        if not isinstance(v, str) or not v.split():
            raise SystemExit("AGENT_VITEST_PATHS not found in agent-ci.yml's workflow env")
        return v.split()
    except ImportError:  # no PyYAML: the one-line form only; a block scalar (| or >) is refused, never half-read
        m = re.search(r"^\s+AGENT_VITEST_PATHS:\s*(.+)$", text, re.M)
        if not m or m.group(1).strip()[:1] in ("|", ">", "'", '"'):
            raise SystemExit("AGENT_VITEST_PATHS is not a one-line plain value in agent-ci.yml (install PyYAML)")
        return m.group(1).split()


def vitest_cmd() -> list:
    return ["node", str(APP / "node_modules" / "vitest" / "vitest.mjs")]


#: AUDIT-1 item 6: vite's default "bundle" config loader writes the bundled config to <nearest node_modules>/.vite-temp
#: (app/node_modules/.vite-temp for app/vite.config.js) and deletes it again. "native" imports the config file with
#: Node directly (app/package.json is "type": "module"): the same config object, and no file is written anywhere.
#: Every small / shard-run vitest call passes it; tests/test_agent_suite_shards.py proves it on a real run.
NATIVE_CONFIG = "--configLoader=native"


def list_files(paths: list) -> list:
    out = subprocess.run(vitest_cmd() + ["list", *paths, "--filesOnly", "--no-cache", NATIVE_CONFIG], cwd=APP, capture_output=True,
                         text=True, encoding="utf-8", errors="replace")
    if out.returncode != 0:
        raise SystemExit("vitest list failed:\n" + out.stdout[-2000:] + out.stderr[-2000:])
    return avs.read_files_list(out.stdout)


def plan_shards(files: list, n: int) -> list:
    timings, _errors = avs.read_timings_with_fallback(TARGET / avs.TIMINGS_FILE, REPO / avs.TIMINGS_FILE)
    return avs.assign(files, timings, n)


def split_forks(total: int, n: int) -> list:
    base, extra = divmod(max(total, n), n)
    return [base + (1 if i < extra else 0) for i in range(n)]


# --------------------------------------------------------------------------- Windows memory accounting
class _MemStat(ctypes.Structure):
    _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong)] + \
               [(n, ctypes.c_ulonglong) for n in ("total", "avail", "tpf", "apf", "tv", "av", "aev")]


def free_gb() -> float:
    if os.name != "nt":
        try:
            for line in open("/proc/meminfo"):
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) / 2**20
        except OSError:
            pass
        return float("inf")
    m = _MemStat()
    m.dwLength = ctypes.sizeof(_MemStat)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
    return m.avail / 2**30


class _Job:
    """A Windows job object around one shard's process tree; peak() = the tree's peak committed bytes."""

    def __init__(self):
        self.h = None
        if os.name == "nt":
            k = ctypes.windll.kernel32
            k.CreateJobObjectW.restype = ctypes.c_void_p
            self.h = k.CreateJobObjectW(None, None)

    def add(self, pid: int) -> bool:
        if not self.h:
            return False
        k = ctypes.windll.kernel32
        k.OpenProcess.restype = ctypes.c_void_p
        ph = k.OpenProcess(0x0101, False, pid)  # PROCESS_SET_QUOTA | PROCESS_TERMINATE
        ok = bool(ph) and bool(k.AssignProcessToJobObject(ctypes.c_void_p(self.h), ctypes.c_void_p(ph)))
        if ph:
            k.CloseHandle(ctypes.c_void_p(ph))
        return ok

    def terminate(self, code: int = 124) -> bool:
        """Kill the whole shard tree (vitest and its forks) — the per-shard wall timeout."""
        return bool(self.h) and bool(ctypes.windll.kernel32.TerminateJobObject(ctypes.c_void_p(self.h), code))

    def peak_gb(self):
        if not self.h:
            return None
        buf = (ctypes.c_ubyte * 144)()  # JOBOBJECT_EXTENDED_LIMIT_INFORMATION (x64: 144 bytes)
        if not ctypes.windll.kernel32.QueryInformationJobObject(ctypes.c_void_p(self.h), 9, buf, 144, None):
            return None
        return round(int.from_bytes(bytes(buf[136:144]), "little") / 2**30, 2)  # PeakJobMemoryUsed


# --------------------------------------------------------------------------- running
def _shard_env(d: pathlib.Path) -> dict:
    env = dict(os.environ)
    (d / "tmp").mkdir(parents=True, exist_ok=True)
    for k in ("TEMP", "TMP", "TMPDIR"):
        env[k] = str(d / "tmp")
    return env


def shard_config(d: pathlib.Path, cache_dir: pathlib.Path) -> pathlib.Path:
    """A wrapper vitest config for one shard: app/vite.config.js unchanged, plus its own `cacheDir`.

    vite.config.js is imported natively (app/package.json is "type": "module"), so its import.meta.url and its plugin
    imports resolve exactly as in a plain run; only `root` (pinned to app/) and `cacheDir` are added."""
    cfg = d / "vitest.shard.config.mjs"
    cfg.write_text("import base from %s\nexport default { ...base, root: %s, cacheDir: %s }\n" % (
        json.dumps((APP / "vite.config.js").as_uri()), json.dumps(APP.as_posix()), json.dumps(cache_dir.as_posix())),
        encoding="utf-8")
    return cfg


def cache_root(who: str) -> pathlib.Path:
    """Persistent per-(worktree, worker) cache root, so a shard keeps vitest's duration history between runs
    without ever sharing a cache file with another concurrent process."""
    import hashlib
    key = hashlib.sha1(str(APP).lower().encode()).hexdigest()[:10]
    return pathlib.Path(tempfile.gettempdir()) / "uct-agent-shards" / "cache" / f"{_safe(who)}-{key}"


def _safe(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", s)


def run_id(who: str, kind: str = "") -> str:
    """<who>[-kind]-<yyyymmdd-hhmmss>-<pid>-<random>: unique beyond the second and across processes."""
    import secrets
    return "-".join(x for x in (_safe(who), kind, time.strftime("%Y%m%d-%H%M%S"), str(os.getpid()),
                                secrets.token_hex(3)) if x)


def new_workdir(workdir=None, kind: str = "", who: str = "run") -> pathlib.Path:
    """A fresh run directory; an existing --workdir is refused (its old reports would read as this run's)."""
    wd = pathlib.Path(workdir) if workdir else RUNS_DIR / run_id(who, kind)
    if wd.exists():
        raise SystemExit(f"workdir {wd} already exists; pass a new one (old reports would read as this run's)")
    wd.mkdir(parents=True)
    return wd


def tree_hash(root=None) -> str:
    """The git tree of the worktree AS IT IS ON DISK (tracked + untracked, not ignored), via a throwaway index:
    two runs with the same hash ran the same sources. --compare refuses reports whose hashes differ."""
    root = pathlib.Path(root or TARGET)
    import shutil
    real = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-path", "index"], cwd=root,
                          capture_output=True, text=True).stdout.strip()
    with tempfile.TemporaryDirectory() as td:
        idx = pathlib.Path(td) / "index"
        if real and pathlib.Path(real).is_file():
            shutil.copyfile(real, idx)  # a copy of the real index: its stat cache makes `add -A` fast; never written
        env = dict(os.environ, GIT_INDEX_FILE=str(idx))
        if not idx.exists():  # no index yet: start from HEAD's tree, or from empty in a repo with no commit
            subprocess.run(["git", "read-tree", "HEAD"], cwd=root, env=env, capture_output=True)
        for cmd in (["git", "add", "-A", "--", "."], ["git", "write-tree"]):
            r = subprocess.run(cmd, cwd=root, env=env, capture_output=True, text=True)
            if r.returncode != 0:
                raise SystemExit(f"tree hash: {' '.join(cmd)} failed: {r.stderr.strip()[:300]}")
        return r.stdout.strip()


def run_shards(shard_args: list, forks: list, workdir: pathlib.Path, caches: pathlib.Path, log=None) -> list:
    """Run len(shard_args) vitest processes at once. Returns one result dict per shard."""
    log = log or _say
    results = [None] * len(shard_args)
    procs = []
    below_normal = 0x4000 if os.name == "nt" else 0
    for i, args in enumerate(shard_args):
        d = workdir / f"shard-{i + 1}"
        d.mkdir(parents=True, exist_ok=True)
        js = d / "report.json"
        if js.exists():
            js.unlink()  # a stale report must never be read as this run's
        cfg = shard_config(d, caches / f"{len(shard_args)}x-shard-{i + 1}")
        cmd = vitest_cmd() + ["run", *args, f"--config={cfg}", NATIVE_CONFIG, f"--maxWorkers={forks[i]}", "--reporter=dot",
                              "--reporter=json", f"--outputFile.json={js}"]
        if len(subprocess.list2cmdline(cmd)) > CMDLINE_MAX:
            raise SystemExit(f"shard {i + 1}: command line too long; use more shards")
        logf = open(d / "vitest.log", "w", encoding="utf-8", errors="replace")
        job = _Job()
        t0 = time.time()
        p = subprocess.Popen(cmd, cwd=APP, env=_shard_env(d), stdout=logf, stderr=subprocess.STDOUT,
                             creationflags=below_normal)
        in_job = job.add(p.pid)
        procs.append((i, p, job, t0, logf, js, in_job))
        log(f"[shard-run] shard {i + 1}/{len(shard_args)} pid={p.pid} forks={forks[i]} log={d / 'vitest.log'}")
    samples = [free_gb()]
    done = threading.Event()

    def sampler():
        while not done.wait(5):
            samples.append(free_gb())
    threading.Thread(target=sampler, daemon=True).start()
    def waiter(i, p, job, t0, logf, js, in_job):
        try:
            rc = p.wait(timeout=SHARD_TIMEOUT_S)  # each shard is waited on by its own thread, so its wall is its own
        except subprocess.TimeoutExpired:
            log(f"[shard-run] shard {i + 1} exceeded the {SHARD_TIMEOUT_S}s shard timeout: killing its tree; the run FAILS")
            if not job.terminate(TIMEOUT_RC):
                p.kill()
            p.wait()
            rc = TIMEOUT_RC
        wall = time.time() - t0
        logf.close()
        results[i] = {"shard": i + 1, "rc": rc, "wall_s": round(wall, 1), "report": str(js),
                      "peak_commit_gb": job.peak_gb() if in_job else None, "forks": forks[i]}
        log(f"[shard-run] shard {i + 1} exit={rc} wall={wall:.0f}s peak_commit={results[i]['peak_commit_gb']}GB")
    threads = [threading.Thread(target=waiter, args=t) for t in procs]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    done.set()
    for r in results:
        r["min_free_gb"] = round(min(samples), 2)
    return results


# --------------------------------------------------------------------------- reconciliation
def _rel(name: str) -> str:
    return avs.norm(name)


def reconcile(expected: list, plan: list, reports: list) -> dict:
    """Pure: expected file list, the shard plan, and each shard's parsed vitest JSON (None = missing).

    Returns {"ok": bool, "errors": [...], "totals": {...}, "per_shard": [...], "files": {file: tests}}."""
    errors = []
    exp = set(expected)
    planned = [f for b in plan for f in b]
    if set(planned) != exp:
        errors.append(f"plan union != expected: missing {sorted(exp - set(planned))[:5]} extra {sorted(set(planned) - exp)[:5]}")
    if len(planned) != len(set(planned)):
        errors.append("plan assigns a file to more than one shard")
    where, per_file, per_shard = {}, {}, []
    totals = {"files": 0, "tests": 0, "passed": 0, "failed": 0, "skipped": 0, "todo": 0, "failed_suites": 0}
    for i, (assigned, rep) in enumerate(zip(plan, reports)):
        if rep is None:
            errors.append(f"shard {i + 1}: no JSON report")
            per_shard.append(None)
            continue
        ran = [_rel(t["name"]) for t in rep.get("testResults", [])]
        for f in ran:
            where.setdefault(f, []).append(i + 1)
        if sorted(ran) != sorted(assigned):
            errors.append(f"shard {i + 1}: ran {len(ran)} files, assigned {len(assigned)}; "
                          f"missing {sorted(set(assigned) - set(ran))[:5]} extra {sorted(set(ran) - set(assigned))[:5]}")
        counted = 0
        for t in rep.get("testResults", []):
            n = len(t.get("assertionResults", []))
            per_file[_rel(t["name"])] = n
            counted += n
        s = {"files": len(ran), "tests": rep.get("numTotalTests", 0), "passed": rep.get("numPassedTests", 0),
             "failed": rep.get("numFailedTests", 0), "skipped": rep.get("numPendingTests", 0),
             "todo": rep.get("numTodoTests", 0), "failed_suites": rep.get("numFailedTestSuites", 0)}
        if counted != s["tests"]:
            errors.append(f"shard {i + 1}: numTotalTests {s['tests']} != sum of per-file results {counted}")
        if s["passed"] + s["failed"] + s["skipped"] + s["todo"] != s["tests"]:
            errors.append(f"shard {i + 1}: passed+failed+skipped+todo != numTotalTests")
        if s["failed"] or s["failed_suites"]:
            errors.append(f"shard {i + 1}: {s['failed']} failed tests, {s['failed_suites']} failed files")
        per_shard.append(s)
        for k in totals:
            totals[k] += s[k]
    ran_all = set(where)
    if ran_all != exp:
        errors.append(f"union of reports != expected: missing {sorted(exp - ran_all)[:5]} extra {sorted(ran_all - exp)[:5]}")
    dupes = sorted(f for f, s in where.items() if len(s) > 1)
    if dupes:
        errors.append(f"files run by more than one shard: {dupes[:5]}")
    if totals["files"] != len(exp):
        errors.append(f"TOTALS files {totals['files']} != expected {len(exp)}")
    if sum(per_file.values()) != totals["tests"]:
        errors.append("TOTALS tests != sum of per-file tests")
    return {"ok": not errors, "errors": errors, "totals": totals, "per_shard": per_shard, "files": per_file}


def test_statuses(reports: list) -> dict:
    """{(file, full test name, occurrence): status} over vitest JSON reports (occurrence disambiguates repeated names)."""
    out = {}
    for rep in reports:
        for t in (rep or {}).get("testResults", []):
            f, seen = _rel(t["name"]), {}
            for a in t.get("assertionResults", []):
                name = a.get("fullName") or " > ".join([*a.get("ancestorTitles", []), a.get("title", "")])
                k = seen[name] = seen.get(name, 0) + 1
                out[(f, name, k)] = a.get("status")
    return out


def compare_to(per_file: dict, other_report: dict, reports=None) -> list:
    """A sharded run vs an unsharded vitest JSON of the same tree: [] when per-file counts, the set of tests, and each
    test's status (so the passed set and the failed set) are identical."""
    other = {_rel(t["name"]): len(t.get("assertionResults", [])) for t in other_report.get("testResults", [])}
    diffs = [f"{f}: sharded {per_file.get(f)} tests vs single {other.get(f)}"
             for f in sorted(set(per_file) | set(other)) if per_file.get(f) != other.get(f)]
    if reports is not None:
        mine, theirs = test_statuses(reports), test_statuses([other_report])
        for k in sorted(set(mine) | set(theirs)):
            if mine.get(k) != theirs.get(k):
                diffs.append(f"{k[0]} :: {k[1]}: sharded {mine.get(k)} vs single {theirs.get(k)}")
    return diffs


TIMEOUT_MSG = re.compile(r"(?:Test|Hook) timed out in [0-9]+ ?ms")  # vitest's own wording


def timed_out(reports: list) -> list:
    """Files with a test that failed on a timeout: re-run alone before calling it a regression."""
    out = set()
    for rep in reports:
        for t in (rep or {}).get("testResults", []):
            msgs = [m for a in t.get("assertionResults", []) if a.get("status") == "failed"
                    for m in a.get("failureMessages", [])] + [t.get("message") or ""]
            # vitest's own wording only ("Test timed out in 30000ms", "Hook timed out in ..."): a failure message that
            # merely QUOTES source containing setTimeout must not read as a timeout (seen 11-28, agentPeriodSort)
            if any(TIMEOUT_MSG.search(m or "") for m in msgs):
                out.add(_rel(t["name"]))
    return sorted(out)


def timeout_hint(files: list, who: str, log) -> None:
    for f in files:
        log(f"  HINT timeout in {f}: re-run it ALONE before classifying it (a starved fork times out too): "
            f"python tools/agent_suite_lock.py small --who {who} -- {f}")


def t2_verdict(full: bool, compare_ok: bool, compared_uses) -> str:
    """OK = this run is T2 evidence; NEEDS-COMPARE = full and green, but the first-uses rule wants --compare;
    NO = not full coverage or not green. A missing/unreadable history counts as 0 uses (stricter, never looser)."""
    if not full:
        return "NO"
    if compare_ok or (compared_uses or 0) >= COMPARE_REQUIRED_USES:
        return "OK"
    return "NEEDS-COMPARE"


def load_compare(path, tree: str) -> tuple:
    """(the unsharded run's merged report, None) or (None, why). `path` is the workdir (or its summary.json) of a
    `shard-run --shards 1` of the SAME tree; a bare vitest JSON carries no tree and is refused."""
    p = pathlib.Path(path)
    summ = _load(p / "summary.json" if p.is_dir() else p)
    if not summ or "tree" not in summ or "results" not in summ:
        return None, f"--compare {path}: not a shard-run workdir/summary.json (a bare vitest JSON has no tree hash)"
    if summ.get("shards") != 1:
        return None, f"--compare {path}: that run had {summ.get('shards')} shards; compare against an UNSHARDED run (--shards 1)"
    if summ["tree"] != tree:
        return None, f"--compare {path}: tree {summ['tree'][:12]} != this run's {tree[:12]} (different sources)"
    reps = [_load(r["report"]) for r in summ["results"]]
    if any(r is None for r in reps):
        return None, f"--compare {path}: its report.json is missing"
    return {"testResults": [t for r in reps for t in r.get("testResults", [])]}, None


def _load(p):
    try:
        return json.loads(pathlib.Path(p).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def shard_run(who: str, n: int, forks_total: int, paths=None, workdir=None, compare=None, log=None,
              compared_uses=None) -> tuple:
    """The full-coverage sharded run. Caller holds the suite-lock slot(s). Returns (exit code, summary dict).
    compared_uses: how many earlier shard-runs passed --compare (from the lock history), for AUDIT's first-uses rule."""
    log = log or _say
    if not 1 <= n <= MAX_SHARDS:
        raise SystemExit(f"--shards must be 1..{MAX_SHARDS}")
    floor = 1 if paths else 30  # the CI union rail's floor, for the default (full) set
    paths = paths or agent_paths()
    t0 = time.time()
    expected = list_files(paths)
    if len(expected) < floor:
        log(f"RECONCILE=FAIL fewer than {floor} test files listed ({len(expected)})")
        return 1, {}
    plan = plan_shards(expected, n)
    # one shard runs the original paths (the file list would overflow the command line); N>1 run their file lists
    shard_args = [paths] if n == 1 else plan
    forks = split_forks(forks_total, n)
    wd = new_workdir(workdir, "", who)
    tree0 = tree_hash()
    (wd / "expected.txt").write_text("\n".join(expected) + "\n", encoding="utf-8")
    for i, b in enumerate(plan):
        (wd / f"shard-{i + 1}.files").write_text("\n".join(b) + "\n", encoding="utf-8")
    log(f"[shard-run] MODE={'sharded-full' if n > 1 else 'unsharded-full'} shards={n} forks={forks} "
        f"files={len(expected)} plan={[len(b) for b in plan]} tree={tree0[:12]} workdir={wd}")
    res = run_shards(shard_args, forks, wd, cache_root(who), log=log)
    reports = [_load(r["report"]) for r in res]
    rec = reconcile(expected, plan, reports)
    nonzero = [r["shard"] for r in res if r["rc"] != 0]
    if nonzero:
        rec["errors"].append(f"shards exited non-zero: {nonzero}")
        rec["ok"] = False
    tree1 = tree_hash()
    if tree1 != tree0:
        rec["errors"].append(f"the worktree changed during the run (tree {tree0[:12]} -> {tree1[:12]})")
        rec["ok"] = False
    if compare:
        other, why = load_compare(compare, tree0)
        diffs = [why] if why else compare_to(rec["files"], other, reports)
        log(f"[shard-run] COMPARE vs {compare}: "
            f"{'IDENTICAL per-file counts, test set and pass/fail sets' if not diffs else str(len(diffs)) + ' differences'}")
        for d in diffs[:20]:
            log("  " + d)
        if diffs:
            rec["errors"].append("the run differs from --compare (counts, test set or pass/fail)")
            rec["ok"] = False
    wall = time.time() - t0
    t = rec["totals"]
    peaks = [r["peak_commit_gb"] for r in res if r["peak_commit_gb"] is not None]
    for i, s in enumerate(rec["per_shard"]):
        if s:
            log(f"  shard {i + 1}: files={s['files']} tests={s['tests']} passed={s['passed']} failed={s['failed']} "
                f"skipped={s['skipped']} todo={s['todo']} wall={res[i]['wall_s']}s peak_commit={res[i]['peak_commit_gb']}GB")
    log(f"TOTALS files={t['files']}/{len(expected)} tests={t['tests']} passed={t['passed']} failed={t['failed']} "
        f"skipped={t['skipped']} todo={t['todo']} failed_suites={t['failed_suites']}")
    for e in rec["errors"]:
        log("  ERROR " + e)
    timeout_hint(timed_out(reports), who, log)
    log(f"[shard-run] per-shard reports kept at {wd}\\shard-<k>\\report.json (+ vitest.log, shard-<k>.files, "
        f"expected.txt, summary.json)")
    full = rec["ok"] and floor == 30
    compare_ok = bool(compare) and rec["ok"]
    t2 = t2_verdict(full, compare_ok, compared_uses)
    if t2 == "NEEDS-COMPARE":
        log(f"[shard-run] T2 FIRST-USES RULE: {compared_uses or 0}/{COMPARE_REQUIRED_USES} compared runs on record; "
            f"until {COMPARE_REQUIRED_USES}, a shard-run is T2 evidence only WITH --compare <the workdir of an "
            f"unsharded run of the same tree: shard-run --shards 1>")
    log(f"RECONCILE={'OK' if rec['ok'] else 'FAIL'} "
        f"COVERAGE={'FULL' if full else ('PATHS-ONLY (explicit --paths, not the full Agent set)' if rec['ok'] else 'UNPROVEN')} "
        f"RESULT={'PASS' if rec['ok'] else 'FAIL'} T2={t2} tree={tree0[:12]} wall={wall:.0f}s "
        f"sum_peak_commit={round(sum(peaks), 2)}GB "
        f"min_free={res[0]['min_free_gb']}GB")
    summary = {"who": who, "shards": n, "forks": forks, "wall_s": round(wall, 1), "workdir": str(wd),
               "tree": tree0, "full": full, "compare": compare, "compare_ok": compare_ok, "t2": t2, "totals": t,
               "peak_commit_gb": peaks, "results": res,
               "reconcile": {k: v for k, v in rec.items() if k != "files"}}
    (wd / "summary.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    return (0 if rec["ok"] else 1), summary


QUICK_BANNER = ("MODE=related-only COVERAGE=PARTIAL - inner loop only; does NOT count as the full run required "
                "before T2 or merge (run `shard-run`, or the full `run`, for that)")
QUICK_LAST_LINE = "NOT T2 EVIDENCE: quick is COVERAGE=PARTIAL (related files only); T2/merge needs shard-run or run"


def merge_base(since: str) -> str:
    r = subprocess.run(["git", "merge-base", since, "HEAD"], cwd=TARGET, capture_output=True, text=True)
    if r.returncode != 0 or not r.stdout.strip():
        raise SystemExit(f"git merge-base {since} HEAD failed: {r.stderr.strip()}")
    return r.stdout.strip()


def quick(who: str, since: str, paths=None, acquire_slot=None, release=None, acquire_small=None, log=None) -> int:
    """Inner loop: the Agent test files that import (directly or transitively) a file changed since the merge-base
    with `since`, committed or not (vitest `--changed`, intersected with the Agent path filters). NOT full coverage.
    A change to a force-rerun trigger (vite config, package.json, setup files) makes vitest select everything."""
    log = log or _say
    paths = paths or agent_paths()
    base = merge_base(since)
    log(f"[quick] {QUICK_BANNER}")
    t0 = time.time()
    lst = subprocess.run(vitest_cmd() + ["list", *paths, f"--changed={base}", "--filesOnly", "--passWithNoTests", "--no-cache"],
                         cwd=APP, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if lst.returncode != 0:
        log(lst.stdout[-2000:] + lst.stderr[-2000:])
        raise SystemExit("[quick] vitest list --changed failed")
    sel = avs.read_files_list(lst.stdout)
    t_sel = time.time() - t0
    log(f"[quick] since={since} (merge-base {base[:10]}) selected {len(sel)} Agent test files in {t_sel:.0f}s")
    if not sel:
        log(f"[quick] nothing to run. {QUICK_BANNER}")
        log(QUICK_LAST_LINE)
        return 0
    slot = None
    if len(sel) <= SMALL_MAX_FILES:
        log(f"[quick] {len(sel)} files <= {SMALL_MAX_FILES}: a small run (box-wide small-run cap, {SMALL_FORKS} forks)")
        slot, forks = (acquire_small() if acquire_small else None), SMALL_FORKS
    else:
        log(f"[quick] {len(sel)} files > {SMALL_MAX_FILES}: taking a suite-lock slot")
        slot, forks = (acquire_slot() if acquire_slot else None), RUN_FORKS
    t1 = time.time()
    try:
        args = sel if len(" ".join(sel)) < CMDLINE_MAX - 2000 else [*paths, f"--changed={base}"]
        rc = subprocess.call(vitest_cmd() + ["run", *args, f"--maxWorkers={forks}", "--no-cache", "--reporter=dot"],
                             cwd=APP, creationflags=0x4000 if os.name == "nt" else 0)
    finally:
        if slot is not None and release is not None:
            release(slot)
    log(f"[quick] exit={rc} select={t_sel:.0f}s run={time.time() - t1:.0f}s total={time.time() - t0:.0f}s "
        f"files={len(sel)}. {QUICK_BANNER}")
    if rc != 0:
        log("  HINT a timeout red here: re-run that file ALONE (`small`) before classifying it")
    log(QUICK_LAST_LINE)
    return rc


def small_cmd(selected: list, cfg, js) -> list:
    return vitest_cmd() + ["run", *selected, f"--config={cfg}", NATIVE_CONFIG, f"--maxWorkers={SMALL_FORKS}", "--no-cache",
                           "--reporter=default", "--reporter=json", f"--outputFile.json={js}"]


def small(who: str, filters: list, log=None) -> tuple:
    """An unlocked targeted run: <= SMALL_MAX_FILES test files, --maxWorkers=SMALL_FORKS, --no-cache (writes nothing
    under node_modules). The caller holds one of SMALL_SLOTS box-wide small-run tickets. Returns (exit code, files)."""
    log = log or _say
    if not filters:
        raise SystemExit("small needs test file paths after --")
    bad = [f for f in filters if f.startswith("-")]
    if bad:
        raise SystemExit(f"small takes test file paths only (workers, cache and reporters are fixed): {bad}")
    files = [avs.norm(f) for f in filters]
    not_tests = [f for f in files if not avs.TEST_PATH.match(f) or not (APP / f).is_file()]
    if not_tests:
        raise SystemExit(f"small: not existing test files (paths are relative to app/): {not_tests}")
    files = sorted(set(files))
    # vitest's positional filter is a substring match: list what these filters really select
    lst = subprocess.run(vitest_cmd() + ["list", *files, "--filesOnly", "--no-cache", NATIVE_CONFIG], cwd=APP, capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    if lst.returncode != 0:
        raise SystemExit(f"small: `vitest list` failed, so the real selection is unknown; refusing:\n"
                         f"{(lst.stdout + lst.stderr)[-1500:]}")
    selected = avs.read_files_list(lst.stdout)
    if not selected:
        raise SystemExit(f"small: vitest selects 0 files for {files}; refusing")
    if len(selected) > SMALL_MAX_FILES:
        raise SystemExit(f"small: {len(selected)} files selected > {SMALL_MAX_FILES}; use `run` or `shard-run` "
                         f"(the lock) for that: {selected[:8]}")
    wd = new_workdir(None, "small", who)
    js = wd / "report.json"
    # the shard wrapper config: vite's cacheDir lives in this run's own directory, --no-cache keeps vitest's results
    # cache off and NATIVE_CONFIG keeps the config loader's temp file out of node_modules/.vite-temp, so nothing is
    # written under node_modules
    cfg = shard_config(wd, wd / "vite-cache")
    log(f"[small] {len(selected)} files, --maxWorkers={SMALL_FORKS} --no-cache, own cacheDir, report {js}")
    rc = subprocess.call(small_cmd(selected, cfg, js), cwd=APP, env=_shard_env(wd),
                         creationflags=0x4000 if os.name == "nt" else 0)
    rep = _load(js)
    if rep is not None:
        t = timed_out([rep])
        for f in t:
            log(f"  HINT timeout in {f}: re-run it alone (small with that one file) before classifying it")
    log(f"[small] exit={rc} files={len(selected)} MODE=targeted COVERAGE=PARTIAL (not T2 evidence)")
    return rc, selected
