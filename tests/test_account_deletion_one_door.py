"""⛔ ONE DELETION DOOR (iOS app program PR-7b).

Every account deletion -- both admin endpoints and the self-serve executor -- goes through
`account_deletion.delete_account_now`, which records the tombstone first and runs the purges and
the cascade in order. A second path that called `_cascade_delete_user` itself would skip whatever
the door adds next (the tombstone already had to be added to two copies once). This walks every
Python file under api/ by AST and fails on any call of `_cascade_delete_user` outside the door,
and on an admin endpoint that does not call the door.
"""
from __future__ import annotations

import ast
import pathlib

REPO = pathlib.Path(__file__).resolve().parent.parent
DOOR = ("api/services/account_deletion.py", "delete_account_now")

#: The only other caller, and why. A new entry needs a reason that is not "it was quicker".
ALLOWED = {
    ("api/services/account_tombstones.py", "replay_on_db"):
        "a backup RESTORE replaying a deletion the door already recorded (its tombstone exists): "
        "rows only, never Stripe or a member's files on the machine running the restore",
}


def _calls(tree, name):
    """(enclosing function, line) for every call of `name` (bare or attribute)."""
    out = []

    def visit(node, fn):
        for child in ast.iter_child_nodes(node):
            here = child.name if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) else fn
            if isinstance(child, ast.Call):
                f = child.func
                called = f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else None
                if called == name:
                    out.append((fn, child.lineno))
            visit(child, here)

    visit(tree, None)
    return out


def _scan(name):
    found = []
    for path in sorted((REPO / "api").rglob("*.py")):
        rel = path.relative_to(REPO).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=rel)
        found += [(rel, fn, line) for fn, line in _calls(tree, name)]
    return found


def test_only_the_door_calls_the_cascade():
    calls = _scan("_cascade_delete_user")
    assert calls, "CONTROL: the scan found no call at all -- it is reading the wrong tree"
    outside = [c for c in calls if (c[0], c[1]) != DOOR and (c[0], c[1]) not in ALLOWED]
    assert outside == [], f"_cascade_delete_user called outside {DOOR}: {outside}"
    # the allowlist cannot outlive its callers
    assert {(c[0], c[1]) for c in calls} >= set(ALLOWED)


def test_both_admin_doors_and_the_executor_go_through_the_door():
    callers = {(rel, fn) for rel, fn, _line in _scan("delete_account_now")}
    for need in (("api/routers/auth.py", "admin_delete_user_by_id"),
                 ("api/routers/auth.py", "admin_delete_user"),
                 ("api/services/account_deletion.py", "run_one")):
        assert need in callers, f"{need} does not call delete_account_now"


def test_the_scan_can_fail():
    tree = ast.parse("def rogue(conn):\n    _cascade_delete_user(conn, 'x')\n")
    assert _calls(tree, "_cascade_delete_user") == [("rogue", 2)]
