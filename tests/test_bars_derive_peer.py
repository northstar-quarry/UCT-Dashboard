"""THE TWO SERVICES SWITCH TOGETHER (2026-12-18; bars_fetch.derive_mode / derive_peer_step / derive_peer_start).

bars-api's store answers /api/bars and the worker's builds the device packs; each read BARS_DERIVE_FROM_BASE from its
own env, so one could run the rule while the other did not, and the server's 15m / 30m / 60m and the packs' differed.
Now each stamps its own switch in R2 (`bars-derive/mode-<role>.json`) and the mode in force is the LOWER of its own
and the peer's FRESH stamp (off < dry < on). Fail closed: no stamp, an unreadable one or a stale one is not on.

The suite's conftest gives every test a fresh "on" peer (`_derive_peer_on`) so the env alone decides elsewhere; every
test here sets the peer itself first.
"""
import ast
import json
import pathlib
import time
import types

import pytest

from api.services import bars_derive_backfill as bf
from api.services import bars_fetch
from api.services import ffseed_intraday

ENV = bars_fetch.DERIVE_ENV
REPO = pathlib.Path(__file__).resolve().parents[1]
KEY = bars_fetch.DERIVE_PEER_KEY


@pytest.fixture
def peer(monkeypatch):
    """`peer(mode, age_s)`: the other service's stamp as last read (mode None: nothing read)."""
    monkeypatch.delenv("BARS_DERIVE_PEER_TTL_S", raising=False)
    for k, v in (("mode", None), ("at", 0.0), ("until", 0.0), ("peer_not_on", 0), ("last", None), ("errors", 0),
                 ("steps", 0), ("role", None), ("read_at", 0.0), ("stamped_at", 0.0)):
        monkeypatch.setitem(bars_fetch._DERIVE_PEER, k, v)

    def set_(mode, age_s=0.0):
        """Read now, through the step's own bookkeeping (`_derive_peer_take`)."""
        now = time.time()
        bars_fetch._derive_peer_take(mode, now - age_s if mode is not None else 0.0, now)
    return set_


# ---- the clamp -----------------------------------------------------------------------------------------------------

def test_on_with_no_peer_stamp_runs_dry_and_is_counted(peer, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    peer(None)
    assert bars_fetch.derive_own_mode() == "on"
    assert bars_fetch.derive_mode() == "dry"
    assert bars_fetch.derive_mode() == "dry"
    assert bars_fetch._DERIVE_PEER["peer_not_on"] == 2


def test_on_with_a_fresh_on_stamp_is_on(peer, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    peer("on", age_s=30)
    assert bars_fetch.derive_mode() == "on"
    assert bars_fetch._DERIVE_PEER["peer_not_on"] == 0


def test_a_stale_on_stamp_is_not_on(peer, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    peer("on", age_s=bars_fetch.derive_peer_ttl_s() + 5)
    assert bars_fetch.derive_mode() == "dry"
    monkeypatch.setenv("BARS_DERIVE_PEER_TTL_S", "60")       # the TTL is the knob that decides it
    peer("on", age_s=90)
    assert bars_fetch.derive_mode() == "dry"
    peer("on", age_s=30)
    assert bars_fetch.derive_mode() == "on"


def test_the_age_left_runs_down_on_the_monotonic_clock(peer, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(bars_fetch, "_monotonic", lambda: clock[0])
    monkeypatch.setenv(ENV, "1")
    peer("on", age_s=bars_fetch.derive_peer_ttl_s() - 100)        # 100 s of trust left when read
    assert bars_fetch.derive_mode() == "on"
    clock[0] += 99
    assert bars_fetch.derive_mode() == "on"
    clock[0] += 2
    assert bars_fetch.derive_mode() == "dry"


def test_a_pinned_or_jumping_wall_clock_neither_stretches_nor_shrinks_it(peer, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    peer("on")
    for wall in (0.0, time.time() - 86_400 * 9, time.time() + 86_400 * 9):     # a test's pinned clock; an NTP jump
        monkeypatch.setattr(bars_fetch._time, "time", lambda w=wall: w)
        assert bars_fetch.derive_mode() == "on"
    monkeypatch.undo()
    monkeypatch.setenv(ENV, "1")
    peer("on", age_s=bars_fetch.derive_peer_ttl_s() + 5)
    monkeypatch.setattr(bars_fetch._time, "time", lambda: 0.0)
    assert bars_fetch.derive_mode() == "dry"


def test_a_stamp_from_the_future_is_not_fresh_either(peer, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    peer("on", age_s=-(bars_fetch.derive_peer_ttl_s() + 5))
    assert bars_fetch.derive_mode() == "dry"


def test_peer_dry_is_dry(peer, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    peer("dry")
    assert bars_fetch.derive_mode() == "dry"


def test_peer_off_is_off(peer, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    peer("off")
    assert bars_fetch.derive_mode() == "off"


@pytest.mark.parametrize("stamp", [None, "off", "dry", "on"])
@pytest.mark.parametrize("age", [0.0, 10_000.0])
def test_own_off_is_off_whatever_the_peer_says(peer, monkeypatch, stamp, age):
    monkeypatch.delenv(ENV, raising=False)
    peer(stamp, age_s=age)
    assert bars_fetch.derive_mode() == "off"
    monkeypatch.setenv(ENV, "0")
    assert bars_fetch.derive_mode() == "off"


def test_own_dry_stays_dry_beside_an_on_peer(peer, monkeypatch):
    monkeypatch.setenv(ENV, "dry")
    peer("on")
    assert bars_fetch.derive_mode() == "dry"
    peer(None)
    assert bars_fetch.derive_mode() == "dry"


# ---- the readers inherit it: the backfill's mode and the worker's timeframe roles ----------------------------------

def test_the_backfill_and_tf_roles_read_the_clamped_mode(peer, monkeypatch):
    monkeypatch.setenv(ENV, "dry")
    dry_roles = ffseed_intraday.tf_roles()
    monkeypatch.setenv(ENV, "1")
    peer("on")
    on_roles = ffseed_intraday.tf_roles()
    assert bf.mode() == "on" and on_roles != dry_roles
    assert on_roles[2] == bars_fetch._LIVE_BASE_TF                 # the 5m is the base: 15m is derived too
    peer(None)                                                     # the worker sees no stamp from bars-api
    assert bf.mode() == "dry"
    assert ffseed_intraday.tf_roles() == dry_roles                 # the packs keep the native 15m, like bars-api
    peer("on", age_s=bars_fetch.derive_peer_ttl_s() + 1)
    assert bf.mode() == "dry" and ffseed_intraday.tf_roles() == dry_roles
    monkeypatch.setenv(ENV, "undo")                                # the backfill's undo is its own, never clamped
    assert bf.mode() == "undo"


# ---- the stamp: a round trip through a fake R2 ----------------------------------------------------------------------

class FakeR2:
    def __init__(self):
        self.objs: dict = {}
        self.fail_get = False
        self.fail_put = False

    def get(self, key):
        if self.fail_get:
            raise OSError("R2 down")
        return self.objs.get(key)

    def put(self, key, data, content_type):
        assert content_type == "application/json"
        if self.fail_put:
            return False
        self.objs[key] = data
        return True


def test_the_stamp_round_trips_between_the_two_roles(peer, monkeypatch):
    r2 = FakeR2()
    monkeypatch.setenv(ENV, "1")
    t0 = time.time()
    st = bars_fetch.derive_peer_step("bars-api", r2.get, r2.put, now=t0)
    assert json.loads(r2.objs[KEY.format(role="bars-api")]) == {"mode": "on", "at": t0}
    assert st["peer"] is None and st["mode"] == "dry"              # the worker has stamped nothing yet
    assert bars_fetch.derive_mode() == "dry"

    st = bars_fetch.derive_peer_step("worker", r2.get, r2.put, now=t0 + 1)   # the worker's step (same env here)
    assert json.loads(r2.objs[KEY.format(role="worker")]) == {"mode": "on", "at": t0 + 1}
    assert st["peer"] == "on" and st["peer_fresh"] and st["mode"] == "on"    # it read bars-api's stamp
    assert bars_fetch.derive_mode() == "on"

    st = bars_fetch.derive_peer_step("bars-api", r2.get, r2.put, now=t0 + 2)
    assert st["peer"] == "on" and bars_fetch.derive_mode() == "on"
    assert st["role"] == "bars-api" and st["stamped_at"] == t0 + 2

    # the worker goes back to dry: bars-api reads it on its next step and follows
    r2.objs[KEY.format(role="worker")] = json.dumps({"mode": "dry", "at": time.time()}).encode()
    bars_fetch.derive_peer_step("bars-api", r2.get, r2.put)
    assert bars_fetch.derive_mode() == "dry"


@pytest.mark.parametrize("blob", [None, b"", b"not json", b"[]", b'{"mode": "on"}', b'{"mode": "yes", "at": 5}',
                                  b'{"mode": "on", "at": "NaN"}', b'{"mode": "on", "at": 0}'])
def test_an_unreadable_peer_stamp_is_not_on_at_once(peer, monkeypatch, blob):
    r2 = FakeR2()
    monkeypatch.setenv(ENV, "1")
    peer("on")                                                     # it WAS on: the bad read must drop it now
    if blob is not None:
        r2.objs[KEY.format(role="worker")] = blob
    st = bars_fetch.derive_peer_step("bars-api", r2.get, r2.put)
    assert st["peer"] is None and bars_fetch.derive_mode() == "dry"


def test_a_failing_get_is_not_on_and_a_failing_put_is_counted(peer, monkeypatch):
    r2 = FakeR2()
    monkeypatch.setenv(ENV, "1")
    peer("on")
    r2.fail_get = True
    st = bars_fetch.derive_peer_step("bars-api", r2.get, r2.put)            # (the real clock: only the get fails)
    stamped_at = st["stamped_at"]
    assert bars_fetch.derive_mode() == "dry" and stamped_at > 0 and st["errors"] == 0 and st["peer"] is None
    r2.fail_get, r2.fail_put = False, True
    r2.objs[KEY.format(role="worker")] = json.dumps({"mode": "on", "at": time.time()}).encode()
    st = bars_fetch.derive_peer_step("bars-api", r2.get, r2.put)
    assert st["errors"] == 1 and st["stamped_at"] == stamped_at and bars_fetch.derive_mode() == "on"


def test_the_step_never_raises_and_fails_closed(peer, monkeypatch):
    monkeypatch.setenv(ENV, "1")
    peer("on")
    st = bars_fetch.derive_peer_step("web", lambda k: None, lambda k, d, c: True)
    assert st["mode"] == "dry" and "error" in st


def test_without_r2_credentials_nothing_is_read_and_the_stamp_ages_out(peer, monkeypatch):
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: False)
    monkeypatch.setattr(data_sync, "get_bytes", lambda k: pytest.fail("read without credentials"))
    monkeypatch.setenv(ENV, "1")
    peer("on", age_s=bars_fetch.derive_peer_ttl_s() + 1)
    bars_fetch.derive_peer_step("worker")
    assert bars_fetch.derive_mode() == "dry"


# ---- the thread: its own cadence, once per process -----------------------------------------------------------------

def test_the_start_runs_one_thread_per_process_on_its_own_cadence(peer, monkeypatch):
    started, steps, waits = [], [], []

    class Stop(BaseException):
        pass

    class FakeThread:
        def __init__(self, target, daemon, name):
            started.append((name, daemon))
            self.target = target

        def start(self):
            with pytest.raises(Stop):
                self.target()

    class FakeEvent:
        def wait(self, s):
            waits.append(s)
            raise Stop
    monkeypatch.setattr(bars_fetch, "_threading", types.SimpleNamespace(Thread=FakeThread, Event=FakeEvent))
    monkeypatch.setattr(bars_fetch, "_cpu_pin", types.SimpleNamespace(bg=lambda f: f))
    monkeypatch.setitem(bars_fetch._derive_peer_thread, "role", None)
    monkeypatch.setattr(bars_fetch, "derive_peer_step", lambda role: steps.append(role))
    monkeypatch.delenv("BARS_DERIVE_PEER_STEP_S", raising=False)
    assert bars_fetch.derive_peer_start("worker") is True
    assert bars_fetch.derive_peer_start("worker") is False and bars_fetch.derive_peer_start("bars-api") is False
    assert started == [("derive-peer", True)] and steps == ["worker"]
    assert waits == [60.0] and waits[0] < bars_fetch.derive_peer_ttl_s() / 10


def test_both_services_start_it_beside_their_loops():
    import inspect

    from api.services import bars_live_store, ffseed
    assert 'derive_peer_start("bars-api")' in inspect.getsource(bars_live_store.start)
    assert 'derive_peer_start("worker")' in inspect.getsource(ffseed.start_ffseed_builder)


# ---- the rail: the env is read in ONE place (plus the backfill's own "undo") ---------------------------------------

#: (file, enclosing function) that may name the switch's env var in CODE
ALLOWED = {("api/services/bars_fetch.py", "derive_own_mode"), ("api/services/bars_derive_backfill.py", "mode")}


def readers_of_the_switch() -> set:
    """Every (file, enclosing function) under api/ whose CODE names BARS_DERIVE_FROM_BASE (the exact string) or
    bars_fetch's DERIVE_ENV, except DERIVE_ENV's own definition. An AST walk: prose and longer names never count."""
    found = set()
    for path in sorted((REPO / "api").rglob("*.py")):
        text = path.read_text(encoding="utf-8", errors="replace")
        if "BARS_DERIVE_FROM_BASE" not in text and "DERIVE_ENV" not in text:
            continue
        rel = path.relative_to(REPO).as_posix()

        def walk(node, where):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                where = node.name
            if (isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)
                    and node.targets[0].id == "DERIVE_ENV" and where == "<module>"):
                return                                             # the name's definition
            if ((isinstance(node, ast.Constant) and node.value == "BARS_DERIVE_FROM_BASE")
                    or (isinstance(node, ast.Name) and node.id == "DERIVE_ENV")
                    or (isinstance(node, ast.Attribute) and node.attr == "DERIVE_ENV")):
                found.add((rel, where))
            for child in ast.iter_child_nodes(node):
                walk(child, where)
        walk(ast.parse(text), "<module>")
    return found


def test_the_switch_is_read_only_by_the_clamp_and_the_backfill_undo():
    found = readers_of_the_switch()
    assert found == ALLOWED, f"read BARS_DERIVE_FROM_BASE through bars_fetch.derive_mode, not: {sorted(found - ALLOWED)}"


def test_the_rail_can_fail(tmp_path, monkeypatch):
    fake = tmp_path / "api" / "services"
    fake.mkdir(parents=True)
    (fake / "stray.py").write_text('import os\n\ndef f():\n    return os.environ.get("BARS_DERIVE_FROM_BASE")\n'
                                   '\n# BARS_DERIVE_FROM_BASE in prose is fine\nX = "BARS_DERIVE_FROM_BASE_LOG_S"\n')
    monkeypatch.setitem(globals(), "REPO", tmp_path)
    assert readers_of_the_switch() == {("api/services/stray.py", "f")}
