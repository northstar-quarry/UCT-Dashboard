"""`tools/build_heap.py`: one frontend heap cap across every build, and a CI alarm before Railway OOMs.

Mutation proof (each run 2026-11-28 before calling these done):
    1. `one_value` returns the first value without comparing  -> test_files_that_disagree_are_refused RED
    2. `values` accepts a file with no flag                     -> test_a_file_without_the_flag_is_refused RED
    3. `headroom` compares against the cap, not cap*fraction    -> test_a_build_near_the_cap_fails RED
    4. `peak_live_mb` returns 0 when no full GC is in the log   -> test_a_log_without_the_preload_is_refused RED
    5. one real build file's cap edited back to 4096            -> test_the_repo_has_one_cap RED
    6. `peak_live_mb` takes the FIRST value, not the largest    -> test_the_largest_live_value_wins_across_processes RED
    7. `_MC` loses its line anchor (any "N MB" counts)          -> test_a_line_that_is_not_the_preloads_is_ignored RED
    8. (2026-11-29) the preload reads the heap in its async GC observer (master's)
                                                                -> test_the_preload_reads_the_heap_v8_left_after_the_gc_not_later RED
"""
import shutil
from pathlib import Path

import pytest

from tools import build_heap as bh

ROOT = Path(__file__).resolve().parents[1]


def _gc_log(*live_mb: float) -> str:
    # tools/trace_gc_preload.cjs's shape: one line per major GC, from several build processes.
    lines = [f"major-gc live {live:.1f} MB pid {2041 + i % 2}" for i, live in enumerate(live_mb)]
    return "\n".join(lines) + "\n"


def _copy(tmp_path: Path) -> Path:
    for rel in bh.BUILD_FILES:
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / rel, tmp_path / rel)
    return tmp_path


def test_the_repo_has_one_cap():
    # The rail that matters day to day: Railway's builds and CI's measured build agree,
    # and none of them is back at the 4096 that failed on 2026-11-28.
    # Nor, since 2026-12-31, at the 6144 the build had come within one point of the alarm of.
    assert bh.one_value() >= 8192


def test_files_that_disagree_are_refused(tmp_path):
    root = _copy(tmp_path)
    f = root / "railway.json"
    f.write_text(bh._FLAG.sub("--max-old-space-size=4096", f.read_text(encoding="utf-8")), encoding="utf-8")
    with pytest.raises(ValueError, match="railway.json=4096"):
        bh.one_value(root)


def test_a_file_without_the_flag_is_refused(tmp_path):
    root = _copy(tmp_path)
    f = root / "nixpacks.toml"
    f.write_text(bh._FLAG.sub("", f.read_text(encoding="utf-8")), encoding="utf-8")
    with pytest.raises(ValueError, match="nixpacks.toml: expected exactly one"):
        bh.values(root)


def test_a_build_with_room_passes():
    ok, msg = bh.headroom(_gc_log(2_100.0, 3_950.0, 3_400.0), 6144)
    assert ok, msg
    assert "3,950 MB" in msg


def test_a_build_near_the_cap_fails():
    # 5,200 MB live of 6,144 = 85 %: under the cap, so Railway might still pass, but past the alarm.
    ok, msg = bh.headroom(_gc_log(3_000.0, 5_200.0), 6144)
    assert not ok
    assert "85%" in msg


def test_the_largest_live_value_wins_across_processes():
    assert bh.peak_live_mb(_gc_log(1_200.0, 3_950.0, 2_000.0)) == 3_950.0


def test_a_line_that_is_not_the_preloads_is_ignored():
    # A build's own output can mention MB; only the preload's line counts.
    log = "chunk vendor.js 9999.0 MB\n" + _gc_log(1_000.0)
    assert bh.peak_live_mb(log) == 1_000.0


def test_the_ci_build_loads_the_gc_preload():
    # The preload writes the log the headroom step reads; without it that step refuses (no lines).
    wf = (ROOT / ".github/workflows/notebook-bytes.yml").read_text(encoding="utf-8")
    assert "--require ${{ github.workspace }}/tools/trace_gc_preload.cjs" in wf
    assert "UCT_BUILD_HEAP_LOG: ${{ runner.temp }}/build-heap.log" in wf
    assert 'tools/build_heap.py headroom "${{ runner.temp }}/build-heap.log"' in wf
    # iteratorGlobalFloor.test.js finds the build step by this exact text.
    assert "run: npm run build\n" in wf
    assert (ROOT / "tools/trace_gc_preload.cjs").is_file()


def test_a_log_without_the_preload_is_refused():
    with pytest.raises(ValueError, match="did not run with tools/trace_gc_preload.cjs"):
        bh.peak_live_mb("vite v5 building for production...\n")


# (2026-11-29) the speed rig's candidate builds use the repo's one cap, derived, not restated
def test_the_speed_rig_candidate_build_uses_the_repos_cap():
    import importlib.util
    spec = importlib.util.spec_from_file_location("build_candidate", ROOT / "scripts/proofs/speed-rig/build_candidate.py")
    bc = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bc)
    assert bc.heap_mb() == bh.one_value()
    text = (ROOT / "scripts/proofs/speed-rig/build_candidate.py").read_text(encoding="utf-8")
    assert not bh._FLAG.search(text.replace("--max-old-space-size={heap_mb()}", "")), "the rig restates a heap cap"



def test_the_speed_rig_build_job_checks_out_what_the_cap_is_read_from():
    # build_candidate.py derives the cap at run time from a SPARSE checkout: every file one_value() reads must be in it
    wf = (ROOT / ".github/workflows/speed-rig.yml").read_text(encoding="utf-8")
    for rel in ("tools/build_heap.py", "tools/__init__.py", *bh.BUILD_FILES):
        assert f"            {rel}\n" in wf, f"speed-rig.yml's build checkout lacks {rel}"



def test_the_preload_reads_the_heap_v8_left_after_the_gc_not_later(tmp_path):
    # (2026-11-29) The reading must be the heap AT THE END of each full GC. The old preload read it in an async GC
    # observer: the live heap PLUS whatever the build allocated before the callback ran (the same master code read
    # 4,424..4,946 MB, and PRs that touched no build input tripped the alarm). Here 64 MB stays live (32 packed arrays
    # of 262,144 doubles, 2 MB each ON the JS heap; Buffers live off it), a forced full GC runs, then 96 MB more is made in the
    # same task before anything can yield: a read after the GC sees ~160 MB, the heap V8 left after it ~64 MB.
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not on PATH")
    import os
    import subprocess
    script = tmp_path / "alloc.js"
    script.write_text(
        "const keep = []; for (let i = 0; i < 32; i++) keep.push(new Array(262144).fill(1.5 + i))\n"
        "global.gc()\n"
        "let after = []; for (let i = 0; i < 48; i++) after.push(new Array(262144).fill(2.5 + i))\n"
        "setTimeout(() => { globalThis.__k = [keep.length, after.length]; after = null }, 50)\n",
        encoding="utf-8")
    log = tmp_path / "heap.log"
    env = dict(os.environ, UCT_BUILD_HEAP_LOG=str(log))
    subprocess.run([node, "--expose-gc", "--require", str(ROOT / "tools/trace_gc_preload.cjs"), str(script)],
                   env=env, check=True, timeout=60)
    text = log.read_text(encoding="utf-8")
    assert "fallback" not in text, text   # this Node has v8.GCProfiler: the exact reading is the one used
    # the FORCED collection's reading is the 64 MB live set (a natural one later, while the 96 MB is still referenced,
    # may rightly read ~160); the old preload read every line after the 96 MB was made, so none of its lines is near 64
    import re
    readings = [float(x) for x in re.findall(r"^major-gc live ([\d.]+) MB", text, re.M)]
    assert readings and bh.peak_live_mb(text) == max(readings), text
    assert any(40 < r < 110 for r in readings), text
