"""THE TURN'S OWN SECONDS AND THE POD'S UPTIME ON THE USAGE LINE (2026-12-12, LC03's 66.9 s).

Live check LC03 took 66.9 s for a 24.0 s model call. The usage line said what each call took (`call_times`) but not when
the turn started, so the 43 s around the call could not be split between a deploy swap, a booting leader and the door's
own work. `turn_s` is the door's wall time; a member's wait minus it is time spent before the door ran. `pod_up_s` says
whether the turn ran on a pod still booting."""
from __future__ import annotations

import json
import logging
import sys
import time
from types import SimpleNamespace as NS

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import RSI_GT_70, conv, emits, env, model, out, view  # noqa: F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


def _line(caplog):
    lines = [r.getMessage() for r in caplog.records if "[converse] usage" in r.getMessage()]
    assert len(lines) == 1
    return json.loads(lines[0].split("[converse] usage ", 1)[1])


def test_the_usage_line_and_the_answer_carry_the_turns_seconds(caplog):
    with caplog.at_level(logging.INFO):
        usage = dc._account("u1", None, [], outcome="patch", admin=False, cap_usd=1.0, turn_s=66.94)
    assert usage["turn_s"] == 66.9 and _line(caplog)["turn_s"] == 66.9


def test_no_seconds_given_or_not_a_number_is_none_never_a_crash():
    for bad in (None, float("nan"), float("inf"), "66"):
        assert dc._account("u1", None, [], outcome="patch", admin=False, cap_usd=1.0, turn_s=bad)["turn_s"] is None


def test_pod_uptime_comes_from_the_boot_probes_clock(monkeypatch):
    monkeypatch.setitem(sys.modules, "api.services.boot_probe", NS(boot_age=lambda: 39.7))
    assert dc._pod_up_s() == 39
    assert dc._account("u1", None, [], outcome="patch", admin=False, cap_usd=1.0)["pod_up_s"] == 39


def test_without_the_boot_probe_loaded_it_says_nothing_rather_than_just_booted(monkeypatch):
    """A clock started by the first turn would read as a pod that just booted: a false lead."""
    monkeypatch.delitem(sys.modules, "api.services.boot_probe", raising=False)
    assert dc._pod_up_s() is None
    monkeypatch.setitem(sys.modules, "api.services.boot_probe", NS(boot_age=lambda: 1 / 0))
    assert dc._pod_up_s() is None


def test_a_real_turn_carries_its_own_wall_time(conv, clean_env, model, monkeypatch, caplog):  # noqa: F811
    """Through `converse`: a slow step inside the turn shows in `turn_s`, the same number on the line and the answer."""
    real = dc.door_spec.finish_turn

    def slow(*a, **k):
        time.sleep(0.3)
        return real(*a, **k)
    monkeypatch.setattr(dc.door_spec, "finish_turn", slow)
    model([emits(env(1, [{"op": "set_slot", "slot": "value#1", "value": 80}]))])
    t0 = time.monotonic()
    with caplog.at_level(logging.INFO, logger="api.services.definition_conversation"):
        r = conv.converse("make it 80", user_id="u1", view=view(1, [out("value", RSI_GT_70)]))
    waited = time.monotonic() - t0
    assert r["ok"] is True
    assert 0.3 <= r["usage"]["turn_s"] <= waited + 0.05 and _line(caplog)["turn_s"] == r["usage"]["turn_s"]
