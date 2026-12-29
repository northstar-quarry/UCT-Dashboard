"""Census: every thread a bars-api module starts leaves the serving CPU (review of #3120, M1).

With BARS_API_PIN_CPUS_ENABLED=1 the serving threads sit on one CPU (api/services/bars_cpu_pin.py) and a thread
inherits its creator's CPU. Work spawned LAZILY from a request thread (a cold fetch, a deepfill kick, an SWR refresh,
a lazy flusher) would otherwise run on the serving CPU. So in every module on bars-api's paths (SCOPE), a thread's
callable goes through `bars_cpu_pin.bg(...)` (`Thread(target=_cpu_pin.bg(f))`, `Timer(s, _cpu_pin.bg(f))`) and a
pool takes `initializer=_cpu_pin.to_background`; any other `Thread(` / `ThreadPoolExecutor(` (under any alias) /
`Timer(` is a finding, unless ALLOWED
below with its reason. CODE, never prose: an AST walk, so a docstring naming `Thread(` is not a finding.

    python tools/bars_spawn_census.py          # exit 1 and list every unwrapped spawn (scope: the import graph)
"""
from __future__ import annotations

import ast
import pathlib
import sys

REPO = pathlib.Path(__file__).resolve().parents[1]

#: Always in scope (the bars family), whatever the import graph says.
SCOPE_GLOBS = ("api/bars_api_main.py", "api/index_bars.py", "api/routers/bars*.py", "api/services/bars_*.py",
               "api/services/yf_util.py", "api/services/yfinance_pool.py", "api/services/intraday_grid.py",
               "api/services/data_sync.py")
EXCLUDE = {
    "api/services/bars_cpu_pin.py",          # the helpers themselves
    # web's app module: bars-api never runs its lifespan (where its threads start); its one importer here
    # (bars_continuous_audit) reads a helper function from it
    "api/main.py",
}

#: (module, thread name or pool prefix) -> why it may stay on the creator's CPU.
ALLOWED = {
    ("api/services/bars_api_roles.py", "bars-api-leader-port"):
        "the leader's hand-off port SERVES follower hand-offs: it belongs on the serving CPU",
    # in scope by one hop only: bars_d_basis_served (worker only too, from ffseed._nightly) takes its GET, its back-off
    # and its market-hours check from there
    ("api/services/ffseed_served.py", "ffseed-served-"):
        "the reads of the WORKER's seed build: Reader.start is called by Run.start alone, for the nightly build (begin) "
        "and the dry pass (run_pass) of the builder loop, which only api/worker_main.py starts; bars-api never does",
}

_FORBIDDEN = {"Thread", "ThreadPoolExecutor", "Timer"}

#: ⭐ THE SCOPE IS DERIVED FROM THE IMPORT GRAPH, NOT TYPED (review of #3126: a fixed glob list missed
#: intraday_split_heal's heal pool, bar_contract's stream-rev pool, massive's chunked-fetch pools and
#: raw_price_view's parallel reads, all reached by bars-api). In a clean interpreter: import api.bars_api_main
#: and build its app; every api.* module then in sys.modules, plus the globs above, plus ONE hop of each one's own
#: `import`s (function-level included: the serve path imports most of its helpers lazily).
_RUNTIME_PROBE = """
import json, os, sys
import api.bars_api_main as m
m._build_app()
out = sorted({os.path.relpath(v.__file__, %r).replace(os.sep, "/") for k, v in list(sys.modules.items())
              if (k == "api" or k.startswith("api.")) and getattr(v, "__file__", None)})
print("BARS_API_MODULES " + json.dumps(out))
"""
_SCOPE_CACHE: list = []


def runtime_modules() -> list:
    """The api.* modules a bars-api process has loaded after importing its entry point and building its app."""
    import os
    import subprocess
    env = dict(os.environ, PYTHONPATH=str(REPO) + os.pathsep + os.environ.get("PYTHONPATH", ""))
    r = subprocess.run([sys.executable, "-c", _RUNTIME_PROBE % str(REPO)], cwd=str(REPO), env=env,
                       capture_output=True, text=True, timeout=300)
    line = [ln for ln in r.stdout.splitlines() if ln.startswith("BARS_API_MODULES ")]
    if r.returncode != 0 or not line:
        raise SystemExit("[bars-spawn-census] could not import api.bars_api_main to derive the scope: %s"
                         % (r.stderr or r.stdout)[-800:])
    import json
    return [m for m in json.loads(line[-1][len("BARS_API_MODULES "):]) if m.endswith(".py")]


def _module_file(name: str):
    p = REPO / (name.replace(".", "/") + ".py")
    if p.exists():
        return p.relative_to(REPO).as_posix()
    p = REPO / name.replace(".", "/") / "__init__.py"
    return p.relative_to(REPO).as_posix() if p.exists() else None


def _imports_of(rel: str) -> set:
    try:
        tree = ast.parse((REPO / rel).read_text(encoding="utf-8"), filename=rel)
    except (SyntaxError, UnicodeDecodeError, OSError):
        return set()
    names = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            names |= {a.name for a in n.names if a.name == "api" or a.name.startswith("api.")}
        elif isinstance(n, ast.ImportFrom) and not n.level and (n.module or "").startswith("api"):
            names.add(n.module)
            names |= {n.module + "." + a.name for a in n.names}
    return {f for f in (_module_file(m) for m in names) if f}


def scope() -> list:
    if _SCOPE_CACHE:
        return list(_SCOPE_CACHE)
    seed = set(runtime_modules())
    for g in SCOPE_GLOBS:
        seed |= {p.relative_to(REPO).as_posix() for p in REPO.glob(g)}
    out = set(seed)
    for rel in seed:
        out |= _imports_of(rel)
    _SCOPE_CACHE[:] = sorted(r for r in out if r not in EXCLUDE and not r.endswith("_test.py"))
    return list(_SCOPE_CACHE)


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


def _is_bg_call(v) -> bool:
    """`<x>.bg(...)` / `bg(...)`: the callable leaves the serving CPU first (bars_cpu_pin.bg)."""
    return isinstance(v, ast.Call) and ((isinstance(v.func, ast.Attribute) and v.func.attr == "bg")
                                        or (isinstance(v.func, ast.Name) and v.func.id == "bg"))


def _leaves_serving_cpu(call, name: str) -> bool:
    kw = {k.arg: k.value for k in call.keywords if k.arg}
    if name == "Thread":
        return _is_bg_call(kw.get("target"))
    if name == "Timer":
        fn = kw.get("function", call.args[1] if len(call.args) > 1 else None)
        return _is_bg_call(fn)
    init = kw.get("initializer")                    # an executor: its workers run to_background() as they start
    return ((isinstance(init, ast.Attribute) and init.attr == "to_background")
            or (isinstance(init, ast.Name) and init.id == "to_background") or _is_bg_call(init))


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
        if _leaves_serving_cpu(node, name):
            continue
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
