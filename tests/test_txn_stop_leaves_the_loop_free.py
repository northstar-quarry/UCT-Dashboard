"""The website's shutdown never blocks its own event loop on the release-links thread (2026-12-24 05:45Z: a page for a
1,454 ms freeze of a process that was already going away)."""
import ast
import asyncio
import threading
import time
from pathlib import Path

from api.routers import trade_exchange_news as txn


def test_the_loop_runs_while_the_thread_is_waited_for(monkeypatch):
    done = []
    monkeypatch.setattr(txn.txn_release_links, "stop", lambda: (time.sleep(0.4), done.append("links")))
    for name in ("txn_integrity", "txn_reconcile", "txn_pipeline"):
        monkeypatch.setattr(getattr(txn, name), "stop", lambda name=name: done.append((name, threading.get_ident())))
    monkeypatch.setattr(txn._loop_lag, "stop", lambda: done.append(("lag", threading.get_ident())))

    async def run():
        ticks = 0
        task = asyncio.ensure_future(txn.stop_background())
        while not task.done():
            await asyncio.sleep(0.01)
            ticks += 1
        await task
        return ticks

    assert asyncio.run(run()) >= 5                       # a blocked loop gets one tick in, after the wait
    me = threading.get_ident()                           # the others cancel this loop's tasks: on its thread, after the wait
    assert done == ["links", ("lag", me), ("txn_integrity", me), ("txn_reconcile", me), ("txn_pipeline", me)]


def test_the_lifespan_awaits_it():
    tree = ast.parse((Path(__file__).resolve().parents[1] / "api" / "main.py").read_text(encoding="utf-8"))
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
             and n.func.attr == "stop_background"]
    awaited = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Await)}
    assert calls and all(id(c) in awaited for c in calls)
