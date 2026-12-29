"""The serve-code epoch of history_rev (api/services/serve_epoch.py, review of #3232 / #3237).

A deploy that changes an intraday serve transform changes served rows with no stored write. The code is pinned by
digest; when it moves, `EPOCH` must rise by `STEP` and `SOURCE_SHA` take the new digest, in the same commit.
"""
from __future__ import annotations

import ast
import os
import re
import subprocess

import pytest

from api.services import bar_contract
from api.services import serve_epoch as se


#: ⚠️ RED ON PURPOSE (2026-12-10) while the serve code's digest is this one. #4062 (2026-12-06) changed
#: `extended_session` without a bump: currency pairs (BTCUSD, ETHUSD) keep their overnight and weekend bars, and no other
#: series changed. A bump makes every browser re-read its whole intraday history once, which that is not worth; the next
#: real change to the serve code bumps EPOCH for both. Delete this, and `_whose`, then.
WAITING_SHA = "586ea40408062da6e1e7740db673a636de76824a2fe06551b565e7f80cd581e8"


def _whose(got: str) -> str:
    if got == WAITING_SHA:
        return ("KNOWN, AND NOT YOURS: red on purpose since 2026-12-06 (#4062 changed extended_session for currency pairs "
                "alone, and a bump would make every browser re-read its intraday history once). It stays red until the "
                "next real change to the serve code bumps EPOCH. Do not bump it for this. ")
    return "YOURS: this change moves the intraday serve code, so it makes the bump. "


def test_a_known_red_is_told_from_a_new_one():
    assert _whose(WAITING_SHA).startswith("KNOWN, AND NOT YOURS") and _whose(se.SOURCE_SHA).startswith("YOURS")


def test_the_pinned_digest_is_the_serve_code():
    got = se.source_digest()
    assert got == se.SOURCE_SHA, _whose(got) + (
        "the intraday serve code changed (bars_fetch._fmt_sqlite_bars / intraday_grid.fold_for_serve, what they call "
        "and the module-level names they read, extended_session, session_calendar, market_calendar.json): served "
        f"intraday rows may change with no stored write. In the SAME commit set serve_epoch.EPOCH = "
        f"{se.EPOCH + se.STEP} and SOURCE_SHA = '{got}'.")


# ── (c) only rises: against origin/master, not a list this commit can edit ───────────────────────────────────────

def _git(*args):
    r = subprocess.run(["git", *args], cwd=se._ROOT, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def _base_rev():
    """The base this commit lands on: origin/master's merge base (a PR), or the first parent (a master commit). None
    when the checkout has no such history."""
    head = (_git("rev-parse", "HEAD") or "").strip()
    master = (_git("rev-parse", "--verify", "-q", "origin/master") or "").strip()
    base = None
    if master and master != head:
        base = (_git("merge-base", "HEAD", "origin/master") or "").strip() or None
    if base is None or base == head:
        base = (_git("rev-parse", "--verify", "-q", "HEAD^1") or "").strip() or None
    return base


def _base_module(rev):
    return _git("show", f"{rev}:api/services/serve_epoch.py") or ""     # "" = the base predates the module


def _base_code_digest(rev):
    """The base's serve code under THIS file's digest. None when it cannot be read there (then nothing is excused)."""
    def read(path):
        rel = path.resolve().relative_to(se._ROOT.resolve()).as_posix()
        r = subprocess.run(["git", "show", f"{rev}:{rel}"], cwd=se._ROOT, capture_output=True)
        if r.returncode:
            raise FileNotFoundError(rel)
        return r.stdout
    try:
        return se.source_digest(read)
    except (FileNotFoundError, SyntaxError, KeyError):
        return None


def _consts(src: str) -> dict:
    out = {}
    for n in ast.parse(src).body:
        if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name) \
                and isinstance(n.value, ast.Constant):
            out[n.targets[0].id] = n.value.value
    return out


def _rises(base: dict, head: dict, base_code: str | None = None) -> list:
    """`base_code`: the base's own serve code under the head's digest. Equal to the head's pin = the code is the same and
    only the way it is measured (or a comment) changed, so no served row can have moved."""
    bad = []
    if head["EPOCH"] < base["EPOCH"]:
        bad.append(f"EPOCH fell: {base['EPOCH']} -> {head['EPOCH']} (a browser refuses a lower history_rev)")
    if head["SOURCE_SHA"] not in (base["SOURCE_SHA"], base_code) and head["EPOCH"] <= base["EPOCH"]:
        bad.append("the pinned serve code changed but EPOCH did not rise")
    if head["EPOCH"] % head["STEP"]:
        bad.append("EPOCH is not a multiple of STEP")
    return bad


def test_EPOCH_only_rises_against_the_base_it_lands_on():
    rev = _base_rev()
    if rev is None:
        if os.environ.get("CI"):
            pytest.fail("CI checkout without origin/master or a parent commit: the only-rises rail cannot run")
        pytest.skip("no git history to compare with (a local checkout without origin/master)")
    src = _base_module(rev)
    head = _consts((se._ROOT / "api" / "services" / "serve_epoch.py").read_text(encoding="utf-8"))
    base = _consts(src) if src and "EPOCH" in _consts(src) else {"EPOCH": 0, "SOURCE_SHA": head["SOURCE_SHA"], "STEP": 1}
    bad = _rises(base, head, _base_code_digest(rev))
    assert not bad, bad


def test_the_only_rises_rail_can_FAIL():
    base = {"EPOCH": 2_000_000, "SOURCE_SHA": "a", "STEP": 1_000_000}
    assert _rises(base, dict(base, EPOCH=1_000_000))                  # fell
    assert _rises(base, dict(base, SOURCE_SHA="b"))                   # code moved, epoch did not
    assert not _rises(base, dict(base, SOURCE_SHA="b", EPOCH=3_000_000))
    assert not _rises(base, dict(base))
    same = dict(base, SOURCE_SHA="b")                                 # a new pin over the base's own code: excused ...
    assert not _rises(base, same, base_code="b")
    assert _rises(base, same, base_code="c") and _rises(base, same, base_code=None)          # ... only when proved
    assert _rises(base, dict(same, EPOCH=1_000_000), base_code="b")                          # and never for a fall


# ── (a) what the digest covers ───────────────────────────────────────────────────────────────────────────────────

def _reader(patch):
    def read(path):
        return patch(path, path.read_bytes())
    return read


def _sub(name, pat, rep):
    def patch(path, b):
        if path.name != name:
            return b
        out, n = re.subn(pat, rep, b, count=1)
        assert n == 1, (name, pat)
        return out
    return patch


@pytest.mark.parametrize("name,pat,rep", [
    ("bars_fetch.py", rb"def _clamp_exempt\(ticker: str\) -> bool:", b"def _clamp_exempt(ticker: str)  -> bool:"),
    ("intraday_grid.py", rb"def fold\(", b"def fold( "),
    ("intraday_grid.py", rb"\nSTEP_S = ", b"\nSTEP_S  = "),            # a module-level constant a reached fn reads
    ("extended_session.py", rb"\Z", b" "),
    ("session_calendar.py", rb"\Z", b" "),
    ("market_calendar.json", rb"\Z", b" "),
    ("nyse_calendar.py", rb"\Z", b" "),                               # intraday_grid._close_min's early closes
    ("bars_fetch.py", rb"def bucket_60_et_unix_seconds\(", b"def bucket_60_et_unix_seconds( "),   # bucket_start's
    ("bar_rollup.py", rb"def tv_bucket_start\(", b"def tv_bucket_start( "),
])
def test_a_change_to_the_serve_code_moves_the_digest(name, pat, rep):
    assert se.source_digest(_reader(_sub(name, pat, rep))) != se.SOURCE_SHA


@pytest.mark.parametrize("name,pat,rep", [
    ("nyse_calendar.py", rb"\n#: ", b"\n#: reworded "),                          # #6320: comments only, 2026-12-24
    ("extended_session.py", rb"\Z", b"# a last word\n"),
    ("bars_fetch.py", rb"(def _clamp_exempt\(ticker: str\) -> bool:)", rb"\1  # why"),
    ("intraday_grid.py", rb"(\nSTEP_S = [^\n#]*[^\n# ])", rb"\1   # seconds"),
])
def test_a_comment_does_not_move_it(name, pat, rep):
    assert se.source_digest(_reader(_sub(name, pat, rep))) == se.SOURCE_SHA


def test_only_comments_are_left_out():
    src = 'A = "#1"  # one\n# gone\nB = \'\'\'x\n# kept\n\'\'\'\n\nC = 2 \n'
    assert se.without_comments(src) == 'A = "#1"\nB = \'\'\'x\n# kept\n\'\'\'\n\nC = 2 \n'
    assert se.without_comments("x = (1  # open\n") == "x = (1  # open\n"       # not tokenizable: whole, so it counts


def test_repair_and_counter_code_does_not_move_it():
    patch = _sub("intraday_grid.py", rb"def request_repair\(", b"def request_repair( ")
    got = se.source_digest(_reader(patch))
    assert got == se.SOURCE_SHA, _whose(got)


def test_the_closure_reaches_the_chokepoint_the_fold_and_their_constants():
    labels = {lbl for lbl, _ in se.sources()}
    for want in ("bars_fetch._fmt_sqlite_bars", "bars_fetch._clamp_to_extended_session", "intraday_grid.fold",
                 "intraday_grid.is_aligned", "intraday_grid.STEP_S", "intraday_grid.enabled"):
        assert f"api.services.{want}" in labels, want
    assert "api.services.intraday_grid.request_repair" not in labels


# ── (b) serve flags ──────────────────────────────────────────────────────────────────────────────────────────────

def _env_reads(text: str):
    """(names read from the environment by literal, number of reads that name no literal)."""
    names, opaque = set(), 0
    tree = ast.parse(text)
    for n in ast.walk(tree):
        env = None
        if isinstance(n, ast.Call):
            f = n.func
            if isinstance(f, ast.Attribute) and f.attr in ("get", "getenv", "pop", "setdefault") \
                    and ("environ" in ast.unparse(f.value) or ast.unparse(f.value) == "os"):
                env = n.args[0] if n.args else None
            elif isinstance(f, ast.Name) and f.id == "getenv":
                env = n.args[0] if n.args else None
            else:
                continue
        elif isinstance(n, ast.Subscript) and "environ" in ast.unparse(n.value):
            env = n.slice
        else:
            continue
        if isinstance(env, ast.Constant) and isinstance(env.value, str):
            names.add(env.value)
        else:
            opaque += 1
    return names, opaque


def test_every_environment_read_of_the_serve_code_is_a_listed_flag():
    found, opaque = set(), []
    for label, text in se.sources():
        names, n = _env_reads(text)
        found |= names
        if n:
            opaque.append(label)
    assert not opaque, f"serve code reads the environment by a computed name: {opaque}"
    unlisted = found - set(se.SERVE_FLAGS)
    assert not unlisted, (f"serve code reads {sorted(unlisted)}: list each in serve_epoch.SERVE_FLAGS with its default "
                          "(the pair is not served while it is off its default)")
    assert set(se.SERVE_FLAGS) <= found, "a listed flag no serve code reads: drop it"


def test_the_env_census_can_FAIL():
    names, opaque = _env_reads("def f():\n    a = os.environ.get('X', '1')\n    b = os.getenv(k)\n"
                               "    c = os.environ['Y']\n")
    assert names == {"X", "Y"} and opaque == 1


def test_a_serve_flag_off_its_default_nulls_the_pair(monkeypatch):
    meta = {"history_changed_from": 1795300200, "history_changed_since": 1}
    grid = bar_contract.grid_for("5")
    assert bar_contract.changed_from_fields("5", grid, meta, 0)["history_changed_from"] == 1795300200
    monkeypatch.setenv("BARS_OFFGRID_GUARD", "0")
    o = bar_contract.changed_from_fields("5", grid, meta, 0)
    assert o["history_changed_from"] is None and o["history_changed_since"] is None
    monkeypatch.setenv("BARS_OFFGRID_GUARD", "1")
    assert bar_contract.changed_from_fields("5", grid, meta, 0)["history_changed_from"] == 1795300200


def test_the_epoch_reaches_every_intraday_history_rev_and_no_DWM_one(monkeypatch):
    monkeypatch.setattr(se, "EPOCH", 7 * se.STEP)
    meta = {"rev": 5, "history_rev": 100, "history_changed_from": 1795300200, "history_changed_since": 90}
    for tf in ("5", "15", "60"):
        out = bar_contract.compute("AAA", tf, None, [], store_backed=True, meta=dict(meta))
        assert out["history_epoch"] >= 7 * se.STEP and out["history_rev"] == 100 + out["history_epoch"]
        assert out["history_changed_since"] == 90 + out["history_epoch"]
    for tf in ("D", "W", "M"):
        base = bar_contract.compute("AAA", tf, None, [], store_backed=True, meta=dict(meta))
        monkeypatch.setattr(se, "EPOCH", 0)
        again = bar_contract.compute("AAA", tf, None, [], store_backed=True, meta=dict(meta))
        monkeypatch.setattr(se, "EPOCH", 7 * se.STEP)
        assert base["history_rev"] == again["history_rev"], tf



# ── the closure stops at module boundaries: a cross-module input must be rooted, hashed whole, or allowed ────────

def test_no_reached_function_imports_unpinned_code():
    bad = se.foreign_imports()
    assert not bad, (f"reached serve code imports code the digest does not cover: {bad}. Root the function "
                     "(FUNCTION_ROOTS), hash the module whole (WHOLE_MODULES), or, if it never changes an intraday "
                     "served row, allow it with a reason (IMPORT_ALLOW)")


def _inject(name: str, after_def: bytes, line: bytes):
    """A reader whose `name` file has `line` inserted as the first statement of the function `after_def` starts."""
    def read(p):
        b = p.read_bytes()
        if p.name != name:
            return b
        i = b.index(after_def)
        j = b.index(b"\n", i)
        return b[:j + 1] + line + b[j + 1:]
    return read


def test_the_import_census_can_FAIL():
    bad = se.foreign_imports(read=_inject("intraday_grid.py", b"def is_aligned(",
                                          b"    from api.services.some_cache import lookup  # noqa: F401\n"))
    assert ("api.services.intraday_grid.is_aligned", "api.services.some_cache", "lookup") in bad
    # a function of a ROOTED module that the closure does not reach is not covered either
    bad = se.foreign_imports(read=_inject("intraday_grid.py", b"def is_aligned(",
                                          b"    from api.services.bars_fetch import _fetch_intraday_range  # noqa: F401\n"))
    assert any(m == "api.services.bars_fetch" and n == "_fetch_intraday_range" for _w, m, n in bad)
    # stdlib, whole-hashed and allowed modules are covered
    for ok in (b"    import json  # noqa: F401\n", b"    from api.services import nyse_calendar  # noqa: F401\n",
               b"    from api.services.bars_sanitize import x  # noqa: F401\n"):
        assert not se.foreign_imports(read=_inject("intraday_grid.py", b"def is_aligned(", ok)), ok
