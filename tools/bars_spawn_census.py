"""Census: every thread a bars-api module starts leaves the serving CPU (review of #3120, M1).

With BARS_API_PIN_CPUS_ENABLED=1 the serving threads sit on one CPU (api/services/bars_cpu_pin.py) and a thread
inherits its creator's CPU. Work spawned LAZILY from a request thread (a cold fetch, a deepfill kick, an SWR refresh,
a lazy flusher) would otherwise run on the serving CPU. So in every module on bars-api's paths (SCOPE), a thread
or thread pool is constructed ONLY as `bars_cpu_pin.BackgroundThread(...)`, `bars_cpu_pin.BackgroundExecutor(...)`,
`bars_cpu_pin.background_thread(...)`, or with an explicit `initializer=` that the census can see; a bare
`threading.Thread(` / `ThreadPoolExecutor(` (under any alias) / `threading.Timer(` is a finding, unless ALLOWED
below with its reason. CODE, never prose: an AST walk, so a docstring naming `Thread(` is not a finding.

    python tools/bars_spawn_census.py          # exit 1 and list every unwrapped spawn
"""
from __future__ import annotations

import ast
import pathlib
import sys

REPO = pathlib.Path(__file__).resolve().parents[1]

#: The modules on bars-api's paths (what the bars-api service imports to serve and keep its store).
SCOPE_GLOBS = ("api/bars_api_main.py", "api/index_bars.py", "api/routers/bars*.py", "api/services/bars_*.py",
               "api/services/yf_util.py", "api/services/yfinance_pool.py", "api/services/intraday_grid.py",
               "api/services/data_sync.py")
EXCLUDE = {"api/services/bars_cpu_pin.py"}          # the helpers themselves

#: (module, thread name or pool prefix) -> why it may stay on the creator's CPU.
ALLOWED = {
    ("api/services/bars_api_roles.py", "bars-api-leader-port"):
        "the leader's hand-off port SERVES follower hand-offs: it belongs on the serving CPU",
}

_FORBIDDEN = {"Thread", "ThreadPoolExecutor", "Timer"}


def scope() -> list:
    out = set()
    for g in SCOPE_GLOBS:
        for p in REPO.glob(g):
            rel = p.relative_to(REPO).as_posix()
            if rel not in EXCLUDE and not rel.endswith("_test.py"):
                out.add(rel)
    return sorted(out)


def _aliases(tree) -> set:
    """Local names bound to a forbidden constructor (`from concurrent.futures import ThreadPoolExecutor as X`)."""
    names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module in ("threading", "concurrent.futures"):
            for a in node.names:
                if a.name in _FORBIDDEN:
                    names.add(a.asname or a.name)
    return names


def _label(call) -> str:
    for kw in call.keywords:
        if kw.arg in ("name", "thread_name_prefix") and isinstance(kw.value, ast.Constant):
            return str(kw.value.value)
        if kw.arg in ("name", "thread_name_prefix") and isinstance(kw.value, ast.JoinedStr):
            return "".join(v.value for v in kw.value.values if isinstance(v, ast.Constant))
    return ""


def findings_in(rel: str, src: str) -> list:
    tree = ast.parse(src, filename=rel)
    aliases = _aliases(tree)
    out = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        f = node.func
        name = f.attr if isinstance(f, ast.Attribute) else f.id if isinstance(f, ast.Name) else None
        if name is None:
            continue
        bare = (isinstance(f, ast.Attribute) and name in _FORBIDDEN) or (isinstance(f, ast.Name) and name in aliases)
        if not bare:
            continue
        if any(kw.arg == "initializer" for kw in node.keywords):
            continue                                  # an explicit initializer is the caller's own declaration
        label = _label(node)
        if any(rel == m and label.startswith(n) for m, n in ALLOWED):
            continue
        out.append({"module": rel, "line": node.lineno, "call": name, "label": label})
    return out


def census() -> list:
    out = []
    for rel in scope():
        out += findings_in(rel, (REPO / rel).read_text(encoding="utf-8"))
    return out


def main() -> int:
    bad = census()
    for b in bad:
        print("%s:%d bare %s(%s)" % (b["module"], b["line"], b["call"], b["label"]))
    print("[bars-spawn-census] %d modules, %d unwrapped spawns" % (len(scope()), len(bad)))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
