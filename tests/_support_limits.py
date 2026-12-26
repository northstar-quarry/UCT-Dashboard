"""Rate limits in the support tests: every test starts from zero, whatever ran before it in the process.

Imported by name from the test modules (`from tests._support_limits import fresh`).

`fresh(limiter)` undoes two things:

* what earlier requests counted (the Limiter's storage), and
* repeated copies of a route's limit. slowapi keeps a route's limits in a table under the route function's
  name and ADDS to it every time the decorator runs. A test that runs api/routers/auth.py again with
  importlib.reload (tests/test_journal_workspace_flag.py does, once per test) leaves every route in it with one
  more copy of its limit, and a request then counts once per copy: after eleven reloads "10 an hour" refuses the
  FIRST request. Resetting the storage does not undo that, so the rate tests here failed whenever they shared a
  process with such a file (the sharded app/src pytest rails, 2026-12-25: 12 tests of
  test_support_conversation.py after test_journal_workspace_flag.py).

Production never reloads a router, so this is a test-process matter only.
"""
from __future__ import annotations


def _signature(lim) -> tuple:
    """What makes two entries of a route's table the same limit: every field, with a function named by its
    qualified name (a reload makes new function objects with the same name)."""
    out = []
    for name, value in sorted(vars(lim).items()):
        if callable(value):
            value = getattr(value, "__qualname__", type(value).__name__)
        out.append((name, str(value)))
    return tuple(out)


def one_copy_per_limit(limiter) -> int:
    """Leave one entry per distinct limit in slowapi's two route tables (the newest copy). How many went."""
    gone = 0
    for table in (limiter._route_limits, limiter._dynamic_route_limits):
        for limits in table.values():
            kept, seen = [], set()
            for lim in reversed(limits):
                sig = _signature(lim)
                if sig not in seen:
                    seen.add(sig)
                    kept.append(lim)
            gone += len(limits) - len(kept)
            limits[:] = list(reversed(kept))
    return gone


def fresh(limiter) -> None:
    """Nothing counted yet, and each route limited once."""
    one_copy_per_limit(limiter)
    limiter.reset()
