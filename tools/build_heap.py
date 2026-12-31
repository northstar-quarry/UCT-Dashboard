"""The frontend build's Node heap cap: ONE value, and a CI alarm before Railway runs out of it.

WHY (2026-11-28). The Vite build outgrew `--max-old-space-size=4096`. CI's build passed, so nobody
saw it coming; then Railway builds of web, web-front, pine-runtime, stream-edge and
terminal-next-monitor failed one after another with "JavaScript heap out of memory" (exit 134).
Each merge rebuilds the frontend on about eight services, so a build sitting at the edge fails
some of them every round, and the merged work never reaches the site.

Two checks, both cheap:
  * `values()` / `one_value()`: every place that builds the frontend for Railway, and the CI
    build that measures it, name the SAME cap. Rail: tests/test_build_heap.py.
  * `headroom <heap log>`: CI's build loads tools/trace_gc_preload.cjs, which logs the heap
    still LIVE after each full (major) collection; if the largest passes ALARM_FRACTION of the cap, this exits 1 on the PR, while
    Railway still has room. ⛔ Not peak RSS: V8 grows the heap toward whatever cap it is given
    before collecting, so peak memory tracks the CAP, not the need (first CI run: 5,857 MB =
    95 % of a 6144 cap, for a build that fit in ~4 GB). What survives a full GC is the need. Fix by
    shrinking the build, or raise the cap in EVERY file of BUILD_FILES together (the rail
    makes that one change) AND in Railway's stored build commands (econ-ingest, fundamentals-v5-runner,
    breadth-v2-runner, stream-edge, flow-worker, terminal-next-monitor, worker, stream-ingest:
    read 2026-12-31), which no file reaches after 2026-12-01.

    (2026-12-31) 6144 -> 8192: the build's live heap was 4,753-4,880 MB, 77-79 % of 6144, one feature
    from the alarm. A build machine there has 24.7 GB (MemTotal 24,671,088 kB, 8 cpus: web's own build log, 2026-12-31).

    python tools/build_heap.py values              # print each file's cap
    python tools/build_heap.py headroom heap.log   # CI: exit 1 when the build is too close
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

#: Every file that sets the heap for a frontend build. Railway builds from the first five; the
#: CI build (`notebook-bytes.yml`) is where the headroom is measured, so it must use the same cap
#: or its measurement says nothing about Railway.
BUILD_FILES = (
    "Dockerfile.web",
    "services/pine_runtime/Dockerfile",
    "nixpacks.toml",
    "railway.json",
    # (2026-11-30) railway.econ.json is NOT here: since 1268d60242 it names no build (econ-ingest is a
    # Python service whose stored builder is RAILPACK with no build command), so it has no frontend heap
    ".github/workflows/notebook-bytes.yml",
)

#: Fail CI when the build's live heap passes this share of the cap. The 4096 cap failed on Railway
#: some of the time, so the need is near 4 GB: at 6144 that is ~65 %, and 0.8 leaves warning room.
ALARM_FRACTION = 0.8

_FLAG = re.compile(r"--max-old-space-size=(\d+)")
#: A line of tools/trace_gc_preload.cjs: "major-gc live 3801.2 MB pid 2041".
_MC = re.compile(r"^major-gc live ([\d.]+) MB", re.M)


def values(root: Path = ROOT) -> dict:
    """{file: cap in MB}. Raises ValueError unless each file names exactly one cap, so a second
    flag (or a removed one) is never read as agreement."""
    out = {}
    for rel in BUILD_FILES:
        found = _FLAG.findall((root / rel).read_text(encoding="utf-8"))
        if len(found) != 1:
            raise ValueError(f"{rel}: expected exactly one --max-old-space-size, found {len(found)}")
        out[rel] = int(found[0])
    return out


def one_value(root: Path = ROOT) -> int:
    """The single cap every build file agrees on. Raises ValueError naming each file if they differ."""
    caps = values(root)
    if len(set(caps.values())) != 1:
        listing = ", ".join(f"{k}={v}" for k, v in caps.items())
        raise ValueError(f"the frontend build heap differs between files: {listing}")
    return next(iter(caps.values()))


def peak_live_mb(build_log: str) -> float:
    """The largest heap still alive after a full collection, in MB, from the preload's log.
    Raises ValueError when the log has no full collection, so a build that ran without the
    preload (or a log nobody captured) can never read as 'plenty of room'."""
    live = [float(x) for x in _MC.findall(build_log)]
    if not live:
        raise ValueError("no major-gc line: the build did not run with tools/trace_gc_preload.cjs")
    return max(live)


def headroom(build_log: str, cap_mb: int, fraction: float = ALARM_FRACTION) -> tuple:
    """(ok, message)."""
    peak = peak_live_mb(build_log)
    share = peak / cap_mb
    msg = (f"frontend build live heap {peak:,.0f} MB after a full GC = {share:.0%} of the {cap_mb} MB "
           f"heap cap (alarm at {fraction:.0%})")
    return peak <= cap_mb * fraction, msg


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["values"]:
        for k, v in values().items():
            print(f"{v:>6}  {k}")
        print(f"one value: {one_value()}")
        return 0
    if argv[:1] == ["headroom"] and len(argv) == 2:
        cap = one_value()
        ok, msg = headroom(Path(argv[1]).read_text(encoding="utf-8", errors="replace"), cap)
        print(("OK: " if ok else "::error title=frontend build near its heap cap::") + msg)
        if not ok:
            print("Railway builds use the same cap and will start failing with 'JavaScript heap out of "
                  "memory'. Shrink the build, or raise the cap in every file of tools/build_heap.py "
                  "BUILD_FILES and in Railway's stored build commands.")
        return 0 if ok else 1
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
