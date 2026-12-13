"""Grader diagnostics fc76b4b class A: a heavy ask's one call ran out its bound and returned nothing.

A heavy ask is given an output budget (`output_budget`, ~60% of what a call reaches in its bound) in the per-turn
message of every lane: compact code, a short reply, and the CORE first with what is left said plainly. Each rail
carries its mutant.
"""
from __future__ import annotations

import re

import pytest

from api.services import output_budget as ob
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


HEAVY = [
    "build a 4-state trend machine with neutral, uptrend, pullback and downtrend states",
    "simulate a 10/30 crossover strategy and plot its equity curve",
    "plot RSI 14, its signal, stochastic K, D, and MFI with levels at 30 and 70",
    "track a multi-stage breakout setup and count how many bars each stage lasted",
    "simulate a pairs trade against SPY with a table of trade stats",
    "build a developing weekly volume profile with a point of control line",
    "group by weekday and aggregate the average return into a table of rows",
]
LIGHT = ["plot the 20 EMA", "make it blue", "rsi 14", "shade the background when close is above the 50 SMA",
         "add a label on crossovers"]
LONG_SCRIPT = {"lane": "pine", "source": "//@version=6\nindicator('x')\n" + "a = close\n" * 600, "name": "x"}


@pytest.mark.parametrize("words", HEAVY)
def test_A_a_heavy_ask_is_heavy(words):
    assert ob.is_heavy(words)


@pytest.mark.parametrize("words", LIGHT)
def test_A_CONTROL_a_light_ask_carries_no_budget(words):
    assert not ob.is_heavy(words) and ob.budget_text(words) == ""


def test_A_an_edit_of_a_long_script_is_heavy_and_a_short_one_is_not():
    assert ob.is_heavy("make it blue", LONG_SCRIPT)
    assert not ob.is_heavy("make it blue", {**LONG_SCRIPT, "source": "//@version=6\nindicator('x')\nplot(close)"})


def test_A_the_note_says_compact_core_first_and_never_nothing():
    note = ob.budget_note()
    for part in ("2,500 output tokens", "NO comments", "CORE", "next turn", "Never answer with nothing",
                 "never repeat the code"):   # (diag 262168a) the hard 2.5k target
        assert part in note, part


@pytest.mark.parametrize("lane_messages", [
    lambda w, p=None: sc._messages(w, {"sym": "AAPL", "tf": "D"}, None, prior=p),
    lambda w, p=None: sjs._messages(w, {"sym": "AAPL", "tf": "D"}, None, prior=p)])
def test_A_both_script_lanes_send_the_budget_on_a_heavy_ask_only(lane_messages):
    assert ob.budget_note() in lane_messages(HEAVY[0])[0]["content"]
    assert ob.budget_note() not in lane_messages(LIGHT[0])[0]["content"]


def test_A_MUTANT_without_the_heavy_reader_no_lane_sends_the_budget(monkeypatch):
    monkeypatch.setattr(ob, "_HEAVY_WORDS", re.compile(r"(?!x)x"))
    monkeypatch.setattr(ob, "MANY_PARTS", 10 ** 6)
    monkeypatch.setattr(ob, "_STATE_WORDS", re.compile(r"(?!x)x"))   # (speed5) a state ask is heavy by itself
    content = sc._messages(HEAVY[1], {"sym": "AAPL", "tf": "D"}, None)[0]["content"]
    assert ob.budget_note() not in content


def test_A_the_formula_lane_reads_the_budget_from_the_same_reader():
    import inspect
    from api.services import definition_conversation as dconv
    src = inspect.getsource(dconv._converse_turn)
    assert '"output_budget": output_budget.budget_note()' in src and "output_budget.is_heavy(" in src


# ── a stateful heavy ask goes to the script lane first ───────────────────────────────────────────────────────────
import httpx  # noqa: E402

from api.services import definition_conversation as dconv  # noqa: E402
from tests.test_door_sweep_final2_classes_dec3 import provider, timed_out  # noqa: F401,E402 -- fixture by name
from tests.test_p2_truth_server import conv, empty_view  # noqa: F401,E402 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401,E402 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401,E402 -- fixture by name

STATEFUL = ("track a multi-stage breakout setup: stage 1 a tight range, stage 2 a volume dry-up, stage 3 a close above "
            "the range high; count how many bars each stage lasted")


@pytest.mark.parametrize("words", [STATEFUL, "build a 4-state trend machine", "simulate a pairs trade against SPY",
                                   "plot the equity curve of a 10/30 crossover"])
def test_A_a_stateful_ask_needs_state(words):
    assert ob.needs_state(words)


@pytest.mark.parametrize("words", LIGHT + ["plot RSI 14 and its 9 bar signal"])
def test_A_CONTROL_a_plain_ask_needs_no_state(words):
    assert not ob.needs_state(words)


def _first_tool(conv, provider):
    client = provider([timed_out(httpx.ReadTimeout("read"))] * 3)
    conv.converse(STATEFUL, user_id="u1", view=empty_view(0), chart={"sym": "MSFT", "tf": "D"}, admin=True,
                  accepts=["note.by", "offer", "script", "js"])
    return client.calls[0]["tools"][0]["name"]


def test_A_a_stateful_heavy_ask_starts_on_the_script_lane(conv, clean_env, provider, lane):
    assert _first_tool(conv, provider) != dconv.TOOL_NAME


def test_A_MUTANT_without_the_state_reader_it_starts_on_the_formula_lane(conv, clean_env, provider, lane, monkeypatch):
    monkeypatch.setattr(ob, "needs_state", lambda message: False)
    assert _first_tool(conv, provider) == dconv.TOOL_NAME
