"""The SERVE-CODE epoch of `history_rev` (2026-11-29, review of #3232).

A deploy that changes a serve-time transform (the session calendar, the session clamp's exemption list, the off-grid
fold) changes the rows a client is SERVED with no stored write, so no series_meta rev and no
other epoch moves -- and a client keeping its rows older than `history_changed_from` would keep rows the new code no
longer serves. So the code those transforms run is part of `history_rev`: `EPOCH` is added to every served INTRADAY
`history_rev` (bar_contract; D/W/M never serve the pair), and it is bumped whenever that code changes.

The code is pinned, not hashed live: a live hash could FALL (history_rev must only rise; a browser refuses a lower
one). `SOURCE_SHA` is the digest `source_digest()` computes over
  * the functions of the serve chokepoint (`bars_fetch._fmt_sqlite_bars`) and of the off-grid fold
    (`intraday_grid.fold_for_serve`), with every function of the same module they call (transitively),
  * the whole modules they read their rules from (`extended_session`, `session_calendar`),
  * the bundled calendar data (`app/src/lib/marketClock/market_calendar.json`).
tests/test_serve_epoch.py fails when the digest moves while `SOURCE_SHA` does not: bump `EPOCH` by `STEP` and set
`SOURCE_SHA` to the new digest in the same commit (a client then replaces its copies once, which is the point).
Line endings are normalised so a checkout's CRLF cannot move it.
"""
from __future__ import annotations

import ast
import hashlib
from pathlib import Path

STEP = 1_000_000
#: added to every served history_rev; ONLY RISES (bump by STEP with SOURCE_SHA)
EPOCH = 0
#: source_digest() of the serve code EPOCH was set for
SOURCE_SHA = "7b92582f00e415433c964eaeb8739a54cb6f77dc4716fa1308b8b02ee642635f"

_ROOT = Path(__file__).resolve().parents[2]
CALENDAR = _ROOT / "app" / "src" / "lib" / "marketClock" / "market_calendar.json"
#: (module, entry functions): the entries and every same-module function they reach
FUNCTION_ROOTS = (
    ("api.services.bars_fetch", ("_fmt_sqlite_bars",)),
    ("api.services.intraday_grid", ("fold_for_serve",)),
)
#: not followed: they never change an INTRADAY served row (the epoch is added to intraday tfs only, where the pair is
#: served; D/W/M never serve it, bar_contract.PAIR_UNSAFE_TFS) or they are not a transform (a queued repair is a
#: stored write and moves history_rev itself; `_bump` is a counter)
STOP = frozenset({"_reconcile_developing_week", "_reconcile_developing_month", "request_repair", "_bump"})
#: modules hashed whole: the rules the transforms read
WHOLE_MODULES = ("api.services.extended_session", "api.services.session_calendar")


def _norm(text: str) -> bytes:
    return text.replace("\r\n", "\n").encode("utf-8")


def _module_file(name: str) -> Path:
    return _ROOT / (name.replace(".", "/") + ".py")


def reached_functions(src: str, roots) -> list:
    """The top-level functions of `src` reachable from `roots` by direct-name calls, in a stable order."""
    tree = ast.parse(src)
    defs = {n.name: n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    seen, todo = set(), [r for r in roots if r in defs]
    while todo:
        name = todo.pop()
        if name in seen or name in STOP:
            continue
        seen.add(name)
        for n in ast.walk(defs[name]):
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in defs:
                todo.append(n.func.id)
            elif isinstance(n, ast.Name) and n.id in defs and n.id not in seen:
                todo.append(n.id)                    # a function passed / bound by name (key_guard = _dk.key_ok)
    lines = src.splitlines()
    return [(name, "\n".join(lines[defs[name].lineno - 1:defs[name].end_lineno])) for name in sorted(seen)]


def _read(path: Path) -> bytes:
    return path.read_bytes()


def source_digest(read=_read) -> str:
    """The digest of the intraday serve code (`read(path) -> bytes`: the file reader, replaceable in tests)."""
    h = hashlib.sha256()
    for mod, roots in FUNCTION_ROOTS:
        src = read(_module_file(mod)).decode("utf-8").replace("\r\n", "\n")
        for name, body in reached_functions(src, roots):
            h.update(_norm(f"\n## {mod}.{name}\n{body}"))
    for mod in WHOLE_MODULES:
        h.update(_norm(f"\n## {mod}\n" + read(_module_file(mod)).decode("utf-8")))
    h.update(b"\n## calendar\n" + read(CALENDAR).replace(b"\r\n", b"\n"))
    return h.hexdigest()


