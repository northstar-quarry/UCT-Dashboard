"""What bars-api RUNS, as files: the code reachable from `api.bars_api_main`, and its exact watch paths.

    python tools/bars_api_closure.py                  # how many files, and whether railway.bars.json matches
    python tools/bars_api_closure.py --watch-paths    # the exact watch-path list, one per line (--json: a list)
    python tools/bars_api_closure.py --why api/services/x.py   # the chain of imports and uses that reaches it
    python tools/bars_api_closure.py --module-level   # the plain import closure (every import followed), for scale
    python tools/bars_api_closure.py --self-check     # prove each rule on synthetic source

Exit 0 railway.bars.json's watchPatterns equal the computed list · 1 they differ · 2 could not compute.

WHY (2026-12-12, docs/charts/ROADMAP-100.md section 4 P5). bars-api serves members' chart bars and runs the
nightly reconcile. Its Railway watch paths were `api/**`, so it redeployed on about half of all merges, and
each restart cold-starts the bars members read and interrupts the reconcile. A narrower list is only safe if
it names EVERY file the process can run: a file it runs but does not watch ships to web and leaves bars-api
on the old code with every test green (flow-worker's trap, `tools/flow_worker_watch_coverage.py`). So the
list is COMPUTED here, never typed, and `tests/test_bars_api_closure.py` fails the moment `railway.bars.json`
and the computation disagree.

⭐ WHY NOT THE PLAIN IMPORT CLOSURE. Following every `import` reaches ~1,530 of the repo's modules (measured
2026-12-12, `--module-level`), because this codebase imports almost everything inside functions, and shared
modules (auth_db, bars_fetch, routers/bars, member_series) carry web-only functions whose function-level
imports reach the chat, script, journal and notebook stacks. That list would restart bars-api on 45 of the
last 100 merges. So an import that sits INSIDE a top-level function is followed only when that function can
run. A top-level function of a module in the closure CAN RUN when any of these holds (each one conservative):

  1. it is decorated (a route, a registered handler: something else calls it), or it is a module dunder
     such as `__getattr__` (Python calls it);
  2. its name is used in code that can run in its own module: module level, a class body, or a function
     that can run (a call, a reference, a dict of handlers, a string such as a getattr name);
  3. another module in the closure uses it, in code that can run there: `mod.f` / `pkg.mod.f` on a name
     bound to its module; `from mod import f` whose local name is then used (or re-exported and used);
     `obj.f` or the string "f" in a file that imports its module (the object may BE the module); `.f` in
     a file that names the module in a string (`sys.modules["api..."]`);
  4. its module ESCAPES in code that can run: its name used as a plain value (passed, stored, handed to
     `getattr` / `vars` / `dir`), `mod.__dict__`, a live `from mod import *`, or `globals()` / `vars()` /
     `locals()` in the module itself. Then every function of that module counts as able to run. A
     function that only RETURNS the module (`def _uct(): from x import m; return m`) lets it escape only
     when code in another file can call that function; otherwise rule 3 in its own file covers its uses.
  5. a program bars-api can START: `[sys.executable, "-m", <program>]` in code that can run, where
     <program> is a literal (`"api.services.ffseed_eth_child"`), a top-level name bound to one, or an
     f-string `f"api.pkg.{x}"` (every module of that package), makes that module run, as `__main__`.
  6. a call that names its target at run time (`getattr(obj, name)`, `import_module(name)`) is the one
     thing no static walk can follow. Every live one must be listed in `DYNAMIC` with why it is safe and
     the modules it can load; an unlisted one is reported (`Reach.unreviewed`) and fails the rail.

Module-level code, class bodies and methods always run once their module is imported; an
`if __name__ == "__main__":` body runs only in a module run as a program (the entry, rule 5).
`tests/test_bars_api_closure.py` also builds bars-api's app for real and requires every module it loads to be
in this closure.

WHAT COUNTS AS AN IMPORT. Every `import` / `from ... import` (module level, in a function, in `try`), relative
imports, `importlib.import_module("<literal>")` and `__import__("<literal>")`; importing `a.b.c` also runs
`a/__init__.py` and `a/b/__init__.py`. Imports under `if TYPE_CHECKING:` never run and are left out.

CONFIG FILES. bars-api builds from the root `railway.json` (Railway drops a Config-as-code path of
`/railway.bars.json`), so `railway.json` is watched; `railway.bars.json` is watched as the file its stored
settings are applied from. See `BUILD_FILES`.

DATA FILES. A tracked non-Python file under `api/` is watched when its file name appears in a string literal
of a module in the closure (`"massive_trade_conditions.json"`); a file under `tools/` or `scripts/` when a
whole string literal names it. That over-approximates (an unrelated literal with the same name adds a file);
a path assembled from pieces that never spell the file name is missed.
"""
from __future__ import annotations

import argparse
import ast
import functools
import json
import os
import re
import subprocess
import sys
from collections import deque
from dataclasses import dataclass, field

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENTRY = "api.bars_api_main"
CONFIG = "railway.bars.json"
#: Files outside the import graph that shape bars-api's image or its settings.
#: ⛔ `railway.json` IS one of them (coordinator, 2026-12-13): bars-api's Config-as-code path cannot be set to
#: `/railway.bars.json` (Railway silently drops that setting: deprecated, no opt-in), so bars-api BUILDS FROM
#: THE ROOT `railway.json`, and a change to its start command, build command or health check there must
#: restart bars-api. `railway.bars.json` stays too: it is the file `tools/railway_stored_settings.py --apply`
#: stores bars-api's settings (and these watch paths) from, and its twin rail keeps it equal to `railway.json`.
BUILD_FILES = ("requirements.txt", "nixpacks.toml", "runtime.txt", "railway.json", CONFIG)
_DYNAMIC_SELF = ("globals", "vars", "locals")

#: Every call in code bars-api can run that names its target at run time (`getattr(x, name)`,
#: `import_module(name)`), keyed by (file, the call's source text): why it is safe, and the modules it can
#: load. Such a call is the one thing this analysis cannot follow, so none may run unreviewed: `reach()`
#: reports every live one missing here, and `tests/test_bars_api_closure.py` fails on it.
DYNAMIC: dict[tuple[str, str], tuple[str, tuple[str, ...]]] = {
    ("api/services/ffseed_pack_child.py", "importlib.import_module(f'api.services.{name}')"): (
        "the names are the keys of the parent's `ffseed_parallel.ledgers()`: bars_corrections and bars_rebuild",
        ("api.services.bars_corrections", "api.services.bars_rebuild")),
    ("api/services/ffseed_eth.py", "importlib.import_module(OLDER)"): (
        "the kept pages of the extended packs: only the worker builds packs, bars-api runs no `read_part`", ()),
    ("api/services/mem_observe.py", "getattr(m, attr)"): (
        "reads a data structure off a module already in sys.modules, to size it; calls nothing", ()),
    ("api/services/econ/calendar.py", "getattr(obj, key, default)"): (
        "`_g`: reads a field of a dict or a dataclass; calls nothing", ()),
    ("api/services/econ/licensing.py", "getattr(entry, key, default)"): (
        "reads a field of a registry entry; calls nothing", ()),
    ("api/services/ffseed.py", "importlib.import_module(NO_TRADE)"): (
        "the candles nobody traded, left out of the packs by a list: only the worker builds packs", ()),
}


@dataclass(frozen=True)
class Edge:
    src: str        # importing module
    dst: str        # imported module
    path: str       # repo-relative file of `src`
    line: int
    lazy: bool      # inside a function body (runs when that function first runs)
    func: str | None = None   # the top-level function of `src` it sits in (None: module level; "class X": a class)


# ── module <-> file ───────────────────────────────────────────────────────────

@functools.lru_cache(maxsize=None)
def module_file(root: str, module: str) -> str | None:
    """Repo-relative path of `module`'s source, or None when it is not a repo module."""
    base = os.path.join(root, *module.split("."))
    for cand in (base + ".py", os.path.join(base, "__init__.py")):
        if os.path.isfile(cand):
            return os.path.relpath(cand, root).replace(os.sep, "/")
    return None


def _is_package(root: str, module: str) -> bool:
    return os.path.isdir(os.path.join(root, *module.split(".")))


def _parents(module: str) -> list[str]:
    parts = module.split(".")
    return [".".join(parts[:i]) for i in range(1, len(parts))]


@functools.lru_cache(maxsize=None)
def _parse(root: str, module: str) -> ast.Module:
    rel = module_file(root, module)
    with open(os.path.join(root, rel), encoding="utf-8") as f:
        return ast.parse(f.read(), filename=rel)


def _package_of(root: str, module: str) -> str:
    return module if (module_file(root, module) or "").endswith("__init__.py") else module.rpartition(".")[0]


def _absolute(package: str, name: str, level: int) -> str:
    if not level:
        return name
    parts = package.split(".")
    parts = parts[: len(parts) - (level - 1)] if level > 1 else parts
    return ".".join([p for p in parts if p] + ([name] if name else []))


# ── one module's imports ──────────────────────────────────────────────────────

def _is_type_checking(test: ast.expr) -> bool:
    return (isinstance(test, ast.Name) and test.id == "TYPE_CHECKING") or (
        isinstance(test, ast.Attribute) and test.attr == "TYPE_CHECKING")


def _literal_import(call: ast.Call) -> str | None:
    f = call.func
    name = f.attr if isinstance(f, ast.Attribute) else (f.id if isinstance(f, ast.Name) else None)
    if name in ("import_module", "__import__") and call.args and isinstance(call.args[0], ast.Constant) \
            and isinstance(call.args[0].value, str) and not call.args[0].value.startswith("."):
        return call.args[0].value
    return None


def _is_main_guard(test: ast.expr) -> bool:
    return (isinstance(test, ast.Compare) and isinstance(test.left, ast.Name) and test.left.id == "__name__"
            and len(test.comparators) == 1 and isinstance(test.comparators[0], ast.Constant)
            and test.comparators[0].value == "__main__")


def _scopes(tree: ast.Module, as_main: bool = False):
    """Yield (node, func) for every node that can run, skipping `if TYPE_CHECKING:` bodies and, unless the
    module is run as the program (`as_main`), its `if __name__ == "__main__":` body. `func` is the top-level
    function the node sits in, "class X" inside a top-level class, None at module level."""
    stack = [(tree, None)]
    while stack:
        node, func = stack.pop()
        for child in ast.iter_child_nodes(node):
            if not as_main and node is tree and isinstance(child, ast.If) and _is_main_guard(child.test):
                for sub in child.orelse:
                    stack.append((ast.Module(body=[sub], type_ignores=[]), func))
                continue
            if isinstance(child, ast.If) and _is_type_checking(child.test):
                for sub in child.orelse:
                    stack.append((ast.Module(body=[sub], type_ignores=[]), func))
                continue
            yield child, func
            top = func
            if func is None and isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                top = child.name
            elif func is None and isinstance(child, ast.ClassDef):
                top = "class " + child.name          # a method is never a top-level function
            stack.append((child, top))


def raw_imports(tree: ast.Module, as_main: bool = False) -> list[tuple]:
    """(module, line, lazy, names, level, func) for every import that can run. `names` are the `from` names."""
    out = []
    for node, func in _scopes(tree, as_main):
        lazy = func is not None and not func.startswith("class ")
        if isinstance(node, ast.Import):
            out.extend((a.name, node.lineno, lazy, (), 0, func) for a in node.names)
        elif isinstance(node, ast.ImportFrom):
            out.append((node.module or "", node.lineno, lazy, tuple(a.name for a in node.names), node.level, func))
        elif isinstance(node, ast.Call):
            lit = _literal_import(node)
            if lit:
                out.append((lit, node.lineno, lazy, (), 0, func))
    return out


@functools.lru_cache(maxsize=None)
def module_edges(root: str, module: str, as_main: bool = False) -> tuple[Edge, ...]:
    rel = module_file(root, module)
    if rel is None:
        return ()
    package = _package_of(root, module)
    edges: list[Edge] = []

    def add(dst, line, lazy, func):
        if module_file(root, dst) or _is_package(root, dst):
            for p in _parents(dst) + [dst]:
                if p != module and module_file(root, p):
                    edges.append(Edge(module, p, rel, line, lazy, func))

    for name, line, lazy, names, level, func in raw_imports(_parse(root, module), as_main):
        name = _absolute(package, name, level)
        if not name:
            continue
        add(name, line, lazy, func)
        for n in names:
            if n != "*" and module_file(root, f"{name}.{n}"):
                add(f"{name}.{n}", line, lazy, func)
    return tuple(edges)


# ── the plain module-level graph (every import followed) ──────────────────────

def graph(root: str = ROOT, entry: str = ENTRY) -> dict[str, tuple[Edge, ...]]:
    """module -> its outgoing edges, for every module the plain import walk reaches from `entry`."""
    if module_file(root, entry) is None:
        raise RuntimeError(f"entry {entry} has no source file under {root}")
    out: dict[str, tuple[Edge, ...]] = {}
    queue = deque([entry])
    while queue:
        m = queue.popleft()
        if m not in out:
            out[m] = module_edges(root, m, m == entry)
            queue.extend(e.dst for e in out[m] if e.dst not in out)
    return out


def module_closure(root: str = ROOT, entry: str = ENTRY) -> set[str]:
    return set(graph(root, entry))


# ── what each module uses ─────────────────────────────────────────────────────

@dataclass
class Facts:
    """Where names are used in one module. Every value maps to the set of `func` scopes (see `_scopes`) the
    use sits in, so a use counts only once its scope can run."""
    defs: dict[str, bool] = field(default_factory=dict)            # top-level function -> decorated?
    uses: dict[str, set] = field(default_factory=dict)             # bare names and strings used here
    mod_attrs: dict[tuple[str, str], set] = field(default_factory=dict)   # (module, attr) on a bound name
    any_attrs: dict[str, set] = field(default_factory=dict)        # .attr whose owner is not a known module
    strings: dict[str, set] = field(default_factory=dict)          # every string constant
    bindings: dict[str, set] = field(default_factory=dict)         # local name -> {(module, name)} from imports
    aliases: dict[str, str] = field(default_factory=dict)          # module-level `x = f` (f a top-level def)
    stars: dict[str, set] = field(default_factory=dict)            # module -> scopes of `from module import *`
    escapes: dict[str, set] = field(default_factory=dict)          # module -> scopes its alias is a plain value in
    returns: dict[str, set] = field(default_factory=dict)          # module -> top-level functions that return it
    starts: dict[str, set] = field(default_factory=dict)           # module -> scopes that start it with -m
    dynamic: list = field(default_factory=list)                    # (call text, line, scope): see DYNAMIC
    imported: set = field(default_factory=set)                     # every repo module named by an import here
    dynamic_self: set = field(default_factory=set)                 # scopes calling globals()/vars()/locals()


def _add(d: dict, key, scope) -> None:
    d.setdefault(key, set()).add(scope)


@functools.lru_cache(maxsize=None)
def facts(root: str, module: str, as_main: bool = False) -> Facts:
    tree = _parse(root, module)
    package = _package_of(root, module)
    f = Facts()
    f.defs = {n.name: bool(n.decorator_list) for n in tree.body
              if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    modules: dict[str, str] = {}             # local name -> the repo module it is bound to
    for node, _ in _scopes(tree, as_main):
        if isinstance(node, ast.Import):
            for a in node.names:
                f.imported.add(a.name)
                if a.asname:
                    modules[a.asname] = a.name
                else:
                    modules[a.name.split(".")[0]] = a.name.split(".")[0]
        elif isinstance(node, ast.ImportFrom):
            base = _absolute(package, node.module or "", node.level)
            f.imported.add(base)
            for a in node.names:
                sub = f"{base}.{a.name}"
                if module_file(root, sub):
                    f.imported.add(sub)
                    modules[a.asname or a.name] = sub
        elif isinstance(node, ast.Call) and _literal_import(node):
            f.imported.add(_literal_import(node))
    alias_rhs: set[int] = set()
    for n in tree.body:                      # module-level `x = f`: x is f under another name
        if isinstance(n, ast.Assign) and isinstance(n.value, ast.Name) and n.value.id in f.defs \
                and all(isinstance(t, ast.Name) for t in n.targets):
            for t in n.targets:
                f.aliases[t.id] = n.value.id
            alias_rhs.add(id(n.value))
    owners: set[int] = set()
    for node, scope in _scopes(tree, as_main):
        if isinstance(node, ast.ImportFrom):
            base = _absolute(package, node.module or "", node.level)
            for a in node.names:
                if a.name == "*":
                    _add(f.stars, base, scope)
                elif not module_file(root, f"{base}.{a.name}"):
                    f.bindings.setdefault(a.asname or a.name, set()).add((base, a.name))
        elif isinstance(node, ast.Attribute):
            owners.add(id(node.value))
            dotted = _dotted(node.value)
            head = dotted.split(".")[0] if dotted else None
            bound = modules.get(head) if head else None
            target = (bound + dotted[len(head):]) if bound else None
            if target and module_file(root, target):
                _add(f.mod_attrs, (target, node.attr), scope)
            else:
                _add(f.any_attrs, node.attr, scope)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            if id(node) not in alias_rhs:
                _add(f.uses, node.id, scope)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            _add(f.strings, node.value, scope)
            _add(f.uses, node.value, scope)
        elif isinstance(node, (ast.List, ast.Tuple)):
            # `[sys.executable, "-m", <program>, ...]`: <program> is a literal, an f-string `f"api.pkg.{x}"`,
            # or a name bound at module level to a literal (`MODULE = "api..."`).
            elts = node.elts
            for i, e in enumerate(elts[:-1]):
                if isinstance(e, ast.Constant) and e.value == "-m":
                    for program in _programs(root, tree, elts[i + 1]):
                        _add(f.starts, program, scope)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in _DYNAMIC_SELF \
                and not node.args:
            f.dynamic_self.add(scope)
        if isinstance(node, ast.Call):
            fn = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", None)
            named = node.args[1] if fn == "getattr" and len(node.args) >= 2 else (
                node.args[0] if fn in ("import_module", "__import__", "run_module") and node.args else None)
            if named is not None and not isinstance(named, ast.Constant):
                f.dynamic.append((ast.unparse(node), node.lineno, scope))
    # A module used as a plain value (not as the owner of an attribute): passed, stored, handed to getattr;
    # `mod.__dict__` is the same. Needs the full owner set, so it is a second pass. `return mod` straight out
    # of a top-level function (the `def _uct(): from x import m; return m` accessor) is kept apart: it escapes
    # only as far as that function's callers (see `reach`).
    returned = {id(n.value) for n, _ in _scopes(tree, as_main) if isinstance(n, ast.Return) and n.value is not None}

    def module_of(node) -> str | None:
        dotted = _dotted(node)
        head = dotted.split(".")[0] if dotted else None
        target = (modules[head] + dotted[len(head):]) if head in modules else None
        return target if target and module_file(root, target) else None

    for node, scope in _scopes(tree, as_main):
        if isinstance(node, ast.Attribute) and node.attr == "__dict__" and module_of(node.value):
            _add(f.escapes, module_of(node.value), scope)
        elif isinstance(node, (ast.Name, ast.Attribute)) and isinstance(node.ctx, ast.Load) \
                and id(node) not in owners and module_of(node):
            if id(node) in returned and scope and not scope.startswith("class "):
                _add(f.returns, module_of(node), scope)
            else:
                _add(f.escapes, module_of(node), scope)
    return f


def _programs(root: str, tree: ast.Module, node: ast.expr) -> list[str]:
    """The repo modules the argument after "-m" can name: a literal; an f-string `f"api.pkg.{x}"` (every
    module of that package); or a name the module binds, at its top level, to a literal."""
    if isinstance(node, ast.Name):
        for n in tree.body:
            if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == node.id for t in n.targets):
                node = n.value
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return [node.value] if module_file(root, node.value) else []
    head = node.values[0] if isinstance(node, ast.JoinedStr) and node.values else None
    if isinstance(head, ast.Constant) and isinstance(head.value, str) and head.value.endswith("."):
        return list(_package_modules(root, node.values[0].value[:-1]))
    return []


@functools.lru_cache(maxsize=None)
def _package_modules(root: str, package: str) -> tuple[str, ...]:
    """The modules directly inside `package` (a repo package), e.g. for `f"api.services.marketcap.{name}"`."""
    d = os.path.join(root, *package.split("."))
    if not os.path.isdir(d):
        return ()
    return tuple(sorted(f"{package}.{n[:-3]}" for n in os.listdir(d) if n.endswith(".py") and n != "__init__.py"))


def _dotted(node: ast.expr) -> str | None:
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        return ".".join([node.id] + parts[::-1])
    return None


# ── what can run ──────────────────────────────────────────────────────────────

@dataclass
class Reach:
    modules: set[str]
    functions: set[tuple[str, str]]
    why: dict                                # module or (module, function) -> (the reason, the key it came from)
    mains: set[str] = field(default_factory=set)   # modules that run as a program
    unreviewed: set[str] = field(default_factory=set)   # live computed-name calls missing from DYNAMIC


def reach(root: str = ROOT, entry: str = ENTRY) -> Reach:
    """The modules bars-api can import and the top-level functions it can run (module docstring, rules 1-6)."""
    if module_file(root, entry) is None:
        raise RuntimeError(f"entry {entry} has no source file under {root}")
    mods, funcs, why = {entry}, set(), {entry: ("the entry point", None)}
    mains = {entry}                          # modules run as a program: their `if __name__ == "__main__":` runs
    unreviewed: set[str] = set()
    escaped: set[str] = set()

    def scope_key(m: str, scopes):
        """The first scope in `scopes` that can run, as a `why` key (its function, or its module); None if none."""
        for s in sorted(scopes, key=lambda v: (v is not None, str(v))):
            if s is None or s.startswith("class "):
                return m
            if (m, s) in funcs:
                return (m, s)
        return None

    def run(m: str, name: str, reason: str, prev) -> bool:
        """Mark `m.name` as able to run; a name that is a re-export or alias passes it on. True if new."""
        key = (m, name)
        if key in funcs or m not in mods:
            return False
        fm = facts(root, m, m in mains)
        if name in fm.defs:
            funcs.add(key)
            why.setdefault(key, (reason, prev))
            return True
        new = False
        if name in fm.aliases:
            new |= run(m, fm.aliases[name], f"{m}.{name} is another name for it", prev)
        for src, orig in fm.bindings.get(name, ()):
            if src in mods:
                new |= run(src, orig, f"{module_file(root, m)} imports it as {name}, and {name} is used", prev)
        if new:
            funcs.add(key)
        return new

    def _called_outside(m: str, fn: str) -> bool:
        """Can code in another module call `m.fn`? (Then a module `fn` returns reaches that code too.)"""
        for x in mods:
            if x == m:
                continue
            fx = facts(root, x, x in mains)
            if scope_key(x, fx.mod_attrs.get((m, fn), ())) or any(
                    (m, fn) in fx.bindings.get(k, ()) for k in fx.bindings):
                return True
            if (m in fx.imported or m in fx.strings) and (scope_key(x, fx.any_attrs.get(fn, ()))
                                                          or scope_key(x, fx.strings.get(fn, ()))):
                return True
        return False

    changed = True
    while changed:
        changed = False
        for m in list(mods):
            for e in module_edges(root, m, m in mains):
                if e.dst in mods:
                    continue
                if e.func is None or e.func.startswith("class ") or (m, e.func) in funcs:
                    mods.add(e.dst)
                    inside = e.func if e.func and not e.func.startswith("class ") else None
                    why[e.dst] = (f"{e.path}:{e.line} imports it" + (f" inside {inside}()" if inside else ""),
                                  (m, inside) if inside else m)
                    changed = True
        for m in list(mods):
            fm = facts(root, m, m in mains)
            rel = module_file(root, m)
            # Rule 5: `[sys.executable, "-m", <module>]` in code that can run starts <module> as a program.
            for program, scopes in fm.starts.items():
                k = scope_key(m, scopes)
                if k and program not in mains:
                    mains.add(program)
                    mods.add(program)
                    why.setdefault(program, (f"{rel} starts it with python -m", k))
                    changed = True
            for text, line, scope in fm.dynamic:
                k = scope_key(m, (scope,))
                if not k:
                    continue
                site = (rel, text)
                if site not in DYNAMIC:
                    unreviewed.add(f"{rel}:{line} {text}")
                    continue
                for extra in DYNAMIC[site][1]:
                    if extra not in mods:
                        mods.add(extra)
                        why.setdefault(extra, (f"{rel}:{line} loads it by a computed name (see DYNAMIC)", k))
                        changed = True
            k = scope_key(m, fm.dynamic_self)
            if m not in escaped and k:
                escaped.add(m)
                why.setdefault(("escape", m), (f"{rel} reads globals()/vars()/locals()", k))
                changed = True
            for kind, table in (("uses the module itself as a value", fm.escapes), ("star-imports it", fm.stars)):
                for target, scopes in table.items():
                    k = scope_key(m, scopes)
                    if target in mods and target not in escaped and k:
                        escaped.add(target)
                        why.setdefault(("escape", target), (f"{rel} {kind}", k))
                        changed = True
            for target, scopes in fm.returns.items():
                for fn in scopes:
                    if target in mods and target not in escaped and (m, fn) in funcs and _called_outside(m, fn):
                        escaped.add(target)
                        why.setdefault(("escape", target), (f"{rel}: {fn}() returns the module to a caller in "
                                                            f"another file", (m, fn)))
                        changed = True
        for m in list(mods):
            fm = facts(root, m, m in mains)
            rel = module_file(root, m)
            for name in set(fm.defs) | set(fm.aliases) | set(fm.bindings):
                if (m, name) in funcs:
                    continue
                if m in escaped:
                    reason, prev = why[("escape", m)]
                    changed |= run(m, name, "its module escapes: " + reason, prev)
                elif fm.defs.get(name):
                    changed |= run(m, name, f"{rel}: it is decorated", m)
                elif name in fm.defs and name.startswith("__") and name.endswith("__"):
                    changed |= run(m, name, f"{rel}: Python calls a module's {name} itself", m)
                elif name in fm.uses and scope_key(m, fm.uses[name]):
                    changed |= run(m, name, f"{rel} uses {name}", scope_key(m, fm.uses[name]))
        for x in list(mods):
            fx = facts(root, x, x in mains)
            rel = module_file(root, x)
            for (target, attr), scopes in fx.mod_attrs.items():
                if target in mods and (target, attr) not in funcs:
                    k = scope_key(x, scopes)
                    if k:
                        changed |= run(target, attr, f"{rel} calls {target.rsplit('.', 1)[-1]}.{attr}", k)
            loose = {}
            for table in (fx.any_attrs, fx.strings):
                for name, scopes in table.items():
                    k = scope_key(x, scopes)
                    if k and name not in loose:
                        loose[name] = k
            if not loose:
                continue
            for target in (fx.imported & mods) | {v for v in fx.strings if v in mods}:
                ft = facts(root, target, target in mains)
                for name in (set(ft.defs) | set(ft.aliases) | set(ft.bindings)) & set(loose):
                    if (target, name) not in funcs:
                        changed |= run(target, name, f"{rel} reads .{name} (or the string {name!r}) and imports or "
                                                     f"names {target}, so the object may be that module", loose[name])
    return Reach(mods, funcs, why, mains, unreviewed)


def explain(r: Reach, root: str, module: str) -> list[str]:
    """The chain of reasons from the entry to `module`, entry first."""
    lines, seen, cur = [], set(), module
    while cur is not None and cur not in seen and cur in r.why:
        seen.add(cur)
        reason, prev = r.why[cur]
        name = cur if isinstance(cur, str) else f"{cur[0]}.{cur[1]}()"
        lines.append(f"{name}  <=  {reason}")
        cur = prev
    return lines[::-1]


# ── data files and the answer ─────────────────────────────────────────────────

def _tracked(root: str, prefix: str = "api") -> list[str]:
    out = subprocess.run(["git", "-C", root, "ls-files", "-z", "--", prefix], capture_output=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError("git ls-files failed: " + out.stderr.decode(errors="replace").strip())
    return [p for p in out.stdout.decode("utf-8").split("\0") if p]


def data_files(root: str, r: Reach) -> set[str]:
    """Tracked files bars-api may READ or START by path, named in a string literal of a module it imports:
    a non-Python file under api/ whose file name appears anywhere in the string, or a file under tools/ or
    scripts/ that the WHOLE string names (its file name, or a path ending in its repo path). The second rule
    is exact on purpose: `api/services/identity.py` in a message must not watch `tools/history_lake/identity.py`."""
    data: dict[str, list[str]] = {}
    scripts: dict[str, list[str]] = {}
    for p in _tracked(root, "api") + _tracked(root, "tools") + _tracked(root, "scripts"):
        if p.startswith("api/"):
            if not p.endswith(".py"):
                data.setdefault(os.path.basename(p), []).append(p)
        else:
            scripts.setdefault(os.path.basename(p), []).append(p)
    pattern = re.compile("|".join(re.escape(n) for n in sorted(data, key=len, reverse=True)))
    found: set[str] = set()
    for m in r.modules:
        for s in facts(root, m, m in r.mains).strings:
            for hit in pattern.findall(s):
                found.update(data[hit])
            tail = s.replace("\\", "/").rsplit("/", 1)[-1]
            for p in scripts.get(tail, ()):
                if s.replace("\\", "/") in (tail, p) or s.replace("\\", "/").endswith("/" + p):
                    found.add(p)
    return found


def watch_paths(root: str = ROOT, entry: str = ENTRY) -> list[str]:
    """Every file bars-api can run or read, then its build files: what `railway.bars.json` must watch."""
    r = reach(root, entry)
    files = {module_file(root, m) for m in r.modules if module_file(root, m)}
    return sorted(files | data_files(root, r)) + list(BUILD_FILES)


def stored_watch_paths(root: str = ROOT) -> list[str]:
    with open(os.path.join(root, CONFIG), encoding="utf-8") as f:
        return list((json.load(f).get("build") or {}).get("watchPatterns") or [])


# ── self-check ────────────────────────────────────────────────────────────────

#: A synthetic package, one file per rule. `leaf_*` modules are empty: each is reached only by the rule its
#: importer exercises, so `want_in` / `want_out` say which rules fire and which must not.
SELF_CHECK = {
    "pkg/__init__.py": "",
    "pkg/entry.py": """
import pkg.used
import pkg.dunder
from pkg import viaattr
from pkg.reexp import shown as shown_here
def main():
    pkg.used.go()                    # rule 3: mod.f on a bound module
    viaattr.called()
    shown_here()                     # rule 3: a from-import (through a re-export) whose name is used
    import pkg.lazy_live
    from pkg import acc
    acc.use()
    from pkg import starter
    starter.go()
    getattr(acc, NAME)()             # rule 6: a computed name, not in DYNAMIC -> reported
    from pkg import acc2
    holder = [acc2]                  # rule 4: acc2 escapes, so its _get() can run ...
    holder[0]._get().far()           # ... and returns acc2_t to this file: acc2_t escapes too
def never():                         # nothing uses it: its import is not followed
    import pkg.leaf_never
if TYPE_CHECKING:                    # never runs
    import pkg.leaf_typing
main()
if __name__ == "__main__":           # the entry is run as the program: this runs
    import pkg.leaf_entry_main
""",
    "pkg/used.py": """
def go():
    import pkg.leaf_go
def idle():                          # only an alias names it, and the alias is unused
    import pkg.leaf_idle
alias = idle
if __name__ == "__main__":           # not the program: never runs on import
    idle()
""",
    "pkg/viaattr.py": """
def called():
    pass
def other():
    import pkg.leaf_other
@register                            # rule 1: decorated
def routed():
    import pkg.leaf_routed
""",
    "pkg/reexp.py": """
from pkg.impl import shown, hidden
""",
    "pkg/impl.py": """
def shown():
    import pkg.leaf_shown
def hidden():                        # re-exported but never used
    import pkg.leaf_hidden
""",
    "pkg/lazy_live.py": """
import pkg.esc
from pkg import esc2 as E
def f(x):
    return x
f(pkg.esc)                           # rule 4: a module passed as a value (dotted)
f(E)                                 # rule 4: ... and through a local name
""",
    "pkg/dunder.py": """
def __getattr__(name):               # rule 1: Python calls it for a missing attribute
    import pkg.leaf_dunder
""",
    "pkg/esc.py": """
def any_fn():
    import pkg.leaf_escaped
""",
    "pkg/esc2.py": """
def any_fn():
    import pkg.leaf_escaped2
""",
    "pkg/acc.py": """
def _m():                            # returns a module, but only to callers in this file
    from pkg import acc_t
    return acc_t
def use():
    _m().wanted()                    # rule 3: .wanted in a file that imports acc_t
""",
    "pkg/acc_t.py": """
def wanted():
    import pkg.leaf_wanted
def unwanted():
    import pkg.leaf_unwanted
""",
    "pkg/acc2.py": """
def _get():                          # returns a module to whoever calls it
    from pkg import acc2_t
    return acc2_t
""",
    "pkg/acc2_t.py": """
def other_fn():
    import pkg.leaf_far
""",
    "pkg/starter.py": """
import subprocess, sys
import pkg.child                     # imported too: being imported must not hide that it is also started
LOGGER = "pkg.not_started"           # names a module, but this is no program start
def go():
    subprocess.run([sys.executable, "-m", "pkg.child"])   # rule 5: started as a program
""",
    "pkg/child.py": """
if __name__ == "__main__":
    import pkg.leaf_child_main
""",
    "pkg/not_started.py": """
import pkg.leaf_not_started
""",
    **{f"pkg/leaf_{n}.py": "" for n in ("never", "entry_main", "go", "idle", "other", "routed", "shown", "hidden",
                                         "escaped", "escaped2", "wanted", "unwanted", "child_main", "not_started",
                                         "far", "typing", "dunder")},
}


def self_check(out=print) -> int:
    """Each rule, on a synthetic package: what must be reached is, and what must not be is not."""
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        for rel, src in SELF_CHECK.items():
            os.makedirs(os.path.join(tmp, os.path.dirname(rel)), exist_ok=True)
            with open(os.path.join(tmp, rel), "w", encoding="utf-8") as f:
                f.write(src)
        r = reach(tmp, "pkg.entry")
    got = r.modules
    want_in = [f"pkg.leaf_{n}" for n in ("entry_main", "go", "routed", "shown", "escaped", "escaped2", "wanted",
                                          "child_main", "far", "dunder")]
    want_out = [f"pkg.leaf_{n}" for n in ("never", "idle", "other", "hidden", "unwanted", "not_started",
                                           "typing")]
    cases = [(f"{m} is reached", m in got) for m in want_in] + [(f"{m} is not reached", m not in got) for m in want_out]
    cases.append(("the computed-name call is reported",
                  [u.split(" ", 1)[1] for u in r.unreviewed] == ["getattr(acc, NAME)"]))
    for label, ok in cases:
        out(f"  {'ok  ' if ok else 'FAIL'} {label}")
    ok = all(c for _, c in cases)
    out("self-check passed" if ok else "self-check FAILED")
    return 0 if ok else 1


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--watch-paths", action="store_true", help="print the computed watch-path list")
    p.add_argument("--json", action="store_true", help="with --watch-paths: print it as a JSON list")
    p.add_argument("--why", metavar="FILE", help="print how bars-api reaches FILE")
    p.add_argument("--module-level", action="store_true", help="print the size of the plain import closure")
    p.add_argument("--self-check", action="store_true")
    args = p.parse_args(argv)
    if args.self_check:
        return self_check()
    try:
        if args.module_level:
            print(f"{ENTRY}: the plain import closure (every import followed) holds {len(module_closure())} modules")
            return 0
        if args.why:
            target = args.why.replace("\\", "/").removesuffix(".py").removesuffix("/__init__").replace("/", ".")
            r = reach()
            if target not in r.modules:
                print(f"{args.why} is NOT reached from {ENTRY}")
                return 0
            print("\n".join(explain(r, ROOT, target)))
            return 0
        want, unreviewed = watch_paths(), sorted(reach().unreviewed)
    except (OSError, SyntaxError, RuntimeError) as exc:
        print(f"INCONCLUSIVE: {type(exc).__name__}: {exc}")
        return 2
    if unreviewed:
        print("UNREVIEWED: bars-api can run these calls that name their target at run time, which this walk "
              "cannot follow. Review each and add it to DYNAMIC with the modules it can load:")
        for site in unreviewed:
            print(f"  {site}")
        return 1
    if args.watch_paths:
        print(json.dumps(want, indent=2) if args.json else "\n".join(want))
        return 0
    have = stored_watch_paths()
    missing, extra = sorted(set(want) - set(have)), sorted(set(have) - set(want))
    print(f"{ENTRY}: {len(want)} watch paths computed; {CONFIG} lists {len(have)}")
    for f in missing:
        print(f"  MISSING from {CONFIG}: {f}")
    for f in extra:
        print(f"  EXTRA in {CONFIG}:   {f}")
    if missing or extra:
        print(f"RESULT: {CONFIG} watchPatterns differ from what bars-api runs. Rewrite them with "
              "`python tools/bars_api_closure.py --watch-paths --json`.")
        return 1
    print(f"RESULT: {CONFIG} watchPatterns equal what bars-api runs")
    return 0


if __name__ == "__main__":
    sys.exit(main())
