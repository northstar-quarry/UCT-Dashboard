"""UCT Agent program, agent-qa: no Agent server test reads the wall clock at IMPORT.

Requested by agent-lead (2026-11-01) after #579 was held: its quote tests captured NOW when the module was
imported, so a full suite run longer than the 60 s quote budget turned two passing tests red. Same cause as
"a default argument is bound at import" in CLAUDE.md: anything evaluated at import is evaluated ONCE.

The rail parses every `tests/test_uct_agent*.py` with `ast` (never a grep: prose and comments are not code)
and reports every wall-clock read that runs at import time:
  * a module-level or class-body statement (an assignment, a decorator argument, a bare expression);
  * a default argument value (`def f(now=time.time())`);
  * an INDIRECT read: any of the above calling a helper defined in the same module that reads the clock,
    directly or through other local helpers (`TODAY = _recent()` where `def _recent(): return date.today()`),
    or instantiating a local class whose `__init__` / `__new__` / `__post_init__` does. Added after #4719:
    wave13 built its FMP rows at import through such a helper, and a run that crossed midnight went red.
A read INSIDE a function body runs when the test runs, and is fine.

Wall-clock reads: time.time / time.time_ns / time.monotonic / time.perf_counter, datetime.now / utcnow /
today, date.today, under any import alias (`import time as t`, `from time import time`,
`from datetime import datetime as dt`).
"""
from __future__ import annotations

import ast
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
_TIME_FUNCS = {"time", "time_ns", "monotonic", "monotonic_ns", "perf_counter", "perf_counter_ns"}
_DT_METHODS = {"now", "utcnow", "today"}


def _aliases(tree: ast.Module) -> tuple[set[str], set[str], set[str]]:
    """(names bound to the time module, bare clock functions, names bound to datetime/date classes)."""
    time_mods, clock_funcs, dt_classes = set(), set(), set()
    dt_mods = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.name == "time":
                    time_mods.add(a.asname or "time")
                if a.name == "datetime":
                    dt_mods.add(a.asname or "datetime")
        elif isinstance(node, ast.ImportFrom) and node.module == "time":
            for a in node.names:
                if a.name in _TIME_FUNCS:
                    clock_funcs.add(a.asname or a.name)
        elif isinstance(node, ast.ImportFrom) and node.module == "datetime":
            for a in node.names:
                if a.name in ("datetime", "date"):
                    dt_classes.add(a.asname or a.name)
    return time_mods, clock_funcs, dt_classes | {f"{m}.datetime" for m in dt_mods} | {f"{m}.date" for m in dt_mods}


def _dotted(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        inner = _dotted(node.value)
        return f"{inner}.{node.attr}" if inner else ""
    return ""


def _is_clock(call: ast.Call, aliases) -> bool:
    time_mods, clock_funcs, dt_classes = aliases
    f = call.func
    if isinstance(f, ast.Name):
        return f.id in clock_funcs
    if isinstance(f, ast.Attribute):
        owner = _dotted(f.value)
        if owner in time_mods and f.attr in _TIME_FUNCS:
            return True
        if owner in dt_classes and f.attr in _DT_METHODS:
            return True
    return False


def _calls(node: ast.AST, aliases) -> list[ast.Call]:
    return [n for n in ast.walk(node) if isinstance(n, ast.Call) and _is_clock(n, aliases)]


_CTORS = ("__init__", "__new__", "__post_init__")


def _local_readers(tree: ast.Module, aliases) -> set[str]:
    """Names of module-level helpers that read the clock when CALLED: functions whose body reads it directly or calls
    another such helper, and classes whose constructor does. A fixed point, so a chain of helpers of any depth and in
    any definition order is followed. (A module-level `name = lambda: <read>` is already reported by the direct scan.)"""
    bodies: dict[str, list[ast.AST]] = {}
    for st in tree.body:
        if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
            bodies[st.name] = list(st.body)
        elif isinstance(st, ast.ClassDef):
            bodies[st.name] = [m for n in st.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                               and n.name in _CTORS for m in n.body]
    readers: set[str] = set()
    changed = True
    while changed:
        changed = False
        for name, body in bodies.items():
            if name in readers:
                continue
            if any(isinstance(n, ast.Call) and (_is_clock(n, aliases) or
                   (isinstance(n.func, ast.Name) and n.func.id in readers)) for node in body for n in ast.walk(node)):
                readers.add(name)
                changed = True
    return readers


def clock_at_import(source: str, filename: str = "<src>") -> list[str]:
    """`file:line  <call>` for every wall-clock read that runs when the module is imported, directly or through a
    local helper (see `_local_readers`)."""
    tree = ast.parse(source, filename)
    aliases = _aliases(tree)
    readers = _local_readers(tree, aliases)

    def _calls(node: ast.AST, aliases) -> list[ast.Call]:     # shadows the module helper: adds the local readers
        return [n for n in ast.walk(node) if isinstance(n, ast.Call) and
                (_is_clock(n, aliases) or (isinstance(n.func, ast.Name) and n.func.id in readers))]

    hits: list[ast.Call] = []

    def scope(body):                       # statements executed at import: module or class body
        for st in body:
            if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for d in st.decorator_list:
                    hits.extend(_calls(d, aliases))
                for dflt in st.args.defaults + [d for d in st.args.kw_defaults if d is not None]:
                    hits.extend(_calls(dflt, aliases))
            elif isinstance(st, ast.ClassDef):
                for d in st.decorator_list:
                    hits.extend(_calls(d, aliases))
                scope(st.body)
            elif isinstance(st, (ast.If, ast.With, ast.Try)):
                for part in ("body", "orelse", "finalbody"):
                    scope(getattr(st, part, []) or [])
                for h in getattr(st, "handlers", []) or []:
                    scope(h.body)
                if isinstance(st, ast.If):
                    hits.extend(_calls(st.test, aliases))
            else:
                hits.extend(_calls(st, aliases))

    scope(tree.body)
    return sorted({f"{filename}:{c.lineno}  {ast.unparse(c)}" for c in hits})


#: Known offenders on agent/int, each with its finding and owner. STRICT both ways: a new offender fails the rail,
#: and so does an entry here that no longer matches (fixed lines must be removed, not left as a silent excuse).
#: Empty since #585: F-6 (the quote tests' import-time NOW) closed when NOW became a fixed literal, and F-8 (#585's
#: import-time TODAY) was fixed before merge. Add an entry only with its finding, owner and a fix plan.
KNOWN: dict[str, str] = {}


def _agent_test_files() -> list[Path]:
    return sorted((REPO / "tests").glob("test_uct_agent*.py"))


def test_no_agent_test_reads_the_wall_clock_at_import():
    files = _agent_test_files()
    assert len(files) > 5, "the glob found almost no Agent test files: the rail would pass over nothing"
    assert any(f.name == "test_uct_agent_qa_clock.py" for f in files)        # non-vacuity: it sees itself
    found = []
    for f in files:
        found += clock_at_import(f.read_text(encoding="utf-8"), f.relative_to(REPO).as_posix())
    new = [h for h in found if h not in KNOWN]
    assert not new, ("these read the wall clock at IMPORT, so a long suite run ages them; read the clock inside "
                     "the test (or a fixture) instead:\n  " + "\n  ".join(new))
    gone = [k for k in KNOWN if k not in found]
    assert not gone, f"fixed — remove these KNOWN entries: {gone}"


@pytest.mark.parametrize("src", [
    "import time\nNOW = time.time()\n",
    "import time as t\nNOW = t.monotonic()\n",
    "from time import time\nNOW = time()\n",
    "from datetime import datetime\nNOW = datetime.now()\n",
    "from datetime import datetime as dt, timezone\nNOW = dt.now(timezone.utc).timestamp()\n",
    "import datetime\nTODAY = datetime.date.today()\n",
    "import time\ndef test_x(now=time.time()):\n    pass\n",
    "import time\nclass T:\n    NOW = time.time()\n",
    "import time\nif True:\n    NOW = time.time()\n",
    "import time\nROWS = [{'t': time.time() - 5}]\n",
    # indirect: a local helper (the #4719 shape), chains in both orders, a default argument, a local class, a class body
    "from datetime import date\ndef _recent():\n    return date.today()\nPAGE = [{'day': _recent()}]\n",
    "import time\ndef _a():\n    return time.time()\ndef _b():\n    return _a() - 5\nNOW = _b()\n",
    "import time\ndef _b():\n    return _a() - 5\ndef _a():\n    return time.time()\nNOW = _b()\n",
    "import time\ndef _now():\n    return time.time()\ndef test_x(now=_now()):\n    pass\n",
    "import time\nclass Clock:\n    def __init__(self):\n        self.now = time.time()\nCLOCK = Clock()\n",
    "from datetime import date\ndef _day():\n    return date.today()\nclass T:\n    DAY = _day()\n",
])
def test_the_rail_SEES_an_import_time_clock_read(src):
    assert clock_at_import(src), src


@pytest.mark.parametrize("src", [
    "import time\ndef test_x():\n    now = time.time()\n",
    "import time\nclass T:\n    def test_x(self):\n        return time.time()\n",
    "import time\nNOTE = 'time.time() at import is a trap'  # time.time()\n",
    "import datetime as dt\nFIXED = dt.datetime(2026, 10, 30, 15, 0)\n",
    "import time\ndef f(clock=time.time):\n    return clock()\n",
    # indirect helpers that are only CALLED inside a test, referenced without a call, or never read the clock
    "from datetime import date\ndef _recent():\n    return date.today()\ndef test_x():\n    assert _recent()\n",
    "import time\ndef _now():\n    return time.time()\nCLOCK = _now\n",
    "import time\nclass Clock:\n    def __init__(self):\n        self.now = time.time()\ndef test_x():\n    Clock()\n",
    "import time\nclass Clock:\n    def now(self):\n        return time.time()\nCLOCK = Clock()\n",
    "def _fixed():\n    return 1700000000.0\nNOW = _fixed()\n",
])
def test_the_rail_IGNORES_reads_that_run_inside_a_test(src):
    assert clock_at_import(src) == [], src
