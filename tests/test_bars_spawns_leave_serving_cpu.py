"""Every thread a bars-api module starts leaves the serving CPU (review of #3120, M1).

With BARS_API_PIN_CPUS_ENABLED=1 the serving threads sit on one CPU and a new thread inherits its creator's CPU, so work
spawned LAZILY from a request thread (cold fetch, deepfill kick, SWR refresh, lazy flushers, the yfinance pool) would
run on the serving CPU. Every spawn in bars-api's modules wraps its callable in `bars_cpu_pin.bg(...)` (threads, timers)
or takes `initializer=bars_cpu_pin.to_background` (pools), keeping its own `threading.Thread` / `ThreadPoolExecutor`
so tests that swap those still see it. The census (`tools/bars_spawn_census.py`) fails on any other form."""
import threading

import pytest

import tools.bars_spawn_census as census
from api.services import bars_cpu_pin as pin


def test_no_bars_api_module_starts_an_unwrapped_thread():
    bad = census.census()
    assert not bad, "a thread started here would stay on the serving CPU; wrap its callable in _cpu_pin.bg(...) " \
                    "or give the pool initializer=_cpu_pin.to_background:\n" + "\n".join(
                        "  %(module)s:%(line)d bare %(call)s(%(label)s)" % b for b in bad)


def test_the_census_covers_the_lazy_spawners_the_review_named():
    sc = set(census.scope())
    for m in ("api/services/bars_fetch.py", "api/services/bars_sqlite.py", "api/index_bars.py",
              "api/services/yf_util.py", "api/routers/bars.py", "api/bars_api_main.py",
              # outside the bars globs, reached by bars-api (review of #3126): only the import graph finds them
              "api/services/intraday_split_heal.py", "api/services/bar_contract.py", "api/services/massive.py",
              "api/services/raw_price_view.py",
              # only the RUNTIME import graph (bars-api's own sys.modules) reaches these two
              "api/services/snapshot_hl.py", "api/services/session_guard.py"):
        assert m in sc, m
    assert "api/main.py" not in sc, "web's app module is excluded on purpose (see EXCLUDE)"
    import ast
    src = open(census.REPO / "api/services/bars_fetch.py", encoding="utf-8").read()
    tree = ast.parse(src)
    wraps = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
             and n.func.attr == "bg"]
    inits = [n for n in ast.walk(tree) if isinstance(n, ast.keyword) and n.arg == "initializer"
             and isinstance(n.value, ast.Attribute) and n.value.attr == "to_background"]
    assert len(wraps) >= 8 and len(inits) >= 3, "bars_fetch's spawns (deepfill, sincebg, reqdelta, snapwarm, pools)"


def test_the_scope_is_derived_not_typed():
    """The import graph adds modules no glob names; a new bars-api dependency joins the census by itself."""
    import fnmatch
    globbed = {m for m in census.scope() if any(fnmatch.fnmatch(m, g) for g in census.SCOPE_GLOBS)}
    derived = set(census.scope()) - globbed
    assert len(derived) >= 20 and "api/services/raw_price_view.py" in derived


@pytest.mark.parametrize("src", [
    "import threading\nthreading.Thread(target=f, name='x').start()\n",
    "import threading as _t\n_t.Thread(target=f).start()\n",
    "from concurrent.futures import ThreadPoolExecutor as P\nP(max_workers=2)\n",
    "from threading import Thread\nThread(target=f)\n",
    "import concurrent.futures as cf\ncf.ThreadPoolExecutor(2)\n",
    "import threading\nthreading.Timer(1, f).start()\n",
])
def test_the_census_catches_every_bare_form(src):
    assert census.findings_in("api/services/bars_x.py", src), src


def test_the_census_passes_the_wrapped_forms_and_the_one_allowed_server():
    ok = ("import threading\nfrom api.services import bars_cpu_pin as _cpu_pin\n"
          "threading.Thread(target=_cpu_pin.bg(f), name='x')\n"
          "threading.Timer(1, _cpu_pin.bg(f))\n"
          "import concurrent.futures as cf\ncf.ThreadPoolExecutor(2, initializer=_cpu_pin.to_background)\n")
    assert census.findings_in("api/services/bars_x.py", ok) == []
    assert census.findings_in("api/services/bars_x.py",
                              "import concurrent.futures as cf\ncf.ThreadPoolExecutor(2, initializer=g)\n"), \
        "an initializer of its own does not leave the serving CPU"
    srv = "import threading\nthreading.Thread(target=s.serve_forever, name='bars-api-leader-port')\n"
    assert census.findings_in("api/services/bars_api_roles.py", srv) == []
    assert census.findings_in("api/services/bars_fetch.py", srv), "the allowance is per module, not per name"


def test_armed_a_wrapped_thread_leaves_the_serving_cpu_on_itself(monkeypatch):
    moved = []
    monkeypatch.setattr(pin, "to_background", lambda: moved.append(threading.current_thread().name))
    pin.STATE["cpu"] = 3
    try:
        t = threading.Thread(target=pin.bg(lambda: None), name="lazy-x", daemon=True)
        t.start()
        t.join(5)
    finally:
        pin.STATE["cpu"] = None
    assert moved == ["lazy-x"], "its first act, on the new thread"


def test_unarmed_bg_returns_the_callable_itself():
    f = lambda: None  # noqa: E731
    assert pin.bg(f) is f and pin.bg(None) is None


def test_a_pool_built_before_the_claim_still_moves_its_workers(monkeypatch):
    """`initializer=_cpu_pin.to_background` runs as each worker STARTS: a pool built at import, before the claim,
    moves the workers it starts lazily after it."""
    from concurrent.futures import ThreadPoolExecutor
    ex = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pool-x", initializer=pin.to_background)
    calls = []
    monkeypatch.setattr(pin.os, "sched_setaffinity", lambda tid, cpus: calls.append(set(cpus)), raising=False)
    pin.STATE.update({"cpu": 3, "background": [0, 1, 2]})
    try:
        assert ex.submit(lambda: 7).result(5) == 7
    finally:
        ex.shutdown(wait=True)
        pin.STATE.update({"cpu": None, "background": None})
    assert calls == [{0, 1, 2}], "the worker moved to the background set as it started"
