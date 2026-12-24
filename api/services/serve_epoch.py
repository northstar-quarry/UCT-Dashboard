"""The SERVE-CODE epoch of `history_rev` (2026-11-29, review of #3232).

A deploy that changes a serve-time transform (the session calendar, the session clamp's exemption list, the off-grid
fold) changes the rows a client is SERVED with no stored write, so no series_meta rev and no
other epoch moves -- and a client keeping its rows older than `history_changed_from` would keep rows the new code no
longer serves. So the code those transforms run is part of `history_rev`: `EPOCH` is added to every served INTRADAY
`history_rev` (bar_contract; D/W/M never serve the pair), and it is bumped whenever that code changes.

The code is pinned, not hashed live: a live hash could FALL (history_rev must only rise; a browser refuses a lower
one). `SOURCE_SHA` is the digest `source_digest()` computes over
  * the functions of the serve chokepoint (`bars_fetch._fmt_sqlite_bars`) and of the off-grid fold
    (`intraday_grid.fold_for_serve`), with every function of the same module they call (transitively) and every
    MODULE-LEVEL name those functions read (a constant such as a bucket step, review of #3237 a),
  * `bar_rollup.tv_bucket_start` and `bars_fetch.bucket_60_et_unix_seconds` (the off-grid fold's bucket rule), with the
    same closure (review of #3237: the closure stops at module boundaries, so a cross-module input is ROOTED),
  * the whole modules they read their rules from (`extended_session`, `session_calendar`, `nyse_calendar`),
  * the bundled calendar data (`app/src/lib/marketClock/market_calendar.json`).
tests/test_serve_epoch.py fails when the digest moves while `SOURCE_SHA` does not: bump `EPOCH` by `STEP` and set
`SOURCE_SHA` to the new digest in the same commit (a client then replaces its copies once, which is the point). It
also fails when `EPOCH` is below origin/master's, or the digest moved from master's without `EPOCH` rising.
Line endings are normalised so a checkout's CRLF cannot move it, and Python COMMENTS are left out (2026-12-24): a
comment cannot change a served row, and #6320 rewrote only comments in nyse_calendar, which asked for a rise that would
have made every device drop and re-download its intraday history for nothing. Everything else counts, white space and
docstrings included. When only the way the digest is computed changes, `SOURCE_SHA` takes the new value and `EPOCH`
stays: the test recomputes the BASE's code with this file's method and lets it stand only when the two are equal.

SERVE FLAGS (review of #3237 b). A serve transform that reads an environment variable serves different rows when the
variable is set: no deploy, no epoch. Each one is listed in `SERVE_FLAGS` with its default, and the pair is never
served while one is off its default (`flags_at_default`). tests/test_serve_epoch.py fails when a reached function or
module reads an environment variable that is not listed, and when a reached function imports from a module that is
neither stdlib, rooted (the imported function reached), hashed whole, nor in `IMPORT_ALLOW` (`foreign_imports`).
"""
from __future__ import annotations

import ast
import hashlib
import io
import os
import tokenize
from pathlib import Path

STEP = 1_000_000
#: added to every served history_rev; ONLY RISES (bump by STEP with SOURCE_SHA)
#: 1 x STEP (2026-12-21, Lane R): 73e560c80a (2026-12-06) stopped clamping a currency pair (BTCUSD, ETHUSD) to the stock
#: session in extended_session.applies, so served crypto intraday rows changed with no stored write and no bump; a
#: device holding the clamped history (only the candles formed since the chart opened) keeps it until this rises.
EPOCH = 1_000_000
#: source_digest() of the serve code EPOCH was set for
SOURCE_SHA = "927f80ff9985acd4597d9ec18e2d222d047f1d7d8aea142d8e361e53515abfd3"
#: environment variables the intraday serve transforms read -> their default. Off its default, the pair is not served.
SERVE_FLAGS = {"BARS_OFFGRID_GUARD": "1"}

_ROOT = Path(__file__).resolve().parents[2]
CALENDAR = _ROOT / "app" / "src" / "lib" / "marketClock" / "market_calendar.json"
#: (module, entry functions): the entries and every same-module function they reach
FUNCTION_ROOTS = (
    ("api.services.bars_fetch", ("_fmt_sqlite_bars", "bucket_60_et_unix_seconds")),   # the latter: intraday_grid
    ("api.services.intraday_grid", ("fold_for_serve",)),
    ("api.services.bar_rollup", ("tv_bucket_start",)),        # bars_fetch.bucket_60_et_unix_seconds reads it
)
#: not followed: they never change an INTRADAY served row (the epoch is added to intraday tfs only, where the pair is
#: served; D/W/M never serve it, bar_contract.PAIR_UNSAFE_TFS) or they are not a transform (a queued repair is a
#: stored write and moves history_rev itself; `_bump` is a counter)
STOP = frozenset({"_reconcile_developing_week", "_reconcile_developing_month", "request_repair", "_bump"})
#: modules hashed whole: the rules the transforms read
WHOLE_MODULES = ("api.services.extended_session", "api.services.session_calendar", "api.services.nyse_calendar")
#: modules a reached function may import WITHOUT their code being pinned, each with why: they never change an intraday
#: served row (D/W/M only: the pair is never served there, bar_contract.PAIR_UNSAFE_TFS) or never change any row
IMPORT_ALLOW = {
    "api.services.date_bar_keys": "D/W key guard only",
    "api.services.bars_sanitize": "D/W/M only (sanitize_daily_bars)",
    "api.services.intraday_split_heal": "read-only (detect + log)",
}


def flags_at_default() -> bool:
    """Every serve flag at its default (the code `SOURCE_SHA` pins is the code that runs)."""
    return all(os.environ.get(k, d) == d for k, d in SERVE_FLAGS.items())


def _norm(text: str) -> bytes:
    return text.replace("\r\n", "\n").encode("utf-8")


def without_comments(src: str) -> str:
    """`src` (LF line endings) with its comments cut out: a line that held only a comment is gone, a comment after code
    is cut with the blanks before it, and every other character stays. The tokenizer finds them, so a '#' in a string is
    not one. Source that cannot be tokenized comes back whole (the digest then moves: the safe direction)."""
    try:
        at = {t.start[0]: t.start[1] for t in tokenize.generate_tokens(io.StringIO(src).readline)
              if t.type == tokenize.COMMENT}
    except (tokenize.TokenError, SyntaxError):
        return src
    out = []
    for i, line in enumerate(src.split("\n"), 1):
        if i not in at:
            out.append(line)
        elif line[:at[i]].strip():
            out.append(line[:at[i]].rstrip())
    return "\n".join(out)


def _module_file(name: str) -> Path:
    return _ROOT / (name.replace(".", "/") + ".py")


def _module_names(tree) -> dict:
    """Top-level names bound by an assignment -> the statement (a constant, a table, a compiled pattern)."""
    out = {}
    for n in tree.body:
        targets = n.targets if isinstance(n, ast.Assign) else [n.target] if isinstance(n, ast.AnnAssign) else []
        for t in targets:
            for x in ast.walk(t):
                if isinstance(x, ast.Name):
                    out[x.id] = n
    return out


def reached(src: str, roots) -> list:
    """[(name, source)] of the top-level functions of `src` reachable from `roots` by name, and of every module-level
    assignment they (or the assignments) read, in a stable order."""
    tree = ast.parse(src)
    defs = {n.name: n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    names = _module_names(tree)
    seen, todo = set(), [r for r in roots if r in defs]
    while todo:
        name = todo.pop()
        if name in seen or name in STOP:
            continue
        seen.add(name)
        node = defs.get(name) or names.get(name)
        for n in ast.walk(node):
            if isinstance(n, ast.Name) and (n.id in defs or n.id in names) and n.id not in seen:
                todo.append(n.id)                    # a call, a function bound by name, or a module-level name
    lines = src.splitlines()
    out = []
    for name in sorted(seen):
        node = defs.get(name) or names[name]
        out.append((name, "\n".join(lines[node.lineno - 1:node.end_lineno])))
    return out


def reached_functions(src: str, roots) -> list:
    return [(n, s) for n, s in reached(src, roots) if s.lstrip().startswith(("def ", "async def "))]


def _imported(node, here: str):
    """[(module, name or None)] an import statement binds (`from api.services import x` -> (api.services.x, None))."""
    out = []
    if isinstance(node, ast.Import):
        out += [(a.name, None) for a in node.names]
    elif isinstance(node, ast.ImportFrom) and node.module:
        for a in node.names:
            if node.module == "api.services":
                out.append((f"api.services.{a.name}", None))
            else:
                out.append((node.module, a.name))
    return out


def foreign_imports(read=None) -> list:
    """The imports reached serve code makes whose code the digest does not cover: [(where, module, name)]. A module
    is covered when it is stdlib, hashed whole, rooted (and the imported function reached there), or allowed."""
    import sys
    read = read or (lambda p: p.read_bytes())
    rooted = {m: {n for n, _ in reached(read(_module_file(m)).decode("utf-8").replace("\r\n", "\n"), r)}
              for m, r in FUNCTION_ROOTS}
    bad = []
    for mod, roots in FUNCTION_ROOTS:
        src = read(_module_file(mod)).decode("utf-8").replace("\r\n", "\n")
        tree = ast.parse(src)
        top = {}
        for n in tree.body:
            for m, nm in _imported(n, mod):
                bind = nm if nm is not None else m.rsplit(".", 1)[-1]
                if isinstance(n, ast.ImportFrom):
                    for a in n.names:
                        if (a.name == (nm or bind)):
                            top[a.asname or a.name] = (m, nm)
                else:
                    top[bind] = (m, nm)
        for name, body in reached(src, roots):
            used = []
            for n in ast.walk(ast.parse(body)):
                used += _imported(n, mod)
                if isinstance(n, ast.Name) and n.id in top:
                    used.append(top[n.id])
            for m, nm in used:
                root = m.split(".")[0]
                if root in sys.stdlib_module_names or root == "__future__" or m in WHOLE_MODULES or m in IMPORT_ALLOW:
                    continue
                if m in rooted and (nm is None or nm in rooted[m]):
                    continue
                bad.append((f"{mod}.{name}", m, nm))
    return sorted(set(bad))


def _read(path: Path) -> bytes:
    return path.read_bytes()


def sources(read=_read) -> list:
    """[(label, text)] of every piece of serve code the digest covers (the env census reads the same pieces)."""
    out = []
    for mod, roots in FUNCTION_ROOTS:
        src = read(_module_file(mod)).decode("utf-8").replace("\r\n", "\n")
        out += [(f"{mod}.{name}", body) for name, body in reached(src, roots)]
    for mod in WHOLE_MODULES:
        out.append((mod, read(_module_file(mod)).decode("utf-8").replace("\r\n", "\n")))
    return out


def source_digest(read=_read) -> str:
    """The digest of the intraday serve code (`read(path) -> bytes`: the file reader, replaceable in tests)."""
    h = hashlib.sha256()
    for label, text in sources(read):
        h.update(_norm(f"\n## {label}\n{without_comments(text)}"))
    h.update(b"\n## calendar\n" + read(CALENDAR).replace(b"\r\n", b"\n"))
    return h.hexdigest()
